-- Migration 20261203_001: Project schedule (Key Dates) schema, five events, one row per event.
--
-- This file is the single schedule migration. It REPLACES the retired
-- 20261129_001_project_schedule_events.sql.retired (which created the two tables
-- with a two-event CHECK and could not be re-run) and the earlier, narrower
-- version of this file (which only widened the CHECK). It works in three states:
--   * both tables absent        -> creates them with the final contract;
--   * both tables present in the old two-event shape (for example created by
--     the retired file on a test database) -> upgrades them in place;
--   * both tables present in the final shape -> no change (re-run).
-- Any other state aborts with a message and changes nothing.
--
-- Contract to code (server/projectSchedule.js)
--   project_schedule: id, coordinator_id -> professor_login, school, year
--     (2000..2099), title, description, status DRAFT|PUBLISHED, created_at,
--     updated_at, published_at; UNIQUE (school, year) named
--     project_schedule_one_per_school_year (the route maps its 23505 to 409).
--   project_schedule_events: id, schedule_id -> project_schedule ON DELETE
--     CASCADE, event_type (five values below), event_name, description,
--     start_date, end_date (end >= start), status, created_at, updated_at,
--     published_at; UNIQUE (schedule_id, event_type) named
--     project_schedule_events_one_per_type, which is the ON CONFLICT target of
--     PUT /project-schedule/:scheduleId/events/by-type/:eventType (upsert by
--     event type, replaces a changed date, one row per event).
--   Event types: REGISTRATION_TEAMS_MENTOR_PREFERENCES, MENTOR_ALLOCATION,
--     PROPOSAL_SYNOPSIS_SUBMISSION, MID_SEMESTER_PRESENTATION_I,
--     FINAL_PRESENTATION_II_REPORT.
--   Notifications are keyed 'PROJECT_SCHEDULE_EVENT:<event id>' (at most 80
--   characters) and are inserted, rewritten and deleted by the application;
--   this migration neither reads nor writes notifications.
--
-- Prerequisites (checked below, abort with no change otherwise)
--   * 20261128_001_project_schedule_notification_idempotency.sql applied
--     (uq_notifications_professor_event and uq_notifications_student_event).
--   * professor_login (professor_id VARCHAR, unique), student_login
--     (entry_number, school, year), professor_role_assignments (professor_id,
--     school, role_code, is_active BOOLEAN, session_year), notifications
--     (event_key VARCHAR(80)+, recipient columns, content columns).
--   * Existing schedule tables, if any, match the contract (columns, types,
--     keys, foreign keys, constraint names) and hold no duplicate
--     (schedule_id, event_type) and no unknown event type. Offending rows are
--     reported, never deleted, merged or skipped.
--
-- Transaction and locks
--   One transaction. When the tables exist they are locked ACCESS EXCLUSIVE for
--   the transaction (dev: tables are absent, so nothing is locked). No existing
--   row is updated, deleted or converted; the upgrade only replaces the CHECK
--   on event_type with a wider one and adds the unique constraint.
--
-- Idempotency
--   Second run: preflight passes, every object is already final, nothing is
--   altered, postcondition passes.
--
-- Postcondition (checked before COMMIT; failure rolls everything back)
--   Both tables match the contract exactly: columns, primary keys, unique
--   keys by name, foreign keys with delete rules, constraint names, the
--   five-event CHECK, and the two indexes.
--
-- Backup before applying to a database that already has schedule tables:
--   \copy public.project_schedule TO 'project_schedule.bak.csv' CSV HEADER
--   \copy public.project_schedule_events TO 'project_schedule_events.bak.csv' CSV HEADER
--
-- Rollback (separate review; choose by the state BEFORE this migration ran)
--   A. The tables did not exist before (the dev database). Refuses while any
--      row exists, so no schedule data can be dropped by accident:
--        BEGIN;
--        DO $rb$
--        BEGIN
--          IF EXISTS (SELECT 1 FROM public.project_schedule)
--             OR EXISTS (SELECT 1 FROM public.project_schedule_events) THEN
--            RAISE EXCEPTION 'Rollback refused: schedule rows exist. Back them up and remove them deliberately first.';
--          END IF;
--        END
--        $rb$;
--        DROP TABLE public.project_schedule_events;
--        DROP TABLE public.project_schedule;
--        COMMIT;
--      Notifications already sent for schedule events (event_key
--      'PROJECT_SCHEDULE_EVENT:%') are not removed. While the tables are
--      absent every /project-schedule route answers 503 SCHEMA_MIGRATION_PENDING.
--   B. The tables existed in the two-event shape before (test databases).
--      Refuses when a row uses one of the three new types:
--        BEGIN;
--        DO $rb$
--        BEGIN
--          IF EXISTS (SELECT 1 FROM public.project_schedule_events
--                      WHERE event_type NOT IN ('MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT')) THEN
--            RAISE EXCEPTION 'Rollback refused: rows use the three new event types.';
--          END IF;
--        END
--        $rb$;
--        ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_one_per_type;
--        ALTER TABLE public.project_schedule_events DROP CONSTRAINT project_schedule_events_event_type_check;
--        ALTER TABLE public.project_schedule_events ADD CONSTRAINT project_schedule_events_event_type_check
--          CHECK (event_type IN ('MID_SEMESTER_PRESENTATION_I', 'FINAL_PRESENTATION_II_REPORT'));
--        COMMIT;
--      After B the five-event routes fail again for the three new types.

