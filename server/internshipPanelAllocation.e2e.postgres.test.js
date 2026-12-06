/**
 * REAL PostgreSQL end-to-end suite: evaluation-allocation-management-v1, task 8.1.
 * Internship panel allocation: eligibility (UR-1 option 1, prefix rule), manual
 * moves (UR-2 no cap, UR-3 DRAFT only, audited), concurrency, rollback.
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/internshipPanelAllocation.e2e.postgres.test.js
 *
 * Tests share state and run in file order.
 *
 * Form-I / Form-II submission and attendance CSV paths are not exercised here;
 * they are covered by the existing REAL suites (see the task report) and no code
 * on those paths is touched by the move route.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, collegeEmailFor, connectGuarded,
  createGuardedPool, e2eEnabled, resetData, seedBaseData, signProfessorToken,
  signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const MOVE_URL = '/panel-management/internship/2026/assignments';
const COORD_PERMISSIONS = ['MANAGE_PROJECT_TEAMS', 'ALLOCATE_PROJECT_MENTORS', 'MANAGE_INTERNSHIP_PANELS'];
const WRONG_PREFIX = '25SA901'; // school A, year column 2026, prefix 25
const PREFIX_MATCH_OLD_YEAR = '26SA950'; // school A, year column 2025, prefix 26

let pool;
let app;
let data;
const state = {};

async function addProfessor(school, label, n) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
    [`SYNX${n}`, `Synthetic ${label}`, school, `synx${n}@example.invalid`]);
  return { professor_id: row.professor_id, name_of_professor: `Synthetic ${label}`, school };
}

async function addStudent(entry, year, school = SCHOOL_A) {
  const student = {
    entry_number: entry, name: `Synthetic Extra ${entry}`, college_email: collegeEmailFor(entry), school, year,
  };
  await pool.query(
    `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
     VALUES ($1, 'synthetic-not-a-real-password-hash', $2, $3, $4, $5)`,
    [student.name, student.college_email, student.entry_number, student.school, student.year]);
  return student;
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
  state.extras = [];
  for (let n = 1; n <= 3; n += 1) state.extras.push(await addProfessor(SCHOOL_A, `Extra A${n}`, n));
  const { professors } = data;
  for (const professor of [professors.internshipA, professors.projectA, professors.mentorA, ...state.extras, professors.internshipB]) {
    await pool.query(
      `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
       VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
      [professor.professor_id, professor.name_of_professor, professor.school]);
  }
  state.wrongPrefix = await addStudent(WRONG_PREFIX, YEAR_2);
  state.prefixMatchOldYear = await addStudent(PREFIX_MATCH_OLD_YEAR, YEAR_1);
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
const put = (body, token = tok(P().internshipA), url = MOVE_URL) => app.request('PUT', url, { token, body });
const move = (entryNumber, toPanelNumber) => ({ entryNumber, toPanelNumber });

function expectedEligible() {
  return [...data.students[SCHOOL_A][YEAR_2].map(s => s.entry_number), PREFIX_MATCH_OLD_YEAR].sort();
}

function placementsOf(batch) {
  const map = new Map();
  for (const panel of batch.panels) {
    for (const student of panel.students) {
      assert.ok(!map.has(student.entryNumber), `${student.entryNumber} appears twice in the response`);
      map.set(student.entryNumber, panel.panelNumber);
    }
  }
  return map;
}

/** Rows of the draft, in a stable order, plus audit and timestamp state. */
async function snapshot() {
  const { rows } = await pool.query(
    `SELECT s.entry_number, p.panel_number, s.student_order
       FROM public.internship_panel_students s
       JOIN public.internship_panels p ON p.id = s.panel_id
      WHERE s.batch_id = $1 ORDER BY s.entry_number`, [state.batchId]);
  const { rows: [batch] } = await pool.query(
    'SELECT status, updated_at FROM public.internship_panel_batches WHERE id = $1', [state.batchId]);
  const moveAudits = await count(
    `SELECT count(*)::int AS n FROM public.panel_audit_logs
      WHERE panel_kind = 'INTERNSHIP' AND school = $1 AND action = 'MOVE'`, [SCHOOL_A]);
  return { rows, status: batch.status, updatedAt: batch.updated_at.toISOString(), moveAudits };
}

