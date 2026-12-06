import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { projectScheduleEventDefinitions, registerProjectScheduleRoutes } from './projectSchedule.js';

const year = '2026';
const school = 'School of CSE';
const user = {
  role: 'professor', professorId: 'FAC001', school,
  roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_SUBMISSIONS'],
};

function response() {
  return {
    statusCode: 200, headers: {}, body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function setup({ assignment = true, failStudentInsert = false } = {}) {
  const routes = new Map();
  const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method,
    (path, ...handlers) => routes.set(`${method.toUpperCase()} ${path}`, handlers),
  ]));
  const state = {
    schedules: [], events: [], notifications: [],
    students: [{ entry_number: 'S001', school, year: 2026 }, { entry_number: 'S002', school: 'School of ECE', year: 2026 }],
    professors: [
      { professor_id: 'FAC002', school }, { professor_id: 'FAC003', school: 'School of ECE' },
      { professor_id: 'FAC004', school }, { professor_id: 'FAC005', school }, { professor_id: 'FAC006', school },
    ],
    professorRoles: [
      { professor_id: 'FAC004', school, role_code: 'HOD', is_active: true, session_year: '2026' },
      { professor_id: 'FAC005', school, role_code: 'PROJECT_COORDINATOR', is_active: true, session_year: '2025' },
      { professor_id: 'FAC006', school, role_code: 'INTERNSHIP_COORDINATOR', is_active: true, session_year: null },
    ],
    nextSchedule: 1, nextEvent: 1, nextNotification: 1,
  };
  let snapshot;
  let failStudents = failStudentInsert;
  const calls = [];
  const pool = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (/FROM public\.project_schedule\s+WHERE school = \$1 AND year = \$2/i.test(sql))
        return { rows: state.schedules.filter(row => row.school === values[0] && row.year === values[1]) };
      if (/FROM public\.project_schedule_events\s+WHERE schedule_id = ANY/i.test(sql))
        return { rows: state.events.filter(row => values[0].map(String).includes(String(row.schedule_id))) };
      throw new Error(`Unexpected pool query: ${sql}`);
    },
    async connect() {
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          const q = sql.replace(/\s+/g, ' ').trim();
          if (q === 'BEGIN') { snapshot = structuredClone(state); return { rows: [] }; }
          if (q === 'COMMIT') { snapshot = undefined; return { rows: [] }; }
          if (q === 'ROLLBACK') {
            for (const key of Object.keys(state)) state[key] = snapshot[key];
            snapshot = undefined;
            return { rows: [] };
          }
          if (/INSERT INTO public\.project_schedule \(/i.test(q)) {
            if (state.schedules.some(row => row.school === values[1] && row.year === values[2]))
              throw Object.assign(new Error('duplicate schedule'), { code: '23505', constraint: 'project_schedule_one_per_school_year' });
            const row = { id: state.nextSchedule++, coordinator_id: values[0], school: values[1], year: values[2], title: values[3], description: values[4], status: 'DRAFT' };
            state.schedules.push(row); return { rows: [row], rowCount: 1 };
          }
          if (/SELECT id, coordinator_id, school, year, title, description, status/i.test(q) && /FROM public\.project_schedule WHERE id/i.test(q))
            return { rows: state.schedules.filter(row => String(row.id) === String(values[0]) && row.school === values[1] && row.year === values[2]) };
          if (/UPDATE public\.project_schedule SET status = 'PUBLISHED'/i.test(q)) {
            const row = state.schedules.find(item => String(item.id) === String(values[0]) && item.school === values[1] && item.year === values[2]);
            if (row) row.status = 'PUBLISHED'; return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
          }
          if (/UPDATE public\.project_schedule SET title/i.test(q)) {
            const row = state.schedules.find(item => String(item.id) === String(values[0]) && item.school === values[1] && item.year === values[2]);
            if (!row) return { rows: [] };
            if (values[3]) row.title = values[4]; if (values[5]) row.description = values[6]; return { rows: [row] };
          }
          if (/INSERT INTO public\.project_schedule_events/i.test(q)) {
            const row = { id: state.nextEvent++, schedule_id: values[0], event_type: values[1], event_name: values[2], description: values[3], start_date: values[4], end_date: values[5], status: 'DRAFT' };
            state.events.push(row); return { rows: [row], rowCount: 1 };
          }
          if (/^SELECT[\s\S]*FROM public\.project_schedule_events WHERE schedule_id = \$1 AND id = \$2/i.test(q))
            return { rows: state.events.filter(row => String(row.schedule_id) === String(values[0]) && String(row.id) === String(values[1])) };
          if (/UPDATE public\.project_schedule_events SET start_date/i.test(q)) {
            const row = state.events.find(item => String(item.schedule_id) === String(values[0]) && String(item.id) === String(values[1]));
            if (row) { row.start_date = values[2]; row.end_date = values[3]; }
            return { rows: row ? [row] : [] };
          }
          if (/UPDATE public\.project_schedule_events SET status = 'PUBLISHED'/i.test(q)) {
            const row = state.events.find(item => String(item.schedule_id) === String(values[0]) && String(item.id) === String(values[1]));
            if (row) row.status = 'PUBLISHED'; return { rows: row ? [row] : [] };
          }
          if (/FROM public\.project_schedule_events WHERE schedule_id = \$1 ORDER BY id FOR UPDATE/i.test(q))
            return { rows: state.events.filter(row => String(row.schedule_id) === String(values[0])) };
          if (/FROM public\.project_schedule_events WHERE schedule_id = \$1 FOR UPDATE/i.test(q))
            return { rows: state.events.filter(row => String(row.schedule_id) === String(values[0])).map(({ id }) => ({ id })) };
          if (/INSERT INTO public\.notifications/i.test(q)) {
            const isStudent = /recipient_student_entry_number/i.test(q);
            assert.match(q, /WHERE (?:professor\.school = \$5|student\.school = \$5 AND student\.year = \$6)/i);
            if (!isStudent) assert.match(q, /active_role\.is_active = TRUE[\s\S]*active_role\.session_year IS NULL OR active_role\.session_year::text = \$6/i);
            if (isStudent && failStudents) throw new Error('synthetic notification write failure');
            const recipientRows = isStudent
              ? state.students.filter(item => item.school === values[4] && item.year === Number(values[5])).map(item => item.entry_number)
              : state.professors.filter(item => {
                  if (item.school !== values[4]) return false;
                  const specialRoles = state.professorRoles.filter(role => role.professor_id === item.professor_id &&
                    ['PROJECT_COORDINATOR', 'INTERNSHIP_COORDINATOR', 'HOD'].includes(role.role_code));
                  return !specialRoles.length || specialRoles.some(role => role.school === values[4] && role.is_active &&
                    (role.session_year === null || role.session_year === values[5]));
                }).map(item => item.professor_id);
            const recipientColumn = isStudent ? 'student' : 'professor';
            const inserted = [];
            for (const recipient of recipientRows) {
              if (state.notifications.some(item => item.kind === recipientColumn && item.recipient === recipient && item.event_key === values[3])) continue;
              const row = { id: state.nextNotification++, kind: recipientColumn, recipient, event_key: values[3], title: values[0], message: values[1], related_role: 'PROJECT_COORDINATOR', notification_type: 'SCHEDULE_PUBLISHED' };
              state.notifications.push(row); inserted.push(row);
            }
            return { rows: inserted.map(row => ({ notification_id: row.id })), rowCount: inserted.length };
          }
          if (/UPDATE public\.notifications SET title/i.test(q)) {
            const rows = state.notifications.filter(item => item.event_key === values[2]);
            for (const row of rows) { row.title = values[0]; row.message = values[1]; }
            return { rows: [], rowCount: rows.length };
          }
          if (/DELETE FROM public\.notifications/i.test(q)) {
            const keys = values[0];
            const before = state.notifications.length;
            state.notifications = state.notifications.filter(item => !keys.includes(item.event_key));
            return { rows: [], rowCount: before - state.notifications.length };
          }
          if (q.startsWith('DELETE FROM public.project_schedule_events ')) {
            assert.equal(state.events.filter(item => String(item.schedule_id) === String(values[0]) && String(item.id) === String(values[1])).length, 1,
              `synthetic event delete target mismatch: ${JSON.stringify({ values, events: state.events })}`);
            const before = state.events.length;
            state.events = state.events.filter(item => !(String(item.schedule_id) === String(values[0]) && String(item.id) === String(values[1])));
            const rowCount = before - state.events.length;
            return { rows: [], rowCount };
          }
          if (/^SELECT pg_advisory_xact_lock\(hashtext\(\$1\)\)$/i.test(q)) {
            assert.match(values[0], /^PROJECT_SCHEDULE_EVENT:\d+$/);
            return { rows: [{}], rowCount: 1 };
          }
          if (/DELETE FROM public\.project_schedule WHERE id/i.test(q)) {
            const beforeIds = new Set(state.schedules.filter(item => String(item.id) === String(values[0]) && item.school === values[1] && item.year === values[2]).map(item => String(item.id)));
            state.schedules = state.schedules.filter(item => !beforeIds.has(String(item.id)));
            state.events = state.events.filter(item => !beforeIds.has(String(item.schedule_id)));
            return { rows: [], rowCount: beforeIds.size };
          }
          throw new Error(`Unexpected client query: ${q}`);
        },
        release() {},
      };
    },
  };
  const auth = (req, res, next) => req.authenticated === false
    ? res.status(401).json({ error: 'Authentication required.' }) : next();
  const identity = (req, res, next) => {
    if (req.user?.role !== 'professor' || !req.user.roles?.includes('PROJECT_COORDINATOR') || req.user.roles?.includes('HOD') || !req.user.professorId?.trim() || !req.user.school?.trim())
      return res.status(403).json({ error: 'Project coordinator identity required.' });
    req.projectCoordinatorIdentity = { professorId: req.user.professorId.trim(), school: req.user.school.trim() };
    return next();
  };
  const permission = name => (req, res, next) => req.user?.permissions?.includes(name)
    ? next() : res.status(403).json({ error: 'Permission required.' });
  const activeAssignment = (req, res, next) => (typeof assignment === 'function' ? assignment(req) : assignment)
    ? next() : res.status(403).json({ error: 'Active assignment required.' });
  registerProjectScheduleRoutes(app, { pool, requireAuth: auth, requireProjectCoordinatorIdentity: identity,
    requirePermission: permission, requireActiveProjectCoordinatorAssignment: activeAssignment });
  return { routes, state, calls, pool, setFailStudents(value) { failStudents = value; } };
}

