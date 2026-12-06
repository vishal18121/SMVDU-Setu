// Regression tests for runtime stabilization (mocked; no PostgreSQL required).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import pg from 'pg';

const serverDir = path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1'));
const repoRoot = path.resolve(serverDir, '..');
const read = relative => fs.readFileSync(path.join(repoRoot, relative), 'utf8');
const codeOnly = source => source.split('\n').filter(line => !line.trim().startsWith('//')).join('\n');

const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-runtime-stabilization-'));
const environmentKeys = ['JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD',
  'NODE_ENV', 'SMVDU_PRIVATE_STORAGE_DIR'];
const originalEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
const originalCwd = process.cwd();
const originalStatfs = fs.promises.statfs;
process.chdir(testRoot);
Object.assign(process.env, {
  JWT_SECRET: 'runtime-stabilization-test-secret', DB_HOST: '127.0.0.1', DB_PORT: '1',
  DB_NAME: 'runtime_stabilization_test', DB_USER: 'test', DB_PASSWORD: 'test', NODE_ENV: 'test',
  SMVDU_PRIVATE_STORAGE_DIR: path.join(testRoot, 'private-certificates'),
});
fs.promises.statfs = async () => ({ bsize: 4096n, bavail: (100n * 1024n ** 3n) / 4096n, blocks: (200n * 1024n ** 3n) / 4096n });

const signalListenersBefore = { SIGINT: process.listenerCount('SIGINT'), SIGTERM: process.listenerCount('SIGTERM') };
const originalPoolConnect = pg.Pool.prototype.connect;
const originalConsoleLog = console.log;
pg.Pool.prototype.connect = async () => ({ release() {} });
console.log = () => {};
let pool;
let certificateStorageCapacity;
try {
  ({ pool, certificateStorageCapacity } = await import('./index.js'));
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
  console.log = originalConsoleLog;
}
const metricsAtImport = certificateStorageCapacity.getMetrics();

after(async () => {
  try {
    await certificateStorageCapacity?.stop();
    await pool?.end();
  } finally {
    fs.promises.statfs = originalStatfs;
    process.chdir(originalCwd);
    for (const [key, value] of originalEnvironment) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(testRoot, { recursive: true, force: true });
  }
});

