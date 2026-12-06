/**
 * REAL smoke test for server/e2eTestSupport.js (gated).
 * Run: $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *      node --env-file=.env --test server/e2eTestSupport.smoke.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, YEAR_2, createGuardedPool, describeTable, e2eEnabled, resetData,
  seedAllocation, seedBaseData, seedPublication, seedProjectForm1, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  app = await startApp();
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

test('REAL: seeds data and serves an authenticated request', { skip }, async () => {
  let data;
  try {
    data = await seedBaseData(pool);
  } catch (err) {
    err.message += `\ndetail: ${err.detail}`;
    err.message += `\nstudent_login: ${JSON.stringify(await describeTable(pool, 'professor_role_assignments'))}\nprofessor_login: ${JSON.stringify(await describeTable(pool, 'professor_login'))}`;
    throw err;
  }
  const student = data.students[SCHOOL_A][YEAR_2][0];
  const coordinator = data.professors.internshipA;

  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');

  const projectWindow = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: data.students[SCHOOL_A][YEAR_2].slice(0, 3) });
  await seedProjectForm1(pool, { team, windowId: projectWindow });
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: data.professors.projectA.professor_id,
    assignments: [{ teamId: team.id, professorId: data.professors.mentorA.professor_id }],
  });

  const unauthenticated = await app.request('GET', '/submission-window/active?type=Internship');
  assert.equal(unauthenticated.status, 401);

  const response = await app.request('GET', '/submission-window/active?type=Internship', {
    token: signStudentToken(student),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.ok(JSON.stringify(response.body).includes(String(windowId)), 'published window is visible to the student');

  const coordinatorResponse = await app.request('GET', '/submission-window/internship', {
    token: signProfessorToken(coordinator),
  });
  assert.equal(coordinatorResponse.status, 200, JSON.stringify(coordinatorResponse.body));
});

test('REAL: resetData empties the test database', { skip }, async () => {
  await resetData();
  const { rows: [row] } = await pool.query('SELECT count(*)::int AS n FROM public.student_login');
  assert.equal(row.n, 0);
});