/** One placement per student, only eligible students, orders 1..n on every panel. */
async function assertInvariants(label) {
  const { rows } = await pool.query(
    `SELECT s.entry_number, s.panel_id, s.student_order
       FROM public.internship_panel_students s WHERE s.batch_id = $1`, [state.batchId]);
  assert.deepEqual(rows.map(r => r.entry_number).sort(), expectedEligible(), `${label}: placed set`);
  assert.equal(new Set(rows.map(r => r.entry_number)).size, rows.length, `${label}: no student on two panels`);
  const byPanel = new Map();
  for (const row of rows) (byPanel.get(String(row.panel_id)) ?? byPanel.set(String(row.panel_id), []).get(String(row.panel_id))).push(row.student_order);
  for (const [panelId, orders] of byPanel) {
    assert.deepEqual(orders.sort((a, b) => a - b), orders.map((_, i) => i + 1), `${label}: panel ${panelId} orders are gap-free`);
  }
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM (SELECT 1 FROM public.internship_panel_students
       GROUP BY entry_number HAVING count(*) > 1) d`), 0, `${label}: no duplicate across the table`);
}

async function loadDraft() {
  const response = await app.request('GET', '/panel-management/internship?year=2026', { token: tok(P().internshipA) });
  assert.equal(response.status, 200);
  return response.body.data;
}

// ── generation: authorization, eligibility, concurrency ──────────────────────

test('REAL: generate and move routes deny HOD, Project Coordinator, student, missing permission, wrong session and anonymous callers', { skip }, async () => {
  const ids = [P().internshipA, P().projectA, P().mentorA, ...state.extras].map(p => p.professor_id);
  state.facultyIds = ids;
  const body = { facultyIds: ids, facultyPerPanel: 2 };
  const calls = [
    ['POST', '/panel-management/internship/2026/generate', body],
    ['PUT', MOVE_URL, { moves: [move('26SA001', 1)] }],
  ];
  const denied = [
    ['HOD', tok(P().internshipA, { roles: ['HOD'] })],
    ['HOD with coordinator role', tok(P().internshipA, { roles: ['HOD', 'INTERNSHIP_COORDINATOR'], permissions: COORD_PERMISSIONS })],
    ['no permission', tok(P().internshipA, { permissions: [] })],
    ['Project Coordinator', tok(P().projectA)],
    ['student', signStudentToken(data.students[SCHOOL_A][YEAR_2][0])],
    ['Internship Coordinator of another school, assigned for 2025 only', tok(P().internshipB)],
  ];
  for (const [label, token] of denied) {
    for (const [method, url, payload] of calls) {
      const response = await app.request(method, url, { token, body: payload });
      assert.equal(response.status, 403, `${label}: ${method} ${url} returned ${response.status}`);
    }
  }
  for (const [method, url, payload] of calls) {
    const response = await app.request(method, url, { body: payload });
    assert.equal(response.status, 401, `anonymous ${method} ${url}`);
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_panel_batches'), 0);
});

test('REAL: concurrent generate returns exactly one 201, creates one batch, and places only eligible students once (UR-1 prefix rule)', { skip }, async () => {
  const token = tok(P().internshipA);
  const body = { facultyIds: state.facultyIds, facultyPerPanel: 2 };
  const results = await Promise.all([1, 2, 3, 4].map(() =>
    app.request('POST', '/panel-management/internship/2026/generate', { token, body })));
  assert.deepEqual(results.map(r => r.status).sort(), [201, 409, 409, 409]);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_panel_batches'), 1);
  const batch = results.find(r => r.status === 201).body.data;
  state.batchId = batch.id;
  assert.equal(batch.status, 'DRAFT');
  assert.equal(batch.panels.length, 3);

  // Eligible: school A students whose entry number starts with "26", with or
  // without a Form-I submission (none exist here), whatever the year column says.
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_submission_form1'), 0);
  const placed = [...placementsOf(batch).keys()].sort();
  assert.deepEqual(placed, expectedEligible());
  assert.ok(placed.includes(PREFIX_MATCH_OLD_YEAR), 'prefix matches although the year column says 2025');

  // Ineligible: other session (25..), other school (26SB..), wrong prefix with year column 2026.
  const ineligible = [
    ...data.students[SCHOOL_A][YEAR_1].map(s => s.entry_number),
    ...data.students[SCHOOL_B][YEAR_2].map(s => s.entry_number),
    ...data.students[SCHOOL_B][YEAR_1].map(s => s.entry_number),
    WRONG_PREFIX,
  ];
  assert.equal(ineligible.filter(entry => placed.includes(entry)).length, 0);
  assert.equal(await count(
    'SELECT count(*)::int AS n FROM public.internship_panel_students WHERE entry_number = ANY($1::varchar[])', [ineligible]), 0);

  const options = await app.request('GET', '/panel-management/internship/options?year=2026', { token });
  assert.equal(options.status, 200);
  assert.deepEqual(options.body.data.students.map(s => s.entryNumber ?? s.entry_number).sort(), expectedEligible(),
    'options list the same eligible students');
  await assertInvariants('after generate');
  state.initial = await snapshot();
});

// ── moves: validation ────────────────────────────────────────────────────────

test('REAL: invalid move requests return 400 and change nothing', { skip }, async () => {
  const [first] = data.students[SCHOOL_A][YEAR_2];
  const tooMany = Array.from({ length: 501 }, (_, i) => move(`26SA${String(i).padStart(3, '0')}`, 1));
  const bodies = [
    undefined, {}, { moves: [] }, { moves: 'x' }, { moves: [null] }, { moves: [[]] },
    { moves: [{ toPanelNumber: 1 }] },
    { moves: [move(7, 1)] },
    { moves: [move('bad entry!', 1)] },
    { moves: [move(first.entry_number, 0)] },
    { moves: [move(first.entry_number, -1)] },
    { moves: [move(first.entry_number, 1.5)] },
    { moves: [move(first.entry_number, '1')] },
    { moves: [move(first.entry_number, 1), move(first.entry_number, 2)] },
    { moves: tooMany },
    { moves: [move(first.entry_number, 99)] },
    { moves: [move('26SA999', 1)] },
    { moves: [move(first.entry_number, 1), move('26SA999', 1)] },
  ];
  for (const body of bodies) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80));
    assert.ok(typeof response.body.error === 'string' && !/relation|column|pg_|SQLSTATE/i.test(response.body.error));
  }
  assert.deepEqual(await snapshot(), state.initial);
});

test('REAL: students outside the eligibility rule cannot be moved in (other school, other session, wrong prefix)', { skip }, async () => {
  const outsiders = [
    data.students[SCHOOL_B][YEAR_2][0].entry_number,
    data.students[SCHOOL_A][YEAR_1][0].entry_number,
    WRONG_PREFIX,
  ];
  for (const entry of outsiders) {
    const response = await put({ moves: [move(entry, 1)] });
    assert.equal(response.status, 400, entry);
    assert.match(response.body.error, /not assigned/);
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_panel_students WHERE entry_number = ANY($1::varchar[])', [outsiders]), 0);
  assert.deepEqual(await snapshot(), state.initial);
});

test('REAL: a move for a year without a batch returns 404, and another school cannot move this batch', { skip }, async () => {
  const none = await put({ moves: [move('25SA001', 1)] }, tok(P().internshipA), '/panel-management/internship/2025/assignments');
  assert.equal(none.status, 404);
  // School B coordinator, own session 2025: has no batch, so the school A student is unreachable.
  const other = await put({ moves: [move(data.students[SCHOOL_A][YEAR_2][0].entry_number, 1)] },
    tok(P().internshipB), '/panel-management/internship/2025/assignments');
  assert.equal(other.status, 404);
  assert.deepEqual(await snapshot(), state.initial);
});

// ── moves: valid ─────────────────────────────────────────────────────────────

test('REAL: a valid move changes one placement, renumbers orders without gaps, and writes one MOVE audit row', { skip }, async () => {
  const before = await loadDraft();
  const from = before.panels[0];
  const entry = from.students[0].entryNumber;
  const response = await put({ moves: [move(entry, 3)] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const after = placementsOf(response.body.data);
  assert.equal(after.get(entry), 3);
  const prior = placementsOf(before);
  for (const [other, panelNumber] of prior) {
    if (other !== entry) assert.equal(after.get(other), panelNumber, `${other} stays put`);
  }
  const target = response.body.data.panels.find(panel => panel.panelNumber === 3);
  assert.equal(target.students.at(-1).entryNumber, entry, 'moved student is appended');
  await assertInvariants('after single move');

  const { rows: [audit] } = await pool.query(
    `SELECT actor_professor_id, school, session_year, details FROM public.panel_audit_logs
      WHERE panel_kind = 'INTERNSHIP' AND action = 'MOVE' ORDER BY id DESC LIMIT 1`);
  assert.equal(audit.actor_professor_id, P().internshipA.professor_id);
  assert.equal(audit.school, SCHOOL_A);
  assert.equal(String(audit.session_year), '2026');
  assert.deepEqual(audit.details.moves, [{ entryNumber: entry, fromPanelNumber: 1, toPanelNumber: 3 }]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE action = 'MOVE'`), 1);
  state.afterFirstMove = await snapshot();
});

