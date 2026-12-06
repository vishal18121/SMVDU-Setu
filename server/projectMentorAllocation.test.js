import assert from 'node:assert/strict';
import test from 'node:test';
import { parseEntryNumber, registerProjectMentorRoutes, simulateMentorAllocation } from './projectMentorAllocation.js';

function registerStudentRoutes(pool, { requireAuth, requireStudent } = {}) {
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method.toUpperCase()} ${path}`, handlers);
  }]));
  const passThrough = (_req, _res, next) => next();
  registerProjectMentorRoutes(app, { pool, requireAuth: requireAuth ?? passThrough, requireStudent: requireStudent ?? passThrough });
  return routes;
}

async function invokeStudentRoute(handlers, req) {
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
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

test('parses valid entry numbers and rejects malformed values', () => {
  assert.deepEqual(parseEntryNumber('24BCS090'), {
    entryNumber: '24BCS090',
    admissionYear: 2024,
    degree: 'BCS',
    rollNumber: 90,
    rollText: '090',
  });
  assert.equal(parseEntryNumber('24BCS90'), null);
  assert.equal(parseEntryNumber('24BCS090 trailing'), null);
});

test('faculty project mentor view rejects malformed JWT identity before any query', async () => {
  const requests = [
    { role: 'professor', professorId: '', school: 'School A' },
    { role: 'professor', professorId: 'P001', school: '   ' },
    { role: 'professor', professorId: 1, school: 'School A' },
    { role: 'student', professorId: 'P001', school: 'School A' },
  ];
  for (const user of requests) {
    let queryCount = 0;
    const route = registerStudentRoutes({ async query() { queryCount += 1; throw new Error('query must not execute'); } })
      .get('GET /faculty/project-mentor');
    const response = await invokeStudentRoute(route, { user });
    assert.equal(response.statusCode, 403);
    assert.equal(queryCount, 0);
  }
});

test('faculty project mentor view scopes linked Form-II rows to published allocation and keeps response contract', async () => {
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('FROM public.mentor_table') && sql.includes('WHERE professor_id = $1'))
        return { rowCount: 1, rows: [{ professor_id: 'P001', professor_name: 'Faculty One', domains: ['AI'] }] };
      if (sql.includes('COALESCE(setting.max_teams, 4)'))
        return { rows: [{ professor_id: 'P001', professor_name: 'Faculty One', domains: ['AI'], max_teams: 4, is_available: true, current_load: 1 }] };
      if (sql.includes('SELECT professor_id, name_of_professor') && sql.includes('FROM public.professor_login'))
        return { rows: [{ professor_id: 'P001', name_of_professor: 'Canonical Faculty Name' }] };
      if (sql.includes('FROM public.project_mentor_assignments assignment'))
        return { rows: [{ group_id: 'G-1', team_members: [{ entryNumber: '24BCS001', name: 'Synthetic Student' }] }] };
      if (sql.includes('FROM public.project_submission_form2 submission'))
        return { rows: [{ team_id: '41', group_id: 'G-1', mentor_faculty: 'Canonical Faculty Name' }] };
      throw new Error(`Unexpected query: ${sql}`);
    },
  };
  const route = registerStudentRoutes(pool).get('GET /faculty/project-mentor');
  const response = await invokeStudentRoute(route, {
    user: { role: 'professor', professorId: ' P001 ', school: ' School A ' },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, {
    data: {
      professorId: 'P001', professorName: 'Faculty One', domains: ['AI'],
      maxTeams: 4, isAvailable: true, currentLoad: 1,
      assignments: [{ group_id: 'G-1', team_members: [{ entryNumber: '24BCS001', name: 'Synthetic Student' }] }],
      form2Submissions: [{ team_id: '41', group_id: 'G-1', mentor_faculty: 'Canonical Faculty Name' }],
    },
  });

  const identityLookup = calls.find(call => call.sql.includes('SELECT professor_id, name_of_professor') && call.sql.includes('FROM public.professor_login'));
  assert.deepEqual(identityLookup.values, ['P001', 'School A']);
  const assignedTeams = calls.find(call => call.sql.includes('FROM public.project_mentor_assignments assignment'));
  assert.match(assignedTeams.sql, /assignment\.professor_id = \$1/);
  assert.match(assignedTeams.sql, /assignment\.status = 'ALLOCATED'/);
  assert.match(assignedTeams.sql, /run\.status = 'PUBLISHED'/);
  assert.deepEqual(assignedTeams.values, ['P001', 'School A']);
  const form2 = calls.find(call => call.sql.includes('FROM public.project_submission_form2 submission'));
  assert.match(form2.sql, /submission\.school = \$3/);
  assert.match(form2.sql, /assigned_team\.id = submission\.team_id/);
  assert.match(form2.sql, /assignment\.professor_id = \$1/);
  assert.match(form2.sql, /run\.status = 'PUBLISHED'/);
  assert.match(form2.sql, /submission\.team_id IS NULL/,
    'the legacy name match cannot bypass allocation for team-linked submissions');
  assert.match(form2.sql, /NOT EXISTS \([\s\S]*other_professor\.professor_id <> \$1/,
    'ambiguous legacy mentor names are excluded');
  assert.deepEqual(form2.values, ['P001', 'Canonical Faculty Name', 'School A']);
});

// MOCKED: asserts SQL shape only; live-schema PREPARE/EXPLAIN is checked separately (task 7.4).
test('MOCKED: faculty Form-II session comparison casts the integer team session to text without casting varchar', async () => {
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('FROM public.mentor_table') && sql.includes('WHERE professor_id = $1'))
        return { rowCount: 1, rows: [{ professor_id: 'P001' }] };
      if (sql.includes('COALESCE(setting.max_teams, 4)'))
        return { rows: [{ professor_id: 'P001', professor_name: 'Faculty One', domains: [], max_teams: 4, is_available: true, current_load: 0 }] };
      if (sql.includes('SELECT professor_id, name_of_professor') && sql.includes('FROM public.professor_login'))
        return { rows: [{ professor_id: 'P001', name_of_professor: 'Faculty One' }] };
      return { rows: [] };
    },
  };
  const route = registerStudentRoutes(pool).get('GET /faculty/project-mentor');
  const response = await invokeStudentRoute(route, { user: { role: 'professor', professorId: 'P001', school: 'School A' } });
  assert.equal(response.statusCode, 200);
  const form2 = calls.find(call => call.sql.includes('FROM public.project_submission_form2 submission'));
  assert.match(form2.sql, /assigned_team\.academic_session::text = submission\.academic_session\b/);
  assert.doesNotMatch(form2.sql, /assigned_team\.academic_session = submission\.academic_session/);
  assert.doesNotMatch(form2.sql, /submission\.academic_session::/, 'varchar side must not be cast (non-numeric values must not raise)');
  // ownership and allocation predicates unchanged
  assert.match(form2.sql, /assigned_team\.id = submission\.team_id/);
  assert.match(form2.sql, /assigned_team\.school = submission\.school/);
  assert.match(form2.sql, /assignment\.academic_session = assigned_team\.academic_session/);
  assert.match(form2.sql, /assignment\.professor_id = \$1/);
  assert.match(form2.sql, /run\.status = 'PUBLISHED'/);
});

test('allocates by FIFO order and falls through preferences when capacity is full', () => {
  const faculty = [
    { professor_id: 'CSE004', professor_name: 'Faculty A', domains: ['Artificial Intelligence'], current_load: 0, max_teams: 1, is_available: true },
    { professor_id: 'CSE007', professor_name: 'Faculty B', domains: ['Artificial Intelligence'], current_load: 0, max_teams: 2, is_available: true },
  ];
  const submissions = [
    { team_id: 2, submission_sequence: 2, domain: 'Artificial Intelligence', faculty_preferences: [{ professorId: 'CSE004', rank: 1 }, { professorId: 'CSE007', rank: 2 }] },
    { team_id: 1, submission_sequence: 1, domain: 'Artificial Intelligence', faculty_preferences: [{ professorId: 'CSE004', rank: 1 }, { professorId: 'CSE007', rank: 2 }] },
    { team_id: 3, submission_sequence: 3, domain: 'Artificial Intelligence', faculty_preferences: [{ professorId: 'CSE004', rank: 1 }] },
  ];

  const result = simulateMentorAllocation(submissions, faculty);

  assert.deepEqual(result.map(row => [row.status, row.assignedProfessorId]), [
    ['ALLOCATED', 'CSE004'],
    ['ALLOCATED', 'CSE007'],
    ['WAITLISTED', null],
  ]);
});

test('does not allocate unavailable faculty', () => {
  const result = simulateMentorAllocation([
    {
      team_id: 4,
      submission_sequence: 1,
      domain: 'Artificial Intelligence',
      faculty_preferences: [{ professorId: 'CSE004', rank: 1 }],
    },
  ], [
    { professor_id: 'CSE004', professor_name: 'Faculty A', domains: ['Artificial Intelligence'], current_load: 0, max_teams: 4, is_available: false },
  ]);

  assert.equal(result[0].status, 'WAITLISTED');
});

test('allocates regardless of domain mismatch between team and professor', () => {
  // Domain filtering is removed (task 8.1): a team is matched to its highest-ranked
  // professor with free capacity, independent of domain.
  const result = simulateMentorAllocation([{
    team_id: 5,
    submission_sequence: 1,
    domain: 'Robotics',
    faculty_preferences: [{ professorId: 'FAC001', rank: 1 }],
  }], [
    { professor_id: 'FAC001', professor_name: 'AI Faculty', domains: ['Artificial Intelligence'], current_load: 0, max_teams: 4, is_available: true },
  ]);
  assert.equal(result[0].status, 'ALLOCATED');
  assert.equal(result[0].assignedProfessorId, 'FAC001');
});

test('uses rank order when falling through preferences: first available professor is chosen', () => {
  // Domain filtering removed (task 8.1): rank-1 professor (unavailable) is skipped;
  // rank-2 (available) is selected regardless of domain.
  const result = simulateMentorAllocation([{
    team_id: 8, submission_sequence: 1, domain: 'Robotics',
    faculty_preferences: [{ professorId: 'FAC001', rank: 1 }, { professorId: 'FAC002', rank: 2 }],
  }], [
    { professor_id: 'FAC001', professor_name: 'AI Faculty', domains: ['Artificial Intelligence'], current_load: 0, max_teams: 4, is_available: false },
    { professor_id: 'FAC002', professor_name: 'Robotics Faculty', domains: [' Robotics '], current_load: 0, max_teams: 4, is_available: true },
  ]);
  assert.equal(result[0].status, 'ALLOCATED');
  assert.equal(result[0].assignedProfessorId, 'FAC002');
  assert.equal(result[0].preferenceRank, 2);
});

test('a professor is capped at four teams regardless of domain', () => {
  const faculty = [{
    professor_id: 'CSE004', professor_name: 'Faculty A', domains: ['AI'],
    current_load: 0, max_teams: 99, is_available: true,
  }];
  const submissions = Array.from({ length: 5 }, (_, index) => ({
    team_id: index + 1,
    submission_sequence: index + 1,
    domain: 'AI',
    faculty_preferences: [{ professorId: 'CSE004', rank: 1 }],
  }));
  const result = simulateMentorAllocation(submissions, faculty);
  assert.deepEqual(result.map(item => item.status), ['ALLOCATED', 'ALLOCATED', 'ALLOCATED', 'ALLOCATED', 'WAITLISTED']);

  // Domain mismatch no longer causes waitlisting (task 8.1: domain filtering removed).
  const mismatchedDomain = simulateMentorAllocation([{
    team_id: 6, submission_sequence: 6, domain: 'Robotics',
    faculty_preferences: [{ professorId: 'CSE004', rank: 1 }],
  }], faculty);
  assert.equal(mismatchedDomain[0].status, 'ALLOCATED');
  assert.equal(mismatchedDomain[0].assignedProfessorId, 'CSE004');
});

test('Form-1 submission after its window closes is denied under the shared eligibility lock', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT team.academic_session')) return { rows: [{ academic_session: 2026 }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT team.id, team.group_id, team.academic_session')) return { rows: [{ id: 5, group_id: 'G5', academic_session: 2026 }] };
      if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
      if (sql.includes('FROM public.submission')) return { rows: [] };
      throw new Error(`Unexpected Form-1 submission query: ${sql}`);
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method.toUpperCase()} ${path}`, handlers);
  }]));
  const next = (_req, _res, nextFn) => nextFn();
  registerProjectMentorRoutes(app, { pool, requireAuth: next, requireStudent: next });
  const handlers = routes.get('POST /student/project-mentor/teams/:teamId/submission');
  const req = {
    params: { teamId: '5' }, query: {},
    body: { projectTitle: 'Synthetic', description: 'Description', domain: 'Engineering', windowId: '10' },
    user: { role: 'student', entryNumber: '24BCS090', school: '  School A  ' },
  };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let index = 0;
  async function run() {
    if (index >= handlers.length) return;
    const handler = handlers[index++];
    let continued = false;
    await handler(req, res, () => { continued = true; });
    if (continued) await run();
  }
  await run();
  assert.equal(res.statusCode, 403);
  const lock = calls.find(call => call.sql.includes('pg_advisory_xact_lock'));
  assert.ok(lock);
  assert.deepEqual(lock.values, ['project-mentor:School A', '2026']);
  const windowCheck = calls.find(call => call.sql.includes('FROM public.submission'));
  assert.match(windowCheck.sql, /CURRENT_DATE BETWEEN start_date AND end_date/);
  assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form1')), false);
});

