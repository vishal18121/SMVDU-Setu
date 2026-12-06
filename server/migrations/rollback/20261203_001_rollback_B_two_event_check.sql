-- Rollback B for 20261203_001_project_schedule_five_events.sql:
-- the tables already existed in the old two-event shape before the migration
-- (test databases). Restores the two-event CHECK and removes the unique constraint.
-- Not a migration: do not add to the run order.
--
-- Refuses when any row uses one of the three newer event types.
-- After this rollback the five-event routes fail again for the three new types.
--
-- Apply: psql <db> -v ON_ERROR_STOP=1 -f server/migrations/rollback/20261203_001_rollback_B_two_event_check.sql
BEGIN;

DO $rb$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_schedule_events
              WHERE event_type NOT IN ('MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT')) THEN
    RAISE EXCEPTION 'Rollback refused: rows use the three new event types.';
  END IF;
END
$rb$;

ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_one_per_type;
ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_event_type_check;
ALTER TABLE public.project_schedule_events ADD CONSTRAINT project_schedule_events_event_type_check
  CHECK (event_type IN ('MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT'));

COMMIT;
