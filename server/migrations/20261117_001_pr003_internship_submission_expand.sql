-- PR-003 Phase A (expand): add stable submission identity and optional window
-- association while retaining the current entry_number PK and email uniqueness.
-- Run this before deploying code that reads/writes submission_id or window_id.
-- This is a one-time, transactional migration; do not rerun after partial/manual
-- edits. It never assigns or rewrites historical window_id values; if the
-- column is absent, the newly added nullable column naturally starts as NULL.

BEGIN;

LOCK TABLE public.submission IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.internship_submission IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.internship_submission
  ADD COLUMN submission_id INTEGER;

CREATE SEQUENCE public.internship_submission_submission_id_seq AS INTEGER;
ALTER SEQUENCE public.internship_submission_submission_id_seq
  OWNED BY public.internship_submission.submission_id;
ALTER TABLE public.internship_submission
  ALTER COLUMN submission_id
  SET DEFAULT nextval('public.internship_submission_submission_id_seq'::regclass);

-- Existing rows receive generated surrogate IDs only; no historical academic
-- year or window association is inferred or changed.
UPDATE public.internship_submission
   SET submission_id = nextval('public.internship_submission_submission_id_seq'::regclass)
 WHERE submission_id IS NULL;

SELECT setval(
  'public.internship_submission_submission_id_seq'::regclass,
  COALESCE(MAX(submission_id), 1),
  COUNT(*) > 0
)
FROM public.internship_submission;

ALTER TABLE public.internship_submission
  ALTER COLUMN submission_id SET NOT NULL;

CREATE UNIQUE INDEX internship_submission_submission_id_uidx
  ON public.internship_submission (submission_id);

