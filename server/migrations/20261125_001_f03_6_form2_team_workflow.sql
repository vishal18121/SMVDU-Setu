BEGIN;

DO $$
BEGIN
  IF to_regclass('public.project_submission_form2') IS NULL THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: public.project_submission_form2 is missing.';
  END IF;
  IF to_regclass('public.project_mentor_teams') IS NULL
     OR to_regclass('public.project_mentor_team_members') IS NULL
     OR to_regclass('public.project_mentor_assignments') IS NULL
     OR to_regclass('public.project_mentor_allocation_runs') IS NULL
     OR to_regclass('public.submission') IS NULL
     OR to_regclass('public.professor_login') IS NULL THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: required project team, allocation, or submission-window tables are missing.';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.submission'::regclass
          AND attname = 'submission_id' AND NOT attisdropped
     ) OR NOT EXISTS (
       SELECT 1 FROM pg_attribute
        WHERE attrelid = 'public.project_mentor_teams'::regclass
          AND attname = 'id' AND NOT attisdropped
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: referenced identifier columns are missing.';
  END IF;
END
$$;

ALTER TABLE public.project_submission_form2
  ADD COLUMN IF NOT EXISTS window_id INTEGER,
  ADD COLUMN IF NOT EXISTS entry_number VARCHAR(50),
  ADD COLUMN IF NOT EXISTS name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS project_title TEXT,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS description_in_details TEXT,
  ADD COLUMN IF NOT EXISTS project_area VARCHAR(255),
  ADD COLUMN IF NOT EXISTS member1_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS member1_entry VARCHAR(50),
  ADD COLUMN IF NOT EXISTS member2_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS member2_entry VARCHAR(50),
  ADD COLUMN IF NOT EXISTS member3_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS member3_entry VARCHAR(50),
  ADD COLUMN IF NOT EXISTS session_year VARCHAR(20),
  ADD COLUMN IF NOT EXISTS team_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS num_members INTEGER,
  ADD COLUMN IF NOT EXISTS team_id BIGINT,
  ADD COLUMN IF NOT EXISTS group_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS academic_session INTEGER,
  ADD COLUMN IF NOT EXISTS domain VARCHAR(255),
  ADD COLUMN IF NOT EXISTS subdomain VARCHAR(255),
  ADD COLUMN IF NOT EXISTS mentor_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS mentor_faculty VARCHAR(255),
  ADD COLUMN IF NOT EXISTS school VARCHAR(100),
  ADD COLUMN IF NOT EXISTS year INTEGER,
  ADD COLUMN IF NOT EXISTS entry_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
DECLARE
  team_id_type TEXT;
  group_id_type TEXT;
  academic_session_type TEXT;
  window_id_type TEXT;
  session_year_type TEXT;
  year_type TEXT;
  submission_id_type TEXT;
BEGIN
  SELECT data_type INTO team_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'team_id';
  SELECT data_type INTO group_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'group_id';
  SELECT data_type INTO academic_session_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'academic_session';
  SELECT data_type INTO window_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'window_id';
  SELECT data_type INTO session_year_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'session_year';
  SELECT data_type INTO year_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'project_submission_form2'
     AND column_name = 'year';
  SELECT data_type INTO submission_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'submission'
     AND column_name = 'submission_id';

  IF team_id_type NOT IN ('smallint', 'integer', 'bigint') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: team_id has unsupported type %.', team_id_type;
  END IF;
  IF group_id_type NOT IN ('smallint', 'integer', 'bigint', 'character varying', 'text') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: group_id has unsupported type %.', group_id_type;
  END IF;
  IF academic_session_type NOT IN ('smallint', 'integer', 'bigint', 'character varying', 'text') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: academic_session has unsupported type %.', academic_session_type;
  END IF;
  IF window_id_type NOT IN ('smallint', 'integer', 'bigint')
     OR submission_id_type NOT IN ('smallint', 'integer', 'bigint') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: window identifiers must use compatible integer types.';
  END IF;
  IF session_year_type NOT IN ('smallint', 'integer', 'bigint', 'character varying', 'text') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: session_year has unsupported type %.', session_year_type;
  END IF;
  IF year_type NOT IN ('smallint', 'integer', 'bigint') THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: year must use an integer type, found %.', year_type;
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE academic_session IS NOT NULL
          AND BTRIM(academic_session::text) !~ '^[0-9]{4}$'
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: academic_session contains values that cannot be converted to a four-digit year.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE group_id IS NOT NULL AND LENGTH(group_id::text) > 64
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: group_id contains values longer than 64 characters.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE session_year IS NOT NULL AND LENGTH(session_year::text) > 20
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: session_year contains values longer than 20 characters.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2 form2
        WHERE form2.team_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.project_mentor_teams team WHERE team.id = form2.team_id)
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: team_id contains references without a matching team.';
  END IF;
  IF EXISTS (
       SELECT 1
         FROM public.project_submission_form2 form2
         JOIN public.project_mentor_teams team ON team.id = form2.team_id
        WHERE form2.team_id IS NOT NULL
          AND form2.group_id IS NOT NULL
          AND form2.group_id::text <> team.group_id::text
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: group_id does not match the authoritative team for one or more linked submissions.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2 form2
        WHERE form2.window_id IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.submission window_row WHERE window_row.submission_id = form2.window_id)
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: window_id contains references without a matching submission window.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE team_id IS NOT NULL AND academic_session IS NOT NULL
        GROUP BY team_id, NULLIF(BTRIM(academic_session::text), '')::integer
       HAVING COUNT(*) > 1
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: duplicate team/session submissions must be resolved before adding the unique index.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2 form2
        JOIN public.project_mentor_teams team ON team.id = form2.team_id
       WHERE form2.team_id IS NOT NULL
         AND form2.academic_session IS NOT NULL
         AND team.academic_session <> NULLIF(BTRIM(form2.academic_session::text), '')::integer
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: a linked team and submission have different academic sessions.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE entry_numbers IS NULL OR jsonb_typeof(entry_numbers) <> 'array'
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: entry_numbers contains NULL or non-array values.';
  END IF;

  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE team_id IS NOT NULL
          AND (group_id IS NULL OR BTRIM(group_id::text) = ''
               OR academic_session IS NULL OR window_id IS NULL)
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: team-associated submissions require group_id, academic_session, and window_id.';
  END IF;
  IF EXISTS (
       SELECT 1 FROM public.project_submission_form2
        WHERE window_id IS NOT NULL AND team_id IS NULL
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: a window-associated submission has no authoritative team association.';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM public.project_submission_form2 form2
         JOIN public.project_mentor_teams team ON team.id = form2.team_id
        WHERE form2.team_id IS NOT NULL
          AND (form2.group_id::text IS DISTINCT FROM team.group_id::text
               OR NULLIF(BTRIM(form2.academic_session::text), '')::integer IS DISTINCT FROM team.academic_session
               OR form2.school IS DISTINCT FROM team.school
               OR form2.year IS DISTINCT FROM team.academic_session
               OR form2.session_year IS NULL
               OR BTRIM(form2.session_year::text) IS DISTINCT FROM team.academic_session::text)
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: associated team, group, school, or academic-year fields disagree.';
  END IF;

  IF EXISTS (
       SELECT 1
         FROM public.project_submission_form2 form2
         JOIN public.project_mentor_teams team ON team.id = form2.team_id
         LEFT JOIN public.submission submission_window
           ON submission_window.submission_id = form2.window_id
         LEFT JOIN public.professor_login window_owner
           ON window_owner.professor_id = submission_window.professor_id
        WHERE form2.team_id IS NOT NULL
          AND (submission_window.submission_id IS NULL
               OR submission_window.year IS DISTINCT FROM team.academic_session
               OR submission_window.type IS DISTINCT FROM 'Project'
               OR submission_window.form_type IS DISTINCT FROM 'FORM2'
               OR window_owner.professor_id IS NULL
               OR window_owner.school IS DISTINCT FROM team.school)
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: associated submission window must be a Project FORM2 window for the same team school and academic session.';
  END IF;

  -- Validate the persisted snapshot against the immutable legacy fields. Do not
  -- compare it with today's membership rows: a submission's original snapshot
  -- must remain valid even if team membership changes later.
  IF EXISTS (
       SELECT 1
         FROM public.project_submission_form2 form2
        WHERE form2.team_id IS NOT NULL
          AND (jsonb_array_length(form2.entry_numbers) NOT BETWEEN 1 AND 3
               OR form2.num_members IS DISTINCT FROM jsonb_array_length(form2.entry_numbers)
               OR form2.entry_number IS DISTINCT FROM (form2.entry_numbers -> 0 ->> 'entryNumber')
               OR form2.name IS DISTINCT FROM (form2.entry_numbers -> 0 ->> 'name')
               OR form2.member1_entry IS DISTINCT FROM (form2.entry_numbers -> 1 ->> 'entryNumber')
               OR form2.member1_name IS DISTINCT FROM (form2.entry_numbers -> 1 ->> 'name')
               OR form2.member2_entry IS DISTINCT FROM (form2.entry_numbers -> 2 ->> 'entryNumber')
               OR form2.member2_name IS DISTINCT FROM (form2.entry_numbers -> 2 ->> 'name')
               OR form2.member3_entry IS NOT NULL
               OR form2.member3_name IS NOT NULL
               OR EXISTS (
                    SELECT 1
                      FROM jsonb_array_elements(form2.entry_numbers) AS snapshot_member(value)
                     WHERE jsonb_typeof(snapshot_member.value) IS DISTINCT FROM 'object'
                        OR jsonb_typeof(snapshot_member.value -> 'entryNumber') IS DISTINCT FROM 'string'
                        OR jsonb_typeof(snapshot_member.value -> 'name') IS DISTINCT FROM 'string'
                        OR NULLIF(BTRIM(snapshot_member.value ->> 'entryNumber'), '') IS NULL
                        OR NULLIF(BTRIM(snapshot_member.value ->> 'name'), '') IS NULL
               )
               OR (SELECT COUNT(DISTINCT snapshot_member.value ->> 'entryNumber')
                     FROM jsonb_array_elements(form2.entry_numbers) AS snapshot_member(value))
                    <> jsonb_array_length(form2.entry_numbers))
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: associated entry_numbers must be a unique one-to-three-member snapshot consistent with the stored leader and legacy member fields.';
  END IF;
END
$$;

ALTER TABLE public.project_submission_form2
  ALTER COLUMN team_id TYPE BIGINT USING team_id::bigint,
  ALTER COLUMN group_id TYPE VARCHAR(64) USING group_id::text,
  ALTER COLUMN academic_session TYPE INTEGER USING NULLIF(BTRIM(academic_session::text), '')::integer,
  ALTER COLUMN session_year TYPE VARCHAR(20) USING session_year::text,
  ALTER COLUMN entry_numbers SET DEFAULT '[]'::jsonb,
  ALTER COLUMN entry_numbers SET NOT NULL;

DO $$
DECLARE
  source_att SMALLINT;
  target_att SMALLINT;
  existing_fk RECORD;
BEGIN
  SELECT attnum INTO source_att FROM pg_attribute
   WHERE attrelid = 'public.project_submission_form2'::regclass AND attname = 'team_id' AND NOT attisdropped;
  SELECT attnum INTO target_att FROM pg_attribute
   WHERE attrelid = 'public.project_mentor_teams'::regclass AND attname = 'id' AND NOT attisdropped;
  IF EXISTS (
       SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.project_submission_form2'::regclass
          AND contype = 'f' AND source_att = ANY(conkey)
          AND (confrelid <> 'public.project_mentor_teams'::regclass
               OR conkey <> ARRAY[source_att]::smallint[]
               OR confkey <> ARRAY[target_att]::smallint[])
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: team_id participates in an unexpected foreign key.';
  END IF;
  SELECT COUNT(*) AS fk_count,
         COALESCE(BOOL_OR(confdeltype NOT IN ('a', 'r')
                          OR confupdtype NOT IN ('a', 'r')
                          OR NOT convalidated), FALSE) AS unsafe
    INTO existing_fk
    FROM pg_constraint
   WHERE conrelid = 'public.project_submission_form2'::regclass
     AND contype = 'f' AND conkey = ARRAY[source_att]::smallint[]
     AND confrelid = 'public.project_mentor_teams'::regclass
     AND confkey = ARRAY[target_att]::smallint[];
  IF existing_fk.fk_count > 1 THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: multiple team foreign keys exist for team_id.';
  ELSIF existing_fk.fk_count = 1 THEN
    IF existing_fk.unsafe THEN
      RAISE EXCEPTION 'Form-II migration preflight failed: existing team foreign key is unvalidated or has mutating referential actions.';
    END IF;
  ELSE
    ALTER TABLE public.project_submission_form2
      ADD CONSTRAINT fk_project_submission_form2_team
      FOREIGN KEY (team_id) REFERENCES public.project_mentor_teams(id) ON DELETE RESTRICT;
  END IF;

  SELECT attnum INTO source_att FROM pg_attribute
   WHERE attrelid = 'public.project_submission_form2'::regclass AND attname = 'window_id' AND NOT attisdropped;
  SELECT attnum INTO target_att FROM pg_attribute
   WHERE attrelid = 'public.submission'::regclass AND attname = 'submission_id' AND NOT attisdropped;
  IF EXISTS (
       SELECT 1 FROM pg_constraint
        WHERE conrelid = 'public.project_submission_form2'::regclass
          AND contype = 'f' AND source_att = ANY(conkey)
          AND (confrelid <> 'public.submission'::regclass
               OR conkey <> ARRAY[source_att]::smallint[]
               OR confkey <> ARRAY[target_att]::smallint[])
     ) THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: window_id participates in an unexpected foreign key.';
  END IF;
  SELECT COUNT(*) AS fk_count,
         COALESCE(BOOL_OR(confdeltype NOT IN ('a', 'r')
                          OR confupdtype NOT IN ('a', 'r')
                          OR NOT convalidated), FALSE) AS unsafe
    INTO existing_fk
    FROM pg_constraint
   WHERE conrelid = 'public.project_submission_form2'::regclass
     AND contype = 'f' AND conkey = ARRAY[source_att]::smallint[]
     AND confrelid = 'public.submission'::regclass
     AND confkey = ARRAY[target_att]::smallint[];
  IF existing_fk.fk_count > 1 THEN
    RAISE EXCEPTION 'Form-II migration preflight failed: multiple window foreign keys exist for window_id.';
  ELSIF existing_fk.fk_count = 1 THEN
    IF existing_fk.unsafe THEN
      RAISE EXCEPTION 'Form-II migration preflight failed: existing window foreign key is unvalidated or has mutating referential actions.';
    END IF;
  ELSE
    ALTER TABLE public.project_submission_form2
      ADD CONSTRAINT fk_project_submission_form2_window
      FOREIGN KEY (window_id) REFERENCES public.submission(submission_id) ON DELETE RESTRICT;
  END IF;
END
$$;

DO $$
DECLARE
  existing_index RECORD;
BEGIN
  SELECT index_class.relname AS index_name,
         index_def.indisunique AS is_unique,
         index_def.indisvalid AS is_valid,
         index_def.indisready AS is_ready,
         index_def.indnkeyatts AS key_count,
         pg_get_indexdef(index_def.indexrelid, 1, TRUE) AS first_key,
         pg_get_indexdef(index_def.indexrelid, 2, TRUE) AS second_key,
         pg_get_indexdef(index_def.indexrelid) AS definition,
         pg_get_expr(index_def.indpred, index_def.indrelid) AS predicate
    INTO existing_index
    FROM pg_index index_def
    JOIN pg_class index_class ON index_class.oid = index_def.indexrelid
   WHERE index_def.indrelid = 'public.project_submission_form2'::regclass
     AND index_class.relname = 'uq_project_submission_form2_team_session';
  IF FOUND THEN
    IF NOT existing_index.is_unique
       OR NOT existing_index.is_valid
       OR NOT existing_index.is_ready
       OR existing_index.key_count <> 2
       OR existing_index.first_key <> 'team_id'
       OR existing_index.second_key <> 'academic_session'
       OR regexp_replace(lower(COALESCE(existing_index.predicate, '')), '[[:space:]()]', '', 'g')
          <> 'team_idisnotnullandacademic_sessionisnotnull' THEN
      RAISE EXCEPTION 'Form-II migration preflight failed: uq_project_submission_form2_team_session exists with an incompatible definition.';
    END IF;
  ELSE
    CREATE UNIQUE INDEX uq_project_submission_form2_team_session
      ON public.project_submission_form2 (team_id, academic_session)
      WHERE team_id IS NOT NULL AND academic_session IS NOT NULL;
  END IF;
END
$$;

COMMIT;
