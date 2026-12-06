BEGIN;

DO $$
DECLARE
  event_key_type text;
  event_key_length integer;
BEGIN
  IF to_regclass('public.project_best_project_sets') IS NOT NULL OR
     to_regclass('public.project_best_project_selections') IS NOT NULL THEN
    RAISE EXCEPTION 'Best Project relations already exist; inspect their definitions before applying this migration.';
  END IF;

  IF to_regclass('public.professor_role_assignments') IS NULL OR
     to_regclass('public.professor_login') IS NULL OR
     to_regclass('public.student_login') IS NULL OR
     to_regclass('public.project_mentor_teams') IS NULL OR
     to_regclass('public.project_mentor_team_members') IS NULL OR
     to_regclass('public.project_submission_form1') IS NULL OR
     to_regclass('public.project_mentor_allocation_runs') IS NULL OR
     to_regclass('public.project_mentor_assignments') IS NULL OR
     to_regclass('public.mentor_table') IS NULL OR
     to_regclass('public.notifications') IS NULL THEN
    RAISE EXCEPTION 'Best Project requires existing coordinator, student, Form-I, team, mentor-allocation, and notification relations.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_teams'
       AND column_name = 'id' AND data_type = 'bigint'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_teams'
       AND column_name = 'school' AND data_type = 'character varying'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_teams'
       AND column_name = 'academic_session' AND data_type = 'integer'
  ) THEN
    RAISE EXCEPTION 'Best Project requires project_mentor_teams.id BIGINT, school VARCHAR, and academic_session INTEGER.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_submission_form1'
       AND column_name = 'team_id' AND data_type = 'bigint'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_submission_form1'
       AND column_name = 'academic_session' AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_submission_form1'
       AND column_name = 'session_year' AND data_type = 'integer'
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_submission_form1'
       AND column_name IN ('project_title','description','submission_status')
     GROUP BY table_name HAVING COUNT(*) = 3
  ) THEN
    RAISE EXCEPTION 'Best Project requires Form-I team, session, title, description and submission-status columns.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.project_mentor_teams'::regclass AND c.contype IN ('p','u')
       AND cardinality(c.conkey) = 1
       AND EXISTS (SELECT 1 FROM unnest(c.conkey) AS key(attnum)
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum
                   WHERE a.attname = 'id')
  ) OR NOT EXISTS (
    SELECT 1 FROM pg_constraint c
     WHERE c.conrelid = 'public.professor_login'::regclass AND c.contype IN ('p','u')
       AND cardinality(c.conkey) = 1
       AND EXISTS (SELECT 1 FROM unnest(c.conkey) AS key(attnum)
                    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = key.attnum
                   WHERE a.attname = 'professor_id')
  ) THEN
    RAISE EXCEPTION 'Best Project requires unique project_mentor_teams.id and professor_login.professor_id foreign-key targets.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_team_members'
       AND column_name IN ('team_id','entry_number','student_name','member_order')
     GROUP BY table_name HAVING COUNT(*) = 4
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'student_login'
       AND column_name IN ('entry_number','school','year')
     GROUP BY table_name HAVING COUNT(*) = 3
  ) THEN
    RAISE EXCEPTION 'Best Project requires authoritative team-member and student school/session columns.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'professor_role_assignments'
       AND column_name IN ('professor_id','school','role_code','is_active','session_year')
     GROUP BY table_name HAVING COUNT(*) = 5
  ) OR NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'project_mentor_assignments'
       AND column_name IN ('id','run_id','team_id','school','academic_session','professor_id','status')
     GROUP BY table_name HAVING COUNT(*) = 7
  ) THEN
    RAISE EXCEPTION 'Best Project requires active coordinator-assignment and project-mentor allocation scope columns.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'notifications'
       AND column_name IN ('recipient_student_entry_number','notification_type','title','message','related_role','sender_professor_id','event_key')
     GROUP BY table_name HAVING COUNT(*) = 7
  ) THEN
    RAISE EXCEPTION 'Best Project requires student-recipient notification content and event-key columns.';
  END IF;

  SELECT data_type, character_maximum_length INTO event_key_type, event_key_length
    FROM information_schema.columns
   WHERE table_schema = 'public' AND table_name = 'notifications' AND column_name = 'event_key';
  IF event_key_type <> 'character varying' OR event_key_length < 80 THEN
    RAISE EXCEPTION 'Best Project requires notifications.event_key VARCHAR(80) or wider.';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_index i JOIN pg_class idx ON idx.oid = i.indexrelid
     WHERE i.indrelid = 'public.notifications'::regclass
       AND idx.relname = 'uq_notifications_student_event'
       AND i.indisunique AND i.indisvalid AND i.indpred IS NOT NULL
       AND i.indnkeyatts = 2 AND i.indnatts = 2
       AND pg_get_indexdef(i.indexrelid, 1, true) = 'recipient_student_entry_number'
       AND pg_get_indexdef(i.indexrelid, 2, true) = 'event_key'
       AND regexp_replace(pg_get_expr(i.indpred, i.indrelid), '[()[:space:]]', '', 'g') =
           'recipient_student_entry_numberISNOTNULLANDevent_keyISNOTNULL'
  ) THEN
    RAISE EXCEPTION 'Best Project requires uq_notifications_student_event for retry-safe student notices.';
  END IF;
END
$$;

CREATE TABLE public.project_best_project_sets (
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL CHECK (academic_session BETWEEN 2000 AND 2099),
  revision BIGINT NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by VARCHAR(10) NOT NULL REFERENCES public.professor_login(professor_id) ON DELETE RESTRICT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (school, academic_session)
);

CREATE TABLE public.project_best_project_selections (
  school VARCHAR(100) NOT NULL,
  academic_session INTEGER NOT NULL,
  team_id BIGINT NOT NULL REFERENCES public.project_mentor_teams(id) ON DELETE RESTRICT,
  PRIMARY KEY (school, academic_session, team_id),
  FOREIGN KEY (school, academic_session)
    REFERENCES public.project_best_project_sets(school, academic_session) ON DELETE CASCADE
);

CREATE INDEX idx_project_best_project_selections_team
  ON public.project_best_project_selections (team_id);

COMMIT;
