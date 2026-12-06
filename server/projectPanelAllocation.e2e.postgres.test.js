/**
 * REAL PostgreSQL end-to-end suite: evaluation-allocation-management-v1, task 8.2.
 * Project panel allocation: generation rules, whole-team moves
 * (`PUT /panel-management/project/:year/assignments`), snapshot consistency,
 * legacy batches, rollback, concurrency, authorization and student visibility.
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/projectPanelAllocation.e2e.postgres.test.js
 *
 * Tests share state and run in file order.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedTeam, seedWindow, signProfessorToken,
  signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const MOVE_URL = '/panel-management/project/2026/assignments';
const MOVE_URL_B_2025 = '/panel-management/project/2025/assignments';
const COORD_PERMISSIONS = ['MANAGE_PROJECT_TEAMS', 'ALLOCATE_PROJECT_MENTORS', 'MANAGE_INTERNSHIP_PANELS'];
const SIZES_A = [3, 2, 1, 1, 2, 1]; // 10 students of school A, 2026
const SIZES_B26 = [2, 2, 1]; // school B, 2026
const SIZES_B25 = [1, 3, 2]; // school B, 2025

let pool;
let app;
let data;
const state = { extrasA: [], extrasB: [] };

async function addProfessor(school, label, n) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
    [`SYNX${n}`, `Synthetic ${label}`, school, `synx${n}@example.invalid`]);
  return { professor_id: row.professor_id, name_of_professor: `Synthetic ${label}`, school };
}

async function addPanelFaculty(professor) {
  await pool.query(
    `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
     VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
    [professor.professor_id, professor.name_of_professor, professor.school]);
}

async function seedTeams({ school, session, professorId, students, sizes }) {
  const windowId = await seedWindow(pool, {
    professorId, year: session, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const teams = [];
  let cursor = 0;
  for (const size of sizes) {
    const members = students.slice(cursor, cursor + size);
    cursor += size;
    const team = await seedTeam(pool, { school, session, members });
    await seedProjectForm1(pool, { team, windowId });
    teams.push(team);
  }
  return teams;
}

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
  data = await seedBaseData(pool, { studentsPerGroup: 10 });
  for (let n = 1; n <= 3; n += 1) state.extrasA.push(await addProfessor(SCHOOL_A, `Extra A${n}`, n));
  state.extrasB.push(await addProfessor(SCHOOL_B, 'Extra B1', 4));
  const { professors } = data;
  for (const professor of [professors.projectA, professors.mentorA, professors.internshipA, ...state.extrasA,
    professors.projectB, professors.mentorB, ...state.extrasB]) {
    await addPanelFaculty(professor);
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

// ── helpers ──────────────────────────────────────────────────────────────────

const P = () => data.professors;
const tok = (professor, overrides) => signProfessorToken(professor, overrides);
const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;
const move = (teamId, toPanelNumber) => ({ teamId: String(teamId), toPanelNumber });
const putA = (body, token = tok(P().projectA), url = MOVE_URL) => app.request('PUT', url, { token, body });
const teamPanel = batch => {
  const map = new Map();
  for (const panel of batch.panels) {
    for (const team of panel.teams) {
      assert.ok(!map.has(team.teamId), `team ${team.teamId} appears twice in the response`);
      map.set(team.teamId, panel.panelNumber);
    }
  }
  return map;
};

/** Every row the move route may touch, in stable order, plus audit and timestamp. */
async function snapshot(batchId, school = SCHOOL_A) {
  const q = async (sql) => (await pool.query(sql, [batchId])).rows;
  const assignments = await q(
    `SELECT a.team_id::text, p.panel_number, a.team_order FROM public.project_panel_team_assignments a
       JOIN public.project_panels p ON p.id = a.panel_id WHERE a.batch_id = $1 ORDER BY a.team_id`);
  const members = await q(
    `SELECT m.team_id::text, p.panel_number, m.entry_number, m.member_order FROM public.project_panel_team_assignment_members m
       JOIN public.project_panels p ON p.id = m.panel_id WHERE m.batch_id = $1 ORDER BY m.entry_number`);
  const students = await q(
    `SELECT s.entry_number, p.panel_number, s.student_order FROM public.project_panel_students s
       JOIN public.project_panels p ON p.id = s.panel_id WHERE s.batch_id = $1 ORDER BY s.entry_number`);
  const { rows: [batch] } = await pool.query(
    'SELECT status, updated_at, project_team_allocation_enabled FROM public.project_panel_batches WHERE id = $1', [batchId]);
  const moveAudits = await count(
    `SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE panel_kind = 'PROJECT' AND school = $1 AND action = 'MOVE'`, [school]);
  return { assignments, members, students, status: batch.status, updatedAt: batch.updated_at.toISOString(), moveAudits };
}

