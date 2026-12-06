-- Migration 20261202_003: database guard for "at most four ALLOCATED teams
-- per professor per school" on public.project_mentor_assignments.
--
-- Purpose
--   server/projectMentorAllocation.js enforces the cap of four
--   (MAX_TEAMS_PER_PROFESSOR) under advisoryCapacityLock(school). The table has
--   no database-level cap, so direct SQL can store a fifth ALLOCATED row
--   (shown by server/mentorCapGuard.prototype.postgres.test.js, baseline test).
--   This file adds the guard recommended in design.md "Task 12.4
--   Recommendation", Option A:
--     * function public.enforce_project_mentor_max_four_allocated()
--     * trigger  trg_project_mentor_assignments_max_four_allocated
--         BEFORE INSERT OR UPDATE OF status, professor_id, school, FOR EACH ROW
--     * partial index idx_project_mentor_assignments_school_prof_allocated
--         ON (school, professor_id) WHERE status = 'ALLOCATED'
--   The trigger takes pg_advisory_xact_lock(hashtext('project-mentor:' ||
--   school), hashtext('faculty-capacity')), the same key the application takes
--   in advisoryCapacityLock(school). The lock is re-entrant inside one
--   session, so the application, which already holds it, never waits on
--   itself. The trigger then counts the other ALLOCATED rows of the same school
--   and professor (all sessions, published or not) and raises SQLSTATE 23514
--   ('A professor can have at most 4 ALLOCATED teams per school.') when four
--   already exist. WAITLISTED rows and updates that keep the same professor and
--   school on an ALLOCATED row are not counted or checked.
--
-- Isolation assumptions and limits (found in task 12.4)
--   * Correct under READ COMMITTED, the default and the only level the
--     application uses: the count runs as a new statement after the lock, so
--     it sees rows committed by the previous lock holder.
--   * Under REPEATABLE READ or SERIALIZABLE the count uses the transaction
--     snapshot and can miss a concurrent commit (a fifth row was accepted in
--     the prototype). Writers at those levels are not protected.
--   * It enforces only the ceiling of four. Per-professor max_teams below four
--     (project_mentor_faculty_settings) remains an application rule.
--   * Existing rows are not re-validated by a trigger; the preflight below
--     aborts if any school and professor already has more than four.
--   * A superuser or table owner can ALTER TABLE ... DISABLE TRIGGER.
--
-- Preconditions
--   public.project_mentor_assignments exists with columns id (bigint),
--   school (varchar), professor_id (varchar), status (varchar). No school and
--   professor pair has more than four ALLOCATED rows (the migration aborts with
--   counts, and changes nothing). If the function, trigger or index already
--   exists it must be identical to the one defined here (function body,
--   language and return type; trigger table, timing, events, columns and
--   enabled state; index table, columns and predicate); otherwise the
--   migration aborts with the difference. No other trigger on the table is
--   inspected or changed.
--
-- Idempotency
--   Safe to re-run: the function is created with CREATE OR REPLACE only when it
--   is absent or already identical; the trigger is created only when absent;
--   the index uses CREATE INDEX IF NOT EXISTS after verification. A second run
--   changes nothing. No DELETE, no TRUNCATE, no UPDATE, no INSERT: no data is
--   read for change. No object of migrations 20261201_001 to 20261202_002 is
--   touched.
--
-- Maintenance window
--   The migration takes SHARE ROW EXCLUSIVE on project_mentor_assignments for
--   the whole transaction (blocks writes, not reads) so the preflight count
--   cannot be outrun by a concurrent insert. Index build and trigger creation
--   are millisecond-scale for a table of a few hundred rows. Run it when no
--   mentor allocation execution is in progress. This file has not been applied
--   to smvdu_setu_db.
--
-- Backup before applying
--   No data changes, so no data backup is required. Optional schema record:
--   pg_dump --schema-only --table=public.project_mentor_assignments <db>
--
-- Rollback (no data is touched; safe at any time; run in one transaction)
--   BEGIN;
--   DROP TRIGGER IF EXISTS trg_project_mentor_assignments_max_four_allocated
--     ON public.project_mentor_assignments;
--   DROP FUNCTION IF EXISTS public.enforce_project_mentor_max_four_allocated();
--   DROP INDEX IF EXISTS public.idx_project_mentor_assignments_school_prof_allocated;
--   COMMIT;
--   Rollback order across the three files of this change: 003, then 002, then 001.
--   After rollback, direct SQL can again store a fifth ALLOCATED row; the
--   application still enforces the cap.

