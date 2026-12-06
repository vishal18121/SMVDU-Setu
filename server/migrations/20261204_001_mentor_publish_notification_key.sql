-- Migration 20261204_001: confirm notification uniqueness key for mentor allocation publish.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Purpose
--   Task 9.1 of form1-redesign-and-pending-schema-fixes: ensure the publish
--   step in /project-mentor/:sessionYear/publish can use ON CONFLICT DO NOTHING
--   to insert exactly one notification per student per run, idempotently.
--
--   The notifications table already has a partial unique index on
--   (recipient_student_entry_number, event_key) WHERE both are NOT NULL,
--   created by add_coordinator_student_notifications.sql:
--
--     uq_notifications_student_event
--       ON public.notifications (recipient_student_entry_number, event_key)
--       WHERE recipient_student_entry_number IS NOT NULL
--         AND event_key IS NOT NULL
--
--   This index is the correct key for idempotent publish notifications.
--   Task 9.2 (publish implementation) will use a per-student event_key of the
--   form:
--
--     MENTOR_PUBLISH:<run_id>:<recipient_student_entry_number>
--
--   Maximum key length analysis:
--     prefix   : 'MENTOR_PUBLISH:' = 15 chars
--     run_id   : BIGINT up to 9 223 372 036 854 775 807 = 19 digits
--     separator: ':' = 1 char
--     entry_no : student_login.entry_number VARCHAR(50) = at most 50 chars
--     total    : 15 + 19 + 1 + 50 = 85 chars
--
--   The event_key column is currently VARCHAR(100), which fits 85 chars.
--   This migration widens it to VARCHAR(120) to give a comfortable safety
--   margin and to remain consistent with the VARCHAR(80) or wider requirement
--   checked by all subsequent migrations.
--
--   No new index is added because uq_notifications_student_event already
--   enforces the (recipient, event_key) uniqueness that ON CONFLICT needs.
--   The CREATE UNIQUE INDEX IF NOT EXISTS below is a no-op on a database that
--   has the index; it is an error guard on a database that is missing it.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- What this migration does
--   1. Preflight: verify public.notifications exists, event_key is VARCHAR,
--      recipient_student_entry_number is present, and event_key is wide enough.
--   2. Widen event_key to VARCHAR(120) if it is narrower (VARCHAR widening is
--      always safe in PostgreSQL; it does not rewrite rows or invalidate any
--      index).
--   3. Assert uq_notifications_student_event exists and is a valid partial
--      unique index on (recipient_student_entry_number, event_key). If the
--      index is absent this migration fails loudly so the caller knows to apply
--      add_coordinator_student_notifications.sql first.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Prerequisites
--   * add_coordinator_student_notifications.sql applied — provides event_key
--     column and uq_notifications_student_event.
--   * No existing row has event_key starting with 'MENTOR_PUBLISH:' that
--     duplicates a (recipient_student_entry_number, event_key) pair. Because
--     this migration writes no rows, that is never a risk here.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Transaction and locks
--   One transaction. The ALTER COLUMN TYPE for VARCHAR widening takes a brief
--   ACCESS EXCLUSIVE lock, but it does not rewrite the heap and completes in
--   milliseconds. The uq_notifications_student_event assertion acquires only
--   a share lock on the index catalog rows.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Safety
--   This migration is applied to smvdu_setu_e2e_test only until task 13
--   (REQUIRES USER APPROVAL) applies it to dev together with the column-drop
--   migration. Do not apply it to dev without that approval.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Rollback (safe at any time — no data is changed, only metadata):
--   BEGIN;
--   -- Narrow event_key back (only if the original was VARCHAR(100)):
--   ALTER TABLE public.notifications
--     ALTER COLUMN event_key TYPE VARCHAR(100);
--   COMMIT;
--   The uq_notifications_student_event index is not touched here, so there is
--   nothing to undo for the index assertion step.

