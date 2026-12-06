-- Migration B: make Internship Form-II identity per session and store the window.
--
-- Purpose
--   On the dev schema public.internship_submission_form2 has PRIMARY KEY
--   internship_submission_pkey (entry_number) and UNIQUE internship_email_unique
--   (college_email), so a student cannot submit Form-II for a second session.
--   This migration:
--     * adds nullable window_id INTEGER, FK to public.submission(submission_id)
--       (default NO ACTION: a window that has Form-II rows cannot be deleted,
--       and deleting a window never deletes submissions);
--     * makes session_year NOT NULL;
--     * replaces the primary key with (entry_number, session_year), keeping the
--       name internship_submission_pkey;
--     * replaces UNIQUE (college_email) with UNIQUE (college_email, session_year)
--       named internship_email_session_unique, so one e-mail still maps to one
--       Form-II per session;
--     * adds an index on window_id.
--   fk_student_submission and every CHECK constraint are kept unchanged.
--
-- Data safety
--   No INSERT, UPDATE, DELETE or TRUNCATE. No session_year or window_id value
--   is ever invented. If any row has NULL session_year, or any
--   (entry_number, session_year) or (college_email, session_year) pair is
--   duplicated, the preflight raises an exception with the counts and nothing
--   is changed; the operator decides how to resolve the data.
--
-- Preconditions (checked below, abort with an exception otherwise)
--   * public.internship_submission_form2 and public.submission exist, and
--     submission.submission_id is an INTEGER primary or unique key.
--   * Columns entry_number, college_email and session_year exist, and
--     session_year is INTEGER.
--   * The primary key is exactly (entry_number) named internship_submission_pkey,
--     or already (entry_number, session_year) (re-run).
--   * No row has NULL session_year; no duplicate pairs (see above).
--   * No foreign key anywhere references public.internship_submission_form2.
--   * internship_email_unique, if present, is a plain unique key on exactly
--     (college_email).
--   * If window_id already exists it must be INTEGER.
--
-- Idempotency
--   Each step is guarded; a second run changes nothing.
--
-- Backup before applying:
--   \copy public.internship_submission_form2 TO 'internship_submission_form2.bak.csv' CSV HEADER
--
-- Rollback (fails by design if a student has more than one session row, or
-- an e-mail is used by more than one entry_number):
--   BEGIN;
--   DO $rb$
--   BEGIN
--     IF EXISTS (SELECT 1 FROM public.internship_submission_form2
--                 GROUP BY entry_number HAVING COUNT(*) > 1)
--        OR EXISTS (SELECT 1 FROM public.internship_submission_form2
--                    GROUP BY college_email HAVING COUNT(*) > 1) THEN
--       RAISE EXCEPTION 'Rollback blocked: multi-session Form-II rows exist.';
--     END IF;
--   END $rb$;
--   ALTER TABLE public.internship_submission_form2
--     DROP CONSTRAINT internship_email_session_unique;
--   ALTER TABLE public.internship_submission_form2
--     DROP CONSTRAINT internship_submission_pkey;
--   ALTER TABLE public.internship_submission_form2
--     ADD CONSTRAINT internship_submission_pkey PRIMARY KEY (entry_number);
--   ALTER TABLE public.internship_submission_form2
--     ADD CONSTRAINT internship_email_unique UNIQUE (college_email);
--   DROP INDEX IF EXISTS public.idx_internship_submission_form2_window_id;
--   ALTER TABLE public.internship_submission_form2
--     DROP CONSTRAINT internship_submission_form2_window_fkey;
--   ALTER TABLE public.internship_submission_form2 DROP COLUMN window_id;
--   COMMIT;
--   session_year stays NOT NULL after rollback.
BEGIN;

LOCK TABLE public.internship_submission_form2 IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.submission IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  form2_kind "char";
  submission_kind "char";
  submission_id_type oid;
  session_type oid;
  window_type oid;
  pk_name text;
  pk_cols text[];
  null_sessions bigint;
  dup_entry_groups bigint;
  dup_email_groups bigint;
  referencing_fks bigint;
  email_idx oid;
  email_cols text[];
