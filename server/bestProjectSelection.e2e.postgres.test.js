/**
 * REAL PostgreSQL end-to-end suite: evaluation-allocation-management-v1, task 8.3.
 * Best Project selection: `GET|PUT /project-mentor/:sessionYear/best-projects`
 * and `GET /student/best-projects`. Authorization, eligibility, replacement,
 * revision and notification rules, `expectedRevision`, rollback and concurrency.
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/bestProjectSelection.e2e.postgres.test.js
 *
 * Tests share state and run in file order.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const URL_2026 = '/project-mentor/2026/best-projects';
const URL_2025 = '/project-mentor/2025/best-projects';
const STUDENT_URL = '/student/best-projects';
const NOTIFICATION_TYPE = 'BEST_PROJECTS_SELECTED';
const COORD_PERMISSIONS = ['MANAGE_PROJECT_TEAMS', 'ALLOCATE_PROJECT_MENTORS', 'MANAGE_INTERNSHIP_PANELS'];
const STUDENTS_PER_GROUP = 10;

let pool;
let app;
let data;
const state = {};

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
  data = await seedBaseData(pool, { studentsPerGroup: STUDENTS_PER_GROUP });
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

// â”€â”€ helpers â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

const P = () => data.professors;
const tok = (professor, overrides) => signProfessorToken(professor, overrides);
const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;
const get = (url = URL_2026, token = tok(P().projectA)) => app.request('GET', url, { token });
const put = (body, token = tok(P().projectA), url = URL_2026) => app.request('PUT', url, { token, body });
const ids = teams => teams.map(t => String(t.id));
const numericSort = list => [...list].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));

async function seedTeamWithForm({ school, session, members, status, windowId }) {
  const team = await seedTeam(pool, { school, session, members });
  await seedProjectForm1(pool, { team, windowId, title: `Synthetic ${school} ${session} ${team.id}`, status });
  return team;
}

/** Selection rows, revision and notification state for a school and session. */
async function snapshot(school = SCHOOL_A, session = 2026) {
  const { rows: selection } = await pool.query(
    `SELECT team_id::text AS team_id FROM public.project_best_project_selections
      WHERE school = $1 AND academic_session = $2`, [school, session]);
  const { rows: sets } = await pool.query(
    `SELECT revision::text AS revision, updated_by, updated_at FROM public.project_best_project_sets
      WHERE school = $1 AND academic_session = $2`, [school, session]);
  const { rows: notes } = await pool.query(
    `SELECT notification_id::text AS id FROM public.notifications WHERE notification_type = $1 ORDER BY notification_id`,
    [NOTIFICATION_TYPE]);
  return {
    selection: numericSort(selection.map(r => r.team_id)),
    revision: sets[0]?.revision ?? '0',
    setRow: sets[0] ? { revision: sets[0].revision, updatedBy: sets[0].updated_by, updatedAt: sets[0].updated_at.toISOString() } : null,
    notifications: notes.map(r => r.id),
  };
}

const notificationCount = () =>
  count('SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = $1', [NOTIFICATION_TYPE]);

async function currentRevision() {
  const response = await get();
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.revision;
}

