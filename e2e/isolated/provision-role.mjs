#!/usr/bin/env node
/**
 * Provisions the dedicated E2E role for smvdu_setu_e2e_test.
 *
 *   node e2e/isolated/provision-role.mjs            inspect only (default): ACLs, effective privileges, plan
 *   node e2e/isolated/provision-role.mjs --apply    create/alter the E2E role; grant DML and transfer ownership of public-schema
 *                                                   objects INSIDE smvdu_setu_e2e_test only (needed for TRUNCATE ... RESTART IDENTITY)
 *   ... --revoke-public-connect-on-dev --approved   (separate, explicit) change the development database ACL; see below
 *
 * Needs a PostgreSQL administrator, supplied ONLY through E2E_ADMIN_HOST, E2E_ADMIN_PORT, E2E_ADMIN_USER, E2E_ADMIN_PASSWORD.
 * It never reads the shared .env and never opens smvdu_setu_db (ACLs are read from the shared catalog through the `postgres` maintenance database).
 * The role name and password come from .env.e2e / E2E_* (generated locally; never printed).
 *
 * Development database ACL: PostgreSQL has no DENY CONNECT. A new role can connect to smvdu_setu_db whenever PUBLIC holds CONNECT on it,
 * which is the default. The only way to stop that is REVOKE CONNECT FROM PUBLIC on smvdu_setu_db, preceded by explicit grants to every role
 * that relies on PUBLIC today. That changes the development database ACL, so it is never done without --revoke-public-connect-on-dev AND --approved,
 * and the inspect step prints which roles would need an explicit grant.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { readE2eSettings, assertStaticIdentity, DEV_DB, TEST_DB } from './dbIdentityGuard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = new Set(process.argv.slice(2));
const apply = args.has('--apply');
const revokeDev = args.has('--revoke-public-connect-on-dev');
const need = ['E2E_ADMIN_HOST', 'E2E_ADMIN_PORT', 'E2E_ADMIN_USER', 'E2E_ADMIN_PASSWORD'].filter(k => !process.env[k]);
if (need.length) { console.error(`BLOCKED: administrator credentials not provided. Missing: ${need.join(', ')}.`); process.exit(2); }
if (!['localhost', '127.0.0.1', '::1'].includes(process.env.E2E_ADMIN_HOST.toLowerCase())) { console.error('Refusing: E2E_ADMIN_HOST must be local.'); process.exit(2); }
const { settings, missing } = readE2eSettings({ root: ROOT });
if (missing.length) { console.error(`BLOCKED: .env.e2e incomplete. Missing: ${missing.join(', ')}`); process.exit(2); }
const target = assertStaticIdentity(settings);
const role = target.user;
const qi = s => '"' + String(s).replace(/"/g, '""') + '"';
const connect = database => new pg.Client({ host: process.env.E2E_ADMIN_HOST, port: Number(process.env.E2E_ADMIN_PORT), user: process.env.E2E_ADMIN_USER, password: process.env.E2E_ADMIN_PASSWORD, database, connectionTimeoutMillis: 5000 });

const admin = connect('postgres'); // maintenance database, never the development database
await admin.connect();
const dbs = (await admin.query(`SELECT datname, pg_catalog.pg_get_userbyid(datdba) AS owner, datacl::text AS acl FROM pg_database WHERE datname IN ($1,$2)`, [DEV_DB, TEST_DB])).rows;
const publicConnectOnDev = (await admin.query(`SELECT EXISTS (SELECT 1 FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a WHERE d.datname=$1 AND a.grantee=0 AND a.privilege_type='CONNECT') AS v`, [DEV_DB])).rows[0].v;
const explicitConnect = (await admin.query(`SELECT r.rolname FROM pg_database d, aclexplode(COALESCE(d.datacl, acldefault('d', d.datdba))) a JOIN pg_roles r ON r.oid=a.grantee WHERE d.datname=$1 AND a.privilege_type='CONNECT' ORDER BY 1`, [DEV_DB])).rows.map(r => r.rolname);
const roleRow = (await admin.query(`SELECT rolsuper, rolcreatedb, rolcreaterole, rolcanlogin FROM pg_roles WHERE rolname=$1`, [role])).rows[0];
console.log('[inspect] databases:', JSON.stringify(dbs.map(d => ({ db: d.datname, owner: d.owner, acl: d.acl }))));
console.log('[inspect] PUBLIC holds CONNECT on development database:', publicConnectOnDev);
console.log('[inspect] roles with explicit CONNECT on development database:', explicitConnect.join(', ') || '(none)');
console.log('[inspect] E2E role exists:', Boolean(roleRow), roleRow ? JSON.stringify(roleRow) : '');
if (!dbs.find(d => d.datname === TEST_DB)) { console.error(`BLOCKED: ${TEST_DB} does not exist. Create it with server/scripts/e2eTestDatabase.mjs first.`); await admin.end(); process.exit(3); }
if (publicConnectOnDev) {
  console.log('[impact] The E2E role will be able to connect to the development database while PUBLIC holds CONNECT on it. The live guard rejects that. Revoking PUBLIC CONNECT affects every role that does not hold an explicit CONNECT grant (any other application or tool login). It is NOT done unless --revoke-public-connect-on-dev --approved is given.');
}
if (!apply && !revokeDev) { await admin.end(); console.log('Inspect only. Re-run with --apply to create the role.'); process.exit(0); }

if (apply) {
  const pw = settings.E2E_DB_PASSWORD;
  const lit = s => "'" + String(s).replace(/'/g, "''") + "'";
  if (roleRow) await admin.query(`ALTER ROLE ${qi(role)} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(pw)}`);
  else await admin.query(`CREATE ROLE ${qi(role)} WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD ${lit(pw)}`);
  await admin.query(`GRANT CONNECT, TEMPORARY ON DATABASE ${qi(TEST_DB)} TO ${qi(role)}`);
  await admin.end();
  const inner = connect(TEST_DB); await inner.connect(); // the isolated database only
  // Some suites create and drop tables to test missing-schema behaviour, so CREATE on the test database's public schema is needed.
  await inner.query(`GRANT USAGE, CREATE ON SCHEMA public TO ${qi(role)}`);
  await inner.query(`GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public TO ${qi(role)}`);
  await inner.query(`GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ${qi(role)}`);
  await inner.query(`GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO ${qi(role)}`);
  await inner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON TABLES TO ${qi(role)}`);
  await inner.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO ${qi(role)}`);
  // The suites reset data with TRUNCATE ... RESTART IDENTITY, which PostgreSQL allows only to a sequence's owner.
  // Ownership is therefore transferred for objects in the public schema of the TEST database only
  // (tables, sequences, views, functions, types). No database, schema or cluster ownership is given.
  const objs = (await inner.query(`
    SELECT CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END AS kind,
           quote_ident(n.nspname) || '.' || quote_ident(c.relname) AS name
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m') OR (n.nspname = 'public' AND c.relkind = 'S' AND NOT EXISTS (
           SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a','i')))
     ORDER BY 1, 2`)).rows;
  for (const o of objs) await inner.query(`ALTER ${o.kind} ${o.name} OWNER TO ${qi(role)}`);
  const fns = (await inner.query(`SELECT p.oid::regprocedure::text AS sig, p.prokind FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')`)).rows;
  for (const f of fns) await inner.query(`ALTER ${f.prokind === 'p' ? 'PROCEDURE' : 'FUNCTION'} ${f.sig} OWNER TO ${qi(role)}`);
  const types = (await inner.query(`SELECT quote_ident(n.nspname) || '.' || quote_ident(t.typname) AS name FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'public' AND t.typtype IN ('e','d','c') AND (t.typtype <> 'c' OR EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'c'))`)).rows;
  for (const ty of types) await inner.query(`ALTER TYPE ${ty.name} OWNER TO ${qi(role)}`);
  await inner.end();
  console.log('[apply] role created/updated inside', TEST_DB, 'only: owns', objs.length, 'relations,', fns.length, 'functions,', types.length, 'types in public, plus USAGE and CREATE on its public schema. No database ownership and no cluster rights (no SUPERUSER, CREATEDB, CREATEROLE).');
  if (!revokeDev) process.exit(0);
}
if (revokeDev) {
  if (!args.has('--approved')) { console.error('Refusing: changing the development database ACL needs --approved.'); process.exit(2); }
  const a2 = apply ? connect('postgres') : admin; if (apply) await a2.connect();
  for (const r of explicitConnect.filter(n => n !== role)) console.log('[keep] explicit CONNECT retained for', r);
  const holders = (await a2.query(`SELECT rolname FROM pg_roles WHERE rolcanlogin AND rolname <> $1 AND rolname !~ '^pg_' ORDER BY 1`, [role])).rows.map(r => r.rolname);
  for (const h of holders) await a2.query(`GRANT CONNECT ON DATABASE ${qi(DEV_DB)} TO ${qi(h)}`); // preserve existing access explicitly
  await a2.query(`REVOKE CONNECT ON DATABASE ${qi(DEV_DB)} FROM PUBLIC`);
  console.log('[apply] PUBLIC CONNECT revoked on development database; explicit CONNECT granted to:', holders.join(', '));
  await a2.end();
}