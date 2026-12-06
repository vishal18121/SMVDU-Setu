ALTER TABLE public.internship_submission
  ADD COLUMN IF NOT EXISTS window_id INTEGER;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'internship_submission_window_id_fkey'
       AND conrelid = 'public.internship_submission'::regclass
  ) THEN
    ALTER TABLE public.internship_submission
      ADD CONSTRAINT internship_submission_window_id_fkey
      FOREIGN KEY (window_id) REFERENCES public.submission(submission_id);
  END IF;
END
$$;
