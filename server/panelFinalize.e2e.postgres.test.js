/**
 * REAL PostgreSQL bug-condition exploration: project-panel-finalize-500, task 1.
 * Property 1: finalizing a DRAFT panel batch whose student table holds an entry
 * number with no `student_login` row must answer 409 naming those entry numbers,
 * keep the batch DRAFT and write nothing (no file, no notification, no audit row).
 *
 * On UNFIXED code every test here FAILS with HTTP 500 "Failed to finalize panels
 * and notify recipients." (SQLSTATE 23503, fk_notification_student_recipient).
 * That failure confirms the bug. Do not change these tests to make them pass.
 *
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/panelFinalize.e2e.postgres.test.js
 * (the isolated runner `node e2e/isolated/run.mjs postgres` supplies the .env.e2e credentials)
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedTeam, seedWindow, signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const FACULTY_COUNT = 16;

let pool;
let app;
let data;

before(async () => {
  if (skip) return;
  pool = createGuardedPool();
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME);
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
const tok = professor => signProfessorToken(professor);

async function addProfessor(label, n) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
    [`SYNX${n}`, `Synthetic ${label}`, SCHOOL_A, `synx${n}@example.invalid`]);
  return { professor_id: row.professor_id, name_of_professor: `Synthetic ${label}`, school: SCHOOL_A };
}

async function addPanelFaculty(professor) {
  await pool.query(
    `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
     VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
    [professor.professor_id, professor.name_of_professor, professor.school]);
}

/**
 * Fresh dev-like draft: school A, 2026, 16 faculty (coordinator included),
 * facultyPerPanel 2, generate returns 201. PROJECT gets one team of `teamSize`.
 */
async function seedDraft(kind, { teamSize = 2 } = {}) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const { professors } = data;
  const coordinator = kind === 'PROJECT' ? professors.projectA : professors.internshipA;
  const faculty = [professors.projectA, professors.mentorA, professors.internshipA];
  for (let n = 1; faculty.length < FACULTY_COUNT; n += 1) faculty.push(await addProfessor(`Extra A${n}`, n));
  for (const professor of faculty) await addPanelFaculty(professor);
  const facultyIds = faculty.map(p => p.professor_id);
  const students = data.students[SCHOOL_A][YEAR_2];

  let team = null;
  if (kind === 'PROJECT') {
    const windowId = await seedWindow(pool, {
      professorId: professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: students.slice(0, teamSize) });
    await seedProjectForm1(pool, { team, windowId });
  }
  const route = kind === 'PROJECT' ? 'project' : 'internship';
  const generated = await app.request('POST', `/panel-management/${route}/2026/generate`, {
    token: tok(coordinator), body: { facultyIds, facultyPerPanel: 2 },
  });
  assert.equal(generated.status, 201, `setup: generate returned ${generated.status} ${JSON.stringify(generated.body)}`);
  return { kind, route, coordinator, students, members: team ? team.members : students };
}

const studentTable = kind => (kind === 'PROJECT' ? 'project_panel_students' : 'internship_panel_students');
const batchTable = kind => (kind === 'PROJECT' ? 'project_panel_batches' : 'internship_panel_batches');

async function finalize(draft) {
  const logged = [];
  const original = console.error;
  // Since the fix, the route logs a structured object (describePanelError), so serialize non-strings.
  const toText = a => {
    if (a instanceof Error) return a.message;
    if (typeof a === 'string') return a;
    try { return JSON.stringify(a); } catch { return String(a); }
  };
  console.error = (...args) => { logged.push(args.map(toText).join(' ')); };
  try {
    const response = await app.request('POST', `/panel-management/${draft.route}/2026/finalize`, { token: tok(draft.coordinator) });
    return { response, logged };
  } finally {
    console.error = original;
  }
}

async function assertNothingWritten(draft) {
  const { rows: [batch] } = await pool.query(`SELECT status FROM public.${batchTable(draft.kind)} WHERE school = $1`, [SCHOOL_A]);
  assert.equal(batch.status, 'DRAFT', 'batch stays DRAFT');
  assert.equal(await count('SELECT count(*)::int AS n FROM public.panel_allocation_files'), 0, 'no allocation file');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`), 0, 'no PANEL_FINALIZED notification');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE action = 'FINALIZE'`), 0, 'no FINALIZE audit row');
}

