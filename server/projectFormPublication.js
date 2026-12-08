// Project Form-I / Form-II window listing and publication for Project Coordinators.
// Mirrors the Internship publication routes in server/index.js.

const ROLE_CODE = 'PROJECT_COORDINATOR';
const PERMISSION = 'MANAGE_PROJECT_FORMS';
const EVENT_KEY_PREFIX = 'PROJECT_FORM_PUBLISHED';

function isSchemaMissingError(err) {
  return err?.code === '42P01' || err?.code === '42703';
}

function sendSchemaMigrationPending(res) {
  return res.status(503).json({
    error: `Project forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).`,
    code: 'SCHEMA_MIGRATION_PENDING',
  });
}

function parseStrictPositiveInteger(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function coordinatorIdentity(user) {
  const professorId = typeof user?.professorId === 'string' ? user.professorId.trim() : '';
  const school = typeof user?.school === 'string' ? user.school.trim() : '';
  const authorized =
    user?.role === 'professor' && professorId && school &&
    Array.isArray(user.roles) && user.roles.includes(ROLE_CODE) &&
    Array.isArray(user.permissions) && user.permissions.includes(PERMISSION);
  return authorized ? { professorId, school } : null;
}

// Form-I: every student of the window school and year (same predicate that decides
// who can see a window in GET /submission-window/active).
const FORM1_RECIPIENTS_SQL = `
  SELECT student.entry_number
    FROM public.student_login student
   WHERE student.school = $5 AND student.year = $6`;

// Form-II: current members of teams in the window school and session that have a
// Form-I submission with a qualifying status (the check in writeForm2Submission).
// Each member must also exist in student_login for the same school.
const FORM2_RECIPIENTS_SQL = `
  SELECT DISTINCT student.entry_number
    FROM public.project_mentor_teams team
    JOIN public.project_mentor_team_members member ON member.team_id = team.id
    JOIN public.student_login student
      ON upper(btrim(student.entry_number)) = upper(btrim(member.entry_number))
     AND student.school = team.school
   WHERE team.school = $5
     AND team.academic_session = $6
     AND EXISTS (
           SELECT 1
             FROM public.project_submission_form1 form1
            WHERE form1.team_id = team.id
              AND form1.submission_status IN ('SUBMITTED', 'ALLOCATED', 'WAITLISTED')
         )`;

function buildNotificationSql(recipientsSql) {
  return `INSERT INTO public.notifications
         (recipient_student_entry_number, notification_type, title, message,
          related_role, sender_professor_id, event_key)
       SELECT recipient.entry_number, 'FORM_PUBLISHED', $1, $2, '${ROLE_CODE}', $3, $4
         FROM (${recipientsSql}) recipient
       ON CONFLICT (recipient_student_entry_number, event_key)
         WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
       DO NOTHING
       RETURNING notification_id`;
}

// Issue 10: one notification for the publishing coordinator, inside the publication transaction.
// No professor unique index is guaranteed (D2), so serialize on the event key and guard with NOT EXISTS.
export async function insertCoordinatorPublicationNotice(client, {
  kind, windowId, formType, academicYear, professorId, roleCode,
}) {
  const eventKey = `COORDINATOR_FORM_PUBLISHED:${kind}:${windowId}`;
  const label = kind === 'INTERNSHIP' ? 'Internship' : 'Project';
  const form = formType === 'FORM1' ? 'Form-I' : 'Form-II';
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [eventKey]);
  const { rowCount } = await client.query(
    `INSERT INTO public.notifications
       (recipient_professor_id, notification_type, title, message,
        related_role, sender_professor_id, event_key)
     SELECT $3::varchar, 'FORM_PUBLISHED', $1::varchar, $2::text, $5::varchar, $3::varchar, $4::varchar
      WHERE NOT EXISTS (
        SELECT 1 FROM public.notifications existing
         WHERE existing.recipient_professor_id = $3::varchar
           AND existing.event_key = $4::varchar
      )`,
    [
      `${label} ${form} published`,
      `${label} ${form} for session ${academicYear} has been published. Status: Published.`,
      professorId, eventKey, roleCode,
    ],
  );
  return rowCount ?? 0;
}

