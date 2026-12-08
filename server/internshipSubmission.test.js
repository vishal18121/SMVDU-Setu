import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { PassThrough, Readable, Writable } from 'node:stream';
import test, { after, beforeEach } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import {
  readPositiveIntegerSetting,
  releaseCertificateUploadAdmission,
} from './certificateUploadAdmission.js';

const testSecret = 'internship-submission-route-test-secret';
const testPdfBytes = Buffer.from('%PDF-1.7\nsynthetic certificate');
const originalCwd = process.cwd();
const originalPrivateStorageDir = process.env.SMVDU_PRIVATE_STORAGE_DIR;
const capacityConfigurationNames = [
  'SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES',
  'SMVDU_CERTIFICATE_STORAGE_MIN_FREE_BYTES',
  'SMVDU_CERTIFICATE_STORAGE_SAMPLE_INTERVAL_MS',
  'SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS',
  'SMVDU_CERTIFICATE_STORAGE_ORPHAN_GRACE_MS',
];
const originalCapacityConfiguration = Object.fromEntries(
  capacityConfigurationNames.map(name => [name, process.env[name]]),
);
const originalStatfs = fs.promises.statfs;
const uploadConfigurationNames = [
  'SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT',
  'SMVDU_CERTIFICATE_UPLOAD_MAX_QUEUE',
  'SMVDU_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS',
  'SMVDU_CERTIFICATE_UPLOAD_RATE_LIMIT',
  'SMVDU_CERTIFICATE_UPLOAD_RATE_WINDOW_MS',
];
const originalUploadConfiguration = Object.fromEntries(
  uploadConfigurationNames.map(name => [name, process.env[name]]),
);
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-internship-submission-test-'));
process.chdir(testRoot);

process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'internship_submission_route_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testRoot, 'private-certificates');
process.env.SMVDU_CERTIFICATE_UPLOAD_MAX_CONCURRENT = '3';
process.env.SMVDU_CERTIFICATE_UPLOAD_MAX_QUEUE = '2';
process.env.SMVDU_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS = '400';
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
let CERTIFICATE_MULTIPART_LIMITS;
let pool;
let isAllowedCertificateFile;
let certificateStorage;
let certificateStorageCapacity;
let studentCertificateUploadLimiter;
let certificateUploadAdmissionMiddleware;

after(async () => {
  let storageDrained = !certificateStorageCapacity;
  try {
    await certificateStorageCapacity?.stop();
    storageDrained = true;
  } finally {
    try {
      await pool?.end();
    } finally {
      fs.promises.statfs = originalStatfs;
      process.chdir(originalCwd);
      if (originalPrivateStorageDir === undefined) delete process.env.SMVDU_PRIVATE_STORAGE_DIR;
      else process.env.SMVDU_PRIVATE_STORAGE_DIR = originalPrivateStorageDir;
      for (const name of uploadConfigurationNames) {
        if (originalUploadConfiguration[name] === undefined) delete process.env[name];
        else process.env[name] = originalUploadConfiguration[name];
      }
      for (const name of capacityConfigurationNames) {
        if (originalCapacityConfiguration[name] === undefined) delete process.env[name];
        else process.env[name] = originalCapacityConfiguration[name];
      }
      if (storageDrained) fs.rmSync(testRoot, { recursive: true, force: true });
    }
  }
});

try {
  ({
    app,
    CERTIFICATE_MULTIPART_LIMITS,
    isAllowedCertificateFile,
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
const objectDir = path.join(testRoot, 'private-certificates', 'objects');
const routeFor = (pathname, method) => app.router.stack
  .map(layer => layer.route)
  .find(candidate => candidate?.path === pathname && candidate.methods[method]);
const route = routeFor('/internship-submission-form', 'post');
assert.ok(route, 'internship submission POST route should be registered');
const routeLayers = route.stack;
const routeHandlers = routeLayers.map(layer => layer.handle);
const middlewareNames = routeHandlers.map(handler => handler.name);
assert.deepEqual(middlewareNames, [
  'requireAuth',
  'requireStudent',
  'requireStudentIdentity',
  'studentCertificateUploadLimiter',
  'certificateUploadAdmissionMiddleware',
  'certificateStorageCapacityAdmission',
  'multerMiddleware',
  '',
], 'route middleware must be registered in the required order');
const submissionHandler = routeHandlers[routeHandlers.length - 1];
assert.equal(submissionHandler.constructor.name, 'AsyncFunction', 'final route handler should be the async submission handler');
const multerLayer = routeLayers.find(layer => layer.handle.name === 'multerMiddleware');
assert.ok(multerLayer, 'registered certificate Multer middleware should be identifiable');
let multerInvocationCount = 0;
const productionMulterMiddleware = multerLayer.handle;
multerLayer.handle = (req, res, next) => {
  multerInvocationCount += 1;
  if (req.useActualMulter) return productionMulterMiddleware(req, res, next);
  if (req.holdAdmissionForTest) return;
  if (!req.testFile) {
    req.file = null;
    return next();
  }
  const content = req.testFile.content ?? testPdfBytes;
  const filename = certificateStorage.createStagingName();
  req.certificateStagingName = filename;
  certificateStorageCapacity.trackFile(req.certificateStorageReservation, 'staging', filename);
  fs.writeFileSync(path.join(uploadDir, filename), content);
  req.file = {
    filename,
    originalname: req.testFile.originalname ?? 'certificate.pdf',
    mimetype: req.testFile.mimetype ?? 'application/pdf',
    size: content.length,
  };
  return next();
};

await certificateStorageCapacity.initialize();
assert.equal(certificateStorageCapacity.getMetrics().inventoryReady, true,
  'temporary storage inventory must be ready before route tests begin');

beforeEach(() => {
  studentCertificateUploadLimiter.reset();
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0, 'all prior upload permits must have been released');
  assert.equal(certificateStorageCapacity.getMetrics().activeUploads, 0, 'all prior storage reservations must have been finalized');
});

function studentCookie(overrides = {}) {
  const token = jwt.sign({
    role: 'student',
    entryNumber: '24BCS090',
    name: 'Verified Student',
    email: 'verified.student@smvdu.ac.in',
    school: 'School of CSE',
    ...overrides,
  }, testSecret, { expiresIn: '5m' });
  return `smvdu_token=${token}`;
}

function coordinatorCookie(overrides = {}) {
  const token = jwt.sign({
    role: 'professor',
    professorId: 'PROF-017',
    school: 'School of CSE',
    roles: ['INTERNSHIP_COORDINATOR'],
    permissions: ['MANAGE_INTERNSHIP_SUBMISSIONS'],
    ...overrides,
  }, testSecret, { expiresIn: '5m' });
  return `smvdu_token=${token}`;
}

function submissionRequest({
  cookie = studentCookie(),
  body = {},
  testFile = { originalname: 'certificate.pdf', mimetype: 'application/pdf', content: testPdfBytes },
  holdAdmissionForTest = false,
} = {}) {
  return {
    cookies: cookie ? { smvdu_token: cookie.slice('smvdu_token='.length) } : {},
    user: undefined,
    testFile,
    holdAdmissionForTest,
    body: {
      window_id: '12',
      year: '2026',
      mode: 'ONLINE',
      internship_area: 'Artificial Intelligence',
      title_of_work: 'Research Project',
      description: 'Test submission',
      location: 'Test Lab',
      start_date: '2026-01-01',
      end_date: '2026-03-01',
      github_link: '',
      ...body,
    },
  };
}

function multipartRequest({ cookie = studentCookie(), fields = [], files = [] } = {}) {
  const boundary = 'smvdu-certificate-upload-test-boundary';
  const chunks = [];
  for (const [name, value] of fields) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n`),
      Buffer.from(value),
      Buffer.from('\r\n'),
    );
  }
  for (const file of files) {
    chunks.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName ?? 'certificate_image'}"; filename="${file.filename ?? 'certificate.pdf'}"\r\nContent-Type: ${file.mimeType ?? 'application/pdf'}\r\n\r\n`),
      Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content ?? testPdfBytes),
      Buffer.from('\r\n'),
    );
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  const payload = Buffer.concat(chunks);
  const req = Readable.from([payload]);
  req.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'content-length': String(payload.length),
  };
  req.cookies = cookie ? { smvdu_token: cookie.slice('smvdu_token='.length) } : {};
  req.useActualMulter = true;
  req.params = {};
  req.query = {};
  return req;
}

function uploadedFiles() {
  return fs.readdirSync(uploadDir).sort();
}

function storedObjects() {
  return fs.readdirSync(objectDir).sort();
}

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    send(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
    clearCookie() {},
  };
}

function streamResponseRecorder({ stallWrites = false } = {}) {
  const chunks = [];
  let signalWriteStarted;
  const writeStarted = new Promise(resolve => { signalWriteStarted = resolve; });
  const response = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk));
      response.headersSent = true;
      signalWriteStarted();
      if (!stallWrites) callback();
    },
  });
  response.statusCode = 200;
  response.body = undefined;
  response.headers = {};
  response.headersSent = false;
  response.status = function (code) { this.statusCode = code; return this; };
  response.json = function (body) { this.body = body; this.end(); return this; };
  response.setHeader = function (name, value) { this.headers[name.toLowerCase()] = String(value); };
  response.content = () => Buffer.concat(chunks);
  response.writeStarted = writeStarted;
  return response;
}

async function dispatchHandlers(handlers, req, res) {
  for (const middleware of handlers) {
    let continued = false;
    let nextError;
    const result = middleware(req, res, error => {
      continued = true;
      nextError = error;
    });
    if (result && typeof result.then === 'function') await result;
    if (nextError) {
      if (res.headersSent) return false;
      throw nextError;
    }
    if (!continued) return false;
  }
  return true;
}

async function dispatchRegisteredRoute(req, res) {
  return dispatchHandlers(routeLayers.map(layer => layer.handle), req, res);
}

