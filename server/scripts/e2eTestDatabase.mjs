#!/usr/bin/env node
/**
 * Creates the isolated end-to-end test database `smvdu_setu_e2e_test`.
 *
 * Usage (credentials come from the environment, never from this script):
 *   node --env-file=.env server/scripts/e2eTestDatabase.mjs \
 *     [--source-db <dev db name, default $DB_NAME>] --target-db smvdu_setu_e2e_test
 *
 * Steps: drop the test DB (if present) -> create it -> copy the schema of the
 * source DB (no data) -> apply migrations 20261128_001, 20261201_001..004,
 * 20261202_001..003 and 20261203_001 (project schedule) to the test DB only.
 *
 * Opt-out: every file in MIGRATION_FILES is applied by default. To stop after a
 * given file (e.g. rebuild with 20261201_001..004 only) pass `--upto 20261201_004`
 * or set SMVDU_E2E_MIGRATIONS_UPTO=20261201_004. The value is a file name or a
 * unique file-name prefix; an unknown value aborts before any database is touched.
 * The --upto argument wins over the environment variable.
 *
 * Safety rules enforced here:
 *  - The only database that may be created, dropped or migrated is TEST_DB_NAME,
 *    on a local host (localhost, 127.0.0.1, ::1). assertSafeTarget() runs before
 *    every CREATE/DROP DATABASE and before every migration is applied.
 *  - The source DB is opened read-only (default_transaction_read_only = on,
 *    BEGIN READ ONLY) and every statement sent to it is checked against a
 *    read-only allow-list. It must never equal the target.
 *  - DB_HOST / DB_PORT / DB_USER / DB_PASSWORD are read from process.env and are
 *    never printed. This script never reads or writes .env.
 *
 * Schema copy: pg_dump + psql are used when both are on PATH. Otherwise the
 * schema is rebuilt from read-only catalog queries (enums, extensions,
 * sequences, functions, tables, PK/unique/check constraints, indexes, foreign
 * keys, triggers). Objects the catalog path cannot reproduce are reported.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';

const { Client } = pg;

export const TEST_DB_NAME = 'smvdu_setu_e2e_test';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const ADMIN_DB = 'postgres';
const MIGRATION_FILES = [
  '20261128_001_project_schedule_notification_idempotency.sql',
  '20261201_001_internship_form_publication.sql',
  '20261201_002_internship_form2_session_identity.sql',
  '20261201_003_project_form_publication.sql',
  '20261201_004_project_form2_team_session_unique.sql',
  '20261202_001_project_panel_team_assignments.sql',
  '20261202_002_best_project_selections.sql',
  '20261202_003_mentor_allocation_cap_guard.sql',
  '20261203_001_project_schedule_five_events.sql',
];
const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
);

export function selectMigrationFiles(upto = process.env.SMVDU_E2E_MIGRATIONS_UPTO) {
  const key = String(upto ?? '').trim();
  if (!key) return [...MIGRATION_FILES];
  const matches = MIGRATION_FILES.filter((f) => f === key || f.startsWith(key));
  if (matches.length !== 1) {
    throw new Error(`Unknown or ambiguous migration limit: ${key}`);
  }
  return MIGRATION_FILES.slice(0, MIGRATION_FILES.indexOf(matches[0]) + 1);
}

export function assertSafeTarget(databaseName, host) {
  if (databaseName !== TEST_DB_NAME) {
    throw new Error(`Refusing to touch database other than ${TEST_DB_NAME}.`);
  }
  if (!LOCAL_HOSTS.has(String(host ?? '').trim().toLowerCase())) {
    throw new Error('Refusing to run: DB_HOST must be localhost, 127.0.0.1 or ::1.');
  }
}

function getConnectionBase() {
  const host = process.env.DB_HOST || 'localhost';
  const port = Number(process.env.DB_PORT || 5432);
  const user = process.env.DB_USER;
  const password = process.env.DB_PASSWORD;
  if (!LOCAL_HOSTS.has(host.trim().toLowerCase())) {
    throw new Error('Refusing to run: DB_HOST must be localhost, 127.0.0.1 or ::1.');
  }
  if (!user) throw new Error('DB_USER is not set.');
  return { host, port, user, password };
}

function sanitize(message) {
  let text = String(message ?? '');
  const pw = process.env.DB_PASSWORD;
  if (pw) text = text.split(pw).join('***');
  return text;
}

const qi = (name) => `"${String(name).replace(/"/g, '""')}"`;
const qs = (value) => `'${String(value).replace(/'/g, "''")}'`;
const qNum = (value) => {
  const text = String(value);
  if (!/^-?\d+$/.test(text)) throw new Error(`Unexpected non-numeric catalog value: ${text}`);
  return text;
};

// ---------------------------------------------------------------------------
// Read-only source access
// ---------------------------------------------------------------------------

const READ_ONLY_STATEMENT =
  /^\s*(select|with|show|begin\s+read\s+only|rollback|set\s+default_transaction_read_only\s*=\s*on)\b/i;

async function openSource(base, sourceDb) {
  const client = new Client({ ...base, database: sourceDb });
  await client.connect();
  const rawQuery = client.query.bind(client);
  const guarded = {
    async query(text, params) {
      const sql = typeof text === 'string' ? text : text?.text;
      if (typeof sql !== 'string' || !READ_ONLY_STATEMENT.test(sql)) {
        throw new Error('Blocked: only read-only statements may be sent to the source database.');
      }
      if (/\b(insert|update|delete|truncate|alter|create|drop|grant|revoke|copy)\b/i.test(sql.replace(/'[^']*'/g, "''")) && !/^\s*(select|with)\b/i.test(sql)) {
        throw new Error('Blocked: write keyword in statement sent to the source database.');
      }
      return rawQuery(text, params);
    },
    end: () => client.end(),
  };
  await guarded.query('SET default_transaction_read_only = on');
  await guarded.query('BEGIN READ ONLY');
  const ro = await guarded.query('SHOW transaction_read_only');
  if (ro.rows[0].transaction_read_only !== 'on') {
    await client.end();
    throw new Error('Source connection is not read-only; aborting.');
  }
  return guarded;
}

// ---------------------------------------------------------------------------
// Database create/drop
// ---------------------------------------------------------------------------

async function recreateTestDatabase(base) {
  assertSafeTarget(TEST_DB_NAME, base.host);
  const admin = new Client({ ...base, database: ADMIN_DB });
  await admin.connect();
  try {
    assertSafeTarget(TEST_DB_NAME, base.host);
    await admin.query(
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
      [TEST_DB_NAME],
    );
    assertSafeTarget(TEST_DB_NAME, base.host);
    await admin.query(`DROP DATABASE IF EXISTS ${qi(TEST_DB_NAME)}`);
    assertSafeTarget(TEST_DB_NAME, base.host);
    await admin.query(`CREATE DATABASE ${qi(TEST_DB_NAME)}`);
  } finally {
    await admin.end();
  }
}

async function openTarget(base) {
  assertSafeTarget(TEST_DB_NAME, base.host);
  const client = new Client({ ...base, database: TEST_DB_NAME });
  await client.connect();
  const { rows } = await client.query('SELECT current_database() AS db');
  if (rows[0].db !== TEST_DB_NAME) {
    await client.end();
    throw new Error('Connected database is not the test database; aborting.');
  }
  return client;
}

// ---------------------------------------------------------------------------
// Schema copy: pg_dump path
// ---------------------------------------------------------------------------

function toolAvailable(name) {
  try {
    const result = spawnSync(name, ['--version'], { encoding: 'utf8' });
    return !result.error && result.status === 0;
  } catch {
    return false;
  }
}

function copySchemaWithPgDump(base, sourceDb) {
  const dumpFile = path.join(os.tmpdir(), `smvdu-e2e-schema-${process.pid}.sql`);
  const env = { ...process.env, PGPASSWORD: base.password ?? '' };
  const conn = ['-h', base.host, '-p', String(base.port), '-U', base.user];
  try {
    const dump = spawnSync(
      'pg_dump',
      [...conn, '--schema-only', '--no-owner', '--no-privileges', '-f', dumpFile, sourceDb],
      { env, encoding: 'utf8' },
    );
    if (dump.status !== 0) {
      throw new Error(`pg_dump failed: ${sanitize(dump.stderr).trim()}`);
    }
    assertSafeTarget(TEST_DB_NAME, base.host);
    const restore = spawnSync(
      'psql',
      [...conn, '-v', 'ON_ERROR_STOP=1', '-q', '-d', TEST_DB_NAME, '-f', dumpFile],
      { env, encoding: 'utf8' },
    );
    if (restore.status !== 0) {
      throw new Error(`psql restore failed: ${sanitize(restore.stderr).trim()}`);
    }
  } finally {
    fs.rmSync(dumpFile, { force: true });
  }
}

// ---------------------------------------------------------------------------
// Schema copy: catalog path (read-only queries on source)
// ---------------------------------------------------------------------------

const NOT_EXTENSION_MEMBER = (oidExpr, classid) =>
  `NOT EXISTS (SELECT 1 FROM pg_depend ed WHERE ed.classid = '${classid}'::regclass AND ed.objid = ${oidExpr} AND ed.deptype = 'e')`;

async function readCatalog(source) {
  const q = async (sql) => (await source.query(sql)).rows;
  const warnings = [];

  const extensions = await q(
    `SELECT e.extname FROM pg_extension e WHERE e.extname <> 'plpgsql' ORDER BY e.extname`,
  );

  const enums = await q(`
    SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumsortorder) AS labels
    FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace AND n.nspname = 'public'
    JOIN pg_enum e ON e.enumtypid = t.oid
    WHERE ${NOT_EXTENSION_MEMBER('t.oid', 'pg_type')}
    GROUP BY t.typname ORDER BY t.typname`);

  const otherTypes = await q(`
    SELECT t.typname, t.typtype FROM pg_type t
    JOIN pg_namespace n ON n.oid = t.typnamespace AND n.nspname = 'public'
    WHERE t.typtype IN ('d','r','m')
      AND ${NOT_EXTENSION_MEMBER('t.oid', 'pg_type')}`);
  for (const t of otherTypes) {
    warnings.push(`Type public.${t.typname} (typtype ${t.typtype}) was NOT reproduced.`);
  }

  const sequences = await q(`
    SELECT c.oid, c.relname, format_type(s.seqtypid, NULL) AS data_type,
           s.seqstart, s.seqincrement, s.seqmin, s.seqmax, s.seqcycle, s.seqcache
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_sequence s ON s.seqrelid = c.oid
    WHERE c.relkind = 'S'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'i')
      AND ${NOT_EXTENSION_MEMBER('c.oid', 'pg_class')}
    ORDER BY c.relname`);

  const sequenceOwners = await q(`
    SELECT c.relname AS seq, t.relname AS tbl, a.attname AS col
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    JOIN pg_depend d ON d.objid = c.oid AND d.deptype = 'a' AND d.refobjsubid > 0
    JOIN pg_class t ON t.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = d.refobjsubid
    WHERE c.relkind = 'S'`);

  const tables = await q(`
    SELECT c.oid, c.relname, c.relkind, c.relispartition
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE c.relkind IN ('r','p')
      AND ${NOT_EXTENSION_MEMBER('c.oid', 'pg_class')}
    ORDER BY c.relname`);
  const supportedTables = [];
  for (const t of tables) {
    if (t.relkind === 'p' || t.relispartition) {
      warnings.push(`Table public.${t.relname} is partitioned/a partition and was NOT reproduced.`);
    } else {
      supportedTables.push(t);
    }
  }

  const columns = await q(`
    SELECT a.attrelid, a.attname, format_type(a.atttypid, a.atttypmod) AS type,
           a.attnotnull, a.attidentity, a.attgenerated,
           pg_get_expr(d.adbin, d.adrelid) AS default_expr
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped
    ORDER BY c.relname, a.attnum`);

  const constraints = await q(`
    SELECT t.relname AS tbl, c.conname, c.contype, pg_get_constraintdef(c.oid) AS def
    FROM pg_constraint c
    JOIN pg_class t ON t.oid = c.conrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
    WHERE c.contype IN ('p','u','c','x','f') AND t.relkind = 'r'
    ORDER BY t.relname, c.conname`);

  const indexes = await q(`
    SELECT ic.relname AS name, pg_get_indexdef(i.indexrelid) AS def
    FROM pg_index i
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_class t ON t.oid = i.indrelid
    JOIN pg_namespace n ON n.oid = t.relnamespace AND n.nspname = 'public'
    WHERE t.relkind = 'r'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = i.indexrelid)
    ORDER BY ic.relname`);

  const functions = await q(`
    SELECT p.proname, p.prokind, pg_get_functiondef(p.oid) AS def
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
    WHERE p.prokind IN ('f','p') AND ${NOT_EXTENSION_MEMBER('p.oid', 'pg_proc')}
    ORDER BY p.proname, p.oid`);
  const aggregates = await q(`
    SELECT p.proname FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace AND n.nspname = 'public'
    WHERE p.prokind IN ('a','w') AND ${NOT_EXTENSION_MEMBER('p.oid', 'pg_proc')}`);
  for (const a of aggregates) {
    warnings.push(`Aggregate/window function public.${a.proname} was NOT reproduced.`);
  }

  const triggers = await q(`
    SELECT t.tgname, c.relname AS tbl, pg_get_triggerdef(t.oid) AS def
    FROM pg_trigger t
    JOIN pg_class c ON c.oid = t.tgrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE NOT t.tgisinternal
    ORDER BY c.relname, t.tgname`);

  const views = await q(`
    SELECT c.relname, c.relkind FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
    WHERE c.relkind IN ('v','m') AND ${NOT_EXTENSION_MEMBER('c.oid', 'pg_class')}`);
  for (const v of views) {
    warnings.push(`${v.relkind === 'm' ? 'Materialized view' : 'View'} public.${v.relname} was NOT reproduced.`);
  }

  return {
    extensions, enums, sequences, sequenceOwners, supportedTables, columns,
    constraints, indexes, functions, triggers, warnings,
  };
}

function buildSchemaStatements(cat) {
  const early = [];
  for (const e of cat.extensions) {
    early.push(`CREATE EXTENSION IF NOT EXISTS ${qi(e.extname)}`);
  }
  for (const e of cat.enums) {
    early.push(
      `CREATE TYPE public.${qi(e.typname)} AS ENUM (${e.labels.map(qs).join(', ')})`,
    );
  }
  for (const s of cat.sequences) {
    early.push(
      `CREATE SEQUENCE public.${qi(s.relname)} AS ${s.data_type} INCREMENT BY ${qNum(s.seqincrement)} ` +
        `MINVALUE ${qNum(s.seqmin)} MAXVALUE ${qNum(s.seqmax)} START WITH ${qNum(s.seqstart)} ` +
        `CACHE ${qNum(s.seqcache)} ${s.seqcycle ? 'CYCLE' : 'NO CYCLE'}`,
    );
  }
  for (const f of cat.functions) early.push(f.def);

  const tableStatements = [];
  const tableOids = new Map(cat.supportedTables.map((t) => [t.oid, t.relname]));
  for (const t of cat.supportedTables) {
    const cols = cat.columns.filter((c) => c.attrelid === t.oid).map((c) => {
      let def = `${qi(c.attname)} ${c.type}`;
      if (c.attgenerated === 's') {
        def += ` GENERATED ALWAYS AS (${c.default_expr}) STORED`;
      } else if (c.attidentity === 'a') {
        def += ' GENERATED ALWAYS AS IDENTITY';
      } else if (c.attidentity === 'd') {
        def += ' GENERATED BY DEFAULT AS IDENTITY';
      } else if (c.default_expr != null) {
        def += ` DEFAULT ${c.default_expr}`;
      }
      if (c.attnotnull) def += ' NOT NULL';
      return def;
    });
    tableStatements.push(`CREATE TABLE public.${qi(t.relname)} (\n  ${cols.join(',\n  ')}\n)`);
  }
  for (const o of cat.sequenceOwners) {
    if (cat.sequences.some((s) => s.relname === o.seq) && [...tableOids.values()].includes(o.tbl)) {
      tableStatements.push(
        `ALTER SEQUENCE public.${qi(o.seq)} OWNED BY public.${qi(o.tbl)}.${qi(o.col)}`,
      );
    }
  }

  const addConstraint = (c) =>
    `ALTER TABLE public.${qi(c.tbl)} ADD CONSTRAINT ${qi(c.conname)} ${c.def}`;
  const keyConstraints = cat.constraints
    .filter((c) => ['p', 'u', 'c', 'x'].includes(c.contype))
    .sort((a, b) => 'pucx'.indexOf(a.contype) - 'pucx'.indexOf(b.contype))
    .map(addConstraint);
  const indexStatements = cat.indexes.map((i) => i.def);
  const fkStatements = cat.constraints.filter((c) => c.contype === 'f').map(addConstraint);
  const triggerStatements = cat.triggers.map((t) => t.def);

  return [
    ...early,
    ...tableStatements,
    ...keyConstraints,
    ...indexStatements,
    ...fkStatements,
    ...triggerStatements,
  ];
}

async function copySchemaWithCatalog(base, source) {
  const catalog = await readCatalog(source);
  const statements = buildSchemaStatements(catalog);
  const target = await openTarget(base);
  try {
    await target.query('SET check_function_bodies = off');
    await target.query('BEGIN');
    try {
      for (const sql of statements) {
        assertSafeTarget(TEST_DB_NAME, base.host);
        await target.query(sql);
      }
      await target.query('COMMIT');
    } catch (error) {
      await target.query('ROLLBACK').catch(() => {});
      throw error;
    }
  } finally {
    await target.end();
  }
  return { statementCount: statements.length, warnings: catalog.warnings };
}

// ---------------------------------------------------------------------------
// Migrations (test DB only)
// ---------------------------------------------------------------------------

async function applyMigrations(base, files) {
  const applied = [];
  for (const file of files) {
    assertSafeTarget(TEST_DB_NAME, base.host);
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
    const client = await openTarget(base);
    try {
      assertSafeTarget(TEST_DB_NAME, base.host);
      await client.query(sql);
      applied.push(file);
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw new Error(`Migration ${file} failed: ${sanitize(error.message)}`);
    } finally {
      await client.end();
    }
  }
  return applied;
}

// ---------------------------------------------------------------------------
// Public helpers
// ---------------------------------------------------------------------------

/**
 * Truncates every base table in the public schema of the TEST database only.
 * The test DB is a schema-only copy, so every row in it is synthetic.
 */
