/**
 * REAL PostgreSQL bug-condition exploration: coordinator-submissions-empty, task 1.
 * Property 1: the coordinator Submissions list returns every school-and-year submission
 * exactly once, even when the stored entry number differs in letter case from
 * `student_login.entry_number` (dev data: Form-I uppercase, student_login lowercase).
 *
 * On UNFIXED code the Project route joins on exact equality, so the Project test FAILS
 * with `data: []`. That failure confirms the bug. The Internship list and CSV cases are
 * recorded as found (they may already pass because internship inserts copy the login key
 * on production data; here the keys are deliberately mismatched).
 * Do not change these tests to make them pass.
 *
 * Runs the real Express app against `smvdu_setu_e2e_test` only. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/coordinatorSubmissionsCase.e2e.postgres.test.js
 * (the isolated runner supplies the .env.e2e credentials)
 *
 * **Validates: Requirements 1.1, 1.2, 2.1, 2.2**
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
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

const loginKeys = async uppers => (await pool.query(
  'SELECT entry_number FROM public.student_login WHERE upper(entry_number) = ANY($1::text[]) ORDER BY entry_number',
  [uppers])).rows.map(r => r.entry_number);

/** Lowercases the student_login key (and email, per the email_entry_match CHECK) of the given students. */
async function lowercaseLogins(students) {
  for (const student of students) {
    await pool.query(
      'UPDATE public.student_login SET entry_number = lower(entry_number), college_email = lower(college_email) WHERE entry_number = $1',
      [student.entry_number]);
  }
}

test('REAL case mismatch: Project coordinator Submissions lists uppercase Form-I rows of lowercase-login students', { skip }, async () => {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.projectA;
  const students = data.students[SCHOOL_A][YEAR_2];
  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const teamOne = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [students[0], students[1]] });
  const teamTwo = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [students[2]] });
  await seedProjectForm1(pool, { team: teamOne, windowId });
  await seedProjectForm1(pool, { team: teamTwo, windowId });
  const upper = [students[0], students[2]].map(s => s.entry_number);
  await lowercaseLogins(students);

  // Setup verification: a failure below must be the bug, not a setup error.
  const form1Keys = (await pool.query(
    'SELECT entry_number FROM public.project_submission_form1 WHERE session_year::text = $1 ORDER BY entry_number',
    [String(YEAR_2)])).rows.map(r => r.entry_number);
  assert.deepEqual(form1Keys, [...upper].sort(), 'setup: Form-I entry numbers are uppercase');
  assert.ok(form1Keys.every(k => k === k.toUpperCase() && k !== k.toLowerCase()), 'setup: Form-I keys have letters in uppercase');
  const logins = await loginKeys(upper);
  assert.deepEqual(logins, upper.map(k => k.toLowerCase()).sort(), 'setup: student_login keys are lowercase');
  assert.equal((await pool.query(
    'SELECT count(*)::int AS n FROM public.student_login WHERE upper(entry_number) = ANY($1::text[]) AND school = $2',
    [upper, SCHOOL_A])).rows[0].n, 2, 'setup: students belong to the coordinator school');

  const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, `status ${response.status} ${JSON.stringify(response.body)}`);
  const returned = (response.body?.data ?? []).map(r => r.entry_number).sort();
  assert.deepEqual(returned, [...upper].sort(),
    `expected 2 Form-I rows, got data: ${JSON.stringify(response.body?.data)}`);
});

/**
 * Internship rows. The Form-I FK to student_login forces an exact key, so a mismatch can
 * only exist between Form-I and Form-II (or between login rows). Each student gets two
 * login rows differing only by case: Form-I uses the lowercase key, Form-II the uppercase key.
 */