/**
 * Whole teams, one panel each, members and student rows together, orders 1..n
 * with no gaps, student order following team order then member order.
 */
async function assertInvariants(batchId, teams, label) {
  const { rows: assignments } = await pool.query(
    'SELECT team_id::text, panel_id::text, team_order FROM public.project_panel_team_assignments WHERE batch_id = $1', [batchId]);
  assert.deepEqual(assignments.map(r => r.team_id).sort(), teams.map(t => String(t.id)).sort(), `${label}: every team once`);
  const { rows: members } = await pool.query(
    `SELECT team_id::text, panel_id::text, entry_number, member_order
       FROM public.project_panel_team_assignment_members WHERE batch_id = $1`, [batchId]);
  const { rows: students } = await pool.query(
    'SELECT entry_number, panel_id::text, student_order FROM public.project_panel_students WHERE batch_id = $1', [batchId]);
  const panelOfTeam = new Map(assignments.map(r => [r.team_id, r.panel_id]));
  for (const team of teams) {
    const mine = members.filter(m => m.team_id === String(team.id));
    assert.deepEqual(mine.map(m => m.entry_number).sort(), team.members.map(m => m.entry_number).sort(), `${label}: team ${team.id} members intact`);
    assert.ok(mine.every(m => m.panel_id === panelOfTeam.get(String(team.id))), `${label}: team ${team.id} member rows on the team panel`);
    for (const member of team.members) {
      const row = students.find(s => s.entry_number === member.entry_number);
      assert.ok(row, `${label}: student row for ${member.entry_number}`);
      assert.equal(row.panel_id, panelOfTeam.get(String(team.id)), `${label}: student row on the team panel`);
    }
  }
  assert.equal(students.length, members.length, `${label}: student rows equal member rows`);
  assert.equal(new Set(students.map(s => s.entry_number)).size, students.length, `${label}: no student twice`);
  const panelIds = new Set([...assignments.map(a => a.panel_id), ...students.map(s => s.panel_id)]);
  for (const panelId of panelIds) {
    const onPanel = assignments.filter(a => a.panel_id === panelId).sort((a, b) => a.team_order - b.team_order);
    assert.deepEqual(onPanel.map(a => a.team_order), onPanel.map((_, i) => i + 1), `${label}: panel ${panelId} team_order gap-free`);
    const studentRows = students.filter(s => s.panel_id === panelId).sort((a, b) => a.student_order - b.student_order);
    assert.deepEqual(studentRows.map(s => s.student_order), studentRows.map((_, i) => i + 1), `${label}: panel ${panelId} student_order gap-free`);
    const expectedOrder = onPanel.flatMap(a => members
      .filter(m => m.team_id === a.team_id).sort((x, y) => x.member_order - y.member_order).map(m => m.entry_number));
    assert.deepEqual(studentRows.map(s => s.entry_number), expectedOrder, `${label}: student order follows team then member order`);
  }
}

async function loadDraft(token = tok(P().projectA), year = 2026) {
  const response = await app.request('GET', `/panel-management/project?year=${year}`, { token });
  assert.equal(response.status, 200);
  return response.body.data;
}

async function withTrigger(createSql, dropSql, run) {
  try {
    await pool.query(createSql);
    await run();
  } finally {
    await pool.query(dropSql);
  }
}

// ── authorization before any data exists ─────────────────────────────────────