export async function resetTestData({ database = TEST_DB_NAME } = {}) {
  const base = getConnectionBase();
  assertSafeTarget(database, base.host);
  const client = await openTarget(base);
  try {
    assertSafeTarget(database, base.host);
    const { rows } = await client.query(
      `SELECT c.relname FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = 'public'
       WHERE c.relkind IN ('r','p')`,
    );
    if (rows.length === 0) return 0;
    assertSafeTarget(database, base.host);
    await client.query(
      `TRUNCATE ${rows.map((r) => `public.${qi(r.relname)}`).join(', ')} RESTART IDENTITY CASCADE`,
    );
    // generate_professor_id() (trigger on professor_login) pads nextval('professor_id_seq') to
    // 3 digits. The sequence is not owned by a column, so RESTART IDENTITY does not reset it and
    // ids overflow into collisions after ~999 inserts. Reset only when the table is empty.
    assertSafeTarget(database, base.host);
    const { rows: [remaining] } = await client.query(
      'SELECT count(*)::int AS n FROM public.professor_login',
    );
    if (remaining.n === 0) {
      const { rows: [seq] } = await client.query(
        `SELECT to_regclass('public.professor_id_seq') AS name`,
      );
      if (seq.name) await client.query(`SELECT setval('public.professor_id_seq', 1, false)`);
    }
    return rows.length;
  } finally {
    await client.end();
  }
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--source-db') out.sourceDb = argv[++i];
    else if (arg === '--target-db') out.targetDb = argv[++i];
    else if (arg === '--upto') out.upto = argv[++i];
    else if (arg.startsWith('--upto=')) out.upto = arg.slice('--upto='.length);
    else if (arg.startsWith('--source-db=')) out.sourceDb = arg.slice('--source-db='.length);
    else if (arg.startsWith('--target-db=')) out.targetDb = arg.slice('--target-db='.length);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return out;
}

