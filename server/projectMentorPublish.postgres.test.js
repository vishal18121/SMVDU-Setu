/**
 * Task 9.3 (spec form1-redesign-and-pending-schema-fixes): publish notifications and the
 * on-request run CSV.
 *
 * Unit (always runs):
 *  - buildRunCsv guards cells that start with =, +, - or @ and escapes quotes.
 *
 * Integration (disposable database `smvdu_setu_e2e_test` ONLY, never dev):
 *  - Form-I submit, save preferences, reload, execute, publish.
 *  - One notification per student; a second publish answers 409 (no EXECUTED run) and creates
 *    nothing; resetting the run to EXECUTED and publishing again is absorbed by the unique key.
 *  - GET /student/project-mentor/run/:runId/csv: 200 for a student of the run, 403 for another
 *    school or another session year, 404 for an unpublished or unknown run.
 *  - Student on two teams in one run: observed behavior is documented in the last test.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/projectMentorPublish.postgres.test.js
 *
 * Tests share state and run in file order.
 *
 * **Validates: Requirements 2.13, 2.14, 3.5, 3.12**
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { buildRunCsv } from './projectMentorAllocation.js';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const DOMAIN = 'Alpha';
const HEADER = '"Group ID","Project Title","Project Domain","Mentor Assigned","Faculty ID","Team Members"';

// ── Unit ─────────────────────────────────────────────────────────────────────

test('UNIT buildRunCsv: cells starting with = + - @ get a leading apostrophe; quotes are doubled', () => {
  const record = (overrides = {}) => ({
    group_id: 'PRJ-1', project_title: 'Plain', domain: 'D', assigned_professor_name: 'M',
    assigned_professor_id: 'P1', team_members: [{ name: 'Ann', entryNumber: '26SA001' }], ...overrides,
  });
  const csv = buildRunCsv([
    record({ project_title: '=SUM(1+1)' }),
    record({ project_title: '+cmd|calc' }),
    record({ project_title: '-2+3' }),
    record({ project_title: '@SUM(A1)' }),
    record({ project_title: 'say "hi"', domain: 'a=b' }),
    record({ team_members: [{ name: '=evil', entryNumber: '26SA002' }, { name: 'Bob', entryNumber: '26SA003' }] }),
  ]);
  const lines = csv.split('\r\n');
  assert.equal(lines[0], HEADER);
  assert.equal(lines.at(-1), '', 'ends with CRLF');
  assert.equal(lines[1], `"PRJ-1","'=SUM(1+1)","D","M","P1","Ann (26SA001)"`);
  assert.equal(lines[2], `"PRJ-1","'+cmd|calc","D","M","P1","Ann (26SA001)"`);
  assert.equal(lines[3], `"PRJ-1","'-2+3","D","M","P1","Ann (26SA001)"`);
  assert.equal(lines[4], `"PRJ-1","'@SUM(A1)","D","M","P1","Ann (26SA001)"`);
  assert.equal(lines[5], `"PRJ-1","say ""hi""","a=b","M","P1","Ann (26SA001)"`, 'only a leading character triggers the guard');
  assert.equal(lines[6], `"PRJ-1","Plain","D","M","P1","'=evil (26SA002); Bob (26SA003)"`);
  assert.equal(buildRunCsv([]), `${HEADER}\r\n`);
});

// ── Integration ──────────────────────────────────────────────────────────────

let pool;
let app;
let data;
let faculty10;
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
  data = await seedBaseData(pool, { studentsPerGroup: 12 });

  // 10 School A faculty in professor_login (Form-I) and mentor_table (allocation).
  faculty10 = [];
  for (let n = 1; n <= 10; n += 1) {
    const { rows: [row] } = await pool.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
      [`SYNF${n}`, `Synthetic Faculty ${n}`, SCHOOL_A, `synf${n}@example.invalid`]);
    faculty10.push({ id: row.professor_id, name: `Synthetic Faculty ${n}` });
    await pool.query(
      `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains) VALUES ($1, $2, $3, $4)`,
      [row.professor_id, `Synthetic Faculty ${n}`, SCHOOL_A, DOMAIN]);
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

const P = () => data.professors;
const studentsA = () => data.students[SCHOOL_A][YEAR_2];
const stud = student => signStudentToken(student);
const coordA = () => signProfessorToken(P().projectA);
const prefs = order => order.map((faculty, index) => ({ professorId: faculty.id, rank: index + 1 }));
const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;
const publishNotifications = (entries, runId) => pool.query(
  `SELECT recipient_student_entry_number AS entry, message, event_key
     FROM public.notifications
    WHERE notification_type = 'MENTOR_ALLOCATION_PUBLISHED'
      AND recipient_student_entry_number = ANY($1::text[])
      ${runId ? 'AND event_key LIKE $2' : ''}
    ORDER BY 1`,
  runId ? [entries, `MENTOR_PUBLISH:${runId}:%`] : [entries]);

const form1Body = (windowId, leader, members, title) => ({
  windowId: String(windowId),
  entryNumber: leader.entry_number,
  name: leader.name,
  projectTitle: title,
  description: 'Synthetic description',
  projectArea: DOMAIN,
  domain: DOMAIN,
  teamName: `Team ${title}`,
  member1Name: members[0]?.name ?? '',
  member1Entry: members[0]?.entry_number ?? '',
  member2Name: members[1]?.name ?? '',
  member2Entry: members[1]?.entry_number ?? '',
  facultyPreferences: prefs(faculty10),
});

test('REAL: Form-I submit, save preferences, reload, execute, publish creates one notification per student', { skip }, async () => {
  const [a0, a1, a2, a3, a4, a5] = studentsA();
  const windowId = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'PROJECT');

  const teams = [
    [a0, [a1], 'One'],
    [a2, [], 'Two'],
    [a3, [a4, a5], 'Three'],
  ];
  for (const [leader, members, title] of teams) {
    const response = await app.request('POST', '/student/project-mentor/form1', {
      token: stud(leader), body: form1Body(windowId, leader, members, title),
    });
    assert.equal(response.status, 201, JSON.stringify(response.body));
  }

  // Save a new order (reverse) and reload it.
  const reversed = [...faculty10].reverse();
  const saved = await app.request('PUT', '/student/project-mentor/form1/preferences', {
    token: stud(a0), body: { facultyPreferences: prefs(reversed) },
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const reloaded = await app.request('GET', `/student/project-mentor/form1?sessionYear=${YEAR_2}`, { token: stud(a0) });
  assert.equal(reloaded.status, 200, JSON.stringify(reloaded.body));
  assert.deepEqual(
    reloaded.body.data.faculty_preferences.map(p => [p.rank, p.professorId]),
    reversed.map((f, i) => [i + 1, f.id]));

  const executed = await app.request('POST', `/project-mentor/${YEAR_2}/execute`, { token: coordA(), body: {} });
  assert.equal(executed.status, 201, JSON.stringify(executed.body));
  assert.deepEqual(executed.body.counts, { allocated: 3, waitlisted: 0 });
  state.runId = String(executed.body.run.id);

  const entries = [a0, a1, a2, a3, a4, a5].map(s => s.entry_number);
  assert.equal((await publishNotifications(entries)).rowCount, 0, 'no notification before publish');

  const published = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token: coordA(), body: {} });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.run.status, 'PUBLISHED');

  const { rows } = await publishNotifications(entries, state.runId);
  assert.deepEqual(rows.map(r => r.entry), [...entries].sort(), 'exactly one notification per student');
  for (const row of rows) {
    assert.equal(row.event_key, `MENTOR_PUBLISH:${state.runId}:${row.entry}`);
    assert.ok(row.message.includes(`/student/project-mentor/run/${state.runId}/csv`), row.message);
  }
  state.entries = entries;
  state.students = { a0, a1, a2, a3, a4, a5 };
});

test('REAL: a second publish creates no duplicates (409), and a re-publish of a reset run is absorbed by the unique key', { skip }, async () => {
  const total = () => count(
    `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'MENTOR_ALLOCATION_PUBLISHED'`);
  const before = await total();
  assert.equal(before, 6);

  // Observed: a second publish finds no EXECUTED run and answers 409 without writing anything.
  const second = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token: coordA(), body: {} });
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(await total(), before);

  // Force the insert to run again for the same run id: ON CONFLICT DO NOTHING keeps one row each.
  await pool.query(`UPDATE public.project_mentor_allocation_runs SET status = 'EXECUTED' WHERE id = $1`, [state.runId]);
  const third = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token: coordA(), body: {} });
  assert.equal(third.status, 200, JSON.stringify(third.body));
  assert.equal(await total(), before);
});

test('REAL: run CSV is returned to a student of the run and refused to other schools and sessions', { skip }, async () => {
  const { a0, a2, a4 } = state.students;
  const url = `/student/project-mentor/run/${state.runId}/csv`;

  for (const student of [a0, a2, a4]) {
    const ok = await app.request('GET', url, { token: stud(student) });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.match(ok.headers.get('content-type'), /^text\/csv; charset=utf-8/);
    assert.equal(ok.headers.get('cache-control'), 'private, no-store');
    assert.equal(ok.headers.get('content-disposition'),
      `attachment; filename="project_mentor_allocations_${YEAR_2}.csv"`);
    const lines = ok.body.split('\r\n');
    assert.equal(lines[0], HEADER);
    assert.equal(lines.length, 5, 'header, three teams, trailing CRLF');
    assert.ok(ok.body.includes(`${a0.name} (${a0.entry_number})`));
    assert.ok(ok.body.includes('Synthetic Faculty 10'), 'reversed preference #1 is the assigned mentor');
  }

  const otherSchool = data.students[SCHOOL_B][YEAR_2][0];
  const otherSession = data.students[SCHOOL_A][YEAR_1][0];
  const otherBoth = data.students[SCHOOL_B][YEAR_1][0];
  for (const student of [otherSchool, otherSession, otherBoth]) {
    const denied = await app.request('GET', url, { token: stud(student) });
    assert.equal(denied.status, 403, `${student.entry_number}: ${JSON.stringify(denied.body)}`);
    assert.doesNotMatch(String(denied.body?.error ?? ''), /Synthetic Faculty/);
  }
  assert.equal((await app.request('GET', url)).status, 401);
  assert.equal((await app.request('GET', url, { token: coordA() })).status, 403, 'professors are not students');
});

test('REAL: run CSV answers 404 for an unpublished, unknown or malformed run id', { skip }, async () => {
  const [b0, b1] = data.students[SCHOOL_B][YEAR_2];
  const team = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: [b0, b1] });
  const draftRunId = await seedAllocation(pool, {
    school: SCHOOL_B, session: YEAR_2, executedBy: P().projectB.professor_id,
    assignments: [{ teamId: team.id, professorId: P().mentorB.professor_id }], published: false,
  });
  for (const id of [draftRunId, '999999999', 'abc', '1;DROP']) {
    const response = await app.request('GET', `/student/project-mentor/run/${id}/csv`, { token: stud(b0) });
    assert.equal(response.status, 404, `${id}: ${JSON.stringify(response.body)}`);
  }
});

test('DOCUMENTED: a student on two teams in one run gets one notification', { skip }, async () => {
  // Observed: team_members has UNIQUE (academic_session, entry_number), so the normal routes
  // cannot put one student on two teams of the same session (23505). The publish insert still
  // uses DISTINCT ON (entry_number), so even rows that bypass the guard yield one notification.
  const session = YEAR_1;
  const [b0, b1, b2] = data.students[SCHOOL_B][YEAR_1];
  const windowId = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: session, type: 'Project', formType: 'FORM1',
  });
  const mentorId = P().mentorB.professor_id;
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains) VALUES ($1, $2, $3, $4)`,
    [mentorId, P().mentorB.name_of_professor, SCHOOL_B, DOMAIN]);

  const teamOne = await seedTeam(pool, { school: SCHOOL_B, session, members: [b0, b1] });
  const teamTwo = await seedTeam(pool, { school: SCHOOL_B, session, members: [b2] });
  await assert.rejects(
    pool.query(
      `INSERT INTO public.project_mentor_team_members (team_id, academic_session, entry_number, student_name, member_order)
       VALUES ($1, $2, $3, $4, 2)`, [teamTwo.id, session, b0.entry_number, b0.name]),
    error => error.code === '23505',
    'same-session duplicate membership is refused by the database');

  // Bypass: record the second membership under another session value.
  await pool.query(
    `INSERT INTO public.project_mentor_team_members (team_id, academic_session, entry_number, student_name, member_order)
     VALUES ($1, $2, $3, $4, 2)`, [teamTwo.id, session - 1, b0.entry_number, b0.name]);
  for (const team of [teamOne, teamTwo]) {
    await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
    await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
      [team.id, JSON.stringify([{ professorId: mentorId, rank: 1 }])]);
  }
  const token = signProfessorToken(P().projectB);
  const executed = await app.request('POST', `/project-mentor/${session}/execute`, { token, body: {} });
  assert.equal(executed.status, 201, JSON.stringify(executed.body));
  const published = await app.request('POST', `/project-mentor/${session}/publish`, { token, body: {} });
  assert.equal(published.status, 200, JSON.stringify(published.body));

  const { rows } = await publishNotifications([b0.entry_number, b1.entry_number, b2.entry_number], executed.body.run.id);
  assert.deepEqual(rows.map(r => r.entry), [b0.entry_number, b1.entry_number, b2.entry_number].sort());
});

void YEAR_2;
