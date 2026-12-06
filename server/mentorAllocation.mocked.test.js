/**
 * Task 8.2 (spec form1-redesign-and-pending-schema-fixes): unit and property tests for
 * simulateMentorAllocation.
 *
 * All tests are mocked (no database, no live schema needed).
 * Uses a seeded Mulberry32 PRNG instead of fast-check to stay consistent with the
 * project's existing mocked-test style.
 *
 * Covers:
 *  - No professor exceeds the per-professor cap
 *  - Allocation order follows submission_sequence (first-come)
 *  - Every team is either ALLOCATED or WAITLISTED (no missing or unknown status)
 *  - Domain is never used to skip a ranked professor (domain filtering is removed)
 *
 * Run (mocked only, no database required):
 *   node --test server/mentorAllocation.mocked.test.js
 *
 * **Validates: Requirements 2.12, 3.9**
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateMentorAllocation } from './projectMentorAllocation.js';

// ── Seeded PRNG (Mulberry32) ─────────────────────────────────────────────────
function prng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Build a faculty object with sane defaults. */
function makeFaculty(id, overrides = {}) {
  return {
    professor_id: id,
    professor_name: `Prof ${id}`,
    domains: ['CS'],
    is_available: true,
    current_load: 0,
    max_teams: 4,
    ...overrides,
  };
}