test('Project team creation uses the shared canonical eligibility lock', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT entry_number, name, school')) return { rows: [{ entry_number: '24BCS090', name: 'Synthetic Member', school: '  School A  ' }] };
      if (sql.includes('INSERT INTO public.project_mentor_teams'))
        return { rows: [{ id: 5, group_id: 'PRJ-2026-090', academic_session: 2026, status: 'DRAFT' }] };
      if (sql.includes('INSERT INTO public.project_mentor_team_members')) return { rows: [] };
      throw new Error(`Unexpected team creation query: ${sql}`);
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/teams');
  const response = await invokeStudentRoute(route, {
    params: {}, query: {},
    body: { academicSession: 2026, members: ['24BCS090'] },
    user: { role: 'student', entryNumber: '24BCS090', school: '  School A  ' },
  });

  assert.equal(response.statusCode, 201);
  const lockIndex = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
  const studentReadIndex = calls.findIndex(call => call.sql.includes('SELECT entry_number, name, school'));
  assert.ok(lockIndex > 0 && studentReadIndex > lockIndex);
  assert.deepEqual(calls[lockIndex].values, ['project-mentor:School A', '2026']);
  const teamInsert = calls.find(call => call.sql.includes('INSERT INTO public.project_mentor_teams'));
  assert.equal(teamInsert.values[1], '  School A  ', 'database school matching/persistence remains unchanged');
});

test('team creation accepts a same-admission-year cohort and rejects mixed-year or duplicate membership before persistence', async t => {
  async function run(members, studentRows = members.map(entry_number => ({ entry_number, name: `Student ${entry_number}`, school: 'School A' }))) {
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT entry_number, name, school')) return { rows: studentRows };
        if (sql.includes('INSERT INTO public.project_mentor_teams'))
          return { rows: [{ id: 15, group_id: 'PRJ-2026-090-091', academic_session: 2026, status: 'DRAFT' }] };
        if (sql.includes('INSERT INTO public.project_mentor_team_members')) return { rows: [] };
        throw new Error(`Unexpected team creation query: ${sql}`);
      },
      release() {},
    };
    let connectCount = 0;
    const route = registerStudentRoutes({ async connect() { connectCount += 1; return client; } })
      .get('POST /student/project-mentor/teams');
    const response = await invokeStudentRoute(route, {
      params: {}, query: {}, body: { academicSession: 2026, members },
      user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
    });
    return { calls, connectCount, response };
  }

  await t.test('same admission year is allowed', async () => {
    const { calls, connectCount, response } = await run(['24BCS090', '24BCS091']);
    assert.equal(response.statusCode, 201);
    assert.equal(connectCount, 1);
    assert.equal(calls.filter(call => call.sql.includes('INSERT INTO public.project_mentor_team_members')).length, 2);
  });
  await t.test('mixed admission years are rejected before connecting', async () => {
    const { connectCount, response } = await run(['24BCS090', '25BCS091']);
    assert.equal(response.statusCode, 400);
    assert.match(response.body.error, /same admission year/);
    assert.equal(connectCount, 0);
  });
  await t.test('duplicate member entries are rejected before connecting', async () => {
    const { connectCount, response } = await run(['24BCS090', '24BCS090']);
    assert.equal(response.statusCode, 400);
    assert.equal(connectCount, 0);
  });
});

test('team creation requires the authenticated student and authoritative same-school membership', async t => {
  const routeFor = pool => registerStudentRoutes(pool).get('POST /student/project-mentor/teams');
  const request = members => ({
    params: {}, query: {}, body: { academicSession: 2026, members },
    user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
  });

  await t.test('another student cannot create a team without including the authenticated identity', async () => {
    let connects = 0;
    const response = await invokeStudentRoute(routeFor({ async connect() { connects += 1; } }), request(['24BCS091']));
    assert.equal(response.statusCode, 400);
    assert.equal(connects, 0);
  });
  await t.test('a roster record from another school is rejected before team/member insertion', async () => {
    const calls = [];
    const client = {
      async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT entry_number, name, school')) return { rows: [
          { entry_number: '24BCS090', name: 'Synthetic A', school: 'School A' },
          { entry_number: '24BCS091', name: 'Synthetic B', school: 'School B' },
        ] };
        throw new Error(`Unexpected team membership query: ${sql}`);
      },
      release() {},
    };
    const response = await invokeStudentRoute(routeFor({ async connect() { return client; } }), request(['24BCS090', '24BCS091']));
    assert.equal(response.statusCode, 400);
    assert.ok(calls.includes('ROLLBACK'));
    assert.equal(calls.some(sql => sql.includes('INSERT INTO public.project_mentor_teams')), false);
    assert.equal(calls.some(sql => sql.includes('INSERT INTO public.project_mentor_team_members')), false);
  });
  await t.test('duplicate membership across teams relies on the existing unique constraint and rolls the new team back', async () => {
    const calls = [];
    const duplicate = Object.assign(new Error('duplicate membership'), { code: '23505' });
    const client = {
      async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT entry_number, name, school')) return { rows: [
          { entry_number: '24BCS090', name: 'Synthetic A', school: 'School A' },
          { entry_number: '24BCS091', name: 'Synthetic B', school: 'School A' },
        ] };
        if (sql.includes('INSERT INTO public.project_mentor_teams')) return { rows: [{ id: 99, group_id: 'PRJ-2026-090-091', academic_session: 2026, status: 'DRAFT' }] };
        if (sql.includes('INSERT INTO public.project_mentor_team_members')) throw duplicate;
        throw new Error(`Unexpected duplicate membership query: ${sql}`);
      },
      release() {},
    };
    const response = await invokeStudentRoute(routeFor({ async connect() { return client; } }), request(['24BCS090', '24BCS091']));
    assert.equal(response.statusCode, 409);
    assert.ok(calls.includes('ROLLBACK'));
    assert.equal(calls.includes('COMMIT'), false);
  });
});