-- Accept only the two documented starting states: no window_id at all, or the
-- nullable INTEGER column and exact validated FK created by the older
-- add_internship_submission_window.sql migration. Any other shape aborts this
-- transaction before an unrelated constraint can be dropped.
DO $$
DECLARE
  internship_table REGCLASS := 'public.internship_submission'::regclass;
  submission_table REGCLASS := 'public.submission'::regclass;
  window_column_existed BOOLEAN;
  window_attnum SMALLINT;
  window_type OID;
  window_not_null BOOLEAN;
  window_has_default BOOLEAN;
  window_identity TEXT;
  window_generated TEXT;
  parent_id_attnum SMALLINT;
  parent_id_type OID;
  parent_year_attnum SMALLINT;
  parent_year_type OID;
  parent_year_not_null BOOLEAN;
  session_year_attnum SMALLINT;
  session_year_type OID;
  session_year_not_null BOOLEAN;
  existing_fk RECORD;
  recognized_old_fk_name TEXT;
  recognized_old_fk_count INTEGER := 0;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = internship_table
       AND attname = 'window_id'
       AND attnum > 0
       AND NOT attisdropped
  ) INTO window_column_existed;

  IF NOT window_column_existed THEN
    ALTER TABLE public.internship_submission
      ADD COLUMN window_id INTEGER;
  END IF;

  SELECT attnum, atttypid, attnotnull,
         EXISTS (
           SELECT 1 FROM pg_attrdef
            WHERE adrelid = attribute.attrelid
              AND adnum = attribute.attnum
         ),
         attidentity::TEXT, attgenerated::TEXT
    INTO window_attnum, window_type, window_not_null,
         window_has_default, window_identity, window_generated
    FROM pg_attribute attribute
   WHERE attrelid = internship_table
     AND attname = 'window_id'
     AND attnum > 0
     AND NOT attisdropped;

  IF window_attnum IS NULL
     OR window_type <> 'integer'::regtype
     OR window_not_null
     OR window_has_default
     OR window_identity <> ''
     OR window_generated <> '' THEN
    RAISE EXCEPTION
      'Unexpected internship_submission.window_id definition; expected nullable INTEGER with no default or generation';
  END IF;

  SELECT attnum, atttypid
    INTO parent_id_attnum, parent_id_type
    FROM pg_attribute
   WHERE attrelid = submission_table
     AND attname = 'submission_id'
     AND attnum > 0
     AND NOT attisdropped;
  SELECT attnum, atttypid, attnotnull
    INTO parent_year_attnum, parent_year_type, parent_year_not_null
    FROM pg_attribute
   WHERE attrelid = submission_table
     AND attname = 'year'
     AND attnum > 0
     AND NOT attisdropped;
  SELECT attnum, atttypid, attnotnull
    INTO session_year_attnum, session_year_type, session_year_not_null
    FROM pg_attribute
   WHERE attrelid = internship_table
     AND attname = 'session_year'
     AND attnum > 0
     AND NOT attisdropped;

  IF parent_id_attnum IS NULL
     OR parent_id_type <> 'integer'::regtype
     OR parent_year_attnum IS NULL
     OR parent_year_type <> 'integer'::regtype
     OR NOT parent_year_not_null
     OR session_year_attnum IS NULL
     OR session_year_type <> 'integer'::regtype
     OR session_year_not_null IS TRUE THEN
    RAISE EXCEPTION
      'Unexpected submission/year or internship_submission.session_year definition for the composite window/year relationship';
  END IF;

  FOR existing_fk IN
    SELECT conname, conkey, confrelid, confkey, confupdtype, confdeltype,
           confmatchtype, condeferrable, condeferred, convalidated
      FROM pg_constraint
     WHERE conrelid = internship_table
       AND contype = 'f'
       AND window_attnum = ANY (conkey)
  LOOP
    IF existing_fk.conkey IS DISTINCT FROM ARRAY[window_attnum]::SMALLINT[]
       OR existing_fk.confrelid <> submission_table
       OR existing_fk.confkey IS DISTINCT FROM ARRAY[parent_id_attnum]::SMALLINT[] THEN
      RAISE EXCEPTION
        'Unexpected foreign key % uses internship_submission.window_id; expected only window_id -> submission.submission_id',
        existing_fk.conname;
    END IF;

    IF existing_fk.confupdtype <> 'a'
       OR existing_fk.confdeltype <> 'a'
       OR existing_fk.confmatchtype <> 's'
       OR existing_fk.condeferrable
       OR existing_fk.condeferred
       OR NOT existing_fk.convalidated THEN
      RAISE EXCEPTION
        'Foreign key % has unexpected actions or validation state; refusing to replace it',
        existing_fk.conname;
    END IF;

    recognized_old_fk_count := recognized_old_fk_count + 1;
    recognized_old_fk_name := existing_fk.conname;
  END LOOP;

  IF window_column_existed AND recognized_old_fk_count <> 1 THEN
    RAISE EXCEPTION
      'Existing window_id column must have exactly one validated legacy FK to submission.submission_id; found %',
      recognized_old_fk_count;
  END IF;

  IF recognized_old_fk_count > 1 THEN
    RAISE EXCEPTION
      'Found multiple legacy window_id foreign keys; refusing to drop any of them';
  END IF;

  IF recognized_old_fk_count = 1 THEN
    EXECUTE format(
      'ALTER TABLE public.internship_submission DROP CONSTRAINT %I',
      recognized_old_fk_name
    );
  END IF;
END
$$;

-- This unique index is logically redundant with submission_id's primary key,
-- but PostgreSQL requires the exact referenced column pair for the composite FK.
CREATE UNIQUE INDEX submission_submission_id_year_uidx
  ON public.submission (submission_id, year);

-- A year-known/window-unknown historical row remains valid and updateable.
-- New/changed rows may keep window_id NULL, but a non-NULL window_id requires
-- a non-NULL academic year. The composite FK below checks that the pair matches.
ALTER TABLE public.internship_submission
  ADD CONSTRAINT internship_submission_window_year_fkey
  FOREIGN KEY (window_id, session_year)
  REFERENCES public.submission (submission_id, year)
  NOT VALID;

ALTER TABLE public.internship_submission
  ADD CONSTRAINT internship_submission_window_requires_year_check
  CHECK (window_id IS NULL OR session_year IS NOT NULL)
  NOT VALID;

-- Required by the approved business rule; no values are rewritten.
ALTER TABLE public.internship_submission
  ALTER COLUMN location DROP NOT NULL;

-- Assert required canonical columns remain NOT NULL. Date/GitHub checks and the
-- composite outbound student FK are deliberately untouched by this migration.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission'
       AND column_name = 'description' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'internship_submission.description must remain NOT NULL';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission'
       AND column_name = 'certificate_image' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'internship_submission.certificate_image must remain NOT NULL';
  END IF;
END
$$;

COMMIT;
