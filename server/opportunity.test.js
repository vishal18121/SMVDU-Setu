import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'opportunity-route-test-secret';
const environmentNames = ['JWT_SECRET', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD', 'NODE_ENV', 'SMVDU_PRIVATE_STORAGE_DIR'];
const originalEnvironment = new Map(environmentNames.map(name => [name, process.env[name]]));
const testStorageRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-opportunity-test-storage-'));
process.env.JWT_SECRET = testSecret;
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'opportunity_route_test';
process.env.DB_USER = 'test';
process.env.DB_PASSWORD = 'test';
process.env.NODE_ENV = 'test';
process.env.SMVDU_PRIVATE_STORAGE_DIR = path.join(testStorageRoot, 'private-certificates');

const originalPoolConnect = pg.Pool.prototype.connect;
pg.Pool.prototype.connect = async () => ({ release() {} });
let app;
let pool;
let certificateStorageCapacity;
let setupError;
let opportunityRoute;
let internshipListRoute;
let facultyInternshipOpportunityRoute;
try {
  ({ app, pool, certificateStorageCapacity } = await import('./index.js'));
  await certificateStorageCapacity.initialize();
  assert.equal(certificateStorageCapacity.getMetrics().inventoryReady, true,
    'temporary storage inventory must be ready before route tests begin');
  opportunityRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/opportunity' && route.methods.post);
  internshipListRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/internships' && route.methods.get);
  facultyInternshipOpportunityRoute = app.router.stack.map(layer => layer.route)
    .find(route => route?.path === '/faculty/internship-opportunity' && route.methods.get);
  assert.ok(opportunityRoute, 'POST /opportunity must be registered');
  assert.ok(internshipListRoute, 'GET /internships must be registered');
  assert.ok(facultyInternshipOpportunityRoute, 'GET /faculty/internship-opportunity must be registered');
} catch (error) {
  setupError = error;
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
}

after(async () => {
  let storageDrained = false;
  try {
    if (certificateStorageCapacity) {
      await certificateStorageCapacity.stop();
      storageDrained = true;
    }
  } finally {
    try {
      await pool?.end();
    } finally {
      for (const [name, value] of originalEnvironment) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
      // If application import failed before its manager was exported, leave the
      // test directory intact rather than risk deleting storage still in use.
      if (storageDrained) fs.rmSync(testStorageRoot, { recursive: true, force: true });
    }
  }
});

function professorCookie(overrides = {}) {
  const token = jwt.sign({
    role: 'professor',
    professorId: 'FAC001',
    name: 'Professor One',
    school: 'School of CSE',
    ...overrides,
  }, testSecret, { expiresIn: '1m' });
  return token;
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

async function postOpportunity({ cookie, body }) {
  const res = responseRecorder();
  await dispatch(opportunityRoute, {
    cookies: cookie ? { smvdu_token: cookie } : {},
    body,
    params: {},
    query: {},
  }, res);
  return res;
}

if (setupError) {
  test('application and isolated capacity manager initialize for opportunity route tests', () => {
    throw setupError;
  });
} else {
test('rejects unauthenticated opportunity creation', async () => {
  const response = await postOpportunity({ body: {} });
  assert.equal(response.statusCode, 401);
  assert.equal(response.body.error, 'Not authenticated.');
});

test('rejects authenticated users without the professor role', async () => {
  const response = await postOpportunity({
    cookie: professorCookie({ role: 'student', entryNumber: '24BCS090' }),
    body: { professor_id: 'FAC001', mentor_name: 'Professor One', internship_area: 'AI' },
  });
  assert.equal(response.statusCode, 403);
});

test('rejects professors with incomplete JWT identity before database access', async t => {
  for (const { label, claims } of [
    { label: 'missing professor ID', claims: { professorId: '' } },
    { label: 'missing professor name', claims: { name: '   ' } },
    { label: 'missing school', claims: { school: '' } },
    { label: 'non-string school', claims: { school: 12 } },
  ]) {
    await t.test(label, async () => {
      const originalQuery = pool.query;
      let queried = false;
      pool.query = async () => { queried = true; throw new Error('Invalid identity must not reach SQL.'); };
      try {
        const response = await postOpportunity({
          cookie: professorCookie(claims),
          body: { internship_area: 'AI' },
        });
        assert.equal(response.statusCode, 403);
        assert.equal(queried, false);
      } finally {
        pool.query = originalQuery;
      }
    });
  }
});

test('rejects invalid opportunity payloads before writing', async () => {
  const originalQuery = pool.query;
  pool.query = async () => { throw new Error('Database write should not run for invalid input.'); };
  try {
    const missingRequired = await postOpportunity({
      cookie: professorCookie(),
      body: { professor_id: 'FAC001', mentor_name: 'Professor One' },
    });
    assert.equal(missingRequired.statusCode, 400);

    const invalidMode = await postOpportunity({
      cookie: professorCookie(),
      body: { professor_id: 'FAC001', mentor_name: 'Professor One', internship_area: 'AI', mode: 'REMOTE' },
    });
    assert.equal(invalidMode.statusCode, 400);

    const invalidFieldType = await postOpportunity({
      cookie: professorCookie(),
      body: { professor_id: 'FAC001', mentor_name: 'Professor One', internship_area: 'AI', internship_title: 12 },
    });
    assert.equal(invalidFieldType.statusCode, 400);

    const invalidIdentityType = await postOpportunity({
      cookie: professorCookie(),
      body: { professor_id: 12, internship_area: 'AI' },
    });
    assert.equal(invalidIdentityType.statusCode, 400);
  } finally {
    pool.query = originalQuery;
  }
});

test('rejects a professor trying to create an opportunity under another professor ID', async () => {
  const response = await postOpportunity({
    cookie: professorCookie(),
    body: { professor_id: 'FAC002', mentor_name: 'Professor Two', internship_area: 'AI' },
  });
  assert.equal(response.statusCode, 403);
});

test('allows a professor to create an opportunity for their own account', async () => {
  const originalQuery = pool.query;
  let savedQuery;
  pool.query = async (query, values) => {
    savedQuery = { query, values };
    return { rows: [], rowCount: 1 };
  };
  try {
    const response = await postOpportunity({
      cookie: professorCookie(),
      body: {
        professor_id: 'FAC001',
        mentor_name: 'Edited Name',
        designation: 'Assistant Professor',
        school: 'Forged School',
        internship_area: 'Artificial Intelligence',
        internship_title: 'Research Internship',
        lab_assistant_name: '',
        lab_school: '',
        time_period: 'Summer',
        mode: 'hybrid',
      },
    });

    assert.equal(response.statusCode, 201);
    assert.deepEqual(response.body, { success: true });
    assert.match(savedQuery.query, /INSERT INTO public\.professors_list/);
    assert.deepEqual(savedQuery.values, [
      'FAC001', 'Professor One', 'Assistant Professor', 'School of CSE',
      'Artificial Intelligence', 'Research Internship', 'NA', 'NA', 'Summer', 'HYBRID',
    ]);
  } finally {
    pool.query = originalQuery;
  }
});

test('creates with JWT identity when optional client identity fields are omitted', async () => {
  const originalQuery = pool.query;
  let savedValues;
  pool.query = async (_query, values) => { savedValues = values; return { rows: [], rowCount: 1 }; };
  try {
    const response = await postOpportunity({ cookie: professorCookie(), body: { internship_area: 'AI' } });
    assert.equal(response.statusCode, 201);
    assert.equal(savedValues[0], 'FAC001');
    assert.equal(savedValues[1], 'Professor One');
    assert.equal(savedValues[3], 'School of CSE');
  } finally {
    pool.query = originalQuery;
  }
});

test('returns a stable server error when opportunity persistence fails', async () => {
  const originalQuery = pool.query;
  pool.query = async () => { throw new Error('synthetic DB error'); };
  try {
    const response = await postOpportunity({ cookie: professorCookie(), body: { internship_area: 'AI' } });
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.body, { error: 'Failed to create opportunity.' });
  } finally {
    pool.query = originalQuery;
  }
});

test('public Home and student discovery can retrieve existing opportunities without a session', async () => {
  const originalQuery = pool.query;
  pool.query = async () => ({ rows: [{
    professor_id: 'FAC001',
    mentor_name: 'Professor One',
    designation: 'Assistant Professor',
    school: 'School of CSE',
    internship_area: 'Artificial Intelligence',
    internship_title: 'Research Internship',
    lab_assistant_name: 'NA',
    lab_school: 'NA',
    time_period: 'Summer',
    mode: 'HYBRID',
  }] });
  try {
    const response = responseRecorder();
    await dispatch(internshipListRoute, { cookies: {}, body: {}, params: {}, query: {} }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { data: [{
      professorId: 'FAC001',
      mentorName: 'Professor One',
      designation: 'Assistant Professor',
      school: 'School of CSE',
      internshipArea: 'Artificial Intelligence',
      internshipTitle: 'Research Internship',
      labAssistantName: null,
      labSchool: null,
      timePeriod: 'Summer',
      mode: 'HYBRID',
    }] });
  } finally {
    pool.query = originalQuery;
  }
});

test('student discovery reports database errors using the existing error contract', async () => {
  const originalQuery = pool.query;
  pool.query = async () => { throw new Error('synthetic DB error'); };
  try {
    const response = responseRecorder();
    await dispatch(internshipListRoute, {
      cookies: {}, body: {}, params: {}, query: {},
    }, response);
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.body, { error: 'Failed to fetch internship listings.' });
  } finally {
    pool.query = originalQuery;
  }
});

test('faculty internship opportunity requires an authenticated professor identity before querying', async t => {
  for (const { label, cookie, status } of [
    { label: 'missing authentication', cookie: null, status: 401 },
    { label: 'student role', cookie: professorCookie({ role: 'student', entryNumber: '24BCS001' }), status: 403 },
    { label: 'missing professor ID', cookie: professorCookie({ professorId: '' }), status: 403 },
    { label: 'missing school', cookie: professorCookie({ school: '  ' }), status: 403 },
  ]) {
    await t.test(label, async () => {
      const originalQuery = pool.query;
      let queried = false;
      pool.query = async () => { queried = true; throw new Error('Unauthorized query must not execute.'); };
      try {
        const response = responseRecorder();
        await dispatch(facultyInternshipOpportunityRoute, {
          cookies: cookie ? { smvdu_token: cookie } : {}, body: {}, params: {}, query: {},
        }, response);
        assert.equal(response.statusCode, status);
        assert.equal(queried, false);
      } finally {
        pool.query = originalQuery;
      }
    });
  }
});

test('faculty internship opportunity returns the existing response for its authenticated professor', async () => {
  const originalQuery = pool.query;
  let queryText;
  let queryValues;
  pool.query = async (query, values) => {
    queryText = query;
    queryValues = values;
    return { rows: [{ professor_id: 'FAC001', internship_area: 'AI' }] };
  };
  try {
    const response = responseRecorder();
    await dispatch(facultyInternshipOpportunityRoute, {
      cookies: { smvdu_token: professorCookie() }, body: {}, params: {}, query: {},
    }, response);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { data: { professor_id: 'FAC001', internship_area: 'AI' } });
    assert.match(queryText, /WHERE\s+professor_id\s*=\s*\$1/i);
    assert.match(queryText, /AND\s+school\s*=\s*\$2/i);
    assert.deepEqual(queryValues, ['FAC001', 'School of CSE']);
  } finally {
    pool.query = originalQuery;
  }
});

test('faculty listing is scoped to the JWT professor and school, and returns null when absent', async () => {
  const originalQuery = pool.query;
  let queryValues;
  pool.query = async (_query, values) => { queryValues = values; return { rows: [] }; };
  try {
    const response = responseRecorder();
    await dispatch(facultyInternshipOpportunityRoute, {
      cookies: { smvdu_token: professorCookie() }, body: {}, params: {}, query: {},
    }, response);
    assert.deepEqual(queryValues, ['FAC001', 'School of CSE']);
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { data: null });
  } finally {
    pool.query = originalQuery;
  }
});

test('faculty listing preserves its error contract on database failure', async () => {
  const originalQuery = pool.query;
  pool.query = async () => { throw new Error('synthetic DB error'); };
  try {
    const response = responseRecorder();
    await dispatch(facultyInternshipOpportunityRoute, {
      cookies: { smvdu_token: professorCookie() }, body: {}, params: {}, query: {},
    }, response);
    assert.equal(response.statusCode, 500);
    assert.deepEqual(response.body, { error: 'Failed to fetch internship opportunity.' });
  } finally {
    pool.query = originalQuery;
  }
});
}
