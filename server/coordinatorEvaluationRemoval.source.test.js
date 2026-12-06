// SOURCE assertions (no database): the Evaluation page is removed from the coordinator
// dashboard, Attendance/Marksheet downloads stay connected, and the server 501 routes remain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const ui = readFileSync(new URL('../src/pages/InternshipCoordinatorDashboard.tsx', import.meta.url), 'utf8');
const server = readFileSync(new URL('./index.js', import.meta.url), 'utf8');

test('SOURCE: no Evaluation view, nav item or Evaluation Workflow step remains', () => {
  assert.doesNotMatch(ui, /EvaluationView/);
  assert.doesNotMatch(ui, /'evaluation'/);
  assert.doesNotMatch(ui, /Evaluation Workflow/);
});

test('SOURCE: no UI call to the evaluation routes remains', () => {
  assert.doesNotMatch(ui, /-evaluations/);
});

test('SOURCE: Attendance and Marksheet steps are enabled and use CoordinatorCsvDownload', () => {
  assert.match(ui, /label: 'Attendance Download'[^\n]*available: true/);
  assert.match(ui, /label: 'Marksheet Download'[^\n]*available: true/);
  assert.match(ui, /<CoordinatorCsvDownload action=\{step\.download\}/);
  assert.match(ui, /\/api\/\$\{type\}-\$\{action\}\?year=/);
});

test('SOURCE: server evaluation routes are unchanged (501 handlers)', () => {
  for (const path of ['internship-evaluations', 'project-evaluations']) {
    assert.match(server, new RegExp(`app\\.get\\('/${path}',[^\\n]*notImplemented\\)`));
    assert.match(server, new RegExp(`app\\.post\\('/${path}',[^\\n]*notImplemented\\)`));
  }
});
