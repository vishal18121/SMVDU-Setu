/**
 * REAL bug condition exploration test (Property 1: Bug Condition).
 * Runs the real Express app against the local test database
 * `smvdu_setu_e2e_test` with Migrations A to D applied, and with NO backend change.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test server/evaluationWorkflows.exploration.postgres.test.js
 *
 * EXPECTED ON UNFIXED CODE: the cases marked "(bug)" FAIL. Their failure is the
 * evidence that the bug exists. Cases marked "(control)" pass and show which
 * parts already work with the migrated schema.
 *
 * COUNTEREXAMPLES (observed on unfixed backend, migrated test DB; 3 fail, 4 pass):
 *  1. (bug) Project window 1 created via POST /project-form1/window, never published,
 *     is returned by GET /submission-window/active?type=Project to an eligible student
 *     (backend skips the publication filter for Project).
 *  2. (bug) GET /project-form/windows and POST /project-form/windows/:id/publish
 *     return 404: the Project list and publish routes do not exist.
 *  3. (bug) Internship Form-II POST succeeds (201) but internship_submission_form2.window_id
 *     is NULL (expected the Form-II window id): the INSERT omits window_id.
 *  Controls that pass: Migration B allows two sessions per student and rejects a duplicate
 *  (entry_number, session_year); Project Form-II parallel POST pair gives 201 + 409 (row
 *  locks); a parallel raw duplicate insert is rejected by uq_project_submission_form2_team_session
 *  (Migration D).
 *  Recorded: Project Form-II POST with a text group_id (PRJ-2026-001-A) succeeds (201) on the
 *  migrated DB; group_id column type is character varying (Migration D).
 *  Extra finding (not asserted): Internship Form-II without a `location` field fails with 500,
 *  because the route inserts NULL (`submissionLocation || null`) into the NOT NULL column
 *  `location`. The test sends a location to avoid this. Report to the user; not fixed here. */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled, resetData,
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

const containsWindow = (body, id) =>
  Array.isArray(body?.data) && body.data.some(row => Number(row.id) === Number(id));

// 1x1 PNG signature plus a few bytes: enough for the certificate header check.
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

