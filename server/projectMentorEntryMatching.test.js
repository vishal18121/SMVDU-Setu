/**
 * Task 3.2 (spec form1-redesign-and-pending-schema-fixes): entry number matching.
 * Mocked pool only, no database. The fake `student_login` lookup applies the same
 * `upper(entry_number) = ANY($1)` comparison that the route's SQL uses.
 *
 * **Validates: Requirements 2.15, 2.16, 2.17**
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { entryNotInSchoolMessage, normalizeEntry, registerProjectMentorRoutes } from './projectMentorAllocation.js';

function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const caseVariant = (value, random) =>
  [...value].map(ch => (random() < 0.5 ? ch.toLowerCase() : ch.toUpperCase())).join('');

function getTeamRoute(students) {
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push(sql);
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      if (sql.includes('SELECT entry_number, name, school')) {
        assert.match(sql, /upper\(entry_number\)/i);
        const wanted = new Set(values[0]);
        return { rows: students.filter(s => wanted.has(s.entry_number.toUpperCase())) };
      }
      if (sql.includes('INSERT INTO public.project_mentor_teams'))
        return { rows: [{ id: 1, group_id: 'G', academic_session: 2026, status: 'DRAFT' }] };
      if (sql.includes('INSERT INTO public.project_mentor_team_members')) return { rows: [] };
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method, (path, ...handlers) => {
    routes.set(`${method.toUpperCase()} ${path}`, handlers);
  }]));
  const pass = (_req, _res, next) => next();
  registerProjectMentorRoutes(app, { pool: { async connect() { return client; } }, requireAuth: pass, requireStudent: pass });
  const handlers = routes.get('POST /student/project-mentor/teams');
  return async (members, leader, school = 'School A') => {
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    const req = {
      params: {}, query: {}, body: { academicSession: 2026, members },
      user: { role: 'student', entryNumber: leader, school },
    };
    for (const handler of handlers) {
      let continued = false;
      await handler(req, res, () => { continued = true; });
      if (!continued) break;
    }
    return res;
  };
}

test('normalizeEntry trims, upper-cases and tolerates non-strings', () => {
  assert.equal(normalizeEntry('  23bcs001 '), '23BCS001');
  assert.equal(normalizeEntry('23BcS001'), '23BCS001');
  assert.equal(normalizeEntry('23BCS001'), '23BCS001');
  assert.equal(normalizeEntry(null), '');
  assert.equal(normalizeEntry(undefined), '');
  assert.equal(normalizeEntry(123), '123');
});

test('entryNotInSchoolMessage names each entry once and has a generic fallback', () => {
  const message = entryNotInSchoolMessage(['24BCS091', '24BCS092', '24BCS091']);
  assert.match(message, /24BCS091/);
  assert.match(message, /24BCS092/);
  assert.equal(message.split('24BCS091').length - 1, 1);
  assert.equal(entryNotInSchoolMessage([]), 'Every team member must be a student in your school.');
});

test('property: any case variant of an in-school stored entry is accepted', async () => {
  const random = prng(20261205);
  const failures = [];
  for (let i = 0; i < 40; i += 1) {
    const upper = `26SA${String(100 + i)}`;
    const stored = caseVariant(upper, random);
    const typed = caseVariant(upper, random);
    const mate = `26SA${String(300 + i)}`;
    const run = getTeamRoute([
      { entry_number: stored, name: 'Leader', school: 'School A' },
      { entry_number: caseVariant(mate, random), name: 'Mate', school: 'School A' },
    ]);
    const res = await run([typed, caseVariant(mate, random)], typed);
    if (res.statusCode !== 201) failures.push({ stored, typed, status: res.statusCode, body: res.body });
  }
  assert.deepEqual(failures, []);
});

test('property: other-school and unknown entries are rejected for any case and named in upper case', async () => {
  const random = prng(77);
  for (let i = 0; i < 40; i += 1) {
    const leader = `26SA${String(100 + i)}`;
    const other = `26SA${String(500 + i)}`;
    const unknown = i % 2 === 0;
    const students = [{ entry_number: caseVariant(leader, random), name: 'L', school: 'School A' }];
    if (!unknown) students.push({ entry_number: caseVariant(other, random), name: 'O', school: 'School B' });
    const res = await getTeamRoute(students)([caseVariant(leader, random), caseVariant(other, random)], leader);
    assert.equal(res.statusCode, 400, `case ${i}`);
    assert.ok(res.body.error.includes(other), `message must name ${other}: ${res.body.error}`);
    assert.ok(!res.body.error.includes(leader), 'in-school entry must not be named');
  }
});