async function invoke(routes, key, { body = {}, query = {}, params = {}, user: requestUser = user, authenticated = true } = {}) {
  const handlers = routes.get(key);
  assert.ok(handlers, `route ${key} registered`);
  const req = { body, query, params, user: requestUser, authenticated };
  const res = response();
  let index = 0;
  const next = async () => {
    const handler = handlers[index++];
    if (!handler) return;
    return handler(req, res, next);
  };
  await next();
  return res;
}

const createSchedule = (setup, overrides = {}) => invoke(setup.routes, 'POST /project-schedule', {
  body: { year, title: 'Project evaluation schedule', school: 'Spoofed school', professorId: 'SPOOF', ...overrides },
});
const createEvent = (setup, scheduleId, eventType, startDate, endDate) => invoke(setup.routes, 'POST /project-schedule/:scheduleId/events', {
  params: { scheduleId: String(scheduleId) }, query: { year }, body: { eventType, startDate, endDate },
});

test('schedule management validates coordinator scope before persistence and stores JWT identity', async () => {
  const ctx = setup();
  const denied = await invoke(ctx.routes, 'POST /project-schedule', { authenticated: false, body: { year, title: 'Denied' } });
  assert.equal(denied.statusCode, 401);
  assert.equal(ctx.calls.length, 0);
  const noPermission = await invoke(ctx.routes, 'POST /project-schedule', { user: { ...user, permissions: [] }, body: { year, title: 'Denied' } });
  assert.equal(noPermission.statusCode, 403);
  const created = await createSchedule(ctx);
  assert.equal(created.statusCode, 201);
  assert.equal(created.body.data.coordinator_id, 'FAC001');
  assert.equal(created.body.data.school, school);
  assert.equal(created.body.data.year, 2026);
  assert.equal(ctx.state.schedules.length, 1);
  const duplicate = await createSchedule(ctx);
  assert.equal(duplicate.statusCode, 409);
  assert.equal(ctx.state.schedules.length, 1);

  const deniedAssignment = setup({ assignment: false });
  const assignmentResult = await createSchedule(deniedAssignment);
  assert.equal(assignmentResult.statusCode, 403);
  assert.equal(deniedAssignment.calls.length, 0);

  const exactScope = req => req.projectCoordinatorIdentity.school === school && req.projectArchiveYear === year;
  const wrongSchool = setup({ assignment: exactScope });
  const wrongSchoolResult = await invoke(wrongSchool.routes, 'POST /project-schedule', {
    user: { ...user, school: 'School of ECE' }, body: { year, title: 'Wrong school' },
  });
  assert.equal(wrongSchoolResult.statusCode, 403);
  const wrongYear = setup({ assignment: exactScope });
  const wrongYearResult = await createSchedule(wrongYear, { year: '2027', title: 'Wrong year' });
  assert.equal(wrongYearResult.statusCode, 403);
  const hod = setup();
  const hodResult = await invoke(hod.routes, 'POST /project-schedule', {
    user: { ...user, roles: ['PROJECT_COORDINATOR', 'HOD'] }, body: { year, title: 'HOD denial' },
  });
  assert.equal(hodResult.statusCode, 403);
  assert.equal(hod.calls.length, 0);
  const invalidYear = setup();
  const invalidYearResult = await createSchedule(invalidYear, { year: '2026abc', title: 'Invalid year' });
  assert.equal(invalidYearResult.statusCode, 400);
  assert.equal(invalidYear.calls.length, 0);
});

