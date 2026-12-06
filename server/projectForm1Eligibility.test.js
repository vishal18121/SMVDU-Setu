import assert from 'node:assert/strict';
import test from 'node:test';
import { acquireProjectForm1EligibilityLock, getProjectForm1WindowState } from './projectForm1Eligibility.js';

test('eligibility lock canonicalizes boundary whitespace and year representation only', async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [] };
    },
  };

  await acquireProjectForm1EligibilityLock(client, '  School of CSE  ', 2026);
  await acquireProjectForm1EligibilityLock(client, 'School of CSE', '2026');
  await acquireProjectForm1EligibilityLock(client, 'school of CSE', '2026');

  assert.equal(calls[0].sql, 'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))');
  assert.deepEqual(calls[0].values, ['project-mentor:School of CSE', '2026']);
  assert.deepEqual(calls[1].values, calls[0].values);
  assert.deepEqual(calls[2].values, ['project-mentor:school of CSE', '2026'],
    'school identity remains case-sensitive');
});

test('invalid school and year lock identities fail before issuing a query', () => {
  let queryCount = 0;
  const client = { query: async () => { queryCount += 1; return { rows: [] }; } };
  const invalidSchools = [undefined, null, '', '   ', 42, 'School\0A'];
  const invalidYears = [undefined, null, '', ' 2026', '2026 ', '2026abc', '2026.5', 2026.5, {}];

  for (const school of invalidSchools) {
    assert.throws(
      () => acquireProjectForm1EligibilityLock(client, school, 2026),
      TypeError,
    );
  }
  for (const year of invalidYears) {
    assert.throws(
      () => acquireProjectForm1EligibilityLock(client, 'School A', year),
      TypeError,
    );
  }
  assert.equal(queryCount, 0);
});

// MOCKED: the client stub records SQL text only; it does not parse SQL.
// Live-schema parsing is covered by the read-only PREPARE/EXPLAIN check (task 7.4).
async function captureWindowStateQuery(row = { window_count: 0, unclosed_window_count: 0 }) {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      return { rows: [row] };
    },
  };
  const state = await getProjectForm1WindowState(client, 'School A', 2026);
  return { sql: calls[0].sql, values: calls[0].values, state, count: calls.length };
}

test('MOCKED: window state SQL has no reserved-word "window." reference', async () => {
  const { sql } = await captureWindowStateQuery();
  assert.doesNotMatch(sql, /\bwindow\s*\./i);
});

test('MOCKED: window state SQL only uses aliases declared in FROM/JOIN', async () => {
  const { sql } = await captureWindowStateQuery();
  const declared = new Set(
    [...sql.matchAll(/\b(?:FROM|JOIN)\s+[\w.]+\s+(\w+)/gi)].map((m) => m[1]),
  );
  assert.deepEqual([...declared].sort(), ['form_window', 'professor']);
  const used = new Set([...sql.matchAll(/\b(\w+)\.[a-z_]+\b/gi)]
    .map((m) => m[1])
    .filter((name) => name !== 'public'));
  for (const alias of used) {
    assert.ok(declared.has(alias), `alias "${alias}" is used but not declared`);
  }
});

test('MOCKED: window state eligibility predicates and parameters are unchanged', async () => {
  const { sql, values, count } = await captureWindowStateQuery();
  const norm = sql.replace(/\s+/g, ' ');
  assert.equal(count, 1);
  assert.deepEqual(values, ['School A', 2026]);
  assert.match(norm, /COUNT\(\*\)::integer AS window_count/);
  assert.match(
    norm,
    /COUNT\(\*\) FILTER \(WHERE form_window\.end_date >= CURRENT_DATE\)::integer AS unclosed_window_count/,
  );
  assert.match(norm, /FROM public\.submission form_window JOIN public\.professor_login professor ON professor\.professor_id = form_window\.professor_id/);
  assert.match(norm, /WHERE professor\.school = \$1 AND form_window\.year = \$2::integer AND LOWER\(form_window\.type\) = 'project' AND form_window\.form_type = 'FORM1'/);
});

test('MOCKED: window state maps counts to exists / hasUnclosedWindow', async () => {
  assert.deepEqual((await captureWindowStateQuery({ window_count: 0, unclosed_window_count: 0 })).state,
    { exists: false, hasUnclosedWindow: false });
  assert.deepEqual((await captureWindowStateQuery({ window_count: 2, unclosed_window_count: 1 })).state,
    { exists: true, hasUnclosedWindow: true });
  assert.deepEqual((await captureWindowStateQuery({ window_count: 2, unclosed_window_count: 0 })).state,
    { exists: true, hasUnclosedWindow: false });
});
