/**
 * MOCKED source-level tests: student-coordinator-workflow-stabilization-v1, task 4.16 (addition E).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { coordinatorInternshipSubmissionsQuery as query } from './internshipSubmissionsQuery.js';

const read = file => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('MOCKED addition E: the coordinator query starts at Form-I and left-joins Form-II per student and session', () => {
  assert.match(query, /FROM public\.internship_submission_form1 form1/);
  assert.match(query, /LEFT JOIN LATERAL \(\s*SELECT f2\.\*\s+FROM public\.internship_submission_form2 f2/);
  assert.match(query, /upper\(btrim\(f2\.entry_number\)\) = upper\(btrim\(form1\.entry_number\)\)\s+AND f2\.session_year = form1\.session_year/);
  assert.match(query, /LIMIT 1\s+\) form2 ON TRUE/);
  assert.match(query, /form1\.session_year = \$1/);
  assert.match(query, /EXISTS \(\s*SELECT 1\s+FROM public\.student_login student[\s\S]*student\.school = \$2/);
  assert.doesNotMatch(query, /certificate_image(?! IS NOT NULL)/, 'the storage key is not selected');
});

test('MOCKED addition E: existing field names stay and new fields are additive', () => {
  for (const field of ['entry_number', 'name', 'college_email', 'mode', 'session_year', 'title_of_work',
    'internship_area', 'location', 'start_date', 'end_date', 'github_link']) {
    assert.match(query, new RegExp(`\\b${field}\\b`));
  }
  for (const field of ['form2_submitted', 'has_certificate']) assert.match(query, new RegExp(field));
});

test('MOCKED addition E: Project Submissions no longer merges Form-II archive rows', () => {
  const source = read('src/pages/InternshipCoordinatorDashboard.tsx');
  const start = source.indexOf('function SubmissionsView');
  const end = source.indexOf('function CoordinatorCsvDownload');
  const view = source.slice(start, end);
  assert.match(view, /\/api\/project-form1\/submissions/);
  assert.doesNotMatch(view, /projects\/past/);
  assert.doesNotMatch(view, /Project Form-II/);
});