const coordinatorRoute = routeFor('/internship-submissions', 'get');
assert.ok(coordinatorRoute, 'internship coordinator submissions route should be registered');
const internshipAttendanceRoute = routeFor('/internship-attendance', 'get');
const internshipMarksheetRoute = routeFor('/internship-marksheet', 'get');
assert.ok(internshipAttendanceRoute, 'internship attendance CSV route should be registered');
assert.ok(internshipMarksheetRoute, 'internship marksheet CSV route should be registered');
const certificateRoute = routeFor('/internship-submissions/:submissionId/certificate', 'get');
assert.ok(certificateRoute, 'authenticated certificate retrieval route should be registered');

async function dispatchCoordinatorRoute({ cookie = coordinatorCookie(), query = {} } = {}) {
  const res = responseRecorder();
  const req = {
    cookies: cookie ? { smvdu_token: cookie.slice('smvdu_token='.length) } : {},
    user: undefined,
    query,
  };
  await dispatchHandlers(coordinatorRoute.stack.map(layer => layer.handle), req, res);
  return res;
}

async function dispatchCertificateRoute({ cookie = studentCookie(), submissionId = '101', query = {}, response = streamResponseRecorder() } = {}) {
  const res = response;
  const req = {
    cookies: cookie ? { smvdu_token: cookie.slice('smvdu_token='.length) } : {},
    user: undefined,
    params: { submissionId },
    query,
  };
  await dispatchHandlers(certificateRoute.stack.map(layer => layer.handle), req, res);
  return res;
}

async function createStoredTestCertificate(content = testPdfBytes) {
  const file = {
    filename: certificateStorage.createStagingName(),
    originalname: 'certificate.pdf',
    mimetype: 'application/pdf',
    size: content.length,
  };
  fs.writeFileSync(path.join(uploadDir, file.filename), content);
  await certificateStorage.validateStagedFile(file);
  return certificateStorage.promoteStagedFile(file.filename);
}

async function withMockedCoordinatorQueries(run, {
  assignmentRows = [{
    professor_id: 'PROF-017', school: 'School of CSE',
    role_code: 'INTERNSHIP_COORDINATOR', is_active: true,
    session_year: new Date().getFullYear(),
  }],
  submissionRows = [],
} = {}) {
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (query, values) => {
    statements.push({ query, values });
    if (query.includes('FROM public.professor_role_assignments')) {
      const [professorId, school, year] = values;
      return { rows: assignmentRows.filter(assignment =>
        assignment.professor_id === professorId &&
        assignment.school === school &&
        assignment.role_code === 'INTERNSHIP_COORDINATOR' &&
        assignment.is_active === true &&
        (assignment.session_year === null || Number(assignment.session_year) === year)) };
    }
    if (query.includes('FROM public.internship_submission')) return { rows: submissionRows };
    throw new Error(`Unexpected database query in coordinator test: ${query}`);
  };
  try {
    await run(statements);
  } finally {
    pool.query = originalQuery;
  }
}

async function withMockedSubmissionDatabase(run, {
  windowYear = 2026,
  formType = 'FORM2',
  windowPublished = true,
  studentRows = [{
    entry_number: '24BCS090', name: 'Database Student',
    college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026,
  }],
  form1Rows = [{ '?column?': 1 }],
  form2Rows = [],
  insertError = null,
  commitError = null,
  rollbackError = null,
} = {}) {
  const originalConnect = pool.connect;
  const inserts = [];
  const statements = [];
  let releaseError;
  const client = {
    async query(query, values) {
      statements.push({ query, values });
      if (query === 'BEGIN') return { rows: [], rowCount: 0 };
      if (query === 'ROLLBACK') {
        if (rollbackError) throw rollbackError;
        return { rows: [], rowCount: 0 };
      }
      if (query === 'COMMIT') {
        if (commitError) throw commitError;
        return { rows: [], rowCount: 0 };
      }
      if (query.includes('SELECT submission.submission_id'))
        return { rows: windowPublished ? [{ submission_id: 12, year: windowYear, form_type: formType, school: 'School of CSE' }] : [] };
      if (query.includes('FROM public.student_login')) return { rows: studentRows };
      if (query.includes('FROM public.internship_submission_form1')) return { rows: form1Rows };
      if (query.includes('FROM public.internship_submission_form2')) return { rows: form2Rows };
      if (query.includes('INSERT INTO public.internship_submission_form')) {
        if (insertError) throw insertError;
        inserts.push({ query, values });
        return { rows: [{ entry_number: '24BCS090', session_year: 2026 }], rowCount: 1 };
      }
      throw new Error(`Unexpected database query in test: ${query}`);
    },
    release(error) { releaseError = error; },
  };
  pool.connect = async () => client;
  try {
    await run({ inserts, statements, get releaseError() { return releaseError; } });
  } finally {
    pool.connect = originalConnect;
  }
}

async function submit(req, options) {
  const res = responseRecorder();
  let result;
  const claims = req.cookies?.smvdu_token ? jwt.verify(req.cookies.smvdu_token, testSecret) : {};
  await withMockedSubmissionDatabase(async database => {
    result = database;
    await dispatchRegisteredRoute(req, res);
  }, {
    ...options,
    studentRows: options?.studentRows ?? [{
      entry_number: claims.entryNumber ?? '24BCS090',
      name: 'Database Student', college_email: 'student@smvdu.ac.in',
      school: 'School of CSE', year: options?.windowYear ?? 2026,
    }],
  });
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0, 'submission completion releases its admission permit');
  return { res, ...result };
}

test('validates positive integer upload configuration settings', () => {
  assert.equal(readPositiveIntegerSetting('LIMIT', 5, {}), 5);
  assert.equal(readPositiveIntegerSetting('LIMIT', 7, { LIMIT: '12' }), 12);
  for (const value of ['', '0', '-1', '1.5', 'abc', '9007199254740992'])
    assert.throws(() => readPositiveIntegerSetting('LIMIT', 5, { LIMIT: value }), /positive (?:safe )?integer/i);
  assert.deepEqual(CERTIFICATE_MULTIPART_LIMITS, {
    fileSize: 10 * 1024 * 1024,
    files: 1,
    fields: 14,
    parts: 14,
    fieldSize: 1024 * 1024,
    fieldNameSize: 100,
  });
});

function internshipExportRequest(permission, { cookie = null, year = '2026', overrides = {} } = {}) {
  const token = jwt.sign({
    role: 'professor', professorId: 'PROF-017', school: 'School of CSE',
    roles: ['INTERNSHIP_COORDINATOR'], permissions: [permission], ...overrides,
  }, testSecret, { expiresIn: '5m' });
  return {
    cookies: { smvdu_token: cookie ?? token },
    query: { year }, user: undefined,
  };
}

for (const [label, route, permission, lastHeader] of [
  ['attendance', internshipAttendanceRoute, 'DOWNLOAD_INTERNSHIP_ATTENDANCE', 'Sign'],
  ['marksheet', internshipMarksheetRoute, 'DOWNLOAD_INTERNSHIP_MARKSHEET', 'Marks'],
]) {
  test(`internship ${label} CSV is year/school scoped and preserves its exact columns`, async () => {
    const calls = [];
    const originalQuery = pool.query;
    pool.query = async (sql, values) => {
      calls.push({ sql, values });
      if (sql.includes('FROM public.professor_role_assignments')) return { rows: [{ ok: 1 }] };
      assert.match(sql, /submission\.session_year\s*=\s*\$1\s+AND EXISTS \([\s\S]*?FROM public\.student_login student[\s\S]*?upper\(btrim\(student\.entry_number\)\)[\s\S]*?student\.school\s*=\s*\$2/);
      assert.doesNotMatch(sql, /status/i, 'all authorized internship submissions are included regardless of status');
      assert.deepEqual(values, [2026, 'School of CSE']);
      return { rows: [{ entry_number: '24BCS101', name: 'Étudiant, "One" ☕', title_of_work: 'Research,\r\n"Area" — Δ' }] };
    };
    try {
      const res = responseRecorder();
      await dispatchHandlers(route.stack.map(layer => layer.handle), internshipExportRequest(permission), res);
      const expectedHeader = `S.No,Entry Number,Name,title_of_work,${lastHeader}\r\n`;
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['content-type'], 'text/csv; charset=utf-8');
      assert.equal(res.headers['content-disposition'], `attachment; filename="internship-${label}-2026.csv"`);
      assert.equal(res.headers['x-export-row-count'], '1');
      assert.equal(res.body, `${expectedHeader}1,24BCS101,"Étudiant, ""One"" ☕","Research,\r\n""Area"" — Δ",\r\n`);
      assert.equal(calls.length, 2, 'assignment validation precedes the scoped export query');
    } finally {
      pool.query = originalQuery;
    }
  });
}

test('internship CSV export rejects unauthorized callers before any query', async () => {
  const originalQuery = pool.query;
  let queries = 0;
  pool.query = async () => { queries += 1; throw new Error('Unauthorized export queried the database.'); };
  try {
    const res = responseRecorder();
    await dispatchHandlers(internshipAttendanceRoute.stack.map(layer => layer.handle),
      internshipExportRequest('DOWNLOAD_INTERNSHIP_ATTENDANCE', { overrides: { role: 'student' } }), res);
    assert.equal(res.statusCode, 403);
    assert.equal(queries, 0);
  } finally {
    pool.query = originalQuery;
  }
});

test('internship CSV downloads reject unauthenticated, student and HOD identities before database access', async () => {
  for (const request of [
    { cookies: {}, query: { year: '2026' }, user: undefined },
    internshipExportRequest('DOWNLOAD_INTERNSHIP_ATTENDANCE', { overrides: { role: 'student' } }),
    internshipExportRequest('DOWNLOAD_INTERNSHIP_ATTENDANCE', { overrides: { roles: ['HOD'] } }),
  ]) {
    const originalQuery = pool.query;
    let calls = 0;
    pool.query = async () => { calls++; throw new Error('Unauthorized internship CSV query executed.'); };
    try {
      const res = responseRecorder();
      await dispatchHandlers(internshipAttendanceRoute.stack.map(layer => layer.handle), request, res);
      assert.ok([401, 403].includes(res.statusCode));
      assert.equal(calls, 0);
    } finally {
      pool.query = originalQuery;
    }
  }
});

