// Read-only TLS smoke test for the staging (Neon) PostgreSQL database.
//
// Usage:
//   1. Create `.env.staging` (ignored by git via `.env*`) with the Neon values:
//        DB_HOST=ep-xxx.region.aws.neon.tech
//        DB_PORT=5432
//        DB_NAME=...
//        DB_USER=...
//        DB_PASSWORD=...
//        DB_SSL=true
//   2. Run: node --env-file=.env.staging server/scripts/neon-tls-smoke.mjs
//
// Neon requires TLS and SNI; pg sets the TLS servername from `host` when it is a name.
// The script refuses (exit 2) before connecting if DB_SSL is not true, or if the target
// is a local/private host or a local development/test database. It only runs read-only
// statements inside BEGIN READ ONLY ... ROLLBACK. Exit codes: 0 ok, 1 failure, 2 refused.
//
// Pass/fail is decided by the client-side TLS socket of the established connection
// (encrypted, certificate authorized, no authorization error). pg_stat_ssl is reported
// for information only: on Neon "-pooler" hosts it describes the pooler's backend
// session, not this machine's connection, so it can be false on a correctly encrypted link.

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readDatabaseSslOption } from '../databaseSsl.js';

const PROTECTED_DATABASES = new Set(['smvdu_setu_db', 'smvdu_setu_e2e_test']);

function refuse(reason) {
  console.error(`[neon-tls-smoke] Refused: ${reason}`);
  process.exit(2);
}

function isLocalOrPrivateHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h === '::1' || h === '0.0.0.0') return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function describeAuthorizationError(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') return value;
  return String(value.code || value.message || value);
}

// Decides the result from the client-side socket only. Exported for tests.
export function evaluateClientTls(socket) {
  const encrypted = socket?.encrypted === true;
  const authorized = socket?.authorized === true;
  const authorizationError = describeAuthorizationError(socket?.authorizationError);
  const protocol = encrypted && typeof socket.getProtocol === 'function' ? socket.getProtocol() : null;
  const cipher = encrypted && typeof socket.getCipher === 'function' ? socket.getCipher()?.name ?? null : null;
  const problems = [];
  if (!encrypted) problems.push('the connection is not encrypted');
  if (!authorized) problems.push('the server certificate was not verified');
  if (authorizationError) problems.push(`certificate authorization error: ${authorizationError}`);
  return { ok: problems.length === 0, encrypted, authorized, authorizationError, protocol, cipher, problems };
}

async function main() {
  // ---- Refusal checks (no connection is created before all of them pass) ----
  let ssl;
  try {
    ssl = readDatabaseSslOption(process.env);
  } catch (err) {
    console.error(`[neon-tls-smoke] ${err.message}`);
    process.exit(2);
  }
  if (!ssl) refuse('DB_SSL must be "true" for the smoke test.');

  const host = (process.env.DB_HOST || '').trim();
  const database = (process.env.DB_NAME || '').trim();
  if (!host) refuse('DB_HOST is empty.');
  if (isLocalOrPrivateHost(host)) refuse(`DB_HOST "${host}" is a local or private address.`);
  if (PROTECTED_DATABASES.has(database.toLowerCase())) {
    refuse(`DB_NAME "${database}" is a local development/test database.`);
  }

  // ---- Connection (read-only) ----
  const client = new pg.Client({
    host,
    port: Number(process.env.DB_PORT) || 5432,
    database,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    ssl,
    connectionTimeoutMillis: 10000,
  });

  let exitCode = 0;
  try {
    await client.connect();
    // The socket pg uses after the SSLRequest upgrade (a tls.TLSSocket when TLS is active).
    const clientTls = evaluateClientTls(client.connection?.stream);
    await client.query('BEGIN READ ONLY');
    const info = (
      await client.query('SELECT version() AS version, current_database() AS database')
    ).rows[0];
    const tls = (
      await client.query(
        'SELECT ssl, version AS tls_version, cipher FROM pg_stat_ssl WHERE pid = pg_backend_pid()',
      )
    ).rows[0];
    await client.query('ROLLBACK');

    console.log(`host:        ${host}`);
    console.log(`database:    ${info.database}`);
    console.log(`server:      ${String(info.version).split('\n')[0]}`);
    console.log(`client tls:  encrypted=${clientTls.encrypted} authorized=${clientTls.authorized} authorizationError=${clientTls.authorizationError ?? 'none'}`);
    console.log(`protocol:    ${clientTls.protocol}`);
    console.log(`cipher:      ${clientTls.cipher}`);
    console.log(`pg_stat_ssl: ssl=${tls?.ssl} version=${tls?.tls_version} cipher=${tls?.cipher} (informational; false is expected behind a connection pooler)`);
    if (!clientTls.ok) {
      console.error(`[neon-tls-smoke] FAIL: ${clientTls.problems.join('; ')}.`);
      exitCode = 1;
    } else {
      console.log('[neon-tls-smoke] OK');
    }
  } catch (err) {
    console.error(
      `[neon-tls-smoke] FAIL: ${err?.code || 'ERROR'} ${String(err?.message || '').slice(0, 200)}`,
    );
    exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
  process.exit(exitCode);
}

// Run only when executed directly, so tests can import evaluateClientTls without connecting.
const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : '';
if (invokedPath && invokedPath.toLowerCase() === fileURLToPath(import.meta.url).toLowerCase()) {
  await main();
}