/** The expected behavior of the fix. Fails on unfixed code with 500. */
async function assertRefusedWithMissing(draft, missing) {
  const { response, logged } = await finalize(draft);
  const note = `status=${response.status} body=${JSON.stringify(response.body)} log=${JSON.stringify(logged.map(l => l.slice(0, 200)))}`;
  assert.equal(response.status, 409, `expected 409 but got: ${note}`);
  assert.deepEqual(response.body.missingEntryNumbers, [...missing].sort(), note);
  for (const entry of missing) assert.ok(response.body.error.includes(entry), `error text names ${entry}`);
  await assertNothingWritten(draft);
}

// ── PROJECT ──────────────────────────────────────────────────────────────────

test('REAL S2: PROJECT finalize with a deleted student_login row answers 409 naming the entry number', { skip }, async () => {
  const draft = await seedDraft('PROJECT');
  const gone = draft.members[0].entry_number;
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone]);
  await assertRefusedWithMissing(draft, [gone]);
});

test('REAL S2b: PROJECT finalize with a re-keyed student entry_number answers 409 naming the old entry number', { skip }, async () => {
  const draft = await seedDraft('PROJECT');
  const oldEntry = draft.members[0].entry_number;
  const newEntry = '26SA901';
  await pool.query(
    'UPDATE public.student_login SET entry_number = $2, college_email = $3 WHERE entry_number = $1',
    [oldEntry, newEntry, `${newEntry}@smvdu.ac.in`]);
  await assertRefusedWithMissing(draft, [oldEntry]);
});

test('REAL: PROJECT finalize with two missing students names both, in ascending order', { skip }, async () => {
  const draft = await seedDraft('PROJECT', { teamSize: 3 });
  const gone = [draft.members[1].entry_number, draft.members[0].entry_number];
  await pool.query('DELETE FROM public.student_login WHERE entry_number = ANY($1::varchar[])', [gone]);
  await assertRefusedWithMissing(draft, gone);
});

// ── INTERNSHIP ───────────────────────────────────────────────────────────────

test('REAL: INTERNSHIP finalize with one deleted student answers 409 naming the entry number', { skip }, async () => {
  const draft = await seedDraft('INTERNSHIP');
  const placed = (await pool.query(`SELECT entry_number FROM public.${studentTable('INTERNSHIP')} ORDER BY entry_number`)).rows;
  assert.ok(placed.length > 0, 'setup: the internship draft holds students');
  const gone = placed[0].entry_number;
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone]);
  await assertRefusedWithMissing(draft, [gone]);
});

// ══════════════════════════════════════════════════════════════════════════════
// Task 2 - Property 2: Preservation (behavior outside the bug condition)
// Observed on UNFIXED code first; every test below PASSES before and after the fix.
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.7, 3.8, 3.9**
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Draft builder for preservation scenarios. `teamSizes` (PROJECT) splits the
 * year-2 students into teams in order. `coordinatorInFaculty` false leaves the
 * project coordinator out of the 16-member faculty list.
 */
async function seedPreservationDraft(kind, { teamSizes = [2], coordinatorInFaculty = true, generate = true } = {}) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const { professors } = data;
  const coordinator = kind === 'PROJECT' ? professors.projectA : professors.internshipA;
  const faculty = [professors.mentorA, professors.internshipA];
  if (coordinatorInFaculty) faculty.push(professors.projectA);
  for (let n = 1; faculty.length < FACULTY_COUNT; n += 1) faculty.push(await addProfessor(`Extra A${n}`, n));
  for (const professor of faculty) await addPanelFaculty(professor);
  const facultyIds = faculty.map(p => p.professor_id);
  const students = data.students[SCHOOL_A][YEAR_2];

  const teams = [];
  if (kind === 'PROJECT') {
    const windowId = await seedWindow(pool, {
      professorId: professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    let cursor = 0;
    for (const size of teamSizes) {
      const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: students.slice(cursor, cursor + size) });
      cursor += size;
      await seedProjectForm1(pool, { team, windowId });
      teams.push(team);
    }
  }
  const route = kind === 'PROJECT' ? 'project' : 'internship';
  if (generate) {
    const generated = await app.request('POST', `/panel-management/${route}/2026/generate`, {
      token: tok(coordinator), body: { facultyIds, facultyPerPanel: 2 },
    });
    assert.equal(generated.status, 201, `setup: generate returned ${generated.status} ${JSON.stringify(generated.body)}`);
  }
  return { kind, route, coordinator, students, teams, facultyIds, studentCount: teamSizes.reduce((a, b) => a + b, 0) };
}