test('coordinator cannot configure a professor above the four-team policy limit', async t => {
  for (const [label, method, routePath, body] of [
    ['bulk settings', 'put', '/project-mentor/:sessionYear/faculty-settings', {
      settings: [{ professorId: 'P001', maxTeams: 5, isAvailable: true }],
    }],
    ['single setting', 'put', '/project-mentor/:sessionYear/faculty/:professorId', {
      maxTeams: 5, isAvailable: true,
    }],
  ]) {
    await t.test(label, async () => {
      let queryCount = 0;
      const routes = registerStudentRoutes({
        async query() { queryCount += 1; return { rows: [{}] }; },
        async connect() { throw new Error('invalid capacity must be rejected before transaction'); },
      });
      const response = await invokeStudentRoute(routes.get(`${method.toUpperCase()} ${routePath}`), {
        params: { sessionYear: '2026', professorId: 'P001' }, query: {}, body,
        user: {
          role: 'professor', professorId: 'COORD1', school: 'School A',
          roles: ['PROJECT_COORDINATOR'], permissions: ['ALLOCATE_PROJECT_MENTORS'],
        },
      });
      assert.equal(response.statusCode, 400);
      assert.equal(queryCount, 1, 'only the active coordinator assignment check ran');
    });
  }
});

test('concurrent allocations in different sessions serialize shared professor capacity', async () => {
  let releaseFirstFacultyRead;
  let firstFacultyRead;
  let signalSecondCapacityAttempt;
  let secondCapacityAttempt;
  firstFacultyRead = new Promise(resolve => { releaseFirstFacultyRead = resolve; });
  const firstReadEntered = new Promise(resolve => { signalSecondCapacityAttempt = resolve; });
  let secondLockAttemptedResolve;
  secondCapacityAttempt = new Promise(resolve => { secondLockAttemptedResolve = resolve; });
  let lockOwner = null;
  const lockQueue = [];
  const runs = new Map();
  let allocatedLoad = 0;
  let nextClientId = 1;

  function releaseCapacityLock(clientId) {
    if (lockOwner !== clientId) return;
    const next = lockQueue.shift();
    if (next) next();
    else lockOwner = null;
  }

  async function acquireCapacityLock(clientId) {
    if (lockOwner === null) {
      lockOwner = clientId;
      return;
    }
    secondLockAttemptedResolve();
    await new Promise(resolve => lockQueue.push(() => {
      lockOwner = clientId;
      resolve();
    }));
  }

  const pool = {
    async query(sql) {
      if (sql.includes('FROM public.professor_role_assignments')) return { rows: [{}] };
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const clientId = nextClientId++;
      let sessionYear;
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN') return { rows: [] };
          if (sql.includes('pg_advisory_xact_lock')) {
            if (values[1] === 'faculty-capacity') await acquireCapacityLock(clientId);
            return { rows: [] };
          }
          if (sql.includes('SELECT id, status, executed_by, executed_at')) {
            sessionYear = Number(values[1]);
            const run = runs.get(sessionYear);
            return { rows: run ? [run] : [] };
          }
          if (sql.includes('SELECT submission.id') && sql.includes('FOR UPDATE OF submission, team'))
            return { rows: [] };
          if (sql.includes('SELECT COUNT(*)::int AS count')) return { rows: [{ count: 0 }] };
          if (sql.includes('SELECT submission.id AS submission_id')) {
            const count = Number(values[0]) === 2026 ? 4 : 1;
            return { rows: Array.from({ length: count }, (_, index) => ({
              submission_id: `${values[0]}-${index + 1}`,
              team_id: `${values[0]}-${index + 1}`,
              submission_sequence: index + 1,
              submitted_at: `2026-01-0${index + 1}T00:00:00Z`,
              domain: 'AI',
              faculty_preferences: [{ professorId: 'FAC001', rank: 1 }],
            })) };
          }
          if (sql.includes('SELECT assignment.team_id') && sql.includes('FROM public.project_mentor_assignments assignment'))
            return { rows: [] };
          if (sql.includes('COALESCE(setting.max_teams, 4)')) {
            if (sessionYear === 2026) {
              signalSecondCapacityAttempt();
              await firstFacultyRead;
            }
            return { rows: [{
              professor_id: 'FAC001', professor_name: 'Faculty A', domains: ['AI'],
              max_teams: 4, is_available: true, current_load: allocatedLoad,
            }] };
          }
          if (sql.includes('FROM public.project_mentor_faculty_settings') && sql.includes('FOR UPDATE'))
            return { rows: [] };
          if (sql.includes('INSERT INTO public.project_mentor_allocation_runs')) {
            const run = { id: sessionYear, status: 'EXECUTED', executed_by: 'COORD1' };
            runs.set(sessionYear, run);
            return { rows: [run] };
          }
          if (sql.includes('INSERT INTO public.project_mentor_assignments')) {
            if (values[6] === 'ALLOCATED') allocatedLoad += 1;
            return { rows: [] };
          }
          if (sql.includes('UPDATE public.project_submission_form1') ||
              sql.includes('UPDATE public.project_mentor_teams') ||
              sql.includes('INSERT INTO public.project_mentor_audit_logs')) return { rows: [] };
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            releaseCapacityLock(clientId);
            return { rows: [] };
          }
          throw new Error(`Unexpected allocation query: ${sql}`);
        },
        release() { releaseCapacityLock(clientId); },
      };
    },
  };
  const routes = registerStudentRoutes(pool);
  const waitForOperation = (promise, message) => {
    let timer;
    return Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), 3000); }),
    ]).finally(() => clearTimeout(timer));
  };
  const execute = year => invokeStudentRoute(
    routes.get('POST /project-mentor/:sessionYear/execute'),
    {
      params: { sessionYear: String(year) }, body: {}, query: {},
      user: {
        role: 'professor', professorId: 'COORD1', school: 'School A',
        roles: ['PROJECT_COORDINATOR'], permissions: ['ALLOCATE_PROJECT_MENTORS'],
      },
    },
  );

  const firstRun = execute(2026);
  await waitForOperation(Promise.race([
    firstReadEntered,
    firstRun.then(response => { throw new Error(`First allocation finished before capacity read: HTTP ${response.statusCode} ${JSON.stringify(response.body)}`); }),
  ]), 'First allocation did not reach faculty capacity read.');
  const secondRun = execute(2027);
  await waitForOperation(secondCapacityAttempt, 'Second allocation did not attempt the shared capacity lock.');
  assert.equal(allocatedLoad, 0, 'the second allocation is waiting while the first owns the capacity lock');
  releaseFirstFacultyRead();

  const [first, second] = await Promise.all([firstRun, secondRun]);
  assert.equal(first.statusCode, 201);
  assert.equal(first.body.counts.allocated, 4);
  assert.equal(second.statusCode, 201);
  assert.equal(second.body.counts.allocated, 0);
  assert.equal(second.body.counts.waitlisted, 1);
  assert.equal(allocatedLoad, 4, 'two concurrent sessions cannot allocate a fifth team to the professor');
  const duplicateRun = await execute(2026);
  assert.equal(duplicateRun.statusCode, 409, 'a second allocation run for the same school/session is rejected');
  assert.equal(allocatedLoad, 4, 'duplicate execution creates no second assignment');
});