async function seedInternshipScenario() {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.internshipA;
  const students = data.students[SCHOOL_A][YEAR_2].slice(0, 2);
  for (const student of students) {
    await pool.query(
      `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
       SELECT name, password, lower(college_email), lower(entry_number), school, year
         FROM public.student_login WHERE entry_number = $1`,
      [student.entry_number]);
    await pool.query(
      `INSERT INTO public.internship_submission_form1
         (entry_number, name, college_email, mode, internship_area, title_of_work, description,
          location, start_date, end_date, session_year)
       VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
               '2026-01-01', '2026-02-01', $4)`,
      [student.entry_number.toLowerCase(), student.name, student.college_email.toLowerCase(), YEAR_2]);
    await pool.query(
      `INSERT INTO public.internship_submission_form2
         (entry_number, name, college_email, mode, title_of_work, internship_area, description, location,
          start_date, end_date, github_link, certificate_image, session_year)
       VALUES ($1, $2, $3, 'offline', 'Synthetic work', 'Synthetic area', 'Synthetic', '',
               '2026-01-01', '2026-02-01', NULL, 'synthetic-certificate-key', $4)`,
      [student.entry_number, student.name, student.college_email, YEAR_2]);
  }
  const upper = students.map(s => s.entry_number).sort();
  const lower = upper.map(k => k.toLowerCase());

  // Setup verification
  assert.deepEqual(
    (await pool.query('SELECT entry_number FROM public.internship_submission_form1 ORDER BY entry_number')).rows.map(r => r.entry_number),
    lower, 'setup: Form-I keys are lowercase');
  assert.deepEqual(
    (await pool.query('SELECT entry_number FROM public.internship_submission_form2 ORDER BY entry_number')).rows.map(r => r.entry_number),
    upper, 'setup: Form-II keys are uppercase');
  assert.deepEqual(await loginKeys(upper), [...upper, ...lower].sort(), 'setup: two login rows per student differ only by case');
  return { professor, upper, lower };
}
test('REAL case mismatch: Internship coordinator Submissions lists each mismatched submission once with its Form-II', { skip }, async () => {
  const { professor, lower } = await seedInternshipScenario();
  const response = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, `status ${response.status} ${JSON.stringify(response.body)}`);
  const rows = response.body?.data ?? [];
  assert.deepEqual(rows.map(r => r.entry_number).sort(), lower,
    `expected 2 rows, got data: ${JSON.stringify(rows)}`);
  assert.ok(rows.every(r => r.form2_submitted === true), `Form-II should be joined: ${JSON.stringify(rows)}`);
});

for (const [route, label] of [['/internship-attendance', 'attendance'], ['/internship-marksheet', 'marksheet']]) {
  test(`REAL case mismatch: Internship ${label} CSV includes the mismatched Form-II rows`, { skip }, async () => {
    const { professor, upper } = await seedInternshipScenario();
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token: signProfessorToken(professor) });
    assert.equal(response.status, 200, `status ${response.status} ${JSON.stringify(response.body)}`);
    assert.equal(response.headers.get('x-export-row-count'), '2', `CSV body: ${JSON.stringify(response.body)}`);
    for (const key of upper) assert.ok(String(response.body).includes(key), `CSV is missing ${key}: ${JSON.stringify(response.body)}`);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Task 2: preservation tests. Observed on UNFIXED code; they must PASS before and
// after the fix. Property 2: Existing Submissions behaviour.
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6**
// ─────────────────────────────────────────────────────────────────────────────
import { SCHOOL_B, YEAR_1 } from './e2eTestSupport.js';

const PROJECT_FIELDS = [
  'entry_number', 'faculty_preferences', 'id', 'member2_entry', 'member2_name', 'name', 'num_members',
  'project_area', 'project_title', 'session_year', 'submission_status', 'submitted_at', 'team_name',
];
const PROJECT_FIELDS_WITH_MEMBERS = [...PROJECT_FIELDS, 'members'].sort();

/** Exact-key Form-I (project) rows: A/2026 x2 teams, A/2025 and B/2026 teams that must be excluded. */
async function seedProjectExact(teamCount) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.projectA;
  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const a2026 = data.students[SCHOOL_A][YEAR_2];
  const expected = [];
  for (let i = 0; i < teamCount; i += 1) {
    const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [a2026[i]] });
    await seedProjectForm1(pool, { team, windowId });
    expected.push(a2026[i].entry_number);
  }
  const otherYear = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_1, members: [data.students[SCHOOL_A][YEAR_1][0]] });
  await seedProjectForm1(pool, { team: otherYear, windowId });
  const otherSchool = await seedTeam(pool, { school: SCHOOL_B, session: YEAR_2, members: [data.students[SCHOOL_B][YEAR_2][0]] });
  await seedProjectForm1(pool, { team: otherSchool, windowId });
  return { professor, expected };
}

for (const teamCount of [1, 2, 3]) {
  test(`PRESERVATION Project: ${teamCount} exact-match Form-I row(s) listed once, newest first, same fields; other school/year excluded`, { skip }, async () => {
    const { professor, expected } = await seedProjectExact(teamCount);
    const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
      token: signProfessorToken(professor),
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const rows = response.body.data;
    assert.deepEqual(rows.map(r => r.entry_number), [...expected].reverse(), 'submitted_at DESC, each once');
    for (const row of rows) assert.deepEqual(Object.keys(row).sort(), PROJECT_FIELDS_WITH_MEMBERS);
    assert.ok(rows.every(r => String(r.session_year) === String(YEAR_2)));
  });
}