BEGIN;

LOCK TABLE public.project_mentor_assignments IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  missing text;
  v_groups integer;
  v_worst integer;
  v_body text := $body$
   DECLARE
     v_load integer;
   BEGIN
     IF NEW.status IS DISTINCT FROM 'ALLOCATED' THEN
       RETURN NEW;
     END IF;
     -- An UPDATE that keeps the same professor and school does not add load.
     IF TG_OP = 'UPDATE' AND OLD.status = 'ALLOCATED'
        AND OLD.professor_id IS NOT DISTINCT FROM NEW.professor_id
        AND OLD.school = NEW.school THEN
       RETURN NEW;
     END IF;
     PERFORM pg_advisory_xact_lock(hashtext('project-mentor:' || NEW.school),
                                   hashtext('faculty-capacity'));
     SELECT count(*) INTO v_load
       FROM public.project_mentor_assignments
      WHERE school = NEW.school
        AND professor_id = NEW.professor_id
        AND status = 'ALLOCATED'
        AND id <> NEW.id;
     IF v_load >= 4 THEN
       RAISE EXCEPTION 'A professor can have at most 4 ALLOCATED teams per school.'
         USING ERRCODE = 'check_violation',
               CONSTRAINT = 'project_mentor_assignments_max_four_allocated';
     END IF;
     RETURN NEW;
   END
   $body$;
  fn_oid oid;
  fn_row pg_proc%ROWTYPE;
  trg_row pg_trigger%ROWTYPE;
  trg_cols text[];
  idx_row record;
