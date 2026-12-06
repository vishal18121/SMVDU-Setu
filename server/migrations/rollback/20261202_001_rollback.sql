-- Rollback for 20261202_001_project_panel_team_assignments.sql.
-- Rollback order for the set: 20261203_001, 20261202_002, 20261202_001, 20261128_001.
-- Not a migration: do not add to the run order.
--
-- BEFORE running (psql), back up the snapshot data and the flags:
--   \copy public.project_panel_team_assignments TO 'ppta.bak.csv' CSV HEADER
--   \copy public.project_panel_team_assignment_members TO 'pptam.bak.csv' CSV HEADER
--   \copy (SELECT id, status, project_team_allocation_enabled FROM public.project_panel_batches) TO 'ppb_flags.bak.csv' CSV HEADER
--
-- Part 1 (below, active): guarded rollback. It refuses when a non-DRAFT batch is
-- team-enabled or has snapshot rows, because dropping the snapshot tables would
-- discard that batch's only team record. It clears the flag on every flagged
-- batch (those batches are then read through project_panel_students, which this
-- migration never changes), drops the index and both snapshot tables, and KEEPS
-- the column, because server/panelManagement.js selects it.
-- WARNING: with the tables dropped, Project panel generation and team reads fail
-- with 42P01 until the code is reverted or the migration is applied again.
--
-- Part 2 (commented): drop the column too. Only for restoring the exact pre-migration
-- schema together with the pre-migration application code (which does not select
-- the column). It refuses if any batch is still flagged.
--
-- Apply: psql <db> -v ON_ERROR_STOP=1 -f server/migrations/rollback/20261202_001_rollback.sql
BEGIN;

DO $rb$
BEGIN
  IF EXISTS (SELECT 1 FROM public.project_panel_batches
              WHERE status <> 'DRAFT' AND project_team_allocation_enabled)
     OR EXISTS (SELECT 1 FROM public.project_panel_team_assignments a
                  JOIN public.project_panel_batches b ON b.id = a.batch_id
                 WHERE b.status <> 'DRAFT') THEN
    RAISE EXCEPTION 'Rollback refused: a non-DRAFT batch uses team snapshots.';
  END IF;
END
$rb$;

UPDATE public.project_panel_batches
   SET project_team_allocation_enabled = FALSE
 WHERE project_team_allocation_enabled;

DROP INDEX IF EXISTS public.idx_project_panel_team_assignments_team;
DROP TABLE IF EXISTS public.project_panel_team_assignment_members;
DROP TABLE IF EXISTS public.project_panel_team_assignments;

COMMIT;

-- Part 2 (run separately, only with the pre-migration application code):
-- BEGIN;
-- DO $rb2$
-- BEGIN
--   IF EXISTS (SELECT 1 FROM public.project_panel_batches WHERE project_team_allocation_enabled) THEN
--     RAISE EXCEPTION 'Rollback refused: a batch is still team-enabled.';
--   END IF;
-- END
-- $rb2$;
-- ALTER TABLE public.project_panel_batches DROP COLUMN project_team_allocation_enabled;
-- COMMIT;
