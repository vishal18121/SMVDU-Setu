// MOCKED / STATIC test: reads the four 20261201 migration files as text and
// asserts structural safety properties. It never connects to a database and
// never applies any SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const T2 = 'ALTER TABLE public.internship_submission_form2';

const FILES = {
  '20261201_001_internship_form_publication.sql': { allowed: [] },
  '20261201_002_internship_form2_session_identity.sql': {
    allowed: [
      `${T2} ADD COLUMN IF NOT EXISTS window_id INTEGER NULL;`,
      `${T2} ADD CONSTRAINT internship_submission_form2_window_fkey FOREIGN KEY (window_id) REFERENCES public.submission(submission_id) NOT VALID;`,
      `${T2} VALIDATE CONSTRAINT internship_submission_form2_window_fkey;`,
      `${T2} ALTER COLUMN session_year SET NOT NULL;`,
      `${T2} DROP CONSTRAINT internship_submission_pkey;`,
      `${T2} ADD CONSTRAINT internship_submission_pkey PRIMARY KEY (entry_number, session_year);`,
      `${T2} DROP CONSTRAINT internship_email_unique;`,
      'DROP INDEX public.internship_email_unique;',
      `${T2} ADD CONSTRAINT internship_email_session_unique UNIQUE (college_email, session_year);`,
    ],
  },
  '20261201_003_project_form_publication.sql': { allowed: [] },
  '20261201_004_project_form2_team_session_unique.sql': {
    allowed: [
      'ALTER TABLE public.project_submission_form2 ALTER COLUMN group_id TYPE VARCHAR(64) USING group_id::text;',
      'DROP INDEX public.uq_project_submission_form2_team_session;',
    ],
  },
};

const load = name => {
  const raw = fs.readFileSync(path.join(dir, name), 'utf8');
  return { raw, code: raw.replace(/--.*$/gm, '') };
};
const norm = s => s.replace(/\s+/g, ' ').trim();

