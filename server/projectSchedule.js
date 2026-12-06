const SCHEDULE_PERMISSION = 'MANAGE_PROJECT_SUBMISSIONS';
const EVENT_DEFINITIONS = Object.freeze({
  REGISTRATION_TEAMS_MENTOR_PREFERENCES: {
    name: 'Registration of Project Teams & Mentor Preferences',
    description: 'Students register project teams, submit project details, and rank eligible faculty preferences.',
  },
  MENTOR_ALLOCATION: {
    name: 'Project Mentor Allocation',
    description: 'Coordinator reviews FIFO allocation results and publishes mentor assignments.',
  },
  PROPOSAL_SYNOPSIS_SUBMISSION: {
    name: 'Submission of Proposal and Synopsis Report to Guide & Soft Copy to Project Coordinator',
    description: 'Teams submit project proposal and synopsis to their guide and coordinator.',
  },
  MID_SEMESTER_PRESENTATION_I: {
    name: 'Mid-Semester Project Presentation — I',
    description: 'First mid-semester evaluation: teams present their progress to the panel.',
  },
  FINAL_PRESENTATION_II_REPORT: {
    name: 'Final Project Presentation — II & Submission and Evaluation of the Project Report',
    description: 'Final viva/presentation and complete project report submitted for evaluation.',
  },
});

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function positiveId(value, label) {
  if (typeof value !== 'string' || !/^\d+$/.test(value) || BigInt(value) < 1n || BigInt(value) > 9223372036854775807n)
    throw httpError(400, `A valid ${label} is required.`);
  return value;
}