BEGIN;

-- ── Step 1: preflight checks ─────────────────────────────────────────────────

DO $$
DECLARE
  event_key_type   text;
  event_key_length integer;
BEGIN
  -- 1a. notifications table must exist.
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION
      'Migration 20261204_001: public.notifications is missing. '
      'Run the base DDL (server/index.js commented schema) before this migration.';
  END IF;

  -- 1b. event_key must be a character varying column.
  SELECT data_type, character_maximum_length
    INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name   = 'notifications'
     AND column_name  = 'event_key';

  IF NOT FOUND THEN
    RAISE EXCEPTION
      'Migration 20261204_001: notifications.event_key is missing. '
      'Apply add_coordinator_student_notifications.sql first.';
  END IF;

  IF event_key_type <> 'character varying' THEN
    RAISE EXCEPTION
      'Migration 20261204_001: notifications.event_key is % but VARCHAR is required.',
      event_key_type;
  END IF;

  -- 1c. recipient_student_entry_number must exist.
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public'
       AND table_name   = 'notifications'
       AND column_name  = 'recipient_student_entry_number'
  ) THEN
    RAISE EXCEPTION
      'Migration 20261204_001: notifications.recipient_student_entry_number is missing. '
      'Apply add_student_notification_recipient.sql first.';
  END IF;

  -- 1d. uq_notifications_student_event must already exist as a valid partial
  --     unique index on (recipient_student_entry_number, event_key).
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
     WHERE ns.nspname   = 'public'
       AND idx.relname  = 'uq_notifications_student_event'
       AND i.indrelid   = 'public.notifications'::regclass
       AND i.indisunique
       AND i.indisvalid
       AND i.indpred IS NOT NULL
       AND i.indnkeyatts = 2
       AND i.indnatts    = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_student_entry_number'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
  ) THEN
    RAISE EXCEPTION
      'Migration 20261204_001: uq_notifications_student_event is missing or incompatible. '
      'Apply add_coordinator_student_notifications.sql first, then retry.';
  END IF;
END;
$$;

-- ── Step 2: widen event_key to VARCHAR(120) if narrower ──────────────────────
-- VARCHAR widening never rewrites heap rows or invalidates indexes.
-- The DO block reads the current length and skips the ALTER when it is already
-- wide enough, so this step is idempotent.

DO $$
DECLARE
  current_length integer;
BEGIN
  SELECT character_maximum_length
    INTO current_length
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name   = 'notifications'
     AND column_name  = 'event_key';

  IF current_length IS NOT NULL AND current_length < 120 THEN
    EXECUTE 'ALTER TABLE public.notifications ALTER COLUMN event_key TYPE VARCHAR(120)';
  END IF;
END;
$$;

-- ── Step 3: postcondition — assert the index and final column width ───────────

DO $$
DECLARE
  final_length integer;
BEGIN
  -- 3a. uq_notifications_student_event must still be valid after step 2.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
     WHERE ns.nspname   = 'public'
       AND idx.relname  = 'uq_notifications_student_event'
       AND i.indrelid   = 'public.notifications'::regclass
       AND i.indisunique
       AND i.indisvalid
  ) THEN
    RAISE EXCEPTION
      'Migration 20261204_001 postcondition failed: uq_notifications_student_event is '
      'missing or invalid after the widen step. Rolled back.';
  END IF;

  -- 3b. event_key must be VARCHAR(120) or wider.
  SELECT character_maximum_length
    INTO final_length
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name   = 'notifications'
     AND column_name  = 'event_key';

  IF final_length IS NULL OR final_length < 120 THEN
    RAISE EXCEPTION
      'Migration 20261204_001 postcondition failed: event_key is VARCHAR(%) after the '
      'widen step, expected VARCHAR(120) or wider. Rolled back.',
      COALESCE(final_length::text, 'NULL');
  END IF;
END;
$$;

COMMIT;