test('concurrent allocation retries for the same session create one run and one team assignment', async () => {
  let releaseFacultyRead;
  const facultyReadGate = new Promise(resolve => { releaseFacultyRead = resolve; });
  let signalFacultyRead;
  const facultyReadEntered = new Promise(resolve => { signalFacultyRead = resolve; });
  let signalSecondLock;
  const secondLockAttempted = new Promise(resolve => { signalSecondLock = resolve; });
  const lockOwners = new Map();
  const lockQueues = new Map();
  const runs = new Map();
  const assignmentRows = [];
  let clients = 0;

  async function acquire(clientId, key) {
    const owner = lockOwners.get(key);
    if (owner === undefined) { lockOwners.set(key, clientId); return; }
    if (clientId === 2) signalSecondLock();
    await new Promise(resolve => {
      const queue = lockQueues.get(key) ?? [];
      queue.push(() => { lockOwners.set(key, clientId); resolve(); });
      lockQueues.set(key, queue);
    });
  }
  function releaseClientLocks(clientId) {
    for (const [key, owner] of lockOwners) {
      if (owner !== clientId) continue;
      const next = lockQueues.get(key)?.shift();
      if (next) next();
      else lockOwners.delete(key);
    }
  }

  const pool = {
    async query(sql) {
      if (sql.includes('FROM public.professor_role_assignments')) return { rows: [{}] };
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const clientId = ++clients;
      let sessionYear;
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN') return { rows: [] };
          if (sql.includes('pg_advisory_xact_lock')) {
            await acquire(clientId, `${values[0]}:${values[1]}`);
            return { rows: [] };
          }
          if (sql.includes('SELECT id, status, executed_by, executed_at')) {
            sessionYear = Number(values[1]);
            return { rows: runs.has(sessionYear) ? [runs.get(sessionYear)] : [] };
          }
          if (sql.includes('SELECT submission.id') && sql.includes('FOR UPDATE OF submission, team')) return { rows: [] };
          if (sql.includes('SELECT COUNT(*)::int AS count')) return { rows: [{ count: 0 }] };
          if (sql.includes('SELECT submission.id AS submission_id')) return { rows: [{
            submission_id: 90, team_id: '41', submission_sequence: 1, submitted_at: '2026-01-01T00:00:00Z',
            domain: 'AI', faculty_preferences: [{ professorId: 'FAC001', rank: 1 }],
          }] };
          if (sql.includes('SELECT assignment.team_id') && sql.includes('FROM public.project_mentor_assignments assignment')) return { rows: [] };
          if (sql.includes('COALESCE(setting.max_teams, 4)')) {
            if (clientId === 1) { signalFacultyRead(); await facultyReadGate; }
            return { rows: [{ professor_id: 'FAC001', professor_name: 'Faculty A', domains: ['AI'], max_teams: 4, is_available: true, current_load: 0 }] };
          }
          if (sql.includes('FROM public.project_mentor_faculty_settings') && sql.includes('FOR UPDATE')) return { rows: [] };
          if (sql.includes('INSERT INTO public.project_mentor_allocation_runs')) {
            const run = { id: 7, status: 'EXECUTED', executed_by: 'COORD1' };
            runs.set(sessionYear, run);
            return { rows: [run] };
          }
          if (sql.includes('INSERT INTO public.project_mentor_assignments')) {
            assignmentRows.push({ clientId, values });
            return { rows: [] };
          }
          if (sql.includes('UPDATE public.project_submission_form1') || sql.includes('UPDATE public.project_mentor_teams') ||
              sql.includes('INSERT INTO public.project_mentor_audit_logs')) return { rows: [] };
          if (sql === 'COMMIT' || sql === 'ROLLBACK') { releaseClientLocks(clientId); return { rows: [] }; }
          throw new Error(`Unexpected same-session allocation query: ${sql}`);
        },
        release() { releaseClientLocks(clientId); },
      };
    },
  };
  const route = registerStudentRoutes(pool).get('POST /project-mentor/:sessionYear/execute');
  const execute = () => invokeStudentRoute(route, {
    params: { sessionYear: '2026' }, query: {}, body: {},
    user: { role: 'professor', professorId: 'COORD1', school: 'School A', roles: ['PROJECT_COORDINATOR'], permissions: ['ALLOCATE_PROJECT_MENTORS'] },
  });
  const withTimeout = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Expected lock operation did not start.')), 3000); })])
      .finally(() => clearTimeout(timer));
  };

  try {
    const first = execute();
    await withTimeout(facultyReadEntered);
    const retry = execute();
    await withTimeout(secondLockAttempted);
    assert.equal(assignmentRows.length, 0, 'retry remains blocked before it can create a duplicate run or assignment');
    releaseFacultyRead();
    const [firstResponse, retryResponse] = await Promise.all([first, retry]);
    assert.equal(firstResponse.statusCode, 201);
    assert.equal(retryResponse.statusCode, 409);
    assert.equal(runs.size, 1);
    assert.equal(assignmentRows.length, 1);
  } finally {
    releaseFacultyRead();
  }
});

test('concurrent valid Form-I submissions serialize on the eligibility lock and preserve FCFS sequence', async () => {
  const calls = [];
  let lockOwner = null;
  const lockQueue = [];
  let firstCommitEntered;
  const firstAtCommit = new Promise(resolve => { firstCommitEntered = resolve; });
  let allowFirstCommit;
  const commitGate = new Promise(resolve => { allowFirstCommit = resolve; });
  const committedTeams = new Set();
  let sequence = 0;
  let clientId = 0;

  const releaseLock = id => {
    if (lockOwner !== id) return;
    const next = lockQueue.shift();
    if (next) next();
    else lockOwner = null;
  };
  const acquireLock = async id => {
    if (lockOwner === null) { lockOwner = id; return; }
    await new Promise(resolve => lockQueue.push(() => { lockOwner = id; resolve(); }));
  };

  const pool = {
    async connect() {
      const id = ++clientId;
      let teamId;
      return {
        async query(sql, values = []) {
          calls.push({ id, sql, values });
          if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('SELECT team.academic_session')) { teamId = Number(values[0]); return { rows: [{ academic_session: 2026 }] }; }
          if (sql.includes('pg_advisory_xact_lock')) { await acquireLock(id); return { rows: [] }; }
          if (sql.includes('SELECT team.id, team.group_id, team.academic_session'))
            return { rows: [{ id: teamId, group_id: `G${teamId}`, academic_session: 2026 }] };
          if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
          if (sql.includes('FROM public.submission')) return { rows: [{ submission_id: 10 }] };
          if (sql.includes('SELECT id FROM public.project_submission_form1'))
            return { rows: committedTeams.has(teamId) ? [{ id: 90 + teamId }] : [] };
          if (sql.includes('FROM public.mentor_table mentor') && sql.includes('LIMIT 1'))
            return { rows: [{ '?column?': 1 }], rowCount: 1 };
          if (sql.includes('FROM public.mentor_table') && sql.includes('professor_id = ANY'))
            return { rows: [{ professor_id: 'FAC001', professor_name: 'Synthetic Faculty' }] };
          if (sql.includes('FROM public.project_mentor_team_members'))
            return { rows: [{ entry_number: values[0] === teamId ? (teamId === 5 ? '24BCS090' : '24BCS091') : '24BCS090', student_name: `Synthetic Student ${teamId}` }] };
          if (sql.includes('INSERT INTO public.project_submission_form1')) {
            sequence += 1;
            return { rows: [{ id: 90 + teamId, submission_sequence: sequence, submitted_at: new Date().toISOString(), submission_status: 'SUBMITTED' }] };
          }
          if (sql.includes("UPDATE public.project_mentor_teams SET status = 'SUBMITTED'")) return { rows: [] };
          if (sql === 'COMMIT') {
            if (id === 1) { firstCommitEntered(); await commitGate; }
            committedTeams.add(teamId);
            releaseLock(id);
            return { rows: [] };
          }
          throw new Error(`Unexpected concurrent Form-I query: ${sql}`);
        },
        release(error) { if (!error) releaseLock(id); },
      };
    },
  };
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/teams/:teamId/submission');
  const submit = (teamId, entryNumber) => invokeStudentRoute(route, {
    params: { teamId: String(teamId) }, query: {},
    body: { projectTitle: 'Synthetic project', description: 'Synthetic description', domain: 'Engineering', windowId: '10', facultyPreferences: [{ professorId: 'FAC001', rank: 1 }] },
    user: { role: 'student', entryNumber, school: 'School A' },
  });

  try {
    const firstRequest = submit(5, '24BCS090');
    await firstAtCommit;
    const secondRequest = submit(6, '24BCS091');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.some(call => call.id === 2 && call.sql.includes('SELECT id FROM public.project_submission_form1')), false,
      'the second valid team cannot check/write before acquiring the first transaction\'s lock');
    assert.equal(sequence, 1, 'only the first accepted request has reached sequence allocation');
    allowFirstCommit();
    const [first, second] = await Promise.all([firstRequest, secondRequest]);
    assert.equal(first.statusCode, 201);
    assert.equal(second.statusCode, 201);
    assert.equal(sequence, 2, 'both distinct valid team submissions receive a sequence after serialization');
    assert.deepEqual([first.body.data.submission_sequence, second.body.data.submission_sequence], [1, 2]);
    assert.equal(committedTeams.size, 2);
    const insertCall = calls.find(call => call.sql.includes('INSERT INTO public.project_submission_form1'));
    assert.match(insertCall.sql, /nextval\('public\.project_submission_form1_submission_sequence'\)/);
    const lockCallIndex = calls.findIndex(call => call.id === 1 && call.sql.includes('pg_advisory_xact_lock'));
    const insertIndex = calls.findIndex(call => call.id === 1 && call.sql.includes('INSERT INTO public.project_submission_form1'));
    const secondInsertCall = calls.find(call => call.id === 2 && call.sql.includes('INSERT INTO public.project_submission_form1'));
    assert.ok(lockCallIndex < insertIndex, 'the first sequence is obtained only after the shared lock');
    assert.ok(calls.findIndex(call => call.id === 1 && call.sql.includes('COMMIT')) < calls.findIndex(call => call.id === 2 && call.sql.includes('pg_advisory_xact_lock')),
      'the next valid request obtains the shared lock only after the first transaction commits');
    assert.ok(secondInsertCall);
  } finally {
    allowFirstCommit();
  }
});

