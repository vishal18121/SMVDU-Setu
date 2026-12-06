/**
 * Preservation tests: coordinator-dates-logo-and-pending-schema-fixes, task 2.
 * They capture behavior that must NOT change (isBugCondition false) and must PASS on the UNFIXED code.
 *
 * Database: `smvdu_setu_e2e_test` ONLY (synthetic data). Never `smvdu_setu_db`.
 * The two 503 checks rename a table inside the E2E database for the length of one request and restore it
 * in `finally`. That is the "scratch" database for the missing-schema case.
 * Setup applies the two schedule prerequisite migrations (20261128_001; the retired 20261129_001 is not used) to the E2E database only.
 * Nothing here uses the new routes or the new migration (20261203_001); only behavior that exists today.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/coordinatorDatesLogo.preservation.postgres.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS = path.join(HERE, 'migrations');

let pool;
let app;
let data;

async function applyScheduleMigrations() {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'preservation tests may write only to the E2E database');
    const { rows: [exists] } = await client.query(`SELECT to_regclass('public.project_schedule_events') AS t`);
    if (exists.t) return;
    for (const file of ['20261128_001_project_schedule_notification_idempotency.sql', '20261203_001_project_schedule_five_events.sql']) {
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

const tokenA = () => signProfessorToken(data.professors.projectA);   // School A, Project Coordinator 2026 only
const tokenB = () => signProfessorToken(data.professors.projectB);   // School B, Project Coordinator (any year)
const cleanSchedules = () => pool.query('DELETE FROM public.project_schedule');

async function createSchedule(token, year) {
  const response = await app.request('POST', '/project-schedule', { token, body: { year: String(year), title: `Schedule ${year}` } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id;
}

async function createEvent(token, scheduleId, year, eventType = 'MID_SEMESTER_PRESENTATION_I', date = '2026-12-10') {
  const response = await app.request('POST', `/project-schedule/${scheduleId}/events?year=${year}`, {
    token, body: { year: String(year), eventType, startDate: date, endDate: date },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body.data.id;
}

/** Renames a table in the E2E database for the duration of `work`, then restores it. */
async function withMissingTable(table, work) {
  const client = await connectGuarded(pool);
  const hidden = `${table}__hidden_by_test`;
  await client.query(`ALTER TABLE public.${table} RENAME TO ${hidden}`);
  try {
    return await work();
  } finally {
    await client.query(`ALTER TABLE public.${hidden} RENAME TO ${table}`);
    client.release();
  }
}

// ── 3.2: a genuinely missing table still answers 503 SCHEMA_MIGRATION_PENDING ──

function check(name, response) {
  assert.equal(response.status, 503, `${name}: ${JSON.stringify(response.body)}`);
  assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING', name);
  const text = JSON.stringify(response.body);
  assert.doesNotMatch(text, /\.sql|\d{8}_\d{3}|relation|does not exist|SELECT |public\./i, `${name} leaks internals: ${text}`);
}

test('PRESERVE 3.2: a missing Best Projects table answers 503 SCHEMA_MIGRATION_PENDING with no SQL or file names', { skip }, async () => {
  await withMissingTable('project_best_project_sets', async () => {
    const coordinator = await app.request('GET', `/project-mentor/${YEAR_2}/best-projects`, { token: tokenA() });
    check('coordinator', coordinator);
  });
  await withMissingTable('project_best_project_selections', async () => {
    const student = await app.request('GET', '/student/best-projects',
      { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) });
    check('student', student);
  });
});

test('PRESERVE 3.2: a missing project schedule table answers 503 SCHEMA_MIGRATION_PENDING with no SQL or file names', { skip }, async () => {
  await withMissingTable('project_schedule', async () => {
    const response = await app.request('GET', `/project-schedule?year=${YEAR_2}`, { token: tokenA() });
    assert.equal(response.status, 503, JSON.stringify(response.body));
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
    assert.doesNotMatch(JSON.stringify(response.body), /\.sql|\d{8}_\d{3}|relation|does not exist|SELECT |public\./i);
  });
});

// ── 3.4: audience of a published event, one row per recipient per event ───────

