import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migration = await readFile(
  new URL('./migrations/20261125_001_f03_6_form2_team_workflow.sql', import.meta.url),
  'utf8',
);

test('F-03.6 migration rejects incomplete or inconsistent team associations before conversion', () => {
  assert.match(migration, /team-associated submissions require group_id, academic_session, and window_id/);
  assert.match(migration, /window-associated submission has no authoritative team association/);
  assert.match(migration, /form2\.group_id::text IS DISTINCT FROM team\.group_id::text/);
  assert.match(migration, /form2\.school IS DISTINCT FROM team\.school/);
  assert.match(migration, /form2\.year IS DISTINCT FROM team\.academic_session/);
  assert.match(migration, /BTRIM\(form2\.session_year::text\) IS DISTINCT FROM team\.academic_session::text/);
  assert.match(migration, /team, group, school, or academic-year fields disagree/);

  const associationChecks = migration.indexOf('team-associated submissions require');
  const typeConversion = migration.indexOf('ALTER COLUMN team_id TYPE BIGINT');
  assert.ok(associationChecks >= 0 && typeConversion > associationChecks,
    'association validation runs before type conversion');
});

test('F-03.6 migration validates referenced window type, year, and owning school', () => {
  assert.match(migration, /submission_window\.year IS DISTINCT FROM team\.academic_session/);
  assert.match(migration, /submission_window\.type IS DISTINCT FROM 'Project'/);
  assert.match(migration, /submission_window\.form_type IS DISTINCT FROM 'FORM2'/);
  assert.match(migration, /window_owner\.school IS DISTINCT FROM team\.school/);
  assert.match(migration, /associated submission window must be a Project FORM2 window/);
  assert.match(migration, /to_regclass\('public\.professor_login'\) IS NULL/);
});

test('F-03.6 migration rejects malformed or internally inconsistent member snapshots', () => {
  assert.match(migration, /jsonb_array_length\(form2\.entry_numbers\) NOT BETWEEN 1 AND 3/);
  assert.match(migration, /form2\.num_members IS DISTINCT FROM jsonb_array_length\(form2\.entry_numbers\)/);
  assert.match(migration, /form2\.entry_number IS DISTINCT FROM \(form2\.entry_numbers -> 0 ->> 'entryNumber'\)/);
  assert.match(migration, /form2\.name IS DISTINCT FROM \(form2\.entry_numbers -> 0 ->> 'name'\)/);
  assert.match(migration, /jsonb_typeof\(snapshot_member\.value -> 'entryNumber'\) IS DISTINCT FROM 'string'/);
  assert.match(migration, /jsonb_typeof\(snapshot_member\.value -> 'name'\) IS DISTINCT FROM 'string'/);
  assert.match(migration, /COUNT\(DISTINCT snapshot_member\.value ->> 'entryNumber'\)/);
  assert.match(migration, /form2\.member3_entry IS NOT NULL/);
  assert.match(migration, /legacy member fields/);
});

test('F-03.6 migration remains transaction-wrapped and does not create business rows', () => {
  assert.match(migration, /^BEGIN;\s/);
  assert.match(migration, /COMMIT;\s*$/);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+public\.submission\b/i);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+public\.project_submission_form2\b/i);
});
