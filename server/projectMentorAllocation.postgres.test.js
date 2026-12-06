import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { registerProjectMentorRoutes } from './projectMentorAllocation.js';
import {
  createF036Pool,
  f036Target,
  f036TestConfiguration,
} from './f036PostgresTestSupport.js';

const TEAM_IDS = [41, 42, 43, 44, 45, 46];
const TEST_RUN_TITLE = `F036 integration ${randomUUID()}`;
const TEST_OTHER_TEAM_TITLE = `${TEST_RUN_TITLE} other team`;
const TEST_CORRECTED_TITLE = `${TEST_RUN_TITLE} corrected`;
const TEST_NONMEMBER_ENTRY = `F036-${randomUUID()}`;
const TEST_TEAM_CREATE_ROLL = String(Number.parseInt(randomUUID().slice(0, 8), 16) % 999 + 1).padStart(3, '0');
const TEST_TEAM_CREATE_ENTRY = `26BCS${TEST_TEAM_CREATE_ROLL}`;
const TEST_TEAM_CREATE_GROUP = `PRJ-2026-${TEST_TEAM_CREATE_ROLL}`;
const TEST_TEAM_CREATE_NAME = 'Synthetic F036 team-creation student';
const TEST_STUDENT_A1 = { role: 'student', entryNumber: '24BCS001', school: 'School A' };
const TEST_STUDENT_A2 = { role: 'student', entryNumber: '24BCS002', school: 'School A' };

