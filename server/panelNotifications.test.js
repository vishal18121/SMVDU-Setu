import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const secret = 'panel-notification-isolation-test-secret';
const originalCwd = process.cwd();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-panel-notification-test-'));
const environmentKeys = [
  'JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'NODE_ENV',
  'SMVDU_PRIVATE_STORAGE_DIR', 'RUN_F13_POSTGRES_INTEGRATION',
  'F13_TEST_DB_HOST', 'F13_TEST_DB_PORT', 'F13_TEST_DB_NAME', 'F13_TEST_DB_USER', 'F13_TEST_DB_PASSWORD',
];
const originalEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
process.chdir(testRoot);
process.env.JWT_SECRET = secret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'panel_notification_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');
for (const key of environmentKeys.filter(key => key.startsWith('F13_TEST_DB_') || key === 'RUN_F13_POSTGRES_INTEGRATION'))
  delete process.env[key];

const originalConnect = pg.Pool.prototype.connect;
const originalLog = console.log;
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
  pg.Pool.prototype.connect = originalConnect;
  console.log = originalLog;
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

function tokenCookie(overrides = {}) {
  return jwt.sign({ role: 'professor', professorId: 'HOD001', school: 'School A', roles: ['HOD'], ...overrides }, secret, { expiresIn: '5m' });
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

function responseRecorder() {
  return {
    statusCode: 200, body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

if (importError) {
  test('isolated application import succeeds for HOD notification tests', () => { throw importError; });
} else {
  await certificateStorageCapacity.initialize();
  const route = (method, routePath) => app.router.stack.map(layer => layer.route)
    .find(item => item?.path === routePath && item.methods[method]);

  test('HOD can receive and mark notifications read through existing routes', async () => {
    const queryCalls = [];
    pool.query = async (sql, values = []) => {
      queryCalls.push({ sql, values });
      if (sql.includes('SELECT n.notification_id AS id')) return { rows: [{ id: 10, title: 'Panel update' }] };
      if (sql.includes('UPDATE public.notifications')) return { rowCount: 1, rows: [] };
      throw new Error('Unexpected mocked HOD notification query.');
    };
    const cookie = tokenCookie();
    const getResponse = responseRecorder();
    await dispatch(route('get', '/hod/notifications'), { cookies: { smvdu_token: cookie } }, getResponse);
    assert.deepEqual(getResponse.body, { data: [{ id: 10, title: 'Panel update' }] });
    const readResponse = responseRecorder();
    await dispatch(route('patch', '/hod/notifications/read-all'), { cookies: { smvdu_token: cookie } }, readResponse);
    assert.deepEqual(readResponse.body, { success: true });
    assert.deepEqual(queryCalls.map(call => call.values), [['HOD001'], ['HOD001']]);
  });

  test('professor notification routes reject non-professors and incomplete professor identities before querying', async t => {
    const originalQuery = pool.query;
    let queryCount = 0;
    pool.query = async () => {
      queryCount += 1;
      throw new Error('Invalid notification identity must not reach the database.');
    };
    try {
      for (const { method, routePath } of [
        { method: 'get', routePath: '/professor/notifications' },
        { method: 'patch', routePath: '/professor/notifications/:id/read' },
        { method: 'patch', routePath: '/professor/notifications/read-all' },
      ]) {
        for (const { label, claims, status } of [
          { label: 'student role', claims: { role: 'student', professorId: 'FAC001' }, status: 403 },
          { label: 'missing professor ID', claims: { professorId: undefined }, status: 403 },
          { label: 'whitespace professor ID', claims: { professorId: '   ' }, status: 403 },
          { label: 'non-string professor ID', claims: { professorId: 17 }, status: 403 },
          { label: 'unauthenticated caller', claims: null, status: 401 },
        ]) {
          await t.test(`${method.toUpperCase()} ${routePath}: ${label}`, async () => {
            const response = responseRecorder();
            const req = { params: { id: '7' }, query: {}, body: {} };
            if (claims) req.cookies = { smvdu_token: tokenCookie(claims) };
            await dispatch(route(method, routePath), req, response);
            assert.equal(response.statusCode, status);
            assert.equal(queryCount, 0);
          });
        }
      }
    } finally {
      pool.query = originalQuery;
    }
  });

  test('professor notification routes retain their response contracts and use the verified professor ID', async t => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT n.notification_id AS id')) return { rows: [{ id: 3, title: 'Synthetic notice' }] };
      return { rowCount: 1, rows: [] };
    };
    try {
      const professorCookie = tokenCookie({ role: 'professor', professorId: '  FAC001  ', roles: [] });
      for (const { method, routePath, expected } of [
        { method: 'get', routePath: '/professor/notifications', expected: { data: [{ id: 3, title: 'Synthetic notice' }] } },
        { method: 'patch', routePath: '/professor/notifications/:id/read', expected: { success: true } },
        { method: 'patch', routePath: '/professor/notifications/read-all', expected: { success: true } },
      ]) {
        await t.test(`${method.toUpperCase()} ${routePath}`, async () => {
          const response = responseRecorder();
          await dispatch(route(method, routePath), {
            cookies: { smvdu_token: professorCookie }, params: { id: '7' }, query: {}, body: {},
          }, response);
          assert.equal(response.statusCode, 200);
          assert.deepEqual(response.body, expected);
        });
      }
      assert.deepEqual(calls.map(call => call.values), [['FAC001'], ['7', 'FAC001'], ['FAC001']]);
    } finally {
      pool.query = originalQuery;
    }
  });

  test('HOD can publish announcements through the existing authorized route', async () => {
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'COMMIT') return { rows: [] };
        if (sql.includes('SELECT pra.role_code, pra.school'))
          return { rows: [{ role_code: 'HOD', school: 'School A' }] };
        if (sql.includes('INSERT INTO public.notifications') && sql.includes('professor_login'))
          return { rowCount: 3, rows: [] };
        if (sql.includes('INSERT INTO public.notifications') && sql.includes('student_login'))
          return { rowCount: 5, rows: [] };
        throw new Error('Unexpected mocked announcement query.');
      },
      release() {},
    };
    pool.connect = async () => client;
    const response = responseRecorder();
    await dispatch(route('post', '/announcements'), {
      cookies: { smvdu_token: tokenCookie() },
      body: { title: 'Notice', message: 'Synthetic announcement' },
    }, response);
    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.body, { success: true, recipients: 3, studentRecipients: 5 });
    const authorization = calls.find(call => call.sql.includes('SELECT pra.role_code, pra.school'));
    assert.ok(authorization.sql.includes('pra.school = $3'));
    assert.deepEqual(authorization.values, ['HOD001', ['HOD', 'INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR'], 'School A']);
    assert.deepEqual(calls.filter(call => call.sql.includes('INSERT INTO public.notifications')).map(call => call.values.at(-1)), ['School A', 'School A']);
    assert.ok(calls.some(call => call.sql === 'COMMIT'));
  });

  test('announcement publishing rejects invalid professor identity before opening a transaction', async t => {
    for (const { label, claims } of [
      { label: 'student role', claims: { role: 'student' } },
      { label: 'missing professor ID', claims: { professorId: '' } },
      { label: 'missing school', claims: { school: '  ' } },
    ]) {
      await t.test(label, async () => {
        const originalConnect = pool.connect;
        let connected = false;
        pool.connect = async () => { connected = true; throw new Error('Invalid identity must not connect.'); };
        try {
          const response = responseRecorder();
          await dispatch(route('post', '/announcements'), {
            cookies: { smvdu_token: tokenCookie(claims) }, body: { title: 'Notice', message: 'Synthetic announcement' },
          }, response);
          assert.equal(response.statusCode, 403);
          assert.equal(connected, false);
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('announcement publishing denies an active role assignment from another school without notifying either school', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('SELECT pra.role_code, pra.school')) return { rows: [] };
        throw new Error('No notification insert is allowed for a mismatched assignment.');
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/announcements'), {
        cookies: { smvdu_token: tokenCookie({ school: 'School B' }) },
        body: { title: 'Notice', message: 'Synthetic announcement', school: 'School A' },
      }, response);
      assert.equal(response.statusCode, 403);
      assert.ok(calls.some(call => call.sql.includes('pra.school = $3') && call.values[2] === 'School B'));
      assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.notifications')), false);
      assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('ordinary professors without an eligible assignment are denied', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('SELECT pra.role_code, pra.school')) return { rows: [] };
        throw new Error('No notification insert is allowed for an ordinary professor.');
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/announcements'), {
        cookies: { smvdu_token: tokenCookie() }, body: { title: 'Notice', message: 'Synthetic announcement' },
      }, response);
      assert.equal(response.statusCode, 403);
      assert.equal(calls.some(sql => sql.includes('INSERT INTO public.notifications')), false);
      assert.ok(calls.includes('ROLLBACK'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('announcement publishing preserves the existing error response on a database failure', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql) {
        calls.push(sql);
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        throw new Error('Synthetic database failure.');
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/announcements'), {
        cookies: { smvdu_token: tokenCookie() }, body: { title: 'Notice', message: 'Synthetic announcement' },
      }, response);
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.body, { error: 'Failed to publish announcement.' });
      assert.ok(calls.includes('ROLLBACK'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('announcement database connection failure preserves the stable error response', async () => {
    const originalConnect = pool.connect;
    pool.connect = async () => { throw new Error('Synthetic connection failure.'); };
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/announcements'), {
        cookies: { smvdu_token: tokenCookie() }, body: { title: 'Notice', message: 'Synthetic announcement' },
      }, response);
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.body, { error: 'Failed to publish announcement.' });
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('announcement rollback failure discards the client connection', async () => {
    const originalConnect = pool.connect;
    let releasedWithError;
    const client = {
      async query(sql) {
        if (sql === 'BEGIN') return { rows: [] };
        if (sql === 'ROLLBACK') throw new Error('Synthetic rollback failure.');
        throw new Error('Synthetic query failure.');
      },
      release(error) { releasedWithError = error; },
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/announcements'), {
        cookies: { smvdu_token: tokenCookie() }, body: { title: 'Notice', message: 'Synthetic announcement' },
      }, response);
      assert.equal(response.statusCode, 500);
      assert.deepEqual(response.body, { error: 'Failed to publish announcement.' });
      assert.match(releasedWithError?.message ?? '', /transaction outcome is uncertain/i);
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('HOD coordinator reads require a matching active HOD school assignment', async t => {
    for (const routePath of ['/hod/professors', '/hod/coordinators']) {
      await t.test(routePath, async () => {
        const originalQuery = pool.query;
        const calls = [];
        pool.query = async (sql, values = []) => {
          calls.push({ sql, values });
          if (sql.trim().startsWith('SELECT 1') && sql.includes('FROM public.professor_role_assignments'))
            return { rows: [] };
          throw new Error('HOD data query must not run without a matching assignment.');
        };
        try {
          const response = responseRecorder();
          await dispatch(route('get', routePath), {
            cookies: { smvdu_token: tokenCookie({ school: 'School B' }) },
            query: {}, body: {},
          }, response);
          assert.equal(response.statusCode, 403);
          assert.equal(calls.length, 1);
          assert.deepEqual(calls[0].values, ['HOD001', 'School B']);
        } finally {
          pool.query = originalQuery;
        }
      });
    }
  });

  test('HOD coordinator read routes preserve their response shapes for a matching school assignment', async t => {
    for (const { routePath, expected } of [
      { routePath: '/hod/professors', expected: { data: [{ professor_id: 'FAC002' }] } },
      { routePath: '/hod/coordinators', expected: { data: [{ professor_id: 'FAC003', role_code: 'PROJECT_COORDINATOR' }] } },
    ]) {
      await t.test(routePath, async () => {
        const originalQuery = pool.query;
        const calls = [];
        pool.query = async (sql, values = []) => {
          calls.push({ sql, values });
          if (sql.trim().startsWith('SELECT 1') && sql.includes('FROM public.professor_role_assignments'))
            return { rows: [{ '?column?': 1 }] };
          return { rows: expected.data };
        };
        try {
          const response = responseRecorder();
          await dispatch(route('get', routePath), {
            cookies: { smvdu_token: tokenCookie() }, query: {}, body: {},
          }, response);
          assert.equal(response.statusCode, 200);
          assert.deepEqual(response.body, expected);
          assert.deepEqual(calls[0].values, ['HOD001', 'School A']);
        } finally {
          pool.query = originalQuery;
        }
      });
    }
  });

  test('HOD professor picker rejects malformed supplied years before listing faculty', async t => {
    for (const { label, year } of [
      { label: 'partial year', year: '2026abc' },
      { label: 'decimal year', year: '2026.5' },
      { label: 'empty year', year: '' },
      { label: 'repeated year parameter', year: ['2026', '2027'] },
    ]) {
      await t.test(label, async () => {
        const originalQuery = pool.query;
        const calls = [];
        pool.query = async (sql, values = []) => {
          calls.push({ sql, values });
          if (sql.trim().startsWith('SELECT 1') && sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
          throw new Error('Malformed year must not reach the faculty listing query.');
        };
        try {
          const response = responseRecorder();
          await dispatch(route('get', '/hod/professors'), {
            cookies: { smvdu_token: tokenCookie() },
            query: { exclude: 'INTERNSHIP_COORDINATOR', sessionYear: year },
            params: {}, body: {},
          }, response);
          assert.equal(response.statusCode, 400);
          assert.deepEqual(response.body, { error: 'sessionYear must be a four-digit year.' });
          assert.equal(calls.filter(call => call.sql.includes('FROM public.professor_login pl')).length, 0);
        } finally {
          pool.query = originalQuery;
        }
      });
    }
  });

  test('HOD audit-log access requires a current assignment in the authenticated school', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.trim().startsWith('SELECT 1') && sql.includes("role_code = 'HOD'")) return { rows: [] };
      throw new Error('Audit logs must not be queried without a matching HOD assignment.');
    };
    try {
      const response = responseRecorder();
      await dispatch(route('get', '/hod/audit-logs'), {
        cookies: { smvdu_token: tokenCookie() }, query: {}, params: {},
      }, response);
      assert.equal(response.statusCode, 403);
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].values, ['HOD001', 'School A']);
    } finally {
      pool.query = originalQuery;
    }
  });

  test('HOD audit-log response is unchanged for a matching active school assignment', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.trim().startsWith('SELECT 1') && sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
      if (sql.includes('FROM public.audit_logs al')) return { rows: [{ action: 'COORDINATOR_ASSIGNED' }] };
      throw new Error('Unexpected mocked HOD audit-log query.');
    };
    try {
      const response = responseRecorder();
      await dispatch(route('get', '/hod/audit-logs'), {
        cookies: { smvdu_token: tokenCookie() }, query: {}, params: {},
      }, response);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.body, { data: [{ action: 'COORDINATOR_ASSIGNED' }] });
      assert.match(calls[0].sql, /professor_id\s*=\s*\$1/);
      assert.deepEqual(calls.map(call => call.values), [['HOD001', 'School A'], ['HOD001']]);
    } finally {
      pool.query = originalQuery;
    }
  });

  test('HOD coordinator assignment writes are denied when the active assignment belongs to another school', async t => {
    for (const { routePath, permission } of [
      { routePath: '/hod/coordinators/internship', permission: 'ASSIGN_INTERNSHIP_COORDINATOR' },
      { routePath: '/hod/coordinators/project', permission: 'ASSIGN_PROJECT_COORDINATOR' },
    ]) {
      await t.test(routePath, async () => {
        const originalConnect = pool.connect;
        const calls = [];
        const client = {
          async query(sql, values = []) {
            calls.push({ sql, values });
            if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
            if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes("role_code = 'HOD'")) return { rows: [] };
            throw new Error('HOD scope denial must prevent writes.');
          },
          release() {},
        };
        pool.connect = async () => client;
        try {
          const response = responseRecorder();
          await dispatch(route('post', routePath), {
            cookies: { smvdu_token: tokenCookie({ permissions: [permission] }) },
            body: { professorId: 'FAC002', sessionYear: '2026' }, query: {},
          }, response);
          assert.equal(response.statusCode, 403);
          assert.ok(calls.some(call => call.sql.includes("role_code = 'HOD'") && call.sql.includes('school = $2')));
          assert.deepEqual(calls.find(call => call.sql.includes("role_code = 'HOD'")).values, ['HOD001', 'School A']);
          assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.professor_role_assignments')), false);
          assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('HOD assignment writes require the HOD JWT role and permission, and recheck active assignment after the shared lock', async t => {
    for (const { routePath, permission } of [
      { routePath: '/hod/coordinators/internship', permission: 'ASSIGN_INTERNSHIP_COORDINATOR' },
      { routePath: '/hod/coordinators/project', permission: 'ASSIGN_PROJECT_COORDINATOR' },
    ]) {
      await t.test(`${routePath}: body claims cannot grant role or permission`, async () => {
        const originalConnect = pool.connect;
        let connects = 0;
        pool.connect = async () => { connects += 1; throw new Error('Authorization must run before database access.'); };
        try {
          const response = responseRecorder();
          await dispatch(route('post', routePath), {
            cookies: { smvdu_token: tokenCookie({ roles: ['PROJECT_COORDINATOR'], permissions: [permission] }) },
            body: { roles: ['HOD'], permissions: [permission], professorId: 'FAC002', sessionYear: '2026' }, query: {},
          }, response);
          assert.equal(response.statusCode, 403);
          assert.equal(connects, 0);

          const missingPermission = responseRecorder();
          await dispatch(route('post', routePath), {
            cookies: { smvdu_token: tokenCookie({ roles: ['HOD'], permissions: [] }) },
            body: { permissions: [permission], professorId: 'FAC002', sessionYear: '2026' }, query: {},
          }, missingPermission);
          assert.equal(missingPermission.statusCode, 403);
          assert.equal(connects, 0);
        } finally {
          pool.connect = originalConnect;
        }
      });

      await t.test(`${routePath}: revoked HOD assignment is denied after lock acquisition`, async () => {
        const originalConnect = pool.connect;
        const calls = [];
        const client = {
          async query(sql, values = []) {
            calls.push({ sql, values });
            if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql.includes("role_code = 'HOD'")) return { rows: [] };
            throw new Error('Revoked HOD must not proceed to assignment data.');
          },
          release() {},
        };
        pool.connect = async () => client;
        try {
          const response = responseRecorder();
          await dispatch(route('post', routePath), {
            cookies: { smvdu_token: tokenCookie({ permissions: [permission] }) },
            body: { professorId: 'FAC002', sessionYear: '2026' }, query: {},
          }, response);
          assert.equal(response.statusCode, 403);
          const lockIndex = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
          const assignmentCheckIndex = calls.findIndex(call => call.sql.includes("role_code = 'HOD'"));
          assert.ok(lockIndex >= 0 && assignmentCheckIndex > lockIndex);
          assert.deepEqual(calls[lockIndex].values, ['coordinator-assignment:School A', 'assignment']);
          assert.equal(calls.some(call => call.sql.includes('INSERT INTO public.professor_role_assignments')), false);
          assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('HOD can assign a coordinator within the authenticated school and retains the existing response', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
        if (sql.includes('SELECT school, name_of_professor'))
          return { rows: [{ school: 'School A', name_of_professor: 'Synthetic Professor' }] };
        if (sql.includes('SELECT professor_id, role_code, school, session_year')) return { rows: [] };
        if (sql.includes('INSERT INTO public.professor_role_assignments')) return { rows: [{ assignment_id: 91 }] };
        if (sql.includes('INSERT INTO public.notifications') && sql.includes('recipient_student_entry_number'))
          return { rowCount: 5, rows: [] };
        if (sql.includes('INSERT INTO public.notifications')) return { rowCount: 1, rows: [] };
        if (sql.includes('INSERT INTO public.audit_logs')) return { rowCount: 1, rows: [] };
        throw new Error(`Unexpected coordinator assignment SQL: ${sql}`);
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/hod/coordinators/project'), {
        cookies: { smvdu_token: tokenCookie({ permissions: ['ASSIGN_PROJECT_COORDINATOR'] }) },
        body: { professorId: 'FAC002', sessionYear: '2026', school: 'School B' }, query: {},
      }, response);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.body, { success: true, studentNotificationCount: 5 });
      const hodCheck = calls.find(call => call.sql.includes("role_code = 'HOD'"));
      assert.deepEqual(hodCheck.values, ['HOD001', 'School A']);
      const lockIndex = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
      const hodCheckIndex = calls.findIndex(call => call.sql.includes("role_code = 'HOD'"));
      assert.ok(lockIndex > calls.findIndex(call => call.sql === 'BEGIN'));
      assert.ok(hodCheckIndex > lockIndex);
      assert.deepEqual(calls[lockIndex].values, ['coordinator-assignment:School A', 'assignment']);
      const assignmentInsert = calls.find(call => call.sql.includes('INSERT INTO public.professor_role_assignments'));
      assert.deepEqual(assignmentInsert.values, ['FAC002', 'School A', 'HOD001', '2026']);
      assert.ok(calls.some(call => call.sql === 'COMMIT'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('HOD coordinator removal is denied when the active assignment belongs to another school', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes("role_code = 'HOD'")) return { rows: [] };
        throw new Error('HOD scope denial must prevent removal.');
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('delete', '/hod/coordinators/:roleType'), {
        cookies: { smvdu_token: tokenCookie() }, params: { roleType: 'project' },
        body: { sessionYear: '2026' }, query: {},
      }, response);
      assert.equal(response.statusCode, 403);
      assert.equal(calls.some(call => call.sql.includes('UPDATE public.professor_role_assignments')), false);
      assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('HOD can remove a coordinator only within the authenticated school and preserves the response contract', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'COMMIT' || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
        if (sql.includes('SELECT assignment_id, professor_id'))
          return { rows: [{ assignment_id: 91, professor_id: 'FAC002' }] };
        if (sql.includes('INSERT INTO public.notifications') && sql.includes('recipient_student_entry_number'))
          return { rowCount: 4, rows: [] };
        if (sql.includes('INSERT INTO public.notifications')) return { rowCount: 1, rows: [] };
        if (sql.includes('UPDATE public.professor_role_assignments')) return { rowCount: 1, rows: [] };
        if (sql.includes('INSERT INTO public.audit_logs')) return { rowCount: 1, rows: [] };
        throw new Error(`Unexpected coordinator removal SQL: ${sql}`);
      },
      release() {},
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('delete', '/hod/coordinators/:roleType'), {
        cookies: { smvdu_token: tokenCookie() }, params: { roleType: 'project' },
        body: { sessionYear: '2026' }, query: {},
      }, response);
      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.body, {
        success: true, removedProfessorId: 'FAC002', studentNotificationCount: 4,
      });
      const hodCheck = calls.find(call => call.sql.includes("role_code = 'HOD'"));
      assert.deepEqual(hodCheck.values, ['HOD001', 'School A']);
      const lockIndex = calls.findIndex(call => call.sql.includes('pg_advisory_xact_lock'));
      const hodCheckIndex = calls.findIndex(call => call.sql.includes("role_code = 'HOD'"));
      assert.ok(lockIndex > calls.findIndex(call => call.sql === 'BEGIN'));
      assert.ok(hodCheckIndex > lockIndex);
      assert.deepEqual(calls[lockIndex].values, ['coordinator-assignment:School A', 'assignment']);
      const lookup = calls.find(call => call.sql.includes('SELECT assignment_id, professor_id'));
      assert.deepEqual(lookup.values, ['School A', 'PROJECT_COORDINATOR', '2026']);
      assert.ok(calls.some(call => call.sql === 'COMMIT'));
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('HOD coordinator assignment and removal discard clients after ambiguous COMMIT failures', async t => {
    const originalConnect = pool.connect;
    for (const operation of [
      { method: 'post', routePath: '/hod/coordinators/internship', permissions: ['ASSIGN_INTERNSHIP_COORDINATOR'] },
      { method: 'post', routePath: '/hod/coordinators/project', permissions: ['ASSIGN_PROJECT_COORDINATOR'] },
      { method: 'delete', routePath: '/hod/coordinators/:roleType', permissions: [], params: { roleType: 'project' } },
    ]) {
      await t.test(`${operation.method.toUpperCase()} ${operation.routePath}`, async () => {
        const calls = [];
        let releasedWithError;
        const client = {
          async query(sql, values = []) {
            calls.push({ sql, values });
            if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
            if (sql === 'COMMIT') throw new Error('Synthetic COMMIT acknowledgement failure.');
            if (sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
            if (sql.includes('SELECT school, name_of_professor'))
              return { rows: [{ school: 'School A', name_of_professor: 'Synthetic Professor' }] };
            if (sql.includes('SELECT professor_id, role_code, school, session_year')) return { rows: [] };
            if (sql.includes('SELECT assignment_id, professor_id'))
              return { rows: [{ assignment_id: 91, professor_id: 'FAC002' }] };
            if (sql.includes('INSERT INTO public.professor_role_assignments')) return { rows: [{ assignment_id: 91 }] };
            if (sql.includes('UPDATE public.professor_role_assignments')) return { rowCount: 1, rows: [] };
            if (sql.includes('INSERT INTO public.notifications')) return { rowCount: 3, rows: [] };
            if (sql.includes('INSERT INTO public.audit_logs')) return { rowCount: 1, rows: [] };
            throw new Error(`Unexpected coordinator transaction query: ${sql}`);
          },
          release(error) { releasedWithError = error; },
        };
        pool.connect = async () => client;
        try {
          const response = responseRecorder();
          await dispatch(route(operation.method, operation.routePath), {
            cookies: { smvdu_token: tokenCookie({ permissions: operation.permissions }) },
            params: operation.params ?? {},
            body: operation.method === 'delete'
              ? { sessionYear: '2026' }
              : { professorId: 'FAC002', sessionYear: '2026' },
            query: {},
          }, response);
          assert.equal(response.statusCode, 400);
          assert.ok(calls.some(call => call.sql === 'COMMIT'));
          assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
          assert.match(releasedWithError?.message ?? '', /transaction outcome is uncertain/i);
        } finally {
          pool.connect = originalConnect;
        }
      });
    }
  });

  test('HOD coordinator route discards its client when rollback fails', async () => {
    const originalConnect = pool.connect;
    const calls = [];
    let releasedWithError;
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes("role_code = 'HOD'")) return { rows: [{ '?column?': 1 }] };
        if (sql.includes('SELECT school, name_of_professor')) throw new Error('Synthetic database query failure.');
        if (sql === 'ROLLBACK') throw new Error('Synthetic rollback failure.');
        throw new Error(`Unexpected coordinator rollback query: ${sql}`);
      },
      release(error) { releasedWithError = error; },
    };
    pool.connect = async () => client;
    try {
      const response = responseRecorder();
      await dispatch(route('post', '/hod/coordinators/project'), {
        cookies: { smvdu_token: tokenCookie({ permissions: ['ASSIGN_PROJECT_COORDINATOR'] }) },
        params: {}, body: { professorId: 'FAC002', sessionYear: '2026' }, query: {},
      }, response);
      assert.equal(response.statusCode, 400);
      assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
      assert.match(releasedWithError?.message ?? '', /transaction outcome is uncertain/i);
    } finally {
      pool.connect = originalConnect;
    }
  });

  test('student notification routes reject incomplete or non-student identity before database queries', async t => {
    const originalQuery = pool.query;
    let queryCount = 0;
    pool.query = async () => { queryCount += 1; throw new Error('Invalid student identity must not query.'); };
    try {
      for (const operation of [
        { method: 'get', routePath: '/student/notifications', params: {} },
        { method: 'patch', routePath: '/student/notifications/:id/read', params: { id: '21' } },
      ]) {
        for (const { label, claims, authenticated } of [
          { label: 'professor role', claims: { role: 'professor', entryNumber: '24BCS001' }, authenticated: true },
          { label: 'missing entry number', claims: { role: 'student' }, authenticated: true },
          { label: 'blank entry number', claims: { role: 'student', entryNumber: '   ' }, authenticated: true },
          { label: 'non-string entry number', claims: { role: 'student', entryNumber: 24001 }, authenticated: true },
          { label: 'missing authentication', claims: {}, authenticated: false },
        ]) {
          await t.test(`${operation.method.toUpperCase()} ${operation.routePath}: ${label}`, async () => {
            const response = responseRecorder();
            await dispatch(route(operation.method, operation.routePath), {
              cookies: authenticated ? { smvdu_token: tokenCookie(claims) } : {},
              params: operation.params, query: {},
            }, response);
            assert.equal(response.statusCode, authenticated ? 403 : 401);
            assert.equal(queryCount, 0);
          });
        }
      }
    } finally {
      pool.query = originalQuery;
    }
  });

  test('student notifications retain the response contract and bind the trimmed JWT entry number', async () => {
    const originalQuery = pool.query;
    const calls = [];
    pool.query = async (sql, values = []) => {
      calls.push({ sql, values });
      if (sql.includes('SELECT notification.notification_id AS id'))
        return { rows: [{ id: 21, title: 'Synthetic notice' }] };
      if (sql.includes('UPDATE public.notifications')) return { rowCount: 1, rows: [] };
      throw new Error('Unexpected student notification query.');
    };
    try {
      const cookie = tokenCookie({ role: 'student', entryNumber: ' 24BCS001 ' });
      const getResponse = responseRecorder();
      await dispatch(route('get', '/student/notifications'), { cookies: { smvdu_token: cookie }, params: {}, query: {} }, getResponse);
      assert.equal(getResponse.statusCode, 200);
      assert.deepEqual(getResponse.body, { data: [{ id: 21, title: 'Synthetic notice' }] });
      assert.deepEqual(calls[0].values, ['24BCS001']);
      assert.match(calls[0].sql, /recipient_student_entry_number\s*=\s*\$1/);

      const readResponse = responseRecorder();
      await dispatch(route('patch', '/student/notifications/:id/read'), {
        cookies: { smvdu_token: cookie }, params: { id: '21' }, query: {},
      }, readResponse);
      assert.equal(readResponse.statusCode, 200);
      assert.deepEqual(readResponse.body, { success: true });
      assert.deepEqual(calls[1].values, ['21', '24BCS001']);
      assert.match(calls[1].sql, /notification_id\s*=\s*\$1[\s\S]*recipient_student_entry_number\s*=\s*\$2/);
    } finally {
      pool.query = originalQuery;
    }
  });
}