for (const [name, spec] of Object.entries(FILES)) {
  test(`${name}: static safety checks`, async t => {
    const { raw, code } = load(name);
    const header = raw.split('\n').filter(l => l.startsWith('--')).join('\n');

    await t.test('wrapped in one transaction', () => {
      assert.match(code, /^\s*BEGIN;/m);
      assert.match(code, /^\s*COMMIT;\s*$/m);
      assert.equal((code.match(/^\s*BEGIN;/gm) || []).length, 1);
    });

    await t.test('has a preflight that raises before the first schema change', () => {
      const raise = code.indexOf('RAISE EXCEPTION');
      assert.ok(raise > -1, 'preflight RAISE EXCEPTION missing');
      const change = code.search(/CREATE (UNIQUE )?(INDEX|TABLE) IF NOT EXISTS|ADD COLUMN|ADD CONSTRAINT|DROP CONSTRAINT|ALTER COLUMN/);
      assert.ok(change > -1);
      assert.ok(raise < change, 'preflight must precede the first change');
      assert.match(header, /Preconditions/);
    });

    await t.test('has idempotent guards and documents idempotency', () => {
      assert.match(header, /Idempotency/);
      assert.match(code, /IF NOT EXISTS|IF EXISTS|IF \(SELECT/);
    });

    await t.test('has a rollback note and a backup note', () => {
      assert.match(header, /Rollback/);
      assert.match(header, /Backup/);
    });

    await t.test('contains no data-destroying or data-changing statements', () => {
      assert.doesNotMatch(code, /\bDELETE\s+FROM\b/i);
      assert.doesNotMatch(code, /\bTRUNCATE\b/i);
      assert.doesNotMatch(code, /\bUPDATE\s+[\w."]+\s+SET\b/i);
      assert.doesNotMatch(code, /\bINSERT\s+INTO\b/i);
      assert.doesNotMatch(code, /\bDROP\s+TABLE\b/i);
      assert.doesNotMatch(code, /\bDROP\s+COLUMN\b/i);
    });

    await t.test('only the allowed ALTER / DROP statements appear', () => {
      const found = [...code.matchAll(/\b(?:ALTER\s+TABLE|DROP\s+(?:INDEX|CONSTRAINT|TABLE|COLUMN))[^;]*;/g)]
        .map(m => norm(m[0]));
      assert.deepEqual(found, spec.allowed);
    });
  });
}

test('rollback comments (not executable code) hold the DROP TABLE for publication tables', () => {
  for (const [name, table] of [
    ['20261201_001_internship_form_publication.sql', 'internship_form_publication'],
    ['20261201_003_project_form_publication.sql', 'project_form_publication'],
  ]) {
    const { raw, code } = load(name);
    assert.match(raw, new RegExp(`^--\\s+DROP TABLE public\\.${table};`, 'm'));
    assert.doesNotMatch(code, /DROP TABLE/);
  }
});

test('Migration A and C create empty tables with ON DELETE CASCADE and no backfill', () => {
  for (const name of ['20261201_001_internship_form_publication.sql', '20261201_003_project_form_publication.sql']) {
    const { code } = load(name);
    assert.match(code, /CREATE TABLE IF NOT EXISTS public\.\w+_form_publication/);
    assert.match(code, /ON DELETE CASCADE/);
    assert.doesNotMatch(code, /published_by/);
  }
});

test('Migration B keeps window FK as NO ACTION and does not touch fk_student_submission', () => {
  const { code } = load('20261201_002_internship_form2_session_identity.sql');
  assert.doesNotMatch(code, /ON DELETE/);
  assert.doesNotMatch(code, /fk_student_submission/);
});

test('Migration D converts group_id only when INTEGER and adds the NULLS NOT DISTINCT partial unique index', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(code, /= 'integer' THEN\s+ALTER TABLE/);
  assert.match(code, /CREATE UNIQUE INDEX uq_project_submission_form2_team_session\s+ON public\.project_submission_form2 \(team_id, academic_session\) NULLS NOT DISTINCT\s+WHERE team_id IS NOT NULL;/);
  assert.doesNotMatch(code, /CREATE\s+(UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS/i);
});

test('Migration D classifies four index states in the preflight and passes the state with a transaction-local setting', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(code, /index_state text := 'ABSENT'/);
  assert.match(code, /index_state := 'EXPECTED'/);
  assert.match(code, /index_state := 'LEGACY'/);
  assert.match(code, /set_config\('smvdu\.migration_d_index_state', index_state, true\)/);
  assert.match(code, /current_setting\('smvdu\.migration_d_index_state', true\)/);
  assert.match(code, /unknown index state/);
});

test('Migration D rejects an unexpected index with its actual definition (table, unique, valid, btree, key columns, no INCLUDE, predicate)', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(code, /exists on a different table \(%\): %', existing_table, existing_indexdef/);
  assert.match(code, /exists with an unexpected definition[^;]*existing_indexdef;/);
  for (const frag of ['existing_unique IS TRUE', 'existing_valid IS TRUE', "existing_am = 'btree'", 'existing_natts = 2', 'existing_nkeyatts = 2']) {
    assert.ok(code.includes(frag), frag);
  }
  assert.match(code, /JOIN pg_am am ON am\.oid = c\.relam/);
});

test('Migration D EXPECTED state changes nothing and LEGACY state is the only path to the DROP', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.equal((code.match(/\bDROP\s+INDEX\b/g) || []).length, 1);
  assert.match(code, /IF index_state = 'LEGACY' THEN\s+LOCK TABLE[^;]*;\s+DROP INDEX public\.uq_project_submission_form2_team_session;\s+index_state := 'ABSENT';\s+END IF;/);
  assert.match(code, /IF index_state = 'ABSENT' THEN\s+CREATE UNIQUE INDEX uq_project_submission_form2_team_session/);
});

test('Migration D LEGACY replacement: duplicate check first, ACCESS EXCLUSIVE lock, exact DROP, plain CREATE, post-create verification', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  const dup = code.indexOf('HAVING count(*) > 1');
  const lock = code.indexOf('LOCK TABLE public.project_submission_form2 IN ACCESS EXCLUSIVE MODE;');
  const drop = code.indexOf('DROP INDEX public.uq_project_submission_form2_team_session;');
  const create = code.search(/CREATE UNIQUE INDEX uq_project_submission_form2_team_session\s+ON public\.project_submission_form2 \(team_id/);
  const verify = code.indexOf('v_nnd IS NOT TRUE');
  assert.ok(dup > -1 && lock > -1 && drop > -1 && create > -1 && verify > -1);
  assert.ok(dup < lock && lock < drop && drop < create && create < verify);
  assert.doesNotMatch(code, /DROP\s+INDEX\s+IF\s+EXISTS/i);
  assert.doesNotMatch(code, /\bCASCADE\b/i);
  assert.match(code, /LOCK TABLE public\.project_submission_form2 IN SHARE ROW EXCLUSIVE MODE;/);
  for (const frag of ['v_table IS DISTINCT FROM', 'v_unique IS NOT TRUE', 'v_valid IS NOT TRUE', 'v_nnd IS NOT TRUE', "v_am IS DISTINCT FROM 'btree'", 'v_natts IS DISTINCT FROM 2', 'v_nkeyatts IS DISTINCT FROM 2', "v_cols IS DISTINCT FROM ARRAY['team_id', 'academic_session']", "v_pred IS DISTINCT FROM '(team_id IS NOT NULL)'"]) {
    assert.ok(code.includes(frag), frag);
  }
});

test('Migration D expected indexdef is the exact one-line PostgreSQL 18.3 text', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  const expected = 'CREATE UNIQUE INDEX uq_project_submission_form2_team_session ON public.project_submission_form2 USING btree (team_id, academic_session) NULLS NOT DISTINCT WHERE (team_id IS NOT NULL)';
  assert.ok(code.includes(`'${expected}'`));
  assert.doesNotMatch(code, /pg_temp|temp schema/i);
});

