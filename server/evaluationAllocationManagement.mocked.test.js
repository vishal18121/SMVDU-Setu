/**
 * MOCKED suite: evaluation-allocation-management-v1, task 7.
 * No database. Fake pools/clients script the SQL the real route handlers issue.
 * Seeded random generators replace fast-check (not a dependency).
 *
 * Run: node --test server/evaluationAllocationManagement.mocked.test.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { registerBestProjectRoutes } from './bestProjects.js';
import {
  parseInternshipMoves, parseProjectMoves, planInternshipMoves, planProjectMoves,
  registerPanelManagementRoutes,
} from './panelManagement.js';
import { simulateMentorAllocation } from './projectMentorAllocation.js';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── harness ──────────────────────────────────────────────────────────────────

async function withApp(pool, register, work) {
  const app = express();
  app.use(express.json());
  const requireAuth = (req, res, next) => {
    const raw = req.headers['x-test-user'];
    if (!raw) return res.status(401).json({ error: 'Authentication required.' });
    req.user = JSON.parse(raw);
    return next();
  };
  const requireStudent = (req, res, next) => (req.user?.role === 'student' ? next() : res.status(403).json({ error: 'Students only.' }));
  register(app, { pool, requireAuth, requireStudent });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, user, body) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(user ? { 'x-test-user': JSON.stringify(user) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  try {
    await work(call);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const norm = sql => String(sql).replace(/\s+/g, ' ').trim();

/** Pool whose auth query succeeds and whose client runs `handler(sql, params)`. */
function scriptedPool(handler, { authRows = [{ ok: 1 }] } = {}) {
  const log = { statements: [], params: [], authParams: [], connects: 0, released: [] };
  const client = {
    query: async (sql, params) => {
      const text = norm(sql);
      log.statements.push(text);
      log.params.push(params);
      const result = await handler(text, params);
      return result ?? { rows: [] };
    },
    release(arg) { log.released.push(arg); },
  };
  const pool = {
    query: async (sql, params) => {
      if (/professor_role_assignments/.test(sql)) { log.authParams.push(params); return { rows: authRows }; }
      throw new Error('unexpected pool query');
    },
    connect: async () => { log.connects += 1; return client; },
  };
  return { pool, log };
}

const coordinator = (kind, overrides = {}) => (kind === 'project'
  ? { role: 'professor', professorId: 'P1', school: 'S', roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_TEAMS'], ...overrides }
  : { role: 'professor', professorId: 'P1', school: 'S', roles: ['INTERNSHIP_COORDINATOR'], permissions: ['MANAGE_INTERNSHIP_PANELS'], ...overrides });

const writes = log => log.statements.filter(s => /^(UPDATE|INSERT|DELETE)/.test(s));
const hasTx = (log, word) => log.statements.includes(word);

// ── A. Internship move route ─────────────────────────────────────────────────

function internshipHandler({ status = 'DRAFT', failOn, commitFails = false, rollbackFails = false } = {}) {
  return (sql, params) => {
    if (failOn && failOn.test(sql)) { const error = new Error('secret db detail'); error.code = failOn.code; throw error; }
    if (sql === 'COMMIT' && commitFails) throw new Error('connection lost');
    if (sql === 'ROLLBACK' && rollbackFails) throw new Error('rollback lost');
    if (/^SELECT id, status FROM public.internship_panel_batches/.test(sql)) return { rows: [{ id: '5', status }] };
    if (/^SELECT id, panel_number FROM public.internship_panels/.test(sql))
      return { rows: [{ id: '10', panel_number: 1 }, { id: '11', panel_number: 2 }] };
    if (/^SELECT panel_id, entry_number, student_order FROM public.internship_panel_students/.test(sql))
      return { rows: [
        { panel_id: '10', entry_number: '26A001', student_order: 1 },
        { panel_id: '10', entry_number: '26A002', student_order: 2 },
        { panel_id: '10', entry_number: '26A003', student_order: 3 },
        { panel_id: '11', entry_number: '26A004', student_order: 1 },
      ] };
    if (/FROM public.internship_panel_batches batch LEFT JOIN/.test(sql))
      return { rows: [{ id: '5', session_year: '2026', status: 'DRAFT', faculty_per_panel: 2, max_faculty_per_panel: 3 }] };
    return { rows: [] };
  };
}

const MOVE_ROUTE = '/panel-management/internship/2026/assignments';
const oneMove = { moves: [{ entryNumber: '26A002', toPanelNumber: 2 }] };

test('MOCKED A: move route denies HOD, wrong role, missing permission and students before any database access', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); });
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const denied = [
      coordinator('internship', { roles: ['HOD', 'INTERNSHIP_COORDINATOR'] }),
      coordinator('internship', { roles: ['HOD'] }),
      coordinator('internship', { roles: ['PROJECT_COORDINATOR'] }),
      coordinator('internship', { permissions: [] }),
      coordinator('internship', { permissions: ['MANAGE_PROJECT_TEAMS'] }),
      { role: 'student', entryNumber: '26A001', school: 'S' },
    ];
    for (const user of denied) assert.equal((await call('PUT', MOVE_ROUTE, user, oneMove)).status, 403, JSON.stringify(user));
    assert.equal((await call('PUT', MOVE_ROUTE, null, oneMove)).status, 401);
    assert.equal((await call('PUT', '/panel-management/internship/26/assignments', coordinator('internship'), oneMove)).status, 400);
    assert.equal((await call('PUT', '/panel-management/other/2026/assignments', coordinator('internship'), oneMove)).status, 404);
    assert.equal((await call('PUT', '/panel-management/project/2026/assignments', coordinator('internship'),
      { moves: [{ teamId: '1', toPanelNumber: 1 }] })).status, 403, 'Internship coordinator cannot use the project kind');
  });
  assert.deepEqual(log.authParams, []);
  assert.equal(log.connects, 0);
});

