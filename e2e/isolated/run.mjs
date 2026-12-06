#!/usr/bin/env node
/**
 * Isolated E2E runner. Usage:
 *   node e2e/isolated/run.mjs check        verify configuration + live database identity, then stop
 *   node e2e/isolated/run.mjs playwright   check, then run the Playwright suite (extra args are passed on)
 *   node e2e/isolated/run.mjs postgres     check, then run the real-PostgreSQL node:test suites serially
 *
 * Exit codes: 0 ok, 2 configuration missing or rejected (BLOCKED), 3 database unreachable (BLOCKED), other = test failures.
 * Credentials come only from E2E_* variables / .env.e2e. The shared .env is never read.
 * The development database is never opened: the live check runs inside the test database.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readE2eSettings, assertStaticIdentity, applyE2eEnvironment, verifyLiveIdentity, ENV_FILE_NAME, TEST_DB } from './dbIdentityGuard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [mode = 'check', ...rest] = process.argv.slice(2);
const fail = (code, msg) => { console.error(msg); process.exit(code); };

const { settings, missing, fileFound } = readE2eSettings({ root: ROOT });
if (missing.length) {
  fail(2, `BLOCKED: isolated E2E credentials are missing.\n  Missing: ${missing.join(', ')}\n  ${ENV_FILE_NAME} ${fileFound ? 'exists but lacks these keys' : 'was not found'} in ${ROOT}.\n  Copy .env.e2e.example to ${ENV_FILE_NAME} and fill in a dedicated role for ${TEST_DB}. The shared .env is intentionally not used.`);
}
let target;
try { target = assertStaticIdentity(settings); } catch (e) { fail(2, `REJECTED: ${e.message}`); }
applyE2eEnvironment(settings, process.env);

const client = new pg.Client({ host: target.host, port: target.port, database: target.database, user: target.user, password: settings.E2E_DB_PASSWORD, connectionTimeoutMillis: 5000 });
let evidence;
try {
  await client.connect();
  evidence = await verifyLiveIdentity(client, settings);
} catch (e) {
  const code = e.code ? ` (${e.code})` : '';
  const guardRejection = /Aborting|Refusing/.test(e.message);
  await client.end().catch(() => {});
  fail(guardRejection ? 2 : 3, `${guardRejection ? 'REJECTED' : 'BLOCKED: cannot reach the isolated test database'}: ${e.message}${code}`);
}
await client.end();
fs.mkdirSync(path.join(ROOT, 'test-results'), { recursive: true });
const record = { checkedAt: new Date().toISOString(), ...evidence };
fs.writeFileSync(path.join(ROOT, 'test-results', 'e2e-identity.json'), JSON.stringify(record, null, 2));
console.log('[e2e-identity] OK', JSON.stringify(record));
if (mode === 'check') process.exit(0);

function run(args) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: process.env, stdio: 'inherit', windowsHide: true });
    child.on('exit', code => resolve(code ?? 1));
  });
}
if (mode === 'playwright') process.exit(await run([path.join('node_modules', '@playwright', 'test', 'cli.js'), 'test', ...rest]));
if (mode === 'postgres') {
  const files = fs.readdirSync(path.join(ROOT, 'server')).filter(f => f.endsWith('.test.js'))
    .filter(f => /e2eTestSupport/.test(fs.readFileSync(path.join(ROOT, 'server', f), 'utf8'))).sort()
    .map(f => path.join('server', f));
  process.exit(await run(['--test', '--test-concurrency=1', '--test-timeout=120000', ...files, ...rest]));
}
fail(2, `Unknown mode ${mode}`);