const finalizeAs = (draft, overrides) => app.request('POST', `/panel-management/${draft.route}/2026/finalize`, {
  token: signProfessorToken(draft.coordinator, overrides),
});

const panelNotifications = () => count(`SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED'`);

async function assertFinalized(draft, response) {
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.success, true);
  assert.equal(response.body.fileName, `${draft.kind.toLowerCase()}_panel_allocations_2026.csv`);
  assert.equal(response.body.downloadUrl, `/api/panel-files/${response.body.fileId}`);
  assert.equal(response.body.studentNotificationCount, draft.studentCount, 'one notification per placed student');
  assert.equal(response.body.notificationCount,
    response.body.studentNotificationCount + response.body.facultyNotificationCount);
  const { rows: [batch] } = await pool.query(
    `SELECT status, allocation_file_id::text AS file_id FROM public.${batchTable(draft.kind)} WHERE school = $1`, [SCHOOL_A]);
  assert.equal(batch.status, 'FINALIZED');
  assert.equal(batch.file_id, response.body.fileId);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.panel_allocation_files'), 1, 'one file row');
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE action = 'FINALIZE'`), 1, 'one FINALIZE audit row');
  assert.equal(await panelNotifications(), response.body.notificationCount, 'notification rows match the response count');
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'PANEL_FINALIZED' AND recipient_student_entry_number IS NOT NULL`),
  response.body.studentNotificationCount);
}

test('REAL preservation S1: PROJECT baseline finalize answers 200 with 18 notifications (16 faculty, 2 students)', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT');
  const response = await finalizeAs(draft);
  await assertFinalized(draft, response);
  assert.equal(response.body.facultyNotificationCount, 16);
  assert.equal(response.body.studentNotificationCount, 2);
  assert.equal(response.body.notificationCount, 18);
});

test('REAL preservation S1b: a second finalize answers 409 and adds no notifications', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT');
  await assertFinalized(draft, await finalizeAs(draft));
  const before = await panelNotifications();
  const second = await finalizeAs(draft);
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(second.body.error, 'These panel assignments are already finalized.');
  assert.equal(await panelNotifications(), before);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.panel_allocation_files'), 1);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE action = 'FINALIZE'`), 1);
});

test('REAL preservation: INTERNSHIP finalize with all students present answers 200, writes the CSV and locks the batch', { skip }, async () => {
  const draft = await seedPreservationDraft('INTERNSHIP', { teamSizes: [0] });
  const placed = await count(`SELECT count(*)::int AS n FROM public.${studentTable('INTERNSHIP')}`);
  assert.ok(placed > 0, 'setup: internship draft holds students');
  draft.studentCount = placed;
  const response = await finalizeAs(draft);
  await assertFinalized(draft, response);
  assert.equal(response.body.facultyNotificationCount, 16);
  const { rows: [file] } = await pool.query(
    `SELECT file_name, content_type, length(file_data) AS bytes FROM public.panel_allocation_files`);
  assert.equal(file.file_name, 'internship_panel_allocations_2026.csv');
  assert.match(file.content_type, /^text\/csv/);
  assert.ok(file.bytes > 0);
});

test('REAL preservation: finalize with no generated batch answers 404', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT', { generate: false });
  const response = await finalizeAs(draft);
  assert.equal(response.status, 404, JSON.stringify(response.body));
  assert.equal(response.body.error, 'Panel assignments must be generated before finalization.');
  assert.equal(await panelNotifications(), 0);
});