test('MOCKED A: a coordinator with no assignment for this school and year gets 403 and no transaction', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); }, { authRows: [] });
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', MOVE_ROUTE, coordinator('internship', { school: 'Other School' }), oneMove);
    assert.equal(response.status, 403);
  });
  assert.deepEqual(log.authParams, [['P1', 'Other School', 'INTERNSHIP_COORDINATOR', '2026']]);
  assert.equal(log.connects, 0);
});

test('MOCKED A: payload validation returns 400 before a connection is taken', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); });
  const bad = [
    undefined, {}, { moves: [] }, { moves: 'x' }, { moves: [null] }, { moves: [[]] },
    { moves: [{ entryNumber: '', toPanelNumber: 1 }] },
    { moves: [{ entryNumber: '../etc', toPanelNumber: 1 }] },
    { moves: [{ entryNumber: 'A B', toPanelNumber: 1 }] },
    { moves: [{ entryNumber: 'A'.repeat(51), toPanelNumber: 1 }] },
    { moves: [{ entryNumber: 12345, toPanelNumber: 1 }] },
    { moves: [{ entryNumber: '26A001', toPanelNumber: 0 }] },
    { moves: [{ entryNumber: '26A001', toPanelNumber: 1.5 }] },
    { moves: [{ entryNumber: '26A001', toPanelNumber: '1' }] },
    { moves: [{ entryNumber: '26A001', toPanelNumber: 1 }, { entryNumber: '26A001', toPanelNumber: 2 }] },
    { moves: Array.from({ length: 501 }, (_, i) => ({ entryNumber: `E${i}`, toPanelNumber: 1 })) },
  ];
  await withApp(pool, registerPanelManagementRoutes, async call => {
    for (const body of bad) {
      const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), body);
      assert.equal(response.status, 400, JSON.stringify(body)?.slice(0, 80));
    }
  });
  assert.equal(log.connects, 0);
});

test('MOCKED A: an unknown panel or unassigned student is 400, rolled back, with no write', async () => {
  for (const moves of [[{ entryNumber: '26A001', toPanelNumber: 9 }], [{ entryNumber: '26Z999', toPanelNumber: 1 }]]) {
    const { pool, log } = scriptedPool(internshipHandler());
    await withApp(pool, registerPanelManagementRoutes, async call => {
      const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), { moves });
      assert.equal(response.status, 400);
    });
    assert.deepEqual(writes(log), []);
    assert.ok(hasTx(log, 'ROLLBACK'));
    assert.ok(!hasTx(log, 'COMMIT'));
    assert.deepEqual(log.released, [undefined]);
  }
});

test('MOCKED A: a FINALIZED batch gets 409 and no writes; a missing batch gets 404', async () => {
  const finalized = scriptedPool(internshipHandler({ status: 'FINALIZED' }));
  await withApp(finalized.pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove);
    assert.equal(response.status, 409);
    assert.match(response.body.error, /Finalized/);
  });
  assert.deepEqual(writes(finalized.log), []);
  assert.ok(hasTx(finalized.log, 'ROLLBACK') && !hasTx(finalized.log, 'COMMIT'));

  const none = scriptedPool(() => ({ rows: [] }));
  await withApp(none.pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove)).status, 404);
  });
  assert.deepEqual(writes(none.log), []);
});

