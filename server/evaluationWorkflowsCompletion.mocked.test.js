// MOCKED: stubs pg.Pool.prototype.connect; does not prove live-schema behavior. Real execution lives in the *.e2e.postgres.test.js suites.
//
// Covers the evaluation-workflows-completion behavior: Project Form-I / Form-II window
// listing and publication, publication-gated student visibility for both workflows,
// and Internship Form-II window_id storage with duplicate mapping.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, describe } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'evaluation-workflows-completion-test-secret';
const projectMigration = /^Project forms are unavailable: schema migration pending \(a pending database update must be applied by an administrator\)\.$/;
const testPdfBytes = Buffer.from('%PDF-1.7\nsynthetic certificate');
const originalCwd = process.cwd();
const originalPrivateStorageDir = process.env.SMVDU_PRIVATE_STORAGE_DIR;
const originalStatfs = fs.promises.statfs;
const envNames = [
  'SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES',
  'SMVDU_CERTIFICATE_STORAGE_MIN_FREE_BYTES',
  'SMVDU_CERTIFICATE_STORAGE_SAMPLE_INTERVAL_MS',
  'SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS',
  'SMVDU_CERTIFICATE_STORAGE_ORPHAN_GRACE_MS',
  'SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT',
  'SMVDU_CERTIFICATE_UPLOAD_RATE_LIMIT',
  'SMVDU_CERTIFICATE_UPLOAD_RATE_WINDOW_MS',
];
const originalEnv = Object.fromEntries(envNames.map(name => [name, process.env[name]]));
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-eval-completion-test-'));
process.chdir(testRoot);

process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'evaluation_workflows_completion_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');
process.env.SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT = '3';
process.env.SMVDU_CERTIFICATE_UPLOAD_RATE_LIMIT = '50';
process.env.SMVDU_CERTIFICATE_UPLOAD_RATE_WINDOW_MS = String(15 * 60 * 1000);
process.env.SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES = String(1024 ** 3);
process.env.SMVDU_CERTIFICATE_STORAGE_MIN_FREE_BYTES = String(1024 ** 3);
process.env.SMVDU_CERTIFICATE_STORAGE_SAMPLE_INTERVAL_MS = '30000';
process.env.SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS = '60000';
process.env.SMVDU_CERTIFICATE_STORAGE_ORPHAN_GRACE_MS = String(7 * 24 * 60 * 60 * 1000);
fs.promises.statfs = async () => ({
  bsize: 4096n,
  bavail: (100n * 1024n ** 3n) / 4096n,
  blocks: (200n * 1024n ** 3n) / 4096n,
});

const originalPoolConnect = pg.Pool.prototype.connect;
const originalConsoleLog = console.log;
pg.Pool.prototype.connect = async () => ({ release() {} });
console.log = () => {};
let app;
let pool;
let certificateStorage;
let certificateStorageCapacity;
let studentCertificateUploadLimiter;

after(async () => {
  try {
    await certificateStorageCapacity?.stop();
  } finally {
    try {
      await pool?.end();
    } finally {
      fs.promises.statfs = originalStatfs;
      process.chdir(originalCwd);
      if (originalPrivateStorageDir === undefined) delete process.env.SMVDU_PRIVATE_STORAGE_DIR;
      else process.env.SMVDU_PRIVATE_STORAGE_DIR = originalPrivateStorageDir;
      for (const name of envNames) {
        if (originalEnv[name] === undefined) delete process.env[name];
        else process.env[name] = originalEnv[name];
      }
      fs.rmSync(testRoot, { recursive: true, force: true });
    }
  }
});

try {
  ({
    app,
    pool,
    certificateStorage,
    certificateStorageCapacity,
    studentCertificateUploadLimiter,
  } = await import(new URL('./index.js', import.meta.url)));
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
  await Promise.resolve();
  console.log = originalConsoleLog;
}
const { registerProjectMentorRoutes } = await import(new URL('./projectMentorAllocation.js', import.meta.url));

const routeFor = (pathname, method) => app.router.stack
  .map(layer => layer.route)
  .find(candidate => candidate?.path === pathname && candidate.methods[method]);

