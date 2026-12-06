// MOCKED/unit tests for environment-separated certificate storage configuration.
// All paths are temp directories; no database and no real user directories.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CertificateStorageConfigError,
  DEFAULT_DEV_STORAGE_SOURCE,
  createConfiguredCertificateStorage,
  defaultDevelopmentStorageDirectory,
  resolveCertificateStorageConfig,
} from './certificateStorage.js';

function sandbox(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-storage-config-test-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const projectRoot = path.join(parent, 'application');
  fs.mkdirSync(path.join(projectRoot, 'public'), { recursive: true });
  fs.mkdirSync(path.join(projectRoot, 'dist'), { recursive: true });
  return { parent, projectRoot, logger: { info(line) { this.lines.push(line); }, lines: [] } };
}

test('MOCKED development: no variables set uses the per-user default and logs path, source, environment', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const env = { NODE_ENV: 'development', LOCALAPPDATA: path.join(parent, 'local') };
  const expected = defaultDevelopmentStorageDirectory(env, process.platform, parent);
  const config = resolveCertificateStorageConfig(env, { homedir: parent });
  assert.equal(config.source, DEFAULT_DEV_STORAGE_SOURCE);
  assert.equal(config.environment, 'development');
  // Create the real storage under the sandbox by pointing the default base at it.
  const envXdg = process.platform === 'win32'
    ? env
    : { NODE_ENV: 'development', XDG_STATE_HOME: path.join(parent, 'state') };
  const storage = createConfiguredCertificateStorage(envXdg, { projectRoot, logger });
  assert.ok(storage);
  assert.equal(logger.lines.length, 1);
  assert.match(logger.lines[0], /environment=development source=development default path=/);
  assert.ok(typeof expected === 'string' && path.isAbsolute(expected));
});

test('MOCKED development: default is per-user, absolute, and platform specific', () => {
  assert.equal(
    defaultDevelopmentStorageDirectory({ LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'win32', 'C:\\Users\\dev'),
    'C:\\Users\\dev\\AppData\\Local\\SMVDU-Setu\\dev-private-storage',
  );
  assert.equal(
    defaultDevelopmentStorageDirectory({}, 'win32', 'C:\\Users\\dev'),
    'C:\\Users\\dev\\AppData\\Local\\SMVDU-Setu\\dev-private-storage',
  );
  assert.equal(
    defaultDevelopmentStorageDirectory({ XDG_STATE_HOME: '/home/dev/state' }, 'linux', '/home/dev'),
    '/home/dev/state/smvdu-setu/dev-private-storage',
  );
  assert.equal(
    defaultDevelopmentStorageDirectory({}, 'linux', '/home/dev'),
    '/home/dev/.local/state/smvdu-setu/dev-private-storage',
  );
});

test('MOCKED development: SMVDU_DEV_PRIVATE_STORAGE_DIR takes precedence over SMVDU_PRIVATE_STORAGE_DIR', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const devDir = path.join(parent, 'dev-store');
  const machineDir = path.join(parent, 'machine-store');
  createConfiguredCertificateStorage({
    NODE_ENV: 'development',
    SMVDU_DEV_PRIVATE_STORAGE_DIR: devDir,
    SMVDU_PRIVATE_STORAGE_DIR: machineDir,
  }, { projectRoot, logger });
  assert.ok(fs.existsSync(path.join(devDir, 'objects')));
  assert.equal(fs.existsSync(machineDir), false);
  assert.match(logger.lines[0], /source=SMVDU_DEV_PRIVATE_STORAGE_DIR/);
});

test('MOCKED development: explicit SMVDU_PRIVATE_STORAGE_DIR is respected, not replaced by the default', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const explicit = path.join(parent, 'explicit-store');
  createConfiguredCertificateStorage({ NODE_ENV: 'development', SMVDU_PRIVATE_STORAGE_DIR: explicit },
    { projectRoot, logger });
  assert.ok(fs.existsSync(path.join(explicit, 'staging')));
  assert.match(logger.lines[0], /source=SMVDU_PRIVATE_STORAGE_DIR/);
});

test('MOCKED development: explicit but unwritable path fails clearly and is not replaced', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const blocker = path.join(parent, 'blocker');
  fs.writeFileSync(blocker, 'not a directory');
  const unwritable = path.join(blocker, 'private-storage');
  assert.throws(
    () => createConfiguredCertificateStorage(
      { NODE_ENV: 'development', SMVDU_PRIVATE_STORAGE_DIR: unwritable, LOCALAPPDATA: parent, XDG_STATE_HOME: parent },
      { projectRoot, logger },
    ),
    error => {
      assert.ok(error instanceof CertificateStorageConfigError);
      assert.match(error.message, /environment=development/);
      assert.match(error.message, /variable=SMVDU_PRIVATE_STORAGE_DIR/);
      assert.ok(error.message.includes(unwritable));
      assert.match(error.message, /SMVDU_DEV_PRIVATE_STORAGE_DIR/);
      assert.match(error.message, /unset SMVDU_PRIVATE_STORAGE_DIR/);
      assert.ok(error.cause, 'original error is preserved');
      return true;
    },
  );
  assert.equal(fs.existsSync(path.join(parent, 'SMVDU-Setu')), false, 'no default directory was created');
  assert.equal(logger.lines.length, 0);
});