test('MOCKED A: a valid move runs in one transaction under the panel lock, renumbers orders, audits MOVE and commits', async () => {
  const { pool, log } = scriptedPool(internshipHandler());
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove);
    assert.equal(response.status, 200);
    assert.ok(response.body.data);
  });
  assert.equal(log.statements[0], 'BEGIN');
  assert.match(log.statements[1], /pg_advisory_xact_lock/);
  assert.ok(!log.statements.some(s => /ISOLATION LEVEL/.test(s)), 'internship does not need REPEATABLE READ');
  const update = log.statements.findIndex(s => /SET panel_id = placement.panel_id/.test(s));
  assert.ok(update > 0);
  const params = log.params[update];
  // panel 10 keeps 26A001, 26A003 as orders 1, 2; panel 11 has 26A004 then 26A002.
  const placed = Object.fromEntries(params[1].map((entry, i) => [entry, [params[2][i], params[3][i]]]));
  assert.deepEqual(placed, { '26A001': ['10', 1], '26A003': ['10', 2], '26A004': ['11', 1], '26A002': ['11', 2] });
  const audit = log.statements.findIndex(s => /INSERT INTO public.panel_audit_logs/.test(s));
  assert.ok(audit > update);
  assert.equal(log.params[audit][4], 'MOVE');
  assert.equal(log.statements.at(-1), 'COMMIT');
  assert.deepEqual(log.released, [undefined]);
});

test('MOCKED A: moving a student to the panel they already occupy writes no rows but still commits', async () => {
  const { pool, log } = scriptedPool(internshipHandler());
  await withApp(pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', MOVE_ROUTE, coordinator('internship'), { moves: [{ entryNumber: '26A001', toPanelNumber: 1 }] })).status, 200);
  });
  assert.ok(!log.statements.some(s => /^UPDATE public.internship_panel/.test(s)));
});

test('MOCKED A: a failing statement rolls back, returns 500 without database detail, and keeps the client', async () => {
  const { pool, log } = scriptedPool(internshipHandler({ failOn: Object.assign(/SET panel_id = placement.panel_id/, { code: '23505' }) }));
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove);
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
  });
  assert.ok(hasTx(log, 'ROLLBACK'));
  assert.ok(!hasTx(log, 'COMMIT'));
  assert.deepEqual(log.released, [undefined]);
});

test('MOCKED A: SQLSTATE 42P01 or 42703 on an internship move is 503 SCHEMA_MIGRATION_PENDING', async () => {
  for (const code of ['42P01', '42703']) {
    const { pool } = scriptedPool(internshipHandler({ failOn: Object.assign(/^SELECT panel_id, entry_number/, { code }) }));
    await withApp(pool, registerPanelManagementRoutes, async call => {
      const response = await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove);
      assert.equal(response.status, 503);
      assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
      assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
    });
  }
});

test('MOCKED A: an ambiguous COMMIT returns 500 and discards the client; a failed ROLLBACK also discards it', async () => {
  const commitFail = scriptedPool(internshipHandler({ commitFails: true }));
  await withApp(commitFail.pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove)).status, 500);
  });
  assert.equal(commitFail.log.released.length, 1);
  assert.ok(commitFail.log.released[0] instanceof Error, 'client released with an error so the pool discards it');
  assert.ok(!hasTx(commitFail.log, 'ROLLBACK'), 'no rollback is attempted after an unknown commit outcome');

  const rollbackFail = scriptedPool(internshipHandler({
    failOn: Object.assign(/SET panel_id = placement.panel_id/, { code: '23505' }), rollbackFails: true,
  }));
  await withApp(rollbackFail.pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', MOVE_ROUTE, coordinator('internship'), oneMove)).status, 500);
  });
  assert.ok(rollbackFail.log.released[0] instanceof Error);
});

// ── B. Project move route ────────────────────────────────────────────────────

const PROJECT_ROUTE = '/panel-management/project/2026/assignments';
const teamMove = { moves: [{ teamId: '2', toPanelNumber: 2 }] };

function projectHandler({ enabled = true, status = 'DRAFT', consistent = true, failOn, commitFails = false } = {}) {
  return (sql, params) => {
    if (failOn && failOn.test(sql)) { const error = new Error('secret db detail'); error.code = failOn.code; throw error; }
    if (sql === 'COMMIT' && commitFails) throw new Error('connection lost');
    if (/^SELECT id, status, project_team_allocation_enabled FROM public.project_panel_batches/.test(sql))
      return { rows: [{ id: '7', status, project_team_allocation_enabled: enabled }] };
    if (/^SELECT id, panel_number FROM public.project_panels/.test(sql))
      return { rows: [{ id: '10', panel_number: 1 }, { id: '11', panel_number: 2 }] };
    if (/^SELECT panel_id, team_id, team_order FROM public.project_panel_team_assignments/.test(sql))
      return { rows: [
        { panel_id: '10', team_id: '1', team_order: 1 },
        { panel_id: '10', team_id: '2', team_order: 2 },
        { panel_id: '11', team_id: '3', team_order: 1 },
      ] };
    if (/^SELECT panel_id, team_id, entry_number, student_name, member_order FROM public.project_panel_team_assignment_members/.test(sql))
      return { rows: [
        { panel_id: '10', team_id: '1', entry_number: 'E1', student_name: 'A', member_order: 1 },
        { panel_id: '10', team_id: '2', entry_number: 'E2', student_name: 'B', member_order: 1 },
        { panel_id: '10', team_id: '2', entry_number: 'E3', student_name: 'C', member_order: 2 },
        { panel_id: '11', team_id: '3', entry_number: 'E4', student_name: 'D', member_order: 1 },
      ] };
    if (/AS snapshot_valid/.test(sql)) return { rows: [{ snapshot_valid: consistent }] };
    if (/FROM public.project_panel_batches batch LEFT JOIN/.test(sql))
      return { rows: [{ id: '7', session_year: '2026', status: 'DRAFT', project_team_allocation_enabled: true, faculty_per_panel: 2, max_faculty_per_panel: 3 }] };
    void params;
    return { rows: [] };
  };
}

