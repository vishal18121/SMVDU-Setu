/**
 * REAL acceptance suite: "Close Form Now" (task 4.12, user addition A) for Internship and Project.
 * Runs the real Express app against the local test database `smvdu_setu_e2e_test`. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/formWindowClose.e2e.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, YEAR_1, YEAR_2, createGuardedPool, e2eEnabled, resetData, seedBaseData,
  seedPublication, seedWindow, signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;
let data;

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  app = await startApp();
  data = await seedBaseData(pool);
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

const studentA = () => data.students[SCHOOL_A][YEAR_2][0];

async function windowRow(id) {
  const { rows: [row] } = await pool.query(
    `SELECT to_char(start_date, 'YYYY-MM-DD') AS start_date,
            to_char(end_date, 'YYYY-MM-DD') AS end_date,
            to_char(CURRENT_DATE - 1, 'YYYY-MM-DD') AS yesterday,
            year, type, form_type, professor_id
       FROM public.submission WHERE submission_id = $1`, [id]);
  return row;
}

async function publicationSnapshot(table, id) {
  const { rows } = await pool.query(
    `SELECT submission_id, published_at FROM public.${table} WHERE submission_id = $1`, [id]);
  return JSON.stringify(rows);
}

async function visibleIds(type) {
  const response = await app.request('GET', `/submission-window/active?type=${type}&includeUpcoming=true`, {
    token: signStudentToken(studentA()),
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body.data.map(row => Number(row.id));
}

const WORKFLOWS = [
  {
    label: 'Internship', type: 'Internship', table: 'internship_form_publication',
    owner: () => data.professors.internshipA, otherSchool: () => data.professors.internshipB,
    otherRole: () => data.professors.projectA,
    closeRoute: id => `/submission-window/${id}/close`,
    listRoute: '/submission-window/internship',
    year: YEAR_2, wrongSessionYear: YEAR_1,
  },
  {
    label: 'Project', type: 'Project', table: 'project_form_publication',
    owner: () => data.professors.projectA, otherSchool: () => data.professors.projectB,
    otherRole: () => data.professors.internshipA,
    closeRoute: id => `/project-form/windows/${id}/close`,
    listRoute: '/project-form/windows',
    year: YEAR_2, wrongSessionYear: YEAR_1,
  },
];

for (const wf of WORKFLOWS) {
  test(`REAL ${wf.label}: close ends the window, hides it from students and leaves other rows alone`, { skip }, async () => {
    const owner = wf.owner();
    const base = { professorId: owner.professor_id, year: wf.year, type: wf.type };
    const form1 = await seedWindow(pool, { ...base, formType: 'FORM1' });
    const form2 = await seedWindow(pool, { ...base, formType: 'FORM2' });
    const upcoming = await seedWindow(pool, {
      ...base, formType: 'FORM1', startDate: '2098-01-01', endDate: '2099-01-01',
    });
    for (const id of [form1, form2, upcoming]) await seedPublication(pool, id, wf.type.toUpperCase());

    const before = await visibleIds(wf.type);
    for (const id of [form1, form2, upcoming]) assert.ok(before.includes(id), `window ${id} visible before close`);

    const token = signProfessorToken(owner);
    const form2Before = await windowRow(form2);
    const publicationBefore = await publicationSnapshot(wf.table, form1);

    // List shows open status first.
    const listed = await app.request('GET', wf.listRoute, { token });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    const listedForm1 = [...listed.body.data.form1, ...listed.body.data.form2].find(f => Number(f.id) === form1);
    assert.equal(listedForm1.closed, false);

    const closed = await app.request('POST', wf.closeRoute(form1), { token });
    assert.equal(closed.status, 200, JSON.stringify(closed.body));
    assert.equal(closed.body.closed, true);
    assert.equal(closed.body.alreadyClosed, false);

    const row = await windowRow(form1);
    assert.equal(row.end_date, row.yesterday);
    assert.equal(row.start_date, '2000-01-01' < row.yesterday ? '2000-01-01' : row.yesterday);
    assert.equal(await publicationSnapshot(wf.table, form1), publicationBefore, 'publication row unchanged');

    const after = await visibleIds(wf.type);
    assert.ok(!after.includes(form1), 'closed window leaves the student list');
    assert.ok(after.includes(form2), 'other window still visible');
    assert.deepEqual(await windowRow(form2), form2Before, 'other window dates unchanged');

    const relisted = await app.request('GET', wf.listRoute, { token });
    const relistedForm1 = [...relisted.body.data.form1, ...relisted.body.data.form2].find(f => Number(f.id) === form1);
    assert.equal(relistedForm1.closed, true);

    // Second close: 409 and nothing changes.
    const again = await app.request('POST', wf.closeRoute(form1), { token });
    assert.equal(again.status, 409, JSON.stringify(again.body));
    assert.equal(again.body.alreadyClosed, true);
    assert.deepEqual(await windowRow(form1), row);

    // Upcoming window: start_date is pulled back so it leaves the upcoming list as well.
    const closedUpcoming = await app.request('POST', wf.closeRoute(upcoming), { token });
    assert.equal(closedUpcoming.status, 200, JSON.stringify(closedUpcoming.body));
    const upcomingRow = await windowRow(upcoming);
    assert.equal(upcomingRow.start_date, upcomingRow.yesterday);
    assert.equal(upcomingRow.end_date, upcomingRow.yesterday);
    assert.ok(!(await visibleIds(wf.type)).includes(upcoming));
  });

  test(`REAL ${wf.label}: wrong school, wrong session, wrong role, student and anonymous callers are refused`, { skip }, async () => {
    const owner = wf.owner();
    const windowId = await seedWindow(pool, {
      professorId: owner.professor_id, year: wf.year, type: wf.type, formType: 'FORM1',
    });
    await seedPublication(pool, windowId, wf.type.toUpperCase());
    const untouched = await windowRow(windowId);

    // Another school's coordinator: the window is not found.
    const otherSchool = await app.request('POST', wf.closeRoute(windowId), { token: signProfessorToken(wf.otherSchool()) });
    assert.equal(otherSchool.status, 404, JSON.stringify(otherSchool.body));

    // Same school, coordinator not assigned to this session.
    const wrongYearWindow = await seedWindow(pool, {
      professorId: owner.professor_id, year: wf.wrongSessionYear, type: wf.type, formType: 'FORM1',
    });
    const wrongYearBefore = await windowRow(wrongYearWindow);
    const wrongSession = await app.request('POST', wf.closeRoute(wrongYearWindow), { token: signProfessorToken(owner) });
    // Internship coordinator A is assigned to every session, so only the Project coordinator is refused by session.
    if (wf.type === 'Project') {
      assert.equal(wrongSession.status, 403, JSON.stringify(wrongSession.body));
      assert.deepEqual(await windowRow(wrongYearWindow), wrongYearBefore);
    }

    // Other coordinator role, student, anonymous and invalid id.
    assert.equal((await app.request('POST', wf.closeRoute(windowId), { token: signProfessorToken(wf.otherRole()) })).status, 403);
    assert.equal((await app.request('POST', wf.closeRoute(windowId), { token: signStudentToken(studentA()) })).status, 403);
    assert.equal((await app.request('POST', wf.closeRoute(windowId))).status, 401);
    assert.equal((await app.request('POST', wf.closeRoute('abc'), { token: signProfessorToken(owner) })).status, 400);
    assert.equal((await app.request('POST', wf.closeRoute(999999999), { token: signProfessorToken(owner) })).status, 404);

    assert.deepEqual(await windowRow(windowId), untouched, 'refused calls change nothing');
  });
}

test('REAL Internship: closing refuses new submissions and keeps existing ones', { skip }, async () => {
  const owner = data.professors.internshipA;
  const windowId = await seedWindow(pool, {
    professorId: owner.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');

  const submit = async student => {
    const form = new FormData();
    const fields = {
      window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Synthetic area',
      title_of_work: 'Synthetic work', description: 'Synthetic description', location: 'Synthetic location',
      start_date: '2026-01-01', end_date: '2026-02-01',
    };
    for (const [key, value] of Object.entries(fields)) form.append(key, value);
    const response = await fetch(`${app.baseUrl}/internship-submission-form`, {
      method: 'POST', headers: { Cookie: `smvdu_token=${signStudentToken(student)}` }, body: form,
    });
    return response.status;
  };
  const rows = async () => (await pool.query('SELECT count(*)::int AS n FROM public.internship_submission_form1')).rows[0].n;

  const [first, second] = data.students[SCHOOL_A][YEAR_2];
  assert.equal(await submit(first), 201);
  assert.equal(await rows(), 1);

  const closed = await app.request('POST', `/submission-window/${windowId}/close`, { token: signProfessorToken(owner) });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));

  assert.equal(await submit(second), 403, 'existing closed-window rule');
  assert.equal(await rows(), 1, 'existing submission kept, no new one');
});

test('REAL Internship: a coordinator assigned only to another session cannot close the window', { skip }, async () => {
  const coordinator = data.professors.internshipB; // assigned to YEAR_1 only
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const before = await windowRow(windowId);
  const response = await app.request('POST', `/submission-window/${windowId}/close`, { token: signProfessorToken(coordinator) });
  assert.equal(response.status, 403, JSON.stringify(response.body));
  assert.deepEqual(await windowRow(windowId), before);
});
