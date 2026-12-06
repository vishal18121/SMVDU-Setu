/**
 * Tests for the new code of coordinator-dates-logo-and-pending-schema-fixes, task 3.5.
 * Covers: Key Dates upsert route, notification text, migration 20261203_001, Form-I batch status and discard,
 * Property 3 (one Key Date per school, year and event) and Property 4 (discard is scoped and safe).
 *
 * Database: `smvdu_setu_e2e_test` ONLY (synthetic data). Never `smvdu_setu_db`.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/coordinatorDatesLogo.fix.postgres.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, signProfessorToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, 'migrations');
const FIVE = [
  'REGISTRATION_TEAMS_MENTOR_PREFERENCES', 'MENTOR_ALLOCATION', 'PROPOSAL_SYNOPSIS_SUBMISSION',
  'MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT',
];
const MIGRATION_FILE = '20261203_001_project_schedule_five_events.sql';

let pool;
let app;
let data;

const migrationSql = name => fs.readFileSync(path.join(MIGRATIONS, name), 'utf8');

async function applyMigrations() {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'these tests may write only to the E2E database');
    const { rows: [exists] } = await client.query(`SELECT to_regclass('public.project_schedule_events') AS t`);
    if (!exists.t) {
      for (const file of ['20261128_001_project_schedule_notification_idempotency.sql', '20261203_001_project_schedule_five_events.sql'])
        await client.query(migrationSql(file));
    }
    await client.query(migrationSql(MIGRATION_FILE));
  } finally {
    client.release();
  }
}

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  await applyMigrations();
  app = await startApp();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
});

after(async () => {
  if (skip) return;
  try {
    await app?.close();
    await pool?.end();
  } finally {
    await resetData();
  }
});

const tokenA = () => signProfessorToken(data.professors.projectA); // School A, Project Coordinator 2026 only
const tokenB = () => signProfessorToken(data.professors.projectB); // School B
const cleanSchedules = () => pool.query('DELETE FROM public.project_schedule');

async function createSchedule(token = tokenA(), year = YEAR_2) {
  const response = await app.request('POST', '/project-schedule', { token, body: { year: String(year), title: `Schedule ${year}` } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id;
}

const upsert = (scheduleId, type, date, { token = tokenA(), year = YEAR_2 } = {}) =>
  app.request('PUT', `/project-schedule/${scheduleId}/events/by-type/${type}?year=${year}`, { token, body: { date } });
const publish = (scheduleId, eventId, { token = tokenA(), year = YEAR_2 } = {}) =>
  app.request('POST', `/project-schedule/${scheduleId}/events/${eventId}/publish?year=${year}`, { token, body: {} });
const remove = (scheduleId, eventId, { token = tokenA(), year = YEAR_2 } = {}) =>
  app.request('DELETE', `/project-schedule/${scheduleId}/events/${eventId}?year=${year}`, { token });

// ── Upsert route ────────────────────────────────────────────────────────────

test('upsert: insert, change date and repeat the same date keep one row per event type', { skip }, async () => {
  await cleanSchedules();
  const scheduleId = await createSchedule();
  const first = await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-12-01');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.data.start_date, '2026-12-01');
  const changed = await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-12-05');
  const same = await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-12-05');
  assert.equal(changed.body.data.id, first.body.data.id);
  assert.equal(same.body.data.start_date, '2026-12-05');
  const { rows } = await pool.query('SELECT start_date::text AS d, end_date::text AS e FROM public.project_schedule_events WHERE schedule_id = $1', [scheduleId]);
  assert.deepEqual(rows, [{ d: '2026-12-05', e: '2026-12-05' }]);
});

test('upsert: invalid date, unknown type and wrong school or year are refused', { skip }, async () => {
  await cleanSchedules();
  const scheduleId = await createSchedule();
  assert.equal((await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-02-31')).status, 400);
  assert.equal((await upsert(scheduleId, 'MENTOR_ALLOCATION', 'tomorrow')).status, 400);
  assert.equal((await upsert(scheduleId, 'NOT_AN_EVENT', '2026-12-01')).status, 400);
  assert.equal((await upsert(scheduleId, 'toString', '2026-12-01')).status, 400);
  assert.equal((await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-12-01', { year: YEAR_1 })).status, 403, 'year not assigned');
  assert.equal((await upsert(scheduleId, 'MENTOR_ALLOCATION', '2026-12-01', { token: tokenB() })).status, 404, 'other school');
  const { rows: [count] } = await pool.query('SELECT count(*)::int AS n FROM public.project_schedule_events');
  assert.equal(count.n, 0);
});

test('notification text says "on <date>" for one day and "through" for a range; a changed date rewrites it', { skip }, async () => {
  await cleanSchedules();
  await pool.query(`DELETE FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
  const scheduleId = await createSchedule();
  const saved = await upsert(scheduleId, 'MID_SEMESTER_PRESENTATION_I', '2026-12-12');
  assert.equal((await publish(scheduleId, saved.body.data.id)).status, 200);
  const messages = async () => (await pool.query(
    `SELECT DISTINCT message FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`)).rows.map(row => row.message);
  let [message] = await messages();
  assert.match(message, /: on 2026-12-12\./);
  assert.doesNotMatch(message, /through/);
  await upsert(scheduleId, 'MID_SEMESTER_PRESENTATION_I', '2026-12-14');
  assert.deepEqual((await messages()).length, 1);
  [message] = await messages();
  assert.match(message, /: on 2026-12-14\./);
  const patched = await app.request('PATCH', `/project-schedule/${scheduleId}/events/${saved.body.data.id}?year=${YEAR_2}`,
    { token: tokenA(), body: { startDate: '2026-12-14', endDate: '2026-12-16' } });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  [message] = await messages();
  assert.match(message, /2026-12-14 through 2026-12-16/);
});

// ── Migration 20261203_001 ──────────────────────────────────────────────────

async function withMigrationScratch(work) {
  const client = await connectGuarded(pool);
  try {
    await client.query('DELETE FROM public.project_schedule');
    await work(client);
  } finally {
    await client.query('DELETE FROM public.project_schedule').catch(() => {});
    await client.query(migrationSql(MIGRATION_FILE)).catch(() => {});
    client.release();
  }
}

const constraintNames = async client => (await client.query(
  `SELECT conname FROM pg_constraint WHERE conrelid = 'public.project_schedule_events'::regclass ORDER BY conname`)).rows.map(row => row.conname);

test('migration 20261203_001: succeeds, is re-runnable and enforces five types and one row per type', { skip }, async () => {
  await withMigrationScratch(async client => {
    await client.query(migrationSql(MIGRATION_FILE));
    await client.query(migrationSql(MIGRATION_FILE));
    const names = await constraintNames(client);
    assert.ok(names.includes('project_schedule_events_one_per_type'));
    assert.equal(names.filter(name => name === 'project_schedule_events_event_type_check').length, 1);
    const { rows: [schedule] } = await client.query(
      `INSERT INTO public.project_schedule (coordinator_id, school, year, title) VALUES ($1, $2, $3, 'T') RETURNING id`,
      [data.professors.projectA.professor_id, SCHOOL_A, YEAR_2]);
    for (const type of FIVE) {
      await client.query(
        `INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
         VALUES ($1, $2, 'n', 'd', '2026-12-01', '2026-12-01')`, [schedule.id, type]);
    }
    await assert.rejects(client.query(
      `INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
       VALUES ($1, 'MENTOR_ALLOCATION', 'n', 'd', '2026-12-02', '2026-12-02')`, [schedule.id]), /one_per_type/);
    await assert.rejects(client.query(
      `INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
       VALUES ($1, 'OTHER', 'n', 'd', '2026-12-02', '2026-12-02')`, [schedule.id]), /event_type_check/);
  });
});

test('migration 20261203_001: preflight aborts without change on duplicates, unknown types and missing tables', { skip }, async () => {
  await withMigrationScratch(async client => {
    const { rows: [schedule] } = await client.query(
      `INSERT INTO public.project_schedule (coordinator_id, school, year, title) VALUES ($1, $2, $3, 'T') RETURNING id`,
      [data.professors.projectA.professor_id, SCHOOL_A, YEAR_2]);
    const insert = type => client.query(
      `INSERT INTO public.project_schedule_events (schedule_id, event_type, event_name, description, start_date, end_date)
       VALUES ($1, $2, 'n', 'd', '2026-12-01', '2026-12-01')`, [schedule.id, type]);

    // Duplicate (schedule_id, event_type): drop the unique constraint to create one.
    await client.query('ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_one_per_type');
    await insert('MENTOR_ALLOCATION');
    await insert('MENTOR_ALLOCATION');
    await assert.rejects(client.query(migrationSql(MIGRATION_FILE)), /duplicate/);
    await client.query('ROLLBACK');
    assert.ok(!(await constraintNames(client)).includes('project_schedule_events_one_per_type'), 'a failed preflight changed the schema');
    await client.query('DELETE FROM public.project_schedule_events');

    // Event type outside the five: drop the CHECK to create one.
    await client.query('ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_event_type_check');
    await insert('OTHER');
    await assert.rejects(client.query(migrationSql(MIGRATION_FILE)), /outside the five/);
    await client.query('ROLLBACK');
    assert.ok(!(await constraintNames(client)).includes('project_schedule_events_event_type_check'), 'a failed preflight changed the schema');
    await client.query('DELETE FROM public.project_schedule_events');

    // Missing table: rename inside a transaction and roll back.
    await client.query('BEGIN');
    try {
      await client.query('ALTER TABLE public.project_schedule_events RENAME TO project_schedule_events_hidden');
      await assert.rejects(client.query(migrationSql(MIGRATION_FILE)), /required/);
    } finally {
      await client.query('ROLLBACK');
    }
  });
});

// ── Form-I batch status and discard ─────────────────────────────────────────

async function insertBatch(school, year, status, professorId) {
  const { rows: [batch] } = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel, finalized_at)
     VALUES ($1, $2, $3, $4::varchar, 2, 3, CASE WHEN $4::varchar = 'FINALIZED' THEN NOW() ELSE NULL END) RETURNING id`,
    [school, String(year), professorId, status]);
  const { rows: [panel] } = await pool.query(
    'INSERT INTO public.project_panels (batch_id, panel_number) VALUES ($1, 1) RETURNING id', [batch.id]);
  await pool.query(
    'INSERT INTO public.project_panel_members (batch_id, panel_id, professor_id, member_order) VALUES ($1, $2, $3, 1)',
    [batch.id, panel.id, professorId]);
  await pool.query(
    'INSERT INTO public.project_panel_students (batch_id, panel_id, entry_number, student_order) VALUES ($1, $2, $3, 1)',
    [batch.id, panel.id, `E2E-${batch.id}`]);
  return batch.id;
}

const clearBatches = () => pool.query('DELETE FROM public.project_panel_batches');
const discard = (id, body, token = tokenA()) => app.request('DELETE', `/project-panel/batches/${id}`, { token, body });
const batchCounts = async () => (await pool.query(
  `SELECT (SELECT count(*) FROM public.project_panel_batches)::int AS batches,
          (SELECT count(*) FROM public.project_panels)::int AS panels,
          (SELECT count(*) FROM public.project_panel_members)::int AS members,
          (SELECT count(*) FROM public.project_panel_students)::int AS students`)).rows[0];

test('batch status: reports counts, canDiscard, and no batch', { skip }, async () => {
  await clearBatches();
  const none = await app.request('GET', `/project-panel/batch-status?sessionYear=${YEAR_2}`, { token: tokenA() });
  assert.deepEqual(none.body, { exists: false, canDiscard: false });
  const id = await insertBatch(SCHOOL_A, YEAR_2, 'DRAFT', data.professors.projectA.professor_id);
  const status = await app.request('GET', `/project-panel/batch-status?sessionYear=${YEAR_2}`, { token: tokenA() });
  assert.equal(status.status, 200);
  assert.deepEqual(
    { ...status.body, allocationFileId: undefined },
    { exists: true, id: String(id), status: 'DRAFT', panelCount: 1, memberCount: 1, studentCount: 1, teamAssignmentCount: 0, allocationFileId: undefined, canDiscard: true });
  assert.equal((await app.request('GET', `/project-panel/batch-status?sessionYear=${YEAR_1}`, { token: tokenA() })).status, 403);
  await clearBatches();
});

test('discard: removes a DRAFT batch with its children and leaves the allocation files table alone', { skip }, async () => {
  await clearBatches();
  const files = (await pool.query('SELECT count(*)::int AS n FROM public.panel_allocation_files')).rows[0].n;
  const id = await insertBatch(SCHOOL_A, YEAR_2, 'DRAFT', data.professors.projectA.professor_id);
  const response = await discard(id, { confirm: true, sessionYear: String(YEAR_2) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(await batchCounts(), { batches: 0, panels: 0, members: 0, students: 0 });
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM public.panel_allocation_files')).rows[0].n, files);
});

test('discard: refuses FINALIZED, missing confirm, wrong school and wrong year, and changes nothing', { skip }, async () => {
  await clearBatches();
  const finalized = await insertBatch(SCHOOL_A, YEAR_2, 'FINALIZED', data.professors.projectA.professor_id);
  const other = await insertBatch(SCHOOL_B, YEAR_2, 'DRAFT', data.professors.projectB.professor_id);
  const before = await batchCounts();
  assert.equal((await discard(finalized, { confirm: true, sessionYear: String(YEAR_2) })).status, 409);
  assert.equal((await discard(finalized, { sessionYear: String(YEAR_2) })).status, 400);
  assert.equal((await discard(finalized, { confirm: 'true', sessionYear: String(YEAR_2) })).status, 400);
  assert.equal((await discard(other, { confirm: true, sessionYear: String(YEAR_2) })).status, 404, 'other school');
  assert.equal((await discard(finalized, { confirm: true, sessionYear: String(YEAR_1) })).status, 403, 'year not assigned');
  assert.equal((await discard('abc', { confirm: true, sessionYear: String(YEAR_2) })).status, 400);
  assert.deepEqual(await batchCounts(), before);
  assert.ok(batchBlocksForm1(await app.request('POST', '/project-form1/window',
    { token: tokenA(), body: { startDate: '2026-12-01', endDate: '2026-12-31', sessionYear: String(YEAR_2), formType: 'FORM1' } })));
  await clearBatches();
});

const batchBlocksForm1 = response => response.status === 409 && response.body?.batch?.status === 'FINALIZED';

test('discard: works when the team assignment tables are absent (before migration 20261202_001)', { skip }, async () => {
  await clearBatches();
  const id = await insertBatch(SCHOOL_A, YEAR_2, 'DRAFT', data.professors.projectA.professor_id);
  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    // Hide the tables for this one transaction only; the request runs on another connection, so check the helper directly.
    const { getProjectPanelBatchSummary } = await import('./projectForm1Eligibility.js');
    await client.query('DROP TABLE IF EXISTS public.project_panel_team_assignment_members');
    await client.query('DROP TABLE IF EXISTS public.project_panel_team_assignments');
    const summary = await getProjectPanelBatchSummary(client, SCHOOL_A, YEAR_2);
    assert.equal(summary.teamAssignmentCount, 0);
    assert.equal(summary.id, String(id));
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
  await clearBatches();
});

// ── Property 3: one Key Date per school, session year and event ─────────────

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('Property 3: random save, change, remove and notify sequences keep one row per event and no stale notification', { skip }, async () => {
  for (let seed = 1; seed <= 12; seed += 1) {
    const random = mulberry32(seed);
    await cleanSchedules();
    await pool.query(`DELETE FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
    const scheduleId = await createSchedule();
    const model = new Map(); // event type -> { id, date, published }
    const trace = [];
    for (let step = 0; step < 14; step += 1) {
      const type = FIVE[Math.floor(random() * FIVE.length)];
      const action = ['save', 'save', 'notify', 'remove'][Math.floor(random() * 4)];
      const date = `2026-12-${String(1 + Math.floor(random() * 28)).padStart(2, '0')}`;
      trace.push(`${action}:${type}:${date}`);
      if (action === 'save') {
        const response = await upsert(scheduleId, type, date);
        assert.equal(response.status, 200, `seed ${seed}: ${JSON.stringify(response.body)}`);
        model.set(type, { id: response.body.data.id, date, published: model.get(type)?.published ?? false });
      } else if (action === 'notify' && model.has(type)) {
        const entry = model.get(type);
        assert.equal((await publish(scheduleId, entry.id)).status, 200, `seed ${seed}`);
        entry.published = true;
      } else if (action === 'remove' && model.has(type)) {
        assert.equal((await remove(scheduleId, model.get(type).id)).status, 200, `seed ${seed}`);
        model.delete(type);
      }

      const { rows: events } = await pool.query(
        'SELECT id::text AS id, event_type, start_date::text AS d FROM public.project_schedule_events WHERE schedule_id = $1', [scheduleId]);
      assert.equal(new Set(events.map(row => row.event_type)).size, events.length, `seed ${seed}: duplicate row ${trace.join(' ')}`);
      assert.deepEqual(
        events.map(row => [row.event_type, row.id, row.d]).sort(),
        [...model.entries()].map(([eventType, entry]) => [eventType, String(entry.id), entry.date]).sort(),
        `seed ${seed}: stored rows differ from the model after ${trace.join(' ')}`);

      const { rows: notes } = await pool.query(
        `SELECT DISTINCT event_key, message FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
      const live = new Map([...model.values()].map(entry => [`PROJECT_SCHEDULE_EVENT:${entry.id}`, entry]));
      for (const note of notes) {
        const entry = live.get(note.event_key);
        assert.ok(entry, `seed ${seed}: notification for a removed or replaced date (${note.event_key}) after ${trace.join(' ')}`);
        assert.match(note.message, new RegExp(`: on ${entry.date}\\.`), `seed ${seed}: stale date in notification after ${trace.join(' ')}`);
      }
    }
  }
});

// ── Property 4: discard is scoped and safe ──────────────────────────────────

test('Property 4: discard deletes exactly the matching DRAFT batch and its children', { skip }, async () => {
  const professorA = data.professors.projectA.professor_id;
  const professorB = data.professors.projectB.professor_id;
  const cells = [[SCHOOL_A, YEAR_2, professorA], [SCHOOL_A, YEAR_1, professorA], [SCHOOL_B, YEAR_2, professorB], [SCHOOL_B, YEAR_1, professorB]];
  for (let seed = 1; seed <= 20; seed += 1) {
    const random = mulberry32(seed * 7919);
    await clearBatches();
    const ids = [];
    for (const [school, year, professorId] of cells) {
      if (random() < 0.8) ids.push({ school, year, id: await insertBatch(school, year, random() < 0.5 ? 'DRAFT' : 'FINALIZED', professorId) });
    }
    if (!ids.length) continue;
    const target = ids[Math.floor(random() * ids.length)];
    const before = await pool.query('SELECT id::text AS id, status FROM public.project_panel_batches ORDER BY id');
    const response = await discard(target.id, { confirm: true, sessionYear: String(YEAR_2) });
    const after = await pool.query('SELECT id::text AS id, status FROM public.project_panel_batches ORDER BY id');
    const targetStatus = before.rows.find(row => row.id === String(target.id)).status;
    const shouldDelete = target.school === SCHOOL_A && target.year === YEAR_2 && targetStatus === 'DRAFT';
    const expected = shouldDelete ? before.rows.filter(row => row.id !== String(target.id)) : before.rows;
    assert.deepEqual(after.rows, expected, `seed ${seed}: batches after discard (status ${response.status})`);
    const counts = await batchCounts();
    assert.deepEqual(counts, { batches: expected.length, panels: expected.length, members: expected.length, students: expected.length },
      `seed ${seed}: children of other batches changed`);
  }
  await clearBatches();
});