test('MOCKED B: HOD and non-project roles are denied on the project move route before any database access', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); });
  await withApp(pool, registerPanelManagementRoutes, async call => {
    for (const user of [
      coordinator('project', { roles: ['HOD', 'PROJECT_COORDINATOR'] }),
      coordinator('project', { roles: ['HOD'] }),
      coordinator('project', { roles: ['INTERNSHIP_COORDINATOR'] }),
      coordinator('project', { permissions: [] }),
    ]) assert.equal((await call('PUT', PROJECT_ROUTE, user, teamMove)).status, 403);
  });
  assert.equal(log.connects, 0);
  assert.deepEqual(log.authParams, []);
});

test('MOCKED B: teamId and toPanelNumber are validated with 400 before a connection', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); });
  const bad = [
    {}, { moves: [] }, { moves: [{ teamId: '0', toPanelNumber: 1 }] }, { moves: [{ teamId: '-1', toPanelNumber: 1 }] },
    { moves: [{ teamId: 'abc', toPanelNumber: 1 }] }, { moves: [{ teamId: 1.5, toPanelNumber: 1 }] },
    { moves: [{ teamId: '1234567890123456789', toPanelNumber: 1 }] }, { moves: [{ teamId: '1', toPanelNumber: 0 }] },
    { moves: [{ teamId: '1', toPanelNumber: 1 }, { teamId: 1, toPanelNumber: 2 }] },
  ];
  await withApp(pool, registerPanelManagementRoutes, async call => {
    for (const body of bad) assert.equal((await call('PUT', PROJECT_ROUTE, coordinator('project'), body)).status, 400, JSON.stringify(body));
  });
  assert.equal(log.connects, 0);
});

test('MOCKED B: a whole-team move updates team, member and student rows together under READ COMMITTED after the panel lock', async () => {
  const { pool, log } = scriptedPool(projectHandler());
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove);
    assert.equal(response.status, 200);
  });
  assert.equal(log.statements[0], 'BEGIN');
  assert.ok(!log.statements.some(s => /ISOLATION LEVEL/.test(s)), 'READ COMMITTED: no isolation override');
  assert.match(log.statements[1], /pg_advisory_xact_lock/);
  const find = re => log.statements.findIndex(s => re.test(s));
  const teamUpdate = find(/^UPDATE public.project_panel_team_assignments target/);
  const memberDelete = find(/^DELETE FROM public.project_panel_team_assignment_members/);
  const memberInsert = find(/^INSERT INTO public.project_panel_team_assignment_members/);
  const studentUpdate = find(/^UPDATE public.project_panel_students target/);
  const consistency = find(/AS snapshot_valid/);
  const audit = find(/INSERT INTO public.panel_audit_logs/);
  assert.ok(memberDelete > 0 && memberDelete < teamUpdate && teamUpdate < memberInsert && memberInsert < studentUpdate);
  assert.ok(studentUpdate < consistency && consistency < audit);
  assert.equal(log.params[audit][4], 'MOVE');
  assert.deepEqual(log.params[memberDelete][1], ['2']);
  // Both members of team 2 are re-inserted on panel 11; neither stays behind.
  const insertParams = log.params[memberInsert];
  assert.deepEqual(insertParams[1], ['11', '11']);
  assert.deepEqual(insertParams[2], ['2', '2']);
  assert.deepEqual(insertParams[3], ['E2', 'E3']);
  // Panel 11 student order: team 3 (E4), then moved team 2 (E2, E3).
  const sp = log.params[studentUpdate];
  const byEntry = Object.fromEntries(sp[1].map((e, i) => [e, [sp[2][i], sp[3][i]]]));
  assert.deepEqual(byEntry, { E1: ['10', 1], E4: ['11', 1], E2: ['11', 2], E3: ['11', 3] });
  assert.equal(log.statements.at(-1), 'COMMIT');
});

test('MOCKED B: a snapshot that is inconsistent before commit gets 409, rolls back and never commits', async () => {
  const { pool, log } = scriptedPool(projectHandler({ consistent: false }));
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove);
    assert.equal(response.status, 409);
  });
  assert.ok(hasTx(log, 'ROLLBACK'));
  assert.ok(!hasTx(log, 'COMMIT'));
  assert.ok(!log.statements.some(s => /panel_audit_logs/.test(s)));
});

