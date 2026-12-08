export const activeInternshipCoordinatorAssignmentQuery = `SELECT 1
       FROM public.professor_role_assignments
      WHERE professor_id = $1
        AND school = $2
        AND role_code = 'INTERNSHIP_COORDINATOR'
        AND is_active = TRUE
        AND (session_year = $3 OR session_year IS NULL)
      LIMIT 1`;

// Coordinator Submissions list: one row per Form-I (student, session), with the
// Form-II status and certificate presence when a Form-II exists. Existing field
// names are kept; the form2_* and has_certificate fields are additive.
export const coordinatorInternshipSubmissionsQuery = `SELECT form1.entry_number, form1.name,
              form1.college_email, form1.mode,
              form1.session_year, form1.title_of_work,
              form1.internship_area, form1.location,
              form1.start_date, form1.end_date,
              form2.github_link,
              (form2.entry_number IS NOT NULL) AS form2_submitted,
              form2.title_of_work AS form2_title_of_work,
              form2.internship_area AS form2_internship_area,
              form2.start_date AS form2_start_date,
              form2.end_date AS form2_end_date,
              (form2.entry_number IS NOT NULL AND form2.certificate_image IS NOT NULL) AS has_certificate
         FROM public.internship_submission_form1 form1
         LEFT JOIN LATERAL (
              SELECT f2.*
                FROM public.internship_submission_form2 f2
               WHERE upper(btrim(f2.entry_number)) = upper(btrim(form1.entry_number))
                 AND f2.session_year = form1.session_year
               ORDER BY (f2.entry_number = form1.entry_number) DESC, f2.entry_number
               LIMIT 1
         ) form2 ON TRUE
        WHERE form1.session_year = $1
          AND EXISTS (
            SELECT 1
              FROM public.student_login student
             WHERE upper(btrim(student.entry_number)) = upper(btrim(form1.entry_number))
               AND student.school = $2
          )
        ORDER BY form1.name ASC, form1.entry_number ASC`;