function registeredRoutes(pool) {
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method.toUpperCase()} ${path}`, handlers);
  }]));
  const requireAuth = (req, res, next) => req.user
    ? next()
    : res.status(401).json({ error: 'Not authenticated.' });
  const requireStudent = (req, res, next) => req.user?.role === 'student'
    ? next()
    : res.status(403).json({ error: 'Only students may access this route.' });
  registerProjectMentorRoutes(app, { pool, requireAuth, requireStudent });
  return routes;
}

async function invokeRoute(handlers, {
  user = TEST_STUDENT_A1, windowId = 8100, body = {}, query = {}, method = 'POST',
} = {}) {
  const req = {
    params: {},
    query: { windowId: String(windowId), ...query },
    body: { windowId: String(windowId), projectTitle: TEST_RUN_TITLE,
      description: 'Synthetic integration-test description', ...body },
    user,
    method,
  };
  const res = {
    statusCode: 200,
    headersSent: false,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; this.headersSent = true; return this; },
  };
  async function run(index) {
    if (index >= handlers.length) return;
    let continued = false;
    const result = handlers[index](req, res, () => { continued = true; });
    if (result && typeof result.then === 'function') await result;
    if (continued) await run(index + 1);
  }
  await run(0);
  return res;
}

function form2Route(routes, method = 'POST') {
  const route = routes.get(`${method} /student/project-mentor/form2`);
  assert.ok(route, `registered ${method} Form-II route exists`);
  return route;
}

async function clearSyntheticSubmissions(pool) {
  await pool.query(
    `DELETE FROM public.project_submission_form2
      WHERE team_id = ANY($1::bigint[])
        AND project_title = ANY($2::text[])`,
    [TEAM_IDS, [TEST_RUN_TITLE, TEST_CORRECTED_TITLE, TEST_OTHER_TEAM_TITLE]],
  );
  const { rows: [remaining] } = await pool.query(
    `SELECT COUNT(*)::integer AS count
       FROM public.project_submission_form2
      WHERE team_id = ANY($1::bigint[])
        AND project_title = ANY($2::text[])`,
    [TEAM_IDS, [TEST_RUN_TITLE, TEST_CORRECTED_TITLE, TEST_OTHER_TEAM_TITLE]],
  );
  assert.equal(remaining.count, 0, 'all rows owned by this integration run were removed');
}

async function form2Rows(pool, teamId) {
  const { rows } = await pool.query(
    `SELECT window_id, entry_number, name, project_title, description,
            team_id, group_id, academic_session, mentor_faculty, school, year,
            entry_numbers, submitted_at
       FROM public.project_submission_form2
      WHERE team_id = $1
      ORDER BY submitted_at, entry_number`,
    [teamId],
  );
  return rows;
}

async function restoreSyntheticTeamMember(pool) {
  const expected = {
    team_id: 41,
    academic_session: 2026,
    entry_number: '24BCS002',
    student_name: 'Synthetic Team Snapshot A2',
    member_order: 2,
  };
  const selectOwnedRow = () => pool.query(
    `SELECT team_id::integer AS team_id, academic_session, entry_number,
            student_name, member_order
       FROM public.project_mentor_team_members
      WHERE team_id = $1 AND entry_number = $2
      ORDER BY member_order`,
    [expected.team_id, expected.entry_number],
  );
  const { rows: before } = await selectOwnedRow();
  if (before.length === 0) {
    await pool.query(
      `INSERT INTO public.project_mentor_team_members
         (team_id, academic_session, entry_number, student_name, member_order)
       VALUES ($1, $2, $3, $4, $5)`,
      [expected.team_id, expected.academic_session, expected.entry_number,
        expected.student_name, expected.member_order],
    );
  }
  const { rows: restored } = await selectOwnedRow();
  assert.deepEqual(restored, [expected],
    'team 41 contains exactly the expected restored synthetic membership row');
}

async function assertPreparedSchema(pool) {
  const { rows: [relations] } = await pool.query(
    `SELECT to_regclass('public.student_login')::text AS students,
            to_regclass('public.professor_login')::text AS professors,
            to_regclass('public.submission')::text AS windows,
            to_regclass('public.project_submission_form2')::text AS form2,
            to_regclass('public.project_mentor_teams')::text AS teams,
            to_regclass('public.project_mentor_team_members')::text AS members,
            to_regclass('public.project_mentor_allocation_runs')::text AS runs,
            to_regclass('public.project_mentor_assignments')::text AS assignments`,
  );
  for (const name of ['students', 'professors', 'windows', 'form2', 'teams', 'members', 'runs', 'assignments']) {
    assert.ok(relations[name], `required isolated baseline relation ${name} exists`);
  }

  const { rows: columns } = await pool.query(
    `SELECT column_name, data_type
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
        AND column_name IN ('team_id', 'group_id', 'academic_session', 'window_id', 'entry_numbers')`,
  );
  const types = Object.fromEntries(columns.map(column => [column.column_name, column.data_type]));
  assert.deepEqual(types, {
    team_id: 'bigint', group_id: 'character varying', academic_session: 'integer',
    window_id: 'integer', entry_numbers: 'jsonb',
  }, 'F-03.6 normalized Form-II columns are present');

  const { rows: [index] } = await pool.query(
    `SELECT index_def.indisunique AS is_unique,
            index_def.indisvalid AS is_valid,
            pg_get_indexdef(index_def.indexrelid, 1, TRUE) AS first_key,
            pg_get_indexdef(index_def.indexrelid, 2, TRUE) AS second_key,
            pg_get_expr(index_def.indpred, index_def.indrelid) AS predicate
       FROM pg_index index_def
       JOIN pg_class index_class ON index_class.oid = index_def.indexrelid
      WHERE index_def.indrelid = 'public.project_submission_form2'::regclass
        AND index_class.relname = 'uq_project_submission_form2_team_session'`,
  );
  assert.ok(index?.is_unique && index.is_valid, 'annual team uniqueness index is valid and unique');
  assert.equal(index.first_key, 'team_id');
  assert.equal(index.second_key, 'academic_session');
  assert.match(index.predicate, /team_id IS NOT NULL/);
  assert.match(index.predicate, /academic_session IS NOT NULL/);

  const { rows: [fkSummary] } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE conname = 'fk_project_submission_form2_team')::integer AS team_fk,
            COUNT(*) FILTER (WHERE conname = 'fk_project_submission_form2_window')::integer AS window_fk
       FROM pg_constraint
      WHERE conrelid = 'public.project_submission_form2'::regclass AND contype = 'f'`,
  );
  assert.deepEqual(fkSummary, { team_fk: 1, window_fk: 1 }, 'migration foreign keys are installed');

  const { rows: [historical] } = await pool.query(
    `SELECT COUNT(*)::integer AS count
       FROM public.project_submission_form2
      WHERE entry_number = '24BCS001' AND team_id IS NULL
        AND window_id IS NULL AND academic_session IS NULL`,
  );
  assert.equal(historical.count, 1, 'the unassociated synthetic historical Form-II row survived migration');

  const { rows: [preexistingTeamSubmissions] } = await pool.query(
    `SELECT COUNT(*)::integer AS count
       FROM public.project_submission_form2
      WHERE team_id = ANY($1::bigint[])`,
    [TEAM_IDS],
  );
  assert.equal(preexistingTeamSubmissions.count, 0,
    'the dedicated baseline has no leftover Form-II rows; refusing to clear prior state');

  const { rows: fixtureRows } = await pool.query(
    `SELECT id, group_id, school, academic_session, status, created_by
       FROM public.project_mentor_teams
      WHERE id = ANY($1::bigint[])
      ORDER BY id`,
    [TEAM_IDS],
  );
  assert.deepEqual(fixtureRows.map(row => ({
    id: Number(row.id), groupId: row.group_id, school: row.school,
    session: row.academic_session, status: row.status, createdBy: row.created_by,
  })), [
    { id: 41, groupId: 'PRJ-2026-A-TEAM', school: 'School A', session: 2026, status: 'ALLOCATED', createdBy: '24BCS001' },
    { id: 42, groupId: 'PRJ-2026-A-WAIT', school: 'School A', session: 2026, status: 'WAITLISTED', createdBy: '24BCS004' },
    { id: 43, groupId: 'PRJ-2025-B-EXEC', school: 'School B', session: 2025, status: 'ALLOCATED', createdBy: '25BCS001' },
    { id: 44, groupId: 'PRJ-2026-A-CROSS', school: 'School A', session: 2026, status: 'ALLOCATED', createdBy: '24BCS006' },
    { id: 45, groupId: 'PRJ-2026-A-OVERSIZE', school: 'School A', session: 2026, status: 'DRAFT', createdBy: '24BCS007' },
    { id: 46, groupId: 'PRJ-2026-A-MISSING', school: 'School A', session: 2026, status: 'DRAFT', createdBy: '24BCS011' },
  ], 'team identifiers and contents match the synthetic fixture before any cleanup or mutation');
  const { rows: roster } = await pool.query(
    `SELECT entry_number, student_name, member_order
       FROM public.project_mentor_team_members
      WHERE team_id = 41 AND entry_number = ANY($1::varchar[])`,
    [['24BCS001', '24BCS002', '24BCS003']],
  );
  assert.deepEqual(roster.sort((left, right) => left.member_order - right.member_order), [
    { entry_number: '24BCS001', student_name: 'Synthetic Team Snapshot A1', member_order: 1 },
    { entry_number: '24BCS002', student_name: 'Synthetic Team Snapshot A2', member_order: 2 },
    { entry_number: '24BCS003', student_name: 'Synthetic Team Snapshot A3', member_order: 3 },
  ], 'the exact owned three-member roster is present before any test mutation');

  const { rows: [extraWindow] } = await pool.query(
    `SELECT COUNT(*)::integer AS count FROM public.submission WHERE submission_id = 8201`,
  );
  assert.equal(extraWindow.count, 0, 'temporary wrong-school window identifier is unused');

  const { rows: [form2Window] } = await pool.query(
    `SELECT submission_id, professor_id, year, type, form_type,
            start_date::text AS start_date, end_date::text AS end_date
       FROM public.submission WHERE submission_id = 8100`,
  );
  assert.deepEqual(form2Window, {
    submission_id: 8100,
    professor_id: 'PCOORDA',
    year: 2026,
    type: 'Project',
    form_type: 'FORM2',
    start_date: '2000-01-01',
    end_date: '2099-12-31',
  }, 'window 8100 matches the owned synthetic School A Form-II fixture');

  const { rows: [nonmember] } = await pool.query(
    `SELECT COUNT(*)::integer AS count FROM public.student_login WHERE entry_number = $1`,
    [TEST_NONMEMBER_ENTRY],
  );
  assert.equal(nonmember.count, 0, 'temporary non-member identity is unused');
}