test('MOCKED B: a legacy batch (team snapshots flag FALSE) gets 409 and no writes', async () => {
  const { pool, log } = scriptedPool(projectHandler({ enabled: false }));
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove);
    assert.equal(response.status, 409);
    assert.match(response.body.error, /without team snapshots/);
  });
  assert.deepEqual(writes(log), []);
  assert.ok(hasTx(log, 'ROLLBACK') && !hasTx(log, 'COMMIT'));
});

test('MOCKED B: a FINALIZED project batch gets 409 and no writes; unknown team or panel gets 400 and no writes', async () => {
  const finalized = scriptedPool(projectHandler({ status: 'FINALIZED' }));
  await withApp(finalized.pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove)).status, 409);
  });
  assert.deepEqual(writes(finalized.log), []);
  for (const moves of [[{ teamId: '99', toPanelNumber: 1 }], [{ teamId: '1', toPanelNumber: 9 }]]) {
    const { pool, log } = scriptedPool(projectHandler());
    await withApp(pool, registerPanelManagementRoutes, async call => {
      assert.equal((await call('PUT', PROJECT_ROUTE, coordinator('project'), { moves })).status, 400);
    });
    assert.deepEqual(writes(log), []);
    assert.ok(hasTx(log, 'ROLLBACK'));
  }
});

test('MOCKED B: 503 versus 500 mapping, naming 20261202_001 and hiding database detail', async () => {
  for (const code of ['42P01', '42703']) {
    const { pool, log } = scriptedPool(projectHandler({ failOn: Object.assign(/^SELECT panel_id, team_id, team_order/, { code }) }));
    await withApp(pool, registerPanelManagementRoutes, async call => {
      const response = await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove);
      assert.equal(response.status, 503);
      assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
      assert.match(response.body.error, /a pending database update must be applied by an administrator/);
      assert.doesNotMatch(response.body.error, /\.sql|\d{8}_\d{3}/);
      assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
    });
    assert.ok(hasTx(log, 'ROLLBACK'));
  }
  const other = scriptedPool(projectHandler({ failOn: Object.assign(/^UPDATE public.project_panel_students target/, { code: '23505' }) }));
  await withApp(other.pool, registerPanelManagementRoutes, async call => {
    const response = await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove);
    assert.equal(response.status, 500);
    assert.equal(response.body.code, undefined);
    assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
  });
  assert.ok(hasTx(other.log, 'ROLLBACK') && !hasTx(other.log, 'COMMIT'));
});

test('MOCKED B: an ambiguous COMMIT on a project move discards the client', async () => {
  const { pool, log } = scriptedPool(projectHandler({ commitFails: true }));
  await withApp(pool, registerPanelManagementRoutes, async call => {
    assert.equal((await call('PUT', PROJECT_ROUTE, coordinator('project'), teamMove)).status, 500);
  });
  assert.ok(log.released[0] instanceof Error);
  assert.ok(!hasTx(log, 'ROLLBACK'));
});

test('MOCKED B (seeded property): planProjectMoves never splits a team and conserves students', () => {
  const random = mulberry32(11);
  for (let run = 0; run < 300; run += 1) {
    const panelCount = 2 + Math.floor(random() * 4);
    const panels = Array.from({ length: panelCount }, (_, i) => ({ id: String(100 + i), panel_number: i + 1 }));
    const teamCount = 1 + Math.floor(random() * 15);
    const teamRows = [];
    const memberRows = [];
    const orderOf = new Map();
    let entry = 0;
    for (let t = 1; t <= teamCount; t += 1) {
      const panel = panels[Math.floor(random() * panelCount)];
      const order = (orderOf.get(panel.id) ?? 0) + 1;
      orderOf.set(panel.id, order);
      teamRows.push({ panel_id: panel.id, team_id: String(t), team_order: order });
      const size = 1 + Math.floor(random() * 3);
      for (let m = 1; m <= size; m += 1) memberRows.push({ panel_id: panel.id, team_id: String(t), entry_number: `E${entry++}`, student_name: 'n', member_order: m });
    }
    const ids = Array.from({ length: teamCount }, (_, i) => String(i + 1)).filter(() => random() < 0.5);
    const moves = ids.map(teamId => ({ teamId, toPanelNumber: 1 + Math.floor(random() * panelCount) }));
    const plan = planProjectMoves(panels, teamRows, memberRows, moves);
    assert.equal(plan.error, undefined);
    const panelByNumber = new Map(panels.map(p => [p.panel_number, p.id]));
    const finalPanel = new Map(teamRows.map(r => [r.team_id, r.panel_id]));
    for (const move of moves) finalPanel.set(move.teamId, panelByNumber.get(move.toPanelNumber));
    const placedPanelByEntry = new Map(plan.studentPlacements.map(s => [s.entryNumber, s.panelId]));
    // Every member of a team in an affected panel is placed, on its team's panel.
    for (const member of memberRows) {
      const expected = finalPanel.get(member.team_id);
      if (plan.affectedPanelIds.includes(expected)) assert.equal(placedPanelByEntry.get(member.entry_number), expected);
      else assert.ok(!placedPanelByEntry.has(member.entry_number));
    }
    // Orders are 1..n per affected panel with no gaps or duplicates.
    for (const panelId of plan.affectedPanelIds) {
      const orders = plan.studentPlacements.filter(s => s.panelId === panelId).map(s => s.studentOrder).sort((a, b) => a - b);
      assert.deepEqual(orders, orders.map((_, i) => i + 1));
      const teamOrders = plan.teamPlacements.filter(s => s.panelId === panelId).map(s => s.teamOrder).sort((a, b) => a - b);
      assert.deepEqual(teamOrders, teamOrders.map((_, i) => i + 1));
    }
    assert.equal(new Set(plan.studentPlacements.map(s => s.entryNumber)).size, plan.studentPlacements.length, 'no student twice');
  }
});