test('PRESERVE 3.4: publishing an event notifies school students and faculty once each, and nothing else', { skip }, async () => {
  await cleanSchedules();
  await pool.query(`DELETE FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
  const token = tokenA();
  const scheduleId = await createSchedule(token, YEAR_2);
  const eventId = await createEvent(token, scheduleId, YEAR_2);
  const key = `PROJECT_SCHEDULE_EVENT:${eventId}`;

  // Publishing repeatedly must stay idempotent per recipient.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await app.request('POST', `/project-schedule/${scheduleId}/events/${eventId}/publish?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    if (attempt === 0) assert.equal(response.body.studentCount, 4);
    else assert.equal(response.body.studentCount + response.body.professorCount, 0, `attempt ${attempt} added rows`);
  }

  const { rows: students } = await pool.query(
    `SELECT recipient_student_entry_number AS id, count(*)::int AS n FROM public.notifications
      WHERE event_key = $1 AND recipient_student_entry_number IS NOT NULL GROUP BY 1 ORDER BY 1`, [key]);
  assert.deepEqual(students.map(r => r.id), data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort());
  assert.ok(students.every(r => r.n === 1), 'a student received more than one notification');

  const { rows: faculty } = await pool.query(
    `SELECT recipient_professor_id AS id, count(*)::int AS n FROM public.notifications
      WHERE event_key = $1 AND recipient_professor_id IS NOT NULL GROUP BY 1`, [key]);
  const ids = faculty.map(r => r.id);
  assert.ok(faculty.length > 0 && faculty.every(r => r.n === 1), 'faculty rows missing or duplicated');
  assert.ok(ids.includes(data.professors.projectA.professor_id) && ids.includes(data.professors.mentorA.professor_id));
  assert.ok(!ids.includes(data.professors.projectB.professor_id) && !ids.includes(data.professors.mentorB.professor_id),
    'a School B professor was notified');

  const { rows: [total] } = await pool.query(
    `SELECT count(*)::int AS n FROM public.notifications WHERE event_key = $1`, [key]);
  assert.equal(total.n, students.length + faculty.length, 'rows outside student and faculty audience exist');
});

