/**
 * MOCKED (source-level) regression tests for issue 1, task 4.1.
 * There is no component test harness; rendered behavior is checked by Playwright (task 5.1).
 * The REAL duplicate and persistence checks live in the exploration/preservation postgres suites.
 *
 * Run: node --test server/studentCoordinatorStabilization.issue1.mocked.test.js
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

const read = relative => fs.readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');

function between(text, startMarker, endMarker) {
  const start = text.indexOf(startMarker);
  assert.ok(start >= 0, `marker not found: ${startMarker}`);
  const end = text.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `end marker not found: ${endMarker}`);
  return text.slice(start, end);
}

test('MOCKED issue 1 server: duplicate Form-II check runs before the certificate is promoted', () => {
  const route = between(read('server/index.js'), "app.post('/internship-submission-form'", 'Failed to save internship submission.');
  const check = route.indexOf('FROM public.internship_submission_form2');
  const validate = route.indexOf('certificateStorage.validateStagedFile');
  const promote = route.indexOf('certificateStorage.promoteStagedFile');
  const insert = route.indexOf('INSERT INTO public.internship_submission_form2');
  assert.ok(check > 0 && check < validate && validate < promote && promote < insert,
    'existing-row check must precede validate, promote and INSERT');
  const guard = route.slice(check, validate);
  assert.match(guard, /await rollback\(\)/);
  assert.match(guard, /status\(409\)[\s\S]*A Form-II submission already exists for this academic session\./);
  // Final guard is kept.
  assert.match(route, /err\.code === '23505'/);
});

test('MOCKED issue 1 server: GET /student/internship-submissions keeps its row shape', () => {
  const route = between(read('server/index.js'), "app.get('/student/internship-submissions'", "app.get('/internship-submissions/:submissionId/certificate'");
  for (const column of ['submission_id', 'entry_number', 'internship_area', 'title_of_work', 'description', 'mode',
    'location', 'start_date', 'end_date', 'github_link', 'session_year', 'form_type']) {
    assert.match(route, new RegExp(column), `column ${column} must remain`);
  }
});

test('MOCKED issue 1 frontend: stored submission is fetched, aborted on unmount, and gates the editable form', () => {
  const source = read('src/pages/StudentDashboard.tsx');
  const form = between(source, 'function InternshipSubmissionForm', '/* ── Main SubmissionsView');
  assert.match(form, /\/api\/student\/internship-submissions/);
  assert.match(form, /new AbortController\(\)/);
  assert.match(form, /return \(\) => controller\.abort\(\)/);
  assert.match(form, /r\.form_type === win\.form_type && Number\(r\.session_year\) === Number\(win\.year\)/);

  const loading = form.indexOf("loadState === 'loading'");
  const error = form.indexOf("loadState === 'error'");
  const locked = form.indexOf('if (stored) {');
  const editable = form.indexOf('<form onSubmit={handleSubmit}');
  assert.ok(loading > 0 && loading < error && error < locked && locked < editable,
    'loading, error and locked states must all return before the editable form');
  assert.match(form, /data-testid="internship-submission-locked"/);
  assert.match(form, /internship-submissions\/\$\{encodeURIComponent\(String\(stored\.session_year\)\)\}\/certificate/);
});

test('MOCKED issue 1 frontend: synchronous in-flight ref guards handleSubmit and is released in finally', () => {
  const form = between(read('src/pages/StudentDashboard.tsx'), 'function InternshipSubmissionForm', '/* ── Main SubmissionsView');
  const submit = between(form, 'async function handleSubmit', 'if (loadState');
  assert.match(submit, /if \(inFlightRef\.current\) return;/);
  assert.ok(submit.indexOf('if (inFlightRef.current) return;') < submit.indexOf('inFlightRef.current = true;'));
  assert.ok(submit.indexOf('inFlightRef.current = true;') < submit.indexOf("await fetch('/api/internship-submission-form'"));
  assert.match(submit, /finally \{[^}]*inFlightRef\.current = false/);
});
