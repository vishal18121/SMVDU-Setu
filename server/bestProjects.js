import { createHash } from 'node:crypto';

function isSession(value) {
  return Number.isInteger(value) && value >= 2000 && value <= 2099;
}

function sessionMiddleware(req, res, next) {
  const raw = req.params.sessionYear;
  if (typeof raw !== 'string' || !/^\d{4}$/.test(raw) || !isSession(Number(raw)))
    return res.status(400).json({ error: 'Academic session must be a four-digit year.' });
  req.bestProjectSession = Number(raw);
  return next();
}

function coordinatorAuthorization(pool) {
  return async (req, res, next) => {
    const user = req.user;
    const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
    const school = typeof user?.school === 'string' ? user.school.trim() : '';
    if (user?.role !== 'professor' || !professorId || !school ||
        !Array.isArray(user.roles) || !user.roles.includes('PROJECT_COORDINATOR') || user.roles.includes('HOD') ||
        !Array.isArray(user.permissions) || !user.permissions.includes('MANAGE_PROJECT_TEAMS')) {
      return res.status(403).json({ error: 'Only an authorized Project Coordinator can manage Best Projects.' });
    }

    try {
      const { rows } = await pool.query(
        `SELECT 1
           FROM public.professor_role_assignments
          WHERE professor_id = $1 AND school = $2
            AND role_code = 'PROJECT_COORDINATOR' AND is_active = TRUE
            AND (session_year IS NULL OR session_year::text = $3::text)
          LIMIT 1`,
        [professorId, school, String(req.bestProjectSession)],
      );
      if (!rows.length) return res.status(403).json({ error: 'No active Project Coordinator assignment for this school and session.' });
      req.bestProjectCoordinator = { professorId, school };
      return next();
    } catch (error) {
      console.error('[BEST_PROJECTS] Coordinator authorization failed:', error.message);
      return res.status(500).json({ error: 'Unable to verify Best Project access.' });
    }
  };
}

const REQUIRED_COLUMNS = {
  project_best_project_sets: ['school', 'academic_session', 'revision', 'updated_by', 'updated_at'],
  project_best_project_selections: ['school', 'academic_session', 'team_id'],
};

export const BEST_PROJECT_PENDING_MESSAGE =
  'Best Projects are not available yet. An administrator must apply a pending database update before this feature can be used.';

