import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  CertificateValidationError,
  MAX_CERTIFICATE_SIZE,
  createCertificateStorage,
  inspectPrivateCertificateStorageFiles,
  resolvePrivateStorageDirectory,
  windowsPowerShellExecutableCandidates,
} from './certificateStorage.js';

const fixtures = [
  ['pdf', 'proof.pdf', 'application/pdf', Buffer.from('%PDF-1.7\nsynthetic fixture')],
  ['jpeg', 'proof.jpg', 'image/jpeg', Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00])],
  ['png', 'proof.png', 'image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
];

function makeStorage(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-storage-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const storage = createCertificateStorage(path.join(root, 'private-certificates'), {
    projectRoot: path.join(root, 'application'),
  });
  return { root, storage };
}

function makeStoragePaths(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-layout-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const storageRoot = path.join(parent, 'private-certificates');
  fs.mkdirSync(storageRoot);
  return { parent, storageRoot, projectRoot: path.join(parent, 'application') };
}

function createLinkOrSkip(t, target, linkPath, type) {
  try {
    fs.symlinkSync(target, linkPath, type);
    return true;
  } catch (error) {
    const expectedCapabilityErrors = new Set(['EACCES', 'EPERM', 'ENOSYS', 'ENOTSUP']);
    if (process.platform === 'win32' && expectedCapabilityErrors.has(error.code)) {
      t.skip(`Windows denied creation of the ${type} test link (${error.code}: ${error.message})`);
      return false;
    }
    throw error;
  }
}

function removeTestDirectoryLink(linkPath, type) {
  try {
    fs.lstatSync(linkPath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (process.platform === 'win32' && type === 'junction') fs.rmdirSync(linkPath);
  else fs.unlinkSync(linkPath);
}

function writeStagedFile(storage, originalname, mimetype, content) {
  const filename = storage.createStagingName();
  const filePath = path.join(storage.stagingDirectory, filename);
  fs.writeFileSync(filePath, content);
  return { filename, originalname, mimetype, size: content.length };
}

test('requires an explicit absolute private storage directory', () => {
  const projectRoot = path.resolve(os.tmpdir(), 'smvdu-certificate-project');
  assert.throws(() => resolvePrivateStorageDirectory(undefined, projectRoot), /must be set/i);
  assert.throws(() => resolvePrivateStorageDirectory('relative-storage', projectRoot), /absolute path/i);
  assert.throws(() => resolvePrivateStorageDirectory(path.join(projectRoot, 'public', 'certs'), projectRoot), /cannot be inside/i);
  assert.throws(() => resolvePrivateStorageDirectory(path.join(projectRoot, 'dist', 'certs'), projectRoot), /cannot be inside/i);
});

test('rejects storage anywhere inside the application workspace', t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-workspace-test-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const nestedDirectory = path.join(workspace, 'src', 'server', 'private');
  fs.mkdirSync(nestedDirectory, { recursive: true });

  assert.throws(() => resolvePrivateStorageDirectory(workspace, workspace), /application workspace/i);
  assert.throws(() => resolvePrivateStorageDirectory(nestedDirectory, workspace), /application workspace/i);
  assert.throws(() => resolvePrivateStorageDirectory(path.join(workspace, 'public', 'certs'), workspace), /application workspace/i);
  assert.throws(() => resolvePrivateStorageDirectory(path.join(workspace, 'dist', 'certs'), workspace), /application workspace/i);
});

test('rejects storage inside an additional configured static-serving root', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-static-root-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const workspace = path.join(parent, 'application');
  const staticRoot = path.join(parent, 'shared-assets');
  fs.mkdirSync(staticRoot);
  assert.throws(
    () => resolvePrivateStorageDirectory(path.join(staticRoot, 'certificates'), workspace, [staticRoot]),
    /static-serving directory/i,
  );
});

test('accepts storage outside the application workspace and static roots', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-outside-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const workspace = path.join(parent, 'application');
  const staticRoot = path.join(workspace, 'public');
  const storage = path.join(parent, 'private-certificates');
  fs.mkdirSync(staticRoot, { recursive: true });
  assert.equal(
    resolvePrivateStorageDirectory(storage, workspace, [staticRoot]),
    storage,
  );
});

