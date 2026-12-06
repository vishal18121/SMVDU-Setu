/**
 * Database identity guard for the isolated end-to-end suites.
 *
 * Rules (fail closed):
 *  - Credentials come ONLY from E2E_* variables in the process environment or from
 *    the dedicated file `.env.e2e`. The shared `.env` is never read here, and no
 *    value is ever taken from DB_*, PG*, DATABASE_URL or JWT_* inherited from the shell.
 *  - Database must be exactly `smvdu_setu_e2e_test`, host must be local.
 *  - After connecting, the live session must report the same database, a local
 *    server address, the expected role, no superuser rights, and NO CONNECT
 *    privilege on the development database `smvdu_setu_db`. That privilege check is
 *    a catalog query run inside the test database; the development database is never opened.
 * No secret value is printed or returned in error messages.
 */
import fs from 'node:fs';
import path from 'node:path';

export const TEST_DB = 'smvdu_setu_e2e_test';
export const DEV_DB = 'smvdu_setu_db';
export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const LOCAL_ADDRS = new Set(['127.0.0.1', '::1']);
/** Role names that belong to the development/shared setup or are administrative. */
export const FORBIDDEN_ROLES = new Set(['smvdu_setu', 'postgres']);
export const ENV_FILE_NAME = '.env.e2e';
export const REQUIRED_KEYS = [
  'E2E_DB_HOST', 'E2E_DB_PORT', 'E2E_DB_NAME', 'E2E_DB_USER', 'E2E_DB_PASSWORD', 'E2E_JWT_SECRET',
];

export function parseEnvText(text) {
  const out = {};
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  }
  return out;
}

/** Reads E2E_* settings from process env (priority) and the dedicated .env.e2e file. */
export function readE2eSettings({ root = process.cwd(), env = process.env, file = path.join(root, ENV_FILE_NAME) } = {}) {
  if (path.basename(file) !== ENV_FILE_NAME) throw new Error(`Only ${ENV_FILE_NAME} may be used as the E2E credential file.`);
  const fromFile = fs.existsSync(file) ? parseEnvText(fs.readFileSync(file, 'utf8')) : {};
  const settings = {};
  for (const key of [...REQUIRED_KEYS, 'E2E_JWT_EXPIRES']) {
    const v = env[key] ?? fromFile[key];
    if (v !== undefined && String(v) !== '') settings[key] = String(v);
  }
  const missing = REQUIRED_KEYS.filter(k => !settings[k]);
  return { settings, missing, fileFound: fs.existsSync(file), file };
}

/** Static checks, run before any connection. Throws without echoing secret values. */
export function assertStaticIdentity(settings) {
  const missing = REQUIRED_KEYS.filter(k => !settings?.[k]);
  if (missing.length) throw new Error(`E2E configuration is incomplete. Missing: ${missing.join(', ')}.`);
  const name = settings.E2E_DB_NAME.trim();
  if (name === DEV_DB) throw new Error(`Refusing to run: E2E_DB_NAME is the development database ${DEV_DB}.`);
  if (name !== TEST_DB) throw new Error(`Refusing to run: E2E_DB_NAME must be exactly ${TEST_DB}.`);
  const host = settings.E2E_DB_HOST.trim().toLowerCase();
  if (!LOCAL_HOSTS.has(host)) throw new Error('Refusing to run: E2E_DB_HOST must be localhost, 127.0.0.1 or ::1.');
  const port = Number(settings.E2E_DB_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Refusing to run: E2E_DB_PORT is not a valid port.');
  if (FORBIDDEN_ROLES.has(settings.E2E_DB_USER.trim().toLowerCase())) {
    throw new Error('Refusing to run: E2E_DB_USER must be a dedicated E2E role, not the shared development or administrative role.');
  }
  return { host, port, database: name, user: settings.E2E_DB_USER.trim() };
}

/**
 * Live checks on a connected client (pg Client or PoolClient). Returns evidence with no secrets.
 */
export async function verifyLiveIdentity(client, settings) {
  const target = assertStaticIdentity(settings);
  const { rows: [r] } = await client.query(
    `SELECT current_database() AS db, current_user AS usr, host(inet_server_addr()) AS addr,
            COALESCE((SELECT rolsuper OR rolcreatedb OR rolcreaterole FROM pg_roles WHERE rolname = current_user), false) AS privileged,
            EXISTS (SELECT 1 FROM pg_database WHERE datname = $1) AS dev_exists,
            CASE WHEN EXISTS (SELECT 1 FROM pg_database WHERE datname = $1)
                 THEN has_database_privilege(current_user, $1, 'CONNECT') ELSE false END AS dev_connect`,
    [DEV_DB]);
  if (r.db === DEV_DB) throw new Error(`Connected to the development database ${DEV_DB}. Aborting.`);
  if (r.db !== TEST_DB) throw new Error(`Connected to ${r.db}; expected exactly ${TEST_DB}. Aborting.`);
  if (r.usr !== target.user) throw new Error('Connected role does not match E2E_DB_USER. Aborting.');
  if (r.addr !== null && !LOCAL_ADDRS.has(r.addr)) throw new Error(`Server address ${r.addr} is not local. Aborting.`);
  if (r.privileged) throw new Error('The E2E role has superuser, create-database or create-role rights. Use a plain role. Aborting.');
  if (r.dev_connect) throw new Error(`The E2E role is allowed to connect to ${DEV_DB}. Revoke CONNECT on it. Aborting.`);
  return {
    database: r.db, role: r.usr, serverAddress: r.addr ?? 'unix-socket', hostSetting: target.host, port: target.port,
    privilegedRole: r.privileged, devDatabaseExists: r.dev_exists, canConnectToDevDatabase: r.dev_connect,
  };
}

const STRIP = [/^DB_/, /^PG/, /^DATABASE_URL$/, /^JWT_/, /^SMVDU_(DEV_)?PRIVATE_STORAGE_DIR$/, /^E2E_PG_TEST$/];

/** Replaces every inherited database/JWT/storage variable with the isolated E2E values. */
export function applyE2eEnvironment(settings, env = process.env) {
  const target = assertStaticIdentity(settings);
  for (const key of Object.keys(env)) if (STRIP.some(re => re.test(key))) delete env[key];
  env.DB_HOST = target.host;
  env.DB_PORT = String(target.port);
  env.DB_NAME = target.database;
  env.DB_USER = target.user;
  env.DB_PASSWORD = settings.E2E_DB_PASSWORD;
  env.JWT_SECRET = settings.E2E_JWT_SECRET;
  env.JWT_EXPIRES = settings.E2E_JWT_EXPIRES || '30m';
  env.E2E_PG_TEST = '1';
  return target;
}