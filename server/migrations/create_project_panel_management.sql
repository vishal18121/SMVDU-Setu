CREATE TABLE IF NOT EXISTS public.project_panel_batches (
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
  UNIQUE (school, session_year)
);

CREATE TABLE IF NOT EXISTS public.project_panels (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL REFERENCES public.project_panel_batches(id) ON DELETE CASCADE,
  panel_number INTEGER NOT NULL CHECK (panel_number > 0),
  UNIQUE (batch_id, panel_number),
  UNIQUE (id, batch_id)
);

CREATE TABLE IF NOT EXISTS public.project_panel_members (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  professor_id VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id),
  member_order INTEGER NOT NULL CHECK (member_order > 0),
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.project_panels(id, batch_id) ON DELETE CASCADE,
  UNIQUE (batch_id, professor_id),
  UNIQUE (panel_id, member_order)
);

CREATE TABLE IF NOT EXISTS public.project_panel_students (
  id BIGSERIAL PRIMARY KEY,
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  entry_number VARCHAR(20) NOT NULL,
  student_order INTEGER NOT NULL CHECK (student_order > 0),
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.project_panels(id, batch_id) ON DELETE CASCADE,
  UNIQUE (batch_id, entry_number),
  UNIQUE (panel_id, student_order)
);

CREATE INDEX IF NOT EXISTS idx_project_panel_batches_school_year
  ON public.project_panel_batches (school, session_year);