test('REAL preservation: saved panels that fail validatePanelEdits answer 400 and write nothing', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT');
  // Tamper: remove the chair flag from every member of one panel.
  const { rowCount } = await pool.query(
    `UPDATE public.project_panel_members SET is_chair = FALSE
      WHERE panel_id = (SELECT min(panel_id) FROM public.project_panel_members)`);
  assert.ok(rowCount > 0, 'setup: chair removed');
  const response = await finalizeAs(draft);
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(response.body.error, /must have exactly one chair/);
  await assertNothingWritten(draft);
});

test('REAL preservation: an inconsistent PROJECT snapshot answers 409 and writes nothing', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT');
  const { rowCount } = await pool.query(
    `DELETE FROM public.project_panel_team_assignment_members
      WHERE ctid = (SELECT ctid FROM public.project_panel_team_assignment_members LIMIT 1)`);
  assert.equal(rowCount, 1, 'setup: one snapshot row removed');
  const response = await finalizeAs(draft);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.match(response.body.error, /eligibility snapshot is incomplete or inconsistent/);
  await assertNothingWritten(draft);
});

const S4_VARIATIONS = [
  { label: 'two teams (3 + 1)', options: { teamSizes: [3, 1] } },
  { label: 'one team of 1', options: { teamSizes: [1] } },
  { label: 'one team of 3', options: { teamSizes: [3] } },
  { label: 'school with surrounding whitespace', options: { teamSizes: [2] }, overrides: { school: `  ${SCHOOL_A}  ` } },
  { label: 'coordinator outside the faculty list', options: { teamSizes: [2], coordinatorInFaculty: false } },
];

for (const variation of S4_VARIATIONS) {
  test(`REAL preservation S4: ${variation.label} finalizes with 200`, { skip }, async () => {
    const draft = await seedPreservationDraft('PROJECT', variation.options);
    const response = await finalizeAs(draft, variation.overrides);
    await assertFinalized(draft, response);
    const expectedFaculty = await count(`SELECT count(*)::int AS n FROM public.professor_login WHERE school = $1`, [SCHOOL_A]);
    assert.equal(response.body.facultyNotificationCount, expectedFaculty, 'every school professor is notified once');
  });
}

test('REAL preservation: an unexpected statement failure still answers the generic 500 with full rollback', { skip }, async () => {
  const draft = await seedPreservationDraft('PROJECT');
  await pool.query(`CREATE OR REPLACE FUNCTION public.e2e_fail_panel_notification() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'forced notification failure'; END; $$ LANGUAGE plpgsql`);
  try {
    await pool.query(`CREATE TRIGGER e2e_fail_panel_notification BEFORE INSERT ON public.notifications
      FOR EACH ROW WHEN (NEW.notification_type = 'PANEL_FINALIZED') EXECUTE FUNCTION public.e2e_fail_panel_notification()`);
    const { response, logged } = await finalize(draft);
    assert.equal(response.status, 500, JSON.stringify(response.body));
    assert.equal(response.body.error, 'Failed to finalize panels and notify recipients.');
    assert.ok(logged.some(line => line.includes('forced notification failure')), 'failure is logged');
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS e2e_fail_panel_notification ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.e2e_fail_panel_notification()');
  }
  await assertNothingWritten(draft);
});

// ══════════════════════════════════════════════════════════════════════════════
// Task 4 - integration: repair after refusal, concurrency, internship repair
// **Validates: Requirements 2.2, 2.3**
// ══════════════════════════════════════════════════════════════════════════════

/** Copy of a student_login row, reinsertable with identical values. */
async function snapshotStudent(entryNumber) {
  const { rows: [row] } = await pool.query('SELECT * FROM public.student_login WHERE entry_number = $1', [entryNumber]);
  assert.ok(row, `setup: student ${entryNumber} exists`);
  return row;
}

async function restoreStudent(row) {
  const columns = Object.keys(row);
  await pool.query(
    `INSERT INTO public.student_login (${columns.map(c => `"${c}"`).join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`,
    columns.map(c => row[c]));
}

