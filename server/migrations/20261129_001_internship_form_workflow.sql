-- Internship Form-I/Form-II workflow. Form-I is user-managed and is verified
-- here, never created or altered. Legacy internship_submission rows are
-- preserved by renaming the relation only after a fail-fast preflight.
BEGIN;

LOCK TABLE public.submission IN SHARE ROW EXCLUSIVE MODE;

DO $$
BEGIN
  IF to_regclass('public.internship_submission') IS NOT NULL THEN
    EXECUTE 'LOCK TABLE public.internship_submission IN ACCESS EXCLUSIVE MODE';
  END IF;
END $$;

DO $$
DECLARE
  form1_type record;
  form1_pk text[];
  expected_form1_pk text[] := ARRAY['entry_number', 'session_year'];
  source_table regclass := to_regclass('public.internship_submission');
  target_table regclass := to_regclass('public.internship_submission_form2');
  missing_columns text[];
  bad_rows bigint;
  inbound_fks bigint;
  event_key_type text;
  event_key_length integer;
  legacy_submission_id_default text;
  legacy_submission_id_identity "char";
  legacy_submission_id_sequence text;
  form1_checks text[];
BEGIN
  IF to_regclass('public.internship_submission_form1') IS NULL THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: public.internship_submission_form1 is missing.';
  END IF;
  IF to_regclass('public.student_login') IS NULL OR to_regclass('public.submission') IS NULL
     OR to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: student_login, submission, and notifications are required.';
  END IF;
  IF target_table IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: internship_submission_form2 already exists; inspect its schema and migration history before proceeding.';
  END IF;

  SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
    INTO form1_pk
    FROM pg_constraint c
    JOIN unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality) ON TRUE
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum
   WHERE c.conrelid = 'public.internship_submission_form1'::regclass
     AND c.contype = 'p';
  IF form1_pk IS DISTINCT FROM expected_form1_pk THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: Form-I primary key must be (entry_number, session_year).';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form1'
       AND column_name = 'entry_number' AND data_type = 'character varying'
       AND character_maximum_length = 50 AND is_nullable = 'NO'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form1'
       AND column_name = 'session_year' AND data_type = 'integer' AND is_nullable = 'NO'
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: Form-I entry_number must be NOT NULL VARCHAR(50), and session_year must be NOT NULL INTEGER.';
  END IF;
  IF EXISTS (
    SELECT expected.column_name, expected.data_type, expected.max_length, expected.nullable
      FROM (VALUES
        ('name','character varying',100,'NO'),
        ('college_email','character varying',150,'NO'),
        ('mode','character varying',10,'NO'),
        ('internship_area','character varying',150,'NO'),
        ('title_of_work','character varying',200,'NO'),
        ('description','text',NULL,'NO'),
        ('location','character varying',100,'NO'),
        ('start_date','date',NULL,'NO'),
        ('end_date','date',NULL,'NO')
      ) expected(column_name, data_type, max_length, nullable)
     WHERE NOT EXISTS (
       SELECT 1 FROM information_schema.columns actual
        WHERE actual.table_schema = 'public'
          AND actual.table_name = 'internship_submission_form1'
          AND actual.column_name = expected.column_name
          AND actual.data_type = expected.data_type
          AND actual.character_maximum_length IS NOT DISTINCT FROM expected.max_length
          AND actual.is_nullable = expected.nullable
     )
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: Form-I columns/types/nullability do not match the approved contract.';
  END IF;

  -- Verify the manually-created Form-I integrity contract, not just its columns.
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint fk
     WHERE fk.conrelid = 'public.internship_submission_form1'::regclass
       AND fk.contype = 'f'
       AND fk.confrelid = 'public.student_login'::regclass
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(fk.conkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = k.attnum)
           = ARRAY['entry_number','college_email']::text[]
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(fk.confkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = fk.confrelid AND a.attnum = k.attnum)
           = ARRAY['entry_number','college_email']::text[]
  ) OR NOT EXISTS (
    SELECT 1
      FROM pg_index key_index
     WHERE key_index.indrelid = 'public.student_login'::regclass
       AND key_index.indisunique AND key_index.indisvalid AND key_index.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(key_index.indkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = key_index.indrelid AND a.attnum = k.attnum
             WHERE k.ordinality <= key_index.indnkeyatts)
           = ARRAY['entry_number','college_email']::text[]
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: Form-I must reference the unique student identity key (entry_number, college_email).';
  END IF;

  SELECT array_agg(lower(pg_get_constraintdef(c.oid)))
    INTO form1_checks
    FROM pg_constraint c
   WHERE c.conrelid = 'public.internship_submission_form1'::regclass AND c.contype = 'c';
  IF NOT EXISTS (
       SELECT 1 FROM unnest(COALESCE(form1_checks, ARRAY[]::text[])) d(definition)
        WHERE regexp_replace(definition, '[[:space:]()]', '', 'g') ~ 'mode.*online.*offline.*mixed'
     ) OR NOT EXISTS (
       SELECT 1 FROM unnest(COALESCE(form1_checks, ARRAY[]::text[])) d(definition)
        WHERE regexp_replace(definition, '[[:space:]()]', '', 'g') ~ 'char_length.*entry_number.*<=10'
     ) OR NOT EXISTS (
       SELECT 1 FROM unnest(COALESCE(form1_checks, ARRAY[]::text[])) d(definition)
        WHERE regexp_replace(definition, '[[:space:]()]', '', 'g') ~ 'end_date>=start_date'
     ) OR NOT EXISTS (
       SELECT 1 FROM unnest(COALESCE(form1_checks, ARRAY[]::text[])) d(definition)
        WHERE regexp_replace(definition, '[[:space:]()]', '', 'g') ~ 'end_date<=.*start_date.*365days.*interval'
     ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: Form-I mode, entry length, date-order, and 365-day duration checks are required.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login' AND column_name = 'entry_number'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login' AND column_name = 'college_email'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login' AND column_name = 'school'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login' AND column_name = 'year'
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: student_login must provide entry_number, college_email, school, and year.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'submission'
       AND column_name = 'submission_id' AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'submission' AND column_name = 'form_type'
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: submission must provide INTEGER submission_id and form_type.';
  END IF;
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index submission_key
     WHERE submission_key.indrelid = 'public.submission'::regclass
       AND submission_key.indisunique AND submission_key.indisvalid AND submission_key.indpred IS NULL
       AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
              FROM unnest(submission_key.indkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = submission_key.indrelid AND a.attnum = k.attnum
             WHERE k.ordinality <= submission_key.indnkeyatts)
           = ARRAY['submission_id']::text[]
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: submission.submission_id must be a primary or unique key for window references.';
  END IF;
  SELECT data_type, character_maximum_length
    INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'event_key';
  IF NOT FOUND OR event_key_type <> 'character varying' OR event_key_length < 80 THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: notifications.event_key must be VARCHAR(80) or wider for idempotent publication notices.';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    JOIN pg_class idx ON idx.oid = i.indexrelid
    WHERE i.indrelid = 'public.notifications'::regclass
      AND idx.relname = 'uq_notifications_student_event'
      AND i.indisunique AND i.indisvalid
      AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
             FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
             JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
            WHERE k.ordinality <= i.indnkeyatts)
          = ARRAY['recipient_student_entry_number','event_key']::text[]
      AND regexp_replace(COALESCE(pg_get_expr(i.indpred, i.indrelid), ''), '[[:space:]()]', '', 'g')
          = 'recipient_student_entry_numberISNOTNULLANDevent_keyISNOTNULL'
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: uq_notifications_student_event partial unique index is required for retry-safe publication notices.';
  END IF;

  IF source_table IS NOT NULL THEN
    SELECT ARRAY_AGG(required.column_name ORDER BY required.column_name)
      INTO missing_columns
      FROM unnest(ARRAY[
        'submission_id','window_id','entry_number','name','college_email','mode',
        'internship_area','title_of_work','description','location','start_date',
        'end_date','certificate_image','github_link','session_year'
      ]) required(column_name)
     WHERE NOT EXISTS (
       SELECT 1 FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = 'internship_submission'
          AND c.column_name = required.column_name
     );
    IF missing_columns IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: missing expected columns: %.', missing_columns;
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'internship_submission'
         AND column_name = 'entry_number' AND data_type = 'character varying'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'internship_submission'
         AND column_name = 'session_year' AND data_type = 'integer'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'internship_submission'
         AND column_name = 'submission_id' AND data_type = 'integer'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'internship_submission'
         AND column_name = 'window_id' AND data_type = 'integer'
    ) THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: entry_number VARCHAR, session_year INTEGER, submission_id INTEGER, and window_id INTEGER are required.';
    END IF;
    SELECT COUNT(*) INTO bad_rows
      FROM public.internship_submission legacy
     WHERE legacy.submission_id IS NULL OR legacy.entry_number IS NULL
        OR legacy.name IS NULL OR legacy.college_email IS NULL OR legacy.mode IS NULL
        OR legacy.internship_area IS NULL OR legacy.title_of_work IS NULL
        OR legacy.description IS NULL OR legacy.start_date IS NULL OR legacy.end_date IS NULL
        OR legacy.certificate_image IS NULL OR legacy.session_year IS NULL
        OR char_length(legacy.entry_number) > 10 OR legacy.end_date < legacy.start_date
        OR legacy.end_date > legacy.start_date + INTERVAL '365 days'
        OR legacy.mode NOT IN ('online', 'offline', 'mixed')
        OR legacy.title_of_work = '' OR legacy.internship_area = '' OR legacy.description = ''
        OR (legacy.github_link IS NOT NULL AND legacy.github_link NOT LIKE 'https://github.com/%');
    IF bad_rows > 0 THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: % row(s) violate Form-II required fields or validation rules.', bad_rows;
    END IF;
    SELECT COUNT(*) INTO bad_rows
      FROM (
        SELECT entry_number, session_year
          FROM public.internship_submission
         GROUP BY entry_number, session_year
        HAVING COUNT(*) > 1
      ) duplicates;
    IF bad_rows > 0 THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: duplicate student/session Form-II rows exist.';
    END IF;
    SELECT COUNT(*) INTO bad_rows
      FROM (
        SELECT submission_id
          FROM public.internship_submission
         GROUP BY submission_id
        HAVING COUNT(*) > 1
      ) duplicates;
    IF bad_rows > 0 THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: duplicate submission_id values exist.';
    END IF;

    SELECT a.attidentity, pg_get_expr(d.adbin, d.adrelid),
           pg_get_serial_sequence('public.internship_submission', 'submission_id')
      INTO legacy_submission_id_identity, legacy_submission_id_default, legacy_submission_id_sequence
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE a.attrelid = source_table AND a.attname = 'submission_id' AND NOT a.attisdropped;
    IF COALESCE(legacy_submission_id_identity, '') NOT IN ('a','d')
       AND legacy_submission_id_default IS NOT NULL
       AND (legacy_submission_id_default NOT LIKE 'nextval(%' OR legacy_submission_id_sequence IS NULL) THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: submission_id has an unmanaged default; review its sequence before migration.';
    END IF;
    IF legacy_submission_id_sequence IS NULL
       AND to_regclass('public.internship_submission_form2_submission_id_seq') IS NOT NULL THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: internship_submission_form2_submission_id_seq already exists but is not owned by submission_id.';
    END IF;
    IF legacy_submission_id_identity IN ('a','d') AND legacy_submission_id_sequence IS NULL THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: identity column has no discoverable owned sequence.';
    END IF;

    IF NOT EXISTS (
      SELECT 1
        FROM pg_constraint fk
       WHERE fk.conrelid = source_table
         AND fk.contype = 'f'
         AND fk.confrelid = 'public.submission'::regclass
         AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
                FROM unnest(fk.conkey) WITH ORDINALITY k(attnum, ordinality)
                JOIN pg_attribute a ON a.attrelid = fk.conrelid AND a.attnum = k.attnum)
             = ARRAY['window_id']::text[]
         AND (SELECT array_agg(a.attname::text ORDER BY k.ordinality)
                FROM unnest(fk.confkey) WITH ORDINALITY k(attnum, ordinality)
                JOIN pg_attribute a ON a.attrelid = fk.confrelid AND a.attnum = k.attnum)
             = ARRAY['submission_id']::text[]
    ) THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: window_id must reference submission.submission_id.';
    END IF;
    SELECT COUNT(*) INTO bad_rows
      FROM public.internship_submission legacy
      LEFT JOIN public.internship_submission_form1 form1
        ON form1.entry_number = legacy.entry_number
       AND form1.session_year = legacy.session_year
     WHERE form1.entry_number IS NULL;
    IF bad_rows > 0 THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: % Form-II row(s) lack a same-student, same-session Form-I record.', bad_rows;
    END IF;
    SELECT COUNT(*) INTO bad_rows
      FROM public.internship_submission legacy
      LEFT JOIN public.student_login student
        ON student.entry_number = legacy.entry_number
       AND student.college_email = legacy.college_email
     WHERE student.entry_number IS NULL;
    IF bad_rows > 0 THEN
      RAISE EXCEPTION 'Cannot preserve legacy internship submissions: % Form-II row(s) do not match the current student identity key.', bad_rows;
    END IF;
    SELECT COUNT(*) INTO inbound_fks
      FROM pg_constraint c
     WHERE c.contype = 'f' AND c.confrelid = source_table;
    IF inbound_fks > 0 THEN
      RAISE EXCEPTION 'Cannot replace the legacy internship primary key: % inbound foreign key(s) must be reviewed first.', inbound_fks;
    END IF;
  END IF;

  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications'
       AND column_name = 'event_key' AND data_type = 'character varying'
       AND character_maximum_length < 80
  ) THEN
    RAISE EXCEPTION 'Cannot prepare internship forms: notifications.event_key must support at least 80 characters.';
  END IF;