async function postInternshipForm2(student, windowId, extra = {}) {
  const form = new FormData();
  const fields = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic location',
    start_date: '2026-01-01', end_date: '2026-02-01', ...extra,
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

test('REAL (bug): unpublished Project window is hidden from an eligible student', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const created = await app.request('POST', '/project-form1/window', {
    token: signProfessorToken(coordinator),
    body: { startDate: '2000-01-01', endDate: '2099-12-31', sessionYear: String(YEAR_2), formType: 'FORM1' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const windowId = created.body.windowId;

  // Creation must not notify anyone (preservation 3.1, observed here as a control).
  const { rows: [notified] } = await pool.query(
    'SELECT count(*)::int AS n FROM public.notifications WHERE event_key = $1',
    [`PROJECT_FORM_PUBLISHED:${windowId}`]);
  assert.equal(notified.n, 0);

  const student = data.students[SCHOOL_A][YEAR_2][0];
  const response = await app.request('GET', '/submission-window/active?type=Project', {
    token: signStudentToken(student),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(containsWindow(response.body, windowId), false,
    `unpublished Project window ${windowId} is visible to an eligible student`);
});

test('REAL (bug): Project coordinator can list and publish saved windows', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const token = signProfessorToken(coordinator);

  const list = await app.request('GET', '/project-form/windows', { token });
  assert.equal(list.status, 200, `GET /project-form/windows returned ${list.status}`);

  const publish = await app.request('POST', `/project-form/windows/${windowId}/publish`, { token });
  assert.equal(publish.status, 200, `POST /project-form/windows/:id/publish returned ${publish.status}`);
});

test('REAL (bug): Internship Form-II stores the window relationship', { skip }, async () => {
  const coordinator = data.professors.internshipA;
  const student = data.students[SCHOOL_A][YEAR_2][1];
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM2',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');
  await pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
             '2026-01-01', '2026-02-01', $4)`,
    [student.entry_number, student.name, student.college_email, YEAR_2]);

  const response = await postInternshipForm2(student, windowId);
  assert.equal(response.status, 201, JSON.stringify(response.body));

  const { rows: [row] } = await pool.query(
    'SELECT window_id, session_year FROM public.internship_submission_form2 WHERE entry_number = $1',
    [student.entry_number]);
  assert.equal(row.session_year, YEAR_2);
  assert.equal(row.window_id, windowId, `window_id is ${row.window_id}, expected ${windowId}`);
});

test('REAL (control): Migration B lets one student hold Form-II rows for two sessions', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][2];
  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    for (const session of [2025, 2026]) {
      await client.query(
        `INSERT INTO public.internship_submission_form2
           (entry_number, name, college_email, mode, internship_area, title_of_work, description,
            location, start_date, end_date, certificate_image, session_year)
         VALUES ($1, $2, $3, 'offline', 'a', 't', 'd', 'l', '2026-01-01', '2026-02-01', 'key', $4)`,
        [student.entry_number, student.name, student.college_email, session]);
    }
    await assert.rejects(
      client.query(
        `INSERT INTO public.internship_submission_form2
           (entry_number, name, college_email, mode, internship_area, title_of_work, description,
            location, start_date, end_date, certificate_image, session_year)
         VALUES ($1, $2, $3, 'offline', 'a', 't', 'd', 'l', '2026-01-01', '2026-02-01', 'key', 2026)`,
        [student.entry_number, student.name, student.college_email]),
      err => err.code === '23505');
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
});

// One allocation run exists per school and session, so all teams share it.
async function seedProjectForm2Contexts(memberGroups) {
  const form1Window = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const form2Window = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  // Publication is required for students now; publish as test setup.
  await seedPublication(pool, form2Window, 'PROJECT');
  // Publication is now required for students; the window is published as test setup.
  await seedPublication(pool, form2Window, 'PROJECT');
  const teams = [];
  for (const members of memberGroups) {
    const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members });
    await seedProjectForm1(pool, { team, windowId: form1Window });
    teams.push(team);
  }
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: data.professors.projectA.professor_id,
    assignments: teams.map(team => ({ teamId: team.id, professorId: data.professors.mentorA.professor_id })),
  });
  return { teams, form2Window };
}

const form2Body = windowId => ({
  windowId: String(windowId), projectTitle: 'Synthetic title', description: 'Synthetic description',
});

let projectContext;
const projectGroups = () => [
  [data.students[SCHOOL_A][YEAR_2][0]],
  data.students[SCHOOL_A][YEAR_2].slice(1, 3),
];

test('REAL (record): Project Form-II submission stores a text group_id', { skip }, async () => {
  projectContext = await seedProjectForm2Contexts(projectGroups());
  const [team] = projectContext.teams;
  const response = await app.request('POST', '/student/project-mentor/form2', {
    token: signStudentToken(team.members[0]), body: form2Body(projectContext.form2Window),
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const { rows: [row] } = await pool.query(
    `SELECT group_id, pg_typeof(group_id)::text AS group_type, team_id, academic_session
       FROM public.project_submission_form2 WHERE team_id = $1`, [team.id]);
  assert.equal(row.group_id, team.group_id);
  assert.match(row.group_id, /^PRJ-/);
  console.log(`# group_id column type: ${row.group_type}; stored value: ${row.group_id}`);
});

test('REAL (control): parallel Project Form-II POSTs give one 201 and one 409', { skip }, async () => {
  const team = projectContext.teams[1];
  const post = () => app.request('POST', '/student/project-mentor/form2', {
    token: signStudentToken(team.members[0]), body: form2Body(projectContext.form2Window),
  });
  const results = await Promise.all([post(), post()]);
  const statuses = results.map(r => r.status).sort();
  assert.deepEqual(statuses, [201, 409], JSON.stringify(results.map(r => r.body)));
  const { rows: [count] } = await pool.query(
    'SELECT count(*)::int AS n FROM public.project_submission_form2 WHERE team_id = $1', [team.id]);
  assert.equal(count.n, 1);
});
test('REAL (control): database unique index rejects a parallel duplicate Project Form-II insert', { skip }, async () => {
  const insert = async () => {
    const client = await connectGuarded(pool);
    try {
      await client.query(
        `INSERT INTO public.project_submission_form2 (team_id, academic_session, entry_numbers)
         VALUES (987654, '2026', '[]'::jsonb)`);
      return 'ok';
    } catch (err) {
      return err.code;
    } finally {
      client.release();
    }
  };
  try {
    const results = (await Promise.all([insert(), insert()])).sort();
    assert.deepEqual(results, ['23505', 'ok']);
  } finally {
    await pool.query('DELETE FROM public.project_submission_form2 WHERE team_id = 987654');
  }
});