test('mentor allocation transaction rolls back failed writes and discards uncertain clients', async t => {
  async function runScenario({ failBegin = false, failAssignment = false, failRollback = false, failCommit = false } = {}) {
    const calls = [];
    const releases = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' && failBegin) throw new Error('Synthetic BEGIN failure');
        if (sql === 'BEGIN') return { rows: [] };
        if (sql === 'ROLLBACK') {
          if (failRollback) throw new Error('Synthetic ROLLBACK failure');
          return { rows: [] };
        }
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT id, status, executed_by, executed_at')) return { rows: [] };
        if (sql.includes('SELECT submission.id') && sql.includes('FOR UPDATE OF submission, team')) return { rows: [] };
        if (sql.includes('SELECT COUNT(*)::int AS count')) return { rows: [{ count: 0 }] };
        if (sql.includes('SELECT submission.id AS submission_id')) return { rows: [{
          submission_id: 90, team_id: '41', submission_sequence: 1, submitted_at: '2026-01-01T00:00:00Z',
          domain: 'AI', faculty_preferences: [{ professorId: 'FAC001', rank: 1 }],
        }] };
        if (sql.includes('SELECT assignment.team_id') && sql.includes('FROM public.project_mentor_assignments assignment')) return { rows: [] };
        if (sql.includes('COALESCE(setting.max_teams, 4)')) return { rows: [{
          professor_id: 'FAC001', professor_name: 'Faculty A', domains: ['AI'], max_teams: 4, is_available: true, current_load: 0,
        }] };
        if (sql.includes('FROM public.project_mentor_faculty_settings') && sql.includes('FOR UPDATE')) return { rows: [] };
        if (sql.includes('INSERT INTO public.project_mentor_allocation_runs')) return { rows: [{ id: 4, status: 'EXECUTED', executed_by: 'COORD1' }] };
        if (sql.includes('INSERT INTO public.project_mentor_assignments')) {
          if (failAssignment) throw new Error('Synthetic assignment write failure');
          return { rows: [] };
        }
        if (sql.includes('UPDATE public.project_submission_form1') || sql.includes('UPDATE public.project_mentor_teams') ||
            sql.includes('INSERT INTO public.project_mentor_audit_logs')) return { rows: [] };
        if (sql === 'COMMIT') {
          if (failCommit) throw new Error('Synthetic COMMIT acknowledgement failure');
          return { rows: [] };
        }
        throw new Error(`Unexpected allocation transaction query: ${sql}`);
      },
      release(error) { releases.push(error); },
    };
    const pool = {
      async query(sql) {
        if (sql.includes('FROM public.professor_role_assignments')) return { rows: [{}] };
        throw new Error(`Unexpected allocation auth query: ${sql}`);
      },
      async connect() { return client; },
    };
    const route = registerStudentRoutes(pool).get('POST /project-mentor/:sessionYear/execute');
    const response = await invokeStudentRoute(route, {
      params: { sessionYear: '2026' }, query: {}, body: {},
      user: { role: 'professor', professorId: 'COORD1', school: 'School A', roles: ['PROJECT_COORDINATOR'], permissions: ['ALLOCATE_PROJECT_MENTORS'] },
    });
    return { calls, releases, response };
  }

  await t.test('assignment write failure rolls back the entire allocation transaction', async () => {
    const { calls, releases, response } = await runScenario({ failAssignment: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.filter(call => call.sql === 'ROLLBACK').length, 1);
    assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
    assert.equal(releases.length, 1);
    assert.equal(releases[0], undefined, 'a successfully rolled-back client remains reusable');
  });
  await t.test('BEGIN failure does not issue ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failBegin: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.ok(releases[0] instanceof Error);
  });
  await t.test('rollback failure discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failAssignment: true, failRollback: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.filter(call => call.sql === 'ROLLBACK').length, 1);
    assert.ok(releases[0] instanceof Error);
  });
  await t.test('ambiguous COMMIT is not followed by ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failCommit: true });
    assert.equal(response.statusCode, 500);
    assert.ok(calls.some(call => call.sql === 'COMMIT'));
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.ok(releases[0] instanceof Error);
  });
});

test('Project team creation discards clients when transaction state is uncertain', async t => {
  async function runScenario({ failBegin = false, failMemberInsert = false, failRollback = false, failCommit = false } = {}) {
    const calls = [];
    const releases = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' && failBegin) throw new Error('Synthetic BEGIN acknowledgement failure.');
        if (sql === 'BEGIN' || sql === 'ROLLBACK') {
          if (sql === 'ROLLBACK' && failRollback) throw new Error('Synthetic ROLLBACK failure.');
          return { rows: [] };
        }
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT entry_number, name, school'))
          return { rows: [{ entry_number: '24BCS090', name: 'Synthetic Member', school: 'School A' }] };
        if (sql.includes('INSERT INTO public.project_mentor_teams'))
          return { rows: [{ id: 5, group_id: 'PRJ-2026-090', academic_session: 2026, status: 'DRAFT' }] };
        if (sql.includes('INSERT INTO public.project_mentor_team_members') && failMemberInsert)
          throw new Error('Synthetic member insert failure.');
        if (sql.includes('INSERT INTO public.project_mentor_team_members')) return { rows: [] };
        if (sql === 'COMMIT' && failCommit) throw new Error('Synthetic COMMIT acknowledgement failure.');
        if (sql === 'COMMIT') return { rows: [] };
        throw new Error(`Unexpected team creation query: ${sql}`);
      },
      release(error) { releases.push(error); },
    };
    const pool = { async connect() { return client; } };
    const route = registerStudentRoutes(pool).get('POST /student/project-mentor/teams');
    const response = await invokeStudentRoute(route, {
      params: {}, query: {},
      body: { academicSession: 2026, members: ['24BCS090'] },
      user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
    });
    return { calls, releases, response };
  }

  await t.test('BEGIN failure does not issue ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failBegin: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });

  await t.test('ROLLBACK failure preserves the error response and discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failMemberInsert: true, failRollback: true });
    assert.equal(response.statusCode, 500);
    assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
    assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });

  await t.test('ambiguous COMMIT is not followed by ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await runScenario({ failCommit: true });
    assert.equal(response.statusCode, 500);
    assert.ok(calls.some(call => call.sql === 'COMMIT'));
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });
});

function createForm1SubmissionTransactionScenario({ failBegin = false, failInsert = false, failRollback = false, failCommit = false } = {}) {
  const calls = [];
  const releases = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN') {
        if (failBegin) throw new Error('Synthetic BEGIN acknowledgement failure.');
        return { rows: [] };
      }
      if (sql === 'ROLLBACK') {
        if (failRollback) throw new Error('Synthetic ROLLBACK failure.');
        return { rows: [] };
      }
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT team.academic_session')) return { rows: [{ academic_session: 2026 }] };
      if (sql.includes('SELECT team.id, team.group_id, team.academic_session'))
        return { rows: [{ id: 5, group_id: 'G5', academic_session: 2026 }] };
      if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
      if (sql.includes('FROM public.submission')) return { rows: [{ submission_id: 10 }] };
      if (sql.includes('SELECT id FROM public.project_submission_form1')) return { rows: [] };
      if (sql.includes('FROM public.mentor_table mentor') && sql.includes('LIMIT 1')) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (sql.includes('FROM public.mentor_table') && sql.includes('professor_id = ANY'))
        return { rows: [{ professor_id: 'FAC001', professor_name: 'Synthetic Faculty' }] };
      if (sql.includes('FROM public.project_mentor_team_members'))
        return { rows: [{ entry_number: '24BCS090', student_name: 'Synthetic Student' }] };
      if (sql.includes('INSERT INTO public.project_submission_form1')) {
        if (failInsert) throw new Error('Synthetic Form-I insert failure.');
        return { rows: [{ id: 90, submission_sequence: 1, submitted_at: '2026-01-01T00:00:00Z', submission_status: 'SUBMITTED' }] };
      }
      if (sql.includes("UPDATE public.project_mentor_teams SET status = 'SUBMITTED'")) return { rows: [] };
      if (sql === 'COMMIT') {
        if (failCommit) throw new Error('Synthetic COMMIT acknowledgement failure.');
        return { rows: [] };
      }
      throw new Error(`Unexpected Form-I transaction query: ${sql}`);
    },
    release(error) { releases.push(error); },
  };
  const pool = { async connect() { return client; } };
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/teams/:teamId/submission');
  const request = {
    params: { teamId: '5' }, query: {},
    body: {
      projectTitle: 'Synthetic project', description: 'Synthetic description', domain: 'Engineering',
      windowId: '10', facultyPreferences: [{ professorId: 'FAC001', rank: 1 }],
    },
    user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
  };
  return invokeStudentRoute(route, request).then(response => ({ calls, releases, response }));
}

test('a second Form-I submission for the same team is rejected before insertion', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT team.academic_session')) return { rows: [{ academic_session: 2026 }] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT team.id, team.group_id, team.academic_session'))
        return { rows: [{ id: 5, group_id: 'G5', academic_session: 2026 }] };
      if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
      if (sql.includes('FROM public.submission')) return { rows: [{ submission_id: 10 }] };
      if (sql.includes('SELECT id FROM public.project_submission_form1')) return { rows: [{ id: 90 }] };
      throw new Error(`Unexpected duplicate Form-I query: ${sql}`);
    },
    release() {},
  };
  const route = registerStudentRoutes({ async connect() { return client; } })
    .get('POST /student/project-mentor/teams/:teamId/submission');
  const response = await invokeStudentRoute(route, {
    params: { teamId: '5' }, query: {},
    body: { projectTitle: 'Duplicate', description: 'Already submitted', domain: 'Engineering', windowId: '10' },
    user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
  });
  assert.equal(response.statusCode, 409);
  assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form1')), false);
});

test('Form-I submission denies a cross-team or non-member caller using authenticated identity', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('SELECT team.academic_session')) return { rows: [] };
      throw new Error(`Unexpected unauthorized Form-I query: ${sql}`);
    },
    release() {},
  };
  const route = registerStudentRoutes({ async connect() { return client; } })
    .get('POST /student/project-mentor/teams/:teamId/submission');
  const response = await invokeStudentRoute(route, {
    params: { teamId: '99' }, query: {},
    body: { projectTitle: 'Forged', description: 'Forged', domain: 'AI', windowId: '10', entryNumber: '24BCS999', teamId: 5 },
    user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
  });
  assert.equal(response.statusCode, 404);
  const membership = calls.find(call => call.sql.includes('SELECT team.academic_session'));
  assert.deepEqual(membership.values, ['99', 'School A', '24BCS090']);
  assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form1')), false);
});

