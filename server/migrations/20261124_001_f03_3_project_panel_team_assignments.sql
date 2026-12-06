BEGIN;

DO $$
BEGIN
  IF to_regclass('public.project_panel_batches') IS NULL
     OR to_regclass('public.project_panels') IS NULL
     OR to_regclass('public.project_panel_students') IS NULL
     OR to_regclass('public.project_mentor_teams') IS NULL
     OR to_regclass('public.project_mentor_team_members') IS NULL
     OR to_regclass('public.project_submission_form1') IS NULL THEN
    RAISE EXCEPTION 'F-03.3 requires existing project panel and mentor-team tables.';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.project_panel_batches
     WHERE session_year !~ '^[0-9]{4}$'
  ) THEN
    RAISE EXCEPTION 'F-03.3 requires every project panel batch session_year to be a four-digit academic year.';
  END IF;

  IF EXISTS (
    WITH draft_batches AS (
      SELECT id, school, session_year FROM public.project_panel_batches WHERE status = 'DRAFT'
    ), submitted AS (
      SELECT team_id, session_year, COUNT(*)::integer AS submission_count
        FROM public.project_submission_form1
       WHERE team_id IS NOT NULL
       GROUP BY team_id, session_year
    ), expected_members AS (
      SELECT batch.id AS batch_id, team.id AS team_id, team.group_id,
             member.entry_number, COUNT(member.id) OVER (PARTITION BY batch.id, team.id) AS member_count,
             submission.submission_count
        FROM draft_batches batch
        JOIN public.project_mentor_teams team
          ON team.school = batch.school AND team.academic_session = batch.session_year::integer
        JOIN submitted submission
          ON submission.team_id = team.id AND submission.session_year = batch.session_year::integer
        LEFT JOIN public.project_mentor_team_members member ON member.team_id = team.id
    ), team_checks AS (
      SELECT expected.batch_id, expected.team_id,
             MAX(expected.member_count) AS member_count,
             MAX(expected.submission_count) AS submission_count,
             COUNT(assigned.id) AS assigned_count,
             COUNT(DISTINCT assigned.panel_id) AS panel_count
        FROM expected_members expected
        LEFT JOIN public.project_panel_students assigned
          ON assigned.batch_id = expected.batch_id
         AND assigned.entry_number = expected.entry_number
       GROUP BY expected.batch_id, expected.team_id
    ), invalid_teams AS (
      SELECT 1 FROM team_checks
       WHERE submission_count <> 1 OR member_count NOT BETWEEN 1 AND 3
          OR assigned_count <> member_count OR panel_count <> 1
    ), extra_assignments AS (
      SELECT 1
        FROM draft_batches batch
        JOIN public.project_panel_students assigned ON assigned.batch_id = batch.id
       WHERE NOT EXISTS (
         SELECT 1 FROM expected_members expected
          WHERE expected.batch_id = assigned.batch_id
            AND expected.entry_number = assigned.entry_number
       )
    )
    SELECT 1 FROM invalid_teams
    UNION ALL
    SELECT 1 FROM extra_assignments
  ) THEN
    RAISE EXCEPTION 'F-03.3 migration paused: one or more draft Project batches have split, missing, extra, duplicate-submission, or malformed team assignments. Reconcile the draft manually before retrying.';
  END IF;
END
$$;

ALTER TABLE public.project_panel_batches
  ADD COLUMN IF NOT EXISTS project_team_allocation_enabled BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE public.project_panel_team_assignments (
  batch_id BIGINT NOT NULL
    REFERENCES public.project_panel_batches(id) ON DELETE CASCADE,
  panel_id BIGINT NOT NULL,
  team_id BIGINT NOT NULL
    REFERENCES public.project_mentor_teams(id) ON DELETE RESTRICT,
  team_order INTEGER NOT NULL CHECK (team_order > 0),
  PRIMARY KEY (batch_id, team_id),
  UNIQUE (panel_id, team_order),
  UNIQUE (batch_id, panel_id, team_id),
  FOREIGN KEY (panel_id, batch_id)
    REFERENCES public.project_panels(id, batch_id) ON DELETE CASCADE
);

CREATE TABLE public.project_panel_team_assignment_members (
  batch_id BIGINT NOT NULL,
  panel_id BIGINT NOT NULL,
  team_id BIGINT NOT NULL,
  entry_number VARCHAR(20) NOT NULL,
  student_name VARCHAR(150) NOT NULL,
  member_order INTEGER NOT NULL CHECK (member_order > 0),
  PRIMARY KEY (batch_id, team_id, entry_number),
  UNIQUE (batch_id, entry_number),
  UNIQUE (batch_id, team_id, member_order),
  FOREIGN KEY (batch_id, panel_id, team_id)
    REFERENCES public.project_panel_team_assignments(batch_id, panel_id, team_id) ON DELETE CASCADE
);

WITH grouped AS (
  SELECT assigned.batch_id, MIN(assigned.panel_id) AS panel_id,
         team.id AS team_id, team.group_id
    FROM public.project_panel_batches batch
    JOIN public.project_mentor_teams team
      ON team.school = batch.school AND team.academic_session = batch.session_year::integer
    JOIN public.project_submission_form1 submission
      ON submission.team_id = team.id AND submission.session_year = batch.session_year::integer
    JOIN public.project_mentor_team_members member ON member.team_id = team.id
    JOIN public.project_panel_students assigned
      ON assigned.batch_id = batch.id AND assigned.entry_number = member.entry_number
   WHERE batch.status = 'DRAFT'
   GROUP BY assigned.batch_id, team.id, team.group_id
)
INSERT INTO public.project_panel_team_assignments (batch_id, panel_id, team_id, team_order)
SELECT batch_id, panel_id, team_id,
       ROW_NUMBER() OVER (PARTITION BY batch_id, panel_id ORDER BY group_id, team_id)::integer
  FROM grouped;

INSERT INTO public.project_panel_team_assignment_members
  (batch_id, panel_id, team_id, entry_number, student_name, member_order)
SELECT assignment.batch_id, assignment.panel_id, assignment.team_id, member.entry_number,
       member.student_name, member.member_order
  FROM public.project_panel_team_assignments assignment
  JOIN public.project_panel_batches batch ON batch.id = assignment.batch_id
  JOIN public.project_mentor_teams team ON team.id = assignment.team_id
  JOIN public.project_mentor_team_members member ON member.team_id = team.id
 WHERE batch.status = 'DRAFT';

UPDATE public.project_panel_batches
   SET project_team_allocation_enabled = TRUE
 WHERE status = 'DRAFT';

CREATE INDEX idx_project_panel_team_assignments_team
  ON public.project_panel_team_assignments (team_id);

COMMIT;