export async function createTestDatabase({ sourceDb, targetDb, upto } = {}) {
  const base = getConnectionBase();
  const migrationFiles = selectMigrationFiles(upto);
  const source = sourceDb ?? process.env.DB_NAME;
  if (!source) throw new Error('Source database not given (--source-db or DB_NAME).');
  assertSafeTarget(targetDb, base.host);
  if (source === targetDb || source === TEST_DB_NAME) {
    throw new Error('Source database must differ from the test database.');
  }

  // Read-only connection to the source, held open for the whole run.
  const sourceConn = await openSource(base, source);
  try {
    await recreateTestDatabase(base);

    const usePgDump = toolAvailable('pg_dump') && toolAvailable('psql');
    let method;
    let warnings = [];
    let statementCount = 0;
    if (usePgDump) {
      copySchemaWithPgDump(base, source);
      method = 'pg_dump';
    } else {
      const result = await copySchemaWithCatalog(base, sourceConn);
      method = 'catalog-queries';
      warnings = result.warnings;
      statementCount = result.statementCount;
    }

    const applied = await applyMigrations(base, migrationFiles);
    return { method, statementCount, warnings, applied };
  } finally {
    await sourceConn.query('ROLLBACK').catch(() => {});
    await sourceConn.end().catch(() => {});
  }
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (!args.targetDb) throw new Error('--target-db is required.');
    const result = await createTestDatabase({ sourceDb: args.sourceDb, targetDb: args.targetDb, upto: args.upto });
    console.log(`Test database ${TEST_DB_NAME} created.`);
    console.log(`Schema copy method: ${result.method}` +
      (result.method === 'catalog-queries'
        ? ` (pg_dump/psql unavailable; ${result.statementCount} statements from read-only catalog queries)`
        : ''));
    if (result.warnings.length) {
      console.log('Objects not reproduced:');
      for (const w of result.warnings) console.log(`  - ${w}`);
    } else if (result.method === 'catalog-queries') {
      console.log('No unsupported objects found in the source public schema.');
    }
    console.log('Migrations applied to the test database:');
    for (const f of result.applied) console.log(`  - ${f}`);
  } catch (error) {
    console.error(`e2eTestDatabase failed: ${sanitize(error.message)}`);
    process.exitCode = 1;
  }
}
