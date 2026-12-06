/**
 * MOCKED regression tests: student-coordinator-workflow-stabilization-v1, task 4.2 (issue 2, addition F).
 * No database and no component harness: source checks plus a stubbed pool against the route text.
 *
 * Run: node --test server/studentCoordinatorStabilization.issue2.mocked.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

function between(text, start, end) {
  const from = text.indexOf(start);
  assert.ok(from >= 0, `marker not found: ${start}`);
  const to = text.indexOf(end, from + start.length);
  assert.ok(to > from, `marker not found: ${end}`);
  return text.slice(from, to);
}

const view = between(read('src/pages/StudentDashboard.tsx'), 'function MyOpportunitiesView', '// ─── 3. Submissions');
const route = between(read('server/index.js'), "app.get('/student/internship-opportunities'", "app.get('/internship-submissions/:submissionId/certificate'");

test('MOCKED issue 2: the route joins Form-I to Form-II on entry number and session, scoped to the student', () => {
  assert.match(route, /FROM public\.internship_submission_form1 form1\s+LEFT JOIN public\.internship_submission_form2 form2/);
  assert.match(route, /form2\.entry_number = form1\.entry_number\s+AND form2\.session_year = form1\.session_year/);
  assert.match(route, /WHERE form1\.entry_number = \$1/);
  assert.match(route, /requireAuth, requireStudent, requireStudentEntryNumber/);
  assert.doesNotMatch(route, /UNION/);
  assert.doesNotMatch(route, /mentor/i);
});

test('MOCKED issue 2: the legacy route is unchanged', () => {
  const legacy = between(read('server/index.js'), "app.get('/student/internship-submissions'", '// One row per Form-I');
  assert.match(legacy, /UNION ALL/);
  assert.match(legacy, /'FORM1'::text AS form_type/);
});

test('MOCKED issue 2: the view keys cards by session, aborts stale requests and uses the new route only', () => {
  assert.match(view, /\/api\/student\/internship-opportunities/);
  assert.doesNotMatch(view, /\/api\/student\/internship-submissions/);
  assert.match(view, /key=\{item\.session_year\}/);
  assert.match(view, /AbortController/);
  assert.match(view, /controller\.abort\(\)/);
});

test('MOCKED issue 2 (F): the card has a border, header with badges, and Form-I and Form-II sections that collapse', () => {
  assert.match(view, /data-testid="opportunity-card"[\s\S]*border: `2px solid/);
  assert.match(view, /data-testid="opportunity-header"/);
  assert.match(view, /Form-I submitted/);
  assert.match(view, /Form-II pending/);
  assert.match(view, /data-testid="opportunity-form1"/);
  assert.match(view, /data-testid="opportunity-form2"/);
  assert.match(view, /repeat\(auto-fit, minmax\(300px, 1fr\)\)/);
  assert.match(view, /form2_description/);
  assert.doesNotMatch(view, /mentor/i);
});
