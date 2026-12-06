-- Reconcile an already-present Form-II table with the established application
-- contract. The composite student/session key remains the business identity;
-- submission_id is a stable technical identifier used by the API and retrieval.
BEGIN;

LOCK TABLE public.submission IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.internship_submission_form2 IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  form2_kind "char";
  submission_kind "char";
  form2_pk text[];
  submission_id_type oid;
  publication_kind "char";
  publication_id_type oid;
  publication_time_type oid;
  publication_pk text[];
  form2_sequence text;
  sequence_type oid;
  maximum_id bigint;
BEGIN
  SELECT relkind INTO form2_kind
    FROM pg_class WHERE oid = to_regclass('public.internship_submission_form2');
  IF form2_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: public.internship_submission_form2 must be an existing table.';
  END IF;

  SELECT relkind INTO submission_kind
    FROM pg_class WHERE oid = to_regclass('public.submission');
  IF submission_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: public.submission must be an existing table.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
       AND column_name = 'entry_number' AND data_type = 'character varying'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
       AND column_name = 'session_year' AND data_type = 'integer'
  ) THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: Form-II must have VARCHAR entry_number and INTEGER session_year.';
  END IF;
  IF EXISTS (
    SELECT required.column_name
      FROM unnest(ARRAY[
        'name','college_email','mode','internship_area','title_of_work','description',
        'location','start_date','end_date','certificate_image','github_link'
      ]::text[]) required(column_name)
      LEFT JOIN information_schema.columns actual
        ON actual.table_schema = 'public'
       AND actual.table_name = 'internship_submission_form2'
       AND actual.column_name = required.column_name
     WHERE actual.column_name IS NULL
  ) THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: Form-II is missing one or more established submission columns.';
  END IF;
  IF EXISTS (
    SELECT required.column_name
      FROM unnest(ARRAY[
        'professor_id','year','type','form_type','start_date','end_date'
      ]::text[]) required(column_name)
      LEFT JOIN information_schema.columns actual
        ON actual.table_schema = 'public'
       AND actual.table_name = 'submission'
       AND actual.column_name = required.column_name
     WHERE actual.column_name IS NULL
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_login'
       AND column_name IN ('professor_id','school')
     GROUP BY table_name HAVING COUNT(DISTINCT column_name) = 2
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login'
       AND column_name IN ('entry_number','school','year')
     GROUP BY table_name HAVING COUNT(DISTINCT column_name) = 3
  ) THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: active-window query prerequisites are incomplete.';
  END IF;

  SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
    INTO form2_pk
    FROM pg_constraint c
    JOIN unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality) ON TRUE
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
   WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'p';
  IF form2_pk IS DISTINCT FROM ARRAY['entry_number','session_year']::text[] THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: Form-II primary key must remain (entry_number, session_year).';
  END IF;

  SELECT a.atttypid INTO submission_id_type
    FROM pg_attribute a
   WHERE a.attrelid = 'public.submission'::regclass AND a.attname = 'submission_id'
     AND NOT a.attisdropped;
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
    RAISE EXCEPTION 'Cannot reconcile internship forms: submission.submission_id must be an INTEGER primary or unique key.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
       AND column_name = 'submission_id'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
         AND column_name = 'submission_id' AND data_type = 'integer' AND is_nullable = 'NO'
    ) OR EXISTS (
      SELECT 1 FROM public.internship_submission_form2
       WHERE submission_id IS NULL
    ) OR EXISTS (
      SELECT 1 FROM public.internship_submission_form2
       GROUP BY submission_id HAVING COUNT(*) > 1
    ) THEN
      RAISE EXCEPTION 'Cannot reconcile internship forms: existing Form-II submission_id values must be non-NULL, INTEGER, and unique.';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_attribute a
       WHERE a.attrelid = 'public.internship_submission_form2'::regclass
         AND a.attname = 'submission_id' AND a.attidentity IN ('a','d')
    ) AND pg_get_serial_sequence('public.internship_submission_form2','submission_id') IS NULL THEN
      RAISE EXCEPTION 'Cannot reconcile internship forms: existing submission_id lacks a verified generator.';
    END IF;
    form2_sequence := pg_get_serial_sequence('public.internship_submission_form2','submission_id');
    IF form2_sequence IS NOT NULL THEN
      SELECT s.seqtypid INTO sequence_type FROM pg_sequence s
       WHERE s.seqrelid = form2_sequence::regclass;
      IF sequence_type IS DISTINCT FROM 'integer'::regtype::oid THEN
        RAISE EXCEPTION 'Cannot reconcile internship forms: existing Form-II submission_id generator must use INTEGER values.';
      END IF;
    END IF;
  END IF;

  SELECT relkind INTO publication_kind
    FROM pg_class WHERE oid = to_regclass('public.internship_form_publication');
  IF publication_kind IS NOT NULL AND publication_kind <> 'r' THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: public.internship_form_publication exists but is not a table.';
  END IF;
  IF publication_kind = 'r' THEN
    SELECT atttypid INTO publication_id_type FROM pg_attribute
     WHERE attrelid = 'public.internship_form_publication'::regclass
       AND attname = 'submission_id' AND NOT attisdropped;
    SELECT atttypid INTO publication_time_type FROM pg_attribute
     WHERE attrelid = 'public.internship_form_publication'::regclass
       AND attname = 'published_at' AND NOT attisdropped;
    SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
      INTO publication_pk
      FROM pg_constraint c
      JOIN unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality) ON TRUE
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
     WHERE c.conrelid = 'public.internship_form_publication'::regclass AND c.contype = 'p';
    IF publication_id_type IS DISTINCT FROM 'integer'::regtype::oid
       OR publication_time_type IS DISTINCT FROM 'timestamp with time zone'::regtype::oid
       OR publication_pk IS DISTINCT FROM ARRAY['submission_id']::text[]
       OR NOT EXISTS (
         SELECT 1 FROM pg_attribute a
          WHERE a.attrelid = 'public.internship_form_publication'::regclass
            AND a.attname = 'published_at' AND a.attnotnull
            AND lower(pg_get_expr((SELECT d.adbin FROM pg_attrdef d
              WHERE d.adrelid = a.attrelid AND d.adnum = a.attnum), a.attrelid))
              IN ('now()','transaction_timestamp()')
       )
       OR NOT EXISTS (
         SELECT 1 FROM pg_constraint c
          WHERE c.conrelid = 'public.internship_form_publication'::regclass
            AND c.contype = 'f' AND c.confrelid = 'public.submission'::regclass
            AND c.confdeltype = 'c'
            AND c.conkey = ARRAY[(SELECT attnum FROM pg_attribute
              WHERE attrelid = 'public.internship_form_publication'::regclass
                AND attname = 'submission_id')]::smallint[]
            AND c.confkey = ARRAY[(SELECT attnum FROM pg_attribute
              WHERE attrelid = 'public.submission'::regclass AND attname = 'submission_id')]::smallint[]
       ) THEN
      RAISE EXCEPTION 'Cannot reconcile internship forms: existing publication table does not match the required submission_id/published_at contract.';
    END IF;
  END IF;