const projectListRoute = routeFor('/project-form/windows', 'get');
const projectPublishRoute = routeFor('/project-form/windows/:windowId/publish', 'post');
const activeRoute = routeFor('/submission-window/active', 'get');
const submitRoute = routeFor('/internship-submission-form', 'post');
for (const [name, r] of Object.entries({ projectListRoute, projectPublishRoute, activeRoute, submitRoute }))
  assert.ok(r, `${name} should be registered`);

// Replace the real Multer middleware with a stub that stages a synthetic PDF.
const uploadDir = certificateStorage.stagingDirectory;
const multerLayer = submitRoute.stack.find(layer => layer.handle.name === 'multerMiddleware');
assert.ok(multerLayer, 'Multer middleware should be identifiable');
multerLayer.handle = (req, _res, next) => {
  const filename = certificateStorage.createStagingName();
  req.certificateStagingName = filename;
  certificateStorageCapacity.trackFile(req.certificateStorageReservation, 'staging', filename);
  fs.writeFileSync(path.join(uploadDir, filename), testPdfBytes);
  req.file = { filename, originalname: 'certificate.pdf', mimetype: 'application/pdf', size: testPdfBytes.length };
  return next();
};
await certificateStorageCapacity.initialize();

const cookieFor = claims => jwt.sign(claims, testSecret, { expiresIn: '5m' });
const projectCoordinator = (overrides = {}) => cookieFor({
  role: 'professor', professorId: 'PROF-021', school: 'School of CSE',
  roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_FORMS'], ...overrides,
});
const studentToken = () => cookieFor({
  role: 'student', entryNumber: '24BCS090', name: 'Verified Student',
  email: 'verified.student@smvdu.ac.in', school: 'School of CSE',
});

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    headersSent: false,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
    clearCookie() {},
  };
}

async function dispatch(routeDef, req) {
  const res = responseRecorder();
  const request = { user: undefined, params: {}, query: {}, body: {}, ...req };
  for (const layer of routeDef.stack) {
    let continued = false;
    let nextError;
    const result = layer.handle(request, res, error => { continued = true; nextError = error; });
    if (result && typeof result.then === 'function') await result;
    if (nextError) throw nextError;
    if (!continued) break;
  }
  return res;
}

const pgError = (code, message = `simulated postgres error ${code}`) => Object.assign(new Error(message), { code });
const noPool = async () => { throw new Error('pool.query not expected'); };
const noClient = async () => { throw new Error('client not expected'); };
const TXN = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);
// Student notification insert only; the issue-10 coordinator insert is matched by isCoordinatorNoticeInsert.
const isNotificationInsert = sql => /INSERT INTO public\.notifications/.test(sql) && !/recipient_professor_id/.test(sql);
const isCoordinatorNoticeInsert = sql => /INSERT INTO public\.notifications/.test(sql) && /recipient_professor_id/.test(sql);
const isAdvisoryLock = sql => /pg_advisory_xact_lock/.test(sql);
const isEligibleCount = sql => /COUNT\(\*\)::int AS eligible/.test(sql);
const isProjectPublicationInsert = sql => /INSERT INTO public\.project_form_publication/.test(sql);

async function withStubbedDatabase({ query, clientQuery }, body) {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalConsoleError = console.error;
  const poolStatements = [];
  const clientStatements = [];
  const releases = [];
  pool.query = async (sql, values) => {
    poolStatements.push({ sql, values });
    return query(sql, values);
  };
  pool.connect = async () => ({
    async query(sql, values) {
      clientStatements.push({ sql, values });
      return clientQuery(sql, values);
    },
    release(error) { releases.push(error); },
  });
  console.error = () => {};
  try {
    await body({ poolStatements, clientStatements, releases });
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    console.error = originalConsoleError;
  }
}

