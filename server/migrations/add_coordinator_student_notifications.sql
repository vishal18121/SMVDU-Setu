ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS event_key VARCHAR(100);

CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_student_event
  ON public.notifications (recipient_student_entry_number, event_key)
  WHERE recipient_student_entry_number IS NOT NULL
    AND event_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_student_login_school_year
  ON public.student_login (school, year);

INSERT INTO public.notifications
  (recipient_student_entry_number, notification_type, title, message,
   related_role, sender_professor_id, event_key)
SELECT student.entry_number,
       'COORDINATOR_ASSIGNED',
       CASE assignment.role_code
         WHEN 'INTERNSHIP_COORDINATOR' THEN 'Internship Coordinator Assigned'
         ELSE 'Project Coordinator Assigned'
       END,
       COALESCE(professor.name_of_professor, 'A faculty member') ||
         ' has been assigned as ' ||
         CASE assignment.role_code
           WHEN 'INTERNSHIP_COORDINATOR' THEN 'Internship Coordinator'
           ELSE 'Project Coordinator'
         END ||
         ' for session ' || assignment.session_year || '.',
       assignment.role_code,
       assignment.assigned_by,
       'COORDINATOR_ASSIGNED:' || assignment.assignment_id::text
  FROM public.professor_role_assignments assignment
  JOIN public.professor_login professor
    ON professor.professor_id = assignment.professor_id
  JOIN public.student_login student
    ON student.school = assignment.school
   AND student.year = CASE
     WHEN assignment.session_year ~ '^[0-9]{4}$' THEN assignment.session_year::integer
     ELSE NULL
   END
 WHERE assignment.role_code IN ('INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR')
   AND assignment.is_active = TRUE
   AND assignment.session_year IS NOT NULL
ON CONFLICT (recipient_student_entry_number, event_key)
  WHERE recipient_student_entry_number IS NOT NULL
    AND event_key IS NOT NULL
  DO NOTHING;