test('different schools and academic years have isolated schedules', async () => {
  const ctx = setup();
  await createSchedule(ctx, { title: 'Target schedule' });
  const otherSchool = await invoke(ctx.routes, 'POST /project-schedule', {
    user: { ...user, professorId: 'FAC002', school: 'School of ECE' },
    body: { year, title: 'Other school schedule' },
  });
  const otherYear = await createSchedule(ctx, { year: '2027', title: 'Other year schedule' });
  assert.equal(otherSchool.statusCode, 201);
  assert.equal(otherYear.statusCode, 201);
  const listed = await invoke(ctx.routes, 'GET /project-schedule', { query: { year } });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.body.data.length, 1);
  assert.equal(listed.body.data[0].title, 'Target schedule');
});

test('a schedule holds multiple independently identified events and edits only the selected event', async () => {
  const ctx = setup();
  const schedule = await createSchedule(ctx);
  const editedSchedule = await invoke(ctx.routes, 'PATCH /project-schedule/:scheduleId', {
    params: { scheduleId: String(schedule.body.data.id) }, query: { year }, body: { title: 'Revised project schedule' },
  });
  assert.equal(editedSchedule.statusCode, 200);
  assert.equal(ctx.state.schedules[0].title, 'Revised project schedule');
  const first = await createEvent(ctx, schedule.body.data.id, 'MID_SEMESTER_PRESENTATION_I', '2026-03-01', '2026-03-02');
  const second = await createEvent(ctx, schedule.body.data.id, 'FINAL_PRESENTATION_II_REPORT', '2026-04-01', '2026-04-02');
  assert.notEqual(first.body.data.id, second.body.data.id);
  const update = await invoke(ctx.routes, 'PATCH /project-schedule/:scheduleId/events/:eventId', {
    params: { scheduleId: String(schedule.body.data.id), eventId: String(first.body.data.id) },
    query: { year }, body: { startDate: '2026-03-10', endDate: '2026-03-12' },
  });
  assert.equal(update.statusCode, 200, JSON.stringify(update.body));
  assert.equal(ctx.state.events[0].start_date, '2026-03-10');
  assert.equal(ctx.state.events[1].start_date, '2026-04-01');
  const listed = await invoke(ctx.routes, 'GET /project-schedule', { query: { year } });
  assert.equal(listed.body.data[0].events.length, 2);
});