test('PRESERVATION Project: duplicate-case student_login rows do not duplicate an exact-match submission row', { skip }, async () => {
  const { professor, expected } = await seedProjectExact(1);
  await pool.query(
    `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
     SELECT name, password, lower(college_email), lower(entry_number), school, year
       FROM public.student_login WHERE entry_number = $1`, [expected[0]]);
  const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.data.map(r => r.entry_number), expected);
});

test('PRESERVATION Project: 400 invalid year, 403 wrong-year assignment, 403 missing permission', { skip }, async () => {
  const { professor } = await seedProjectExact(1);
  const token = signProfessorToken(professor);
  const invalid = await app.request('GET', '/project-form1/submissions?year=abc', { token });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  const wrongYear = await app.request('GET', `/project-form1/submissions?year=${YEAR_1}`, { token });
  assert.equal(wrongYear.status, 403, JSON.stringify(wrongYear.body));
  const noPermission = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor, { permissions: [] }),
  });
  assert.equal(noPermission.status, 403, JSON.stringify(noPermission.body));
});

/** Exact-key internship rows: Form-I and Form-II both use the login key. */
async function seedInternshipExact({ duplicateLogin = false } = {}) {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.internshipA;
  const a2026 = data.students[SCHOOL_A][YEAR_2];
  const insertForm1 = (s, year) => pool.query(
    `INSERT INTO public.internship_submission_form1
       (entry_number, name, college_email, mode, internship_area, title_of_work, description,
        location, start_date, end_date, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
             '2026-01-01', '2026-02-01', $4)`, [s.entry_number, s.name, s.college_email, year]);
  const insertForm2 = (s, year) => pool.query(
    `INSERT INTO public.internship_submission_form2
       (entry_number, name, college_email, mode, title_of_work, internship_area, description, location,
        start_date, end_date, github_link, certificate_image, session_year)
     VALUES ($1, $2, $3, 'offline', 'Synthetic work', 'Synthetic area', 'Synthetic', '',
             '2026-01-01', '2026-02-01', NULL, 'synthetic-certificate-key', $4)`,
    [s.entry_number, s.name, s.college_email, year]);
  // Student 0: Form-I + Form-II. Student 1: Form-I only.
  await insertForm1(a2026[0], YEAR_2); await insertForm2(a2026[0], YEAR_2);
  await insertForm1(a2026[1], YEAR_2);
  // Excluded: other school (same year) and same school other year.
  const b = data.students[SCHOOL_B][YEAR_2][0];
  await insertForm1(b, YEAR_2); await insertForm2(b, YEAR_2);
  const a2025 = data.students[SCHOOL_A][YEAR_1][0];
  await insertForm1(a2025, YEAR_1); await insertForm2(a2025, YEAR_1);
  if (duplicateLogin) {
    await pool.query(
      `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
       SELECT name, password, lower(college_email), lower(entry_number), school, year
         FROM public.student_login WHERE entry_number = $1`, [a2026[0].entry_number]);
  }
  return { professor, withForm2: a2026[0].entry_number, form1Only: a2026[1].entry_number };
}

for (const duplicateLogin of [false, true]) {
  const suffix = duplicateLogin ? ' (with duplicate-case student_login row)' : '';
  test(`PRESERVATION Internship list: exact-match rows once, ordered, Form-II joined; other school/year excluded${suffix}`, { skip }, async () => {
    const { professor, withForm2, form1Only } = await seedInternshipExact({ duplicateLogin });
    const response = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, {
      token: signProfessorToken(professor),
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const rows = response.body.data;
    assert.deepEqual(rows.map(r => r.entry_number), [withForm2, form1Only], 'ordered by name, entry_number; each once');
    assert.deepEqual(rows.map(r => r.form2_submitted), [true, false]);
    assert.deepEqual(rows.map(r => r.has_certificate), [true, false]);
    assert.ok(rows.every(r => String(r.session_year) === String(YEAR_2)));
  });

  for (const route of ['/internship-attendance', '/internship-marksheet']) {
    test(`PRESERVATION Internship CSV ${route}: exact-match Form-II rows once; other school/year excluded${suffix}`, { skip }, async () => {
      const { professor, withForm2 } = await seedInternshipExact({ duplicateLogin });
      const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token: signProfessorToken(professor) });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      assert.equal(response.headers.get('x-export-row-count'), '1');
      const body = String(response.body);
      assert.equal(body.split(withForm2).length - 1, 1, `CSV lists ${withForm2} once: ${body}`);
    });
  }
}