test('prioritizes absolute Windows PowerShell when PATH lookup is unavailable', t => {
  if (process.platform !== 'win32') return t.skip('Windows executable resolution requires Windows.');
  const expectedExecutable = path.join(
    process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows',
    'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe',
  );
  if (!fs.existsSync(expectedExecutable))
    return t.skip('Windows PowerShell 5.1 is not installed at the standard absolute path.');

  const pathLookup = spawnSync('powershell.exe', ['-NoLogo', '-NoProfile', '-Command', 'exit 0'], {
    encoding: 'utf8', windowsHide: true,
  });
  if (pathLookup.error?.code !== 'ENOENT')
    return t.skip('PATH already resolves powershell.exe; this regression case requires PATH lookup to fail.');

  const absoluteProbe = spawnSync(expectedExecutable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '[Console]::Out.Write("DIRECT")',
  ], { encoding: 'utf8', windowsHide: true });
  assert.equal(absoluteProbe.error, undefined);
  assert.equal(absoluteProbe.status, 0);
  assert.equal(absoluteProbe.stderr, '');
  assert.equal(absoluteProbe.stdout, 'DIRECT');

  const candidates = windowsPowerShellExecutableCandidates({
    SystemRoot: process.env.SystemRoot,
    WINDIR: process.env.WINDIR,
  });
  assert.equal(candidates[0], expectedExecutable);
  assert.deepEqual(candidates.slice(-2), ['powershell.exe', 'pwsh.exe']);
});

test('rejects a storage root that is an existing file or symbolic link', t => {
  const { parent, projectRoot } = makeStoragePaths(t);
  const filePath = path.join(parent, 'storage-file');
  fs.writeFileSync(filePath, 'not a directory');
  assert.throws(() => resolvePrivateStorageDirectory(filePath, projectRoot), /directory|file/i);

  const target = path.join(parent, 'real-storage');
  const linkPath = path.join(parent, 'linked-storage');
  fs.mkdirSync(target);
  if (!createLinkOrSkip(t, target, linkPath, 'dir')) return;
  assert.throws(() => resolvePrivateStorageDirectory(linkPath, projectRoot), /link|reparse/i);
});

test('rejects a web directory path with different casing on Windows', t => {
  if (process.platform !== 'win32') return t.skip('Windows path case-insensitivity requires Windows.');
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-case-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  fs.mkdirSync(path.join(parent, 'public'));
  assert.throws(
    () => resolvePrivateStorageDirectory(path.join(parent, 'PUBLIC', 'certificates'), parent),
    /cannot be inside/i,
  );
});

test('rejects workspace paths with Windows drive casing and separator differences', t => {
  if (process.platform !== 'win32') return t.skip('Windows path case-insensitivity requires Windows.');
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-workspace-case-test-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const alternateWorkspace = workspace.toUpperCase().replace(/\\/g, '/');
  assert.throws(
    () => resolvePrivateStorageDirectory(`${alternateWorkspace}/src/private`, workspace),
    /application workspace/i,
  );
});

test('creates missing private child directories and accepts existing real directories', t => {
  const { storageRoot, projectRoot } = makeStoragePaths(t);
  const staging = path.join(storageRoot, 'staging');
  const objects = path.join(storageRoot, 'objects');
  const firstStorage = createCertificateStorage(storageRoot, { projectRoot });
  assert.equal(fs.lstatSync(staging).isDirectory(), true);
  assert.equal(fs.lstatSync(objects).isDirectory(), true);
  assert.equal(firstStorage.stagingDirectory, staging);

  assert.doesNotThrow(() => createCertificateStorage(storageRoot, { projectRoot }));
});

test('asynchronously inventories regular staging and object files by actual size', async t => {
  const { storage } = makeStorage(t);
  const staged = writeStagedFile(storage, 'proof.pdf', 'application/pdf', fixtures[0][3]);
  await storage.validateStagedFile(staged);
  const key = await storage.promoteStagedFile(staged.filename);
  const files = await storage.inspectFiles();
  assert.deepEqual(files.map(({ area, name, size }) => ({ area, name, size })), [
    { area: 'objects', name: key, size: BigInt(fixtures[0][3].length) },
  ]);
  assert.equal(await storage.prepareStagingDirectory(), storage.stagingDirectory);
});

test('inventory skips a staged file removed by concurrent cleanup instead of failing', async t => {
  const { storage } = makeStorage(t);
  const kept = writeStagedFile(storage, 'kept.pdf', 'application/pdf', fixtures[0][3]);
  const removed = writeStagedFile(storage, 'removed.pdf', 'application/pdf', fixtures[0][3]);
  const removedPath = path.join(storage.stagingDirectory, removed.filename);
  const originalLstat = fs.promises.lstat;
  // Simulate the race: the entry is listed, then deleted before it is inspected.
  fs.promises.lstat = async (target, ...rest) => {
    if (target === removedPath && fs.existsSync(removedPath)) fs.rmSync(removedPath);
    return originalLstat(target, ...rest);
  };
  t.after(() => { fs.promises.lstat = originalLstat; });
  const files = await storage.inspectFiles();
  assert.deepEqual(files.map(({ area, name }) => ({ area, name })), [{ area: 'staging', name: kept.filename }]);
});

