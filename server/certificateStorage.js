import { randomUUID } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAX_CERTIFICATE_SIZE = 10 * 1024 * 1024;

const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(currentDirectory, '..');
const allowedTypes = new Map([
  ['.pdf', { mimeType: 'application/pdf', extension: '.pdf' }],
  ['.jpg', { mimeType: 'image/jpeg', extension: '.jpg' }],
  ['.jpeg', { mimeType: 'image/jpeg', extension: '.jpeg' }],
  ['.png', { mimeType: 'image/png', extension: '.png' }],
]);
const stagingNamePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/i;
const objectKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export class CertificateValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CertificateValidationError';
  }
}

function pathForComparison(value) {
  return process.platform === 'win32'
    ? path.resolve(value).replace(/\//g, '\\').toLowerCase()
    : path.resolve(value);
}

function isWithinDirectory(directory, candidate) {
  const relative = path.relative(pathForComparison(directory), pathForComparison(candidate));
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function isStrictlyWithinDirectory(directory, candidate) {
  const relative = path.relative(pathForComparison(directory), pathForComparison(candidate));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Windows Stats does not reliably identify every reparse-point tag; inspect the
// native FileAttributes.ReparsePoint bit via built-in Windows PowerShell.
function hasWindowsReparsePoint(filePaths) {
  for (const filePath of filePaths) {
    try {
      fs.lstatSync(filePath);
    } catch (error) {
      const reason = error.code === 'ENOENT' || error.code === 'ENOTDIR'
        ? 'expected path is missing'
        : 'expected path cannot be inspected';
      throw new Error(`Unable to verify Windows filesystem reparse-point attributes: ${reason}.`);
    }
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())',
    'try { foreach ($itemPath in $paths) { $item = Get-Item -LiteralPath $itemPath -Force -ErrorAction Stop; if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { [Console]::Out.Write("REPARSE"); exit 0 } }; [Console]::Out.Write("DIRECT") } catch { [Console]::Error.Write("Filesystem metadata query failed."); exit 2 }',
  ].join('; ');
  let result;
  for (const shell of windowsPowerShellExecutableCandidates()) {
    result = spawnSync(shell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script,
    ], { input: JSON.stringify(filePaths), encoding: 'utf8', windowsHide: true });
    if (result.error?.code === 'ENOENT') continue;
    break;
  }

  if (!result || result.error || result.status !== 0 ||
      typeof result.stderr !== 'string' || result.stderr.trim() || typeof result.stdout !== 'string')
    throw new Error('Unable to verify Windows filesystem reparse-point attributes.');
  const output = result.stdout.trim();
  if (output !== 'REPARSE' && output !== 'DIRECT')
    throw new Error('Windows filesystem reparse-point verification returned an unexpected result.');
  return output === 'REPARSE';
}

// Paths at index >= requiredCount are inventory entries that a concurrent
// upload may legitimately delete during the check (staged-file cleanup). A
// path that no longer exists cannot be a reparse point, so it is skipped;
// any other failure still fails closed. Required paths must exist.
// Attributes of -1 (path vanished after Get-Item) never count as a reparse point.
async function hasWindowsReparsePointAsync(filePaths, { requiredCount = filePaths.length } = {}) {
  const required = [];
  const optional = [];
  for (const [index, filePath] of filePaths.entries()) {
    try {
      await fs.promises.lstat(filePath);
    } catch (error) {
      if (index >= requiredCount && error.code === 'ENOENT') continue;
      const reason = error.code === 'ENOENT' || error.code === 'ENOTDIR'
        ? 'expected path is missing'
        : 'expected path cannot be inspected';
      throw new Error(`Unable to verify Windows filesystem reparse-point attributes: ${reason}.`);
    }
    (index >= requiredCount ? optional : required).push(filePath);
  }

  const script = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)',
    '$request = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())',
    'try { foreach ($itemPath in @($request.required)) { $item = Get-Item -LiteralPath $itemPath -Force -ErrorAction Stop; $attributes = [int]$item.Attributes; if ($attributes -eq -1) { throw "missing" }; if (($attributes -band [int][System.IO.FileAttributes]::ReparsePoint) -ne 0) { [Console]::Out.Write("REPARSE"); exit 0 } }; foreach ($itemPath in @($request.optional)) { $item = Get-Item -LiteralPath $itemPath -Force -ErrorAction SilentlyContinue; $attributes = if ($null -eq $item) { -1 } else { [int]$item.Attributes }; if ($attributes -eq -1) { if (Test-Path -LiteralPath $itemPath) { throw "uninspectable" }; continue }; if (($attributes -band [int][System.IO.FileAttributes]::ReparsePoint) -ne 0) { [Console]::Out.Write("REPARSE"); exit 0 } }; [Console]::Out.Write("DIRECT") } catch { [Console]::Error.Write("Filesystem metadata query failed."); exit 2 }',
  ].join('; ');
  const input = JSON.stringify({ required, optional });

  for (const shell of windowsPowerShellExecutableCandidates()) {
    const result = await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (error) {
        reject(error);
        return;
      }
      let stdout = '';
      let stderr = '';
      let spawnError;
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      child.once('error', error => { spawnError = error; });
      child.stdin.once('error', error => { spawnError ??= error; });
      child.once('close', status => resolve({ status, stdout, stderr, error: spawnError }));
      child.stdin.end(input, 'utf8');
    }).catch(error => ({ status: null, stdout: '', stderr: '', error }));

    if (result.error?.code === 'ENOENT') continue;
    if (result.error || result.status !== 0 || result.stderr.trim())
      throw new Error('Unable to verify Windows filesystem reparse-point attributes.');
    const output = result.stdout.trim();
    if (output !== 'REPARSE' && output !== 'DIRECT')
      throw new Error('Windows filesystem reparse-point verification returned an unexpected result.');
    return output === 'REPARSE';
  }
  throw new Error('Unable to verify Windows filesystem reparse-point attributes.');
}

