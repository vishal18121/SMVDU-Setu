/**
 * REAL regression suite (task 17.1): Internship Form-II `location` handling.
 * Runs the real Express app against `smvdu_setu_e2e_test`. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/internshipForm2Location.e2e.postgres.test.js
 *
 * Rule: location is optional in the UI and in Form-I. The Form-II column is NOT NULL,
 * so a blank location is stored as '' (the same value Form-I stores), never NULL.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, YEAR_2, createGuardedPool, e2eEnabled, resetData, seedBaseData,
  seedPublication, seedWindow, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;
let data;
let windowId;

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  app = await startApp();
  data = await seedBaseData(pool);
  windowId = await seedWindow(pool, {
    professorId: data.professors.internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM2',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');
  for (const student of data.students[SCHOOL_A][YEAR_2]) {
    await pool.query(
      `INSERT INTO public.internship_submission_form1
         (entry_number, name, college_email, mode, internship_area, title_of_work, description,
          location, start_date, end_date, session_year)
       VALUES ($1, $2, $3, 'offline', 'Synthetic area', 'Synthetic work', 'Synthetic', '',
               '2026-01-01', '2026-02-01', $4)`,
      [student.entry_number, student.name, student.college_email, YEAR_2]);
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

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

function listFiles(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]);
}

// No spacing: since task 17.2 rejected uploads do not consume the per-student quota.
async function postForm2(student, fields) {
  const form = new FormData();
  const all = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description',
    start_date: '2026-01-01', end_date: '2026-02-01', ...fields,
  };
  for (const [key, value] of Object.entries(all)) if (value !== undefined) form.append(key, value);
  form.append('certificate_image', new Blob([PNG_BYTES], { type: 'image/png' }), 'certificate.png');
  const response = await fetch(`${app.baseUrl}/internship-submission-form`, {
    method: 'POST',
    headers: { Cookie: `smvdu_token=${signStudentToken(student)}` },
    body: form,
  });
  const text = await response.text();
  let body = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  return { status: response.status, body };
}

const storedLocation = async student => {
  const { rows } = await pool.query(
    'SELECT location FROM public.internship_submission_form2 WHERE entry_number = $1', [student.entry_number]);
  return rows.length ? rows[0].location : undefined;
};

test('REAL: Form-II without a location field returns 201 and stores an empty location', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][0];
  const response = await postForm2(student, {});
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(await storedLocation(student), '');
});

test('REAL: Form-II with a whitespace-only location returns 201 and stores an empty location', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][1];
  const response = await postForm2(student, { location: '   ' });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(await storedLocation(student), '');
});

test('REAL: Form-II with a supplied location stores it trimmed', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][2];
  const response = await postForm2(student, { location: '  Synthetic Lab  ' });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(await storedLocation(student), 'Synthetic Lab');
});

test('REAL: an over-long location returns 400, writes no row and leaves no staged or stored file', { skip }, async () => {
  const student = data.students[SCHOOL_A][YEAR_2][3];
  const storageDir = process.env.SMVDU_PRIVATE_STORAGE_DIR;
  const before = listFiles(storageDir).length;
  const response = await postForm2(student, { location: 'x'.repeat(101) });
  assert.equal(response.status, 400, JSON.stringify(response.body));
  assert.match(response.body.error, /location must be at most 100/i);
  assert.equal(await storedLocation(student), undefined);
  // Cleanup runs in the route's finally block after the response is sent, so poll briefly.
  for (let i = 0; i < 40 && listFiles(storageDir).length !== before; i += 1) await sleep(50);
  assert.equal(listFiles(storageDir).length, before);

  // The student can still submit afterwards.
  const retry = await postForm2(student, { location: 'Synthetic Lab' });
  assert.equal(retry.status, 201, JSON.stringify(retry.body));
});
