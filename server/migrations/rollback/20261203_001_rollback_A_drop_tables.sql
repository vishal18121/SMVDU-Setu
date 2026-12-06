-- Rollback A for 20261203_001_project_schedule_five_events.sql:
-- the schedule tables did NOT exist before the migration (the dev database).
-- Rollback order for the set: 20261203_001, 20261202_002, 20261202_001, 20261128_001.
-- Not a migration: do not add to the run order.
--
-- BEFORE running when rows exist (psql):
--   \copy public.project_schedule TO 'project_schedule.bak.csv' CSV HEADER
--   \copy public.project_schedule_events TO 'project_schedule_events.bak.csv' CSV HEADER
-- The guard refuses while any schedule row exists: delete or archive rows
-- deliberately first. Notifications already sent (event_key like
-- 'PROJECT_SCHEDULE_EVENT:%') are not removed. While the tables are absent every
-- /project-schedule route answers 503 SCHEMA_MIGRATION_PENDING.
--
-- Apply: psql <db> -v ON_ERROR_STOP=1 -f server/migrations/rollback/20261203_001_rollback_A_drop_tables.sql
BEGIN;

DO $rb$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_schedule)
     OR EXISTS (SELECT 1 FROM public.project_schedule_events) THEN
    RAISE EXCEPTION 'Rollback refused: schedule rows exist. Back them up and remove them deliberately first.';
  END IF;
END
$rb$;

DROP TABLE public.project_schedule_events;
DROP TABLE public.project_schedule;

COMMIT;