test('REAL integration: generate, delete a student, finalize 409, re-add the student, finalize 200 (PROJECT)', { skip }, async () => {
  const draft = await seedDraft('PROJECT');
  const gone = draft.members[0].entry_number;
  const saved = await snapshotStudent(gone);
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone]);
  await assertRefusedWithMissing(draft, [gone]);

  await restoreStudent(saved);
  const response = await finalizeAs({ ...draft, studentCount: 2 });
  await assertFinalized({ ...draft, studentCount: 2 }, response);
  assert.equal(response.body.facultyNotificationCount, 16);
  assert.equal(response.body.studentNotificationCount, 2);
  assert.equal(await count(
    `SELECT count(*)::int AS n FROM public.notifications
      WHERE notification_type = 'PANEL_FINALIZED' AND recipient_student_entry_number = $1`, [gone]), 1,
  'the re-added student is notified');
});

test('REAL integration: INTERNSHIP refusal is repaired by re-adding the student, then finalize answers 200', { skip }, async () => {
  const draft = await seedDraft('INTERNSHIP');
  const placed = (await pool.query(`SELECT entry_number FROM public.${studentTable('INTERNSHIP')} ORDER BY entry_number`)).rows;
  const gone = placed[0].entry_number;
  const saved = await snapshotStudent(gone);
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone]);
  await assertRefusedWithMissing(draft, [gone]);

  await restoreStudent(saved);
  const response = await finalizeAs({ ...draft, studentCount: placed.length });
  await assertFinalized({ ...draft, studentCount: placed.length }, response);
  assert.equal(response.body.studentNotificationCount, placed.length);
});

test('REAL integration: a concurrent finalize and student delete never answers 500 and leaves consistent data', { skip }, async () => {
  for (let round = 0; round < 3; round += 1) {
    const draft = await seedDraft('PROJECT');
    const target = draft.members[0].entry_number;
    const deleter = await pool.connect();
    let deleteError = null;
    let deleted = 0;
    let outcome;
    try {
      const originalError = console.error;
      console.error = () => {};
      try {
        const [response] = await Promise.all([
          finalizeAs({ ...draft }),
          deleter.query('DELETE FROM public.student_login WHERE entry_number = $1', [target])
            .then(result => { deleted = result.rowCount; }, error => { deleteError = error; }),
        ]);
        outcome = response;
      } finally {
        console.error = originalError;
      }
    } finally {
      deleter.release();
    }

    assert.notEqual(outcome.status, 500, `round ${round}: ${JSON.stringify(outcome.body)}`);
    assert.ok([200, 409].includes(outcome.status), `round ${round}: unexpected status ${outcome.status}`);
    const stillThere = await count('SELECT count(*)::int AS n FROM public.student_login WHERE entry_number = $1', [target]);
    if (outcome.status === 200) {
      // Finalize won: every notified student must exist; the delete either lost
      // (FK / blocked) or ran after the notifications and was refused by the FK.
      assert.equal(await count(
        `SELECT count(*)::int AS n FROM public.notifications n
          WHERE n.notification_type = 'PANEL_FINALIZED' AND n.recipient_student_entry_number IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM public.student_login s WHERE s.entry_number = n.recipient_student_entry_number)`), 0,
      'no notification points at a missing student');
      assert.equal(await count(`SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE action = 'FINALIZE'`), 1);
      if (deleteError) assert.equal(deleteError.code, '23503', `delete failed for an unexpected reason: ${deleteError.message}`);
      else assert.equal(stillThere, 1 - deleted);
    } else {
      assert.equal(outcome.body.code, 'PANEL_STUDENTS_NOT_REGISTERED');
      assert.deepEqual(outcome.body.missingEntryNumbers, [target]);
      assert.equal(deleted, 1, 'the delete ran first');
      assert.equal(stillThere, 0);
      await assertNothingWritten(draft);
    }
  }
});

// ------------------------------------------------------------------------------
// Task 7 - Property 4: Bug Condition (entry-number case mismatch)
// Dev mirror: student_login keys are lowercase, the team and panel snapshot
// tables hold the uppercase form. On the CURRENT code the exact comparisons in
// finalize, loadBatch and the student views do not match, so these tests FAIL.
// Do not change them to make them pass.
// **Validates: Requirements 1.4, 1.5, 1.6, 1.7, 2.4, 2.5, 2.6, 2.7**
// ------------------------------------------------------------------------------