test('MOCKED A (seeded property): planInternshipMoves conserves students and renumbers affected panels from 1', () => {
  const random = mulberry32(12);
  for (let run = 0; run < 300; run += 1) {
    const panelCount = 2 + Math.floor(random() * 4);
    const panels = Array.from({ length: panelCount }, (_, i) => ({ id: String(100 + i), panel_number: i + 1 }));
    const orderOf = new Map();
    const students = Array.from({ length: 1 + Math.floor(random() * 30) }, (_, i) => {
      const panel = panels[Math.floor(random() * panelCount)];
      const order = (orderOf.get(panel.id) ?? 0) + 1;
      orderOf.set(panel.id, order);
      return { panel_id: panel.id, entry_number: `S${i}`, student_order: order };
    });
    const moves = students.filter(() => random() < 0.4)
      .map(s => ({ entryNumber: s.entry_number, toPanelNumber: 1 + Math.floor(random() * panelCount) }));
    const plan = planInternshipMoves(panels, students, moves);
    assert.equal(plan.error, undefined);
    for (const panelId of plan.affectedPanelIds) {
      const orders = plan.placements.filter(p => p.panelId === panelId).map(p => p.studentOrder).sort((a, b) => a - b);
      assert.deepEqual(orders, orders.map((_, i) => i + 1));
    }
    assert.equal(new Set(plan.placements.map(p => p.entryNumber)).size, plan.placements.length);
    const panelNumberById = new Map(panels.map(p => [p.id, p.panel_number]));
    for (const move of moves) {
      const placed = plan.placements.find(p => p.entryNumber === move.entryNumber);
      const original = students.find(s => s.entry_number === move.entryNumber);
      if (panelNumberById.get(original.panel_id) !== move.toPanelNumber) assert.equal(panelNumberById.get(placed.panelId), move.toPanelNumber);
    }
  }
});

test('MOCKED A/B: parsers accept well-formed moves and normalise numeric team ids', () => {
  assert.deepEqual(parseInternshipMoves(oneMove), { moves: [{ entryNumber: '26A002', toPanelNumber: 2 }] });
  assert.deepEqual(parseProjectMoves({ moves: [{ teamId: 7, toPanelNumber: 1 }] }), { moves: [{ teamId: '7', toPanelNumber: 1 }] });
});

// ── C. Best Project ──────────────────────────────────────────────────────────

const BEST_ROUTE = '/project-mentor/2026/best-projects';

function bestHandler({ previous = ['2'], revision = '4', failOn, commitFails = false } = {}) {
  return (sql, params) => {
    if (failOn && failOn.test(sql)) { const error = new Error('secret db detail'); error.code = failOn.code; throw error; }
    if (sql === 'COMMIT' && commitFails) throw new Error('connection lost');
    if (/FROM public.project_submission_form1 submission/.test(sql)) return { rows: params[0].map(team_id => ({ team_id })) };
    if (/SELECT revision FROM public.project_best_project_sets/.test(sql)) return { rows: [{ revision }] };
    if (/SELECT team_id::text AS team_id FROM public.project_best_project_selections/.test(sql)) return { rows: previous.map(team_id => ({ team_id })) };
    if (/INSERT INTO public.project_best_project_sets/.test(sql)) return { rows: [{ revision: String(Number(revision) + 1) }] };
    if (/INSERT INTO public.notifications/.test(sql)) return { rows: [{ notification_id: 1 }, { notification_id: 2 }] };
    return { rows: [] };
  };
}
const bestWrites = log => log.statements.filter(s => /^(DELETE|INSERT)/.test(s));

