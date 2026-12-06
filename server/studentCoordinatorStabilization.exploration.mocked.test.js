/**
 * MOCKED bug condition exploration tests: student-coordinator-workflow-stabilization-v1, task 2.
 * No database. Fake pools around the real route registrars, pure functions, and source checks
 * of the frontend files (there is no component test harness in this repository).
 *
 * These tests encode the EXPECTED behavior. They are expected to FAIL on unfixed code;
 * each failure is a counterexample for one issue. Do not fix them here.
 *
 * Run: node --test server/studentCoordinatorStabilization.exploration.mocked.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { registerBestProjectRoutes } from './bestProjects.js';
import { registerPanelManagementRoutes, validatePanelEdits } from './panelManagement.js';
import { explainOutcome, simulateMentorAllocation } from './projectMentorAllocation.js';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

/** Source text of one top-level function, from its declaration to the next top-level block comment or function. */
function sourceOf(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return text.slice(start, end);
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

function pgError(code) {
  return Object.assign(new Error(`pg ${code}`), { code });
}

// ── Issue 1 ──────────────────────────────────────────────────────────────────

test('MOCKED issue 1: InternshipSubmissionForm loads the stored submission and guards against double submit', () => {
  const source = read('src/pages/StudentDashboard.tsx');
  const form = sourceOf(source, 'function InternshipSubmissionForm', '/* ── Main SubmissionsView');
  assert.match(form, /student\/internship-(submissions|opportunities)/,
    'the form never fetches the student\'s stored submission, so a remount shows the empty form');
  assert.match(form, /useRef/, 'no synchronous in-flight guard (only the `saving` state)');
});

// ── Issue 2 ──────────────────────────────────────────────────────────────────

test('MOCKED issue 2: My Opportunities reads a one-row-per-Form-I route, not the UNION ALL route', () => {
  const source = read('src/pages/StudentDashboard.tsx');
  const view = sourceOf(source, 'function MyOpportunitiesView', 'function InternshipSubmissionForm');
  assert.match(view, /internship-opportunities/,
    'MyOpportunitiesView still calls /api/student/internship-submissions, which returns one row per form');
});

// ── Issue 3 (student-facing message only; the 503 itself is correct) ─────────

test('MOCKED issue 3: GET /student/best-projects 503 message does not expose a migration file name', async () => {
  const student = { role: 'student', entryNumber: '26SA001', school: 'Synthetic School A', name: 'S', email: 's@smvdu.ac.in' };
  const pool = { query: async () => { throw pgError('42P01'); } };
  await withApp(pool, registerBestProjectRoutes, async call => {
    const response = await call('GET', '/student/best-projects', student);
    assert.equal(response.status, 503, JSON.stringify(response.body));
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
    assert.doesNotMatch(response.body.error, /\.sql|\d{8}_\d{3}/, `message exposes a file name: ${response.body.error}`);
  });
});

// ── Issue 6 ──────────────────────────────────────────────────────────────────

test('MOCKED issue 6: GET /panel-management/project returns 503 SCHEMA_MIGRATION_PENDING when loadBatch hits 42703', async () => {
  const user = {
    role: 'professor', professorId: 'P1', school: 'S', roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_TEAMS'],
  };
  const pool = {
    query: async sql => {
      if (/professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }] };
      throw pgError('42703');
    },
  };
  await withApp(pool, registerPanelManagementRoutes, async call => {
    const response = await call('GET', '/panel-management/project?year=2026', user);
    assert.equal(response.status, 503, `got ${response.status} ${JSON.stringify(response.body)}`);
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
  });
});

// ── Issue 7 ──────────────────────────────────────────────────────────────────

test('MOCKED issue 7: a waitlisted team carries a reason', () => {
  const faculty = [{
    professor_id: 'F1', professor_name: 'F One', domains: ['AI'], is_available: true, max_teams: 4, current_load: 4,
  }];
  const submissions = [{
    id: 1, submission_sequence: 1, submitted_at: '2026-01-01', domain: 'AI',
    faculty_preferences: [{ professorId: 'F1', rank: 1 }],
  }];
  const [result] = explainOutcome(simulateMentorAllocation(submissions, faculty), faculty);
  assert.equal(result.status, 'WAITLISTED');
  const reason = result.reason ?? result.waitlistReason ?? result.waitlist_reason;
  assert.equal(typeof reason, 'string', 'waitlisted result has no reason (professor at capacity)');
  assert.ok(reason.length > 0);
});

test('MOCKED issue 7: the capacity input is limited to 4 and the empty state names no table', () => {
  const dialog = read('src/components/ProjectMentorAllocationDialog.tsx');
  assert.doesNotMatch(dialog, /<input type="number" min=\{0\} max=\{100\}/, 'capacity input allows 0..100 but the server cap is 4');
  assert.match(dialog, /type="number" min=\{0\} max=\{4\}/);
  assert.doesNotMatch(dialog, /mentor_table/, 'empty state names the table mentor_table');
});

// ── Issue 9 ──────────────────────────────────────────────────────────────────

test('MOCKED issue 9: validatePanelEdits accepts a swap, but the dialog has no swap or replace action', () => {
  const batch = {
    facultyPerPanel: 2, maxFacultyPerPanel: 3,
    panels: [{ panelNumber: 1 }, { panelNumber: 2 }],
  };
  const member = (professorId, isChair = false) => ({ professorId, isChair });
  const swapped = [
    { panelNumber: 1, faculty: [member('A', true), member('C')] },
    { panelNumber: 2, faculty: [member('B', true), member('D')] },
  ];
  assert.equal(validatePanelEdits(swapped, batch), null, 'server accepts a swap (sizes unchanged)');
  const dialog = read('src/components/PanelManagementDialog.tsx');
  assert.match(dialog, /swap/i, 'dialog has no swap action');
  assert.match(dialog, /replace/i, 'dialog has no replace action');
});