test('internship CSV export rejects a missing school/year assignment before reading submissions', async () => {
  const originalQuery = pool.query;
  const calls = [];
  pool.query = async (query, values) => {
    calls.push({ query, values });
    if (query.includes('FROM public.professor_role_assignments')) {
      assert.deepEqual(values, ['PROF-017', 'School of CSE', 2026]);
      return { rows: [] };
    }
    throw new Error('Unauthorized internship export query executed.');
  };
  try {
    const res = responseRecorder();
    await dispatchHandlers(internshipMarksheetRoute.stack.map(layer => layer.handle),
      internshipExportRequest('DOWNLOAD_INTERNSHIP_MARKSHEET'), res);
    assert.equal(res.statusCode, 403);
    assert.equal(calls.length, 1);
  } finally {
    pool.query = originalQuery;
  }
});

test('internship CSV export reports empty results without claiming a download', async () => {
  for (const [route, permission, lastHeader] of [
    [internshipAttendanceRoute, 'DOWNLOAD_INTERNSHIP_ATTENDANCE', 'Sign'],
    [internshipMarksheetRoute, 'DOWNLOAD_INTERNSHIP_MARKSHEET', 'Marks'],
  ]) {
    const originalQuery = pool.query;
    pool.query = async query => query.includes('FROM public.professor_role_assignments')
      ? { rows: [{ authorized: true }] } : { rows: [] };
    try {
      const res = responseRecorder();
      await dispatchHandlers(route.stack.map(layer => layer.handle), internshipExportRequest(permission), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.headers['x-export-row-count'], '0');
      assert.equal(res.body, `S.No,Entry Number,Name,title_of_work,${lastHeader}\r\n`);
    } finally {
      pool.query = originalQuery;
    }
  }
});

test('internship CSV export returns a sanitized server error when the data query fails', async () => {
  const originalQuery = pool.query;
  pool.query = async query => {
    if (query.includes('FROM public.professor_role_assignments')) return { rows: [{ authorized: true }] };
    throw new Error('synthetic database failure');
  };
  try {
    const res = responseRecorder();
    await dispatchHandlers(internshipMarksheetRoute.stack.map(layer => layer.handle),
      internshipExportRequest('DOWNLOAD_INTERNSHIP_MARKSHEET'), res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Unable to generate the requested CSV download.' });
  } finally {
    pool.query = originalQuery;
  }
});

test('internship exports tolerate null optional fields and keep Marks/Sign empty', async () => {
  for (const [route, permission, lastHeader] of [
    [internshipAttendanceRoute, 'DOWNLOAD_INTERNSHIP_ATTENDANCE', 'Sign'],
    [internshipMarksheetRoute, 'DOWNLOAD_INTERNSHIP_MARKSHEET', 'Marks'],
  ]) {
    const originalQuery = pool.query;
    pool.query = async query => query.includes('FROM public.professor_role_assignments')
      ? { rows: [{ authorized: true }] }
      : { rows: [{ entry_number: null, name: undefined, title_of_work: null }] };
    try {
      const res = responseRecorder();
      await dispatchHandlers(route.stack.map(layer => layer.handle), internshipExportRequest(permission), res);
      assert.equal(res.statusCode, 200);
      assert.equal(res.body, `S.No,Entry Number,Name,title_of_work,${lastHeader}\r\n1,,,,\r\n`);
    } finally {
      pool.query = originalQuery;
    }
  }
});

const tick = () => new Promise(resolve => setImmediate(resolve));

async function drainHeldUploads(requests) {
  for (let round = 0; round < 20 && (certificateUploadAdmissionMiddleware.activeCount > 0 ||
      certificateUploadAdmissionMiddleware.queuedCount > 0); round += 1) {
    for (const req of requests) releaseCertificateUploadAdmission(req);
    await tick();
  }
  for (const req of requests) {
    if (req.certificateStorageReservation)
      assert.equal(await certificateStorageCapacity.finish(req.certificateStorageReservation, {}), true);
  }
}

test('admission allows three concurrent uploads, queues up to the bound, then rejects before Multer', async () => {
  const requests = ['LIMIT01', 'LIMIT02', 'LIMIT03', 'LIMIT04', 'LIMIT05', 'LIMIT06'].map(entryNumber =>
    submissionRequest({
      cookie: studentCookie({ entryNumber }),
      testFile: null,
      holdAdmissionForTest: true,
    }));
  const responses = requests.map(() => responseRecorder());
  const beforeMulter = multerInvocationCount;

  for (let index = 0; index < 3; index += 1)
    await dispatchRegisteredRoute(requests[index], responses[index]);
  assert.equal(multerInvocationCount, beforeMulter + 3);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 3);

  // Fourth and fifth uploads wait (queue length 2) instead of failing.
  await dispatchRegisteredRoute(requests[3], responses[3]);
  await dispatchRegisteredRoute(requests[4], responses[4]);
  assert.equal(certificateUploadAdmissionMiddleware.queuedCount, 2);
  assert.equal(responses[3].body, undefined, 'a queued upload has not been answered');
  assert.equal(multerInvocationCount, beforeMulter + 3, 'queued uploads do not reach Multer yet');

  // The sixth finds the queue full: existing 503 contract, before Multer.
  await dispatchRegisteredRoute(requests[5], responses[5]);
  assert.equal(responses[5].statusCode, 503);
  assert.equal(responses[5].headers['retry-after'], '5');
  assert.deepEqual(responses[5].body, { error: 'Certificate upload capacity is busy. Please retry shortly.' });
  assert.equal(multerInvocationCount, beforeMulter + 3, 'overflow request is rejected before Multer');

  // Releasing a slot hands it to the oldest waiter.
  assert.equal(releaseCertificateUploadAdmission(requests[0]), true);
  assert.equal(releaseCertificateUploadAdmission(requests[0]), false, 'repeated cleanup cannot release twice');
  assert.equal(certificateUploadAdmissionMiddleware.queuedCount, 1);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 3);
  assert.ok(requests[3].certificateUploadAdmission, 'oldest waiter now owns a slot');
  assert.equal(requests[4].certificateUploadAdmission, undefined, 'younger waiter is still queued');

  await drainHeldUploads(requests);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
  assert.equal(certificateUploadAdmissionMiddleware.queuedCount, 0);
  assert.equal(certificateStorageCapacity.getMetrics().activeReservedBytes, '0');
});

test('a queued upload that never gets a slot gets the 503 contract after the timeout', async () => {
  const requests = ['WAIT01', 'WAIT02', 'WAIT03', 'WAIT04'].map(entryNumber =>
    submissionRequest({ cookie: studentCookie({ entryNumber }), testFile: null, holdAdmissionForTest: true }));
  const responses = requests.map(() => responseRecorder());
  for (let index = 0; index < 4; index += 1) await dispatchRegisteredRoute(requests[index], responses[index]);
  assert.equal(certificateUploadAdmissionMiddleware.queuedCount, 1);

  const deadline = Date.now() + 3000;
  while (responses[3].statusCode !== 503 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(responses[3].statusCode, 503);
  assert.equal(responses[3].headers['retry-after'], '5');
  assert.equal(certificateUploadAdmissionMiddleware.queuedCount, 0);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 3, 'the timed-out waiter never took a slot');

  await drainHeldUploads(requests);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
});

test('the quota is consumed only by accepted uploads; capacity rejections and failures do not count', async () => {
  const student = 'QUOTA001';
  const cookie = studentCookie({ entryNumber: student });
  const beforeMulter = multerInvocationCount;

  // Validation failures (400) and duplicates (409) never consume the quota.
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const { res } = await submit(submissionRequest({ cookie, testFile: null }));
    assert.equal(res.statusCode, 400);
  }
  const duplicate = await submit(submissionRequest({ cookie }), { insertError: Object.assign(new Error('duplicate'), { code: '23505' }) });
  assert.equal(duplicate.res.statusCode, 409);

  // A capacity rejection (queue full) does not consume it either.
  const held = ['QUOTAH1', 'QUOTAH2', 'QUOTAH3', 'QUOTAH4', 'QUOTAH5'].map(entryNumber =>
    submissionRequest({ cookie: studentCookie({ entryNumber }), testFile: null, holdAdmissionForTest: true }));
  for (const req of held) await dispatchRegisteredRoute(req, responseRecorder());
  const rejected = responseRecorder();
  await dispatchRegisteredRoute(submissionRequest({ cookie, testFile: null }), rejected);
  assert.equal(rejected.statusCode, 503);
  await drainHeldUploads(held);

  // Five accepted uploads are allowed (201), the sixth is rate limited (429).
  for (let accepted = 0; accepted < 5; accepted += 1) {
    const { res } = await submit(submissionRequest({ cookie }));
    assert.equal(res.statusCode, 201, `accepted upload ${accepted + 1}: ${JSON.stringify(res.body)}`);
  }
  const denied = responseRecorder();
  await dispatchRegisteredRoute(submissionRequest({ cookie }), denied);
  assert.equal(denied.statusCode, 429);
  assert.ok(Number(denied.headers['retry-after']) > 0);
  assert.ok(multerInvocationCount > beforeMulter);

  const other = await submit(submissionRequest({ cookie: studentCookie({ entryNumber: 'QUOTA002' }) }));
  assert.equal(other.res.statusCode, 201, 'another student has an independent allowance');
  for (const name of fs.readdirSync(objectDir)) fs.rmSync(path.join(objectDir, name), { force: true });
});

