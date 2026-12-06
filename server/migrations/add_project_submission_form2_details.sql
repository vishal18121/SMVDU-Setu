ALTER TABLE public.project_submission_form2
  ADD COLUMN IF NOT EXISTS project_title VARCHAR(255),
  ADD COLUMN IF NOT EXISTS year INTEGER,
  ADD COLUMN IF NOT EXISTS entry_numbers JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS mentor_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS school VARCHAR(100),
  ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_project_submission_form2_year_school
  ON public.project_submission_form2 (year, school);
