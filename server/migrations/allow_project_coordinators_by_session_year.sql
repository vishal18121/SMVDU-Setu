-- Allow one active project coordinator per school and session year instead
-- of limiting a school to one active project coordinator across all years.
ALTER TABLE public.professor_role_assignments
  DROP CONSTRAINT IF EXISTS uq_active_project_coordinator;

DROP INDEX IF EXISTS public.uq_active_project_coordinator;

CREATE UNIQUE INDEX uq_active_project_coordinator
  ON public.professor_role_assignments (school, COALESCE(session_year, ''))
  WHERE role_code = 'PROJECT_COORDINATOR'
    AND is_active = TRUE;