END $$;

DO $$
DECLARE
  form2_sequence text;
  maximum_id bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
       AND column_name = 'submission_id'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD COLUMN submission_id INTEGER GENERATED BY DEFAULT AS IDENTITY;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
     WHERE i.indrelid = 'public.internship_submission_form2'::regclass
       AND i.indisunique AND i.indisvalid AND i.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
             WHERE k.ordinality <= i.indnkeyatts)
           = ARRAY['submission_id']::text[]
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_submission_id_key UNIQUE (submission_id);
  END IF;

  form2_sequence := pg_get_serial_sequence('public.internship_submission_form2','submission_id');
  IF form2_sequence IS NULL THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: Form-II submission_id has no owned generator after normalization.';
  END IF;
  SELECT MAX(submission_id)::bigint INTO maximum_id
    FROM public.internship_submission_form2;
  IF maximum_id >= 2147483647 THEN
    RAISE EXCEPTION 'Cannot reconcile internship forms: no INTEGER submission_id remains for future inserts.';
  END IF;
  PERFORM setval(form2_sequence::regclass, GREATEST(COALESCE(maximum_id, 0), 1), maximum_id IS NOT NULL);
END $$;

CREATE TABLE IF NOT EXISTS public.internship_form_publication (
  submission_id INTEGER PRIMARY KEY
    REFERENCES public.submission(submission_id) ON DELETE CASCADE,
  published_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMIT;
