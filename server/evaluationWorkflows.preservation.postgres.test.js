/**
 * REAL preservation test (Property 2: Preservation).
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`
 * (Migrations A to D applied) with NO backend change. Observation-first: each
 * assertion records what the unfixed backend already does. All cases must PASS here
 * and must still PASS after the fix.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test server/evaluationWorkflows.preservation.postgres.test.js
 *
 * Not asserted on purpose (the fix changes them): Project window visibility without
 * publication, and `window_id` on Internship Form-II rows.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  internshipAttendanceHeaders, internshipMarksheetHeaders,
  projectAttendanceHeaders, projectMarksheetHeaders,
} from './coordinatorCsv.js';
import {
  SCHOOL_A, SCHOOL_B, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled, resetData,
  seedAllocation, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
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
  app = await startApp();
  data = await seedBaseData(pool);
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

const count = async (sql, params = []) => {
  const { rows: [row] } = await pool.query(`SELECT count(*)::int AS n FROM (${sql}) q`, params);
  return row.n;
};
const containsWindow = (body, id) =>
  Array.isArray(body?.data) && body.data.some(row => Number(row.id) === Number(id));

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

// No spacing or 503 retry: since task 17.2 the admission slot is released
// before the response is written and a busy slot is waited for in a bounded queue.
const postInternship = (student, windowId, options = {}) => postInternshipOnce(student, windowId, options);

async function postInternshipOnce(student, windowId, { certificate = false, ...extra } = {}) {
  const form = new FormData();
  const fields = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic location',
    start_date: '2026-01-01', end_date: '2026-02-01', ...extra,
  };
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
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

const csvLines = body => String(body).split('\r\n');

// ── Window creation never publishes or notifies ─────────────────────────────

test('REAL: Internship window creation does not publish or notify', { skip }, async () => {
  const token = signProfessorToken(data.professors.internshipA);
  const notificationsBefore = await count('SELECT 1 FROM public.notifications');
  for (const formType of ['FORM1', 'FORM2']) {
    const created = await app.request('POST', '/submission-window', {
      token,
      body: { year: String(YEAR_2), type: 'Internship', formType, start_date: '2000-01-01', end_date: '2099-12-31' },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(await count(
      'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [created.body.id]), 0);
  }
  assert.equal(await count('SELECT 1 FROM public.notifications'), notificationsBefore);
});

test('REAL: Project window creation does not publish or notify', { skip }, async () => {
  const token = signProfessorToken(data.professors.projectA);
  const notificationsBefore = await count('SELECT 1 FROM public.notifications');
  for (const formType of ['FORM1', 'FORM2']) {
    const created = await app.request('POST', '/project-form1/window', {
      token,
      body: { startDate: '2000-01-01', endDate: '2099-12-31', sessionYear: String(YEAR_2), formType },
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.equal(await count(
      'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [created.body.windowId]), 0);
  }
  assert.equal(await count('SELECT 1 FROM public.notifications'), notificationsBefore);
});

// ── Internship visibility ───────────────────────────────────────────────────

test('REAL: published Internship window is visible only to same-school, same-session students', { skip }, async () => {
  const professorId = data.professors.internshipA.professor_id;
  const unpublished = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM1' });
  const published = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM1' });
  await seedPublication(pool, published, 'INTERNSHIP');

  const visibleTo = async student => {
    const response = await app.request('GET', '/submission-window/active?type=Internship', {
      token: signStudentToken(student),
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  };
  const sameSchoolSameYear = await visibleTo(data.students[SCHOOL_A][YEAR_2][0]);
  assert.equal(containsWindow(sameSchoolSameYear, published), true);
  assert.equal(containsWindow(sameSchoolSameYear, unpublished), false);
  assert.equal(containsWindow(await visibleTo(data.students[SCHOOL_A][YEAR_1][0]), published), false);
  assert.equal(containsWindow(await visibleTo(data.students[SCHOOL_B][YEAR_2][0]), published), false);
});

// ── Internship Form-I / Form-II rules ───────────────────────────────────────

let internshipForm1Window;
let internshipForm2Window;

test('REAL: Internship Form-I stores no certificate or GitHub value', { skip }, async () => {
  const professorId = data.professors.internshipA.professor_id;
  internshipForm1Window = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM1' });
  internshipForm2Window = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Internship', formType: 'FORM2' });
  await seedPublication(pool, internshipForm1Window, 'INTERNSHIP');
  await seedPublication(pool, internshipForm2Window, 'INTERNSHIP');

  // The Form-I table has no certificate or GitHub column.
  const columns = await pool.query(
    `SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'internship_submission_form1'`);
  const names = columns.rows.map(row => row.column_name);
  assert.equal(names.includes('certificate_image'), false);
  assert.equal(names.includes('github_link'), false);

  const [s0, s1, s2] = data.students[SCHOOL_A][YEAR_2];
  const withExtras = await postInternship(s0, internshipForm1Window, {
    certificate: true, github_link: 'https://github.com/synthetic/repo',
  });
  console.log(`# Form-I with certificate and github_link: ${withExtras.status} ${JSON.stringify(withExtras.body)}`);
  assert.equal(withExtras.status, 201);
  assert.equal(withExtras.body.certificate_url, null);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form1 WHERE entry_number = $1', [s0.entry_number]), 1);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form2 WHERE entry_number = $1', [s0.entry_number]), 0);

  for (const student of [s1, s2]) {
    const plain = await postInternship(student, internshipForm1Window);
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
  }

  // Duplicate Form-I for the same session is refused and adds no row.
  const duplicate = await postInternship(s1, internshipForm1Window);
  assert.equal(duplicate.status, 409);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form1 WHERE entry_number = $1', [s1.entry_number]), 1);
});

test('REAL: Internship Form-II requires a certificate and an existing Form-I', { skip }, async () => {
  const [s0, , , s3] = data.students[SCHOOL_A][YEAR_2];
  const missingCertificate = await postInternship(s0, internshipForm2Window);
  assert.equal(missingCertificate.status, 400, JSON.stringify(missingCertificate.body));
  assert.match(missingCertificate.body.error, /certificate/i);

  // s3 has no Form-I for the session.
  const noForm1 = await postInternship(s3, internshipForm2Window, { certificate: true });
  assert.equal(noForm1.status, 409, JSON.stringify(noForm1.body));
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form2'), 0);
});

test('REAL: Internship Form-II accepts an optional GitHub link and rejects an invalid one', { skip }, async () => {
  const [s0, s1, s2] = data.students[SCHOOL_A][YEAR_2];

  const invalid = await postInternship(s2, internshipForm2Window, {
    certificate: true, github_link: 'http://example.com/not-github',
  });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form2 WHERE entry_number = $1', [s2.entry_number]), 0);

  const withLink = await postInternship(s0, internshipForm2Window, {
    certificate: true, github_link: 'https://github.com/synthetic/repo',
  });
  assert.equal(withLink.status, 201, JSON.stringify(withLink.body));
  assert.match(withLink.body.certificate_url, /\/api\/internship-submissions\/2026\/certificate$/);

  const withoutLink = await postInternship(s1, internshipForm2Window, { certificate: true });
  assert.equal(withoutLink.status, 201, JSON.stringify(withoutLink.body));

  const rows = await pool.query(
    `SELECT entry_number, github_link, certificate_image, session_year
       FROM public.internship_submission_form2 ORDER BY entry_number`);
  assert.deepEqual(rows.rows.map(r => [r.entry_number, r.github_link, r.session_year]), [
    [s0.entry_number, 'https://github.com/synthetic/repo', YEAR_2],
    [s1.entry_number, null, YEAR_2],
  ]);
  assert.ok(rows.rows.every(r => typeof r.certificate_image === 'string' && r.certificate_image.length > 0));
});

test('REAL: Internship Form-II cannot be edited or repeated after submission', { skip }, async () => {
  const [s0] = data.students[SCHOOL_A][YEAR_2];
  const again = await postInternship(s0, internshipForm2Window, {
    certificate: true, title_of_work: 'Changed title',
  });
  assert.equal(again.status, 409, JSON.stringify(again.body));
  const { rows } = await pool.query(
    'SELECT title_of_work FROM public.internship_submission_form2 WHERE entry_number = $1', [s0.entry_number]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title_of_work, 'Synthetic work');
});

// ── Authorization and CSV (Internship) ──────────────────────────────────────

test('REAL: Internship attendance and marksheet CSV keep headers and row shape', { skip }, async () => {
  const token = signProfessorToken(data.professors.internshipA);
  const expected = {
    '/internship-attendance': internshipAttendanceHeaders,
    '/internship-marksheet': internshipMarksheetHeaders,
  };
  for (const [route, headers] of Object.entries(expected)) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    const lines = csvLines(response.body);
    assert.equal(lines[0], headers.join(','));
    const [s0, s1] = data.students[SCHOOL_A][YEAR_2];
    assert.equal(lines[1], `1,${s0.entry_number},${s0.name},Synthetic work,`);
    assert.equal(lines[2], `2,${s1.entry_number},${s1.name},Synthetic work,`);
    assert.equal(lines[3], '');
  }
});

test('REAL: Internship coordinator of another session or school is refused', { skip }, async () => {
  // internshipB is assigned to session 2025 only.
  const otherSession = await app.request('GET', `/internship-attendance?year=${YEAR_2}`, {
    token: signProfessorToken(data.professors.internshipB),
  });
  assert.equal(otherSession.status, 403);
  // A student token is not a coordinator.
  const student = await app.request('GET', `/internship-attendance?year=${YEAR_2}`, {
    token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]),
  });
  assert.equal(student.status, 403);
  // internshipB cannot create a window for a session it is not assigned to.
  const create = await app.request('POST', '/submission-window', {
    token: signProfessorToken(data.professors.internshipB),
    body: { year: String(YEAR_2), type: 'Internship', formType: 'FORM1', start_date: '2000-01-01', end_date: '2099-12-31' },
  });
  assert.equal(create.status, 403);
});

// ── Project Form-I duplicate ────────────────────────────────────────────────

test('REAL: Project Form-I duplicate for a team is rejected', { skip }, async () => {
  const [b0] = data.students[SCHOOL_B][YEAR_1];
  const professorId = data.professors.projectB.professor_id;
  const form1Window = await seedWindow(pool, { professorId, year: YEAR_1, type: 'Project', formType: 'FORM1' });
  // Students can only use published windows; publishing is test setup.
  await seedPublication(pool, form1Window, 'PROJECT');
  // Students can only use published windows; publishing is test setup.
  await seedPublication(pool, form1Window, 'PROJECT');
  const team = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_1, members: [b0] });
  await seedProjectForm1(pool, { team, windowId: form1Window });

  const response = await app.request('POST', `/student/project-mentor/teams/${team.id}/submission`, {
    token: signStudentToken(b0),
    body: { projectTitle: 'Second', description: 'Second submission', domain: 'Synthetic domain', windowId: String(form1Window) },
  });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.match(response.body.error, /already submitted/i);
  assert.equal(await count(
    'SELECT 1 FROM public.project_submission_form1 WHERE team_id = $1', [team.id]), 1);

  // The database also enforces one Form-I per team.
  const client = await connectGuarded(pool);
  try {
    await assert.rejects(
      client.query(
        `INSERT INTO public.project_submission_form1 (window_id, entry_number, name, project_title, description, team_id)
         VALUES ($1, $2, $3, 'Dup', 'Dup', $4)`,
        [form1Window, b0.entry_number, b0.name, team.id]),
      err => err.code === '23505');
  } finally {
    client.release();
  }
});

// ── Project Form-II refusals ────────────────────────────────────────────────

test('REAL: Project Form-II is refused without Form-I, without allocation, and outside the window', { skip }, async () => {
  const [s0, s1, s2] = data.students[SCHOOL_A][YEAR_2];
  const professorId = data.professors.projectA.professor_id;
  const form1Window = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Project', formType: 'FORM1' });
  const openWindow = await seedWindow(pool, { professorId, year: YEAR_2, type: 'Project', formType: 'FORM2' });
  const futureWindow = await seedWindow(pool, {
    professorId, year: YEAR_2, type: 'Project', formType: 'FORM2', startDate: '2098-01-01', endDate: '2099-12-31',
  });
  // Students can only use published windows; publishing is test setup.
  for (const windowId of [form1Window, openWindow, futureWindow]) await seedPublication(pool, windowId, 'PROJECT');
  // Students can only use published windows; publishing is test setup.
  for (const windowId of [form1Window, openWindow, futureWindow]) await seedPublication(pool, windowId, 'PROJECT');

  const allocatedTeam = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [s0] });
  const unallocatedTeam = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [s1] });
  const noForm1Team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [s2] });
  await seedProjectForm1(pool, { team: allocatedTeam, windowId: form1Window });
  await seedProjectForm1(pool, { team: unallocatedTeam, windowId: form1Window });
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: professorId,
    assignments: [{ teamId: allocatedTeam.id, professorId: data.professors.mentorA.professor_id }],
  });

  const post = (student, windowId) => app.request('POST', '/student/project-mentor/form2', {
    token: signStudentToken(student),
    body: { windowId: String(windowId), projectTitle: 'Synthetic title', description: 'Synthetic description' },
  });

  const outside = await post(s0, futureWindow);
  assert.equal(outside.status, 403, JSON.stringify(outside.body));
  assert.match(outside.body.error, /not currently open/i);

  const noAllocation = await post(s1, openWindow);
  assert.equal(noAllocation.status, 403, JSON.stringify(noAllocation.body));
  assert.match(noAllocation.body.error, /allocation/i);

  const noForm1 = await post(s2, openWindow);
  assert.equal(noForm1.status, 409, JSON.stringify(noForm1.body));
  assert.match(noForm1.body.error, /Form-I/);

  // A student of another school has no matching team.
  const otherSchool = await post(data.students[SCHOOL_B][YEAR_2][0], openWindow);
  assert.equal(otherSchool.status, 404, JSON.stringify(otherSchool.body));

  assert.equal(await count('SELECT 1 FROM public.project_submission_form2'), 0);

  // GET reports the same blocked state without writing.
  const get = await app.request('GET', `/student/project-mentor/form2?windowId=${openWindow}`, {
    token: signStudentToken(s2),
  });
  assert.equal(get.status, 200);
  assert.equal(get.body.data.canSubmit, false);

  // Make the allocated team the CSV subject: Form-I must be ALLOCATED.
  await pool.query(
    `UPDATE public.project_submission_form1 SET submission_status = 'ALLOCATED' WHERE team_id = $1`,
    [allocatedTeam.id]);
  void noForm1Team;
  data.csvTeam = allocatedTeam;
});

// ── Project CSV ─────────────────────────────────────────────────────────────

test('REAL: Project attendance and marksheet CSV keep headers and row shape', { skip }, async () => {
  const token = signProfessorToken(data.professors.projectA);
  const expected = {
    '/project-attendance': projectAttendanceHeaders,
    '/project-marksheet': projectMarksheetHeaders,
  };
  const team = data.csvTeam;
  const [s0] = data.students[SCHOOL_A][YEAR_2];
  for (const [route, headers] of Object.entries(expected)) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    const lines = csvLines(response.body);
    assert.equal(lines[0], headers.join(','));
    assert.equal(lines[1],
      `1,${team.id},Synthetic project,Synthetic description,${team.group_id},${s0.name} (${s0.entry_number}),`);
    assert.equal(lines[2], '');
  }
});

test('REAL: Project coordinator of another session or a student is refused', { skip }, async () => {
  // projectA is assigned to session 2026 only.
  const otherSession = await app.request('GET', `/project-attendance?year=${YEAR_1}`, {
    token: signProfessorToken(data.professors.projectA),
  });
  assert.equal(otherSession.status, 403);
  const student = await app.request('GET', `/project-attendance?year=${YEAR_2}`, {
    token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]),
  });
  assert.equal(student.status, 403);
  const create = await app.request('POST', '/project-form1/window', {
    token: signProfessorToken(data.professors.projectA),
    body: { startDate: '2000-01-01', endDate: '2099-12-31', sessionYear: String(YEAR_1), formType: 'FORM2' },
  });
  assert.equal(create.status, 403);
});
