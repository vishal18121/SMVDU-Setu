-- PR-003 Phase B (cutover): switch the primary key to submission_id and enable
-- one submission per student per known academic year. Apply only after Phase A
-- succeeded and the application release is prepared to use submission_id.
-- The transaction is atomic, but requires an ACCESS EXCLUSIVE table lock.

BEGIN;

LOCK TABLE public.internship_submission IN ACCESS EXCLUSIVE MODE;

DO $$
DECLARE
  current_pk_name TEXT;
  current_pk_columns TEXT[];
  email_unique_names TEXT[];
  email_attnum SMALLINT;
  inbound_fk_count INTEGER;
BEGIN
  SELECT array_agg(attribute.attname::TEXT ORDER BY key_column.ordinality)
    INTO current_pk_columns
    FROM pg_constraint constraint_row
    JOIN LATERAL unnest(constraint_row.conkey) WITH ORDINALITY
      AS key_column(attnum, ordinality) ON TRUE
    JOIN pg_attribute attribute
      ON attribute.attrelid = constraint_row.conrelid
     AND attribute.attnum = key_column.attnum
   WHERE constraint_row.conrelid = 'public.internship_submission'::regclass
     AND constraint_row.contype = 'p';

  SELECT conname INTO current_pk_name
    FROM pg_constraint
   WHERE conrelid = 'public.internship_submission'::regclass
     AND contype = 'p';

  IF current_pk_name IS NULL OR current_pk_columns <> ARRAY['entry_number']::TEXT[] THEN
    RAISE EXCEPTION 'Expected the existing entry_number primary key; found %', current_pk_columns;
  END IF;

  SELECT count(*) INTO inbound_fk_count
    FROM pg_constraint
   WHERE contype = 'f'
     AND confrelid = 'public.internship_submission'::regclass;
  IF inbound_fk_count <> 0 THEN
    RAISE EXCEPTION 'Cannot replace internship_submission primary key: % inbound foreign key(s) exist', inbound_fk_count;
  END IF;

  SELECT attribute.attnum INTO email_attnum
    FROM pg_attribute attribute
   WHERE attribute.attrelid = 'public.internship_submission'::regclass
     AND attribute.attname = 'college_email'
     AND NOT attribute.attisdropped;

  SELECT array_agg(conname::TEXT) INTO email_unique_names
    FROM pg_constraint
   WHERE conrelid = 'public.internship_submission'::regclass
     AND contype = 'u'
     AND conkey = ARRAY[email_attnum]::SMALLINT[];

  IF COALESCE(array_length(email_unique_names, 1), 0) <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one single-column college_email unique constraint; found %', email_unique_names;
  END IF;

  EXECUTE format('ALTER TABLE public.internship_submission DROP CONSTRAINT %I', current_pk_name);
  EXECUTE format('ALTER TABLE public.internship_submission DROP CONSTRAINT %I', email_unique_names[1]);
END
$$;

-- Fail and roll back if existing known-year duplicates violate the approved rule.
CREATE UNIQUE INDEX internship_submission_entry_year_uidx
  ON public.internship_submission (entry_number, session_year)
  WHERE session_year IS NOT NULL;

ALTER TABLE public.internship_submission
  ADD CONSTRAINT internship_submission_pkey
  PRIMARY KEY USING INDEX internship_submission_submission_id_uidx;

COMMIT;