BEGIN;

-- Helpers live in pg_temp and are dropped before COMMIT.
CREATE FUNCTION pg_temp.col_sig(rel regclass) RETURNS text[]
LANGUAGE sql AS $f$
  SELECT array_agg(s ORDER BY s) FROM (
    SELECT a.attname::text || ':' || format_type(a.atttypid, a.atttypmod) || ':' || a.attnotnull::text AS s
      FROM pg_attribute a
     WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped
  ) q
$f$;

CREATE FUNCTION pg_temp.con_sig(rel regclass) RETURNS text[]
LANGUAGE sql AS $f$
  SELECT array_agg(sig ORDER BY sig) FROM (
    SELECT CASE c.contype
      WHEN 'p' THEN 'p:' || (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname)
                               FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
      WHEN 'u' THEN 'u:' || c.conname || ':' || (SELECT string_agg(a.attname::text, ',' ORDER BY a.attname)
                               FROM pg_attribute a WHERE a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey))
      WHEN 'f' THEN 'f:' || (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                               FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ord)
                               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
                    || '>' || replace(c.confrelid::regclass::text, 'public.', '') || '('
                    || (SELECT string_agg(a.attname::text, ',' ORDER BY k.ord)
                          FROM unnest(c.confkey) WITH ORDINALITY k(attnum, ord)
                          JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.attnum)
                    || ')' || c.confdeltype::text
      WHEN 'c' THEN 'c:' || c.conname
      ELSE c.contype::text || ':' || c.conname
    END AS sig
      FROM pg_constraint c
     WHERE c.conrelid = rel AND c.contype <> 'n'
  ) q
$f$;

-- Prerequisites.
DO $$
DECLARE
  event_key_type text;
  event_key_length integer;
  student_index_ok boolean;
  professor_index_ok boolean;
  professor_id_is_unique boolean;
BEGIN
  IF to_regclass('public.professor_login') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261203_001: public.professor_login is missing.';
  END IF;
  IF to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261203_001: public.notifications is missing.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_login'
       AND column_name = 'professor_id' AND data_type = 'character varying'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_login' AND column_name = 'school'
  ) THEN
    RAISE EXCEPTION 'Migration 20261203_001: professor_login.professor_id (VARCHAR) and school are required.';
  END IF;

  SELECT EXISTS (
    SELECT 1
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.conrelid = 'public.professor_login'::regclass
       AND c.contype IN ('p', 'u')
       AND cardinality(c.conkey) = 1
       AND a.attname = 'professor_id'
  ) INTO professor_id_is_unique;
  IF NOT professor_id_is_unique THEN
    RAISE EXCEPTION 'Migration 20261203_001: professor_login.professor_id must carry a single-column primary or unique key for the coordinator foreign key.';
  END IF;

  IF to_regclass('public.student_login') IS NULL OR (
    SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login'
       AND column_name IN ('entry_number', 'school', 'year')) <> 3 THEN
    RAISE EXCEPTION 'Migration 20261203_001: student_login.entry_number, school and year are required for scoped notifications.';
  END IF;

  IF to_regclass('public.professor_role_assignments') IS NULL OR (
    SELECT COUNT(*) FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_role_assignments'
       AND column_name IN ('professor_id', 'school', 'role_code', 'is_active', 'session_year')) <> 5 THEN
    RAISE EXCEPTION 'Migration 20261203_001: professor_role_assignments must provide professor_id, school, role_code, is_active and session_year.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_role_assignments'
       AND column_name = 'is_active' AND data_type = 'boolean'
  ) THEN
    RAISE EXCEPTION 'Migration 20261203_001: professor_role_assignments.is_active must be BOOLEAN.';
  END IF;

  SELECT data_type, character_maximum_length INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'event_key';
  IF NOT FOUND OR event_key_type <> 'character varying' OR event_key_length IS NULL OR event_key_length < 80 THEN
    RAISE EXCEPTION 'Migration 20261203_001: notifications.event_key must be VARCHAR(80) or wider.';
  END IF;

  IF (SELECT COUNT(*) FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'notifications'
         AND column_name IN ('recipient_professor_id', 'recipient_student_entry_number',
                             'notification_type', 'title', 'message', 'related_role',
                             'sender_professor_id')) <> 7 THEN
    RAISE EXCEPTION 'Migration 20261203_001: required notification recipient or content columns are missing.';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
     WHERE i.indrelid = 'public.notifications'::regclass AND idx.relname = 'uq_notifications_student_event'
       AND i.indisunique AND i.indisvalid AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_student_entry_number'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
  ) INTO student_index_ok;
  SELECT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
     WHERE i.indrelid = 'public.notifications'::regclass AND idx.relname = 'uq_notifications_professor_event'
       AND i.indisunique AND i.indisvalid AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_professor_id'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
  ) INTO professor_index_ok;
  IF NOT student_index_ok THEN
    RAISE EXCEPTION 'Migration 20261203_001: uq_notifications_student_event is missing or incompatible (add_coordinator_student_notifications.sql).';
  END IF;
  IF NOT professor_index_ok THEN
    RAISE EXCEPTION 'Migration 20261203_001: uq_notifications_professor_event is missing or incompatible; apply 20261128_001_project_schedule_notification_idempotency.sql first.';
  END IF;