function publishClient({ formType = 'FORM1', year = 2026, publicationRowCount = 1, publicationError = null,
  notificationError = null, assignmentRows = [{ '?column?': 1 }], windowRows, eligible = 5, eligibleError = null } = {}) {
  return async sql => {
    if (TXN.has(sql)) return { rows: [], rowCount: 0 };
    if (/FROM public\.submission submission/.test(sql)) {
      const rows = windowRows ?? [{ submission_id: 7, year, form_type: formType }];
      return { rows, rowCount: rows.length };
    }
    if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: assignmentRows, rowCount: assignmentRows.length };
    if (isProjectPublicationInsert(sql)) {
      if (publicationError) throw publicationError;
      return { rows: [], rowCount: publicationRowCount };
    }
    if (isEligibleCount(sql)) {
      if (eligibleError) throw eligibleError;
      return { rows: [{ eligible }], rowCount: 1 };
    }
    if (isNotificationInsert(sql)) {
      if (notificationError) throw notificationError;
      return { rows: [{ notification_id: 1 }, { notification_id: 2 }], rowCount: 2 };
    }
    if (isAdvisoryLock(sql)) return { rows: [], rowCount: 1 };
    if (isCoordinatorNoticeInsert(sql)) return { rows: [], rowCount: 1 };
    throw new Error(`Unexpected client query: ${sql}`);
  };
}