test('Form-I submission discards clients when transaction state is uncertain', async t => {
  await t.test('BEGIN failure does not issue ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await createForm1SubmissionTransactionScenario({ failBegin: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });

  await t.test('failed write plus failed ROLLBACK discards the client', async () => {
    const { calls, releases, response } = await createForm1SubmissionTransactionScenario({ failInsert: true, failRollback: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.filter(call => call.sql === 'ROLLBACK').length, 1);
    assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });

  await t.test('ambiguous COMMIT is not followed by ROLLBACK and discards the client', async () => {
    const { calls, releases, response } = await createForm1SubmissionTransactionScenario({ failCommit: true });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'COMMIT'), true);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });
});

function createForm2TestPool({ members, studentRows, allocation, existing = null, hasTeam = true, windowOpen = true,
  teamSession = 2026, windowYear = 2026, teamId = 42,
  hasForm1 = true,
  failBegin, failInsert, failRollback, failCommit } = {}) {
  const calls = [];
  const releases = [];
  const defaultMembers = members ?? [
    { entry_number: '24BCS090', student_name: 'Leader From DB' },
    { entry_number: '24BCS091', student_name: 'Member Two From DB' },
    { entry_number: '24BCS092', student_name: 'Member Three From DB' },
  ];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN') {
        if (failBegin) throw failBegin;
        return { rows: [] };
      }
      if (sql === 'COMMIT') {
        if (failCommit) throw failCommit;
        return { rows: [] };
      }
      if (sql === 'ROLLBACK') {
        if (failRollback) throw failRollback;
        return { rows: [] };
      }
      if (sql.includes('FROM public.project_mentor_teams team') && sql.includes('submission_window')) {
        const isMember = ['24BCS090', '24BCS091', '24BCS092'].includes(values[1]);
        const matchesWindowAndSchool = values[0] === 77 && values[2] === 'School A' && windowYear === teamSession;
        return { rows: hasTeam && isMember && matchesWindowAndSchool ? [{ id: teamId, group_id: 'PRJ-2026-090-091-092', school: 'School A', academic_session: teamSession,
          created_by: '24BCS090', window_id: 77, window_is_open: windowOpen }] : [] };
      }
      if (sql.includes('FROM public.project_mentor_team_members') && sql.includes('ORDER BY (entry_number = $2)'))
        return { rows: defaultMembers.map(({ entry_number, student_name }) => ({ entry_number, student_name })) };
      if (sql.includes('FROM public.student_login') && sql.includes('ANY($1::varchar[])'))
        return { rows: studentRows ?? defaultMembers.map(member => ({
          entry_number: member.entry_number,
          name: member.student_name,
          school: 'School A',
        })) };
      if (sql.includes('FROM public.project_mentor_assignments assignment'))
        return { rows: allocation === undefined
          ? [{ professor_id: 'FAC001', mentor_name: 'Published Mentor From DB', allocation_run_id: 9 }]
          : allocation };
      if (sql.includes('FROM public.project_submission_form1 form1'))
        return { rows: hasForm1 ? [{ id: 91 }] : [] };
      if (sql.includes('FROM public.project_submission_form2')) return { rows: existing ? [existing] : [] };
      if (sql.includes('INSERT INTO public.project_submission_form2')) {
        if (failInsert) throw failInsert;
        return { rows: [{ window_id: 77, entry_number: values[1], name: values[2], project_title: values[3],
          description: values[4], team_id: values[14], group_id: values[15], academic_session: values[16],
          mentor_faculty: values[19], entry_numbers: JSON.parse(values[21]), submitted_at: '2026-01-01T00:00:00Z' }] };
      }
      if (sql.includes('UPDATE public.project_submission_form2'))
        return { rows: [{ window_id: values[0], project_title: values[1], description: values[2],
          team_id: values[8], academic_session: values[9], entry_numbers: existing?.entry_numbers }] };
      throw new Error(`Unexpected Form-II query: ${sql}`);
    },
    release(error) { releases.push(error); },
  };
  const pool = { async connect() { return client; } };
  return { pool, calls, releases };
}

function form2Request({ method = 'POST', userEntry = '24BCS091', role = 'student', school = 'School A', body = {} } = {}) {
  return {
    params: {}, query: { windowId: '77' },
    body: { windowId: '77', projectTitle: 'Synthetic project', description: 'Synthetic description', ...body },
    user: { role, entryNumber: userEntry, school }, method,
  };
}

test('Form-II submission uses authoritative team identifiers, member snapshot and published mentor', async () => {
  const { pool, calls } = createForm2TestPool();
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request({ body: {
    team_id: 999, group_id: 'FORGED', entry_number: '99XXX999', name: 'Forged',
    members: [{ entryNumber: '99XXX999', name: 'Forged Member' }], mentorName: 'Forged Mentor',
    projectArea: 'Synthetic area',
  } }));

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.team_id, 42);
  assert.equal(response.body.data.group_id, 'PRJ-2026-090-091-092');
  assert.equal(response.body.data.entry_number, '24BCS090', 'team creator is stored in the legacy leader fields');
  assert.equal(response.body.data.name, 'Leader From DB');
  assert.equal(response.body.data.mentor_faculty, 'Published Mentor From DB');
  assert.deepEqual(response.body.data.entry_numbers, [
    { entryNumber: '24BCS090', name: 'Leader From DB' },
    { entryNumber: '24BCS091', name: 'Member Two From DB' },
    { entryNumber: '24BCS092', name: 'Member Three From DB' },
  ]);
  const insert = calls.find(call => call.sql.includes('INSERT INTO public.project_submission_form2'));
  assert.ok(insert);
  const windowCheck = calls.find(call => call.sql.includes('JOIN public.submission submission_window'));
  assert.deepEqual(windowCheck.values, [77, '24BCS091', 'School A']);
  assert.match(windowCheck.sql, /window\.year = team\.academic_session/);
  assert.match(windowCheck.sql, /window\.form_type = 'FORM2'/);
  assert.match(windowCheck.sql, /coordinator\.school = team\.school/);
  assert.match(windowCheck.sql, /CURRENT_DATE BETWEEN submission_window\.start_date AND submission_window\.end_date/);
  const allocationCheck = calls.find(call => call.sql.includes('FROM public.project_mentor_assignments assignment'));
  assert.match(allocationCheck.sql, /run\.status = 'PUBLISHED'/);
  assert.match(allocationCheck.sql, /assignment\.status = 'ALLOCATED'/);
  const lockQuery = calls.find(call => call.sql.includes('FOR UPDATE OF team, member, submission_window'));
  assert.ok(lockQuery, 'submission transaction locks the team, membership and selected window');
  assert.ok(calls.some(call => call.sql.includes('SELECT entry_number, school') && call.sql.includes('FOR SHARE')),
    'authoritative student identity rows are locked for the write transaction');
  assert.deepEqual(insert.values.slice(0, 3), [77, '24BCS090', 'Leader From DB']);
  assert.equal(insert.values[14], 42);
  assert.equal(insert.values[15], 'PRJ-2026-090-091-092');
  assert.equal(insert.values[19], 'Published Mentor From DB');
  assert.deepEqual(JSON.parse(insert.values[21]).map(member => member.entryNumber), ['24BCS090', '24BCS091', '24BCS092']);
  assert.match(insert.sql, /member3_name, member3_entry/);
  assert.match(insert.sql, /NULL, NULL/);
  assert.equal(calls.at(-1).sql, 'COMMIT');
});

test('Form-II API preserves pg BIGINT serialization and normalized identifier types', async () => {
  const bigintTeamId = '9007199254740993';
  const { pool } = createForm2TestPool({ teamId: bigintTeamId });
  const response = await invokeStudentRoute(
    registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request(),
  );

  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.team_id, bigintTeamId,
    'BIGINT team identifiers remain strings in the API instead of losing integer precision');
  assert.equal(typeof response.body.data.group_id, 'string');
  assert.equal(response.body.data.group_id, 'PRJ-2026-090-091-092');
  assert.equal(typeof response.body.data.academic_session, 'number');
  assert.equal(response.body.data.academic_session, 2026);
});

test('Form-II member snapshot uses persisted team roster names despite later login-name changes', async () => {
  const { pool, calls } = createForm2TestPool({
    studentRows: [
      { entry_number: '24BCS090', name: 'Renamed login leader', school: 'School A' },
      { entry_number: '24BCS091', name: 'Renamed login member', school: 'School A' },
      { entry_number: '24BCS092', name: 'Renamed login member 2', school: 'School A' },
    ],
  });
  const response = await invokeStudentRoute(
    registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request(),
  );
  assert.equal(response.statusCode, 201);
  const insert = calls.find(call => call.sql.includes('INSERT INTO public.project_submission_form2'));
  assert.deepEqual(JSON.parse(insert.values[21]), [
    { entryNumber: '24BCS090', name: 'Leader From DB' },
    { entryNumber: '24BCS091', name: 'Member Two From DB' },
    { entryNumber: '24BCS092', name: 'Member Three From DB' },
  ]);
});

