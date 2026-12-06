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
  assert.match(query, /LEFT JOIN public\.internship_submission_form2 form2/);
  assert.match(query, /form2\.entry_number = form1\.entry_number\s+AND form2\.session_year = form1\.session_year/);
  assert.match(query, /form1\.session_year = \$1/);
  assert.match(query, /student_login\.school = \$2/);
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