test('the slot is free when the 201 response is written, so an immediate next upload is admitted', async () => {
  let activeAtResponse;
  for (let upload = 0; upload < 4; upload += 1) {
    const req = submissionRequest({ cookie: studentCookie({ entryNumber: `SEQ00${upload + 1}` }) });
    const res = responseRecorder();
    const json = res.json;
    res.json = function (body) { activeAtResponse = certificateUploadAdmissionMiddleware.activeCount; return json.call(this, body); };
    await withMockedSubmissionDatabase(async () => {
      await dispatchRegisteredRoute(req, res);
    }, { studentRows: [{ entry_number: `SEQ00${upload + 1}`, name: 'Database Student', college_email: 'student@smvdu.ac.in', school: 'School of CSE', year: 2026 }] });
    assert.equal(res.statusCode, 201);
    assert.equal(activeAtResponse, 0, 'the slot is released before the success response is written');
  }
  for (const name of fs.readdirSync(objectDir)) fs.rmSync(path.join(objectDir, name), { force: true });
});

test('actual Multer enforces file, field, field-name, field-value and total-part limits', async t => {
  const sendMultipart = async req => {
    const res = streamResponseRecorder();
    await dispatchRegisteredRoute(req, res);
    if (!res.writableFinished) await once(res, 'finish');
    assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0, 'Multer errors release admission after cleanup');
    assert.deepEqual(uploadedFiles(), [], 'rejected multipart requests leave no staged files');
    return res;
  };

  await t.test('file size', async () => {
    const res = await sendMultipart(multipartRequest({
      files: [{ content: Buffer.alloc(CERTIFICATE_MULTIPART_LIMITS.fileSize + 1, 0x41) }],
    }));
    assert.equal(res.statusCode, 413);
    assert.deepEqual(res.body, { error: 'Certificate must be no larger than 10 MB.' });
  });

  await t.test('text field count', async () => {
    const fields = Array.from({ length: CERTIFICATE_MULTIPART_LIMITS.fields + 1 }, (_, index) => [`field${index}`, 'x']);
    const res = await sendMultipart(multipartRequest({ fields }));
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: 'The form contains too many fields.' });
  });

  await t.test('field name length', async () => {
    const res = await sendMultipart(multipartRequest({ fields: [['a'.repeat(CERTIFICATE_MULTIPART_LIMITS.fieldNameSize + 1), 'x']] }));
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, { error: 'A form field name is too long.' });
  });

  await t.test('individual field value size', async () => {
    const res = await sendMultipart(multipartRequest({
      fields: [['description', 'x'.repeat(CERTIFICATE_MULTIPART_LIMITS.fieldSize + 1)]],
    }));
    assert.equal(res.statusCode, 413);
    assert.deepEqual(res.body, { error: 'A form field value is too large.' });
  });

  await t.test('total multipart parts', async () => {
    const fields = Array.from({ length: CERTIFICATE_MULTIPART_LIMITS.fields }, (_, index) => [`field${index}`, 'x']);
    const res = await sendMultipart(multipartRequest({ fields, files: [{ content: testPdfBytes }] }));
    assert.equal(res.statusCode, 400, 'a multipart body exceeding the configured total-parts limit is rejected');
    assert.deepEqual(res.body, { error: 'The multipart form contains too many parts.' });
  });

  await t.test('file count', async () => {
    const res = await sendMultipart(multipartRequest({
      files: [{ content: testPdfBytes }, { content: testPdfBytes }],
    }));
    assert.equal(res.statusCode, 400);
    assert.match(res.body.error, /one certificate|unexpected file/i);
  });
});

test('maps ENOSPC during Multer disk writing to a stable unavailable response', async () => {
  const originalCreateWriteStream = fs.createWriteStream;
  fs.createWriteStream = () => new Writable({
    write(_chunk, _encoding, callback) {
      callback(Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' }));
    },
  });
  try {
    const response = streamResponseRecorder();
    await dispatchRegisteredRoute(multipartRequest({ files: [{ content: testPdfBytes }] }), response);
    if (!response.writableFinished) await once(response, 'finish');
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['retry-after'], '60');
    assert.deepEqual(response.body, { error: 'Certificate storage is temporarily unavailable.' });
    assert.deepEqual(uploadedFiles(), []);
    assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
    assert.equal(certificateStorageCapacity.getMetrics().activeReservedBytes, '0');
  } finally {
    fs.createWriteStream = originalCreateWriteStream;
  }
});

test('client disconnect during Multer processing releases admission after upload cleanup', async () => {
  const boundary = 'smvdu-certificate-abort-test-boundary';
  // Keep the request body open like an in-progress IncomingMessage. A
  // Readable that schedules its own reads can emit close/end independently
  // of the simulated disconnect, causing Multer to finish before the test
  // reaches the abort step.
  const req = new PassThrough();
  req.method = 'POST';
  req.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'transfer-encoding': 'chunked',
  };
  req.cookies = { smvdu_token: studentCookie().slice('smvdu_token='.length) };
  req.useActualMulter = true;
  req.params = {};
  req.query = {};
  const response = streamResponseRecorder();
  const beforeMulter = multerInvocationCount;

  const filesBefore = uploadedFiles();
  try {
    await dispatchRegisteredRoute(req, response);
    assert.equal(multerInvocationCount, beforeMulter + 1);
    assert.equal(certificateUploadAdmissionMiddleware.activeCount, 1);

    req.write(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="certificate_image"; filename="certificate.pdf"\r\nContent-Type: application/pdf\r\n\r\n`));
    req.write(Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(512 * 1024, 0x41)]));

    const writeDeadline = Date.now() + 5000;
    let filesDuringUpload = uploadedFiles();
    while (filesDuringUpload.length === filesBefore.length && Date.now() < writeDeadline) {
      await new Promise(resolve => setImmediate(resolve));
      filesDuringUpload = uploadedFiles();
    }
    assert.equal(filesDuringUpload.length, filesBefore.length + 1, 'Multer has created a staged file before disconnect');
    assert.equal(certificateUploadAdmissionMiddleware.activeCount, 1, 'the permit remains held while Multer writes');
  } finally {
    if (!req.destroyed) {
      // IncomingMessage emits aborted when the peer closes before the
      // multipart body completes. Destroying this duplex stream then emits
      // close, matching Multer's real abort and request-close listeners.
      req.emit('aborted');
      req.destroy();
    }
    if (!response.writableFinished) await once(response, 'finish');
  }

  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
  assert.deepEqual(uploadedFiles(), filesBefore, 'Multer removes partial staging output before the permit is released');
});

test('keeps JWT identity authoritative and preserves the 201 response contract', async () => {
  const req = submissionRequest({
    body: {
      entry_number: 'FORGED001',
      name: 'Forged Name',
      college_email: 'forged.person@smvdu.ac.in',
      mode: 'HYBRID',
    },
  });
  const previousMulterCalls = multerInvocationCount;
  const { res, inserts, statements } = await submit(req);

  assert.equal(multerInvocationCount, previousMulterCalls + 1);
  assert.equal(res.statusCode, 201);
  assert.equal(inserts.length, 1);
  const storageKey = inserts[0].values[10];
  assert.match(storageKey, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  assert.deepEqual(res.body, {
    success: true,
    certificate_url: '/api/internship-submissions/2026/certificate',
  });
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0, 'successful submission releases its permit');
  assert.deepEqual(inserts[0].values, [
    '24BCS090', 'Database Student', 'student@smvdu.ac.in',
    'mixed', 'Artificial Intelligence', 'Research Project', 'Test submission',
    'Test Lab', '2026-01-01', '2026-03-01',
    storageKey, null, 2026, 12,
  ]);
  assert.match(inserts[0].query, /certificate_image/);
  assert.match(inserts[0].query, /session_year/);
  assert.match(inserts[0].query, /window_id/);
  const windowLookup = statements.find(statement => statement.query.includes('SELECT submission.submission_id'));
  assert.deepEqual(windowLookup.values, [12, 'School of CSE']);
  assert.match(windowLookup.query, /professor\.school = \$2/);
  assert.deepEqual(uploadedFiles(), []);
});

test('rejects unauthenticated requests before Multer', async () => {
  const before = uploadedFiles();
  const req = submissionRequest({ cookie: null });
  const res = responseRecorder();
  const previous = multerInvocationCount;
  await dispatchRegisteredRoute(req, res);
  assert.equal(res.statusCode, 401);
  assert.equal(multerInvocationCount, previous);
  assert.deepEqual(uploadedFiles(), before);
});

test('rejects non-students before Multer', async () => {
  const req = submissionRequest({ cookie: studentCookie({ role: 'professor' }) });
  const res = responseRecorder();
  const previous = multerInvocationCount;
  await dispatchRegisteredRoute(req, res);
  assert.equal(res.statusCode, 403);
  assert.equal(multerInvocationCount, previous);
});

for (const claim of ['entryNumber', 'name', 'email']) {
  test(`rejects missing JWT ${claim} before Multer`, async () => {
    const req = submissionRequest({ cookie: studentCookie({ [claim]: undefined }) });
    const res = responseRecorder();
    const previous = multerInvocationCount;
    await dispatchRegisteredRoute(req, res);
    assert.equal(res.statusCode, 403);
    assert.equal(multerInvocationCount, previous);
  });
}

test('requires a certificate', async () => {
  const { res, inserts } = await submit(submissionRequest({ testFile: null }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /certificate file is required/i);
  assert.equal(inserts.length, 0);
});

test('releases admission after staged certificate validation fails', async () => {
  const { res, inserts } = await submit(submissionRequest({
    testFile: {
      originalname: 'certificate.pdf',
      mimetype: 'application/pdf',
      content: Buffer.from('not a PDF signature'),
    },
  }));
  assert.equal(res.statusCode, 400);
  assert.equal(inserts.length, 0);
  assert.deepEqual(uploadedFiles(), []);
  assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
});

test('enforces the entry-number limit from the verified JWT identity', async () => {
  const req = submissionRequest({ cookie: studentCookie({ entryNumber: '12345678901' }) });
  const { res, inserts } = await submit(req);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /identity exceeds/i);
  assert.equal(inserts.length, 0);
});

test('requires a non-empty description and permits an empty optional location', async () => {
  const missingDescription = await submit(submissionRequest({ body: { description: '  ' } }));
  assert.equal(missingDescription.res.statusCode, 400);
  assert.match(missingDescription.res.body.error, /description is required/i);

  const optionalLocation = await submit(submissionRequest({ body: { location: '' } }));
  assert.equal(optionalLocation.res.statusCode, 201);
  assert.equal(optionalLocation.inserts[0].values[7], '');
});

test('Form-II location: missing, whitespace-only and supplied values never insert NULL', async () => {
  // The column is NOT NULL; blank is stored as '' (same as Form-I), supplied values are trimmed.
  const cases = [
    ['missing', undefined, ''],
    ['whitespace-only', '   ', ''],
    ['supplied', '  Test Lab  ', 'Test Lab'],
  ];
  for (const [label, location, stored] of cases) {
    const { res, inserts } = await submit(submissionRequest({ body: { location } }));
    assert.equal(res.statusCode, 201, label);
    assert.equal(inserts.length, 1, label);
    assert.equal(inserts[0].values[7], stored, label);
  }
});

test('Form-II location: null is rejected with 400 before any database work', async () => {
  const { res, inserts, statements } = await submit(submissionRequest({ body: { location: null } }));
  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /location must be a string/i);
  assert.equal(inserts.length, 0);
  assert.equal(statements.length, 0);
});

test('strictly parses window IDs and rejects a mismatched client year', async () => {
  const malformed = await submit(submissionRequest({ body: { window_id: '12junk' } }));
  assert.equal(malformed.res.statusCode, 400);
  assert.equal(malformed.statements.length, 0);

  const mismatch = await submit(submissionRequest({ body: { year: '2025' } }));
  assert.equal(mismatch.res.statusCode, 400);
  assert.equal(mismatch.statements.at(-1).query, 'ROLLBACK');
  assert.equal(mismatch.inserts.length, 0);
});

test('persists the selected window year and normalizes every supported mode', async () => {
  const mappings = [['OFFLINE', 'offline'], ['ONLINE', 'online'], ['HYBRID', 'mixed']];
  for (const [submittedMode, storedMode] of mappings) {
    const { res, inserts } = await submit(submissionRequest({ body: { mode: submittedMode } }), { windowYear: 2026 });
    assert.equal(res.statusCode, 201);
    assert.equal(inserts[0].values[3], storedMode);
    assert.equal(inserts[0].values[12], 2026);
  }
});

test('rejects unsupported modes, invalid dates, and invalid GitHub URLs', async t => {
  const cases = [
    ['unsupported mode', { mode: 'REMOTE' }, /mode must be/i],
    ['non-string location', { location: ['somewhere'] }, /location must be a string/i],
    ['non-string GitHub URL', { github_link: ['https://github.com/example/repo'] }, /github_link must be a string/i],
    ['invalid date', { start_date: '2026-02-30' }, /valid start_date/i],
    ['reversed dates', { start_date: '2026-03-02', end_date: '2026-03-01' }, /must not precede/i],
    ['excessive duration', { start_date: '2025-01-01', end_date: '2026-01-02' }, /365 days/i],
    ['invalid GitHub URL', { github_link: 'http://github.com/example/repo' }, /HTTPS GitHub URL/i],
    ['non-GitHub host', { github_link: 'https://github.evil.example/repo' }, /HTTPS GitHub URL/i],
  ];
  for (const [label, body, expected] of cases) {
    await t.test(label, async () => {
      const { res, inserts } = await submit(submissionRequest({ body }));
      assert.equal(res.statusCode, 400);
      assert.match(res.body.error, expected);
      assert.equal(inserts.length, 0);
    });
  }
});

test('enforces database text limits for required and optional fields', async t => {
  for (const [label, body] of [
    ['area', { internship_area: 'x'.repeat(151) }],
    ['title', { title_of_work: 'x'.repeat(201) }],
    ['location', { location: 'x'.repeat(101) }],
    ['GitHub URL', { github_link: `https://github.com/${'x'.repeat(250)}` }],
  ]) {
    await t.test(label, async () => {
      const { res, inserts } = await submit(submissionRequest({ body }));
      assert.equal(res.statusCode, 400);
      assert.equal(inserts.length, 0);
    });
  }
});