test('Form-II rejects non-members and requires a published allocated mentor before writing', async () => {
  const nonMember = createForm2TestPool({ hasTeam: false });
  const route = registerStudentRoutes(nonMember.pool).get('POST /student/project-mentor/form2');
  const nonMemberResponse = await invokeStudentRoute(route, form2Request({ userEntry: '24BCS999' }));
  assert.equal(nonMemberResponse.statusCode, 404);
  assert.equal(nonMember.calls.some(call => call.sql.includes('FROM public.project_mentor_assignments')), false);
  assert.equal(nonMember.calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);

  const waitlisted = createForm2TestPool({ allocation: [] });
  const waitlistedRoute = registerStudentRoutes(waitlisted.pool).get('POST /student/project-mentor/form2');
  const denied = await invokeStudentRoute(waitlistedRoute, form2Request());
  assert.equal(denied.statusCode, 403);
  const allocationQuery = waitlisted.calls.find(call => call.sql.includes('FROM public.project_mentor_assignments assignment'));
  assert.ok(allocationQuery);
  assert.match(allocationQuery.sql, /assignment\.status = 'ALLOCATED'/);
  assert.match(allocationQuery.sql, /run\.status = 'PUBLISHED'/);
  assert.equal(waitlisted.calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
  assert.ok(waitlisted.calls.some(call => call.sql === 'ROLLBACK'));
});

test('Form-II requires a valid Form-I row for the same team and academic session', async t => {
  await t.test('submission without Form-I is rejected before any write', async () => {
    const { pool, calls } = createForm2TestPool({ hasForm1: false });
    const response = await invokeStudentRoute(registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request());
    assert.equal(response.statusCode, 409);
    const form1 = calls.find(call => call.sql.includes('FROM public.project_submission_form1 form1'));
    assert.ok(form1);
    assert.match(form1.sql, /form1\.team_id = \$1/);
    assert.match(form1.sql, /form1_team\.academic_session = \$3/);
    assert.match(form1.sql, /form1\.submission_status IN \('SUBMITTED', 'ALLOCATED', 'WAITLISTED'\)/);
    assert.deepEqual(form1.values, [42, 'School A', 2026]);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
  });

  await t.test('retrieval reports Form-II unavailable when there is no valid Form-I', async () => {
    const { pool } = createForm2TestPool({ hasForm1: false });
    const response = await invokeStudentRoute(
      registerStudentRoutes(pool).get('GET /student/project-mentor/form2'),
      { ...form2Request({ method: 'GET' }), query: { windowId: '77' } },
    );
    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.canSubmit, false);
    assert.match(response.body.data.blockedReason, /valid Form-I submission/);
  });

  await t.test('correction without a valid Form-I cannot modify an existing Form-II row', async () => {
    const { pool, calls } = createForm2TestPool({ hasForm1: false, existing: { team_id: 42, academic_session: 2026 } });
    const response = await invokeStudentRoute(
      registerStudentRoutes(pool).get('PUT /student/project-mentor/form2'), form2Request({ method: 'PUT' }),
    );
    assert.equal(response.statusCode, 409);
    assert.equal(calls.some(call => call.sql.includes('UPDATE public.project_submission_form2')), false);
  });
});

test('concurrent Form-II submissions by different current members create only one record', async () => {
  const lockQueue = [];
  let rowLockOwner = null;
  let clientSequence = 0;
  let currentSubmission = null;
  let firstLockEnteredResolve;
  const firstLockEntered = new Promise(resolve => { firstLockEnteredResolve = resolve; });
  let releaseFirst;
  const firstGate = new Promise(resolve => { releaseFirst = resolve; });
  let secondLockAttemptedResolve;
  const secondLockAttempted = new Promise(resolve => { secondLockAttemptedResolve = resolve; });

  async function acquireRowLock(clientId) {
    if (rowLockOwner === null) { rowLockOwner = clientId; return; }
    if (clientId === 2) secondLockAttemptedResolve();
    await new Promise(resolve => lockQueue.push(() => { rowLockOwner = clientId; resolve(); }));
  }
  function releaseRowLock(clientId) {
    if (rowLockOwner !== clientId) return;
    const next = lockQueue.shift();
    if (next) next();
    else rowLockOwner = null;
  }

  const pool = {
    async connect() {
      const clientId = ++clientSequence;
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN') return { rows: [] };
          if (sql === 'ROLLBACK') { releaseRowLock(clientId); return { rows: [] }; }
          if (sql === 'COMMIT') {
            if (clientId === 1) { firstLockEnteredResolve(); await firstGate; }
            if (this.pendingSubmission) currentSubmission = this.pendingSubmission;
            releaseRowLock(clientId);
            return { rows: [] };
          }
          if (sql.includes('FROM public.project_mentor_teams team') && sql.includes('submission_window')) {
            await acquireRowLock(clientId);
            return { rows: [{ id: 42, group_id: 'PRJ-2026-090-091-092', school: 'School A', academic_session: 2026,
              created_by: '24BCS090', window_id: 77, window_is_open: true }] };
          }
          if (sql.includes('FROM public.project_mentor_team_members') && sql.includes('ORDER BY (entry_number = $2)'))
            return { rows: [
              { entry_number: '24BCS090', student_name: 'Leader From DB' },
              { entry_number: '24BCS091', student_name: 'Member Two From DB' },
              { entry_number: '24BCS092', student_name: 'Member Three From DB' },
            ] };
          if (sql.includes('FROM public.student_login') && sql.includes('ANY($1::varchar[])'))
            return { rows: values[0].map(entry_number => ({ entry_number, school: 'School A' })) };
          if (sql.includes('FROM public.project_mentor_assignments assignment'))
            return { rows: [{ professor_id: 'FAC001', mentor_name: 'Published Mentor', allocation_run_id: 9 }] };
          if (sql.includes('FROM public.project_submission_form1 form1')) return { rows: [{ id: 91 }] };
          if (sql.includes('FROM public.project_submission_form2') && sql.startsWith('SELECT'))
            return { rows: currentSubmission ? [currentSubmission] : [] };
          if (sql.includes('INSERT INTO public.project_submission_form2')) {
            this.pendingSubmission = { team_id: 42, academic_session: 2026, entry_number: values[1] };
            return { rows: [this.pendingSubmission] };
          }
          throw new Error(`Unexpected concurrent Form-II query: ${sql}`);
        },
        release() { releaseRowLock(clientId); },
      };
    },
  };
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const submit = userEntry => invokeStudentRoute(route, form2Request({ userEntry }));
  const withTimeout = promise => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Expected Form-II row-lock operation did not start.')), 3000); })])
      .finally(() => clearTimeout(timer));
  };

  try {
    const first = submit('24BCS091');
    await withTimeout(firstLockEntered);
    const second = submit('24BCS092');
    await withTimeout(secondLockAttempted);
    assert.equal(currentSubmission, null, 'the second request is blocked while the first has not committed');
    releaseFirst();
    const [firstResponse, secondResponse] = await Promise.all([first, second]);
    assert.equal(firstResponse.statusCode, 201);
    assert.equal(secondResponse.statusCode, 409);
    assert.equal(currentSubmission.entry_number, '24BCS090', 'the established Form-II leader field remains the persisted team leader');
  } finally {
    releaseFirst();
  }
});

test('Form-II accepts authoritative one-, two- and three-member team snapshots and rejects invalid sizes', async t => {
  for (const count of [1, 2, 3]) {
    await t.test(`${count} member${count === 1 ? '' : 's'}`, async () => {
      const roster = [
        { entry_number: '24BCS090', student_name: 'Leader From DB' },
        { entry_number: '24BCS091', student_name: 'Member Two From DB' },
        { entry_number: '24BCS092', student_name: 'Member Three From DB' },
      ].slice(0, count);
      const { pool, calls } = createForm2TestPool({ members: roster });
      const response = await invokeStudentRoute(
        registerStudentRoutes(pool).get('POST /student/project-mentor/form2'),
        form2Request({ userEntry: roster.at(-1).entry_number }),
      );
      assert.equal(response.statusCode, 201);
      const insert = calls.find(call => call.sql.includes('INSERT INTO public.project_submission_form2'));
      assert.equal(insert.values[13], count);
      assert.equal(JSON.parse(insert.values[21]).length, count);
    });
  }
  for (const roster of [[], [
    { entry_number: '24BCS090', student_name: 'Leader' },
    { entry_number: '24BCS091', student_name: 'Member 2' },
    { entry_number: '24BCS092', student_name: 'Member 3' },
    { entry_number: '24BCS093', student_name: 'Member 4' },
  ], [
    { entry_number: '24BCS090', student_name: 'Leader' },
    { entry_number: '24BCS090', student_name: 'Duplicate' },
  ]]) {
    const { pool, calls } = createForm2TestPool({ members: roster });
    const response = await invokeStudentRoute(
      registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request(),
    );
    assert.equal(response.statusCode, 409);
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
  }
});

test('Form-II correction updates the current row and preserves its original member snapshot', async () => {
  const originalSnapshot = [{ entryNumber: '24BCS090', name: 'Leader From DB' }, { entryNumber: '24BCS091', name: 'Member Two From DB' }];
  const { pool, calls } = createForm2TestPool({
    members: [
      { entry_number: '24BCS090', student_name: 'Leader From DB' },
      { entry_number: '24BCS091', student_name: 'Member Two From DB' },
    ],
    existing: { team_id: 42, academic_session: 2026, entry_numbers: originalSnapshot, project_title: 'Old title' },
  });
  const route = registerStudentRoutes(pool).get('PUT /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request({ method: 'PUT', body: {
    projectTitle: 'Corrected title', members: ['99XXX999'], entry_numbers: ['99XXX999'],
    team_id: 999, group_id: 'FORGED',
  } }));

  assert.equal(response.statusCode, 200);
  const update = calls.find(call => call.sql.includes('UPDATE public.project_submission_form2'));
  assert.ok(update);
  assert.match(update.sql, /WHERE team_id = \$9 AND academic_session = \$10/);
  assert.doesNotMatch(update.sql, /entry_numbers\s*=|member[123]_(name|entry)\s*=/);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
  assert.equal(update.values[8], 42);
  assert.equal(update.values[9], 2026);
  assert.deepEqual(response.body.data.entry_numbers, originalSnapshot, 'correction response preserves the stored initial member snapshot');
  assert.deepEqual(originalSnapshot, [
    { entryNumber: '24BCS090', name: 'Leader From DB' },
    { entryNumber: '24BCS091', name: 'Member Two From DB' },
  ]);
});