test('REAL: generate and move routes deny HOD, Internship Coordinator, students, missing permission, other session and anonymous callers', { skip }, async () => {
  const body = { facultyIds: ['X'], facultyPerPanel: 1 };
  const calls = [
    ['POST', '/panel-management/project/2026/generate', body],
    ['PUT', MOVE_URL, { moves: [move(1, 1)] }],
  ];
  const denied = [
    ['HOD', tok(P().projectA, { roles: ['HOD'] })],
    ['HOD with coordinator role', tok(P().projectA, { roles: ['HOD', 'PROJECT_COORDINATOR'], permissions: COORD_PERMISSIONS })],
    ['no permission', tok(P().projectA, { permissions: [] })],
    ['Internship Coordinator', tok(P().internshipA)],
    ['student', signStudentToken(data.students[SCHOOL_A][YEAR_2][0])],
  ];
  for (const [label, token] of denied) {
    for (const [method, url, payload] of calls) {
      const response = await app.request(method, url, { token, body: payload });
      assert.equal(response.status, 403, `${label}: ${method} ${url} returned ${response.status}`);
    }
  }
  // Project Coordinator A is assigned for 2026 only.
  assert.equal((await putA({ moves: [move(1, 1)] }, tok(P().projectA), '/panel-management/project/2025/assignments')).status, 403);
  for (const [method, url, payload] of calls) {
    assert.equal((await app.request(method, url, { body: payload })).status, 401, `anonymous ${method} ${url}`);
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_panel_batches'), 0);
});

// ── generation: closed-window rule and one-generation rule ───────────────────

test('REAL: generation is refused with no Form-I window and while a window is open, then allowed once it is closed', { skip }, async () => {
  const token = tok(P().projectA);
  state.facultyA = [P().projectA, P().mentorA, P().internshipA, ...state.extrasA].map(p => p.professor_id);
  const body = { facultyIds: state.facultyA, facultyPerPanel: 2 };
  const none = await app.request('POST', '/panel-management/project/2026/generate', { token, body });
  assert.equal(none.status, 409, JSON.stringify(none.body));
  assert.match(none.body.error, /window has closed/);

  state.windowA = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2099-12-31',
  });
  const open = await app.request('POST', '/panel-management/project/2026/generate', { token, body });
  assert.equal(open.status, 409, JSON.stringify(open.body));
  assert.match(open.body.error, /must be closed/);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_panel_batches'), 0);

  await pool.query(`UPDATE public.submission SET end_date = '2000-12-31' WHERE submission_id = $1`, [state.windowA]);
  state.teamsA = await seedTeams({
    school: SCHOOL_A, session: YEAR_2, professorId: P().projectA.professor_id,
    students: data.students[SCHOOL_A][YEAR_2], sizes: SIZES_A,
  });
});

test('REAL: concurrent generate returns one 201; teams of one, two and three members stay whole; a later generate is refused', { skip }, async () => {
  const token = tok(P().projectA);
  const body = { facultyIds: state.facultyA, facultyPerPanel: 2 };
  const results = await Promise.all([1, 2, 3, 4].map(() =>
    app.request('POST', '/panel-management/project/2026/generate', { token, body })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409, 409, 409]);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_panel_batches'), 1);
  const batch = results.find(r => r.status === 201).body.data;
  state.batchA = batch;
  assert.equal(batch.status, 'DRAFT');
  assert.equal(batch.projectTeamAllocationEnabled, true);
  assert.equal(batch.panels.length, 3);
  assert.equal(batch.stats.studentCount, 10);
  const sizes = new Set(state.teamsA.map(t => t.members.length));
  assert.deepEqual([...sizes].sort(), [1, 2, 3], 'the fixture holds teams of one, two and three members');
  for (const panel of batch.panels) {
    for (const team of panel.teams) {
      const source = state.teamsA.find(t => String(t.id) === team.teamId);
      assert.deepEqual(team.members.map(m => m.entryNumber), source.members.map(m => m.entry_number));
    }
  }
  assert.equal(teamPanel(batch).size, SIZES_A.length);
  await assertInvariants(batch.id, state.teamsA, 'after generate');
  assert.equal((await app.request('POST', '/panel-management/project/2026/generate', { token, body })).status, 409);
  state.initialA = await snapshot(batch.id);
});