END
$$;

-- State of the schedule tables. Aborts unless absent, old shape or final shape.
DO $$
DECLARE
  schedule_exists boolean := to_regclass('public.project_schedule') IS NOT NULL;
  events_exists boolean := to_regclass('public.project_schedule_events') IS NOT NULL;
  actual text[];
  expected text[];
  legacy text[];
  dup integer;
  bad integer;
  idx_table regclass;
BEGIN
  IF schedule_exists <> events_exists THEN
    RAISE EXCEPTION 'Migration 20261203_001: both project_schedule and project_schedule_events are required together, but only one exists; inspect and reconcile manually. Nothing was changed.';
  END IF;

  IF schedule_exists THEN
    LOCK TABLE public.project_schedule, public.project_schedule_events IN ACCESS EXCLUSIVE MODE;

    actual := pg_temp.col_sig('public.project_schedule');
    expected := ARRAY[
      'coordinator_id:character varying(10):true',
      'created_at:timestamp with time zone:true',
      'description:text:false',
      'id:bigint:true',
      'published_at:timestamp with time zone:false',
      'school:character varying(100):true',
      'status:character varying(20):true',
      'title:character varying(255):true',
      'updated_at:timestamp with time zone:true',
      'year:integer:true'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261203_001: project_schedule columns differ from the contract. Found: %.', actual;
    END IF;

    SELECT COUNT(*) INTO dup FROM (
      SELECT 1 FROM public.project_schedule_events
       GROUP BY schedule_id, event_type HAVING COUNT(*) > 1) d;
    IF dup > 0 THEN
      RAISE EXCEPTION 'Migration 20261203_001: % (schedule_id, event_type) pair(s) are duplicates (more than one row). Resolve them deliberately (nothing is merged or deleted by this migration) and retry.', dup;
    END IF;

    SELECT COUNT(*) INTO bad FROM public.project_schedule_events
     WHERE event_type NOT IN (
       'REGISTRATION_TEAMS_MENTOR_PREFERENCES', 'MENTOR_ALLOCATION',
       'PROPOSAL_SYNOPSIS_SUBMISSION', 'MID_SEMESTER_PRESENTATION_I',
       'FINAL_PRESENTATION_II_REPORT');
    IF bad > 0 THEN
      RAISE EXCEPTION 'Migration 20261203_001: % row(s) use an event type outside the five allowed types; they are not converted or skipped.', bad;
    END IF;

    actual := pg_temp.con_sig('public.project_schedule');
    expected := ARRAY[
      'c:project_schedule_status_check',
      'c:project_schedule_year_check',
      'f:coordinator_id>professor_login(professor_id)a',
      'p:id',
      'u:project_schedule_one_per_school_year:school,year'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261203_001: project_schedule constraints differ from the contract. Found: %.', actual;
    END IF;

    actual := pg_temp.col_sig('public.project_schedule_events');
    expected := ARRAY[
      'created_at:timestamp with time zone:true',
      'description:text:true',
      'end_date:date:true',
      'event_name:character varying(255):true',
      'event_type:character varying(40):true',
      'id:bigint:true',
      'published_at:timestamp with time zone:false',
      'schedule_id:bigint:true',
      'start_date:date:true',
      'status:character varying(20):true',
      'updated_at:timestamp with time zone:true'];
    IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(expected) e) THEN
      RAISE EXCEPTION 'Migration 20261203_001: project_schedule_events columns differ from the contract. Found: %.', actual;
    END IF;

    actual := pg_temp.con_sig('public.project_schedule_events');
    expected := ARRAY[
      'c:project_schedule_events_date_range_check',
      'c:project_schedule_events_event_type_check',
      'c:project_schedule_events_status_check',
      'f:schedule_id>project_schedule(id)c',
      'p:id',
      'u:project_schedule_events_one_per_type:event_type,schedule_id'];
    -- Required base set; the event_type CHECK and the unique constraint may be absent
    -- (old shape, or removed by hand) and are then created below. Anything else aborts.
    legacy := ARRAY[
      'c:project_schedule_events_date_range_check',
      'c:project_schedule_events_status_check',
      'f:schedule_id>project_schedule(id)c',
      'p:id'];
    IF NOT (legacy <@ actual AND actual <@ expected) THEN
      RAISE EXCEPTION 'Migration 20261203_001: project_schedule_events constraints differ from the old two-event shape and the final shape. Found: %.', actual;
    END IF;

  END IF;

  -- Index names must not belong to another table.
  SELECT i.indrelid::regclass INTO idx_table
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public' AND c.relname = 'idx_project_schedule_school_year';
  IF FOUND AND idx_table IS DISTINCT FROM to_regclass('public.project_schedule') THEN
    RAISE EXCEPTION 'Migration 20261203_001: idx_project_schedule_school_year exists on another table (%).', idx_table;
  END IF;
  SELECT i.indrelid::regclass INTO idx_table
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_index i ON i.indexrelid = c.oid
   WHERE n.nspname = 'public' AND c.relname = 'idx_project_schedule_events_schedule';
  IF FOUND AND idx_table IS DISTINCT FROM to_regclass('public.project_schedule_events') THEN
    RAISE EXCEPTION 'Migration 20261203_001: idx_project_schedule_events_schedule exists on another table (%).', idx_table;
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.project_schedule (
  id BIGSERIAL PRIMARY KEY,
  coordinator_id VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  school VARCHAR(100) NOT NULL,
  year INTEGER NOT NULL,
  title VARCHAR(255) NOT NULL,
  description TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  CONSTRAINT project_schedule_year_check CHECK (year BETWEEN 2000 AND 2099),
  CONSTRAINT project_schedule_status_check CHECK (status IN ('DRAFT', 'PUBLISHED')),
  CONSTRAINT project_schedule_one_per_school_year UNIQUE (school, year)
);

CREATE INDEX IF NOT EXISTS idx_project_schedule_school_year
  ON public.project_schedule (school, year, id);

CREATE TABLE IF NOT EXISTS public.project_schedule_events (
  id BIGSERIAL PRIMARY KEY,
  schedule_id BIGINT NOT NULL REFERENCES public.project_schedule(id) ON DELETE CASCADE,
  event_type VARCHAR(40) NOT NULL,
  event_name VARCHAR(255) NOT NULL,
  description TEXT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'DRAFT',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_at TIMESTAMPTZ,
  CONSTRAINT project_schedule_events_event_type_check CHECK (event_type IN (
    'REGISTRATION_TEAMS_MENTOR_PREFERENCES',
    'MENTOR_ALLOCATION',
    'PROPOSAL_SYNOPSIS_SUBMISSION',
    'MID_SEMESTER_PRESENTATION_I',
    'FINAL_PRESENTATION_II_REPORT'
  )),
  CONSTRAINT project_schedule_events_status_check CHECK (status IN ('DRAFT', 'PUBLISHED')),
  CONSTRAINT project_schedule_events_date_range_check CHECK (end_date >= start_date),
  CONSTRAINT project_schedule_events_one_per_type UNIQUE (schedule_id, event_type)
);

CREATE INDEX IF NOT EXISTS idx_project_schedule_events_schedule
  ON public.project_schedule_events (schedule_id, start_date, id);

-- Upgrade of the old two-event shape: widen the CHECK only when it is not
-- already the five-event check, then add the unique constraint when absent.
DO $$
DECLARE
  check_def text;
BEGIN
  SELECT pg_get_constraintdef(c.oid) INTO check_def
    FROM pg_constraint c
   WHERE c.conrelid = 'public.project_schedule_events'::regclass
     AND c.conname = 'project_schedule_events_event_type_check';

  IF check_def IS NULL
     OR check_def !~ 'REGISTRATION_TEAMS_MENTOR_PREFERENCES'
     OR check_def !~ 'MENTOR_ALLOCATION'
     OR check_def !~ 'PROPOSAL_SYNOPSIS_SUBMISSION'
     OR check_def !~ 'MID_SEMESTER_PRESENTATION_I'
     OR check_def !~ 'FINAL_PRESENTATION_II_REPORT' THEN
    ALTER TABLE public.project_schedule_events
      DROP CONSTRAINT IF EXISTS project_schedule_events_event_type_check;
    ALTER TABLE public.project_schedule_events
      ADD CONSTRAINT project_schedule_events_event_type_check CHECK (event_type IN (
        'REGISTRATION_TEAMS_MENTOR_PREFERENCES',
        'MENTOR_ALLOCATION',
        'PROPOSAL_SYNOPSIS_SUBMISSION',
        'MID_SEMESTER_PRESENTATION_I',
        'FINAL_PRESENTATION_II_REPORT'
      ));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.project_schedule_events'::regclass
       AND conname = 'project_schedule_events_one_per_type'
  ) THEN
    ALTER TABLE public.project_schedule_events
      ADD CONSTRAINT project_schedule_events_one_per_type UNIQUE (schedule_id, event_type);
  END IF;