test('Form-II retrieval returns the existing team submission and reports allocation eligibility', async () => {
  const existing = { team_id: 42, group_id: 'PRJ-2026-090-091-092', academic_session: 2026,
    project_title: 'Saved title', entry_numbers: [{ entryNumber: '24BCS090', name: 'Leader From DB' }] };
  const { pool, calls } = createForm2TestPool({ existing });
  const route = registerStudentRoutes(pool).get('GET /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request({ method: 'GET' }));
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.canSubmit, true);
  assert.equal(response.body.data.mentor.name, 'Published Mentor From DB');
  assert.deepEqual(response.body.data.submission, existing);
  assert.equal(calls.some(call => call.sql.includes('UPDATE public.project_submission_form2')), false);
});

test('a former member cannot correct a Form-II submission', async () => {
  const { pool, calls } = createForm2TestPool({ hasTeam: false, existing: { team_id: 42 } });
  const route = registerStudentRoutes(pool).get('PUT /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request({ method: 'PUT', userEntry: '24BCS999' }));
  assert.equal(response.statusCode, 404);
  assert.equal(calls.some(call => call.sql.includes('UPDATE public.project_submission_form2')), false);
});

test('Form-II submission is rejected when the matching window is closed', async () => {
  const { pool, calls } = createForm2TestPool({ windowOpen: false });
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request());
  assert.equal(response.statusCode, 403);
  assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
});

test('Form-II fails closed on incomplete or cross-school authoritative student records', async t => {
  const scenarios = [
    ['member student record missing', [{ entry_number: '24BCS090', name: 'Leader', school: 'School A' }]],
    ['member student record belongs to another school', [
      { entry_number: '24BCS090', name: 'Leader', school: 'School A' },
      { entry_number: '24BCS091', name: 'Member Two', school: 'School B' },
      { entry_number: '24BCS092', name: 'Member Three', school: 'School A' },
    ]],
  ];
  for (const [label, studentRows] of scenarios) {
    await t.test(label, async () => {
      const { pool, calls } = createForm2TestPool({ studentRows });
      const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
      const response = await invokeStudentRoute(route, form2Request());
      assert.equal(response.statusCode, 409);
      assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
    });
  }
});

test('Form-II window lookup fails closed for a different school, session or window', async t => {
  const scenarios = [
    ['different school', form2Request({ school: 'School B' })],
    ['different window ID', form2Request({ body: { windowId: '78' } })],
  ];
  for (const [label, req] of scenarios) {
    await t.test(label, async () => {
      const { pool, calls } = createForm2TestPool();
      const response = await invokeStudentRoute(registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), req);
      assert.equal(response.statusCode, 404);
      assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_submission_form2')), false);
    });
  }
  const { pool, calls } = createForm2TestPool({ teamSession: 2025, windowYear: 2026 });
  const response = await invokeStudentRoute(registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request());
  assert.equal(response.statusCode, 404, 'the mocked joined context returns no row for a session/window mismatch');
  const windowQuery = calls.find(call => call.sql.includes('JOIN public.submission submission_window'));
  assert.match(windowQuery.sql, /submission_window\.year = team\.academic_session/);
});

test('Form-II write transaction locks team/window eligibility before checking or writing the current record', async () => {
  const { pool, calls } = createForm2TestPool();
  const response = await invokeStudentRoute(
    registerStudentRoutes(pool).get('POST /student/project-mentor/form2'),
    form2Request(),
  );
  assert.equal(response.statusCode, 201);
  const eligibilityLock = calls.findIndex(call => call.sql.includes('FOR UPDATE OF team, member, submission_window'));
  const existingRead = calls.findIndex(call => call.sql.includes('FROM public.project_submission_form2'));
  const insert = calls.findIndex(call => call.sql.includes('INSERT INTO public.project_submission_form2'));
  assert.ok(eligibilityLock >= 0 && existingRead > eligibilityLock && insert > existingRead,
    'the route obtains its row locks before the existing-record check and insert');
  assert.match(calls[existingRead].sql, /LIMIT 1 FOR UPDATE/);
});

test('Form-II duplicate insert conflict maps to 409 after rollback', async () => {
  const uniqueError = Object.assign(new Error('duplicate key'), { code: '23505' });
  const { pool, calls } = createForm2TestPool({ failInsert: uniqueError });
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request());
  assert.equal(response.statusCode, 409);
  assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
});

test('Form-II write failure rolls back and discards the client if rollback fails', async () => {
  const { pool, calls, releases } = createForm2TestPool({
    failInsert: new Error('synthetic write failure'),
    failRollback: new Error('synthetic rollback failure'),
  });
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request());
  assert.equal(response.statusCode, 500);
  assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  assert.equal(releases.length, 1);
  assert.ok(releases[0] instanceof Error, 'a client with unconfirmed rollback is discarded instead of returned to the pool');
  assert.equal(calls.some(call => call.sql === 'COMMIT'), false);
});

test('Form-II discards clients when transaction state is uncertain', async t => {
  await t.test('BEGIN failure does not issue ROLLBACK', async () => {
    const { pool, calls, releases } = createForm2TestPool({ failBegin: new Error('synthetic BEGIN failure') });
    const response = await invokeStudentRoute(registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request());
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });

  await t.test('ambiguous COMMIT is not followed by ROLLBACK', async () => {
    const { pool, calls, releases } = createForm2TestPool({ failCommit: new Error('synthetic COMMIT acknowledgement failure') });
    const response = await invokeStudentRoute(registerStudentRoutes(pool).get('POST /student/project-mentor/form2'), form2Request());
    assert.equal(response.statusCode, 500);
    assert.equal(calls.some(call => call.sql === 'COMMIT'), true);
    assert.equal(calls.some(call => call.sql === 'ROLLBACK'), false);
    assert.equal(releases.length, 1);
    assert.ok(releases[0] instanceof Error);
  });
});

test('Form-II rejects malformed window identifiers before opening a database transaction', async () => {
  const { pool, calls } = createForm2TestPool();
  const route = registerStudentRoutes(pool).get('POST /student/project-mentor/form2');
  const response = await invokeStudentRoute(route, form2Request({ body: { windowId: '77junk' } }));
  assert.equal(response.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('Form-II rejects invalid payload fields before opening a database connection', async t => {
  const invalidBodies = [
    ['missing title', { projectTitle: ' ', description: 'Description' }],
    ['missing description', { projectTitle: 'Project', description: ' ' }],
    ['title exceeds the established limit', { projectTitle: 'T'.repeat(256), description: 'Description' }],
    ['description exceeds the established limit', { projectTitle: 'Project', description: 'D'.repeat(20001) }],
    ['details exceed the established limit', { projectTitle: 'Project', description: 'Description', descriptionInDetails: 'D'.repeat(50001) }],
  ];
  for (const [label, body] of invalidBodies) {
    await t.test(label, async () => {
      let connections = 0;
      const response = await invokeStudentRoute(
        registerStudentRoutes({ async connect() { connections += 1; throw new Error('invalid payload must not connect'); } })
          .get('POST /student/project-mentor/form2'),
        form2Request({ body }),
      );
      assert.equal(response.statusCode, 400);
      assert.equal(connections, 0);
    });
  }
});

test('Form-II requires authentication and the student role before database access', async () => {
  const { pool, calls } = createForm2TestPool();
  const requireAuth = (req, res, next) => req.user ? next() : res.status(401).json({ error: 'Not authenticated.' });
  const requireStudent = (req, res, next) => req.user?.role === 'student'
    ? next()
    : res.status(403).json({ error: 'Only students may access this route.' });
  const routes = registerStudentRoutes(pool, { requireAuth, requireStudent });
  const route = routes.get('POST /student/project-mentor/form2');
  const unauthenticated = await invokeStudentRoute(route, { ...form2Request(), user: null });
  assert.equal(unauthenticated.statusCode, 401);
  const nonStudent = await invokeStudentRoute(route, form2Request({ role: 'professor' }));
  assert.equal(nonStudent.statusCode, 403);
  assert.equal(calls.length, 0);
});

test('Project preference updates use the shared canonical eligibility lock', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT team.academic_session, submission.id'))
        return { rows: [{ academic_session: 2026, submission_id: 91, domain: 'AI' }] };
      if (sql.includes('SELECT team.academic_session')) return { rows: [{ academic_session: 2026 }] };
      if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
      if (sql.includes('FROM public.mentor_table') && sql.includes('ANY($2::varchar[])'))
        return { rows: [{ professor_id: 'P001' }] };
      if (sql.includes('UPDATE public.project_submission_form1')) return { rows: [], rowCount: 1 };
      throw new Error(`Unexpected preference update query: ${sql}`);
    },
    release() {},
  };
  const pool = { async connect() { return client; } };
  const route = registerStudentRoutes(pool).get('PUT /student/project-mentor/teams/:teamId/preferences');
  const response = await invokeStudentRoute(route, {
    params: { teamId: '5' }, query: {},
    body: { facultyPreferences: [{ professorId: 'P001', rank: 1 }] },
    user: { role: 'student', entryNumber: '24BCS090', school: '  School A  ' },
  });

  assert.equal(response.statusCode, 200);
  const lockIndex = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
  const submissionReadIndex = calls.findIndex(call => call.sql.includes('SELECT team.academic_session, submission.id'));
  assert.ok(lockIndex > 0 && submissionReadIndex > lockIndex);
  assert.deepEqual(calls[lockIndex].values, ['project-mentor:School A', '2026']);
});
