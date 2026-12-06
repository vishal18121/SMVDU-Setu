/**
 * REAL regression tests: student-coordinator-workflow-stabilization-v1, task 4.2 (issue 2).
 * Runs against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/studentCoordinatorStabilization.issue2.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, signStudentToken, startApp,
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

async function insertForm1(student) {
  await pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
             '2026-01-01', '2026-02-01', $4)`,
    [student.entry_number, student.name, student.college_email, YEAR_2]);
}

async function insertForm2(student) {
  await pool.query(
    `INSERT INTO public.internship_submission_form2
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, certificate_image, github_link, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', 'Lab',
             '2026-01-01', '2026-02-01', 'synthetic-key', NULL, $4)`,
    [student.entry_number, student.name, student.college_email, YEAR_2]);
}

test('REAL issue 2: Form-I only gives one opportunity with form2_submitted false', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][0];
  await insertForm1(student);
  const response = await app.request('GET', '/student/internship-opportunities', { token: signStudentToken(student) });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].form2_submitted, false);
  assert.equal(response.body.data[0].certificate_url, null);
});

test('REAL issue 2: Form-I and Form-II give one opportunity and the legacy route keeps both rows', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][1];
  await insertForm1(student);
  await insertForm2(student);
  const token = signStudentToken(student);
  const response = await app.request('GET', '/student/internship-opportunities', { token });
  assert.equal(response.status, 200);
  assert.equal(response.body.data.length, 1);
  assert.equal(response.body.data[0].form2_submitted, true);
  assert.equal(response.body.data[0].session_year, YEAR_2);
  assert.equal(response.body.data[0].certificate_url, `/api/internship-submissions/${YEAR_2}/certificate`);
  assert.ok(!('mentor' in response.body.data[0]));

  const legacy = await app.request('GET', '/student/internship-submissions', { token });
  assert.equal(legacy.status, 200);
  assert.deepEqual(legacy.body.data.map(row => row.form_type).sort(), ['FORM1', 'FORM2']);
});

test('REAL issue 2: another student sees no opportunity from these records', { skip }, async () => {
  const other = data.students[SCHOOL_A][YEAR_2][2];
  const response = await app.request('GET', '/student/internship-opportunities', { token: signStudentToken(other) });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.data, []);
});

test('REAL issue 2: the route requires authentication', { skip }, async () => {
  const response = await app.request('GET', '/student/internship-opportunities', {});
  assert.equal(response.status, 401);
});
