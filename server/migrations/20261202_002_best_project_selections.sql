-- Migration 20261202_002: Best Project selection tables (re-runnable).
--
-- SUPERSEDES server/migrations/20261130_001_best_project_selections.sql
-- (that file aborts when either table already exists; it stays on disk
-- unchanged and must not be applied together with this one).
--
-- Purpose
--   Create public.project_best_project_sets and
--   public.project_best_project_selections, used by server/bestProjects.js.
--   Neither table exists on smvdu_setu_db or smvdu_setu_e2e_test (measured
--   read-only, design.md "Task 1 Findings"). Without them every Best Project
--   route fails with 42P01 and the application answers 503.
--   Form-I is matched on project_submission_form1.session_year (INTEGER).
--   The preflight does NOT require a project_submission_form1.academic_session
--   column: smvdu_setu_db has none, and the code no longer reads one.
--
-- Position in the set (docs/project-workflow-migration-order.md, "Schedule, panel and
--   Best Project set"): 3 of 4. Independent of 20261202_001 and 20261203_001.
--
-- Scoping, revision checks and replacement (what the schema gives the code)
--   * Scope: every row is keyed by (school, academic_session); a coordinator can only
--     reach rows of the school and session the application passes in.
--   * Revision check: project_best_project_sets.revision (BIGINT, > 0) is read FOR
--     UPDATE and compared with expectedRevision before a write; a mismatch is a
--     409 in the application, so two coordinators cannot overwrite each other.
--   * Replacement: the whole selected set is replaced in one transaction (delete of
--     the selections of the set, insert of the new team ids, revision + 1). The
--     composite primary key rejects a team listed twice in one set.
--   * Team deletion: selections reference project_mentor_teams ON DELETE RESTRICT,
--     so a selected team cannot disappear silently.
--
-- Contract to code (server/bestProjects.js)
--   project_best_project_sets
--     school VARCHAR(100) NOT NULL          :127-129 (read), :186-188 (locked read), :204-211 (upsert)
--     academic_session INTEGER NOT NULL     same statements; CHECK 2000..2099
--                                           matches isSession() at :3-6
--     revision BIGINT NOT NULL DEFAULT 1    read :127-129 (GET), :186-188 (PUT); first
--                                           insert uses literal 1 at :207;
--                                           increment at :208 (revision + 1);
--                                           CHECK (revision > 0) keeps it positive
--     updated_by VARCHAR(10) NOT NULL       written at :206-210 with
--                                           professorId; FK professor_login
--     updated_at TIMESTAMPTZ NOT NULL       written NOW() at :207, :210
--     PRIMARY KEY (school, academic_session)
--                                           ON CONFLICT (school, academic_session)
--                                           at :207
--   project_best_project_selections
--     school, academic_session              reads at :132-134, :191-193,
--                                           delete :215-217, insert :221-224, student
--                                           join :280-282
--     team_id BIGINT NOT NULL -> project_mentor_teams(id)
--                                           selected at :132, :191, inserted :221-224,
--                                           joined at the student route (team.id = selection.team_id)
--     PRIMARY KEY (school, academic_session, team_id)
--                                           the request rejects duplicate team ids
--                                           (parseTeamIds :68) and the whole set
--                                           is deleted before insert (:215-217)
--     FOREIGN KEY (school, academic_session) -> sets ON DELETE CASCADE
--                                           the set row is upserted at :204-211
--                                           before the selections are inserted
--   index idx_project_best_project_selections_team ON selections (team_id)
--                                           join on team_id in the student route
--   No schema change is needed for the optional expectedRevision compare
--   (UR-6): it reads the revision already returned by :186-188.
--
-- Other relations read by the same routes (verified by the preflight)
--   project_submission_form1 (team_id, session_year INTEGER,
--   project_title, description, submission_status), project_mentor_teams
--   (id, group_id, school, academic_session), project_mentor_team_members
--   (team_id, entry_number, student_name, member_order),
--   project_mentor_assignments (id, run_id, team_id, school, academic_session,
--   professor_id, status), project_mentor_allocation_runs (id), mentor_table
--   (professor_id, professor_name), professor_role_assignments, student_login
--   (entry_number, school, year), notifications (notification_id, event_key
--   VARCHAR >= 80 because the key is 'BEST_PROJECT:' + 64 hex = 77 characters)
--   and the partial unique index uq_notifications_student_event used by the
--   ON CONFLICT clause at :237-240.
--
-- Preconditions
--   Relations, columns, types and keys listed above (the same checks as
--   20261130_001, plus the mentor and notification columns the routes use).
--   If either Best Project table or the index already exists, its columns,
--   types, nullability, revision default, primary key, foreign keys and checks
--   must match the contract; otherwise the migration aborts with the
--   difference. A selections table without its sets table aborts.
--
-- Idempotency
--   Safe to re-run: CREATE TABLE IF NOT EXISTS and CREATE INDEX IF NOT EXISTS
--   after the preflight verified any existing object. No DELETE, no TRUNCATE,
--   no UPDATE, no INSERT: no data is read or changed. No object of migrations
--   20261201_001 to 20261201_004 is touched.
--
-- Maintenance window
--   Creating the two tables and their foreign keys takes brief SHARE ROW
--   EXCLUSIVE locks on project_mentor_teams and professor_login. Run it when
--   no mentor-team writes are in progress. This file has not been applied to
--   smvdu_setu_db.
--
-- Backup before applying (psql). The tables do not exist on a first run, so
-- these \copy commands apply only when re-running on a database that has them:
--   \copy public.project_best_project_sets TO 'pbps.bak.csv' CSV HEADER
--   \copy public.project_best_project_selections TO 'pbpsel.bak.csv' CSV HEADER
--
-- Rollback (separate review; run in this order)
--   1. COPY backup as above (required when rows exist).
--   2. Guarded rollback. It refuses while any selection or set row exists,
--      unless the operator confirms the backup in the same transaction:
--        BEGIN;
--        SET LOCAL migration.confirm_best_project_backup = 'yes';  -- only after step 1
--        DO $rb$
--        BEGIN
--          IF (EXISTS (SELECT 1 FROM public.project_best_project_selections)
--              OR EXISTS (SELECT 1 FROM public.project_best_project_sets))
--             AND current_setting('migration.confirm_best_project_backup', true)
--                 IS DISTINCT FROM 'yes' THEN
--            RAISE EXCEPTION 'Rollback refused: Best Project rows exist and no backup is confirmed.';
--          END IF;
--        END
--        $rb$;
--        DROP INDEX IF EXISTS public.idx_project_best_project_selections_team;
--        DROP TABLE IF EXISTS public.project_best_project_selections;
--        DROP TABLE IF EXISTS public.project_best_project_sets;
--        COMMIT;
--      Notifications already sent (type BEST_PROJECTS_SELECTED) are not
--      removed. After the tables are dropped, every route in
--      server/bestProjects.js answers 503 until the migration is applied again.

BEGIN;

DO $$
DECLARE
  missing text;
  event_key_type text;
  event_key_length integer;
BEGIN
  IF to_regclass('public.professor_role_assignments') IS NULL OR
     to_regclass('public.professor_login') IS NULL OR
     to_regclass('public.student_login') IS NULL OR
     to_regclass('public.project_mentor_teams') IS NULL OR
     to_regclass('public.project_mentor_team_members') IS NULL OR
     to_regclass('public.project_submission_form1') IS NULL OR
     to_regclass('public.project_mentor_allocation_runs') IS NULL OR
     to_regclass('public.project_mentor_assignments') IS NULL OR
     to_regclass('public.mentor_table') IS NULL OR
     to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261202_002: Best Project requires existing coordinator, student, Form-I, team, mentor-allocation, mentor and notification relations.';
  END IF;

  -- Required columns used by the routes: table, column, type (NULL = any).
  SELECT string_agg(req.t || '.' || req.c, ', ')
    INTO missing
    FROM (VALUES
      ('project_mentor_teams', 'id', 'bigint'),
      ('project_mentor_teams', 'group_id', NULL),
      ('project_mentor_teams', 'school', 'character varying'),
      ('project_mentor_teams', 'academic_session', 'integer'),
      ('project_submission_form1', 'team_id', 'bigint'),
      ('project_submission_form1', 'session_year', 'integer'),
      ('project_submission_form1', 'project_title', NULL),
      ('project_submission_form1', 'description', NULL),
      ('project_submission_form1', 'submission_status', NULL),
      ('project_mentor_team_members', 'team_id', NULL),
      ('project_mentor_team_members', 'entry_number', NULL),
      ('project_mentor_team_members', 'student_name', NULL),
      ('project_mentor_team_members', 'member_order', NULL),
      ('project_mentor_allocation_runs', 'id', NULL),
      ('project_mentor_assignments', 'id', NULL),
      ('project_mentor_assignments', 'run_id', NULL),
      ('project_mentor_assignments', 'team_id', NULL),
      ('project_mentor_assignments', 'school', NULL),
      ('project_mentor_assignments', 'academic_session', NULL),
      ('project_mentor_assignments', 'professor_id', NULL),
      ('project_mentor_assignments', 'status', NULL),
      ('mentor_table', 'professor_id', NULL),
      ('mentor_table', 'professor_name', NULL),
      ('professor_login', 'professor_id', 'character varying'),
      ('professor_role_assignments', 'professor_id', NULL),
      ('professor_role_assignments', 'school', NULL),
      ('professor_role_assignments', 'role_code', NULL),
      ('professor_role_assignments', 'is_active', NULL),
      ('professor_role_assignments', 'session_year', NULL),
      ('student_login', 'entry_number', NULL),
      ('student_login', 'school', NULL),
      ('student_login', 'year', NULL),
      ('notifications', 'notification_id', NULL),
      ('notifications', 'recipient_student_entry_number', NULL),
      ('notifications', 'notification_type', NULL),
      ('notifications', 'title', NULL),
      ('notifications', 'message', NULL),
      ('notifications', 'related_role', NULL),
      ('notifications', 'sender_professor_id', NULL),
      ('notifications', 'event_key', 'character varying')
    ) AS req(t, c, ty)
   WHERE NOT EXISTS (
     SELECT 1
       FROM pg_attribute a
      WHERE a.attrelid = to_regclass('public.' || req.t)
        AND a.attname = req.c
        AND a.attnum > 0 AND NOT a.attisdropped
        AND (req.ty IS NULL OR format_type(a.atttypid, NULL) = req.ty)
   );
  IF missing IS NOT NULL THEN
    RAISE EXCEPTION 'Migration 20261202_002: missing or differently typed column(s): %.', missing;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_teams'
       AND column_name = 'school' AND data_type = 'character varying'
  ) THEN
    RAISE EXCEPTION 'Migration 20261202_002: project_mentor_teams.school must be VARCHAR.';
  END IF;

  -- Foreign-key targets: single-column unique keys.
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.project_mentor_teams'::regclass AND c.contype IN ('p','u')
       AND cardinality(c.conkey) = 1
       AND EXISTS (SELECT 1 FROM unnest(c.conkey) AS key(attnum)
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum
                   WHERE a.attname = 'id')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.professor_login'::regclass AND c.contype IN ('p','u')
       AND cardinality(c.conkey) = 1
       AND EXISTS (SELECT 1 FROM unnest(c.conkey) AS key(attnum)
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum
                   WHERE a.attname = 'professor_id')
  ) THEN
    RAISE EXCEPTION 'Migration 20261202_002: requires unique project_mentor_teams.id and professor_login.professor_id foreign-key targets.';
  END IF;

  SELECT data_type, character_maximum_length INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'event_key';
  IF event_key_type <> 'character varying' OR event_key_length IS NULL OR event_key_length < 80 THEN
    RAISE EXCEPTION 'Migration 20261202_002: notifications.event_key must be VARCHAR(80) or wider.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
      JOIN pg_namespace ns ON ns.oid = idx.relnamespace
     WHERE i.indrelid = 'public.notifications'::regclass
       AND ns.nspname = 'public'
       AND idx.relname = 'uq_notifications_student_event'
       AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL
       AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_student_entry_number'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
       AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()[:space:]]', '', 'g') =
           'recipient_student_entry_numberISNOTNULLANDevent_keyISNOTNULL'
  ) THEN
    RAISE EXCEPTION 'Migration 20261202_002: requires uq_notifications_student_event for retry-safe student notices.';
  END IF;