describe('MOCKED: Project publish route', () => {
  test('publication INSERT rowCount 0 returns alreadyPublished and runs no notification query', async () => {
    await withStubbedDatabase({ query: noPool, clientQuery: publishClient({ publicationRowCount: 0 }) },
      async ({ clientStatements }) => {
        const res = await dispatch(projectPublishRoute, {
          cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
        });
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.alreadyPublished, true);
        assert.equal(res.body.notificationCount, 0);
        assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0);
        assert.equal(clientStatements.at(-1).sql, 'COMMIT');
      });
  });

  test('first publish inserts notifications with PROJECT_FORM_PUBLISHED:<id> before COMMIT', async () => {
    for (const formType of ['FORM1', 'FORM2']) {
      for (const windowId of [7, 42]) {
        await withStubbedDatabase({
          query: noPool,
          clientQuery: publishClient({
            windowRows: [{ submission_id: windowId, year: 2026, form_type: formType }],
          }),
        }, async ({ clientStatements }) => {
          const res = await dispatch(projectPublishRoute, {
            cookies: { smvdu_token: projectCoordinator() }, params: { windowId: String(windowId) },
          });
          const label = `${formType}/${windowId}`;
          assert.equal(res.statusCode, 200, label);
          assert.equal(res.body.alreadyPublished, false, label);
          assert.equal(res.body.notificationCount, 2, label);
          const sqls = clientStatements.map(s => s.sql);
          assert.equal(sqls[0], 'BEGIN', label);
          assert.equal(sqls.at(-1), 'COMMIT', label);
          const notificationIndex = sqls.findIndex(isNotificationInsert);
          const publicationIndex = sqls.findIndex(isProjectPublicationInsert);
          assert.ok(publicationIndex > 0 && notificationIndex > publicationIndex && notificationIndex < sqls.length - 1,
            `${label}: publication and notifications run in one transaction before COMMIT`);
          const insert = clientStatements[notificationIndex];
          assert.ok(insert.values.includes(`PROJECT_FORM_PUBLISHED:${windowId}`), label);
          assert.match(insert.sql, /ON CONFLICT \(recipient_student_entry_number, event_key\)/, label);
          assert.match(insert.sql, /DO NOTHING/, label);
          assert.ok(insert.values.includes('School of CSE') && insert.values.includes(2026), label);
          assert.match(insert.sql,
            formType === 'FORM1' ? /FROM public\.student_login student/ : /project_submission_form1 form1/, label);
        });
      }
    }
  });

  test('response reports eligible, notified and skipped counts, computed before COMMIT', async () => {
    for (const [formType, eligible] of [['FORM1', 5], ['FORM2', 0]]) {
      await withStubbedDatabase({ query: noPool, clientQuery: publishClient({ formType, eligible }) },
        async ({ clientStatements }) => {
          const res = await dispatch(projectPublishRoute, {
            cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
          });
          assert.equal(res.statusCode, 200, formType);
          assert.equal(res.body.eligibleCount, eligible, formType);
          assert.equal(res.body.notificationCount, 2, formType);
          assert.equal(res.body.notified, 2, formType);
          assert.equal(res.body.skippedCount, Math.max(eligible - 2, 0), formType);
          const sqls = clientStatements.map(s => s.sql);
          const countIndex = sqls.findIndex(isEligibleCount);
          assert.ok(countIndex > 0 && countIndex < sqls.findIndex(isNotificationInsert), formType);
          assert.deepEqual(clientStatements[countIndex].values, ['School of CSE', 2026], formType);
          assert.match(sqls[countIndex], /\$1/, formType);
          assert.doesNotMatch(sqls[countIndex], /\$[56]/, formType);
        });
    }
  });

  test('already-published response carries zero eligible and skipped counts', async () => {
    await withStubbedDatabase({ query: noPool, clientQuery: publishClient({ publicationRowCount: 0 }) }, async () => {
      const res = await dispatch(projectPublishRoute, {
        cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
      });
      assert.equal(res.body.eligibleCount, 0);
      assert.equal(res.body.skippedCount, 0);
    });
  });

  test('an eligible-count error rolls back and never commits', async () => {
    await withStubbedDatabase({
      query: noPool,
      clientQuery: publishClient({ eligibleError: pgError('XX000') }),
    }, async ({ clientStatements }) => {
      const res = await dispatch(projectPublishRoute, {
        cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
      });
      assert.equal(res.statusCode, 500);
      const sqls = clientStatements.map(s => s.sql);
      assert.ok(sqls.includes('ROLLBACK'));
      assert.ok(!sqls.includes('COMMIT'));
    });
  });

  test('a notification error rolls back and never commits', async () => {
    await withStubbedDatabase({
      query: noPool,
      clientQuery: publishClient({ notificationError: pgError('XX000') }),
    }, async ({ clientStatements }) => {
      const res = await dispatch(projectPublishRoute, {
        cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
      });
      assert.equal(res.statusCode, 500);
      const sqls = clientStatements.map(s => s.sql);
      assert.ok(sqls.includes('ROLLBACK'));
      assert.ok(!sqls.includes('COMMIT'));
    });
  });

  test('requires role, permission and an active assignment (403 otherwise)', async () => {
    const wrongIdentities = [
      projectCoordinator({ role: 'student' }),
      projectCoordinator({ roles: ['INTERNSHIP_COORDINATOR'] }),
      projectCoordinator({ permissions: ['MANAGE_INTERNSHIP_FORMS'] }),
      projectCoordinator({ professorId: '' }),
      projectCoordinator({ school: '' }),
    ];
    for (const token of wrongIdentities) {
      await withStubbedDatabase({ query: noPool, clientQuery: noClient }, async ({ poolStatements, clientStatements }) => {
        const list = await dispatch(projectListRoute, { cookies: { smvdu_token: token } });
        const publish = await dispatch(projectPublishRoute, { cookies: { smvdu_token: token }, params: { windowId: '7' } });
        assert.equal(list.statusCode, 403);
        assert.equal(publish.statusCode, 403);
        assert.equal(poolStatements.length + clientStatements.length, 0, 'no query before authorization');
      });
    }

    await withStubbedDatabase({
      query: async sql => {
        if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [] };
        throw new Error(`Unexpected query: ${sql}`);
      },
      clientQuery: publishClient({ assignmentRows: [] }),
    }, async ({ clientStatements }) => {
      const list = await dispatch(projectListRoute, { cookies: { smvdu_token: projectCoordinator() } });
      assert.equal(list.statusCode, 403);
      const publish = await dispatch(projectPublishRoute, {
        cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
      });
      assert.equal(publish.statusCode, 403);
      const sqls = clientStatements.map(s => s.sql);
      assert.ok(sqls.includes('ROLLBACK'));
      assert.ok(!sqls.some(isProjectPublicationInsert), 'no publication row without an assignment');
    });
  });

  test('list is scoped to Project windows of the coordinator school and assignment session', async () => {
    await withStubbedDatabase({
      query: async sql => {
        if (/FROM public\.professor_role_assignments\s+WHERE/.test(sql)) return { rows: [{ session_year: null }] };
        if (/project_form_publication/.test(sql)) return { rows: [
          { id: 1, year: 2026, form_type: 'FORM1', published: true, start_date: 'a', end_date: 'b' },
          { id: 2, year: 2026, form_type: 'FORM2', published: false, start_date: 'a', end_date: 'b' },
        ] };
        throw new Error(`Unexpected query: ${sql}`);
      },
      clientQuery: noClient,
    }, async ({ poolStatements }) => {
      const res = await dispatch(projectListRoute, { cookies: { smvdu_token: projectCoordinator() } });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body.data.form1.map(f => [f.id, f.published]), [[1, true]]);
      assert.deepEqual(res.body.data.form2.map(f => [f.id, f.published]), [[2, false]]);
      const listSql = poolStatements.find(s => /project_form_publication/.test(s.sql));
      assert.match(listSql.sql, /submission\.type = 'Project'/);
      assert.match(listSql.sql, /creator\.school = \$1/);
      assert.match(listSql.sql, /assignment\.session_year IS NULL/);
      assert.deepEqual(listSql.values, ['School of CSE', 'PROF-021']);
    });
  });

  test('42P01 maps to 503 naming the migration for list and publish, and publish creates no notification', async () => {
    await withStubbedDatabase({
      query: async sql => {
        if (/FROM public\.professor_role_assignments\s+WHERE/.test(sql)) return { rows: [{ session_year: null }] };
        throw pgError('42P01', 'relation "public.project_form_publication" does not exist');
      },
      clientQuery: publishClient({ publicationError: pgError('42P01') }),
    }, async ({ clientStatements }) => {
      const list = await dispatch(projectListRoute, { cookies: { smvdu_token: projectCoordinator() } });
      assert.equal(list.statusCode, 503);
      assert.match(list.body.error, projectMigration);
      const publish = await dispatch(projectPublishRoute, {
        cookies: { smvdu_token: projectCoordinator() }, params: { windowId: '7' },
      });
      assert.equal(publish.statusCode, 503);
      assert.match(publish.body.error, projectMigration);
      assert.equal(publish.body.code, 'SCHEMA_MIGRATION_PENDING');
      assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0);
    });
  });
});