test('importing index.js does not start certificate capacity monitoring', () => {
  assert.equal(metricsAtImport.lastSampleAt, null, 'no volume sample may be taken during import');
  assert.equal(metricsAtImport.inventoryAt, null, 'no storage inventory may run during import');
  assert.equal(metricsAtImport.inventoryReady, false);
  assert.doesNotMatch(codeOnly(read('server/index.js')), /certificateStorageCapacity\.start\(/,
    'index.js must not call start() at module scope');
});

test('importing index.js under NODE_ENV=test registers no process signal handlers', () => {
  assert.equal(process.listenerCount('SIGINT'), signalListenersBefore.SIGINT);
  assert.equal(process.listenerCount('SIGTERM'), signalListenersBefore.SIGTERM);
});

test('explicit start initializes monitoring and stop shuts it down cleanly', async () => {
  await certificateStorageCapacity.start();
  assert.equal(certificateStorageCapacity.getMetrics().inventoryReady, true);
  await certificateStorageCapacity.stop();
  await assert.rejects(certificateStorageCapacity.reserve(),
    error => error.code === 'CERTIFICATE_CAPACITY_MANAGER_STOPPED');
});

test('both Vite server hooks start the capacity monitor through the shared mount helper', () => {
  const vite = read('vite.config.ts');
  assert.match(vite, /async function mountExpressApi[\s\S]*certificateStorageCapacity\.start\(\)/);
  assert.match(vite, /configureServer\(server\)\s*\{\s*await mountExpressApi\(server\.middlewares\)/);
  assert.match(vite, /configurePreviewServer\(server\)\s*\{\s*await mountExpressApi\(server\.middlewares\)/);
});

test('.env.example declares every startup-required variable with placeholder values', () => {
  const example = read('.env.example');
  const required = new Set([...read('server/index.js').matchAll(/requiredEnv\('([A-Z_]+)'\)/g)].map(match => match[1]));
  required.add('SMVDU_PRIVATE_STORAGE_DIR');
  for (const name of required)
    assert.match(example, new RegExp(`^${name}=\\S+`, 'm'), `${name} must be present with a placeholder`);
  assert.match(example, /^JWT_SECRET=replace_/m, 'JWT_SECRET must be a placeholder, never a real secret');
});

const bootstrap = read('server/migrations/00000_bootstrap_project_workflow_tables.sql');
const bootstrapCode = bootstrap.split('\n').filter(line => !line.trim().startsWith('--')).join('\n');
const tableBody = name => {
  const match = bootstrapCode.match(new RegExp(`CREATE TABLE IF NOT EXISTS public\\.${name} \\(([\\s\\S]*?)\\n\\);`));
  assert.ok(match, `${name} must be created with IF NOT EXISTS`);
  return match[1];
};
const columnNames = body => new Set(body.split('\n').map(line => line.trim().match(/^([a-z_0-9]+)\s/)?.[1]).filter(Boolean));

test('bootstrap migration is transactional, idempotent and non-destructive', () => {
  assert.doesNotMatch(bootstrap, /^\uFEFF/, 'no BOM, so psql parses the first statement');
  assert.match(bootstrapCode, /^\s*BEGIN;/m);
  assert.match(bootstrapCode, /COMMIT;\s*$/);
  assert.doesNotMatch(bootstrapCode, /\b(DROP|INSERT|UPDATE|DELETE|TRUNCATE)\b/i);
  assert.doesNotMatch(bootstrapCode, /CREATE TABLE (?!IF NOT EXISTS)/);
  assert.doesNotMatch(bootstrapCode, /ADD COLUMN (?!IF NOT EXISTS)/);
  assert.doesNotMatch(bootstrapCode, /project_form1_windows/, 'current code uses public.submission for windows');
});

test('Form-I base table plus existing migrations cover every column the live Form-I insert writes', () => {
  const source = read('server/projectMentorAllocation.js');
  const insert = source.match(/INSERT INTO public\.project_submission_form1\s*\(([\s\S]*?)\)\s*VALUES/);
  assert.ok(insert, 'live Form-I insert must exist');
  const written = insert[1].split(',').map(column => column.trim()).filter(Boolean);
  const migrated = new Set([...read('server/migrations/add_project_mentor_allocation.sql')
    .matchAll(/ADD COLUMN IF NOT EXISTS ([a-z_0-9]+)/g)].map(match => match[1]));
  const base = columnNames(tableBody('project_submission_form1'));
  for (const column of written)
    assert.ok(base.has(column) || migrated.has(column), `Form-I column ${column} has no schema source`);
  assert.ok(base.has('description'), 'description is written by the insert and required by the best-project preflight');
  assert.match(bootstrapCode, /ADD COLUMN IF NOT EXISTS description TEXT/, 'existing Form-I tables must gain description');
  assert.match(tableBody('project_submission_form1'), /session_year\s+INTEGER/, 'best-project preflight requires integer session_year');
  assert.doesNotMatch(tableBody('project_submission_form1'), /REFERENCES/, 'window_id holds a public.submission id; no invented FK');
});

test('Form-II base table matches the column definitions later migrations add', () => {
  const base = tableBody('project_submission_form2');
  assert.match(base, /entry_numbers\s+JSONB\s+NOT NULL DEFAULT '\[\]'::jsonb/);
  assert.match(base, /submitted_at\s+TIMESTAMPTZ\s+NOT NULL DEFAULT NOW\(\)/);
});
// ─── Migration ordering, mentor_table contract, environment documentation ────
const migrationDir = path.join(repoRoot, 'server', 'migrations');
const migrationFiles = fs.readdirSync(migrationDir).filter(name => name.endsWith('.sql')).sort();
const orderDoc = read('docs/project-workflow-migration-order.md');

test('bootstrap is first in lexical order and the only creator of the base project tables', () => {
  assert.equal(migrationFiles[0], '00000_bootstrap_project_workflow_tables.sql');
  for (const file of migrationFiles.slice(1)) {
    const sql = fs.readFileSync(path.join(migrationDir, file), 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /CREATE TABLE (IF NOT EXISTS )?public\.project_submission_form[12]\b/,
      `${file} must not create a base table the bootstrap owns`);
  }
});

test('migration order document lists every migration exactly once', () => {
  for (const file of migrationFiles) {
    const mentions = orderDoc.split(`\`${file}\``).length - 1;
    assert.ok(mentions >= 1, `${file} must appear in the order document`);
  }
  const ordered = [...orderDoc.matchAll(/^\d+\.\s+(.+)$/gm)].map(match => match[1]);
  const listed = ordered.flatMap(line => [...line.matchAll(/`([^`]+\.sql)`/g)].map(match => match[1]));
  for (const file of migrationFiles.filter(name => name !== 'add_internship_submission_window.sql'))
    assert.equal(listed.filter(name => name === file).length, 1, `${file} must be an ordered step exactly once`);
  assert.match(orderDoc, /exactly one\*\* of `add_project_submission_form2_details\.sql` or `expand_project_submission_form2_mentoring_fields\.sql`/);
});

test('every mentor_table column used by live SQL is in the documented contract, and none is invented in a migration', () => {
  const used = new Set();
  for (const file of ['server/projectMentorAllocation.js', 'server/bestProjects.js', 'server/index.js']) {
    for (const [sqlText] of read(file).matchAll(/`[^`]*public\.mentor_table[^`]*`/g)) {
      const aliases = [...sqlText.matchAll(/public\.mentor_table\s+(\w+)/g)]
        .map(match => match[1]).filter(alias => !/^(WHERE|LEFT|JOIN|ON|ORDER|GROUP|CROSS)$/i.test(alias));
      for (const alias of aliases)
        for (const match of sqlText.matchAll(new RegExp(`\\b${alias}\\.([a-z_]+)`, 'g'))) used.add(match[1]);
    }
  }
  assert.ok(used.size >= 4, 'expected the known mentor_table column references');
  for (const column of used)
    assert.match(orderDoc, new RegExp(`\\| \`${column}\` \\|`), `mentor_table.${column} must be documented`);
  for (const file of migrationFiles) {
    const sql = fs.readFileSync(path.join(migrationDir, file), 'utf8').replace(/--.*$/gm, '');
    assert.doesNotMatch(sql, /CREATE TABLE (IF NOT EXISTS )?public\.mentor_table\b/, 'mentor_table schema is not established; do not invent it');
  }
});

test('.env.example documents Windows storage setup and every operator switch', () => {
  const example = read('.env.example');
  assert.match(example, /%LOCALAPPDATA%/);
  assert.match(example, /OneDrive/);
  assert.match(example, /does not expand %VARS%/);
  assert.match(example, /takes precedence/);
  assert.match(example, /SMVDU_CERTIFICATE_ORPHAN_RECONCILIATION=1/);
});