test('PRESERVATION Internship: 400 invalid year, 403 wrong-year assignment, 403 missing permission; empty tables give empty list', { skip }, async () => {
  const { professor } = await seedInternshipExact();
  const token = signProfessorToken(professor);
  const invalid = await app.request('GET', '/internship-submissions?year=abc', { token });
  assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  const wrongYear = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, {
    token: signProfessorToken(data.professors.internshipB),
  });
  assert.equal(wrongYear.status, 403, JSON.stringify(wrongYear.body));
  const noPermission = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor, { permissions: [] }),
  });
  assert.equal(noPermission.status, 403, JSON.stringify(noPermission.body));
  await pool.query('TRUNCATE public.internship_submission_form2, public.internship_submission_form1 CASCADE');
  const empty = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, { token });
  assert.equal(empty.status, 200, JSON.stringify(empty.body));
  assert.deepEqual(empty.body.data, []);
});

// ─────────────────────────────────────────────────────────────────────────────
// submissions-entry-numbers task 1: `members` array on the Project list.
// **Validates: Requirements 1.1, 1.2, 3.1**
// ─────────────────────────────────────────────────────────────────────────────
test('REAL members: team of 3 with uppercase team keys and lowercase logins lists all 3 members with names, ordered', { skip }, async () => {
  await resetData();
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
  const professor = data.professors.projectA;
  const students = data.students[SCHOOL_A][YEAR_2];
  const windowId = await seedWindow(pool, {
    professorId: professor.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  // Seed in reverse order so ordering by entry number is observable.
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [students[2], students[0], students[1]] });
  await seedProjectForm1(pool, { team, windowId });
  await lowercaseLogins(students);

  const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.length, 1, JSON.stringify(response.body.data));
  const row = response.body.data[0];
  const expected = [students[0], students[1], students[2]]
    .map(s => ({ entryNumber: s.entry_number, name: s.name }))
    .sort((a, b) => (a.entryNumber < b.entryNumber ? -1 : 1));
  assert.deepEqual(row.members, expected);
  assert.ok(row.members.every(m => m.entryNumber === m.entryNumber.toUpperCase() && m.name));
  // Previously returned fields are unchanged.
  assert.deepEqual(Object.keys(row).sort(), PROJECT_FIELDS_WITH_MEMBERS);
  const stored = (await pool.query(
    `SELECT entry_number, name, project_title, project_area, session_year, team_name, num_members,
            member2_name, member2_entry
       FROM public.project_submission_form1 WHERE id = $1`, [row.id])).rows[0];
  for (const [key, value] of Object.entries(stored)) assert.deepEqual(row[key], value, key);
});

test('REAL members: Form-I without a team link falls back to the submitter and member 2', { skip }, async () => {
  const { professor } = await seedProjectExact(1);
  const students = data.students[SCHOOL_A][YEAR_2];
  // Detach the team link of the existing Form-I and add a second member in the Form-I row only.
  await pool.query(
    `UPDATE public.project_submission_form1
        SET team_id = NULL, member2_entry = $2, member2_name = $3
      WHERE entry_number = $1 AND session_year::text = $4`,
    [students[0].entry_number, students[1].entry_number, students[1].name, String(YEAR_2)]);
  const response = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.data.length, 1, JSON.stringify(response.body.data));
  assert.deepEqual(response.body.data[0].members, [
    { entryNumber: students[0].entry_number, name: students[0].name },
    { entryNumber: students[1].entry_number, name: students[1].name },
  ]);

  // Without member 2 the fallback holds the submitter only.
  await pool.query(
    `UPDATE public.project_submission_form1 SET member2_entry = NULL, member2_name = NULL
      WHERE entry_number = $1 AND session_year::text = $2`, [students[0].entry_number, String(YEAR_2)]);
  const single = await app.request('GET', `/project-form1/submissions?year=${YEAR_2}`, {
    token: signProfessorToken(professor),
  });
  assert.deepEqual(single.body.data[0].members, [
    { entryNumber: students[0].entry_number, name: students[0].name },
  ]);
});