test('PRESERVE 3.4: legacy notify keeps its audience and stores one row per recipient per event id', { skip }, async () => {
  await pool.query(`DELETE FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
  const send = () => app.request('POST', '/project-schedule/notify', {
    token: tokenA(), body: { year: String(YEAR_2), eventId: 'preserve_registration', eventLabel: 'Registration', eventDate: '2026-12-01' },
  });
  const first = await send();
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.studentCount, 4);
  assert.ok(first.body.professorCount >= 1);
  const again = await send();
  assert.equal(again.status, 200);
  assert.equal(again.body.notifiedCount, 0, 'a recipient was notified twice for the same event');
  const { rows: [row] } = await pool.query(
    `SELECT count(*)::int AS n FROM public.notifications
      WHERE notification_type = 'SCHEDULE_PUBLISHED' AND recipient_student_entry_number LIKE '26SB%'`);
  assert.equal(row.n, 0, 'School B students were notified');
});

// ── 3.5: non-assigned coordinators get 403 from every schedule route ──────────

test('PRESERVE 3.5: a coordinator who is not assigned for the year gets 403 from every schedule route', { skip }, async () => {
  await cleanSchedules();
  const scheduleId = await createSchedule(tokenA(), YEAR_2);
  const eventId = await createEvent(tokenA(), scheduleId, YEAR_2);

  // Callers: School A project coordinator asking for 2025 (assigned for 2026 only), an internship coordinator,
  // a mentor with no coordinator role, and a student.
  const callers = [
    ['projectA, other year', tokenA(), YEAR_1],
    ['internship coordinator', signProfessorToken(data.professors.internshipA), YEAR_2],
    ['mentor', signProfessorToken(data.professors.mentorA), YEAR_2],
    ['student', signStudentToken(data.students[SCHOOL_A][YEAR_2][0]), YEAR_2],
  ];
  const routes = year => [
    ['GET', `/project-schedule?year=${year}`, undefined],
    ['POST', '/project-schedule', { year: String(year), title: 'Denied' }],
    ['PATCH', `/project-schedule/${scheduleId}?year=${year}`, { title: 'Denied' }],
    ['POST', `/project-schedule/${scheduleId}/publish?year=${year}`, {}],
    ['POST', `/project-schedule/${scheduleId}/events?year=${year}`,
      { year: String(year), eventType: 'MID_SEMESTER_PRESENTATION_I', startDate: '2026-12-11', endDate: '2026-12-11' }],
    ['PATCH', `/project-schedule/${scheduleId}/events/${eventId}?year=${year}`, { startDate: '2026-12-12', endDate: '2026-12-12' }],
    ['POST', `/project-schedule/${scheduleId}/events/${eventId}/publish?year=${year}`, {}],
    ['DELETE', `/project-schedule/${scheduleId}/events/${eventId}?year=${year}`, undefined],
    ['DELETE', `/project-schedule/${scheduleId}?year=${year}`, undefined],
    ['POST', '/project-schedule/notify', { year: String(year), eventId: 'denied', eventLabel: 'Denied', eventDate: '2026-12-01' }],
  ];
  for (const [name, token, year] of callers) {
    for (const [method, url, body] of routes(year)) {
      const response = await app.request(method, url, { token, body });
      assert.equal(response.status, 403, `${name}: ${method} ${url} answered ${response.status} ${JSON.stringify(response.body)}`);
    }
  }
  const { rows: [row] } = await pool.query(
    `SELECT (SELECT count(*) FROM public.project_schedule)::int AS schedules,
            (SELECT count(*) FROM public.project_schedule_events)::int AS events`);
  assert.deepEqual(row, { schedules: 1, events: 1 }, 'a denied request changed the schedule');
});

// ── 3.6: other schools and other session years stay separate ─────────────────

test('PRESERVE 3.6: schedules, dates and notifications of another school stay unchanged', { skip }, async () => {
  await cleanSchedules();
  const idB = await createSchedule(tokenB(), YEAR_2);
  const eventB = await createEvent(tokenB(), idB, YEAR_2, 'FINAL_PRESENTATION_II_REPORT', '2026-12-20');
  const idA = await createSchedule(tokenA(), YEAR_2);
  const eventA = await createEvent(tokenA(), idA, YEAR_2);

  const listA = await app.request('GET', `/project-schedule?year=${YEAR_2}`, { token: tokenA() });
  const listB = await app.request('GET', `/project-schedule?year=${YEAR_2}`, { token: tokenB() });
  assert.deepEqual(listA.body.data.map(s => String(s.id)), [String(idA)]);
  assert.deepEqual(listB.body.data.map(s => String(s.id)), [String(idB)]);

  // A cannot reach B's schedule by id.
  const reach = await app.request('DELETE', `/project-schedule/${idB}/events/${eventB}?year=${YEAR_2}`, { token: tokenA() });
  assert.equal(reach.status, 404, JSON.stringify(reach.body));

  // Changing and removing A's event leaves B's date alone.
  await app.request('PATCH', `/project-schedule/${idA}/events/${eventA}?year=${YEAR_2}`, { token: tokenA(), body: { startDate: '2026-12-15', endDate: '2026-12-15' } });
  await app.request('DELETE', `/project-schedule/${idA}/events/${eventA}?year=${YEAR_2}`, { token: tokenA() });
  const { rows } = await pool.query(
    `SELECT start_date::text AS d FROM public.project_schedule_events WHERE schedule_id = $1`, [idB]);
  assert.deepEqual(rows, [{ d: '2026-12-20' }]);
});

test('PRESERVE 3.6: a panel batch in one school or year does not block Form-I elsewhere', { skip }, async () => {
  const batch = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
     VALUES ($1, $2, $3, 'DRAFT', 2, 3) RETURNING id`, [SCHOOL_B, String(YEAR_2), data.professors.projectB.professor_id]);
  try {
    const body = { startDate: '2026-12-01', endDate: '2026-12-31', sessionYear: String(YEAR_2), formType: 'FORM1' };
    const other = await app.request('POST', '/project-form1/window', { token: tokenA(), body });
    assert.equal(other.status, 201, JSON.stringify(other.body));
    const same = await app.request('POST', '/project-form1/window', { token: tokenB(), body });
    assert.equal(same.status, 409, JSON.stringify(same.body));
  } finally {
    await pool.query(`DELETE FROM public.submission WHERE type = 'Project'`);
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batch.rows[0].id]);
  }
});