test('fails closed when inventory encounters an unexpected directory entry', async t => {
  const { storage } = makeStorage(t);
  fs.mkdirSync(path.join(storage.stagingDirectory, 'unexpected-nested-directory'));
  await assert.rejects(storage.inspectFiles(), /unsupported filesystem entry/i);
});

test('read-only certificate inventory refuses missing storage without creating it', async t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-readonly-inventory-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const missingRoot = path.join(parent, 'not-created');
  await assert.rejects(inspectPrivateCertificateStorageFiles(missingRoot, { projectRoot: path.join(parent, 'application') }));
  assert.equal(fs.existsSync(missingRoot), false);
});

test('inspects ordinary directory paths containing spaces, parentheses, and shell metacharacters', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-certificate-special-path-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const storageRoot = path.join(parent, "private storage (audit) $root & 'quoted';");
  fs.mkdirSync(storageRoot);
  assert.doesNotThrow(() => createCertificateStorage(storageRoot, {
    projectRoot: path.join(parent, 'application (preview) $app'),
  }));
});

for (const child of ['staging', 'objects']) {
  test(`rejects a file where the ${child} directory is expected`, t => {
    const { storageRoot, projectRoot } = makeStoragePaths(t);
    if (child === 'objects') fs.mkdirSync(path.join(storageRoot, 'staging'));
    fs.writeFileSync(path.join(storageRoot, child), 'not a directory');
    assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /directory|EEXIST|ENOTDIR/i);
  });
}

test('rejects staging symlinks that point outside the private root', t => {
  const { parent, storageRoot, projectRoot } = makeStoragePaths(t);
  const outside = path.join(parent, 'outside');
  fs.mkdirSync(outside);
  if (!createLinkOrSkip(t, outside, path.join(storageRoot, 'staging'), 'dir')) return;
  assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /staging|link|reparse|outside/i);
});

test('rejects objects symlinks that point outside the private root', t => {
  const { parent, storageRoot, projectRoot } = makeStoragePaths(t);
  const outside = path.join(parent, 'outside');
  fs.mkdirSync(outside);
  fs.mkdirSync(path.join(storageRoot, 'staging'));
  if (!createLinkOrSkip(t, outside, path.join(storageRoot, 'objects'), 'dir')) return;
  assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /objects|link|reparse|outside/i);
});

test('rejects child paths whose canonical target escapes the private root', t => {
  const { parent, storageRoot, projectRoot } = makeStoragePaths(t);
  const outside = path.join(parent, 'outside');
  fs.mkdirSync(outside);
  if (!createLinkOrSkip(t, outside, path.join(storageRoot, 'objects'), 'dir')) return;
  assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /objects|reparse|outside/i);
});

test('rechecks storage layout before later filesystem operations', async t => {
  const { parent, storageRoot, projectRoot } = makeStoragePaths(t);
  const storage = createCertificateStorage(storageRoot, { projectRoot });
  const outside = path.join(parent, 'outside');
  fs.mkdirSync(outside);
  const redirectedDirectory = path.join(storageRoot, 'objects');
  fs.rmdirSync(redirectedDirectory);
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  const linked = createLinkOrSkip(t, outside, redirectedDirectory, linkType);
  if (!linked) return;
  try {
    await assert.rejects(
      storage.openObject('00000000-0000-4000-8000-000000000000'),
      /objects|link|reparse|outside/i,
    );
  } finally {
    removeTestDirectoryLink(redirectedDirectory, linkType);
  }
});

for (const child of ['staging', 'objects']) {
  test(`rejects a Windows ${child} junction that points outside the private root`, t => {
    if (process.platform !== 'win32') return t.skip('Windows junction behavior requires Windows.');
    const { parent, storageRoot, projectRoot } = makeStoragePaths(t);
    const outside = path.join(parent, 'outside');
    fs.mkdirSync(outside);
    if (child === 'objects') fs.mkdirSync(path.join(storageRoot, 'staging'));
    if (!createLinkOrSkip(t, outside, path.join(storageRoot, child), 'junction')) return;
    assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /reparse|link|outside/i);
  });
}

test('rejects an in-root Windows junction using the reparse-point attribute', t => {
  if (process.platform !== 'win32') return t.skip('Windows junction behavior requires Windows.');
  const { storageRoot, projectRoot } = makeStoragePaths(t);
  const target = path.join(storageRoot, 'junction-target');
  fs.mkdirSync(target);
  if (!createLinkOrSkip(t, target, path.join(storageRoot, 'staging'), 'junction')) return;
  assert.throws(() => createCertificateStorage(storageRoot, { projectRoot }), /reparse|link/i);
});