// â”€â”€ fixtures â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: fixture seeds allocated, submitted and waitlisted teams for two schools and two sessions', { skip }, async () => {
  const sa26 = data.students[SCHOOL_A][YEAR_2];
  const sa25 = data.students[SCHOOL_A][YEAR_1];
  const sb26 = data.students[SCHOOL_B][YEAR_2];
  const windowA = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const windowA25 = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_1, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const windowB = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });

  const a = {};
  a.t1 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(0, 3), status: 'ALLOCATED', windowId: windowA });
  a.t2 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(3, 5), status: 'ALLOCATED', windowId: windowA });
  a.t3 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(5, 6), status: 'ALLOCATED', windowId: windowA });
  a.submitted = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(6, 7), status: 'SUBMITTED', windowId: windowA });
  a.waitlisted = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(7, 8), status: 'SUBMITTED', windowId: windowA });
  a.t6 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(8, 9), status: 'ALLOCATED', windowId: windowA });
  a.t7 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_2, members: sa26.slice(9, 10), status: 'ALLOCATED', windowId: windowA });
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: P().projectA.professor_id,
    assignments: [
      // Spread over two professors: the cap guard (20261202_003) allows at most four ALLOCATED teams per professor and school.
      ...[a.t1, a.t2, a.t3, a.t6].map(team => ({ teamId: team.id, professorId: P().mentorA.professor_id })),
      { teamId: a.t7.id, professorId: P().projectA.professor_id },
      { teamId: a.waitlisted.id, professorId: null },
    ],
  });
  // The waitlisted team keeps a Form-I row that is not ALLOCATED.
  await pool.query(`UPDATE public.project_submission_form1 SET submission_status = 'WAITLISTED' WHERE team_id = $1`, [a.waitlisted.id]);
  a.other2025 = await seedTeamWithForm({ school: SCHOOL_A, session: YEAR_1, members: sa25.slice(0, 2), status: 'ALLOCATED', windowId: windowA25 });

  const b = {};
  b.t1 = await seedTeamWithForm({ school: SCHOOL_B, session: YEAR_2, members: sb26.slice(0, 2), status: 'ALLOCATED', windowId: windowB });
  b.t2 = await seedTeamWithForm({ school: SCHOOL_B, session: YEAR_2, members: sb26.slice(2, 3), status: 'ALLOCATED', windowId: windowB });
  await seedAllocation(pool, {
    school: SCHOOL_B, session: YEAR_2, executedBy: P().projectB.professor_id,
    assignments: [b.t1, b.t2].map(team => ({ teamId: team.id, professorId: P().mentorB.professor_id })),
  });
  state.a = a;
  state.b = b;
  state.allocatedA = [a.t1, a.t2, a.t3, a.t6, a.t7];
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.project_submission_form1 WHERE submission_status = 'ALLOCATED' AND session_year = 2026`), 7);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_best_project_selections'), 0);
  assert.equal(await notificationCount(), 0);
});

// â”€â”€ authorization â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: only the Project Coordinator of the school and session can read or replace', { skip }, async () => {
  const body = { teamIds: [String(state.a.t1.id)] };
  const denied = [
    ['HOD', tok(P().projectA, { roles: ['HOD'] })],
    ['HOD with coordinator role', tok(P().projectA, { roles: ['HOD', 'PROJECT_COORDINATOR'], permissions: COORD_PERMISSIONS })],
    ['no permission', tok(P().projectA, { permissions: [] })],
    ['Internship Coordinator', tok(P().internshipA)],
    ['mentor without a coordinator role', tok(P().mentorA)],
    ['student', signStudentToken(data.students[SCHOOL_A][YEAR_2][0])],
  ];
  for (const [label, token] of denied) {
    assert.equal((await get(URL_2026, token)).status, 403, `${label}: GET`);
    assert.equal((await put(body, token)).status, 403, `${label}: PUT`);
  }
  // Coordinator A is assigned for 2026 only; the claim in the token does not extend the database assignment.
  assert.equal((await get(URL_2025)).status, 403, 'A, session 2025: GET');
  assert.equal((await put(body, tok(P().projectA), URL_2025)).status, 403, 'A, session 2025: PUT');
  // A coordinator whose token claims another school has no assignment in that school.
  const forged = tok(P().projectA, { school: SCHOOL_B });
  assert.equal((await get(URL_2026, forged)).status, 403, 'token school B without a DB assignment');
  assert.equal((await put(body, forged)).status, 403);
  // Anonymous callers.
  assert.equal((await app.request('GET', URL_2026)).status, 401);
  assert.equal((await app.request('PUT', URL_2026, { body })).status, 401);
  // Malformed session.
  for (const year of ['abcd', '199', '1999', '2100', '20266']) {
    assert.equal((await get(`/project-mentor/${year}/best-projects`)).status, 400, `session ${year}`);
  }
  const snap = await snapshot();
  assert.deepEqual(snap.selection, []);
  assert.equal(snap.revision, '0');
  assert.equal(snap.notifications.length, 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_best_project_sets'), 0);

  assert.equal((await get()).status, 200, 'the authorized coordinator can read');
});

test('REAL: GET lists only ALLOCATED teams of the coordinator school and session, revision 0 and no selection', { skip }, async () => {
  const response = await get();
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.revision, '0');
  assert.deepEqual(response.body.selectedTeamIds, []);
  assert.deepEqual(numericSort(response.body.data.map(r => r.team_id)), numericSort(ids(state.allocatedA)));
  const t1 = response.body.data.find(r => r.team_id === String(state.a.t1.id));
  assert.deepEqual(t1.members.map(m => m.entry_number), state.a.t1.members.map(m => m.entry_number), 'members in order');
  const other = await get(URL_2026, tok(P().projectB));
  assert.equal(other.status, 200);
  assert.deepEqual(numericSort(other.body.data.map(r => r.team_id)), numericSort(ids([state.b.t1, state.b.t2])), 'B sees only its own teams');
});

// â”€â”€ validation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: invalid teamIds and expectedRevision shapes return 400 and change nothing', { skip }, async () => {
  const t1 = String(state.a.t1.id);
  const bodies = [
    undefined, {}, { teamIds: 'x' }, { teamIds: null }, { teamIds: { 0: t1 } },
    { teamIds: [null] }, { teamIds: [[t1]] }, { teamIds: [{}] }, { teamIds: ['abc'] },
    { teamIds: ['0'] }, { teamIds: [0] }, { teamIds: [-3] }, { teamIds: ['-3'] }, { teamIds: [1.5] }, { teamIds: ['1.5'] },
    { teamIds: [t1, t1] }, { teamIds: [t1, Number(t1)] }, { teamIds: [2 ** 53] },
    { teamIds: [t1], expectedRevision: -1 },
    { teamIds: [t1], expectedRevision: 1.5 },
    { teamIds: [t1], expectedRevision: 2 ** 53 },
    { teamIds: [t1], expectedRevision: 'abc' },
    { teamIds: [t1], expectedRevision: '' },
    { teamIds: [t1], expectedRevision: ' 1' },
    { teamIds: [t1], expectedRevision: '-1' },
    { teamIds: [t1], expectedRevision: '1e3' },
    { teamIds: [t1], expectedRevision: '1.0' },
    { teamIds: [t1], expectedRevision: '1234567890123456789' },
    { teamIds: [t1], expectedRevision: null },
    { teamIds: [t1], expectedRevision: true },
    { teamIds: [t1], expectedRevision: [] },
    { teamIds: [t1], expectedRevision: {} },
  ];
  for (const body of bodies) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 90));
    assert.ok(typeof response.body.error === 'string' && !/relation|column|pg_|SQLSTATE/i.test(response.body.error));
  }
  const snap = await snapshot();
  assert.deepEqual(snap.selection, []);
  assert.equal(snap.revision, '0');
  assert.equal(snap.notifications.length, 0);
});

test('REAL: only ALLOCATED teams of the own school and session are selectable; others get 400 and no write', { skip }, async () => {
  const t1 = String(state.a.t1.id);
  const refused = [
    ['submitted team', [state.a.submitted.id]],
    ['waitlisted team', [state.a.waitlisted.id]],
    ['team of another school', [state.b.t1.id]],
    ['team of another session', [state.a.other2025.id]],
    ['unknown team', [999999999]],
    ['valid and another school', [t1, state.b.t1.id]],
    ['valid and another session', [t1, state.a.other2025.id]],
    ['valid and submitted', [t1, state.a.submitted.id]],
    ['valid and waitlisted', [t1, state.a.waitlisted.id]],
  ];
  for (const [label, teamIds] of refused) {
    const response = await put({ teamIds: teamIds.map(String) });
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
    assert.ok(!/relation|column|pg_|SQLSTATE/i.test(response.body.error));
  }
  // School B cannot select a school A team, nor a 2025 team through 2026.
  assert.equal((await put({ teamIds: [t1] }, tok(P().projectB))).status, 400);
  assert.equal((await put({ teamIds: [String(state.a.other2025.id)] }, tok(P().projectB))).status, 400);
  const snap = await snapshot();
  assert.deepEqual(snap.selection, []);
  assert.equal(snap.revision, '0');
  assert.equal(snap.notifications.length, 0);
  assert.deepEqual((await snapshot(SCHOOL_B)).selection, []);
});

// â”€â”€ replacement, revision and notifications â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: first selection (numeric and string ids, expectedRevision 0) sets revision 1 and notifies each student once', { skip }, async () => {
  const { t1, t2 } = state.a;
  const response = await put({ teamIds: [Number(t2.id), String(t1.id)], expectedRevision: 0 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.success, true);
  assert.equal(response.body.revision, '1');
  assert.deepEqual(response.body.selectedTeamIds, numericSort(ids([t1, t2])));
  assert.equal(response.body.notifiedCount, STUDENTS_PER_GROUP);

  const snap = await snapshot();
  assert.deepEqual(snap.selection, numericSort(ids([t1, t2])));
  assert.equal(snap.revision, '1');
  assert.equal(snap.setRow.updatedBy, P().projectA.professor_id);
  state.afterFirst = snap;

  const { rows: notes } = await pool.query(
    `SELECT recipient_student_entry_number AS entry, event_key, sender_professor_id FROM public.notifications
      WHERE notification_type = $1`, [NOTIFICATION_TYPE]);
  const expectedEntries = data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort();
  assert.deepEqual(notes.map(n => n.entry).sort(), expectedEntries, 'exactly the school A session 2026 students, once each');
  assert.equal(new Set(notes.map(n => n.event_key)).size, 1);
  assert.ok(notes.every(n => n.sender_professor_id === P().projectA.professor_id));
  // No notification for students of another school or session.
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.notifications n JOIN public.student_login s
       ON s.entry_number = n.recipient_student_entry_number
      WHERE n.notification_type = $1 AND NOT (s.school = $2 AND s.year = 2026)`, [NOTIFICATION_TYPE, SCHOOL_A]), 0);

  const read = await get();
  assert.equal(read.body.revision, '1');
  assert.deepEqual(read.body.selectedTeamIds, numericSort(ids([t1, t2])));
});