BEGIN
  IF to_regclass('public.project_mentor_assignments') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261202_003: public.project_mentor_assignments does not exist.';
  END IF;

  SELECT string_agg(req.c, ', ')
    INTO missing
    FROM (VALUES
      ('id', 'bigint'),
      ('school', 'character varying'),
      ('professor_id', 'character varying'),
      ('status', 'character varying')
    ) AS req(c, ty)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_attribute a
      WHERE a.attrelid = 'public.project_mentor_assignments'::regclass
        AND a.attname = req.c
        AND a.attnum > 0 AND NOT a.attisdropped
        AND format_type(a.atttypid, NULL) = req.ty
   );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 20261202_003: missing or differently typed column(s) on project_mentor_assignments: %.', missing;
  END IF;

  -- Existing rows must already respect the cap (the trigger does not re-check them).
  SELECT count(*), COALESCE(max(load), 0)
    INTO v_groups, v_worst
    FROM (
      SELECT count(*) AS load
        FROM public.project_mentor_assignments
       WHERE status = 'ALLOCATED'
       GROUP BY school, professor_id
      HAVING count(*) > 4
    ) over_cap;
  IF v_groups > 0 THEN
    RAISE EXCEPTION 'Migration 20261202_003 paused: % school/professor pair(s) already have more than 4 ALLOCATED rows (highest load %). Resolve them first; nothing was changed.', v_groups, v_worst;
  END IF;

  -- Function: absent, or identical.
  SELECT p.oid INTO fn_oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
   WHERE n.nspname = 'public'
     AND p.proname = 'enforce_project_mentor_max_four_allocated'
     AND p.pronargs = 0;
  IF fn_oid IS NOT NULL THEN
    SELECT * INTO fn_row FROM pg_proc WHERE oid = fn_oid;
    IF fn_row.prorettype <> 'trigger'::regtype
       OR fn_row.prolang <> (SELECT oid FROM pg_language WHERE lanname = 'plpgsql')
       OR fn_row.prosrc IS DISTINCT FROM v_body THEN
      RAISE EXCEPTION 'Migration 20261202_003: function public.enforce_project_mentor_max_four_allocated() exists with a different definition; inspect and reconcile manually.';
    END IF;
  END IF;

  -- Trigger: absent, or identical (row, BEFORE, INSERT OR UPDATE OF status, professor_id, school).
  SELECT t.* INTO trg_row
    FROM pg_trigger t
   WHERE t.tgrelid = 'public.project_mentor_assignments'::regclass
     AND t.tgname = 'trg_project_mentor_assignments_max_four_allocated'
     AND NOT t.tgisinternal;
  IF FOUND THEN
    SELECT array_agg(a.attname::text ORDER BY a.attname)
      INTO trg_cols
      FROM pg_attribute a
     WHERE a.attrelid = trg_row.tgrelid AND a.attnum = ANY (trg_row.tgattr::smallint[]);
    IF trg_row.tgfoid IS DISTINCT FROM fn_oid
       OR trg_row.tgtype <> 23        -- ROW (1) + BEFORE (2) + INSERT (4) + UPDATE (16)
       OR trg_row.tgenabled <> 'O'
       OR trg_row.tgnargs <> 0
       OR trg_row.tgqual IS NOT NULL
       OR trg_row.tgdeferrable
       OR trg_cols IS DISTINCT FROM ARRAY['professor_id', 'school', 'status'] THEN
      RAISE EXCEPTION 'Migration 20261202_003: trigger trg_project_mentor_assignments_max_four_allocated exists with a different definition; inspect and reconcile manually.';
    END IF;
  END IF;

  -- Index lookup in public only (never through search_path).
  SELECT i.indrelid::regclass AS tbl, i.indisunique AS uniq, i.indisvalid AS valid,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum) AS cols,
         regexp_replace(COALESCE(pg_get_expr(i.indpred, i.indrelid), ''), '[()[:space:]]', '', 'g') AS pred
    INTO idx_row
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public' AND c.relname = 'idx_project_mentor_assignments_school_prof_allocated';
  IF FOUND AND (idx_row.tbl IS DISTINCT FROM to_regclass('public.project_mentor_assignments')
                OR idx_row.cols IS DISTINCT FROM ARRAY['school', 'professor_id']
                OR idx_row.uniq
                OR NOT idx_row.valid
                OR idx_row.pred NOT IN ('status::text=''ALLOCATED''::text',
                                        'status=''ALLOCATED''::text',
                                        'status=''ALLOCATED''')) THEN
    RAISE EXCEPTION 'Migration 20261202_003: index idx_project_mentor_assignments_school_prof_allocated exists with an unexpected definition (table %, columns %, unique %, predicate %).', idx_row.tbl, idx_row.cols, idx_row.uniq, idx_row.pred;
  END IF;

  -- Changes: reached only when every existing object was verified identical.
  EXECUTE 'CREATE OR REPLACE FUNCTION public.enforce_project_mentor_max_four_allocated() RETURNS trigger LANGUAGE plpgsql AS '
          || quote_literal(v_body);

  IF trg_row.tgname IS NULL THEN
    EXECUTE 'CREATE TRIGGER trg_project_mentor_assignments_max_four_allocated '
            || 'BEFORE INSERT OR UPDATE OF status, professor_id, school '
            || 'ON public.project_mentor_assignments '
            || 'FOR EACH ROW EXECUTE FUNCTION public.enforce_project_mentor_max_four_allocated()';
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_project_mentor_assignments_school_prof_allocated
  ON public.project_mentor_assignments (school, professor_id)
  WHERE status = 'ALLOCATED';

COMMIT;