test('publishing is retry-safe and notifies only school professors and matching-year students', async () => {
  const ctx = setup();
  const schedule = await createSchedule(ctx);
  await createEvent(ctx, schedule.body.data.id, 'MID_SEMESTER_PRESENTATION_I', '2026-03-01', '2026-03-02');
  await createEvent(ctx, schedule.body.data.id, 'FINAL_PRESENTATION_II_REPORT', '2026-04-01', '2026-04-02');
  for (let i = 0; i < 2; i++) {
    const published = await invoke(ctx.routes, 'POST /project-schedule/:scheduleId/publish', {
      params: { scheduleId: String(schedule.body.data.id) }, query: { year },
    });
    assert.equal(published.statusCode, 200);
  }
  assert.equal(ctx.state.notifications.length, 8);
  assert.ok(ctx.state.notifications.every(row => !['S002', 'FAC003', 'FAC005'].includes(row.recipient)));
  assert.ok(ctx.state.notifications.some(row => row.recipient === 'FAC004'), 'matching active HOD assignment receives notifications');
  assert.ok(ctx.state.notifications.some(row => row.recipient === 'FAC006'), 'general active coordinator assignment receives notifications');
  assert.equal(new Set(ctx.state.notifications.map(row => row.event_key)).size, 2);
  assert.ok(ctx.calls.some(call => /professor\.school = \$5/.test(call.sql)));
  assert.ok(ctx.calls.some(call => /student\.school = \$5 AND student\.year = \$6/.test(call.sql)));
});

