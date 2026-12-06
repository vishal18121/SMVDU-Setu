/**
 * REAL preservation tests: student-coordinator-workflow-stabilization-v1, task 3 (Property 2).
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Observation-first: each assertion records what the UNFIXED code already does and must
 * still hold after the fixes. Not asserted on purpose (the fixes change them): the number of
 * rows or fields added to publish and notify responses, coordinator notification rows, the
 * duplicate Form-II message text, the 503 message text, and the new opportunities route.
 * Notification queries filter on recipient_student_entry_number, so the coordinator row added
 * by issue 10 does not affect them.
 *
 * Reused, unchanged suites that already cover other preserved rules (run with this file):
 *   evaluationWorkflows.preservation.postgres.test.js   Form-I/II rules, CSV shape, refusals
 *   bestProjectSelection.e2e.postgres.test.js           Best Projects scoping, revision, replacement
 *   internshipPanelAllocation.e2e.postgres.test.js      generate 400, moves, finalize 409
 *   projectPanelAllocation.e2e.postgres.test.js         Project panels, team-as-unit moves
 *   projectMentorAllocationRules.e2e.postgres.test.js   allocation rules, FCFS, cap of four
 *
 * Run (serially):
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/studentCoordinatorStabilization.preservation.postgres.test.js
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;
let data;

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'preservation tests may write only to the E2E database');
  } finally {
    client.release();
  }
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

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

const count = async (sql, params = []) => {
  const { rows: [row] } = await pool.query(`SELECT count(*)::int AS n FROM (${sql}) q`, params);
  return row.n;
};

async function postInternship(student, windowId, { certificate = false, ...extra } = {}) {
  const form = new FormData();
  const fields = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic location',
    start_date: '2026-01-01', end_date: '2026-02-01', ...extra,
  };
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) form.append(key, value);
  if (certificate) form.append('certificate_image', new Blob([PNG_BYTES], { type: 'image/png' }), 'certificate.png');
  const response = await fetch(`${app.baseUrl}/internship-submission-form`, {
    method: 'POST',
    headers: { Cookie: `smvdu_token=${signStudentToken(student)}` },
    body: form,
  });
  const text = await response.text();
  let body = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: response.status, body };
}

async function insertForm1(student, title = 'Synthetic work', year = YEAR_2) {
  await pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', $4, 'Synthetic', '', '2026-01-01', '2026-02-01', $5)`,
    [student.entry_number, student.name, student.college_email, title, year]);
}

async function insertForm2(student, title, year = YEAR_2) {
  await insertForm1(student, title, year);
  await pool.query(
    `INSERT INTO public.internship_submission_form2
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, certificate_image, github_link, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', $4, 'Synthetic', 'Lab',
             '2026-01-01', '2026-02-01', 'synthetic-key', NULL, $5)`,
    [student.entry_number, student.name, student.college_email, title, year]);
}

// ── Form-I / Form-II validation, window and duplicate rules (3.1) ───────────

const state = {};

test('REAL: Form-I refuses a bad request, an unpublished window, another school and a missing window', { skip }, async () => {
  const [s0] = data.students[SCHOOL_A][YEAR_2];
  const professorId = data.professors.internshipA.professor_id;
  state.form1Window = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM1' });
  state.form2Window = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM2' });
  const unpublished = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM1' });
  await seedPublication(pool, state.form1Window, 'INTERNSHIP');
  await seedPublication(pool, state.form2Window, 'INTERNSHIP');

  const refusals = [
    ['invalid mode', { mode: 'MOON' }, 400],
    ['missing internship_area', { internship_area: '' }, 400],
    ['missing title_of_work', { title_of_work: '' }, 400],
    ['missing description', { description: '' }, 400],
    ['end before start', { start_date: '2026-02-01', end_date: '2026-01-01' }, 400],
    ['longer than 365 days', { start_date: '2026-01-01', end_date: '2027-01-03' }, 400],
    ['invalid year', { year: '20x6' }, 400],
    ['missing window_id', { window_id: undefined }, 400],
    ['non-numeric window_id', { window_id: 'abc' }, 400],
  ];
  for (const [label, extra, status] of refusals) {
    const response = await postInternship(s0, state.form1Window, extra);
    assert.equal(response.status, status, `${label}: ${JSON.stringify(response.body)}`);
  }
  assert.equal((await postInternship(s0, unpublished)).status, 403, 'unpublished window');
  assert.equal((await postInternship(s0, 987654)).status, 403, 'unknown window');
  const otherSchool = data.students[SCHOOL_B][YEAR_2][0];
  assert.equal((await postInternship(otherSchool, state.form1Window)).status, 403, 'student of another school');
  const otherYear = data.students[SCHOOL_A][YEAR_1][0];
  assert.equal((await postInternship(otherYear, state.form1Window)).status, 403, 'student of another session');
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form1'), 0, 'refusals wrote nothing');
});

test('REAL: first Form-I succeeds, a duplicate Form-I is 409, and Form-II needs Form-I and a certificate', { skip }, async () => {
  const [s0, s1] = data.students[SCHOOL_A][YEAR_2];
  const first = await postInternship(s0, state.form1Window);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.success, true);
  assert.equal(first.body.certificate_url, null);

  const duplicate = await postInternship(s0, state.form1Window);
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form1 WHERE entry_number = $1', [s0.entry_number]), 1);

  const noForm1 = await postInternship(s1, state.form2Window, { certificate: true });
  assert.equal(noForm1.status, 409, 'Form-II before Form-I');
  assert.match(noForm1.body.error, /Form-I/);
  const noCertificate = await postInternship(s0, state.form2Window);
  assert.equal(noCertificate.status, 400, 'Form-II without certificate');
});

test('REAL: first Form-II succeeds with a certificate URL and a repeated Form-II is 409', { skip }, async () => {
  const [s0] = data.students[SCHOOL_A][YEAR_2];
  const first = await postInternship(s0, state.form2Window, { certificate: true });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.certificate_url, `/api/internship-submissions/${YEAR_2}/certificate`);
  const again = await postInternship(s0, state.form2Window, { certificate: true });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form2 WHERE entry_number = $1', [s0.entry_number]), 1);
});

// ── GET /student/internship-submissions row shape (3.2) ─────────────────────

test('REAL: GET /student/internship-submissions keeps its row shape, UNION ALL rows and ordering', { skip }, async () => {
  const [s0, s1] = data.students[SCHOOL_A][YEAR_2];
  const response = await app.request('GET', '/student/internship-submissions', { token: signStudentToken(s0) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(Object.keys(response.body), ['data']);
  assert.equal(response.body.data.length, 2, 'one row per form: Form-II first, then Form-I');
  const expectedKeys = ['description', 'end_date', 'entry_number', 'form_type', 'github_link', 'internship_area',
    'location', 'mode', 'session_year', 'start_date', 'submission_id', 'title_of_work'];
  for (const row of response.body.data) {
    assert.deepEqual(Object.keys(row).sort(), expectedKeys);
    assert.equal(row.entry_number, s0.entry_number);
    assert.equal(row.session_year, YEAR_2);
    assert.equal(row.title_of_work, 'Synthetic work');
    assert.equal(typeof row.start_date, 'string');
  }
  const [form2, form1] = response.body.data;
  assert.equal(form2.form_type, 'FORM2');
  assert.equal(form2.submission_id, YEAR_2);
  assert.equal(form1.form_type, 'FORM1');
  assert.equal(form1.submission_id, -YEAR_2);
  assert.equal(form1.github_link, null);

  const none = await app.request('GET', '/student/internship-submissions', { token: signStudentToken(s1) });
  assert.equal(none.status, 200);
  assert.deepEqual(none.body, { data: [] });
  assert.equal((await app.request('GET', '/student/internship-submissions')).status, 401);
  const professor = await app.request('GET', '/student/internship-submissions', {
    token: signProfessorToken(data.professors.internshipA),
  });
  assert.equal(professor.status, 403);
});

// ── CSV bytes and role gates (3.7) ──────────────────────────────────────────

test('REAL: Internship attendance and marksheet CSV are byte-for-byte unchanged, scoped to school and session', { skip }, async () => {
  const [s0, , s2, s3] = data.students[SCHOOL_A][YEAR_2];
  await insertForm2(s2, 'Quote, "x" work');
  await insertForm2(s3, 'Plain');
  // Rows of another school and another session must not leak.
  await insertForm2(data.students[SCHOOL_B][YEAR_2][0], 'Other school');
  await insertForm2(data.students[SCHOOL_A][YEAR_1][0], 'Other session', YEAR_1);

  const token = signProfessorToken(data.professors.internshipA);
  const body = last => [
    `S.No,Entry Number,Name,title_of_work,${last}`,
    `1,${s0.entry_number},${s0.name},Synthetic work,`,
    `2,${s2.entry_number},${s2.name},"Quote, ""x"" work",`,
    `3,${s3.entry_number},${s3.name},Plain,`,
    '',
  ].join('\r\n');
  for (const [route, last, prefix] of [
    ['/internship-attendance', 'Sign', 'internship-attendance'],
    ['/internship-marksheet', 'Marks', 'internship-marksheet'],
  ]) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.equal(response.body, body(last));
    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="${prefix}-${YEAR_2}.csv"`);
    assert.equal(response.headers.get('x-export-row-count'), '3');
  }
  // School B coordinator (assigned 2025) gets only the header for a session with no submissions.
  const empty = await app.request('GET', `/internship-attendance?year=${YEAR_1}`, {
    token: signProfessorToken(data.professors.internshipB),
  });
  assert.equal(empty.status, 200);
  assert.equal(empty.body, 'S.No,Entry Number,Name,title_of_work,Sign\r\n');
  assert.equal(empty.headers.get('x-export-row-count'), '0');
});

test('REAL: CSV downloads keep their role gates', { skip }, async () => {
  const student = signStudentToken(data.students[SCHOOL_A][YEAR_2][0]);
  const hod = signProfessorToken({ ...data.professors.mentorA, roles: ['HOD'] });
  const noPermission = signProfessorToken(data.professors.internshipA, { permissions: [] });
  const wrongPermission = signProfessorToken(data.professors.internshipA, { permissions: ['DOWNLOAD_INTERNSHIP_MARKSHEET'] });
  const projectCoordinator = signProfessorToken(data.professors.projectA);
  for (const route of ['/internship-attendance', '/internship-marksheet', '/project-attendance', '/project-marksheet']) {
    const url = `${route}?year=${YEAR_2}`;
    assert.equal((await app.request('GET', url)).status, 401, `${route} anonymous`);
    assert.equal((await app.request('GET', url, { token: student })).status, 403, `${route} student`);
    assert.equal((await app.request('GET', url, { token: hod })).status, 403, `${route} HOD`);
    assert.equal((await app.request('GET', url, { token: noPermission })).status, 403, `${route} no permission`);
  }
  assert.equal((await app.request('GET', `/internship-attendance?year=${YEAR_2}`, { token: wrongPermission })).status, 403);
  assert.equal((await app.request('GET', `/internship-attendance?year=${YEAR_2}`, { token: projectCoordinator })).status, 403);
  assert.equal((await app.request('GET', `/project-attendance?year=${YEAR_2}`,
    { token: signProfessorToken(data.professors.internshipA) })).status, 403);
});

// ── Form-I and Form-II student recipient rules, notification idempotency (3.9) ──

async function studentRows(eventKey) {
  const { rows } = await pool.query(
    `SELECT recipient_student_entry_number AS entry, notification_type, related_role, sender_professor_id, title, message
       FROM public.notifications
      WHERE event_key = $1 AND recipient_student_entry_number IS NOT NULL
      ORDER BY recipient_student_entry_number`, [eventKey]);
  return rows;
}

test('REAL: Internship publication notifies every student of the window school and session once, and a republish adds none', { skip }, async () => {
  const coordinator = data.professors.internshipA;
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const token = signProfessorToken(coordinator);
  const route = `/submission-window/${windowId}/publish`;

  // Role gates and scoping come first and change nothing.
  assert.equal((await app.request('POST', route)).status, 401);
  assert.equal((await app.request('POST', route, { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) })).status, 403);
  assert.equal((await app.request('POST', route, { token: signProfessorToken(data.professors.projectA) })).status, 403);
  assert.equal((await app.request('POST', route, { token: signProfessorToken(data.professors.internshipB) })).status, 404,
    'another school cannot publish this window');
  assert.equal((await app.request('POST', '/submission-window/abc/publish', { token })).status, 400);
  assert.equal(await count('SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [windowId]), 0);

  const first = await app.request('POST', route, { token });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.success, true);
  assert.equal(first.body.published, true);
  assert.equal(first.body.alreadyPublished, false);
  assert.equal(first.body.notified, 4);
  assert.equal(first.body.notificationCount, 4);

  const eventKey = `INTERNSHIP_FORM_PUBLISHED:${windowId}`;
  const rows = await studentRows(eventKey);
  assert.deepEqual(rows.map(row => row.entry), data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort());
  for (const row of rows) {
    assert.equal(row.notification_type, 'FORM_PUBLISHED');
    assert.equal(row.related_role, 'INTERNSHIP_COORDINATOR');
    assert.equal(row.sender_professor_id, coordinator.professor_id);
    assert.equal(row.title, 'Internship Form-I is available');
    assert.equal(row.message, `The internship form for session ${YEAR_2} is now available.`);
  }

  const second = await app.request('POST', route, { token });
  assert.equal(second.status, 200);
  assert.equal(second.body.alreadyPublished, true);
  assert.equal(second.body.notified, 0);
  assert.equal(second.body.notificationCount, 0);
  assert.equal((await studentRows(eventKey)).length, 4);

  // Idempotency by key: even with the publication row removed, no student is notified twice.
  await pool.query('DELETE FROM public.internship_form_publication WHERE submission_id = $1', [windowId]);
  const third = await app.request('POST', route, { token });
  assert.equal(third.status, 200);
  assert.equal(third.body.alreadyPublished, false);
  assert.equal(third.body.notified, 0, 'ON CONFLICT on (student, event key) suppresses duplicates');
  assert.equal((await studentRows(eventKey)).length, 4);
});

test('REAL: Project Form-I publication notifies the window school and session students once', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const token = signProfessorToken(coordinator);
  const route = `/project-form/windows/${windowId}/publish`;
  assert.equal((await app.request('POST', route)).status, 401);
  assert.equal((await app.request('POST', route, { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) })).status, 403);
  assert.equal((await app.request('POST', route, { token: signProfessorToken(data.professors.internshipA) })).status, 403);
  assert.equal((await app.request('POST', route, { token: signProfessorToken(data.professors.projectB) })).status, 404);
  assert.equal(await count('SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [windowId]), 0);

  const first = await app.request('POST', route, { token });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.alreadyPublished, false);
  assert.equal(first.body.notified, 4);
  assert.equal(first.body.notificationCount, 4);
  const eventKey = `PROJECT_FORM_PUBLISHED:${windowId}`;
  const rows = await studentRows(eventKey);
  assert.deepEqual(rows.map(row => row.entry), data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort());
  for (const row of rows) {
    assert.equal(row.notification_type, 'FORM_PUBLISHED');
    assert.equal(row.related_role, 'PROJECT_COORDINATOR');
    assert.equal(row.sender_professor_id, coordinator.professor_id);
    assert.equal(row.title, 'Project Form-I is available');
  }

  const second = await app.request('POST', route, { token });
  assert.equal(second.body.alreadyPublished, true);
  assert.equal(second.body.notified, 0);
  await pool.query('DELETE FROM public.project_form_publication WHERE submission_id = $1', [windowId]);
  const third = await app.request('POST', route, { token });
  assert.equal(third.body.notified, 0);
  assert.equal((await studentRows(eventKey)).length, 4);
});

test('REAL: Project Form-II publication notifies only members of same school and session teams with a qualifying Form-I', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const form1Window = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const a = data.students[SCHOOL_A];
  const qualifying = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: a[YEAR_2].slice(2, 4) });
  const otherSession = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_1, members: a[YEAR_1].slice(0, 1) });
  const otherSchool = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: data.students[SCHOOL_B][YEAR_2].slice(0, 1) });
  const noForm1 = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: a[YEAR_2].slice(0, 1) });
  for (const team of [qualifying, otherSession, otherSchool]) await seedProjectForm1(pool, { team, windowId: form1Window });
  assert.ok(noForm1.id, 'a team without any Form-I is never a recipient');

  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const token = signProfessorToken(coordinator);
  const route = `/project-form/windows/${windowId}/publish`;
  const first = await app.request('POST', route, { token });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.alreadyPublished, false);
  assert.equal(first.body.notified, 2);
  assert.equal(first.body.notificationCount, 2);
  const eventKey = `PROJECT_FORM_PUBLISHED:${windowId}`;
  const rows = await studentRows(eventKey);
  assert.deepEqual(rows.map(row => row.entry), qualifying.members.map(m => m.entry_number).sort());
  for (const row of rows) {
    assert.equal(row.notification_type, 'FORM_PUBLISHED');
    assert.equal(row.title, 'Project Form-II is available');
  }
  const again = await app.request('POST', route, { token });
  assert.equal(again.body.alreadyPublished, true);
  assert.equal(again.body.notified, 0);
  assert.equal((await studentRows(eventKey)).length, 2);
});

// ── Project CSV bytes (3.7) ─────────────────────────────────────────────────

test('REAL: Project attendance and marksheet CSV are byte-for-byte unchanged and quote special characters', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const form1Window = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  // Students 0, 2 and 3 are already in teams (previous test); a student may be in one team per session.
  const m1 = data.students[SCHOOL_A][YEAR_2][1];
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [m1] });
  const form1Id = await seedProjectForm1(pool, { team, windowId: form1Window, title: 'Project, "Alpha"' });
  await pool.query(`UPDATE public.project_submission_form1 SET submission_status = 'ALLOCATED' WHERE id = $1`, [form1Id]);
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: coordinator.professor_id,
    assignments: [{ teamId: team.id, professorId: data.professors.mentorA.professor_id }],
  });

  const token = signProfessorToken(coordinator);
  const line = `1,${team.id},"Project, ""Alpha""",Synthetic description,${team.group_id},` +
    `${m1.name} (${m1.entry_number}),`;
  for (const [route, last, prefix] of [
    ['/project-attendance', 'Sign', 'project-attendance'],
    ['/project-marksheet', 'Marks', 'project-marksheet'],
  ]) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.equal(response.body, `S.no,team_id,project_title,description,team_name,Members,${last}\r\n${line}\r\n`);
    assert.equal(response.headers.get('content-type'), 'text/csv; charset=utf-8');
    assert.equal(response.headers.get('content-disposition'), `attachment; filename="${prefix}-${YEAR_2}.csv"`);
    assert.equal(response.headers.get('x-export-row-count'), '1');
  }
  // Another school's coordinator (general assignment) sees no row of this team.
  const other = await app.request('GET', `/project-attendance?year=${YEAR_2}`, {
    token: signProfessorToken(data.professors.projectB),
  });
  assert.equal(other.status, 200);
  assert.equal(other.body, 'S.no,team_id,project_title,description,team_name,Members,Sign\r\n');
});

// ── Schedule recipients: school and session scoping (3.4) ───────────────────

async function withProfessorIndex(work) {
  const { rows: [existing] } = await pool.query(
    `SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_notifications_professor_event'`);
  if (!existing) {
    await pool.query(
      `CREATE UNIQUE INDEX uq_notifications_professor_event ON public.notifications (recipient_professor_id, event_key)
         WHERE recipient_professor_id IS NOT NULL AND event_key IS NOT NULL`);
  }
  try {
    return await work();
  } finally {
    if (!existing) await pool.query('DROP INDEX IF EXISTS public.uq_notifications_professor_event');
  }
}

async function scheduleRows(eventKey) {
  const { rows } = await pool.query(
    `SELECT recipient_student_entry_number AS student, recipient_professor_id AS professor, notification_type,
            related_role, sender_professor_id, event_key
       FROM public.notifications WHERE event_key LIKE 'PROJECT_SCHEDULE:%' ${eventKey ? 'AND event_key = $1' : ''}
      ORDER BY 1, 2`, eventKey ? [eventKey] : []);
  return rows;
}

test('REAL: schedule notify reaches only the coordinator school and session, with stable keys and no duplicates', { skip }, async () => {
  await withProfessorIndex(async () => {
    const tokenA = signProfessorToken(data.professors.projectA);
    const send = (token, body) => app.request('POST', '/project-schedule/notify', { token, body });
    const mid = { year: String(YEAR_2), eventId: 'mid_sem', eventLabel: 'Mid semester', eventDate: '2026-10-01' };

    // Role and session gates change nothing.
    assert.equal((await send(undefined, mid)).status, 401);
    assert.equal((await send(signStudentToken(data.students[SCHOOL_A][YEAR_2][0]), mid)).status, 403);
    assert.equal((await send(signProfessorToken(data.professors.internshipA), mid)).status, 403);
    assert.equal((await send(tokenA, { ...mid, year: String(YEAR_1) })).status, 403, 'projectA is assigned to 2026 only');
    assert.equal((await send(tokenA, { ...mid, eventId: 'bad id!' })).status, 400);
    assert.equal((await send(tokenA, { ...mid, eventLabel: '  ' })).status, 400);
    assert.equal((await send(tokenA, { ...mid, eventDate: '2026-13-40' })).status, 400);
    assert.equal((await scheduleRows()).length, 0);

    const first = await send(tokenA, mid);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.success, true);
    // School A professors without a scoped role or with an active role for 2026 (internshipA is general):
    // internshipA, projectA and mentorA. Students: all four of school A, session 2026.
    assert.equal(first.body.studentCount, 4);
    assert.equal(first.body.professorCount, 3);
    assert.equal(first.body.notifiedCount, 7);

    const rows = await scheduleRows();
    assert.equal(rows.length, 7);
    const keys = new Set(rows.map(row => row.event_key));
    assert.equal(keys.size, 1);
    assert.match([...keys][0], /^PROJECT_SCHEDULE:[0-9a-f]{64}$/);
    assert.deepEqual(rows.filter(r => r.student).map(r => r.student),
      data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort());
    assert.deepEqual(rows.filter(r => r.professor).map(r => r.professor).sort(),
      [data.professors.internshipA, data.professors.projectA, data.professors.mentorA].map(p => p.professor_id).sort());
    for (const row of rows) {
      assert.equal(row.notification_type, 'SCHEDULE_PUBLISHED');
      assert.equal(row.related_role, 'PROJECT_COORDINATOR');
      assert.equal(row.sender_professor_id, data.professors.projectA.professor_id);
    }

    // Same event again, even with another label and date, adds nothing.
    const repeat = await send(tokenA, { ...mid, eventLabel: 'Renamed', eventDate: '2026-11-01' });
    assert.equal(repeat.status, 200);
    assert.equal(repeat.body.notifiedCount, 0);
    assert.equal(repeat.body.studentCount, 0);
    assert.equal(repeat.body.professorCount, 0);
    assert.equal((await scheduleRows()).length, 7);

    // Another event is a new key and notifies the same audience again.
    const end = await send(tokenA, { ...mid, eventId: 'end_sem', eventLabel: 'End semester' });
    assert.equal(end.body.notifiedCount, 7);
    assert.equal(new Set((await scheduleRows()).map(row => row.event_key)).size, 2);

    // School B's general coordinator reaches School B only: four students, projectB and mentorB
    // (internshipB holds an active role for 2025 only, so it is outside session 2026).
    const b = await send(signProfessorToken(data.professors.projectB), mid);
    assert.equal(b.status, 200, JSON.stringify(b.body));
    assert.equal(b.body.studentCount, 4);
    assert.equal(b.body.professorCount, 2);
    const { rows: bRows } = await pool.query(
      `SELECT recipient_student_entry_number AS student, recipient_professor_id AS professor
         FROM public.notifications
        WHERE event_key LIKE 'PROJECT_SCHEDULE:%' AND sender_professor_id = $1`, [data.professors.projectB.professor_id]);
    assert.deepEqual(bRows.filter(r => r.student).map(r => r.student).sort(),
      data.students[SCHOOL_B][YEAR_2].map(s => s.entry_number).sort());
    assert.deepEqual(bRows.filter(r => r.professor).map(r => r.professor).sort(),
      [data.professors.projectB, data.professors.mentorB].map(p => p.professor_id).sort());
    const keyOf = async sender => (await pool.query(
      `SELECT DISTINCT event_key FROM public.notifications
        WHERE sender_professor_id = $1 AND event_key LIKE 'PROJECT_SCHEDULE:%'`,
      [sender])).rows.map(r => r.event_key);
    const aKeys = await keyOf(data.professors.projectA.professor_id);
    const bKeys = await keyOf(data.professors.projectB.professor_id);
    assert.equal(aKeys.length, 2);
    assert.equal(bKeys.length, 1);
    assert.ok(!aKeys.includes(bKeys[0]), 'the key includes the school');
    const expectedKey = `PROJECT_SCHEDULE:${createHash('sha256').update(JSON.stringify([SCHOOL_B, String(YEAR_2), 'mid_sem'])).digest('hex')}`;
    assert.equal(bKeys[0], expectedKey, 'the key is the sha256 of [school, year, eventId]');
  });
});

test('REAL: schedule notify without uq_notifications_professor_event keeps scope, counts and idempotency', { skip }, async () => {
  const { rows: [existing] } = await pool.query(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'uq_notifications_professor_event'`);
  if (existing) await pool.query('DROP INDEX public.uq_notifications_professor_event');
  const keyFor = (school, eventId) =>
    `PROJECT_SCHEDULE:${createHash('sha256').update(JSON.stringify([school, String(YEAR_2), eventId])).digest('hex')}`;
  const keys = [keyFor(SCHOOL_A, 'noindex_mid'), keyFor(SCHOOL_A, 'noindex_end')];
  try {
    const token = signProfessorToken(data.professors.projectA);
    const send = body => app.request('POST', '/project-schedule/notify', { token, body });
    const mid = { year: String(YEAR_2), eventId: 'noindex_mid', eventLabel: 'Mid semester', eventDate: '2026-10-01' };

    const first = await send(mid);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual(first.body, {
      success: true, notifiedCount: 7, studentCount: 4, professorCount: 3,
      eligibleCount: 7, skippedCount: 0, failedCount: 0,
    });

    // A repeat, also concurrent, inserts nothing and reports every recipient as skipped.
    const repeats = await Promise.all([send(mid), send({ ...mid, eventLabel: 'Renamed' })]);
    for (const repeat of repeats) {
      assert.equal(repeat.status, 200, JSON.stringify(repeat.body));
      assert.equal(repeat.body.notifiedCount, 0);
      assert.equal(repeat.body.eligibleCount, 7);
      assert.equal(repeat.body.skippedCount, 7);
      assert.equal(repeat.body.failedCount, 0);
    }
    const rows = await scheduleRows(keys[0]);
    assert.equal(rows.length, 7);
    assert.equal(new Set(rows.filter(r => r.professor).map(r => r.professor)).size, 3, 'one row per professor');
    assert.deepEqual(rows.filter(r => r.student).map(r => r.student),
      data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort());

    const end = await send({ ...mid, eventId: 'noindex_end', eventLabel: 'End semester' });
    assert.equal(end.body.notifiedCount, 7);
    assert.equal((await scheduleRows(keys[1])).length, 7);
  } finally {
    await pool.query('DELETE FROM public.notifications WHERE event_key = ANY($1::varchar[])', [keys]);
    if (existing) await pool.query(existing.indexdef);
  }
});

// ── Panel generation, edits and finalize (3.5, 3.8) ─────────────────────────

const panelState = {};

test('REAL: Internship panel generate refuses invalid counts, stores k to k+1, and creates nothing on refusal', { skip }, async () => {
  const extra = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ('SYNXP', 'Synthetic Extra', 'x', $1, 'synxp@example.invalid', 'Professor')
     RETURNING professor_id`, [SCHOOL_A]);
  const token = signProfessorToken(data.professors.internshipA);
  const ids = [
    data.professors.internshipA.professor_id, data.professors.projectA.professor_id,
    data.professors.mentorA.professor_id, extra.rows[0].professor_id,
  ];
  panelState.ids = ids;
  const url = `/panel-management/internship/${YEAR_2}/generate`;
  const batches = () => count(`SELECT 1 FROM public.internship_panel_batches WHERE school = $1`, [SCHOOL_A]);

  for (const [label, body] of [
    ['k below 1', { facultyIds: ids, facultyPerPanel: 0 }],
    ['k not an integer', { facultyIds: ids, facultyPerPanel: 'two' }],
    ['fewer faculty than k', { facultyIds: ids.slice(0, 3), facultyPerPanel: 4 }],
    ['no faculty', { facultyIds: [], facultyPerPanel: 2 }],
  ]) {
    const response = await app.request('POST', url, { token, body });
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
  }
  assert.equal(await batches(), 0, 'refusals create no batch');

  const generated = await app.request('POST', url, { token, body: { facultyIds: ids, facultyPerPanel: 2 } });
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  const batch = generated.body.data;
  assert.equal(batch.status, 'DRAFT');
  assert.equal(batch.facultyPerPanel, 2);
  assert.equal(batch.maxFacultyPerPanel, 3);
  assert.deepEqual(batch.panels.map(panel => panel.faculty.length), [2, 2]);
  assert.equal(new Set(batch.panels.flatMap(panel => panel.faculty.map(f => f.professorId))).size, 4);
  assert.equal(await batches(), 1);
  panelState.batch = batch;
});

test('REAL: a DRAFT Internship batch accepts a valid faculty edit and refuses invalid ones without change', { skip }, async () => {
  const token = signProfessorToken(data.professors.internshipA);
  const url = `/panel-management/internship/${YEAR_2}`;
  const read = async () => (await app.request('GET', `/panel-management/internship?year=${YEAR_2}`, { token })).body.data;
  const toPayload = batch => batch.panels.map(panel => ({
    panelNumber: panel.panelNumber,
    faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
  }));
  const before = await read();
  const payload = toPayload(before);

  // No chair, too few members, duplicated member, unknown member and wrong panel count are refused.
  const noChair = structuredClone(payload);
  noChair[0].faculty.forEach(member => { member.isChair = false; });
  const tooFew = structuredClone(payload);
  tooFew[0].faculty.pop();
  const duplicate = structuredClone(payload);
  duplicate[1].faculty[0].professorId = duplicate[0].faculty[0].professorId;
  const unknown = structuredClone(payload);
  unknown[1].faculty[1].professorId = 'NOBODY';
  for (const [label, panels] of [['no chair', noChair], ['too few', tooFew], ['duplicate', duplicate],
    ['unknown member', unknown], ['wrong panel count', payload.slice(0, 1)]]) {
    const response = await app.request('PUT', url, { token, body: { panels } });
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.deepEqual(await read(), before, `${label} changed nothing`);
  }
  // Wrong role and anonymous.
  assert.equal((await app.request('PUT', url, { body: { panels: payload } })).status, 401);
  assert.equal((await app.request('PUT', url, {
    token: signProfessorToken(data.professors.projectA), body: { panels: payload },
  })).status, 403);

  // A swap of one member between two panels (sizes unchanged) is accepted and persisted.
  const swapped = structuredClone(payload);
  const a = swapped[0].faculty[1];
  swapped[0].faculty[1] = swapped[1].faculty[1];
  swapped[1].faculty[1] = a;
  const saved = await app.request('PUT', url, { token, body: { panels: swapped } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const after = await read();
  assert.deepEqual(toPayload(after), swapped);
  assert.equal(after.status, 'DRAFT');
  assert.equal(after.facultyPerPanel, 2);
});

test('REAL: finalize locks the Internship batch: edits are refused with 409 and the batch is unchanged', { skip }, async () => {
  const token = signProfessorToken(data.professors.internshipA);
  const url = `/panel-management/internship/${YEAR_2}`;
  const finalized = await app.request('POST', `${url}/finalize`, { token });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  const read = async () => (await app.request('GET', `/panel-management/internship?year=${YEAR_2}`, { token })).body.data;
  const before = await read();
  assert.equal(before.status, 'FINALIZED');
  const panels = before.panels.map(panel => ({
    panelNumber: panel.panelNumber,
    faculty: [...panel.faculty].reverse().map((member, i) => ({ professorId: member.professorId, isChair: i === 0 })),
  }));
  const edit = await app.request('PUT', url, { token, body: { panels } });
  // Today: 404 "An editable draft panel set was not found." Task 4.6 may report 409 instead; both refuse.
  assert.ok([404, 409].includes(edit.status), JSON.stringify(edit.body));
  const again = await app.request('POST', `${url}/finalize`, { token });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  assert.deepEqual(await read(), before);
  const generate = await app.request('POST', `${url}/generate`, {
    token, body: { facultyIds: panelState.ids, facultyPerPanel: 2 },
  });
  assert.equal(generate.status, 409, JSON.stringify(generate.body));
  assert.deepEqual(await read(), before);
});

// ── Legacy Project batch is untouched (3.5) ─────────────────────────────────

test('REAL: a legacy DRAFT Project batch keeps its checksum across reads and refused or unrelated operations', { skip }, async () => {
  const professorId = data.professors.projectA.professor_id;
  const { rows: [batch] } = await pool.query(
    `INSERT INTO public.project_panel_batches
       (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
     VALUES ($1, $2, $3, 'DRAFT', 2, 3) RETURNING id`, [SCHOOL_A, String(YEAR_2), professorId]);
  const { rows: [panel] } = await pool.query(
    `INSERT INTO public.project_panels (batch_id, panel_number, panel_name) VALUES ($1, 1, 'Panel 1') RETURNING id`, [batch.id]);
  const legacyStudents = data.students[SCHOOL_A][YEAR_2];
  for (const [index, student] of legacyStudents.entries()) {
    await pool.query(
      `INSERT INTO public.project_panel_students (batch_id, panel_id, entry_number, student_order) VALUES ($1, $2, $3, $4)`,
      [batch.id, panel.id, student.entry_number, index + 1]);
  }
  const checksum = async () => {
    const { rows } = await pool.query(
      `SELECT md5(
         (SELECT COALESCE(string_agg(row_to_json(b)::text, '|' ORDER BY b.id), '') FROM public.project_panel_batches b WHERE b.id = $1) ||
         (SELECT COALESCE(string_agg(row_to_json(p)::text, '|' ORDER BY p.id), '') FROM public.project_panels p WHERE p.batch_id = $1) ||
         (SELECT COALESCE(string_agg(row_to_json(s)::text, '|' ORDER BY s.student_order), '') FROM public.project_panel_students s WHERE s.batch_id = $1)
       ) AS sum`, [batch.id]);
    return rows[0].sum;
  };
  const before = await checksum();

  const coordinator = signProfessorToken(data.professors.projectA);
  const read = await app.request('GET', `/panel-management/project?year=${YEAR_2}`, { token: coordinator });
  assert.ok([200, 503].includes(read.status), `read returns data or schema-pending: ${read.status}`);
  assert.equal(await checksum(), before, 'a read does not change the legacy batch');

  // A refused generate (invalid count) and an unrelated Internship read leave it alone.
  const refused = await app.request('POST', `/panel-management/project/${YEAR_2}/generate`, {
    token: coordinator, body: { facultyIds: ['X'], facultyPerPanel: 4 },
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body)); // open Project Form-I windows block generation
  await app.request('GET', `/panel-management/internship?year=${YEAR_2}`, { token: signProfessorToken(data.professors.internshipA) });
  assert.equal(await checksum(), before, 'refused and unrelated operations do not change the legacy batch');
  assert.equal(await count('SELECT 1 FROM public.project_panel_batches WHERE id = $1', [batch.id]), 1);
});
