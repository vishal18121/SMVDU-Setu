/**
 * REAL acceptance suite: Internship workflow (task 8.1).
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`
 * (Migrations A to D applied). All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/internshipWorkflow.e2e.postgres.test.js
 *
 * Tests share state and run in file order.
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  internshipAttendanceHeaders, internshipMarksheetHeaders,
} from './coordinatorCsv.js';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedPublication, seedWindow, signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const YEAR_3 = 2027;

let pool;
let app;
let data;
const state = {};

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
  data = await seedBaseData(pool);
});

after(async () => {
  if (skip) return;
  try {
    // Safety net: the atomicity test drops these itself.
    await pool?.query('DROP TRIGGER IF EXISTS e2e_fail_notification_insert ON public.notifications');
    await pool?.query('DROP FUNCTION IF EXISTS public.e2e_fail_notification_insert()');
    await app?.close();
    await pool?.end();
  } finally {
    await resetData();
  }
});

// ── Helpers ─────────────────────────────────────────────────────────────────

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const count = async (sql, params = []) => {
  const { rows: [row] } = await pool.query(`SELECT count(*)::int AS n FROM (${sql}) q`, params);
  return row.n;
};
const coordinatorToken = () => signProfessorToken(data.professors.internshipA);
const eventKey = id => `INTERNSHIP_FORM_PUBLISHED:${id}`;

async function createWindow(formType, year = YEAR_2) {
  const created = await app.request('POST', '/submission-window', {
    token: coordinatorToken(),
    body: { year: String(year), type: 'Internship', formType, start_date: '2000-01-01', end_date: '2099-12-31' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  return created.body.id;
}

const publish = (id, token = coordinatorToken()) =>
  app.request('POST', `/submission-window/${id}/publish`, { token });

async function listWindows(token = coordinatorToken()) {
  const response = await app.request('GET', '/submission-window/internship', { token });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data;
}
const findWindow = (list, id) =>
  [...list.form1, ...list.form2].find(form => Number(form.id) === Number(id));

async function visibleWindowIds(student) {
  const response = await app.request('GET', '/submission-window/active?type=Internship', {
    token: signStudentToken(student),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.map(row => Number(row.id));
}

async function notificationRecipients(windowId) {
  const { rows } = await pool.query(
    `SELECT n.recipient_student_entry_number AS entry, s.school, s.year
       FROM public.notifications n
       JOIN public.student_login s ON s.entry_number = n.recipient_student_entry_number
      WHERE n.event_key = $1`, [eventKey(windowId)]);
  return rows;
}

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('synthetic-certificate'),
]);

// No spacing or 503 retry: since task 17.2 the admission slot is released
// before the response is written and a busy slot is waited for in a bounded queue.
const postInternship = (student, windowId, options = {}) => postInternshipOnce(student, windowId, options);

async function postInternshipOnce(student, windowId, { certificate = false, ...extra } = {}) {
  const form = new FormData();
  const fields = {
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
    title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic location',
    start_date: '2026-01-01', end_date: '2026-02-01', ...extra,
  };
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  if (certificate) form.append('certificate_image', new Blob([PNG_BYTES], { type: 'image/png' }), 'certificate.png');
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

const schoolAYear2Students = () => data.students[SCHOOL_A][YEAR_2];

// ── Window creation and listing ─────────────────────────────────────────────

test('REAL: Form-I and Form-II windows are created and listed after a fresh request, unpublished', { skip }, async () => {
  state.form1 = await createWindow('FORM1');
  state.form2 = await createWindow('FORM2');
  state.otherYearForm1 = await createWindow('FORM1', YEAR_1);

  const list = await listWindows();
  const form1 = findWindow(list, state.form1);
  const form2 = findWindow(list, state.form2);
  assert.ok(form1 && form2, 'both windows are listed');
  assert.equal(form1.formType, 'FORM1');
  assert.equal(form2.formType, 'FORM2');
  assert.equal(Number(form1.year), YEAR_2);
  assert.equal(form1.published, false);
  assert.equal(form2.published, false);
  assert.ok(list.form1.some(f => f.id === state.form1));
  assert.ok(list.form2.some(f => f.id === state.form2));
  assert.ok(findWindow(list, state.otherYearForm1), 'general assignment covers all years');

  // Creation neither publishes nor notifies, and students cannot see the windows.
  assert.equal(await count('SELECT 1 FROM public.internship_form_publication'), 0);
  assert.equal(await count('SELECT 1 FROM public.notifications'), 0);
  for (const student of schoolAYear2Students()) {
    const visible = await visibleWindowIds(student);
    assert.equal(visible.includes(state.form1), false);
    assert.equal(visible.includes(state.form2), false);
  }
});

test('REAL: a coordinator of another school does not see these windows', { skip }, async () => {
  const list = await listWindows(signProfessorToken(data.professors.internshipB));
  assert.equal(findWindow(list, state.form1), undefined);
  assert.equal(findWindow(list, state.form2), undefined);
});

// ── Publishing ──────────────────────────────────────────────────────────────

test('REAL: publishing Form-I only leaves Form-II unpublished, notifies eligible students once, and is repeatable', { skip }, async () => {
  const first = await publish(state.form1);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.equal(first.body.alreadyPublished, false);
  assert.equal(first.body.notificationCount, schoolAYear2Students().length);

  const list = await listWindows();
  assert.equal(findWindow(list, state.form1).published, true);
  assert.equal(findWindow(list, state.form2).published, false);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [state.form1]), 1);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [state.form2]), 0);

  // Student visibility: Form-I visible, Form-II not, other school/session never.
  const [a0] = schoolAYear2Students();
  const visible = await visibleWindowIds(a0);
  assert.equal(visible.includes(state.form1), true);
  assert.equal(visible.includes(state.form2), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_A][YEAR_1][0])).includes(state.form1), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_B][YEAR_2][0])).includes(state.form1), false);
  assert.equal((await visibleWindowIds(data.students[SCHOOL_B][YEAR_1][0])).includes(state.form1), false);

  // Recipients: only school A, session 2026 students; one each.
  const recipients = await notificationRecipients(state.form1);
  assert.equal(recipients.length, schoolAYear2Students().length);
  assert.deepEqual(
    recipients.map(r => r.entry).sort(),
    schoolAYear2Students().map(s => s.entry_number).sort());
  assert.ok(recipients.every(r => r.school === SCHOOL_A && r.year === YEAR_2));

  // Repeated publish: no second publication row, no second notification.
  const again = await publish(state.form1);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.alreadyPublished, true);
  assert.equal(again.body.notificationCount, 0);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [state.form1]), 1);
  assert.equal((await notificationRecipients(state.form1)).length, schoolAYear2Students().length);
});

test('REAL: concurrent HTTP publish of Form-II yields one publication, one alreadyPublished:false, one notification per student', { skip }, async () => {
  const responses = await Promise.all(Array.from({ length: 4 }, () => publish(state.form2)));
  for (const response of responses) assert.equal(response.status, 200, JSON.stringify(response.body));
  const fresh = responses.filter(r => r.body.alreadyPublished === false);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].body.notificationCount, schoolAYear2Students().length);
  assert.equal(responses.filter(r => r.body.alreadyPublished === true).length, 3);

  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [state.form2]), 1);
  const recipients = await notificationRecipients(state.form2);
  assert.equal(recipients.length, schoolAYear2Students().length);
  assert.equal(new Set(recipients.map(r => r.entry)).size, recipients.length, 'one notification per student');
  assert.ok(recipients.every(r => r.school === SCHOOL_A && r.year === YEAR_2));
  assert.equal(findWindow(await listWindows(), state.form2).published, true);
});

test('REAL: two separate pg connections inserting the publication row concurrently yield exactly one winner', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: data.professors.internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const clientA = await connectGuarded(pool);
  const clientB = await connectGuarded(pool);
  try {
    assert.notEqual(
      (await clientA.query('SELECT pg_backend_pid() AS pid')).rows[0].pid,
      (await clientB.query('SELECT pg_backend_pid() AS pid')).rows[0].pid);
    const attempt = async client => {
      await client.query('BEGIN');
      try {
        const result = await client.query(
          `INSERT INTO public.internship_form_publication (submission_id, published_at)
           VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (submission_id) DO NOTHING`, [windowId]);
        await sleep(250); // hold the row so the other connection must wait on it
        await client.query('COMMIT');
        return result.rowCount;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      }
    };
    const results = await Promise.all([attempt(clientA), attempt(clientB)]);
    assert.deepEqual([...results].sort(), [0, 1]);
  } finally {
    clientA.release();
    clientB.release();
  }
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [windowId]), 1);
});

test('REAL: recipients exclude other schools and sessions', { skip }, async () => {
  const { rows } = await pool.query(
    `SELECT s.school, s.year, count(*)::int AS n
       FROM public.notifications n
       JOIN public.student_login s ON s.entry_number = n.recipient_student_entry_number
      WHERE n.event_key LIKE 'INTERNSHIP_FORM_PUBLISHED:%'
      GROUP BY s.school, s.year`);
  assert.deepEqual(rows.map(r => [r.school, r.year]), [[SCHOOL_A, YEAR_2]]);
  assert.equal(rows[0].n, 2 * schoolAYear2Students().length);
  // Nothing was addressed to professors.
  assert.equal(await count(
    `SELECT 1 FROM public.notifications
      WHERE event_key LIKE 'INTERNSHIP_FORM_PUBLISHED:%' AND recipient_professor_id IS NOT NULL`), 0);
});

test('REAL: a failing notification insert rolls back the publication (atomicity)', { skip }, async () => {
  const windowId = await createWindow('FORM1');
  state.atomicWindow = windowId;
  assert.ok(Number.isInteger(windowId));
  await pool.query(`
    CREATE OR REPLACE FUNCTION public.e2e_fail_notification_insert() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'e2e forced notification failure'; END $$`);
  await pool.query(`
    CREATE TRIGGER e2e_fail_notification_insert BEFORE INSERT ON public.notifications
    FOR EACH ROW WHEN (NEW.event_key = 'INTERNSHIP_FORM_PUBLISHED:${Number(windowId)}')
    EXECUTE FUNCTION public.e2e_fail_notification_insert()`);
  try {
    const failed = await publish(windowId);
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    assert.equal(await count(
      'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [windowId]), 0);
    assert.equal(await count(
      'SELECT 1 FROM public.notifications WHERE event_key = $1', [eventKey(windowId)]), 0);
    assert.equal(findWindow(await listWindows(), windowId).published, false);
    assert.equal((await visibleWindowIds(schoolAYear2Students()[0])).includes(windowId), false);
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS e2e_fail_notification_insert ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.e2e_fail_notification_insert()');
  }
  assert.equal(await count(
    `SELECT 1 FROM pg_trigger WHERE tgname = 'e2e_fail_notification_insert' AND NOT tgisinternal`), 0);

  // With the trigger gone, publishing succeeds and notifies everyone once.
  const recovered = await publish(windowId);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.body));
  assert.equal(recovered.body.alreadyPublished, false);
  assert.equal((await notificationRecipients(windowId)).length, schoolAYear2Students().length);
});

test('REAL: GET /student/notifications returns the publication notifications, one per window', { skip }, async () => {
  const [a0] = schoolAYear2Students();
  const response = await app.request('GET', '/student/notifications', { token: signStudentToken(a0) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const published = response.body.data.filter(n => n.notification_type === 'FORM_PUBLISHED');
  assert.equal(published.length, 3, 'form1, form2 and the recovered window');
  assert.equal(published.filter(n => n.title === 'Internship Form-I is available').length, 2);
  assert.equal(published.filter(n => n.title === 'Internship Form-II is available').length, 1);
  assert.ok(published.every(n => n.related_role === 'INTERNSHIP_COORDINATOR' && n.is_read === false));

  for (const other of [data.students[SCHOOL_B][YEAR_2][0], data.students[SCHOOL_A][YEAR_1][0]]) {
    const otherResponse = await app.request('GET', '/student/notifications', { token: signStudentToken(other) });
    assert.equal(otherResponse.status, 200);
    assert.equal(otherResponse.body.data.filter(n => n.notification_type === 'FORM_PUBLISHED').length, 0);
  }
});

// ── Student submissions ─────────────────────────────────────────────────────

test('REAL: Form-I submission succeeds, and a duplicate Form-I for the same session is rejected with 409', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();
  for (const student of [s0, s1, s2]) {
    const response = await postInternship(student, state.form1);
    assert.equal(response.status, 201, JSON.stringify(response.body));
  }
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form1'), 3);

  const duplicate = await postInternship(s1, state.form1, { title_of_work: 'Changed' });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form1 WHERE entry_number = $1', [s1.entry_number]), 1);
  const { rows: [row] } = await pool.query(
    'SELECT title_of_work FROM public.internship_submission_form1 WHERE entry_number = $1', [s1.entry_number]);
  assert.equal(row.title_of_work, 'Synthetic work');
});

test('REAL: Form-II submission stores the certificate, optional GitHub link and window_id; duplicate is rejected with 409', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();

  const withLink = await postInternship(s0, state.form2, {
    certificate: true, github_link: 'https://github.com/synthetic/repo',
  });
  assert.equal(withLink.status, 201, JSON.stringify(withLink.body));
  assert.match(withLink.body.certificate_url, /\/api\/internship-submissions\/2026\/certificate$/);
  for (const student of [s1, s2]) {
    const plain = await postInternship(student, state.form2, { certificate: true });
    assert.equal(plain.status, 201, JSON.stringify(plain.body));
  }
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form2'), 3);

  const { rows } = await pool.query(
    `SELECT entry_number, github_link, certificate_image, session_year, window_id
       FROM public.internship_submission_form2 ORDER BY entry_number`);
  assert.deepEqual(rows.map(r => [r.entry_number, r.github_link, r.session_year, r.window_id]), [
    [s0.entry_number, 'https://github.com/synthetic/repo', YEAR_2, state.form2],
    [s1.entry_number, null, YEAR_2, state.form2],
    [s2.entry_number, null, YEAR_2, state.form2],
  ]);
  assert.ok(rows.every(r => typeof r.certificate_image === 'string' && r.certificate_image.length > 0));

  // Duplicate Form-II for the same session: 409, row unchanged.
  const duplicate = await postInternship(s0, state.form2, { certificate: true, title_of_work: 'Changed' });
  assert.equal(duplicate.status, 409, JSON.stringify(duplicate.body));
  assert.equal(await count('SELECT 1 FROM public.internship_submission_form2'), 3);
  const { rows: [kept] } = await pool.query(
    'SELECT title_of_work FROM public.internship_submission_form2 WHERE entry_number = $1', [s0.entry_number]);
  assert.equal(kept.title_of_work, 'Synthetic work');
});

// ── Coordinator retrieval and CSV ───────────────────────────────────────────

test('REAL: coordinator retrieval and attendance and marksheet CSV list the submitted students', { skip }, async () => {
  const [s0, s1, s2] = schoolAYear2Students();
  const token = coordinatorToken();

  const submissions = await app.request('GET', `/internship-submissions?year=${YEAR_2}`, { token });
  assert.equal(submissions.status, 200, JSON.stringify(submissions.body));
  assert.deepEqual(
    submissions.body.data.map(r => r.entry_number).sort(),
    [s0, s1, s2].map(s => s.entry_number).sort());
  assert.ok(submissions.body.data.every(r => Number(r.session_year) === YEAR_2));
  assert.equal(
    submissions.body.data.find(r => r.entry_number === s0.entry_number).github_link,
    'https://github.com/synthetic/repo');

  const expected = {
    '/internship-attendance': internshipAttendanceHeaders,
    '/internship-marksheet': internshipMarksheetHeaders,
  };
  for (const [route, headers] of Object.entries(expected)) {
    const response = await app.request('GET', `${route}?year=${YEAR_2}`, { token });
    assert.equal(response.status, 200, String(response.body));
    assert.match(response.headers.get('content-type'), /^text\/csv/);
    const lines = String(response.body).split('\r\n');
    assert.equal(lines[0], headers.join(','));
    for (const student of [s0, s1, s2]) {
      assert.ok(
        lines.some(line => line.includes(`,${student.entry_number},${student.name},Synthetic work,`)),
        `${route} lists ${student.entry_number}`);
    }
    assert.equal(lines.filter(line => /^\d+,/.test(line)).length, 3);
  }
});

test('REAL: coordinators of another school or session are refused', { skip }, async () => {
  const otherToken = signProfessorToken(data.professors.internshipB); // school B, session 2025 only

  assert.equal((await app.request('GET', `/internship-submissions?year=${YEAR_2}`, { token: otherToken })).status, 403);
  for (const route of ['/internship-attendance', '/internship-marksheet']) {
    assert.equal((await app.request('GET', `${route}?year=${YEAR_2}`, { token: otherToken })).status, 403);
  }
  // Same school, assigned session: allowed but sees no school-A rows.
  const own = await app.request('GET', `/internship-submissions?year=${YEAR_1}`, { token: otherToken });
  assert.equal(own.status, 200);
  assert.deepEqual(own.body.data, []);

  // Cannot publish a school-A window (not found for this school).
  const foreign = await publish(state.otherYearForm1, otherToken);
  assert.equal(foreign.status, 404, JSON.stringify(foreign.body));
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [state.otherYearForm1]), 0);

  // Cannot publish a window of its own school for a session it is not assigned to.
  const wrongSession = await seedWindow(pool, {
    professorId: data.professors.internshipB.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const refused = await publish(wrongSession, otherToken);
  assert.equal(refused.status, 403, JSON.stringify(refused.body));
  assert.equal(await count(
    'SELECT 1 FROM public.internship_form_publication WHERE submission_id = $1', [wrongSession]), 0);
  assert.equal(await count('SELECT 1 FROM public.notifications WHERE event_key = $1', [eventKey(wrongSession)]), 0);

  // Students and unauthenticated callers are refused too.
  assert.equal((await publish(state.form1, signStudentToken(schoolAYear2Students()[0]))).status, 403);
  assert.equal((await app.request('POST', `/submission-window/${state.form1}/publish`)).status, 401);
});

// ── Migration B: Form-II is keyed by (entry_number, session_year) ───────────

test('REAL: Form-II for a different session is accepted and stores its own window_id', { skip }, async () => {
  const [, , s2] = schoolAYear2Students();
  const professorId = data.professors.internshipA.professor_id;
  const form1 = await seedWindow(pool, { professorId, year: YEAR_3, type: 'Internship', formType: 'FORM1' });
  const form2 = await seedWindow(pool, { professorId, year: YEAR_3, type: 'Internship', formType: 'FORM2' });
  await seedPublication(pool, form1, 'INTERNSHIP');
  await seedPublication(pool, form2, 'INTERNSHIP');

  // The same student moves to session 2027 (test-database fixture change only).
  await pool.query('UPDATE public.student_login SET year = $1 WHERE entry_number = $2', [YEAR_3, s2.entry_number]);
  try {
    const dates = { start_date: '2027-01-01', end_date: '2027-02-01' };
    const first = await postInternship(s2, form1, dates);
    assert.equal(first.status, 201, JSON.stringify(first.body));
    const second = await postInternship(s2, form2, { certificate: true, ...dates });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    assert.match(second.body.certificate_url, /\/api\/internship-submissions\/2027\/certificate$/);
  } finally {
    await pool.query('UPDATE public.student_login SET year = $1 WHERE entry_number = $2', [YEAR_2, s2.entry_number]);
  }

  const { rows } = await pool.query(
    `SELECT session_year, window_id FROM public.internship_submission_form2
      WHERE entry_number = $1 ORDER BY session_year`, [s2.entry_number]);
  assert.deepEqual(rows.map(r => [r.session_year, r.window_id]), [[YEAR_2, state.form2], [YEAR_3, form2]]);
  assert.equal(await count(
    'SELECT 1 FROM public.internship_submission_form1 WHERE entry_number = $1', [s2.entry_number]), 2);

  // The old single-column uniqueness is gone: both sessions' rows coexist.
  const { rows: [pk] } = await pool.query(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.internship_submission_form2'::regclass AND contype = 'p'`);
  assert.match(pk.def, /entry_number, session_year/);
});