test('an event can publish independently and repeated event publish does not duplicate notifications', async () => {
  const ctx = setup();
  const schedule = await createSchedule(ctx);
  const first = await createEvent(ctx, schedule.body.data.id, 'MID_SEMESTER_PRESENTATION_I', '2026-03-01', '2026-03-02');
  await createEvent(ctx, schedule.body.data.id, 'FINAL_PRESENTATION_II_REPORT', '2026-04-01', '2026-04-02');
  const key = 'POST /project-schedule/:scheduleId/events/:eventId/publish';
  const request = { params: { scheduleId: String(schedule.body.data.id), eventId: String(first.body.data.id) }, query: { year } };
  assert.equal((await invoke(ctx.routes, key, request)).statusCode, 200);
  assert.equal((await invoke(ctx.routes, key, request)).statusCode, 200);
  assert.equal(ctx.state.notifications.length, 4);
  assert.equal(ctx.state.notifications[0].event_key, `PROJECT_SCHEDULE_EVENT:${first.body.data.id}`);
});

test('event and schedule deletion removes only linked notifications and permits replacement', async () => {
  const ctx = setup();
  const schedule = await createSchedule(ctx);
  const first = await createEvent(ctx, schedule.body.data.id, 'MID_SEMESTER_PRESENTATION_I', '2026-03-01', '2026-03-02');
  const second = await createEvent(ctx, schedule.body.data.id, 'FINAL_PRESENTATION_II_REPORT', '2026-04-01', '2026-04-02');
  await invoke(ctx.routes, 'POST /project-schedule/:scheduleId/publish', { params: { scheduleId: String(schedule.body.data.id) }, query: { year } });
  assert.deepEqual(ctx.state.events.map(row => [String(row.schedule_id), String(row.id)]), [['1', '1'], ['1', '2']]);
  ctx.state.notifications.push({ id: 999, event_key: 'UNRELATED:KEEP' });
  const deletedEvent = await invoke(ctx.routes, 'DELETE /project-schedule/:scheduleId/events/:eventId', {
    params: { scheduleId: String(schedule.body.data.id), eventId: String(first.body.data.id) }, query: { year },
  });
  assert.equal(deletedEvent.statusCode, 200, `${JSON.stringify(deletedEvent.body)} ${JSON.stringify(ctx.calls.slice(-6))}`);
  assert.equal(ctx.state.notifications.filter(row => row.event_key === 'UNRELATED:KEEP').length, 1);
  assert.equal(ctx.state.notifications.filter(row => row.event_key === `PROJECT_SCHEDULE_EVENT:${first.body.data.id}`).length, 0);
  assert.ok(ctx.state.notifications.some(row => row.event_key === `PROJECT_SCHEDULE_EVENT:${second.body.data.id}`));
  const deletedSchedule = await invoke(ctx.routes, 'DELETE /project-schedule/:scheduleId', { params: { scheduleId: String(schedule.body.data.id) }, query: { year } });
  assert.equal(deletedSchedule.statusCode, 200);
  assert.equal(ctx.state.events.length, 0);
  assert.deepEqual(ctx.state.notifications.map(row => row.event_key), ['UNRELATED:KEEP']);
  const replacement = await createSchedule(ctx, { title: 'Replacement schedule' });
  assert.equal(replacement.statusCode, 201);
});

