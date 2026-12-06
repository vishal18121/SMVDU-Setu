/**
 * Bug condition exploration (spec form1-redesign-and-pending-schema-fixes, task 1, issue 5).
 *
 * Property 1 (Bug Condition): Form-I limits and publish notifications.
 *  - A Form-I with exactly 10 distinct `professor_login` faculty and valid members is stored with
 *    `faculty_preferences` of length 10 (single-step route POST /student/project-mentor/form1).
 *  - Publishing an executed allocation creates one notification per student.
 *
 * EXPECTED TO FAIL on unfixed code:
 *  - MAX_PREFERENCES = 3 rejects 10 preferences, and the single-step route does not exist.
 *  - POST /project-mentor/:sessionYear/publish only flips the run status (0 notifications).
 *
 * Pending schema (documented, not a failing test): see the last test. On a database without the
 * schedule/panel migrations the routes answer 503 SCHEMA_MIGRATION_PENDING. That is correct.
 *
 * Run (disposable database only, never the dev database):
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/form1Redesign.exploration.postgres.test.js
 *
 * **Validates: Requirements 1.9, 1.13, 2.9, 2.10, 2.13**
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled, resetData,
  seedAllocation, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const DOMAIN = 'Synthetic Domain';

let pool;
let app;
let data;
let faculty10;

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
  data = await seedBaseData(pool, { studentsPerGroup: 8 });

  // 10 School A professors that exist in professor_login (the trigger assigns the real id).
  faculty10 = [];
  for (let n = 1; n <= 10; n += 1) {
    const { rows: [row] } = await pool.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
      [`SYNF${n}`, `Synthetic Faculty ${n}`, SCHOOL_A, `synf${n}@example.invalid`]);
    faculty10.push(row.professor_id);
  }
  // Domain catalogue used by the legacy two-step route.
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
     VALUES ($1, $2, $3, $4)`,
    [data.professors.mentorA.professor_id, data.professors.mentorA.name_of_professor, SCHOOL_A, DOMAIN]);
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

const coordinatorToken = () => signProfessorToken(data.professors.projectA);
const studentsA = () => data.students[SCHOOL_A][YEAR_2];

test('REAL: a Form-I with exactly 10 distinct professor_login faculty is stored with 10 ranked preferences', { skip }, async () => {
  const [leader, mate] = studentsA();
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'PROJECT');

  // Diagnostic probe of the legacy two-step route on a different team, to record the cause.
  const [p1, p2] = studentsA().slice(4, 6);
  const legacyTeam = await app.request('POST', '/student/project-mentor/teams', {
    token: signStudentToken(p1), body: { academicSession: YEAR_2, members: [p1.entry_number, p2.entry_number] },
  });
  let legacyProbe = `legacy team create: ${legacyTeam.status}`;
  if (legacyTeam.status === 201) {
    const legacy = await app.request('POST', `/student/project-mentor/teams/${legacyTeam.body.data.id}/submission`, {
      token: signStudentToken(p1),
      body: {
        windowId: String(windowId), projectTitle: 'Legacy probe', description: 'Probe', domain: DOMAIN,
        facultyPreferences: faculty10,
      },
    });
    legacyProbe = `legacy submission with 10 preferences: ${legacy.status} ${JSON.stringify(legacy.body)}`;
  }

  const response = await app.request('POST', '/student/project-mentor/form1', {
    token: signStudentToken(leader),
    body: {
      windowId: String(windowId),
      entryNumber: leader.entry_number,
      name: leader.name,
      projectTitle: 'Ten preference project',
      description: 'Synthetic description',
      projectArea: DOMAIN,
      domain: DOMAIN,
      teamName: 'Synthetic Team',
      member1Name: mate.name,
      member1Entry: mate.entry_number,
      member2Name: '',
      member2Entry: '',
      facultyPreferences: faculty10.map((professorId, index) => ({ professorId, rank: index + 1 })),
    },
  });
  assert.ok([200, 201].includes(response.status),
    `Form-I with 10 preferences was not accepted: ${response.status} ${JSON.stringify(response.body)}\n${legacyProbe}`);

  const { rows } = await pool.query(
    `SELECT jsonb_array_length(faculty_preferences) AS n
       FROM public.project_submission_form1 WHERE entry_number = $1`, [leader.entry_number]);
  assert.equal(rows[0]?.n, 10, `stored preferences: ${JSON.stringify(rows)}\n${legacyProbe}`);
});

test('REAL: publishing an executed allocation creates one notification per student', { skip }, async () => {
  const [, , s2, s3] = studentsA();
  const windowId = await seedWindow(pool, {
    professorId: data.professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [s2, s3] });
  await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
  await pool.query(
    'UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
    [team.id, JSON.stringify([{ professorId: data.professors.mentorA.professor_id, rank: 1 }])]);

  const token = coordinatorToken();
  const executed = await app.request('POST', `/project-mentor/${YEAR_2}/execute`, { token, body: {} });
  assert.equal(executed.status, 201, `execute: ${JSON.stringify(executed.body)}`);
  const published = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token, body: {} });
  assert.equal(published.status, 200, `publish: ${JSON.stringify(published.body)}`);

  const { rows } = await pool.query(
    `SELECT recipient_student_entry_number AS entry, count(*)::int AS n
       FROM public.notifications
      WHERE recipient_student_entry_number = ANY($1::text[])
      GROUP BY 1 ORDER BY 1`,
    [[s2.entry_number, s3.entry_number]]);
  assert.deepEqual(rows.map(row => [row.entry, row.n]),
    [[s2.entry_number, 1], [s3.entry_number, 1]],
    `expected one notification per student after publish, found ${JSON.stringify(rows)}`);
});

test('DOCUMENTED (not a defect): without the migrations the schedule route answers 503 SCHEMA_MIGRATION_PENDING', { skip: 'documented only: needs a disposable database built with --upto 20261201_004; see task 10 audit' }, () => {});