END
$$;

-- Postcondition.
DO $$
DECLARE
  actual text[];
  expected text[];
  check_def text;
  year_def text;
  status_def text;
BEGIN
  actual := pg_temp.col_sig('public.project_schedule_events');
  IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(ARRAY[
      'created_at:timestamp with time zone:true', 'description:text:true', 'end_date:date:true',
      'event_name:character varying(255):true', 'event_type:character varying(40):true',
      'id:bigint:true', 'published_at:timestamp with time zone:false', 'schedule_id:bigint:true',
      'start_date:date:true', 'status:character varying(20):true',
      'updated_at:timestamp with time zone:true']) e) THEN
    RAISE EXCEPTION 'Migration 20261203_001 postcondition failed: project_schedule_events columns. Found: %. Rolled back.', actual;
  END IF;

  actual := pg_temp.con_sig('public.project_schedule_events');
  IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(ARRAY[
      'c:project_schedule_events_date_range_check', 'c:project_schedule_events_event_type_check',
      'c:project_schedule_events_status_check', 'f:schedule_id>project_schedule(id)c', 'p:id',
      'u:project_schedule_events_one_per_type:event_type,schedule_id']) e) THEN
    RAISE EXCEPTION 'Migration 20261203_001 postcondition failed: project_schedule_events constraints. Found: %. Rolled back.', actual;
  END IF;

  actual := pg_temp.con_sig('public.project_schedule');
  IF actual IS DISTINCT FROM (SELECT array_agg(e ORDER BY e) FROM unnest(ARRAY[
      'c:project_schedule_status_check', 'c:project_schedule_year_check',
      'f:coordinator_id>professor_login(professor_id)a', 'p:id',
      'u:project_schedule_one_per_school_year:school,year']) e) THEN
    RAISE EXCEPTION 'Migration 20261203_001 postcondition failed: project_schedule constraints. Found: %. Rolled back.', actual;
  END IF;

  SELECT pg_get_constraintdef(oid) INTO check_def FROM pg_constraint
   WHERE conrelid = 'public.project_schedule_events'::regclass
     AND conname = 'project_schedule_events_event_type_check';
  IF check_def !~ 'REGISTRATION_TEAMS_MENTOR_PREFERENCES' OR check_def !~ 'MENTOR_ALLOCATION'
     OR check_def !~ 'PROPOSAL_SYNOPSIS_SUBMISSION' OR check_def !~ 'MID_SEMESTER_PRESENTATION_I'
     OR check_def !~ 'FINAL_PRESENTATION_II_REPORT' THEN
    RAISE EXCEPTION 'Migration 20261203_001 postcondition failed: the event_type CHECK does not list all five types. Rolled back.';
  END IF;

  IF to_regclass('public.idx_project_schedule_school_year') IS NULL
     OR to_regclass('public.idx_project_schedule_events_schedule') IS NULL THEN
    RAISE EXCEPTION 'Migration 20261203_001 postcondition failed: an index is missing. Rolled back.';
  END IF;
END
$$;

DROP FUNCTION pg_temp.col_sig(regclass);
DROP FUNCTION pg_temp.con_sig(regclass);

COMMIT;