test('REAL: an unchanged set (any order, with or without expectedRevision) keeps the revision and sends no notification', { skip }, async () => {
  const { t1, t2 } = state.a;
  const before = await snapshot();
  for (const body of [
    { teamIds: [String(t1.id), String(t2.id)] },
    { teamIds: [String(t2.id), String(t1.id)], expectedRevision: '1' },
    { teamIds: [Number(t1.id), Number(t2.id)], expectedRevision: 1 },
  ]) {
    const response = await put(body);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.revision, '1');
    assert.equal(response.body.notifiedCount, 0);
  }
  assert.deepEqual(await snapshot(), before, 'selection, revision row (including updated_at) and notifications unchanged');
});

test('REAL: a changed set removes old selections, bumps the revision and notifies each student once; absent expectedRevision still works', { skip }, async () => {
  const { t1, t3, t6 } = state.a;
  const response = await put({ teamIds: [String(t3.id), String(t6.id)] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.revision, '2');
  assert.equal(response.body.notifiedCount, STUDENTS_PER_GROUP);
  const snap = await snapshot();
  assert.deepEqual(snap.selection, numericSort(ids([t3, t6])), 'old selections removed');
  assert.ok(!snap.selection.includes(String(t1.id)));
  assert.equal(snap.notifications.length, 2 * STUDENTS_PER_GROUP);
  assert.equal(await count(
    `SELECT count(DISTINCT event_key)::int AS n FROM public.notifications WHERE notification_type = $1`, [NOTIFICATION_TYPE]), 2);
  assert.equal(await count(
    `SELECT max(c)::int AS n FROM (SELECT count(*) AS c FROM public.notifications WHERE notification_type = $1
       GROUP BY recipient_student_entry_number, event_key) x`, [NOTIFICATION_TYPE]), 1, 'no student has two notifications for one event');
  state.afterSecond = snap;

  // Replacing back to an earlier set is a change: new revision, new event key, new notifications.
  const back = await put({ teamIds: [String(state.a.t1.id), String(state.a.t2.id)], expectedRevision: '2' });
  assert.equal(back.status, 200);
  assert.equal(back.body.revision, '3');
  assert.equal(await notificationCount(), 3 * STUDENTS_PER_GROUP);
});

test('REAL: an empty set clears the selection and notifies once; a repeated empty set is unchanged', { skip }, async () => {
  const cleared = await put({ teamIds: [], expectedRevision: '3' });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.body));
  assert.equal(cleared.body.revision, '4');
  assert.deepEqual(cleared.body.selectedTeamIds, []);
  assert.equal(cleared.body.notifiedCount, STUDENTS_PER_GROUP);
  assert.deepEqual((await snapshot()).selection, []);
  const again = await put({ teamIds: [] });
  assert.equal(again.status, 200);
  assert.equal(again.body.revision, '4');
  assert.equal(again.body.notifiedCount, 0);
  assert.equal(await notificationCount(), 4 * STUDENTS_PER_GROUP);
});

