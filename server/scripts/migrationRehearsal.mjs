/**
 * Disposable-database rehearsal of the schedule, panel and Best Project migration set.
 *
 *   node --env-file=.env server/scripts/migrationRehearsal.mjs --db smvdu_rehearsal_a [--keep]
 *
 * What it does (all on a database it creates and drops itself):
 *   1. CREATE DATABASE <db> TEMPLATE smvdu_setu_e2e_test (the e2e template must have no open connection),
 *      then removes the objects of the set to reproduce the dev shape (Migrations A to D applied;
 *      no schedule, team, Best Project tables; no flag column; no cap-guard trigger).
 *   2. Seeds the dev baseline: 2 DRAFT batches, 16 panels, 32 members, 88 panel students, 1 allocation file,
 *      11 submissions, 2 publications, 1522 notifications, 24 role assignments.
 *   3. Runs the documented order twice, hash-compares the legacy rows after every file, then runs the
 *      rollback files in reverse order, compares schema and data with the pre-migration state, and re-applies.
 *   4. Runs negative cases (preflight aborts, retired file, legacy two-event upgrade).
 *
 * Safety: the database name must match smvdu_rehearsal_*; the script connects only to the `postgres`
 * admin database and to that database, never to smvdu_setu_db. Exit code 1 on any failed check.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.resolve(HERE, '..', 'migrations');
const BACKUP_SCHEMA_DIR = path.resolve(HERE, '..', '..', 'db-backups', '20261203-pre-schedule-and-panel-migration');
const TEMPLATE_DB = 'smvdu_setu_e2e_test';
const ORDER = [
  '20261128_001_project_schedule_notification_idempotency.sql',
  '20261202_001_project_panel_team_assignments.sql',
  '20261202_002_best_project_selections.sql',
  '20261203_001_project_schedule_five_events.sql',
];
const ROLLBACK_ORDER = [
  'rollback/20261203_001_rollback_A_drop_tables.sql',
  'rollback/20261202_002_rollback.sql',
  'rollback/20261202_001_rollback.sql',
  'rollback/20261128_001_rollback.sql',
];
const SCHOOL = 'School of Computer Science & Engineering';

const args = process.argv.slice(2);
const dbArg = args.includes('--db') ? args[args.indexOf('--db') + 1] : null;
const keep = args.includes('--keep');
if (!dbArg || !/^smvdu_rehearsal_[a-z0-9_]{1,30}$/.test(dbArg)) {
  console.error('Refusing to run: --db must match smvdu_rehearsal_[a-z0-9_]{1,30}.');
  process.exit(2);
}

const cfg = { host: process.env.DB_HOST, port: Number(process.env.DB_PORT), user: process.env.DB_USER, password: process.env.DB_PASSWORD };
if (!['localhost', '127.0.0.1', '::1'].includes(cfg.host)) { console.error('Refusing to run against a non-local host.'); process.exit(2); }

const results = [];
let failures = 0;
function check(name, ok, detail = '') {
  results.push({ name, ok: !!ok, detail });
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  -> ' + detail : ''}`);
}
const sql = name => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');

async function connect(database) {
  const client = new pg.Client({ ...cfg, database });
  client.notices = [];
  client.on('notice', n => client.notices.push(n.message));
  await client.connect();
  return client;
}

/** Run a migration file; returns { ok, error, notices }. Rolls back an aborted transaction. */
async function run(client, file) {
  client.notices.length = 0;
  try {
    await client.query(sql(file));
    return { ok: true, notices: [...client.notices] };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    return { ok: false, error: error.message, notices: [...client.notices] };
  }
}

