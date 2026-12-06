-- Migration D: Project Form-II group_id type fix and team/session unique index.
--
-- Purpose
--   1. Change public.project_submission_form2.group_id from INTEGER to
--      VARCHAR(64). USER-APPROVED CHANGE. The application builds text group ids
--      such as 'PRJ-2026-001-002' (server/projectMentorAllocation.js, team
--      creation) and inserts them into this column (writeForm2Submission), so
--      against an INTEGER column every Project Form-II insert fails with
--      error 22P02. The unapplied 20261125_001_f03_6_form2_team_workflow.sql
--      defines the column as VARCHAR(64). The dev table has 0 rows.
--   2. Add the database-level duplicate guard for Project Form-II: at most one
--      row per (team_id, academic_session) while team_id is not NULL, with
--      NULL academic_session values treated as EQUAL (NULLS NOT DISTINCT), so
--      two rows for the same team with no session are also rejected. The
--      application maps the resulting 23505 to HTTP 409.
--   team_id (integer) and academic_session (varchar(50)) keep their types;
--   academic_session stays nullable.
--   Requires PostgreSQL 15 or later (NULLS NOT DISTINCT). Verified on
--   PostgreSQL 18.3. The preflight aborts on older servers.
--
-- Preconditions (checked below, abort with an exception otherwise)
--   * public.project_submission_form2 is an existing table with columns
--     team_id and academic_session.
--   * group_id is INTEGER (converted) or already VARCHAR(64) (no-op). Any other
--     type aborts.
--   * When group_id is INTEGER, nothing else depends on it: no view, rule,
--     index, constraint, trigger or extended statistic references the column.
--     Otherwise abort and name the dependent object count.
--   * The server is PostgreSQL 15 or later.
--   * No (team_id, academic_session) pair with non-NULL team_id occurs more
--     than once, treating NULL academic_session values as equal. This
--     replaces the earlier check that skipped NULL sessions, because the new
--     index would reject those duplicates. The abort message reports the
--     number of duplicated pairs, the rows involved, and separately the number
--     of duplicated pairs whose academic_session is NULL.
--   * The index public.uq_project_submission_form2_team_session is looked up
--     in the public namespace through pg_class, pg_namespace and pg_index
--     (never through search_path or pg_temp) and classified into four states:
--       1. ABSENT: no index of that name in public. It is created.
--       2. EXPECTED: valid unique btree index on public.project_submission_form2,
--          key columns exactly (team_id, academic_session), indnatts =
--          indnkeyatts = 2 (no INCLUDE columns), predicate (team_id IS NOT
--          NULL), indnullsnotdistinct = true. Accepted, nothing is changed.
--          Its pg_indexes.indexdef equals
--            CREATE UNIQUE INDEX uq_project_submission_form2_team_session ON public.project_submission_form2 USING btree (team_id, academic_session) NULLS NOT DISTINCT WHERE (team_id IS NOT NULL)
--          or the structural check passes, so whitespace differences cannot
--          cause a false abort.
--       3. LEGACY: identical to EXPECTED except indnullsnotdistinct = false
--          (NULLS DISTINCT; indexdef equals the same text without NULLS NOT
--          DISTINCT, or the structural check passes). It is replaced inside
--          this transaction: the table is locked ACCESS EXCLUSIVE, the
--          verified legacy index is dropped by its exact name, the NULLS NOT
--          DISTINCT index is created, and the result is verified. Any failure
--          rolls the whole migration back and the legacy index is kept.
--       4. Anything else (another table, non-unique, other columns or column
--          order, INCLUDE columns, another predicate, non-btree, invalid):
--          abort with the actual definition.
--     The duplicate check above runs before any change, including in the
--     LEGACY state.
--
-- Idempotency
--   Safe to re-run. The type change runs only while group_id is INTEGER. The
--   index step depends on the classified state: ABSENT creates it, LEGACY
--   replaces it, EXPECTED changes nothing, anything else aborts. After a
--   successful run the index is EXPECTED, so a re-run is a no-op. No rows are
--   inserted, updated or deleted. The conversion USING group_id::text only
--   rewrites the column representation of existing values.
--
-- Locking and state hand-off
--   The migration takes SHARE ROW EXCLUSIVE first, which blocks writes during
--   the preflight but is not enough for DROP INDEX (it needs ACCESS EXCLUSIVE
--   on the table). The LEGACY path therefore runs LOCK TABLE ... IN ACCESS
--   EXCLUSIVE MODE explicitly before the drop. The state classified by the
--   preflight block is passed to the action block with a transaction-local
--   setting (set_config with is_local = true), which disappears at COMMIT or
--   ROLLBACK and cannot leak to other sessions.
--
-- Backup before applying:
--   pg_dump --data-only --table=public.project_submission_form2 <db> > project_submission_form2.bak.sql
--   (psql: \copy public.project_submission_form2 TO 'project_submission_form2.bak.csv' CSV HEADER)
--
-- Rollback (run each part separately, in this order):
--   1. Unique index (this also removes the NULL-session duplicate guard):
--        BEGIN;
--        DROP INDEX public.uq_project_submission_form2_team_session;
--        COMMIT;
--      A database that had the LEGACY (NULLS DISTINCT) index before this
--      migration is left with no index after this step. Recreating the legacy
--      index is optional (it guards only non-NULL academic_session values):
--        CREATE UNIQUE INDEX uq_project_submission_form2_team_session
--          ON public.project_submission_form2 (team_id, academic_session)
--          WHERE team_id IS NOT NULL;
--   2. group_id type. Valid ONLY if every non-NULL group_id is numeric. Check
--      first, and do not run the ALTER when this returns any row:
--        SELECT id, group_id FROM public.project_submission_form2
--         WHERE group_id IS NOT NULL AND group_id !~ '^[0-9]{1,9}$';
--      If the check returns no rows:
--        BEGIN;
--        ALTER TABLE public.project_submission_form2
--          ALTER COLUMN group_id TYPE INTEGER USING group_id::integer;
--        COMMIT;
--      WARNING: rolling the type back without reverting the code means every
--      Project Form-II insert fails again (text group ids cannot be stored).
BEGIN;