test('maps unique violations to a stable duplicate-submission conflict', async () => {
  const error = Object.assign(new Error('unique violation'), { code: '23505' });
  const objectsBefore = storedObjects();
  const { res } = await submit(submissionRequest(), { insertError: error });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: 'A Form-II submission already exists for this academic session.' });
  assert.deepEqual(storedObjects(), objectsBefore, 'confirmed rollback removes the uncommitted permanent certificate');
  assert.deepEqual(uploadedFiles(), [], 'staging file is removed after database failure');
});

async function withCapturedWarnings(run) {
  const originalWarn = console.warn;
  const lines = [];
  console.warn = (...args) => { lines.push(args.map(String).join(' ')); };
  try { await run(lines); } finally { console.warn = originalWarn; }
  return lines;
}

const cleanupFailureLines = lines => lines.filter(line => line.includes('certificate_cleanup_failed'));

test('duplicate Form-II cleanup removes only this request\'s files and logs no cleanup failure', async () => {
  // The student's already accepted certificate and another student's in-flight staged upload.
  const acceptedKey = await createStoredTestCertificate();
  const otherStaged = certificateStorage.createStagingName();
  fs.writeFileSync(path.join(uploadDir, otherStaged), testPdfBytes);
  const objectsBefore = storedObjects();
  assert.ok(objectsBefore.includes(acceptedKey));
  let res;
  try {
    const lines = await withCapturedWarnings(async () => {
      ({ res } = await submit(submissionRequest(), { insertError: Object.assign(new Error('duplicate'), { code: '23505' }) }));
    });
    assert.equal(res.statusCode, 409);
    assert.deepEqual(res.body, { error: 'A Form-II submission already exists for this academic session.' });
    assert.deepEqual(cleanupFailureLines(lines), [], 'ENOENT on the already-promoted staged file is not a failure');
    assert.deepEqual(storedObjects(), objectsBefore, 'the accepted certificate is kept; the rejected copy is removed');
    assert.deepEqual(uploadedFiles(), [otherStaged], 'another upload\'s staged file is untouched');
    assert.equal(certificateStorageCapacity.getMetrics().cleanupFailures, 0);
  } finally {
    fs.rmSync(path.join(uploadDir, otherStaged), { force: true });
    await certificateStorage.cleanupObject(acceptedKey);
  }
});

test('a genuine cleanup failure on a duplicate Form-II is logged with context and keeps the 409', async () => {
  const originalCleanupObject = certificateStorage.cleanupObject;
  const failuresBefore = certificateStorageCapacity.getMetrics().cleanupFailures;
  let attemptedKey;
  certificateStorage.cleanupObject = async key => {
    attemptedKey = key;
    throw Object.assign(new Error('synthetic unlink failure'), { code: 'EPERM' });
  };
  let res;
  let lines;
  try {
    lines = await withCapturedWarnings(async () => {
      ({ res } = await submit(submissionRequest({ cookie: studentCookie({ entryNumber: 'DUPFAIL01' }) }),
        { insertError: Object.assign(new Error('duplicate'), { code: '23505' }) }));
    });
  } finally {
    certificateStorage.cleanupObject = originalCleanupObject;
    if (attemptedKey) await certificateStorage.cleanupObject(attemptedKey);
  }
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: 'A Form-II submission already exists for this academic session.' });
  const failures = cleanupFailureLines(lines);
  assert.equal(failures.length, 1, failures.join('\n'));
  const logged = JSON.parse(failures[0].slice(failures[0].indexOf('{')));
  assert.deepEqual(logged, {
    event: 'certificate_cleanup_failed', operation: 'cleanup_object',
    reference: attemptedKey, code: 'EPERM', entryNumber: 'DUPFAIL01',
  });
  assert.ok(!failures[0].includes(testRoot), 'no absolute private path is logged');
  assert.equal(certificateStorageCapacity.getMetrics().cleanupFailures, failuresBefore + 1);
  assert.deepEqual(uploadedFiles(), []);
});

test('concurrent same-session Form-I submissions rely on the composite-key conflict and return one success', async () => {
  let signalSecondInsert;
  const secondInsertReached = new Promise(resolve => { signalSecondInsert = resolve; });
  let resolveFirstInsert;
  const firstInsertCommitted = new Promise(resolve => { resolveFirstInsert = resolve; });
  let insertCount = 0;
  const originalConnect = pool.connect;
  pool.connect = async () => ({
    async query(sql) {
      if (sql === 'BEGIN') return { rows: [] };
      if (sql === 'COMMIT') {
        await secondInsertReached;
        resolveFirstInsert();
        return { rows: [] };
      }
      if (sql === 'ROLLBACK') return { rows: [] };
      if (sql.includes('FROM public.submission submission'))
        return { rows: [{ submission_id: 12, year: 2026, form_type: 'FORM1', school: 'School of CSE' }] };
      if (sql.includes('FROM public.student_login'))
        return { rows: [{ entry_number: '24BCS090', name: 'Verified Student', college_email: 'verified.student@smvdu.ac.in', school: 'School of CSE', year: 2026 }] };
      if (sql.includes('INSERT INTO public.internship_submission_form1')) {
        insertCount += 1;
        if (insertCount === 1) return { rows: [] };
        signalSecondInsert();
        await firstInsertCommitted;
        const duplicate = new Error('synthetic composite primary-key conflict');
        duplicate.code = '23505';
        throw duplicate;
      }
      throw new Error(`Unexpected mocked submission query: ${sql}`);
    },
    release() {},
  });
  try {
    const firstResponse = responseRecorder();
    const secondResponse = responseRecorder();
    await Promise.all([
      dispatchRegisteredRoute(submissionRequest({ testFile: null }), firstResponse),
      dispatchRegisteredRoute(submissionRequest({ testFile: null }), secondResponse),
    ]);
    assert.deepEqual([firstResponse.statusCode, secondResponse.statusCode].sort(), [201, 409]);
    assert.equal(insertCount, 2);
    assert.equal(certificateUploadAdmissionMiddleware.activeCount, 0);
  } finally {
    pool.connect = originalConnect;
  }
});