test('REAL: generation for school B (2026 and 2025) creates separate batches', { skip }, async () => {
  const token = tok(P().projectB);
  const faculty = [P().projectB, P().mentorB, ...state.extrasB].map(p => p.professor_id);
  state.teamsB26 = await seedTeams({
    school: SCHOOL_B, session: YEAR_2, professorId: P().projectB.professor_id,
    students: data.students[SCHOOL_B][YEAR_2], sizes: SIZES_B26,
  });
  state.teamsB25 = await seedTeams({
    school: SCHOOL_B, session: YEAR_1, professorId: P().projectB.professor_id,
    students: data.students[SCHOOL_B][YEAR_1], sizes: SIZES_B25,
  });
  for (const year of [2026, 2025]) {
    const response = await app.request('POST', `/panel-management/project/${year}/generate`, {
      token, body: { facultyIds: faculty, facultyPerPanel: 1 } });
    assert.equal(response.status, 201, JSON.stringify(response.body));
    state[`batchB${year}`] = response.body.data;
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_panel_batches'), 3);
  state.initialB26 = await snapshot(state.batchB2026.id, SCHOOL_B);
  state.initialB25 = await snapshot(state.batchB2025.id, SCHOOL_B);
});

// ── isolation ────────────────────────────────────────────────────────────────

test('REAL: another school or session cannot read or change the batch', { skip }, async () => {
  const [a1] = state.teamsA;
  const [b26] = state.teamsB26;
  const [b25] = state.teamsB25;
  const tokenA = tok(P().projectA);
  const tokenB = tok(P().projectB);

  assert.equal((await app.request('GET', '/panel-management/project?year=2025', { token: tokenA })).status, 403, 'A has no 2025 assignment');
  const readB = await loadDraft(tokenB, 2026);
  assert.equal(readB.id, state.batchB2026.id, 'B reads its own batch, not the school A batch');
  assert.ok(readB.panels.every(p => p.teams.every(t => !state.teamsA.some(x => String(x.id) === t.teamId))));
  const readB25 = await loadDraft(tokenB, 2025);
  assert.equal(readB25.id, state.batchB2025.id);

  // School A cannot move school B teams, nor can B move A teams.
  assert.equal((await putA({ moves: [move(b26.id, 1)] })).status, 400);
  assert.equal((await putA({ moves: [move(b25.id, 1)] })).status, 400);
  assert.equal((await putA({ moves: [move(a1.id, 1)] }, tokenB, MOVE_URL)).status, 400, 'B cannot move an A team through 2026');
  assert.equal((await putA({ moves: [move(a1.id, 1)] }, tokenB, MOVE_URL_B_2025)).status, 400, 'B cannot move an A team through 2025');
  // Another session of the same school: a 2025 team is not in the 2026 batch.
  assert.equal((await putA({ moves: [move(b25.id, 1)] }, tokenB, MOVE_URL)).status, 400);
  assert.equal((await putA({ moves: [move(b26.id, 1)] }, tokenB, MOVE_URL_B_2025)).status, 400);

  assert.deepEqual(await snapshot(state.batchA.id), state.initialA);
  assert.deepEqual(await snapshot(state.batchB2026.id, SCHOOL_B), state.initialB26);
  assert.deepEqual(await snapshot(state.batchB2025.id, SCHOOL_B), state.initialB25);
});

// ── validation ───────────────────────────────────────────────────────────────

test('REAL: invalid move requests return 400 and change nothing', { skip }, async () => {
  const [t1] = state.teamsA;
  const tooMany = Array.from({ length: 501 }, (_, i) => move(i + 1, 1));
  const bodies = [
    undefined, {}, { moves: [] }, { moves: 'x' }, { moves: [null] }, { moves: [[]] },
    { moves: [{ toPanelNumber: 1 }] },
    { moves: [{ teamId: 'abc', toPanelNumber: 1 }] },
    { moves: [{ teamId: '0', toPanelNumber: 1 }] },
    { moves: [{ teamId: '-4', toPanelNumber: 1 }] },
    { moves: [{ teamId: '1.5', toPanelNumber: 1 }] },
    { moves: [{ teamId: '1234567890123456789', toPanelNumber: 1 }] },
    { moves: [move(t1.id, 0)] },
    { moves: [move(t1.id, -1)] },
    { moves: [move(t1.id, 1.5)] },
    { moves: [{ teamId: String(t1.id), toPanelNumber: '1' }] },
    { moves: [move(t1.id, 1), move(t1.id, 2)] },
    { moves: tooMany },
    { moves: [move(t1.id, 99)] },
    { moves: [move(999999999, 1)] },
    { moves: [move(t1.id, 1), move(999999999, 1)] },
  ];
  for (const body of bodies) {
    const response = await putA(body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80));
    assert.ok(typeof response.body.error === 'string' && !/relation|column|pg_|SQLSTATE/i.test(response.body.error));
  }
  assert.equal((await putA({ moves: [move(t1.id, 1)] }, tok(P().projectA), '/panel-management/project/2024/assignments')).status, 403);
  assert.deepEqual(await snapshot(state.batchA.id), state.initialA);
});

// ── valid moves ──────────────────────────────────────────────────────────────