/** PROJECT draft whose student_login keys are lowercase and whose snapshot is uppercase. */
async function seedCaseMismatchDraft({ teamSize = 2 } = {}) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const { professors } = data;
  const faculty = [professors.projectA, professors.mentorA, professors.internshipA];
  for (let n = 1; faculty.length < FACULTY_COUNT; n += 1) faculty.push(await addProfessor(`Extra A${n}`, n));
  for (const professor of faculty) await addPanelFaculty(professor);
  const upperMembers = data.students[SCHOOL_A][YEAR_2].slice(0, teamSize);
  const windowId = await seedWindow(pool, {
    professorId: professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: upperMembers });
  await seedProjectForm1(pool, { team, windowId });
  // Dev mirror: student_login stores lowercase keys for every row.
  await pool.query('UPDATE public.student_login SET entry_number = lower(entry_number), college_email = lower(college_email)');

  const generated = await app.request('POST', '/panel-management/project/2026/generate', {
    token: tok(professors.projectA), body: { facultyIds: faculty.map(p => p.professor_id), facultyPerPanel: 2 },
  });
  assert.equal(generated.status, 201, `setup: generate returned ${generated.status} ${JSON.stringify(generated.body)}`);

  // Setup verification: the failure below must be the bug, not a setup error.
  const upper = upperMembers.map(m => m.entry_number);
  const lower = upper.map(e => e.toLowerCase());
  assert.notDeepEqual(upper, lower, 'setup: entry numbers contain letters');
  const snapshot = (await pool.query(
    'SELECT entry_number FROM public.project_panel_students ORDER BY entry_number')).rows.map(r => r.entry_number);
  assert.deepEqual(snapshot, [...upper].sort(), 'setup: panel snapshot holds the uppercase form');
  const logins = (await pool.query(
    'SELECT entry_number FROM public.student_login WHERE entry_number = ANY($1::varchar[]) ORDER BY entry_number', [lower]))
    .rows.map(r => r.entry_number);
  assert.deepEqual(logins, [...lower].sort(), 'setup: student_login holds the lowercase form');
  assert.equal(await count('SELECT count(*)::int AS n FROM public.student_login WHERE entry_number = ANY($1::varchar[])', [upper]), 0,
    'setup: no exact uppercase student_login row exists');
  assert.equal(await count('SELECT count(*)::int AS n FROM public.student_login WHERE entry_number <> lower(entry_number)'), 0,
    'setup: every student_login key is lowercase');

  const members = upperMembers.map(m => ({
    ...m, entry_number: m.entry_number.toLowerCase(), upperEntry: m.entry_number,
  }));
  return { kind: 'PROJECT', route: 'project', coordinator: professors.projectA, members, studentCount: teamSize };
}

test('REAL case mismatch: PROJECT finalize with lowercase student_login keys answers 200 and FINALIZED', { skip }, async () => {
  const draft = await seedCaseMismatchDraft();
  const response = await finalizeAs(draft);
  assert.equal(response.status, 200,
    `expected 200 but got status=${response.status} body=${JSON.stringify(response.body)}`);
  await assertFinalized(draft, response);
});

test('REAL case mismatch: each student gets exactly one PANEL_FINALIZED notification under the lowercase login key', { skip }, async () => {
  const draft = await seedCaseMismatchDraft();
  const response = await finalizeAs(draft);
  assert.equal(response.status, 200,
    `expected 200 but got status=${response.status} body=${JSON.stringify(response.body)}`);
  const rows = (await pool.query(
    `SELECT recipient_student_entry_number AS key, count(*)::int AS n FROM public.notifications
      WHERE notification_type = 'PANEL_FINALIZED' AND recipient_student_entry_number IS NOT NULL
      GROUP BY 1 ORDER BY 1`)).rows;
  assert.deepEqual(rows, draft.members.map(m => m.entry_number).sort().map(key => ({ key, n: 1 })));
});

// Note: in team mode loadBatch takes names from the team snapshot (student_name), so the exact student_login join
// in the unused students list is not visible here; this documents the observable behavior.
test('REAL case mismatch: the batch view resolves real student names, not the "Student" fallback', { skip }, async () => {
  const draft = await seedCaseMismatchDraft();
  const view = await app.request('GET', '/panel-management/project?year=2026', { token: tok(draft.coordinator) });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  const shown = view.body.data.panels.flatMap(p => p.students);
  const expected = draft.members.map(m => m.name).sort();
  assert.deepEqual(shown.map(s => s.name).sort(), expected,
    `student names shown: ${JSON.stringify(shown.map(s => s.name))}`);
});

