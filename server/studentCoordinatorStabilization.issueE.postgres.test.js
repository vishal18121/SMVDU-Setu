/**
 * REAL regression tests: student-coordinator-workflow-stabilization-v1, task 4.16 (addition E).
 * Coordinator Submissions list is sourced from Form-I. Runs against `smvdu_setu_e2e_test` only; all data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/studentCoordinatorStabilization.issueE.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedTeam, seedWindow, signProfessorToken, signStudentToken, startApp,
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
    assert.equal(row.db, TEST_DB_NAME);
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

async function insertForm1(student, year) {
  await pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', $5, 'Synthetic', '',
             '2026-01-01', '2026-02-01', $4)`,
    [student.entry_number, student.name, student.college_email, year, `Work ${student.entry_number}`]);
}

async function insertForm2(student, year, certificate) {
  await pool.query(
    `INSERT INTO public.internship_submission_form2
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, certificate_image, github_link, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Form-II work', 'Synthetic', 'Lab',
             '2026-01-01', '2026-02-01', $5, NULL, $4)`,
    [student.entry_number, student.name, student.college_email, year, certificate]);
}

test('REAL addition E: Form-I only, both forms, and other school or session', { skip }, async () => {
  const [onlyForm1, both] = data.students[SCHOOL_A][YEAR_2];
  const otherSession = data.students[SCHOOL_A][YEAR_1][0];
  const otherSchool = data.students[SCHOOL_B][YEAR_2][0];
  await insertForm1(onlyForm1, YEAR_2);
  await insertForm1(both, YEAR_2);
  await insertForm2(both, YEAR_2, 'synthetic-key');
  await insertForm1(otherSession, YEAR_1);
  await insertForm1(otherSchool, YEAR_2);

  const token = signProfessorToken(data.professors.internshipA);
  const response = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, { token });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const rows = response.body.data;
  assert.deepEqual(rows.map(r => r.entry_number).sort(), [onlyForm1.entry_number, both.entry_number].sort());

  const first = rows.find(r => r.entry_number === onlyForm1.entry_number);
  assert.equal(first.title_of_work, `Work ${onlyForm1.entry_number}`);
  assert.equal(first.internship_area, 'Synthetic area');
  assert.equal(first.session_year, YEAR_2);
  assert.equal(first.form2_submitted, false);
  assert.equal(first.has_certificate, false);

  const second = rows.find(r => r.entry_number === both.entry_number);
  assert.equal(second.title_of_work, `Work ${both.entry_number}`, 'Form-I details are shown');
  assert.equal(second.form2_submitted, true);
  assert.equal(second.form2_title_of_work, 'Form-II work');
  assert.equal(second.has_certificate, true);
  assert.ok(!('certificate_image' in second), 'the storage key is never returned');
});

test('REAL addition E: refusals and scoping still apply', { skip }, async () => {
  const url = `/internship-submissions?year=${YEAR_2}`;
  assert.equal((await app.request('GET', url)).status, 401);
  assert.equal((await app.request('GET', url, { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) })).status, 403);
  assert.equal((await app.request('GET', url, { token: signProfessorToken(data.professors.projectA) })).status, 403);
  assert.equal((await app.request('GET', url, { token: signProfessorToken(data.professors.internshipA, { permissions: [] }) })).status, 403);
  // School B coordinator is assigned to 2025 only.
  assert.equal((await app.request('GET', url, { token: signProfessorToken(data.professors.internshipB) })).status, 403);
  const own = await app.request('GET', `/internship-submissions?year=${YEAR_1}`, { token: signProfessorToken(data.professors.internshipB) });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.data, []);
});

test('REAL addition E: Project list shows Form-I teams only', { skip }, async () => {
  const coordinator = data.professors.projectA;
  const windowId = await seedWindow(pool, { professorId: coordinator.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1' });
  const member = data.students[SCHOOL_A][YEAR_2][2];
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [member] });
  const form1Id = await seedProjectForm1(pool, { team, windowId, title: 'Synthetic Form-I project' });

  const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, { token: signProfessorToken(coordinator) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.data.map(r => r.id), [form1Id]);
  assert.equal(response.body.data[0].project_title, 'Synthetic Form-I project');
  assert.ok('submission_status' in response.body.data[0]);

  assert.equal((await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, { token: signProfessorToken(data.professors.internshipA) })).status, 403);
});