// Tables compared byte for byte (md5 of ordered row text). project_panel_batches is compared
// on its original columns because the migration adds one.
const HASH_TABLES = {
  project_panel_batches: 'id, school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel, created_at, updated_at, finalized_at, finalized_by, allocation_file_id',
  project_panels: '*', project_panel_members: '*', project_panel_students: '*', panel_allocation_files: '*',
  submission: '*', project_form_publication: '*', notifications: '*', professor_role_assignments: '*',
  professor_login: '*', student_login: '*', project_mentor_teams: '*', project_mentor_team_members: '*',
  project_submission_form1: '*', project_submission_form2: '*',
};
async function snapshot(client) {
  const out = {};
  for (const [table, cols] of Object.entries(HASH_TABLES)) {
    const { rows: [row] } = await client.query(
      `SELECT count(*)::int AS n, md5(COALESCE(string_agg(t::text, E'\\n' ORDER BY t::text), '')) AS h
         FROM (SELECT ${cols} FROM public.${table}) t`);
    out[table] = `${row.n}:${row.h}`;
  }
  return out;
}
function diffSnapshots(a, b) {
  return Object.keys(a).filter(k => a[k] !== b[k]).map(k => `${k} ${a[k]} != ${b[k]}`);
}
async function schemaText(client) {
  const { rows } = await client.query(`
    SELECT line FROM (
      SELECT 'COL ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' nn=' || a.attnotnull
             || ' def=' || COALESCE(pg_get_expr(d.adbin, d.adrelid), '') AS line
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
        LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
       WHERE n.nspname = 'public' AND c.relkind = 'r'
      UNION ALL
      SELECT 'CON ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
        FROM pg_constraint WHERE connamespace = 'public'::regnamespace
      UNION ALL
      SELECT 'IDX ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
      UNION ALL
      SELECT 'TRG ' || tgrelid::regclass || ' ' || tgname FROM pg_trigger WHERE NOT tgisinternal
      UNION ALL
      SELECT 'FUN ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    ) q ORDER BY line`);
  return rows.map(r => r.line);
}
const setDiff = (a, b) => a.filter(x => !b.includes(x));

async function buildDevShape(admin, db) {
  await admin.query(`DROP DATABASE IF EXISTS ${db}`);
  await admin.query(`CREATE DATABASE ${db} TEMPLATE ${TEMPLATE_DB}`);
  const c = await connect(db);
  await c.query(`
    DROP TABLE IF EXISTS public.project_schedule_events, public.project_schedule,
      public.project_best_project_selections, public.project_best_project_sets,
      public.project_panel_team_assignment_members, public.project_panel_team_assignments;
    ALTER TABLE public.project_panel_batches DROP COLUMN IF EXISTS project_team_allocation_enabled;
    DROP INDEX IF EXISTS public.uq_notifications_professor_event;
    DROP TRIGGER IF EXISTS trg_project_mentor_assignments_max_four_allocated ON public.project_mentor_assignments;
    DROP FUNCTION IF EXISTS public.enforce_project_mentor_max_four_allocated();
    DROP INDEX IF EXISTS public.idx_project_mentor_assignments_school_prof_allocated;`);
  return c;
}