// â”€â”€ stale expectedRevision â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: a stale expectedRevision returns 409 with the current revision, no writes and no notifications', { skip }, async () => {
  const before = await snapshot();
  assert.equal(before.revision, '4');
  for (const expectedRevision of ['0', 0, '3', 3, '5', '999999999999999999']) {
    const response = await put({ teamIds: [String(state.a.t7.id)], expectedRevision });
    assert.equal(response.status, 409, `expected ${expectedRevision}: ${JSON.stringify(response.body)}`);
    assert.equal(response.body.revision, '4');
    assert.equal(typeof response.body.error, 'string');
    assert.ok(!/relation|column|pg_|SQLSTATE/i.test(response.body.error));
  }
  // A stale revision also wins over an unchanged set.
  const unchangedStale = await put({ teamIds: [], expectedRevision: '2' });
  assert.equal(unchangedStale.status, 409);
  assert.deepEqual(await snapshot(), before, 'rows, updated_at and notifications unchanged');
  // The current revision is accepted.
  const ok = await put({ teamIds: [String(state.a.t7.id)], expectedRevision: '4' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.revision, '5');
  assert.equal(await notificationCount(), 5 * STUDENTS_PER_GROUP);
});

// â”€â”€ rollback â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: a failing notification insert rolls everything back: selection, revision and notifications unchanged; retry succeeds', { skip }, async () => {
  const create = `
    CREATE OR REPLACE FUNCTION public.e2e_fail_best_project_notification() RETURNS trigger LANGUAGE plpgsql AS
      $fn$ BEGIN RAISE EXCEPTION 'e2e injected failure'; END $fn$;
    CREATE TRIGGER e2e_fail_best_project_notification BEFORE INSERT ON public.notifications
      FOR EACH ROW WHEN (NEW.notification_type = '${NOTIFICATION_TYPE}')
      EXECUTE FUNCTION public.e2e_fail_best_project_notification();`;
  const drop = `
    DROP TRIGGER IF EXISTS e2e_fail_best_project_notification ON public.notifications;
    DROP FUNCTION IF EXISTS public.e2e_fail_best_project_notification();`;
  const before = await snapshot();
  const next = [String(state.a.t2.id), String(state.a.t3.id)];
  try {
    await pool.query(create);
    for (const expectedRevision of [undefined, '5']) {
      const response = await put({ teamIds: next, ...(expectedRevision === undefined ? {} : { expectedRevision }) });
      assert.equal(response.status, 500, JSON.stringify(response.body));
      assert.equal(response.body.error, 'Best Project request failed.');
      assert.ok(!/e2e injected|trigger/i.test(JSON.stringify(response.body)), 'no database detail leaks');
      assert.deepEqual(await snapshot(), before, 'selection, revision row and notifications unchanged');
    }
    // The first selection of a school and session with no set row also leaves no row.
    const failedB = await put({ teamIds: [String(state.b.t1.id)] }, tok(P().projectB));
    assert.equal(failedB.status, 500);
    assert.equal(await count(
      `SELECT count(*)::int AS n FROM public.project_best_project_sets WHERE school = $1`, [SCHOOL_B]), 0);
    assert.deepEqual((await snapshot(SCHOOL_B)).selection, []);
  } finally {
    await pool.query(drop);
  }
  assert.equal(await count(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'e2e_fail_best_project_notification'`), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'e2e_fail_best_project_notification'`), 0);
  assert.equal(await notificationCount(), 5 * STUDENTS_PER_GROUP);

  const retry = await put({ teamIds: next, expectedRevision: '5' });
  assert.equal(retry.status, 200, 'the pool is healthy and the same request now succeeds');
  assert.equal(retry.body.revision, '6');
  assert.equal(retry.body.notifiedCount, STUDENTS_PER_GROUP);
  assert.equal(await notificationCount(), 6 * STUDENTS_PER_GROUP);
});

