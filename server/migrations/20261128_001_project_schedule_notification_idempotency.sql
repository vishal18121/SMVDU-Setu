-- Migration 20261128_001: unique partial index for professor schedule notifications.
--
-- Purpose
--   Creates public.uq_notifications_professor_event on
--   notifications (recipient_professor_id, event_key) WHERE both are NOT NULL.
--   It is the professor-side counterpart of uq_notifications_student_event and
--   makes "one schedule notification per professor per event" a database rule.
--   Required by 20261203_001 (project schedule) before it creates its tables.
--
-- Position in the set (see docs/project-workflow-migration-order.md,
-- "Schedule, panel and Best Project set")
--   1 of 4:  20261128_001, 20261202_001, 20261202_002, 20261203_001.
--   20261129_001_project_schedule_events.sql is RETIRED and is not part of the set.
--
-- Prerequisites (checked below; any failure aborts with no change)
--   * public.notifications with event_key VARCHAR(80) or wider,
--     recipient_professor_id and recipient_student_entry_number.
--   * Valid partial unique index uq_notifications_student_event
--     (add_coordinator_student_notifications.sql).
--   * No duplicate (recipient_professor_id, event_key) pair among existing rows.
--     Duplicates are NOT removed or hidden; the migration aborts and reports them.
--   * If uq_notifications_professor_event already exists it must match exactly.
--
-- Transaction and locks
--   One transaction. SHARE lock on notifications for the whole transaction, so
--   the duplicate check and the index build see the same rows (readers continue,
--   writers wait). No row is read for update, inserted, changed or deleted.
--
-- Idempotency
--   Re-run is a no-op: the index is accepted when it matches and CREATE UNIQUE
--   INDEX IF NOT EXISTS skips it.
--
-- Postcondition (checked before COMMIT; failure rolls everything back)
--   The index exists in public, is valid, unique, partial, on the two columns.
--
-- Rollback (no data is touched; safe at any time):
--   BEGIN;
--   DROP INDEX IF EXISTS public.uq_notifications_professor_event;
--   COMMIT;
--   The application does not use ON CONFLICT on this index, so dropping it only
--   removes the database-level duplicate guard. 20261203_001 refuses to run
--   without it.

BEGIN;

LOCK TABLE public.notifications IN SHARE MODE;

DO $$
DECLARE
  event_key_type text;
  event_key_length integer;
  professor_index_relation_oid oid;
  professor_index_oid oid;
  professor_index_is_exact boolean;
BEGIN
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: public.notifications is missing.';
  END IF;

  SELECT data_type, character_maximum_length
    INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'notifications'
     AND column_name = 'event_key';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: apply add_coordinator_student_notifications.sql first.';
  END IF;
  IF event_key_type <> 'character varying' OR event_key_length < 80 THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: event_key must be VARCHAR(80) or wider; found % (length %).',
      event_key_type, event_key_length;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications'
       AND column_name = 'recipient_professor_id'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications'
       AND column_name = 'recipient_student_entry_number'
  ) THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: recipient columns are missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
     WHERE ns.nspname = 'public'
       AND idx.relname = 'uq_notifications_student_event'
       AND i.indrelid = 'public.notifications'::regclass
       AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL
       AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_student_entry_number'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
       AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()[:space:]]', '', 'g') =
           'recipient_student_entry_numberISNOTNULLANDevent_keyISNOTNULL'
  ) THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: expected student recipient/event_key partial unique index is missing or incompatible; apply add_coordinator_student_notifications.sql first.';
  END IF;

  SELECT idx.oid,
         i.indexrelid,
         (i.indrelid = 'public.notifications'::regclass
          AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL
          AND i.indnkeyatts = 2 AND i.indnatts = 2
          AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_professor_id'
          AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
          AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()[:space:]]', '', 'g') =
              'recipient_professor_idISNOTNULLANDevent_keyISNOTNULL')
    INTO professor_index_relation_oid, professor_index_oid, professor_index_is_exact
    FROM pg_class idx
    JOIN pg_namespace ns ON ns.oid = idx.relnamespace
    LEFT JOIN pg_index i ON i.indexrelid = idx.oid
   WHERE ns.nspname = 'public'
     AND idx.relname = 'uq_notifications_professor_event';

  IF professor_index_relation_oid IS NOT NULL
     AND (professor_index_oid IS NULL OR NOT professor_index_is_exact) THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: uq_notifications_professor_event exists with an incompatible definition.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.notifications
     WHERE recipient_professor_id IS NOT NULL
       AND event_key IS NOT NULL
     GROUP BY recipient_professor_id, event_key
    HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Cannot add project schedule notification idempotency: duplicate professor event keys exist (inspect with: SELECT recipient_professor_id, event_key, COUNT(*) FROM public.notifications WHERE recipient_professor_id IS NOT NULL AND event_key IS NOT NULL GROUP BY 1, 2 HAVING COUNT(*) > 1). Nothing was changed.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_professor_event
  ON public.notifications (recipient_professor_id, event_key)
  WHERE recipient_professor_id IS NOT NULL
    AND event_key IS NOT NULL;

-- Postcondition.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
     WHERE ns.nspname = 'public'
       AND idx.relname = 'uq_notifications_professor_event'
       AND i.indrelid = 'public.notifications'::regclass
       AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL
       AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_professor_id'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
  ) THEN
    RAISE EXCEPTION 'Migration 20261128_001 postcondition failed: uq_notifications_professor_event is missing or invalid. Rolled back.';
  END IF;
END;
$$;

COMMIT;