async function waitForLockWaiters(pool, pids, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  let lastObserved = [];
  while (Date.now() < deadline) {
    const { rows } = await pool.query(
      `SELECT pid, state, wait_event_type, wait_event
         FROM pg_stat_activity
        WHERE pid = ANY($1::integer[])`,
      [pids],
    );
    lastObserved = rows;
    if (rows.length === pids.length && rows.every(row => row.wait_event_type === 'Lock')) return;
    await new Promise(resolve => setImmediate(resolve));
  }
  const observedByPid = new Map(lastObserved.map(row => [row.pid, row]));
  const diagnostics = pids.map(pid => {
    const row = observedByPid.get(pid);
    return row
      ? `pid=${pid} state=${row.state ?? 'unknown'} wait_event_type=${row.wait_event_type ?? 'none'} wait_event=${row.wait_event ?? 'none'}`
      : `pid=${pid} state=not-visible wait_event_type=unknown wait_event=unknown`;
  });
  throw new Error(`Timed out waiting for PostgreSQL lock waits: ${diagnostics.join('; ')}`);
}

async function backendWaitDiagnostics(pool, pids) {
  if (!pids.length) return 'no backend PIDs were captured';
  const { rows } = await pool.query(
    `SELECT pid, state, wait_event_type, wait_event
       FROM pg_stat_activity
      WHERE pid = ANY($1::integer[])`,
    [pids],
  );
  const byPid = new Map(rows.map(row => [row.pid, row]));
  return pids.map(pid => {
    const row = byPid.get(pid);
    return row
      ? `pid=${pid} state=${row.state ?? 'unknown'} wait_event_type=${row.wait_event_type ?? 'none'} wait_event=${row.wait_event ?? 'none'}`
      : `pid=${pid} state=not-visible wait_event_type=unknown wait_event=unknown`;
  }).join('; ');
}