// â”€â”€ student visibility â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: students see only the selections of their own school and session', { skip }, async () => {
  // Setup only: a selection for school A session 2025, one for school B session 2026.
  await pool.query(
    `INSERT INTO public.project_best_project_sets (school, academic_session, revision, updated_by)
     VALUES ($1, 2025, 1, $2)`, [SCHOOL_A, P().projectA.professor_id]);
  await pool.query(
    `INSERT INTO public.project_best_project_selections (school, academic_session, team_id) VALUES ($1, 2025, $2)`,
    [SCHOOL_A, state.a.other2025.id]);
  await put({ teamIds: [String(state.b.t1.id)] }, tok(P().projectB));
  try {
    const own = await app.request('GET', STUDENT_URL, { token: signStudentToken(data.students[SCHOOL_A][YEAR_2][0]) });
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(numericSort(own.body.data.map(r => r.team_id)), numericSort(ids([state.a.t2, state.a.t3])));
    assert.ok(own.body.data.every(r => r.academic_session === 2026 || String(r.academic_session) === '2026'));
    const t2 = own.body.data.find(r => r.team_id === String(state.a.t2.id));
    assert.deepEqual(t2.members.map(m => m.entry_number), state.a.t2.members.map(m => m.entry_number));

    // Same school, other session: only the 2025 selection.
    const older = await app.request('GET', STUDENT_URL, { token: signStudentToken(data.students[SCHOOL_A][YEAR_1][0]) });
    assert.equal(older.status, 200);
    assert.deepEqual(older.body.data.map(r => r.team_id), [String(state.a.other2025.id)]);

    // Other school: only its own selection; none of school A.
    const otherSchool = await app.request('GET', STUDENT_URL, { token: signStudentToken(data.students[SCHOOL_B][YEAR_2][0]) });
    assert.equal(otherSchool.status, 200);
    assert.deepEqual(otherSchool.body.data.map(r => r.team_id), [String(state.b.t1.id)]);

    // Other school, session without a selection: empty.
    const none = await app.request('GET', STUDENT_URL, { token: signStudentToken(data.students[SCHOOL_B][YEAR_1][0]) });
    assert.equal(none.status, 200);
    assert.deepEqual(none.body.data, []);

    // Professors and anonymous callers cannot use the student route.
    assert.equal((await app.request('GET', STUDENT_URL, { token: tok(P().projectA) })).status, 403);
    assert.equal((await app.request('GET', STUDENT_URL)).status, 401);
  } finally {
    await pool.query(`DELETE FROM public.project_best_project_selections WHERE school = $1 AND academic_session = 2025`, [SCHOOL_A]);
    await pool.query(`DELETE FROM public.project_best_project_sets WHERE school = $1 AND academic_session = 2025`, [SCHOOL_A]);
    await put({ teamIds: [] }, tok(P().projectB));
  }
  assert.deepEqual((await snapshot(SCHOOL_B)).selection, []);
  assert.deepEqual((await snapshot()).selection, numericSort(ids([state.a.t2, state.a.t3])), 'school A selection unaffected by school B changes');
});