async function seedBaseline(c) {
  // 18 professors (triggers assign the ids).
  const profs = [];
  for (let i = 1; i <= 18; i += 1) {
    const { rows: [r] } = await c.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ($1, $2, 'x', $3, $4, 'Professor') RETURNING professor_id`,
      [`T${String(i).padStart(3, '0')}`, `Rehearsal Prof ${i}`, SCHOOL, `rehearsal.prof${i}@smvdu.ac.in`]);
    profs.push(r.professor_id);
  }
  const students = [];
  for (let i = 1; i <= 88; i += 1) {
    const entry = `24bcs${String(i).padStart(3, '0')}`;
    await c.query(
      `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
       VALUES ($1, 'x', $2, $3, $4, 2024)`, [`Student ${i}`, `${entry}@smvdu.ac.in`, entry, SCHOOL]);
    students.push(entry);
  }
  const coordinator = profs[0];
  // 24 role assignments: three active, 21 inactive history rows.
  const roles = [
    [profs[1], 'HOD', null, true], [profs[0], 'PROJECT_COORDINATOR', '2024', true], [profs[2], 'INTERNSHIP_COORDINATOR', '2024', true],
  ];
  for (let i = 0; i < 21; i += 1) roles.push([profs[3 + (i % 10)], i % 2 ? 'PROJECT_COORDINATOR' : 'INTERNSHIP_COORDINATOR', String(2000 + i), false]);
  for (const [p, role, year, active] of roles) {
    await c.query(`INSERT INTO public.professor_role_assignments (professor_id, role_code, school, assigned_by, session_year, is_active)
                   VALUES ($1, $2, $3, $4, $5, $6)`, [p, role, SCHOOL, coordinator, year, active]);
  }
  // 11 submissions: 6 Internship, 5 Project (3 for 2024, 2 for 2026); 2 publications.
  const sub = [];
  const types = [['Internship', 2024, 'FORM1'], ['Internship', 2024, 'FORM1'], ['Internship', 2024, 'FORM2'], ['Internship', 2026, 'FORM1'],
    ['Internship', 2026, 'FORM2'], ['Internship', 2025, 'FORM1'], ['Project', 2024, 'FORM1'], ['Project', 2024, 'FORM2'],
    ['Project', 2024, 'FORM2'], ['Project', 2026, 'FORM1'], ['Project', 2026, 'FORM2']];
  for (const [type, year, form] of types) {
    const { rows: [r] } = await c.query(
      `INSERT INTO public.submission (professor_id, year, type, start_date, end_date, form_type)
       VALUES ($1, $2, $3, '2026-09-01', '2026-10-05', $4) RETURNING submission_id`, [coordinator, year, type, form]);
    sub.push(r.submission_id);
  }
  await c.query(`INSERT INTO public.project_form_publication (submission_id) VALUES ($1), ($2)`, [sub[6], sub[7]]);
  await c.query(`INSERT INTO public.panel_allocation_files (panel_kind, batch_id, school, session_year, file_name, file_data, created_by)
                 VALUES ('INTERNSHIP', 1, $1, '2024', 'internship-allocation.csv', 'a,b'::bytea, $2)`, [SCHOOL, coordinator]);
  // Two DRAFT batches: id 1 (2026, EMPTY: panels and members, no students), id 2 (2024, LEGACY: 88 students).
  for (const [batchNo, year] of [[1, '2026'], [2, '2024']]) {
    const { rows: [b] } = await c.query(
      `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
       VALUES ($1, $2, $3, 'DRAFT', 2, 3) RETURNING id`, [SCHOOL, year, profs[1]]);
    for (let p = 1; p <= 8; p += 1) {
      const { rows: [panel] } = await c.query(
        `INSERT INTO public.project_panels (batch_id, panel_number, panel_name) VALUES ($1, $2, $3) RETURNING id`, [b.id, p, `Panel ${p}`]);
      for (let m = 1; m <= 2; m += 1) {
        await c.query(`INSERT INTO public.project_panel_members (batch_id, panel_id, professor_id, member_order, is_chair)
                       VALUES ($1, $2, $3, $4, $5)`, [b.id, panel.id, profs[(p - 1) * 2 + (m - 1)], m, m === 1]);
      }
      if (batchNo === 2) {
        for (let s = 0; s < 11; s += 1) {
          await c.query(`INSERT INTO public.project_panel_students (batch_id, panel_id, entry_number, student_order)
                         VALUES ($1, $2, $3, $4)`, [b.id, panel.id, students[(p - 1) * 11 + s], s + 1]);
        }
      }
    }
  }
  // 1522 notifications: 98 legacy schedule notices (10 faculty, 88 students) + 1424 others.
  const key = 'PROJECT_SCHEDULE:d1a8ad73e60eb5271957b1cd050ece88713311d3b666bcbe0b75075cc9d61e6f';
  await c.query(`INSERT INTO public.notifications (recipient_professor_id, notification_type, title, message, related_role, sender_professor_id, event_key)
                 SELECT p, 'SCHEDULE_PUBLISHED', 'Registration of Project Teams', 'Set to 1 Dec 2026', 'PROJECT_COORDINATOR', $2, $3
                   FROM unnest($1::varchar[]) p`, [profs.slice(0, 10), coordinator, key]);
  await c.query(`INSERT INTO public.notifications (recipient_student_entry_number, notification_type, title, message, related_role, sender_professor_id, event_key)
                 SELECT s, 'SCHEDULE_PUBLISHED', 'Registration of Project Teams', 'Set to 1 Dec 2026', 'PROJECT_COORDINATOR', $2, $3
                   FROM unnest($1::varchar[]) s`, [students, coordinator, key]);
  await c.query(`INSERT INTO public.notifications (recipient_student_entry_number, notification_type, title, message, event_key, is_read)
                 SELECT s, 'ANNOUNCEMENT', 'Notice ' || n, 'Body ' || n, CASE WHEN n % 2 = 0 THEN 'SEED:' || s || ':' || n END, n % 3 = 0
                   FROM unnest($1::varchar[]) s, generate_series(1, 16) n`, [students]);
  await c.query(`INSERT INTO public.notifications (recipient_professor_id, notification_type, title, message)
                 SELECT p, 'ANNOUNCEMENT', 'Faculty notice', 'Body' FROM unnest($1::varchar[]) p, generate_series(1, 1) n`, [profs.slice(0, 16)]);
  return { profs, students, coordinator };
}

async function counts(c) {
  const q = async t => (await c.query(`SELECT count(*)::int AS n FROM public.${t}`)).rows[0].n;
  return {
    batches: await q('project_panel_batches'), panels: await q('project_panels'), members: await q('project_panel_members'),
    students: await q('project_panel_students'), files: await q('panel_allocation_files'), submissions: await q('submission'),
    publications: await q('project_form_publication'), notifications: await q('notifications'),
  };
}

/** Compare the rebuilt shape with the dev backup schema (columns only, tables present in both). */
async function compareWithDevBackup(c) {
  const mismatches = [];
  const files = fs.readdirSync(BACKUP_SCHEMA_DIR).filter(f => f.endsWith('.schema.json'));
  for (const f of files) {
    const dev = JSON.parse(fs.readFileSync(path.join(BACKUP_SCHEMA_DIR, f), 'utf8'));
    const table = dev.table.replace('public.', '');
    const { rows } = await c.query(
      `SELECT a.attname AS name, format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS not_null
         FROM pg_attribute a WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`, ['public.' + table]);
    const mine = rows.map(r => `${r.name}:${r.type}:${r.not_null}`);
    const theirs = dev.columns.map(col => `${col.name}:${col.type}:${col.not_null}`);
    const missing = setDiff(theirs, mine);
    const extra = setDiff(mine, theirs);
    if (missing.length || extra.length) mismatches.push(`${table} missing=[${missing}] extra=[${extra}]`);
  }
  return { tables: files.length, mismatches };
}

async function main() {
  const admin = await connect('postgres');
  let c;
  let c2;
  try {
    // ------------------------------------------------------------------ Scenario 1
    console.log(`\n== Scenario 1: dev-shape database ${dbArg}`);
    c = await buildDevShape(admin, dbArg);
    const cmp = await compareWithDevBackup(c);
    check(`dev shape: columns of ${cmp.tables} backed-up dev tables match the rehearsal database`, cmp.mismatches.length === 0, cmp.mismatches.join('; '));
    for (const t of ['project_schedule', 'project_schedule_events', 'project_panel_team_assignments', 'project_panel_team_assignment_members', 'project_best_project_sets', 'project_best_project_selections']) {
      const { rows: [r] } = await c.query(`SELECT to_regclass('public.${t}') AS t`);
      check(`dev shape: ${t} absent`, r.t === null);
    }
    await seedBaseline(c);
    const base = await counts(c);
    check('baseline counts 2/16/32/88/1/11/2/1522', JSON.stringify(base) === JSON.stringify({ batches: 2, panels: 16, members: 32, students: 88, files: 1, submissions: 11, publications: 2, notifications: 1522 }), JSON.stringify(base));
    const h0 = await snapshot(c);
    const s0 = await schemaText(c);
    const batchBefore = (await c.query('SELECT id, status FROM public.project_panel_batches ORDER BY id')).rows;

    // First pass, file by file, hash compare after each.
    for (const file of ORDER) {
      const r = await run(c, file);
      check(`apply ${file}`, r.ok, r.error || '');
      if (!r.ok) throw new Error('stop on first failure');
      const diff = diffSnapshots(h0, await snapshot(c));
      check(`  legacy rows byte-identical after ${file.slice(0, 12)}`, diff.length === 0, diff.join('; '));
      if (r.notices.length) console.log('     NOTICE: ' + r.notices.join(' | '));
    }
    const flags = (await c.query('SELECT id, project_team_allocation_enabled AS f FROM public.project_panel_batches ORDER BY id')).rows;
    check('batch 2 (LEGACY, 88 students) flag stays FALSE; batch 1 (EMPTY) flag TRUE per approved policy', flags[0].f === true && flags[1].f === false, JSON.stringify(flags));
    check('batch 1 and 2 still DRAFT', JSON.stringify((await c.query('SELECT id, status FROM public.project_panel_batches ORDER BY id')).rows) === JSON.stringify(batchBefore));
    check('no team snapshot rows created (no mapping fabricated)', (await c.query(`SELECT (SELECT count(*) FROM public.project_panel_team_assignments) + (SELECT count(*) FROM public.project_panel_team_assignment_members) AS n`)).rows[0].n === '0');

    // Second pass: documented behaviour = no change.
    const s1 = await schemaText(c);
    for (const file of ORDER) {
      const r = await run(c, file);
      check(`re-run ${file} succeeds as a no-op`, r.ok, r.error || '');
    }
    const s1b = await schemaText(c);
    check('second run changes no schema object', JSON.stringify(s1) === JSON.stringify(s1b), [...setDiff(s1b, s1), ...setDiff(s1, s1b)].join('; '));
    check('second run changes no legacy row', diffSnapshots(h0, await snapshot(c)).length === 0);

    // Behaviour on the migrated schema.
    const { rows: [sch] } = await c.query(`INSERT INTO public.project_schedule (coordinator_id, school, year, title) VALUES ($1, $2, 2024, 'Project Schedule 2024') RETURNING id`, [(await c.query(`SELECT professor_id FROM public.professor_login ORDER BY 1 LIMIT 1`)).rows[0].professor_id, SCHOOL]);
    const types = ['REGISTRATION_TEAMS_MENTOR_PREFERENCES', 'MENTOR_ALLOCATION', 'PROPOSAL_SYNOPSIS_SUBMISSION', 'MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT'];
    const upsert = (t, d) => c.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
        VALUES ($1, $2, 'n', 'd', $3, $3) ON CONFLICT (schedule_id, event_type) DO UPDATE SET start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date, updated_at = NOW()
        RETURNING id`, [sch.id, t, d]);
    const ids = {};
    for (const t of types) ids[t] = (await upsert(t, '2026-12-01')).rows[0].id;
    for (const t of types) await upsert(t, '2026-12-05');
    const { rows: ev } = await c.query(`SELECT event_type, start_date::text d FROM public.project_schedule_events WHERE schedule_id = $1 ORDER BY event_type`, [sch.id]);
    check('schedule: five event types accepted, upsert replaces the date, one row per event', ev.length === 5 && ev.every(r => r.d === '2026-12-05') && types.every(t => ids[t]));
    let rejected = false;
    try { await c.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date) VALUES ($1, 'OTHER', 'n', 'd', '2026-12-01', '2026-12-01')`, [sch.id]); } catch { rejected = true; }
    check('schedule: unknown event type rejected', rejected);
    rejected = false;
    try { await c.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date) VALUES ($1, 'MENTOR_ALLOCATION', 'n', 'd', '2026-12-09', '2026-12-09')`, [sch.id]); } catch (e) { rejected = /one_per_type/.test(e.message); }
    check('schedule: second plain insert of the same event type rejected (one row per event)', rejected);
    await c.query(`DELETE FROM public.project_schedule_events WHERE id = $1`, [ids.MENTOR_ALLOCATION]);
    check('schedule: removal of one event leaves four', (await c.query('SELECT count(*)::int n FROM public.project_schedule_events')).rows[0].n === 4);
    await c.query('DELETE FROM public.project_schedule');
    check('schedule: deleting the schedule cascades to its events', (await c.query('SELECT count(*)::int n FROM public.project_schedule_events')).rows[0].n === 0);
    check('notifications unchanged by schedule rows (SQL-level removal did not touch them)', diffSnapshots(h0, await snapshot(c)).length === 0);

    // Rollback, reverse order, then compare with the pre-migration state.
    console.log('\n== Rollback (reverse order) on the migrated database');
    for (const file of ROLLBACK_ORDER) {
      try { await c.query(sql(file)); check(`rollback ${file}`, true); }
      catch (e) { await c.query('ROLLBACK').catch(() => {}); check(`rollback ${file}`, false, e.message); }
    }
    await c.query(`BEGIN; DO $x$ BEGIN IF EXISTS (SELECT 1 FROM public.project_panel_batches WHERE project_team_allocation_enabled) THEN RAISE EXCEPTION 'flagged'; END IF; END $x$;
                   ALTER TABLE public.project_panel_batches DROP COLUMN project_team_allocation_enabled; COMMIT;`);
    const s2 = await schemaText(c);
    check('after rollback the schema equals the pre-migration dev shape', JSON.stringify(s0) === JSON.stringify(s2), [...setDiff(s2, s0), ...setDiff(s0, s2)].join('; '));
    check('after rollback every legacy row is byte-identical to the baseline', diffSnapshots(h0, await snapshot(c)).length === 0, diffSnapshots(h0, await snapshot(c)).join('; '));
    // Re-apply after rollback.
    for (const file of ORDER) {
      const r = await run(c, file);
      check(`re-apply after rollback ${file.slice(0, 12)}`, r.ok, r.error || '');
    }
    check('legacy rows still byte-identical after re-apply', diffSnapshots(h0, await snapshot(c)).length === 0);
    await c.end(); c = null;

    // ------------------------------------------------------------------ Scenario 2: negative cases
    console.log('\n== Scenario 2: negative and upgrade cases');
    c2 = await buildDevShape(admin, dbArg);
    const seeded = await seedBaseline(c2);
    const g0 = await snapshot(c2);
    const sA = await schemaText(c2);

    let r = await run(c2, ORDER[3]);
    check('20261203_001 without 20261128_001 aborts with a clear message and changes nothing', !r.ok && /uq_notifications_professor_event/.test(r.error) && JSON.stringify(await schemaText(c2)) === JSON.stringify(sA), r.error);

    r = await run(c2, '20261129_001_project_schedule_events.sql.retired');
    check('retired 20261129_001 aborts if run by mistake', !r.ok && /RETIRED/.test(r.error), r.error);

    // Duplicate professor event key: M1 must abort and keep the duplicates (no silent skip).
    await c2.query(`INSERT INTO public.notifications (recipient_professor_id, notification_type, title, message, event_key)
                    VALUES ($1, 'X', 't', 'm', 'DUP:1'), ($1, 'X', 't', 'm', 'DUP:1')`, [seeded.profs[0]]);
    const gDup = await snapshot(c2);
    r = await run(c2, ORDER[0]);
    check('20261128_001 aborts on duplicate professor event keys and removes nothing',
      !r.ok && /duplicate professor event keys/.test(r.error) && diffSnapshots(gDup, await snapshot(c2)).length === 0 &&
      (await c2.query(`SELECT to_regclass('public.uq_notifications_professor_event') t`)).rows[0].t === null, r.error);
    await c2.query(`DELETE FROM public.notifications WHERE event_key = 'DUP:1'`);
    check('notifications back to the baseline after the test rows are removed', diffSnapshots(g0, await snapshot(c2)).length === 0);

    r = await run(c2, ORDER[0]); check('20261128_001 applies once duplicates are gone', r.ok, r.error || '');

    // Partial mapping in a DRAFT batch: one student of batch 2 belongs to a submitted team, 87 do not.
    const { rows: [team] } = await c2.query(
      `INSERT INTO public.project_mentor_teams (group_id, school, academic_session, admission_year, degree, created_by)
       VALUES ('PRJ-2024-001-001', $1, 2024, 2024, 'BTECH', $2) RETURNING id`, [SCHOOL, seeded.students[0]]);
    await c2.query(`INSERT INTO public.project_mentor_team_members (team_id, academic_session, entry_number, student_name, member_order) VALUES ($1, 2024, $2, 'S', 1)`, [team.id, seeded.students[0]]);
    await c2.query(`INSERT INTO public.project_submission_form1 (entry_number, name, project_title, session_year, team_id) VALUES ($1, 'S', 'T', 2024, $2)`, [seeded.students[0], team.id]);
    const gPart = await snapshot(c2);
    const sPart = await schemaText(c2);
    r = await run(c2, ORDER[1]);
    check('20261202_001 aborts on a partially mapped DRAFT batch and changes nothing',
      !r.ok && /partially mapped/.test(r.error) && JSON.stringify(await schemaText(c2)) === JSON.stringify(sPart) && diffSnapshots(gPart, await snapshot(c2)).length === 0, r.error);
    await c2.query('DELETE FROM public.project_submission_form1');
    await c2.query('DELETE FROM public.project_mentor_teams');
    check('partial-mapping fixtures removed; legacy rows equal the baseline again', diffSnapshots(g0, await snapshot(c2)).length === 0);
    r = await run(c2, ORDER[1]); check('20261202_001 then treats batch 2 as LEGACY and succeeds', r.ok && /1 legacy DRAFT/.test(r.notices.join(' ')), r.error || '');
    r = await run(c2, ORDER[2]); check('20261202_002 applies', r.ok, r.error || '');

    // Old two-event schedule shape (as the retired file created it) is upgraded in place, rows kept.
    const retired = sql('20261129_001_project_schedule_events.sql.retired').replace(/DO \$retired\$[\s\S]*?\$retired\$;/, '');
    await c2.query(retired);
    const oldSch = (await c2.query(`INSERT INTO public.project_schedule (coordinator_id, school, year, title) VALUES ($1, $2, 2024, 'Old') RETURNING id`, [seeded.coordinator, SCHOOL])).rows[0];
    await c2.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
                    VALUES ($1, 'MID_SEMESTER_PRESENTATION_I', 'n', 'd', '2026-12-01', '2026-12-01'), ($1, 'FINAL_PRESENTATION_II_REPORT', 'n', 'd', '2026-12-10', '2026-12-10')`, [oldSch.id]);
    const evBefore = (await c2.query('SELECT * FROM public.project_schedule_events ORDER BY id')).rows;
    r = await run(c2, ORDER[3]);
    check('20261203_001 upgrades the old two-event tables in place', r.ok, r.error || '');
    check('  existing schedule rows unchanged by the upgrade', JSON.stringify(evBefore) === JSON.stringify((await c2.query('SELECT * FROM public.project_schedule_events ORDER BY id')).rows));
    r = await run(c2, ORDER[3]); check('  and a re-run is a no-op', r.ok, r.error || '');
    let ok = false;
    try { await c2.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date) VALUES ($1, 'MENTOR_ALLOCATION', 'n', 'd', '2026-12-02', '2026-12-02')`, [oldSch.id]); ok = true; } catch { /* unexpected */ }
    check('  the three new event types are now accepted', ok);
    await c2.query(`DELETE FROM public.project_schedule_events WHERE event_type = 'MENTOR_ALLOCATION'`);
    await c2.query(sql('rollback/20261203_001_rollback_B_two_event_check.sql'));
    let rejected2 = false;
    try { await c2.query(`INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date) VALUES ($1, 'MENTOR_ALLOCATION', 'n', 'd', '2026-12-02', '2026-12-02')`, [oldSch.id]); } catch { rejected2 = true; }
    check('rollback B restores the two-event CHECK on old-shape tables and keeps their rows', rejected2 && (await c2.query('SELECT count(*)::int n FROM public.project_schedule_events')).rows[0].n === 2);
    r = await run(c2, ORDER[3]); check('20261203_001 can be applied again after rollback B', r.ok, r.error || '');
    // Rollback A refuses while rows exist.
    let refused = false;
    try { await c2.query(sql('rollback/20261203_001_rollback_A_drop_tables.sql')); } catch (e) { refused = /Rollback refused/.test(e.message); await c2.query('ROLLBACK').catch(() => {}); }
    check('rollback A refuses while schedule rows exist', refused && (await c2.query(`SELECT to_regclass('public.project_schedule') t`)).rows[0].t !== null);
    check('legacy rows still equal the baseline after all scenario-2 steps', diffSnapshots(g0, await snapshot(c2)).length === 0, diffSnapshots(g0, await snapshot(c2)).join('; '));
    await c2.end(); c2 = null;
  } catch (error) {
    check('rehearsal completed without an unexpected error', false, error.stack || error.message);
  } finally {
    for (const cl of [c, c2]) if (cl) await cl.end().catch(() => {});
    if (!keep) await admin.query(`DROP DATABASE IF EXISTS ${dbArg}`).catch(e => console.error('drop failed:', e.message));
    await admin.end();
  }
  console.log(`\n${results.filter(x => x.ok).length} passed, ${failures} failed.${keep ? '' : ' Disposable database dropped.'}`);
  process.exit(failures ? 1 : 0);
}
main();
