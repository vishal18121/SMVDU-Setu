ALTER TABLE public.submission
  ADD COLUMN IF NOT EXISTS form_type VARCHAR(5) NOT NULL DEFAULT 'FORM1';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'submission_form_type_check'
       AND conrelid = 'public.submission'::regclass
  ) THEN
    ALTER TABLE public.submission
      ADD CONSTRAINT submission_form_type_check
      CHECK (form_type IN ('FORM1', 'FORM2'));
  END IF;
END
$$;