END $$;

DO $$
BEGIN
  IF to_regclass('public.internship_submission') IS NOT NULL THEN
    ALTER TABLE public.internship_submission RENAME TO internship_submission_form2;
  ELSE
    CREATE TABLE public.internship_submission_form2 (
      submission_id INTEGER GENERATED BY DEFAULT AS IDENTITY UNIQUE,
      window_id INTEGER REFERENCES public.submission(submission_id),
      entry_number VARCHAR(50) NOT NULL,
      name VARCHAR(100) NOT NULL,
      college_email VARCHAR(150) NOT NULL,
      mode VARCHAR(10) NOT NULL CHECK (mode IN ('online', 'offline', 'mixed')),
      internship_area VARCHAR(150) NOT NULL,
      title_of_work VARCHAR(200) NOT NULL,
      description TEXT NOT NULL,
      location VARCHAR(100),
      start_date DATE NOT NULL,
      end_date DATE NOT NULL,
      certificate_image TEXT NOT NULL,
      github_link VARCHAR(255),
      session_year INTEGER NOT NULL,
      CONSTRAINT internship_submission_form2_pkey PRIMARY KEY (entry_number, session_year),
      CONSTRAINT internship_submission_form2_entry_length_check CHECK (char_length(entry_number) <= 10),
      CONSTRAINT internship_submission_form2_date_check CHECK (end_date >= start_date),
      CONSTRAINT internship_submission_form2_duration_check CHECK (end_date <= start_date + INTERVAL '365 days'),
      CONSTRAINT internship_submission_form2_github_check CHECK (github_link IS NULL OR github_link LIKE 'https://github.com/%'),
      CONSTRAINT internship_submission_form2_student_fkey
        FOREIGN KEY (entry_number, college_email)
        REFERENCES public.student_login(entry_number, college_email),
      CONSTRAINT internship_submission_form2_form1_fkey
        FOREIGN KEY (entry_number, session_year)
        REFERENCES public.internship_submission_form1(entry_number, session_year)
    );
  END IF;