describe('MOCKED: GET /submission-window/active requires the workflow publication table', () => {
  test('Project query requires project_form_publication only; Internship requires internship_form_publication only', async () => {
    for (const [type, required, other] of [
      ['Project', /project_form_publication/, /internship_form_publication/],
      ['Internship', /internship_form_publication/, /project_form_publication/],
    ]) {
      await withStubbedDatabase({ query: async () => ({ rows: [] }), clientQuery: noClient }, async ({ poolStatements }) => {
        const res = await dispatch(activeRoute, { cookies: { smvdu_token: studentToken() }, query: { type } });
        assert.equal(res.statusCode, 200, type);
        const { sql } = poolStatements[0];
        assert.match(sql, required, type);
        assert.doesNotMatch(sql, other, type);
        assert.match(sql, /publication\.submission_id = submission\.submission_id/, type);
      });
    }
  });

  test('Project 42P01 on the publication table returns 503 naming Migration C', async () => {
    await withStubbedDatabase({
      query: async () => { throw pgError('42P01', 'relation "public.project_form_publication" does not exist'); },
      clientQuery: noClient,
    }, async () => {
      const res = await dispatch(activeRoute, { cookies: { smvdu_token: studentToken() }, query: { type: 'Project' } });
      assert.equal(res.statusCode, 503);
      assert.match(res.body.error, projectMigration);
    });
  });
});

