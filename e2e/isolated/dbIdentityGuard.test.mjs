import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TEST_DB, DEV_DB, REQUIRED_KEYS, readE2eSettings, assertStaticIdentity, verifyLiveIdentity, applyE2eEnvironment,
} from './dbIdentityGuard.mjs';

const good = {
  E2E_DB_HOST: 'localhost', E2E_DB_PORT: '5432', E2E_DB_NAME: TEST_DB,
  E2E_DB_USER: 'smvdu_e2e', E2E_DB_PASSWORD: 'x-not-real', E2E_JWT_SECRET: 'y-not-real',
};
const fakeClient = (row) => ({ query: async () => ({ rows: [{
  db: TEST_DB, usr: 'smvdu_e2e', addr: '127.0.0.1', privileged: false, dev_exists: true, dev_connect: false, ...row }] }) });

test('static: accepts the isolated E2E target', () => {
  const t = assertStaticIdentity(good);
  assert.equal(t.database, TEST_DB);
  assert.equal(t.host, 'localhost');
});
test('static: rejects the development database', () => {
  assert.throws(() => assertStaticIdentity({ ...good, E2E_DB_NAME: DEV_DB }), /development database smvdu_setu_db/);
});
test('static: rejects any other database name', () => {
  assert.throws(() => assertStaticIdentity({ ...good, E2E_DB_NAME: 'smvdu_setu_e2e_test2' }), /exactly smvdu_setu_e2e_test/);
});
test('static: rejects non-local hosts', () => {
  for (const host of ['db.example.com', '10.0.0.5', '192.168.1.2', '']) {
    assert.throws(() => assertStaticIdentity({ ...good, E2E_DB_HOST: host }), /E2E_DB_HOST|incomplete/);
  }
});
test('static: rejects the shared dev role and admin role', () => {
  for (const u of ['smvdu_setu', 'SMVDU_SETU', 'postgres']) {
    assert.throws(() => assertStaticIdentity({ ...good, E2E_DB_USER: u }), /dedicated E2E role/);
  }
});
test('static: names every missing key and never prints values', () => {
  try { assertStaticIdentity({}); assert.fail('should throw'); } catch (e) {
    for (const k of REQUIRED_KEYS) assert.ok(e.message.includes(k), k);
  }
  try { assertStaticIdentity({ ...good, E2E_DB_NAME: DEV_DB }); } catch (e) {
    assert.ok(!e.message.includes('x-not-real') && !e.message.includes('y-not-real'));
  }
});
test('live: accepts a session on the isolated database', async () => {
  const ev = await verifyLiveIdentity(fakeClient({}), good);
  assert.equal(ev.database, TEST_DB);
  assert.equal(ev.canConnectToDevDatabase, false);
});
test('live: rejects a session connected to smvdu_setu_db', async () => {
  await assert.rejects(verifyLiveIdentity(fakeClient({ db: DEV_DB }), good), /development database/);
});
test('live: rejects a different database, remote address, wrong role', async () => {
  await assert.rejects(verifyLiveIdentity(fakeClient({ db: 'other' }), good), /expected exactly/);
  await assert.rejects(verifyLiveIdentity(fakeClient({ addr: '10.1.2.3' }), good), /not local/);
  await assert.rejects(verifyLiveIdentity(fakeClient({ usr: 'someone_else' }), good), /does not match/);
});
test('live: rejects a privileged role and a role that can connect to the dev database', async () => {
  await assert.rejects(verifyLiveIdentity(fakeClient({ privileged: true }), good), /superuser/);
  await assert.rejects(verifyLiveIdentity(fakeClient({ dev_connect: true }), good), /Revoke CONNECT/);
});
test('live: unix-socket connections (null address) are allowed', async () => {
  const ev = await verifyLiveIdentity(fakeClient({ addr: null }), good);
  assert.equal(ev.serverAddress, 'unix-socket');
});
test('settings: only .env.e2e is accepted and the shared .env is never read', () => {
  assert.throws(() => readE2eSettings({ file: path.join(os.tmpdir(), '.env') }), /Only \.env\.e2e/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.writeFileSync(path.join(dir, '.env'), 'E2E_DB_NAME=smvdu_setu_db\nDB_USER=smvdu_setu\n');
  const r = readE2eSettings({ root: dir, env: {} });
  assert.equal(r.fileFound, false);
  assert.deepEqual(r.missing, REQUIRED_KEYS);
  fs.rmSync(dir, { recursive: true, force: true });
});
test('settings: process E2E_* wins over the file, file values are used when absent', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-'));
  fs.writeFileSync(path.join(dir, '.env.e2e'), Object.entries(good).map(([k, v]) => `${k}=${v}`).join('\n'));
  const r = readE2eSettings({ root: dir, env: { E2E_DB_PORT: '6543' } });
  assert.equal(r.missing.length, 0);
  assert.equal(r.settings.E2E_DB_PORT, '6543');
  assert.equal(r.settings.E2E_DB_USER, 'smvdu_e2e');
  fs.rmSync(dir, { recursive: true, force: true });
});
test('apply: replaces inherited dev DB_*/PG*/JWT_*/storage variables', () => {
  const env = { DB_NAME: DEV_DB, DB_USER: 'smvdu_setu', DB_PASSWORD: 'dev', PGDATABASE: DEV_DB, DATABASE_URL: 'postgres://x', JWT_SECRET: 'dev',
    SMVDU_PRIVATE_STORAGE_DIR: 'C:/real', SMVDU_DEV_PRIVATE_STORAGE_DIR: 'C:/real2', KEEP: '1' };
  applyE2eEnvironment(good, env);
  assert.equal(env.DB_NAME, TEST_DB);
  assert.equal(env.DB_USER, 'smvdu_e2e');
  assert.equal(env.JWT_SECRET, 'y-not-real');
  assert.equal(env.PGDATABASE, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.SMVDU_PRIVATE_STORAGE_DIR, undefined);
  assert.equal(env.SMVDU_DEV_PRIVATE_STORAGE_DIR, undefined);
  assert.equal(env.E2E_PG_TEST, '1');
  assert.equal(env.KEEP, '1');
});
test('apply: refuses the development database even if called directly', () => {
  assert.throws(() => applyE2eEnvironment({ ...good, E2E_DB_NAME: DEV_DB }, {}), /development database/);
});