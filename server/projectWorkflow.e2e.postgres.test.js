/**
 * REAL acceptance suite: Project workflow (task 8.2).
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`
 * (Migrations A to D applied). All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/projectWorkflow.e2e.postgres.test.js
 *
 * Tests share state and run in file order.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { projectAttendanceHeaders, projectMarksheetHeaders } from './coordinatorCsv.js';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedPublication, seedWindow, signProfessorToken,
  signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const DOMAIN = 'Synthetic Domain';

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
  data = await seedBaseData(pool);
  // Faculty catalogue read by the Form-I route (domain and preference validation).
  for (const [professor, school] of [[data.professors.mentorA, SCHOOL_A], [data.professors.mentorB, SCHOOL_B]]) {
    await pool.query(
      `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
       VALUES ($1, $2, $3, $4)`,
      [professor.professor_id, professor.name_of_professor, school, DOMAIN]);
  }
});

after(async () => {
  if (skip) return;
  try {
    // Safety net: the atomicity test drops these itself.
    await pool?.query('DROP TRIGGER IF EXISTS e2e_fail_notification_insert ON public.notifications');
    await pool?.query('DROP FUNCTION IF EXISTS public.e2e_fail_notification_insert()');
    await app?.close();
    await pool?.end();
  } finally {
    await resetData();
  }
});

// ── Helpers ─────────────────────────────────────────────────────────────────

const count = async (sql, params = []) => {
  const { rows: [row] } = await pool.query(`SELECT count(*)::int AS n FROM (${sql}) q`, params);
  return row.n;
};
const coordinatorToken = () => signProfessorToken(data.professors.projectA);
const eventKey = id => `PROJECT_FORM_PUBLISHED:${id}`;
const schoolAYear2Students = () => data.students[SCHOOL_A][YEAR_2];
const studentToken = student => signStudentToken(student);

async function createWindow(formType, { year = YEAR_2, token = coordinatorToken(), expectStatus = 201 } = {}) {
  const created = await app.request('POST', '/project-form1/window', {
    token,
    body: { sessionYear: String(year), formType, startDate: '2000-01-01', endDate: '2099-12-31' },
  });
  assert.equal(created.status, expectStatus, JSON.stringify(created.body));
  return created.body.windowId;
}

const publish = (id, token = coordinatorToken()) =>
  app.request('POST', `/project-form/windows/${id}/publish`, { token });

async function listWindows(token = coordinatorToken()) {
  const response = await app.request('GET', '/project-form/windows', { token });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}
const findWindow = (list, id) =>
  [...list.form1, ...list.form2].find(form => Number(form.id) === Number(id));

async function visibleWindowIds(student) {
  const response = await app.request('GET', '/submission-window/active?type=Project', {
    token: studentToken(student),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.map(row => Number(row.id));
}

async function notificationRecipients(windowId) {
  const { rows } = await pool.query(
    `SELECT n.recipient_student_entry_number AS entry, s.school, s.year
       FROM public.notifications n
       JOIN public.student_login s ON s.entry_number = n.recipient_student_entry_number
      WHERE n.event_key = $1`, [eventKey(windowId)]);
  return rows;
}

const entries = students => students.map(s => s.entry_number).sort();

async function createTeam(student, members, session = YEAR_2) {
  return app.request('POST', '/student/project-mentor/teams', {
    token: studentToken(student),
    body: { academicSession: session, members: members.map(m => m.entry_number) },
  });
}

const form1Body = (windowId, title = 'Synthetic project') => ({
  windowId: String(windowId),
  projectTitle: title,
  description: 'Synthetic description',
  domain: DOMAIN,
  facultyPreferences: [data.professors.mentorA.professor_id],
});

const submitForm1 = (student, teamId, windowId, title) =>
  app.request('POST', `/student/project-mentor/teams/${teamId}/submission`, {
    token: studentToken(student), body: form1Body(windowId, title),
  });

const submitForm2 = (student, windowId, title = 'Synthetic final project') =>
  app.request('POST', '/student/project-mentor/form2', {
    token: studentToken(student),
    body: { windowId: String(windowId), projectTitle: title, description: 'Synthetic final description', domain: DOMAIN },
  });

function csvLines(body) {
  return String(body).split('\r\n');
}

// ── Window creation and listing ─────────────────────────────────────────────

test('REAL: Form-I and Form-II windows are created and listed after a fresh request, unpublished', { skip }, async () => {
  state.form1 = await createWindow('FORM1');
  state.form2 = await createWindow('FORM2');
  // A session the coordinator is not assigned to (seeded directly; the route would refuse it).
  state.otherYearForm1 = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_1, type: 'Project', formType: 'FORM1',
  });
  assert.ok(Number.isInteger(state.form1) && Number.isInteger(state.form2));

  const list = await listWindows();
  const form1 = findWindow(list, state.form1);
  const form2 = findWindow(list, state.form2);
  assert.ok(form1 && form2, 'both windows are listed');
  assert.equal(form1.formType, 'FORM1');
  assert.equal(form2.formType, 'FORM2');
  assert.equal(Number(form1.year), YEAR_2);
  assert.equal(form1.published, false);
  assert.equal(form2.published, false);
  assert.ok(list.form1.some(f => f.id === state.form1));
  assert.ok(list.form2.some(f => f.id === state.form2));
  assert.equal(findWindow(list, state.otherYearForm1), undefined, 'a session outside the assignment is not listed');

  // Creation neither publishes nor notifies, and students cannot see the windows.
  assert.equal(await count('SELECT 1 FROM public.project_form_publication'), 0);
  assert.equal(await count('SELECT 1 FROM public.notifications'), 0);
  for (const student of schoolAYear2Students()) {
    const visible = await visibleWindowIds(student);
    assert.equal(visible.includes(state.form1), false);
    assert.equal(visible.includes(state.form2), false);
  }
});

test('REAL: a coordinator of another school does not see these windows, and cannot create for another session', { skip }, async () => {
  const list = await listWindows(signProfessorToken(data.professors.projectB));
  assert.equal(findWindow(list, state.form1), undefined);
  assert.equal(findWindow(list, state.form2), undefined);

  // Coordinator A is assigned to session 2026 only.
  await createWindow('FORM1', { year: YEAR_1, expectStatus: 403 });
  assert.equal(await count(
    `SELECT 1 FROM public.submission WHERE type = 'Project' AND year = $1 AND professor_id = $2`,
    [YEAR_1, data.professors.projectA.professor_id]), 1, 'only the seeded 2025 window exists');
});

// ── Teams ───────────────────────────────────────────────────────────────────

test('REAL: students create teams; membership conflicts and invalid members are refused', { skip }, async () => {
  const [s0, s1, s2, s3] = schoolAYear2Students();

  // The signed-in student must be a member.
  assert.equal((await createTeam(s3, [s0])).status, 400);

  const first = await createTeam(s0, [s0, s1]);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  state.team1 = first.body.data;
  assert.equal(state.team1.group_id, 'PRJ-2026-001-002');
  assert.equal(state.team1.academic_session, YEAR_2);

  // s1 already belongs to a team for this session: 409, nothing is stored.
  const conflict = await createTeam(s1, [s1, s2]);
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));

  const second = await createTeam(s2, [s2]);
  assert.equal(second.status, 201, JSON.stringify(second.body));
  state.team2 = second.body.data;
  assert.equal(state.team2.group_id, 'PRJ-2026-003');

  // A student of another school cannot be added to a school-A team.
  const [b0] = data.students[SCHOOL_B][YEAR_2];
  const foreign = await createTeam(s3, [s3, b0]);
  assert.equal(foreign.status, 400, JSON.stringify(foreign.body));

  assert.equal(await count('SELECT 1 FROM public.project_mentor_teams'), 2);
  assert.equal(await count('SELECT 1 FROM public.project_mentor_team_members'), 3);

  const mine = await app.request('GET', `/student/project-mentor/teams?sessionYear=${YEAR_2}`, { token: studentToken(s1) });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.data.length, 1);
  assert.equal(mine.body.data[0].group_id, state.team1.group_id);
  assert.deepEqual(mine.body.data[0].members.map(m => m.entryNumber), [s0.entry_number, s1.entry_number]);
});

test('REAL: Form-I is refused before the window is published', { skip }, async () => {
  const [s0] = schoolAYear2Students();
  const refused = await submitForm1(s0, state.team1.id, state.form1);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(await count('SELECT 1 FROM public.project_submission_form1'), 0);
});

// ── Publishing Form-I ───────────────────────────────────────────────────────

test('REAL: publishing Form-I only leaves Form-II unpublished, notifies school and year students once, and is repeatable', { skip }, async () => {
  const first = await publish(state.form1);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.alreadyPublished, false);
  assert.equal(first.body.notificationCount, schoolAYear2Students().length);

  const list = await listWindows();
  assert.equal(findWindow(list, state.form1).published, true);
  assert.equal(findWindow(list, state.form2).published, false);
  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [state.form1]), 1);
  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [state.form2]), 0);

  // Student visibility: Form-I visible, Form-II not, other school/session never.
  const [a0] = schoolAYear2Students();
  const visible = await visibleWindowIds(a0);
  assert.equal(visible.includes(state.form1), true);
  assert.equal(visible.includes(state.form2), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_A][YEAR_1][0])).includes(state.form1), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_B][YEAR_2][0])).includes(state.form1), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_B][YEAR_1][0])).includes(state.form1), false);

  // Recipients: every school A, session 2026 student; one each.
  const recipients = await notificationRecipients(state.form1);
  assert.equal(recipients.length, schoolAYear2Students().length);
  assert.deepEqual(recipients.map(r => r.entry).sort(), entries(schoolAYear2Students()));
  assert.ok(recipients.every(r => r.school === SCHOOL_A && r.year === YEAR_2));

  // Repeated publish: no second publication row, no second notification.
  const again = await publish(state.form1);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.alreadyPublished, true);
  assert.equal(again.body.notificationCount, 0);
  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [state.form1]), 1);
  assert.equal((await notificationRecipients(state.form1)).length, schoolAYear2Students().length);
});

test('REAL: two separate pg connections inserting the publication row concurrently yield exactly one winner', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const clientA = await connectGuarded(pool);
  const clientB = await connectGuarded(pool);
  try {
    assert.notEqual(
      (await clientA.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
      (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const attempt = async client => {
      await client.query('BEGIN');
      try {
        const result = await client.query(
          `INSERT INTO public.project_form_publication (submission_id, published_at)
           VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (submission_id) DO NOTHING`, [windowId]);
        await new Promise(resolve => setTimeout(resolve, 250)); // hold the row so the other connection must wait
        await client.query('COMMIT');
        return result.rowCount;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    };
    const results = await Promise.all([attempt(clientA), attempt(clientB)]);
    assert.deepEqual([...results].sort(), [0, 1]);
  } finally {
    clientA.release();
    clientB.release();
  }
  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [windowId]), 1);
});

test('REAL: a failing notification insert rolls back the publication (atomicity)', { skip }, async () => {
  const windowId = await createWindow('FORM1');
  state.atomicWindow = windowId;
  await pool.query(`
    CREATE OR REPLACE FUNCTION public.e2e_fail_notification_insert() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'e2e forced notification failure'; END $$`);
  await pool.query(`
    CREATE TRIGGER e2e_fail_notification_insert BEFORE INSERT ON public.notifications
    FOR EACH ROW WHEN (NEW.event_key = 'PROJECT_FORM_PUBLISHED:${Number(windowId)}')
    EXECUTE FUNCTION public.e2e_fail_notification_insert()`);
  try {
    const failed = await publish(windowId);
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.equal(await count(
      'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [windowId]), 0);
    assert.equal(await count(
      'SELECT 1 FROM public.notifications WHERE event_key = $1', [eventKey(windowId)]), 0);
    assert.equal(findWindow(await listWindows(), windowId).published, false);
    assert.equal((await visibleWindowIds(schoolAYear2Students()[0])).includes(windowId), false);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS e2e_fail_notification_insert ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.e2e_fail_notification_insert()');
  }
  assert.equal(await count(
    `SELECT 1 FROM pg_trigger WHERE tgname = 'e2e_fail_notification_insert' AND NOT tgisinternal`), 0);

  // With the trigger gone, publishing succeeds and notifies everyone once.
  const recovered = await publish(windowId);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.alreadyPublished, false);
  assert.equal((await notificationRecipients(windowId)).length, schoolAYear2Students().length);
});

// ── Form-I submissions ──────────────────────────────────────────────────────

test('REAL: a team member submits Form-I; a duplicate for the team is rejected with 409', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();

  const first = await submitForm1(s1, state.team1.id, state.form1, 'Team one project');
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.data.submission_status, 'SUBMITTED');
  assert.equal(first.body.data.groupId, state.team1.group_id);

  const second = await submitForm1(s2, state.team2.id, state.form1, 'Team two project');
  assert.equal(second.status, 201, JSON.stringify(second.body));

  // Another member of the same team cannot submit a second Form-I.
  const duplicate = await submitForm1(s0, state.team1.id, state.form1, 'Changed');
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(await count('SELECT 1 FROM public.project_submission_form1'), 2);

  const { rows } = await pool.query(
    `SELECT team_id, group_id, project_title, entry_number, member1_entry, member2_entry, session_year,
            submission_status, window_id
       FROM public.project_submission_form1 ORDER BY team_id`);
  assert.equal(rows[0].project_title, 'Team one project');
  assert.equal(Number(rows[0].team_id), Number(state.team1.id));
  assert.equal(rows[0].group_id, state.team1.group_id);
  assert.equal(rows[0].entry_number, s1.entry_number);
  assert.equal(rows[0].member1_entry, s1.entry_number);
  assert.equal(rows[0].session_year, YEAR_2);
  assert.equal(rows[0].window_id, state.form1);
  assert.equal(rows[1].project_title, 'Team two project');
  assert.ok(rows.every(r => r.submission_status === 'SUBMITTED'));
  assert.equal(await count(
    `SELECT 1 FROM public.project_mentor_teams WHERE status = 'SUBMITTED'`), 2);
});

test('REAL: non-members and students of another school cannot submit Form-I for a team', { skip }, async () => {
  const [, , , s3] = schoolAYear2Students();
  const [b0] = data.students[SCHOOL_B][YEAR_2];
  // Both are refused as non-members of team 2 (the team already has a submission, so a
  // 409 would mean the membership check was skipped).
  for (const outsider of [s3, b0]) {
    const refused = await submitForm1(outsider, state.team2.id, state.form1);
    assert.equal(refused.status, 404, JSON.stringify(refused.body));
  }
  assert.equal(await count('SELECT 1 FROM public.project_submission_form1'), 2);
});

// ── Publishing Form-II ──────────────────────────────────────────────────────

test('REAL: Form-II is refused while its window is unpublished', { skip }, async () => {
  const [s0] = schoolAYear2Students();
  const refused = await submitForm2(s0, state.form2);
  assert.equal(refused.status, 404, JSON.stringify(refused.body));
  assert.equal(await count('SELECT 1 FROM public.project_submission_form2'), 0);
});

test('REAL: concurrent HTTP publish of Form-II yields one publication, one alreadyPublished:false, one notification per team member', { skip }, async () => {
  const [s0, s1, s2, s3] = schoolAYear2Students();
  const responses = await Promise.all(Array.from({ length: 4 }, () => publish(state.form2)));
  for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
  const fresh = responses.filter(r => r.body.alreadyPublished === false);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].body.notificationCount, 3);
  assert.equal(responses.filter(r => r.body.alreadyPublished === true).length, 3);

  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [state.form2]), 1);
  // Recipients are the members of teams with a qualifying Form-I, not every student.
  const recipients = await notificationRecipients(state.form2);
  assert.deepEqual(recipients.map(r => r.entry).sort(), entries([s0, s1, s2]));
  assert.equal(new Set(recipients.map(r => r.entry)).size, recipients.length, 'one notification per student');
  assert.ok(recipients.every(r => r.school === SCHOOL_A && r.year === YEAR_2));
  assert.equal(recipients.some(r => r.entry === s3.entry_number), false, 'a student without a team is not notified');
  assert.equal(findWindow(await listWindows(), state.form2).published, true);

  // Visible to the school and session students after publication, never to others.
  assert.equal((await visibleWindowIds(s0)).includes(state.form2), true);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_A][YEAR_1][0])).includes(state.form2), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_B][YEAR_2][0])).includes(state.form2), false);
});

test('REAL: recipients exclude other schools and sessions', { skip }, async () => {
  const { rows } = await pool.query(
    `SELECT s.school, s.year, count(*)::int AS n
       FROM public.notifications n
       JOIN public.student_login s ON s.entry_number = n.recipient_student_entry_number
      WHERE n.event_key LIKE 'PROJECT_FORM_PUBLISHED:%'
      GROUP BY s.school, s.year`);
  assert.deepEqual(rows.map(r => [r.school, r.year]), [[SCHOOL_A, YEAR_2]]);
  assert.equal(rows[0].n, 2 * schoolAYear2Students().length + 3, 'two Form-I windows and three Form-II recipients');
  assert.equal(await count(
    `SELECT 1 FROM public.notifications
      WHERE event_key LIKE 'PROJECT_FORM_PUBLISHED:%' AND recipient_professor_id IS NOT NULL`), 0);
});

test('REAL: GET /student/notifications returns the publication notifications, one per window', { skip }, async () => {
  const [s0, , , s3] = schoolAYear2Students();
  const forStudent = async student => {
    const response = await app.request('GET', '/student/notifications', { token: studentToken(student) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body.data.filter(n => n.notification_type === 'FORM_PUBLISHED');
  };

  const member = await forStudent(s0);
  assert.equal(member.length, 3, 'form1, the recovered window and form2');
  assert.equal(member.filter(n => n.title === 'Project Form-I is available').length, 2);
  assert.equal(member.filter(n => n.title === 'Project Form-II is available').length, 1);
  assert.ok(member.every(n => n.related_role === 'PROJECT_COORDINATOR' && n.is_read === false));

  const withoutTeam = await forStudent(s3);
  assert.equal(withoutTeam.length, 2);
  assert.ok(withoutTeam.every(n => n.title === 'Project Form-I is available'));

  for (const other of [data.students[SCHOOL_B][YEAR_2][0], data.students[SCHOOL_A][YEAR_1][0]]) {
    assert.equal((await forStudent(other)).length, 0);
  }
});

// ── Form-II submissions ─────────────────────────────────────────────────────

test('REAL: Form-II is refused until the mentor allocation is published', { skip }, async () => {
  const [s0] = schoolAYear2Students();
  const refused = await submitForm2(s0, state.form2);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.match(refused.body.error, /allocation/i);
  assert.equal(await count('SELECT 1 FROM public.project_submission_form2'), 0);

  const status = await app.request('GET', `/student/project-mentor/form2?windowId=${state.form2}`, { token: studentToken(s0) });
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.data.canSubmit, false);
});

test('REAL: after allocation is published, non-members and other-school students are refused and a closed window is refused', { skip }, async () => {
  // Same effect as the execute and publish routes: run PUBLISHED, assignments ALLOCATED,
  // Form-I and team statuses ALLOCATED. One allocation run exists per school and session.
  state.runId = await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: data.professors.projectA.professor_id,
    assignments: [
      { teamId: state.team1.id, professorId: data.professors.mentorA.professor_id },
      { teamId: state.team2.id, professorId: data.professors.mentorA.professor_id },
    ],
  });
  await pool.query(
    `UPDATE public.project_submission_form1 SET submission_status = 'ALLOCATED' WHERE team_id = ANY($1::bigint[])`,
    [[state.team1.id, state.team2.id]]);

  const [, , , s3] = schoolAYear2Students();
  const [b0] = data.students[SCHOOL_B][YEAR_2];
  for (const outsider of [s3, b0]) {
    const refused = await submitForm2(outsider, state.form2);
    assert.equal(refused.status, 404, JSON.stringify(refused.body));
  }

  // A published Form-II window whose dates are in the past does not accept submissions.
  const closed = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  await seedPublication(pool, closed, 'PROJECT');
  const refusedClosed = await submitForm2(schoolAYear2Students()[0], closed);
  assert.equal(refusedClosed.status, 403, JSON.stringify(refusedClosed.body));
  assert.equal(await count('SELECT 1 FROM public.project_submission_form2'), 0);
});

test('REAL: a parallel duplicate Form-II pair for one team yields one 201, one 409 and one row', { skip }, async () => {
  const [s0, s1] = schoolAYear2Students();
  const results = await Promise.all([submitForm2(s0, state.form2, 'Parallel A'), submitForm2(s1, state.form2, 'Parallel B')]);
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409], JSON.stringify(results.map(r => r.body)));
  assert.equal(await count(
    'SELECT 1 FROM public.project_submission_form2 WHERE team_id = $1', [state.team1.id]), 1);
});

test('REAL: Form-II stores the team snapshot with text group_id; a sequential duplicate for the team and session is rejected with 409', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();
  const [mentor] = [data.professors.mentorA];

  const created = await submitForm2(s2, state.form2, 'Team two final');
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const duplicate = await submitForm2(s2, state.form2, 'Changed');
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(await count('SELECT 1 FROM public.project_submission_form2'), 2);

  const { rows } = await pool.query(
    `SELECT team_id, group_id, academic_session, school, year, window_id, mentor_name, project_title,
            entry_numbers, num_members
       FROM public.project_submission_form2 ORDER BY team_id`);
  const [team1Row, team2Row] = rows;
  assert.equal(Number(team1Row.team_id), Number(state.team1.id));
  assert.equal(team1Row.group_id, 'PRJ-2026-001-002', 'group_id keeps its text value');
  assert.equal(team2Row.group_id, 'PRJ-2026-003');
  for (const row of rows) {
    assert.equal(row.academic_session, String(YEAR_2));
    assert.equal(row.school, SCHOOL_A);
    assert.equal(row.year, YEAR_2);
    assert.equal(row.window_id, state.form2);
    assert.equal(row.mentor_name, mentor.name_of_professor);
  }
  assert.deepEqual(team1Row.entry_numbers.map(m => m.entryNumber), [s0.entry_number, s1.entry_number]);
  assert.equal(team1Row.num_members, 2);
  assert.ok(['Parallel A', 'Parallel B'].includes(team1Row.project_title));

  // Migration D: group_id is a text-compatible column on Form-I and Form-II.
  const { rows: types } = await pool.query(
    `SELECT table_name, data_type FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'group_id'
        AND table_name IN ('project_submission_form1', 'project_submission_form2', 'project_mentor_teams')`);
  assert.equal(types.length, 3);
  assert.ok(types.every(t => ['character varying', 'text'].includes(t.data_type)), JSON.stringify(types));
  const { rows: [form1] } = await pool.query(
    'SELECT group_id FROM public.project_submission_form1 WHERE team_id = $1', [state.team1.id]);
  assert.equal(typeof form1.group_id, 'string');
  assert.equal(form1.group_id, 'PRJ-2026-001-002');

  // The member-facing status now reports the existing submission.
  const status = await app.request('GET', `/student/project-mentor/form2?windowId=${state.form2}`, { token: studentToken(s0) });
  assert.equal(status.status, 200, JSON.stringify(status.body));
  assert.equal(status.body.data.mentor.professorId, mentor.professor_id);
  assert.equal(status.body.data.submission.group_id, 'PRJ-2026-001-002');
});

// ── Coordinator retrieval and CSV ───────────────────────────────────────────

test('REAL: coordinator retrieval and attendance and marksheet CSV list the allocated teams', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();
  const token = coordinatorToken();

  const submissions = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, { token });
  assert.equal(submissions.status, 200, JSON.stringify(submissions.body));
  assert.deepEqual(
    submissions.body.data.map(r => r.project_title).sort(), ['Team one project', 'Team two project']);
  assert.ok(submissions.body.data.every(r => Number(r.session_year) === YEAR_2 && r.submission_status === 'ALLOCATED'));
  assert.deepEqual(
    submissions.body.data.map(r => r.entry_number).sort(), [s1.entry_number, s2.entry_number].sort());

  const archive = await app.request('GET', `/project-coordinator/projects/past?year=${YEAR_2}`, { token });
  assert.equal(archive.status, 200, JSON.stringify(archive.body));
  assert.equal(archive.body.data.length, 2);
  assert.ok(archive.body.data.every(p => p.year === YEAR_2 && p.school === SCHOOL_A));
  assert.ok(archive.body.data.every(p => p.mentor === data.professors.mentorA.name_of_professor));
  const teamOne = archive.body.data.find(p => p.teamName === 'PRJ-2026-001-002');
  assert.ok(teamOne, 'team one is archived');
  assert.deepEqual([...teamOne.entryNumbers].sort(), [s0.entry_number, s1.entry_number]);

  const expected = {
    '/project-attendance': projectAttendanceHeaders,
    '/project-marksheet': projectMarksheetHeaders,
  };
  for (const [route, headers] of Object.entries(expected)) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    const lines = csvLines(response.body);
    assert.equal(lines[0], headers.join(','));
    const rows = lines.filter(line => /^\d+,/.test(line));
    assert.equal(rows.length, 2, `${route} lists both allocated teams`);
    assert.ok(rows[0].includes(`PRJ-2026-001-002,${s0.name} (${s0.entry_number}); ${s1.name} (${s1.entry_number})`), rows[0]);
    assert.ok(rows[0].includes('Team one project'));
    assert.ok(rows[1].includes(`PRJ-2026-003,${s2.name} (${s2.entry_number})`), rows[1]);
    assert.equal(response.headers.get('x-export-row-count'), '2');
  }
});

test('REAL: coordinators of another school or session are refused', { skip }, async () => {
  const ownToken = coordinatorToken(); // school A, session 2026 only
  const otherToken = signProfessorToken(data.professors.projectB); // school B, general assignment

  // Other session (same school): 403 on every retrieval and download route.
  for (const route of ['/project-form1/submissions', '/project-coordinator/projects/past',
    '/project-attendance', '/project-marksheet']) {
    assert.equal((await app.request('GET', `${route}?year=${YEAR_1}`, { token: ownToken })).status, 403, route);
  }
  // Cannot publish a window of a session it is not assigned to.
  const wrongSession = await publish(state.otherYearForm1);
  assert.equal(wrongSession.status, 403, JSON.stringify(wrongSession.body));
  assert.equal(await count(
    'SELECT 1 FROM public.project_form_publication WHERE submission_id = $1', [state.otherYearForm1]), 0);
  assert.equal(await count('SELECT 1 FROM public.notifications WHERE event_key = $1', [eventKey(state.otherYearForm1)]), 0);

  // Other school: sees none of school A's data and cannot publish its windows.
  const submissions = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, { token: otherToken });
  assert.equal(submissions.status, 200, JSON.stringify(submissions.body));
  assert.deepEqual(submissions.body.data, []);
  const archive = await app.request('GET', `/project-coordinator/projects/past?year=${YEAR_2}`, { token: otherToken });
  assert.equal(archive.status, 200);
  assert.deepEqual(archive.body.data, []);
  for (const route of ['/project-attendance', '/project-marksheet']) {
    const csv = await app.request('GET', `${route}?year=${YEAR_2}`, { token: otherToken });
    assert.equal(csv.status, 200);
    assert.equal(csvLines(csv.body).filter(line => /^\d+,/.test(line)).length, 0);
  }
  const foreign = await publish(state.form1, otherToken);
  assert.equal(foreign.status, 404, JSON.stringify(foreign.body));

  // Internship coordinators, students and unauthenticated callers are refused too.
  const internshipToken = signProfessorToken(data.professors.internshipA);
  assert.equal((await publish(state.form1, internshipToken)).status, 403);
  assert.equal((await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, { token: internshipToken })).status, 403);
  assert.equal((await publish(state.form1, studentToken(schoolAYear2Students()[0]))).status, 403);
  assert.equal((await app.request('POST', `/project-form/windows/${state.form1}/publish`)).status, 401);
});
