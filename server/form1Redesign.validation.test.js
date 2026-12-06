/**
 * Task 6.2 (spec form1-redesign-and-pending-schema-fixes): unit and property tests for
 * Form-I validation (POST /student/project-mentor/form1 and
 * PUT /student/project-mentor/form1/preferences).
 *
 * All tests are mocked (no database). The fake pool replies to the exact SQL shapes
 * the route handlers emit, letting us probe validation logic without a live schema.
 *
 * Run (mocked only, no database required):
 *   node --test server/form1Redesign.validation.test.js
 *
 * **Validates: Requirements 2.8, 2.9**
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_PREFERENCES, registerProjectMentorRoutes, validPreferences } from './projectMentorAllocation.js';

// ── PRNG (Mulberry32 — same style used throughout this test suite) ────────────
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

/** Shuffle `arr` in-place using Fisher–Yates with the supplied PRNG. */
function shuffle(arr, random) {
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Build a valid preference list of `count` IDs drawn from `ids`. */
function buildPrefs(ids, count) {
  return ids.slice(0, count).map((professorId, index) => ({ professorId, rank: index + 1 }));
}

// ── Route invocation helpers ──────────────────────────────────────────────────

/**
 * Register routes against a mocked pool and return a helper that invokes a named
 * handler with the supplied request object.
 *
 * The mocked pool answers only the SQL shapes the Form-I routes emit:
 *  - submission window lookup (returns open window for `windowId === 1`)
 *  - advisory lock
 *  - allocation run check (always empty → not locked, unless hasRun=true)
 *  - professor_login lookup for school (returns `knownProfIds` as professors)
 *  - student_login lookup (returns `memberStudents`)
 *  - team membership check (always empty → no existing team)
 *  - team insert / member insert / form1 insert / team update
 *  - Form-I SELECT for PUT preferences (returns one SUBMITTED row)
 *  - professor_login check for PUT preferences
 */
function makeApp({ knownProfIds = [], memberStudents = [], hasRun = false, windowOpen = true } = {}) {
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [
    method,
    (path, ...handlers) => { routes.set(`${method.toUpperCase()} ${path}`, handlers); },
  ]));
  const pass = (_req, _res, next) => next();

  const client = {
    async query(sql, values = []) {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      // Advisory lock
      if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
      // Window check (POST form1 route)
      if (sql.includes('FROM public.submission') && sql.includes('CURRENT_DATE BETWEEN')) {
        if (!windowOpen) return { rows: [] };
        return { rows: [{ submission_id: values[0], session_year: 2026 }] };
      }
      // Allocation run check
      if (sql.includes('FROM public.project_mentor_allocation_runs')) {
        return hasRun ? { rows: [{ id: 1, status: 'EXECUTED' }] } : { rows: [] };
      }
      // Professor_login lookup (both POST form1 and PUT preferences)
      if (sql.includes('FROM public.professor_login') && sql.includes('professor_id = ANY')) {
        const wanted = new Set(values[1]);
        return { rows: knownProfIds.filter(id => wanted.has(id)).map(id => ({ professor_id: id })) };
      }
      // Student_login for member entry validation
      if (sql.includes('FROM public.student_login') && sql.includes('upper(entry_number) = ANY')) {
        const wanted = new Set(values[0]);
        return {
          rows: memberStudents.filter(s =>
            wanted.has(s.entry_number.toUpperCase()) || wanted.has(s.entry_number),
          ),
        };
      }
      // Existing team-member check
      if (sql.includes('FROM public.project_mentor_team_members member') &&
          sql.includes('JOIN public.project_mentor_teams team')) {
        return { rows: [] };
      }
      // Team insert
      if (sql.includes('INSERT INTO public.project_mentor_teams')) {
        return { rows: [{ id: 42, group_id: 'PRJ-2026-001-BCS', academic_session: 2026, status: 'DRAFT', created_at: new Date() }] };
      }
      // Team member insert
      if (sql.includes('INSERT INTO public.project_mentor_team_members')) return { rows: [] };
      // Form-I insert
      if (sql.includes('INSERT INTO public.project_submission_form1')) {
        return { rows: [{ id: 1, submission_sequence: 1, submitted_at: new Date(), submission_status: 'SUBMITTED', session_year: 2026, team_id: 42, group_id: 'PRJ-2026-001-BCS', num_members: 1 }] };
      }
      // Team status update
      if (sql.includes('UPDATE public.project_mentor_teams')) return { rows: [] };
      // PUT preferences: find SUBMITTED Form-I
      if (sql.includes('FROM public.project_submission_form1') && sql.includes("submission_status = 'SUBMITTED'")) {
        return { rows: [{ submission_id: 1, session_year: 2026, team_id: 42 }] };
      }
      // PUT preferences: update faculty_preferences column
      if (sql.includes('UPDATE public.project_submission_form1') && sql.includes('faculty_preferences')) {
        return { rows: [] };
      }
      throw new Error(`Unexpected query in mock: ${sql.slice(0, 120)}`);
    },
    release() {},
  };

  registerProjectMentorRoutes(app, {
    pool: { async connect() { return client; }, async query(sql, values) { return client.query(sql, values); } },
    requireAuth: pass,
    requireStudent: pass,
  });

  async function invoke(method, path, req) {
    const handlers = routes.get(`${method.toUpperCase()} ${path}`);
    if (!handlers) throw new Error(`No handler registered for ${method.toUpperCase()} ${path}`);
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    for (const handler of handlers) {
      let continued = false;
      await handler(req, res, () => { continued = true; });
      if (!continued) break;
    }
    return res;
  }

  return { invoke };
}