LOCK TABLE public.project_submission_form2 IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  table_kind "char";
  group_type text;
  group_attnum smallint;
  dependent_count integer;
  duplicate_pairs integer;
  duplicate_rows integer;
  null_session_pairs integer;
  existing_indexdef text;
  existing_table regclass;
  existing_unique boolean;
  existing_valid boolean;
  existing_nnd boolean;
  existing_natts smallint;
  existing_nkeyatts smallint;
  existing_am text;
  existing_cols text[];
  existing_pred text;
  index_state text := 'ABSENT';
  expected_indexdef text :=
    'CREATE UNIQUE INDEX uq_project_submission_form2_team_session ON public.project_submission_form2 USING btree (team_id, academic_session) NULLS NOT DISTINCT WHERE (team_id IS NOT NULL)';
  legacy_indexdef text :=
    'CREATE UNIQUE INDEX uq_project_submission_form2_team_session ON public.project_submission_form2 USING btree (team_id, academic_session) WHERE (team_id IS NOT NULL)';
BEGIN
  IF current_setting('server_version_num')::integer < 150000 THEN
    RAISE EXCEPTION 'Migration D: PostgreSQL 15 or later is required for NULLS NOT DISTINCT (server_version_num=%).', current_setting('server_version_num');
  END IF;

  SELECT relkind INTO table_kind
    FROM pg_class WHERE oid = to_regclass('public.project_submission_form2');
  IF table_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Migration D: public.project_submission_form2 must be an existing table.';
  END IF;

  IF (SELECT count(*) FROM pg_attribute
       WHERE attrelid = 'public.project_submission_form2'::regclass
         AND attname IN ('team_id', 'academic_session', 'group_id')
         AND NOT attisdropped) <> 3 THEN
    RAISE EXCEPTION 'Migration D: project_submission_form2 must have columns team_id, academic_session and group_id.';
  END IF;

  SELECT a.attnum, format_type(a.atttypid, a.atttypmod)
    INTO group_attnum, group_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.project_submission_form2'::regclass
     AND a.attname = 'group_id' AND NOT a.attisdropped;

  IF group_type NOT IN ('integer', 'character varying(64)') THEN
    RAISE EXCEPTION 'Migration D: project_submission_form2.group_id has unexpected type %, expected integer or character varying(64).', group_type;
  END IF;

  IF group_type = 'integer' THEN
    -- Anything other than the column default depends on the column type.
    SELECT count(*) INTO dependent_count
      FROM pg_depend d
     WHERE d.refclassid = 'pg_class'::regclass
       AND d.refobjid = 'public.project_submission_form2'::regclass
       AND d.refobjsubid = group_attnum
       AND d.classid <> 'pg_attrdef'::regclass;

    IF dependent_count > 0 THEN
      RAISE EXCEPTION 'Migration D: % object(s) (view, rule, index, constraint, trigger or statistics) depend on project_submission_form2.group_id; resolve them before changing its type.', dependent_count;
    END IF;

    IF EXISTS (
      SELECT 1 FROM pg_index i
       WHERE i.indrelid = 'public.project_submission_form2'::regclass
         AND group_attnum = ANY (i.indkey::smallint[])
    ) THEN
      RAISE EXCEPTION 'Migration D: an index on project_submission_form2 uses group_id; resolve it before changing its type.';
    END IF;
  END IF;

  -- NULL-aware: GROUP BY puts NULL academic_session values in one group, which
  -- matches NULLS NOT DISTINCT.
  SELECT count(*), COALESCE(sum(c), 0),
         count(*) FILTER (WHERE academic_session IS NULL)
    INTO duplicate_pairs, duplicate_rows, null_session_pairs
    FROM (
      SELECT academic_session, count(*) AS c
        FROM public.project_submission_form2
       WHERE team_id IS NOT NULL
       GROUP BY team_id, academic_session
      HAVING count(*) > 1
    ) dup;
  IF duplicate_pairs > 0 THEN
    RAISE EXCEPTION 'Migration D: % duplicated (team_id, academic_session) pair(s) covering % row(s) in project_submission_form2 (NULL academic_session treated as equal; % of the pair(s) have a NULL academic_session); resolve them manually before adding the unique index.', duplicate_pairs, duplicate_rows, null_session_pairs;
  END IF;

  SELECT i.indrelid::regclass, i.indisunique, i.indisvalid, i.indnullsnotdistinct,
         i.indnatts, i.indnkeyatts, am.amname,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum),
         pg_get_expr(i.indpred, i.indrelid),
         x.indexdef
    INTO existing_table, existing_unique, existing_valid, existing_nnd,
         existing_natts, existing_nkeyatts, existing_am,
         existing_cols, existing_pred, existing_indexdef
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_am am ON am.oid = c.relam
    LEFT JOIN pg_indexes x ON x.schemaname = n.nspname AND x.indexname = c.relname
   WHERE n.nspname = 'public'
     AND c.relname = 'uq_project_submission_form2_team_session';
  IF FOUND THEN
    IF existing_table IS DISTINCT FROM 'public.project_submission_form2'::regclass THEN
      RAISE EXCEPTION 'Migration D: index public.uq_project_submission_form2_team_session exists on a different table (%): %', existing_table, existing_indexdef;
    END IF;
    -- Shared by EXPECTED and LEGACY; they differ only in indnullsnotdistinct.
    IF NOT (existing_unique IS TRUE
            AND existing_valid IS TRUE
            AND existing_am = 'btree'
            AND existing_natts = 2
            AND existing_nkeyatts = 2
            AND (existing_indexdef IN (expected_indexdef, legacy_indexdef)
                 OR (existing_cols = ARRAY['team_id', 'academic_session']
                     AND existing_pred = '(team_id IS NOT NULL)'))) THEN
      RAISE EXCEPTION 'Migration D: index uq_project_submission_form2_team_session exists with an unexpected definition (unique=%, valid=%, access method=%, natts=%, nkeyatts=%): %', existing_unique, existing_valid, existing_am, existing_natts, existing_nkeyatts, existing_indexdef;
    END IF;
    IF existing_nnd THEN
      index_state := 'EXPECTED';
    ELSE
      index_state := 'LEGACY';
    END IF;
  END IF;

  PERFORM set_config('smvdu.migration_d_index_state', index_state, true);