test('F-03.6 PostgreSQL integration: Form-II workflow against the prepared isolated baseline', {
  skip: f036TestConfiguration.skipReason ?? false,
}, async t => {
  let pool;
  let routes;
  let triggerCreated = false;
  let functionCreated = false;
  let formerMemberRemoved = false;
  let nonmemberCreated = false;
  let wrongSchoolWindowCreated = false;
  let windowClosed = false;
  let teamCreationStudentCreated = false;
  let releaseEvents = 0;
  let baselineReady = false;

  try {
    pool = createF036Pool();
    routes = registeredRoutes(pool);
    pool.on('release', () => { releaseEvents += 1; });
    // Every pool connection checks server-reported database, role, port and address
    // before it is handed to route code. This first connection also confirms setup.
    const identityCheck = await pool.connect();
    identityCheck.release();
    await assertPreparedSchema(pool);
    baselineReady = true;

    await t.test('student team creation persists the verified identity and roster in one committed team', async () => {
      const { rows: [collision] } = await pool.query(
        `SELECT
           EXISTS (SELECT 1 FROM public.student_login WHERE entry_number = $1) AS student_exists,
           EXISTS (SELECT 1 FROM public.project_mentor_teams WHERE group_id = $2) AS group_exists`,
        [TEST_TEAM_CREATE_ENTRY, TEST_TEAM_CREATE_GROUP],
      );
      assert.equal(collision.student_exists || collision.group_exists, false,
        'randomized test-owned identity and group ID must not collide with existing data');
      await pool.query(
        `INSERT INTO public.student_login (entry_number, name, school) VALUES ($1, $2, 'School A')`,
        [TEST_TEAM_CREATE_ENTRY, TEST_TEAM_CREATE_NAME],
      );
      teamCreationStudentCreated = true;

      const createRoute = routes.get('POST /student/project-mentor/teams');
      assert.ok(createRoute, 'student team-creation route is registered');
      const response = await invokeRoute(createRoute, {
        user: { role: 'student', entryNumber: TEST_TEAM_CREATE_ENTRY, school: 'School A' },
        body: { academicSession: 2026, members: [TEST_TEAM_CREATE_ENTRY] },
      });
      assert.equal(response.statusCode, 201);
      assert.equal(response.body.data.group_id, TEST_TEAM_CREATE_GROUP);
      assert.equal(response.body.data.academic_session, 2026);
      assert.deepEqual(response.body.data.members, [{ entryNumber: TEST_TEAM_CREATE_ENTRY, name: TEST_TEAM_CREATE_NAME }]);

      const { rows: teams } = await pool.query(
        `SELECT id, group_id, school, academic_session, admission_year, created_by, status
           FROM public.project_mentor_teams
          WHERE group_id = $1 AND school = 'School A' AND academic_session = 2026
            AND created_by = $2`,
        [TEST_TEAM_CREATE_GROUP, TEST_TEAM_CREATE_ENTRY],
      );
      assert.equal(teams.length, 1, 'exactly one team row committed for the synthetic request');
      assert.equal(teams[0].admission_year, 2026);
      assert.equal(teams[0].status, 'DRAFT');

      const { rows: members } = await pool.query(
        `SELECT academic_session, entry_number, student_name, member_order
           FROM public.project_mentor_team_members WHERE team_id = $1`,
        [teams[0].id],
      );
      assert.deepEqual(members, [{ academic_session: 2026, entry_number: TEST_TEAM_CREATE_ENTRY,
        student_name: TEST_TEAM_CREATE_NAME, member_order: 1 }]);
    });

    await pool.query(
      `INSERT INTO public.student_login (entry_number, name, school)
       VALUES ($1, 'Synthetic F036 non-member', 'School A')`,
      [TEST_NONMEMBER_ENTRY],
    );
    nonmemberCreated = true;

    await pool.query(
      `INSERT INTO public.submission
         (submission_id, professor_id, year, type, form_type, start_date, end_date)
       VALUES (8201, 'PCOORDB', 2026, 'Project', 'FORM2', DATE '2000-01-01', DATE '2099-12-31')`,
    );
    wrongSchoolWindowCreated = true;

    // Remove only rows created by this integration suite, after exact target and
    // prepared synthetic-baseline checks above; leave the historical NULL row alone.
    await clearSyntheticSubmissions(pool);

    await t.test('a current team member submits with database-authoritative identity, team, roster and mentor', async () => {
      assert.equal((await invokeRoute(form2Route(routes), { user: null })).statusCode, 401,
        'the route authorization chain rejects an unauthenticated caller');
      const response = await invokeRoute(form2Route(routes), {
        user: TEST_STUDENT_A1,
        body: {
          entry_number: 'FORGED-ENTRY', name: 'Forged Name', team_id: 42,
          group_id: 'FORGED-GROUP', school: 'School B', academic_session: 2025,
          year: 2025, mentor_name: 'Forged Mentor', mentor_faculty: 'Forged Faculty',
        },
      });
      assert.equal(response.statusCode, 201);
      const [row] = await form2Rows(pool, 41);
      assert.ok(row);
      assert.equal(row.entry_number, '24BCS001', 'legacy leader identity is from the persisted roster');
      assert.equal(row.name, 'Synthetic Team Snapshot A1');
      assert.equal(row.team_id, '41');
      assert.equal(row.group_id, 'PRJ-2026-A-TEAM');
      assert.equal(row.school, 'School A');
      assert.equal(row.academic_session, 2026);
      assert.equal(row.window_id, 8100);
      assert.equal(row.mentor_faculty, 'Synthetic Mentor A');
      assert.deepEqual(row.entry_numbers, [
        { entryNumber: '24BCS001', name: 'Synthetic Team Snapshot A1' },
        { entryNumber: '24BCS002', name: 'Synthetic Team Snapshot A2' },
        { entryNumber: '24BCS003', name: 'Synthetic Team Snapshot A3' },
      ]);
    });

    await t.test('current member retrieval is team-scoped and a non-member is denied', async () => {
      await pool.query(
        `INSERT INTO public.project_submission_form2
           (window_id, entry_number, name, project_title, description, team_id,
            group_id, academic_session, school, year, entry_numbers)
         VALUES (8100, '24BCS004', 'Synthetic Waitlisted Student', $1,
                 'Synthetic other-team record', 42, 'PRJ-2026-A-WAIT', 2026,
                 'School A', 2026, '[{"entryNumber":"24BCS004","name":"Synthetic Waitlisted Student"}]'::jsonb)`,
        [TEST_OTHER_TEAM_TITLE],
      );

      const currentMember = await invokeRoute(form2Route(routes, 'GET'), {
        method: 'GET',
        user: TEST_STUDENT_A1,
        query: { teamId: '42', team_id: '42', groupId: 'PRJ-2026-A-WAIT' },
        body: { teamId: '42', team_id: '42', groupId: 'PRJ-2026-A-WAIT' },
      });
      assert.equal(currentMember.statusCode, 200);
      assert.equal(currentMember.body.data.canSubmit, true);
      assert.deepEqual(currentMember.body.data.team, {
        groupId: 'PRJ-2026-A-TEAM', academicSession: 2026,
      });
      assert.equal(currentMember.body.data.submission.team_id, '41');
      assert.equal(currentMember.body.data.submission.project_title, TEST_RUN_TITLE);
      assert.notEqual(currentMember.body.data.submission.project_title, TEST_OTHER_TEAM_TITLE);

      const nonmember = await invokeRoute(form2Route(routes, 'GET'), {
        method: 'GET',
        user: { role: 'student', entryNumber: TEST_NONMEMBER_ENTRY, school: 'School A' },
        query: { teamId: '41', team_id: '41', groupId: 'PRJ-2026-A-TEAM' },
      });
      assert.equal(nonmember.statusCode, 404);
    });

    await t.test('another current member corrects the same record without changing the original snapshot', async () => {
      await clearSyntheticSubmissions(pool);
      const submitted = await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A1 });
      assert.equal(submitted.statusCode, 201);
      const [before] = await form2Rows(pool, 41);
      const correction = await invokeRoute(form2Route(routes, 'PUT'), {
        user: TEST_STUDENT_A2,
        method: 'PUT',
        body: { projectTitle: TEST_CORRECTED_TITLE, description: 'Corrected synthetic description' },
      });
      assert.equal(correction.statusCode, 200);
      const [after] = await form2Rows(pool, 41);
      assert.equal((await form2Rows(pool, 41)).length, 1, 'correction updates one existing record');
      assert.equal(after.project_title, TEST_CORRECTED_TITLE);
      assert.deepEqual(after.entry_numbers, before.entry_numbers, 'the initial membership snapshot is immutable on correction');
      assert.equal(after.entry_number, before.entry_number);
      assert.equal(after.group_id, before.group_id);
    });

    await t.test('non-members and former members cannot submit or correct', async () => {
      await clearSyntheticSubmissions(pool);
      const outsider = await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: TEST_NONMEMBER_ENTRY, school: 'School A' },
      });
      assert.equal(outsider.statusCode, 404);
      assert.equal((await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '24BCS002', school: 'School A' },
      })).statusCode, 201, 'a current member can submit');
      await clearSyntheticSubmissions(pool);

      assert.equal((await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A1 })).statusCode, 201);
      formerMemberRemoved = true;
      try {
        const removed = await pool.query(
          `DELETE FROM public.project_mentor_team_members
            WHERE team_id = 41 AND academic_session = 2026
              AND entry_number = '24BCS002'
              AND student_name = 'Synthetic Team Snapshot A2' AND member_order = 2`,
        );
        assert.equal(removed.rowCount, 1, 'removed only the verified synthetic former-member row');
        const formerMember = await invokeRoute(form2Route(routes, 'PUT'), {
          user: TEST_STUDENT_A2, method: 'PUT',
        });
        assert.equal(formerMember.statusCode, 404);
        assert.equal((await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A2 })).statusCode, 404,
          'a former member cannot submit after leaving the team');
        assert.equal((await form2Rows(pool, 41)).length, 1, 'denial leaves the existing submission untouched');
      } finally {
        await restoreSyntheticTeamMember(pool);
        formerMemberRemoved = false;
      }
    });

    await t.test('waitlisted and unpublished allocations are rejected', async () => {
      assert.equal((await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '24BCS004', school: 'School A' },
      })).statusCode, 403, 'waitlisted team is not eligible');
      assert.equal((await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '25BCS001', school: 'School B' }, windowId: 8200,
      })).statusCode, 403, 'an ALLOCATED assignment in an EXECUTED, unpublished run is not eligible');
      assert.equal((await form2Rows(pool, 42)).length, 0);
      assert.equal((await form2Rows(pool, 43)).length, 0);
    });

    await t.test('only matching school, session, FORM2 type and open window are accepted', async () => {
      await clearSyntheticSubmissions(pool);
      for (const [windowId, user, expectedStatus] of [
        [8101, TEST_STUDENT_A1, 404], // same school/session, but FORM1
        [8102, TEST_STUDENT_A1, 404], // same school, wrong academic session
        [8201, TEST_STUDENT_A1, 404], // matching year/type, but other-school coordinator/window
        [8999, TEST_STUDENT_A1, 404], // nonexistent window
      ]) {
        const response = await invokeRoute(form2Route(routes), { user, windowId });
        assert.equal(response.statusCode, expectedStatus);
      }

      const closedResult = await pool.query(
        `UPDATE public.submission SET start_date = CURRENT_DATE - 2, end_date = CURRENT_DATE - 1
          WHERE submission_id = 8100 AND professor_id = 'PCOORDA' AND year = 2026
            AND type = 'Project' AND form_type = 'FORM2'
            AND start_date = DATE '2000-01-01' AND end_date = DATE '2099-12-31'`,
      );
      assert.equal(closedResult.rowCount, 1, 'closed only the owned synthetic Form-II window');
      windowClosed = true;
      try {
        const closed = await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A1 });
        assert.equal(closed.statusCode, 403, 'expired matching Form-II window is denied');
      } finally {
        const reset = await pool.query(
          `UPDATE public.submission SET start_date = DATE '2000-01-01', end_date = DATE '2099-12-31'
            WHERE submission_id = 8100 AND professor_id = 'PCOORDA' AND year = 2026
              AND type = 'Project' AND form_type = 'FORM2'
              AND start_date = CURRENT_DATE - 2 AND end_date = CURRENT_DATE - 1`,
        );
        assert.equal(reset.rowCount, 1, 'restored the owned synthetic Form-II window');
        windowClosed = false;
      }
      assert.equal((await form2Rows(pool, 41)).length, 0);
    });

    await t.test('missing and cross-school student records and teams larger than three fail closed', async () => {
      const crossSchool = await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '24BCS006', school: 'School A' },
      });
      assert.equal(crossSchool.statusCode, 409);
      const missingStudent = await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '24BCS011', school: 'School A' },
      });
      assert.equal(missingStudent.statusCode, 409);
      const oversized = await invokeRoute(form2Route(routes), {
        user: { role: 'student', entryNumber: '24BCS007', school: 'School A' },
      });
      assert.equal(oversized.statusCode, 409);
      for (const teamId of [44, 45, 46]) assert.equal((await form2Rows(pool, teamId)).length, 0);
    });

    await t.test('duplicate team/session submissions are rejected by the route and database index', async () => {
      await clearSyntheticSubmissions(pool);
      assert.equal((await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A1 })).statusCode, 201);
      const duplicateRouteCall = await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A2 });
      assert.equal(duplicateRouteCall.statusCode, 409);
      assert.equal((await form2Rows(pool, 41)).length, 1);

      const client = await pool.connect();
      let transactionStarted = false;
      let operationError;
      let rollbackError;
      try {
        await client.query('BEGIN');
        transactionStarted = true;
        await assert.rejects(
          client.query(
            `INSERT INTO public.project_submission_form2
               (window_id, entry_number, name, project_title, description, session_year,
                team_name, num_members, team_id, group_id, academic_session, mentor_name,
                mentor_faculty, school, year, entry_numbers)
             VALUES (8100, '24BCS002', 'Synthetic Team Snapshot A2', $1,
                     'Duplicate unique-index probe', '2026', 'Synthetic team', 3, 41,
                     'PRJ-2026-A-TEAM', 2026, 'Synthetic Mentor A', 'Synthetic Mentor A',
                     'School A', 2026, '[]'::jsonb)`,
            [TEST_OTHER_TEAM_TITLE],
          ),
          error => error.code === '23505' && error.constraint === 'uq_project_submission_form2_team_session',
        );
      } catch (error) {
        operationError = error;
      } finally {
        if (transactionStarted) {
          try {
            await client.query('ROLLBACK');
            transactionStarted = false;
          } catch (error) {
            rollbackError = error;
          }
        }
        client.release(rollbackError);
      }
      if (operationError && rollbackError) {
        throw new AggregateError([operationError, rollbackError],
          'Duplicate-index assertion and its transaction rollback both failed.');
      }
      if (operationError) throw operationError;
      if (rollbackError) throw new Error('Duplicate-index transaction rollback failed.', { cause: rollbackError });
    });

    await t.test('concurrent submissions from independent sessions cannot create duplicates', async () => {
      await clearSyntheticSubmissions(pool);
      const blocker = await pool.connect();
      const lockAttempts = [];
      let resolveLockAttempts;
      const bothLockAttempts = new Promise(resolve => { resolveLockAttempts = resolve; });
      const observedRoutePool = {
        async connect() {
          const client = await pool.connect();
          const originalQuery = client.query.bind(client);
          client.query = (sql, ...args) => {
            if (typeof sql === 'string' && sql.includes('FOR UPDATE OF team, member, submission_window')) {
              lockAttempts.push(client.processID);
              if (lockAttempts.length === 2) resolveLockAttempts();
            }
            return originalQuery(sql, ...args);
          };
          return client;
        },
      };
      let requestPromises = [];
      let blockerTransactionStarted = false;
      try {
        await blocker.query('BEGIN');
        blockerTransactionStarted = true;
        await blocker.query('SELECT id FROM public.project_mentor_teams WHERE id = 41 FOR UPDATE');
        const observedRoutes = registeredRoutes(observedRoutePool);
        requestPromises = [
          invokeRoute(form2Route(observedRoutes), { user: TEST_STUDENT_A1 }),
          invokeRoute(form2Route(observedRoutes), { user: TEST_STUDENT_A2 }),
        ];
        for (const requestPromise of requestPromises) requestPromise.catch(() => {});
        let timeoutHandle;
        try {
          await Promise.race([
            bothLockAttempts,
            new Promise((_, reject) => {
              timeoutHandle = setTimeout(
                () => reject(new Error('Both route sessions did not reach the row-lock query.')),
                8000,
              );
            }),
          ]);
        } catch (error) {
          const diagnostics = await backendWaitDiagnostics(pool, lockAttempts);
          throw new Error(`${error.message} Captured backend state: ${diagnostics}`, { cause: error });
        } finally {
          clearTimeout(timeoutHandle);
        }
        assert.equal(new Set(lockAttempts).size, 2, 'requests use two independent PostgreSQL backend sessions');
        await waitForLockWaiters(pool, lockAttempts);
        await blocker.query('COMMIT');
        blockerTransactionStarted = false;
        const responses = await Promise.all(requestPromises);
        assert.deepEqual(responses.map(response => response.statusCode).sort(), [201, 409]);
        assert.equal((await form2Rows(pool, 41)).length, 1);
      } finally {
        try {
          if (blockerTransactionStarted) await blocker.query('ROLLBACK');
        } finally {
          blocker.release();
          if (requestPromises.length) await Promise.allSettled(requestPromises);
        }
      }
    });

    await t.test('a write failure rolls back and releases the route client', async () => {
      await clearSyntheticSubmissions(pool);
      const { rows: [existing] } = await pool.query(
        `SELECT to_regprocedure('public.f036_test_raise_form2_insert()') AS function,
                EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'f036_test_raise_form2_insert_trigger'
                          AND NOT tgisinternal) AS trigger`,
      );
      assert.equal(existing.function, null, 'test-only trigger function name is unused');
      assert.equal(existing.trigger, false, 'test-only trigger name is unused');
      const releaseEventsBefore = releaseEvents;
      try {
        await pool.query(`CREATE FUNCTION public.f036_test_raise_form2_insert() RETURNS trigger
          LANGUAGE plpgsql AS $$ BEGIN
            RAISE EXCEPTION 'synthetic F-03.6 rollback test failure' USING ERRCODE = 'P0001';
          END $$`);
        functionCreated = true;
        await pool.query(`CREATE TRIGGER f036_test_raise_form2_insert_trigger
          BEFORE INSERT ON public.project_submission_form2
          FOR EACH ROW EXECUTE FUNCTION public.f036_test_raise_form2_insert()`);
        triggerCreated = true;

        const response = await invokeRoute(form2Route(routes), { user: TEST_STUDENT_A1 });
        assert.equal(response.statusCode, 500);
        assert.ok(releaseEvents > releaseEventsBefore, 'the route released its PostgreSQL client after the failure');
        assert.equal((await form2Rows(pool, 41)).length, 0, 'the failed insert left no committed Form-II row');
      } finally {
        if (triggerCreated) {
          await pool.query('DROP TRIGGER f036_test_raise_form2_insert_trigger ON public.project_submission_form2');
          triggerCreated = false;
        }
        if (functionCreated) {
          await pool.query('DROP FUNCTION public.f036_test_raise_form2_insert()');
          functionCreated = false;
        }
      }
    });

    await t.test('historical unassociated Form-II row remains unchanged', async () => {
      const { rows: [historical] } = await pool.query(
        `SELECT COUNT(*)::integer AS count
           FROM public.project_submission_form2
          WHERE entry_number = '24BCS001' AND name = 'Synthetic Student A1'
            AND team_id IS NULL AND window_id IS NULL AND academic_session IS NULL
            AND entry_numbers = '[]'::jsonb`,
      );
      assert.equal(historical.count, 1);
    });
  } finally {
    const cleanupErrors = [];
    const cleanup = async (label, operation) => {
      try {
        await operation();
      } catch (error) {
        cleanupErrors.push(new Error(`F-03.6 cleanup failed: ${label}.`, { cause: error }));
      }
    };

    if (pool) {
      if (triggerCreated) {
        await cleanup('drop the test-owned trigger', async () => {
          await pool.query('DROP TRIGGER f036_test_raise_form2_insert_trigger ON public.project_submission_form2');
          triggerCreated = false;
        });
      }
      if (functionCreated) {
        await cleanup('drop the test-owned trigger function', async () => {
          await pool.query('DROP FUNCTION public.f036_test_raise_form2_insert()');
          functionCreated = false;
        });
      }

      if (baselineReady && formerMemberRemoved) {
        await cleanup('restore the removed synthetic team member', async () => {
          await restoreSyntheticTeamMember(pool);
          formerMemberRemoved = false;
        });
      }
      if (baselineReady && windowClosed) {
        await cleanup('restore the test-closed Form-II window', async () => {
          const result = await pool.query(
            `UPDATE public.submission SET start_date = DATE '2000-01-01', end_date = DATE '2099-12-31'
              WHERE submission_id = 8100 AND professor_id = 'PCOORDA' AND year = 2026
                AND type = 'Project' AND form_type = 'FORM2'
                AND start_date = CURRENT_DATE - 2 AND end_date = CURRENT_DATE - 1`,
          );
          assert.equal(result.rowCount, 1, 'restored only the test-closed synthetic window');
          windowClosed = false;
        });
      }
      if (baselineReady) {
        await cleanup('remove only test-run Form-II rows', () => clearSyntheticSubmissions(pool));
        if (teamCreationStudentCreated) {
          await cleanup('remove the test-created synthetic team', async () => {
            const result = await pool.query(
              `DELETE FROM public.project_mentor_teams
                WHERE group_id = $1 AND school = 'School A' AND academic_session = 2026
                  AND created_by = $2`,
              [TEST_TEAM_CREATE_GROUP, TEST_TEAM_CREATE_ENTRY],
            );
            assert.ok(result.rowCount <= 1, 'removed no more than the exact test-owned team');
            teamCreationStudentCreated = false;
          });
          await cleanup('remove the exact synthetic team-creation student', async () => {
            const result = await pool.query(
              `DELETE FROM public.student_login
                WHERE entry_number = $1 AND name = $2 AND school = 'School A'`,
              [TEST_TEAM_CREATE_ENTRY, TEST_TEAM_CREATE_NAME],
            );
            assert.equal(result.rowCount, 1, 'removed the exact test-owned student identity');
            teamCreationStudentCreated = false;
          });
        }
        if (wrongSchoolWindowCreated) {
          await cleanup('remove the test-owned wrong-school window', async () => {
            const result = await pool.query(
              `DELETE FROM public.submission
                WHERE submission_id = 8201 AND professor_id = 'PCOORDB'
                  AND year = 2026 AND type = 'Project' AND form_type = 'FORM2'`,
            );
            assert.equal(result.rowCount, 1, 'removed exactly the temporary wrong-school window');
            wrongSchoolWindowCreated = false;
          });
        }
        if (nonmemberCreated) {
          await cleanup('remove the test-owned non-member identity', async () => {
            const result = await pool.query(
              `DELETE FROM public.student_login
                WHERE entry_number = $1 AND name = 'Synthetic F036 non-member'
                  AND school = 'School A'`,
              [TEST_NONMEMBER_ENTRY],
            );
            assert.equal(result.rowCount, 1, 'removed exactly the test-owned non-member identity');
            nonmemberCreated = false;
          });
        }
      }
      await cleanup('close the isolated PostgreSQL pool', () => pool.end());
    }
    if (cleanupErrors.length) {
      throw new AggregateError(cleanupErrors, 'F-03.6 integration cleanup was incomplete; inspect the listed failures.');
    }
  }
});

// Exposed for review only; import does not create a listener or connect to PG.
export { f036Target };
