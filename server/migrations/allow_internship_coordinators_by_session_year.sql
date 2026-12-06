-- Allow one active internship coordinator per school and session year.
ALTER TABLE public.professor_role_assignments
  DROP CONSTRAINT IF EXISTS uq_active_internship_coordinator;

DROP INDEX IF EXISTS public.uq_active_internship_coordinator;
DROP INDEX IF EXISTS public.uq_active_internship_coordinator_per_year;

CREATE UNIQUE INDEX uq_active_internship_coordinator
  ON public.professor_role_assignments (school, COALESCE(session_year, ''))
  WHERE role_code = 'INTERNSHIP_COORDINATOR'
    AND is_active = TRUE;