for (const [label, originalname, mimetype, content] of fixtures) {
  test(`accepts a valid ${label.toUpperCase()} signature`, async t => {
    const { storage } = makeStorage(t);
    const file = writeStagedFile(storage, originalname, mimetype, content);
    const detected = await storage.validateStagedFile(file);
    assert.equal(detected.mimeType, mimetype);
    assert.equal(detected.size, content.length);
    await storage.cleanupStagedFile(file.filename);
  });
}

test('rejects extension, declared MIME, and actual content mismatches', async t => {
  const { storage } = makeStorage(t);
  const extensionMismatch = writeStagedFile(storage, 'proof.gif', 'image/png', fixtures[2][3]);
  await assert.rejects(storage.validateStagedFile(extensionMismatch), CertificateValidationError);

  const mimeMismatch = writeStagedFile(storage, 'proof.png', 'image/jpeg', fixtures[2][3]);
  await assert.rejects(storage.validateStagedFile(mimeMismatch), CertificateValidationError);

  const renamedPayload = writeStagedFile(storage, 'renamed.pdf', 'application/pdf', Buffer.from('not a PDF'));
  await assert.rejects(storage.validateStagedFile(renamedPayload), /content does not match/i);
});

test('rejects oversized files before promotion', async t => {
  const { storage } = makeStorage(t);
  const filename = storage.createStagingName();
  const filePath = path.join(storage.stagingDirectory, filename);
  fs.closeSync(fs.openSync(filePath, 'w'));
  fs.truncateSync(filePath, MAX_CERTIFICATE_SIZE + 1);
  await assert.rejects(storage.validateStagedFile({
    filename,
    originalname: 'large.pdf',
    mimetype: 'application/pdf',
    size: MAX_CERTIFICATE_SIZE + 1,
  }), /oversized/i);
});

test('promotes to a random opaque key and safely rejects traversal and legacy URLs', async t => {
  const { root, storage } = makeStorage(t);
  const file = writeStagedFile(storage, 'private-student-name.pdf', 'application/pdf', fixtures[0][3]);
  await storage.validateStagedFile(file);
  const key = await storage.promoteStagedFile(file.filename);
  assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.equal(key.includes('private-student-name'), false);
  assert.equal(fs.existsSync(path.join(root, 'private-certificates', 'staging', file.filename)), false);
  assert.ok(fs.existsSync(path.join(root, 'private-certificates', 'objects', key)));

  assert.equal(await storage.openObject('../../public/certificate.pdf'), null);
  assert.equal(await storage.openObject('/uploads/certificates/legacy.pdf'), null);
  assert.equal(await storage.cleanupStagedFile('../../public/certificate.pdf'), false);
  await storage.cleanupObject(key);
});

test('staged cleanup removes only the exact staged file, tolerates ENOENT and reports genuine failures', async t => {
  const { storage } = makeStorage(t);
  await storage.prepareStagingDirectory();
  const png = fixtures[2];

  // An already accepted certificate and another student's staged file.
  const accepted = writeStagedFile(storage, 'accepted.png', png[2], png[3]);
  await storage.validateStagedFile(accepted);
  const acceptedKey = storage.createObjectKey();
  await storage.promoteStagedFile(accepted.filename, acceptedKey);
  const other = writeStagedFile(storage, 'other.png', png[2], png[3]);
  const mine = writeStagedFile(storage, 'mine.png', png[2], png[3]);

  assert.equal(await storage.cleanupStagedFile(mine.filename), true);
  assert.equal(await storage.cleanupStagedFile(mine.filename), false, 'ENOENT on an already-removed file is not a failure');
  assert.equal(await storage.cleanupStagedFile('../' + acceptedKey), false, 'identifiers outside the staging root are refused');
  assert.equal(await storage.cleanupStagedFile(acceptedKey), false, 'an object key is not a staging id');

  const remaining = (await storage.inspectFiles()).map(file => `${file.area}:${file.name}`).sort();
  assert.deepEqual(remaining, [`objects:${acceptedKey}`, `staging:${other.filename}`].sort());

  // A genuine failure (an undeletable entry occupying the staging id) is thrown, not swallowed.
  const blocked = storage.createStagingName();
  fs.mkdirSync(path.join(storage.stagingDirectory, blocked));
  await assert.rejects(storage.cleanupStagedFile(blocked), error => typeof error.code === 'string');
});