/**
 * Build a base POST /student/project-mentor/form1 request.
 * Pass bodyOverrides to merge into the body without replacing it wholesale.
 */
function basePostReq(bodyOverrides = {}) {
  return {
    params: {}, query: {},
    user: { role: 'student', entryNumber: '24BCS001', school: 'School A', name: 'Leader' },
    body: {
      windowId: '1',
      name: 'Leader',
      projectTitle: 'Test Project',
      description: 'A synthetic description.',
      projectArea: 'Engineering',
      domain: 'AI',
      teamName: 'Team Alpha',
      member1Name: '',
      member1Entry: '',
      member2Name: '',
      member2Entry: '',
      facultyPreferences: [],
      ...bodyOverrides,
    },
  };
}

/**
 * Build a base PUT /student/project-mentor/form1/preferences request.
 */
function basePutReq(bodyOverrides = {}) {
  return {
    params: {}, query: {},
    user: { role: 'student', entryNumber: '24BCS001', school: 'School A', name: 'Leader' },
    body: { facultyPreferences: [], ...bodyOverrides },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Unit tests for validPreferences
// ─────────────────────────────────────────────────────────────────────────────

test('validPreferences: 0 preferences → error', () => {
  const result = validPreferences([]);
  assert.ok(result.error, 'should return an error for 0 preferences');
  assert.match(result.error, /exactly 10/i);
});

test('validPreferences: 9 preferences → error', () => {
  const result = validPreferences(buildPrefs(['F01','F02','F03','F04','F05','F06','F07','F08','F09'], 9));
  assert.ok(result.error, 'should return an error for 9 preferences');
  assert.match(result.error, /exactly 10/i);
});

test('validPreferences: exactly 10 distinct preferences → accepted', () => {
  const ids = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const result = validPreferences(buildPrefs(ids, 10));
  assert.ok(!result.error, `should accept 10 preferences but got: ${result.error}`);
  assert.equal(result.preferences.length, 10);
  // sorted by rank
  for (let i = 0; i < 10; i += 1) {
    assert.equal(result.preferences[i].rank, i + 1);
  }
});

test('validPreferences: 11 preferences → error', () => {
  const result = validPreferences(buildPrefs(['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10','F11'], 11));
  assert.ok(result.error, 'should return an error for 11 preferences');
  assert.match(result.error, /exactly 10/i);
});

test('validPreferences: duplicate professor ID → error', () => {
  // F01 appears at rank 1 and rank 10
  const ids = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F01'];
  const prefs = ids.map((professorId, index) => ({ professorId, rank: index + 1 }));
  const result = validPreferences(prefs);
  assert.ok(result.error, 'should return an error for a duplicate professor ID');
  assert.match(result.error, /more than once/i);
});

test('validPreferences: duplicate rank → error', () => {
  // ranks 1,2,3,4,5,6,7,8,9,1 (rank 1 duplicated, rank 10 missing)
  const ids = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const prefs = ids.map((professorId, index) => ({ professorId, rank: index === 9 ? 1 : index + 1 }));
  const result = validPreferences(prefs);
  assert.ok(result.error, 'should return an error for a duplicate rank');
  assert.match(result.error, /unique/i);
});

test('validPreferences: non-sequential ranks (gap) → error', () => {
  // ranks 1,2,3,4,5,6,7,8,9,10 is sequential; use 1,2,3,4,5,6,7,8,10,9 (swapped) which
  // inserts out of order. The Set iteration preserves insertion order: [1,2,3,4,5,6,7,8,10,9].
  // Index 8 has value 10 ≠ 9, so the sequential check fires.
  const ids = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const ranks = [1,2,3,4,5,6,7,8,10,9];
  const prefs = ids.map((professorId, index) => ({ professorId, rank: ranks[index] }));
  const result = validPreferences(prefs);
  assert.ok(result.error, `should return an error for non-sequential ranks, got: ${JSON.stringify(result)}`);
  assert.match(result.error, /sequential|start at 1/i);
});

test('validPreferences: non-array input → error', () => {
  assert.ok(validPreferences(null).error);
  assert.ok(validPreferences(undefined).error);
  assert.ok(validPreferences('string').error);
  assert.ok(validPreferences({}).error);
});

test(`validPreferences MAX_PREFERENCES constant is ${MAX_PREFERENCES}`, () => {
  assert.equal(MAX_PREFERENCES, 10);
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Unit tests: member name/entry pairing via POST /student/project-mentor/form1
// ─────────────────────────────────────────────────────────────────────────────

const VALID_10_PREFS = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10']
  .map((professorId, index) => ({ professorId, rank: index + 1 }));

test('POST /student/project-mentor/form1: member1Name without member1Entry → 400 field error', async () => {
  const { invoke } = makeApp({ knownProfIds: ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member1Name: 'Alice', member1Entry: '', facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields?.member1Entry, `expected member1Entry field error, got: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.fields.member1Entry, 'Member 1 entry number is required when a name is given.');
});

test('POST /student/project-mentor/form1: member1Entry without member1Name → 400 field error', async () => {
  const { invoke } = makeApp({ knownProfIds: ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member1Name: '', member1Entry: '24BCS002', facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields?.member1Name, `expected member1Name field error, got: ${JSON.stringify(res.body)}`);
});

test('POST /student/project-mentor/form1: member2Name without member2Entry → 400 field error', async () => {
  const { invoke } = makeApp({ knownProfIds: ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member2Name: 'Bob', member2Entry: '', facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields?.member2Entry, `expected member2Entry field error, got: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.fields.member2Entry, 'Member 2 entry number is required when a name is given.');
});

test('POST /student/project-mentor/form1: member2Entry without member2Name → 400 field error', async () => {
  const { invoke } = makeApp({ knownProfIds: ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member2Name: '', member2Entry: '24BCS003', facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.ok(res.body.fields?.member2Name, `expected member2Name field error, got: ${JSON.stringify(res.body)}`);
});

test('POST /student/project-mentor/form1: both member name and entry provided → no pairing error', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const memberStudents = [{ entry_number: '24BCS002', name: 'Alice', school: 'School A' }];
  const { invoke } = makeApp({ knownProfIds, memberStudents });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member1Name: 'Alice', member1Entry: '24BCS002',
    member2Name: '', member2Entry: '',
    facultyPreferences: VALID_10_PREFS,
  }));
  // Should not be a 400 pairing error (may be 201 or another validation error)
  if (res.statusCode === 400) {
    assert.ok(!res.body.fields?.member1Entry, `unexpected member1Entry pairing error: ${JSON.stringify(res.body)}`);
    assert.ok(!res.body.fields?.member1Name, `unexpected member1Name pairing error: ${JSON.stringify(res.body)}`);
  }
});

test('POST /student/project-mentor/form1: no members → no pairing error', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const { invoke } = makeApp({ knownProfIds });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    member1Name: '', member1Entry: '', member2Name: '', member2Entry: '',
    facultyPreferences: VALID_10_PREFS,
  }));
  if (res.statusCode === 400) {
    assert.ok(!res.body.fields?.member1Entry, `unexpected pairing error: ${JSON.stringify(res.body)}`);
    assert.ok(!res.body.fields?.member1Name, `unexpected pairing error: ${JSON.stringify(res.body)}`);
    assert.ok(!res.body.fields?.member2Entry, `unexpected pairing error: ${JSON.stringify(res.body)}`);
    assert.ok(!res.body.fields?.member2Name, `unexpected pairing error: ${JSON.stringify(res.body)}`);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Unit tests: preference count validation via POST route
// ─────────────────────────────────────────────────────────────────────────────

test('POST /student/project-mentor/form1: 0 preferences → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: [],
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /exactly 10/i);
});

