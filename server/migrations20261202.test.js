// MOCKED / STATIC test: reads the two 20261202 migration files as text and
// asserts structural safety properties. It never connects to a database and
// never applies any SQL.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');
const F1 = '20261202_001_project_panel_team_assignments.sql';
const F2 = '20261202_002_best_project_selections.sql';

const load = name => {
  const raw = fs.readFileSync(path.join(dir, name), 'utf8');
  return { raw, code: raw.replace(/--.*$/gm, '') };
};
const norm = s => s.replace(/\s+/g, ' ').trim();
const statements = (code, re) => [...code.matchAll(re)].map(m => norm(m[0]));

for (const name of [F1, F2]) {
  test(`${name}: static safety checks`, async t => {
    const { raw, code } = load(name);
    const header = raw.split('\n').filter(l => l.startsWith('--')).join('\n');

    await t.test('wrapped in exactly one BEGIN / COMMIT', () => {
      assert.equal((code.match(/^\s*BEGIN;/gm) || []).length, 1);
      assert.equal((code.match(/^\s*COMMIT;\s*$/gm) || []).length, 1);
      assert.ok(code.search(/^\s*BEGIN;/m) < code.search(/^\s*COMMIT;/m));
      assert.doesNotMatch(code, /\bROLLBACK\b/i);
    });

    await t.test('has a preflight DO block that raises before the first change', () => {
      const doBlock = code.search(/\bDO\s+\$\$/);
      const raise = code.indexOf('RAISE EXCEPTION');
      const change = code.search(/\b(CREATE\s+TABLE|CREATE\s+INDEX|ALTER\s+TABLE|INSERT\s+INTO|UPDATE\s+[\w."]+\s+\w*\s*SET)\b/i);
      assert.ok(doBlock > -1 && raise > -1 && change > -1);
      assert.ok(doBlock < raise && raise < change, 'preflight must precede the first change');
      assert.match(header, /Preconditions/);
    });

    await t.test('uses IF NOT EXISTS guards and documents idempotency', () => {
      assert.match(header, /Idempotency/);
      assert.match(code, /CREATE TABLE IF NOT EXISTS/);
      assert.match(code, /CREATE INDEX IF NOT EXISTS/);
      for (const m of code.matchAll(/\bCREATE\s+(?:UNIQUE\s+)?(TABLE|INDEX)\b(?!\s+IF\s+NOT\s+EXISTS)/gi)) {
        const tail = code.slice(m.index, m.index + 60);
        assert.match(tail, /TEMP/i, `unguarded CREATE: ${tail}`);
      }
    });

    await t.test('has backup and rollback notes in the header', () => {
      assert.match(header, /Backup/);
      assert.match(header, /Rollback/);
      assert.match(header, /not been applied to\s+(?:--\s+)?smvdu_setu_db/);
    });

    await t.test('no DELETE, TRUNCATE or DROP TABLE outside comments', () => {
      assert.doesNotMatch(code, /\bDELETE\s+FROM\b/i);
      assert.doesNotMatch(code, /\bTRUNCATE\b/i);
      assert.doesNotMatch(code, /\bDROP\s+TABLE\b/i);
      assert.doesNotMatch(code, /\bDROP\s+COLUMN\b/i);
      assert.doesNotMatch(code, /\bDROP\s+(INDEX|CONSTRAINT|SCHEMA|DATABASE)\b/i);
      assert.doesNotMatch(code, /\bCASCADE\s*;/i);
    });

    await t.test('rollback block is in comments only and guarded', () => {
      assert.match(raw, /^--\s+DROP TABLE IF EXISTS public\./m);
      assert.match(raw, /^--\s+BEGIN;/m);
      assert.match(raw, /^--\s+COMMIT;/m);
      assert.match(raw, /Rollback refused/);
    });
  });
}

test('20261202_001: only the allowed statement shapes appear', () => {
  const { code } = load(F1);

  assert.deepEqual(
    statements(code, /\bALTER\s+TABLE[^;]*;/gi),
    ['ALTER TABLE public.project_panel_batches ADD COLUMN IF NOT EXISTS project_team_allocation_enabled BOOLEAN NOT NULL DEFAULT FALSE;'],
  );

  // CREATE TABLE: two guarded public tables and one temp table dropped at commit.
  const creates = statements(code, /\bCREATE\s+(?:TEMP\s+)?TABLE\b[^(]*/gi);
  assert.deepEqual(creates, [
    'CREATE TABLE IF NOT EXISTS public.project_panel_team_assignments',
    'CREATE TABLE IF NOT EXISTS public.project_panel_team_assignment_members',
    'CREATE TEMP TABLE migration_20261202_batch_class',
  ]);
  assert.match(code, /CREATE TEMP TABLE migration_20261202_batch_class \([\s\S]*?\) ON COMMIT DROP;/);
  assert.equal((code.match(/\bON\s+COMMIT\s+DROP\b/gi) || []).length, 1);

  // INSERT: the temp classification insert plus two backfill inserts with ON CONFLICT DO NOTHING.
  const inserts = statements(code, /\bINSERT\s+INTO\s+[\w.]+[\s\S]*?;/gi);
  assert.equal(inserts.length, 3);
  const [tempInsert, ...backfills] = inserts;
  assert.match(tempInsert, /^INSERT INTO pg_temp\.migration_20261202_batch_class /);
  assert.doesNotMatch(tempInsert, /ON CONFLICT/);
  assert.match(backfills[0], /^INSERT INTO public\.project_panel_team_assignments /);
  assert.match(backfills[1], /^INSERT INTO public\.project_panel_team_assignment_members /);
  for (const b of backfills) assert.match(b, /ON CONFLICT DO NOTHING;$/);
  assert.doesNotMatch(code, /ON CONFLICT\s+DO\s+UPDATE/i);

  // UPDATE: exactly one, with WHERE, setting only the flag, BACKFILL/EMPTY only, DRAFT only.
  const updates = statements(code, /\bUPDATE\s+public\.[\s\S]*?;/gi);
  assert.equal(updates.length, 1);
  const [upd] = updates;
  assert.match(upd, /^UPDATE public\.project_panel_batches batch SET project_team_allocation_enabled = TRUE WHERE /);
  assert.match(upd, /batch\.status = 'DRAFT'/);
  assert.match(upd, /AND NOT batch\.project_team_allocation_enabled/);
  assert.match(upd, /cls\.class IN \('BACKFILL', 'EMPTY'\)/);
  assert.doesNotMatch(upd, /LEGACY|MALFORMED/);
  assert.equal((code.match(/\bUPDATE\b/gi) || []).length, 1);
  assert.equal((code.match(/\bSET\s+\w/gi) || []).length, 1);
});

test('20261202_001: FINALIZED batches and legacy batches are never written', () => {
  const { code } = load(F1);
  const inserts = statements(code, /\bINSERT\s+INTO\s+public\.[\s\S]*?;/gi);
  for (const s of inserts) {
    assert.match(s, /cls\.class = 'BACKFILL'/);
    assert.doesNotMatch(s, /LEGACY|EMPTY|MALFORMED/);
  }
  assert.match(inserts[0], /batch\.status = 'DRAFT'/);
  // classification only looks at DRAFT, not yet team-enabled batches
  assert.match(code, /WHERE status = 'DRAFT' AND NOT project_team_allocation_enabled/);
  // no write to project_panel_students or project_panels
  assert.doesNotMatch(code, /\b(INSERT\s+INTO|UPDATE)\s+public\.project_panel_(students|panels|members)\b/i);
});

test('20261202_001: legacy-batch NOTICE path exists and leaves legacy batches untouched', () => {
  const { code } = load(F1);
  assert.match(code, /WHEN mapped_students = 0 THEN 'LEGACY'/);
  assert.match(code, /RAISE NOTICE 'Migration 20261202_001: % legacy DRAFT batch\(es\) with % student row\(s\) and no team mapping are left unchanged \(project_team_allocation_enabled stays FALSE\)\.', legacy_batches, legacy_students;/);
  // legacy is counted only; it never aborts and is never selected by a write
  assert.match(code, /WHERE class = 'MALFORMED'/);
  assert.doesNotMatch(code, /class\s*=\s*'LEGACY'[\s\S]{0,40}\b(INSERT|UPDATE)\b/);
  const legacyMentions = [...code.matchAll(/'LEGACY'/g)].length;
  assert.equal(legacyMentions, 2, "'LEGACY' only in classification and in the NOTICE counts");
  // partial mapping and malformed teams still abort
  assert.match(code, /WHEN invalid_teams = 0 AND mapped_students = student_rows THEN 'BACKFILL'\s+ELSE 'MALFORMED'/);
  assert.match(code, /RAISE EXCEPTION 'Migration 20261202_001 paused:/);
  assert.match(code, /WHEN student_rows = 0 THEN 'EMPTY'/);
});

test('20261202_001: header documents supersession, legacy decision, maintenance window and guarded rollback', () => {
  const { raw } = load(F1);
  assert.match(raw, /SUPERSEDES server\/migrations\/20261124_001_f03_3_project_panel_team_assignments\.sql/);
  assert.match(raw, /Legacy DRAFT batches/);
  assert.match(raw, /Maintenance window/);
  assert.match(raw, /^--\s+IF EXISTS \(SELECT 1 FROM public\.project_panel_batches$/m);
  assert.match(raw, /RAISE EXCEPTION 'Rollback refused: a non-DRAFT batch uses team snapshots\.'/);
  assert.match(raw, /^--\s+DROP INDEX IF EXISTS public\.idx_project_panel_team_assignments_team;/m);
  assert.match(raw, /^--\s+DROP TABLE IF EXISTS public\.project_panel_team_assignment_members;/m);
  assert.match(raw, /^--\s+DROP TABLE IF EXISTS public\.project_panel_team_assignments;/m);
  assert.match(raw, /^--\s+\\copy public\.project_panel_team_assignments TO /m);
});

test('20261202_001: names match the design and the application code', () => {
  const { code } = load(F1);
  for (const n of [
    'project_team_allocation_enabled',
    'public.project_panel_team_assignments',
    'public.project_panel_team_assignment_members',
    'idx_project_panel_team_assignments_team',
  ]) assert.ok(code.includes(n), n);
  assert.match(code, /PRIMARY KEY \(batch_id, team_id\),\s+UNIQUE \(panel_id, team_order\),\s+UNIQUE \(batch_id, panel_id, team_id\),\s+FOREIGN KEY \(panel_id, batch_id\)\s+REFERENCES public\.project_panels\(id, batch_id\) ON DELETE CASCADE/);
  assert.match(code, /PRIMARY KEY \(batch_id, team_id, entry_number\)/);
  assert.match(code, /REFERENCES public\.project_mentor_teams\(id\) ON DELETE RESTRICT/);
  assert.match(code, /to_regclass\('public\.project_panels'\)/);
});

test('20261202_002: no executable INSERT, UPDATE or DELETE at all', () => {
  const { code } = load(F2);
  assert.doesNotMatch(code, /\bINSERT\b/i);
  assert.doesNotMatch(code, /\bUPDATE\b/i);
  assert.doesNotMatch(code, /\bDELETE\s+FROM\b/i);
  assert.doesNotMatch(code, /\bALTER\s+TABLE\b/i);
  assert.doesNotMatch(code, /\bON\s+CONFLICT\b/i);
});

test('20261202_002: creates only the two Best Project tables and one index, all guarded', () => {
  const { code } = load(F2);
  assert.deepEqual(statements(code, /\bCREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b[^(]*/gi), [
    'CREATE TABLE IF NOT EXISTS public.project_best_project_sets',
    'CREATE TABLE IF NOT EXISTS public.project_best_project_selections',
    'CREATE INDEX IF NOT EXISTS idx_project_best_project_selections_team ON public.project_best_project_selections',
  ]);
  assert.match(code, /PRIMARY KEY \(school, academic_session\)/);
  assert.match(code, /PRIMARY KEY \(school, academic_session, team_id\)/);
  assert.match(code, /revision BIGINT NOT NULL DEFAULT 1 CHECK \(revision > 0\)/);
  assert.match(code, /REFERENCES public\.project_best_project_sets\(school, academic_session\) ON DELETE CASCADE/);
  assert.match(code, /ON public\.project_best_project_selections \(team_id\)/);
});

test('20261202_002: header documents supersession and a COPY-backed guarded rollback', () => {
  const { raw } = load(F2);
  assert.match(raw, /SUPERSEDES server\/migrations\/20261130_001_best_project_selections\.sql/);
  assert.match(raw, /^--\s+\\copy public\.project_best_project_sets TO /m);
  assert.match(raw, /^--\s+\\copy public\.project_best_project_selections TO /m);
  assert.match(raw, /SET LOCAL migration\.confirm_best_project_backup = 'yes'/);
  assert.match(raw, /Rollback refused: Best Project rows exist and no backup is confirmed\./);
  assert.match(raw, /^--\s+DROP INDEX IF EXISTS public\.idx_project_best_project_selections_team;/m);
  assert.match(raw, /^--\s+DROP TABLE IF EXISTS public\.project_best_project_selections;/m);
  assert.match(raw, /^--\s+DROP TABLE IF EXISTS public\.project_best_project_sets;/m);
});

test('20261202_002: preflight verifies existing objects and the notification index', () => {
  const { code } = load(F2);
  assert.match(code, /selections exists without project_best_project_sets/);
  assert.match(code, /uq_notifications_student_event/);
  assert.match(code, /event_key_length < 80/);
  assert.match(code, /n\.nspname = 'public' AND c\.relname = 'idx_project_best_project_selections_team'/);
  assert.match(code, /constraints differ from the contract/);
});

// ── 20261202_003: mentor allocation cap guard ───────────────────────────────
const F3 = '20261202_003_mentor_allocation_cap_guard.sql';

test(`${F3}: static safety checks`, async t => {
  const { raw, code } = load(F3);
  const header = raw.split('\n').filter(l => l.startsWith('--')).join('\n');

  await t.test('exactly one BEGIN / COMMIT, preflight before the first change', () => {
    assert.equal((code.match(/^\s*BEGIN;/gm) || []).length, 1);
    assert.equal((code.match(/^\s*COMMIT;\s*$/gm) || []).length, 1);
    assert.doesNotMatch(code, /\bROLLBACK\b/i);
    const raise = code.indexOf('RAISE EXCEPTION');
    const change = code.search(/\b(EXECUTE\s+'CREATE|CREATE\s+INDEX)\b/i);
    assert.ok(raise > -1 && change > raise, 'preflight must precede the first change');
  });

  await t.test('no data statements, no destructive statements outside comments', () => {
    assert.doesNotMatch(code, /^\s*(INSERT|UPDATE|DELETE|TRUNCATE)\b/im);
    assert.doesNotMatch(code, /\bDROP\s+(TABLE|COLUMN|INDEX|TRIGGER|FUNCTION|CONSTRAINT|SCHEMA|DATABASE)\b/i);
    assert.doesNotMatch(code, /\bALTER\s+TABLE\b/i);
    assert.doesNotMatch(code, /\bCASCADE\b/i);
  });

  await t.test('guard shape: lock key, count, 23514, trigger events and partial index', () => {
    assert.match(code, /pg_advisory_xact_lock\(hashtext\('project-mentor:' \|\| NEW\.school\),\s+hashtext\('faculty-capacity'\)\)/);
    assert.match(code, /IF v_load >= 4 THEN/);
    assert.match(code, /ERRCODE = 'check_violation'/);
    assert.match(code, /BEFORE INSERT OR UPDATE OF status, professor_id, school/);
    assert.match(code, /FOR EACH ROW EXECUTE FUNCTION public\.enforce_project_mentor_max_four_allocated\(\)/);
    assert.match(code, /CREATE INDEX IF NOT EXISTS idx_project_mentor_assignments_school_prof_allocated\s+ON public\.project_mentor_assignments \(school, professor_id\)\s+WHERE status = 'ALLOCATED';/);
    assert.match(code, /CREATE OR REPLACE FUNCTION public\.enforce_project_mentor_max_four_allocated\(\)/);
    assert.equal((code.match(/EXECUTE\s+'CREATE TRIGGER/g) || []).length, 1);
  });

  await t.test('preflight aborts with counts above four and on a different existing object', () => {
    assert.match(code, /HAVING count\(\*\) > 4/);
    assert.match(code, /Migration 20261202_003 paused: % school\/professor pair\(s\) already have more than 4 ALLOCATED rows/);
    assert.match(code, /function public\.enforce_project_mentor_max_four_allocated\(\) exists with a different definition/);
    assert.match(code, /trigger trg_project_mentor_assignments_max_four_allocated exists with a different definition/);
    assert.match(code, /index idx_project_mentor_assignments_school_prof_allocated exists with an unexpected definition/);
    assert.match(code, /LOCK TABLE public\.project_mentor_assignments IN SHARE ROW EXCLUSIVE MODE;/);
  });

  await t.test('header documents isolation limit, idempotency, rollback and not-applied status', () => {
    assert.match(header, /READ COMMITTED/);
    assert.match(header, /REPEATABLE READ/);
    assert.match(header, /Preconditions/);
    assert.match(header, /Idempotency/);
    assert.match(header, /Maintenance window/);
    assert.match(header, /^-- {3}DROP TRIGGER IF EXISTS trg_project_mentor_assignments_max_four_allocated$/m);
    assert.match(header, /DROP FUNCTION IF EXISTS public\.enforce_project_mentor_max_four_allocated\(\);/);
    assert.match(header, /DROP INDEX IF EXISTS public\.idx_project_mentor_assignments_school_prof_allocated;/);
    assert.match(header, /not been applied\s+(?:--\s+)?to smvdu_setu_db/);
  });
});