test('Migration D index guard looks up public schema, checks the table and has a structural fallback', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(code, /n\.nspname = 'public'/);
  assert.match(code, /c\.relname = 'uq_project_submission_form2_team_session'/);
  assert.match(code, /i\.indrelid::regclass/);
  assert.match(code, /existing_table IS DISTINCT FROM 'public\.project_submission_form2'::regclass/);
  assert.match(code, /i\.indnullsnotdistinct/);
  assert.match(code, /existing_nnd/);
  assert.match(code, /existing_cols = ARRAY\['team_id', 'academic_session'\]/);
  assert.match(code, /existing_pred = '\(team_id IS NOT NULL\)'/);
  assert.match(code, /pg_get_expr\(i\.indpred, i\.indrelid\)/);
  assert.match(code, /server_version_num'\)::integer < 150000/);
});

test('Migration D duplicate preflight is NULL-aware and reports NULL-session pairs separately', () => {
  const { code } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(code, /WHERE team_id IS NOT NULL\s+GROUP BY team_id, academic_session\s+HAVING count\(\*\) > 1/);
  assert.doesNotMatch(code, /team_id IS NOT NULL AND academic_session IS NOT NULL/);
  assert.match(code, /FILTER \(WHERE academic_session IS NULL\)/);
  assert.match(code, /null_session_pairs/);
});

test('Migration D keeps the full rollback and notes the NULL-session guard is dropped too', () => {
  const { raw } = load('20261201_004_project_form2_team_session_unique.sql');
  assert.match(raw, /^--\s+DROP INDEX public\.uq_project_submission_form2_team_session;/m);
  assert.match(raw, /ALTER COLUMN group_id TYPE INTEGER USING group_id::integer;/);
  assert.match(raw, /also removes the NULL-session duplicate guard/);
  assert.match(raw, /LEGACY \(NULLS DISTINCT\) index before this/);
});