test('MOCKED C: expectedRevision shapes are validated (400) before any connection', async () => {
  const { pool, log } = scriptedPool(() => { throw new Error('must not run'); });
  const bad = ['', 'abc', '-1', '1.5', '1e3', ' 1', '1234567890123456789', -1, 1.5, 2 ** 53, null, true, {}, []];
  await withApp(pool, registerBestProjectRoutes, async call => {
    for (const expectedRevision of bad)
      assert.equal((await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2'], expectedRevision })).status, 400, JSON.stringify(expectedRevision));
  });
  assert.equal(log.connects, 0);
});

test('MOCKED C: a matching expectedRevision (string or number) proceeds; a changed set bumps the revision', async () => {
  for (const expectedRevision of ['4', 4]) {
    const { pool, log } = scriptedPool(bestHandler());
    await withApp(pool, registerBestProjectRoutes, async call => {
      const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2', '7'], expectedRevision });
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, { success: true, selectedTeamIds: ['2', '7'], revision: '5', notifiedCount: 2 });
    });
    assert.equal(log.statements.at(-1), 'COMMIT');
  }
});

test('MOCKED C: a mismatched expectedRevision gets 409 with the current revision, ROLLBACK and no writes', async () => {
  for (const expectedRevision of ['3', 0, '05']) {
    const { pool, log } = scriptedPool(bestHandler());
    await withApp(pool, registerBestProjectRoutes, async call => {
      const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2', '7'], expectedRevision });
      assert.equal(response.status, 409, String(expectedRevision));
      assert.equal(response.body.revision, '4');
      assert.equal(typeof response.body.error, 'string');
    });
    assert.deepEqual(bestWrites(log), []);
    assert.ok(hasTx(log, 'ROLLBACK'));
    assert.ok(!hasTx(log, 'COMMIT'));
    assert.deepEqual(log.released, [undefined]);
  }
});

test('MOCKED C: an absent expectedRevision keeps the previous behavior', async () => {
  const { pool, log } = scriptedPool(bestHandler());
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2', '7'] });
    assert.equal(response.status, 200);
    assert.equal(response.body.revision, '5');
  });
  assert.equal(log.statements.at(-1), 'COMMIT');
});

test('MOCKED C: an unchanged set sends no notification and writes nothing, even with a matching expectedRevision', async () => {
  const { pool, log } = scriptedPool(bestHandler({ previous: ['2', '7'] }));
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['7', '2'], expectedRevision: '4' });
    assert.deepEqual(response.body, { success: true, selectedTeamIds: ['2', '7'], revision: '4', notifiedCount: 0 });
  });
  assert.deepEqual(bestWrites(log), []);
  assert.equal(log.statements.at(-1), 'COMMIT');
});

test('MOCKED C: 503 names 20261202_002 for GET and PUT, hides detail, and 500 stays generic', async () => {
  for (const code of ['42P01', '42703']) {
    const getPool = {
      query: async sql => {
        if (/professor_role_assignments/.test(sql)) return { rows: [{ ok: 1 }] };
        throw Object.assign(new Error('secret db detail'), { code });
      },
    };
    await withApp(getPool, registerBestProjectRoutes, async call => {
      const response = await call('GET', BEST_ROUTE, coordinator('project'));
      assert.equal(response.status, 503);
      assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
      assert.match(response.body.error, /administrator must apply a pending database update/);
      assert.doesNotMatch(response.body.error, /\.sql|20261202/);
      assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
    });
    const { pool, log } = scriptedPool(bestHandler({ failOn: Object.assign(/SELECT revision FROM public.project_best_project_sets/, { code }) }));
    await withApp(pool, registerBestProjectRoutes, async call => {
      const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2'], expectedRevision: '4' });
      assert.equal(response.status, 503);
      assert.match(response.body.error, /administrator must apply a pending database update/);
    });
    assert.ok(hasTx(log, 'ROLLBACK'));
  }
  const { pool } = scriptedPool(bestHandler({ failOn: Object.assign(/SELECT revision FROM public.project_best_project_sets/, { code: '23505' }) }));
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2'] });
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /secret db detail/);
  });
});

test('MOCKED C: an ambiguous COMMIT discards the client and does not roll back', async () => {
  const { pool, log } = scriptedPool(bestHandler({ commitFails: true }));
  await withApp(pool, registerBestProjectRoutes, async call => {
    assert.equal((await call('PUT', BEST_ROUTE, coordinator('project'), { teamIds: ['2', '7'] })).status, 500);
  });
  assert.ok(log.released[0] instanceof Error);
  assert.ok(!hasTx(log, 'ROLLBACK'));
});

// ── D. Mentor allocation (pure) ──────────────────────────────────────────────

