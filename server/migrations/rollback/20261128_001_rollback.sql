-- Rollback for 20261128_001_project_schedule_notification_idempotency.sql.
-- Rollback order for the set: 20261203_001, 20261202_002, 20261202_001, 20261128_001.
-- No row is touched. Safe at any time. Not a migration: do not add to the run order.
--
-- Apply: psql <db> -v ON_ERROR_STOP=1 -f server/migrations/rollback/20261128_001_rollback.sql
BEGIN;

DROP INDEX IF EXISTS public.uq_notifications_professor_event;

DO $$
BEGIN
  IF to_regclass('public.uq_notifications_professor_event') IS NOT NULL THEN
    RAISE EXCEPTION 'Rollback 20261128_001 failed: the index still exists.';
  END IF;
END
$$;

COMMIT;
