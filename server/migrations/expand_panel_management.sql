ALTER TABLE public.project_panel_batches
  ADD COLUMN IF NOT EXISTS finalized_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS finalized_by VARCHAR(10)
    REFERENCES public.professor_login(professor_id),
  ADD COLUMN IF NOT EXISTS allocation_file_id BIGINT;

ALTER TABLE public.project_panels
  ADD COLUMN IF NOT EXISTS panel_name VARCHAR(100) NOT NULL DEFAULT 'Panel';

UPDATE public.project_panels
   SET panel_name = 'Panel ' || panel_number
 WHERE panel_name = 'Panel';

ALTER TABLE public.project_panel_members
  ADD COLUMN IF NOT EXISTS is_chair BOOLEAN NOT NULL DEFAULT FALSE;

WITH first_members AS (
  SELECT DISTINCT ON (panel_id) panel_id, id
    FROM public.project_panel_members
   ORDER BY panel_id, member_order, id
)
UPDATE public.project_panel_members member
   SET is_chair = TRUE
  FROM first_members
 WHERE member.id = first_members.id
   AND NOT EXISTS (
     SELECT 1
       FROM public.project_panel_members chair
      WHERE chair.panel_id = member.panel_id AND chair.is_chair
   );

CREATE UNIQUE INDEX IF NOT EXISTS uq_project_panel_single_chair
  ON public.project_panel_members (panel_id)
  WHERE is_chair;

CREATE TABLE IF NOT EXISTS public.internship_panel_batches (
  id BIGSERIAL PRIMARY KEY,
  school VARCHAR(100) NOT NULL,
  session_year VARCHAR(4) NOT NULL CHECK (session_year ~ '^[0-9]{4}$'),
  created_by VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  status VARCHAR(12) NOT NULL DEFAULT 'DRAFT'
    CHECK (status IN ('DRAFT', 'FINALIZED')),
  faculty_per_panel INTEGER NOT NULL CHECK (faculty_per_panel >= 1),
  max_faculty_per_panel INTEGER NOT NULL CHECK (max_faculty_per_panel >= faculty_per_panel),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  finalized_at TIMESTAMPTZ,
  finalized_by VARCHAR(10) REFERENCES public.professor_login(professor_id),
  allocation_file_id BIGINT,
  UNIQUE (school, session_year)
);

CREATE TABLE IF NOT EXISTS public.internship_panels (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES public.internship_panel_batches(id) ON DELETE CASCADE,
  panel_number INTEGER NOT NULL CHECK (panel_number > 0),
  panel_name VARCHAR(100) NOT NULL,
  UNIQUE (batch_id, panel_number),
  UNIQUE (id, batch_id)
);

CREATE TABLE IF NOT EXISTS public.internship_panel_members (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  professor_id VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  member_order INTEGER NOT NULL CHECK (member_order > 0),
  is_chair BOOLEAN NOT NULL DEFAULT FALSE,
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.internship_panels(id, batch_id) ON DELETE CASCADE,
  UNIQUE (batch_id, professor_id),
  UNIQUE (panel_id, member_order)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_internship_panel_single_chair
  ON public.internship_panel_members (panel_id)
  WHERE is_chair;

CREATE TABLE IF NOT EXISTS public.internship_panel_students (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  entry_number VARCHAR(50) NOT NULL,
  student_order INTEGER NOT NULL CHECK (student_order > 0),
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.internship_panels(id, batch_id) ON DELETE CASCADE,
  UNIQUE (batch_id, entry_number),
  UNIQUE (panel_id, student_order)
);

CREATE TABLE IF NOT EXISTS public.panel_allocation_files (
  id BIGSERIAL PRIMARY KEY,
  panel_kind VARCHAR(12) NOT NULL CHECK (panel_kind IN ('PROJECT', 'INTERNSHIP')),
  batch_id BIGINT NOT NULL,
  school VARCHAR(100) NOT NULL,
  session_year VARCHAR(4) NOT NULL CHECK (session_year ~ '^[0-9]{4}$'),
  file_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(100) NOT NULL DEFAULT 'text/csv',
  file_data BYTEA NOT NULL,
  created_by VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (panel_kind, batch_id)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'fk_project_panel_allocation_file'
       AND conrelid = 'public.project_panel_batches'::regclass
  ) THEN
    ALTER TABLE public.project_panel_batches
      ADD CONSTRAINT fk_project_panel_allocation_file
      FOREIGN KEY (allocation_file_id)
      REFERENCES public.panel_allocation_files(id);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'fk_internship_panel_allocation_file'
       AND conrelid = 'public.internship_panel_batches'::regclass
  ) THEN
    ALTER TABLE public.internship_panel_batches
      ADD CONSTRAINT fk_internship_panel_allocation_file
      FOREIGN KEY (allocation_file_id)
      REFERENCES public.panel_allocation_files(id);
  END IF;
END
$$;

ALTER TABLE public.notifications
  ALTER COLUMN recipient_professor_id TYPE VARCHAR(50),
  ADD COLUMN IF NOT EXISTS sender_professor_id VARCHAR(10)
    REFERENCES public.professor_login(professor_id),
  ADD COLUMN IF NOT EXISTS attachment_id BIGINT;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'fk_notifications_panel_attachment'
       AND conrelid = 'public.notifications'::regclass
  ) THEN
    ALTER TABLE public.notifications
      ADD CONSTRAINT fk_notifications_panel_attachment
      FOREIGN KEY (attachment_id)
      REFERENCES public.panel_allocation_files(id);
  END IF;
END
$$;

CREATE TABLE IF NOT EXISTS public.panel_audit_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_professor_id VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  panel_kind VARCHAR(12) NOT NULL CHECK (panel_kind IN ('PROJECT', 'INTERNSHIP')),
  school VARCHAR(100) NOT NULL,
  session_year VARCHAR(4) NOT NULL,
  action VARCHAR(40) NOT NULL,
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_panel_audit_logs_school_year
  ON public.panel_audit_logs (school, session_year, created_at DESC);