// Addition A: "Close Form Now". Shared by the Internship and Project close routes.
// A window is open when CURRENT_DATE BETWEEN start_date AND end_date, so closing sets
// end_date to yesterday and pulls start_date back so it also leaves the upcoming list
// (the valid_dates CHECK end_date >= start_date still holds). Publication rows, submissions
// and every other column stay untouched. A window that already ended answers 409.
// Returns { status, body }; the caller sends it.
export async function closeSubmissionWindow(pool, {
  windowId, professorId, school, type, roleCode, label, routeName,
}) {
  let client;
  let transactionStarted = false;
  let commitAttempted = false;
  let discardClient = false;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    transactionStarted = true;
    const { rows: windows } = await client.query(
      `SELECT submission.submission_id, submission.year, submission.form_type,
              submission.start_date, submission.end_date,
              (submission.end_date < CURRENT_DATE) AS already_closed
         FROM public.submission submission
         JOIN public.professor_login professor
           ON professor.professor_id = submission.professor_id
        WHERE submission.submission_id = $1
          AND submission.type = $3
          AND professor.school = $2
        FOR UPDATE OF submission`,
      [windowId, school, type],
    );
    if (!windows.length) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return { status: 404, body: { error: `${label} form window not found.` } };
    }
    const academicYear = Number(windows[0].year);
    const formType = windows[0].form_type;
    if (!Number.isInteger(academicYear) || !['FORM1', 'FORM2'].includes(formType)) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return { status: 409, body: { error: 'The form window has an invalid academic year.' } };
    }
    const { rows: assignments } = await client.query(
      `SELECT 1
         FROM public.professor_role_assignments
        WHERE professor_id = $1
          AND school = $2
          AND role_code = $4
          AND is_active = TRUE
          AND (session_year IS NULL OR session_year::text = $3::text)
        LIMIT 1
        FOR SHARE`,
      [professorId, school, academicYear, roleCode],
    );
    if (!assignments.length) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return {
        status: 403,
        body: { error: `An active ${label} Coordinator assignment for this school and year is required.` },
      };
    }
    if (windows[0].already_closed === true) {
      await client.query('ROLLBACK');
      transactionStarted = false;
      return {
        status: 409,
        body: { error: 'This form window is already closed.', code: 'ALREADY_CLOSED', alreadyClosed: true },
      };
    }
    const { rows: [closed] } = await client.query(
      `UPDATE public.submission
          SET end_date = CURRENT_DATE - 1,
              start_date = LEAST(start_date, CURRENT_DATE - 1)
        WHERE submission_id = $1
        RETURNING submission_id AS id, year, form_type, start_date, end_date`,
      [windowId],
    );
    // Audit only when the table exists; a failing audit insert must not undo the close.
    const { rows: [auditTable] } = await client.query(
      `SELECT to_regclass('public.audit_logs') IS NOT NULL AS present`,
    );
    if (auditTable?.present === true) {
      await client.query('SAVEPOINT close_window_audit');
      try {
        await client.query(
          `INSERT INTO public.audit_logs (actor_professor_id, action, target_professor_id, details)
           VALUES ($1, $2, NULL, $3::jsonb)`,
          [
            professorId, `CLOSED_${type.toUpperCase()}_FORM_WINDOW`,
            JSON.stringify({
              windowId, formType, year: academicYear,
              previousStartDate: windows[0].start_date, previousEndDate: windows[0].end_date,
            }),
          ],
        );
        await client.query('RELEASE SAVEPOINT close_window_audit');
      } catch (auditError) {
        await client.query('ROLLBACK TO SAVEPOINT close_window_audit');
        console.error(`[${routeName}] Audit log skipped:`, auditError.message);
      }
    } else {
      console.warn(`[${routeName}] audit_logs table is absent; close recorded in server log only (window ${windowId}).`);
    }
    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    return {
      status: 200,
      body: {
        success: true, closed: true, alreadyClosed: false,
        id: closed.id, year: closed.year, formType: closed.form_type,
        startDate: closed.start_date, endDate: closed.end_date,
      },
    };
  } catch (err) {
    if (commitAttempted) discardClient = true;
    if (client && transactionStarted && !commitAttempted) {
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        console.error(`[${routeName}] Rollback failed:`, rollbackError.message);
      }
    }
    console.error(`[${routeName}] Error:`, err.message);
    if (isSchemaMissingError(err)) {
      return {
        status: 503,
        body: { error: 'This form is unavailable until a pending database update is applied.', code: 'SCHEMA_MIGRATION_PENDING' },
      };
    }
    return { status: 500, body: { error: `Failed to close ${label.toLowerCase()} form.` } };
  } finally {
    client?.release(discardClient ? new Error('Form window close outcome is uncertain.') : undefined);
  }
}

