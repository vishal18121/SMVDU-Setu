/**
 * REAL PostgreSQL bug-condition exploration: form2-publication-case-mismatch, task 1.
 * Property 1: publishing a Project Form-II window must insert one FORM_PUBLISHED
 * notification per team member whose `student_login` row matches only when case and
 * surrounding whitespace are ignored, keyed by the `student_login.entry_number` value.
 *
 * On UNFIXED code FORM2_RECIPIENTS_SQL joins on exact equality, so these tests FAIL with
 * zero (or too few) notifications and `notified: 0`. That failure confirms the bug.
 * Do not change these tests to make them pass.
 *
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/form2PublicationCase.e2e.postgres.test.js
 * (the isolated runner supplies the .env.e2e credentials)
 *
 * **Validates: Requirements 1.1, 1.2, 2.1, 2.2, 2.3**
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

before(async () => {
  if (skip) return;
  pool = createGuardedPool();
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'exploration tests may write only to the E2E database');
  } finally {
    client.release();
  }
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

const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;

/**
 * School A, session 2026: one team of `teamSize` (uppercase member keys) with a SUBMITTED
 * Form-I. `lowerLogins` lists the member indexes whose student_login key is lowercased
 * (the dev mirror); the others keep the exact uppercase key.
 */
async function seedScenario({ teamSize = 2, lowerLogins = [0, 1] } = {}) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.projectA;
  const members = data.students[SCHOOL_A][YEAR_2].slice(0, teamSize);
  const form1Window = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members });
  await seedProjectForm1(pool, { team, windowId: form1Window });
  const upper = members.map(m => m.entry_number);
  for (const index of lowerLogins) {
    await pool.query(
      'UPDATE public.student_login SET entry_number = lower(entry_number), college_email = lower(college_email) WHERE entry_number = $1',
      [upper[index]]);
  }
  const loginKeys = upper.map((entry, index) => (lowerLogins.includes(index) ? entry.toLowerCase() : entry));

  // Setup verification: a failure below must be the bug, not a setup error.
  assert.deepEqual(
    (await pool.query('SELECT entry_number FROM public.project_mentor_team_members WHERE team_id = $1 ORDER BY entry_number', [team.id]))
      .rows.map(r => r.entry_number),
    [...upper].sort(), 'setup: team members hold the uppercase form');
  assert.deepEqual(
    (await pool.query('SELECT entry_number FROM public.student_login WHERE upper(entry_number) = ANY($1::text[]) ORDER BY entry_number', [upper]))
      .rows.map(r => r.entry_number),
    [...loginKeys].sort(), 'setup: student_login holds the expected keys');
  assert.equal(
    await count(`SELECT count(*)::int AS n FROM public.project_submission_form1
                  WHERE team_id = $1 AND submission_status = 'SUBMITTED'`, [team.id]),
    1, 'setup: qualifying Form-I (SUBMITTED) exists');
  assert.equal(
    await count('SELECT count(*)::int AS n FROM public.project_mentor_teams WHERE id = $1 AND school = $2 AND academic_session = $3',
      [team.id, SCHOOL_A, YEAR_2]), 1, 'setup: team school and session match the window');
  return { professor, team, upper, loginKeys };
}

async function publishForm2(professor) {
  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const response = await app.request('POST', `/project-form/windows/${windowId}/publish`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, `publish answered ${response.status} ${JSON.stringify(response.body)}`);
  const rows = (await pool.query(
    `SELECT recipient_student_entry_number AS key FROM public.notifications
      WHERE event_key = $1 AND recipient_student_entry_number IS NOT NULL ORDER BY 1`,
    [`PROJECT_FORM_PUBLISHED:${windowId}`])).rows.map(r => r.key);
  return { windowId, response, rows };
}

const describe = ({ response, rows }) =>
  `status=${response.status} body=${JSON.stringify(response.body)} notificationRows=${JSON.stringify(rows)}`;

test('REAL case mismatch: Form-II publish notifies both members of an uppercase team under their lowercase login keys', { skip }, async () => {
  const { professor, loginKeys } = await seedScenario({ teamSize: 2, lowerLogins: [0, 1] });
  const result = await publishForm2(professor);
  assert.deepEqual(result.rows, [...loginKeys].sort(), describe(result));
  assert.equal(result.response.body.notified, 2, describe(result));
  assert.equal(result.response.body.notificationCount, 2, describe(result));
  assert.equal(result.response.body.eligibleCount, 2, describe(result));
});

test('REAL case mismatch: a mixed team (one exact-match member, one mismatched member) notifies both', { skip }, async () => {
  const { professor, loginKeys } = await seedScenario({ teamSize: 2, lowerLogins: [1] });
  const result = await publishForm2(professor);
  assert.deepEqual(result.rows, [...loginKeys].sort(), describe(result));
  assert.equal(result.response.body.notified, 2, describe(result));
});

