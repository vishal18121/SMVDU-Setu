/**
 * REAL bug condition exploration tests: student-coordinator-workflow-stabilization-v1, task 2.
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * These tests encode the EXPECTED behavior and are expected to FAIL on unfixed code.
 * Each failure is a counterexample for one issue. Do not fix them here.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/studentCoordinatorStabilization.exploration.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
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
    assert.equal(row.db, TEST_DB_NAME, 'exploration tests may write only to the E2E database');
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

async function insertForm1(student, year = YEAR_2) {
  await pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
             '2026-01-01', '2026-02-01', $4)`,
    [student.entry_number, student.name, student.college_email, year]);
}

async function postForm2(student, windowId) {
  const form = new FormData();
  const fields = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic Lab',
    start_date: '2026-01-01', end_date: '2026-02-01',
  };
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  form.append('certificate_image', new Blob([PNG_BYTES], { type: 'image/png' }), 'certificate.png');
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

// ── Issue 1: duplicate Form-II must be rejected before the certificate is promoted ──

test('REAL issue 1: a duplicate Form-II POST does not promote a certificate into storage', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][0];
  await insertForm1(student);
  const windowId = await seedWindow(pool, {
    professorId: data.professors.internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM2',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');

  const { certificateStorage } = app.appModule;
  const original = certificateStorage.promoteStagedFile;
  let promoteCalls = 0;
  certificateStorage.promoteStagedFile = function spy(...args) {
    promoteCalls += 1;
    return original.apply(this, args);
  };
  try {
    const first = await postForm2(student, windowId);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(promoteCalls, 1);

    // The API half of "persistence" works: the stored record is fetchable.
    const stored = await app.request('GET', '/student/internship-submissions', { token: signStudentToken(student) });
    assert.equal(stored.status, 200);
    assert.ok(stored.body.data.some(row => row.form_type === 'FORM2' && row.session_year === YEAR_2));

    promoteCalls = 0;
    const second = await postForm2(student, windowId);
    assert.equal(second.status, 409, JSON.stringify(second.body));
    assert.equal(promoteCalls, 0,
      `duplicate Form-II promoted ${promoteCalls} certificate(s) into storage before the INSERT failed`);
  } finally {
    certificateStorage.promoteStagedFile = original;
  }
});

// ── Issue 2: one opportunity per Form-I ──

test('REAL issue 2: a student with Form-I and Form-II has exactly one opportunity record', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][1];
  await insertForm1(student);
  await pool.query(
    `INSERT INTO public.internship_submission_form2
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, certificate_image, github_link, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', 'Lab',
             '2026-01-01', '2026-02-01', 'synthetic-key', NULL, $4)`,
    [student.entry_number, student.name, student.college_email, YEAR_2]);
  const token = signStudentToken(student);

  const legacy = await app.request('GET', '/student/internship-submissions', { token });
  assert.equal(legacy.status, 200);
  const legacyRows = legacy.body.data.length;

  const response = await app.request('GET', '/student/internship-opportunities', { token });
  assert.equal(response.status, 200,
    `no one-row-per-Form-I route (status ${response.status}); the existing route returns ${legacyRows} rows for one session`);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].form2_submitted, true);
});

// ── Issue 4: schedule notify without the professor idempotency index ──

test('REAL issue 4: POST /project-schedule/notify succeeds when uq_notifications_professor_event is absent', { skip }, async () => {
  const { rows: [existing] } = await pool.query(
    `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'notifications'
        AND indexname = 'uq_notifications_professor_event'`);
  if (existing) await pool.query('DROP INDEX public.uq_notifications_professor_event');
  try {
    const response = await app.request('POST', '/project-schedule/notify', {
      token: signProfessorToken(data.professors.projectA),
      body: { year: String(YEAR_2), eventId: 'explore_mid_sem', eventLabel: 'Mid semester', eventDate: '2026-10-01' },
    });
    assert.equal(response.status, 200,
      `index absent (${existing ? 'dropped for this test' : 'absent in the test database'}); got ${response.status} ${JSON.stringify(response.body)}`);
    assert.equal(response.body.success, true);
    assert.ok('eligibleCount' in response.body && 'skippedCount' in response.body && 'failedCount' in response.body,
      `response lacks eligible, skipped and failed counts: ${JSON.stringify(response.body)}`);
  } finally {
    if (existing) await pool.query(existing.indexdef);
  }
});

// ── Issue 5: Form-II publication counts and audience ──

let form2Teams;

async function seedFormTwoTeams() {
  if (form2Teams) return form2Teams;
  const form1Window = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const a = data.students[SCHOOL_A];
  const teamA = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: a[YEAR_2].slice(2, 4) });
  const teamAOld = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_1, members: a[YEAR_1].slice(0, 1) });
  const teamB = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: data.students[SCHOOL_B][YEAR_2].slice(0, 1) });
  for (const team of [teamA, teamAOld, teamB]) await seedProjectForm1(pool, { team, windowId: form1Window });
  form2Teams = { teamA, teamAOld, teamB };
  return form2Teams;
}

test('REAL issue 5: Form-II publication notifies only same school and session members and reports eligible, notified and skipped counts', { skip }, async () => {
  const { teamA } = await seedFormTwoTeams();
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const response = await app.request('POST', `/project-form/windows/${windowId}/publish`, {
    token: signProfessorToken(data.professors.projectA),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const { rows } = await pool.query(
    `SELECT recipient_student_entry_number AS entry FROM public.notifications
      WHERE event_key = $1 ORDER BY 1`, [`PROJECT_FORM_PUBLISHED:${windowId}`]);
  assert.deepEqual(rows.map(row => row.entry), teamA.members.map(member => member.entry_number).sort(),
    'audience is exactly the members of the school and session team (this part already holds)');
  assert.equal(response.body.notificationCount, 2);
  assert.ok('eligibleCount' in response.body && 'skippedCount' in response.body,
    `response lacks eligible and skipped counts: ${JSON.stringify(response.body)}`);
  assert.equal(response.body.eligibleCount, 2);
  assert.equal(response.body.skippedCount, 0);
});

test('REAL issue 5: Form-II publication with no eligible recipient explains why', { skip }, async () => {
  await seedFormTwoTeams();
  // School B has a team only in YEAR_2, so a YEAR_1 window has no eligible recipient.
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectB.professor_id, year: YEAR_1, type: 'Project', formType: 'FORM2',
  });
  const response = await app.request('POST', `/project-form/windows/${windowId}/publish`, {
    token: signProfessorToken(data.professors.projectB),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.notificationCount, 0);
  assert.equal(response.body.eligibleCount, 0, `no eligibleCount: ${JSON.stringify(response.body)}`);
  const explanation = response.body.message ?? response.body.reason ?? response.body.explanation;
  assert.equal(typeof explanation, 'string', 'zero notifications are reported with no explanation');
});

// ── Issue 6: Minimum Faculty per Panel persisted on a DRAFT batch ──

test('REAL issue 6: PUT /panel-management with facultyPerPanel persists the new minimum', { skip }, async () => {
  const { rows: [extra] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ('SYNXA', 'Synthetic Extra', 'x', $1, 'synxa@example.invalid', 'Professor')
     RETURNING professor_id`, [SCHOOL_A]);
  const token = signProfessorToken(data.professors.internshipA);
  const facultyIds = [
    data.professors.internshipA.professor_id, data.professors.projectA.professor_id,
    data.professors.mentorA.professor_id, extra.professor_id,
  ];
  const generated = await app.request('POST', `/panel-management/internship/${YEAR_2}/generate`, {
    token, body: { facultyIds, facultyPerPanel: 2 },
  });
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  const current = await app.request('GET', `/panel-management/internship?year=${YEAR_2}`, { token });
  assert.equal(current.status, 200);
  assert.equal(current.body.data.facultyPerPanel, 2);
  const panels = current.body.data.panels.map(panel => ({
    panelNumber: panel.panelNumber,
    faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
  }));

  const saved = await app.request('PUT', `/panel-management/internship/${YEAR_2}`, {
    token, body: { panels, facultyPerPanel: 1 },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.data.facultyPerPanel, 1, 'the edited minimum was ignored');
  const { rows: [row] } = await pool.query(
    `SELECT faculty_per_panel, max_faculty_per_panel FROM public.internship_panel_batches
      WHERE school = $1 AND session_year = $2`, [SCHOOL_A, String(YEAR_2)]);
  assert.equal(row.faculty_per_panel, 1, 'stored faculty_per_panel is unchanged');
  assert.equal(row.max_faculty_per_panel, 2);
});

test('REAL issue 6 regression: minimum edit writes an audit row and is rejected for invalid, out-of-range and FINALIZED batches', { skip }, async () => {
  const token = signProfessorToken(data.professors.internshipA);
  const url = `/panel-management/internship/${YEAR_2}`;
  const current = await app.request('GET', `${url.replace(`/${YEAR_2}`, '')}?year=${YEAR_2}`, { token });
  assert.equal(current.status, 200);
  // Previous test saved minimum 1 / maximum 2 over two panels of 2 faculty.
  assert.equal(current.body.data.facultyPerPanel, 1);
  assert.equal(current.body.data.maxFacultyPerPanel, 2);

  const { rows: [audit] } = await pool.query(
    `SELECT details FROM public.panel_audit_logs
      WHERE panel_kind = 'INTERNSHIP' AND school = $1 AND session_year = $2 AND action = 'UPDATE'
        AND details ? 'facultyPerPanel' ORDER BY id DESC LIMIT 1`, [SCHOOL_A, String(YEAR_2)]);
  assert.ok(audit, 'audit row for the minimum edit');
  assert.deepEqual(audit.details.facultyPerPanel, { from: 2, to: 1 });

  for (const bad of [0, -1, 1.5, '2']) {
    const response = await app.request('PUT', url, { token, body: { facultyPerPanel: bad } });
    assert.equal(response.status, 400, `facultyPerPanel=${bad}`);
  }
  // Panels hold 2 members each, so a minimum of 3 would leave both below the range.
  const outOfRange = await app.request('PUT', url, { token, body: { facultyPerPanel: 3 } });
  assert.equal(outOfRange.status, 400, JSON.stringify(outOfRange.body));
  const unchanged = await app.request('GET', `/panel-management/internship?year=${YEAR_2}`, { token });
  assert.equal(unchanged.body.data.facultyPerPanel, 1, 'rejected edit changed nothing');

  await pool.query(
    `UPDATE public.internship_panel_batches SET status = 'FINALIZED', finalized_at = NOW(), finalized_by = $3
      WHERE school = $1 AND session_year = $2`, [SCHOOL_A, String(YEAR_2), data.professors.internshipA.professor_id]);
  try {
    const finalized = await app.request('PUT', url, { token, body: { facultyPerPanel: 2 } });
    assert.equal(finalized.status, 409, JSON.stringify(finalized.body));
  } finally {
    await pool.query(
      `UPDATE public.internship_panel_batches SET status = 'DRAFT', finalized_at = NULL, finalized_by = NULL
        WHERE school = $1 AND session_year = $2`, [SCHOOL_A, String(YEAR_2)]);
  }
});

// ── Issue 10: coordinator notification on first publication ──

const PUBLISH_CASES = [
  { label: 'Internship Form-I', kind: 'INTERNSHIP', formType: 'FORM1', route: id => `/submission-window/${id}/publish`, owner: 'internshipA' },
  { label: 'Internship Form-II', kind: 'INTERNSHIP', formType: 'FORM2', route: id => `/submission-window/${id}/publish`, owner: 'internshipA' },
  { label: 'Project Form-I', kind: 'PROJECT', formType: 'FORM1', route: id => `/project-form/windows/${id}/publish`, owner: 'projectA' },
  { label: 'Project Form-II', kind: 'PROJECT', formType: 'FORM2', route: id => `/project-form/windows/${id}/publish`, owner: 'projectA' },
];

for (const item of PUBLISH_CASES) {
  test(`REAL issue 10: first publication of ${item.label} notifies the coordinator once`, { skip }, async () => {
    const coordinator = data.professors[item.owner];
    const windowId = await seedWindow(pool, {
      professorId: coordinator.professor_id, year: YEAR_2,
      type: item.kind === 'INTERNSHIP' ? 'Internship' : 'Project', formType: item.formType,
    });
    const token = signProfessorToken(coordinator);
    const first = await app.request('POST', item.route(windowId), { token });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const second = await app.request('POST', item.route(windowId), { token });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const { rows: [row] } = await pool.query(
      `SELECT count(*)::int AS n FROM public.notifications
        WHERE recipient_professor_id = $1 AND event_key = $2`,
      [coordinator.professor_id, `COORDINATOR_FORM_PUBLISHED:${item.kind}:${windowId}`]);
    assert.equal(row.n, 1, `coordinator received ${row.n} notification(s) for ${item.label} (expected exactly 1)`);
  });
}
