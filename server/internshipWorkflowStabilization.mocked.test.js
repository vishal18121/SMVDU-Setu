// MOCKED: stubs pg.Pool.prototype.connect; does not prove live-schema behavior.
// Real-PG coverage lives in internshipSubmissions.postgres.test.js (env-gated).
//
// Bug condition exploration for the internship-workflow-stabilization spec.
// These tests encode the EXPECTED behavior and are expected to FAIL on unfixed code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after, beforeEach, describe } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'internship-workflow-stabilization-test-secret';
const migrationName = 'a pending database update must be applied by an administrator';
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
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-workflow-stabilization-test-'));
process.chdir(testRoot);

process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'internship_workflow_stabilization_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');
process.env.SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT = '3';
process.env.SMVDU_CERTIFICATE_UPLOAD_RATE_LIMIT = '5';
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
let certificateUploadAdmissionMiddleware;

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
    certificateUploadAdmissionMiddleware,
  } = await import(new URL('./index.js', import.meta.url)));
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
  await Promise.resolve();
  console.log = originalConsoleLog;
}

const uploadDir = certificateStorage.stagingDirectory;
const routeFor = (pathname, method) => app.router.stack
  .map(layer => layer.route)
  .find(candidate => candidate?.path === pathname && candidate.methods[method]);

const listRoute = routeFor('/submission-window/internship', 'get');
const activeRoute = routeFor('/submission-window/active', 'get');
const publishRoute = routeFor('/submission-window/:windowId/publish', 'post');
const studentSubmissionsRoute = routeFor('/student/internship-submissions', 'get');
const submitRoute = routeFor('/internship-submission-form', 'post');
for (const [name, r] of Object.entries({ listRoute, activeRoute, publishRoute, studentSubmissionsRoute, submitRoute }))
  assert.ok(r, `${name} should be registered`);

// Replace the real Multer middleware with a stub that stages a synthetic PDF.
const multerLayer = submitRoute.stack.find(layer => layer.handle.name === 'multerMiddleware');
assert.ok(multerLayer, 'Multer middleware should be identifiable');
multerLayer.handle = (req, _res, next) => {
  const filename = certificateStorage.createStagingName();
  req.certificateStagingName = filename;
  certificateStorageCapacity.trackFile(req.certificateStorageReservation, 'staging', filename);
  fs.writeFileSync(path.join(uploadDir, filename), testPdfBytes);
  req.file = {
    filename,
    originalname: 'certificate.pdf',
    mimetype: 'application/pdf',
    size: testPdfBytes.length,
  };
  return next();
};
await certificateStorageCapacity.initialize();

beforeEach(() => {
  studentCertificateUploadLimiter.reset();
});

