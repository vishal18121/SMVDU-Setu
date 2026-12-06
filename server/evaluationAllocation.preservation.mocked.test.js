/**
 * MOCKED preservation suite: evaluation-allocation-management-v1, task 4.
 * No database. Uses fake pools and a small Express app around the real route
 * registrars. Every test must PASS on unfixed code.
 *
 * Not asserted: the move route, `expectedRevision`, and the file name inside
 * the 503 messages (the planned fix changes them).
 *
 * Run: node --test server/evaluationAllocation.preservation.mocked.test.js
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { registerBestProjectRoutes } from './bestProjects.js';
import {
  createPanelCsv, generateAssignments, isValidFacultyCount, normalizeProjectTeams, PanelDistributionError,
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

// ── pure: panel generation ───────────────────────────────────────────────────

test('MOCKED 3.4 (seeded property): Internship generation keeps panel count, faculty bounds and round-robin students', () => {
  const random = mulberry32(1);
  for (let run = 0; run < 300; run += 1) {
    const facultyPerPanel = 1 + Math.floor(random() * 4);
    const facultyCount = facultyPerPanel + Math.floor(random() * 20);
    const studentCount = Math.floor(random() * 60);
    const facultyIds = Array.from({ length: facultyCount }, (_, i) => `F${i}`);
    const students = Array.from({ length: studentCount }, (_, i) => ({ entry_number: `S${i}` }));
    if (!isValidFacultyCount(facultyCount, facultyPerPanel)) {
      // Task 12.2: counts whose leftover exceeds the panel count are rejected, not generated.
      assert.throws(() => generateAssignments(facultyIds, students, facultyPerPanel), PanelDistributionError);
      continue;
    }
    const panels = generateAssignments(facultyIds, students, facultyPerPanel);
    const panelCount = Math.floor(facultyCount / facultyPerPanel);
    assert.equal(panels.length, panelCount);
    assert.deepEqual(panels.flatMap(p => p.facultyIds).sort(), [...facultyIds].sort(), 'each faculty member exactly once');
    // Leftover faculty (fewer than facultyPerPanel) are spread from panel 1. Task 12.2: generation
    // now rejects leftover > panelCount, so every generated panel has facultyPerPanel or facultyPerPanel + 1.
    const leftover = facultyCount - panelCount * facultyPerPanel;
    panels.forEach((panel, index) => {
      assert.equal(panel.facultyIds.length, facultyPerPanel + Math.floor(leftover / panelCount) + (index < leftover % panelCount ? 1 : 0));
      assert.ok(panel.facultyIds.length >= facultyPerPanel && panel.facultyIds.length <= facultyPerPanel + 1);
    });
    panels.forEach((panel, panelIndex) => {
      assert.deepEqual(panel.students, students.filter((_, i) => i % panelCount === panelIndex));
    });
    const sizes = panels.map(p => p.students.length);
    assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
  }
});

test('MOCKED 3.3 (seeded property): Project generation never splits a team and keeps every member', () => {
  const random = mulberry32(2);
  for (let run = 0; run < 300; run += 1) {
    const panelCount = 1 + Math.floor(random() * 6);
    const teamCount = Math.floor(random() * 40);
    let next = 0;
    const teams = Array.from({ length: teamCount }, (_, index) => {
      const size = 1 + Math.floor(random() * 3);
      const members = Array.from({ length: size }, () => ({ entry_number: `E${next++}`, name: 'n', member_order: 1 }));
      return { teamId: String(index + 1), groupId: `G${index}`, members };
    });
    const facultyIds = Array.from({ length: panelCount * 2 + Math.floor(random() * 2) }, (_, i) => `F${i}`);
    const panels = generateAssignments(facultyIds, teams, 2, 'PROJECT');
    assert.equal(panels.length, Math.floor(facultyIds.length / 2));
    const placed = panels.flatMap(p => p.teams.map(t => t.teamId));
    assert.deepEqual([...placed].sort(), teams.map(t => t.teamId).sort(), 'every team on exactly one panel');
    for (const panel of panels) {
      assert.deepEqual(panel.students.map(s => s.entry_number),
        panel.teams.flatMap(t => t.members.map(m => m.entry_number)), 'panel students equal the union of team members');
    }
    panels.forEach((panel, index) => {
      assert.deepEqual(panel.teams.map(t => t.teamId), teams.filter((_, i) => i % panels.length === index).map(t => t.teamId));
    });
  }
});

test('MOCKED 3.4: generation refuses when faculty are fewer than facultyPerPanel', () => {
  assert.throws(() => generateAssignments(['A'], [], 2), /Not enough faculty/);
});

test('MOCKED 3.3: normalizeProjectTeams accepts one to three members and rejects malformed or foreign teams', () => {
  const row = (overrides = {}) => ({
    team_id: '1', group_id: 'G1', school: 'S', academic_session: '2026', submission_count: 1,
    members: [{ entry_number: '26A001', name: 'A', member_order: 1 }], ...overrides,
  });
  assert.equal(normalizeProjectTeams([row()], 'S', '2026').length, 1);
  assert.throws(() => normalizeProjectTeams([row({ school: 'Other' })], 'S', '2026'), /does not match/);
  assert.throws(() => normalizeProjectTeams([row({ academic_session: '2025' })], 'S', '2026'), /does not match/);
  assert.throws(() => normalizeProjectTeams([row({ submission_count: 2 })], 'S', '2026'), /exactly one Form-1/);
  assert.throws(() => normalizeProjectTeams([row({ members: [] })], 'S', '2026'), /one to three/);
  const four = Array.from({ length: 4 }, (_, i) => ({ entry_number: `26A00${i}`, name: 'n', member_order: i + 1 }));
  assert.throws(() => normalizeProjectTeams([row({ members: four })], 'S', '2026'), /one to three/);
  const dup = [{ entry_number: '26A001', name: 'A', member_order: 1 }, { entry_number: '26A001', name: 'B', member_order: 2 }];
  assert.throws(() => normalizeProjectTeams([row({ members: dup })], 'S', '2026'), /duplicate members/);
  assert.throws(() => normalizeProjectTeams([row(), row({ team_id: '2', group_id: 'G2' })], 'S', '2026'), /more than one submitted/);
});

test('MOCKED 3.7: panel CSV has the fixed header, one row per student, a blank row for empty panels, and neutralizes formulas', () => {
  const csv = createPanelCsv({
    panels: [
      { id: '1', panelName: 'Panel 1', faculty: [{ name: 'Dr A', professorId: 'P1', isChair: true }, { name: '=cmd', professorId: 'P2', isChair: false }],
        students: [{ name: 'S1', entryNumber: '26X001' }, { name: '+S2', entryNumber: '26X002' }] },
      { id: '2', panelName: 'Panel 2', faculty: [{ name: 'Dr B', professorId: 'P3', isChair: true }], students: [] },
    ],
  });
  const lines = csv.split('\r\n');
  assert.equal(lines[0], '"Panel ID","Panel Name","Faculty Members","Panel Chair","Student Name","Student Registration Number"');
  assert.equal(lines.length, 1 + 2 + 1 + 1);
  assert.equal(lines[1], '"1","Panel 1","Dr A (P1); =cmd (P2)","Dr A (P1)","S1","26X001"');
  assert.equal(lines[2].split('","')[4], `'+S2`);
  assert.equal(lines[3], '"2","Panel 2","Dr B (P3)","Dr B (P3)","",""');
});

// ── pure: mentor simulation ──────────────────────────────────────────────────

const faculty = (id, domains, extra = {}) => ({
  professor_id: id, professor_name: `Prof ${id}`, domains, is_available: true, max_teams: 4, current_load: 0, ...extra,
});
const submission = (id, sequence, domain, prefs) => ({
  submission_id: id, team_id: id, submission_sequence: sequence, submitted_at: '2026-01-01T00:00:00Z',
  domain, faculty_preferences: prefs,
});

test('MOCKED 3.8: first come first served by submission_sequence, not by input order', () => {
  const result = simulateMentorAllocation(
    [submission(3, 30, 'AI', [{ professorId: 'P1', rank: 1 }]),
      submission(1, 10, 'AI', [{ professorId: 'P1', rank: 1 }]),
      submission(2, 20, 'AI', [{ professorId: 'P1', rank: 1 }])],
    [faculty('P1', 'AI', { max_teams: 2 })]);
  assert.deepEqual(result.map(r => [r.team_id, r.status]), [[1, 'ALLOCATED'], [2, 'ALLOCATED'], [3, 'WAITLISTED']]);
  assert.deepEqual(result.map(r => r.fifoOrder), [1, 2, 3]);
});

test('MOCKED 3.8: a professor never exceeds four teams, even when max_teams is larger', () => {
  const submissions = Array.from({ length: 7 }, (_, i) => submission(i + 1, i + 1, 'AI', [{ professorId: 'P1', rank: 1 }]));
  const result = simulateMentorAllocation(submissions, [faculty('P1', 'AI', { max_teams: 99 })]);
  assert.equal(result.filter(r => r.status === 'ALLOCATED').length, 4);
  const loaded = simulateMentorAllocation(submissions, [faculty('P1', 'AI', { current_load: 3 })]);
  assert.equal(loaded.filter(r => r.status === 'ALLOCATED').length, 1, 'current load counts against the cap');
});

test('MOCKED 3.8: only ranked preferences are used; domain is ignored; unavailable faculty are skipped', () => {
  const result = simulateMentorAllocation([
    submission(1, 1, 'ai', [{ professorId: 'P1', rank: 1 }]),
    submission(2, 2, 'AI', []),
    submission(3, 3, 'Web', [{ professorId: 'P1', rank: 1 }]),
    submission(4, 4, 'AI', [{ professorId: 'P2', rank: 1 }, { professorId: 'P1', rank: 2 }]),
  ], [faculty('P1', 'AI, ML'), faculty('P2', 'AI', { is_available: false })]);
  assert.deepEqual(result.map(r => r.status), ['ALLOCATED', 'WAITLISTED', 'ALLOCATED', 'ALLOCATED']);
  assert.equal(result[3].assignedProfessorId, 'P1');
  assert.equal(result[3].preferenceRank, 2);
  assert.equal(result[1].assignedProfessorId, null);
});

test('MOCKED 3.8 (seeded property): assigned plus waitlisted equals the input; caps and one mentor per team hold; domain is ignored', () => {
  const random = mulberry32(3);
  const domains = ['AI', 'ML', 'Web', 'IoT'];
  for (let run = 0; run < 200; run += 1) {
    const staff = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => faculty(`P${i}`,
      domains.filter(() => random() < 0.5).join(','), { max_teams: 1 + Math.floor(random() * 6), current_load: Math.floor(random() * 3) }));
    const submissions = Array.from({ length: Math.floor(random() * 30) }, (_, i) => submission(i + 1, Math.floor(random() * 1000) + i * 1000,
      domains[Math.floor(random() * domains.length)],
      staff.filter(() => random() < 0.6).slice(0, 3).map((person, rank) => ({ professorId: person.professor_id, rank: rank + 1 }))));
    const result = simulateMentorAllocation(submissions, staff);
    assert.equal(result.length, submissions.length);
    assert.equal(new Set(result.map(r => r.team_id)).size, submissions.length, 'one result per team');
    const use = new Map();
    for (const item of result.filter(r => r.status === 'ALLOCATED')) {
      const person = staff.find(s => s.professor_id === item.assignedProfessorId);
      assert.ok(item.faculty_preferences.some(p => p.professorId === person.professor_id), 'only a preferred professor');
      use.set(person.professor_id, (use.get(person.professor_id) ?? 0) + 1);
    }
    for (const person of staff) {
      assert.ok((use.get(person.professor_id) ?? 0) + person.current_load <= Math.max(Math.min(4, person.max_teams), person.current_load));
    }
    for (const item of result.filter(r => r.status === 'WAITLISTED')) assert.equal(item.assignedProfessorId, null);
  }
});

// ── route gates with fake pools ──────────────────────────────────────────────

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

const noDatabase = () => {
  const calls = [];
  return {
    calls,
    query: async sql => { calls.push(sql); throw new Error('database must not be reached'); },
    connect: async () => { calls.push('connect'); throw new Error('database must not be reached'); },
  };
};

const professor = (roles, permissions, overrides = {}) => ({
  role: 'professor', professorId: 'P1', school: 'S', roles, permissions, ...overrides,
});

test('MOCKED 3.1: panel manager routes deny HOD, wrong role and missing permission before touching the database', async () => {
  const pool = noDatabase();
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const routes = [
      ['GET', '/panel-management/project/options?year=2026'],
      ['GET', '/panel-management/project?year=2026'],
      ['POST', '/panel-management/project/2026/generate', { facultyIds: ['A'], facultyPerPanel: 1 }],
      ['PUT', '/panel-management/project/2026', { panels: [] }],
      ['POST', '/panel-management/project/2026/finalize'],
    ];
    const denied = [
      professor(['HOD'], ['ASSIGN_PROJECT_COORDINATOR']),
      professor(['HOD', 'PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']),
      professor(['PROJECT_COORDINATOR'], []),
      professor(['INTERNSHIP_COORDINATOR'], ['MANAGE_INTERNSHIP_PANELS']),
      { role: 'student', entryNumber: '26X001', school: 'S' },
    ];
    for (const user of denied) {
      for (const [method, route, body] of routes) {
        const response = await call(method, route, user, body);
        assert.equal(response.status, 403, `${method} ${route} ${JSON.stringify(user.roles)}`);
      }
    }
    assert.equal((await call('GET', '/panel-management/project?year=2026')).status, 401);
    assert.equal((await call('GET', '/panel-management/project?year=26', professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']))).status, 400);
    assert.equal((await call('GET', '/panel-management/other?year=2026', professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']))).status, 404);
  });
  assert.deepEqual(pool.calls, [], 'no database access for denied requests');
});

test('MOCKED 3.1/3.2: a coordinator without an active assignment for the school and year gets 403; a failing check gets 500', async () => {
  const user = professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']);
  const seen = [];
  const empty = { query: async (sql, params) => { seen.push(params); return { rows: [] }; } };
  await withApp(empty, registerPanelManagementRoutes, async call => {
    assert.equal((await call('GET', '/panel-management/project?year=2026', user)).status, 403);
  });
  assert.deepEqual(seen[0], ['P1', 'S', 'PROJECT_COORDINATOR', '2026'], 'checks the caller school and requested year');
  const broken = { query: async () => { throw new Error('boom'); } };
  await withApp(broken, registerPanelManagementRoutes, async call => {
    const response = await call('GET', '/panel-management/project?year=2026', user);
    assert.equal(response.status, 500);
    assert.doesNotMatch(JSON.stringify(response.body), /boom/, 'no internal detail leaks');
  });
});

test('MOCKED 3.1: Best Project routes deny HOD, other roles and students before touching the database; payloads are validated', async () => {
  const pool = noDatabase();
  const coordinator = professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']);
  await withApp(pool, registerBestProjectRoutes, async call => {
    const denied = [
      professor(['HOD'], ['ASSIGN_PROJECT_COORDINATOR']),
      professor(['HOD', 'PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']),
      professor(['PROJECT_COORDINATOR'], []),
      professor(['INTERNSHIP_COORDINATOR'], ['MANAGE_INTERNSHIP_PANELS']),
      { role: 'student', entryNumber: '26X001', school: 'S' },
    ];
    for (const user of denied) {
      assert.equal((await call('GET', '/project-mentor/2026/best-projects', user)).status, 403);
      assert.equal((await call('PUT', '/project-mentor/2026/best-projects', user, { teamIds: [] })).status, 403);
    }
    assert.equal((await call('GET', '/project-mentor/20x6/best-projects', coordinator)).status, 400);
    assert.equal((await call('GET', '/student/best-projects', coordinator)).status, 403);
  });
  assert.deepEqual(pool.calls, []);
});

test('MOCKED 3.6: invalid teamIds are rejected with 400 and no write; missing tables map to a 503 with the pending code', async () => {
  const coordinator = professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']);
  const writes = [];
  const pool = {
    query: async sql => (/professor_role_assignments/.test(sql) ? { rows: [{ '?column?': 1 }] } : { rows: [] }),
    connect: async () => { writes.push('connect'); throw new Error('must not connect'); },
  };
  await withApp(pool, registerBestProjectRoutes, async call => {
    for (const teamIds of [undefined, 'x', [0], [-3], ['a'], ['1', '1'], [1.2], [null]]) {
      assert.equal((await call('PUT', '/project-mentor/2026/best-projects', coordinator, { teamIds })).status, 400, JSON.stringify(teamIds));
    }
  });
  assert.deepEqual(writes, []);

  const missing = {
    query: async sql => {
      if (/professor_role_assignments/.test(sql)) return { rows: [{ ok: 1 }] };
      const error = new Error('relation does not exist');
      error.code = '42P01';
      throw error;
    },
  };
  await withApp(missing, registerBestProjectRoutes, async call => {
    const response = await call('GET', '/project-mentor/2026/best-projects', coordinator);
    assert.equal(response.status, 503);
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
    assert.doesNotMatch(JSON.stringify(response.body), /relation does not exist/);
  });
});

test('MOCKED 3.6: an unchanged selection keeps the revision and inserts no notification; a changed one bumps it', async () => {
  const coordinator = professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']);
  const run = async (previous, requested) => {
    const statements = [];
    const client = {
      released: false,
      query: async (sql, params) => {
        statements.push(String(sql).replace(/\s+/g, ' ').trim());
        if (/FROM public.project_submission_form1 submission/.test(sql)) return { rows: params[0].map(team_id => ({ team_id })) };
        if (/SELECT revision FROM public.project_best_project_sets/.test(sql)) return { rows: [{ revision: '4' }] };
        if (/SELECT team_id::text AS team_id FROM public.project_best_project_selections/.test(sql)) return { rows: previous.map(team_id => ({ team_id })) };
        if (/INSERT INTO public.project_best_project_sets/.test(sql)) return { rows: [{ revision: '5' }] };
        if (/INSERT INTO public.notifications/.test(sql)) return { rows: [{ notification_id: 1 }, { notification_id: 2 }] };
        return { rows: [] };
      },
      release() { this.released = true; },
    };
    const pool = {
      query: async () => ({ rows: [{ ok: 1 }] }),
      connect: async () => client,
    };
    let response;
    await withApp(pool, registerBestProjectRoutes, async call => {
      response = await call('PUT', '/project-mentor/2026/best-projects', coordinator, { teamIds: requested });
    });
    return { response, statements, client };
  };

  const same = await run(['2', '7'], ['7', '2']);
  assert.equal(same.response.status, 200);
  assert.deepEqual(same.response.body, { success: true, selectedTeamIds: ['2', '7'], revision: '4', notifiedCount: 0 });
  assert.ok(!same.statements.some(s => /INSERT INTO public.notifications|DELETE FROM|INSERT INTO public.project_best_project_sets/.test(s)));
  assert.equal(same.statements.at(-1), 'COMMIT');

  const changed = await run(['2'], ['2', '7']);
  assert.deepEqual(changed.response.body, { success: true, selectedTeamIds: ['2', '7'], revision: '5', notifiedCount: 2 });
  assert.ok(changed.statements.some(s => /^DELETE FROM public.project_best_project_selections/.test(s)));
  assert.equal(changed.statements.filter(s => /INSERT INTO public.notifications/.test(s)).length, 1);
  assert.equal(changed.statements.at(-1), 'COMMIT');
  assert.ok(changed.client.released);
});

test('MOCKED 3.6: a selection that includes a team outside the allocated set is rejected and rolled back', async () => {
  const coordinator = professor(['PROJECT_COORDINATOR'], ['MANAGE_PROJECT_TEAMS']);
  const statements = [];
  const client = {
    query: async (sql, params) => {
      statements.push(String(sql).replace(/\s+/g, ' ').trim());
      if (/FROM public.project_submission_form1 submission/.test(sql)) return { rows: [{ team_id: params[0][0] }] };
      return { rows: [] };
    },
    release() {},
  };
  const pool = { query: async () => ({ rows: [{ ok: 1 }] }), connect: async () => client };
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('PUT', '/project-mentor/2026/best-projects', coordinator, { teamIds: ['1', '2'] });
    assert.equal(response.status, 400);
  });
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.ok(!statements.some(s => /^DELETE|INSERT INTO public.project_best/.test(s)));
});
