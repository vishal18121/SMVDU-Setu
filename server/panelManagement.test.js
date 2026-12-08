import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createPanelCsv,
  generateAssignments,
  normalizeProjectTeams,
  registerPanelManagementRoutes,
} from './panelManagement.js';

const projectCoordinator = {
  role: 'professor', professorId: 'P001', school: 'School A',
  roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_TEAMS'],
};
const internshipCoordinator = {
  role: 'professor', professorId: 'P002', school: 'School A',
  roles: ['INTERNSHIP_COORDINATOR'], permissions: ['MANAGE_INTERNSHIP_PANELS'],
};

function register(pool) {
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method.toUpperCase()} ${path}`, handlers);
  }]));
  registerPanelManagementRoutes(app, { pool, requireAuth: (_req, _res, next) => next() });
  return routes;
}

async function invoke(handlers, req) {
  const res = {
    statusCode: 200, body: undefined, headers: {},
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
    send(value) { this.body = value; return this; },
    setHeader(name, value) { this.headers[name] = value; },
  };
  async function run(index) {
    if (index >= handlers.length) return;
    let called = false;
    let nextPromise;
    const result = handlers[index](req, res, () => {
      called = true;
      nextPromise = run(index + 1);
    });
    await result;
    if (called) await nextPromise;
  }
  await run(0);
  return res;
}

function coordinatorPool({ assignment = true } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('FROM public.professor_role_assignments'))
        return { rows: assignment ? [{ '?column?': 1 }] : [] };
      if (sql.includes('project_mentor_teams')) return { rows: [] };
      if (sql.includes('panel_table_list')) return { rows: [] };
      if (sql.includes('professor_login')) return { rows: [] };
      if (sql.includes('student_login')) return { rows: [] };
      if (sql.includes('FROM public.project_panel_batches') || sql.includes('FROM public.internship_panel_batches'))
        return { rows: [] };
      return { rows: [] };
    },
  };
}

test('Project teams of one, two and three members remain indivisible and round-robin balances by team', () => {
  const teams = [1, 2, 3].map((count, index) => ({
    teamId: String(index + 1), groupId: `G${index + 1}`,
    members: Array.from({ length: count }, (_, member) => ({ entry_number: `${index}${member}`, name: `Member ${index}${member}` })),
  }));
  const panels = generateAssignments(['P1', 'P2'], teams, 1, 'PROJECT');
  assert.deepEqual(panels.map(panel => panel.teams.map(team => team.teamId)), [['1', '3'], ['2']]);
  assert.equal(panels[0].students.length, 4);
  assert.equal(panels[1].students.length, 2);
  assert.equal(new Set(panels.flatMap(panel => panel.teams.map(team => team.teamId))).size, 3);
  assert.equal(panels.flatMap(panel => panel.teams).reduce((sum, team) => sum + team.members.length, 0), 6);
});

test('Project candidate normalization rejects invalid membership and duplicate Form-1 rows', () => {
  const base = { team_id: '5', group_id: 'G5', school: 'School A', academic_session: '2026', submission_count: 1 };
  assert.equal(normalizeProjectTeams([{ ...base, members: [{ entry_number: 'E1', name: 'A' }] }], 'School A', '2026').length, 1);
  assert.throws(() => normalizeProjectTeams([{ ...base, members: [] }], 'School A', '2026'), /one to three/);
  assert.throws(() => normalizeProjectTeams([{ ...base, members: [1, 2, 3, 4].map((_, i) => ({ entry_number: `E${i}`, name: `N${i}` })) }], 'School A', '2026'), /one to three/);
  assert.throws(() => normalizeProjectTeams([{ ...base, submission_count: 2, members: [{ entry_number: 'E1', name: 'A' }] }], 'School A', '2026'), /exactly one Form-1/);
  assert.throws(() => normalizeProjectTeams([{ ...base, school: 'School B', members: [{ entry_number: 'E1', name: 'A' }] }], 'School A', '2026'), /does not match/);
});

test('Empty Project candidate population remains valid and creates empty team allocation units', () => {
  assert.deepEqual(normalizeProjectTeams([], 'School A', '2026'), []);
  const [panel] = generateAssignments(['P1'], [], 1, 'PROJECT');
  assert.deepEqual(panel.teams, []);
  assert.deepEqual(panel.students, []);
});

test('Project CSV expands every team member under the same panel', () => {
  const csv = createPanelCsv({ panels: [{
    id: '9', panelName: 'Panel 1', faculty: [{ name: 'Professor', professorId: 'P1', isChair: true }],
    students: [{ name: 'A', entryNumber: 'E1' }, { name: 'B', entryNumber: 'E2' }],
  }] });
  assert.match(csv, /"A","E1"/);
  assert.match(csv, /"B","E2"/);
  assert.equal((csv.match(/"9","Panel 1"/g) ?? []).length, 2);
});

for (const [name, method, path, user, body] of [
  ['generation', 'POST', '/panel-management/:kind/:year/generate', { ...projectCoordinator, roles: ['HOD'], permissions: [] }, { facultyIds: ['P1'], facultyPerPanel: 1 }],
  ['editing', 'PUT', '/panel-management/:kind/:year', { ...projectCoordinator, roles: ['HOD'], permissions: [] }, { panels: [] }],
  ['finalization', 'POST', '/panel-management/:kind/:year/finalize', { ...projectCoordinator, roles: ['HOD'], permissions: [] }, {}],
]) {
  test(`HOD is denied Project panel ${name} before database access`, async () => {
    const pool = coordinatorPool();
    const handlers = register(pool).get(`${method} ${path}`);
    const response = await invoke(handlers, {
      params: { kind: 'project', year: '2026' }, query: {}, body, user,
    });
    assert.equal(response.statusCode, 403);
    assert.equal(pool.calls.length, 0);
  });
}

test('HOD cannot view finalized allocation data even with professor base identity', async () => {
  const pool = coordinatorPool();
  const response = await invoke(register(pool).get('GET /panel-allocations/:kind/:year'), {
    params: { kind: 'project', year: '2026' }, query: {},
    user: { ...projectCoordinator, roles: ['HOD'], permissions: [] },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(pool.calls.length, 0);
});

test('HOD cannot download a panel file even when it has a notification recipient row', async () => {
  const pool = coordinatorPool();
  const response = await invoke(register(pool).get('GET /panel-files/:id'), {
    params: { id: '25' }, query: {},
    user: { ...projectCoordinator, roles: ['HOD'], permissions: [] },
  });
  assert.equal(response.statusCode, 403);
  assert.equal(pool.calls.length, 0);
});

test('authorized coordinator downloads a file only through its matching finalized school/year batch', async () => {
  for (const assignmentAllowed of [true, false]) {
    const calls = [];
    const pool = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql.includes('FROM public.panel_allocation_files file') && sql.includes('SELECT file.id'))
          return { rows: [{ id: 6, panel_kind: 'PROJECT', batch_id: 3, school: 'School A', session_year: '2026' }] };
        if (sql.includes('FROM public.professor_role_assignments assignment'))
          return { rows: assignmentAllowed ? [{ ok: true }] : [] };
        if (sql.includes('SELECT file.file_name'))
          return { rows: [{ file_name: 'project-panels.csv', content_type: 'text/csv', file_data: Buffer.from('synthetic') }] };
        throw new Error('Unexpected mocked panel-file query.');
      },
    };
    const response = await invoke(register(pool).get('GET /panel-files/:id'), {
      params: { id: '6' }, query: {}, user: projectCoordinator,
    });
    if (assignmentAllowed) {
      assert.equal(response.statusCode, 200);
      assert.equal(response.headers['Content-Disposition'], 'attachment; filename="project-panels.csv"');
      assert.equal(calls.length, 3);
      assert.deepEqual(calls[1].values, ['P001', 'School A', 'PROJECT_COORDINATOR', '2026', 3, 6]);
    } else {
      assert.equal(response.statusCode, 404);
      assert.equal(calls.length, 2, 'unauthorized scope must not read file bytes');
    }
  }
});

test('Project Coordinator access is scoped to trimmed JWT school and requested year', async () => {
  const pool = coordinatorPool();
  const response = await invoke(register(pool).get('GET /panel-management/:kind/options'), {
    params: { kind: 'project' }, query: { year: '2026', school: 'School B' },
    body: { school: 'School B', professorId: 'P999' },
    user: { ...projectCoordinator, school: ' School A ' },
  });
  assert.equal(response.statusCode, 200);
  const assignment = pool.calls[0];
  assert.deepEqual(assignment.values, ['P001', 'School A', 'PROJECT_COORDINATOR', '2026']);
  assert.match(assignment.sql, /session_year = \$4 OR session_year IS NULL/);
  const teamQuery = pool.calls.find(call => call.sql.includes('project_mentor_teams'));
  assert.deepEqual(teamQuery.values, ['School A', '2026']);
});

test('Internship Coordinator retains access and legacy individual student option behavior', async () => {
  const pool = coordinatorPool();
  const response = await invoke(register(pool).get('GET /panel-management/:kind/options'), {
    params: { kind: 'internship' }, query: { year: '2026' }, user: internshipCoordinator,
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(pool.calls[0].values, ['P002', 'School A', 'INTERNSHIP_COORDINATOR', '2026']);
  assert.ok(pool.calls.some(call => call.sql.includes('entry_number ILIKE $2')));
  assert.equal(pool.calls.some(call => call.sql.includes('project_mentor_teams')), false);
});

test('general NULL-year coordinator assignment remains allowed', async () => {
  const pool = coordinatorPool({ assignment: true });
  const response = await invoke(register(pool).get('GET /panel-management/:kind/options'), {
    params: { kind: 'project' }, query: { year: '2026' }, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 200);
  assert.match(pool.calls[0].sql, /session_year = \$4 OR session_year IS NULL/);
});

test('HOD remains a Project panel finalization notification recipient', async () => {
  const notificationCalls = [];
  const client = {
    async query(sql, values = []) {
      if (sql.includes('SELECT id, status FROM public.project_panel_batches'))
        return { rows: [{ id: 3, status: 'DRAFT' }] };
      if (sql.includes('SELECT batch.id, batch.session_year'))
        return { rows: [{ id: 3, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: false }] };
      if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels'))
        return { rows: [{ id: 30, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('FROM public.project_panel_members member'))
        return { rows: [{ panel_id: 30, professor_id: 'P9', member_order: 1, is_chair: true, name_of_professor: 'Panel Professor' }] };
      if (sql.includes('FROM public.project_panel_students assignment')) return { rows: [] };
      if (sql.includes('INSERT INTO public.panel_allocation_files')) return { rows: [{ id: 80 }] };
      if (sql.includes('SELECT professor_id::varchar AS recipient_id'))
        return { rows: [{ recipient_id: 'HOD1' }, { recipient_id: 'P9' }] };
      if (sql.includes('SELECT entry_number::varchar AS recipient_id')) return { rows: [] };
      if (sql.includes('INSERT INTO public.notifications')) notificationCalls.push({ sql, values });
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async query(sql) {
      if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
      return { rows: [] };
    },
    async connect() { return client; },
  };
  const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/finalize'), {
    params: { kind: 'project', year: '2026' }, query: {}, body: {}, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(notificationCalls.length, 1);
  assert.ok(notificationCalls[0].values[0].includes('HOD1'));
});

test('Project finalization validates the persisted eligibility snapshot without re-reading live Form-1 candidates', async t => {
  for (const snapshotValid of [true, false]) {
    await t.test(snapshotValid ? 'unchanged snapshot finalizes' : 'inconsistent snapshot conflicts', async () => {
      const calls = [];
      const client = {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql === 'BEGIN' || sql === 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
          if (sql.includes('SELECT id, status FROM public.project_panel_batches')) return { rows: [{ id: 15, status: 'DRAFT' }] };
          if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{
            id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1,
            max_faculty_per_panel: 2, project_team_allocation_enabled: true,
          }] };
          if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels')) return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
          if (sql.includes('FROM public.project_panel_members member')) return { rows: [{
            panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Professor',
          }] };
          if (sql.includes('FROM public.project_panel_students assignment')) return { rows: [{ panel_id: 150, entry_number: 'E1', student_order: 1, name: 'Member' }] };
          if (sql.includes('AS snapshot_valid')) return { rows: [{ snapshot_valid: snapshotValid }] };
          if (sql.includes('FROM public.project_panel_team_assignments assignment')) return { rows: [{
            panel_id: 150, team_id: '51', group_id: 'G51', entry_number: 'E1', student_name: 'Member', member_order: 1,
          }] };
          if (sql.includes('INSERT INTO public.panel_allocation_files')) return { rows: [{ id: 80 }] };
          if (sql.includes('SELECT professor_id::varchar AS recipient_id')) return { rows: [{ recipient_id: 'HOD1' }, { recipient_id: 'P1' }] };
          if (sql.includes('SELECT entry_number::varchar AS recipient_id')) return { rows: [{ recipient_id: 'E1' }] };
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
      const pool = {
        async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
        async connect() { return client; },
      };
      const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/finalize'), {
        params: { kind: 'project', year: '2026' }, query: {}, body: {}, user: projectCoordinator,
      });
      assert.equal(calls.some(call => call.sql.includes('FROM public.project_submission_form1')), false,
        'finalization must use the captured assignment/member snapshot, not refresh eligibility');
      assert.equal(calls.some(call => call.sql.includes('AS snapshot_valid')), true);
      if (snapshotValid) {
        assert.equal(response.statusCode, 200);
        assert.ok(calls.some(call => call.sql === 'COMMIT'));
        assert.ok(calls.some(call => call.sql.includes('INSERT INTO public.notifications')));
      } else {
        assert.equal(response.statusCode, 409);
        assert.match(response.body.error, /snapshot is incomplete or inconsistent/i);
        assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
        assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.panel_allocation_files')), false);
      }
    });
  }
});

test('Project generation persists each team and all expanded members in one transaction', async () => {
  const calls = [];
  const teamMembers = [
    { entry_number: 'E1', name: 'Member One', member_order: 1 },
    { entry_number: 'E2', name: 'Member Two', member_order: 2 },
  ];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
      if (sql.includes('FROM public.submission form_window')) return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
      if (sql.includes('panel_table_list')) return { rows: [{ professor_id: 'P1', name_of_professor: 'Professor', school: 'School A' }] };
      if (sql.includes('FROM public.project_mentor_teams team')) return { rows: [{
        team_id: '51', group_id: 'GROUP-51', school: 'School A', academic_session: '2026',
        submission_count: 1, members: teamMembers,
      }] };
      if (sql.includes('INSERT INTO public.project_panel_batches')) return { rows: [{ id: 15 }] };
      if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
      if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{
        id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1,
        max_faculty_per_panel: 2, project_team_allocation_enabled: true,
      }] };
      if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels'))
        return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('FROM public.project_panel_members member'))
        return { rows: [{ panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Professor' }] };
      if (sql.includes('FROM public.project_panel_students assignment'))
        return { rows: teamMembers.map((member, index) => ({ panel_id: 150, entry_number: member.entry_number, student_order: index + 1, name: member.name })) };
      if (sql.includes('FROM public.project_panel_team_assignments assignment'))
        return { rows: teamMembers.map(member => ({ panel_id: 150, team_id: '51', group_id: 'GROUP-51', entry_number: member.entry_number, student_name: member.name, member_order: member.member_order })) };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
    params: { kind: 'project', year: '2026' }, query: {},
    body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.projectTeamAllocationEnabled, true);
  assert.equal(response.body.data.panels[0].teams.length, 1);
  assert.equal(response.body.data.panels[0].students.length, 2);
  assert.equal(calls.filter(call => call.sql.includes('INSERT INTO public.project_panel_team_assignments')).length, 1);
  assert.equal(calls.filter(call => call.sql.includes('INSERT INTO public.project_panel_team_assignment_members')).length, 2);
  assert.equal(calls.filter(call => call.sql.includes('INSERT INTO public.project_panel_students')).length, 2);
  assert.ok(calls.some(call => call.sql === 'COMMIT'));
});

test('Failed Project team persistence rolls back the whole generation transaction', async () => {
  const calls = [];
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
      if (sql.includes('FROM public.submission form_window')) return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
      if (sql.includes('panel_table_list')) return { rows: [{ professor_id: 'P1' }] };
      if (sql.includes('project_mentor_teams')) return { rows: [{
        team_id: '51', group_id: 'GROUP-51', school: 'School A', academic_session: '2026', submission_count: 1,
        members: [{ entry_number: 'E1', name: 'Member', member_order: 1 }],
      }] };
      if (sql.includes('INSERT INTO public.project_panel_batches')) return { rows: [{ id: 15 }] };
      if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
      if (sql.includes('INSERT INTO public.project_panel_team_assignments')) throw new Error('synthetic persistence error');
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
      params: { kind: 'project', year: '2026' }, query: {},
      body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
    });
    assert.equal(response.statusCode, 500);
    assert.ok(calls.includes('ROLLBACK'));
    assert.equal(calls.includes('COMMIT'), false);
  } finally {
    console.error = originalError;
  }
});

test('Project generation is denied until every school/year Form-1 window is closed', async () => {
  for (const windowState of [
    { window_count: 0, unclosed_window_count: 0 },
    { window_count: 2, unclosed_window_count: 1 },
  ]) {
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('FROM public.submission form_window')) return { rows: [windowState] };
        throw new Error(`Generation should stop before this query: ${sql}`);
      },
      release() {},
    };
    const pool = {
      async query(sql) {
        if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
        throw new Error(`Unexpected pool query: ${sql}`);
      },
      async connect() { return client; },
    };
    const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
      params: { kind: 'project', year: '2026' }, query: {},
      body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
    });
    assert.equal(response.statusCode, 409);
    assert.ok(calls.some(call => call.sql.includes('pg_advisory_xact_lock')));
    assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.project_panel_batches')), false);
    assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  }
});

test('Project generation captures a closed-window population while holding the shared eligibility lock', async () => {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('FROM public.submission form_window')) return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
      if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
      if (sql.includes('panel_table_list')) return { rows: [{ professor_id: 'P1', name_of_professor: 'Professor', school: 'School A' }] };
      if (sql.includes('FROM public.project_mentor_teams team')) return { rows: [] };
      if (sql.includes('INSERT INTO public.project_panel_batches')) return { rows: [{ id: 15 }] };
      if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
      if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{ id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: true }] };
      if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels')) return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('public.project_panel_members member')) return { rows: [{ panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Professor' }] };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
    params: { kind: 'project', year: '2026' }, query: {},
    body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 201);
  const eligibilityLock = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
  const closureCheck = calls.findIndex(call => call.sql.includes('FROM public.submission form_window'));
  const teamRead = calls.findIndex(call => call.sql.includes('FROM public.project_mentor_teams team'));
  assert.ok(eligibilityLock >= 0 && closureCheck > eligibilityLock && teamRead > closureCheck);
  assert.deepEqual(calls[eligibilityLock].values, ['project-mentor:School A', '2026']);
  assert.equal(calls.some(call => call.sql.includes('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ')), false,
    'the candidate reads must start after the lock wait under READ COMMITTED');
});

test('concurrent Project generation requests serialize and only one batch is created', async () => {
  const deferred = () => {
    let resolve;
    const promise = new Promise(done => { resolve = done; });
    return { promise, resolve };
  };
  const firstCandidateRead = deferred();
  const releaseCandidateRead = deferred();
  const secondWaitingForPanelLock = deferred();
  let lockOwner = null;
  const lockQueue = [];
  let batchCreated = false;
  let batchInsertCount = 0;
  let clientId = 0;

  const acquireLock = async owner => {
    if (lockOwner === null) {
      lockOwner = owner;
      return;
    }
    secondWaitingForPanelLock.resolve();
    await new Promise(resolve => lockQueue.push({ owner, resolve }));
  };
  const releaseLock = owner => {
    if (lockOwner !== owner) return;
    const next = lockQueue.shift();
    if (next) {
      lockOwner = next.owner;
      next.resolve();
    } else {
      lockOwner = null;
    }
  };

  const pool = {
    async query(sql) {
      if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      const id = ++clientId;
      let panelLock = false;
      return {
        async query(sql, values = []) {
          if (sql === 'BEGIN') return { rows: [] };
          if (sql === 'COMMIT' || sql === 'ROLLBACK') {
            if (panelLock) releaseLock(id);
            return { rows: [] };
          }
          if (sql.includes('pg_advisory_xact_lock')) {
            if (values[0] === 'panels:PROJECT') {
              await acquireLock(id);
              panelLock = true;
            }
            return { rows: [] };
          }
          if (sql.includes('FROM public.submission form_window'))
            return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
          if (sql.includes('SELECT id FROM public.project_panel_batches'))
            return { rows: batchCreated ? [{ id: 15 }] : [] };
          if (sql.includes('panel_table_list'))
            return { rows: [{ professor_id: 'P1', name_of_professor: 'Professor', school: 'School A' }] };
          if (sql.includes('FROM public.project_mentor_teams team')) {
            if (id === 1) {
              firstCandidateRead.resolve();
              await releaseCandidateRead.promise;
            }
            return { rows: [{
              team_id: '51', group_id: 'GROUP-51', school: 'School A', academic_session: '2026',
              submission_count: 1, members: [{ entry_number: 'E1', name: 'Member', member_order: 1 }],
            }] };
          }
          if (sql.includes('INSERT INTO public.project_panel_batches')) {
            batchCreated = true;
            batchInsertCount += 1;
            return { rows: [{ id: 15 }] };
          }
          if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
          if (sql.includes('SELECT batch.id, batch.session_year'))
            return { rows: [{ id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: true }] };
          if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels'))
            return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
          if (sql.includes('FROM public.project_panel_members member'))
            return { rows: [{ panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Professor' }] };
          if (sql.includes('FROM public.project_panel_students assignment'))
            return { rows: [{ panel_id: 150, entry_number: 'E1', student_order: 1, name: 'Member' }] };
          if (sql.includes('FROM public.project_panel_team_assignments assignment'))
            return { rows: [{ panel_id: 150, team_id: '51', group_id: 'GROUP-51', entry_number: 'E1', student_name: 'Member', member_order: 1 }] };
          return { rows: [], rowCount: 1 };
        },
        release() {},
      };
    },
  };
  const handler = register(pool).get('POST /panel-management/:kind/:year/generate');
  const request = () => invoke(handler, {
    params: { kind: 'project', year: '2026' }, query: {},
    body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
  });

  const firstRequest = request();
  await firstCandidateRead.promise;
  const secondRequest = request();
  await secondWaitingForPanelLock.promise;
  assert.equal(batchInsertCount, 0, 'the first request has not inserted before its candidate read resolves');
  releaseCandidateRead.resolve();

  const [firstResponse, secondResponse] = await Promise.all([firstRequest, secondRequest]);
  assert.equal(firstResponse.statusCode, 201);
  assert.equal(firstResponse.body.data.panels[0].teams[0].teamId, '51');
  assert.equal(firstResponse.body.data.panels[0].students.length, 1);
  assert.equal(secondResponse.statusCode, 409);
  assert.equal(batchInsertCount, 1);
});

test('panel transaction discards its client when rollback fails', async () => {
  const calls = [];
  let releasedWith;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'ROLLBACK') throw new Error('synthetic rollback failure');
      if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
      return { rows: [] };
    },
    release(error) { releasedWith = error; },
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await invoke(register(pool).get('PUT /panel-management/:kind/:year'), {
      params: { kind: 'project', year: '2026' }, query: {},
      body: { panels: [] }, user: projectCoordinator,
    });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.filter(sql => sql === 'ROLLBACK').length, 1);
    assert.ok(releasedWith instanceof Error);
    assert.match(releasedWith.message, /rollback failure/);
  } finally {
    console.error = originalError;
  }
});

test('panel generation discards its client after an ambiguous COMMIT failure', async () => {
  const calls = [];
  let releasedWith;
  const client = {
    async query(sql) {
      calls.push(sql);
      if (sql === 'COMMIT') throw new Error('synthetic commit acknowledgement failure');
      if (sql.includes('FROM public.submission form_window')) return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
      if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
      if (sql.includes('panel_table_list')) return { rows: [{ professor_id: 'P1', name_of_professor: 'Professor', school: 'School A' }] };
      if (sql.includes('FROM public.project_mentor_teams team')) return { rows: [] };
      if (sql.includes('INSERT INTO public.project_panel_batches')) return { rows: [{ id: 15 }] };
      if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
      if (sql.includes('SELECT batch.id, batch.session_year'))
        return { rows: [{ id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: true }] };
      if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels'))
        return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('public.project_panel_members member'))
        return { rows: [{ panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Professor' }] };
      return { rows: [], rowCount: 1 };
    },
    release(error) { releasedWith = error; },
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const originalError = console.error;
  console.error = () => {};
  try {
    const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
      params: { kind: 'project', year: '2026' }, query: {},
      body: { facultyIds: ['P1'], facultyPerPanel: 1 }, user: projectCoordinator,
    });
    assert.equal(response.statusCode, 500);
    assert.equal(calls.filter(sql => sql === 'COMMIT').length, 1);
    assert.equal(calls.filter(sql => sql === 'ROLLBACK').length, 0,
      'the route must not assume a failed COMMIT acknowledgement means the transaction did not commit');
    assert.ok(releasedWith instanceof Error);
    assert.match(releasedWith.message, /commit acknowledgement failure/);
  } finally {
    console.error = originalError;
  }
});

test('Wrong-school and wrong-year coordinator assignments are denied before panel data queries', async () => {
  for (const year of ['2026', '2027']) {
    const pool = coordinatorPool({ assignment: false });
    const response = await invoke(register(pool).get('GET /panel-management/:kind/options'), {
      params: { kind: 'project' }, query: { year }, user: { ...projectCoordinator, school: 'School B' },
    });
    assert.equal(response.statusCode, 403);
    assert.equal(pool.calls.length, 1);
    assert.deepEqual(pool.calls[0].values, ['P001', 'School B', 'PROJECT_COORDINATOR', year]);
  }
});

test('Malformed year is rejected before coordinator assignment query', async () => {
  const pool = coordinatorPool();
  const response = await invoke(register(pool).get('GET /panel-management/:kind/options'), {
    params: { kind: 'project' }, query: { year: '2026abc' }, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 400);
  assert.equal(pool.calls.length, 0);
});

test('Legacy finalized Project batches keep the individual-student read path', async () => {
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push(sql);
      if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
      if (sql.includes('FROM public.project_panel_batches batch')) return { rows: [{
        id: 2, session_year: '2025', status: 'FINALIZED', faculty_per_panel: 1,
        max_faculty_per_panel: 2, project_team_allocation_enabled: false,
      }] };
      if (sql.includes('FROM public.project_panels')) return { rows: [{ id: 8, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('FROM public.project_panel_members')) return { rows: [] };
      if (sql.includes('FROM public.project_panel_students')) return { rows: [{ panel_id: 8, entry_number: 'E1', student_order: 1, name: 'Student' }] };
      return { rows: [] };
    },
  };
  const response = await invoke(register(pool).get('GET /panel-management/:kind'), {
    params: { kind: 'project' }, query: { year: '2025' }, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.data.projectTeamAllocationEnabled, false);
  assert.equal(response.body.data.panels[0].students[0].entryNumber, 'E1');
  assert.equal(calls.some(sql => sql.includes('project_panel_team_assignments')), false);
});
import { isValidFacultyCount, PanelDistributionError, validatePanelEdits } from './panelManagement.js';

function draftOf(panels, facultyPerPanel) {
  return {
    batch: { panels: panels.map(p => ({ panelNumber: p.panelNumber })), facultyPerPanel, maxFacultyPerPanel: facultyPerPanel + 1 },
    edits: panels.map(p => ({
      panelNumber: p.panelNumber,
      faculty: p.facultyIds.map((professorId, index) => ({ professorId, isChair: index === 0 })),
    })),
  };
}

test('Generation: for random faculty counts and sizes, it rejects with the typed error or yields panels of k..k+1 that pass edit/finalize validation', () => {
  let seed = 12;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  let accepted = 0;
  let rejected = 0;
  for (let run = 0; run < 1000; run += 1) {
    const k = 1 + Math.floor(random() * 6);
    const n = Math.floor(random() * 60);
    const faculty = Array.from({ length: n }, (_, i) => `F${i}`);
    const students = Array.from({ length: Math.floor(random() * 30) }, (_, i) => ({ entry_number: `S${i}` }));
    let panels;
    try {
      panels = generateAssignments(faculty, students, k);
    } catch (error) {
      assert.ok(error instanceof PanelDistributionError, `unexpected error type for n=${n} k=${k}`);
      assert.equal(isValidFacultyCount(n, k), false);
      rejected += 1;
      continue;
    }
    accepted += 1;
    assert.equal(isValidFacultyCount(n, k), true);
    for (const panel of panels) assert.ok(panel.facultyIds.length >= k && panel.facultyIds.length <= k + 1);
    const { batch, edits } = draftOf(panels, k);
    assert.equal(validatePanelEdits(edits, batch), null, `n=${n} k=${k}`);
  }
  assert.ok(accepted > 0 && rejected > 0);
});

test('Generation: leftover not above the panel count gives uneven but valid panels', () => {
  const panels = generateAssignments(Array.from({ length: 9 }, (_, i) => `F${i}`), [], 4);
  assert.deepEqual(panels.map(p => p.facultyIds.length), [5, 4]);
  const { batch, edits } = draftOf(panels, 4);
  assert.equal(validatePanelEdits(edits, batch), null);
});

test('Generation: leftover above the panel count is rejected with the valid counts and no database detail', () => {
  assert.throws(() => generateAssignments(Array.from({ length: 7 }, (_, i) => `F${i}`), [], 4), error => {
    assert.ok(error instanceof PanelDistributionError);
    assert.equal(error.code, 'INVALID_FACULTY_COUNT');
    assert.equal(error.message, "7 faculty can't form panels of 4–5; select 4–5 or 8–10 faculty.");
    return true;
  });
});

test('Generation: fewer faculty than facultyPerPanel is still rejected', () => {
  assert.throws(() => generateAssignments(['A', 'B', 'C'], [], 4), error =>
    error instanceof PanelDistributionError && /Not enough faculty/.test(error.message));
});

test('Generate route: an invalid faculty count returns 400 after rollback and before any INSERT', async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
      if (sql.includes('FROM public.professor_login'))
        return { rows: Array.from({ length: 7 }, (_, i) => ({ professor_id: `F${i}`, name_of_professor: `N${i}`, school: 'School A' })) };
      return { rows: [] };
    },
    release() {},
  };
  const pool = { ...coordinatorPool(), connect: async () => client };
  const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/generate'), {
    params: { kind: 'internship', year: '2026' }, query: {}, user: internshipCoordinator,
    body: { facultyIds: Array.from({ length: 7 }, (_, i) => `F${i}`), facultyPerPanel: 4 },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.body.error, "7 faculty can't form panels of 4–5; select 4–5 or 8–10 faculty.");
  assert.equal(statements.some(sql => /^INSERT/i.test(sql)), false);
  assert.ok(statements.includes('ROLLBACK'));
});

// Mocked guard for the pg deprecation "client.query() when the client is already
// executing a query": a client that throws if a query arrives while one is in flight.
function strictClient(handler) {
  let inFlight = 0;
  const violations = [];
  return {
    violations,
    async query(sql, values = []) {
      if (inFlight > 0) {
        const error = new Error(`client.query() called while another query is in flight: ${String(sql).trim().slice(0, 60)}`);
        violations.push(error.message);
        throw error;
      }
      inFlight += 1;
      try {
        await new Promise(resolve => setImmediate(resolve));
        return await handler(String(sql), values);
      } finally {
        inFlight -= 1;
      }
    },
    release() {},
  };
}

function strictPool(client) {
  return {
    async query(sql) { return String(sql).includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
}

test('Strict client: internship generation never overlaps queries on the transaction client', async () => {
  const students = [{ entry_number: '26A', name: 'A' }, { entry_number: '26B', name: 'B' }];
  const client = strictClient(async sql => {
    if (sql.includes('SELECT id FROM public.internship_panel_batches')) return { rows: [] };
    if (sql.includes('FROM public.professor_login') && sql.includes('NULL::varchar'))
      return { rows: [{ professor_id: 'P1', name_of_professor: 'Prof', school: 'School A', status: null }] };
    if (sql.includes('FROM public.student_login') && sql.includes('ILIKE')) return { rows: students };
    if (sql.includes('INSERT INTO public.internship_panel_batches')) return { rows: [{ id: 7 }] };
    if (sql.includes('INSERT INTO public.internship_panels')) return { rows: [{ id: 70 }] };
    if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{ id: 7, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2 }] };
    if (sql.includes('SELECT id, panel_number, panel_name')) return { rows: [{ id: 70, panel_number: 1, panel_name: 'Panel 1' }] };
    if (sql.includes('JOIN public.professor_login professor USING'))
      return { rows: [{ panel_id: 70, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Prof' }] };
    if (sql.includes('FROM public.internship_panel_students assignment'))
      return { rows: students.map((s, i) => ({ panel_id: 70, entry_number: s.entry_number, student_order: i + 1, name: s.name })) };
    return { rows: [], rowCount: 1 };
  });
  const response = await invoke(register(strictPool(client)).get('POST /panel-management/:kind/:year/generate'), {
    params: { kind: 'internship', year: '2026' }, query: {}, user: internshipCoordinator,
    body: { facultyIds: ['P1'], facultyPerPanel: 1 },
  });
  assert.deepEqual(client.violations, []);
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.panels[0].students.length, 2);
});

test('Strict client: project generation never overlaps queries on the transaction client', async () => {
  const teamMembers = [{ entry_number: 'E1', name: 'One', member_order: 1 }];
  const client = strictClient(async sql => {
    if (sql.includes('SELECT id FROM public.project_panel_batches')) return { rows: [] };
    if (sql.includes('FROM public.submission form_window')) return { rows: [{ window_count: 1, unclosed_window_count: 0 }] };
    if (sql.includes('panel_table_list')) return { rows: [{ professor_id: 'P1', name_of_professor: 'Prof', school: 'School A' }] };
    if (sql.includes('FROM public.project_mentor_teams team')) return { rows: [{
      team_id: '51', group_id: 'G-51', school: 'School A', academic_session: '2026', submission_count: 1, members: teamMembers,
    }] };
    if (sql.includes('INSERT INTO public.project_panel_batches')) return { rows: [{ id: 15 }] };
    if (sql.includes('INSERT INTO public.project_panels')) return { rows: [{ id: 150 }] };
    if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{
      id: 15, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: true,
    }] };
    if (sql.includes('SELECT id, panel_number, panel_name')) return { rows: [{ id: 150, panel_number: 1, panel_name: 'Panel 1' }] };
    if (sql.includes('FROM public.project_panel_members member'))
      return { rows: [{ panel_id: 150, professor_id: 'P1', member_order: 1, is_chair: true, name_of_professor: 'Prof' }] };
    if (sql.includes('FROM public.project_panel_students assignment'))
      return { rows: [{ panel_id: 150, entry_number: 'E1', student_order: 1, name: 'One' }] };
    if (sql.includes('FROM public.project_panel_team_assignments assignment'))
      return { rows: [{ panel_id: 150, team_id: '51', group_id: 'G-51', entry_number: 'E1', student_name: 'One', member_order: 1 }] };
    return { rows: [], rowCount: 1 };
  });
  const response = await invoke(register(strictPool(client)).get('POST /panel-management/:kind/:year/generate'), {
    params: { kind: 'project', year: '2026' }, query: {}, user: projectCoordinator,
    body: { facultyIds: ['P1'], facultyPerPanel: 1 },
  });
  assert.deepEqual(client.violations, []);
  assert.equal(response.statusCode, 201);
  assert.equal(response.body.data.panels[0].teams.length, 1);
});

test('Strict client: internship move reads panels and students sequentially and saves', async () => {
  const client = strictClient(async sql => {
    if (sql.includes('FOR UPDATE') && sql.includes('internship_panel_batches')) return { rows: [{ id: 7, status: 'DRAFT' }] };
    if (sql.includes('SELECT id, panel_number FROM public.internship_panels'))
      return { rows: [{ id: 70, panel_number: 1 }, { id: 71, panel_number: 2 }] };
    if (sql.includes('SELECT panel_id, entry_number, student_order'))
      return { rows: [{ panel_id: 70, entry_number: '26A', student_order: 1 }] };
    if (sql.includes('SELECT batch.id, batch.session_year')) return { rows: [{ id: 7, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2 }] };
    if (sql.includes('SELECT id, panel_number, panel_name')) return { rows: [{ id: 70, panel_number: 1, panel_name: 'Panel 1' }] };
    return { rows: [], rowCount: 1 };
  });
  const response = await invoke(register(strictPool(client)).get('PUT /panel-management/:kind/:year/assignments'), {
    params: { kind: 'internship', year: '2026' }, query: {}, user: internshipCoordinator,
    body: { moves: [{ entryNumber: '26A', toPanelNumber: 2 }] },
  });
  assert.deepEqual(client.violations, []);
  assert.equal(response.statusCode, 200);
});

test('Strict client: project move reads team assignments and members sequentially', async () => {
  const client = strictClient(async sql => {
    if (sql.includes('FOR UPDATE') && sql.includes('project_panel_batches'))
      return { rows: [{ id: 15, status: 'DRAFT', project_team_allocation_enabled: true }] };
    if (sql.includes('SELECT id, panel_number FROM public.project_panels'))
      return { rows: [{ id: 150, panel_number: 1 }, { id: 151, panel_number: 2 }] };
    return { rows: [], rowCount: 1 };
  });
  const response = await invoke(register(strictPool(client)).get('PUT /panel-management/:kind/:year/assignments'), {
    params: { kind: 'project', year: '2026' }, query: {}, user: projectCoordinator,
    body: { moves: [{ teamId: '51', toPanelNumber: 2 }] },
  });
  assert.deepEqual(client.violations, []);
  assert.equal(response.statusCode, 400);
});

// ── student-coordinator-workflow-stabilization-v1, task 4.6 (issue 6), MOCKED ──

function schemaMissing(code = '42703') {
  return Object.assign(new Error('column batch.project_team_allocation_enabled does not exist'), { code });
}

async function quietly(fn) {
  const original = console.error;
  console.error = () => {};
  try { return await fn(); } finally { console.error = original; }
}

test('MOCKED issue 6: GET project batch maps a missing schema to 503 SCHEMA_MIGRATION_PENDING', async () => {
  const pool = {
    async query(sql) {
      if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
      if (sql.includes('SELECT batch.id')) throw schemaMissing('42703');
      return { rows: [] };
    },
  };
  const response = await quietly(() => invoke(register(pool).get('GET /panel-management/:kind'), {
    params: { kind: 'project' }, query: { year: '2026' }, user: projectCoordinator,
  }));
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
});

test('MOCKED issue 6: GET internship batch still returns 500 for a database failure', async () => {
  const pool = {
    async query(sql) {
      if (sql.includes('professor_role_assignments')) return { rows: [{ ok: true }] };
      if (sql.includes('SELECT batch.id')) throw schemaMissing('42703');
      return { rows: [] };
    },
  };
  const response = await quietly(() => invoke(register(pool).get('GET /panel-management/:kind'), {
    params: { kind: 'internship' }, query: { year: '2026' }, user: internshipCoordinator,
  }));
  assert.equal(response.statusCode, 500);
});

function draftBatchClient({ status = 'DRAFT', sizes = [2, 2], failOnLoad = null } = {}) {
  const statements = [];
  let faculty = 0;
  const members = sizes.flatMap((size, index) => Array.from({ length: size }, (_, member) => ({
    panel_id: 100 + index, professor_id: `F${faculty++}`, member_order: member + 1,
    is_chair: member === 0, name_of_professor: 'Synthetic',
  })));
  const allIds = members.map(member => ({ professor_id: member.professor_id, name_of_professor: 'Synthetic', school: 'School A', status: null }));
  const client = {
    statements,
    async query(sql, values = []) {
      statements.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FOR UPDATE') && sql.includes("status = 'DRAFT'"))
        return { rows: status === 'DRAFT' ? [{ id: 9 }] : [] };
      if (sql.includes("status = 'FINALIZED'")) return { rows: status === 'FINALIZED' ? [{ id: 9 }] : [] };
      if (sql.includes('SELECT batch.id, batch.session_year')) {
        if (failOnLoad) throw failOnLoad;
        return { rows: [{ id: 9, session_year: '2026', status, faculty_per_panel: 2, max_faculty_per_panel: 3, project_team_allocation_enabled: true }] };
      }
      if (sql.includes('SELECT id, panel_number, panel_name'))
        return { rows: sizes.map((_, index) => ({ id: 100 + index, panel_number: index + 1, panel_name: `Panel ${index + 1}` })) };
      if (sql.includes('member.panel_id, member.professor_id')) return { rows: members };
      if (sql.includes('panel_table_list') || sql.includes('FROM public.professor_login')) return { rows: allIds };
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  return client;
}

function poolFor(client) {
  return {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
}

function putMinimum(client, body, kind = 'internship') {
  return quietly(() => invoke(register(poolFor(client)).get('PUT /panel-management/:kind/:year'), {
    params: { kind, year: '2026' }, query: {}, body,
    user: kind === 'project' ? projectCoordinator : internshipCoordinator,
  }));
}

test('MOCKED issue 6: PUT facultyPerPanel persists minimum and minimum + 1 and writes an audit row', async () => {
  const client = draftBatchClient({ sizes: [2, 2] });
  const response = await putMinimum(client, { facultyPerPanel: 1 });
  assert.equal(response.statusCode, 200, JSON.stringify(response.body));
  const update = client.statements.find(item => item.sql.includes('SET faculty_per_panel'));
  assert.ok(update, 'batch UPDATE of faculty_per_panel');
  assert.deepEqual(update.values, ['9', 1, 2]);
  const audit = client.statements.find(item => item.sql.includes('INSERT INTO public.panel_audit_logs'));
  assert.ok(audit, 'audit row');
  assert.equal(audit.values[4], 'UPDATE');
  assert.deepEqual(JSON.parse(audit.values[5]).facultyPerPanel, { from: 2, to: 1 });
  assert.ok(client.statements.some(item => item.sql === 'COMMIT'));
});

test('MOCKED issue 6: PUT rejects invalid facultyPerPanel with 400 before touching the database', async () => {
  for (const value of [0, -1, 1.5, '2', null]) {
    const client = draftBatchClient();
    const response = await putMinimum(client, { facultyPerPanel: value });
    assert.equal(response.statusCode, 400, String(value));
    assert.equal(client.statements.length, 0);
  }
});

test('MOCKED issue 6: PUT rejects a minimum that leaves a panel outside the new range with 400 and no write', async () => {
  const client = draftBatchClient({ sizes: [2, 3] });
  const response = await putMinimum(client, { facultyPerPanel: 3 });
  assert.equal(response.statusCode, 400);
  assert.match(response.body.error, /Panel 1 must have at least 3/);
  assert.equal(client.statements.some(item => item.sql.includes('SET faculty_per_panel')), false);
  assert.ok(client.statements.some(item => item.sql === 'ROLLBACK'));
});

test('MOCKED issue 6: PUT facultyPerPanel on a FINALIZED batch returns 409 and writes nothing', async () => {
  const client = draftBatchClient({ status: 'FINALIZED' });
  const response = await putMinimum(client, { facultyPerPanel: 1 });
  assert.equal(response.statusCode, 409);
  assert.equal(client.statements.some(item => item.sql.includes('SET faculty_per_panel')), false);
});

test('MOCKED issue 6: PUT without facultyPerPanel on a FINALIZED batch keeps the existing 404', async () => {
  const client = draftBatchClient({ status: 'FINALIZED' });
  const response = await putMinimum(client, { panels: [] });
  assert.equal(response.statusCode, 404);
});

test('MOCKED issue 6: PUT project batch maps a missing schema to 503', async () => {
  const client = draftBatchClient({ failOnLoad: schemaMissing('42703') });
  const response = await putMinimum(client, { facultyPerPanel: 1 }, 'project');
  assert.equal(response.statusCode, 503);
  assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
});

test('Done (finalize) names the finalizing coordinator as an explicit, de-duplicated recipient', async () => {
  let recipientQuery;
  let studentPreCheckSql;
  const client = {
    async query(sql, values = []) {
      if (sql.includes('SELECT id, status FROM public.project_panel_batches')) return { rows: [{ id: 3, status: 'DRAFT' }] };
      if (sql.includes('SELECT batch.id, batch.session_year'))
        return { rows: [{ id: 3, session_year: '2026', status: 'DRAFT', faculty_per_panel: 1, max_faculty_per_panel: 2, project_team_allocation_enabled: false }] };
      if (sql.includes('SELECT id, panel_number, panel_name') && sql.includes('public.project_panels'))
        return { rows: [{ id: 30, panel_number: 1, panel_name: 'Panel 1' }] };
      if (sql.includes('FROM public.project_panel_members member'))
        return { rows: [{ panel_id: 30, professor_id: 'P9', member_order: 1, is_chair: true, name_of_professor: 'Panel Professor' }] };
      if (sql.includes('FROM public.project_panel_students assignment')) return { rows: [] };
      if (sql.includes('INSERT INTO public.panel_allocation_files')) return { rows: [{ id: 80 }] };
      if (sql.includes('SELECT professor_id::varchar AS recipient_id')) {
        recipientQuery = { sql, values };
        return { rows: [{ recipient_id: 'P001' }, { recipient_id: 'P9' }] };
      }
      // Student recipients come from the pre-check: snapshot students, then student_login rows.
      if (sql.includes('SELECT entry_number FROM public.project_panel_students WHERE batch_id'))
        return { rows: [{ entry_number: 'E1' }] };
      if (sql.includes('FROM public.student_login')) {
        studentPreCheckSql = sql;
        return { rows: [{ entry_number: 'E1' }] };
      }
      return { rows: [], rowCount: 1 };
    },
    release() {},
  };
  const pool = {
    async query(sql) { return sql.includes('professor_role_assignments') ? { rows: [{ ok: true }] } : { rows: [] }; },
    async connect() { return client; },
  };
  const response = await invoke(register(pool).get('POST /panel-management/:kind/:year/finalize'), {
    params: { kind: 'project', year: '2026' }, query: {}, body: {}, user: projectCoordinator,
  });
  assert.equal(response.statusCode, 200);
  assert.match(studentPreCheckSql, /upper\(btrim\(/);
  assert.match(recipientQuery.sql, /UNION\s+SELECT \$4::varchar/);
  assert.equal(recipientQuery.values[3], 'P001');
  assert.equal(response.body.studentNotificationCount, 1);
  assert.equal(response.body.facultyNotificationCount, 2);
});

test('a plain faculty recipient opens a panel file only through a PANEL_FINALIZED notification addressed to them', async () => {
  const faculty = { role: 'professor', professorId: 'P77', school: 'School A', roles: [], permissions: [] };
  for (const notified of [true, false]) {
    const calls = [];
    const pool = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql.includes('SELECT file.id'))
          return { rows: [{ id: 6, panel_kind: 'INTERNSHIP', batch_id: 3, school: 'School A', session_year: '2026' }] };
        if (sql.includes('FROM public.notifications notification'))
          return { rows: notified ? [{ ok: 1 }] : [] };
        if (sql.includes('SELECT file.file_name'))
          return { rows: [{ file_name: 'p.csv', content_type: 'text/csv', file_data: Buffer.from('x') }] };
        throw new Error('Unexpected query');
      },
    };
    const response = await invoke(register(pool).get('GET /panel-files/:id'), {
      params: { id: '6' }, query: {}, user: faculty,
    });
    assert.equal(response.statusCode, notified ? 200 : 404);
    assert.deepEqual(calls[1].values, [6, 3, 'P77', 'School A']);
    assert.equal(calls.some(call => call.sql.includes('SELECT file.file_name')), notified);
  }
});