test('REAL case mismatch: two login rows differing only by case are each notified once', { skip }, async () => {
  const { professor, upper } = await seedScenario({ teamSize: 1, lowerLogins: [0] });
  // Add a second login row for the same student whose key differs only by case (the uppercase form).
  await pool.query(
    `INSERT INTO public.student_login
       (entry_number, name, college_email, password, school, year)
     SELECT $2, name, upper(left(college_email, strpos(college_email, '@') - 1)) || substr(college_email, strpos(college_email, '@')),
            password, school, year
       FROM public.student_login WHERE entry_number = $1`,
    [upper[0].toLowerCase(), upper[0]]);
  assert.deepEqual(
    (await pool.query('SELECT entry_number FROM public.student_login WHERE upper(entry_number) = $1 ORDER BY entry_number', [upper[0]]))
      .rows.map(r => r.entry_number),
    [upper[0], upper[0].toLowerCase()].sort(), 'setup: two login rows differ only by case');
  const result = await publishForm2(professor);
  assert.deepEqual(result.rows, [upper[0], upper[0].toLowerCase()].sort(), describe(result));
  assert.equal(result.response.body.notified, 2, describe(result));
});

// ── Task 2: preservation (Property 2). These PASS on unfixed code: every case uses keys
// that match exactly (or does not depend on the join), so behaviour must not change.
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6**

const publish = async (professor, windowId) => {
  const response = await app.request('POST', `/project-form/windows/${windowId}/publish`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, `publish answered ${response.status} ${JSON.stringify(response.body)}`);
  return response;
};

const publishedKeys = async windowId => (await pool.query(
  `SELECT recipient_student_entry_number AS key FROM public.notifications
    WHERE event_key = $1 AND recipient_student_entry_number IS NOT NULL ORDER BY 1`,
  [`PROJECT_FORM_PUBLISHED:${windowId}`])).rows.map(r => r.key);

test('REAL preservation: exact-match members are notified once; excluded teams are not', { skip }, async () => {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 8 });
  const professor = data.professors.projectA;
  const a2 = data.students[SCHOOL_A][YEAR_2];
  const form1Window = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const qualifying = [];
  // Qualifying statuses: SUBMITTED, ALLOCATED, WAITLISTED.
  for (const [i, status] of ['SUBMITTED', 'ALLOCATED', 'WAITLISTED'].entries()) {
    const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [a2[i]] });
    await seedProjectForm1(pool, { team, windowId: form1Window, status });
    qualifying.push(a2[i].entry_number);
  }
  // Non-qualifying Form-I status.
  const rejected = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [a2[3]] });
  await seedProjectForm1(pool, { team: rejected, windowId: form1Window, status: 'DRAFT' });
  // Team without any Form-I.
  await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [a2[4]] });
  // Other school (same session) and other session (same school), both with a SUBMITTED Form-I.
  const otherSchool = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: [data.students[SCHOOL_B][YEAR_2][0]] });
  await seedProjectForm1(pool, { team: otherSchool, windowId: form1Window });
  const otherSession = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_1, members: [data.students[SCHOOL_A][YEAR_1][0]] });
  await seedProjectForm1(pool, { team: otherSession, windowId: form1Window });

  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  const response = await publish(professor, windowId);
  assert.deepEqual(await publishedKeys(windowId), [...qualifying].sort(), JSON.stringify(response.body));
  assert.equal(response.body.alreadyPublished, false);
  assert.equal(response.body.notified, 3);
  assert.equal(response.body.eligibleCount, 3);

  // Idempotency: second publish changes nothing.
  const before = await count('SELECT count(*)::int AS n FROM public.notifications');
  const again = await publish(professor, windowId);
  assert.equal(again.body.alreadyPublished, true);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.notifications'), before);

  // One coordinator notice for the publication.
  assert.equal(await count(
    'SELECT count(*)::int AS n FROM public.notifications WHERE event_key = $1',
    [`COORDINATOR_FORM_PUBLISHED:PROJECT:${windowId}`]), 1);
});

test('REAL preservation: Form-I publication notifies every student of the school and year', { skip }, async () => {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.projectA;
  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const response = await publish(professor, windowId);
  const expected = data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort();
  assert.deepEqual(await publishedKeys(windowId), expected, JSON.stringify(response.body));
  assert.equal(response.body.notified, expected.length);
  assert.equal(await count(
    'SELECT count(*)::int AS n FROM public.notifications WHERE event_key = $1',
    [`COORDINATOR_FORM_PUBLISHED:PROJECT:${windowId}`]), 1);
});
