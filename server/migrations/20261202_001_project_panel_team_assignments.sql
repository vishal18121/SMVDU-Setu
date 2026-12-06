-- Migration 20261202_001: Project panel team assignment snapshots (re-runnable).
--
-- SUPERSEDES server/migrations/20261124_001_f03_3_project_panel_team_assignments.sql
-- (that file is not idempotent and aborts on legacy drafts; it stays on disk
-- unchanged and must not be applied together with this one).
--
-- Purpose
--   1. Add project_panel_batches.project_team_allocation_enabled
--      (BOOLEAN NOT NULL DEFAULT FALSE). server/panelManagement.js:158 selects
--      it and :632-634 inserts it; without it Project panel reads and
--      generation fail with 42703.
--   2. Create public.project_panel_team_assignments and
--      public.project_panel_team_assignment_members, written by
--      server/panelManagement.js:665-677 and read at :196-209 and :288-326.
--   3. Backfill team snapshots for DRAFT Project batches whose students can be
--      fully mapped to teams, and mark only those batches team-enabled.
--
-- Position in the set (docs/project-workflow-migration-order.md, "Schedule, panel and
--   Best Project set"): 2 of 4. It is independent of 20261203_001; either order works.
--   Run it after 20261128_001 only because the documented order is lexical.
--
-- Batch classes and the approved policy (spec evaluation-allocation-management-v1
--   design.md "Predicted outcome of 20261202_001 on dev"; spec
--   student-coordinator-workflow-stabilization-v1: "id 1 EMPTY, id 2 LEGACY")
--   LEGACY    (student rows, no team mapping): untouched, flag stays FALSE.
--   EMPTY     (no student rows): flag set TRUE, no snapshot rows. This is the only
--             change this file makes to an existing row, and it changes only the
--             new column of the EMPTY draft batch (dev: batch id 1).
--   BACKFILL  (every student mapped to a valid submitted team): snapshot written.
--   Anything else aborts. No mapping is ever invented.
--
-- Legacy DRAFT batches (USER DECISION)
--   A DRAFT batch that has student rows in project_panel_students but none of
--   those students belongs to a submitted team (no mapping at all) is a LEGACY
--   batch. It is NOT aborted on, NOT modified, gets no snapshot rows and keeps
--   project_team_allocation_enabled = FALSE. The migration reports the number
--   of legacy batches and student rows with RAISE NOTICE. The application
--   reads such batches through project_panel_students
--   (server/panelManagement.js:245-248, :799).
--   A batch with only a PARTIAL mapping, or any split or malformed team
--   (team size outside 1 to 3, not exactly one Form-1 submission, a member
--   missing from the batch, members on different panels), still aborts the
--   whole migration with counts. A DRAFT batch with zero student rows is
--   marked team-enabled with no snapshot rows.
--   FINALIZED batches are never touched.
--
-- Preconditions (checked below, abort with an exception otherwise)
--   * Tables exist: project_panel_batches, project_panels,
--     project_panel_members, project_panel_students, panel_allocation_files,
--     project_mentor_teams, project_mentor_team_members,
--     project_submission_form1.
--   * Columns: project_panel_batches (id, school, session_year varchar,
--     status), project_panels (id, batch_id, panel_number, panel_name),
--     project_panel_members.is_chair, project_panel_students (id, batch_id,
--     panel_id, entry_number), project_panel_batches.allocation_file_id,
--     project_mentor_teams (id, group_id, school, academic_session integer),
--     project_mentor_team_members (id, team_id, entry_number, student_name,
--     member_order), project_submission_form1 (team_id, session_year integer).
--   * project_panels has a unique key on exactly (id, batch_id), needed by the
--     composite foreign key.
--   * Every project_panel_batches.session_year is four digits.
--   * If project_team_allocation_enabled exists it is boolean NOT NULL.
--   * If either snapshot table or the index already exists, its columns,
--     types, nullability, primary key, unique keys, foreign keys and checks
--     must match the contract below exactly; otherwise abort with the
--     difference. A members table without its assignments table aborts.
--
-- Table contract
--   project_panel_team_assignments
--     batch_id BIGINT NOT NULL -> project_panel_batches(id) ON DELETE CASCADE
--     panel_id BIGINT NOT NULL
--     team_id  BIGINT NOT NULL -> project_mentor_teams(id) ON DELETE RESTRICT
--     team_order INTEGER NOT NULL CHECK (team_order > 0)
--     PRIMARY KEY (batch_id, team_id); UNIQUE (panel_id, team_order);
--     UNIQUE (batch_id, panel_id, team_id);
--     FOREIGN KEY (panel_id, batch_id) -> project_panels(id, batch_id) CASCADE
--   project_panel_team_assignment_members
--     batch_id, panel_id, team_id BIGINT NOT NULL
--     entry_number VARCHAR(20) NOT NULL, student_name VARCHAR(150) NOT NULL
--     member_order INTEGER NOT NULL CHECK (member_order > 0)
--     PRIMARY KEY (batch_id, team_id, entry_number);
--     UNIQUE (batch_id, entry_number); UNIQUE (batch_id, team_id, member_order);
--     FOREIGN KEY (batch_id, panel_id, team_id)
--       -> project_panel_team_assignments(batch_id, panel_id, team_id) CASCADE
--   index idx_project_panel_team_assignments_team ON assignments (team_id)
--
-- Idempotency
--   Safe to re-run. ADD COLUMN, CREATE TABLE and CREATE INDEX use IF NOT
--   EXISTS after the preflight verified any existing object. The backfill only
--   looks at DRAFT batches with project_team_allocation_enabled = FALSE and
--   inserts with ON CONFLICT DO NOTHING, so after a successful run a re-run
--   changes nothing. Legacy batches stay legacy on every run. No DELETE, no
--   TRUNCATE, no UPDATE without WHERE. No object of migrations 20261201_001 to
--   20261201_004 is changed.
--
-- Maintenance window
--   Schedule a write-free window. The migration takes ACCESS EXCLUSIVE on
--   project_panel_batches and SHARE ROW EXCLUSIVE on the other source tables,
--   but it does NOT take the application Form-1 eligibility advisory lock, so
--   application Form-1 and panel writes must be stopped for the whole run.
--   Take and verify a database backup first, and run it on a restored copy
--   before approval. This file has not been applied to smvdu_setu_db.
--
-- Backup before applying (psql):
--   \copy public.project_panel_batches TO 'project_panel_batches.bak.csv' CSV HEADER
--   \copy public.project_panel_students TO 'project_panel_students.bak.csv' CSV HEADER
--
-- Rollback (run each part separately, in this order; needs a separate review)
--   1. Backup the snapshot data:
--        \copy public.project_panel_team_assignments TO 'ppta.bak.csv' CSV HEADER
--        \copy public.project_panel_team_assignment_members TO 'pptam.bak.csv' CSV HEADER
--        \copy (SELECT id, status, project_team_allocation_enabled FROM public.project_panel_batches) TO 'ppb_flags.bak.csv' CSV HEADER
--   2. Guarded rollback. Refuses when a non-DRAFT batch is team-enabled or has
--      snapshot rows, because dropping the tables would discard its only team
--      record:
--        BEGIN;
--        DO $rb$
--        BEGIN
--          IF EXISTS (SELECT 1 FROM public.project_panel_batches
--                      WHERE status <> 'DRAFT' AND project_team_allocation_enabled)
--             OR EXISTS (SELECT 1 FROM public.project_panel_team_assignments a
--                          JOIN public.project_panel_batches b ON b.id = a.batch_id
--                         WHERE b.status <> 'DRAFT') THEN
--            RAISE EXCEPTION 'Rollback refused: a non-DRAFT batch uses team snapshots.';
--          END IF;
--        END
--        $rb$;
--        UPDATE public.project_panel_batches
--           SET project_team_allocation_enabled = FALSE
--         WHERE project_team_allocation_enabled;
--        DROP INDEX IF EXISTS public.idx_project_panel_team_assignments_team;
--        DROP TABLE IF EXISTS public.project_panel_team_assignment_members;
--        DROP TABLE IF EXISTS public.project_panel_team_assignments;
--        COMMIT;
--      The column project_team_allocation_enabled is kept on purpose:
--      server/panelManagement.js:158 selects it. The student rows in
--      project_panel_students are never changed by this migration, so draft
--      batches stay readable through them. WARNING: with the tables dropped,
--      project panel generation (:665) and team reads fail with 42P01 until
--      the code is reverted or the migration is applied again.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.project_panel_batches') IS NULL
     OR to_regclass('public.project_panels') IS NULL
     OR to_regclass('public.project_panel_members') IS NULL
     OR to_regclass('public.project_panel_students') IS NULL
     OR to_regclass('public.panel_allocation_files') IS NULL
     OR to_regclass('public.project_mentor_teams') IS NULL
     OR to_regclass('public.project_mentor_team_members') IS NULL
     OR to_regclass('public.project_submission_form1') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261202_001: the Project panel, panel_allocation_files, Project mentor-team and project_submission_form1 tables must exist.';
  END IF;

  LOCK TABLE public.project_panel_batches IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE public.project_panels, public.project_panel_members,
             public.project_panel_students, public.project_mentor_teams,
             public.project_mentor_team_members, public.project_submission_form1
    IN SHARE ROW EXCLUSIVE MODE;
END
$$;

DO $$
DECLARE
  missing text;
  bad_year integer;
  flag_type text;
  flag_notnull boolean;
  has_unique boolean;
  assignments_exists boolean := to_regclass('public.project_panel_team_assignments') IS NOT NULL;
  members_exists boolean := to_regclass('public.project_panel_team_assignment_members') IS NOT NULL;
  actual text[];
  expected text[];
  idx_table regclass;
  idx_cols text[];
  idx_unique boolean;
BEGIN
  -- Required source columns: table.column:type
  SELECT string_agg(req.t || '.' || req.c || ' (' || req.ty || ')', ', ')
    INTO missing
    FROM (VALUES
      ('project_panel_batches', 'id', 'bigint'),
      ('project_panel_batches', 'school', 'character varying'),
      ('project_panel_batches', 'session_year', 'character varying'),
      ('project_panel_batches', 'status', 'character varying'),
      ('project_panel_batches', 'allocation_file_id', 'bigint'),
      ('project_panels', 'id', 'bigint'),
      ('project_panels', 'batch_id', 'bigint'),
      ('project_panels', 'panel_number', 'integer'),
      ('project_panels', 'panel_name', 'character varying'),
      ('project_panel_members', 'is_chair', 'boolean'),
      ('project_panel_students', 'id', 'bigint'),
      ('project_panel_students', 'batch_id', 'bigint'),
      ('project_panel_students', 'panel_id', 'bigint'),
      ('project_panel_students', 'entry_number', 'character varying'),
      ('project_mentor_teams', 'id', 'bigint'),
      ('project_mentor_teams', 'group_id', 'character varying'),
      ('project_mentor_teams', 'school', 'character varying'),
      ('project_mentor_teams', 'academic_session', 'integer'),
      ('project_mentor_team_members', 'id', 'bigint'),
      ('project_mentor_team_members', 'team_id', 'bigint'),
      ('project_mentor_team_members', 'entry_number', 'character varying'),
      ('project_mentor_team_members', 'student_name', 'character varying'),
      ('project_mentor_team_members', 'member_order', 'integer'),
      ('project_submission_form1', 'team_id', NULL),
      ('project_submission_form1', 'session_year', 'integer')
    ) AS req(t, c, ty)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.' || req.t)
        AND a.attname = req.c
        AND NOT a.attisdropped
        AND (req.ty IS NULL OR format_type(a.atttypid, NULL) = req.ty)
   );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 20261202_001: missing or differently typed source column(s): %.', missing;
  END IF;

  -- Composite FK target: a unique key on exactly (id, batch_id).
  SELECT EXISTS (
    SELECT 1
      FROM pg_index i
     WHERE i.indrelid = 'public.project_panels'::regclass
       AND i.indisunique AND i.indisvalid
       AND i.indpred IS NULL AND i.indexprs IS NULL
       AND i.indnatts = 2
       AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
              FROM pg_attribute a
             WHERE a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey::smallint[]))
           = ARRAY['batch_id', 'id']
  ) INTO has_unique;
  IF NOT has_unique THEN
    RAISE EXCEPTION 'Migration 20261202_001: project_panels needs a unique key on (id, batch_id).';
  END IF;

  SELECT count(*) INTO bad_year
    FROM public.project_panel_batches
   WHERE session_year !~ '^[0-9]{4}$';
  IF bad_year > 0 THEN
    RAISE EXCEPTION 'Migration 20261202_001: % project_panel_batches row(s) have a session_year that is not four digits.', bad_year;
  END IF;

  SELECT format_type(a.atttypid, a.atttypmod), a.attnotnull
    INTO flag_type, flag_notnull
    FROM pg_attribute a
   WHERE a.attrelid = 'public.project_panel_batches'::regclass
     AND a.attname = 'project_team_allocation_enabled' AND NOT a.attisdropped;
  IF FOUND AND (flag_type <> 'boolean' OR flag_notnull IS NOT TRUE) THEN
    RAISE EXCEPTION 'Migration 20261202_001: project_team_allocation_enabled exists as % (not null: %), expected boolean NOT NULL.', flag_type, flag_notnull;
  END IF;

  IF members_exists AND NOT assignments_exists THEN
    RAISE EXCEPTION 'Migration 20261202_001: project_panel_team_assignment_members exists without project_panel_team_assignments.';
  END IF;

  IF assignments_exists THEN
    SELECT array_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attname)
      INTO actual
      FROM pg_attribute a
     WHERE a.attrelid = 'public.project_panel_team_assignments'::regclass
       AND a.attnum > 0 AND NOT a.attisdropped;
    expected := ARRAY[
      'batch_id:bigint:true', 'panel_id:bigint:true', 'team_id:bigint:true',
      'team_order:integer:true'];
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Migration 20261202_001: project_panel_team_assignments columns differ from the contract. Found: %.', actual;
    END IF;

    SELECT array_agg(sig ORDER BY sig) INTO actual
      FROM (
        SELECT c.contype::text || ':' ||
               CASE WHEN c.contype IN ('p', 'u')
                    THEN (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname)
                            FROM pg_attribute a
                           WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
                    WHEN c.contype = 'f'
                    THEN (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
                         || '>' || c.confrelid::regclass::text || '(' ||
                         (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)
                         || ')' || c.confdeltype::text
                    ELSE regexp_replace(pg_get_constraintdef(c.oid), '[()\s]', '', 'g')
               END AS sig
          FROM pg_constraint c
         WHERE c.conrelid = 'public.project_panel_team_assignments'::regclass
           AND c.contype <> 'n'
      ) s;
    expected := ARRAY[
      'c:CHECKteam_order>0',
      'f:batch_id>project_panel_batches(id)c',
      'f:panel_id,batch_id>project_panels(id,batch_id)c',
      'f:team_id>project_mentor_teams(id)r',
      'p:batch_id,team_id',
      'u:batch_id,panel_id,team_id',
      'u:panel_id,team_order'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261202_001: project_panel_team_assignments constraints differ from the contract. Found: %.', actual;
    END IF;
  END IF;

  IF members_exists THEN
    SELECT array_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attname)
      INTO actual
      FROM pg_attribute a
     WHERE a.attrelid = 'public.project_panel_team_assignment_members'::regclass
       AND a.attnum > 0 AND NOT a.attisdropped;
    expected := ARRAY[
      'batch_id:bigint:true', 'entry_number:character varying(20):true',
      'member_order:integer:true', 'panel_id:bigint:true',
      'student_name:character varying(150):true', 'team_id:bigint:true'];
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Migration 20261202_001: project_panel_team_assignment_members columns differ from the contract. Found: %.', actual;
    END IF;

    SELECT array_agg(sig ORDER BY sig) INTO actual
      FROM (
        SELECT c.contype::text || ':' ||
               CASE WHEN c.contype IN ('p', 'u')
                    THEN (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname)
                            FROM pg_attribute a
                           WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
                    WHEN c.contype = 'f'
                    THEN (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
                         || '>' || c.confrelid::regclass::text || '(' ||
                         (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)
                         || ')' || c.confdeltype::text
                    ELSE regexp_replace(pg_get_constraintdef(c.oid), '[()\s]', '', 'g')
               END AS sig
          FROM pg_constraint c
         WHERE c.conrelid = 'public.project_panel_team_assignment_members'::regclass
           AND c.contype <> 'n'
      ) s;
    expected := ARRAY[
      'c:CHECKmember_order>0',
      'f:batch_id,panel_id,team_id>project_panel_team_assignments(batch_id,panel_id,team_id)c',
      'p:batch_id,entry_number,team_id',
      'u:batch_id,entry_number',
      'u:batch_id,member_order,team_id'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261202_001: project_panel_team_assignment_members constraints differ from the contract. Found: %.', actual;
    END IF;
  END IF;

  -- Index name lookup in public only (never through search_path).
  SELECT i.indrelid::regclass, i.indisunique,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
    INTO idx_table, idx_unique, idx_cols
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public' AND c.relname = 'idx_project_panel_team_assignments_team';
  IF FOUND AND (idx_table IS DISTINCT FROM to_regclass('public.project_panel_team_assignments')
                OR idx_cols IS DISTINCT FROM ARRAY['team_id']
                OR idx_unique) THEN
    RAISE EXCEPTION 'Migration 20261202_001: index idx_project_panel_team_assignments_team exists with an unexpected definition (table %, columns %, unique %).', idx_table, idx_cols, idx_unique;
  END IF;
END
$$;

ALTER TABLE public.project_panel_batches
  ADD COLUMN IF NOT EXISTS project_team_allocation_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.project_panel_team_assignments (
  batch_id BIGINT NOT NULL
    REFERENCES public.project_panel_batches(id) ON DELETE CASCADE,
  panel_id BIGINT NOT NULL,
  team_id BIGINT NOT NULL
    REFERENCES public.project_mentor_teams(id) ON DELETE RESTRICT,
  team_order INTEGER NOT NULL CHECK (team_order > 0),
  PRIMARY KEY (batch_id, team_id),
  UNIQUE (panel_id, team_order),
  UNIQUE (batch_id, panel_id, team_id),
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.project_panels(id, batch_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.project_panel_team_assignment_members (
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  team_id BIGINT NOT NULL,
  entry_number VARCHAR(20) NOT NULL,
  student_name VARCHAR(150) NOT NULL,
  member_order INTEGER NOT NULL CHECK (member_order > 0),
  PRIMARY KEY (batch_id, team_id, entry_number),
  UNIQUE (batch_id, entry_number),
  UNIQUE (batch_id, team_id, member_order),
  FOREIGN KEY (batch_id, panel_id, team_id)
    REFERENCES public.project_panel_team_assignments(batch_id, panel_id, team_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_panel_team_assignments_team
  ON public.project_panel_team_assignments (team_id);

-- Classify DRAFT batches that are not yet team-enabled.
--   EMPTY     no student rows: marked team-enabled, no snapshot rows.
--   LEGACY    student rows, none mapped to a submitted team: left untouched.
--   BACKFILL  every student mapped, every team valid: snapshot is written.
--   MALFORMED anything else (partial mapping, split or malformed team): abort.
DO $$
DECLARE
  malformed_batches integer;
  malformed_invalid_teams integer;
  malformed_unmapped integer;
  malformed_ids text;
  legacy_batches integer;
  legacy_students integer;
  backfill_batches integer;
  empty_batches integer;
  finalized_untouched integer;
BEGIN
  CREATE TEMP TABLE migration_20261202_batch_class (
    batch_id BIGINT PRIMARY KEY,
    student_rows INTEGER NOT NULL,
    mapped_students INTEGER NOT NULL,
    invalid_teams INTEGER NOT NULL,
    class TEXT NOT NULL
  ) ON COMMIT DROP;

  INSERT INTO pg_temp.migration_20261202_batch_class
    (batch_id, student_rows, mapped_students, invalid_teams, class)
  WITH batches AS (
    SELECT id, school, session_year
      FROM public.project_panel_batches
     WHERE status = 'DRAFT' AND NOT project_team_allocation_enabled
  ), students AS (
    SELECT s.batch_id, s.entry_number, s.panel_id
      FROM public.project_panel_students s
      JOIN batches b ON b.id = s.batch_id
  ), submitted AS (
    SELECT team_id, session_year, COUNT(*)::integer AS submission_count
      FROM public.project_submission_form1
     WHERE team_id IS NOT NULL
     GROUP BY team_id, session_year
  ), team_rows AS (
    SELECT b.id AS batch_id, t.id AS team_id, m.entry_number,
           sub.submission_count,
           COUNT(*) OVER (PARTITION BY b.id, t.id) AS member_count
      FROM batches b
      JOIN public.project_mentor_teams t
        ON t.school = b.school AND t.academic_session = b.session_year::integer
      JOIN submitted sub
        ON sub.team_id = t.id AND sub.session_year = b.session_year::integer
      JOIN public.project_mentor_team_members m ON m.team_id = t.id
  ), team_checks AS (
    SELECT r.batch_id, r.team_id,
           MAX(r.member_count) AS member_count,
           MAX(r.submission_count) AS submission_count,
           COUNT(s.entry_number) AS assigned_count,
           COUNT(DISTINCT s.panel_id) AS panel_count
      FROM team_rows r
      LEFT JOIN students s
        ON s.batch_id = r.batch_id AND s.entry_number = r.entry_number
     GROUP BY r.batch_id, r.team_id
    HAVING COUNT(s.entry_number) > 0
  ), totals AS (
    SELECT b.id AS batch_id,
           (SELECT COUNT(*) FROM students s WHERE s.batch_id = b.id)::integer AS student_rows,
           (SELECT COALESCE(SUM(c.assigned_count), 0) FROM team_checks c WHERE c.batch_id = b.id)::integer AS mapped_students,
           (SELECT COUNT(*) FROM team_checks c
             WHERE c.batch_id = b.id
               AND (c.submission_count <> 1
                    OR c.member_count NOT BETWEEN 1 AND 3
                    OR c.assigned_count <> c.member_count
                    OR c.panel_count <> 1))::integer AS invalid_teams
      FROM batches b
  )
  SELECT batch_id, student_rows, mapped_students, invalid_teams,
         CASE
           WHEN student_rows = 0 THEN 'EMPTY'
           WHEN mapped_students = 0 THEN 'LEGACY'
           WHEN invalid_teams = 0 AND mapped_students = student_rows THEN 'BACKFILL'
           ELSE 'MALFORMED'
         END
    FROM totals;

  SELECT COUNT(*), COALESCE(SUM(invalid_teams), 0),
         COALESCE(SUM(student_rows - mapped_students), 0),
         string_agg(batch_id::text, ',' ORDER BY batch_id)
    INTO malformed_batches, malformed_invalid_teams, malformed_unmapped, malformed_ids
    FROM pg_temp.migration_20261202_batch_class
   WHERE class = 'MALFORMED';
  IF malformed_batches > 0 THEN
    RAISE EXCEPTION 'Migration 20261202_001 paused: % DRAFT Project batch(es) (ids %) are partially mapped or have split, missing, extra, duplicate-submission or malformed teams (% invalid team(s), % student row(s) not mapped to a team). Reconcile the draft manually before retrying.', malformed_batches, malformed_ids, malformed_invalid_teams, malformed_unmapped;
  END IF;

  SELECT COUNT(*), COALESCE(SUM(student_rows), 0)
    INTO legacy_batches, legacy_students
    FROM pg_temp.migration_20261202_batch_class WHERE class = 'LEGACY';
  SELECT COUNT(*) INTO backfill_batches FROM pg_temp.migration_20261202_batch_class WHERE class = 'BACKFILL';
  SELECT COUNT(*) INTO empty_batches FROM pg_temp.migration_20261202_batch_class WHERE class = 'EMPTY';
  SELECT COUNT(*) INTO finalized_untouched
    FROM public.project_panel_batches
   WHERE status <> 'DRAFT' AND NOT project_team_allocation_enabled;

  RAISE NOTICE 'Migration 20261202_001: % legacy DRAFT batch(es) with % student row(s) and no team mapping are left unchanged (project_team_allocation_enabled stays FALSE).', legacy_batches, legacy_students;
  RAISE NOTICE 'Migration 20261202_001: % DRAFT batch(es) will be backfilled, % empty DRAFT batch(es) will be marked team-enabled, % non-DRAFT batch(es) are untouched.', backfill_batches, empty_batches, finalized_untouched;
END
$$;

INSERT INTO public.project_panel_team_assignments (batch_id, panel_id, team_id, team_order)
SELECT grouped.batch_id, grouped.panel_id, grouped.team_id,
       ROW_NUMBER() OVER (PARTITION BY grouped.batch_id, grouped.panel_id
                          ORDER BY grouped.group_id, grouped.team_id)::integer
  FROM (
    SELECT assigned.batch_id, MIN(assigned.panel_id) AS panel_id,
           team.id AS team_id, team.group_id
      FROM pg_temp.migration_20261202_batch_class cls
      JOIN public.project_panel_batches batch ON batch.id = cls.batch_id
      JOIN public.project_mentor_teams team
        ON team.school = batch.school AND team.academic_session = batch.session_year::integer
      JOIN public.project_submission_form1 submission
        ON submission.team_id = team.id AND submission.session_year = batch.session_year::integer
      JOIN public.project_mentor_team_members member ON member.team_id = team.id
      JOIN public.project_panel_students assigned
        ON assigned.batch_id = batch.id AND assigned.entry_number = member.entry_number
     WHERE cls.class = 'BACKFILL' AND batch.status = 'DRAFT'
     GROUP BY assigned.batch_id, team.id, team.group_id
  ) grouped
ON CONFLICT DO NOTHING;

INSERT INTO public.project_panel_team_assignment_members
  (batch_id, panel_id, team_id, entry_number, student_name, member_order)
SELECT assignment.batch_id, assignment.panel_id, assignment.team_id,
       member.entry_number, member.student_name, member.member_order
  FROM public.project_panel_team_assignments assignment
  JOIN pg_temp.migration_20261202_batch_class cls
    ON cls.batch_id = assignment.batch_id AND cls.class = 'BACKFILL'
  JOIN public.project_mentor_team_members member ON member.team_id = assignment.team_id
ON CONFLICT DO NOTHING;

-- Verify every backfilled batch before any flag is set: the snapshot members
-- and the student rows must be the same set on the same panels.
DO $$
DECLARE
  inconsistent integer;
BEGIN
  SELECT COUNT(*) INTO inconsistent
    FROM pg_temp.migration_20261202_batch_class cls
   WHERE cls.class = 'BACKFILL'
     AND (
       EXISTS (
         SELECT 1
           FROM public.project_panel_students s
           LEFT JOIN public.project_panel_team_assignment_members m
             ON m.batch_id = s.batch_id AND m.panel_id = s.panel_id
            AND m.entry_number = s.entry_number
          WHERE s.batch_id = cls.batch_id AND m.entry_number IS NULL
       )
       OR EXISTS (
         SELECT 1
           FROM public.project_panel_team_assignment_members m
           LEFT JOIN public.project_panel_students s
             ON s.batch_id = m.batch_id AND s.panel_id = m.panel_id
            AND s.entry_number = m.entry_number
          WHERE m.batch_id = cls.batch_id AND s.id IS NULL
       )
     );
  IF inconsistent > 0 THEN
    RAISE EXCEPTION 'Migration 20261202_001: % backfilled batch(es) have snapshot rows that do not match project_panel_students; nothing was applied.', inconsistent;
  END IF;
END
$$;

UPDATE public.project_panel_batches batch
   SET project_team_allocation_enabled = TRUE
 WHERE batch.status = 'DRAFT'
   AND NOT batch.project_team_allocation_enabled
   AND batch.id IN (
     SELECT cls.batch_id
       FROM pg_temp.migration_20261202_batch_class cls
      WHERE cls.class IN ('BACKFILL', 'EMPTY')
   );

-- Postcondition (any failure rolls the whole migration back).
DO $$
DECLARE
  bad integer;
BEGIN
  IF to_regclass('public.project_panel_team_assignments') IS NULL
     OR to_regclass('public.project_panel_team_assignment_members') IS NULL
     OR to_regclass('public.idx_project_panel_team_assignments_team') IS NULL
     OR NOT EXISTS (
       SELECT 1 FROM pg_attribute a
        WHERE a.attrelid = 'public.project_panel_batches'::regclass
          AND a.attname = 'project_team_allocation_enabled'
          AND NOT a.attisdropped AND a.attnotnull
          AND format_type(a.atttypid, a.atttypmod) = 'boolean') THEN
    RAISE EXCEPTION 'Migration 20261202_001 postcondition failed: a snapshot table, the index or the flag column is missing. Rolled back.';
  END IF;

  -- A batch left with the flag FALSE (legacy batches) has no snapshot rows: nothing was invented for it.
  SELECT COUNT(*) INTO bad
    FROM public.project_panel_batches b
   WHERE NOT b.project_team_allocation_enabled
     AND (EXISTS (SELECT 1 FROM public.project_panel_team_assignments a WHERE a.batch_id = b.id)
          OR EXISTS (SELECT 1 FROM public.project_panel_team_assignment_members m WHERE m.batch_id = b.id));
  IF bad > 0 THEN
    RAISE EXCEPTION 'Migration 20261202_001 postcondition failed: % unflagged batch(es) have snapshot rows. Rolled back.', bad;
  END IF;

  -- Non-DRAFT batches are never classified, so the flag statement above cannot reach them
  -- (its WHERE clause requires status = 'DRAFT').
END
$$;

COMMIT;