test('retains the permanent certificate when COMMIT outcome is ambiguous', async () => {
  const objectsBefore = storedObjects();
  const commitError = Object.assign(new Error('connection lost during commit'), { code: 'ECONNRESET' });
  const { res, statements } = await submit(submissionRequest(), { commitError });
  assert.equal(res.statusCode, 500);
  assert.deepEqual(storedObjects().length, objectsBefore.length + 1);
  assert.deepEqual(uploadedFiles(), [], 'staging file is removed while the potentially referenced object is retained');
  assert.equal(statements.some(statement => statement.query === 'ROLLBACK'), false);
});

test('accounts for a partial promotion object when ENOSPC cleanup fails', async () => {
  const originalPromote = certificateStorage.promoteStagedFile;
  const originalCleanupObject = certificateStorage.cleanupObject;
  let partialKey;
  const partialBytes = Buffer.from('%PDF-1.7\npartial-copy-after-ENOSPC');
  certificateStorage.promoteStagedFile = async (_filename, key) => {
    partialKey = key;
    fs.writeFileSync(path.join(objectDir, key), partialBytes);
    throw Object.assign(new Error('synthetic disk full'), { code: 'ENOSPC' });
  };
  certificateStorage.cleanupObject = async () => {
    throw Object.assign(new Error('synthetic unlink failure'), { code: 'EIO' });
  };
  try {
    const { res } = await submit(submissionRequest());
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['retry-after'], '60');
    assert.ok(storedObjects().includes(partialKey), 'failed destination cleanup leaves the candidate for inventory accounting');
    const accountedBytes = fs.readdirSync(objectDir).reduce((sum, name) =>
      sum + fs.statSync(path.join(objectDir, name)).size, 0);
    assert.equal(certificateStorageCapacity.getMetrics().permanentObjectBytes, String(accountedBytes));
    assert.equal(certificateStorageCapacity.getMetrics().activeReservedBytes, '0');
  } finally {
    certificateStorage.promoteStagedFile = originalPromote;
    certificateStorage.cleanupObject = originalCleanupObject;
    if (partialKey) await certificateStorage.cleanupObject(partialKey);
  }
});

test('destroys the database client and retains the certificate when rollback is unconfirmed', async () => {
  const objectsBefore = storedObjects();
  const insertError = Object.assign(new Error('synthetic insert failure'), { code: 'XX000' });
  const rollbackError = Object.assign(new Error('synthetic rollback failure'), { code: 'ECONNRESET' });
  const { res, inserts, statements, releaseError } = await submit(
    submissionRequest(),
    { insertError, rollbackError },
  );
  assert.equal(res.statusCode, 500);
  assert.equal(inserts.length, 0);
  assert.equal(statements.at(-1).query, 'ROLLBACK');
  assert.ok(releaseError instanceof Error, 'unconfirmed transaction client is discarded');
  assert.deepEqual(storedObjects().length, objectsBefore.length + 1,
    'certificate is retained when rollback outcome is uncertain');
  assert.deepEqual(uploadedFiles(), [], 'staging file is still cleaned up');
});

test('cleans staged files after submission validation fails', async () => {
  const objectsBefore = storedObjects();
  const { res, inserts } = await submit(submissionRequest({ body: { mode: 'REMOTE' } }));
  assert.equal(res.statusCode, 400);
  assert.equal(inserts.length, 0);
  assert.deepEqual(uploadedFiles(), []);
  assert.deepEqual(storedObjects(), objectsBefore);
});

test('accepts only supported certificate extension and MIME pairs', () => {
  for (const [originalname, mimetype] of [
    ['proof.pdf', 'application/pdf'],
    ['proof.jpg', 'image/jpeg'],
    ['proof.jpeg', 'image/jpeg'],
    ['proof.png', 'image/png'],
  ]) assert.equal(isAllowedCertificateFile({ originalname, mimetype }), true);

  for (const [originalname, mimetype] of [
    ['proof.webp', 'image/webp'],
    ['proof.pdf', 'image/jpeg'],
    ['proof.jpg', 'application/pdf'],
  ]) assert.equal(isAllowedCertificateFile({ originalname, mimetype }), false);
});

test('student retrieval returns own Form-I and Form-II records with deterministic ordering', async () => {
  const retrievalRoute = routeFor('/student/internship-submissions', 'get');
  assert.ok(retrievalRoute, 'student retrieval route should be registered');
  const originalQuery = pool.query;
  let captured;
  pool.query = async (query, values) => {
    captured = { query, values };
    return { rows: [
      { submission_id: -2026, entry_number: '24BCS090', form_type: 'FORM1' },
      { submission_id: 2026, entry_number: '24BCS090', form_type: 'FORM2' },
    ] };
  };
  try {
    const res = responseRecorder();
    const req = { cookies: { smvdu_token: studentCookie().slice('smvdu_token='.length) }, user: undefined };
    await dispatchHandlers(retrievalRoute.stack.map(layer => layer.handle), req, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body.data.map(row => row.form_type), ['FORM1', 'FORM2']);
    assert.deepEqual(captured.values, ['24BCS090']);
    assert.match(captured.query, /FROM public\.internship_submission_form1/);
    assert.match(captured.query, /SELECT form2\.session_year AS submission_id, form2\.entry_number/);
    assert.match(captured.query, /FROM public\.internship_submission_form2/);
    assert.doesNotMatch(captured.query, /form2\.(?:window_id|submission_id)/i,
      'the live Form-II table has no submission_id or window_id column');
    assert.match(captured.query, /WHERE form1\.entry_number = \$1/);
    assert.match(captured.query, /WHERE form2\.entry_number = \$1/);
    assert.match(captured.query, /ORDER BY start_date DESC NULLS LAST, session_year DESC, submission_id DESC/);
  } finally {
    pool.query = originalQuery;
  }
});

test('student retrieval supports empty results and Form-I-only history without querying another student', async t => {
  const retrievalRoute = routeFor('/student/internship-submissions', 'get');
  const originalQuery = pool.query;
  for (const [label, rows] of [
    ['no Form-I or Form-II submissions', []],
    ['Form-I but no Form-II', [{ submission_id: -2026, entry_number: '24BCS090', form_type: 'FORM1' }]],
  ]) {
    await t.test(label, async () => {
      let values;
      pool.query = async (_query, queryValues) => { values = queryValues; return { rows }; };
      try {
        const req = { cookies: { smvdu_token: studentCookie({ entryNumber: '24BCS090' }).slice('smvdu_token='.length) }, user: undefined };
        const res = responseRecorder();
        await dispatchHandlers(retrievalRoute.stack.map(layer => layer.handle), req, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body.data, rows);
        assert.deepEqual(values, ['24BCS090']);
      } finally {
        pool.query = originalQuery;
      }
    });
  }
  pool.query = originalQuery;
});

test('student internship retrieval returns a generic API error and logs the database failure server-side', async () => {
  const retrievalRoute = routeFor('/student/internship-submissions', 'get');
  const originalQuery = pool.query;
  const originalConsoleError = console.error;
  let loggedMessage = '';
  pool.query = async () => { throw new Error('synthetic Form-II relation lookup failure'); };
  console.error = (...args) => { loggedMessage = args.map(String).join(' '); };
  try {
    const req = { cookies: { smvdu_token: studentCookie().slice('smvdu_token='.length) }, user: undefined };
    const res = responseRecorder();
    await dispatchHandlers(retrievalRoute.stack.map(layer => layer.handle), req, res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Failed to fetch your internship submissions.' });
    assert.match(loggedMessage, /synthetic Form-II relation lookup failure/);
    assert.doesNotMatch(JSON.stringify(res.body), /synthetic|relation lookup/);
  } finally {
    pool.query = originalQuery;
    console.error = originalConsoleError;
  }
});

test('student internship history and active-window reads reject malformed JWT entry numbers before querying', async () => {
  const routes = [
    routeFor('/student/internship-submissions', 'get'),
    routeFor('/submission-window/active', 'get'),
  ];
  const originalQuery = pool.query;
  for (const route of routes) {
    for (const entryNumber of [undefined, 12345, '   ']) {
      let queryCount = 0;
      pool.query = async () => { queryCount += 1; throw new Error('Malformed student identity reached the database.'); };
      try {
        const cookie = studentCookie({ entryNumber }).slice('smvdu_token='.length);
        const res = responseRecorder();
        await dispatchHandlers(route.stack.map(layer => layer.handle), {
          cookies: { smvdu_token: cookie }, query: {}, user: undefined,
        }, res);
        assert.equal(res.statusCode, 403);
        assert.equal(queryCount, 0);
      } finally {
        pool.query = originalQuery;
      }
    }
  }
});

test('active Internship windows are restricted to the authenticated student school/session and published forms', async () => {
  const activeRoute = routeFor('/submission-window/active', 'get');
  assert.ok(activeRoute, 'active-window route should be registered');
  const originalQuery = pool.query;
  let captured;
  pool.query = async (query, values) => {
    captured = { query, values };
    return { rows: [] };
  };
  try {
    const req = {
      cookies: { smvdu_token: studentCookie({ school: 'Forged School' }).slice('smvdu_token='.length) },
      query: { type: 'Internship', includeUpcoming: 'true' },
    };
    const res = responseRecorder();
    await dispatchHandlers(activeRoute.stack.map(layer => layer.handle), req, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { data: [] });
    assert.deepEqual(captured.values, ['Internship', '24BCS090', true]);
    assert.match(captured.query, /student\.entry_number = \$2/);
    assert.match(captured.query, /professor\.school = student\.school/);
    assert.match(captured.query, /student\.year = submission\.year/);
    assert.match(captured.query, /internship_form_publication/);
  } finally {
    pool.query = originalQuery;
  }
});

test('active Internship windows return published same-school/session records and preserve an empty response', async t => {
  const activeRoute = routeFor('/submission-window/active', 'get');
  const originalQuery = pool.query;
  const records = [{ id: 12, type: 'Internship', form_type: 'FORM2', year: 2026, is_open: true }];
  for (const [label, rows] of [['available published window', records], ['no eligible window', []]]) {
    await t.test(label, async () => {
      let captured;
      pool.query = async (query, values) => { captured = { query, values }; return { rows }; };
      try {
        const req = {
          cookies: { smvdu_token: studentCookie({ school: 'Forged School' }).slice('smvdu_token='.length) },
          query: { type: 'Internship', includeUpcoming: 'true', school: 'Forged School', year: '1900' },
        };
        const res = responseRecorder();
        await dispatchHandlers(activeRoute.stack.map(layer => layer.handle), req, res);
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, { data: rows });
        assert.deepEqual(captured.values, ['Internship', '24BCS090', true]);
        assert.match(captured.query, /professor\.school = student\.school/);
        assert.match(captured.query, /student\.year = submission\.year/);
        assert.match(captured.query, /submission\.type <> 'Internship' OR EXISTS/);
        assert.match(captured.query, /internship_form_publication/);
      } finally {
        pool.query = originalQuery;
      }
    });
  }
  pool.query = originalQuery;
});

