-- Rollback for 20261202_002_best_project_selections.sql.
-- Rollback order for the set: 20261203_001, 20261202_002, 20261202_001, 20261128_001.
-- Not a migration: do not add to the run order.
--
-- BEFORE running when rows exist (psql):
--   \copy public.project_best_project_sets TO 'pbps.bak.csv' CSV HEADER
--   \copy public.project_best_project_selections TO 'pbpsel.bak.csv' CSV HEADER
-- With rows present, the guard below refuses unless the operator confirms the
-- backup by uncommenting the SET LOCAL line (same transaction).
-- Notifications already sent (type BEST_PROJECTS_SELECTED) are not removed.
-- After the tables are dropped every route in server/bestProjects.js answers 503
-- until the migration is applied again.
--
-- Apply: psql <db> -v ON_ERROR_STOP=1 -f server/migrations/rollback/20261202_002_rollback.sql
BEGIN;

-- SET LOCAL migration.confirm_best_project_backup = 'yes';  -- only after the backup above

DO $rb$
BEGIN
  IF (EXISTS (SELECT 1 FROM public.project_best_project_selections)
      OR EXISTS (SELECT 1 FROM public.project_best_project_sets))
     AND current_setting('migration.confirm_best_project_backup', true)
         IS DISTINCT FROM 'yes' THEN
    RAISE EXCEPTION 'Rollback refused: Best Project rows exist and no backup is confirmed.';
  END IF;
END
$rb$;

DROP INDEX IF EXISTS public.idx_project_best_project_selections_team;
DROP TABLE IF EXISTS public.project_best_project_selections;
DROP TABLE IF EXISTS public.project_best_project_sets;

COMMIT;