test('REAL: a batch of moves (including a swap and a same-panel no-op) keeps one placement per student and gap-free orders', { skip }, async () => {
  const draft = await loadDraft();
  const [a] = draft.panels[0].students;
  const [b] = draft.panels[1].students;
  const [c] = draft.panels[2].students;
  const response = await put({ moves: [move(a.entryNumber, 2), move(b.entryNumber, 1), move(c.entryNumber, c.panelNumber ?? 3)] });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const placements = placementsOf(response.body.data);
  assert.equal(placements.get(a.entryNumber), 2);
  assert.equal(placements.get(b.entryNumber), 1);
  await assertInvariants('after batch move');
  assert.equal((await snapshot()).moveAudits, 2);
});

// ── rollback after the first write ───────────────────────────────────────────

async function withTrigger(createSql, dropSql, run) {
  try {
    await pool.query(createSql);
    await run();
  } finally {
    await pool.query(dropSql);
  }
}

async function assertTriggerGone() {
  assert.equal(await count(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname LIKE 'e2e_fail_move%'`), 0);
}

test('REAL: a failure during the student UPDATE (after the order shift) rolls everything back; no partial rows', { skip }, async () => {
  const before = await snapshot();
  const draft = await loadDraft();
  const entry = draft.panels[0].students[0].entryNumber;
  await withTrigger(
    `CREATE OR REPLACE FUNCTION public.e2e_fail_move() RETURNS trigger LANGUAGE plpgsql AS
       $fn$ BEGIN RAISE EXCEPTION 'e2e injected failure'; END $fn$;
     CREATE TRIGGER e2e_fail_move_update BEFORE UPDATE ON public.internship_panel_students
       FOR EACH ROW WHEN (NEW.panel_id IS DISTINCT FROM OLD.panel_id) EXECUTE FUNCTION public.e2e_fail_move();`,
    `DROP TRIGGER IF EXISTS e2e_fail_move_update ON public.internship_panel_students;
     DROP FUNCTION IF EXISTS public.e2e_fail_move();`,
    async () => {
      const response = await put({ moves: [move(entry, 2)] });
      assert.equal(response.status, 500);
      assert.equal(response.body.error, 'Failed to move panel assignments.');
      assert.ok(!/e2e injected|trigger/i.test(JSON.stringify(response.body)), 'no database detail leaks');
      assert.deepEqual(await snapshot(), before, 'rows, order, timestamp and audit unchanged');
      assert.equal(await count(
        'SELECT count(*)::int AS n FROM public.internship_panel_students WHERE batch_id = $1 AND student_order >= 1000000', [state.batchId]), 0,
      'the temporary order shift was rolled back');
    });
  await assertTriggerGone();
  await assertInvariants('after update failure');
  const ok = await put({ moves: [move(entry, 2)] });
  assert.equal(ok.status, 200, 'the pool is healthy and the same move now succeeds');
  assert.equal(placementsOf(ok.body.data).get(entry), 2);
});

test('REAL: a failure on the audit insert (after all row updates) rolls the moves back; no partial rows', { skip }, async () => {
  const before = await snapshot();
  const draft = await loadDraft();
  const entry = draft.panels[1].students[0].entryNumber;
  const target = draft.panels[1].panelNumber === 3 ? 1 : 3;
  await withTrigger(
    `CREATE OR REPLACE FUNCTION public.e2e_fail_move() RETURNS trigger LANGUAGE plpgsql AS
       $fn$ BEGIN RAISE EXCEPTION 'e2e injected failure'; END $fn$;
     CREATE TRIGGER e2e_fail_move_audit BEFORE INSERT ON public.panel_audit_logs
       FOR EACH ROW WHEN (NEW.action = 'MOVE') EXECUTE FUNCTION public.e2e_fail_move();`,
    `DROP TRIGGER IF EXISTS e2e_fail_move_audit ON public.panel_audit_logs;
     DROP FUNCTION IF EXISTS public.e2e_fail_move();`,
    async () => {
      const response = await put({ moves: [move(entry, target)] });
      assert.equal(response.status, 500);
      assert.equal(response.body.error, 'Failed to move panel assignments.');
      assert.deepEqual(await snapshot(), before, 'the already-applied UPDATEs were rolled back with the audit failure');
    });
  await assertTriggerGone();
  await assertInvariants('after audit failure');
  assert.equal((await put({ moves: [move(entry, target)] })).status, 200);
});

// ── concurrency ──────────────────────────────────────────────────────────────

test('REAL: concurrent moves of the same student serialize: all succeed, one placement remains, orders stay gap-free', { skip }, async () => {
  const draft = await loadDraft();
  const entry = draft.panels[0].students[0].entryNumber;
  const auditsBefore = (await snapshot()).moveAudits;
  const results = await Promise.all([1, 2, 3, 1, 2, 3].map(panel => put({ moves: [move(entry, panel)] })));
  assert.deepEqual(results.map(r => r.status), [200, 200, 200, 200, 200, 200]);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_panel_students WHERE entry_number = $1', [entry]), 1);
  const final = placementsOf(await loadDraft()).get(entry);
  assert.ok([1, 2, 3].includes(final));
  assert.equal((await snapshot()).moveAudits, auditsBefore + 6, 'every request was audited');
  await assertInvariants('after same-student race');
});

test('REAL: concurrent moves of different students serialize: every student lands on the requested panel and nothing else moves', { skip }, async () => {
  const draft = await loadDraft();
  const before = placementsOf(draft);
  const chosen = [...before.keys()].slice(0, 6);
  const targets = chosen.map(entry => [entry, (before.get(entry) % 3) + 1]);
  const results = await Promise.all(targets.map(([entry, panel]) => put({ moves: [move(entry, panel)] })));
  assert.deepEqual(results.map(r => r.status), targets.map(() => 200));
  const after = placementsOf(await loadDraft());
  for (const [entry, panel] of targets) assert.equal(after.get(entry), panel, `${entry} on panel ${panel}`);
  for (const [entry, panel] of before) {
    if (!chosen.includes(entry)) assert.equal(after.get(entry), panel, `${entry} untouched`);
  }
  await assertInvariants('after different-student race');
});

test('REAL: a mixed concurrent load of moves (seeded interleaving) never duplicates a student or opens an order gap', { skip }, async () => {
  let seed = 20261203;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const entries = expectedEligible();
  const requests = Array.from({ length: 12 }, () => {
    const batch = new Set();
    while (batch.size < 1 + Math.floor(random() * 3)) batch.add(entries[Math.floor(random() * entries.length)]);
    return { moves: [...batch].map(entry => move(entry, 1 + Math.floor(random() * 3))) };
  });
  const results = await Promise.all(requests.map(body => put(body)));
  assert.ok(results.every(r => r.status === 200), results.map(r => r.status).join(','));
  await assertInvariants('after mixed load');
});

// ── finalization ─────────────────────────────────────────────────────────────

test('REAL: after finalize, a move returns 409 and nothing changes', { skip }, async () => {
  const token = tok(P().internshipA);
  const draft = await loadDraft();
  const entry = draft.panels[0].students[0].entryNumber;
  const fin = await app.request('POST', '/panel-management/internship/2026/finalize', { token });
  assert.equal(fin.status, 200, JSON.stringify(fin.body));
  const before = await snapshot();
  assert.equal(before.status, 'FINALIZED');

  const response = await put({ moves: [move(entry, 2)] });
  assert.equal(response.status, 409);
  assert.match(response.body.error, /Finalized/);
  const raced = await Promise.all([1, 2, 3].map(panel => put({ moves: [move(entry, panel)] })));
  assert.deepEqual(raced.map(r => r.status), [409, 409, 409]);
  assert.deepEqual(await snapshot(), before);
  await assertInvariants('after finalize');
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'
      AND recipient_student_entry_number = ANY($1::varchar[])`, [[WRONG_PREFIX, ...data.students[SCHOOL_B][YEAR_2].map(s => s.entry_number)]]), 0,
  'ineligible students were never notified');
});

