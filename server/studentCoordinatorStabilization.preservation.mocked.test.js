/**
 * MOCKED preservation tests: student-coordinator-workflow-stabilization-v1, task 3 (Property 2).
 * No database. Pure functions, fake pools around the real route registrars, and source checks.
 * Observation-first: every assertion records what the UNFIXED code already does, and must still
 * pass after the fixes. Nothing here asserts behavior the fixes change (reasons on allocation
 * results, the swap/replace actions, the 503 message text, new count fields, new routes).
 *
 * Property tests use a seeded generator (no property-testing library is installed).
 *
 * Run: node --test server/studentCoordinatorStabilization.preservation.mocked.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { registerBestProjectRoutes } from './bestProjects.js';
import {
  csvCell, internshipAttendanceHeaders, internshipMarksheetHeaders, projectAttendanceHeaders,
  projectMarksheetHeaders, projectMemberCell, toCsv,
} from './coordinatorCsv.js';
import {
  PanelDistributionError, generateAssignments, isValidFacultyCount, registerPanelManagementRoutes,
  validatePanelEdits,
} from './panelManagement.js';
import { simulateMentorAllocation } from './projectMentorAllocation.js';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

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

// ── Panel generation and distribution (3.5) ─────────────────────────────────

test('MOCKED: isValidFacultyCount matches an independent round-robin oracle for n in 0..200, k in 1..10', () => {
  let checked = 0;
  for (let k = 1; k <= 10; k += 1) {
    for (let n = 0; n <= 200; n += 1) {
      const panels = Math.floor(n / k);
      const sizes = Array.from({ length: panels }, () => k);
      for (let i = 0; i < n - panels * k; i += 1) sizes[i % panels] += 1; // leftovers, round-robin
      const expected = panels > 0 && sizes.every(size => size <= k + 1);
      assert.equal(isValidFacultyCount(n, k), expected, `n=${n} k=${k}`);
      checked += 1;
    }
  }
  assert.equal(checked, 2010);
});

test('MOCKED: generateAssignments rejects invalid counts with PanelDistributionError and otherwise gives k or k+1 members per panel', () => {
  let valid = 0;
  let invalid = 0;
  for (let k = 1; k <= 10; k += 1) {
    for (let n = 0; n <= 200; n += 1) {
      const ids = Array.from({ length: n }, (_, i) => `F${i}`);
      if (!isValidFacultyCount(n, k)) {
        assert.throws(() => generateAssignments(ids, [], k), error => {
          assert.ok(error instanceof PanelDistributionError, `n=${n} k=${k}`);
          assert.equal(error.code, n < k ? 'INSUFFICIENT_FACULTY' : 'INVALID_FACULTY_COUNT', `n=${n} k=${k}`);
          return true;
        });
        invalid += 1;
        continue;
      }
      const panels = generateAssignments(ids, [], k);
      assert.equal(panels.length, Math.floor(n / k));
      const placed = panels.flatMap(panel => panel.facultyIds);
      assert.equal(new Set(placed).size, n, `every faculty member appears once (n=${n} k=${k})`);
      for (const panel of panels) {
        assert.ok(panel.facultyIds.length === k || panel.facultyIds.length === k + 1, `n=${n} k=${k}`);
      }
      valid += 1;
    }
  }
  assert.ok(valid > 0 && invalid > 0);
  assert.equal(valid + invalid, 2010);
});

test('MOCKED: students are spread round-robin across panels and Project teams stay whole', () => {
  const ids = ['A', 'B', 'C', 'D', 'E', 'F'];
  const students = Array.from({ length: 7 }, (_, i) => ({ entryNumber: `S${i}` }));
  const panels = generateAssignments(ids, students, 2);
  assert.deepEqual(panels.map(panel => panel.students.map(s => s.entryNumber)),
    [['S0', 'S3', 'S6'], ['S1', 'S4'], ['S2', 'S5']]);
  const teams = [1, 2, 3, 2].map((size, i) => ({
    teamId: String(i), members: Array.from({ length: size }, (_, j) => ({ entryNumber: `T${i}-${j}` })),
  }));
  const projectPanels = generateAssignments(ids, teams, 3, 'PROJECT');
  assert.equal(projectPanels.length, 2);
  assert.deepEqual(projectPanels.map(panel => panel.teams.map(team => team.teamId)), [['0', '2'], ['1', '3']]);
  for (const panel of projectPanels) {
    assert.equal(panel.students.length, panel.teams.reduce((sum, team) => sum + team.members.length, 0));
  }
});

// ── Panel edit validation, FINALIZED stays read-only at the validator level (3.5, 3.8) ──

test('MOCKED: validatePanelEdits matches an independent oracle for random edits', () => {
  const random = prng(20261204);
  let accepted = 0;
  let rejected = 0;
  for (let round = 0; round < 600; round += 1) {
    const panelCount = 1 + Math.floor(random() * 4);
    const min = 1 + Math.floor(random() * 3);
    const max = min + Math.floor(random() * 2);
    const batch = {
      facultyPerPanel: min, maxFacultyPerPanel: max,
      panels: Array.from({ length: panelCount }, (_, i) => ({ panelNumber: i + 1 })),
    };
    let nextId = 0;
    const edit = batch.panels.map(panel => {
      const size = Math.max(0, min - 1 + Math.floor(random() * (max - min + 3)));
      const chairIndex = random() < 0.1 ? -1 : Math.floor(random() * Math.max(size, 1));
      const faculty = Array.from({ length: size }, (_, i) => ({
        professorId: random() < 0.04 && nextId > 0 ? 'F0' : `F${nextId++}`,
        isChair: i === chairIndex || (random() < 0.05),
      }));
      return { panelNumber: panel.panelNumber, faculty };
    });
    const seen = new Set();
    let expectedError = false;
    for (const panel of edit) {
      if (panel.faculty.length < min || panel.faculty.length > max) { expectedError = true; break; }
      for (const member of panel.faculty) {
        if (seen.has(member.professorId)) { expectedError = true; break; }
        seen.add(member.professorId);
      }
      if (expectedError) break;
      if (panel.faculty.filter(member => member.isChair).length !== 1) { expectedError = true; break; }
    }
    const result = validatePanelEdits(edit, batch);
    assert.equal(result !== null, expectedError, JSON.stringify({ batch, edit, result }));
    if (expectedError) rejected += 1; else accepted += 1;
  }
  assert.ok(accepted > 20 && rejected > 20, `accepted=${accepted} rejected=${rejected}`);
});

test('MOCKED: validatePanelEdits keeps its fixed messages for count, number and shape errors', () => {
  const batch = { facultyPerPanel: 2, maxFacultyPerPanel: 3, panels: [{ panelNumber: 1 }, { panelNumber: 2 }] };
  const person = (professorId, isChair = false) => ({ professorId, isChair });
  assert.equal(validatePanelEdits([], batch), 'Panel count cannot be changed after generation.');
  assert.equal(validatePanelEdits('x', batch), 'Panel count cannot be changed after generation.');
  assert.equal(validatePanelEdits([null, null], batch), 'Each panel must be an object.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A', true), person('B')] },
    { panelNumber: 1, faculty: [person('C', true), person('D')] },
  ], batch), 'Panel numbers must match the generated panels.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A', true)] },
    { panelNumber: 2, faculty: [person('C', true), person('D')] },
  ], batch), 'Panel 1 must have at least 2 faculty members.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A', true), person('B'), person('X'), person('Y')] },
    { panelNumber: 2, faculty: [person('C', true), person('D')] },
  ], batch), 'Panel 1 exceeds the maximum of 3 faculty members.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A', true), person('B')] },
    { panelNumber: 2, faculty: [person('A', true), person('D')] },
  ], batch), 'Each faculty member can be assigned to only one panel.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A'), person('B')] },
    { panelNumber: 2, faculty: [person('C', true), person('D')] },
  ], batch), 'Panel 1 must have exactly one chair.');
  assert.equal(validatePanelEdits([
    { panelNumber: 1, faculty: [person('A', true), person('B')] },
    { panelNumber: 2, faculty: [person('C', true), person('D')] },
  ], batch), null);
});

// ── Mentor allocation rules (3.6) ───────────────────────────────────────────

function referenceAllocation(submissions, faculty) {
  // Independent restatement of the rules: FCFS by sequence, then first valid preference
  // (available, load below min(4, max_teams)). Domain is ignored.
  const load = new Map(faculty.map(f => [f.professor_id, f.current_load]));
  const byId = new Map(faculty.map(f => [f.professor_id, f]));
  const ordered = [...submissions].sort((a, b) => a.submission_sequence - b.submission_sequence);
  return ordered.map(sub => {
    const wanted = [...sub.faculty_preferences].sort((a, b) => a.rank - b.rank);
    const pick = wanted.find(pref => {
      const person = byId.get(pref.professorId);
      if (!person || !person.is_available) return false;
      return load.get(person.professor_id) < Math.min(4, person.max_teams ?? 4);
    });
    if (!pick) return { id: sub.id, status: 'WAITLISTED', mentor: null, rank: null };
    load.set(pick.professorId, load.get(pick.professorId) + 1);
    return { id: sub.id, status: 'ALLOCATED', mentor: pick.professorId, rank: pick.rank };
  });
}

test('MOCKED: simulateMentorAllocation follows the allocation rules for 400 generated inputs', () => {
  const random = prng(7001);
  const domainPool = ['AI', 'Web', 'Security', 'Data'];
  let allocated = 0;
  let waitlisted = 0;
  for (let round = 0; round < 400; round += 1) {
    const faculty = Array.from({ length: 1 + Math.floor(random() * 5) }, (_, i) => ({
      professor_id: `F${i}`, professor_name: `Faculty ${i}`,
      domains: domainPool.filter(() => random() < 0.5).join(', ') || 'AI',
      is_available: random() < 0.85,
      max_teams: random() < 0.2 ? null : Math.floor(random() * 8),
      current_load: Math.floor(random() * 4),
    }));
    const submissions = Array.from({ length: Math.floor(random() * 25) }, (_, i) => ({
      id: i + 1,
      submission_sequence: 1000 - i * 3 + Math.floor(random() * 2), // shuffled-ish, unique
      submitted_at: '2026-01-01T00:00:00Z',
      domain: domainPool[Math.floor(random() * domainPool.length)],
      faculty_preferences: faculty
        .filter(() => random() < 0.6)
        .map((f, rank) => ({ professorId: f.professor_id, rank: rank + 1 })),
    }));
    // Make sequences unique so the oracle's sort and the production sort agree.
    submissions.forEach((s, i) => { s.submission_sequence = i * 2 + Math.floor(random() * 2); });
    const result = simulateMentorAllocation(submissions, faculty);
    const expected = referenceAllocation(submissions, faculty);
    assert.deepEqual(
      result.map(r => ({ id: r.id, status: r.status, mentor: r.assignedProfessorId, rank: r.preferenceRank })),
      expected, `round ${round}`);
    const perMentor = new Map();
    for (const r of result) {
      if (r.status === 'ALLOCATED') perMentor.set(r.assignedProfessorId, (perMentor.get(r.assignedProfessorId) ?? 0) + 1);
    }
    for (const [id, count] of perMentor) {
      const person = faculty.find(f => f.professor_id === id);
      assert.ok(person.current_load + count <= 4, 'never more than four teams per professor');
    }
    result.forEach((r, i) => assert.equal(r.fifoOrder, i + 1));
    allocated += result.filter(r => r.status === 'ALLOCATED').length;
    waitlisted += result.filter(r => r.status === 'WAITLISTED').length;
  }
  assert.ok(allocated > 100 && waitlisted > 100, `allocated=${allocated} waitlisted=${waitlisted}`);
});

test('MOCKED: simulateMentorAllocation records name and rank, never mutates its inputs, and is deterministic', () => {
  const faculty = [
    { professor_id: 'F1', professor_name: 'One', domains: 'AI', is_available: true, max_teams: 9, current_load: 3 },
    { professor_id: 'F2', professor_name: 'Two', domains: 'AI, Web', is_available: true, max_teams: 4, current_load: 0 },
  ];
  const submissions = [
    { id: 2, submission_sequence: 2, submitted_at: '2026-01-02', domain: 'ai', faculty_preferences: [{ professorId: 'F1', rank: 1 }, { professorId: 'F2', rank: 2 }] },
    { id: 1, submission_sequence: 1, submitted_at: '2026-01-01', domain: 'AI', faculty_preferences: [{ professorId: 'F1', rank: 1 }] },
  ];
  const snapshot = JSON.stringify({ faculty, submissions });
  const first = simulateMentorAllocation(submissions, faculty);
  assert.equal(JSON.stringify({ faculty, submissions }), snapshot);
  assert.deepEqual(first.map(r => [r.id, r.status, r.assignedProfessorId, r.assignedProfessorName, r.preferenceRank]), [
    [1, 'ALLOCATED', 'F1', 'One', 1], // F1 had 3, cap min(4, 9) = 4
    [2, 'ALLOCATED', 'F2', 'Two', 2], // F1 is now full, falls to the second preference
  ]);
  assert.deepEqual(simulateMentorAllocation(submissions, faculty).map(r => r.assignedProfessorId), ['F1', 'F2']);
});

// ── CSV format (3.7) ────────────────────────────────────────────────────────

test('MOCKED: CSV headers and encoding are byte-for-byte unchanged', () => {
  assert.equal(internshipAttendanceHeaders.join(','), 'S.No,Entry Number,Name,title_of_work,Sign');
  assert.equal(internshipMarksheetHeaders.join(','), 'S.No,Entry Number,Name,title_of_work,Marks');
  assert.equal(projectAttendanceHeaders.join(','), 'S.no,team_id,project_title,description,team_name,Members,Sign');
  assert.equal(projectMarksheetHeaders.join(','), 'S.no,team_id,project_title,description,team_name,Members,Marks');
  assert.equal(toCsv(['a', 'b'], []), 'a,b\r\n');
  assert.equal(toCsv(['a', 'b'], [[1, 'x'], [2, null]]), 'a,b\r\n1,x\r\n2,\r\n');
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell('a,b'), '"a,b"');
  assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  assert.equal(csvCell('line\nbreak'), '"line\nbreak"');
  assert.equal(csvCell(undefined), '');
  assert.equal(csvCell(0), '0');
  assert.equal(projectMemberCell([{ member_name: 'A', entry_number: 'E1' }, { member_name: 'B', entry_number: 'E2' }]), 'A (E1); B (E2)');
  assert.equal(projectMemberCell('[{"member_name":"A","entry_number":"E1"}]'), 'A (E1)');
  assert.equal(projectMemberCell(null), '');
  assert.equal(projectMemberCell([{}]), ' ()');
});

// ── Role gates (3.x) ────────────────────────────────────────────────────────

const noDatabase = { query: async () => { throw new Error('role gate must refuse before any query'); } };
const projectCoordinator = {
  role: 'professor', professorId: 'P1', school: 'S', roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_TEAMS'],
};
const internshipCoordinator = {
  role: 'professor', professorId: 'P2', school: 'S', roles: ['INTERNSHIP_COORDINATOR'], permissions: ['MANAGE_INTERNSHIP_PANELS'],
};
const student = { role: 'student', entryNumber: '26SA001', school: 'S', name: 'N', email: 'n@smvdu.ac.in' };

test('MOCKED: panel management refuses anonymous callers, students and the wrong coordinator before any query', async () => {
  await withApp(noDatabase, registerPanelManagementRoutes, async call => {
    const anonymous = await call('GET', '/panel-management/internship/options?year=2026', null);
    assert.equal(anonymous.status, 401);
    for (const [label, user, route, method] of [
      ['student, internship options', student, '/panel-management/internship/options?year=2026', 'GET'],
      ['student, project batch', student, '/panel-management/project?year=2026', 'GET'],
      ['project coordinator on internship', projectCoordinator, '/panel-management/internship/options?year=2026', 'GET'],
      ['internship coordinator on project', internshipCoordinator, '/panel-management/project/options?year=2026', 'GET'],
      ['student, finalize', student, '/panel-management/internship/2026/finalize', 'POST'],
      ['project coordinator, internship finalize', projectCoordinator, '/panel-management/internship/2026/finalize', 'POST'],
    ]) {
      const response = await call(method, route, user, method === 'POST' ? {} : undefined);
      assert.equal(response.status, 403, `${label}: ${response.status} ${JSON.stringify(response.body)}`);
    }
  });
});

test('MOCKED: Best Projects coordinator and student routes keep their role gates', async () => {
  await withApp(noDatabase, registerBestProjectRoutes, async call => {
    assert.equal((await call('GET', '/project-mentor/2026/best-projects', null)).status, 401);
    assert.equal((await call('GET', '/student/best-projects', null)).status, 401);
    const asStudent = await call('GET', '/project-mentor/2026/best-projects', student);
    assert.equal(asStudent.status, 403, JSON.stringify(asStudent.body));
    const asCoordinator = await call('GET', '/student/best-projects', projectCoordinator);
    assert.equal(asCoordinator.status, 403, JSON.stringify(asCoordinator.body));
    const asInternship = await call('PUT', '/project-mentor/2026/best-projects', internshipCoordinator, { teamIds: [] });
    assert.equal(asInternship.status, 403, JSON.stringify(asInternship.body));
  });
});

test('MOCKED: Best Projects keeps the 503 SCHEMA_MIGRATION_PENDING code when a table is missing', async () => {
  const pool = {
    query: async sql => {
      if (/professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }] };
      throw Object.assign(new Error('missing'), { code: '42P01' });
    },
  };
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('GET', '/project-mentor/2026/best-projects', projectCoordinator);
    assert.equal(response.status, 503, JSON.stringify(response.body));
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
  });
});

// ── Source-level preservation (3.2, 3.10) ───────────────────────────────────

test('MOCKED: the student dashboard keeps one consumer of GET /student/internship-submissions', () => {
  const source = read('src/pages/StudentDashboard.tsx');
  assert.match(source, /\/api\/student\/internship-submissions/);
});

test('MOCKED: the server keeps GET /student/internship-submissions with its UNION ALL row shape', () => {
  const server = read('server/index.js');
  const start = server.indexOf("app.get('/student/internship-submissions'");
  assert.ok(start >= 0);
  const block = server.slice(start, server.indexOf("app.get('/internship-submissions/:submissionId/certificate'", start));
  for (const column of ['submission_id', 'entry_number', 'internship_area', 'title_of_work', 'description', 'mode',
    'location', 'start_date', 'end_date', 'github_link', 'session_year', 'form_type']) {
    assert.ok(block.includes(column), `column ${column} is part of the response shape`);
  }
  assert.match(block, /UNION ALL/);
  assert.match(block, /'FORM1'::text AS form_type/);
  assert.match(block, /'FORM2'::text AS form_type/);
});

test('MOCKED: only Home and SiteLayout render the SMVDU logo, and no other page changes its image source', () => {
  for (const file of ['src/pages/Home.tsx', 'src/components/SiteLayout.tsx']) {
    assert.match(read(file), /<img/);
  }
  for (const file of ['src/pages/StudentDashboard.tsx', 'src/pages/ProfessorDashboard.tsx', 'src/pages/HODDashboard.tsx']) {
    assert.doesNotMatch(read(file), /smvdu\.png|SMVDU_Logo/i, `${file} does not use the logo file`);
  }
});

// ── Schedule event identity (3.4) ───────────────────────────────────────────

test('MOCKED: Project Schedule event keys, definitions and the SCHEDULE_PUBLISHED type stay the same', async () => {
  const schedule = await import('./projectSchedule.js');
  assert.equal(typeof schedule.eventKey, 'function');
  assert.equal(schedule.eventKey('MID_SEMESTER_PRESENTATION_I'), 'PROJECT_SCHEDULE_EVENT:MID_SEMESTER_PRESENTATION_I');
  assert.ok('MID_SEMESTER_PRESENTATION_I' in schedule.projectScheduleEventDefinitions);
  assert.ok(Object.isFrozen(schedule.projectScheduleEventDefinitions));
  assert.match(read('server/projectSchedule.js'), /SCHEDULE_PUBLISHED/);
  assert.match(read('server/index.js'), /'SCHEDULE_PUBLISHED'/);
});
