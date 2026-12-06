/**
 * REAL bug condition exploration suite: evaluation-allocation-management-v1, task 3.
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`.
 * All data is synthetic. Tests encode the EXPECTED behavior, so they FAIL on
 * unfixed code where a defect exists. Counterexamples are printed as `[CE] ...`.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/evaluationAllocation.exploration.postgres.test.js
 *
 * Tests share state and run in file order. Table-driven cases, no fast-check
 * (scoped to the concrete failing cases).
 *
 * Bug-condition ids: 1.1 and 1.2 project panel schema, 1.3 move route,
 * 1.4 internship eligibility (UR-1: keep the prefix rule, recorded only),
 * 1.5 best project schema, 1.6 stale revision, 1.7 mentor invariants.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedTeam, seedWindow,
  signProfessorToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const YEAR = '2026';
const DOMAIN = 'Alpha';

let pool;
let app;
let data;
const state = {};

const note = (label, detail) => console.log(`[CE] ${label}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);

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
  data = await seedBaseData(pool, { studentsPerGroup: 6 });

  const { professors } = data;
  for (const professor of [professors.projectA, professors.mentorA]) {
    await pool.query(
      `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
       VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
      [professor.professor_id, professor.name_of_professor, SCHOOL_A]);
  }
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (professor_id) DO UPDATE SET domains = EXCLUDED.domains, school_name = EXCLUDED.school_name`,
    [professors.mentorB.professor_id, professors.mentorB.name_of_professor, SCHOOL_B, DOMAIN]);

  // School A, session 2026: three teams (2 + 1 + 1 members), one closed Form-I window.
  const students = data.students[SCHOOL_A][YEAR_2];
  const windowId = await seedWindow(pool, {
    professorId: professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  state.teamsA = [];
  for (const members of [[students[0], students[1]], [students[2]], [students[3]]]) {
    const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members });
    await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
    state.teamsA.push(team);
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

const tokenOf = (professor, overrides) => signProfessorToken(professor, overrides);
const projectA = () => tokenOf(data.professors.projectA);
const internshipA = () => tokenOf(data.professors.internshipA);
const projectB = () => tokenOf(data.professors.projectB);

const snapshotRows = async (batchId) => {
  const { rows } = await pool.query(
    `SELECT assignment.panel_id::text, assignment.team_id::text, member.entry_number
       FROM public.project_panel_team_assignments assignment
       JOIN public.project_panel_team_assignment_members member
         ON member.batch_id = assignment.batch_id AND member.panel_id = assignment.panel_id
        AND member.team_id = assignment.team_id
      WHERE assignment.batch_id = $1 ORDER BY 1, 2, 3`, [batchId]);
  return rows;
};

// â”€â”€ 1.2 schema probe (read path), before any batch exists â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.2: GET /panel-allocations/project/:year is not a 503 or 500 schema failure', { skip }, async () => {
  const response = await app.request('GET', `/panel-allocations/project/${YEAR}`, { token: projectA() });
  note('1.2 GET /panel-allocations/project/2026 (no batch yet)', { status: response.status, body: response.body });
  assert.ok([200, 404].includes(response.status), `expected 404 (no finalized batch) or 200, got ${response.status}`);
});

// â”€â”€ 1.1 Project panel generation â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.1: Project panel generation succeeds with team snapshots', { skip }, async () => {
  const response = await app.request('POST', `/panel-management/project/${YEAR}/generate`, {
    token: projectA(),
    body: {
      facultyIds: [data.professors.projectA.professor_id, data.professors.mentorA.professor_id],
      facultyPerPanel: 1,
    },
  });
  note('1.1 POST /panel-management/project/2026/generate', { status: response.status, body: response.body });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  state.projectBatch = response.body.data;
  assert.equal(state.projectBatch.panels.length, 2);
  const teamCount = state.projectBatch.panels.reduce((total, panel) => total + panel.teams.length, 0);
  assert.equal(teamCount, 3);
});

// â”€â”€ 1.3 Move a complete team (Project, DRAFT batch, UR-3 option 1) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.3: a complete Project team can be moved between panels in a DRAFT batch', { skip }, async () => {
  const batch = state.projectBatch;
  assert.ok(batch, 'Project batch was not generated (see test 1.1)');
  const source = batch.panels[0];
  const team = source.teams.find(candidate => candidate.members.length === 2) ?? source.teams[0];
  const response = await app.request('PUT', `/panel-management/project/${YEAR}/assignments`, {
    token: projectA(),
    body: { moves: [{ teamId: team.teamId, toPanelNumber: 2 }] },
  });
  note('1.3 PUT /panel-management/project/2026/assignments', {
    status: response.status,
    body: typeof response.body === 'string' ? response.body.slice(0, 120) : response.body,
  });
  assert.equal(response.status, 200, `status ${response.status}`);
  const rows = await snapshotRows(batch.id);
  const moved = rows.filter(row => row.team_id === team.teamId);
  assert.equal(moved.length, team.members.length);
  assert.ok(moved.every(row => row.panel_id === batch.panels[1].id), 'all members must sit on the target panel');
});

// â”€â”€ 1.2 finalize and read allocations â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.2: Project panels finalize and the student allocation read works', { skip }, async () => {
  assert.ok(state.projectBatch, 'Project batch was not generated (see test 1.1)');
  const finalized = await app.request('POST', `/panel-management/project/${YEAR}/finalize`, { token: projectA() });
  note('1.2 POST /panel-management/project/2026/finalize', { status: finalized.status, body: finalized.body?.error ?? finalized.status });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  const read = await app.request('GET', `/panel-allocations/project/${YEAR}`, { token: projectA() });
  note('1.2 GET /panel-allocations/project/2026 (finalized)', { status: read.status });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.data.panels.reduce((total, panel) => total + panel.teams.length, 0), 3);
});

// â”€â”€ Internship panels: eligibility record (1.4, UR-1) and move (1.3) â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.4 (UR-1, recorded): Internship generation uses the entry-number prefix rule', { skip }, async () => {
  const response = await app.request('POST', `/panel-management/internship/${YEAR}/generate`, {
    token: internshipA(),
    body: {
      facultyIds: [data.professors.internshipA.professor_id, data.professors.mentorA.professor_id],
      facultyPerPanel: 1,
    },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  state.internshipBatch = response.body.data;
  const { rows: [form1] } = await pool.query('SELECT count(*)::int AS n FROM public.internship_submission_form1');
  const placed = state.internshipBatch.panels.reduce((total, panel) => total + panel.students.length, 0);
  note('1.4 internship students placed without any Form-I submission (expected under UR-1 option 1)',
    { placed, form1Submissions: form1.n });
  assert.equal(placed, 6);
});

test('REAL 1.3: an Internship student can be moved between panels in a DRAFT batch', { skip }, async () => {
  const batch = state.internshipBatch;
  assert.ok(batch, 'Internship batch was not generated');
  const student = batch.panels[0].students[0];
  const response = await app.request('PUT', `/panel-management/internship/${YEAR}/assignments`, {
    token: internshipA(),
    body: { moves: [{ entryNumber: student.entryNumber, toPanelNumber: 2 }] },
  });
  note('1.3 PUT /panel-management/internship/2026/assignments', {
    status: response.status,
    body: typeof response.body === 'string' ? response.body.slice(0, 120) : response.body,
  });
  assert.equal(response.status, 200, `status ${response.status}`);
  const { rows } = await pool.query(
    `SELECT panel.panel_number FROM public.internship_panel_students s
       JOIN public.internship_panels panel ON panel.id = s.panel_id
      WHERE s.batch_id = $1 AND s.entry_number = $2`, [batch.id, student.entryNumber]);
  assert.deepEqual(rows.map(row => row.panel_number), [2]);
});

// â”€â”€ 1.5 and 1.6 Best Project â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.5: Best Project GET works for the Project Coordinator', { skip }, async () => {
  const response = await app.request('GET', `/project-mentor/${YEAR}/best-projects`, { token: projectA() });
  note('1.5 GET /project-mentor/2026/best-projects', { status: response.status, body: response.body });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.revision, '0');
});

test('REAL 1.6 (UR-6): a stale expectedRevision is rejected with 409 and does not overwrite', { skip }, async () => {
  const [t1, t2] = state.teamsA;
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: data.professors.projectA.professor_id,
    assignments: state.teamsA.map(team => ({ teamId: team.id, professorId: data.professors.mentorA.professor_id })),
  });
  await pool.query(
    `UPDATE public.project_submission_form1 SET submission_status = 'ALLOCATED' WHERE team_id = ANY($1::bigint[])`,
    [state.teamsA.map(team => team.id)]);

  const first = await app.request('PUT', `/project-mentor/${YEAR}/best-projects`, {
    token: projectA(), body: { teamIds: [String(t1.id)] },
  });
  note('1.6 first PUT', { status: first.status, revision: first.body?.revision, body: first.body });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const staleRevision = '0';
  const second = await app.request('PUT', `/project-mentor/${YEAR}/best-projects`, {
    token: projectA(), body: { teamIds: [String(t2.id)], expectedRevision: staleRevision },
  });
  const read = await app.request('GET', `/project-mentor/${YEAR}/best-projects`, { token: projectA() });
  note('1.6 stale PUT (expectedRevision 0, current revision 1)', {
    status: second.status, body: second.body, selectedAfter: read.body?.selectedTeamIds,
  });
  assert.equal(second.status, 409, `status ${second.status}`);
  assert.deepEqual(read.body.selectedTeamIds, [String(t1.id)]);
});

// â”€â”€ 1.7 Mentor invariants â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€

test('REAL 1.7: mentor allocation keeps four teams, domain match and first-come order; concurrent executions give one run', { skip }, async () => {
  const mentorId = data.professors.mentorB.professor_id;
  const students = data.students[SCHOOL_B][YEAR_2];
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2099-12-31',
  });
  const teams = [];
  for (const [index, student] of students.entries()) {
    const team = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: [student] });
    const domain = index === 5 ? 'Beta' : DOMAIN; // team 6: domain the mentor does not cover
    await seedProjectForm1(pool, { team, windowId, domain });
    await pool.query(
      `UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1`,
      [team.id, JSON.stringify([{ professorId: mentorId, rank: 1 }])]);
    teams.push(team);
  }
  state.teamsB = teams;

  const [one, two] = await Promise.all([
    app.request('POST', `/project-mentor/${YEAR}/execute`, { token: projectB() }),
    app.request('POST', `/project-mentor/${YEAR}/execute`, { token: projectB() }),
  ]);
  note('1.7 concurrent execute statuses', [one.status, two.status]);
  assert.deepEqual([one.status, two.status].sort(), [201, 409]);

  const { rows: runs } = await pool.query(
    'SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1 AND academic_session = $2',
    [SCHOOL_B, YEAR_2]);
  assert.equal(runs[0].n, 1);
  const { rows: assigned } = await pool.query(
    `SELECT team_id::text, status, professor_id FROM public.project_mentor_assignments
      WHERE school = $1 AND academic_session = $2 ORDER BY team_id`, [SCHOOL_B, YEAR_2]);
  assert.equal(assigned.length, teams.length, 'one assignment row per team');
  const allocated = assigned.filter(row => row.status === 'ALLOCATED');
  assert.equal(allocated.length, 4, 'a professor holds at most four teams');
  assert.ok(allocated.every(row => row.professor_id === mentorId));
  const firstFour = teams.slice(0, 4).map(team => String(team.id)).sort();
  assert.deepEqual(allocated.map(row => row.team_id).sort(), firstFour, 'first come, first served');
  const domainMismatch = assigned.find(row => row.team_id === String(teams[5].id));
  assert.equal(domainMismatch.status, 'WAITLISTED', 'incompatible domain is never allocated');
});

test('REAL 1.7: a second execution is refused and the workload cap holds across sessions', { skip }, async () => {
  const again = await app.request('POST', `/project-mentor/${YEAR}/execute`, { token: projectB() });
  assert.equal(again.status, 409);

  // Session 2025: the mentor already holds four ALLOCATED teams in this school.
  const mentorId = data.professors.mentorB.professor_id;
  const student = data.students[SCHOOL_B][YEAR_1][0];
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectB.professor_id, year: YEAR_1, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2099-12-31',
  });
  const team = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_1, members: [student] });
  await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
  await pool.query(
    `UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1`,
    [team.id, JSON.stringify([{ professorId: mentorId, rank: 1 }])]);
  const run = await app.request('POST', `/project-mentor/${YEAR_1}/execute`, { token: projectB() });
  note('1.7 session 2025 execute', { status: run.status, counts: run.body?.counts });
  assert.equal(run.status, 201, JSON.stringify(run.body));
  const { rows: [load] } = await pool.query(
    `SELECT count(*)::int AS n FROM public.project_mentor_assignments
      WHERE school = $1 AND professor_id = $2 AND status = 'ALLOCATED'`, [SCHOOL_B, mentorId]);
  assert.ok(load.n <= 4, `professor holds ${load.n} ALLOCATED teams`);
});

test('REAL 1.7 (recorded): which invariants the database itself rejects on direct insert by the table owner', { skip }, async () => {
  const mentorId = data.professors.mentorB.professor_id;
  const outcomes = {};
  const attempt = async (label, work) => {
    const client = await connectGuarded(pool);
    try {
      await client.query('BEGIN');
      try {
        await work(client);
        outcomes[label] = 'ACCEPTED by database';
      } catch (error) {
        outcomes[label] = `REJECTED ${error.code}`;
      }
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }
  };
  const existing = (await pool.query(
    `SELECT run_id, team_id FROM public.project_mentor_assignments
      WHERE school = $1 AND academic_session = $2 AND status = 'ALLOCATED' LIMIT 1`, [SCHOOL_B, YEAR_2])).rows[0];
  const firstRun = existing.run_id;

  // Uses a professor below the four-team cap so the duplicate (run, team) key is what rejects it, not the cap guard.
  await attempt('duplicate assignment for one team in one run', client => client.query(
    `INSERT INTO public.project_mentor_assignments (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
     VALUES ($1, $2, $3, $4, $5, 1, 'ALLOCATED')`, [existing.run_id, existing.team_id, SCHOOL_B, YEAR_2, data.professors.projectB.professor_id]));
  await attempt('second run for the same school and session', client => client.query(
    `INSERT INTO public.project_mentor_allocation_runs (school, academic_session, status, executed_by)
     VALUES ($1, $2, 'EXECUTED', $3)`, [SCHOOL_B, YEAR_2, data.professors.projectB.professor_id]));
  await attempt('fifth ALLOCATED team for one professor (other session run)', async client => {
    const { rows: [run] } = await client.query(
      `INSERT INTO public.project_mentor_allocation_runs (school, academic_session, status, executed_by)
       VALUES ($1, 2024, 'EXECUTED', $2) RETURNING id`, [SCHOOL_B, data.professors.projectB.professor_id]);
    const { rows: [team] } = await client.query(
      `INSERT INTO public.project_mentor_teams (group_id, school, academic_session, admission_year, degree, created_by, status)
       VALUES ('PRJ-2024-PROBE-B', $1, 2024, 2022, 'BCS', $2, 'ALLOCATED') RETURNING id`,
      [SCHOOL_B, data.students[SCHOOL_B][YEAR_1][5].entry_number]);
    await client.query(
      `INSERT INTO public.project_mentor_assignments (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
       VALUES ($1, $2, $3, 2024, $4, 1, 'ALLOCATED')`, [run.id, team.id, SCHOOL_B, mentorId]);
  });
  note('1.7 database-level outcomes (direct insert as owner; not reachable through the app)', { firstRun, outcomes });
  assert.match(outcomes['duplicate assignment for one team in one run'], /REJECTED 23505/);
  assert.match(outcomes['second run for the same school and session'], /REJECTED 23505/);
});