const faculty = (id, domains, extra = {}) => ({
  professor_id: id, professor_name: `Prof ${id}`, domains, is_available: true, max_teams: 4, current_load: 0, ...extra,
});
const submission = (id, sequence, domain, prefs) => ({
  submission_id: id, team_id: id, submission_sequence: sequence, submitted_at: '2026-01-01T00:00:00Z',
  domain, faculty_preferences: prefs,
});

test('MOCKED D: first come first served by submission_sequence', () => {
  const result = simulateMentorAllocation(
    [submission(3, 30, 'AI', [{ professorId: 'P1', rank: 1 }]),
      submission(1, 10, 'AI', [{ professorId: 'P1', rank: 1 }]),
      submission(2, 20, 'AI', [{ professorId: 'P1', rank: 1 }])],
    [faculty('P1', 'AI', { max_teams: 2 })]);
  assert.deepEqual(result.map(r => [r.team_id, r.status]), [[1, 'ALLOCATED'], [2, 'ALLOCATED'], [3, 'WAITLISTED']]);
});

test('MOCKED D: four-team cap including existing load', () => {
  const submissions = Array.from({ length: 6 }, (_, i) => submission(i + 1, i + 1, 'AI', [{ professorId: 'P1', rank: 1 }]));
  assert.equal(simulateMentorAllocation(submissions, [faculty('P1', 'AI', { max_teams: 10 })]).filter(r => r.status === 'ALLOCATED').length, 4);
  assert.equal(simulateMentorAllocation(submissions, [faculty('P1', 'AI', { current_load: 3 })]).filter(r => r.status === 'ALLOCATED').length, 1);
  assert.equal(simulateMentorAllocation(submissions, [faculty('P1', 'AI', { current_load: 4 })]).filter(r => r.status === 'ALLOCATED').length, 0);
});

test('MOCKED D: domain is ignored when matching a team to its ranked faculty', () => {
  const result = simulateMentorAllocation([
    submission(1, 1, 'Web', [{ professorId: 'P1', rank: 1 }]),
    submission(2, 2, 'ml', [{ professorId: 'P1', rank: 1 }]),
  ], [faculty('P1', 'AI, ML')]);
  assert.deepEqual(result.map(r => r.status), ['ALLOCATED', 'ALLOCATED']);
});

test('MOCKED D: preference-only assignment; falls to the next ranked preference; unavailable faculty skipped; no preference is waitlisted', () => {
  const result = simulateMentorAllocation([
    submission(1, 1, 'AI', []),
    submission(2, 2, 'AI', [{ professorId: 'P3', rank: 1 }]),
    submission(3, 3, 'AI', [{ professorId: 'P2', rank: 1 }, { professorId: 'P1', rank: 2 }]),
  ], [faculty('P1', 'AI'), faculty('P2', 'AI', { is_available: false }), faculty('P4', 'AI')]);
  assert.deepEqual(result.map(r => r.status), ['WAITLISTED', 'WAITLISTED', 'ALLOCATED']);
  assert.equal(result[2].assignedProfessorId, 'P1');
  assert.equal(result[2].preferenceRank, 2);
  assert.equal(result[0].assignedProfessorId, null);
});

test('MOCKED D (seeded property): assigned plus waitlisted equals the input; one mentor per team; caps hold; domain is ignored', () => {
  const random = mulberry32(21);
  const domains = ['AI', 'ML', 'Web', 'IoT'];
  for (let run = 0; run < 300; run += 1) {
    const staff = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => faculty(`P${i}`,
      domains.filter(() => random() < 0.5).join(','), { max_teams: 1 + Math.floor(random() * 6), current_load: Math.floor(random() * 3) }));
    const submissions = Array.from({ length: Math.floor(random() * 30) }, (_, i) => submission(i + 1, i * 1000 + Math.floor(random() * 1000),
      domains[Math.floor(random() * domains.length)],
      staff.filter(() => random() < 0.6).slice(0, 3).map((person, rank) => ({ professorId: person.professor_id, rank: rank + 1 }))));
    const result = simulateMentorAllocation(submissions, staff);
    const assigned = result.filter(r => r.status === 'ALLOCATED');
    const waitlisted = result.filter(r => r.status === 'WAITLISTED');
    assert.equal(assigned.length + waitlisted.length, submissions.length);
    assert.deepEqual(result.map(r => r.team_id).sort((a, b) => a - b), submissions.map(s => s.team_id).sort((a, b) => a - b));
    const use = new Map();
    for (const item of assigned) {
      const person = staff.find(s => s.professor_id === item.assignedProfessorId);
      assert.ok(item.faculty_preferences.some(p => p.professorId === person.professor_id));
      use.set(person.professor_id, (use.get(person.professor_id) ?? 0) + 1);
    }
    for (const person of staff) assert.ok((use.get(person.professor_id) ?? 0) + person.current_load <= Math.max(Math.min(4, person.max_teams), person.current_load));
    for (const item of waitlisted) assert.equal(item.assignedProfessorId, null);
  }
});