/** Build a submission with 10 ranked preferences from an ordered list of professor IDs. */
function makeSubmission(teamId, sequence, professorIds, overrides = {}) {
  return {
    team_id: teamId,
    submission_sequence: sequence,
    submitted_at: new Date(2026, 0, sequence).toISOString(),
    domain: 'CS',
    faculty_preferences: professorIds.map((id, index) => ({ professorId: id, rank: index + 1 })),
    ...overrides,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 1. Unit tests – cap invariant
// ─────────────────────────────────────────────────────────────────────────────

test('no professor receives more than MAX_TEAMS_PER_PROFESSOR (4) teams regardless of configured max_teams', () => {
  // Faculty configured with max_teams = 99 — the global cap still applies.
  const faculty = [
    makeFaculty('FAC001', { max_teams: 99 }),
    makeFaculty('FAC002', { max_teams: 2 }),
  ];
  const submissions = Array.from({ length: 8 }, (_, i) =>
    makeSubmission(i + 1, i + 1, ['FAC001', 'FAC002']),
  );

  const results = simulateMentorAllocation(submissions, faculty);

  const fac001Count = results.filter(r => r.assignedProfessorId === 'FAC001').length;
  const fac002Count = results.filter(r => r.assignedProfessorId === 'FAC002').length;

  assert.ok(fac001Count <= 4, `FAC001 allocated ${fac001Count} teams (max 4)`);
  assert.ok(fac002Count <= 2, `FAC002 allocated ${fac002Count} teams (max 2)`);
});

test('a professor with current_load already at cap is never allocated another team', () => {
  const faculty = [
    makeFaculty('FAC001', { current_load: 4 }), // already full
    makeFaculty('FAC002', { current_load: 0 }),
  ];
  const submissions = [
    makeSubmission(1, 1, ['FAC001', 'FAC002']),
    makeSubmission(2, 2, ['FAC001', 'FAC002']),
  ];

  const results = simulateMentorAllocation(submissions, faculty);

  // FAC001 must not be assigned (at cap), FAC002 should take both
  const fac001Allocated = results.filter(r => r.assignedProfessorId === 'FAC001').length;
  assert.equal(fac001Allocated, 0, 'FAC001 is at cap and must not be allocated');
  assert.equal(results[0].assignedProfessorId, 'FAC002');
  assert.equal(results[1].assignedProfessorId, 'FAC002');
});

test('fifth team to a single professor is waitlisted even if it is first in sequence', () => {
  const faculty = [makeFaculty('FAC001')];
  const submissions = Array.from({ length: 5 }, (_, i) =>
    makeSubmission(i + 1, i + 1, ['FAC001']),
  );

  const results = simulateMentorAllocation(submissions, faculty);

  assert.deepEqual(
    results.map(r => r.status),
    ['ALLOCATED', 'ALLOCATED', 'ALLOCATED', 'ALLOCATED', 'WAITLISTED'],
  );
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Unit tests – first-come order (submission_sequence)
// ─────────────────────────────────────────────────────────────────────────────

test('teams with lower submission_sequence are allocated before teams with higher sequence', () => {
  const faculty = [makeFaculty('FAC001', { max_teams: 1 })];
  // Submit three teams; only one slot available.
  const submissions = [
    makeSubmission(10, 3, ['FAC001']), // sequence 3 — submitted last
    makeSubmission(20, 1, ['FAC001']), // sequence 1 — submitted first
    makeSubmission(30, 2, ['FAC001']), // sequence 2 — submitted second
  ];

  const results = simulateMentorAllocation(submissions, faculty);

  const allocated = results.filter(r => r.status === 'ALLOCATED');
  assert.equal(allocated.length, 1);
  assert.equal(allocated[0].team_id, 20, 'team with sequence 1 must win the slot');
});

test('when submission_sequence ties, submitted_at breaks the tie in first-come order', () => {
  const faculty = [makeFaculty('FAC001', { max_teams: 1 })];
  const earlier = '2026-01-01T08:00:00Z';
  const later   = '2026-01-01T09:00:00Z';
  const submissions = [
    { ...makeSubmission(2, 1, ['FAC001']), submitted_at: later },
    { ...makeSubmission(1, 1, ['FAC001']), submitted_at: earlier },
  ];

  const results = simulateMentorAllocation(submissions, faculty);

  const allocated = results.find(r => r.status === 'ALLOCATED');
  assert.equal(allocated?.team_id, 1, 'earlier submitted_at wins the tie');
});

test('fifoOrder reflects allocation order independent of original array order', () => {
  const faculty = [makeFaculty('FAC001', { max_teams: 3 })];
  // Intentionally supplied in reverse sequence order.
  const submissions = [
    makeSubmission(3, 3, ['FAC001']),
    makeSubmission(1, 1, ['FAC001']),
    makeSubmission(2, 2, ['FAC001']),
  ];

  const results = simulateMentorAllocation(submissions, faculty);

  // fifoOrder must be 1, 2, 3 in the returned order (which is sorted by sequence).
  assert.deepEqual(results.map(r => r.fifoOrder), [1, 2, 3]);
  assert.deepEqual(results.map(r => r.team_id), [1, 2, 3]);
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Unit tests – every team is ALLOCATED or WAITLISTED
// ─────────────────────────────────────────────────────────────────────────────

test('every team result is exactly ALLOCATED or WAITLISTED — no other status', () => {
  const faculty = [
    makeFaculty('FAC001', { max_teams: 2 }),
    makeFaculty('FAC002', { max_teams: 2 }),
  ];
  const submissions = Array.from({ length: 6 }, (_, i) =>
    makeSubmission(i + 1, i + 1, ['FAC001', 'FAC002']),
  );

  const results = simulateMentorAllocation(submissions, faculty);

  for (const r of results) {
    assert.ok(
      r.status === 'ALLOCATED' || r.status === 'WAITLISTED',
      `Unexpected status "${r.status}" for team ${r.team_id}`,
    );
  }
});

test('a team with no matching preferences is WAITLISTED', () => {
  // No faculty at all — every team must be waitlisted.
  const results = simulateMentorAllocation(
    [makeSubmission(1, 1, ['FAC001'])],
    [],
  );
  assert.equal(results[0].status, 'WAITLISTED');
  assert.equal(results[0].assignedProfessorId, null);
});

test('a team with empty preferences is WAITLISTED', () => {
  const faculty = [makeFaculty('FAC001')];
  const submission = { team_id: 1, submission_sequence: 1, submitted_at: '2026-01-01T00:00:00Z', domain: 'CS', faculty_preferences: [] };
  const results = simulateMentorAllocation([submission], faculty);
  assert.equal(results[0].status, 'WAITLISTED');
});

test('a team allocated to a professor has non-null assignedProfessorId and preferenceRank', () => {
  const faculty = [makeFaculty('FAC001')];
  const results = simulateMentorAllocation([makeSubmission(1, 1, ['FAC001'])], faculty);
  assert.equal(results[0].status, 'ALLOCATED');
  assert.equal(results[0].assignedProfessorId, 'FAC001');
  assert.equal(typeof results[0].preferenceRank, 'number');
});

test('a waitlisted team has null assignedProfessorId and null preferenceRank', () => {
  const faculty = [makeFaculty('FAC001', { is_available: false })];
  const results = simulateMentorAllocation([makeSubmission(1, 1, ['FAC001'])], faculty);
  assert.equal(results[0].status, 'WAITLISTED');
  assert.equal(results[0].assignedProfessorId, null);
  assert.equal(results[0].preferenceRank, null);
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. Unit tests – domain never skips a ranked professor
// ─────────────────────────────────────────────────────────────────────────────

test('a team is allocated to its rank-1 professor even when their domains do not match', () => {
  const faculty = [
    makeFaculty('FAC001', { domains: ['Robotics'] }),
  ];
  const submission = makeSubmission(1, 1, ['FAC001'], { domain: 'AI' });

  const results = simulateMentorAllocation([submission], faculty);

  assert.equal(results[0].status, 'ALLOCATED');
  assert.equal(results[0].assignedProfessorId, 'FAC001');
  assert.equal(results[0].preferenceRank, 1);
});

test('domain mismatch does not skip a professor in favour of a later-ranked domain-matching professor', () => {
  // FAC001 at rank 1 has domain 'Physics' (mismatch with team domain 'CS').
  // FAC002 at rank 2 has domain 'CS' (match). The team must still go to FAC001 (rank 1).
  const faculty = [
    makeFaculty('FAC001', { domains: ['Physics'] }),
    makeFaculty('FAC002', { domains: ['CS'] }),
  ];
  const submission = makeSubmission(1, 1, ['FAC001', 'FAC002'], { domain: 'CS' });

  const results = simulateMentorAllocation([submission], faculty);

  assert.equal(results[0].assignedProfessorId, 'FAC001', 'rank-1 professor wins regardless of domain');
  assert.equal(results[0].preferenceRank, 1);
});

test('a team falls to rank 2 only because rank-1 is at capacity, not because of domain', () => {
  const faculty = [
    makeFaculty('FAC001', { domains: ['Maths'], current_load: 4 }), // full — not a domain skip
    makeFaculty('FAC002', { domains: ['Physics'] }),
  ];
  const submission = makeSubmission(1, 1, ['FAC001', 'FAC002'], { domain: 'CS' });

  const results = simulateMentorAllocation([submission], faculty);

  assert.equal(results[0].assignedProfessorId, 'FAC002', 'falls to FAC002 because FAC001 is at cap');
  assert.equal(results[0].preferenceRank, 2);
});

// ─────────────────────────────────────────────────────────────────────────────
// 5. Property tests (seeded PRNG, no fast-check dependency)
// ─────────────────────────────────────────────────────────────────────────────

test('property: no professor exceeds their effective capacity across random team sets', () => {
  const random = prng(20261205);
  const FACULTY_COUNT = 8;
  const GLOBAL_CAP = 4;

  const failures = [];

  for (let trial = 0; trial < 100; trial += 1) {
    // Build a faculty pool with random caps between 1 and 6 (some above the global cap).
    const faculty = Array.from({ length: FACULTY_COUNT }, (_, f) => ({
      professor_id: `F${f}`,
      professor_name: `Prof F${f}`,
      domains: ['D0'],
      is_available: random() > 0.15, // ~85 % available
      current_load: 0,
      max_teams: 1 + Math.floor(random() * 6), // 1–6
    }));

    const teamCount = 2 + Math.floor(random() * 20); // 2–21 teams
    // Every team has 10 shuffled preferences drawn from the faculty pool.
    const submissions = Array.from({ length: teamCount }, (_, t) => {
      const shuffled = [...faculty.map(f => f.professor_id)].sort(() => random() - 0.5);
      const prefs = shuffled.slice(0, 10).map((id, rank) => ({ professorId: id, rank: rank + 1 }));
      return {
        team_id: t + 1,
        submission_sequence: t + 1,
        submitted_at: new Date(2026, 0, t + 1).toISOString(),
        domain: 'D0',
        faculty_preferences: prefs,
      };
    });

    const results = simulateMentorAllocation(submissions, faculty);

    // Tally allocations per professor.
    const counts = new Map(faculty.map(f => [f.professor_id, 0]));
    for (const r of results) {
      if (r.status === 'ALLOCATED') {
        counts.set(r.assignedProfessorId, (counts.get(r.assignedProfessorId) ?? 0) + 1);
      }
    }
    for (const f of faculty) {
      const effective = Math.min(f.max_teams, GLOBAL_CAP);
      const got = counts.get(f.professor_id) ?? 0;
      if (got > effective) {
        failures.push({ trial, professorId: f.professor_id, effective, got });
      }
    }
  }

  assert.deepEqual(failures, [],
    `Cap violated in ${failures.length} case(s): ${JSON.stringify(failures.slice(0, 3))}`);
});

test('property: every output status is ALLOCATED or WAITLISTED for any random input', () => {
  const random = prng(31415926);
  const failures = [];

  for (let trial = 0; trial < 100; trial += 1) {
    const facultyCount = 1 + Math.floor(random() * 10);
    const faculty = Array.from({ length: facultyCount }, (_, f) => ({
      professor_id: `P${f}`,
      professor_name: `Prof P${f}`,
      domains: [`Domain${f % 4}`],
      is_available: random() > 0.2,
      current_load: Math.floor(random() * 3),
      max_teams: 1 + Math.floor(random() * 4),
    }));

    const teamCount = 1 + Math.floor(random() * 15);
    const submissions = Array.from({ length: teamCount }, (_, t) => {
      const prefCount = Math.floor(random() * (Math.min(facultyCount, 10) + 1));
      const shuffled = [...faculty.map(f => f.professor_id)].sort(() => random() - 0.5);
      const prefs = shuffled.slice(0, prefCount).map((id, rank) => ({ professorId: id, rank: rank + 1 }));
      return {
        team_id: t + 1,
        submission_sequence: t + 1,
        submitted_at: new Date(2026, 0, t + 1).toISOString(),
        domain: `Domain${Math.floor(random() * 4)}`,
        faculty_preferences: prefs,
      };
    });

    const results = simulateMentorAllocation(submissions, faculty);

    if (results.length !== submissions.length) {
      failures.push({ trial, submitted: submissions.length, returned: results.length });
      continue;
    }

    for (const r of results) {
      if (r.status !== 'ALLOCATED' && r.status !== 'WAITLISTED') {
        failures.push({ trial, teamId: r.team_id, status: r.status });
      }
    }
  }

  assert.deepEqual(failures, [],
    `Status invariant broken: ${JSON.stringify(failures.slice(0, 3))}`);
});

test('property: first-come order — a team with lower submission_sequence is never displaced by a later-arriving team', () => {
  const random = prng(99998765);
  const GLOBAL_CAP = 4;
  const failures = [];

  for (let trial = 0; trial < 100; trial += 1) {
    // Single professor with cap 1 or 2 — easy to reason about priorities.
    const cap = 1 + Math.floor(random() * 2);
    const faculty = [makeFaculty('FAC001', { max_teams: cap, current_load: 0 })];

    const teamCount = 2 + Math.floor(random() * 8);
    // Assign random distinct sequences.
    const sequences = Array.from({ length: teamCount }, (_, i) => i + 1)
      .sort(() => random() - 0.5);
    const submissions = sequences.map((seq, i) =>
      makeSubmission(i + 1, seq, ['FAC001']),
    );

    const results = simulateMentorAllocation(submissions, faculty);

    // Identify which teams were allocated.
    const allocatedSequences = results
      .filter(r => r.status === 'ALLOCATED')
      .map(r => r.submission_sequence)
      .sort((a, b) => a - b);

    const effectiveCap = Math.min(cap, GLOBAL_CAP);
    const sortedAll = [...sequences].sort((a, b) => a - b);

    // The allocated teams MUST be the ones with the lowest sequences.
    const expectedSequences = sortedAll.slice(0, Math.min(effectiveCap, teamCount));
    if (JSON.stringify(allocatedSequences) !== JSON.stringify(expectedSequences)) {
      failures.push({ trial, cap, sequences, allocatedSequences, expectedSequences });
    }
  }

  assert.deepEqual(failures, [],
    `First-come order violated: ${JSON.stringify(failures.slice(0, 3))}`);
});

test('property: domain is never used to skip a ranked available professor', () => {
  // Build scenarios where the team domain never matches the rank-1 professor's domain.
  // The rank-1 professor must still be selected.
  const random = prng(55577);
  const DOMAINS = ['CS', 'EE', 'ME', 'CE', 'BT', 'CH'];
  const failures = [];

  for (let trial = 0; trial < 100; trial += 1) {
    // Rank-1 faculty has domain D0; the team domain is chosen from D1–D5.
    const rank1Domain = DOMAINS[0];
    const teamDomainIndex = 1 + Math.floor(random() * (DOMAINS.length - 1));
    const teamDomain = DOMAINS[teamDomainIndex];

    const faculty = [
      makeFaculty('FAC001', { domains: [rank1Domain], current_load: 0, max_teams: 4 }),
      makeFaculty('FAC002', { domains: [teamDomain], current_load: 0, max_teams: 4 }),
    ];
    const submission = makeSubmission(1, 1, ['FAC001', 'FAC002'], { domain: teamDomain });

    const results = simulateMentorAllocation([submission], faculty);

    if (results[0].assignedProfessorId !== 'FAC001') {
      failures.push({
        trial,
        rank1Domain,
        teamDomain,
        assigned: results[0].assignedProfessorId,
        status: results[0].status,
      });
    }
  }

  assert.deepEqual(failures, [],
    `Domain was used to skip rank-1 professor: ${JSON.stringify(failures.slice(0, 3))}`);
});

test('property: results array length always equals submissions array length', () => {
  const random = prng(12345678);
  const failures = [];

  for (let trial = 0; trial < 50; trial += 1) {
    const teamCount = Math.floor(random() * 20) + 1;
    const facultyCount = Math.floor(random() * 5) + 1;
    const faculty = Array.from({ length: facultyCount }, (_, f) => makeFaculty(`X${f}`));
    const submissions = Array.from({ length: teamCount }, (_, t) =>
      makeSubmission(t + 1, t + 1, faculty.slice(0, Math.min(2, facultyCount)).map(f => f.professor_id)),
    );

    const results = simulateMentorAllocation(submissions, faculty);

    if (results.length !== teamCount) {
      failures.push({ trial, teamCount, resultsLength: results.length });
    }
  }

  assert.deepEqual(failures, [],
    `Result count mismatch: ${JSON.stringify(failures.slice(0, 3))}`);
});