test('REAL: a three-member team moves whole; members, team row and student rows stay together; one MOVE audit row', { skip }, async () => {
  const team = state.teamsA.find(t => t.members.length === 3);
  const before = teamPanel(await loadDraft());
  const from = before.get(String(team.id));
  const to = from === 3 ? 1 : 3;
  const response = await putA({ moves: [move(team.id, to)] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const after = teamPanel(response.body.data);
  assert.equal(after.get(String(team.id)), to);
  for (const [teamId, panelNumber] of before) {
    if (teamId !== String(team.id)) assert.equal(after.get(teamId), panelNumber, `team ${teamId} stays`);
  }
  const target = response.body.data.panels.find(p => p.panelNumber === to);
  assert.equal(target.teams.at(-1).teamId, String(team.id), 'moved team is appended');
  assert.deepEqual(target.teams.at(-1).members.map(m => m.entryNumber), team.members.map(m => m.entry_number));
  assert.equal(response.body.data.stats.studentCount, 10);
  await assertInvariants(state.batchA.id, state.teamsA, 'after 3-member move');

  const { rows: [audit] } = await pool.query(
    `SELECT actor_professor_id, school, session_year, details FROM public.panel_audit_logs
      WHERE panel_kind = 'PROJECT' AND action = 'MOVE' ORDER BY id DESC LIMIT 1`);
  assert.equal(audit.actor_professor_id, P().projectA.professor_id);
  assert.equal(audit.school, SCHOOL_A);
  assert.equal(String(audit.session_year), '2026');
  assert.deepEqual(audit.details.moves, [{ teamId: String(team.id), fromPanelNumber: from, toPanelNumber: to }]);
});

test('REAL: a two-member team and a one-member team each move whole and leave gap-free orders', { skip }, async () => {
  for (const size of [2, 1]) {
    const team = state.teamsA.find(t => t.members.length === size);
    const current = teamPanel(await loadDraft()).get(String(team.id));
    const to = (current % 3) + 1;
    const response = await putA({ moves: [move(team.id, to)] });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(teamPanel(response.body.data).get(String(team.id)), to);
    await assertInvariants(state.batchA.id, state.teamsA, `after ${size}-member move`);
  }
  assert.equal((await snapshot(state.batchA.id)).moveAudits, 3);
});

test('REAL: a batch of moves (swap, repeated target, same-panel no-op) keeps teams whole and orders gap-free', { skip }, async () => {
  const draft = await loadDraft();
  const [first, second, third] = [draft.panels[0].teams[0], draft.panels[1].teams[0], draft.panels[2].teams[0]];
  const placed = teamPanel(draft);
  const before = (await snapshot(state.batchA.id)).moveAudits;
  const response = await putA({ moves: [
    move(first.teamId, 2), move(second.teamId, 1), move(third.teamId, placed.get(third.teamId)),
  ] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const after = teamPanel(response.body.data);
  assert.equal(after.get(first.teamId), 2);
  assert.equal(after.get(second.teamId), 1);
  assert.equal(after.get(third.teamId), placed.get(third.teamId), 'no-op stays');
  await assertInvariants(state.batchA.id, state.teamsA, 'after batch move');
  assert.equal((await snapshot(state.batchA.id)).moveAudits, before + 1);

  // Several teams to the same panel are appended in request order.
  const ids = state.teamsA.slice(0, 3).map(t => String(t.id));
  const gather = await putA({ moves: ids.map(id => move(id, 3)) });
  assert.equal(gather.status, 200);
  const panel3 = gather.body.data.panels.find(p => p.panelNumber === 3);
  assert.deepEqual(panel3.teams.slice(-3).map(t => t.teamId), ids);
  await assertInvariants(state.batchA.id, state.teamsA, 'after gather');
});

test('REAL: an emptied panel is allowed and orders stay consistent', { skip }, async () => {
  const draft = await loadDraft();
  const ids = draft.panels[0].teams.map(t => t.teamId);
  const response = await putA({ moves: ids.map(id => move(id, 2)) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.panels[0].teams.length, 0);
  await assertInvariants(state.batchA.id, state.teamsA, 'after emptying panel 1');
  state.afterMovesA = await snapshot(state.batchA.id);
});

// ── legacy batch and inconsistent snapshot ───────────────────────────────────

test('REAL: a legacy batch (project_team_allocation_enabled FALSE) gets 409 and no writes', { skip }, async () => {
  const batchId = state.batchB2026.id;
  await pool.query('UPDATE public.project_panel_batches SET project_team_allocation_enabled = FALSE WHERE id = $1', [batchId]);
  const before = await snapshot(batchId, SCHOOL_B);
  const [team] = state.teamsB26;
  const response = await putA({ moves: [move(team.id, 2)] }, tok(P().projectB), MOVE_URL);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.match(response.body.error, /without team snapshots/);
  assert.deepEqual(await snapshot(batchId, SCHOOL_B), before, 'no row, timestamp or audit change');
  assert.equal(before.moveAudits, 0);
  // The flag is unchanged and the school A batch is unaffected.
  assert.equal((await snapshot(batchId, SCHOOL_B)).status, 'DRAFT');
  assert.deepEqual(await snapshot(state.batchA.id), state.afterMovesA);
});

test('REAL: an inconsistent snapshot gets 409 and the move is not saved; finalize is refused too', { skip }, async () => {
  const batchId = state.batchA.id;
  const { rows: [victim] } = await pool.query(
    `SELECT id, panel_id, entry_number, student_order FROM public.project_panel_students WHERE batch_id = $1 ORDER BY id LIMIT 1`, [batchId]);
  await pool.query('DELETE FROM public.project_panel_students WHERE id = $1', [victim.id]);
  const before = await snapshot(batchId);
  const draft = await loadDraft();
  const target = draft.panels.find(p => p.teams.length)?.teams[0];
  const to = teamPanel(draft).get(target.teamId) === 1 ? 2 : 1;
  const response = await putA({ moves: [move(target.teamId, to)] });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.match(response.body.error, /not saved/);
  assert.deepEqual(await snapshot(batchId), before, 'the move was rolled back');
  const fin = await app.request('POST', '/panel-management/project/2026/finalize', { token: tok(P().projectA) });
  assert.equal(fin.status, 409);
  assert.match(fin.body.error, /incomplete or inconsistent/);
  assert.equal((await snapshot(batchId)).status, 'DRAFT');
  await pool.query(
    'INSERT INTO public.project_panel_students (batch_id, panel_id, entry_number, student_order) VALUES ($1, $2, $3, $4)',
    [batchId, victim.panel_id, victim.entry_number, victim.student_order]);
  assert.deepEqual(await snapshot(batchId), state.afterMovesA, 'the fixture is restored');
  await assertInvariants(batchId, state.teamsA, 'after restore');
});

// ── rollback ─────────────────────────────────────────────────────────────────

const FAIL_FN = `CREATE OR REPLACE FUNCTION public.e2e_fail_move() RETURNS trigger LANGUAGE plpgsql AS
  $fn$ BEGIN RAISE EXCEPTION 'e2e injected failure'; END $fn$;`;
const DROP_FN = 'DROP FUNCTION IF EXISTS public.e2e_fail_move();';

async function assertTriggersGone() {
  assert.equal(await count(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'e2e_fail_move%'`), 0);
}

const ROLLBACK_CASES = [
  {
    label: 'member re-insert (after the member rows were deleted)',
    create: `${FAIL_FN} CREATE TRIGGER e2e_fail_move_members BEFORE INSERT ON public.project_panel_team_assignment_members
      FOR EACH ROW EXECUTE FUNCTION public.e2e_fail_move();`,
    drop: `DROP TRIGGER IF EXISTS e2e_fail_move_members ON public.project_panel_team_assignment_members; ${DROP_FN}`,
  },
  {
    label: 'student UPDATE (after the order shifts and team moves)',
    create: `${FAIL_FN} CREATE TRIGGER e2e_fail_move_students BEFORE UPDATE ON public.project_panel_students
      FOR EACH ROW WHEN (NEW.panel_id IS DISTINCT FROM OLD.panel_id) EXECUTE FUNCTION public.e2e_fail_move();`,
    drop: `DROP TRIGGER IF EXISTS e2e_fail_move_students ON public.project_panel_students; ${DROP_FN}`,
  },
  {
    label: 'audit insert (after every row was updated)',
    create: `${FAIL_FN} CREATE TRIGGER e2e_fail_move_audit BEFORE INSERT ON public.panel_audit_logs
      FOR EACH ROW WHEN (NEW.action = 'MOVE') EXECUTE FUNCTION public.e2e_fail_move();`,
    drop: `DROP TRIGGER IF EXISTS e2e_fail_move_audit ON public.panel_audit_logs; ${DROP_FN}`,
  },
];

test('REAL: a failure raised mid-move rolls everything back; no partial rows; the same move then succeeds', { skip }, async () => {
  for (const { label, create, drop } of ROLLBACK_CASES) {
    const before = await snapshot(state.batchA.id);
    const draft = await loadDraft();
    const source = draft.panels.find(p => p.teams.length >= 1);
    const team = source.teams[0];
    const to = source.panelNumber === 3 ? 2 : 3;
    await withTrigger(create, drop, async () => {
      const response = await putA({ moves: [move(team.teamId, to)] });
      assert.equal(response.status, 500, label);
      assert.equal(response.body.error, 'Failed to move panel assignments.');
      assert.ok(!/e2e injected|trigger/i.test(JSON.stringify(response.body)), 'no database detail leaks');
      assert.deepEqual(await snapshot(state.batchA.id), before, `${label}: rows, orders, timestamp and audit unchanged`);
      assert.equal(await count(
        `SELECT count(*)::int AS n FROM (
           SELECT 1 FROM public.project_panel_team_assignments WHERE batch_id = $1 AND team_order >= 1000000
           UNION ALL SELECT 1 FROM public.project_panel_students WHERE batch_id = $1 AND student_order >= 1000000) x`,
        [state.batchA.id]), 0, `${label}: the temporary order shift was rolled back`);
    });
    await assertTriggersGone();
    await assertInvariants(state.batchA.id, state.teamsA, `after ${label}`);
    const ok = await putA({ moves: [move(team.teamId, to)] });
    assert.equal(ok.status, 200, `${label}: pool healthy, move now succeeds`);
    assert.equal(teamPanel(ok.body.data).get(team.teamId), to);
  }
});

// ── concurrency ──────────────────────────────────────────────────────────────

test('REAL: concurrent moves of the same team serialize: all succeed, one placement remains, orders stay gap-free', { skip }, async () => {
  const team = state.teamsA.find(t => t.members.length === 2);
  const auditsBefore = (await snapshot(state.batchA.id)).moveAudits;
  const results = await Promise.all([1, 2, 3, 1, 2, 3].map(panel => putA({ moves: [move(team.id, panel)] })));
  await assertInvariants(state.batchA.id, state.teamsA, 'integrity after same-team race (even if a request failed)');
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200], JSON.stringify(results.map(r => r.body?.error)));
  assert.equal(await count(
    'SELECT count(*)::int AS n FROM public.project_panel_team_assignments WHERE batch_id = $1 AND team_id = $2',
    [state.batchA.id, team.id]), 1);
  assert.ok([1, 2, 3].includes(teamPanel(await loadDraft()).get(String(team.id))));
  assert.equal((await snapshot(state.batchA.id)).moveAudits, auditsBefore + 6, 'every request was audited');
  await assertInvariants(state.batchA.id, state.teamsA, 'after same-team race');
});

test('REAL: concurrent moves of different teams serialize: every team lands where requested and nothing else moves', { skip }, async () => {
  const before = teamPanel(await loadDraft());
  const chosen = state.teamsA.map(t => String(t.id)).slice(0, 5);
  const targets = chosen.map(id => [id, (before.get(id) % 3) + 1]);
  const results = await Promise.all(targets.map(([id, panel]) => putA({ moves: [move(id, panel)] })));
  await assertInvariants(state.batchA.id, state.teamsA, 'integrity after different-team race (even if a request failed)');
  assert.deepEqual(results.map(r => r.status), targets.map(() => 200), JSON.stringify(results.map(r => r.body?.error)));
  const after = teamPanel(await loadDraft());
  for (const [id, panel] of targets) assert.equal(after.get(id), panel, `team ${id} on panel ${panel}`);
  for (const [id, panel] of before) if (!chosen.includes(id)) assert.equal(after.get(id), panel, `team ${id} untouched`);
  await assertInvariants(state.batchA.id, state.teamsA, 'after different-team race');
});

test('REAL: a seeded mixed concurrent load never splits a team or opens an order gap', { skip }, async () => {
  let seed = 20261204;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const ids = state.teamsA.map(t => String(t.id));
  const requests = Array.from({ length: 12 }, () => {
    const picked = new Set();
    while (picked.size < 1 + Math.floor(random() * 3)) picked.add(ids[Math.floor(random() * ids.length)]);
    return { moves: [...picked].map(id => move(id, 1 + Math.floor(random() * 3))) };
  });
  const results = await Promise.all(requests.map(body => putA(body)));
  await assertInvariants(state.batchA.id, state.teamsA, 'integrity after mixed load (even if a request failed)');
  assert.ok(results.every(r => r.status === 200), results.map(r => r.status).join(','));
});

test('REAL: concurrent faculty edits serialize: all succeed and the final faculty set is exactly one request', { skip }, async () => {
  const token = tok(P().projectA);
  const draft = await loadDraft();
  const base = draft.panels.map(p => ({
    panelNumber: p.panelNumber,
    faculty: p.faculty.map(f => f.professorId),
  }));
  // Variant k makes member k (modulo panel size) the chair on every panel.
  const variant = k => ({
    panels: base.map(p => ({
      panelNumber: p.panelNumber,
      faculty: p.faculty.map((professorId, i) => ({ professorId, isChair: i === k % p.faculty.length })),
    })),
  });
  const chairsOf = k => base.map(p => k % p.faculty.length);
  const results = await Promise.all([0, 1, 0, 1, 0, 1].map(k =>
    app.request('PUT', '/panel-management/project/2026', { token, body: variant(k) })));
  await assertInvariants(state.batchA.id, state.teamsA, 'integrity after faculty-edit race (even if a request failed)');
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200], JSON.stringify(results.map(r => r.body?.error)));
  const after = await loadDraft();
  const chairs = after.panels.map(p => p.faculty.findIndex(f => f.isChair));
  assert.ok([0, 1].some(k => JSON.stringify(chairs) === JSON.stringify(chairsOf(k))), `final state equals one whole request: ${chairs}`);
  assert.equal(await count(
    'SELECT count(*)::int AS n FROM public.project_panel_members WHERE batch_id = $1', [state.batchA.id]),
  base.reduce((n, p) => n + p.faculty.length, 0), 'no duplicate or missing faculty rows');
});

// ── finalize and student visibility ──────────────────────────────────────────

test('REAL: finalize after moves succeeds with a consistent snapshot; the CSV lists every member; later moves return 409', { skip }, async () => {
  const token = tok(P().projectA);
  const draft = await loadDraft();
  const placements = teamPanel(draft);
  state.finalPlacements = placements;
  // Concurrent finalize: exactly one 200, the others 409, never 500.
  const finals = await Promise.all([1, 2, 3, 4].map(() =>
    app.request('POST', '/panel-management/project/2026/finalize', { token })));
  assert.deepEqual(finals.map(r => r.status).sort(), [200, 409, 409, 409], JSON.stringify(finals.map(r => r.body?.error)));
  const fin = finals.find(r => r.status === 200);
  state.fileId = fin.body.fileId;
  await assertInvariants(state.batchA.id, state.teamsA, 'after finalize');
  const csv = await app.request('GET', `/panel-files/${fin.body.fileId}`, { token });
  assert.equal(csv.status, 200);
  const lines = csv.body.split('\r\n');
  assert.equal(lines[0], '"Panel ID","Panel Name","Faculty Members","Panel Chair","Student Name","Student Registration Number"');
  assert.equal(lines.filter(line => state.teamsA.some(t => t.members.some(m => line.includes('"' + m.entry_number + '"')))).length, 10, 'one row per student');
  for (const team of state.teamsA) for (const m of team.members) assert.ok(csv.body.includes(`"${m.entry_number}"`));
  const recipients = (await pool.query(
    `SELECT recipient_student_entry_number AS e FROM public.notifications
      WHERE notification_type = 'PANEL_FINALIZED' AND attachment_id = $1 AND recipient_student_entry_number IS NOT NULL ORDER BY 1`,
    [fin.body.fileId])).rows.map(r => r.e);
  assert.deepEqual(recipients, state.teamsA.flatMap(t => t.members.map(m => m.entry_number)).sort());

  const before = await snapshot(state.batchA.id);
  assert.equal(before.status, 'FINALIZED');
  const [team] = state.teamsA;
  const response = await putA({ moves: [move(team.id, placements.get(String(team.id)) === 1 ? 2 : 1)] });
  assert.equal(response.status, 409);
  assert.match(response.body.error, /Finalized/);
  const raced = await Promise.all([1, 2, 3].map(panel => putA({ moves: [move(team.id, panel)] })));
  assert.deepEqual(raced.map(r => r.status), [409, 409, 409]);
  assert.deepEqual(await snapshot(state.batchA.id), before);
});

test('REAL: a student sees only the own panel through /panel-allocations/project/:year', { skip }, async () => {
  const placements = state.finalPlacements;
  for (const team of state.teamsA) {
    const member = team.members[0];
    const response = await app.request('GET', '/panel-allocations/project/2026', { token: signStudentToken(member) });
    assert.equal(response.status, 200, member.entry_number);
    assert.equal(response.body.data.panels.length, 1, 'only the own panel');
    const [panel] = response.body.data.panels;
    assert.equal(panel.panelNumber, placements.get(String(team.id)), 'the panel the team was moved to');
    assert.ok(panel.teams.some(t => t.teamId === String(team.id)));
    assert.ok(panel.students.some(s => s.entryNumber === member.entry_number));
  }
  // The manager still sees all panels.
  const manager = await app.request('GET', '/panel-allocations/project/2026', { token: tok(P().projectA) });
  assert.equal(manager.status, 200);
  assert.equal(manager.body.data.panels.length, 3);
  // Students of other schools or sessions, and students without a team, see nothing.
  for (const student of [data.students[SCHOOL_B][YEAR_2][0], data.students[SCHOOL_A][YEAR_1][0]]) {
    const response = await app.request('GET', '/panel-allocations/project/2026', { token: signStudentToken(student) });
    assert.equal(response.status, 404, student.entry_number);
  }
  // School B has only a draft: its students see nothing before finalization.
  const draftRead = await app.request('GET', '/panel-allocations/project/2026', {
    token: signStudentToken(data.students[SCHOOL_B][YEAR_2][0]) });
  assert.equal(draftRead.status, 404);
  // Roles that may not read project allocations are still denied.
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', { token: tok(P().projectA, { roles: ['HOD'] }) })).status, 403);
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', { token: tok(P().internshipA) })).status, 403);
});