END $$;

DO $$
BEGIN
  IF (SELECT format_type(a.atttypid, a.atttypmod)
        FROM pg_attribute a
       WHERE a.attrelid = 'public.project_submission_form2'::regclass
         AND a.attname = 'group_id' AND NOT a.attisdropped) = 'integer' THEN
    ALTER TABLE public.project_submission_form2
      ALTER COLUMN group_id TYPE VARCHAR(64) USING group_id::text;
  END IF;
END $$;

DO $$
DECLARE
  index_state text := current_setting('smvdu.migration_d_index_state', true);
  v_table regclass;
  v_unique boolean;
  v_valid boolean;
  v_nnd boolean;
  v_natts smallint;
  v_nkeyatts smallint;
  v_am text;
  v_cols text[];
  v_pred text;
BEGIN
  IF index_state IS NULL OR index_state NOT IN ('ABSENT', 'EXPECTED', 'LEGACY') THEN
    RAISE EXCEPTION 'Migration D: unknown index state %.', COALESCE(index_state, '(unset)');
  END IF;

  IF index_state = 'LEGACY' THEN
    -- DROP INDEX needs ACCESS EXCLUSIVE on the table; the migration-level lock
    -- is only SHARE ROW EXCLUSIVE. The duplicate check already passed.
    LOCK TABLE public.project_submission_form2 IN ACCESS EXCLUSIVE MODE;
    DROP INDEX public.uq_project_submission_form2_team_session;
    index_state := 'ABSENT';
  END IF;

  IF index_state = 'ABSENT' THEN
    CREATE UNIQUE INDEX uq_project_submission_form2_team_session
      ON public.project_submission_form2 (team_id, academic_session) NULLS NOT DISTINCT
      WHERE team_id IS NOT NULL;
  END IF;

  SELECT i.indrelid::regclass, i.indisunique, i.indisvalid, i.indnullsnotdistinct,
         i.indnatts, i.indnkeyatts, am.amname,
         (SELECT array_agg(a.attname::text ORDER BY k.ord)
            FROM unnest(i.indkey::smallint[]) WITH ORDINALITY AS k(attnum, ord)
            JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum),
         pg_get_expr(i.indpred, i.indrelid)
    INTO v_table, v_unique, v_valid, v_nnd, v_natts, v_nkeyatts, v_am, v_cols, v_pred
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_index i ON i.indexrelid = c.oid
    JOIN pg_am am ON am.oid = c.relam
   WHERE n.nspname = 'public'
     AND c.relname = 'uq_project_submission_form2_team_session';
  IF NOT FOUND
     OR v_table IS DISTINCT FROM 'public.project_submission_form2'::regclass
     OR v_unique IS NOT TRUE
     OR v_valid IS NOT TRUE
     OR v_nnd IS NOT TRUE
     OR v_am IS DISTINCT FROM 'btree'
     OR v_natts IS DISTINCT FROM 2
     OR v_nkeyatts IS DISTINCT FROM 2
     OR v_cols IS DISTINCT FROM ARRAY['team_id', 'academic_session']
     OR v_pred IS DISTINCT FROM '(team_id IS NOT NULL)' THEN
    RAISE EXCEPTION 'Migration D: index uq_project_submission_form2_team_session does not have the expected definition after the migration (unique=%, valid=%, nulls_not_distinct=%, access method=%, natts=%, nkeyatts=%, columns=%, predicate=%).', v_unique, v_valid, v_nnd, v_am, v_natts, v_nkeyatts, v_cols, v_pred;
  END IF;
END $$;

COMMIT;