BEGIN
  SELECT relkind INTO form2_kind
    FROM pg_class WHERE oid = to_regclass('public.internship_submission_form2');
  IF form2_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Migration B: public.internship_submission_form2 must be an existing table.';
  END IF;

  SELECT relkind INTO submission_kind
    FROM pg_class WHERE oid = to_regclass('public.submission');
  IF submission_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Migration B: public.submission must be an existing table.';
  END IF;

  SELECT a.atttypid INTO submission_id_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.submission'::regclass
     AND a.attname = 'submission_id' AND NOT a.attisdropped;
  IF submission_id_type IS DISTINCT FROM 'integer'::regtype::oid OR NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indrelid = 'public.submission'::regclass
       AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
             WHERE k.ordinality <= i.indnkeyatts)
           = ARRAY['submission_id']::text[]
  ) THEN
    RAISE EXCEPTION 'Migration B: submission.submission_id must be an INTEGER primary or unique key.';
  END IF;

  IF (SELECT COUNT(*) FROM pg_attribute
       WHERE attrelid = 'public.internship_submission_form2'::regclass
         AND attname IN ('entry_number', 'college_email', 'session_year')
         AND NOT attisdropped) <> 3 THEN
    RAISE EXCEPTION 'Migration B: internship_submission_form2 must have entry_number, college_email and session_year columns.';
  END IF;

  SELECT atttypid INTO session_type FROM pg_attribute
   WHERE attrelid = 'public.internship_submission_form2'::regclass
     AND attname = 'session_year' AND NOT attisdropped;
  IF session_type IS DISTINCT FROM 'integer'::regtype::oid THEN
    RAISE EXCEPTION 'Migration B: internship_submission_form2.session_year must be INTEGER.';
  END IF;

  SELECT atttypid INTO window_type FROM pg_attribute
   WHERE attrelid = 'public.internship_submission_form2'::regclass
     AND attname = 'window_id' AND NOT attisdropped;
  IF window_type IS NOT NULL AND window_type <> 'integer'::regtype::oid THEN
    RAISE EXCEPTION 'Migration B: existing internship_submission_form2.window_id must be INTEGER.';
  END IF;

  -- Primary key must be (entry_number) or, on re-run, (entry_number, session_year).
  SELECT c.conname,
         (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
            FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
    INTO pk_name, pk_cols
    FROM pg_constraint c
   WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'p';
  IF pk_cols IS NULL
     OR (pk_cols <> ARRAY['entry_number']::text[]
         AND pk_cols <> ARRAY['entry_number', 'session_year']::text[])
     OR pk_name <> 'internship_submission_pkey' THEN
    RAISE EXCEPTION 'Migration B: unexpected primary key on internship_submission_form2 (name %, columns %); expected internship_submission_pkey on (entry_number) or (entry_number, session_year).',
      pk_name, pk_cols;
  END IF;

  SELECT COUNT(*) INTO null_sessions
    FROM public.internship_submission_form2 WHERE session_year IS NULL;
  IF null_sessions > 0 THEN
    RAISE EXCEPTION 'Migration B: % row(s) in internship_submission_form2 have NULL session_year. Resolve them manually; this migration does not invent values.',
      null_sessions;
  END IF;

  SELECT COUNT(*) INTO dup_entry_groups FROM (
    SELECT 1 FROM public.internship_submission_form2
     GROUP BY entry_number, session_year HAVING COUNT(*) > 1
  ) d;
  IF dup_entry_groups > 0 THEN
    RAISE EXCEPTION 'Migration B: % duplicated (entry_number, session_year) group(s) in internship_submission_form2. Resolve them manually.',
      dup_entry_groups;
  END IF;

  SELECT COUNT(*) INTO dup_email_groups FROM (
    SELECT 1 FROM public.internship_submission_form2
     GROUP BY college_email, session_year HAVING COUNT(*) > 1
  ) d;
  IF dup_email_groups > 0 THEN
    RAISE EXCEPTION 'Migration B: % duplicated (college_email, session_year) group(s) in internship_submission_form2. Resolve them manually.',
      dup_email_groups;
  END IF;

  SELECT COUNT(*) INTO referencing_fks
    FROM pg_constraint
   WHERE contype = 'f' AND confrelid = 'public.internship_submission_form2'::regclass;
  IF referencing_fks > 0 THEN
    RAISE EXCEPTION 'Migration B: % foreign key(s) reference internship_submission_form2; replacing its primary key would fail.',
      referencing_fks;
  END IF;

  email_idx := to_regclass('public.internship_email_unique');
  IF email_idx IS NOT NULL THEN
    SELECT (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
             WHERE k.ordinality <= i.indnkeyatts)
      INTO email_cols
      FROM pg_index i
     WHERE i.indexrelid = email_idx
       AND i.indrelid = 'public.internship_submission_form2'::regclass
       AND i.indisunique AND i.indpred IS NULL;
    IF email_cols IS DISTINCT FROM ARRAY['college_email']::text[] THEN
      RAISE EXCEPTION 'Migration B: internship_email_unique exists but is not a plain unique key on (college_email) of internship_submission_form2.';
    END IF;
  END IF;
END $$;

-- 1. window_id column and foreign key (all existing values are NULL, so
--    validation cannot fail).
ALTER TABLE public.internship_submission_form2
  ADD COLUMN IF NOT EXISTS window_id INTEGER NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_window_fkey'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_window_fkey
      FOREIGN KEY (window_id) REFERENCES public.submission(submission_id)
      NOT VALID;
  END IF;
END $$;

ALTER TABLE public.internship_submission_form2
  VALIDATE CONSTRAINT internship_submission_form2_window_fkey;

CREATE INDEX IF NOT EXISTS idx_internship_submission_form2_window_id
  ON public.internship_submission_form2 (window_id);

-- 2. session_year NOT NULL (NULL rows were rejected by the preflight).
ALTER TABLE public.internship_submission_form2
  ALTER COLUMN session_year SET NOT NULL;

-- 3. Primary key (entry_number, session_year).
DO $$
DECLARE
  pk_cols text[];
BEGIN
  SELECT (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
            FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
            JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
    INTO pk_cols
    FROM pg_constraint c
   WHERE c.conrelid = 'public.internship_submission_form2'::regclass
     AND c.contype = 'p';
  IF pk_cols = ARRAY['entry_number']::text[] THEN
    ALTER TABLE public.internship_submission_form2
      DROP CONSTRAINT internship_submission_pkey;
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_pkey PRIMARY KEY (entry_number, session_year);
  END IF;
END $$;

-- 4. Replace UNIQUE (college_email) with UNIQUE (college_email, session_year).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_email_unique' AND contype = 'u'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      DROP CONSTRAINT internship_email_unique;
  ELSIF to_regclass('public.internship_email_unique') IS NOT NULL THEN
    DROP INDEX public.internship_email_unique;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_email_session_unique'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_email_session_unique UNIQUE (college_email, session_year);
  END IF;
END $$;

COMMIT;
