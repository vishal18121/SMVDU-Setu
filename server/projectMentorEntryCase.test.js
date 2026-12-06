/**
 * Bug condition exploration (spec form1-redesign-and-pending-schema-fixes, task 1, issue 6).
 *
 * Property 1 (Bug Condition): entry numbers match case-insensitively.
 * A student whose stored `student_login.entry_number` is lower- or mixed-case must be
 * accepted by POST /student/project-mentor/teams for any case variant of that entry number.
 *
 * EXPECTED TO FAIL on unfixed code: the route upper-cases the input and compares it with
 * `entry_number = ANY($1)` (case-sensitive), so the lookup finds no row and the route answers
 * 400 "Every team member must be a student in your school."
 *
 * Run (disposable database only, never the dev database):
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/projectMentorEntryCase.test.js
 *
 * **Validates: Requirements 1.15, 2.15, 2.16**
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_2, collegeEmailFor, connectGuarded, createGuardedPool,
  e2eEnabled, resetData, seedBaseData, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;

/** Deterministic PRNG (mulberry32) so counterexamples are reproducible. */
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Random upper/lower-case variant of a string. */
function caseVariant(value, random) {
  return [...value].map(ch => (random() < 0.5 ? ch.toLowerCase() : ch.toUpperCase())).join('');
}

async function insertStudent(entry, school, year = YEAR_2) {
  await pool.query(
    `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
     VALUES ($1, 'synthetic-not-a-real-password-hash', $2, $3, $4, $5)`,
    [`Synthetic Case Student ${entry}`, collegeEmailFor(entry), entry, school, year]);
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
  await seedBaseData(pool);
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

const createTeam = (token, members) => app.request('POST', '/student/project-mentor/teams', {
  token, body: { academicSession: YEAR_2, members },
});

test('REAL: a lower-case stored entry number is accepted for the exact stored case (concrete case)', { skip }, async () => {
  const stored = '26sa901';
  await insertStudent(stored, SCHOOL_A);
  const token = signStudentToken({ name: 'Case Student', school: SCHOOL_A, college_email: collegeEmailFor(stored), entry_number: stored });
  const response = await createTeam(token, [stored]);
  assert.equal(response.status, 201,
    `entry "${stored}" stored as "${stored}" was rejected: ${response.status} ${JSON.stringify(response.body)}`);
});

test('REAL: generated case variants of stored lower/mixed-case entry numbers are accepted', { skip }, async () => {
  const random = prng(20261204);
  const failures = [];
  for (let index = 0; index < 8; index += 1) {
    const base = `26sa${910 + index}`;
    // Stored case is lower or mixed, never the canonical upper-case form.
    const stored = index % 2 === 0 ? base : `26Sa${910 + index}`;
    await insertStudent(stored, SCHOOL_A);
    const token = signStudentToken({ name: 'Case Student', school: SCHOOL_A, college_email: collegeEmailFor(stored), entry_number: stored });
    const typed = caseVariant(stored, random);
    const response = await createTeam(token, [typed]);
    if (response.status !== 201) failures.push({ stored, typed, status: response.status, error: response.body?.error });
  }
  assert.deepEqual(failures, [], `rejected valid in-school entries:\n${JSON.stringify(failures, null, 2)}`);
});

test('REAL: an in-school teammate stored in lower case is accepted in a two-member team', { skip }, async () => {
  const leader = '26sa930';
  const mate = '26sa931';
  await insertStudent(leader, SCHOOL_A);
  await insertStudent(mate, SCHOOL_A);
  const token = signStudentToken({ name: 'Case Student', school: SCHOOL_A, college_email: collegeEmailFor(leader), entry_number: leader });
  const response = await createTeam(token, [leader.toUpperCase(), mate.toUpperCase()]);
  assert.equal(response.status, 201,
    `team ${leader}+${mate} rejected: ${response.status} ${JSON.stringify(response.body)}`);
});

test('REAL: other-school and unknown members are still rejected and the entry number is named', { skip }, async () => {
  const leader = '26sa940';
  const foreign = '26sa941'; // same degree code as the leader, but enrolled in School B
  await insertStudent(leader, SCHOOL_A);
  await insertStudent(foreign, SCHOOL_B);
  const token = signStudentToken({ name: 'Case Student', school: SCHOOL_A, college_email: collegeEmailFor(leader), entry_number: leader });
  const response = await createTeam(token, [leader, foreign]);
  assert.equal(response.status, 400);
  assert.match(String(response.body?.error), new RegExp(foreign, 'i'),
    `message must name the entry number, got: ${response.body?.error}`);
});