test('POST /student/project-mentor/form1: 9 preferences → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const ninePrefs = ['F01','F02','F03','F04','F05','F06','F07','F08','F09']
    .map((professorId, index) => ({ professorId, rank: index + 1 }));
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: ninePrefs,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /exactly 10/i);
});

test('POST /student/project-mentor/form1: 11 preferences → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const elevenPrefs = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10','F11']
    .map((professorId, index) => ({ professorId, rank: index + 1 }));
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: elevenPrefs,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /exactly 10/i);
});

test('POST /student/project-mentor/form1: 10 preferences with duplicate ID → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const duplicatePrefs = ['F01','F02','F03','F04','F05','F06','F07','F08','F01','F10']
    .map((professorId, index) => ({ professorId, rank: index + 1 }));
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: duplicatePrefs,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /more than once/i);
});

test('POST /student/project-mentor/form1: 10 unknown professor IDs → 400', async () => {
  // Pool knows no professors, so all 10 IDs are unknown
  const { invoke } = makeApp({ knownProfIds: [] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /unknown|not.*found|faculty member at this school/i);
});

test('POST /student/project-mentor/form1: partially unknown professor IDs → 400', async () => {
  // Pool knows only F01–F05; F06–F10 are unknown
  const { invoke } = makeApp({ knownProfIds: ['F01','F02','F03','F04','F05'] });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /unknown|not.*found|faculty member at this school/i);
});

