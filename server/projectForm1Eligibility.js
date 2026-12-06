/**
 * Serializes operations that can change the eligible Project Form-1 population.
 * Keep this lock key aligned across team creation/submission, Form-1 window
 * creation, and Project panel generation.
 */
export function acquireProjectForm1EligibilityLock(client, school, sessionYear) {
  const lockSchool = typeof school === 'string' ? school.trim() : '';
  if (!lockSchool || lockSchool.includes('\0')) {
    throw new TypeError('A valid Project Form-1 lock school is required.');
  }

  const lockYear = typeof sessionYear === 'number' && Number.isInteger(sessionYear)
    ? String(sessionYear)
    : sessionYear;
  if (typeof lockYear !== 'string' || !/^\d{4}$/.test(lockYear)) {
    throw new TypeError('A four-digit Project Form-1 lock year is required.');
  }

  return client.query(
    'SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
    [`project-mentor:${lockSchool}`, lockYear],
  );
}

export async function getProjectForm1WindowState(client, school, sessionYear) {
  const { rows } = await client.query(
    `SELECT COUNT(*)::integer AS window_count,
            COUNT(*) FILTER (WHERE form_window.end_date >= CURRENT_DATE)::integer AS unclosed_window_count
       FROM public.submission form_window
       JOIN public.professor_login professor
         ON professor.professor_id = form_window.professor_id
      WHERE professor.school = $1
        AND form_window.year = $2::integer
        AND LOWER(form_window.type) = 'project'
        AND form_window.form_type = 'FORM1'`,
    [school, sessionYear],
  );
  const row = rows[0] ?? {};
  return {
    exists: Number(row.window_count) > 0,
    hasUnclosedWindow: Number(row.unclosed_window_count) > 0,
  };
}

export async function projectPanelBatchExists(client, school, sessionYear) {
  const { rows } = await client.query(
    `SELECT 1
       FROM public.project_panel_batches
      WHERE school = $1 AND session_year = $2
      LIMIT 1`,
    [school, String(sessionYear)],
  );
  return rows.length > 0;
}


/**
 * Summary of the Project panel batch that blocks Form-1 creation for a school and year.
 * Returns null when no batch exists. A FINALIZED batch is reported in preference to a DRAFT one.
 * The team assignment count uses to_regclass so it works before migration 20261202_001.
 */
export async function getProjectPanelBatchSummary(client, school, sessionYear) {
  const { rows: [batch] } = await client.query(
    `SELECT id, status, allocation_file_id
       FROM public.project_panel_batches
      WHERE school = $1 AND session_year = $2
      ORDER BY (status = 'FINALIZED') DESC, id DESC
      LIMIT 1`,
    [school, String(sessionYear)],
  );
  if (!batch) return null;
  const { rows: [counts] } = await client.query(
    `SELECT (SELECT COUNT(*) FROM public.project_panels WHERE batch_id = $1)::integer AS panel_count,
            (SELECT COUNT(*) FROM public.project_panel_members WHERE batch_id = $1)::integer AS member_count,
            (SELECT COUNT(*) FROM public.project_panel_students WHERE batch_id = $1)::integer AS student_count`,
    [batch.id],
  );
  let teamAssignmentCount = 0;
  const { rows: [exists] } = await client.query(
    `SELECT to_regclass('public.project_panel_team_assignments') IS NOT NULL AS present`,
  );
  if (exists.present) {
    const { rows: [team] } = await client.query(
      'SELECT COUNT(*)::integer AS count FROM public.project_panel_team_assignments WHERE batch_id = $1',
      [batch.id],
    );
    teamAssignmentCount = team.count;
  }
  return {
    id: String(batch.id),
    status: batch.status,
    panelCount: counts.panel_count,
    memberCount: counts.member_count,
    studentCount: counts.student_count,
    teamAssignmentCount,
    allocationFileId: batch.allocation_file_id == null ? null : String(batch.allocation_file_id),
  };
}