// Catalog check of the Best Project tables and columns. True only when every one exists.
// Cached on success only, so a pending schema is re-checked on the next failure.
async function bestProjectSchemaReady(pool, cache) {
  if (cache.ready) return true;
  const { rows } = await pool.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ANY($1::text[])`,
    [Object.keys(REQUIRED_COLUMNS)],
  );
  const present = new Set(rows.map(row => `${row.table_name}.${row.column_name}`));
  const ready = Object.entries(REQUIRED_COLUMNS)
    .every(([table, columns]) => columns.every(column => present.has(`${table}.${column}`)));
  if (ready) cache.ready = true;
  return ready;
}

function asyncHandler(handler, pool, cache) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error?.code === '42P01' || error?.code === '42703') {
        // Pending only when the catalog does not confirm the schema. A complete schema
        // with a missing-object error elsewhere is a real defect and stays a 500.
        let ready = false;
        try { ready = await bestProjectSchemaReady(pool, cache); } catch { ready = false; }
        if (!ready) {
          console.error('[BEST_PROJECTS] Schema migration pending:', error.message);
          if (!res.headersSent) {
            res.status(503).json({ error: BEST_PROJECT_PENDING_MESSAGE, code: 'SCHEMA_MIGRATION_PENDING' });
          }
          return;
        }
      }
      const status = error.statusCode ?? 500;
      if (status === 500) console.error('[BEST_PROJECTS] Request failed:', error.message);
      if (!res.headersSent) res.status(status).json({ error: status === 500 ? 'Best Project request failed.' : error.message });
    }
  };
}

function parseTeamIds(value) {
  if (!Array.isArray(value)) return null;
  const ids = [];
  for (const item of value) {
    const id = typeof item === 'string' ? item : Number.isSafeInteger(item) && item > 0 ? String(item) : '';
    if (!/^[1-9]\d*$/.test(id)) return null;
    ids.push(id);
  }
  return new Set(ids).size === ids.length ? ids : null;
}

async function rollback(client, state) {
  if (!state.transactionStarted) return;
  try {
    await client.query('ROLLBACK');
    state.transactionStarted = false;
  } catch (error) {
    state.discardClient = true;
    throw error;
  }
}

export function registerBestProjectRoutes(app, { pool, requireAuth, requireStudent }) {
  const readiness = { ready: false };
  const handle = handler => asyncHandler(handler, pool, readiness);

  app.get('/project-mentor/:sessionYear/best-projects',
    requireAuth, sessionMiddleware, coordinatorAuthorization(pool),
    handle(async (req, res) => {
      const { school } = req.bestProjectCoordinator;
      const year = req.bestProjectSession;
      const { rows } = await pool.query(
        `SELECT submission.team_id::text AS team_id,
                team.group_id, submission.project_title, submission.description,
                COALESCE(roster.members, '[]'::jsonb) AS members,
                mentor.professor_name AS mentor_name
           FROM public.project_submission_form1 submission
           JOIN public.project_mentor_teams team ON team.id = submission.team_id
           LEFT JOIN LATERAL (
             SELECT jsonb_agg(jsonb_build_object('entry_number', member.entry_number,
                                                'name', member.student_name)
                              ORDER BY member.member_order) AS members
               FROM public.project_mentor_team_members member
              WHERE member.team_id = team.id
           ) roster ON TRUE
           LEFT JOIN LATERAL (
             SELECT mentor_row.professor_name
               FROM public.project_mentor_assignments assignment
               JOIN public.project_mentor_allocation_runs run ON run.id = assignment.run_id
               LEFT JOIN public.mentor_table mentor_row ON mentor_row.professor_id = assignment.professor_id
              WHERE assignment.team_id = team.id AND assignment.school = $2
                AND assignment.academic_session = $1 AND assignment.status = 'ALLOCATED'
              ORDER BY run.id DESC, assignment.id DESC
              LIMIT 1
           ) mentor ON TRUE
          WHERE team.school = $2 AND team.academic_session = $1
            AND submission.session_year = $1
            AND submission.submission_status = 'ALLOCATED'
          ORDER BY submission.project_title, team.group_id, team.id`,
        [year, school],
      );
      const { rows: setRows } = await pool.query(
        `SELECT revision FROM public.project_best_project_sets
          WHERE school = $1 AND academic_session = $2`,
        [school, year],
      );
      const { rows: selectedRows } = await pool.query(
        `SELECT team_id::text AS team_id FROM public.project_best_project_selections
          WHERE school = $1 AND academic_session = $2 ORDER BY team_id`,
        [school, year],
      );
      return res.json({
        data: rows,
        selectedTeamIds: selectedRows.map(row => row.team_id),
        revision: setRows[0]?.revision == null ? '0' : String(setRows[0].revision),
      });
    }),
  );

  app.put('/project-mentor/:sessionYear/best-projects',
    requireAuth, sessionMiddleware, coordinatorAuthorization(pool),
    handle(async (req, res) => {
      const teamIds = parseTeamIds(req.body?.teamIds);
      if (!teamIds) return res.status(400).json({ error: 'teamIds must be an array of unique positive team IDs.' });

      const rawExpected = req.body?.expectedRevision;
      let expectedRevision = null;
      if (rawExpected !== undefined) {
        const text = typeof rawExpected === 'string' ? rawExpected
          : Number.isSafeInteger(rawExpected) && rawExpected >= 0 ? String(rawExpected) : '';
        if (!/^\d{1,18}$/.test(text))
          return res.status(400).json({ error: 'expectedRevision must be a non-negative integer or a digit string.' });
        expectedRevision = BigInt(text).toString();
      }

      const { school, professorId } = req.bestProjectCoordinator;
      const year = req.bestProjectSession;
      const client = await pool.connect();
      const state = { transactionStarted: false, discardClient: false, commitAttempted: false };
      try {
        try {
          await client.query('BEGIN');
        } catch (error) {
          state.discardClient = true;
          throw error;
        }
        state.transactionStarted = true;
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))',
          [`best-project-selection:${school}`, String(year)]);

        if (teamIds.length) {
          const { rows: eligibleRows } = await client.query(
            `SELECT submission.team_id::text AS team_id
               FROM public.project_submission_form1 submission
               JOIN public.project_mentor_teams team ON team.id = submission.team_id
              WHERE submission.team_id = ANY($1::bigint[])
                AND team.school = $2 AND team.academic_session = $3
                AND submission.session_year = $3
                AND submission.submission_status = 'ALLOCATED'
              FOR UPDATE OF submission, team`,
            [teamIds, school, year],
          );
          const returnedIds = new Set(eligibleRows.map(row => String(row.team_id)));
          if (returnedIds.size !== teamIds.length || teamIds.some(id => !returnedIds.has(id))) {
            const error = new Error('Every selected project must be an allocated submission in your school and session.');
            error.statusCode = 400;
            throw error;
          }
        }

        const { rows: currentRows } = await client.query(
          `SELECT revision FROM public.project_best_project_sets
            WHERE school = $1 AND academic_session = $2 FOR UPDATE`,
          [school, year],
        );
        if (expectedRevision !== null) {
          const currentRevision = String(currentRows[0]?.revision ?? '0');
          if (currentRevision !== expectedRevision) {
            await rollback(client, state);
            return res.status(409).json({
              error: 'The Best Project selection was changed by someone else. Reload and try again.',
              revision: currentRevision,
            });
          }
        }
        const { rows: selectedRows } = await client.query(
          `SELECT team_id::text AS team_id FROM public.project_best_project_selections
            WHERE school = $1 AND academic_session = $2 ORDER BY team_id`,
          [school, year],
        );
        const previous = selectedRows.map(row => String(row.team_id));
        const requested = [...teamIds].sort((left, right) => BigInt(left) < BigInt(right) ? -1 : BigInt(left) > BigInt(right) ? 1 : 0);
        const unchanged = currentRows.length > 0 && previous.length === requested.length &&
          previous.every((id, index) => id === requested[index]);

        let revision = String(currentRows[0]?.revision ?? '0');
        let notifiedCount = 0;
        if (!unchanged) {
          const { rows: setRows } = await client.query(
            `INSERT INTO public.project_best_project_sets
               (school, academic_session, revision, updated_by, updated_at)
             VALUES ($1, $2, 1, $3, NOW())
             ON CONFLICT (school, academic_session) DO UPDATE
               SET revision = public.project_best_project_sets.revision + 1,
                   updated_by = EXCLUDED.updated_by, updated_at = NOW()
             RETURNING revision`,
            [school, year, professorId],
          );
          revision = String(setRows[0].revision);
          await client.query(
            `DELETE FROM public.project_best_project_selections
              WHERE school = $1 AND academic_session = $2`,
            [school, year],
          );
          if (teamIds.length) {
            await client.query(
              `INSERT INTO public.project_best_project_selections (school, academic_session, team_id)
               SELECT $1, $2, selected.team_id
                 FROM unnest($3::bigint[]) AS selected(team_id)`,
              [school, year, teamIds],
            );
          }

          const eventKey = `BEST_PROJECT:${createHash('sha256').update(JSON.stringify([school, year, revision])).digest('hex')}`;
          const { rows: notificationRows } = await client.query(
            `INSERT INTO public.notifications
               (recipient_student_entry_number, notification_type, title, message,
                related_role, sender_professor_id, event_key)
             SELECT student.entry_number, 'BEST_PROJECTS_SELECTED', 'Best Projects Selected',
                    $1, 'PROJECT_COORDINATOR', $2, $3
               FROM public.student_login student
              WHERE student.school = $4 AND student.year = $5
             ON CONFLICT (recipient_student_entry_number, event_key)
               WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
             DO NOTHING
             RETURNING notification_id`,
            [`The Project Coordinator has updated the Best Projects for session ${year}. Use View Results to see the selected projects.`, professorId, eventKey, school, year],
          );
          notifiedCount = notificationRows.length;
        }

        state.commitAttempted = true;
        try {
          await client.query('COMMIT');
        } catch (error) {
          state.discardClient = true;
          state.transactionStarted = false;
          throw error;
        }
        state.transactionStarted = false;
        return res.json({ success: true, selectedTeamIds: requested, revision, notifiedCount });
      } catch (error) {
        if (!state.commitAttempted) {
          try { await rollback(client, state); }
          catch (rollbackError) { error.rollbackError = rollbackError; }
        }
        throw error;
      } finally {
        client.release(state.discardClient
          ? new Error('Best Project transaction outcome is uncertain; discard the database client.')
          : undefined);
      }
    }),
  );

  app.get('/student/best-projects', requireAuth, requireStudent, handle(async (req, res) => {
    const entryNumber = typeof req.user?.entryNumber === 'string' ? req.user.entryNumber.trim() : '';
    const school = typeof req.user?.school === 'string' ? req.user.school.trim() : '';
    if (!entryNumber || !school) return res.status(403).json({ error: 'Authenticated student identity and school are required.' });
    const { rows } = await pool.query(
      `SELECT selection.academic_session, selection.team_id::text AS team_id,
              team.group_id, submission.project_title, submission.description,
              COALESCE(roster.members, '[]'::jsonb) AS members,
              mentor.professor_name AS mentor_name
         FROM public.student_login student
         JOIN public.project_best_project_selections selection
           ON selection.school = student.school AND selection.academic_session = student.year
         JOIN public.project_mentor_teams team
           ON team.id = selection.team_id AND team.school = selection.school
          AND team.academic_session = selection.academic_session
         JOIN public.project_submission_form1 submission
           ON submission.team_id = team.id
          AND submission.session_year = selection.academic_session
          AND submission.submission_status = 'ALLOCATED'
         LEFT JOIN LATERAL (
           SELECT jsonb_agg(jsonb_build_object('entry_number', member.entry_number,
                                              'name', member.student_name)
                            ORDER BY member.member_order) AS members
             FROM public.project_mentor_team_members member
            WHERE member.team_id = team.id
         ) roster ON TRUE
         LEFT JOIN LATERAL (
           SELECT mentor_row.professor_name
             FROM public.project_mentor_assignments assignment
             JOIN public.project_mentor_allocation_runs run ON run.id = assignment.run_id
             LEFT JOIN public.mentor_table mentor_row ON mentor_row.professor_id = assignment.professor_id
            WHERE assignment.team_id = team.id AND assignment.school = selection.school
              AND assignment.academic_session = selection.academic_session AND assignment.status = 'ALLOCATED'
            ORDER BY run.id DESC, assignment.id DESC LIMIT 1
         ) mentor ON TRUE
        WHERE student.entry_number = $1 AND student.school = $2
        ORDER BY submission.project_title, team.group_id, team.id`,
      [entryNumber, school],
    );
    return res.json({ data: rows });
  }));
}