function normalizedYear(value) {
  if (typeof value !== 'string' || !/^\d{4}$/.test(value) || Number(value) < 2000 || Number(value) > 2099)
    return null;
  return value;
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function validateRange(startDate, endDate) {
  if (!validDate(startDate) || !validDate(endDate))
    throw httpError(400, 'startDate and endDate must be valid YYYY-MM-DD dates.');
  if (endDate < startDate) throw httpError(400, 'endDate must be on or after startDate.');
}

async function withTransaction(pool, work) {
  const client = await pool.connect();
  let beginAttempted = false;
  let transactionStarted = false;
  let commitAttempted = false;
  let rollbackAttempted = false;
  let discardClient = false;
  try {
    beginAttempted = true;
    await client.query('BEGIN');
    transactionStarted = true;
    const value = await work(client);
    commitAttempted = true;
    await client.query('COMMIT');
    transactionStarted = false;
    return value;
  } catch (error) {
    if (commitAttempted || (beginAttempted && !transactionStarted && !rollbackAttempted))
      discardClient = true;
    if (transactionStarted && !commitAttempted && !rollbackAttempted) {
      rollbackAttempted = true;
      try {
        await client.query('ROLLBACK');
        transactionStarted = false;
      } catch (rollbackError) {
        discardClient = true;
        error.rollbackError = rollbackError;
      }
    }
    throw error;
  } finally {
    client.release(discardClient ? new Error('Project schedule transaction outcome is uncertain.') : undefined);
  }
}

function scheduleAccess({ requireAuth, requireProjectCoordinatorIdentity, requirePermission, requireActiveProjectCoordinatorAssignment }, yearSource) {
  const parseYear = (req, res, next) => {
    const year = normalizedYear(yearSource(req));
    if (!year) return res.status(400).json({ error: 'year must be a valid academic year from 2000 through 2099.' });
    req.projectArchiveYear = year;
    return next();
  };
  return [
    requireAuth,
    requireProjectCoordinatorIdentity,
    requirePermission(SCHEDULE_PERMISSION),
    parseYear,
    requireActiveProjectCoordinatorAssignment,
  ];
}

function coordinator(req) {
  return {
    professorId: req.projectCoordinatorIdentity.professorId,
    school: req.projectCoordinatorIdentity.school,
    year: Number(req.projectArchiveYear),
  };
}

function eventKey(eventId) {
  return `PROJECT_SCHEDULE_EVENT:${eventId}`;
}

function eventNotificationTitle(event) {
  return event.event_name;
}

function eventNotificationMessage(schedule, event) {
  const start = dateOnly(event.start_date);
  const end = dateOnly(event.end_date);
  const when = start === end ? `on ${start}` : `${start} through ${end}`;
  return `${event.event_name} for academic session ${schedule.year}: ${when}. ${event.description}`;
}

// node-postgres parses a DATE column as local midnight, so read the local calendar parts
// (toISOString would shift the day in time zones ahead of UTC).
function dateOnly(value) {
  if (value instanceof Date) {
    const pad = number => String(number).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return String(value).slice(0, 10);
}

function serializeEvent(event) {
  return { ...event, start_date: dateOnly(event.start_date), end_date: dateOnly(event.end_date) };
}

async function publishEventNotifications(client, schedule, event, professorId) {
  const values = [eventNotificationTitle(event), eventNotificationMessage(schedule, event), professorId,
    eventKey(event.id), schedule.school];
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [eventKey(event.id)]);
  const professors = await client.query(
    `INSERT INTO public.notifications
       (recipient_professor_id, notification_type, title, message, related_role, sender_professor_id, event_key)
     SELECT professor.professor_id, 'SCHEDULE_PUBLISHED', $1, $2, 'PROJECT_COORDINATOR', $3, $4::varchar
       FROM public.professor_login professor
      WHERE professor.school = $5
        AND (
          NOT EXISTS (
            SELECT 1 FROM public.professor_role_assignments scoped_role
             WHERE scoped_role.professor_id = professor.professor_id
               AND scoped_role.role_code IN ('PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'HOD')
          )
          OR EXISTS (
            SELECT 1 FROM public.professor_role_assignments active_role
             WHERE active_role.professor_id = professor.professor_id
               AND active_role.school = $5
               AND active_role.role_code IN ('PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'HOD')
               AND active_role.is_active = TRUE
               AND (active_role.session_year IS NULL OR active_role.session_year::text = $6)
          )
        )
        AND NOT EXISTS (
          SELECT 1 FROM public.notifications existing
           WHERE existing.recipient_professor_id = professor.professor_id
             AND existing.event_key = $4::varchar
        )
     RETURNING notification_id`,
    [...values, String(schedule.year)],
  );
  const students = await client.query(
    `INSERT INTO public.notifications
       (recipient_student_entry_number, notification_type, title, message, related_role, sender_professor_id, event_key)
     SELECT student.entry_number, 'SCHEDULE_PUBLISHED', $1, $2, 'PROJECT_COORDINATOR', $3, $4
       FROM public.student_login student
      WHERE student.school = $5 AND student.year = $6
     ON CONFLICT (recipient_student_entry_number, event_key)
       WHERE recipient_student_entry_number IS NOT NULL AND event_key IS NOT NULL
     DO NOTHING
     RETURNING notification_id`,
    [...values, Number(schedule.year)],
  );
  return { professorCount: professors.rowCount, studentCount: students.rowCount };
}

async function deleteEventNotifications(client, ids) {
  if (!ids.length) return;
  const keys = ids.map(eventKey);
  await client.query(
    `DELETE FROM public.notifications
      WHERE notification_type = 'SCHEDULE_PUBLISHED'
        AND related_role = 'PROJECT_COORDINATOR'
        AND event_key = ANY($1::varchar[])`,
    [keys],
  );
}

function route(handler) {
  return async (req, res) => {
    try {
      await handler(req, res);
    } catch (error) {
      if (error.statusCode) return res.status(error.statusCode).json({ error: error.message });
      if (error.code === '42P01' || error.code === '42703')
        return res.status(503).json({
          error: 'Project schedule is unavailable: a pending database update must be applied by an administrator.',
          code: 'SCHEMA_MIGRATION_PENDING',
        });
    if (error.code === '23505' && error.constraint === 'project_schedule_one_per_school_year')
      return res.status(409).json({ error: 'A project schedule already exists for this school and academic year.' });
      console.error('[PROJECT_SCHEDULE] Request failed:', error.message);
      return res.status(500).json({ error: 'Unable to process project schedule request.' });
    }
  };
}

function scheduleWhere(client, scheduleId, scope, lock = false) {
  return client.query(
    `SELECT id, coordinator_id, school, year, title, description, status, created_at, updated_at, published_at
       FROM public.project_schedule
      WHERE id = $1 AND school = $2 AND year = $3${lock ? ' FOR UPDATE' : ''}`,
    [scheduleId, scope.school, scope.year],
  );
}

async function findScheduleEvent(client, scheduleId, eventId, lock = false) {
  const { rows } = await client.query(
    `SELECT id, schedule_id, event_type, event_name, description, start_date, end_date,
            status, created_at, updated_at, published_at
       FROM public.project_schedule_events
      WHERE schedule_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
    [scheduleId, eventId],
  );
  if (!rows.length) throw httpError(404, 'Project schedule event not found.');
  return rows[0];
}

export function registerProjectScheduleRoutes(app, dependencies) {
  const { pool } = dependencies;
  const queryAccess = scheduleAccess(dependencies, req => req.query?.year);
  const bodyAccess = scheduleAccess(dependencies, req => req.body?.year);

  app.get('/project-schedule', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const { rows: schedules } = await pool.query(
      `SELECT id, coordinator_id, school, year, title, description, status, created_at, updated_at, published_at
         FROM public.project_schedule
        WHERE school = $1 AND year = $2
        ORDER BY id`,
      [scope.school, scope.year],
    );
    const ids = schedules.map(item => item.id);
    const { rows: events } = ids.length ? await pool.query(
      `SELECT id, schedule_id, event_type, event_name, description, start_date, end_date,
              status, created_at, updated_at, published_at
         FROM public.project_schedule_events
        WHERE schedule_id = ANY($1::bigint[])
        ORDER BY schedule_id, start_date, id`,
      [ids],
    ) : { rows: [] };
    const bySchedule = new Map(schedules.map(item => [String(item.id), { ...item, events: [] }]));
    for (const event of events) bySchedule.get(String(event.schedule_id))?.events.push(serializeEvent(event));
    return res.json({ data: [...bySchedule.values()] });
  }));

  app.post('/project-schedule', ...bodyAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const description = req.body?.description == null ? null : req.body.description;
    if (!title || title.length > 255 || (description !== null && typeof description !== 'string'))
      throw httpError(400, 'A title of at most 255 characters and an optional description are required.');
    const result = await withTransaction(pool, client => client.query(
      `INSERT INTO public.project_schedule (coordinator_id, school, year, title, description)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, coordinator_id, school, year, title, description, status, created_at, updated_at, published_at`,
      [scope.professorId, scope.school, scope.year, title, description],
    ));
    return res.status(201).json({ data: result.rows[0] });
  }));

  app.patch('/project-schedule/:scheduleId', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const hasTitle = Object.hasOwn(req.body ?? {}, 'title');
    const hasDescription = Object.hasOwn(req.body ?? {}, 'description');
    if (!hasTitle && !hasDescription) throw httpError(400, 'At least one schedule field must be provided.');
    const title = hasTitle ? (typeof req.body.title === 'string' ? req.body.title.trim() : '') : null;
    const description = hasDescription ? req.body.description : null;
    if (hasTitle && (!title || title.length > 255)) throw httpError(400, 'title must be a non-empty string of at most 255 characters.');
    if (hasDescription && description !== null && typeof description !== 'string') throw httpError(400, 'description must be a string or null.');
    const updated = await withTransaction(pool, async client => {
      const { rows } = await scheduleWhere(client, scheduleId, scope, true);
      if (!rows.length) throw httpError(404, 'Project schedule not found.');
      const result = await client.query(
        `UPDATE public.project_schedule
            SET title = CASE WHEN $4 THEN $5 ELSE title END,
                description = CASE WHEN $6 THEN $7 ELSE description END,
                updated_at = NOW()
          WHERE id = $1 AND school = $2 AND year = $3
          RETURNING id, coordinator_id, school, year, title, description, status, created_at, updated_at, published_at`,
        [scheduleId, scope.school, scope.year, hasTitle, title, hasDescription, description],
      );
      return result.rows[0];
    });
    return res.json({ data: updated });
  }));

  app.post('/project-schedule/:scheduleId/publish', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const result = await withTransaction(pool, async client => {
      const { rows } = await scheduleWhere(client, scheduleId, scope, true);
      if (!rows.length) throw httpError(404, 'Project schedule not found.');
      const schedule = rows[0];
      const published = await client.query(
        `UPDATE public.project_schedule
            SET status = 'PUBLISHED', published_at = COALESCE(published_at, NOW()), updated_at = NOW()
          WHERE id = $1 AND school = $2 AND year = $3
          RETURNING id, coordinator_id, school, year, title, description, status, created_at, updated_at, published_at`,
        [scheduleId, scope.school, scope.year],
      );
      const { rows: events } = await client.query(
        `SELECT id, schedule_id, event_type, event_name, description, start_date, end_date,
                status, created_at, updated_at, published_at
           FROM public.project_schedule_events
          WHERE schedule_id = $1
          ORDER BY id
          FOR UPDATE`,
        [scheduleId],
      );
      const counts = { studentCount: 0, professorCount: 0 };
      for (const event of events) {
        await client.query(
          `UPDATE public.project_schedule_events
              SET status = 'PUBLISHED', published_at = COALESCE(published_at, NOW()), updated_at = NOW()
            WHERE id = $1 AND schedule_id = $2`,
          [event.id, scheduleId],
        );
        const sent = await publishEventNotifications(client, schedule, event, scope.professorId);
        counts.studentCount += sent.studentCount;
        counts.professorCount += sent.professorCount;
      }
      return { schedule: published.rows[0], ...counts };
    });
    return res.json({ success: true, data: result.schedule, studentCount: result.studentCount, professorCount: result.professorCount });
  }));

  app.post('/project-schedule/:scheduleId/events', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const eventType = req.body?.eventType;
    const definition = EVENT_DEFINITIONS[eventType];
    if (!definition) throw httpError(400, `eventType must be one of ${Object.keys(EVENT_DEFINITIONS).join(', ')}.`);
    validateRange(req.body?.startDate, req.body?.endDate);
    const result = await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      return client.query(
        `INSERT INTO public.project_schedule_events
           (schedule_id, event_type, event_name, description, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, schedule_id, event_type, event_name, description, start_date, end_date,
                   status, created_at, updated_at, published_at`,
        [scheduleId, eventType, definition.name, definition.description, req.body.startDate, req.body.endDate],
      );
    });
    return res.status(201).json({ data: serializeEvent(result.rows[0]) });
  }));

  app.put('/project-schedule/:scheduleId/events/by-type/:eventType', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const eventType = req.params.eventType;
    const definition = Object.hasOwn(EVENT_DEFINITIONS, eventType) ? EVENT_DEFINITIONS[eventType] : null;
    if (!definition) throw httpError(400, `eventType must be one of ${Object.keys(EVENT_DEFINITIONS).join(', ')}.`);
    const date = req.body?.date;
    if (!validDate(date)) throw httpError(400, 'date must be a valid YYYY-MM-DD date.');
    const saved = await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      const { rows } = await client.query(
        `INSERT INTO public.project_schedule_events
           (schedule_id, event_type, event_name, description, start_date, end_date)
         VALUES ($1, $2, $3, $4, $5, $5)
         ON CONFLICT (schedule_id, event_type) DO UPDATE
            SET start_date = EXCLUDED.start_date, end_date = EXCLUDED.end_date, updated_at = NOW()
         RETURNING id, schedule_id, event_type, event_name, description, start_date, end_date,
                   status, created_at, updated_at, published_at`,
        [scheduleId, eventType, definition.name, definition.description, date],
      );
      const event = rows[0];
      if (event.status === 'PUBLISHED') {
        await client.query(
          `UPDATE public.notifications
              SET title = $1, message = $2
            WHERE notification_type = 'SCHEDULE_PUBLISHED'
              AND related_role = 'PROJECT_COORDINATOR'
              AND event_key = $3`,
          [eventNotificationTitle(event), eventNotificationMessage(schedules[0], event), eventKey(event.id)],
        );
      }
      return event;
    });
    return res.json({ data: serializeEvent(saved) });
  }));

  app.patch('/project-schedule/:scheduleId/events/:eventId', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const eventId = positiveId(req.params.eventId, 'event ID');
    const hasStart = Object.hasOwn(req.body ?? {}, 'startDate');
    const hasEnd = Object.hasOwn(req.body ?? {}, 'endDate');
    if (!hasStart && !hasEnd) throw httpError(400, 'At least one event date must be provided.');
    const updated = await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      const event = await findScheduleEvent(client, scheduleId, eventId, true);
      const startDate = hasStart ? req.body.startDate : dateOnly(event.start_date);
      const endDate = hasEnd ? req.body.endDate : dateOnly(event.end_date);
      validateRange(startDate, endDate);
      const { rows } = await client.query(
        `UPDATE public.project_schedule_events
            SET start_date = $3, end_date = $4, updated_at = NOW()
          WHERE schedule_id = $1 AND id = $2
          RETURNING id, schedule_id, event_type, event_name, description, start_date, end_date,
                    status, created_at, updated_at, published_at`,
        [scheduleId, eventId, startDate, endDate],
      );
      if (event.status === 'PUBLISHED') {
        const key = eventKey(eventId);
        await client.query(
          `UPDATE public.notifications
              SET title = $1, message = $2
            WHERE notification_type = 'SCHEDULE_PUBLISHED'
              AND related_role = 'PROJECT_COORDINATOR'
              AND event_key = $3`,
          [event.event_name, eventNotificationMessage(schedules[0], { ...event, start_date: startDate, end_date: endDate }), key],
        );
      }
      return rows[0];
    });
    return res.json({ data: serializeEvent(updated) });
  }));

  app.post('/project-schedule/:scheduleId/events/:eventId/publish', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const eventId = positiveId(req.params.eventId, 'event ID');
    const result = await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      const event = await findScheduleEvent(client, scheduleId, eventId, true);
      const { rows } = await client.query(
        `UPDATE public.project_schedule_events
            SET status = 'PUBLISHED', published_at = COALESCE(published_at, NOW()), updated_at = NOW()
          WHERE schedule_id = $1 AND id = $2
          RETURNING id, schedule_id, event_type, event_name, description, start_date, end_date,
                    status, created_at, updated_at, published_at`,
        [scheduleId, eventId],
      );
      const counts = await publishEventNotifications(client, schedules[0], event, scope.professorId);
      return { event: rows[0], ...counts };
    });
    return res.json({ success: true, data: serializeEvent(result.event), studentCount: result.studentCount, professorCount: result.professorCount });
  }));

  app.delete('/project-schedule/:scheduleId/events/:eventId', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    const eventId = positiveId(req.params.eventId, 'event ID');
    await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      await findScheduleEvent(client, scheduleId, eventId, true);
      await deleteEventNotifications(client, [eventId]);
      const { rowCount } = await client.query(
        'DELETE FROM public.project_schedule_events WHERE schedule_id = $1 AND id = $2',
        [scheduleId, eventId],
      );
      if (!rowCount) throw httpError(404, 'Project schedule event not found.');
    });
    return res.json({ success: true });
  }));

  app.delete('/project-schedule/:scheduleId', ...queryAccess, route(async (req, res) => {
    const scope = coordinator(req);
    const scheduleId = positiveId(req.params.scheduleId, 'schedule ID');
    await withTransaction(pool, async client => {
      const { rows: schedules } = await scheduleWhere(client, scheduleId, scope, true);
      if (!schedules.length) throw httpError(404, 'Project schedule not found.');
      const { rows: events } = await client.query(
        `SELECT id FROM public.project_schedule_events WHERE schedule_id = $1 FOR UPDATE`,
        [scheduleId],
      );
      await deleteEventNotifications(client, events.map(event => event.id));
      await client.query('DELETE FROM public.project_schedule WHERE id = $1 AND school = $2 AND year = $3',
        [scheduleId, scope.school, scope.year]);
    });
    return res.json({ success: true });
  }));
}

export const projectScheduleEventDefinitions = EVENT_DEFINITIONS;
export { eventKey, positiveId, normalizedYear as toProjectScheduleYear, validateRange as validateProjectScheduleRange };