export function registerProjectFormPublicationRoutes(app, { pool, requireAuth }) {
  // POST /project-form/windows/:windowId/close
  app.post('/project-form/windows/:windowId/close', requireAuth, async (req, res) => {
    const identity = coordinatorIdentity(req.user);
    if (!identity)
      return res.status(403).json({ error: 'Only an authorized Project Coordinator can close this form.' });
    const windowId = parseStrictPositiveInteger(req.params?.windowId);
    if (windowId === null)
      return res.status(400).json({ error: 'A valid submission window ID is required.' });
    const result = await closeSubmissionWindow(pool, {
      windowId, ...identity, type: 'Project', roleCode: ROLE_CODE, label: 'Project',
      routeName: 'POST /project-form/windows/:windowId/close',
    });
    return res.status(result.status).json(result.body);
  });

  // GET /project-form/windows
  app.get('/project-form/windows', requireAuth, async (req, res) => {
    const identity = coordinatorIdentity(req.user);
    if (!identity)
      return res.status(403).json({ error: 'Only an authorized Project Coordinator can list these forms.' });
    const { professorId, school } = identity;

    try {
      const { rows: assignments } = await pool.query(
        `SELECT session_year
           FROM public.professor_role_assignments
          WHERE professor_id = $1
            AND school = $2
            AND role_code = '${ROLE_CODE}'
            AND is_active = TRUE`,
        [professorId, school],
      );
      if (!assignments.length)
        return res.status(403).json({ error: 'An active Project Coordinator assignment for this school is required.' });

      const { rows } = await pool.query(
        `SELECT submission.submission_id AS id,
                submission.year,
                submission.form_type,
                submission.start_date,
                submission.end_date,
                (publication.submission_id IS NOT NULL) AS published,
                (submission.end_date < CURRENT_DATE) AS closed
           FROM public.submission submission
           JOIN public.professor_login creator
             ON creator.professor_id = submission.professor_id
           LEFT JOIN public.project_form_publication publication
             ON publication.submission_id = submission.submission_id
          WHERE submission.type = 'Project'
            AND creator.school = $1
            AND submission.form_type IN ('FORM1', 'FORM2')
            AND EXISTS (
                  SELECT 1
                    FROM public.professor_role_assignments assignment
                   WHERE assignment.professor_id = $2
                     AND assignment.school = $1
                     AND assignment.role_code = '${ROLE_CODE}'
                     AND assignment.is_active = TRUE
                     AND (assignment.session_year IS NULL
                          OR assignment.session_year::text = submission.year::text)
            )
          ORDER BY submission.year DESC, submission.form_type, submission.submission_id DESC`,
        [school, professorId],
      );
      const forms = { form1: [], form2: [] };
      for (const row of rows) {
        const form = {
          id: row.id,
          year: row.year,
          formType: row.form_type,
          published: row.published === true,
          closed: row.closed === true,
          startDate: row.start_date,
          endDate: row.end_date,
        };
        if (row.form_type === 'FORM1') forms.form1.push(form);
        else if (row.form_type === 'FORM2') forms.form2.push(form);
      }
      return res.json({ data: forms });
    } catch (err) {
      console.error('[GET /project-form/windows] Error:', err.message);
      if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
      return res.status(500).json({ error: 'Failed to fetch Project forms.' });
    }
  });

  // POST /project-form/windows/:windowId/publish
  app.post('/project-form/windows/:windowId/publish', requireAuth, async (req, res) => {
    const identity = coordinatorIdentity(req.user);
    if (!identity)
      return res.status(403).json({ error: 'Only an authorized Project Coordinator can publish this form.' });
    const { professorId, school } = identity;
    const windowId = parseStrictPositiveInteger(req.params?.windowId);
    if (windowId === null)
      return res.status(400).json({ error: 'A valid submission window ID is required.' });

    let client;
    let transactionStarted = false;
    let commitAttempted = false;
    let discardClient = false;
    try {
      client = await pool.connect();
      await client.query('BEGIN');
      transactionStarted = true;
      const { rows: windows } = await client.query(
        `SELECT submission.submission_id, submission.year, submission.form_type
           FROM public.submission submission
           JOIN public.professor_login professor
             ON professor.professor_id = submission.professor_id
          WHERE submission.submission_id = $1
            AND submission.type = 'Project'
            AND professor.school = $2
          FOR UPDATE OF submission`,
        [windowId, school],
      );
      if (!windows.length) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        return res.status(404).json({ error: 'Project form window not found.' });
      }
      const academicYear = Number(windows[0].year);
      const formType = windows[0].form_type;
      if (!Number.isInteger(academicYear) || academicYear < 1900 || academicYear > 2200 ||
          !['FORM1', 'FORM2'].includes(formType)) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        return res.status(409).json({ error: 'The form window has an invalid academic year.' });
      }
      const { rows: assignments } = await client.query(
        `SELECT 1
           FROM public.professor_role_assignments
          WHERE professor_id = $1
            AND school = $2
            AND role_code = '${ROLE_CODE}'
            AND is_active = TRUE
            AND (session_year IS NULL OR session_year::text = $3::text)
          LIMIT 1
          FOR SHARE`,
        [professorId, school, academicYear],
      );
      if (!assignments.length) {
        await client.query('ROLLBACK');
        transactionStarted = false;
        return res.status(403).json({ error: 'An active Project Coordinator assignment for this school and year is required.' });
      }
      const publication = await client.query(
        `INSERT INTO public.project_form_publication (submission_id, published_at)
         VALUES ($1, CURRENT_TIMESTAMP)
         ON CONFLICT (submission_id) DO NOTHING`,
        [windowId],
      );
      if (publication.rowCount === 0) {
        commitAttempted = true;
        await client.query('COMMIT');
        transactionStarted = false;
        return res.json({
          success: true, published: true, alreadyPublished: true,
          notified: 0, notificationCount: 0, eligibleCount: 0, skippedCount: 0,
        });
      }
      const eventKey = `${EVENT_KEY_PREFIX}:${windowId}`;
      const recipientsSql = formType === 'FORM1' ? FORM1_RECIPIENTS_SQL : FORM2_RECIPIENTS_SQL;
      const { rows: eligibleRows } = await client.query(
        `SELECT COUNT(*)::int AS eligible FROM (${recipientsSql.replace('$5', '$1').replace('$6', '$2')}) recipient`,
        [school, academicYear],
      );
      const eligibleCount = Number(eligibleRows?.[0]?.eligible) || 0;
      const { rows: notified } = await client.query(
        buildNotificationSql(recipientsSql),
        [
          `Project Form-${formType === 'FORM1' ? 'I' : 'II'} is available`,
          `The project form for session ${academicYear} is now available.`,
          professorId, eventKey, school, academicYear,
        ],
      );
      const coordinatorNotified = await insertCoordinatorPublicationNotice(client, {
        kind: 'PROJECT', windowId, formType, academicYear, professorId, roleCode: ROLE_CODE,
      });
      commitAttempted = true;
      await client.query('COMMIT');
      transactionStarted = false;
      return res.json({
        success: true, published: true, alreadyPublished: false, coordinatorNotified,
        notified: notified.length, notificationCount: notified.length,
        eligibleCount, skippedCount: Math.max(eligibleCount - notified.length, 0),
        ...(eligibleCount === 0 ? {
          message: formType === 'FORM2'
            ? 'No eligible teams: Form-II goes to members of teams with a submitted Form-I for this school and session.'
            : 'No eligible students were found for this school and session.',
        } : {}),
      });
    } catch (err) {
      if (commitAttempted) discardClient = true;
      if (client && transactionStarted && !commitAttempted) {
        try {
          await client.query('ROLLBACK');
          transactionStarted = false;
        } catch (rollbackError) {
          discardClient = true;
          console.error('[POST /project-form/windows/:windowId/publish] Rollback failed:', rollbackError.message);
        }
      }
      console.error('[POST /project-form/windows/:windowId/publish] Error:', err.message);
      if (isSchemaMissingError(err)) return sendSchemaMigrationPending(res);
      return res.status(500).json({ error: 'Failed to publish project form.' });
    } finally {
      client?.release(discardClient ? new Error('Project form publication outcome is uncertain.') : undefined);
    }
  });
}