END
$$;

-- Verify any existing Best Project object against the contract.
DO $$
DECLARE
  sets_exists boolean := to_regclass('public.project_best_project_sets') IS NOT NULL;
  sel_exists boolean := to_regclass('public.project_best_project_selections') IS NOT NULL;
  actual text[];
  expected text[];
  revision_default text;
  idx_table regclass;
  idx_cols text[];
  idx_unique boolean;
BEGIN
  IF sel_exists AND NOT sets_exists THEN
    RAISE EXCEPTION 'Migration 20261202_002: project_best_project_selections exists without project_best_project_sets; inspect and reconcile manually.';
  END IF;

  IF sets_exists THEN
    SELECT array_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attname)
      INTO actual
      FROM pg_attribute a
     WHERE a.attrelid = 'public.project_best_project_sets'::regclass
       AND a.attnum > 0 AND NOT a.attisdropped;
    expected := ARRAY[
      'academic_session:integer:true', 'revision:bigint:true',
      'school:character varying(100):true',
      'updated_at:timestamp with time zone:true',
      'updated_by:character varying(10):true'];
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Migration 20261202_002: project_best_project_sets columns differ from the contract. Found: %.', actual;
    END IF;

    SELECT pg_get_expr(d.adbin, d.adrelid) INTO revision_default
      FROM pg_attrdef d
      JOIN pg_attribute a ON a.attrelid = d.adrelid AND a.attnum = d.adnum
     WHERE d.adrelid = 'public.project_best_project_sets'::regclass AND a.attname = 'revision';
    IF revision_default IS DISTINCT FROM '1' THEN
      RAISE EXCEPTION 'Migration 20261202_002: project_best_project_sets.revision default is %, expected 1.', revision_default;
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
                         || '>' || replace(c.confrelid::regclass::text, 'public.', '') || '(' ||
                         (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)
                         || ')' || c.confdeltype::text
                    ELSE regexp_replace(pg_get_constraintdef(c.oid), '[()\s]', '', 'g')
               END AS sig
          FROM pg_constraint c
         WHERE c.conrelid = 'public.project_best_project_sets'::regclass
           AND c.contype <> 'n'
      ) s;
    expected := ARRAY[
      'c:CHECKacademic_session>=2000ANDacademic_session<=2099',
      'c:CHECKrevision>0',
      'f:updated_by>professor_login(professor_id)r',
      'p:academic_session,school'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261202_002: project_best_project_sets constraints differ from the contract. Found: %.', actual;
    END IF;
  END IF;

  IF sel_exists THEN
    SELECT array_agg(a.attname::text || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text ORDER BY a.attname)
      INTO actual
      FROM pg_attribute a
     WHERE a.attrelid = 'public.project_best_project_selections'::regclass
       AND a.attnum > 0 AND NOT a.attisdropped;
    expected := ARRAY[
      'academic_session:integer:true', 'school:character varying(100):true',
      'team_id:bigint:true'];
    IF actual IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'Migration 20261202_002: project_best_project_selections columns differ from the contract. Found: %.', actual;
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
                         || '>' || replace(c.confrelid::regclass::text, 'public.', '') || '(' ||
                         (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                            FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                            JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)
                         || ')' || c.confdeltype::text
                    ELSE regexp_replace(pg_get_constraintdef(c.oid), '[()\s]', '', 'g')
               END AS sig
          FROM pg_constraint c
         WHERE c.conrelid = 'public.project_best_project_selections'::regclass
           AND c.contype <> 'n'
      ) s;
    expected := ARRAY[
      'f:school,academic_session>project_best_project_sets(school,academic_session)c',
      'f:team_id>project_mentor_teams(id)r',
      'p:academic_session,school,team_id'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261202_002: project_best_project_selections constraints differ from the contract. Found: %.', actual;
    END IF;
  END IF;

  -- Index lookup in public only (never through search_path).
  SELECT i.indrelid::regclass, i.indisunique,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum)
    INTO idx_table, idx_unique, idx_cols
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public' AND c.relname = 'idx_project_best_project_selections_team';
  IF FOUND AND (idx_table IS DISTINCT FROM to_regclass('public.project_best_project_selections')
                OR idx_cols IS DISTINCT FROM ARRAY['team_id']
                OR idx_unique) THEN
    RAISE EXCEPTION 'Migration 20261202_002: index idx_project_best_project_selections_team exists with an unexpected definition (table %, columns %, unique %).', idx_table, idx_cols, idx_unique;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.project_best_project_sets (
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL CHECK (academic_session BETWEEN 2000 AND 2099),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (school, academic_session)
);

