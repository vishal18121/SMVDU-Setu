/**
 * Task 9.1 — migration test for 20261204_001_mentor_publish_notification_key.sql.
 *
 * Verifies the migration file applies cleanly to the disposable test database and
 * leaves the notifications table in the state required by task 9.2 (publish step):
 *
 *   - notifications.event_key is VARCHAR(120) or wider.
 *   - uq_notifications_student_event (recipient_student_entry_number, event_key)
 *     WHERE both NOT NULL is a valid unique partial index.
 *   - ON CONFLICT (recipient_student_entry_number, event_key) WHERE both NOT NULL
 *     DO NOTHING silently ignores a duplicate MENTOR_PUBLISH event key (idempotent
 *     publish).
 *   - A second publish with the same (recipient, event_key) adds no new row.
 *   - A different recipient or a different event key gets its own row.
 *
 * Run against smvdu_setu_e2e_test only (never the dev database):
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 `
 *     server/mentorPublishNotificationKey.migration.postgres.test.js
 *
 * Requirements: 2.13
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after, before } from 'node:test';
import {
  TEST_DB_NAME,
  assertE2eEnvironment,
  connectGuarded,
  createGuardedPool,
  e2eEnabled,
  resetData,
  seedBaseData,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'migrations',
);
const MIGRATION_FILE = '20261204_001_mentor_publish_notification_key.sql';

let pool;

before(async () => {
  if (skip) return;
  assertE2eEnvironment();
  await resetData();
  pool = createGuardedPool();
  // Verify the connected database is the test database.
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME, 'Connected to wrong database');
  } finally {
    client.release();
  }
});

after(async () => {
  if (skip) return;
  await pool?.end().catch(() => {});
  await resetData().catch(() => {});
});

// ─────────────────────────────────────────────────────────────────────────────
// 1. Migration file exists and is readable
// ─────────────────────────────────────────────────────────────────────────────

test('migration file 20261204_001 exists and is readable', { skip }, () => {
  const filePath = path.join(MIGRATIONS_DIR, MIGRATION_FILE);
  assert.ok(fs.existsSync(filePath), `Migration file not found: ${filePath}`);
  const content = fs.readFileSync(filePath, 'utf8');
  assert.ok(content.length > 0, 'Migration file is empty');
});

// ─────────────────────────────────────────────────────────────────────────────
// 2. Migration applies cleanly (idempotent: applying it twice must not error)
// ─────────────────────────────────────────────────────────────────────────────

test('migration 20261204_001 applies cleanly to the test database', { skip }, async () => {
  const filePath = path.join(MIGRATIONS_DIR, MIGRATION_FILE);
  const sql = fs.readFileSync(filePath, 'utf8');
  const client = await connectGuarded(pool);
  try {
    await client.query(sql);
  } finally {
    client.release();
  }
  // No assertion needed: absence of an exception is the success signal.
});

test('migration 20261204_001 is idempotent (second application must not error)', { skip }, async () => {
  const filePath = path.join(MIGRATIONS_DIR, MIGRATION_FILE);
  const sql = fs.readFileSync(filePath, 'utf8');
  const client = await connectGuarded(pool);
  try {
    await client.query(sql);
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 3. Post-migration schema invariants
// ─────────────────────────────────────────────────────────────────────────────

test('event_key column is VARCHAR(120) or wider after migration', { skip }, async () => {
  const client = await connectGuarded(pool);
  try {
    const { rows } = await client.query(
      `SELECT character_maximum_length AS len
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name   = 'notifications'
          AND column_name  = 'event_key'`,
    );
    assert.ok(rows.length > 0, 'event_key column not found');
    assert.ok(
      rows[0].len === null || rows[0].len >= 120,
      `event_key is VARCHAR(${rows[0].len}), expected >= 120`,
    );
  } finally {
    client.release();
  }
});

test('uq_notifications_student_event is a valid unique partial index after migration', { skip }, async () => {
  const client = await connectGuarded(pool);
  try {
    const { rows } = await client.query(
      `SELECT idx.relname, i.indisunique, i.indisvalid,
              pg_get_indexdef(i.indexrelid, 1, true) AS col1,
              pg_get_indexdef(i.indexrelid, 2, true) AS col2,
              pg_get_expr(i.indpred, i.indrelid) AS predicate
         FROM pg_index i
         JOIN pg_class idx ON idx.oid = i.indexrelid
         JOIN pg_namespace ns ON ns.oid = idx.relnamespace
        WHERE ns.nspname  = 'public'
          AND idx.relname = 'uq_notifications_student_event'
          AND i.indrelid  = 'public.notifications'::regclass`,
    );
    assert.ok(rows.length > 0, 'uq_notifications_student_event does not exist');
    const idx = rows[0];
    assert.ok(idx.indisunique, 'uq_notifications_student_event is not unique');
    assert.ok(idx.indisvalid, 'uq_notifications_student_event is not valid');
    assert.equal(idx.col1, 'recipient_student_entry_number', 'First index column mismatch');
    assert.equal(idx.col2, 'event_key', 'Second index column mismatch');
    assert.ok(idx.predicate, 'uq_notifications_student_event has no WHERE predicate (expected partial index)');
  } finally {
    client.release();
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// 4. ON CONFLICT DO NOTHING behaviour with a MENTOR_PUBLISH event key
// ─────────────────────────────────────────────────────────────────────────────

test('ON CONFLICT DO NOTHING ignores a duplicate MENTOR_PUBLISH notification', { skip }, async () => {
  // Seed a student so the foreign-key constraint on recipient_student_entry_number is satisfied.
  await resetData();
  const client = await connectGuarded(pool);
  try {
    // Apply the migration again so schema is current after resetData().
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_FILE), 'utf8');
    await client.query(sql);

    // Minimal seed: one student.
    const data = await seedBaseData(pool, { studentsPerGroup: 1 });
    const student = data.students[Object.keys(data.students)[0]][Object.keys(data.students[Object.keys(data.students)[0]])[0]][0];
    const entryNumber = student.entry_number;

    const eventKey = `MENTOR_PUBLISH:1:${entryNumber}`;
    const insert = `
      INSERT INTO public.notifications
        (recipient_student_entry_number, notification_type, title, message, related_role, event_key)
      VALUES ($1, 'MENTOR_ALLOCATION_PUBLISHED', 'Mentor Assigned', 'Your mentor has been assigned.', 'PROJECT_COORDINATOR', $2)
      ON CONFLICT (recipient_student_entry_number, event_key)
        WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
        DO NOTHING
    `;

    // First insert: must succeed.
    const r1 = await client.query(insert, [entryNumber, eventKey]);
    assert.equal(r1.rowCount, 1, 'First insert should add one row');

    // Second insert (same recipient + event_key): ON CONFLICT DO NOTHING.
    const r2 = await client.query(insert, [entryNumber, eventKey]);
    assert.equal(r2.rowCount, 0, 'Second insert with same key must be silently ignored');

    // Total row count for this event key must be exactly 1.
    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM public.notifications
        WHERE recipient_student_entry_number = $1 AND event_key = $2`,
      [entryNumber, eventKey],
    );
    assert.equal(rows[0].n, 1, 'More than one row for the same (recipient, event_key)');
  } finally {
    client.release();
  }
});

test('different recipient or different event key each gets its own notification row', { skip }, async () => {
  await resetData();
  const client = await connectGuarded(pool);
  try {
    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, MIGRATION_FILE), 'utf8');
    await client.query(sql);

    const data = await seedBaseData(pool, { studentsPerGroup: 2 });
    const schoolKey = Object.keys(data.students)[0];
    const yearKey = Object.keys(data.students[schoolKey])[0];
    const [s1, s2] = data.students[schoolKey][yearKey];

    const insert = (entryNumber, eventKey) => client.query(
      `INSERT INTO public.notifications
         (recipient_student_entry_number, notification_type, title, message, related_role, event_key)
       VALUES ($1, 'MENTOR_ALLOCATION_PUBLISHED', 'Mentor Assigned', 'Your mentor has been assigned.', 'PROJECT_COORDINATOR', $2)
       ON CONFLICT (recipient_student_entry_number, event_key)
         WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
         DO NOTHING`,
      [entryNumber, eventKey],
    );

    // Same run, different recipients → two rows.
    await insert(s1.entry_number, `MENTOR_PUBLISH:42:${s1.entry_number}`);
    await insert(s2.entry_number, `MENTOR_PUBLISH:42:${s2.entry_number}`);

    // Same recipient, different run → another row.
    await insert(s1.entry_number, `MENTOR_PUBLISH:43:${s1.entry_number}`);

    const { rows } = await client.query(
      `SELECT count(*)::int AS n FROM public.notifications WHERE notification_type = 'MENTOR_ALLOCATION_PUBLISHED'`,
    );
    assert.equal(rows[0].n, 3, `Expected 3 rows, got ${rows[0].n}`);
  } finally {
    client.release();
  }
});
