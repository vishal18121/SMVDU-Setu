import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'project-archive-authorization-test-secret';
const originalCwd = process.cwd();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-project-archive-test-'));
const environmentKeys = ['JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'NODE_ENV', 'SMVDU_PRIVATE_STORAGE_DIR'];
const originalEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
process.chdir(testRoot);

process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'project_archive_route_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');

const originalPoolConnect = pg.Pool.prototype.connect;
const originalConsoleLog = console.log;
pg.Pool.prototype.connect = async () => ({ release() {} });
console.log = () => {};
let app;
let pool;
let certificateStorageCapacity;
let importError;
try {
  ({ app, pool, certificateStorageCapacity } = await import(new URL('./index.js', import.meta.url)));
} catch (error) {
  importError = error;
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
  console.log = originalConsoleLog;
}

after(async () => {
  let storageDrained = !certificateStorageCapacity;
  try {
    await certificateStorageCapacity?.stop();
    storageDrained = true;
  } finally {
    try {
      await pool?.end();
    } finally {
      process.chdir(originalCwd);
      for (const [key, value] of originalEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      if (storageDrained && fs.existsSync(testRoot)) fs.rmSync(testRoot, { recursive: true, force: true });
    }
  }
});

if (!importError) {
  await certificateStorageCapacity.initialize();
  assert.equal(certificateStorageCapacity.getMetrics().inventoryReady, true,
    'temporary storage inventory must be ready before route tests begin');
}

if (importError) {
  test('application module imports with isolated database stubs', () => {
    throw importError;
  });
} else {
const studentRoute = app.router.stack
  .map(layer => layer.route)
  .find(route => route?.path === '/student/projects/past' && route.methods.get);
const coordinatorRoute = app.router.stack
  .map(layer => layer.route)
  .find(route => route?.path === '/project-coordinator/projects/past' && route.methods.get);
const projectForm1SubmissionsRoute = app.router.stack
  .map(layer => layer.route)
  .find(route => route?.path === '/project-form1/submissions' && route.methods.get);
const projectAttendanceRoute = app.router.stack
  .map(layer => layer.route)
  .find(route => route?.path === '/project-attendance' && route.methods.get);
const projectMarksheetRoute = app.router.stack
  .map(layer => layer.route)
  .find(route => route?.path === '/project-marksheet' && route.methods.get);
assert.ok(studentRoute, 'student archive route should be registered');
assert.ok(coordinatorRoute, 'coordinator submissions route should be registered');
assert.ok(projectForm1SubmissionsRoute, 'project Form-I submissions route should be registered');
assert.ok(projectAttendanceRoute, 'project attendance CSV route should be registered');
assert.ok(projectMarksheetRoute, 'project marksheet CSV route should be registered');

function tokenCookie(payload) {
  return `smvdu_token=${jwt.sign(payload, testSecret, { expiresIn: '5m' })}`;
}

function studentRequest(overrides = {}) {
  const cookie = tokenCookie({
    role: 'student', entryNumber: '24BCS090', school: 'School of CSE', ...overrides,
  });
  return { cookies: { smvdu_token: cookie.slice('smvdu_token='.length) }, query: {}, user: undefined };
}

function coordinatorRequest(options = {}) {
  const year = Object.hasOwn(options, 'year') ? options.year : '2026';
  const overrides = { ...options };
  delete overrides.year;
  const cookie = tokenCookie({
    role: 'professor',
    professorId: 'FAC001',
    school: 'School of CSE',
    roles: ['PROJECT_COORDINATOR'],
    permissions: ['MANAGE_PROJECT_SUBMISSIONS'],
    ...overrides,
  });
  return {
    cookies: { smvdu_token: cookie.slice('smvdu_token='.length) },
    query: year === undefined ? {} : { year },
    user: undefined,
  };
}

function projectForm1SubmissionsRequest(options = {}) {
  const year = Object.hasOwn(options, 'year') ? options.year : '2026';
  const overrides = { ...options };
  delete overrides.year;
  const cookie = tokenCookie({
    role: 'professor',
    professorId: 'FAC001',
    school: 'School of CSE',
    roles: ['PROJECT_COORDINATOR'],
    permissions: ['MANAGE_PROJECT_SUBMISSIONS'],
    ...overrides,
  });
  return {
    cookies: { smvdu_token: cookie.slice('smvdu_token='.length) },
    query: year === undefined ? {} : { year },
    user: undefined,
  };
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
    send(body) { this.body = body; return this; },
    clearCookie() {},
  };
}

async function dispatch(route, req, res) {
  for (const layer of route.stack) {
    let continued = false;
    let nextError;
    const result = layer.handle(req, res, error => {
      continued = true;
      nextError = error;
    });
    if (result && typeof result.then === 'function') await result;
    if (nextError) throw nextError;
    if (!continued) return;
  }
}

async function withMockedQueries(mock, run) {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (query, values = []) => {
    calls.push({ query, values });
    return mock(query, values);
  };
  try {
    await run(calls);
  } finally {
    pool.query = originalQuery;
  }
}

const schoolArchiveRows = [
  { record: {
    school: 'School of CSE', academic_session: '2026-2027', project_title: 'School archive project',
    entry_numbers: ['24BCS090', '24BCS091'], description_in_details: 'Synthetic project',
    mentor_faculty: 'Faculty A', submitted_at: '2026-03-01T00:00:00Z',
  } },
];

function projectExportRequest(permission, { year = '2026', school = 'School of CSE', overrides = {} } = {}) {
  const cookie = tokenCookie({
    role: 'professor', professorId: 'FAC001', school,
    roles: ['PROJECT_COORDINATOR'], permissions: [permission], ...overrides,
  });
  return {
    cookies: { smvdu_token: cookie.slice('smvdu_token='.length) },
    query: { year }, user: undefined,
  };
}

for (const [label, route, permission, lastHeader] of [
  ['attendance', projectAttendanceRoute, 'DOWNLOAD_PROJECT_ATTENDANCE', 'Sign'],
  ['marksheet', projectMarksheetRoute, 'DOWNLOAD_PROJECT_MARKSHEET', 'Marks'],
]) {
  test(`project ${label} CSV has one allocated team row, all members, and exact columns`, async () => {
    await withMockedQueries(async (query, values) => {
      if (query.includes('FROM public.professor_role_assignments')) return { rows: [{ authorized: true }] };
      assert.match(query, /submission\.submission_status\s*=\s*'ALLOCATED'/);
      assert.match(query, /JOIN public\.project_mentor_teams team ON team\.id = submission\.team_id/);
      assert.match(query, /LEFT JOIN public\.project_mentor_team_members member ON member\.team_id = team\.id/);
      assert.match(query, /team\.school\s*=\s*\$1\s+AND team\.academic_session\s*=\s*\$2/);
      assert.match(query, /submission\.session_year\s*=\s*\$2/);
      assert.match(query, /GROUP BY submission\.id, team\.id/);
      assert.deepEqual(values, ['School of CSE', 2026]);
      assert.match(query, /ORDER BY team\.group_id\s+ASC,\s*team\.id\s+ASC/i);
      return { rows: [{
        team_id: '41', project_title: 'AI, "Systems" – Δ', description: 'Line one\r\nLine "two"',
        team_name: 'G-41', members: [
          { member_name: 'Étudiant, One', entry_number: '24BCS001' },
          { member_name: 'Student "Two"', entry_number: '24BCS002' },
        ],
      }] };
    }, async calls => {
      const res = responseRecorder();
      await dispatch(route, projectExportRequest(permission), res);
      assert.equal(calls.length, 2, 'assignment validation precedes the export query');
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
      assert.equal(res.headers['content-disposition'], `attachment; filename="project-${label}-2026.csv"`);
      assert.equal(res.headers['x-export-row-count'], '1');
      assert.equal(res.body,
        `S.no,team_id,project_title,description,team_name,Members,${lastHeader}\r\n` +
        `1,41,"AI, ""Systems"" – Δ","Line one\r\nLine ""two""",G-41,"Étudiant, One (24BCS001); Student ""Two"" (24BCS002)",\r\n`);
    });
  });
}

test('project CSV downloads reject missing permission before database access', async () => {
  await withMockedQueries(async () => { throw new Error('Unauthorized CSV query executed.'); }, async calls => {
    const res = responseRecorder();
    await dispatch(projectAttendanceRoute, projectExportRequest('UNRELATED_PERMISSION'), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});

test('project CSV downloads reject unauthenticated, student and HOD identities before database access', async () => {
  for (const request of [
    { cookies: {}, query: { year: '2026' } },
    projectExportRequest('DOWNLOAD_PROJECT_ATTENDANCE', { overrides: { role: 'student' } }),
    projectExportRequest('DOWNLOAD_PROJECT_ATTENDANCE', { overrides: { roles: ['HOD'] } }),
  ]) {
    await withMockedQueries(async () => { throw new Error('Unauthorized project CSV query executed.'); }, async calls => {
      const res = responseRecorder();
      await dispatch(projectAttendanceRoute, request, res);
      assert.ok([401, 403].includes(res.statusCode));
      assert.equal(calls.length, 0);
    });
  }
});

test('project CSV download returns only its header and a zero-row indicator when empty', async () => {
  for (const [route, permission, lastHeader] of [
    [projectAttendanceRoute, 'DOWNLOAD_PROJECT_ATTENDANCE', 'Sign'],
    [projectMarksheetRoute, 'DOWNLOAD_PROJECT_MARKSHEET', 'Marks'],
  ]) {
    await withMockedQueries(async query => query.includes('FROM public.professor_role_assignments')
      ? { rows: [{ authorized: true }] } : { rows: [] }, async calls => {
      const res = responseRecorder();
      await dispatch(route, projectExportRequest(permission), res);
      assert.equal(calls.length, 2);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-export-row-count'], '0');
      assert.equal(res.body, `S.no,team_id,project_title,description,team_name,Members,${lastHeader}\r\n`);
    });
  }
});

test('project CSV download returns a sanitized server error when the data query fails', async () => {
  await withMockedQueries(async query => {
    if (query.includes('FROM public.professor_role_assignments')) return { rows: [{ authorized: true }] };
    throw new Error('synthetic database failure');
  }, async () => {
    const res = responseRecorder();
    await dispatch(projectMarksheetRoute, projectExportRequest('DOWNLOAD_PROJECT_MARKSHEET'), res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Unable to generate the requested CSV download.' });
  });
});

test('project exports tolerate null optional values and retain empty Marks/Sign cells', async () => {
  for (const [route, permission, lastHeader] of [
    [projectAttendanceRoute, 'DOWNLOAD_PROJECT_ATTENDANCE', 'Sign'],
    [projectMarksheetRoute, 'DOWNLOAD_PROJECT_MARKSHEET', 'Marks'],
  ]) {
    await withMockedQueries(async query => query.includes('FROM public.professor_role_assignments')
      ? { rows: [{ authorized: true }] }
      : { rows: [{ team_id: '54', project_title: null, description: undefined, team_name: null, members: null }] }, async () => {
      const res = responseRecorder();
      await dispatch(route, projectExportRequest(permission), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, `S.no,team_id,project_title,description,team_name,Members,${lastHeader}\r\n1,54,,,,,\r\n`);
    });
  }
});

test('project team uniqueness prerequisite prevents duplicate team rows in exports', async () => {
  const migration = fs.readFileSync(new URL('./migrations/add_project_mentor_allocation.sql', import.meta.url), 'utf8');
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS uq_project_form1_team_submission\s+ON public\.project_submission_form1 \(team_id\)\s+WHERE team_id IS NOT NULL/i);
});

test('project CSV downloads deny wrong-school or wrong-year assignments before export query', async () => {
  for (const identity of [
    { school: 'School of Physics', year: '2026' },
    { school: 'School of CSE', year: '2025' },
  ]) {
    await withMockedQueries(async (query, values) => {
      if (query.includes('FROM public.professor_role_assignments')) {
        assert.deepEqual(values, ['FAC001', identity.school, identity.year]);
        return { rows: [] };
      }
      return { rows: [{ unexpected: true }] };
    }, async calls => {
      const res = responseRecorder();
      await dispatch(projectMarksheetRoute, projectExportRequest('DOWNLOAD_PROJECT_MARKSHEET', identity), res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 1, 'no project submissions are queried after assignment denial');
    });
  }
});

test('student archive rejects unauthenticated requests before querying', async () => {
  await withMockedQueries(async () => { throw new Error('Archive query must not execute.'); }, async calls => {
    const res = responseRecorder();
    await dispatch(studentRoute, { cookies: {}, query: {}, user: undefined }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(calls.length, 0);
  });
});

test('student archive rejects authenticated non-students before querying', async () => {
  await withMockedQueries(async () => { throw new Error('Archive query must not execute.'); }, async calls => {
    const res = responseRecorder();
    await dispatch(studentRoute, studentRequest({ role: 'professor' }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});

for (const [label, school] of [
  ['missing', undefined], ['null', null], ['non-string', 123], ['blank', '   '],
]) {
  test(`student archive rejects ${label} school claims without querying`, async () => {
    await withMockedQueries(async () => { throw new Error('Archive query must not execute.'); }, async calls => {
      const res = responseRecorder();
      await dispatch(studentRoute, studentRequest({ school }), res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 0);
    });
  });
}

test('student archive scopes in SQL to the verified school and preserves its response contract', async () => {
  await withMockedQueries(async (query, values) => {
    assert.match(query, /COALESCE\s*\([\s\S]*NULLIF\s*\(\s*BTRIM\s*\(record->>'school'\)\s*,\s*''\s*\)[\s\S]*NULLIF\s*\(\s*BTRIM\s*\(record->>'school_name'\)\s*,\s*''\s*\)[\s\S]*\)\s*=\s*\$1/i);
    assert.deepEqual(values, ['School of CSE']);
    return { rows: schoolArchiveRows };
  }, async calls => {
    const res = responseRecorder();
    await dispatch(studentRoute, studentRequest(), res);
    assert.equal(calls.length, 1);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      data: [{
        sno: 1,
        title: 'School archive project',
        year: 2026,
        entryNumbers: ['24BCS090', '24BCS091'],
        description: 'Synthetic project',
        mentor: 'Faculty A',
        studentName: null,
        teamName: null,
        projectArea: null,
        domain: null,
        subdomain: null,
        school: 'School of CSE',
        createdAt: '2026-03-01T00:00:00Z',
      }],
      years: [2026],
    });
  });
});

test('coordinator route rejects unauthenticated callers without querying', async () => {
  await withMockedQueries(async () => { throw new Error('Authorization query must not execute.'); }, async calls => {
    const res = responseRecorder();
    await dispatch(coordinatorRoute, { cookies: {}, query: { year: '2026' }, user: undefined }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(calls.length, 0);
  });
});

for (const [label, payload] of [
  ['student', { role: 'student', entryNumber: '24BCS090', school: 'School of CSE' }],
  ['regular professor', { role: 'professor', professorId: 'FAC001', school: 'School of CSE', roles: [] }],
  ['HOD', { role: 'professor', professorId: 'FAC001', school: 'School of CSE', roles: ['HOD'] }],
  ['missing professor ID', { role: 'professor', professorId: undefined, school: 'School of CSE', roles: ['PROJECT_COORDINATOR'] }],
  ['null professor ID', { role: 'professor', professorId: null, school: 'School of CSE', roles: ['PROJECT_COORDINATOR'] }],
  ['non-string professor ID', { role: 'professor', professorId: 123, school: 'School of CSE', roles: ['PROJECT_COORDINATOR'] }],
  ['blank professor ID', { role: 'professor', professorId: '   ', school: 'School of CSE', roles: ['PROJECT_COORDINATOR'] }],
  ['missing school', { role: 'professor', professorId: 'FAC001', school: undefined, roles: ['PROJECT_COORDINATOR'] }],
  ['null school', { role: 'professor', professorId: 'FAC001', school: null, roles: ['PROJECT_COORDINATOR'] }],
  ['non-string school', { role: 'professor', professorId: 'FAC001', school: 123, roles: ['PROJECT_COORDINATOR'] }],
  ['blank school', { role: 'professor', professorId: 'FAC001', school: '   ', roles: ['PROJECT_COORDINATOR'] }],
]) {
  test(`coordinator route denies ${label} before querying`, async () => {
    await withMockedQueries(async () => { throw new Error('Authorization query must not execute.'); }, async calls => {
      const req = coordinatorRequest(payload);
      const res = responseRecorder();
      await dispatch(coordinatorRoute, req, res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 0);
    });
  });
}

test('coordinator route rejects missing permission before checking assignment', async () => {
  await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
    const req = coordinatorRequest({ permissions: [] });
    const res = responseRecorder();
    await dispatch(coordinatorRoute, req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 0);
  });
});

for (const year of [undefined, '26', '2026x', ['2026']]) {
  test(`coordinator route rejects invalid year ${String(year)} before querying`, async () => {
    await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
      const req = coordinatorRequest({ year });
      const res = responseRecorder();
      await dispatch(coordinatorRoute, req, res);
      assert.equal(res.statusCode, 400);
      assert.equal(calls.length, 0);
    });
  });
}

test('coordinator route rejects absent and wrong-year active assignments before archive query', async t => {
  for (const [label, requestedYear, assignmentYear] of [
    ['absent assignment', '2026', null],
    ['wrong-year assignment', '2026', '2025'],
  ]) {
    await t.test(label, async () => {
      await withMockedQueries(async (query, values) => {
        assert.match(query, /professor_id\s*=\s*\$1[\s\S]*school\s*=\s*\$2[\s\S]*role_code\s*=\s*'PROJECT_COORDINATOR'[\s\S]*is_active\s*=\s*TRUE[\s\S]*session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
        assert.deepEqual(values, ['FAC001', 'School of CSE', requestedYear]);
        return { rows: assignmentYear === requestedYear ? [{ '?column?': 1 }] : [] };
      }, async calls => {
        const req = coordinatorRequest({ year: requestedYear });
        const res = responseRecorder();
        await dispatch(coordinatorRoute, req, res);
        assert.equal(res.statusCode, 403);
        assert.equal(calls.length, 1);
        assert.doesNotMatch(calls[0].query, /FROM public\.project_submission_form2/i);
      });
    });
  }
});

test('coordinator route permits a general active assignment and scopes archive by school and year', async () => {
  const specialSchool = "School ' CSE";
  const paddedJwtSchool = `  ${specialSchool}  `;
  const coordinatorRows = [{ record: {
    school: specialSchool, academic_session: '2026-2027', project_title: 'Coordinator project',
    entry_number: '24BCS090', description: 'Synthetic project', submitted_at: '2026-04-01T00:00:00Z',
  } }];
  await withMockedQueries(async (query, values) => {
    if (/FROM public\.professor_role_assignments/i.test(query)) {
      assert.deepEqual(values, ['FAC001', specialSchool, '2026']);
      assert.match(query, /session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
      return { rows: [{ '?column?': 1 }] };
    }
    assert.match(query, /archive_school\s*=\s*\$1[\s\S]*SUBSTRING\s*\(\s*archive_year\s+FROM\s+'[^']+'\s*\)\s*=\s*\$2/i);
    assert.deepEqual(values, [specialSchool, '2026']);
    assert.doesNotMatch(query, /School ' CSE/);
    return { rows: coordinatorRows };
  }, async calls => {
    const req = coordinatorRequest({ school: paddedJwtSchool });
    const res = responseRecorder();
    await dispatch(coordinatorRoute, req, res);
    assert.equal(calls.length, 2);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, {
      data: [{
        sno: 1,
        title: 'Coordinator project',
        year: 2026,
        entryNumbers: ['24BCS090'],
        description: 'Synthetic project',
        mentor: '',
        studentName: null,
        teamName: null,
        projectArea: null,
        domain: null,
        subdomain: null,
        school: specialSchool,
        createdAt: '2026-04-01T00:00:00Z',
      }],
    });
  });
});

const form1SubmissionRow = {
  id: 501,
  entry_number: '24BCS090',
  name: 'Synthetic Student',
  project_title: 'Synthetic Project',
  project_area: 'Systems',
  session_year: 2026,
  team_name: 'TEAM-2026-001',
  num_members: '2',
  member2_name: 'Synthetic Teammate',
  member2_entry: '24BCS091',
  member3_name: null,
  member3_entry: null,
  faculty_preferences: [],
  submitted_at: '2026-02-01T00:00:00.000Z',
  submission_status: 'SUBMITTED',
};

test('project Form-I submissions authorize a matching active school/year coordinator and preserve the response contract', async () => {
  await withMockedQueries(async (query, values) => {
    if (/FROM public\.professor_role_assignments/i.test(query)) {
      assert.match(query, /professor_id\s*=\s*\$1[\s\S]*school\s*=\s*\$2[\s\S]*role_code\s*=\s*'PROJECT_COORDINATOR'[\s\S]*is_active\s*=\s*TRUE[\s\S]*session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
      assert.deepEqual(values, ['FAC001', 'School of CSE', '2026']);
      return { rows: [{ '?column?': 1 }] };
    }
    assert.match(query, /FROM public\.project_submission_form1 submission/i);
    assert.match(query, /student\.school\s*=\s*\$2/i);
    assert.deepEqual(values, [2026, 'School of CSE']);
    assert.doesNotMatch(query, /2026|School of CSE/);
    return { rows: [form1SubmissionRow] };
  }, async calls => {
    const res = responseRecorder();
    await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest(), res);
    assert.equal(calls.length, 2);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { data: [form1SubmissionRow] });
  });
});

test('project Form-I submissions allow the established active NULL-year general assignment', async () => {
  await withMockedQueries(async (query, values) => {
    if (/FROM public\.professor_role_assignments/i.test(query)) {
      assert.match(query, /session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
      assert.match(query, /is_active\s*=\s*TRUE/i);
      assert.deepEqual(values, ['FAC001', 'School of CSE', '2026']);
      return { rows: [{ '?column?': 1 }] };
    }
    assert.deepEqual(values, [2026, 'School of CSE']);
    return { rows: [form1SubmissionRow] };
  }, async calls => {
    const res = responseRecorder();
    await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest(), res);
    assert.equal(calls.length, 2);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { data: [form1SubmissionRow] });
  });
});

test('project Form-I submissions rejects unauthenticated requests before database access', async () => {
  await withMockedQueries(async () => { throw new Error('Database query must not execute.'); }, async calls => {
    const res = responseRecorder();
    await dispatch(projectForm1SubmissionsRoute, { cookies: {}, query: { year: '2026' } }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(calls.length, 0);
  });
});

for (const [label, payload] of [
  ['student base role', { role: 'student', entryNumber: '24BCS090', professorId: 'FAC001' }],
  ['missing professor ID', { professorId: undefined }],
  ['null professor ID', { professorId: null }],
  ['non-string professor ID', { professorId: 501 }],
  ['blank professor ID', { professorId: '   ' }],
  ['missing school', { school: undefined }],
  ['null school', { school: null }],
  ['non-string school', { school: 501 }],
  ['blank school', { school: '  ' }],
  ['regular professor without coordinator role', { roles: [] }],
  ['HOD-only user', { roles: ['HOD'] }],
  ['dual-role HOD under the established deny policy', { roles: ['HOD', 'PROJECT_COORDINATOR'] }],
  ['missing required permission', { permissions: [] }],
]) {
  test(`project Form-I submissions denies ${label} before database access`, async () => {
    await withMockedQueries(async () => { throw new Error('Authorization must reject before database access.'); }, async calls => {
      const res = responseRecorder();
      await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest(payload), res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 0);
    });
  });
}

for (const year of ['', '2026abc', 'abc2026', '2026.5', ' 2026', '2026 ', ['2026'], 2026]) {
  test(`project Form-I submissions rejects malformed year ${String(year)} before database access`, async () => {
    await withMockedQueries(async () => { throw new Error('Year validation must reject before database access.'); }, async calls => {
      const res = responseRecorder();
      await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest({ year }), res);
      assert.equal(res.statusCode, 400);
      assert.equal(calls.length, 0);
    });
  });
}

test('project Form-I submissions preserves omitted-year default and authorizes it before listing', async () => {
  const expectedYear = String(new Date().getFullYear());
  await withMockedQueries(async (query, values) => {
    if (/FROM public\.professor_role_assignments/i.test(query)) {
      assert.deepEqual(values, ['FAC001', 'School of CSE', expectedYear]);
      return { rows: [{ '?column?': 1 }] };
    }
    assert.deepEqual(values, [Number(expectedYear), 'School of CSE']);
    return { rows: [form1SubmissionRow] };
  }, async calls => {
    const res = responseRecorder();
    await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest({ year: undefined }), res);
    assert.equal(calls.length, 2);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { data: [form1SubmissionRow] });
  });
});

for (const [label, assignmentMatch] of [
  ['inactive assignment', false],
  ['assignment for another professor', false],
  ['assignment for another school', false],
  ['assignment for another academic year', false],
]) {
  test(`project Form-I submissions rejects ${label} before reading submissions`, async () => {
    await withMockedQueries(async (query, values) => {
      assert.match(query, /professor_id\s*=\s*\$1[\s\S]*school\s*=\s*\$2[\s\S]*role_code\s*=\s*'PROJECT_COORDINATOR'[\s\S]*is_active\s*=\s*TRUE[\s\S]*session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
      assert.deepEqual(values, ['FAC001', 'School of CSE', '2026']);
      return { rows: assignmentMatch ? [{ '?column?': 1 }] : [] };
    }, async calls => {
      const res = responseRecorder();
      await dispatch(projectForm1SubmissionsRoute, projectForm1SubmissionsRequest(), res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 1);
      assert.doesNotMatch(calls[0].query, /FROM public\.project_submission_form1/i);
    });
  });
}
}