// â”€â”€ concurrency â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL: concurrent replacements with the same expectedRevision: exactly one succeeds, the rest get 409, no 500', { skip }, async () => {
  const { t1, t2, t3, t6, t7 } = state.a;
  const revision = await currentRevision();
  const before = await snapshot();
  const sets = [[t1], [t2], [t3], [t6], [t7], [t1, t2, t3]];
  const results = await Promise.all(sets.map(set =>
    put({ teamIds: ids(set), expectedRevision: revision })));
  const statuses = results.map(r => r.status);
  assert.equal(statuses.filter(s => s === 200).length, 1, JSON.stringify(results.map(r => [r.status, r.body?.error])));
  assert.equal(statuses.filter(s => s === 409).length, sets.length - 1, JSON.stringify(statuses));
  assert.ok(!statuses.some(s => s >= 500), 'no 40001 / 500 under concurrency');
  const winnerIndex = statuses.indexOf(200);
  const nextRevision = String(BigInt(revision) + 1n);
  assert.equal(results[winnerIndex].body.revision, nextRevision);
  for (const [index, result] of results.entries()) {
    if (index !== winnerIndex) assert.equal(result.body.revision, nextRevision, '409 reports the winner revision');
  }
  const snap = await snapshot();
  assert.deepEqual(snap.selection, numericSort(ids(sets[winnerIndex])), 'the winning set is the stored set');
  assert.equal(snap.revision, nextRevision);
  assert.equal(snap.notifications.length, before.notifications.length + STUDENTS_PER_GROUP, 'one notification per student');
});

