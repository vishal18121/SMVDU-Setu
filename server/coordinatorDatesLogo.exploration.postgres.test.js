/**
 * Bug condition exploration tests: coordinator-dates-logo-and-pending-schema-fixes, task 1.
 * Server and file checks. The browser checks are in e2e/browser/20-coordinator-dates-logo-exploration.spec.ts.
 *
 * Database: `smvdu_setu_e2e_test` ONLY (synthetic data). Never `smvdu_setu_db`.
 * Setup applies the two schedule prerequisite migrations (20261128_001; 20261203_001 then creates the schedule tables)
 * to the E2E database only, because the E2E rebuild script does not include them.
 *
 * These tests encode the EXPECTED behavior. They are expected to FAIL on unfixed code, except the
 * pending-schema check, which passes on the E2E database and confirms that dev differs only by missing objects.
 * Do not fix them here.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/coordinatorDatesLogo.exploration.postgres.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, 'migrations');
const FIVE_EVENT_TYPES = [
  'REGISTRATION_TEAMS_MENTOR_PREFERENCES', 'MENTOR_ALLOCATION', 'PROPOSAL_SYNOPSIS_SUBMISSION',
  'MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT',
];

let pool;
let app;
let data;

async function applyScheduleMigrations() {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'exploration tests may write only to the E2E database');
    const { rows: [exists] } = await client.query(`SELECT to_regclass('public.project_schedule_events') AS t`);
    const files = exists.t ? [] : ['20261128_001_project_schedule_notification_idempotency.sql'];
    // 20261203_001 is idempotent; it allows the five Key Dates event types (E2E database only).
    files.push('20261203_001_project_schedule_five_events.sql');
    for (const file of files) {
      await client.query(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'));
    }
  } finally {
    client.release();
  }
}

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  await applyScheduleMigrations();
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

const coordinatorToken = () => signProfessorToken(data.professors.projectA);

// ── Issue 1 (file part): logo image size and transparency ───────────────────

function pngCornerAlpha(buffer) {
  assert.equal(buffer.subarray(1, 4).toString(), 'PNG', 'not a PNG file');
  let offset = 8; let colorType; const idat = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.subarray(offset + 4, offset + 8).toString();
    const body = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') colorType = body[9];
    if (type === 'IDAT') idat.push(body);
    offset += 12 + length;
  }
  // First byte of row 0 is the filter type; for pixel 0 every filter leaves the raw bytes unchanged.
  const raw = zlib.inflateSync(Buffer.concat(idat));
  if (colorType === 6) return raw[1 + 3];
  if (colorType === 4) return raw[1 + 1];
  return 255; // no alpha channel: opaque
}

test('REAL issue 1 (file): the logo image is under 200,000 bytes and its corner pixel is transparent', () => {
  const file = path.resolve(HERE, '..', 'src', 'assets', 'SMVDU_Logo.png');
  const buffer = fs.readFileSync(file);
  const alpha = pngCornerAlpha(buffer);
  assert.ok(buffer.length < 200_000 && alpha === 0,
    `logo is ${buffer.length} bytes (limit 200000) and corner pixel alpha is ${alpha} (expected 0)`);
});

// ── Issue 3: Key Dates replace, one row per event, five event types ─────────

test('REAL issue 3: notifying event E with date A and then date B stores one schedule row and recipients see B', { skip }, async () => {
  const token = coordinatorToken();
  await pool.query('DELETE FROM public.project_schedule');
  const created = await app.request('POST', '/project-schedule', { token, body: { year: String(YEAR_2), title: 'Project Schedule 2026' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const scheduleId = created.body.data.id;
  // Save & Notify as the card does it: upsert the date by event type, then publish the event.
  const send = async date => {
    const saved = await app.request('PUT', `/project-schedule/${scheduleId}/events/by-type/REGISTRATION_TEAMS_MENTOR_PREFERENCES?year=${YEAR_2}`,
      { token, body: { date } });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    return app.request('POST', `/project-schedule/${scheduleId}/events/${saved.body.data.id}/publish?year=${YEAR_2}`, { token, body: {} });
  };
  const first = await send('2026-12-01');
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const second = await send('2026-12-05');
  assert.equal(second.status, 200, JSON.stringify(second.body));

  const { rows: events } = await pool.query(
    `SELECT e.event_type, e.start_date::text AS start_date
       FROM public.project_schedule_events e JOIN public.project_schedule s ON s.id = e.schedule_id
      WHERE s.school = $1 AND s.year = $2`, [SCHOOL_A, YEAR_2]);
  const { rows: messages } = await pool.query(
    `SELECT message FROM public.notifications
      WHERE related_role = 'PROJECT_COORDINATOR' AND notification_type = 'SCHEDULE_PUBLISHED'
        AND recipient_student_entry_number IS NOT NULL`);
  const stale = messages.filter(row => !/2026-12-05|5 Dec|December 5|05\/12\/2026/i.test(row.message));
  assert.ok(events.length === 1 && messages.length > 0 && stale.length === 0,
    `stored schedule event rows: ${events.length} (expected 1); second notify response ${JSON.stringify(second.body)}; `
    + `${stale.length} of ${messages.length} student notifications do not show the new date (sample: ${JSON.stringify(messages[0]?.message)})`);
});

test('REAL issue 3: all five Key Dates event types can be saved', { skip }, async () => {
  const token = coordinatorToken();
  await pool.query('DELETE FROM public.project_schedule');
  const created = await app.request('POST', '/project-schedule', { token, body: { year: String(YEAR_2), title: 'Project Schedule 2026' } });
  assert.ok([200, 201].includes(created.status), `schedule create failed: ${created.status} ${JSON.stringify(created.body)}`);
  const scheduleId = created.body?.data?.id ?? created.body?.id ?? created.body?.schedule?.id;
  assert.ok(scheduleId, `no schedule id in ${JSON.stringify(created.body)}`);
  const results = {};
  for (const eventType of FIVE_EVENT_TYPES) {
    const response = await app.request('POST', `/project-schedule/${scheduleId}/events?year=${YEAR_2}`, {
      token, body: { year: String(YEAR_2), eventType, startDate: '2026-12-10', endDate: '2026-12-10' },
    });
    results[eventType] = response.status;
  }
  const rejected = Object.entries(results).filter(([, status]) => status !== 201);
  assert.deepEqual(rejected, [],
    `event types not accepted (status): ${JSON.stringify(Object.fromEntries(rejected))}; all results ${JSON.stringify(results)}`);
});

// ── Issue 5: Form-I blocked by a DRAFT panel batch ──────────────────────────

async function insertDraftBatch() {
  const { rows: [batch] } = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
     VALUES ($1, $2, $3, 'DRAFT', 2, 3) RETURNING id`,
    [SCHOOL_A, String(YEAR_2), data.professors.projectA.professor_id]);
  return batch.id;
}
const form1Body = { startDate: '2026-12-01', endDate: '2026-12-31', sessionYear: String(YEAR_2), formType: 'FORM1' };

test('REAL issue 5: a blocked Form-I response shows what the batch contains', { skip }, async () => {
  const batchId = await insertDraftBatch();
  try {
    const response = await app.request('POST', '/project-form1/window', { token: coordinatorToken(), body: form1Body });
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.ok(response.body?.batch && response.body.batch.status === 'DRAFT' && 'panelCount' in response.body.batch,
      `409 carries no batch summary: ${JSON.stringify(response.body)}`);
  } finally {
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batchId]);
  }
});

test('REAL issue 5: a status route and a confirmed discard route exist, and Form-I is created after discard', { skip }, async () => {
  const batchId = await insertDraftBatch();
  const token = coordinatorToken();
  try {
    const status = await app.request('GET', `/project-panel/batch-status?sessionYear=${YEAR_2}`, { token });
    const discard = await app.request('DELETE', `/project-panel/batches/${batchId}`, { token, body: { confirm: true, sessionYear: String(YEAR_2) } });
    const retry = await app.request('POST', '/project-form1/window', { token, body: form1Body });
    assert.ok(status.status === 200 && discard.status === 200 && retry.status === 201,
      `batch-status ${status.status}, discard ${discard.status}, Form-I after discard ${retry.status} (expected 200, 200, 201)`);
  } finally {
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batchId]);
  }
});

// ── Issues 2 and 4: pending schema (expected to PASS on the E2E database) ───

test('REAL issues 2 and 4: with migrations applied, Best Projects and Project panel allocation do not answer SCHEMA_MIGRATION_PENDING', { skip }, async () => {
  const token = coordinatorToken();
  const best = await app.request('GET', `/project-mentor/${YEAR_2}/best-projects`, { token });
  const panels = await app.request('GET', `/panel-management/project?year=${YEAR_2}`, { token });
  const student = data.students[SCHOOL_A][YEAR_2][0];
  const studentBest = await app.request('GET', '/student/best-projects', { token: signStudentToken(student) });
  for (const [name, response] of [['coordinator best projects', best], ['project panel allocation', panels], ['student best projects', studentBest]]) {
    assert.notEqual(response.status, 503, `${name}: ${JSON.stringify(response.body)}`);
    assert.notEqual(response.body?.code, 'SCHEMA_MIGRATION_PENDING', name);
  }
});
