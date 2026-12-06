/**
 * REAL regression tests: student-coordinator-workflow-stabilization-v1, task 4.5 (issue 5).
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/studentCoordinatorStabilization.issue5.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedTeam, seedWindow, signProfessorToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;
let data;
const teams = {};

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
  // Seeded coordinators hold a single session; add the other one so both sessions can publish.
  for (const [owner, school] of [['projectA', SCHOOL_A], ['projectB', SCHOOL_B]]) {
    await pool.query(
      `INSERT INTO public.professor_role_assignments (professor_id, role_code, school, session_year, is_active)
       SELECT $1::varchar, 'PROJECT_COORDINATOR', $2::varchar, $3::varchar, TRUE
        WHERE NOT EXISTS (SELECT 1 FROM public.professor_role_assignments
                           WHERE professor_id = $1::varchar AND role_code = 'PROJECT_COORDINATOR' AND session_year = $3::varchar)`,
      [data.professors[owner].professor_id, school, String(YEAR_1)]);
  }
  // One qualifying team per school and session (two members each), and one team without Form-I.
  for (const [school, owner] of [[SCHOOL_A, 'projectA'], [SCHOOL_B, 'projectB']]) {
    for (const year of [YEAR_1, YEAR_2]) {
      const form1Window = await seedWindow(pool, {
        professorId: data.professors[owner].professor_id, year, type: 'Project', formType: 'FORM1',
      });
      const team = await seedTeam(pool, { school, session: year, members: data.students[school][year].slice(0, 2) });
      await seedProjectForm1(pool, { team, windowId: form1Window });
      teams[`${school}|${year}`] = team;
      await seedTeam(pool, { school, session: year, members: data.students[school][year].slice(2, 3) });
    }
  }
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

const students = async eventKey => (await pool.query(
  `SELECT recipient_student_entry_number AS entry FROM public.notifications
    WHERE event_key = $1 ORDER BY 1`, [eventKey])).rows.map(row => row.entry);

test('REAL: Form-II publication across two schools and two sessions notifies each eligible student exactly once with exact counts', { skip }, async () => {
  const all = [];
  for (const [school, owner] of [[SCHOOL_A, 'projectA'], [SCHOOL_B, 'projectB']]) {
    for (const year of [YEAR_1, YEAR_2]) {
      const windowId = await seedWindow(pool, {
        professorId: data.professors[owner].professor_id, year, type: 'Project', formType: 'FORM2',
      });
      const token = signProfessorToken(data.professors[owner]);
      const route = `/project-form/windows/${windowId}/publish`;
      const first = await app.request('POST', route, { token });
      assert.equal(first.status, 200, JSON.stringify(first.body));
      assert.equal(first.body.alreadyPublished, false);
      assert.equal(first.body.eligibleCount, 2);
      assert.equal(first.body.notificationCount, 2);
      assert.equal(first.body.skippedCount, 0);
      const expected = teams[`${school}|${year}`].members.map(m => m.entry_number).sort();
      assert.deepEqual(await students(`PROJECT_FORM_PUBLISHED:${windowId}`), expected);
      all.push(...expected);

      const again = await app.request('POST', route, { token });
      assert.equal(again.body.alreadyPublished, true);
      assert.equal(again.body.notified, 0);
      assert.equal(again.body.eligibleCount, 0);
      assert.deepEqual(await students(`PROJECT_FORM_PUBLISHED:${windowId}`), expected, 'repeat adds none');
    }
  }
  assert.equal(new Set(all).size, 8, 'no student is a recipient of another window');
});

test('REAL: skipped counts students who already hold the event notification', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const [first] = teams[`${SCHOOL_A}|${YEAR_2}`].members;
  await pool.query(
    `INSERT INTO public.notifications
       (recipient_student_entry_number, notification_type, title, message, related_role, sender_professor_id, event_key)
     VALUES ($1, 'FORM_PUBLISHED', 't', 'm', 'PROJECT_COORDINATOR', $2, $3)`,
    [first.entry_number, data.professors.projectA.professor_id, `PROJECT_FORM_PUBLISHED:${windowId}`]);
  const response = await app.request('POST', `/project-form/windows/${windowId}/publish`, {
    token: signProfessorToken(data.professors.projectA),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.eligibleCount, 2);
  assert.equal(response.body.notificationCount, 1);
  assert.equal(response.body.skippedCount, 1);
});

test('REAL: Internship Form-I publication reports eligible, notified and skipped', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: data.professors.internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const response = await app.request('POST', `/submission-window/${windowId}/publish`, {
    token: signProfessorToken(data.professors.internshipA),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const n = data.students[SCHOOL_A][YEAR_2].length;
  assert.equal(response.body.eligibleCount, n);
  assert.equal(response.body.notificationCount, n);
  assert.equal(response.body.skippedCount, 0);
});

test('REAL: a forced notification failure rolls the Form-II publication back and a retry succeeds', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const token = signProfessorToken(data.professors.projectB);
  const route = `/project-form/windows/${windowId}/publish`;
  await pool.query(`CREATE OR REPLACE FUNCTION public.e2e_fail_issue5() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'synthetic notification failure'; END $$`);
  await pool.query(`CREATE TRIGGER e2e_fail_issue5 BEFORE INSERT ON public.notifications
    FOR EACH ROW WHEN (NEW.event_key = 'PROJECT_FORM_PUBLISHED:${windowId}')
    EXECUTE FUNCTION public.e2e_fail_issue5()`);
  try {
    const failed = await app.request('POST', route, { token });
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    const { rows: [pub] } = await pool.query(
      'SELECT count(*)::int AS n FROM public.project_form_publication WHERE submission_id = $1', [windowId]);
    assert.equal(pub.n, 0, 'publication marker rolled back');
    assert.deepEqual(await students(`PROJECT_FORM_PUBLISHED:${windowId}`), []);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS e2e_fail_issue5 ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.e2e_fail_issue5()');
  }
  const retry = await app.request('POST', route, { token });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.notificationCount, 2);
  assert.equal(retry.body.eligibleCount, 2);
});