CREATE TABLE IF NOT EXISTS public.project_best_project_selections (
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL,
  team_id BIGINT NOT NULL REFERENCES public.project_mentor_teams(id) ON DELETE RESTRICT,
  PRIMARY KEY (school, academic_session, team_id),
  FOREIGN KEY (school, academic_session)
    REFERENCES public.project_best_project_sets(school, academic_session) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_project_best_project_selections_team
  ON public.project_best_project_selections (team_id);

-- Postcondition (failure rolls the migration back).
DO $$
BEGIN
  IF to_regclass('public.project_best_project_sets') IS NULL
     OR to_regclass('public.project_best_project_selections') IS NULL
     OR to_regclass('public.idx_project_best_project_selections_team') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261202_002 postcondition failed: a Best Project table or the index is missing. Rolled back.';
  END IF;
  IF (SELECT COUNT(*) FROM pg_constraint
       WHERE conrelid = 'public.project_best_project_selections'::regclass AND contype = 'f') <> 2
     OR (SELECT COUNT(*) FROM pg_constraint
          WHERE conrelid = 'public.project_best_project_sets'::regclass AND contype = 'p') <> 1 THEN
    RAISE EXCEPTION 'Migration 20261202_002 postcondition failed: keys differ from the contract. Rolled back.';
  END IF;
END
$$;

COMMIT;