test('REAL: concurrent replacements without expectedRevision serialize: every request succeeds and revision and notifications add up', { skip }, async () => {
  const { t1, t2, t3, t6, t7 } = state.a;
  // Start from a set different from every requested set, so each request is a change.
  const prepared = await put({ teamIds: [String(t7.id), String(t6.id), String(t3.id), String(t2.id)] });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const before = await snapshot();
  const sets = [[t1], [t2], [t3], [t6], [t1, t2], [t1, t3]];
  const results = await Promise.all(sets.map(set => put({ teamIds: ids(set) })));
  assert.deepEqual(results.map(r => r.status), sets.map(() => 200), JSON.stringify(results.map(r => [r.status, r.body?.error])));
  const revisions = results.map(r => BigInt(r.body.revision)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const base = BigInt(before.revision);
  assert.deepEqual(revisions, sets.map((_, i) => base + BigInt(i + 1)), 'revisions are consecutive, none repeated or skipped');
  assert.ok(results.every(r => r.body.notifiedCount === STUDENTS_PER_GROUP));
  const snap = await snapshot();
  assert.equal(snap.revision, String(base + BigInt(sets.length)));
  assert.equal(snap.notifications.length, before.notifications.length + sets.length * STUDENTS_PER_GROUP);
  assert.equal(new Set(snap.notifications).size, snap.notifications.length);
  const lastWriter = results.find(r => BigInt(r.body.revision) === base + BigInt(sets.length));
  assert.deepEqual(snap.selection, lastWriter.body.selectedTeamIds, 'stored set belongs to the last serialized request');
  assert.ok(sets.some(set => JSON.stringify(numericSort(ids(set))) === JSON.stringify(snap.selection)));
  assert.equal(await count(
    `SELECT max(c)::int AS n FROM (SELECT count(*) AS c FROM public.notifications WHERE notification_type = $1
       GROUP BY recipient_student_entry_number, event_key) x`, [NOTIFICATION_TYPE]), 1);
});

test('REAL: concurrent identical replacements without expectedRevision change the set once and notify once', { skip }, async () => {
  const { t1, t6, t7 } = state.a;
  const prepared = await put({ teamIds: [String(t7.id)] });
  assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
  const before = await snapshot();
  const target = [String(t1.id), String(t6.id)];
  const results = await Promise.all(Array.from({ length: 6 }, () => put({ teamIds: target })));
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200], JSON.stringify(results.map(r => r.body?.error)));
  const nextRevision = String(BigInt(before.revision) + 1n);
  assert.ok(results.every(r => r.body.revision === nextRevision));
  assert.equal(results.filter(r => r.body.notifiedCount === STUDENTS_PER_GROUP).length, 1, 'one request changed the set');
  assert.equal(results.filter(r => r.body.notifiedCount === 0).length, 5);
  const snap = await snapshot();
  assert.equal(snap.revision, nextRevision);
  assert.deepEqual(snap.selection, numericSort(target));
  assert.equal(snap.notifications.length, before.notifications.length + STUDENTS_PER_GROUP);
});

test('REAL: concurrent replacements for different schools do not interfere', { skip }, async () => {
  const beforeA = await snapshot();
  const beforeB = await snapshot(SCHOOL_B);
  const results = await Promise.all([
    put({ teamIds: [String(state.a.t3.id)] }),
    put({ teamIds: [String(state.b.t1.id), String(state.b.t2.id)] }, tok(P().projectB)),
    put({ teamIds: [String(state.a.t2.id)] }),
    put({ teamIds: [String(state.b.t2.id)] }, tok(P().projectB)),
  ]);
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200], JSON.stringify(results.map(r => r.body?.error)));
  const afterA = await snapshot();
  const afterB = await snapshot(SCHOOL_B);
  assert.equal(afterA.revision, String(BigInt(beforeA.revision) + 2n));
  assert.equal(afterB.revision, String(BigInt(beforeB.revision) + 2n));
  assert.ok(afterA.selection.length === 1 && afterB.selection.length >= 1);
  assert.ok(afterA.selection.every(id => ids(state.allocatedA).includes(id)));
  assert.ok(afterB.selection.every(id => ids([state.b.t1, state.b.t2]).includes(id)));
});
