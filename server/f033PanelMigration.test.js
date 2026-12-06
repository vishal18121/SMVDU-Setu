import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migration = await readFile(
  new URL('./migrations/20261124_001_f03_3_project_panel_team_assignments.sql', import.meta.url),
  'utf8',
);

test('F-03.3 migration validates panel years and compares integer Form-I years safely', () => {
  assert.match(migration, /session_year\s*!~\s*'\^\[0-9\]\{4\}\$'/);
  assert.match(migration, /submission\.session_year\s*=\s*batch\.session_year::integer/);
  assert.equal(
    (migration.match(/submission\.session_year\s*=\s*batch\.session_year::integer/g) ?? []).length,
    2,
    'both the draft preflight and snapshot migration must use the same type-safe year comparison',
  );
  assert.doesNotMatch(migration, /submission\.session_year\s*=\s*batch\.session_year\b(?!::integer)/);
});