test('active-window database errors remain server-side and do not become empty success responses', async () => {
  const activeRoute = routeFor('/submission-window/active', 'get');
  const originalQuery = pool.query;
  const originalConsoleError = console.error;
  let loggedMessage = '';
  pool.query = async () => { throw new Error('synthetic publication relation lookup failure'); };
  console.error = (...args) => { loggedMessage = args.map(String).join(' '); };
  try {
    const req = {
      cookies: { smvdu_token: studentCookie().slice('smvdu_token='.length) },
      query: { type: 'Internship', includeUpcoming: 'true' },
    };
    const res = responseRecorder();
    await dispatchHandlers(activeRoute.stack.map(layer => layer.handle), req, res);
    assert.equal(res.statusCode, 500);
    assert.deepEqual(res.body, { error: 'Failed to fetch active submission windows.' });
    assert.match(loggedMessage, /synthetic publication relation lookup failure/);
    assert.doesNotMatch(JSON.stringify(res.body), /synthetic|relation lookup/);
  } finally {
    pool.query = originalQuery;
    console.error = originalConsoleError;
  }
});

test('Form-I persists database-authoritative identity without certificate or GitHub fields', async () => {
  const req = submissionRequest({
    testFile: null,
    body: { entry_number: 'FORGED001', name: 'Forged', college_email: 'forged@example.invalid' },
  });
  const { res, inserts, statements } = await submit(req, { formType: 'FORM1' });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body, { success: true, certificate_url: null });
  assert.equal(inserts.length, 1);
  assert.match(inserts[0].query, /INSERT INTO public\.internship_submission_form1/);
  assert.doesNotMatch(inserts[0].query, /certificate_image|github_link/);
  assert.deepEqual(inserts[0].values, [
    '24BCS090', 'Database Student', 'student@smvdu.ac.in', 'online',
    'Artificial Intelligence', 'Research Project', 'Test submission',
    'Test Lab', '2026-01-01', '2026-03-01', 2026,
  ]);
  assert.ok(statements.some(statement => statement.query.includes('internship_form_publication')));
});

test('Form-II requires a same-session Form-I record before inserting', async () => {
  const objectsBefore = storedObjects();
  const { res, inserts } = await submit(submissionRequest(), { form1Rows: [] });
  assert.equal(res.statusCode, 409);
  assert.deepEqual(res.body, { error: 'Submit Form-I for this academic session before Form-II.' });
  assert.equal(inserts.length, 0);
  assert.deepEqual(storedObjects(), objectsBefore);
});

test('unpublished Form-I/Form-II windows and mismatched student school/session are denied', async t => {
  for (const [label, options] of [
    ['unpublished window', { windowPublished: false }],
    ['wrong student school', { studentRows: [{ entry_number: '24BCS090', name: 'DB Student', college_email: 's@x', school: 'School of ECE', year: 2026 }] }],
    ['wrong student session', { studentRows: [{ entry_number: '24BCS090', name: 'DB Student', college_email: 's@x', school: 'School of CSE', year: 2025 }] }],
  ]) {
    await t.test(label, async () => {
      const objectsBefore = storedObjects();
      const { res, inserts } = await submit(submissionRequest(), options);
      assert.ok([403].includes(res.statusCode));
      assert.equal(inserts.length, 0);
      assert.deepEqual(storedObjects(), objectsBefore);
    });
  }
});

test('rejects unauthenticated, student, ordinary professor, and missing-permission callers before database access', async t => {
  const cases = [
    ['unauthenticated caller', null],
    ['student caller', studentCookie()],
    ['ordinary professor', coordinatorCookie({ roles: [] })],
    ['non-professor base role', coordinatorCookie({ role: 'student' })],
    ['missing permission', coordinatorCookie({ permissions: [] })],
  ];
  for (const [label, cookie] of cases) {
    await t.test(label, async () => {
      await withMockedCoordinatorQueries(async statements => {
        const res = await dispatchCoordinatorRoute({ cookie, query: { year: '2026' } });
        assert.equal(res.statusCode, cookie ? 403 : 401);
        assert.equal(statements.length, 0);
      });
    });
  }
});

test('rejects invalid professor identity before database access', async t => {
  const cases = [
    ['missing professor ID', { professorId: undefined }],
    ['blank professor ID', { professorId: '  ' }],
    ['non-string professor ID', { professorId: 17 }],
    ['missing school', { school: undefined }],
    ['null school', { school: null }],
    ['non-string school', { school: 42 }],
    ['blank school', { school: '   ' }],
    ['missing coordinator role claim', { roles: [] }],
  ];
  for (const [label, claims] of cases) {
    await t.test(label, async () => {
      await withMockedCoordinatorQueries(async statements => {
        const res = await dispatchCoordinatorRoute({
          cookie: coordinatorCookie(claims), query: { year: '2026' },
        });
        assert.equal(res.statusCode, 403);
        assert.equal(statements.length, 0);
      });
    });
  }
});

test('rejects invalid supplied year before database access and defaults an omitted year', async t => {
  for (const year of ['26', '2026x', '0000', ['2026']]) {
    await t.test(`invalid year ${JSON.stringify(year)}`, async () => {
      await withMockedCoordinatorQueries(async statements => {
        const res = await dispatchCoordinatorRoute({ query: { year } });
        assert.equal(res.statusCode, 400);
        assert.equal(statements.length, 0);
      });
    });
  }

  await withMockedCoordinatorQueries(async statements => {
    const res = await dispatchCoordinatorRoute({ query: {} });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(statements.map(statement => statement.values), [
      ['PROF-017', 'School of CSE', new Date().getFullYear()],
      [new Date().getFullYear(), 'School of CSE'],
    ]);
  });
});

test('denies HOD and coordinators without a matching active school/year assignment before submission query', async t => {
  const cases = [
    ['HOD without active coordinator assignment', coordinatorCookie({ roles: ['HOD', 'INTERNSHIP_COORDINATOR'] }), []],
    ['missing active assignment', coordinatorCookie(), []],
    ['assignment for another school', coordinatorCookie(), [{
      professor_id: 'PROF-017', school: 'School of ECE', role_code: 'INTERNSHIP_COORDINATOR',
      is_active: true, session_year: 2026,
    }]],
    ['assignment for another year', coordinatorCookie(), [{
      professor_id: 'PROF-017', school: 'School of CSE', role_code: 'INTERNSHIP_COORDINATOR',
      is_active: true, session_year: 2025,
    }]],
  ];
  for (const [label, cookie, assignmentRows] of cases) {
    await t.test(label, async () => {
      await withMockedCoordinatorQueries(async statements => {
        const res = await dispatchCoordinatorRoute({ cookie, query: { year: '2026' } });
        assert.equal(res.statusCode, 403);
        assert.equal(statements.filter(statement => statement.query.includes('FROM public.internship_submission')).length, 0);
        assert.equal(statements.length, 1);
        assert.deepEqual(statements[0].values, ['PROF-017', 'School of CSE', 2026]);
      }, { assignmentRows });
    });
  }
});