// ── 12.2 faculty distribution ────────────────────────────────────────────────

test('REAL: generate with leftover faculty (9 at k=4) finalizes without edits; an invalid count (7 at k=4) returns 400 and creates no batch', { skip }, async () => {
  const token = tok(P().internshipA);
  const url = '/panel-management/internship/2025/generate';
  const more = [];
  for (let n = 4; n <= 6; n += 1) more.push(await addProfessor(SCHOOL_A, `Extra A${n}`, n));
  const nine = [...state.facultyIds, ...more.map(p => p.professor_id)];
  assert.equal(nine.length, 9);
  const batches2025 = () => count(
    `SELECT count(*)::int AS n FROM public.internship_panel_batches WHERE school = $1 AND session_year = '2025'`, [SCHOOL_A]);

  const invalid = await app.request('POST', url, { token, body: { facultyIds: nine.slice(0, 7), facultyPerPanel: 4 } });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error, "7 faculty can't form panels of 4–5; select 4–5 or 8–10 faculty.");
  assert.equal(await batches2025(), 0);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.internship_panels p
    JOIN public.internship_panel_batches b ON b.id = p.batch_id WHERE b.session_year = '2025'`), 0);

  const generated = await app.request('POST', url, { token, body: { facultyIds: nine, facultyPerPanel: 4 } });
  assert.equal(generated.status, 201, JSON.stringify(generated.body));
  const sizes = generated.body.data.panels.map(panel => panel.faculty.length);
  assert.deepEqual(sizes, [5, 4]);
  assert.equal(generated.body.data.maxFacultyPerPanel, 5);

  const finalized = await app.request('POST', '/panel-management/internship/2025/finalize', { token });
  assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
  assert.equal(await batches2025(), 1);
});
