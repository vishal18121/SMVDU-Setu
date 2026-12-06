/**
 * REAL regression suite (task 17.2): certificate upload admission.
 * Runs the real Express app against `smvdu_setu_e2e_test`. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/certificateUploadAdmission.e2e.postgres.test.js
 *
 * Back-to-back and simultaneous Form-II uploads by different students must all
 * succeed without artificial delays or 503 retries, and failed uploads must not
 * consume a student's upload quota.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, YEAR_2, createGuardedPool, e2eEnabled, resetData, seedBaseData,
  seedPublication, seedWindow, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const STUDENTS = 8;

let pool;
let app;
let data;
let windowId;
let students;

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  app = await startApp();
  data = await seedBaseData(pool, { studentsPerGroup: STUDENTS });
  students = data.students[SCHOOL_A][YEAR_2];
  windowId = await seedWindow(pool, {
    professorId: data.professors.internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM2',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');
  for (const student of students) {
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

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

async function postForm2(student, fields = {}) {
  const form = new FormData();
  const all = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic Lab',
    start_date: '2026-01-01', end_date: '2026-02-01', ...fields,
  };
  for (const [key, value] of Object.entries(all)) form.append(key, value);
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

const form2Count = async entries => {
  const { rows: [row] } = await pool.query(
    'SELECT count(*)::int AS n FROM public.internship_submission_form2 WHERE entry_number = ANY($1)', [entries]);
  return row.n;
};

test('REAL: back-to-back Form-II uploads by four students all return 201 with no delay', { skip }, async () => {
  const batch = students.slice(0, 4);
  for (const student of batch) {
    const response = await postForm2(student);
    assert.equal(response.status, 201, `${student.entry_number}: ${JSON.stringify(response.body)}`);
  }
  assert.equal(await form2Count(batch.map(student => student.entry_number)), 4);
});

test('REAL: four simultaneous Form-II uploads (cap 3) all return 201; the extra one waits in the queue', { skip }, async () => {
  const batch = students.slice(4, 8);
  const responses = await Promise.all(batch.map(student => postForm2(student)));
  for (const [index, response] of responses.entries())
    assert.equal(response.status, 201, `${batch[index].entry_number}: ${JSON.stringify(response.body)}`);
  assert.equal(await form2Count(batch.map(student => student.entry_number)), 4);
});

test('REAL: rejected uploads (400 and duplicate 409) do not consume the student quota', { skip }, async () => {
  // Student 0 already has a Form-II. Seven rejected uploads exceed the old
  // "5 attempts per 15 minutes" allowance; none of them is rate limited.
  const student = students[0];
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const invalid = await postForm2(student, { location: 'x'.repeat(101) });
    assert.equal(invalid.status, 400, JSON.stringify(invalid.body));
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const duplicate = await postForm2(student);
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  }
  assert.equal(await form2Count([student.entry_number]), 1);
});

// -- Task 17.3: certificate_cleanup_failed on rejected duplicate uploads -----

function captureWarnings() {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  return { lines, restore() { console.warn = original; } };
}

// The capacity manager is frozen; wait on its metrics until every reservation
// (including the one finalized after the response) has been released.
async function waitForReservationsToSettle() {
  const { certificateStorageCapacity } = app.appModule;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    const metrics = certificateStorageCapacity.getMetrics();
    if (metrics.activeUploads === 0 && metrics.activeReservedBytes === '0') return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  assert.fail('certificate reservations did not settle: ' + JSON.stringify(certificateStorageCapacity.getMetrics()));
}

test('REAL: duplicate Form-II returns 409, logs no certificate_cleanup_failed, leaves no staged file and keeps accepted certificates', { skip }, async () => {
  const { certificateStorage } = app.appModule;
  const { rows: before } = await pool.query(
    'SELECT entry_number, certificate_image FROM public.internship_submission_form2 ORDER BY entry_number');
  assert.equal(before.length, STUDENTS);

  const warnings = captureWarnings();
  let duplicate;
  try {
    duplicate = await postForm2(students[1]);
    await waitForReservationsToSettle();
  } finally {
    warnings.restore();
  }
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.deepEqual(warnings.lines.filter(line => line.includes('certificate_cleanup_failed')), []);

  const files = await certificateStorage.inspectFiles();
  assert.deepEqual(files.filter(file => file.area === 'staging'), [], 'no orphaned staged file');
  const objectNames = files.filter(file => file.area === 'objects').map(file => file.name).sort();
  assert.deepEqual(objectNames, before.map(row => row.certificate_image).sort(),
    'every accepted certificate (including the duplicate student\'s) is still present and nothing extra was left');
  const { rows: after } = await pool.query(
    'SELECT entry_number, certificate_image FROM public.internship_submission_form2 ORDER BY entry_number');
  assert.deepEqual(after, before);
});

// Must stay the last test: it stops the capacity manager.
test('REAL: a rejected upload finishing while the app shuts down is not reported as a cleanup failure', { skip }, async () => {
  const { certificateStorage, certificateStorageCapacity } = app.appModule;
  const originalCleanupStaged = certificateStorage.cleanupStagedFile;
  let releaseCleanup;
  const cleanupGate = new Promise(resolve => { releaseCleanup = resolve; });
  let cleanupReached;
  const reachedCleanup = new Promise(resolve => { cleanupReached = resolve; });
  let stagedCleanupDone;
  const stagedCleanedUp = new Promise(resolve => { stagedCleanupDone = resolve; });
  // Fail instead of hanging if the route never reaches the gated step.
  const within = (promise, label) => {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out waiting for ${label}`)), 15_000);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
  };
  // Reproduce the teardown ordering: the rejected (409) request's staged-file
  // cleanup is still running when startApp().close() stops the capacity manager.
  // The duplicate returns 409 before promotion, so no object cleanup happens.
  certificateStorage.cleanupStagedFile = async (...args) => {
    cleanupReached();
    try {
      await cleanupGate;
      return await originalCleanupStaged.apply(certificateStorage, args);
    } finally { stagedCleanupDone(); }
  };
  const warnings = captureWarnings();
  try {
    const duplicate = await postForm2(students[2]);
    assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
    await within(reachedCleanup, 'cleanupStagedFile to be called');
    const stopping = certificateStorageCapacity.stop();
    releaseCleanup();
    await within(stagedCleanedUp, 'cleanupStagedFile to finish');
    await within(stopping, 'capacity manager stop');
    // finish() resolves synchronously once stopping; let the route's finally observe it.
    for (let tick = 0; tick < 5; tick += 1) await new Promise(resolve => setImmediate(resolve));
  } finally {
    certificateStorage.cleanupStagedFile = originalCleanupStaged;
    warnings.restore();
  }
  assert.equal(certificateStorageCapacity.isShuttingDown(), true);
  assert.deepEqual(warnings.lines.filter(line => line.includes('certificate_cleanup_failed')), []);
});