test('POST /student/project-mentor/form1: 10 valid known professor IDs → 201', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const { invoke } = makeApp({ knownProfIds });
  const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 201, `expected 201 but got ${res.statusCode}: ${JSON.stringify(res.body)}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Unit tests: PUT /student/project-mentor/form1/preferences
// ─────────────────────────────────────────────────────────────────────────────

test('PUT /student/project-mentor/form1/preferences: 0 preferences → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const res = await invoke('PUT', '/student/project-mentor/form1/preferences', basePutReq({
    facultyPreferences: [],
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /exactly 10/i);
});

test('PUT /student/project-mentor/form1/preferences: 10 unknown IDs → 400', async () => {
  const { invoke } = makeApp({ knownProfIds: [] });
  const res = await invoke('PUT', '/student/project-mentor/form1/preferences', basePutReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /unknown|professor/i);
});

test('PUT /student/project-mentor/form1/preferences: 10 valid known IDs → 200', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const { invoke } = makeApp({ knownProfIds });
  const res = await invoke('PUT', '/student/project-mentor/form1/preferences', basePutReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 200, `expected 200 but got ${res.statusCode}: ${JSON.stringify(res.body)}`);
  assert.equal(res.body.success, true);
});

test('PUT /student/project-mentor/form1/preferences: locked after allocation run → 409', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const { invoke } = makeApp({ knownProfIds, hasRun: true });
  const res = await invoke('PUT', '/student/project-mentor/form1/preferences', basePutReq({
    facultyPreferences: VALID_10_PREFS,
  }));
  assert.equal(res.statusCode, 409);
  assert.match(res.body.error, /locked/i);
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Property test: random preference lists accepted iff exactly 10 distinct valid IDs
// ─────────────────────────────────────────────────────────────────────────────

test('property: validPreferences accepts iff exactly 10 distinct valid IDs', () => {
  const random = prng(20261205);
  const ALL_IDS = Array.from({ length: 20 }, (_, i) => `FAC${String(i + 1).padStart(3, '0')}`);
  const failures = [];

  for (let trial = 0; trial < 200; trial += 1) {
    // Pick a random count between 0 and 12
    const count = Math.floor(random() * 13); // 0–12

    // Build IDs: sometimes with duplicates (by sampling with replacement from a subset)
    const poolSize = 8 + Math.floor(random() * 8); // pool of 8–15 distinct IDs
    const pool = ALL_IDS.slice(0, poolSize);
    const ids = Array.from({ length: count }, () => pool[Math.floor(random() * pool.length)]);
    const distinct = [...new Set(ids)];

    // A preference list is valid iff count === 10 AND all IDs are distinct.
    const expectValid = count === 10 && distinct.length === 10;

    // Assign ranks sequentially (some trials will have duplicate IDs → duplicate ID error)
    const prefs = ids.map((professorId, index) => ({ professorId, rank: index + 1 }));
    const result = validPreferences(prefs);
    const isValid = !result.error;

    if (isValid !== expectValid) {
      failures.push({ trial, count, distinctCount: distinct.length, expectValid, isValid, error: result.error });
    }
  }
  assert.deepEqual(failures, [],
    `Property failed for ${failures.length} trial(s): ${JSON.stringify(failures.slice(0, 3))}`);
});

test('property: random 10-distinct shuffled preferences always accepted', () => {
  const random = prng(99991);
  const ALL_IDS = Array.from({ length: 30 }, (_, i) => `P${String(i + 1).padStart(2, '0')}`);
  const failures = [];

  for (let trial = 0; trial < 100; trial += 1) {
    // Sample exactly 10 distinct IDs and shuffle ranks
    const copy = [...ALL_IDS];
    shuffle(copy, random);
    const ids = copy.slice(0, 10);
    shuffle(ids, random);
    const prefs = ids.map((professorId, index) => ({ professorId, rank: index + 1 }));
    const result = validPreferences(prefs);
    if (result.error) failures.push({ trial, ids, error: result.error });
  }
  assert.deepEqual(failures, [],
    `Shuffled valid preferences were rejected: ${JSON.stringify(failures.slice(0, 3))}`);
});

// ─────────────────────────────────────────────────────────────────────────────
// 6. Property test: member name/entry pairing — rejected iff a name lacks entry
// ─────────────────────────────────────────────────────────────────────────────

test('property: member name without entry always rejected; both present never causes pairing error', async () => {
  const knownProfIds = ['F01','F02','F03','F04','F05','F06','F07','F08','F09','F10'];
  const memberStudents = [
    { entry_number: '24BCS010', name: 'Alice', school: 'School A' },
    { entry_number: '24BCS011', name: 'Bob', school: 'School A' },
  ];
  const { invoke } = makeApp({ knownProfIds, memberStudents });
  const failures = [];

  // Enumerate all 4 combinations for member1 (name ∈ {present, absent} × entry ∈ {present, absent})
  // isBugCondition_form1 fires when: name non-empty AND entry empty, or entry non-empty AND name empty.
  const combos = [
    // [member1Name, member1Entry, member2Name, member2Entry, expectPairingError]
    ['', '', '', '', false],
    ['Alice', '24BCS010', '', '', false],
    ['', '', 'Bob', '24BCS011', false],
    ['Alice', '24BCS010', 'Bob', '24BCS011', false],
    ['Alice', '', '', '', true],     // m1 name without entry
    ['', '24BCS010', '', '', true],  // m1 entry without name
    ['', '', 'Bob', '', true],       // m2 name without entry
    ['', '', '', '24BCS011', true],  // m2 entry without name
  ];

  for (const [m1n, m1e, m2n, m2e, expectPairingError] of combos) {
    const res = await invoke('POST', '/student/project-mentor/form1', basePostReq({
      member1Name: m1n, member1Entry: m1e,
      member2Name: m2n, member2Entry: m2e,
      facultyPreferences: VALID_10_PREFS,
    }));
    const hasPairingError = res.statusCode === 400 && (
      res.body.fields?.member1Entry != null ||
      res.body.fields?.member1Name != null ||
      res.body.fields?.member2Entry != null ||
      res.body.fields?.member2Name != null
    );
    if (expectPairingError && !hasPairingError) {
      failures.push({ m1n, m1e, m2n, m2e, msg: 'expected pairing error', status: res.statusCode, body: res.body });
    }
    if (!expectPairingError && hasPairingError) {
      failures.push({ m1n, m1e, m2n, m2e, msg: 'unexpected pairing error', status: res.statusCode, body: res.body });
    }
  }
  assert.deepEqual(failures, [],
    `Pairing property failed: ${JSON.stringify(failures)}`);
});