END $$;

-- Both creation paths must return a stable, generated integer ID. For a legacy
-- rename, preserve all existing IDs and advance only the sequence if it could
-- otherwise generate a value already present in the table.
DO $$
DECLARE
  identity_mode "char";
  default_expression text;
  sequence_name text;
  sequence_oid regclass;
  sequence_type oid;
  sequence_last_value bigint;
  sequence_is_called boolean;
  maximum_id bigint;
BEGIN
  SELECT a.attidentity, pg_get_expr(d.adbin, d.adrelid),
         pg_get_serial_sequence('public.internship_submission_form2', 'submission_id')
    INTO identity_mode, default_expression, sequence_name
    FROM pg_attribute a
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
   WHERE a.attrelid = 'public.internship_submission_form2'::regclass
     AND a.attname = 'submission_id' AND NOT a.attisdropped;

  IF identity_mode IN ('a','d') THEN
    IF sequence_name IS NULL THEN
      RAISE EXCEPTION 'Cannot prepare Form-II: identity submission_id has no owned sequence.';
    END IF;
    sequence_oid := sequence_name::regclass;
  ELSE
    IF default_expression IS NOT NULL
       AND (default_expression NOT LIKE 'nextval(%' OR sequence_name IS NULL) THEN
      RAISE EXCEPTION 'Cannot prepare Form-II: submission_id has an unmanaged default; refusing to replace it.';
    END IF;
    IF sequence_name IS NULL THEN
      IF to_regclass('public.internship_submission_form2_submission_id_seq') IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot prepare Form-II: sequence name internship_submission_form2_submission_id_seq is already in use.';
      END IF;
      CREATE SEQUENCE public.internship_submission_form2_submission_id_seq AS INTEGER;
      sequence_name := 'public.internship_submission_form2_submission_id_seq';
      sequence_oid := sequence_name::regclass;
      EXECUTE format(
        'ALTER TABLE public.internship_submission_form2 ALTER COLUMN submission_id SET DEFAULT nextval(%L::regclass)',
        sequence_name
      );
    ELSE
      sequence_oid := sequence_name::regclass;
      EXECUTE format(
        'ALTER TABLE public.internship_submission_form2 ALTER COLUMN submission_id SET DEFAULT nextval(%L::regclass)',
        sequence_name
      );
    END IF;
    EXECUTE format('ALTER SEQUENCE %s OWNED BY public.internship_submission_form2.submission_id', sequence_oid);
  END IF;

  SELECT seqtypid INTO sequence_type FROM pg_sequence WHERE seqrelid = sequence_oid;
  IF sequence_type IS DISTINCT FROM 'integer'::regtype THEN
    RAISE EXCEPTION 'Cannot prepare Form-II: submission_id sequence must generate INTEGER values.';
  END IF;

  SELECT MAX(submission_id)::bigint INTO maximum_id
    FROM public.internship_submission_form2;
  IF maximum_id >= 2147483647 THEN
    RAISE EXCEPTION 'Cannot prepare Form-II: no INTEGER submission_id remains available for future inserts.';
  END IF;

  ALTER TABLE public.internship_submission_form2 ALTER COLUMN submission_id SET NOT NULL;
  EXECUTE format('SELECT last_value, is_called FROM %s', sequence_oid)
    INTO sequence_last_value, sequence_is_called;
  IF maximum_id IS NOT NULL
     AND (sequence_last_value < maximum_id
          OR (sequence_last_value = maximum_id AND NOT sequence_is_called)) THEN
    PERFORM setval(sequence_oid, GREATEST(maximum_id, 1), TRUE);
  END IF;
