/**
 * Preservation tests: api-500-401-503-endpoint-failures-fix, task 2.
 *
 * Observation-first: every expectation below was observed on UNFIXED code and must keep
 * passing after the fix. They cover inputs where the bug condition does NOT hold:
 * non-schema database errors, bad/missing/expired tokens, wrong roles, bad years, the
 * existing 503 bodies of other routes, login/logout cookie options, and fresh tokens.
 *
 * Cases drive the real Express app with `pool.query` stubbed. fast-check is not a
 * dependency, so seeded generators produce the many-input coverage.
 *
 * Run: node --test server/apiEndpointFailures.preservation.test.js
 *
 * **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7**
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'api-endpoint-failures-preservation-secret';
const originalCwd = process.cwd();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-api-preservation-test-'));
const environmentKeys = [
  'JWT_SECRET', 'JWT_EXPIRES', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD',
  'NODE_ENV', 'SMVDU_PRIVATE_STORAGE_DIR',
];
const originalEnvironment = new Map(environmentKeys.map(key => [key, process.env[key]]));
process.chdir(testRoot);
process.env.JWT_SECRET = testSecret;
delete process.env.JWT_EXPIRES; // default 30m lifetime
process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.DB_NAME = 'api_endpoint_failures_preservation_test';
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
  ({ app, pool, certificateStorageCapacity } = await import('./index.js'));
} catch (error) {
  importError = error;
} finally {
  pg.Pool.prototype.connect = originalPoolConnect;
  console.log = originalConsoleLog;
}

let httpServer;
after(async () => {
  if (httpServer) await new Promise(resolve => httpServer.close(resolve));
  try {
    await certificateStorageCapacity?.stop();
  } finally {
    try {
      await pool?.end();
    } finally {
      process.chdir(originalCwd);
      for (const [key, value] of originalEnvironment) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(testRoot, { recursive: true, force: true });
    }
  }
});

if (importError) {
  test('application module imports with isolated database stubs', () => { throw importError; });
} else {
  httpServer = app.listen(0, '127.0.0.1');
  await new Promise(resolve => httpServer.once('listening', resolve));
  const base = `http://127.0.0.1:${httpServer.address().port}`;

  // ── Helpers ────────────────────────────────────────────────────────────────
  const LIFETIME_SECONDS = 30 * 60;
  const pgError = (code, message = 'database failure') => Object.assign(new Error(message), { code });
  const sign = (payload, expiresIn = '5m', secret = testSecret) => jwt.sign(payload, secret, { expiresIn });

  const coordinator = {
    role: 'professor', professorId: 'FAC001', school: 'School of CSE',
    roles: ['PROJECT_COORDINATOR'],
    permissions: ['ALLOCATE_PROJECT_MENTORS', 'MANAGE_PROJECT_SUBMISSIONS', 'MANAGE_PROJECT_TEAMS'],
  };
  const professorWithoutRoles = {
    role: 'professor', professorId: 'FAC002', school: 'School of CSE', roles: [], permissions: [],
  };
  const student = {
    role: 'student', entryNumber: '24BCS001', name: 'Test Student',
    school: 'School of CSE', email: 's@smvdu.ac.in',
  };

  /** Seeded PRNG (mulberry32) so generated cases are reproducible. */
  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const pick = (random, list) => list[Math.floor(random() * list.length)];
  const randomString = (random, alphabet, length) =>
    Array.from({ length }, () => alphabet[Math.floor(random() * alphabet.length)]).join('');

  const COOKIE_SAFE = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_';
  const NON_SCHEMA_CODES = [
    '23503', '23505', '23502', '23514', '40001', '40P01', '57014', '08006', '53300', '22P02', '42601', '42883',
  ];
  function nonSchemaCode(random) {
    if (random() < 0.7) return pick(random, NON_SCHEMA_CODES);
    for (;;) {
      const code = randomString(random, '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', 5);
      if (code !== '42P01' && code !== '42703') return code;
    }
  }

  /**
   * Role-assignment lookups succeed so the request reaches the data query. Every other
   * query is delegated to `onQuery` (defaults to rejecting with `error`).
   */
  async function withPool(onQuery, work) {
    const originalQuery = pool.query;
    const originalConsoleError = console.error;
    const logged = [];
    pool.query = async (sql, params) => {
      if (/professor_role_assignments/.test(String(sql)) && /SELECT 1/.test(String(sql))) return { rows: [{ ok: 1 }] };
      return onQuery(String(sql), params);
    };
    console.error = (...args) => { logged.push(args.map(String).join(' ')); };
    try {
      await work(logged);
    } finally {
      pool.query = originalQuery;
      console.error = originalConsoleError;
    }
  }
  const withDbError = (error, work) => withPool(async () => { throw error; }, work);

  async function request(method, route, { cookie, user, expiresIn, body } = {}) {
    const headers = {};
    const token = cookie ?? (user ? sign(user, expiresIn) : null);
    if (token !== null) headers.Cookie = `smvdu_token=${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${route}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    return { status: response.status, body: json, setCookies: response.headers.getSetCookie() };
  }
  const get = (route, options) => request('GET', route, options);

  const tokenCookies = setCookies => setCookies.filter(cookie => cookie.startsWith('smvdu_token='));
  /** A cookie that carries a (non-empty) token value. */
  const issuedTokens = setCookies => tokenCookies(setCookies).filter(cookie => cookie.split(';')[0].length > 'smvdu_token='.length);
  const attrs = cookie => new Set(cookie.split(';').slice(1).map(part => part.trim().toLowerCase()));

  // ── 3.5: non-schema failures on project-mentor routes stay 500 ─────────────
  const mentorRoutes = [
    { route: '/project-mentor/2024/teams', user: coordinator },
    { route: '/project-mentor/2024/faculty', user: coordinator },
    { route: '/student/project-mentor/form1', user: student },
    { route: '/student/project-mentor/teams', user: student },
    { route: '/student/project-mentor/faculty', user: student },
    { route: '/student/project-mentor/domains', user: student },
  ];

  test('Preservation 3.5: non-schema Postgres codes on project-mentor routes return 500 "Project mentor operation failed." and are logged', async () => {
    const random = rng(20261);
    for (let iteration = 0; iteration < 36; iteration += 1) {
      const { route, user } = pick(random, mentorRoutes);
      const code = nonSchemaCode(random);
      const message = `boom-${randomString(random, 'abcdefghij', 8)}`;
      await withDbError(pgError(code, message), async logged => {
        const response = await get(route, { user });
        const detail = `${route} code=${code}: ${response.status} ${JSON.stringify(response.body)}`;
        assert.equal(response.status, 500, detail);
        assert.deepEqual(response.body, { error: 'Project mentor operation failed.' }, detail);
        assert.ok(logged.some(line => line.includes(message)), `error not logged for ${detail}`);
      });
    }
  });

  test('Preservation 3.5: a plain error without a Postgres code on a project-mentor route returns the same 500', async () => {
    await withDbError(new Error('connection reset'), async () => {
      const response = await get('/project-mentor/2024/teams', { user: coordinator });
      assert.equal(response.status, 500);
      assert.deepEqual(response.body, { error: 'Project mentor operation failed.' });
    });
  });

  test('Preservation 3.5/3.6: a missing project_form_publication object keeps the Form publication 503 message', async () => {
    const expected = {
      error: 'Project forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).',
      code: 'SCHEMA_MIGRATION_PENDING',
    };
    for (const code of ['42P01', '42703']) {
      await withDbError(pgError(code, 'relation "public.project_form_publication" does not exist'), async () => {
        const response = await get('/student/project-mentor/form1', { user: student });
        assert.equal(response.status, 503);
        assert.deepEqual(response.body, expected);
      });
    }
  });

  // ── 3.5: Form-I submissions keeps its 500 for non-schema failures ──────────
  test('Preservation: GET /project-form1/submissions with non-schema errors keeps 500 "Failed to fetch submissions."', async () => {
    const random = rng(20262);
    for (let iteration = 0; iteration < 12; iteration += 1) {
      const code = nonSchemaCode(random);
      await withDbError(pgError(code), async () => {
        const response = await get('/project-form1/submissions?year=2024', { user: coordinator });
        assert.equal(response.status, 500, `code=${code}: ${JSON.stringify(response.body)}`);
        assert.deepEqual(response.body, { error: 'Failed to fetch submissions.' });
      });
    }
  });

  // ── 3.2: missing, malformed and expired tokens ─────────────────────────────
  const authedRoutes = [
    '/auth/me', '/student/best-projects', '/student/internship-opportunities',
    '/project-mentor/2024/teams', '/project-form1/submissions?year=2024', '/project-schedule?year=2024',
  ];

  test('Preservation 3.2: a missing cookie returns 401 "Not authenticated." with no token cookie', async () => {
    for (const route of authedRoutes) {
      const response = await get(route);
      assert.equal(response.status, 401, route);
      assert.deepEqual(response.body, { error: 'Not authenticated.' }, route);
      assert.equal(issuedTokens(response.setCookies).length, 0, `${route} issued a token`);
    }
  });

  function badToken(random) {
    const kind = Math.floor(random() * 5);
    const segment = () => randomString(random, COOKIE_SAFE, 4 + Math.floor(random() * 40));
    if (kind === 0) return segment(); // not a JWT at all
    if (kind === 1) return `${segment()}.${segment()}.${segment()}`; // JWT-shaped garbage
    if (kind === 2) return sign(student, '5m', `wrong-${segment()}`); // wrong signing secret
    if (kind === 3) return jwt.sign(student, testSecret, { expiresIn: -(60 + Math.floor(random() * 3600)) }); // expired
    // alg "none" token
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ ...student, exp: Math.floor(Date.now() / 1000) + 600 })}.`;
  }

  test('Preservation 3.2: malformed, wrong-secret, expired and unsigned tokens return 401 "Session expired..." with no renewed cookie', async () => {
    const random = rng(20263);
    for (let iteration = 0; iteration < 40; iteration += 1) {
      const route = pick(random, authedRoutes);
      const response = await get(route, { cookie: badToken(random) });
      assert.equal(response.status, 401, route);
      assert.deepEqual(response.body, { error: 'Session expired. Please log in again.' }, route);
      assert.equal(issuedTokens(response.setCookies).length, 0, `${route} issued a token for an invalid session`);
    }
  });

  // ── 3.3: wrong role returns 403 ────────────────────────────────────────────
  test('Preservation 3.3: students are rejected from coordinator routes and professors from student routes with 403', async () => {
    const studentOnCoordinatorRoutes = [
      '/project-mentor/2024/teams', '/project-form1/submissions?year=2024', '/project-schedule?year=2024',
    ];
    for (const route of studentOnCoordinatorRoutes) {
      const response = await get(route, { user: student });
      assert.equal(response.status, 403, `${route}: ${JSON.stringify(response.body)}`);
    }
    const professorOnStudentRoutes = [
      '/student/best-projects', '/student/internship-opportunities', '/student/project-mentor/form1',
      '/student/project-mentor/teams',
    ];
    for (const route of professorOnStudentRoutes) {
      const response = await get(route, { user: coordinator });
      assert.equal(response.status, 403, `${route}: ${JSON.stringify(response.body)}`);
    }
  });

  test('Preservation 3.3: a professor with no roles gets 403 from project-mentor, submissions and schedule routes', async () => {
    const originalQuery = pool.query;
    pool.query = async () => ({ rows: [] }); // no active assignment, no data
    try {
      for (const route of ['/project-mentor/2024/teams', '/project-form1/submissions?year=2024', '/project-schedule?year=2024']) {
        const response = await get(route, { user: professorWithoutRoles });
        assert.equal(response.status, 403, `${route}: ${JSON.stringify(response.body)}`);
      }
    } finally {
      pool.query = originalQuery;
    }
  });

  // ── 3.4: invalid years return 400 ──────────────────────────────────────────
  test('Preservation 3.4: project-mentor session years that are not four digits in 2000-2099 return 400', async () => {
    const random = rng(20264);
    const invalidYears = ['abc', '202', '20245', '1999', '2100', '20.4', '-202', 'NaN'];
    for (let iteration = 0; iteration < 24; iteration += 1) {
      const year = iteration < invalidYears.length
        ? invalidYears[iteration]
        : pick(random, [randomString(random, 'abcxyz', 4), String(Math.floor(random() * 1000)), String(100000 + Math.floor(random() * 900000))]);
      const response = await get(`/project-mentor/${encodeURIComponent(year)}/teams`, { user: coordinator });
      assert.equal(response.status, 400, `year=${year}: ${JSON.stringify(response.body)}`);
      assert.deepEqual(response.body, { error: 'Academic session must be a four-digit year.' }, `year=${year}`);
    }
  });

  test('Preservation 3.4: GET /project-form1/submissions with a non-four-digit year returns 400', async () => {
    const random = rng(20265);
    for (let iteration = 0; iteration < 12; iteration += 1) {
      const year = pick(random, [
        randomString(random, 'abcxyz', 4), String(Math.floor(random() * 1000)),
        String(10000 + Math.floor(random() * 90000)), '20 24', '2024x',
      ]);
      const response = await get(`/project-form1/submissions?year=${encodeURIComponent(year)}`, { user: coordinator });
      assert.equal(response.status, 400, `year=${year}: ${JSON.stringify(response.body)}`);
      assert.deepEqual(response.body, { error: 'year must be a valid four-digit academic year.' });
    }
  });

  // ── 3.6: existing 503 bodies of other routes ───────────────────────────────
  test('Preservation 3.6: GET /student/best-projects with a missing schema keeps its 503 body', async () => {
    for (const code of ['42P01', '42703']) {
      await withDbError(pgError(code), async () => {
        const response = await get('/student/best-projects', { user: student });
        assert.equal(response.status, 503, JSON.stringify(response.body));
        assert.deepEqual(response.body, {
          error: 'Best Projects are not available yet. An administrator must apply a pending database update before this feature can be used.',
          code: 'SCHEMA_MIGRATION_PENDING',
        });
      });
    }
  });

  test('Preservation 3.6: internship routes with a missing schema keep their 503 body', async () => {
    const expected = {
      error: 'Internship forms are unavailable: schema migration pending (a pending database update must be applied by an administrator).',
      code: 'SCHEMA_MIGRATION_PENDING',
    };
    for (const code of ['42P01', '42703']) {
      await withDbError(pgError(code), async () => {
        const response = await get('/student/internship-opportunities', { user: student });
        assert.equal(response.status, 503, JSON.stringify(response.body));
        assert.deepEqual(response.body, expected);
      });
    }
  });

  test('Preservation 3.6: GET /student/internship-opportunities with a non-schema error keeps its 500', async () => {
    const random = rng(20266);
    for (let iteration = 0; iteration < 6; iteration += 1) {
      await withDbError(pgError(nonSchemaCode(random)), async () => {
        const response = await get('/student/internship-opportunities', { user: student });
        assert.equal(response.status, 500);
        assert.deepEqual(response.body, { error: 'Failed to fetch your internship opportunities.' });
      });
    }
  });

  // ── 3.1: 200 payloads on a healthy database ────────────────────────────────
  test('Preservation 3.1: healthy requests keep their 200 payloads', async () => {
    await withPool(async () => ({ rows: [] }), async () => {
      const opportunities = await get('/student/internship-opportunities', { user: student });
      assert.equal(opportunities.status, 200);
      assert.deepEqual(opportunities.body, { data: [] });

      const me = await get('/auth/me', { user: student });
      assert.equal(me.status, 200);
      const { iat, exp, ...expectedUser } = jwt.decode(sign(student));
      assert.deepEqual(me.body, { user: expectedUser });
    });
  });

  // ── 3.7: login and logout cookie options ───────────────────────────────────
  test('Preservation 3.7: POST /auth/student sets smvdu_token with HttpOnly, SameSite=Strict, 30 minute Max-Age', async () => {
    const password = 'Passw0rd!123';
    const hash = bcrypt.hashSync(password, 4);
    await withPool(async sql => {
      if (/student_login/.test(sql)) {
        return { rows: [{ name: 'Test Student', password: hash, college_email: 's@smvdu.ac.in', entry_number: '24BCS001', school: 'School of CSE' }] };
      }
      return { rows: [] };
    }, async () => {
      const response = await request('POST', '/auth/student', { body: { identifier: '24BCS001', password } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const cookies = issuedTokens(response.setCookies);
      assert.equal(cookies.length, 1, JSON.stringify(response.setCookies));
      const flags = attrs(cookies[0]);
      assert.ok(flags.has('httponly'), cookies[0]);
      assert.ok(flags.has('samesite=strict'), cookies[0]);
      assert.ok(flags.has('path=/'), cookies[0]);
      assert.ok(flags.has('max-age=1800'), cookies[0]);
      assert.ok(!flags.has('secure'), `Secure must only be set in production: ${cookies[0]}`);
      const claims = jwt.verify(cookies[0].split(';')[0].slice('smvdu_token='.length), testSecret);
      assert.equal(claims.role, 'student');
      assert.equal(claims.entryNumber, '24BCS001');
      assert.equal(claims.exp - claims.iat, LIFETIME_SECONDS);
    });
  });

  test('Preservation 3.7: POST /auth/professor sets smvdu_token with HttpOnly, SameSite=Strict, 30 minute Max-Age', async () => {
    const password = 'Passw0rd!123';
    const hash = bcrypt.hashSync(password, 4);
    await withPool(async sql => {
      if (/professor_login/.test(sql)) {
        return { rows: [{ professor_id: 'FAC001', name_of_professor: 'Prof Test', password: hash, school: 'School of CSE', professor_mail: 'p@smvdu.ac.in' }] };
      }
      if (/professor_role_assignments/.test(sql)) return { rows: [{ role_code: 'PROJECT_COORDINATOR', session_year: 2024 }] };
      return { rows: [] };
    }, async () => {
      const response = await request('POST', '/auth/professor', { body: { identifier: 'FAC001', password } });
      assert.equal(response.status, 200, JSON.stringify(response.body));
      const cookies = issuedTokens(response.setCookies);
      assert.equal(cookies.length, 1, JSON.stringify(response.setCookies));
      const flags = attrs(cookies[0]);
      assert.ok(flags.has('httponly'), cookies[0]);
      assert.ok(flags.has('samesite=strict'), cookies[0]);
      assert.ok(flags.has('path=/'), cookies[0]);
      assert.ok(flags.has('max-age=1800'), cookies[0]);
      assert.ok(!flags.has('secure'), cookies[0]);
      const claims = jwt.verify(cookies[0].split(';')[0].slice('smvdu_token='.length), testSecret);
      assert.equal(claims.professorId, 'FAC001');
      assert.deepEqual(claims.roles, ['PROJECT_COORDINATOR']);
    });
  });

  test('Preservation 3.7: POST /auth/logout clears smvdu_token with HttpOnly and SameSite=Strict and issues no token', async () => {
    for (const user of [student, coordinator]) {
      // Use a token in its renewal window to prove logout never re-sets a token.
      const response = await request('POST', '/auth/logout', { user, expiresIn: '10m' });
      assert.equal(response.status, 200);
      assert.deepEqual(response.body, { success: true });
      assert.equal(issuedTokens(response.setCookies).length, 0, JSON.stringify(response.setCookies));
      const cleared = tokenCookies(response.setCookies);
      assert.equal(cleared.length, 1, JSON.stringify(response.setCookies));
      const flags = attrs(cleared[0]);
      assert.ok(flags.has('httponly'), cleared[0]);
      assert.ok(flags.has('samesite=strict'), cleared[0]);
      assert.ok([...flags].some(flag => flag.startsWith('expires=thu, 01 jan 1970')), cleared[0]);
    }
  });

  test('Preservation 3.7: failed logins do not set a token cookie', async () => {
    await withPool(async () => ({ rows: [] }), async () => {
      const response = await request('POST', '/auth/student', { body: { identifier: '24BCS999', password: 'Passw0rd!123' } });
      assert.equal(response.status, 401);
      assert.deepEqual(response.body, { error: 'Invalid credentials.' });
      assert.equal(issuedTokens(response.setCookies).length, 0);
    });
  });

  // ── Fresh tokens are not reissued ──────────────────────────────────────────
  test('Preservation: a token in the first half of its lifetime is not reissued', async () => {
    const random = rng(20267);
    for (let iteration = 0; iteration < 16; iteration += 1) {
      // 16 to 30 minutes remaining of a 30 minute lifetime: clear of the half-lifetime boundary.
      const remaining = 16 * 60 + Math.floor(random() * (14 * 60));
      const user = pick(random, [student, coordinator]);
      const response = await get('/auth/me', { user, expiresIn: remaining });
      assert.equal(response.status, 200);
      assert.equal(
        tokenCookies(response.setCookies).length, 0,
        `token with ${remaining}s remaining was reissued: ${JSON.stringify(response.setCookies)}`,
      );
    }
  });
}