test('REAL case mismatch: a student with the lowercase login key sees the panel and downloads the file', { skip }, async () => {
  const draft = await seedCaseMismatchDraft();
  const response = await finalizeAs(draft);
  assert.equal(response.status, 200,
    `expected 200 but got status=${response.status} body=${JSON.stringify(response.body)}`);
  const { rows: [login] } = await pool.query('SELECT * FROM public.student_login WHERE entry_number = $1', [draft.members[0].entry_number]);
  const studentToken = signStudentToken(login);
  const mine = await app.request('GET', '/panel-allocations/project/2026', { token: studentToken });
  assert.equal(mine.status, 200, `student view: status=${mine.status} body=${JSON.stringify(mine.body)}`);
  assert.ok(mine.body.data.panels.length >= 1);
  const file = await app.request('GET', `/panel-files/${response.body.fileId}`, { token: studentToken });
  assert.equal(file.status, 200, `file download: status=${file.status} body=${JSON.stringify(file.body)}`);
});

test('REAL case mismatch: a student genuinely missing under any case still answers 409 PANEL_STUDENTS_NOT_REGISTERED', { skip }, async () => {
  const draft = await seedCaseMismatchDraft();
  const gone = draft.members[0];
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone.entry_number]);
  const { response } = await finalize(draft);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.code, 'PANEL_STUDENTS_NOT_REGISTERED');
  assert.deepEqual(response.body.missingEntryNumbers, [gone.upperEntry]);
  await assertNothingWritten(draft);
});

// ------------------------------------------------------------------------------
// Task 8 - Property 5: Preservation (genuine misses and exact matches)
// Observed on the CURRENT code first. Seeding is exact-match (the same case in
// student_login and in the snapshot), so the case-mismatch bug condition does not hold.
// These tests PASS before and after the fix.
// **Validates: Requirements 3.10, 3.11, 3.12, 3.13**
// ------------------------------------------------------------------------------

const studentKeys = async () => (await pool.query(
  `SELECT recipient_student_entry_number AS key, count(*)::int AS n FROM public.notifications
    WHERE notification_type = 'PANEL_FINALIZED' AND recipient_student_entry_number IS NOT NULL
    GROUP BY 1 ORDER BY 1`)).rows;

test('REAL case preservation: with exact-match seeding, a missing student answers 409 naming only that student and writes nothing', { skip }, async () => {
  const draft = await seedDraft('PROJECT', { teamSize: 3 });
  const gone = draft.members[1].entry_number;
  await pool.query('DELETE FROM public.student_login WHERE entry_number = $1', [gone]);
  const { response, logged } = await finalize(draft);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.code, 'PANEL_STUDENTS_NOT_REGISTERED');
  assert.deepEqual(response.body.missingEntryNumbers, [gone]);
  for (const other of draft.members.filter(m => m.entry_number !== gone)) {
    assert.ok(!response.body.error.includes(other.entry_number), `error text does not name present student ${other.entry_number}`);
  }
  assert.equal(logged.length, 0, 'refusal path logs nothing');
  await assertNothingWritten(draft);
});

test('REAL case preservation: exact-match PROJECT finalize notifies each student once under the stored key', { skip }, async () => {
  const draft = await seedDraft('PROJECT', { teamSize: 3 });
  const stored = draft.members.map(m => m.entry_number).sort();
  const response = await finalizeAs({ ...draft, studentCount: 3 });
  await assertFinalized({ ...draft, studentCount: 3 }, response);
  assert.equal(response.body.facultyNotificationCount, 16);
  assert.equal(response.body.notificationCount, 19);
  assert.deepEqual(await studentKeys(), stored.map(key => ({ key, n: 1 })));
});

