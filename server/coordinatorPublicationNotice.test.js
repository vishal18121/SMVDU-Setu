/**
 * Issue 10 (student-coordinator-workflow-stabilization-v1, task 4.10): coordinator notification
 * on first publication.
 *  - MOCKED: statement shape of insertCoordinatorPublicationNotice (stubbed client).
 *  - REAL: Internship/Project Form-I/Form-II against `smvdu_setu_e2e_test` only (synthetic data).
 *
 * REAL run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/coordinatorPublicationNotice.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { insertCoordinatorPublicationNotice } from './projectFormPublication.js';
import {
  TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled, resetData, seedBaseData,
  seedWindow, signProfessorToken, startApp,
} from './e2eTestSupport.js';

test('MOCKED issue 10: coordinator notice takes the event-key lock, then a guarded insert', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [], rowCount: /INSERT INTO public\.notifications/.test(sql) ? 1 : 0 };
    },
  };
  const count = await insertCoordinatorPublicationNotice(client, {
    kind: 'PROJECT', windowId: 7, formType: 'FORM2', academicYear: 2026,
    professorId: 'CSE001', roleCode: 'PROJECT_COORDINATOR',
  });
  assert.equal(count, 1);
  assert.equal(calls.length, 2);
  assert.match(calls[0].sql, /pg_advisory_xact_lock\(hashtext\(\$1\)\)/);
  assert.deepEqual(calls[0].values, ['COORDINATOR_FORM_PUBLISHED:PROJECT:7']);
  const insert = calls[1];
  assert.doesNotMatch(insert.sql, /ON\s+CONFLICT/i);
  assert.match(insert.sql, /WHERE NOT EXISTS[\s\S]*existing\.recipient_professor_id = \$3::varchar[\s\S]*existing\.event_key = \$4::varchar/);
  assert.match(insert.sql, /'FORM_PUBLISHED'/);
  assert.equal(insert.values[2], 'CSE001');
  assert.equal(insert.values[3], 'COORDINATOR_FORM_PUBLISHED:PROJECT:7');
  assert.equal(insert.values[4], 'PROJECT_COORDINATOR');
  assert.match(insert.values[1], /Project Form-II/);
  assert.match(insert.values[1], /2026/);
  assert.match(insert.values[1], /Published/);
});

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
let pool;
let app;
let data;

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
  data = await seedBaseData(pool, { studentsPerGroup: 4 });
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

const CASES = [
  { label: 'Internship Form-I', kind: 'INTERNSHIP', formType: 'FORM1', route: id => `/submission-window/${id}/publish`, owner: 'internshipA', table: 'internship_form_publication' },
  { label: 'Internship Form-II', kind: 'INTERNSHIP', formType: 'FORM2', route: id => `/submission-window/${id}/publish`, owner: 'internshipA', table: 'internship_form_publication' },
  { label: 'Project Form-I', kind: 'PROJECT', formType: 'FORM1', route: id => `/project-form/windows/${id}/publish`, owner: 'projectA', table: 'project_form_publication' },
  { label: 'Project Form-II', kind: 'PROJECT', formType: 'FORM2', route: id => `/project-form/windows/${id}/publish`, owner: 'projectA', table: 'project_form_publication' },
];

async function counts(coordinatorId, windowId, kind) {
  const key = `COORDINATOR_FORM_PUBLISHED:${kind}:${windowId}`;
  const { rows: [coordinator] } = await pool.query(
    `SELECT count(*)::int AS n FROM public.notifications
      WHERE recipient_professor_id = $1 AND event_key = $2`, [coordinatorId, key]);
  const { rows: [students] } = await pool.query(
    `SELECT count(*)::int AS n FROM public.notifications
      WHERE recipient_student_entry_number IS NOT NULL AND event_key LIKE $1`, [`%_FORM_PUBLISHED:${windowId}`]);
  return { coordinator: coordinator.n, students: students.n };
}

for (const item of CASES) {
  test(`REAL issue 10: ${item.label} creates one coordinator notification; repeat adds none`, { skip }, async () => {
    const coordinator = data.professors[item.owner];
    const windowId = await seedWindow(pool, {
      professorId: coordinator.professor_id, year: YEAR_2,
      type: item.kind === 'INTERNSHIP' ? 'Internship' : 'Project', formType: item.formType,
    });
    const token = signProfessorToken(coordinator);
    const first = await app.request('POST', item.route(windowId), { token });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.coordinatorNotified, 1);
    const afterFirst = await counts(coordinator.professor_id, windowId, item.kind);
    assert.equal(afterFirst.coordinator, 1);
    assert.equal(afterFirst.students, first.body.notificationCount, 'student notifications unchanged');

    const second = await app.request('POST', item.route(windowId), { token });
    assert.equal(second.status, 200);
    assert.equal(second.body.alreadyPublished, true);
    assert.deepEqual(await counts(coordinator.professor_id, windowId, item.kind), afterFirst);

    const { rows: [notice] } = await pool.query(
      `SELECT notification_type, related_role, sender_professor_id, message FROM public.notifications
        WHERE recipient_professor_id = $1 AND event_key = $2`,
      [coordinator.professor_id, `COORDINATOR_FORM_PUBLISHED:${item.kind}:${windowId}`]);
    assert.equal(notice.notification_type, 'FORM_PUBLISHED');
    assert.equal(notice.sender_professor_id, coordinator.professor_id);
    assert.match(notice.message, /Published/);
  });
}

test('REAL issue 10: a failing coordinator notification rolls the publication back; retry succeeds', { skip }, async () => {
  const item = CASES[0];
  const coordinator = data.professors[item.owner];
  const windowId = await seedWindow(pool, {
    professorId: coordinator.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  const token = signProfessorToken(coordinator);
  await pool.query(`CREATE OR REPLACE FUNCTION public.issue10_fail_coordinator_notice() RETURNS trigger
    LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic coordinator notice failure'; END; $$`);
  await pool.query(`CREATE TRIGGER issue10_fail_coordinator_notice BEFORE INSERT ON public.notifications
    FOR EACH ROW WHEN (NEW.recipient_professor_id IS NOT NULL AND NEW.event_key LIKE 'COORDINATOR_FORM_PUBLISHED:%')
    EXECUTE FUNCTION public.issue10_fail_coordinator_notice()`);
  try {
    const failed = await app.request('POST', item.route(windowId), { token });
    assert.equal(failed.status, 500, JSON.stringify(failed.body));
    const { rows: [pub] } = await pool.query(
      `SELECT count(*)::int AS n FROM public.${item.table} WHERE submission_id = $1`, [windowId]);
    assert.equal(pub.n, 0, 'publication rolled back');
    assert.deepEqual(await counts(coordinator.professor_id, windowId, item.kind), { coordinator: 0, students: 0 });
  } finally {
    await pool.query('DROP TRIGGER IF EXISTS issue10_fail_coordinator_notice ON public.notifications');
    await pool.query('DROP FUNCTION IF EXISTS public.issue10_fail_coordinator_notice()');
  }
  const retry = await app.request('POST', item.route(windowId), { token });
  assert.equal(retry.status, 200, JSON.stringify(retry.body));
  assert.equal(retry.body.coordinatorNotified, 1);
  assert.equal((await counts(coordinator.professor_id, windowId, item.kind)).coordinator, 1);
});
