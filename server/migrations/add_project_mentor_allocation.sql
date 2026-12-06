BEGIN;

CREATE TABLE IF NOT EXISTS public.project_mentor_teams (
  id BIGSERIAL PRIMARY KEY,
  group_id VARCHAR(64) NOT NULL UNIQUE,
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL CHECK (academic_session BETWEEN 2000 AND 2099),
  admission_year INTEGER NOT NULL CHECK (admission_year BETWEEN 2000 AND 2099),
  degree VARCHAR(8) NOT NULL,
  created_by VARCHAR(50) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'SUBMITTED', 'ALLOCATED', 'WAITLISTED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.project_mentor_team_members (
  id BIGSERIAL PRIMARY KEY,
  team_id BIGINT NOT NULL
    REFERENCES public.project_mentor_teams(id) ON DELETE CASCADE,
  academic_session INTEGER NOT NULL,
  entry_number VARCHAR(50) NOT NULL,
  student_name VARCHAR(150) NOT NULL,
  member_order INTEGER NOT NULL CHECK (member_order > 0),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (team_id, entry_number),
  UNIQUE (team_id, member_order),
  UNIQUE (academic_session, entry_number)
);

CREATE TABLE IF NOT EXISTS public.project_mentor_faculty_settings (
  school_name VARCHAR(200) NOT NULL,
  professor_id VARCHAR(10) NOT NULL,
  max_teams INTEGER NOT NULL DEFAULT 4 CHECK (max_teams >= 0),
  is_available BOOLEAN NOT NULL DEFAULT TRUE,
  updated_by VARCHAR(10) REFERENCES public.professor_login(professor_id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (school_name, professor_id)
);

CREATE TABLE IF NOT EXISTS public.project_mentor_allocation_runs (
  id BIGSERIAL PRIMARY KEY,
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL CHECK (academic_session BETWEEN 2000 AND 2099),
  status VARCHAR(12) NOT NULL DEFAULT 'EXECUTED'
    CHECK (status IN ('EXECUTED', 'PUBLISHED')),
  executed_by VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  published_by VARCHAR(10) REFERENCES public.professor_login(professor_id),
  published_at TIMESTAMPTZ,
  UNIQUE (school, academic_session)
);

CREATE TABLE IF NOT EXISTS public.project_mentor_assignments (
  id BIGSERIAL PRIMARY KEY,
  run_id BIGINT NOT NULL
    REFERENCES public.project_mentor_allocation_runs(id) ON DELETE CASCADE,
  team_id BIGINT NOT NULL
    REFERENCES public.project_mentor_teams(id) ON DELETE CASCADE,
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL,
  professor_id VARCHAR(10),
  preference_rank INTEGER,
  status VARCHAR(12) NOT NULL CHECK (status IN ('ALLOCATED', 'WAITLISTED')),
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, team_id),
  CHECK (
    (status = 'ALLOCATED' AND professor_id IS NOT NULL AND preference_rank BETWEEN 1 AND 3)
    OR (status = 'WAITLISTED' AND professor_id IS NULL AND preference_rank IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_project_mentor_teams_school_session
  ON public.project_mentor_teams (school, academic_session, created_at);

CREATE INDEX IF NOT EXISTS idx_project_mentor_assignments_faculty_session
  ON public.project_mentor_assignments (school, academic_session, professor_id)
  WHERE status = 'ALLOCATED';

CREATE INDEX IF NOT EXISTS idx_project_mentor_team_members_entry
  ON public.project_mentor_team_members (entry_number);

-- Form-I deliberately has no member3_*, academic_session or subdomain columns (matches dev;
-- the code matches Form-I on session_year). Do not add them back.
ALTER TABLE public.project_submission_form1
  ADD COLUMN IF NOT EXISTS member1_name VARCHAR(150),
  ADD COLUMN IF NOT EXISTS member1_entry VARCHAR(20),
  ADD COLUMN IF NOT EXISTS num_members VARCHAR(10) NOT NULL DEFAULT 'None',
  ADD COLUMN IF NOT EXISTS team_id BIGINT,
  ADD COLUMN IF NOT EXISTS group_id VARCHAR(64),
  ADD COLUMN IF NOT EXISTS domain VARCHAR(150),
  ADD COLUMN IF NOT EXISTS faculty_preferences JSONB,
  ADD COLUMN IF NOT EXISTS submission_sequence BIGINT,
  ADD COLUMN IF NOT EXISTS submission_status VARCHAR(16) NOT NULL DEFAULT 'SUBMITTED';

CREATE SEQUENCE IF NOT EXISTS public.project_submission_form1_submission_sequence;

WITH sequenced AS (
  SELECT id,
         ROW_NUMBER() OVER (
           PARTITION BY session_year
           ORDER BY submitted_at, id
         ) AS sequence_number
    FROM public.project_submission_form1
   WHERE submission_sequence IS NULL
)
UPDATE public.project_submission_form1 submission
   SET submission_sequence = sequenced.sequence_number
  FROM sequenced
 WHERE submission.id = sequenced.id;

SELECT setval(
  'public.project_submission_form1_submission_sequence',
  GREATEST(COALESCE((SELECT MAX(submission_sequence) FROM public.project_submission_form1), 0), 1),
  COALESCE((SELECT MAX(submission_sequence) FROM public.project_submission_form1), 0) > 0
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'fk_project_form1_team'
       AND conrelid = 'public.project_submission_form1'::regclass
  ) THEN
    ALTER TABLE public.project_submission_form1
      ADD CONSTRAINT fk_project_form1_team
      FOREIGN KEY (team_id)
      REFERENCES public.project_mentor_teams(id);
  END IF;
END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_form1_team_submission
  ON public.project_submission_form1 (team_id)
  WHERE team_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_project_form1_fifo
  ON public.project_submission_form1 (session_year, submission_sequence, submitted_at, id);

CREATE TABLE IF NOT EXISTS public.project_mentor_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_professor_id VARCHAR(10) NOT NULL
    REFERENCES public.professor_login(professor_id),
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL,
  action VARCHAR(32) NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_project_mentor_audit_logs_session
  ON public.project_mentor_audit_logs (school, academic_session, created_at DESC);

COMMIT;