function cookieFor(claims) {
  return jwt.sign(claims, testSecret, { expiresIn: '5m' });
}
const studentToken = () => cookieFor({
  role: 'student', entryNumber: '24BCS090', name: 'Verified Student',
  email: 'verified.student@smvdu.ac.in', school: 'School of CSE',
});
const coordinatorToken = () => cookieFor({
  role: 'professor', professorId: 'PROF-017', school: 'School of CSE',
  roles: ['INTERNSHIP_COORDINATOR'],
  permissions: ['MANAGE_INTERNSHIP_FORMS', 'MANAGE_INTERNSHIP_SUBMISSIONS'],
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

function pgError(code) {
  return Object.assign(new Error(`simulated postgres error ${code}`), { code });
}

const mentionsPublicationTable = sql => /internship_form_publication/.test(sql);
// Student notification insert only; the issue-10 coordinator insert (recipient_professor_id) is answered by the stub.
const isNotificationInsert = sql => /INSERT INTO public\.notifications/.test(sql) && !/recipient_professor_id/.test(sql);
const isCoordinatorNoticeStatement = (sql, values) =>
  (/pg_advisory_xact_lock/.test(sql) && String(values?.[0] ?? '').startsWith('COORDINATOR_FORM_PUBLISHED:')) ||
  (/INSERT INTO public\.notifications/.test(sql) && /recipient_professor_id/.test(sql));

// Runs `body` with pool.query / pool.connect stubbed, restoring console.error and pg afterwards.
async function withStubbedDatabase({ query, clientQuery }, body) {
  const originalQuery = pool.query;
  const originalConnect = pool.connect;
  const originalConsoleError = console.error;
  const poolStatements = [];
  const clientStatements = [];
  pool.query = async (sql, values) => {
    poolStatements.push({ sql, values });
    return query(sql, values);
  };
  pool.connect = async () => ({
    async query(sql, values) {
      clientStatements.push({ sql, values });
      if (isCoordinatorNoticeStatement(sql, values)) return { rows: [], rowCount: 1 };
      return clientQuery(sql, values);
    },
    release() {},
  });
  console.error = () => {};
  try {
    await body({ poolStatements, clientStatements });
  } finally {
    pool.query = originalQuery;
    pool.connect = originalConnect;
    console.error = originalConsoleError;
  }
}

const TXN = new Set(['BEGIN', 'COMMIT', 'ROLLBACK']);

function publishClientQuery({ publicationRowCount, publicationError = null }) {
  return async sql => {
    if (TXN.has(sql)) return { rows: [], rowCount: 0 };
    if (/FROM public\.submission submission/.test(sql))
      return { rows: [{ submission_id: 7, year: 2026, form_type: 'FORM1' }], rowCount: 1 };
    if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
    if (/INSERT INTO public\.internship_form_publication/.test(sql)) {
      if (publicationError) throw publicationError;
      return { rows: [], rowCount: publicationRowCount };
    }
    if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
    if (isNotificationInsert(sql)) return { rows: [{ notification_id: 1 }], rowCount: 1 };
    throw new Error(`Unexpected client query in test: ${sql}`);
  };
}

describe('MOCKED bug condition exploration: internship workflow stabilization', () => {
  test('repeat publish (publication INSERT rowCount 0) returns alreadyPublished and inserts no notifications', async () => {
    await withStubbedDatabase({
      query: async () => { throw new Error('pool.query not expected'); },
      clientQuery: publishClientQuery({ publicationRowCount: 0 }),
    }, async ({ clientStatements }) => {
      const res = await dispatch(publishRoute, {
        cookies: { smvdu_token: coordinatorToken() },
        params: { windowId: '7' },
      });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body?.alreadyPublished, true, `expected alreadyPublished:true, got body ${JSON.stringify(res.body)}`);
      assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0,
        'no notification INSERT should run for an already-published window');
    });
  });

  test('GET /submission-window/internship maps 42P01 to 503 naming the migration', async () => {
    await withStubbedDatabase({
      query: async sql => {
        if (mentionsPublicationTable(sql)) throw pgError('42P01');
        if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ session_year: null }] };
        throw new Error(`Unexpected query: ${sql}`);
      },
      clientQuery: async () => { throw new Error('client not expected'); },
    }, async () => {
      const res = await dispatch(listRoute, { cookies: { smvdu_token: coordinatorToken() } });
      assert.equal(res.statusCode, 503, `expected 503, got ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.error ?? ''), new RegExp(migrationName.replace(/\./g, '\\.')));
    });
  });

  test('GET /submission-window/active?type=Internship maps 42P01 to 503 with migration message', async () => {
    await withStubbedDatabase({
      query: async sql => {
        if (mentionsPublicationTable(sql)) throw pgError('42P01');
        throw new Error(`Unexpected query: ${sql}`);
      },
      clientQuery: async () => { throw new Error('client not expected'); },
    }, async () => {
      const res = await dispatch(activeRoute, {
        cookies: { smvdu_token: studentToken() },
        query: { type: 'Internship' },
      });
      assert.equal(res.statusCode, 503, `expected 503, got ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.error ?? ''), new RegExp(migrationName.replace(/\./g, '\\.')));
    });
  });

  test('GET /submission-window/active?type=Project maps a missing project_form_publication to 503 naming Migration C', async () => {
    await withStubbedDatabase({
      query: async sql => {
        if (/project_form_publication/.test(sql))
          throw Object.assign(new Error('relation "public.project_form_publication" does not exist'), { code: '42P01' });
        return { rows: [{ id: 3, type: 'Project', year: 2026 }] };
      },
      clientQuery: async () => { throw new Error('client not expected'); },
    }, async () => {
      const res = await dispatch(activeRoute, {
        cookies: { smvdu_token: studentToken() },
        query: { type: 'Project' },
      });
      assert.equal(res.statusCode, 503, `expected 503, got ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.error ?? ''), /a pending database update must be applied by an administrator/);
      assert.equal(res.body?.code, 'SCHEMA_MIGRATION_PENDING');
    });
  });
  test('POST publish maps 42P01 to 503 and creates no notification', async () => {
    await withStubbedDatabase({
      query: async () => { throw new Error('pool.query not expected'); },
      clientQuery: publishClientQuery({ publicationError: pgError('42P01') }),
    }, async ({ clientStatements }) => {
      const res = await dispatch(publishRoute, {
        cookies: { smvdu_token: coordinatorToken() },
        params: { windowId: '7' },
      });
      assert.equal(res.statusCode, 503, `expected 503, got ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.match(String(res.body?.error ?? ''), new RegExp(migrationName.replace(/\./g, '\\.')));
      assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0);
    });
  });

  test('GET /student/internship-submissions returns 200 and does not select form2.submission_id', async () => {
    await withStubbedDatabase({
      query: async sql => {
        // Live schema: form2 has no submission_id column.
        if (/form2\.submission_id/.test(sql)) throw pgError('42703');
        return { rows: [] };
      },
      clientQuery: async () => { throw new Error('client not expected'); },
    }, async ({ poolStatements }) => {
      const res = await dispatch(studentSubmissionsRoute, { cookies: { smvdu_token: studentToken() } });
      assert.equal(res.statusCode, 200, `expected 200, got ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.ok(poolStatements.every(s => !/form2\.submission_id/.test(s.sql)),
        'recorded SQL must not reference form2.submission_id');
    });
  });

  test('Form-II INSERT stores window_id and no RETURNING submission_id', async () => {
    const inserts = [];
    await withStubbedDatabase({
      query: async () => { throw new Error('pool.query not expected'); },
      clientQuery: async (sql, values) => {
        if (TXN.has(sql)) return { rows: [], rowCount: 0 };
        if (/SELECT submission\.submission_id/.test(sql))
          return { rows: [{ submission_id: 12, year: 2026, form_type: 'FORM2', school: 'School of CSE' }] };
        if (/FROM public\.student_login/.test(sql))
          return { rows: [{
            entry_number: '24BCS090', name: 'Database Student',
            college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026,
          }] };
        if (/FROM public\.internship_submission_form1/.test(sql)) return { rows: [{ '?column?': 1 }] };
        if (/FROM public\.internship_submission_form2/.test(sql)) return { rows: [] };
        if (/INSERT INTO public\.internship_submission_form2/.test(sql)) {
          inserts.push({ sql, values });
          return { rows: [{ entry_number: '24BCS090', session_year: 2026 }], rowCount: 1 };
        }
        throw new Error(`Unexpected client query in test: ${sql}`);
      },
    }, async () => {
      const res = await dispatch(submitRoute, {
        cookies: { smvdu_token: studentToken() },
        body: {
          window_id: '12', year: '2026', mode: 'ONLINE',
          internship_area: 'Artificial Intelligence', title_of_work: 'Research Project',
          description: 'Test submission', location: 'Test Lab',
          start_date: '2026-01-01', end_date: '2026-03-01', github_link: '',
        },
      });
      assert.equal(inserts.length, 1, `expected one Form-II INSERT, status ${res.statusCode} ${JSON.stringify(res.body)}`);
      assert.match(inserts[0].sql, /window_id/, 'Form-II INSERT must store window_id');
      assert.equal(inserts[0].values.at(-1), 12, 'window_id is the validated window');
      assert.doesNotMatch(inserts[0].sql, /RETURNING\s+submission_id/i, 'Form-II INSERT must not RETURNING submission_id');
    });
  });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Preservation: behavior observed on UNFIXED code that must not change.
// These tests PASS before and after the fix. They avoid asserting anything the fix
// intentionally changes (alreadyPublished field, Form-II INSERT column list, 503 mapping).
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
describe('preservation (MOCKED)', () => {
  const schools = ['School of CSE', 'School of Electronics', 'School of Management'];
  const years = [2024, 2026, 2028];
  const isPublicationInsert = sql => /INSERT INTO public\.internship_form_publication/.test(sql);
  const isSubmissionInsert = sql => /INSERT INTO public\.submission\b/.test(sql);

  const coordinatorFor = (school, role = 'INTERNSHIP_COORDINATOR', permission = 'MANAGE_INTERNSHIP_FORMS') =>
    cookieFor({
      role: 'professor', professorId: 'PROF-017', school,
      roles: [role], permissions: [permission],
    });
  const studentFor = school => cookieFor({
    role: 'student', entryNumber: '24BCS090', name: 'Verified Student',
    email: 'verified.student@smvdu.ac.in', school,
  });

  test('first publish (rowCount 1) inserts notifications with the event key and ON CONFLICT DO NOTHING', async () => {
    let windowId = 100;
    for (const school of schools) {
      for (const year of years) {
        windowId += 1;
        for (const formType of ['FORM1', 'FORM2']) {
          await withStubbedDatabase({
            query: async () => { throw new Error('pool.query not expected'); },
            clientQuery: async sql => {
              if (TXN.has(sql)) return { rows: [], rowCount: 0 };
              if (/FROM public\.submission submission/.test(sql))
                return { rows: [{ submission_id: windowId, year, form_type: formType }], rowCount: 1 };
              if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
              if (isPublicationInsert(sql)) return { rows: [], rowCount: 1 };
              if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
              if (isNotificationInsert(sql)) return { rows: [{ notification_id: 1 }, { notification_id: 2 }], rowCount: 2 };
              throw new Error(`Unexpected client query: ${sql}`);
            },
          }, async ({ clientStatements }) => {
            const res = await dispatch(publishRoute, {
              cookies: { smvdu_token: coordinatorFor(school) },
              params: { windowId: String(windowId) },
            });
            const label = `${school}/${year}/${formType}`;
            assert.equal(res.statusCode, 200, label);
            assert.equal(res.body?.published, true, label);
            assert.equal(res.body?.success, true, label);
            assert.equal(res.body?.notificationCount, 2, label);

            const sqls = clientStatements.map(s => s.sql);
            assert.ok(sqls.some(sql => /FOR UPDATE OF submission/.test(sql)), `${label}: FOR UPDATE on window row`);
            assert.ok(sqls.some(sql => /ON CONFLICT \(submission_id\) DO NOTHING/.test(sql)), label);
            const notifications = clientStatements.filter(s => isNotificationInsert(s.sql));
            assert.equal(notifications.length, 1, label);
            assert.match(notifications[0].sql, /ON CONFLICT \(recipient_student_entry_number, event_key\)/);
            assert.match(notifications[0].sql, /DO NOTHING/);
            assert.ok(notifications[0].values.includes(`INTERNSHIP_FORM_PUBLISHED:${windowId}`), label);
            assert.ok(notifications[0].values.includes(school), label);
            assert.ok(notifications[0].values.includes(year), label);
            assert.equal(sqls[0], 'BEGIN');
            assert.equal(sqls.at(-1), 'COMMIT');
          });
        }
      }
    }
  });

  test('POST /submission-window creates a window without a publication or notification insert', async () => {
    const combos = [];
    for (const school of schools)
      for (const year of years)
        for (const [type, formType] of [['Internship', 'FORM1'], ['Internship', 'FORM2'], ['Project', 'FORM2']])
          combos.push({ school, year, type, formType });

    for (const { school, year, type, formType } of combos) {
      const role = type === 'Project' ? 'PROJECT_COORDINATOR' : 'INTERNSHIP_COORDINATOR';
      const permission = type === 'Project' ? 'MANAGE_PROJECT_FORMS' : 'MANAGE_INTERNSHIP_FORMS';
      await withStubbedDatabase({
        query: async sql => {
          if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }] };
          if (isSubmissionInsert(sql)) return { rows: [{ id: 55 }], rowCount: 1 };
          throw new Error(`Unexpected pool query: ${sql}`);
        },
        clientQuery: async () => { throw new Error('client not expected'); },
      }, async ({ poolStatements, clientStatements }) => {
        const createRoute = routeFor('/submission-window', 'post');
        const res = await dispatch(createRoute, {
          cookies: { smvdu_token: coordinatorFor(school, role, permission) },
          body: { year: String(year), type, formType, start_date: '2026-01-01', end_date: '2026-02-01' },
        });
        const label = `${school}/${year}/${type}/${formType}`;
        assert.equal(res.statusCode, 201, `${label} ${JSON.stringify(res.body)}`);
        assert.deepEqual(res.body, { success: true, id: 55 }, label);
        const all = [...poolStatements, ...clientStatements];
        assert.equal(all.filter(s => isSubmissionInsert(s.sql)).length, 1, label);
        assert.ok(all.every(s => !isPublicationInsert(s.sql) && !isNotificationInsert(s.sql)), label);
        assert.ok(all.every(s => !mentionsPublicationTable(s.sql)), label);
      });
    }
  });

  test('GET /submission-window/active filters by school and session and returns the rows it is given', async () => {
    for (const school of schools) {
      for (const type of ['Project', 'Internship']) {
        for (const count of [0, 1, 3]) {
          for (const includeUpcoming of [undefined, 'true']) {
            const rows = Array.from({ length: count }, (_, i) => ({ id: i + 1, type, year: 2026 }));
            await withStubbedDatabase({
              query: async () => ({ rows }),
              clientQuery: async () => { throw new Error('client not expected'); },
            }, async ({ poolStatements }) => {
              const res = await dispatch(activeRoute, {
                cookies: { smvdu_token: studentFor(school) },
                query: { type, ...(includeUpcoming ? { includeUpcoming } : {}) },
              });
              const label = `${school}/${type}/${count}/${includeUpcoming}`;
              assert.equal(res.statusCode, 200, label);
              assert.equal(res.body?.data?.length, count, label);
              assert.equal(poolStatements.length, 1, label);
              const { sql, values } = poolStatements[0];
              assert.match(sql, /professor\.school = student\.school/, label);
              assert.match(sql, /student\.year = submission\.year/, label);
              assert.match(sql, /CURRENT_DATE BETWEEN submission\.start_date AND submission\.end_date/, label);
              assert.ok(values.includes(type), label);
              assert.ok(values.includes('24BCS090'), label);
              assert.ok(values.includes(includeUpcoming === 'true'), label);
              if (type === 'Internship') {
                assert.ok(mentionsPublicationTable(sql), `${label}: Internship windows require a publication row`);
                assert.match(sql, /EXISTS/, label);
              }
            });
          }
        }
      }
    }
  });

  const submissionBody = windowId => ({
    window_id: String(windowId), year: '2026', mode: 'ONLINE',
    internship_area: 'Artificial Intelligence', title_of_work: 'Research Project',
    description: 'Test submission', location: 'Test Lab',
    start_date: '2026-01-01', end_date: '2026-03-01', github_link: '',
  });

  function submitClientQuery(formType, duplicateOn) {
    return async sql => {
      if (TXN.has(sql)) return { rows: [], rowCount: 0 };
      if (/INSERT INTO public\.internship_submission_form1/.test(sql)) {
        if (duplicateOn === 'form1') throw pgError('23505');
        return { rows: [], rowCount: 1 };
      }
      if (/INSERT INTO public\.internship_submission_form2/.test(sql)) {
        if (duplicateOn === 'form2') throw pgError('23505');
        return { rows: [{ submission_id: 1, entry_number: '24BCS090', session_year: 2026 }], rowCount: 1 };
      }
      if (/SELECT submission\.submission_id/.test(sql))
        return { rows: [{ submission_id: 12, year: 2026, form_type: formType, school: 'School of CSE' }] };
      if (/FROM public\.student_login/.test(sql))
        return { rows: [{
          entry_number: '24BCS090', name: 'Database Student',
          college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026,
        }] };
      if (/FROM public\.internship_submission_form1/.test(sql)) return { rows: [{ '?column?': 1 }] };
      if (/FROM public\.internship_submission_form2/.test(sql)) return { rows: [] };
      throw new Error(`Unexpected client query: ${sql}`);
    };
  }

  test('duplicate Form-I (entry_number, session_year) submission is rejected with 409', async () => {
    await withStubbedDatabase({
      query: async () => { throw new Error('pool.query not expected'); },
      clientQuery: submitClientQuery('FORM1', 'form1'),
    }, async ({ clientStatements }) => {
      const res = await dispatch(submitRoute, {
        cookies: { smvdu_token: studentToken() },
        body: submissionBody(12),
      });
      assert.equal(res.statusCode, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /already exists/);
      assert.ok(clientStatements.some(s => s.sql === 'ROLLBACK'));
      assert.ok(!clientStatements.some(s => s.sql === 'COMMIT'));
    });
  });

  test('duplicate Form-II (entry_number) submission is rejected with 409', async () => {
    await withStubbedDatabase({
      query: async () => { throw new Error('pool.query not expected'); },
      clientQuery: submitClientQuery('FORM2', 'form2'),
    }, async ({ clientStatements }) => {
      const res = await dispatch(submitRoute, {
        cookies: { smvdu_token: studentToken() },
        body: submissionBody(12),
      });
      assert.equal(res.statusCode, 409, JSON.stringify(res.body));
      assert.match(res.body.error, /already exists/);
      assert.ok(clientStatements.some(s => s.sql === 'ROLLBACK'));
      assert.ok(!clientStatements.some(s => s.sql === 'COMMIT'));
    });
  });

  test('non-schema PG errors keep their current status mapping on internship routes', async () => {
    const errors = [pgError('23505'), pgError('08006'), pgError('57014'), new Error('boom')];
    for (const err of errors) {
      const label = String(err.code ?? err.message);

      await withStubbedDatabase({
        query: async sql => {
          if (/^\s*SELECT session_year/.test(sql)) return { rows: [{ session_year: null }] };
          throw err;
        },
        clientQuery: async () => { throw new Error('client not expected'); },
      }, async () => {
        const res = await dispatch(listRoute, { cookies: { smvdu_token: coordinatorToken() } });
        assert.equal(res.statusCode, 500, `list ${label}`);
        assert.equal(res.body?.error, 'Failed to fetch Internship forms.', `list ${label}`);
      });

      await withStubbedDatabase({
        query: async () => { throw err; },
        clientQuery: async () => { throw new Error('client not expected'); },
      }, async () => {
        const res = await dispatch(activeRoute, {
          cookies: { smvdu_token: studentToken() },
          query: { type: 'Internship' },
        });
        assert.equal(res.statusCode, 500, `active ${label}`);
        assert.equal(res.body?.error, 'Failed to fetch active submission windows.', `active ${label}`);
      });

      await withStubbedDatabase({
        query: async () => { throw new Error('pool.query not expected'); },
        clientQuery: publishClientQuery({ publicationError: err }),
      }, async ({ clientStatements }) => {
        const res = await dispatch(publishRoute, {
          cookies: { smvdu_token: coordinatorToken() },
          params: { windowId: '7' },
        });
        assert.equal(res.statusCode, 500, `publish ${label}`);
        assert.equal(res.body?.error, 'Failed to publish internship form.', `publish ${label}`);
        assert.ok(clientStatements.some(s => s.sql === 'ROLLBACK'), `publish ${label}`);
        assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0, `publish ${label}`);
      });
    }
  });
});

// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Regression tests for the stabilized workflow (task 4).
// MOCKED: every block below stubs pool.query / pool.connect, so it proves handler
// logic and SQL shape only. It does NOT prove live-schema behavior. Real-PG coverage
// exists only in the env-gated server/internshipSubmissions.postgres.test.js.
// â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const getRoute = (pathname, method = 'get') => {
  const found = routeFor(pathname, method);
  assert.ok(found, `${method.toUpperCase()} ${pathname} should be registered`);
  return found;
};
const migrationPattern = new RegExp(migrationName.replace(/\./g, '\\.'));
const workflowMigrationPattern = /a pending database update must be applied by an administrator/;
const noClient = async () => { throw new Error('client not expected'); };
const noPool = async () => { throw new Error('pool.query not expected'); };
const hasSchemaMissingShape = res => {
  assert.equal(res.statusCode, 503, JSON.stringify(res.body));
  assert.equal(res.body?.code, 'SCHEMA_MIGRATION_PENDING');
  assert.match(String(res.body?.error ?? ''), /migration pending/i);
};
const hasInternshipMigrationMessage = res => {
  hasSchemaMissingShape(res);
  assert.match(res.body.error, migrationPattern);
  assert.match(res.body.error, workflowMigrationPattern);
  assert.doesNotMatch(res.body.error, /simulated postgres error|SELECT|INSERT/);
};

describe('MOCKED regression: publish idempotency', () => {
  test('duplicate publish: second request returns alreadyPublished and runs no notification INSERT', async () => {
    let published = false;
    const clientQuery = async sql => {
      if (TXN.has(sql)) return { rows: [], rowCount: 0 };
      if (/FROM public\.submission submission/.test(sql))
        return { rows: [{ submission_id: 7, year: 2026, form_type: 'FORM1' }], rowCount: 1 };
      if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (/INSERT INTO public\.internship_form_publication/.test(sql)) {
        const rowCount = published ? 0 : 1;
        published = true;
        return { rows: [], rowCount };
      }
      if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
      if (isNotificationInsert(sql)) return { rows: [{ notification_id: 1 }, { notification_id: 2 }], rowCount: 2 };
      throw new Error(`Unexpected client query: ${sql}`);
    };
    await withStubbedDatabase({ query: noPool, clientQuery }, async ({ clientStatements }) => {
      const request = () => dispatch(publishRoute, {
        cookies: { smvdu_token: coordinatorToken() }, params: { windowId: '7' },
      });
      const first = await request();
      assert.equal(first.statusCode, 200);
      assert.equal(first.body.published, true);
      assert.equal(first.body.alreadyPublished, false);
      assert.equal(first.body.notified, 2);

      const second = await request();
      assert.equal(second.statusCode, 200);
      assert.equal(second.body.published, true);
      assert.equal(second.body.alreadyPublished, true);
      assert.equal(second.body.notified, 0);
      assert.equal(second.body.notificationCount, 0);

      assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 1,
        'only the first publish may insert notifications');
      assert.equal(clientStatements.filter(s => s.sql === 'COMMIT').length, 2);
    });
  });

  test('N repeated publishes produce one notification batch and N-1 alreadyPublished responses', async () => {
    for (const repeats of [2, 3, 5]) {
      let published = false;
      await withStubbedDatabase({
        query: noPool,
        clientQuery: async sql => {
          if (TXN.has(sql)) return { rows: [], rowCount: 0 };
          if (/FROM public\.submission submission/.test(sql))
            return { rows: [{ submission_id: 9, year: 2026, form_type: 'FORM2' }], rowCount: 1 };
          if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
          if (/INSERT INTO public\.internship_form_publication/.test(sql)) {
            const rowCount = published ? 0 : 1;
            published = true;
            return { rows: [], rowCount };
          }
          if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
          if (isNotificationInsert(sql)) return { rows: [{ notification_id: 1 }], rowCount: 1 };
          throw new Error(`Unexpected client query: ${sql}`);
        },
      }, async ({ clientStatements }) => {
        const results = [];
        for (let i = 0; i < repeats; i += 1)
          results.push(await dispatch(publishRoute, {
            cookies: { smvdu_token: coordinatorToken() }, params: { windowId: '9' },
          }));
        assert.ok(results.every(r => r.statusCode === 200));
        assert.equal(results.filter(r => r.body.alreadyPublished === true).length, repeats - 1);
        assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 1);
      });
    }
  });

  test('concurrent publish: two simultaneous requests send exactly one notification batch', async () => {
    let publicationInserts = 0;
    await withStubbedDatabase({
      query: noPool,
      clientQuery: async sql => {
        if (TXN.has(sql)) return { rows: [], rowCount: 0 };
        if (/FROM public\.submission submission/.test(sql))
          return { rows: [{ submission_id: 7, year: 2026, form_type: 'FORM1' }], rowCount: 1 };
        if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
        if (/INSERT INTO public\.internship_form_publication/.test(sql)) {
          publicationInserts += 1;
          // Yield so both requests interleave; first caller wins, second sees the conflict.
          const rowCount = publicationInserts === 1 ? 1 : 0;
          await new Promise(resolve => setImmediate(resolve));
          return { rows: [], rowCount };
        }
        if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
        if (isNotificationInsert(sql)) return { rows: [{ notification_id: 1 }], rowCount: 1 };
        throw new Error(`Unexpected client query: ${sql}`);
      },
    }, async ({ clientStatements }) => {
      const request = () => dispatch(publishRoute, {
        cookies: { smvdu_token: coordinatorToken() }, params: { windowId: '7' },
      });
      const [a, b] = await Promise.all([request(), request()]);
      assert.equal(a.statusCode, 200);
      assert.equal(b.statusCode, 200);
      assert.equal(publicationInserts, 2);
      assert.deepEqual([a.body.alreadyPublished, b.body.alreadyPublished].sort(), [false, true]);
      assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 1,
        'exactly one notification batch');
    });
  });
});

describe('MOCKED regression: student visibility of internship windows', () => {
  const windows = [
    { id: 1, type: 'Internship', school: 'School of CSE', year: 2026, published: true },
    { id: 2, type: 'Internship', school: 'School of CSE', year: 2026, published: false },
    { id: 3, type: 'Internship', school: 'School of Electronics', year: 2026, published: true },
    { id: 4, type: 'Internship', school: 'School of CSE', year: 2025, published: true },
    { id: 5, type: 'Project', school: 'School of CSE', year: 2026, published: false },
    { id: 6, type: 'Project', school: 'School of CSE', year: 2026, published: true },
  ];
  // Stateful stub that applies the same predicates the SQL declares: type filter, school,
  // session year, and (only when the SQL references a publication table) publication.
  const visibilityQuery = (studentSchool, studentYear) => async (sql, values) => {
    const [type] = values;
    const requiresPublication = mentionsPublicationTable(sql);
    const requiresProjectPublication = /project_form_publication/.test(sql);
    const schoolPredicate = /professor\.school = student\.school/.test(sql);
    const yearPredicate = /student\.year = submission\.year/.test(sql);
    return {
      rows: windows.filter(w =>
        (type === null || w.type === type) &&
        (!schoolPredicate || w.school === studentSchool) &&
        (!yearPredicate || w.year === studentYear) &&
        (!requiresPublication || w.type !== 'Internship' || w.published) &&
        (!requiresProjectPublication || w.type !== 'Project' || w.published)),
    };
  };
  const studentIn = school => cookieFor({
    role: 'student', entryNumber: '24BCS090', name: 'Verified Student',
    email: 'verified.student@smvdu.ac.in', school,
  });

  test('Internship: unpublished hidden; published shown only for matching school and session year', async () => {
    await withStubbedDatabase({ query: visibilityQuery('School of CSE', 2026), clientQuery: noClient }, async ({ poolStatements }) => {
      const res = await dispatch(activeRoute, {
        cookies: { smvdu_token: studentIn('School of CSE') }, query: { type: 'Internship' },
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body.data.map(row => row.id), [1]);
      const { sql, values } = poolStatements[0];
      assert.match(sql, /submission\.type <> 'Internship' OR EXISTS/);
      assert.match(sql, /publication\.submission_id = submission\.submission_id/);
      assert.match(sql, /professor\.school = student\.school/);
      assert.match(sql, /student\.year = submission\.year/);
      assert.deepEqual(values, ['Internship', '24BCS090', false]);
    });
  });

  test('Internship: a student of another school or session sees none of the CSE 2026 windows', async () => {
    for (const [school, year] of [['School of Electronics', 2025], ['School of Management', 2026], ['School of CSE', 2027]]) {
      await withStubbedDatabase({ query: visibilityQuery(school, year), clientQuery: noClient }, async () => {
        const res = await dispatch(activeRoute, {
          cookies: { smvdu_token: studentIn(school) }, query: { type: 'Internship' },
        });
        assert.equal(res.statusCode, 200);
        assert.ok(res.body.data.every(row => windows.find(w => w.id === row.id).school === school),
          `${school}/${year}`);
        assert.ok(!res.body.data.some(row => row.id === 2), 'unpublished window must stay hidden');
      });
    }
  });

  test('Project: query requires project_form_publication and unpublished windows stay hidden', async () => {
    await withStubbedDatabase({ query: visibilityQuery('School of CSE', 2026), clientQuery: noClient }, async ({ poolStatements }) => {
      const res = await dispatch(activeRoute, {
        cookies: { smvdu_token: studentIn('School of CSE') }, query: { type: 'Project' },
      });
      assert.equal(res.statusCode, 200);
      assert.deepEqual(res.body.data.map(row => row.id), [6]);
      assert.match(poolStatements[0].sql, /project_form_publication/);
      assert.match(poolStatements[0].sql, /publication\.submission_id = submission\.submission_id/);
      assert.ok(!mentionsPublicationTable(poolStatements[0].sql), 'Project query must not use the Internship table');
      assert.match(poolStatements[0].sql, /professor\.school = student\.school/);
      assert.match(poolStatements[0].sql, /student\.year = submission\.year/);
    });
  });
});
describe('MOCKED regression: publication notification idempotency', () => {
  test('notification INSERT uses event key INTERNSHIP_FORM_PUBLISHED:<windowId> with ON CONFLICT DO NOTHING', async () => {
    for (const windowId of [7, 42, 1001]) {
      await withStubbedDatabase({
        query: noPool,
        clientQuery: async sql => {
          if (TXN.has(sql)) return { rows: [], rowCount: 0 };
          if (/FROM public\.submission submission/.test(sql))
            return { rows: [{ submission_id: windowId, year: 2026, form_type: 'FORM1' }], rowCount: 1 };
          if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
          if (/INSERT INTO public\.internship_form_publication/.test(sql)) return { rows: [], rowCount: 1 };
          if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
          if (isNotificationInsert(sql)) return { rows: [], rowCount: 0 };
          throw new Error(`Unexpected client query: ${sql}`);
        },
      }, async ({ clientStatements }) => {
        const res = await dispatch(publishRoute, {
          cookies: { smvdu_token: coordinatorToken() }, params: { windowId: String(windowId) },
        });
        assert.equal(res.statusCode, 200);
        const inserts = clientStatements.filter(s => isNotificationInsert(s.sql));
        assert.equal(inserts.length, 1);
        assert.match(inserts[0].sql, /ON CONFLICT \(recipient_student_entry_number, event_key\)/);
        assert.match(inserts[0].sql, /DO NOTHING/);
        assert.ok(inserts[0].values.includes(`INTERNSHIP_FORM_PUBLISHED:${windowId}`));
      });
    }
  });

  test('/student/notifications returns exactly one entry per publication for the recipient after repeated publishes', async () => {
    // Stateful notification store emulating uq_notifications_student_event.
    const store = [];
    const students = ['24BCS090', '24BCS091'];
    let publishedWindows = new Set();
    const clientQuery = windowId => async (sql, values) => {
      if (TXN.has(sql)) return { rows: [], rowCount: 0 };
      if (/FROM public\.submission submission/.test(sql))
        return { rows: [{ submission_id: windowId, year: 2026, form_type: 'FORM1' }], rowCount: 1 };
      if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }], rowCount: 1 };
      if (/INSERT INTO public\.internship_form_publication/.test(sql)) {
        const fresh = !publishedWindows.has(windowId);
        publishedWindows.add(windowId);
        return { rows: [], rowCount: fresh ? 1 : 0 };
      }
      if (/COUNT\(\*\)::int AS eligible/.test(sql)) return { rows: [{ eligible: 2 }], rowCount: 1 };
      if (isNotificationInsert(sql)) {
        const eventKey = values.find(v => typeof v === 'string' && v.startsWith('INTERNSHIP_FORM_PUBLISHED:'));
        const inserted = [];
        for (const entry of students) {
          if (store.some(n => n.recipient === entry && n.eventKey === eventKey)) continue; // ON CONFLICT DO NOTHING
          const notification = {
            id: store.length + 1, recipient: entry, eventKey,
            notification_type: 'FORM_PUBLISHED', title: values[0], message: values[1],
          };
          store.push(notification);
          inserted.push({ notification_id: notification.id });
        }
        return { rows: inserted, rowCount: inserted.length };
      }
      throw new Error(`Unexpected client query: ${sql}`);
    };

    for (const windowId of [7, 8]) {
      await withStubbedDatabase({ query: noPool, clientQuery: clientQuery(windowId) }, async () => {
        for (let i = 0; i < 3; i += 1)
          await dispatch(publishRoute, { cookies: { smvdu_token: coordinatorToken() }, params: { windowId: String(windowId) } });
      });
    }
    assert.equal(store.length, 4, 'two windows x two students, regardless of repeated publishes');

    const notificationsRoute = getRoute('/student/notifications');
    await withStubbedDatabase({
      query: async (sql, values) => {
        assert.match(sql, /recipient_student_entry_number = \$1/);
        return { rows: store.filter(n => n.recipient === values[0]).map(n => ({
          id: n.id, notification_type: n.notification_type, title: n.title, message: n.message,
        })) };
      },
      clientQuery: noClient,
    }, async () => {
      const res = await dispatch(notificationsRoute, { cookies: { smvdu_token: studentToken() } });
      assert.equal(res.statusCode, 200);
      assert.equal(res.body.data.length, 2, 'one notification per publication for this recipient');
      assert.ok(res.body.data.every(n => n.notification_type === 'FORM_PUBLISHED'));
      assert.equal(new Set(res.body.data.map(n => n.id)).size, 2);
    });
    publishedWindows = new Set();
  });
});

describe('MOCKED regression: schema-missing mapping', () => {
  const schemaCodes = ['42P01', '42703'];

  test('internship list, active (Internship), and publish return 503 with migration name for 42P01 and 42703', async () => {
    for (const code of schemaCodes) {
      await withStubbedDatabase({
        query: async sql => {
          if (/^\s*SELECT session_year/.test(sql)) return { rows: [{ session_year: null }] };
          throw pgError(code);
        },
        clientQuery: noClient,
      }, async () => {
        hasInternshipMigrationMessage(await dispatch(listRoute, { cookies: { smvdu_token: coordinatorToken() } }));
        hasInternshipMigrationMessage(await dispatch(activeRoute, {
          cookies: { smvdu_token: studentToken() }, query: { type: 'Internship' },
        }));
      });
      await withStubbedDatabase({
        query: noPool,
        clientQuery: publishClientQuery({ publicationError: pgError(code) }),
      }, async ({ clientStatements }) => {
        hasInternshipMigrationMessage(await dispatch(publishRoute, {
          cookies: { smvdu_token: coordinatorToken() }, params: { windowId: '7' },
        }));
        assert.ok(clientStatements.some(s => s.sql === 'ROLLBACK'));
        assert.equal(clientStatements.filter(s => isNotificationInsert(s.sql)).length, 0);
      });
    }
  });

  test('/student/internship-submissions and coordinator /internship-submissions map schema errors to 503', async () => {
    const coordinatorListRoute = getRoute('/internship-submissions');
    for (const code of schemaCodes) {
      await withStubbedDatabase({
        query: async sql => {
          if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }] };
          throw pgError(code);
        },
        clientQuery: noClient,
      }, async () => {
        hasInternshipMigrationMessage(await dispatch(studentSubmissionsRoute, { cookies: { smvdu_token: studentToken() } }));
        hasInternshipMigrationMessage(await dispatch(coordinatorListRoute, {
          cookies: { smvdu_token: coordinatorToken() }, query: { year: '2026' },
        }));
      });
    }
  });

  test('POST /internship-submission-form (Form-II) maps schema errors to 503 and does not claim a save', async () => {
    for (const code of schemaCodes) {
      await withStubbedDatabase({
        query: noPool,
        clientQuery: async sql => {
          if (TXN.has(sql)) return { rows: [], rowCount: 0 };
          throw pgError(code); // publication join on the window lookup
        },
      }, async ({ clientStatements }) => {
        const res = await dispatch(submitRoute, {
          cookies: { smvdu_token: studentToken() },
          body: {
            window_id: '12', year: '2026', mode: 'ONLINE',
            internship_area: 'Artificial Intelligence', title_of_work: 'Research Project',
            description: 'Test submission', location: 'Test Lab',
            start_date: '2026-01-01', end_date: '2026-03-01', github_link: '',
          },
        });
        hasInternshipMigrationMessage(res);
        assert.ok(clientStatements.some(s => s.sql === 'ROLLBACK'));
      });
    }
  });

  test('other error codes keep their existing statuses', async () => {
    for (const err of [pgError('23505'), pgError('08006'), new Error('boom')]) {
      await withStubbedDatabase({ query: async () => { throw err; }, clientQuery: noClient }, async () => {
        const student = await dispatch(studentSubmissionsRoute, { cookies: { smvdu_token: studentToken() } });
        assert.equal(student.statusCode, 500);
        assert.equal(student.body.error, 'Failed to fetch your internship submissions.');
        assert.notEqual(student.body.code, 'SCHEMA_MIGRATION_PENDING');
      });
    }
  });

  test('best-projects routes return 503 on 42P01/42703 and keep 500 for other errors', async () => {
    const coordinatorProject = cookieFor({
      role: 'professor', professorId: 'PROF-020', school: 'School of CSE',
      roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_TEAMS'],
    });
    const getBest = getRoute('/project-mentor/:sessionYear/best-projects', 'get');
    const putBest = getRoute('/project-mentor/:sessionYear/best-projects', 'put');
    const studentBest = getRoute('/student/best-projects');
    for (const code of [...schemaCodes, '08006']) {
      const expectPending = schemaCodes.includes(code);
      const check = res => {
        if (expectPending) {
          assert.equal(res.statusCode, 503, JSON.stringify(res.body));
          assert.equal(res.body?.code, 'SCHEMA_MIGRATION_PENDING');
          assert.match(res.body.error, /administrator must apply a pending database update/);
          assert.doesNotMatch(res.body.error, /\.sql|\d{8}_\d{3}/);
        } else {
          assert.equal(res.statusCode, 500);
          assert.equal(res.body.error, 'Best Project request failed.');
        }
      };
      await withStubbedDatabase({
        query: async sql => {
          if (/FROM public\.professor_role_assignments/.test(sql)) return { rows: [{ '?column?': 1 }] };
          throw pgError(code);
        },
        clientQuery: async sql => {
          if (TXN.has(sql) || /pg_advisory_xact_lock/.test(sql)) return { rows: [], rowCount: 0 };
          throw pgError(code);
        },
      }, async () => {
        check(await dispatch(getBest, { cookies: { smvdu_token: coordinatorProject }, params: { sessionYear: '2026' } }));
        check(await dispatch(putBest, {
          cookies: { smvdu_token: coordinatorProject }, params: { sessionYear: '2026' }, body: { teamIds: [] },
        }));
        check(await dispatch(studentBest, { cookies: { smvdu_token: studentToken() } }));
      });
    }
  });

  test('GET /panel-allocations/project/:year returns 503 on 42P01/42703; other errors stay 500', async () => {
    const panelRoute = getRoute('/panel-allocations/:kind/:year');
    for (const code of [...schemaCodes, '08006']) {
      await withStubbedDatabase({ query: async () => { throw pgError(code); }, clientQuery: noClient }, async () => {
        const res = await dispatch(panelRoute, {
          cookies: { smvdu_token: studentToken() }, params: { kind: 'project', year: '2026' },
        });
        if (schemaCodes.includes(code)) {
          hasSchemaMissingShape(res);
          assert.match(res.body.error, /a pending database update must be applied by an administrator/);
        } else {
          assert.equal(res.statusCode, 500);
          assert.equal(res.body.error, 'Failed to load finalized panel allocations.');
        }
      });
    }
  });
});

describe('MOCKED regression: Form-II SQL matches the live schema', () => {
  const form2Forbidden = sql => /form2\.submission_id|internship_submission\.submission_id|window_id/.test(sql);

  test('/student/internship-submissions selects no form2 submission_id or window_id', async () => {
    await withStubbedDatabase({ query: async () => ({ rows: [] }), clientQuery: noClient }, async ({ poolStatements }) => {
      const res = await dispatch(studentSubmissionsRoute, { cookies: { smvdu_token: studentToken() } });
      assert.equal(res.statusCode, 200);
      assert.equal(poolStatements.length, 1);
      const sql = poolStatements[0].sql;
      assert.ok(!form2Forbidden(sql), 'form2 must not use submission_id or window_id');
      assert.match(sql, /form2\.session_year AS submission_id/, 'identifier is derived from session_year');
      assert.deepEqual(poolStatements[0].values, ['24BCS090']);
    });
  });

  test('certificate route looks up form2 by session_year and entry_number for student and staff', async () => {
    const certificateRoute = getRoute('/internship-submissions/:submissionId/certificate');
    await withStubbedDatabase({ query: async () => ({ rows: [] }), clientQuery: noClient }, async ({ poolStatements }) => {
      const student = await dispatch(certificateRoute, {
        cookies: { smvdu_token: studentToken() }, params: { submissionId: '2026' }, query: {},
      });
      assert.equal(student.statusCode, 404);
      const staff = await dispatch(certificateRoute, {
        cookies: { smvdu_token: coordinatorToken() }, params: { submissionId: '2026' },
        query: { entry_number: '24BCS090' },
      });
      assert.equal(staff.statusCode, 404);
      assert.equal(poolStatements.length, 2);
      for (const { sql } of poolStatements) {
        assert.match(sql, /internship_submission_form2/);
        assert.match(sql, /session_year = \$1/);
        assert.ok(!/submission_id/.test(sql.replace(/\$\d/g, '')) && !form2Forbidden(sql), sql);
      }
      assert.deepEqual(poolStatements[0].values, [2026, '24BCS090']);
      assert.equal(poolStatements[1].values[3], '24BCS090');
    });
  });

  test('MOCKED: staff certificate SQL compares VARCHAR role session_year as text and keeps authorization predicates', async () => {
    const certificateRoute = getRoute('/internship-submissions/:submissionId/certificate');
    await withStubbedDatabase({ query: async () => ({ rows: [] }), clientQuery: noClient }, async ({ poolStatements }) => {
      const staff = await dispatch(certificateRoute, {
        cookies: { smvdu_token: coordinatorToken() }, params: { submissionId: '2026' },
        query: { entry_number: '24BCS090' },
      });
      assert.equal(staff.statusCode, 404);
      assert.equal(poolStatements.length, 1);
      const sql = poolStatements[0].sql.replace(/\s+/g, ' ');
      assert.match(sql, /assignment\.session_year = internship_submission\.session_year::text/);
      assert.ok(!/assignment\.session_year = internship_submission\.session_year(?!::text)/.test(sql), sql);
      assert.match(sql, /assignment\.session_year IS NULL OR/);
      assert.match(sql, /assignment\.professor_id = \$2/);
      assert.match(sql, /assignment\.school = \$3/);
      assert.match(sql, /assignment\.role_code = 'INTERNSHIP_COORDINATOR'/);
      assert.match(sql, /assignment\.is_active = TRUE/);
      assert.match(sql, /student\.school = \$3/);
      assert.match(sql, /internship_submission\.session_year = \$1/);
      assert.match(sql, /internship_submission\.entry_number = \$4/);
      assert.deepEqual(poolStatements[0].values, [2026, 'PROF-017', 'School of CSE', '24BCS090']);
    });
  });

  test('Form-II INSERT uses live columns only and RETURNING entry_number, session_year', async () => {
    const inserts = [];
    await withStubbedDatabase({
      query: noPool,
      clientQuery: async (sql, values) => {
        if (TXN.has(sql)) return { rows: [], rowCount: 0 };
        if (/SELECT submission\.submission_id/.test(sql))
          return { rows: [{ submission_id: 12, year: 2026, form_type: 'FORM2', school: 'School of CSE' }] };
        if (/FROM public\.student_login/.test(sql))
          return { rows: [{
            entry_number: '24BCS090', name: 'Database Student',
            college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026,
          }] };
        if (/FROM public\.internship_submission_form1/.test(sql)) return { rows: [{ '?column?': 1 }] };
        if (/FROM public\.internship_submission_form2/.test(sql)) return { rows: [] };
        if (/INSERT INTO public\.internship_submission_form2/.test(sql)) {
          inserts.push({ sql, values });
          return { rows: [{ entry_number: '24BCS090', session_year: 2026 }], rowCount: 1 };
        }
        throw new Error(`Unexpected client query: ${sql}`);
      },
    }, async () => {
      const res = await dispatch(submitRoute, {
        cookies: { smvdu_token: studentToken() },
        body: {
          window_id: '12', year: '2026', mode: 'ONLINE',
          internship_area: 'Artificial Intelligence', title_of_work: 'Research Project',
          description: 'Test submission', location: 'Test Lab',
          start_date: '2026-01-01', end_date: '2026-03-01', github_link: '',
        },
      });
      assert.equal(res.statusCode, 201, JSON.stringify(res.body));
      assert.equal(res.body.certificate_url, '/api/internship-submissions/2026/certificate');
      assert.equal(inserts.length, 1);
      assert.match(inserts[0].sql, /window_id/);
      assert.match(inserts[0].sql, /RETURNING entry_number, session_year/);
    });
  });

  test('coordinator submissions query and attendance/marksheet CSV queries avoid form2 submission_id/window_id', async () => {
    const coordinatorListRoute = getRoute('/internship-submissions');
    const csvTargets = [
      ['/internship-attendance', 'DOWNLOAD_INTERNSHIP_ATTENDANCE'],
      ['/internship-marksheet', 'DOWNLOAD_INTERNSHIP_MARKSHEET'],
    ];
    await withStubbedDatabase({
      query: async sql => /FROM public\.professor_role_assignments/.test(sql)
        ? { rows: [{ '?column?': 1 }] }
        : { rows: [{ entry_number: '24BCS090', name: 'A Student', title_of_work: 'Work' }] },
      clientQuery: noClient,
    }, async ({ poolStatements }) => {
      const list = await dispatch(coordinatorListRoute, {
        cookies: { smvdu_token: coordinatorToken() }, query: { year: '2026' },
      });
      assert.equal(list.statusCode, 200);
      for (const [pathname, permission] of csvTargets) {
        const csvToken = cookieFor({
          role: 'professor', professorId: 'PROF-017', school: 'School of CSE',
          roles: ['INTERNSHIP_COORDINATOR'], permissions: [permission],
        });
        const res = await dispatch(getRoute(pathname), { cookies: { smvdu_token: csvToken }, query: { year: '2026' } });
        assert.equal(res.statusCode, 200, `${pathname} ${JSON.stringify(res.body)}`);
        assert.equal(res.headers['x-export-row-count'], '1');
      }
      const form2Queries = poolStatements.filter(s => /internship_submission_form2/.test(s.sql));
      assert.equal(form2Queries.length, 3);
      for (const { sql } of form2Queries) {
        assert.ok(!form2Forbidden(sql), sql);
        assert.match(sql, /session_year = \$1/);
      }
    });
  });
});