test('REAL case preservation: INTERNSHIP finalize notifies each placed student once under the stored key', { skip }, async () => {
  const draft = await seedDraft('INTERNSHIP');
  const placed = (await pool.query(`SELECT entry_number FROM public.${studentTable('INTERNSHIP')} ORDER BY entry_number`)).rows.map(r => r.entry_number);
  assert.ok(placed.length > 0, 'setup: internship draft holds students');
  const response = await finalizeAs({ ...draft, studentCount: placed.length });
  await assertFinalized({ ...draft, studentCount: placed.length }, response);
  assert.equal(response.body.facultyNotificationCount, 16);
  assert.deepEqual(await studentKeys(), [...new Set(placed)].sort().map(key => ({ key, n: 1 })));
});

test('REAL case preservation: exact-match student sees the panel and downloads the file; an unassigned student gets 404', { skip }, async () => {
  const draft = await seedDraft('PROJECT', { teamSize: 2 });
  const response = await finalizeAs({ ...draft, studentCount: 2 });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const assignedLogin = (await pool.query('SELECT * FROM public.student_login WHERE entry_number = $1', [draft.members[0].entry_number])).rows[0];
  const assignedToken = signStudentToken(assignedLogin);
  const mine = await app.request('GET', '/panel-allocations/project/2026', { token: assignedToken });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.ok(mine.body.data.panels.length >= 1);
  const file = await app.request('GET', `/panel-files/${response.body.fileId}`, { token: assignedToken });
  assert.equal(file.status, 200, JSON.stringify(file.body));

  const memberKeys = draft.members.map(m => m.entry_number);
  const unassigned = draft.students.find(s => !memberKeys.includes(s.entry_number));
  assert.ok(unassigned, 'setup: a same-school student outside the team exists');
  const unassignedLogin = (await pool.query('SELECT * FROM public.student_login WHERE entry_number = $1', [unassigned.entry_number])).rows[0];
  const unassignedToken = signStudentToken(unassignedLogin);
  const view = await app.request('GET', '/panel-allocations/project/2026', { token: unassignedToken });
  assert.equal(view.status, 404, JSON.stringify(view.body));
  assert.equal(view.body.error, 'No panel assignment was found for this student.');
  const denied = await app.request('GET', `/panel-files/${response.body.fileId}`, { token: unassignedToken });
  assert.equal(denied.status, 404, JSON.stringify(denied.body));
});

// ══════════════════════════════════════════════════════════════════════════════
// Task 10 - Property 6: ambiguous student identity is refused safely
// **Validates: Requirements 2.5, 3.10, 3.12**
// ══════════════════════════════════════════════════════════════════════════════

/** Adds a second student_login row that differs from `entryNumber` only by letter case. */
async function addCaseTwin(entryNumber) {
  const original = await snapshotStudent(entryNumber);
  const twinKey = entryNumber === entryNumber.toLowerCase() ? entryNumber.toUpperCase() : entryNumber.toLowerCase();
  assert.notEqual(twinKey, entryNumber, 'setup: twin key differs');
  const twin = { ...original, entry_number: twinKey };
  delete twin.id; // primary key is a generated id
  // CHECK email_entry_match: the address starts with the entry number.
  if (original.college_email) twin.college_email = `${twinKey}@smvdu.ac.in`;

  await restoreStudent(twin);
  return twinKey;
}

for (const kind of ['PROJECT', 'INTERNSHIP']) {
  test(`REAL ambiguity: ${kind} finalize with two student_login rows differing only by case answers 409 PANEL_STUDENT_IDENTITY_AMBIGUOUS`, { skip }, async () => {
    const draft = await seedDraft(kind);
    const placed = (await pool.query(`SELECT entry_number FROM public.${studentTable(kind)} ORDER BY entry_number`)).rows;
    const ambiguous = placed[0].entry_number;
    await addCaseTwin(ambiguous);

    const { response, logged } = await finalize(draft);
    assert.equal(response.status, 409, JSON.stringify(response.body));
    assert.equal(response.body.code, 'PANEL_STUDENT_IDENTITY_AMBIGUOUS');
    assert.deepEqual(response.body.ambiguousEntryNumbers, [ambiguous]);
    assert.ok(response.body.error.includes(ambiguous));
    assert.deepEqual(logged, [], 'no console.error call on the refusal path');
    await assertNothingWritten(draft);
  });
}