export function windowsPowerShellExecutableCandidates(environment = process.env) {
  const systemRoot = environment.SystemRoot || environment.WINDIR || 'C:\\Windows';
  return [
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    path.join('C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'),
    'powershell.exe',
    'pwsh.exe',
  ];
}

function assertRealDirectory(directory, canonicalRoot, label) {
  let stat;
  try {
    stat = fs.lstatSync(directory);
  } catch {
    throw new Error(`Certificate storage ${label} directory is unavailable.`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(`Certificate storage ${label} must be a real directory, not a link or file.`);
  let canonicalDirectory;
  try {
    canonicalDirectory = fs.realpathSync(directory);
  } catch {
    throw new Error(`Certificate storage ${label} canonical path could not be verified.`);
  }
  const rootMatches = label === 'root' && path.relative(canonicalRoot, canonicalDirectory) === '';
  if (!rootMatches && !isStrictlyWithinDirectory(canonicalRoot, canonicalDirectory))
    throw new Error(`Certificate storage ${label} resolves outside the private storage root.`);
  return canonicalDirectory;
}

async function assertRealDirectoryAsync(directory, canonicalRoot, label) {
  let stat;
  try {
    stat = await fs.promises.lstat(directory);
  } catch {
    throw new Error(`Certificate storage ${label} directory is unavailable.`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error(`Certificate storage ${label} must be a real directory, not a link or file.`);
  let canonicalDirectory;
  try {
    canonicalDirectory = await fs.promises.realpath(directory);
  } catch {
    throw new Error(`Certificate storage ${label} canonical path could not be verified.`);
  }
  const rootMatches = label === 'root' && path.relative(canonicalRoot, canonicalDirectory) === '';
  if (!rootMatches && !isStrictlyWithinDirectory(canonicalRoot, canonicalDirectory))
    throw new Error(`Certificate storage ${label} resolves outside the private storage root.`);
  return canonicalDirectory;
}

function resolveExistingPath(candidate) {
  let existingPath = candidate;
  const suffix = [];
  while (!fs.existsSync(existingPath)) {
    const parent = path.dirname(existingPath);
    if (parent === existingPath) break;
    suffix.unshift(path.basename(existingPath));
    existingPath = parent;
  }
  return path.resolve(fs.realpathSync(existingPath), ...suffix);
}

async function scanCertificateStorageFiles(root, canonicalRoot) {
  const stagingDirectory = path.join(root, 'staging');
  const objectDirectory = path.join(root, 'objects');
  await assertRealDirectoryAsync(root, canonicalRoot, 'root');
  await assertRealDirectoryAsync(stagingDirectory, canonicalRoot, 'staging');
  await assertRealDirectoryAsync(objectDirectory, canonicalRoot, 'objects');
  const files = [];
  const absolutePaths = [root, stagingDirectory, objectDirectory];
  for (const [area, directory] of [['staging', stagingDirectory], ['objects', objectDirectory]]) {
    let handle;
    try {
      handle = await fs.promises.opendir(directory);
      for await (const entry of handle) {
        const filePath = path.join(directory, entry.name);
        let stat;
        try {
          stat = await fs.promises.lstat(filePath, { bigint: true });
        } catch (error) {
          // Removed by a concurrent upload's cleanup after it was listed: it
          // no longer occupies storage, so it is simply not part of this inventory.
          if (error?.code === 'ENOENT') continue;
          throw new Error('Certificate storage inventory could not inspect an entry.');
        }
        if (!stat.isFile() || stat.isSymbolicLink())
          throw new Error('Certificate storage inventory found an unsupported filesystem entry.');
        absolutePaths.push(filePath);
        files.push({ area, name: entry.name, size: stat.size, modifiedAt: stat.mtimeMs });
      }
    } catch (error) {
      if (error?.message?.startsWith('Certificate storage inventory')) throw error;
      throw new Error('Certificate storage inventory is unavailable.');
    } finally {
      await handle?.close().catch(() => {});
    }
  }
  if (process.platform === 'win32' && await hasWindowsReparsePointAsync(absolutePaths, { requiredCount: 3 }))
    throw new Error('Certificate storage inventory found a filesystem reparse point.');
  return files;
}

export async function inspectPrivateCertificateStorageFiles(storagePath, options = {}) {
  const root = resolvePrivateStorageDirectory(
    storagePath,
    options.projectRoot ?? projectRoot,
    options.staticServingRoots ?? [],
  );
  let canonicalRoot;
  try {
    canonicalRoot = await fs.promises.realpath(root);
  } catch {
    throw new Error('Certificate storage inventory is unavailable.');
  }
  if (process.platform === 'win32' && await hasWindowsReparsePointAsync([root]))
    throw new Error('Certificate storage inventory found a filesystem reparse point.');
  return scanCertificateStorageFiles(root, canonicalRoot);
}

export function resolvePrivateStorageDirectory(value, root = projectRoot, additionalStaticRoots = []) {
  if (typeof value !== 'string' || !value.trim())
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR must be set to an absolute private storage directory.');
  if (!path.isAbsolute(value))
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR must be an absolute path.');
  if (!Array.isArray(additionalStaticRoots) || additionalStaticRoots.some(directory =>
    typeof directory !== 'string' || !directory.trim() || !path.isAbsolute(directory)))
    throw new Error('Configured static-serving roots must be absolute paths.');

  const configuredPath = path.resolve(value);
  if (fs.existsSync(configuredPath)) {
    const configuredStat = fs.lstatSync(configuredPath);
    if (!configuredStat.isDirectory() || configuredStat.isSymbolicLink())
      throw new Error('SMVDU_PRIVATE_STORAGE_DIR must be a real directory, not a link or file.');
    if (process.platform === 'win32' && hasWindowsReparsePoint([configuredPath]))
      throw new Error('SMVDU_PRIVATE_STORAGE_DIR cannot be a Windows filesystem reparse point.');
  }
  let storageDirectory;
  let workspaceDirectory;
  try {
    storageDirectory = resolveExistingPath(configuredPath);
    workspaceDirectory = resolveExistingPath(path.resolve(root));
  } catch {
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR and application workspace canonical paths must be verifiable.');
  }
  if (isWithinDirectory(workspaceDirectory, storageDirectory))
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR cannot be inside the application workspace.');

  const staticRoots = [
    path.resolve(root, 'public'),
    path.resolve(root, 'dist'),
    ...additionalStaticRoots.map(directory => path.resolve(directory)),
  ];
  for (const staticRoot of staticRoots) {
    let resolvedStaticRoot;
    try {
      resolvedStaticRoot = resolveExistingPath(staticRoot);
    } catch {
      throw new Error('Configured static-serving root canonical path cannot be verified.');
    }
    if (isWithinDirectory(resolvedStaticRoot, storageDirectory))
      throw new Error('SMVDU_PRIVATE_STORAGE_DIR cannot be inside a static-serving directory.');
  }
  return storageDirectory;
}

function detectCertificateType(header) {
  if (header.length >= 5 && header.subarray(0, 5).equals(Buffer.from('%PDF-')))
    return allowedTypes.get('.pdf');
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff)
    return allowedTypes.get('.jpg');
  if (header.length >= 8 && header.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return allowedTypes.get('.png');
  return null;
}

function extensionFor(originalname) {
  return typeof originalname === 'string' ? path.extname(originalname).toLowerCase() : '';
}

async function readHeader(handle) {
  const header = Buffer.alloc(16);
  const { bytesRead } = await handle.read(header, 0, header.length, 0);
  return header.subarray(0, bytesRead);
}

function isMissingFile(error) {
  return error?.code === 'ENOENT';
}

export function createCertificateStorage(storagePath, options = {}) {
  const root = resolvePrivateStorageDirectory(
    storagePath,
    options.projectRoot ?? projectRoot,
    options.staticServingRoots ?? [],
  );
  const stagingDirectory = path.join(root, 'staging');
  const objectDirectory = path.join(root, 'objects');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const rootStat = fs.lstatSync(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink())
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR must resolve to a real directory, not a link or file.');
  if (process.platform === 'win32' && hasWindowsReparsePoint([root]))
    throw new Error('SMVDU_PRIVATE_STORAGE_DIR cannot be a Windows filesystem reparse point.');
  const canonicalRoot = fs.realpathSync(root);

  const assertStorageLayoutSync = () => {
    assertRealDirectory(root, canonicalRoot, 'root');
    assertRealDirectory(stagingDirectory, canonicalRoot, 'staging');
    assertRealDirectory(objectDirectory, canonicalRoot, 'objects');
    if (process.platform === 'win32' && hasWindowsReparsePoint([root, stagingDirectory, objectDirectory]))
      throw new Error('Certificate storage directories cannot be Windows filesystem reparse points.');
  };

  const assertStorageLayout = async () => {
    await assertRealDirectoryAsync(root, canonicalRoot, 'root');
    await assertRealDirectoryAsync(stagingDirectory, canonicalRoot, 'staging');
    await assertRealDirectoryAsync(objectDirectory, canonicalRoot, 'objects');
    if (process.platform === 'win32' && await hasWindowsReparsePointAsync([root, stagingDirectory, objectDirectory]))
      throw new Error('Certificate storage directories cannot be Windows filesystem reparse points.');
  };

  fs.mkdirSync(stagingDirectory, { recursive: true, mode: 0o700 });
  assertRealDirectory(stagingDirectory, canonicalRoot, 'staging');
  if (process.platform === 'win32' && hasWindowsReparsePoint([root, stagingDirectory]))
    throw new Error('Certificate storage root and staging directory cannot be Windows filesystem reparse points.');
  fs.mkdirSync(objectDirectory, { recursive: true, mode: 0o700 });
  assertRealDirectory(objectDirectory, canonicalRoot, 'objects');
  if (process.platform !== 'win32') {
    fs.chmodSync(root, 0o700);
    fs.chmodSync(stagingDirectory, 0o700);
    fs.chmodSync(objectDirectory, 0o700);
  }
  assertStorageLayoutSync();
  const validatedStagingFiles = new Set();

  function stagingPath(filename) {
    if (typeof filename !== 'string' || !stagingNamePattern.test(filename))
      throw new CertificateValidationError('Invalid certificate staging identifier.');
    return path.join(stagingDirectory, filename);
  }

  function objectPath(key) {
    if (typeof key !== 'string' || !objectKeyPattern.test(key))
      throw new CertificateValidationError('Invalid certificate storage key.');
    return path.join(objectDirectory, key);
  }

  return {
    get rootDirectory() {
      return root;
    },

    get stagingDirectory() {
      return stagingDirectory;
    },

    async prepareStagingDirectory() {
      await assertStorageLayout();
      return stagingDirectory;
    },

    createStagingName() {
      return `${randomUUID()}.part`;
    },

    createObjectKey() {
      return randomUUID();
    },

    async inspectFiles() {
      await assertStorageLayout();
      return scanCertificateStorageFiles(root, canonicalRoot);
    },

    async validateStagedFile(file) {
      await assertStorageLayout();
      const filename = stagingPath(file?.filename);
      const extension = extensionFor(file?.originalname);
      const allowed = allowedTypes.get(extension);
      if (!allowed || file?.mimetype !== allowed.mimeType)
        throw new CertificateValidationError('Certificate extension and declared content type do not match.');

      let handle;
      try {
        handle = await fs.promises.open(filename, 'r');
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CERTIFICATE_SIZE ||
            (Number.isFinite(file.size) && file.size !== stat.size)) {
          throw new CertificateValidationError('Certificate file is empty, oversized, or invalid.');
        }
        const detected = detectCertificateType(await readHeader(handle));
        if (!detected || detected.mimeType !== allowed.mimeType)
          throw new CertificateValidationError('Certificate content does not match its extension and content type.');
        if (process.platform !== 'win32') await handle.chmod(0o600);
        validatedStagingFiles.add(file.filename);
        return { mimeType: detected.mimeType, extension: allowed.extension, size: stat.size };
      } finally {
        await handle?.close();
      }
    },

    async promoteStagedFile(filename, requestedKey = randomUUID()) {
      await assertStorageLayout();
      stagingPath(filename);
      if (!validatedStagingFiles.has(filename))
        throw new CertificateValidationError('Certificate must be validated before promotion.');
      const source = stagingPath(filename);
      const key = requestedKey;
      const destination = objectPath(key);
      try {
        await fs.promises.copyFile(source, destination, fs.constants.COPYFILE_EXCL);
        if (process.platform !== 'win32') await fs.promises.chmod(destination, 0o600);
        await fs.promises.unlink(source);
        validatedStagingFiles.delete(filename);
      } catch (error) {
        try { await fs.promises.unlink(destination); }
        catch (cleanupError) {
          if (!isMissingFile(cleanupError)) error.certificateStorageCleanupFailed = true;
        }
        throw error;
      }
      return key;
    },

    async cleanupStagedFile(filename) {
      try {
        await assertStorageLayout();
        await fs.promises.unlink(stagingPath(filename));
        validatedStagingFiles.delete(filename);
        return true;
      } catch (error) {
        if (isMissingFile(error)) return false;
        if (error instanceof CertificateValidationError) return false;
        throw error;
      }
    },

    async cleanupObject(key) {
      try {
        await assertStorageLayout();
        await fs.promises.unlink(objectPath(key));
        return true;
      } catch (error) {
        if (isMissingFile(error)) return false;
        if (error instanceof CertificateValidationError) return false;
        throw error;
      }
    },

    async openObject(key) {
      let filename;
      try {
        await assertStorageLayout();
        filename = objectPath(key);
      } catch (error) {
        if (error instanceof CertificateValidationError) return null;
        throw error;
      }

      let handle;
      try {
        handle = await fs.promises.open(filename, 'r');
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size === 0 || stat.size > MAX_CERTIFICATE_SIZE) {
          await handle.close();
          return null;
        }
        const detected = detectCertificateType(await readHeader(handle));
        if (!detected) {
          await handle.close();
          return null;
        }
        return {
          stream: handle.createReadStream({ autoClose: true }),
          mimeType: detected.mimeType,
          extension: detected.extension,
          size: stat.size,
        };
      } catch (error) {
        await handle?.close().catch(() => {});
        if (isMissingFile(error)) return null;
        throw error;
      }
    },
  };
}

// ─── Environment-separated storage configuration ─────────────────────────────
// Environment is taken from NODE_ENV: "development" (set by `vite` serve, so
// `npm run dev`), "test", anything else (including unset, `vite preview` and
// `npm run server`) is treated as production so a missing setting never gets a
// silent fallback outside development.
export const DEV_STORAGE_ENV_VAR = 'SMVDU_DEV_PRIVATE_STORAGE_DIR';
export const STORAGE_ENV_VAR = 'SMVDU_PRIVATE_STORAGE_DIR';
export const DEFAULT_DEV_STORAGE_SOURCE = 'development default';

export class CertificateStorageConfigError extends Error {
  constructor(message, details = {}, options = {}) {
    super(message, options);
    this.name = 'CertificateStorageConfigError';
    this.environment = details.environment;
    this.source = details.source;
    this.storagePath = details.storagePath;
  }
}

function nonBlank(value) {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

export function certificateStorageEnvironment(env = process.env) {
  if (env.NODE_ENV === 'development') return 'development';
  if (env.NODE_ENV === 'test') return 'test';
  return 'production';
}

// Per-user, repository-independent, not OneDrive-synced default (development only).
export function defaultDevelopmentStorageDirectory(env = process.env, platform = process.platform, homedir = os.homedir()) {
  if (platform === 'win32') {
    const localAppData = nonBlank(env.LOCALAPPDATA);
    const base = localAppData && path.win32.isAbsolute(localAppData)
      ? localAppData
      : path.win32.join(homedir, 'AppData', 'Local');
    return path.win32.join(base, 'SMVDU-Setu', 'dev-private-storage');
  }
  const stateHome = nonBlank(env.XDG_STATE_HOME);
  const base = stateHome && path.posix.isAbsolute(stateHome)
    ? stateHome
    : path.posix.join(homedir, '.local', 'state');
  return path.posix.join(base, 'smvdu-setu', 'dev-private-storage');
}

/**
 * Chooses the storage directory and records where it came from.
 *   development: SMVDU_DEV_PRIVATE_STORAGE_DIR, else SMVDU_PRIVATE_STORAGE_DIR
 *                (explicit, never replaced), else the per-user default.
 *   test / production: SMVDU_PRIVATE_STORAGE_DIR only; no fallback.
 */
export function resolveCertificateStorageConfig(env = process.env, options = {}) {
  const environment = certificateStorageEnvironment(env);
  if (environment === 'development') {
    const devValue = nonBlank(env[DEV_STORAGE_ENV_VAR]);
    if (devValue) return { environment, source: DEV_STORAGE_ENV_VAR, storagePath: devValue };
    const sharedValue = nonBlank(env[STORAGE_ENV_VAR]);
    if (sharedValue) return { environment, source: STORAGE_ENV_VAR, storagePath: sharedValue };
    return {
      environment,
      source: DEFAULT_DEV_STORAGE_SOURCE,
      storagePath: defaultDevelopmentStorageDirectory(env, options.platform, options.homedir),
    };
  }
  return { environment, source: STORAGE_ENV_VAR, storagePath: env[STORAGE_ENV_VAR] };
}

function remediationFor(config) {
  if (config.environment !== 'development') {
    return `Set ${STORAGE_ENV_VAR} to an absolute directory outside the repository that this account can create and write. No fallback is used outside development.`;
  }
  if (config.source === DEV_STORAGE_ENV_VAR)
    return `Fix ${DEV_STORAGE_ENV_VAR} to point at a writable absolute directory outside the repository, or unset it to use the per-user default.`;
  if (config.source === STORAGE_ENV_VAR)
    return `${STORAGE_ENV_VAR} is set explicitly and is not replaced. Either set ${DEV_STORAGE_ENV_VAR} (for example in .env) to a writable directory, which takes precedence in development only, or unset ${STORAGE_ENV_VAR} (the User/System environment variable, or the line in .env) to use the per-user default.`;
  return `Set ${DEV_STORAGE_ENV_VAR} to a writable absolute directory outside the repository.`;
}

/**
 * Resolves the configuration for the current environment, creates the storage
 * and logs the resolved path, source and environment. Failures keep the
 * original error as `cause` and name the variable, path and environment.
 */
export function createConfiguredCertificateStorage(env = process.env, options = {}) {
  const config = resolveCertificateStorageConfig(env, options);
  const { logger = console, ...storageOptions } = options;
  try {
    const storage = createCertificateStorage(config.storagePath, storageOptions);
    if (config.environment !== 'test') {
      logger.info?.(`[cert-storage] environment=${config.environment} source=${config.source} path=${config.storagePath}`);
    }
    return storage;
  } catch (error) {
    const code = error?.code ? ` (${error.code})` : '';
    throw new CertificateStorageConfigError(
      `Certificate storage cannot be initialised${code}. environment=${config.environment}; variable=${config.source}; `
      + `path=${typeof config.storagePath === 'string' && config.storagePath ? config.storagePath : '(not set)'}; `
      + `reason: ${error?.message ?? String(error)} Remediation: ${remediationFor(config)}`,
      { environment: config.environment, source: config.source, storagePath: config.storagePath },
      { cause: error },
    );
  }
}