test('MOCKED production: missing variable fails and does not fall back to a default', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const env = { NODE_ENV: 'production', LOCALAPPDATA: parent, XDG_STATE_HOME: parent, SMVDU_DEV_PRIVATE_STORAGE_DIR: path.join(parent, 'dev') };
  assert.throws(
    () => createConfiguredCertificateStorage(env, { projectRoot, logger }),
    error => {
      assert.ok(error instanceof CertificateStorageConfigError);
      assert.match(error.message, /environment=production/);
      assert.match(error.message, /variable=SMVDU_PRIVATE_STORAGE_DIR/);
      assert.match(error.message, /must be set/);
      assert.match(error.message, /No fallback/);
      return true;
    },
  );
  assert.deepEqual(fs.readdirSync(parent).sort(), ['application']);
  // Unset NODE_ENV is treated as production too.
  assert.throws(() => createConfiguredCertificateStorage({}, { projectRoot, logger }), /environment=production/);
});

test('MOCKED production: inaccessible path gives a clear error naming variable and path', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const blocker = path.join(parent, 'blocker');
  fs.writeFileSync(blocker, 'file');
  const bad = path.join(blocker, 'store');
  assert.throws(
    () => createConfiguredCertificateStorage({ NODE_ENV: 'production', SMVDU_PRIVATE_STORAGE_DIR: bad }, { projectRoot, logger }),
    error => {
      assert.match(error.message, /environment=production; variable=SMVDU_PRIVATE_STORAGE_DIR/);
      assert.ok(error.message.includes(bad));
      return true;
    },
  );
});

test('MOCKED test environment: uses only the given temp directory and logs nothing', t => {
  const { parent, projectRoot, logger } = sandbox(t);
  const dir = path.join(parent, 'isolated');
  createConfiguredCertificateStorage({ NODE_ENV: 'test', SMVDU_PRIVATE_STORAGE_DIR: dir }, { projectRoot, logger });
  assert.ok(fs.existsSync(path.join(dir, 'objects')));
  assert.equal(logger.lines.length, 0);
  assert.throws(() => createConfiguredCertificateStorage({ NODE_ENV: 'test' }, { projectRoot, logger }), /environment=test/);
});

test('MOCKED security: storage inside public, dist or the project root is rejected in every environment', t => {
  const { projectRoot, logger } = sandbox(t);
  for (const environment of ['development', 'production', 'test']) {
    for (const variable of ['SMVDU_PRIVATE_STORAGE_DIR', 'SMVDU_DEV_PRIVATE_STORAGE_DIR']) {
      if (environment !== 'development' && variable === 'SMVDU_DEV_PRIVATE_STORAGE_DIR') continue;
      for (const inside of [
        path.join(projectRoot, 'public', 'uploads'),
        path.join(projectRoot, 'dist', 'store'),
        path.join(projectRoot, 'private'),
        projectRoot,
      ]) {
        assert.throws(
          () => createConfiguredCertificateStorage({ NODE_ENV: environment, [variable]: inside }, { projectRoot, logger }),
          error => error instanceof CertificateStorageConfigError && /cannot be inside/.test(error.message),
          `${environment}/${variable}/${inside}`,
        );
        assert.equal(fs.existsSync(path.join(inside, 'objects')), false);
      }
    }
  }
});

test('MOCKED security: relative and blank values are not accepted', t => {
  const { projectRoot, logger } = sandbox(t);
  assert.throws(
    () => createConfiguredCertificateStorage({ NODE_ENV: 'development', SMVDU_DEV_PRIVATE_STORAGE_DIR: 'relative/dir' }, { projectRoot, logger }),
    /variable=SMVDU_DEV_PRIVATE_STORAGE_DIR.*must be an absolute path/,
  );
  // A blank dev variable counts as unset and falls through to the shared variable.
  const config = resolveCertificateStorageConfig({ NODE_ENV: 'development', SMVDU_DEV_PRIVATE_STORAGE_DIR: '  ', SMVDU_PRIVATE_STORAGE_DIR: path.resolve('x') });
  assert.equal(config.source, 'SMVDU_PRIVATE_STORAGE_DIR');
});