test('year-specific and general assignments retrieve only school/year-scoped submissions', async t => {
  const expectedRow = {
    entry_number: '24BCS090',
    name: 'Synthetic Student',
    college_email: 'synthetic@example.invalid',
    mode: 'online',
    session_year: 2026,
    title_of_work: 'Synthetic Internship',
    internship_area: 'Research',
    location: null,
    start_date: '2026-01-01',
    end_date: '2026-02-01',
    github_link: null,
  };
  for (const [label, assignmentRows] of [
    ['year-specific assignment', [{
      professor_id: 'PROF-017', school: 'School of CSE', role_code: 'INTERNSHIP_COORDINATOR',
      is_active: true, session_year: 2026,
    }]],
    ['general NULL-year assignment', [{
      professor_id: 'PROF-017', school: 'School of CSE', role_code: 'INTERNSHIP_COORDINATOR',
      is_active: true, session_year: null,
    }]],
  ]) {
    await t.test(label, async () => {
      await withMockedCoordinatorQueries(async statements => {
        const res = await dispatchCoordinatorRoute({
          cookie: coordinatorCookie({ professorId: ' PROF-017 ', school: ' School of CSE ' }),
          query: { year: '2026' },
        });
        assert.equal(res.statusCode, 200);
        assert.deepEqual(res.body, { data: [expectedRow] });

        const assignment = statements[0];
        assert.deepEqual(assignment.values, ['PROF-017', 'School of CSE', 2026]);
        assert.match(assignment.query, /professor_id = \$1/);
        assert.match(assignment.query, /school = \$2/);
        assert.match(assignment.query, /role_code = 'INTERNSHIP_COORDINATOR'/);
        assert.match(assignment.query, /is_active = TRUE/);
        assert.match(assignment.query, /session_year = \$3 OR session_year IS NULL/);

        const submissions = statements[1];
        assert.deepEqual(submissions.values, [2026, 'School of CSE']);
        assert.match(submissions.query, /FROM public\.internship_submission_form1 form1/);
        assert.match(submissions.query, /LEFT JOIN LATERAL \([\s\S]*?FROM public\.internship_submission_form2 f2[\s\S]*?f2\.session_year = form1\.session_year[\s\S]*?LIMIT 1\s*\) form2 ON TRUE/);
        assert.match(submissions.query, /EXISTS \(\s*SELECT 1\s+FROM public\.student_login student/);
        assert.match(submissions.query, /upper\(btrim\(student\.entry_number\)\) = upper\(btrim\(form1\.entry_number\)\)/);
        assert.match(submissions.query, /form1\.session_year = \$1/);
        assert.match(submissions.query, /student\.school = \$2/);
        assert.match(submissions.query, /ORDER BY form1\.name ASC, form1\.entry_number ASC/);
        assert.doesNotMatch(submissions.query, /certificate_url|storage_key|certificate_image(?! IS NOT NULL)/i);
      }, { assignmentRows, submissionRows: [expectedRow] });
    });
  }
});

test('certificate retrieval requires authentication and scopes students to their own submission', async () => {
  const storageKey = await createStoredTestCertificate();
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (query, values) => {
    statements.push({ query, values });
    return values[1] === '24BCS090'
      ? { rows: [{ certificate_image: storageKey }] }
      : { rows: [] };
  };
  try {
    const unauthenticated = await dispatchCertificateRoute({ cookie: null });
    assert.equal(unauthenticated.statusCode, 401);
    assert.equal(statements.length, 0);

    const ownerResponse = await dispatchCertificateRoute({ cookie: studentCookie(), submissionId: '101' });
    if (!ownerResponse.writableFinished) await once(ownerResponse, 'finish');
    assert.equal(ownerResponse.statusCode, 200);
    assert.equal(ownerResponse.headers['content-type'], 'application/pdf');
    assert.equal(ownerResponse.headers['content-disposition'], 'attachment; filename="certificate.pdf"');
    assert.equal(ownerResponse.headers['x-content-type-options'], 'nosniff');
    assert.equal(ownerResponse.headers['cache-control'], 'private, no-store');
    assert.deepEqual(ownerResponse.content(), testPdfBytes);
    assert.equal(ownerResponse.writableFinished, true, 'successful response completed normally');
    assert.deepEqual(statements[0].values, [101, '24BCS090']);
    assert.match(statements[0].query, /session_year = \$1 AND entry_number = \$2/);
    assert.doesNotMatch(statements[0].query, /submission_id/);

    const otherStudentResponse = await dispatchCertificateRoute({
      cookie: studentCookie({ entryNumber: '24BCS091' }), submissionId: '101',
    });
    assert.equal(otherStudentResponse.statusCode, 404);
    assert.equal(statements.length, 2);
    assert.deepEqual(statements[1].values, [101, '24BCS091']);
  } finally {
    pool.query = originalQuery;
    await certificateStorage.cleanupObject(storageKey);
  }
});

test('certificate retrieval destroys the source stream and closes its file descriptor on client abort', async () => {
  const largePdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(512 * 1024, 0x41)]);
  const storageKey = await createStoredTestCertificate(largePdf);
  const originalQuery = pool.query;
  const originalOpenObject = certificateStorage.openObject;
  let sourceStream;
  pool.query = async () => ({ rows: [{ certificate_image: storageKey }] });
  certificateStorage.openObject = async key => {
    const certificate = await originalOpenObject.call(certificateStorage, key);
    sourceStream = certificate?.stream;
    return certificate;
  };

  const response = streamResponseRecorder({ stallWrites: true });
  try {
    assert.equal(await dispatchCertificateRoute({ submissionId: '101', response }), response);
    await response.writeStarted;
    assert.ok(sourceStream, 'certificate file stream was opened');
    const fileDescriptor = sourceStream.fd;
    assert.equal(Number.isInteger(fileDescriptor), true, 'file stream has an open descriptor before abort');
    const sourceClosed = once(sourceStream, 'close');
    response.destroy();
    await sourceClosed;

    assert.equal(sourceStream.destroyed, true, 'source stream is destroyed after premature response close');
    assert.equal(sourceStream.closed, true, 'source stream closes after abort');
    assert.throws(() => fs.fstatSync(fileDescriptor), error => error.code === 'EBADF');
    assert.equal(response.writableFinished, false, 'response did not finish before the client abort');

    const bodyBeforeLateError = response.content();
    sourceStream.emit('error', new Error('synthetic late read error'));
    assert.deepEqual(response.content(), bodyBeforeLateError, 'late stream error does not write to the closed response');
    assert.equal(response.body, undefined);
  } finally {
    pool.query = originalQuery;
    certificateStorage.openObject = originalOpenObject;
    if (!response.destroyed) response.destroy();
    if (sourceStream && !sourceStream.closed) await once(sourceStream, 'close');
    await certificateStorage.cleanupObject(storageKey);
  }
});

test('normal certificate response completion does not trigger premature-abort cleanup', async () => {
  const originalQuery = pool.query;
  const originalOpenObject = certificateStorage.openObject;
  const source = new PassThrough({ autoDestroy: false });
  let destroyCalls = 0;
  const originalDestroy = source.destroy;
  source.destroy = function (...args) {
    destroyCalls += 1;
    return originalDestroy.apply(this, args);
  };
  pool.query = async () => ({ rows: [{ certificate_image: 'synthetic-key' }] });
  certificateStorage.openObject = async () => ({
    stream: source,
    mimeType: 'application/pdf',
    extension: '.pdf',
    size: testPdfBytes.length,
  });
  const response = streamResponseRecorder();
  try {
    await dispatchCertificateRoute({ response });
    source.end(testPdfBytes);
    await once(response, 'finish');
    if (!response.closed) await once(response, 'close');
    assert.equal(response.writableFinished, true);
    assert.deepEqual(response.content(), testPdfBytes);
    assert.equal(destroyCalls, 0, 'completed response does not destroy the source as an abort cleanup');
  } finally {
    pool.query = originalQuery;
    certificateStorage.openObject = originalOpenObject;
    source.destroy();
  }
});

test('certificate stream errors are handled before headers and do not write after response closure', async () => {
  const originalQuery = pool.query;
  const originalOpenObject = certificateStorage.openObject;
  const source = new PassThrough();
  pool.query = async () => ({ rows: [{ certificate_image: 'synthetic-key' }] });
  certificateStorage.openObject = async () => ({
    stream: source,
    mimeType: 'application/pdf',
    extension: '.pdf',
    size: testPdfBytes.length,
  });
  const response = streamResponseRecorder();
  try {
    await dispatchCertificateRoute({ response });
    source.destroy(new Error('synthetic read failure'));
    await once(response, 'finish');
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.body, { error: 'Certificate not found.' });
    assert.equal(response.writableFinished, true);
  } finally {
    pool.query = originalQuery;
    certificateStorage.openObject = originalOpenObject;
    if (!source.destroyed) source.destroy();
  }
});

test('certificate retrieval denies HOD-only and ordinary professor roles before database access', async t => {
  const cases = [
    ['HOD', coordinatorCookie({ roles: ['HOD'], permissions: ['ASSIGN_INTERNSHIP_COORDINATOR'] })],
    ['ordinary professor', coordinatorCookie({ roles: [], permissions: [] })],
  ];
  for (const [label, cookie] of cases) {
    await t.test(label, async () => {
      const originalQuery = pool.query;
      let queryCount = 0;
      pool.query = async () => { queryCount += 1; throw new Error('unauthorized query'); };
      try {
        const res = await dispatchCertificateRoute({ cookie, submissionId: '101' });
        assert.equal(res.statusCode, 403);
        assert.equal(queryCount, 0);
      } finally {
        pool.query = originalQuery;
      }
    });
  }
});

test('coordinator certificate retrieval is constrained by active school/year assignment', async t => {
  const storageKey = await createStoredTestCertificate();
  const originalQuery = pool.query;
  const statements = [];
  pool.query = async (query, values) => {
    statements.push({ query, values });
    return values[1] === 'PROF-017' && values[2] === 'School of CSE'
      ? { rows: [{ certificate_image: storageKey }] }
      : { rows: [] };
  };
  try {
    const allowed = await dispatchCertificateRoute({ cookie: coordinatorCookie(), submissionId: '101', query: { entry_number: '24BCS090' } });
    if (!allowed.writableFinished) await once(allowed, 'finish');
    assert.equal(allowed.statusCode, 200);
    assert.deepEqual(allowed.content(), testPdfBytes);
    assert.deepEqual(statements[0].values, [101, 'PROF-017', 'School of CSE', '24BCS090']);
    assert.match(statements[0].query, /internship_submission\.entry_number = \$4/);
    assert.doesNotMatch(statements[0].query, /submission_id/);
    assert.match(statements[0].query, /JOIN public\.student_login/);
    assert.match(statements[0].query, /student\.school = \$3/);
    assert.match(statements[0].query, /assignment\.professor_id = \$2/);
    assert.match(statements[0].query, /assignment\.school = \$3/);
    assert.match(statements[0].query, /assignment\.role_code = 'INTERNSHIP_COORDINATOR'/);
    assert.match(statements[0].query, /assignment\.is_active = TRUE/);
    assert.match(statements[0].query, /assignment\.session_year IS NULL/);
    assert.match(statements[0].query, /assignment\.session_year = internship_submission\.session_year/);

    const otherSchool = await dispatchCertificateRoute({
      cookie: coordinatorCookie({ school: 'School of ECE' }), submissionId: '101', query: { entry_number: '24BCS090' },
    });
    assert.equal(otherSchool.statusCode, 404);
    assert.deepEqual(statements[1].values, [101, 'PROF-017', 'School of ECE', '24BCS090']);
  } finally {
    pool.query = originalQuery;
    await certificateStorage.cleanupObject(storageKey);
  }
});
