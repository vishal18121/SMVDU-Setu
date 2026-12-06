import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'f03-p0-security-test-secret';
const originalCwd = process.cwd();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-f03-p0-test-'));
const environmentKeys = [
  'JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD',
  'NODE_ENV', 'SMVDU_PRIVATE_STORAGE_DIR', 'RUN_F13_POSTGRES_INTEGRATION',
  'F13_TEST_DB_HOST', 'F13_TEST_DB_PORT', 'F13_TEST_DB_NAME', 'F13_TEST_DB_USER',
  'F13_TEST_DB_PASSWORD',
];
const originalEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
process.chdir(testRoot);
process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'f03_p0_route_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');
for (const key of environmentKeys.filter(key => key.startsWith('F13_TEST_DB_') || key === 'RUN_F13_POSTGRES_INTEGRATION')) {
  delete process.env[key];
}

const originalPoolConnect = pg.Pool.prototype.connect;
const originalConsoleLog = console.log;
pg.Pool.prototype.connect = async () => ({ release() {} });
console.log = () => {};
let app;
let pool;
let certificateStorageCapacity;
let importError;
try {
  ({ app, pool, certificateStorageCapacity } = await import('./index.js'));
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
    'temporary certificate storage must be initialized before route tests');
}

if (importError) {
  test('application module imports with isolated database stubs', () => {
    throw importError;
  });
} else {
  const windowRoutes = [
    {
      name: 'internship', path: '/submission-window', role: 'INTERNSHIP_COORDINATOR',
      permission: 'MANAGE_INTERNSHIP_FORMS',
      body(year = '2026') {
        return { year, type: 'Internship', formType: 'FORM1', start_date: '2026-01-01', end_date: '2026-02-01' };
      },
    },
    {
      name: 'project', path: '/project-form1/window', role: 'PROJECT_COORDINATOR',
      permission: 'MANAGE_PROJECT_FORMS',
      body(year = '2026') {
        return { sessionYear: year, formType: 'FORM1', startDate: '2026-01-01', endDate: '2026-02-01' };
      },
    },
  ];

  const routes = new Map(windowRoutes.map(item => [item.name,
    app.router.stack.map(layer => layer.route)
      .find(route => route?.path === item.path && route.methods.post),
  ]));
  const profileRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/faculty/profile' && route.methods.get);
  const facultyListRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/faculty/list' && route.methods.get);
  const projectScheduleNotifyRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/project-schedule/notify' && route.methods.post);
  const internshipPublishRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/submission-window/:windowId/publish' && route.methods.post);
  const internshipFormsListRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/submission-window/internship' && route.methods.get);
  const assignmentInfoRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/coordinator/assignment-info' && route.methods.get);
  for (const item of windowRoutes) assert.ok(routes.get(item.name), `${item.path} should be registered`);
  assert.ok(profileRoute, 'faculty profile route should be registered');
  assert.ok(facultyListRoute, 'faculty list route should be registered');
  assert.ok(projectScheduleNotifyRoute, 'project schedule notification route should be registered');
  assert.ok(internshipPublishRoute, 'internship form publication route should be registered');
  assert.ok(internshipFormsListRoute, 'internship form listing route should be registered');
  assert.ok(assignmentInfoRoute, 'coordinator assignment-info route should be registered');

  function tokenCookie(payload) {
    return jwt.sign(payload, testSecret, { expiresIn: '5m' });
  }

  function coordinatorRequest(item, { year = '2026', user = {}, body = {}, authenticated = true } = {}) {
    const baseUser = {
      role: 'professor',
      professorId: 'FAC001',
      school: 'School of CSE',
      roles: [item.role],
      permissions: [item.permission],
      ...user,
    };
    return {
      cookies: authenticated ? { smvdu_token: tokenCookie(baseUser) } : {},
      body: { ...item.body(year), ...body },
      query: {},
      params: {},
      user: undefined,
    };
  }

  function responseRecorder() {
    return {
      statusCode: 200,
      body: undefined,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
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

  async function withMockedProjectWindowTransaction({ batchExists = false } = {}, run) {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(query, values = []) {
        calls.push({ query, values });
        if (query === 'BEGIN' || query === 'COMMIT' || query === 'ROLLBACK') return { rows: [] };
        if (query.includes('pg_advisory_xact_lock')) {
          assert.deepEqual(values, ['project-mentor:School of CSE', '2026']);
          return { rows: [] };
        }
        if (query.includes('FROM public.project_panels WHERE batch_id'))
          return { rows: [{ panel_count: 0, member_count: 0, student_count: 0 }] };
        if (query.includes('to_regclass')) return { rows: [{ present: false }] };
        if (query.includes('FROM public.project_panel_batches'))
          return { rows: batchExists ? [{ id: 1, status: 'DRAFT', allocation_file_id: null }] : [] };
        if (query.includes('INSERT INTO public.submission')) return { rows: [{ id: 42 }] };
        throw new Error(`Unexpected project window transaction query: ${query}`);
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      await run(calls);
    } finally {
      pool.connect = originalConnect;
    }
  }

  async function withMockedPublicationClient({ assignmentRows = [{ '?column?': 1 }], windowRows = [{ submission_id: 42, year: 2026, form_type: 'FORM1' }], notificationRows = [{ notification_id: 1 }] } = {}, run) {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(query, values = []) {
        calls.push({ query, values });
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(query)) return { rows: [] };
        if (query.includes('FROM public.submission submission')) return { rows: windowRows };
        if (query.includes('FROM public.professor_role_assignments')) return { rows: assignmentRows };
        if (query.includes('INSERT INTO public.internship_form_publication')) return { rows: [] };
        if (query.includes('COUNT(*)::int AS eligible')) return { rows: [{ eligible: 3 }] };
        if (query.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (query.includes('INSERT INTO public.notifications') && query.includes('recipient_professor_id')) return { rows: [], rowCount: 1 };
        if (query.includes('INSERT INTO public.notifications')) return { rows: notificationRows };
        throw new Error(`Unexpected publication query: ${query}`);
      },
      release() {},
    };
    pool.connect = async () => client;
    try { await run(calls); } finally { pool.connect = originalConnect; }
  }

  test('internship form publication scopes identity, school and academic year and notifies idempotently', async () => {
    await withMockedPublicationClient({}, async calls => {
      const req = coordinatorRequest(windowRoutes[0]);
      req.params.windowId = '42';
      const res = responseRecorder();
      await dispatch(internshipPublishRoute, req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, { success: true, published: true, alreadyPublished: false, coordinatorNotified: 1, notified: 1, notificationCount: 1, eligibleCount: 3, skippedCount: 2 });
      const window = calls.find(call => call.query.includes('FROM public.submission submission'));
      assert.deepEqual(window.values, [42, 'School of CSE']);
      assert.match(window.query, /professor\.school = \$2/);
      const assignment = calls.find(call => call.query.includes('FROM public.professor_role_assignments'));
      assert.deepEqual(assignment.values, ['FAC001', 'School of CSE', 2026]);
      assert.match(assignment.query, /session_year = \$3 OR session_year IS NULL/);
      const notification = calls.find(call => call.query.includes('INSERT INTO public.notifications'));
      assert.deepEqual(notification.values, [
        'Internship Form-I is available',
        'The internship form for session 2026 is now available.',
        'FAC001', 'INTERNSHIP_FORM_PUBLISHED:42', 'School of CSE', 2026,
      ]);
      assert.match(notification.query, /student\.school = \$5 AND student\.year = \$6/);
      assert.match(notification.query, /ON CONFLICT \(recipient_student_entry_number, event_key\)/);
      assert.ok(calls.some(call => call.query === 'COMMIT'));
    });
  });

  test('repeated internship form publication does not create duplicate notifications', async () => {
    await withMockedPublicationClient({ notificationRows: [] }, async calls => {
      const req = coordinatorRequest(windowRoutes[0]);
      req.params.windowId = '42';
      const res = responseRecorder();
      await dispatch(internshipPublishRoute, req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, { success: true, published: true, alreadyPublished: false, coordinatorNotified: 1, notified: 0, notificationCount: 0, eligibleCount: 3, skippedCount: 3 });
      assert.match(calls.find(call => call.query.includes('internship_form_publication')).query, /ON CONFLICT \(submission_id\) DO NOTHING/);
      assert.match(calls.find(call => call.query.includes('INSERT INTO public.notifications')).query, /DO NOTHING/);
    });
  });

  test('internship form publication rolls back the published marker when notification delivery fails', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    pool.connect = async () => ({
      async query(query) {
        calls.push(query);
        if (['BEGIN', 'ROLLBACK', 'COMMIT'].includes(query)) return { rows: [] };
        if (query.includes('FROM public.submission submission')) return { rows: [{ submission_id: 42, year: 2026, form_type: 'FORM2' }] };
        if (query.includes('FROM public.professor_role_assignments')) return { rows: [{ '?column?': 1 }] };
        if (query.includes('INSERT INTO public.internship_form_publication')) return { rows: [] };
        if (query.includes('COUNT(*)::int AS eligible')) return { rows: [{ eligible: 3 }] };
        if (query.includes('INSERT INTO public.notifications')) throw new Error('synthetic notification failure');
        throw new Error(`Unexpected publication query: ${query}`);
      },
      release() {},
    });
    try {
      const req = coordinatorRequest(windowRoutes[0]);
      req.params.windowId = '42';
      const res = responseRecorder();
      await dispatch(internshipPublishRoute, req, res);
      assert.equal(res.statusCode, 500);
      assert.ok(calls.includes('ROLLBACK'));
      assert.equal(calls.includes('COMMIT'), false);
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('internship form listing requires coordinator identity, role and permission before querying forms', async () => {
    const unauthorizedCases = [
      { name: 'unauthenticated', authenticated: false },
      { name: 'student role', user: { role: 'student' } },
      { name: 'missing coordinator role', user: { roles: [] } },
      { name: 'missing form permission', user: { permissions: [] } },
      { name: 'missing professor identity', user: { professorId: '' } },
      { name: 'missing school', user: { school: '   ' } },
    ];
    for (const scenario of unauthorizedCases) {
      await withMockedQueries(() => {
        assert.fail('Unauthorized list request must not query the database.');
      }, async calls => {
        const req = coordinatorRequest(windowRoutes[0], scenario);
        const res = responseRecorder();
        await dispatch(internshipFormsListRoute, req, res);
        assert.equal(res.statusCode, scenario.authenticated === false ? 401 : 403, scenario.name);
        assert.equal(calls.length, 0, scenario.name);
      });
    }
  });

  test('internship form listing returns separate persisted forms scoped by assigned school and year', async () => {
    const rows = [
      { id: 82, year: 2026, form_type: 'FORM1', published: false, start_date: '2026-02-01', end_date: '2026-02-28' },
      { id: 81, year: 2026, form_type: 'FORM2', published: true, start_date: '2026-03-01', end_date: '2026-03-31' },
    ];
    await withMockedQueries((query, values) => {
      if (query.includes('SELECT session_year')) {
        assert.deepEqual(values, ['FAC001', 'School of CSE']);
        assert.match(query, /professor_id = \$1[\s\S]*school = \$2/);
        assert.match(query, /role_code = 'INTERNSHIP_COORDINATOR'[\s\S]*is_active = TRUE/);
        return { rows: [{ session_year: '2026' }] };
      }
      assert.deepEqual(values, ['School of CSE', 'FAC001']);
      assert.match(query, /creator\.school = \$1/);
      assert.match(query, /assignment\.professor_id = \$2/);
      assert.match(query, /assignment\.school = \$1/);
      assert.match(query, /assignment\.role_code = 'INTERNSHIP_COORDINATOR'/);
      assert.match(query, /assignment\.is_active = TRUE/);
      assert.match(query, /assignment\.session_year IS NULL[\s\S]*assignment\.session_year::text = submission\.year::text/);
      assert.match(query, /publication\.submission_id IS NOT NULL\) AS published/);
      // Task 4.12: additive open/closed flag, same inclusive rule as the student list.
      assert.match(query, /\(submission\.end_date < CURRENT_DATE\) AS closed/);
      return { rows };
    }, async calls => {
      const req = coordinatorRequest(windowRoutes[0]);
      const res = responseRecorder();
      await dispatch(internshipFormsListRoute, req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, {
        data: {
          form1: [{ id: 82, year: 2026, formType: 'FORM1', published: false, closed: false, startDate: '2026-02-01', endDate: '2026-02-28' }],
          form2: [{ id: 81, year: 2026, formType: 'FORM2', published: true, closed: false, startDate: '2026-03-01', endDate: '2026-03-31' }],
        },
      });
      assert.equal(calls.length, 2);
    });
  });

  test('internship form listing returns empty separate collections and reports database failures', async () => {
    await withMockedQueries(query => query.includes('SELECT session_year')
      ? { rows: [{ session_year: null }] }
      : { rows: [] }, async () => {
      const res = responseRecorder();
      await dispatch(internshipFormsListRoute, coordinatorRequest(windowRoutes[0]), res);
      assert.deepEqual(res.body, { data: { form1: [], form2: [] } });
    });
    await withMockedQueries(query => {
      if (query.includes('SELECT session_year')) return { rows: [{ session_year: '2026' }] };
      throw new Error('database unavailable');
    }, async calls => {
      const res = responseRecorder();
      await dispatch(internshipFormsListRoute, coordinatorRequest(windowRoutes[0]), res);
      assert.equal(res.statusCode, 500);
      assert.deepEqual(res.body, { error: 'Failed to fetch Internship forms.' });
      assert.equal(calls.length, 2);
    });
  });

  test('internship form listing denies a coordinator without an active database assignment', async () => {
    await withMockedQueries((query, values) => {
      assert.match(query, /role_code = 'INTERNSHIP_COORDINATOR'[\s\S]*is_active = TRUE/);
      assert.deepEqual(values, ['FAC001', 'School of CSE']);
      return { rows: [] };
    }, async calls => {
      const res = responseRecorder();
      await dispatch(internshipFormsListRoute, coordinatorRequest(windowRoutes[0]), res);
      assert.equal(res.statusCode, 403);
      assert.equal(calls.length, 1, 'submission records must not be queried without an active assignment');
    });
  });

  test('persisted internship form listing exposes the identifier accepted by publication', async () => {
    let persistedWindowId;
    await withMockedQueries(query => query.includes('SELECT session_year')
      ? { rows: [{ session_year: '2026' }] }
      : { rows: [{ id: 94, year: 2026, form_type: 'FORM2', published: false, start_date: '2026-04-01', end_date: '2026-04-30' }] }, async () => {
      const res = responseRecorder();
      await dispatch(internshipFormsListRoute, coordinatorRequest(windowRoutes[0]), res);
      persistedWindowId = res.body.data.form2[0].id;
    });

    await withMockedPublicationClient({}, async calls => {
      const req = coordinatorRequest(windowRoutes[0]);
      req.params.windowId = String(persistedWindowId);
      const res = responseRecorder();
      await dispatch(internshipPublishRoute, req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, { success: true, published: true, alreadyPublished: false, coordinatorNotified: 1, notified: 1, notificationCount: 1, eligibleCount: 3, skippedCount: 2 });
      assert.deepEqual(calls.find(call => call.query.includes('FROM public.submission submission')).values,
        [persistedWindowId, 'School of CSE']);
    });
  });

  test('internship form publication rejects invalid identity and out-of-scope windows before notifications', async t => {
    for (const { label, user, windowRows, assignmentRows, status } of [
      { label: 'wrong permission', user: { permissions: [] }, status: 403 },
      { label: 'another school', user: {}, windowRows: [], status: 404 },
      { label: 'wrong year assignment', user: {}, assignmentRows: [], status: 403 },
    ]) {
      await t.test(label, async () => withMockedPublicationClient({ windowRows, assignmentRows }, async calls => {
        const req = coordinatorRequest(windowRoutes[0], { user });
        req.params.windowId = '42';
        const res = responseRecorder();
        await dispatch(internshipPublishRoute, req, res);
        assert.equal(res.statusCode, status);
        assert.equal(calls.some(call => call.query.includes('INSERT INTO public.notifications')), false);
      }));
    }
  });

  function assignmentQueryAssertion(item, query, values, expectedSchool = 'School of CSE', expectedYear = 2026) {
    assert.match(query, /FROM public\.professor_role_assignments/i);
    assert.match(query, /professor_id\s*=\s*\$1/i);
    assert.match(query, /school\s*=\s*\$2/i);
    assert.match(query, new RegExp(`role_code\\s*=\\s*'${item.role}'`, 'i'));
    assert.match(query, /is_active\s*=\s*TRUE/i);
    assert.match(query, /session_year\s+IS\s+NULL/i, 'NULL general assignments remain explicitly supported');
    assert.deepEqual(values, ['FAC001', expectedSchool, expectedYear]);
  }

  for (const item of windowRoutes) {
    test(`${item.name} coordinator creates a window for the assigned school and academic year`, async () => {
      const run = async (transactionCalls = []) => withMockedQueries(async (query, values) => {
        if (/^\s*SELECT 1[\s\S]*FROM public\.professor_role_assignments/i.test(query)) {
          assignmentQueryAssertion(item, query, values);
          return { rows: [{ '?column?': 1 }] };
        }
        if (item.name === 'internship' && /INSERT INTO public\.submission/i.test(query)) {
          assert.equal(values[0], 'FAC001');
          assert.equal(values[1], 2026);
          return { rows: [{ id: 42 }] };
        }
        throw new Error(`Unexpected pool query: ${query}`);
      }, async calls => {
        const res = responseRecorder();
        await dispatch(routes.get(item.name), coordinatorRequest(item), res);
        assert.equal(res.statusCode, 201);
        assert.deepEqual(res.body, item.name === 'project'
          ? { success: true, windowId: 42 }
          : { success: true, id: 42 });
        assert.equal(calls.length, item.name === 'project' ? 1 : 2);
        if (item.name === 'project') {
          assert.ok(transactionCalls.some(call => call.query.includes('pg_advisory_xact_lock')));
          assert.ok(transactionCalls.some(call => call.query.includes('FROM public.project_panel_batches')));
          assert.ok(transactionCalls.some(call => call.query.includes('INSERT INTO public.submission')));
          assert.ok(transactionCalls.some(call => call.query === 'COMMIT'));
        }
      });
      if (item.name === 'project') await withMockedProjectWindowTransaction({}, run);
      else await run();
    });

    test(`${item.name} coordinator cannot create a window for another school`, async () => {
      await withMockedQueries(async (query, values) => {
        assignmentQueryAssertion(item, query, ['FAC001', 'School of ECE', 2026], 'School of ECE');
        return { rows: [] };
      }, async calls => {
        const res = responseRecorder();
        const req = coordinatorRequest(item, {
          user: { school: 'School of ECE' },
          body: { school: 'School of CSE', professorId: 'FAC999' },
        });
        await dispatch(routes.get(item.name), req, res);
        assert.equal(res.statusCode, 403);
        assert.equal(calls.length, 1, 'no INSERT should follow a school mismatch');
      });
    });

    test(`${item.name} coordinator cannot create a window outside the assigned year`, async () => {
      await withMockedQueries(async (query, values) => {
        assignmentQueryAssertion(item, query, ['FAC001', 'School of CSE', 2027], 'School of CSE', 2027);
        return { rows: [] };
      }, async calls => {
        const res = responseRecorder();
        await dispatch(routes.get(item.name), coordinatorRequest(item, { year: '2027' }), res);
        assert.equal(res.statusCode, 403);
        assert.equal(calls.length, 1, 'no INSERT should follow a year mismatch');
      });
    });

    test(`${item.name} coordinator is denied when no active assignment exists`, async () => {
      await withMockedQueries(async (query, values) => {
        assignmentQueryAssertion(item, query, values);
        return { rows: [] };
      }, async calls => {
        const res = responseRecorder();
        await dispatch(routes.get(item.name), coordinatorRequest(item), res);
        assert.equal(res.statusCode, 403);
        assert.equal(calls.length, 1);
      });
    });

    test(`${item.name} route rejects a caller without the correct coordinator role before querying`, async () => {
      await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
        const res = responseRecorder();
        const otherRole = item.role === 'PROJECT_COORDINATOR' ? 'INTERNSHIP_COORDINATOR' : 'PROJECT_COORDINATOR';
        await dispatch(routes.get(item.name), coordinatorRequest(item, { user: { roles: [otherRole] } }), res);
        assert.equal(res.statusCode, 403);
        assert.equal(calls.length, 0);
      });
    });

    test(`${item.name} route requires professor identity and its form permission before querying`, async t => {
      const invalidUsers = [
        ['non-professor base role', { role: 'student' }],
        ['missing professor ID', { professorId: undefined }],
        ['blank school', { school: '   ' }],
        ['missing form permission', { permissions: [] }],
      ];
      for (const [label, user] of invalidUsers) {
        await t.test(label, async () => {
          await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
            const res = responseRecorder();
            await dispatch(routes.get(item.name), coordinatorRequest(item, { user }), res);
            assert.equal(res.statusCode, 403);
            assert.equal(calls.length, 0);
          });
        });
      }
    });

    test(`${item.name} route permits an active NULL-year general assignment`, async () => {
      const run = async () => withMockedQueries(async (query, values) => {
        if (/FROM public\.professor_role_assignments/i.test(query)) {
          assignmentQueryAssertion(item, query, values);
          return { rows: [{ '?column?': 1 }] };
        }
        if (item.name === 'internship' && /INSERT INTO public\.submission/i.test(query))
          return { rows: [{ id: 42 }] };
        throw new Error(`Unexpected pool query: ${query}`);
      }, async calls => {
        const res = responseRecorder();
        await dispatch(routes.get(item.name), coordinatorRequest(item), res);
        assert.equal(res.statusCode, 201);
        assert.equal(calls.length, item.name === 'project' ? 1 : 2);
      });
      if (item.name === 'project') await withMockedProjectWindowTransaction({}, run);
      else await run();
    });

    for (const year of ['2026abc', '2026.5', '', null, 2026]) {
      test(`${item.name} route rejects malformed academic year ${String(year)} before querying`, async () => {
        await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
          const res = responseRecorder();
          await dispatch(routes.get(item.name), coordinatorRequest(item, { year }), res);
          assert.equal(res.statusCode, 400);
          assert.equal(calls.length, 0);
        });
      });
    }

    test(`${item.name} route rejects unauthenticated requests before querying`, async () => {
      await withMockedQueries(async () => { throw new Error('Assignment query must not execute.'); }, async calls => {
        const res = responseRecorder();
        await dispatch(routes.get(item.name), coordinatorRequest(item, { authenticated: false }), res);
        assert.equal(res.statusCode, 401);
        assert.equal(calls.length, 0);
      });
    });
  }

  test('generic Project Form-1 window route cannot reopen eligibility after panel generation', async () => {
    const route = app.router.stack.map(layer => layer.route)
      .find(item => item?.path === '/submission-window' && item.methods.post);
    const run = async transactionCalls => withMockedQueries(async query => {
      if (/FROM public\.professor_role_assignments/i.test(query)) return { rows: [{ '?column?': 1 }] };
      throw new Error(`Unexpected pool query: ${query}`);
    }, async calls => {
      const req = {
        cookies: { smvdu_token: tokenCookie({
          role: 'professor', professorId: 'FAC001', school: 'School of CSE',
          roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_FORMS'],
        }) },
        body: { year: '2026', type: 'Project', formType: 'FORM1', start_date: '2026-03-01', end_date: '2026-03-31' },
        query: {}, params: {},
      };
      const res = responseRecorder();
      await dispatch(route, req, res);
      assert.equal(res.statusCode, 409);
      assert.equal(calls.length, 1);
      assert.ok(transactionCalls.some(call => call.query.includes('pg_advisory_xact_lock')));
      assert.ok(transactionCalls.some(call => call.query.includes('FROM public.project_panel_batches')));
      assert.equal(transactionCalls.some(call => call.query.includes('INSERT INTO public.submission')), false);
      assert.ok(transactionCalls.some(call => call.query === 'ROLLBACK'));
    });
    await withMockedProjectWindowTransaction({ batchExists: true }, run);
  });

  test('faculty profile preserves its response and does not log cookies or decoded JWT claims', async () => {
    const tokenClaims = {
      role: 'professor', professorId: 'FAC001', name: 'Synthetic Professor',
      school: 'School of CSE', email: 'synthetic@example.test',
      jwtPayloadCanary: 'DO_NOT_LOG_JWT_PAYLOAD',
    };
    const token = tokenCookie(tokenClaims);
    const logLines = [];
    const originalLog = console.log;
    try {
      console.log = (...args) => logLines.push(args.map(String).join(' '));
      await withMockedQueries(async query => {
        assert.match(query, /FROM public\.professor_login faculty/i);
        return { rows: [{
          professor_id: 'FAC001', name_of_professor: 'Synthetic Professor',
          school: 'School of CSE', professor_mail: 'synthetic@example.test',
          designation: 'Professor', domains: 'Systems',
        }] };
      }, async calls => {
        const req = { cookies: { smvdu_token: token }, params: {}, query: {} };
        const res = responseRecorder();
        await dispatch(profileRoute, req, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, {
          professorId: 'FAC001', name: 'Synthetic Professor', school: 'School of CSE',
          email: 'synthetic@example.test', designation: 'Professor', status: 'Active', domains: 'Systems',
        });
        assert.equal(calls.length, 1);
      });
    } finally {
      console.log = originalLog;
    }
    const output = logLines.join('\n');
    assert.ok(!output.includes(token), 'raw authentication token must not be logged');
    assert.ok(!output.includes('DO_NOT_LOG_JWT_PAYLOAD'), 'decoded JWT claims must not be logged');
    assert.ok(!output.includes('smvdu_token='), 'cookie contents must not be logged');
    assert.ok(!output.includes('synthetic@example.test'), 'faculty email must not be logged');
    assert.ok(!output.includes('FAC001'), 'professor identity must not be logged');
    assert.ok(!output.includes('Systems'), 'profile attributes must not be logged');
  });

  test('faculty profile denies non-professors and incomplete professor identities before querying', async t => {
    for (const { label, claims, authenticated } of [
      { label: 'student role', claims: { role: 'student', professorId: 'FAC001' }, authenticated: true },
      { label: 'missing professor ID', claims: { role: 'professor' }, authenticated: true },
      { label: 'whitespace professor ID', claims: { role: 'professor', professorId: '   ' }, authenticated: true },
      { label: 'non-string professor ID', claims: { role: 'professor', professorId: 1 }, authenticated: true },
      { label: 'missing authentication', claims: {}, authenticated: false },
    ]) {
      await t.test(label, async () => withMockedQueries(async () => {
        throw new Error('Invalid profile identity must not query the database.');
      }, async calls => {
        const req = {
          cookies: authenticated ? { smvdu_token: tokenCookie(claims) } : {},
          params: {}, query: {},
        };
        const res = responseRecorder();
        await dispatch(profileRoute, req, res);
        assert.equal(res.statusCode, authenticated ? 403 : 401);
        assert.equal(calls.length, 0);
      }));
    }
  });

  test('faculty profile keeps useful sanitized error logging without logging credentials', async () => {
    const token = tokenCookie({
      role: 'professor', professorId: 'FAC001',
      jwtPayloadCanary: 'DO_NOT_LOG_ERROR_PAYLOAD',
    });
    const errorLines = [];
    const originalError = console.error;
    try {
      console.error = (...args) => errorLines.push(args.map(value => value instanceof Error ? value.message : String(value)).join(' '));
      await withMockedQueries(async () => { throw new Error('Synthetic profile query failure.'); }, async calls => {
        const req = { cookies: { smvdu_token: token }, params: {}, query: {} };
        const res = responseRecorder();
        await dispatch(profileRoute, req, res);
        assert.equal(res.statusCode, 500);
        assert.deepEqual(res.body, { error: 'Failed to fetch faculty profile.' });
        assert.equal(calls.length, 1);
      });
    } finally {
      console.error = originalError;
    }
    const output = errorLines.join('\n');
    assert.match(output, /GET \/api\/faculty\/profile.*Synthetic profile query failure/i);
    assert.ok(!output.includes(token), 'raw authentication token must not be logged on errors');
    assert.ok(!output.includes('DO_NOT_LOG_ERROR_PAYLOAD'), 'decoded JWT claims must not be logged on errors');
  });

  test('faculty list requires authentication and preserves its response for authenticated callers', async () => {
    let databaseCalls = 0;
    const originalQuery = pool.query;
    pool.query = async query => {
      databaseCalls++;
      assert.match(query, /FROM public\.professor_login/i);
      return { rows: [{ professor_id: 'FAC001', name_of_professor: 'Synthetic Professor', designation: 'Professor', school: 'School of CSE' }] };
    };
    try {
      const unauthenticated = responseRecorder();
      await dispatch(facultyListRoute, { cookies: {}, params: {}, query: {} }, unauthenticated);
      assert.equal(unauthenticated.statusCode, 401);
      assert.equal(databaseCalls, 0, 'unauthenticated requests must not query faculty data');

      const authenticated = responseRecorder();
      await dispatch(facultyListRoute, {
        cookies: { smvdu_token: tokenCookie({ role: 'student', entryNumber: '24BCS001' }) },
        params: {}, query: {},
      }, authenticated);
      assert.equal(authenticated.statusCode, 200);
      assert.deepEqual(authenticated.body, { data: [{
        professor_id: 'FAC001', name_of_professor: 'Synthetic Professor',
        designation: 'Professor', school: 'School of CSE',
      }] });
      assert.equal(databaseCalls, 1);
    } finally {
      pool.query = originalQuery;
    }
  });

  test('coordinator assignment info is authenticated and scoped to the professor JWT school', async t => {
    for (const { label, claims, authenticated } of [
      { label: 'student role', claims: { role: 'student', professorId: 'FAC001', school: 'School of CSE' }, authenticated: true },
      { label: 'missing professor ID', claims: { role: 'professor', school: 'School of CSE' }, authenticated: true },
      { label: 'blank school', claims: { role: 'professor', professorId: 'FAC001', school: '  ' }, authenticated: true },
      { label: 'missing authentication', claims: {}, authenticated: false },
    ]) {
      await t.test(label, async () => withMockedQueries(async () => {
        throw new Error('Invalid assignment-info identity must not query the database.');
      }, async calls => {
        const req = {
          cookies: authenticated ? { smvdu_token: tokenCookie(claims) } : {},
          params: {}, query: {},
        };
        const res = responseRecorder();
        await dispatch(assignmentInfoRoute, req, res);
        assert.equal(res.statusCode, authenticated ? 403 : 401);
        assert.equal(calls.length, 0);
      }));
    }
  });

  test('coordinator assignment info keeps its response contract and binds JWT identity and school', async () => {
    await withMockedQueries(async (query, values) => {
      assert.match(query, /FROM public\.professor_role_assignments/i);
      assert.match(query, /professor_id\s*=\s*\$1/i);
      assert.match(query, /school\s*=\s*\$2/i);
      assert.match(query, /is_active\s*=\s*TRUE/i);
      assert.deepEqual(values, ['FAC001', 'School of CSE']);
      return { rows: [{ role_code: 'PROJECT_COORDINATOR', effective_from: '2026-02-01', session_year: null }] };
    }, async calls => {
      const req = {
        cookies: { smvdu_token: tokenCookie({ role: 'professor', professorId: ' FAC001 ', school: ' School of CSE ' }) },
        params: {}, query: {},
      };
      const res = responseRecorder();
      await dispatch(assignmentInfoRoute, req, res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, {
        roleCode: 'PROJECT_COORDINATOR', sessionYear: '2026', effectiveFrom: '2026-02-01',
      });
      assert.equal(calls.length, 1);
    });
  });

  function projectScheduleRequest({
    user = {},
    year = '2026',
    eventId = 'project-milestone-1',
    eventDate = '2026-03-15',
    authenticated = true,
  } = {}) {
    const principal = {
      role: 'professor',
      professorId: 'FAC001',
      school: 'School of CSE',
      roles: ['PROJECT_COORDINATOR'],
      permissions: ['MANAGE_PROJECT_SUBMISSIONS'],
      ...user,
    };
    return {
      cookies: authenticated ? { smvdu_token: tokenCookie(principal) } : {},
      body: { year, eventId, eventLabel: 'Mid-semester presentation', eventDate },
      query: {},
      params: {},
    };
  }

  test('project schedule notification rejects unauthenticated, non-coordinator, HOD, and missing-permission callers before database access', async t => {
    const cases = [
      ['unauthenticated', { authenticated: false }, 401],
      ['student base role', { user: { role: 'student' } }, 403],
      ['HOD dual role', { user: { roles: ['PROJECT_COORDINATOR', 'HOD'] } }, 403],
      ['missing permission', { user: { permissions: [] } }, 403],
      ['missing professor identity', { user: { professorId: '' } }, 403],
      ['missing school', { user: { school: ' ' } }, 403],
    ];
    for (const [label, requestOptions, expectedStatus] of cases) {
      await t.test(label, async () => {
        const originalQuery = pool.query;
        const originalConnect = pool.connect;
        let databaseCalls = 0;
        pool.query = async () => { databaseCalls++; throw new Error('Database must not be queried.'); };
        pool.connect = async () => { databaseCalls++; throw new Error('Database must not be connected.'); };
        try {
          const res = responseRecorder();
          await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(requestOptions), res);
          assert.equal(res.statusCode, expectedStatus);
          assert.equal(databaseCalls, 0);
        } finally {
          pool.query = originalQuery;
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('project schedule notification rejects malformed years before database access', async t => {
    for (const year of ['', '2026abc', '2026.5', null, 2026]) {
      await t.test(String(year), async () => {
        const originalConnect = pool.connect;
        let connected = false;
        pool.connect = async () => { connected = true; throw new Error('Database must not be connected.'); };
        try {
          const res = responseRecorder();
          await dispatch(projectScheduleNotifyRoute, projectScheduleRequest({ year }), res);
          assert.equal(res.statusCode, 400);
          assert.equal(connected, false);
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('project schedule notification rejects impossible event dates before database access', async t => {
    for (const eventDate of ['2026-02-30', '2026-13-01', '26-03-15', 20260315]) {
      await t.test(String(eventDate), async () => {
        const originalConnect = pool.connect;
        let connected = false;
        pool.connect = async () => { connected = true; throw new Error('Database must not be connected.'); };
        try {
          const res = responseRecorder();
          await dispatch(projectScheduleNotifyRoute, projectScheduleRequest({ eventDate }), res);
          assert.equal(res.statusCode, 400);
          assert.equal(connected, false);
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('project schedule notification requires a stable event identifier before database access', async t => {
    for (const eventId of [null, '', 'has spaces', 'x'.repeat(65), 1]) {
      await t.test(String(eventId), async () => {
        const originalConnect = pool.connect;
        let connected = false;
        pool.connect = async () => { connected = true; throw new Error('Database must not be connected.'); };
        try {
          const res = responseRecorder();
          await dispatch(projectScheduleNotifyRoute, projectScheduleRequest({ eventId }), res);
          assert.equal(res.statusCode, 400);
          assert.equal(connected, false);
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('project schedule notification requires an active assignment for the JWT professor, school, and requested year', async () => {
    const originalConnect = pool.connect;
    const clientCalls = [];
    let released = false;
    pool.connect = async () => ({
      async query(query, values = []) {
        clientCalls.push({ query, values });
        if (query === 'BEGIN' || query === 'ROLLBACK') return { rows: [] };
        if (/FROM public\.professor_role_assignments/i.test(query)) {
          assert.match(query, /professor_id\s*=\s*\$1/i);
          assert.match(query, /school\s*=\s*\$2/i);
          assert.match(query, /role_code\s*=\s*'PROJECT_COORDINATOR'/i);
          assert.match(query, /is_active\s*=\s*TRUE/i);
          assert.match(query, /session_year\s+IS\s+NULL\s+OR\s+session_year::text\s*=\s*\$3/i);
          assert.match(query, /FOR SHARE/i);
          assert.deepEqual(values, ['FAC001', 'School of CSE', '2026']);
          return { rows: [] };
        }
        throw new Error(`Notification writes must not run after assignment denial: ${query}`);
      },
      release() { released = true; },
    });
    try {
      const res = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), res);
      assert.equal(res.statusCode, 403);
      assert.equal(clientCalls.at(-1)?.query, 'ROLLBACK');
      assert.equal(clientCalls.some(call => /INSERT\s+INTO\s+public\.notifications/i.test(call.query)), false);
      assert.equal(released, true);
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('project schedule notification retains its response contract after a scoped assignment check', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    let released = false;
    pool.connect = async () => ({
      async query(query, values = []) {
        calls.push({ query, values });
        if (query === 'BEGIN' || query === 'COMMIT') return { rows: [] };
        if (/^\s*SELECT 1[\s\S]*FROM public\.professor_role_assignments/i.test(query)) {
          assert.deepEqual(values, ['FAC001', 'School of CSE', '2026']);
          return { rows: [{ '?column?': 1 }] };
        }
        if (/pg_advisory_xact_lock\(hashtext\(\$1\)\)/i.test(query)) {
          assert.match(values[0], /^PROJECT_SCHEDULE:[a-f0-9]{64}$/);
          return { rows: [{}] };
        }
        if (/INSERT\s+INTO\s+public\.notifications/i.test(query) && /recipient_professor_id/i.test(query))
          {
            // D2: works without the professor unique index.
            assert.doesNotMatch(query, /ON\s+CONFLICT\s*\(recipient_professor_id/i);
            assert.match(query, /NOT\s+EXISTS\s*\([\s\S]*existing\.recipient_professor_id\s*=\s*eligible\.professor_id[\s\S]*existing\.event_key\s*=\s*\$4/i);
            assert.ok(calls.some(call => /pg_advisory_xact_lock/i.test(call.query)), 'lock is taken before the professor insert');
            assert.equal(values.length, 6);
            assert.match(values[3], /^PROJECT_SCHEDULE:[a-f0-9]{64}$/);
            assert.match(query, /professor\.school\s*=\s*\$5[\s\S]*active_role\.is_active\s*=\s*TRUE[\s\S]*active_role\.session_year\s+IS\s+NULL\s+OR\s+active_role\.session_year::text\s*=\s*\$6/i);
            assert.deepEqual(values.slice(4), ['School of CSE', '2026']);
            return { rows: [{ eligible: 2, inserted: 2 }] };
          }
        if (/INSERT\s+INTO\s+public\.notifications/i.test(query) && /recipient_student_entry_number/i.test(query))
          {
            assert.match(query, /ON\s+CONFLICT\s*\(recipient_student_entry_number,\s*event_key\)/i);
            assert.equal(values.length, 6);
            assert.match(values[3], /^PROJECT_SCHEDULE:[a-f0-9]{64}$/);
            assert.deepEqual(values.slice(4), ['School of CSE', 2026]);
            return { rows: [{ eligible: 1, inserted: 1 }] };
          }
        throw new Error(`Unexpected project schedule query: ${query}`);
      },
      release() { released = true; },
    });
    try {
      const res = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), res);
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body, {
        success: true, notifiedCount: 3, studentCount: 1, professorCount: 2,
        eligibleCount: 3, skippedCount: 0, failedCount: 0,
      });
      assert.equal(calls[0]?.query, 'BEGIN');
      assert.equal(calls.at(-1)?.query, 'COMMIT');
      assert.equal(released, true);
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('project schedule retries use conflict-safe keys and distinct milestone IDs remain distinct', async () => {
    const originalConnect = pool.connect;
    const eventKeys = [];
    pool.connect = async () => ({
      async query(query, values = []) {
        if (query === 'BEGIN' || query === 'COMMIT') return { rows: [] };
        if (/^\s*SELECT 1[\s\S]*FROM public\.professor_role_assignments/i.test(query)) return { rows: [{ '?column?': 1 }] };
        if (/pg_advisory_xact_lock/i.test(query)) return { rows: [{}] };
        if (/INSERT\s+INTO\s+public\.notifications/i.test(query)) {
          if (/recipient_professor_id/i.test(query)) assert.match(query, /WHERE\s+NOT\s+EXISTS/i);
          else assert.match(query, /ON\s+CONFLICT[\s\S]*DO\s+NOTHING/i);
          assert.equal(values.length, 6);
          eventKeys.push(values[3]);
          return { rows: [{ eligible: 0, inserted: 0 }] };
        }
        throw new Error(`Unexpected query: ${query}`);
      },
      release() {},
    });
    try {
      const first = responseRecorder();
      const second = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), first);
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), second);
      const distinct = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest({ eventId: 'project-milestone-2' }), distinct);
      const rescheduled = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest({ eventDate: '2026-03-16' }), rescheduled);
      assert.equal(eventKeys.length, 8);
      assert.equal(eventKeys[0], eventKeys[2], 'retry reuses the same event key for each recipient class');
      assert.notEqual(eventKeys[0], eventKeys[4], 'a distinct milestone ID does not collide despite matching label and date');
      assert.equal(eventKeys[0], eventKeys[6], 'editing an event date preserves the persistent event identity');
      assert.deepEqual(first.body, {
        success: true, notifiedCount: 0, studentCount: 0, professorCount: 0,
        eligibleCount: 0, skippedCount: 0, failedCount: 0,
      });
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('concurrent identical project schedule requests insert once per recipient class', async () => {
    const originalConnect = pool.connect;
    const insertedEvents = new Set();
    let assignmentCount = 0;
    let releaseAssignments;
    const bothAssignmentsReached = new Promise(resolve => { releaseAssignments = resolve; });
    pool.connect = async () => ({
      async query(query, values = []) {
        if (query === 'BEGIN' || query === 'COMMIT') return { rows: [] };
        if (/^\s*SELECT 1[\s\S]*FROM public\.professor_role_assignments/i.test(query)) {
          assignmentCount++;
          if (assignmentCount === 2) releaseAssignments();
          await bothAssignmentsReached;
          return { rows: [{ '?column?': 1 }] };
        }
        if (/pg_advisory_xact_lock/i.test(query)) return { rows: [{}] };
        if (/INSERT\s+INTO\s+public\.notifications/i.test(query)) {
          const professor = /recipient_professor_id/i.test(query);
          assert.match(query, professor ? /WHERE\s+NOT\s+EXISTS/i : /ON\s+CONFLICT[\s\S]*DO\s+NOTHING/i);
          const key = `${professor ? 'professor' : 'student'}:${values[3]}`;
          if (insertedEvents.has(key)) return { rows: [{ eligible: 1, inserted: 0 }] };
          insertedEvents.add(key);
          return { rows: [{ eligible: 1, inserted: 1 }] };
        }
        throw new Error(`Unexpected query: ${query}`);
      },
      release() {},
    });
    try {
      const results = await Promise.all([1, 2].map(async () => {
        const res = responseRecorder();
        await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), res);
        return res;
      }));
      assert.ok(results.every(res => res.statusCode === 200));
      assert.equal(results.reduce((sum, res) => sum + res.body.notifiedCount, 0), 2,
        'mocked guarded inserts permit only one insert per recipient class');
      assert.equal(results.reduce((sum, res) => sum + res.body.skippedCount, 0), 2,
        'the second request reports both recipients as skipped');
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('project schedule notification discards clients when transaction state is uncertain', async t => {
    const originalConnect = pool.connect;
    async function runScenario({ failBegin = false, failAssignment = false, failRollback = false, failCommit = false } = {}) {
      const statements = [];
      const releases = [];
      pool.connect = async () => ({
        async query(query) {
          statements.push(query);
          if (query === 'BEGIN') {
            if (failBegin) throw new Error('synthetic BEGIN acknowledgement failure');
            return { rows: [] };
          }
          if (query === 'ROLLBACK') {
            if (failRollback) throw new Error('synthetic ROLLBACK failure');
            return { rows: [] };
          }
          if (/INSERT\s+INTO\s+public\.notifications/i.test(query)) return { rows: [{ eligible: 0, inserted: 0 }] };
          if (/FROM public\.professor_role_assignments/i.test(query)) {
            if (failAssignment) throw Object.assign(new Error('synthetic assignment query failure'), { code: 'XX000' });
            return { rows: [{ '?column?': 1 }] };
          }
          if (/pg_advisory_xact_lock/i.test(query)) return { rows: [{}] };
          if (query === 'COMMIT') {
            if (failCommit) throw new Error('synthetic COMMIT acknowledgement failure');
            return { rows: [] };
          }
          throw new Error(`Unexpected notification transaction query: ${query}`);
        },
        release(error) { releases.push(error); },
      });
      const response = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), response);
      return { statements, releases, response };
    }

    try {
      await t.test('BEGIN failure does not issue ROLLBACK and discards the client', async () => {
        const { statements, releases, response } = await runScenario({ failBegin: true });
        assert.equal(response.statusCode, 500);
        assert.equal(statements.includes('ROLLBACK'), false);
        assert.equal(releases.length, 1);
        assert.ok(releases[0] instanceof Error);
      });
      await t.test('failed rollback after a query error discards the client', async () => {
        const { statements, releases, response } = await runScenario({ failAssignment: true, failRollback: true });
        assert.equal(response.statusCode, 500);
        assert.equal(statements.filter(query => query === 'ROLLBACK').length, 1);
        assert.equal(statements.includes('COMMIT'), false);
        assert.equal(releases.length, 1);
        assert.ok(releases[0] instanceof Error);
      });
      await t.test('ambiguous COMMIT is not followed by ROLLBACK and discards the client', async () => {
        const { statements, releases, response } = await runScenario({ failCommit: true });
        assert.equal(response.statusCode, 500);
        assert.equal(statements.includes('COMMIT'), true);
        assert.equal(statements.includes('ROLLBACK'), false);
        assert.equal(releases.length, 1);
        assert.ok(releases[0] instanceof Error);
      });
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('project schedule notification does not suppress unrelated notification database errors', async () => {
    const originalConnect = pool.connect;
    const originalError = console.error;
    const statements = [];
    let released = false;
    pool.connect = async () => ({
      async query(query) {
        statements.push(query);
        if (query === 'BEGIN' || query === 'ROLLBACK') return { rows: [] };
        if (/INSERT\s+INTO\s+public\.notifications/i.test(query)) {
          const error = new Error('synthetic unrelated database failure');
          error.code = 'XX000';
          throw error;
        }
        if (/FROM public\.professor_role_assignments/i.test(query)) return { rows: [{ '?column?': 1 }] };
        if (/pg_advisory_xact_lock/i.test(query)) return { rows: [{}] };
        throw new Error(`Unexpected query: ${query}`);
      },
      release() { released = true; },
    });
    console.error = () => {};
    try {
      const res = responseRecorder();
      await dispatch(projectScheduleNotifyRoute, projectScheduleRequest(), res);
      assert.equal(res.statusCode, 500);
      assert.equal(res.body.code, 'NOTIFICATION_DELIVERY_FAILED');
      assert.equal(res.body.notifiedCount, 0);
      assert.equal(res.body.eligibleCount, null, 'the failure happened before any audience was counted');
      assert.equal(res.body.failedCount, 0);
      assert.match(res.body.error, /nothing was delivered[\s\S]*dates you entered are kept/i);
      assert.equal(statements.filter(query => query === 'ROLLBACK').length, 1);
      assert.equal(statements.some(query => query === 'COMMIT'), false);
      assert.equal(released, true);
    } finally {
      pool.connect = originalConnect;
      console.error = originalError;
    }
  });

  test('professor idempotency migration requires the executable event-key prerequisite and preserves scoped unique indexes', () => {
    const migration = fs.readFileSync(new URL('./migrations/20261128_001_project_schedule_notification_idempotency.sql', import.meta.url), 'utf8');
    const studentPrerequisite = fs.readFileSync(new URL('./migrations/add_coordinator_student_notifications.sql', import.meta.url), 'utf8');
    assert.match(migration, /information_schema\.columns[\s\S]*column_name\s*=\s*'event_key'/i);
    assert.match(migration, /uq_notifications_student_event[\s\S]*indisunique\s+AND\s+i\.indisvalid[\s\S]*indnkeyatts\s*=\s*2\s+AND\s+i\.indnatts\s*=\s*2[\s\S]*pg_get_indexdef\(i\.indexrelid,\s*1,\s*true\)[\s\S]*recipient_student_entry_number[\s\S]*pg_get_indexdef\(i\.indexrelid,\s*2,\s*true\)[\s\S]*event_key/i);
    assert.match(studentPrerequisite, /ADD COLUMN IF NOT EXISTS event_key VARCHAR\(100\)/i);
    assert.match(studentPrerequisite, /CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_student_event/i);
    assert.match(migration, /event_key_length\s*<\s*80/i);
    assert.match(migration, /recipient_professor_id,\s*event_key/i);
    assert.match(migration, /regexp_replace\(pg_get_expr\(i\.indpred,\s*i\.indrelid\)[\s\S]*recipient_professor_idISNOTNULLANDevent_keyISNOTNULL/i);
    assert.match(migration, /INTO\s+professor_index_relation_oid,\s*professor_index_oid,\s*professor_index_is_exact/i);
    assert.match(migration, /professor_index_relation_oid\s+IS\s+NOT\s+NULL[\s\S]*professor_index_oid\s+IS\s+NULL/i);
    assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_professor_event/i);
    assert.match(migration, /BEGIN;[\s\S]*COMMIT;/i);
    assert.match(migration, /duplicate professor event keys exist/i);
  });
}
