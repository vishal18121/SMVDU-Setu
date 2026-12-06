-- Migration A: create public.internship_form_publication.
--
-- Purpose
--   A window (public.submission row) is published to students exactly when a
--   row with its submission_id exists in this table. Window creation never
--   inserts here; only the coordinator's explicit publish request does.
--   The table definition mirrors the contract in
--   20261130_001_internship_form_runtime_contract.sql (no published_by column).
--   That earlier migration (and 20261129_001) is superseded for the dev schema:
--   its preflight aborts there. Do not apply it.
--
-- Preconditions (checked below, abort with an exception otherwise)
--   * public.submission is a table and submission_id is an INTEGER column with
--     a primary or unique (non-partial, valid) single-column key.
--   * If public.internship_form_publication already exists it must match the
--     contract: submission_id INTEGER primary key, published_at TIMESTAMPTZ
--     NOT NULL DEFAULT now()/CURRENT_TIMESTAMP, and a foreign key to
--     public.submission(submission_id) with ON DELETE CASCADE.
--
-- Idempotency
--   Safe to re-run: an existing table that matches the contract is left as is.
--   No rows are inserted, updated or deleted.
--
-- Backup before applying (optional, table is new on dev):
--   \copy public.internship_form_publication TO 'internship_form_publication.bak.csv' CSV HEADER
--
-- Rollback (loses publication state; take the COPY backup above first):
--   BEGIN;
--   DROP TABLE public.internship_form_publication;
--   COMMIT;
--   After rollback, students no longer see Internship windows, because
--   GET /submission-window/active requires a publication row.
BEGIN;

LOCK TABLE public.submission IN SHARE ROW EXCLUSIVE MODE;

DO $$
DECLARE
  submission_kind "char";
  submission_id_type oid;
  publication_kind "char";
  publication_id_type oid;
  publication_time_type oid;
  publication_pk text[];
BEGIN
  SELECT relkind INTO submission_kind
    FROM pg_class WHERE oid = to_regclass('public.submission');
  IF submission_kind IS DISTINCT FROM 'r' THEN
    RAISE EXCEPTION 'Migration A: public.submission must be an existing table.';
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
    RAISE EXCEPTION 'Migration A: submission.submission_id must be an INTEGER primary or unique key.';
  END IF;

  SELECT relkind INTO publication_kind
    FROM pg_class WHERE oid = to_regclass('public.internship_form_publication');
  IF publication_kind IS NOT NULL AND publication_kind <> 'r' THEN
    RAISE EXCEPTION 'Migration A: public.internship_form_publication exists but is not a table.';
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
              IN ('now()','transaction_timestamp()','current_timestamp')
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
      RAISE EXCEPTION 'Migration A: existing public.internship_form_publication does not match the required contract (submission_id integer PK with FK to submission ON DELETE CASCADE, published_at timestamptz NOT NULL default now()).';
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.internship_form_publication (
  submission_id INTEGER PRIMARY KEY
    REFERENCES public.submission(submission_id) ON DELETE CASCADE,
  published_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);

COMMIT;