describe('MOCKED: Internship Form-II insert', () => {
  const body = {
    window_id: '12', year: '2026', mode: 'ONLINE',
    internship_area: 'Artificial Intelligence', title_of_work: 'Research Project',
    description: 'Test submission', location: 'Test Lab',
    start_date: '2026-01-01', end_date: '2026-03-01', github_link: '',
  };
  const clientQuery = ({ duplicate = false, inserts }) => async (sql, values) => {
    if (TXN.has(sql)) return { rows: [], rowCount: 0 };
    if (/SELECT submission\.submission_id/.test(sql))
      return { rows: [{ submission_id: 12, year: 2026, form_type: 'FORM2', school: 'School of CSE' }] };
    if (/FROM public\.student_login/.test(sql))
      return { rows: [{ entry_number: '24BCS090', name: 'Database Student',
        college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026 }] };
    if (/FROM public\.internship_submission_form1/.test(sql)) return { rows: [{ '?column?': 1 }] };
    // Task 4.1 Form-II pre-check: no existing row, so the request reaches the INSERT.
    if (/FROM public\.internship_submission_form2/.test(sql)) return { rows: [] };
    if (/INSERT INTO public\.internship_submission_form2/.test(sql)) {
      inserts.push({ sql, values });
      if (duplicate) throw pgError('23505');
      return { rows: [{ entry_number: '24BCS090', session_year: 2026 }], rowCount: 1 };
    }
    throw new Error(`Unexpected client query: ${sql}`);
  };

  test('INSERT includes window_id with the validated window', async () => {
    const inserts = [];
    await withStubbedDatabase({ query: noPool, clientQuery: clientQuery({ inserts }) }, async () => {
      await dispatch(submitRoute, { cookies: { smvdu_token: studentToken() }, body });
      assert.equal(inserts.length, 1);
      assert.match(inserts[0].sql, /window_id/);
      assert.equal(inserts[0].values.at(-1), 12);
    });
  });

  test('unique violation (23505) maps to 409 and rolls back', async () => {
    const inserts = [];
    await withStubbedDatabase({ query: noPool, clientQuery: clientQuery({ inserts, duplicate: true }) },
      async ({ clientStatements }) => {
        studentCertificateUploadLimiter.reset();
        const res = await dispatch(submitRoute, { cookies: { smvdu_token: studentToken() }, body });
        assert.equal(res.statusCode, 409, JSON.stringify(res.body));
        const sqls = clientStatements.map(s => s.sql);
        assert.ok(sqls.includes('ROLLBACK'));
        assert.ok(!sqls.includes('COMMIT'));
      });
  });
});