// ── 3.7 / 3.8: Form-I and Form-II windows against panel batches ──────────────

const formBody = formType => ({ startDate: '2026-12-01', endDate: '2026-12-31', sessionYear: String(YEAR_2), formType });

test('PRESERVE 3.7: Form-I with no panel batch returns 201, and Form-II returns 201 even with a batch', { skip }, async () => {
  await pool.query(`DELETE FROM public.submission WHERE type = 'Project'`);
  const form1 = await app.request('POST', '/project-form1/window', { token: tokenA(), body: formBody('FORM1') });
  assert.equal(form1.status, 201, JSON.stringify(form1.body));
  assert.ok(form1.body.windowId);

  const batch = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
     VALUES ($1, $2, $3, 'DRAFT', 2, 3) RETURNING id`, [SCHOOL_A, String(YEAR_2), data.professors.projectA.professor_id]);
  try {
    const form2 = await app.request('POST', '/project-form1/window', { token: tokenA(), body: formBody('FORM2') });
    assert.equal(form2.status, 201, JSON.stringify(form2.body));
  } finally {
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batch.rows[0].id]);
    await pool.query(`DELETE FROM public.submission WHERE type = 'Project'`);
  }
});

test('PRESERVE 3.8: a FINALIZED batch is kept and still blocks Form-I with 409', { skip }, async () => {
  const { rows: [batch] } = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel, finalized_at)
     VALUES ($1, $2, $3, 'FINALIZED', 2, 3, NOW()) RETURNING id`,
    [SCHOOL_A, String(YEAR_2), data.professors.projectA.professor_id]);
  try {
    const response = await app.request('POST', '/project-form1/window', { token: tokenA(), body: formBody('FORM1') });
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.match(response.body.error, /Project panel batch already exists/);
    const { rows } = await pool.query('SELECT status FROM public.project_panel_batches WHERE id = $1', [batch.id]);
    assert.deepEqual(rows, [{ status: 'FINALIZED' }]);
  } finally {
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batch.id]);
  }
});

// ── 3.3: Best Projects scope and student read rules ──────────────────────────

test('PRESERVE 3.3: Best Projects stays scoped to the assigned coordinator, and students cannot use the coordinator route', { skip }, async () => {
  const url = `/project-mentor/${YEAR_2}/best-projects`;
  const own = await app.request('GET', url, { token: tokenA() });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  const wrongYear = await app.request('GET', `/project-mentor/${YEAR_1}/best-projects`, { token: tokenA() });
  assert.equal(wrongYear.status, 403, JSON.stringify(wrongYear.body));
  const student = await app.request('GET', url, { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) });
  assert.ok([401, 403].includes(student.status), `student got ${student.status}`);
  assert.equal((await app.request('GET', url)).status, 401);
  const studentOwn = await app.request('GET', '/student/best-projects', { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) });
  assert.equal(studentOwn.status, 200, JSON.stringify(studentOwn.body));
  assert.deepEqual(studentOwn.body.data, []);
});

// ── 3.1: logo link and use on other pages (source level) ─────────────────────

test('PRESERVE 3.1: the logo still links to home and is used by the header and the home page', () => {
  const root = path.resolve(HERE, '..', 'src');
  const layout = fs.readFileSync(path.join(root, 'components', 'SiteLayout.tsx'), 'utf8');
  const home = fs.readFileSync(path.join(root, 'pages', 'Home.tsx'), 'utf8');
  for (const [name, source] of [['SiteLayout', layout], ['Home', home]]) {
    // The header may import the 144 px variant (spec lighthouse-fixes, task 2.4).
    assert.match(source, /SMVDU_Logo(_144)?\.png/, `${name} no longer imports the logo`);
    assert.match(source, /alt="SMVDU Logo"/, `${name} lost the logo alt text`);
    const imgAt = source.indexOf('src={smvduLogo}');
    const before = source.slice(Math.max(0, imgAt - 400), imgAt);
    assert.ok(imgAt > 0 && /<a\s[^]*href=/.test(before.slice(before.lastIndexOf('<a'))),
      `${name} logo is no longer wrapped in a link`);
  }
  assert.ok(fs.existsSync(path.join(root, 'assets', 'SMVDU_Logo.png')), 'logo file name or path changed');
});
