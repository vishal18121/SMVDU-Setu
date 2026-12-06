/**
 * REAL preservation suite: evaluation-allocation-management-v1, task 4.
 * Property 2: behavior that must NOT change when the allocation gaps are fixed.
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`
 * (all six migrations applied). All data is synthetic. Every test must PASS on
 * unfixed code.
 *
 * Not asserted here, because the planned fix changes them on purpose: the move
 * route (`PUT /panel-management/:kind/:year/assignments`), `expectedRevision`
 * on the Best Project PUT, and the file name inside the 503 messages.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/evaluationAllocation.preservation.postgres.test.js
 *
 * Tests share state and run in file order. fast-check is not a dependency, so the
 * "property" cases use a seeded PRNG (mulberry32) and fixed interleavings.
 *
 * Requirement ids: 3.1 role gates, 3.2 school/session isolation, 3.3 team
 * indivisibility, 3.4 panel rules and finalization, 3.5 student visibility,
 * 3.6 Best Project idempotency, 3.7 notifications and CSV, 3.8 mentor rules.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const DOMAIN = 'Alpha';
const CSV_HEADER = '"Panel ID","Panel Name","Faculty Members","Panel Chair","Student Name","Student Registration Number"';

let pool;
let app;
let data;
const state = { extrasA: [], extrasB: [] };

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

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
  for (const professor of [professors.projectA, professors.mentorA, ...state.extrasA,
    professors.projectB, professors.mentorB, ...state.extrasB]) {
    await addPanelFaculty(professor);
  }
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (professor_id) DO UPDATE SET domains = EXCLUDED.domains, school_name = EXCLUDED.school_name`,
    [professors.mentorB.professor_id, professors.mentorB.name_of_professor, SCHOOL_B, DOMAIN]);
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
const studentOf = (school, year, index) => data.students[school][year][index];

// "Done" (finalize) audience: every notification carries the CSV attachment, each
// recipient gets exactly one, the finalizing coordinator and each assigned faculty
// member are recipients, and each audience can open the CSV link.
async function assertDoneNotifications(fileId, { coordinator, faculty, batchFaculty }) {
  const rows = (await pool.query(
    `SELECT recipient_professor_id, recipient_student_entry_number, attachment_id, sender_professor_id
       FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED' AND attachment_id = $1`, [fileId])).rows;
  assert.ok(rows.length > 0);
  const keys = rows.map(r => r.recipient_professor_id ?? `S:${r.recipient_student_entry_number}`);
  assert.equal(new Set(keys).size, keys.length, 'exactly one notification per recipient');
  const professorIds = new Set(rows.map(r => r.recipient_professor_id).filter(Boolean));
  assert.ok(professorIds.has(coordinator.professor_id), 'finalizing coordinator is a recipient');
  for (const id of batchFaculty) assert.ok(professorIds.has(id), `assigned faculty ${id} is a recipient`);
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'
        AND attachment_id IS NULL AND sender_professor_id = $1`, [coordinator.professor_id]), 0);
  const student = rows.find(r => r.recipient_student_entry_number).recipient_student_entry_number;
  const studentRecord = Object.values(data.students).flatMap(byYear => Object.values(byYear).flat())
    .find(s => s.entry_number === student);
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(coordinator) })).status, 200, 'coordinator opens the CSV');
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(faculty) })).status, 200, 'faculty opens the CSV');
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: signStudentToken(studentRecord) })).status, 200, 'student opens the CSV');
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(state.extrasB[0]) })).status, 404, 'other-school faculty cannot');
}
const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;

const COORD_PERMISSIONS = ['MANAGE_PROJECT_TEAMS', 'ALLOCATE_PROJECT_MENTORS', 'MANAGE_INTERNSHIP_PANELS'];

function managerRoutes(kind, year) {
  return [
    ['GET', `/panel-management/${kind}/options?year=${year}`],
    ['GET', `/panel-management/${kind}?year=${year}`],
    ['POST', `/panel-management/${kind}/${year}/generate`, { facultyIds: ['X'], facultyPerPanel: 1 }],
    ['PUT', `/panel-management/${kind}/${year}`, { panels: [] }],
    ['POST', `/panel-management/${kind}/${year}/finalize`],
  ];
}

async function expectDenied(routes, token, label) {
  for (const [method, route, body] of routes) {
    const response = await app.request(method, route, { token, body });
    assert.equal(response.status, 403, `${label}: ${method} ${route} returned ${response.status}`);
  }
}

async function expectAllocationBatchSets(school, year, kind, expected) {
  const table = kind === 'project' ? 'project_panel_batches' : 'internship_panel_batches';
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.${table} WHERE school = $1 AND session_year = $2`,
    [school, String(year)]), expected);
}

function assertFacultyRules(batch, facultyPerPanel, facultyIds) {
  const seen = new Set();
  for (const panel of batch.panels) {
    assert.ok(panel.faculty.length >= facultyPerPanel && panel.faculty.length <= facultyPerPanel + 1,
      `panel ${panel.panelNumber} has ${panel.faculty.length} faculty`);
    assert.equal(panel.faculty.filter(member => member.isChair).length, 1, 'exactly one chair per panel');
    for (const member of panel.faculty) {
      assert.ok(!seen.has(member.professorId), 'a faculty member sits on one panel only');
      seen.add(member.professorId);
    }
  }
  assert.deepEqual([...seen].sort(), [...facultyIds].sort());
}

async function projectSnapshotInvariants(batchId) {
  const { rows: assignments } = await pool.query(
    `SELECT team_id::text, count(*)::int AS panels FROM public.project_panel_team_assignments
      WHERE batch_id = $1 GROUP BY team_id`, [batchId]);
  assert.ok(assignments.every(row => row.panels === 1), 'a team sits on exactly one panel');
  const { rows: split } = await pool.query(
    `SELECT team_id FROM public.project_panel_team_assignment_members
      WHERE batch_id = $1 GROUP BY team_id HAVING count(DISTINCT panel_id) > 1`, [batchId]);
  assert.equal(split.length, 0, 'no team is split across panels');
  const { rows: diff } = await pool.query(
    `SELECT 1 FROM (
        (SELECT panel_id, entry_number FROM public.project_panel_students WHERE batch_id = $1
         EXCEPT SELECT panel_id, entry_number FROM public.project_panel_team_assignment_members WHERE batch_id = $1)
        UNION ALL
        (SELECT panel_id, entry_number FROM public.project_panel_team_assignment_members WHERE batch_id = $1
         EXCEPT SELECT panel_id, entry_number FROM public.project_panel_students WHERE batch_id = $1)
      ) mismatch`, [batchId]);
  assert.equal(diff.length, 0, 'student rows equal the union of team members');
}

async function seedProjectTeams({ school, session, windowId, students, sizes }) {
  const teams = [];
  let cursor = 0;
  for (const size of sizes) {
    const members = students.slice(cursor, cursor + size);
    cursor += size;
    const team = await seedTeam(pool, { school, session, members });
    await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
    teams.push(team);
  }
  return teams;
}

// ── 3.1 role gates (before any data exists) ──────────────────────────────────

test('REAL 3.1: HOD, HOD+coordinator, missing permission, wrong role and students are denied on every Project panel manager route', { skip }, async () => {
  const routes = managerRoutes('project', 2026);
  await expectDenied(routes, tok(P().projectA, { roles: ['HOD'] }), 'HOD');
  await expectDenied(routes, tok(P().projectA, { roles: ['HOD', 'PROJECT_COORDINATOR'], permissions: COORD_PERMISSIONS }), 'HOD with coordinator role');
  await expectDenied(routes, tok(P().projectA, { permissions: [] }), 'no permission');
  await expectDenied(routes, tok(P().internshipA), 'Internship Coordinator');
  await expectDenied(routes, signStudentToken(studentOf(SCHOOL_A, YEAR_2, 0)), 'student');
  await expectAllocationBatchSets(SCHOOL_A, 2026, 'project', 0);
});

test('REAL 3.1: the same denials hold on every Internship panel manager route', { skip }, async () => {
  const routes = managerRoutes('internship', 2026);
  await expectDenied(routes, tok(P().internshipA, { roles: ['HOD'] }), 'HOD');
  await expectDenied(routes, tok(P().internshipA, { roles: ['HOD', 'INTERNSHIP_COORDINATOR'], permissions: COORD_PERMISSIONS }), 'HOD with coordinator role');
  await expectDenied(routes, tok(P().internshipA, { permissions: [] }), 'no permission');
  await expectDenied(routes, tok(P().projectA), 'Project Coordinator');
  await expectDenied(routes, signStudentToken(studentOf(SCHOOL_A, YEAR_2, 0)), 'student');
  await expectAllocationBatchSets(SCHOOL_A, 2026, 'internship', 0);
});

test('REAL 3.1/3.2: a coordinator without an assignment for the requested session is denied', { skip }, async () => {
  // Project Coordinator A is assigned for 2026 only; Internship Coordinator B for 2025 only.
  await expectDenied(managerRoutes('project', 2025), tok(P().projectA), 'projectA, session 2025');
  await expectDenied(managerRoutes('internship', 2026), tok(P().internshipB), 'internshipB, session 2026');
  const malformed = await app.request('GET', '/panel-management/project?year=26', { token: tok(P().projectA) });
  assert.equal(malformed.status, 400);
  const unknownKind = await app.request('GET', '/panel-management/other?year=2026', { token: tok(P().projectA) });
  assert.equal(unknownKind.status, 404);
});

test('REAL 3.1: HOD and other roles are denied on Best Project and mentor routes', { skip }, async () => {
  const best = [
    ['GET', '/project-mentor/2026/best-projects'],
    ['PUT', '/project-mentor/2026/best-projects', { teamIds: [] }],
  ];
  await expectDenied(best, tok(P().projectA, { roles: ['HOD'] }), 'HOD');
  await expectDenied(best, tok(P().projectA, { roles: ['HOD', 'PROJECT_COORDINATOR'], permissions: COORD_PERMISSIONS }), 'HOD with coordinator role');
  await expectDenied(best, tok(P().projectA, { permissions: [] }), 'no permission');
  await expectDenied(best, tok(P().internshipA), 'Internship Coordinator');
  await expectDenied(best, signStudentToken(studentOf(SCHOOL_A, YEAR_2, 0)), 'student');
  await expectDenied([['GET', '/project-mentor/2025/best-projects'], ['PUT', '/project-mentor/2025/best-projects', { teamIds: [] }]],
    tok(P().projectA), 'projectA, session 2025');

  const mentorWrite = [['POST', '/project-mentor/2026/execute'], ['POST', '/project-mentor/2026/publish']];
  await expectDenied(mentorWrite, tok(P().projectA, { roles: ['HOD'] }), 'HOD');
  await expectDenied(mentorWrite, tok(P().projectA, { permissions: [] }), 'no permission');
  await expectDenied(mentorWrite, tok(P().internshipA), 'Internship Coordinator');
  await expectDenied([['POST', '/project-mentor/2025/execute']], tok(P().projectA), 'projectA, session 2025');
  await expectDenied([['POST', '/project-mentor/2026/preview']], tok(P().internshipA), 'Internship Coordinator preview');
});

// ── 3.4 Internship generation validation and rules ───────────────────────────

test('REAL 3.4: Internship generation rejects bad input and leaves no batch behind', { skip }, async () => {
  const token = tok(P().internshipA);
  const ids = [P().internshipA, P().projectA, P().mentorA, ...state.extrasA].map(p => p.professor_id);
  state.facultyA = ids;
  const bad = [
    { facultyIds: ids, facultyPerPanel: 0 },
    { facultyIds: ids, facultyPerPanel: 1.5 },
    { facultyIds: [ids[0], ids[0]], facultyPerPanel: 1 },
    { facultyIds: [ids[0], 7], facultyPerPanel: 1 },
    { facultyIds: ids.slice(0, 1), facultyPerPanel: 2 },
    { facultyIds: [ids[0], P().internshipB.professor_id], facultyPerPanel: 1 },
  ];
  for (const body of bad) {
    const response = await app.request('POST', '/panel-management/internship/2026/generate', { token, body });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  await expectAllocationBatchSets(SCHOOL_A, 2026, 'internship', 0);
});

test('REAL 3.4/3.2: Internship generation places every school student of the year round-robin; second generation is refused', { skip }, async () => {
  const token = tok(P().internshipA);
  const ids = state.facultyA.slice(0, 5);
  const response = await app.request('POST', '/panel-management/internship/2026/generate', {
    token, body: { facultyIds: ids, facultyPerPanel: 2 },
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const batch = response.body.data;
  state.internshipA = batch;
  assert.equal(batch.status, 'DRAFT');
  assert.equal(batch.panels.length, 2, 'floor(5 / 2) panels');
  assert.deepEqual(batch.panels.map(panel => panel.faculty.map(m => m.professorId)),
    [[ids[0], ids[1], ids[4]], [ids[2], ids[3]]], 'leftover faculty goes to panel 1 first');
  assert.ok(batch.panels.every(panel => panel.faculty[0].isChair), 'first member is the chair');
  assertFacultyRules(batch, 2, ids);

  const students = data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number);
  batch.panels.forEach((panel, panelIndex) => {
    assert.deepEqual(panel.students.map(s => s.entryNumber),
      students.filter((_, index) => index % 2 === panelIndex), 'student i goes to panel i % panelCount');
  });
  // UR-1 option 1: no submission is required (no Form-I submissions exist here).
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_submission_form1'), 0);
  assert.equal(batch.stats.studentCount, 10);
  // Only the school's students of year 2026: none of the 2025 or school B students.
  const placed = (await pool.query(
    `SELECT DISTINCT student.school, student.year FROM public.internship_panel_students s
       JOIN public.student_login student ON student.entry_number = s.entry_number WHERE s.batch_id = $1`, [batch.id])).rows;
  assert.deepEqual(placed.map(row => [row.school, row.year]), [[SCHOOL_A, YEAR_2]]);

  const again = await app.request('POST', '/panel-management/internship/2026/generate', {
    token, body: { facultyIds: ids, facultyPerPanel: 2 },
  });
  assert.equal(again.status, 409);
  await expectAllocationBatchSets(SCHOOL_A, 2026, 'internship', 1);
});

test('REAL 3.4: Internship faculty edits keep panel count, faculty limits, one chair and school boundary', { skip }, async () => {
  const token = tok(P().internshipA);
  const toBody = batch => batch.panels.map(panel => ({
    panelNumber: panel.panelNumber,
    faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
  }));
  const original = toBody(state.internshipA);
  const put = body => app.request('PUT', '/panel-management/internship/2026', { token, body: { panels: body } });
  const clone = () => JSON.parse(JSON.stringify(original));

  assert.equal((await put(original.slice(0, 1))).status, 400, 'panel count cannot change');
  const twoChairs = clone(); twoChairs[0].faculty[1].isChair = true;
  assert.equal((await put(twoChairs)).status, 400, 'exactly one chair');
  const noChair = clone(); noChair[1].faculty.forEach(m => { m.isChair = false; });
  assert.equal((await put(noChair)).status, 400);
  const tooMany = clone(); tooMany[0].faculty.push(tooMany[1].faculty.pop());
  tooMany[0].faculty.push({ professorId: state.facultyA[5], isChair: false });
  assert.equal((await put(tooMany)).status, 400, 'more than facultyPerPanel + 1');
  const tooFew = clone(); tooFew[1].faculty.pop();
  assert.equal((await put(tooFew)).status, 400, 'fewer than facultyPerPanel');
  const duplicate = clone(); duplicate[1].faculty[1].professorId = duplicate[0].faculty[0].professorId;
  assert.equal((await put(duplicate)).status, 400, 'one panel per faculty member');
  const foreign = clone(); foreign[1].faculty[1].professorId = P().internshipB.professor_id;
  assert.equal((await put(foreign)).status, 400, 'other-school faculty refused');

  const unchanged = await app.request('GET', '/panel-management/internship?year=2026', { token });
  assert.deepEqual(toBody(unchanged.body.data), original, 'rejected edits change nothing');

  const swapped = clone();
  swapped[1].faculty = [{ professorId: swapped[1].faculty[1].professorId, isChair: true },
    { professorId: swapped[1].faculty[0].professorId, isChair: false }];
  const ok = await put(swapped);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.data.panels[1].chairProfessorId, swapped[1].faculty[0].professorId);
  assert.deepEqual(ok.body.data.panels.map(p => p.students.map(s => s.entryNumber)),
    state.internshipA.panels.map(p => p.students.map(s => s.entryNumber)), 'students unchanged by faculty edits');
});

// ── 3.5 isolation reads before finalization ──────────────────────────────────

test('REAL 3.2/3.5: other coordinators cannot see the draft; students see nothing before finalization', { skip }, async () => {
  const other = await app.request('GET', '/panel-management/internship?year=2025', { token: tok(P().internshipB) });
  assert.equal(other.status, 200);
  assert.equal(other.body.data, null, 'school B sees no batch of school A');
  const draftRead = await app.request('GET', '/panel-allocations/internship/2026', { token: tok(P().internshipA) });
  assert.equal(draftRead.status, 404, 'drafts are not allocations');
  const studentRead = await app.request('GET', '/panel-allocations/internship/2026', {
    token: signStudentToken(studentOf(SCHOOL_A, YEAR_2, 0)) });
  assert.equal(studentRead.status, 404);
});

// ── 3.4/3.7 Internship finalization ──────────────────────────────────────────

test('REAL 3.4/3.7: Internship finalization writes the CSV, notifies, and locks the batch', { skip }, async () => {
  const token = tok(P().internshipA);
  const response = await app.request('POST', '/panel-management/internship/2026/finalize', { token });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const { fileId, fileName, downloadUrl, notificationCount } = response.body;
  assert.equal(fileName, 'internship_panel_allocations_2026.csv');
  assert.equal(downloadUrl, `/api/panel-files/${fileId}`);

  const notifications = (await pool.query(
    `SELECT recipient_professor_id, recipient_student_entry_number FROM public.notifications
      WHERE notification_type = 'PANEL_FINALIZED' AND attachment_id = $1`, [fileId])).rows;
  assert.equal(notifications.length, notificationCount);
  const studentRecipients = notifications.filter(n => n.recipient_student_entry_number).map(n => n.recipient_student_entry_number).sort();
  assert.deepEqual(studentRecipients, data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number).sort(),
    'one notification per assigned student');
  const professorRecipients = new Set(notifications.filter(n => n.recipient_professor_id).map(n => n.recipient_professor_id));
  for (const professor of [P().internshipA, P().projectA, P().mentorA, ...state.extrasA]) {
    assert.ok(professorRecipients.has(professor.professor_id), `${professor.professor_id} notified`);
  }
  assert.ok(![...professorRecipients].includes(P().internshipB.professor_id), 'other school not notified');
  await assertDoneNotifications(fileId, { coordinator: P().internshipA, faculty: state.extrasA[0], batchFaculty: state.facultyA });

  const csv = await app.request('GET', `/panel-files/${fileId}`, { token });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv/);
  const lines = csv.body.split('\r\n');
  assert.equal(lines[0], CSV_HEADER);
  assert.equal(lines.at(-1), '');
  assert.equal(lines.length, 1 + 10 + 1, 'header, one row per student, trailing newline');
  for (const student of data.students[SCHOOL_A][YEAR_2]) assert.ok(csv.body.includes(`"${student.entry_number}"`));

  const beforeRepeat = await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`);
  assert.equal((await app.request('POST', '/panel-management/internship/2026/finalize', { token })).status, 409);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`),
    beforeRepeat, 'a refused repeat finalize adds no notifications');
  assert.equal((await app.request('PUT', '/panel-management/internship/2026', { token, body: { panels: [] } })).status, 404,
    'finalized batches are not editable');
  assert.equal((await app.request('POST', '/panel-management/internship/2026/generate', {
    token, body: { facultyIds: state.facultyA.slice(0, 2), facultyPerPanel: 1 } })).status, 409);
  const audit = await count(
    `SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE panel_kind = 'INTERNSHIP' AND school = $1 AND action = ANY($2)`,
    [SCHOOL_A, ['GENERATE', 'UPDATE', 'FINALIZE']]);
  assert.equal(audit, 3);
  state.internshipFile = fileId;
});

test('REAL 3.2/3.5: file and allocation reads are limited to the right school, role and student', { skip }, async () => {
  const fileId = state.internshipFile;
  const member = state.internshipA.panels[0].students[0].entryNumber;
  const memberStudent = data.students[SCHOOL_A][YEAR_2].find(s => s.entry_number === member);
  const nonMember = studentOf(SCHOOL_A, YEAR_1, 0);

  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(P().internshipB) })).status, 404);
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(P().projectA) })).status, 404);
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(P().internshipA, { roles: ['HOD'] }) })).status, 403);
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: signStudentToken(nonMember) })).status, 404);
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: signStudentToken(memberStudent) })).status, 200);
  assert.equal((await app.request('GET', '/panel-files/abc', { token: tok(P().internshipA) })).status, 400);

  const own = await app.request('GET', '/panel-allocations/internship/2026', { token: signStudentToken(memberStudent) });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.panels.length, 1, 'a student sees only the own panel');
  assert.ok(own.body.data.panels[0].students.some(s => s.entryNumber === member));
  assert.equal((await app.request('GET', '/panel-allocations/internship/2026', { token: signStudentToken(nonMember) })).status, 404);
  assert.equal((await app.request('GET', '/panel-allocations/internship/2026', {
    token: signStudentToken(studentOf(SCHOOL_B, YEAR_2, 0)) })).status, 404, 'other school student');
  const manager = await app.request('GET', '/panel-allocations/internship/2026', { token: tok(P().internshipA) });
  assert.equal(manager.status, 200);
  assert.equal(manager.body.data.panels.length, 2);
  assert.equal((await app.request('GET', '/panel-allocations/internship/2026', { token: tok(P().internshipB) })).status, 403);
});

test('REAL 3.4/3.5: concurrent Internship generation for school B yields one batch; students round-robin over three panels', { skip }, async () => {
  const token = tok(P().internshipB);
  const ids = [P().internshipB, P().projectB, P().mentorB].map(p => p.professor_id);
  const body = { facultyIds: ids, facultyPerPanel: 1 };
  const results = await Promise.all([1, 2, 3].map(() =>
    app.request('POST', '/panel-management/internship/2025/generate', { token, body })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409, 409]);
  await expectAllocationBatchSets(SCHOOL_B, 2025, 'internship', 1);
  const batch = results.find(r => r.status === 201).body.data;
  assert.equal(batch.panels.length, 3);
  assertFacultyRules(batch, 1, ids);
  const students = data.students[SCHOOL_B][YEAR_1].map(s => s.entry_number);
  batch.panels.forEach((panel, index) => {
    assert.deepEqual(panel.students.map(s => s.entryNumber), students.filter((_, i) => i % 3 === index));
  });
  const sizes = batch.panels.map(p => p.students.length);
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
  const duplicates = await count(
    `SELECT count(*)::int AS n FROM (SELECT entry_number FROM public.internship_panel_students
       GROUP BY batch_id, entry_number HAVING count(*) > 1) d`);
  assert.equal(duplicates, 0, 'a student sits on one panel per batch');
});

test('REAL 2.17: a forced notification failure rolls the Done (finalize) action back completely', { skip }, async () => {
  await pool.query(`CREATE OR REPLACE FUNCTION public.e2e_fail_panel_notification() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'forced notification failure'; END; $$ LANGUAGE plpgsql`);
  await pool.query(`CREATE TRIGGER e2e_fail_panel_notification BEFORE INSERT ON public.notifications
    FOR EACH ROW WHEN (NEW.notification_type = 'PANEL_FINALIZED') EXECUTE FUNCTION public.e2e_fail_panel_notification()`);
  try {
    const response = await app.request('POST', '/panel-management/internship/2025/finalize', { token: tok(P().internshipB) });
    assert.equal(response.status, 500, JSON.stringify(response.body));
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS e2e_fail_panel_notification ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.e2e_fail_panel_notification()');
  }
  const { rows: [batch] } = await pool.query(
    `SELECT status, allocation_file_id FROM public.internship_panel_batches WHERE school = $1 AND session_year = '2025'`, [SCHOOL_B]);
  assert.equal(batch.status, 'DRAFT');
  assert.equal(batch.allocation_file_id, null);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_allocation_files WHERE school = $1`, [SCHOOL_B]), 0);
});

// ── 3.4 Project generation: window rules ─────────────────────────────────────

test('REAL 3.4: Project generation is refused without a closed Form-I window, then while one is still open', { skip }, async () => {
  const token = tok(P().projectB);
  const body = { facultyIds: [P().projectB.professor_id, P().mentorB.professor_id], facultyPerPanel: 1 };
  const none = await app.request('POST', '/panel-management/project/2026/generate', { token, body });
  assert.equal(none.status, 409, JSON.stringify(none.body));
  assert.match(none.body.error, /window has closed/);

  state.openWindowB = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2099-12-31',
  });
  const open = await app.request('POST', '/panel-management/project/2026/generate', { token, body });
  assert.equal(open.status, 409, JSON.stringify(open.body));
  assert.match(open.body.error, /must be closed/);
  await expectAllocationBatchSets(SCHOOL_B, 2026, 'project', 0);
});

// ── 3.3/3.4 Project generation, teams stay whole ─────────────────────────────

test('REAL 3.3/3.4: Project teams of one to three members stay whole, round-robin over panels, leftover faculty to panel 1', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const teams = await seedProjectTeams({
    school: SCHOOL_A, session: YEAR_2, windowId, students: data.students[SCHOOL_A][YEAR_2].slice(0, 9), sizes: [3, 2, 1, 2, 1],
  });
  state.teamsA = teams;
  const token = tok(P().projectA);
  const ids = [P().projectA, P().mentorA, ...state.extrasA].map(p => p.professor_id);

  const invalid = await app.request('POST', '/panel-management/project/2026/generate', {
    token, body: { facultyIds: [ids[0], P().projectB.professor_id], facultyPerPanel: 1 } });
  assert.equal(invalid.status, 400, 'faculty must come from the school panel list');
  await expectAllocationBatchSets(SCHOOL_A, 2026, 'project', 0);

  const response = await app.request('POST', '/panel-management/project/2026/generate', {
    token, body: { facultyIds: ids, facultyPerPanel: 2 } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const batch = response.body.data;
  state.projectA = batch;
  assert.equal(batch.projectTeamAllocationEnabled, true);
  assert.equal(batch.panels.length, 2);
  assert.deepEqual(batch.panels.map(panel => panel.faculty.map(m => m.professorId)),
    [[ids[0], ids[1], ids[4]], [ids[2], ids[3]]]);
  assertFacultyRules(batch, 2, ids);

  batch.panels.forEach((panel, panelIndex) => {
    const expected = teams.filter((_, index) => index % 2 === panelIndex);
    assert.deepEqual(panel.teams.map(t => t.teamId), expected.map(t => String(t.id)), 'team i goes to panel i % panelCount');
    for (const team of panel.teams) {
      const source = teams.find(t => String(t.id) === team.teamId);
      assert.deepEqual(team.members.map(m => m.entryNumber), source.members.map(m => m.entry_number), 'a team is never split');
    }
    assert.deepEqual(panel.students.map(s => s.entryNumber),
      panel.teams.flatMap(team => team.members.map(m => m.entryNumber)));
  });
  assert.equal(batch.stats.studentCount, 9);
  await projectSnapshotInvariants(batch.id);

  assert.equal((await app.request('POST', '/panel-management/project/2026/generate', {
    token, body: { facultyIds: ids, facultyPerPanel: 2 } })).status, 409, 'second generation refused');
});

test('REAL 3.3/3.4 (seeded property): random team sizes and panel counts never split a team', { skip }, async () => {
  const random = mulberry32(20261202);
  const students = data.students[SCHOOL_B][YEAR_1];
  const sizes = [];
  let total = 0;
  while (total < students.length) {
    const size = Math.min(1 + Math.floor(random() * 3), students.length - total);
    sizes.push(size);
    total += size;
  }
  const windowId = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: YEAR_1, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const teams = await seedProjectTeams({ school: SCHOOL_B, session: YEAR_1, windowId, students, sizes });
  const ids = [P().projectB, P().mentorB, ...state.extrasB].map(p => p.professor_id);
  const facultyPerPanel = 1 + Math.floor(random() * 2);
  const token = tok(P().projectB);
  const response = await app.request('POST', '/panel-management/project/2025/generate', {
    token, body: { facultyIds: ids, facultyPerPanel } });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  const batch = response.body.data;
  state.projectB = batch;
  assert.equal(batch.panels.length, Math.floor(ids.length / facultyPerPanel));
  assertFacultyRules(batch, facultyPerPanel, ids);
  const seenTeams = batch.panels.flatMap(panel => panel.teams.map(t => t.teamId));
  assert.deepEqual([...seenTeams].sort(), teams.map(t => String(t.id)).sort(), 'every team on exactly one panel');
  for (const panel of batch.panels) {
    for (const team of panel.teams) {
      const source = teams.find(t => String(t.id) === team.teamId);
      assert.equal(team.members.length, source.members.length);
    }
  }
  assert.equal(batch.stats.studentCount, students.length);
  await projectSnapshotInvariants(batch.id);
  state.projectBSizes = sizes;
});

test('REAL 3.2/3.5: Project drafts are invisible across schools and to students', { skip }, async () => {
  const otherSchool = await app.request('GET', '/panel-management/project?year=2026', { token: tok(P().projectB) });
  assert.equal(otherSchool.body.data, null, 'school B has no 2026 batch and cannot read school A');
  const member = studentOf(SCHOOL_A, YEAR_2, 0);
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', { token: signStudentToken(member) })).status, 404);
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', { token: tok(P().projectA) })).status, 404);
  const options = await app.request('GET', '/panel-management/project/options?year=2026', { token: tok(P().projectA) });
  assert.equal(options.status, 200);
  assert.ok(options.body.data.faculty.every(f => f.school === SCHOOL_A));
  assert.ok(options.body.data.teams.every(t => state.teamsA.some(x => String(x.id) === t.teamId)));
});

test('REAL 3.4/3.7: Project finalization validates the snapshot, writes the CSV and notifies team members', { skip }, async () => {
  const token = tok(P().projectA);
  const response = await app.request('POST', '/panel-management/project/2026/finalize', { token });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const { fileId, fileName } = response.body;
  assert.equal(fileName, 'project_panel_allocations_2026.csv');
  const studentRecipients = (await pool.query(
    `SELECT recipient_student_entry_number AS e FROM public.notifications
      WHERE notification_type = 'PANEL_FINALIZED' AND attachment_id = $1 AND recipient_student_entry_number IS NOT NULL ORDER BY 1`,
    [fileId])).rows.map(r => r.e);
  const members = state.teamsA.flatMap(team => team.members.map(m => m.entry_number)).sort();
  assert.deepEqual(studentRecipients, members, 'team members are the student recipients');
  assert.equal(response.body.notificationCount, await count(
    `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED' AND attachment_id = $1`, [fileId]));

  const csv = await app.request('GET', `/panel-files/${fileId}`, { token });
  assert.equal(csv.status, 200);
  const lines = csv.body.split('\r\n');
  assert.equal(lines[0], CSV_HEADER);
  assert.equal(lines.length, 1 + 9 + 1);
  for (const entry of members) assert.ok(csv.body.includes(`"${entry}"`));
  await assertDoneNotifications(fileId, { coordinator: P().projectA, faculty: state.extrasA[0], batchFaculty: [P().projectA, P().mentorA, ...state.extrasA].map(p => p.professor_id) });
  const beforeRepeat = await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`);
  assert.equal((await app.request('POST', '/panel-management/project/2026/finalize', { token })).status, 409);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`),
    beforeRepeat, 'a refused repeat finalize adds no notifications');
  assert.equal((await app.request('GET', `/panel-files/${fileId}`, { token: tok(P().projectB) })).status, 404);
  await projectSnapshotInvariants(state.projectA.id);

  const memberStudent = state.teamsA[1].members[0];
  const own = await app.request('GET', '/panel-allocations/project/2026', { token: signStudentToken(memberStudent) });
  assert.equal(own.status, 200);
  assert.equal(own.body.data.panels.length, 1);
  assert.ok(own.body.data.panels[0].teams.some(t => t.teamId === String(state.teamsA[1].id)));
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', {
    token: signStudentToken(studentOf(SCHOOL_A, YEAR_2, 9)) })).status, 404, 'a student without a team has no panel');
  assert.equal((await app.request('GET', '/panel-allocations/project/2026', {
    token: signStudentToken(studentOf(SCHOOL_B, YEAR_2, 0)) })).status, 404);
});

test('REAL 3.4: a Project batch with an inconsistent snapshot cannot be finalized', { skip }, async () => {
  // School B 2025 draft: remove one student row so the student rows no longer match the team members.
  const batchId = state.projectB.id;
  const { rows: [victim] } = await pool.query(
    `SELECT id, panel_id, entry_number, student_order FROM public.project_panel_students WHERE batch_id = $1 ORDER BY id LIMIT 1`, [batchId]);
  await pool.query('DELETE FROM public.project_panel_students WHERE id = $1', [victim.id]);
  const response = await app.request('POST', '/panel-management/project/2025/finalize', { token: tok(P().projectB) });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.match(response.body.error, /incomplete or inconsistent/);
  const { rows: [batch] } = await pool.query('SELECT status FROM public.project_panel_batches WHERE id = $1', [batchId]);
  assert.equal(batch.status, 'DRAFT');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'
    AND attachment_id IN (SELECT id FROM public.panel_allocation_files WHERE school = $1)`, [SCHOOL_B]), 0);
  await pool.query(
    'INSERT INTO public.project_panel_students (batch_id, panel_id, entry_number, student_order) VALUES ($1, $2, $3, $4)',
    [batchId, victim.panel_id, victim.entry_number, victim.student_order]);
  const retry = await app.request('POST', '/panel-management/project/2025/finalize', { token: tok(P().projectB) });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
});

// ── 3.6 Best Project ─────────────────────────────────────────────────────────

test('REAL 3.2/3.6: Best Project lists only allocated teams of the coordinator school and session', { skip }, async () => {
  await seedAllocation(pool, {
    school: SCHOOL_A, session: YEAR_2, executedBy: P().projectA.professor_id,
    // At most four ALLOCATED teams per professor and school (guard from 20261202_003).
    assignments: state.teamsA.map((team, index) => ({
      teamId: team.id,
      professorId: index < 4 ? P().mentorA.professor_id : state.extrasA[0].professor_id,
    })),
  });
  await pool.query(
    `UPDATE public.project_submission_form1 SET submission_status = 'ALLOCATED' WHERE team_id = ANY($1::bigint[])`,
    [state.teamsA.map(team => team.id)]);
  // A submitted (not allocated) team of the same school and session.
  const windowId = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  [state.pendingTeam] = await seedProjectTeams({
    school: SCHOOL_A, session: YEAR_2, windowId, students: [studentOf(SCHOOL_A, YEAR_2, 9)], sizes: [1] });

  const own = await app.request('GET', '/project-mentor/2026/best-projects', { token: tok(P().projectA) });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.data.map(row => row.team_id).sort(), state.teamsA.map(t => String(t.id)).sort());
  assert.deepEqual(own.body.selectedTeamIds, []);
  assert.equal(own.body.revision, '0');

  const other = await app.request('GET', '/project-mentor/2026/best-projects', { token: tok(P().projectB) });
  assert.equal(other.status, 200);
  assert.ok(other.body.data.every(row => !state.teamsA.some(t => String(t.id) === row.team_id)), 'school B sees no school A team');
});

test('REAL 3.2/3.6: invalid and foreign team selections are rejected and change nothing', { skip }, async () => {
  const [t1] = state.teamsA;
  const tokenA = tok(P().projectA);
  for (const teamIds of [undefined, 'abc', [0], [-1], ['x'], [String(t1.id), String(t1.id)], [1.5]]) {
    const response = await app.request('PUT', '/project-mentor/2026/best-projects', { token: tokenA, body: { teamIds } });
    assert.equal(response.status, 400, JSON.stringify(teamIds));
  }
  const notAllocated = await app.request('PUT', '/project-mentor/2026/best-projects', {
    token: tokenA, body: { teamIds: [String(state.pendingTeam.id)] } });
  assert.equal(notAllocated.status, 400);
  const foreign = await app.request('PUT', '/project-mentor/2026/best-projects', {
    token: tok(P().projectB), body: { teamIds: [String(t1.id)] } });
  assert.equal(foreign.status, 400, 'school B cannot select a school A team');
  const bad = await app.request('PUT', '/project-mentor/abcd/best-projects', { token: tokenA, body: { teamIds: [] } });
  assert.equal(bad.status, 400);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_best_project_selections'), 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_best_project_sets'), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'BEST_PROJECTS_SELECTED'`), 0);
});

test('REAL 3.6: an unchanged set keeps the revision and sends no notification; a changed set bumps it and notifies once per student', { skip }, async () => {
  const [t1, t2] = state.teamsA;
  const token = tok(P().projectA);
  const put = teamIds => app.request('PUT', '/project-mentor/2026/best-projects', { token, body: { teamIds } });
  const notificationCount = () => count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'BEST_PROJECTS_SELECTED'`);
  const schoolStudents = data.students[SCHOOL_A][YEAR_2].length;

  const first = await put([String(t1.id)]);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body, { success: true, selectedTeamIds: [String(t1.id)], revision: '1', notifiedCount: schoolStudents });
  assert.equal(await notificationCount(), schoolStudents);

  const same = await put([String(t1.id)]);
  assert.deepEqual(same.body, { success: true, selectedTeamIds: [String(t1.id)], revision: '1', notifiedCount: 0 });
  assert.equal(await notificationCount(), schoolStudents, 'no new notification');

  const changed = await put([String(t2.id), String(t1.id)]);
  assert.equal(changed.body.revision, '2');
  assert.equal(changed.body.notifiedCount, schoolStudents);
  assert.deepEqual(changed.body.selectedTeamIds, [String(t1.id), String(t2.id)].sort((a, b) => Number(a) - Number(b)));
  assert.equal(await notificationCount(), 2 * schoolStudents);

  const recipients = (await pool.query(
    `SELECT DISTINCT student.school, student.year FROM public.notifications n
       JOIN public.student_login student ON student.entry_number = n.recipient_student_entry_number
      WHERE n.notification_type = 'BEST_PROJECTS_SELECTED'`)).rows;
  assert.deepEqual(recipients.map(r => [r.school, r.year]), [[SCHOOL_A, YEAR_2]], 'only the school and year students are notified');

  const read = await app.request('GET', '/project-mentor/2026/best-projects', { token });
  assert.equal(read.body.revision, '2');
  assert.deepEqual(read.body.selectedTeamIds, changed.body.selectedTeamIds);
});

test('REAL 3.5: students see only selections of their own school and session year', { skip }, async () => {
  const own = await app.request('GET', '/student/best-projects', { token: signStudentToken(studentOf(SCHOOL_A, YEAR_2, 9)) });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.data.map(row => row.team_id).sort(),
    state.teamsA.slice(0, 2).map(t => String(t.id)).sort());
  assert.ok(own.body.data.every(row => row.academic_session === 2026));
  for (const student of [studentOf(SCHOOL_A, YEAR_1, 0), studentOf(SCHOOL_B, YEAR_2, 0), studentOf(SCHOOL_B, YEAR_1, 0)]) {
    const response = await app.request('GET', '/student/best-projects', { token: signStudentToken(student) });
    assert.equal(response.status, 200);
    assert.deepEqual(response.body.data, [], `${student.entry_number} sees nothing`);
  }
  const professor = await app.request('GET', '/student/best-projects', { token: tok(P().projectA) });
  assert.equal(professor.status, 403);
});

test('REAL 3.6 (seeded property): concurrent replacements serialize; one notification per student per revision', { skip }, async () => {
  const random = mulberry32(424242);
  const ids = state.teamsA.map(team => String(team.id));
  const requests = Array.from({ length: 6 }, () => {
    const subset = ids.filter(() => random() < 0.5);
    return subset;
  });
  const token = tok(P().projectA);
  const results = await Promise.all(requests.map(teamIds =>
    app.request('PUT', '/project-mentor/2026/best-projects', { token, body: { teamIds } })));
  assert.ok(results.every(r => r.status === 200), JSON.stringify(results.map(r => r.status)));
  const read = await app.request('GET', '/project-mentor/2026/best-projects', { token });
  const sorted = subset => [...subset].sort((a, b) => Number(a) - Number(b));
  assert.ok(requests.some(teamIds => JSON.stringify(sorted(teamIds)) === JSON.stringify(read.body.selectedTeamIds)),
    'the final set equals one of the requested sets');
  const revision = Number(read.body.revision);
  assert.ok(revision >= 2 && revision <= 2 + requests.length);
  const total = await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'BEST_PROJECTS_SELECTED'`);
  assert.equal(total, revision * data.students[SCHOOL_A][YEAR_2].length, 'one notification per student per revision');
  const maxRevisionRows = await count('SELECT revision::int AS n FROM public.project_best_project_sets');
  assert.equal(maxRevisionRows, revision);
});

test('REAL 3.6: clearing the selection is a change; the empty set is then unchanged', { skip }, async () => {
  const token = tok(P().projectA);
  const before = Number((await app.request('GET', '/project-mentor/2026/best-projects', { token })).body.revision);
  const cleared = await app.request('PUT', '/project-mentor/2026/best-projects', { token, body: { teamIds: [] } });
  assert.equal(cleared.status, 200);
  const afterClear = Number(cleared.body.revision);
  assert.ok(afterClear === before || afterClear === before + 1);
  const again = await app.request('PUT', '/project-mentor/2026/best-projects', { token, body: { teamIds: [] } });
  assert.equal(again.body.revision, String(afterClear));
  assert.equal(again.body.notifiedCount, 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_best_project_selections'), 0);
});

// ── 3.8 Mentor allocation rules ──────────────────────────────────────────────

test('REAL 3.8: first come first served, four-team cap, preference-only, domain match (case-insensitive) and waitlist', { skip }, async () => {
  const mentorId = P().mentorB.professor_id;
  const students = data.students[SCHOOL_B][YEAR_2];
  const specs = [
    { prefs: [], domain: DOMAIN },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: DOMAIN },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: DOMAIN },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: 'ALPHA' },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: DOMAIN },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: DOMAIN },
    { prefs: [{ professorId: mentorId, rank: 1 }], domain: 'Beta' },
  ];
  const teams = [];
  for (const [index, spec] of specs.entries()) {
    const team = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: [students[index]] });
    await seedProjectForm1(pool, { team, windowId: state.openWindowB, domain: spec.domain });
    await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
      [team.id, JSON.stringify(spec.prefs)]);
    teams.push(team);
  }
  state.teamsB = teams;

  const response = await app.request('POST', '/project-mentor/2026/execute', { token: tok(P().projectB) });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.deepEqual(response.body.counts, { allocated: 4, waitlisted: 3 });
  assert.deepEqual(response.body.data.map(row => row.fifoOrder), [1, 2, 3, 4, 5, 6, 7]);

  const { rows } = await pool.query(
    `SELECT team_id::text, status, professor_id, preference_rank FROM public.project_mentor_assignments
      WHERE school = $1 AND academic_session = $2 ORDER BY team_id`, [SCHOOL_B, YEAR_2]);
  assert.equal(rows.length, teams.length, 'one assignment per team');
  const byTeam = new Map(rows.map(row => [row.team_id, row]));
  const status = index => byTeam.get(String(teams[index].id));
  assert.equal(status(0).status, 'WAITLISTED', 'no preference means no assignment even with free capacity');
  assert.equal(status(0).professor_id, null);
  for (const index of [1, 2, 3, 4]) {
    assert.equal(status(index).status, 'ALLOCATED', `team ${index} is first come, first served`);
    assert.equal(status(index).professor_id, mentorId);
    assert.equal(status(index).preference_rank, 1);
  }
  assert.equal(status(5).status, 'WAITLISTED', 'the fifth team exceeds the four-team cap');
  assert.equal(status(6).status, 'WAITLISTED', 'an incompatible domain is never allocated');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_assignments
    WHERE professor_id = $1 AND status = 'ALLOCATED'`, [mentorId]), 4);

  const { rows: form1 } = await pool.query(
    `SELECT team_id::text, submission_status FROM public.project_submission_form1 WHERE team_id = ANY($1::bigint[])`,
    [teams.map(t => t.id)]);
  assert.deepEqual(form1.filter(r => r.submission_status === 'ALLOCATED').length, 4);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs
    WHERE school = $1 AND academic_session = $2`, [SCHOOL_B, YEAR_2]), 1);
});

test('REAL 3.2/3.8: a second execution is refused; another school and another session are untouched', { skip }, async () => {
  const again = await app.request('POST', '/project-mentor/2026/execute', { token: tok(P().projectB) });
  assert.equal(again.status, 409);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1 AND academic_session = $2',
    [SCHOOL_B, YEAR_2]), 1);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1 AND academic_session = $2',
    [SCHOOL_B, YEAR_1]), 0);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_assignments WHERE school = $1', [SCHOOL_A]),
    state.teamsA.length, 'school A assignments come only from its own seeded run');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1`, [SCHOOL_A]), 1);
  // The session 2025 Project team of school B (panel scenario) has no assignment: execution is per session.
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_assignments WHERE academic_session = $1`, [YEAR_1]), 0);
});

// ── 3.9 database untouched outside the test database ─────────────────────────

test('REAL 3.9: every query ran against the test database only', { skip }, async () => {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME);
  } finally {
    client.release();
  }
});