describe('MOCKED: Project Form-I submit window and Form-II team context require publication', () => {
  function registerRoutes(pool) {
    const routes = new Map();
    const app = Object.fromEntries(['get', 'post', 'put', 'patch', 'delete'].map(method => [method, (routePath, ...handlers) => {
      routes.set(`${method.toUpperCase()} ${routePath}`, handlers);
    }]));
    const passThrough = (_req, _res, next) => next();
    registerProjectMentorRoutes(app, { pool, requireAuth: passThrough, requireStudent: passThrough });
    return routes;
  }

  async function invoke(handlers, req) {
    const res = {
      statusCode: 200,
      headersSent: false,
      status(code) { this.statusCode = code; return this; },
      json(payload) { this.body = payload; return this; },
    };
    for (const handler of handlers) {
      let continued = false;
      const result = handler(req, res, () => { continued = true; });
      if (result && typeof result.then === 'function') await result;
      if (!continued) break;
    }
    return res;
  }

  const form1Request = {
    params: { teamId: '5' }, query: {},
    body: {
      projectTitle: 'Synthetic project', description: 'Synthetic description', domain: 'Engineering',
      windowId: '10', facultyPreferences: [{ professorId: 'FAC001', rank: 1 }],
    },
    user: { role: 'student', entryNumber: '24BCS090', school: 'School A' },
  };

  function form1Pool({ windowError = null } = {}) {
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'ROLLBACK' || sql === 'COMMIT') return { rows: [] };
        if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
        if (sql.includes('SELECT team.academic_session')) return { rows: [{ academic_session: 2026 }] };
        if (sql.includes('SELECT team.id, team.group_id, team.academic_session'))
          return { rows: [{ id: 5, group_id: 'G5', academic_session: 2026 }] };
        if (sql.includes('project_mentor_allocation_runs')) return { rows: [] };
        if (sql.includes('FROM public.submission')) {
          if (windowError) throw windowError;
          return { rows: [{ submission_id: 10 }] };
        }
        throw new Error(`Unexpected Form-I query: ${sql}`);
      },
      release() {},
    };
    return { pool: { async connect() { return client; } }, calls };
  }

  test('Form-I submit window query requires project_form_publication', async () => {
    const { pool, calls } = form1Pool();
    const route = registerRoutes(pool).get('POST /student/project-mentor/teams/:teamId/submission');
    const originalConsoleError = console.error;
    console.error = () => {};
    try { await invoke(route, form1Request); } finally { console.error = originalConsoleError; }
    const windowQuery = calls.find(call => call.sql.includes('FROM public.submission'));
    assert.ok(windowQuery, 'the window query ran');
    assert.match(windowQuery.sql, /FROM public\.project_form_publication publication/);
    assert.match(windowQuery.sql, /publication\.submission_id = public\.submission\.submission_id/);
    assert.match(windowQuery.sql, /form_type = 'FORM1'/);
  });

  test('Form-I submit maps 42P01 on project_form_publication to 503 and rolls back', async () => {
    const windowError = pgError('42P01', 'relation "public.project_form_publication" does not exist');
    const { pool, calls } = form1Pool({ windowError });
    const route = registerRoutes(pool).get('POST /student/project-mentor/teams/:teamId/submission');
    const originalConsoleError = console.error;
    console.error = () => {};
    let res;
    try { res = await invoke(route, form1Request); } finally { console.error = originalConsoleError; }
    assert.equal(res.statusCode, 503, JSON.stringify(res.body));
    assert.match(res.body.error, projectMigration);
    assert.equal(res.body.code, 'SCHEMA_MIGRATION_PENDING');
    assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
    assert.ok(!calls.some(call => call.sql === 'COMMIT'));
  });

  function form2Pool({ teamContextError = null } = {}) {
    const calls = [];
    const client = {
      async query(sql, values = []) {
        calls.push({ sql, values });
        if (sql === 'BEGIN' || sql === 'ROLLBACK') return { rows: [] };
        if (sql.includes('FROM public.project_mentor_teams team') && sql.includes('submission_window')) {
          if (teamContextError) throw teamContextError;
          return { rows: [] };
        }
        throw new Error(`Unexpected Form-II query: ${sql}`);
      },
      release() {},
    };
    return { pool: { async connect() { return client; } }, calls };
  }
  const form2Request = {
    params: {}, query: { windowId: '77' },
    body: { windowId: '77', projectTitle: 'Synthetic project', description: 'Synthetic description' },
    user: { role: 'student', entryNumber: '24BCS091', school: 'School A' }, method: 'POST',
  };

  test('loadForm2TeamContext joins project_form_publication on the window', async () => {
    const { pool, calls } = form2Pool();
    const route = registerRoutes(pool).get('POST /student/project-mentor/form2');
    const originalConsoleError = console.error;
    console.error = () => {};
    try { await invoke(route, form2Request); } finally { console.error = originalConsoleError; }
    const contextQuery = calls.find(call => call.sql.includes('submission_window'));
    assert.ok(contextQuery, 'the team context query ran');
    assert.match(contextQuery.sql, /JOIN public\.project_form_publication publication/);
    assert.match(contextQuery.sql, /publication\.submission_id = submission_window\.submission_id/);
  });

  test('Form-II team context maps 42P01 on project_form_publication to 503', async () => {
    const teamContextError = pgError('42P01', 'relation "public.project_form_publication" does not exist');
    const { pool, calls } = form2Pool({ teamContextError });
    const route = registerRoutes(pool).get('POST /student/project-mentor/form2');
    const originalConsoleError = console.error;
    console.error = () => {};
    let res;
    try { res = await invoke(route, form2Request); } finally { console.error = originalConsoleError; }
    assert.equal(res.statusCode, 503, JSON.stringify(res.body));
    assert.match(res.body.error, projectMigration);
    assert.ok(calls.some(call => call.sql === 'ROLLBACK'));
  });
});