test('notification failure rolls back publication and prior recipient inserts', async () => {
  const ctx = setup({ failStudentInsert: true });
  const schedule = await createSchedule(ctx);
  const event = await createEvent(ctx, schedule.body.data.id, 'MID_SEMESTER_PRESENTATION_I', '2026-03-01', '2026-03-02');
  const result = await invoke(ctx.routes, 'POST /project-schedule/:scheduleId/events/:eventId/publish', {
    params: { scheduleId: String(schedule.body.data.id), eventId: String(event.body.data.id) }, query: { year },
  });
  assert.equal(result.statusCode, 500);
  assert.equal(ctx.state.events[0].status, 'DRAFT');
  assert.equal(ctx.state.notifications.length, 0);
  assert.ok(ctx.calls.some(call => call.sql === 'ROLLBACK'));
});

test('schedule migration is transactional and preflights executable notification contracts', () => {
  const migration = fs.readFileSync(new URL('./migrations/20261203_001_project_schedule_five_events.sql', import.meta.url), 'utf8');
  assert.match(migration, /^BEGIN;/m);
  assert.match(migration, /COMMIT;\s*$/);
  assert.match(migration, /uq_notifications_student_event/);
  assert.match(migration, /uq_notifications_professor_event/);
  assert.match(migration, /project_schedule_one_per_school_year UNIQUE \(school, year\)/);
  assert.match(migration, /FOREIGN KEY|REFERENCES public\.professor_login\(professor_id\)/);
  assert.match(migration, /professor_id_is_unique/);
  assert.match(migration, /student_login[\s\S]*column_name IN \('entry_number', 'school', 'year'\)/);
  assert.match(migration, /professor_role_assignments[\s\S]*column_name IN \('professor_id', 'school', 'role_code', 'is_active', 'session_year'\)/);
  assert.match(migration, /notifications\.event_key must be VARCHAR/);
  assert.match(migration, /ON DELETE CASCADE/);
  assert.match(migration, /MID_SEMESTER_PRESENTATION_I/);
  assert.match(migration, /FINAL_PRESENTATION_II_REPORT/);
  // Migration 20261203_001 widens the schedule to the five Key Dates events; the two original ones are unchanged.
  const original = {
    MID_SEMESTER_PRESENTATION_I: {
      name: 'Mid-Semester Project Presentation — I',
      description: 'First mid-semester evaluation: teams present their progress to the panel.',
    },
    FINAL_PRESENTATION_II_REPORT: {
      name: 'Final Project Presentation — II & Submission and Evaluation of the Project Report',
      description: 'Final viva/presentation and complete project report submitted for evaluation.',
    },
  };
  for (const [type, definition] of Object.entries(original)) assert.deepEqual(projectScheduleEventDefinitions[type], definition);
  assert.deepEqual(Object.keys(projectScheduleEventDefinitions).sort(), [
    'FINAL_PRESENTATION_II_REPORT', 'MENTOR_ALLOCATION', 'MID_SEMESTER_PRESENTATION_I',
    'PROPOSAL_SYNOPSIS_SUBMISSION', 'REGISTRATION_TEAMS_MENTOR_PREFERENCES',
  ]);
});