END $$;

-- Normalize the preserved legacy table to the approved Form-II identity.
DO $$
DECLARE
  pk_name text;
  email_constraint text;
  email_index text;
  has_composite_pk boolean;
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'internship_submission_form2'
       AND column_name = 'submission_id'
  ) THEN
    SELECT c.conname INTO pk_name
      FROM pg_constraint c
     WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'p';
    SELECT EXISTS (
      SELECT 1 FROM pg_constraint c
      WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'p'
        AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
               FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
               JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
            = ARRAY['entry_number','session_year']::text[]
    ) INTO has_composite_pk;
    IF pk_name IS NOT NULL AND NOT has_composite_pk THEN
      EXECUTE format('ALTER TABLE public.internship_submission_form2 DROP CONSTRAINT %I', pk_name);
    END IF;
    ALTER TABLE public.internship_submission_form2
      ALTER COLUMN entry_number TYPE VARCHAR(50),
      ALTER COLUMN session_year SET NOT NULL;
    IF NOT has_composite_pk THEN
      ALTER TABLE public.internship_submission_form2
        ADD CONSTRAINT internship_submission_form2_pkey PRIMARY KEY (entry_number, session_year);
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint c
       WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'u'
         AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
                FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
             = ARRAY['submission_id']::text[]
    ) THEN
      ALTER TABLE public.internship_submission_form2
        ADD CONSTRAINT internship_submission_form2_submission_id_key UNIQUE (submission_id);
    END IF;

    FOR email_constraint IN
      SELECT c.conname
        FROM pg_constraint c
       WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'u'
         AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
                FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
                JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
             = ARRAY['college_email']::text[]
    LOOP
      EXECUTE format('ALTER TABLE public.internship_submission_form2 DROP CONSTRAINT %I', email_constraint);
    END LOOP;
    FOR email_index IN
      SELECT idx.relname
        FROM pg_index i
        JOIN pg_class idx ON idx.oid = i.indexrelid
       WHERE i.indrelid = 'public.internship_submission_form2'::regclass
         AND i.indisunique AND i.indpred IS NULL
         AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
                FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ordinality)
                JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
               WHERE k.ordinality <= i.indnkeyatts)
             = ARRAY['college_email']::text[]
    LOOP
      EXECUTE format('DROP INDEX %I.%I', 'public', email_index);
    END LOOP;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'f'
       AND c.confrelid = 'public.internship_submission_form1'::regclass
       AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
              FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
           = ARRAY['entry_number','session_year']::text[]
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_form1_fkey
      FOREIGN KEY (entry_number, session_year)
      REFERENCES public.internship_submission_form1(entry_number, session_year);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.internship_submission_form2'::regclass AND c.contype = 'f'
       AND c.confrelid = 'public.student_login'::regclass
       AND (SELECT ARRAY_AGG(a.attname::text ORDER BY k.ordinality)
              FROM unnest(c.conkey) WITH ORDINALITY k(attnum, ordinality)
              JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.attnum)
           = ARRAY['entry_number','college_email']::text[]
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_student_fkey
      FOREIGN KEY (entry_number, college_email)
      REFERENCES public.student_login(entry_number, college_email);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_mode_check'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_mode_check
      CHECK (mode IN ('online', 'offline', 'mixed'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_entry_length_check'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_entry_length_check
      CHECK (char_length(entry_number) <= 10);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_date_check'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_date_check CHECK (end_date >= start_date);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_duration_check'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_duration_check
      CHECK (end_date <= start_date + INTERVAL '365 days');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.internship_submission_form2'::regclass
       AND conname = 'internship_submission_form2_github_check'
  ) THEN
    ALTER TABLE public.internship_submission_form2
      ADD CONSTRAINT internship_submission_form2_github_check
      CHECK (github_link IS NULL OR github_link LIKE 'https://github.com/%');
  END IF;
END $$;

CREATE TABLE public.internship_form_publication (
  submission_id INTEGER PRIMARY KEY REFERENCES public.submission(submission_id) ON DELETE CASCADE,
  published_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMIT;
