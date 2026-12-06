/**
 * MOCKED tests: student-coordinator-workflow-stabilization-v1, task 4.7.
 * explainOutcome reasons, and a randomized property that it never changes the
 * algorithm output. Source checks for the dialog (no component harness exists).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { explainOutcome, simulateMentorAllocation } from './projectMentorAllocation.js';

const person = (id, over = {}) => ({
  professor_id: id, professor_name: `Prof ${id}`, domains: ['AI'],
  is_available: true, max_teams: 4, current_load: 0, ...over,
});
const team = (id, prefs, domain = 'AI') => ({
  team_id: id, submission_id: id, submission_sequence: id, submitted_at: '2026-01-01',
  domain, faculty_preferences: prefs.map((professorId, i) => ({ professorId, rank: i + 1 })),
});
const explain = (teams, faculty) => explainOutcome(simulateMentorAllocation(teams, faculty), faculty);

test('MOCKED explainOutcome: missing, unavailable and capacity reasons; a domain mismatch is not a reason', () => {
  const faculty = [
    person('U', { is_available: false }),
    person('D', { domains: ['Robotics'] }),
    person('C', { current_load: 4 }),
    person('L', { max_teams: 2, current_load: 2 }),
  ];
  const [missing, unavailable, mismatched, full, lowCap] = explain([
    team(1, ['GONE']), team(2, ['U']), team(3, ['D']), team(4, ['C']), team(5, ['L']),
  ], faculty);
  assert.match(missing.reason, /no mentor profile/);
  assert.match(unavailable.reason, /unavailable/);
  assert.equal(mismatched.status, 'ALLOCATED', 'domain is ignored');
  assert.match(mismatched.reason, /preference #1/);
  assert.doesNotMatch(mismatched.reason, /domain/i);
  assert.match(full.reason, /at capacity \(4 of 4/);
  assert.match(lowCap.reason, /at capacity \(2 of 2/);
});

test('MOCKED explainOutcome: cap of 4 applies when configured capacity is higher, and empty preferences are explained', () => {
  const faculty = [person('X', { max_teams: 9, current_load: 4 })];
  const [capped, none] = explain([team(1, ['X']), team(2, [])], faculty);
  assert.match(capped.reason, /at capacity \(4 of 4/);
  assert.match(none.reason, /No faculty preferences/);
});

test('MOCKED explainOutcome: a later team sees capacity used by earlier assignments', () => {
  const faculty = [person('A', { max_teams: 1 })];
  const [first, second] = explain([team(1, ['A']), team(2, ['A'])], faculty);
  assert.equal(first.status, 'ALLOCATED');
  assert.match(first.reason, /preference #1/);
  assert.equal(second.status, 'WAITLISTED');
  assert.match(second.reason, /at capacity \(1 of 1/);
});

test('MOCKED property: explainOutcome never changes the algorithm output', () => {
  let seed = 12345;
  const rand = n => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const domains = ['AI', 'Web', 'IoT'];
  for (let run = 0; run < 300; run++) {
    const faculty = Array.from({ length: 1 + rand(5) }, (_, i) => person(`P${i}`, {
      domains: domains.filter(() => rand(2)),
      is_available: rand(4) > 0,
      max_teams: rand(7),
      current_load: rand(5),
    }));
    const teams = Array.from({ length: rand(12) }, (_, i) => team(i + 1,
      [...new Set(Array.from({ length: rand(4) }, () => `P${rand(7)}`))],
      domains[rand(3)]));
    const before = simulateMentorAllocation(teams, faculty);
    const snapshot = JSON.stringify(before);
    const explained = explainOutcome(before, faculty);
    assert.equal(JSON.stringify(before), snapshot, 'input results were mutated');
    assert.deepEqual(explained.map(({ reason, ...rest }) => rest), before);
    assert.deepEqual(simulateMentorAllocation(teams, faculty), before);
    for (const item of explained) assert.equal(typeof item.reason, 'string');
  }
});

test('MOCKED dialog source: capacity limited to 0-4 and clamped, empty state names no table, workflow panel present', () => {
  const dialog = fs.readFileSync(new URL('../src/components/ProjectMentorAllocationDialog.tsx', import.meta.url), 'utf8');
  assert.match(dialog, /min=\{0\} max=\{4\}/);
  assert.match(dialog, /clampCapacity\(Number\(event\.target\.value\)\)/);
  assert.match(dialog, /Math\.min\(MAX_TEAMS_PER_FACULTY, Math\.max\(0/);
  assert.doesNotMatch(dialog, /mentor_table/);
  assert.match(dialog, /No faculty mentor profiles for this school/);
  assert.match(dialog, /How allocation works/);
});
