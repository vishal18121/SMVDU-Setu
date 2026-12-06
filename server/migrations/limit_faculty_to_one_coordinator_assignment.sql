-- Keep the most recent active coordinator assignment for any faculty member
-- before enforcing one active coordinator role and session year per person.
WITH ranked_assignments AS (
  SELECT assignment_id,
         ROW_NUMBER() OVER (
           PARTITION BY professor_id
           ORDER BY effective_from DESC NULLS LAST, assignment_id DESC
         ) AS assignment_rank
    FROM public.professor_role_assignments
   WHERE role_code IN ('INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR')
     AND is_active = TRUE
)
UPDATE public.professor_role_assignments assignment
   SET is_active = FALSE,
       effective_to = COALESCE(assignment.effective_to, CURRENT_DATE)
  FROM ranked_assignments ranked
 WHERE assignment.assignment_id = ranked.assignment_id
   AND ranked.assignment_rank > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_coordinator_assignment_per_professor
  ON public.professor_role_assignments (professor_id)
  WHERE role_code IN ('INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR')
    AND is_active = TRUE;
