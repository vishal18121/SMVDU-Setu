/**
 * Bug condition exploration tests: api-500-401-503-endpoint-failures-fix, task 1.
 *
 * These tests encode the EXPECTED behavior and are expected to FAIL on unfixed code.
 * Each failure is a counterexample. Do not fix the source from this file.
 *
 * Cases A-E drive the real Express app with `pool.query` stubbed to reject with a chosen
 * Postgres code. Case F is a source check of src/context/AuthContext.tsx because the repo
 * has no DOM or component test harness (no jsdom, no testing-library).
 *
 * Run: node --test server/apiEndpointFailures.exploration.test.js
 *
 * **Validates: Requirements 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 2.5**
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import jwt from 'jsonwebtoken';
import pg from 'pg';

const testSecret = 'api-endpoint-failures-exploration-secret';
const originalCwd = process.cwd();
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-api-failures-test-'));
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
process.env.DB_NAME = 'api_endpoint_failures_test';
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

  const pgError = (code, message) => Object.assign(new Error(message), { code });
  const sign = (payload, expiresIn = '5m') => jwt.sign(payload, testSecret, { expiresIn });

  const coordinator = {
    role: 'professor', professorId: 'FAC001', school: 'School of CSE',
    roles: ['PROJECT_COORDINATOR'],
    permissions: ['ALLOCATE_PROJECT_MENTORS', 'MANAGE_PROJECT_SUBMISSIONS', 'MANAGE_PROJECT_TEAMS'],
  };
  const student = {
    role: 'student', entryNumber: '24BCS001', name: 'Test Student',
    school: 'School of CSE', email: 's@smvdu.ac.in',
  };

  /**
   * Authorization queries (role assignment lookups) succeed so the request reaches the
   * data query, which rejects with the chosen Postgres error.
   */
  async function withSchemaError(error, work) {
    const originalQuery = pool.query;
    const originalConsoleError = console.error;
    const logged = [];
    pool.query = async sql => {
      if (/professor_role_assignments/.test(String(sql))) return { rows: [{ ok: 1 }] };
      throw error;
    };
    console.error = (...args) => { logged.push(args.map(String).join(' ')); };
    try {
      await work(logged);
    } finally {
      pool.query = originalQuery;
      console.error = originalConsoleError;
    }
  }

  async function get(route, user, expiresIn) {
    const response = await fetch(`${base}${route}`, {
      headers: { Cookie: `smvdu_token=${sign(user, expiresIn)}` },
    });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text }; }
    return { status: response.status, body, headers: response.headers };
  }

  function assertSchemaPending(response, { noSqlText = true } = {}) {
    const detail = `${response.status} ${JSON.stringify(response.body)}`;
    assert.equal(response.status, 503, `expected 503, got ${detail}`);
    assert.equal(response.body?.code, 'SCHEMA_MIGRATION_PENDING', detail);
    assert.doesNotMatch(response.body?.error ?? '', /\.sql|\d{8}_\d{3}/, `message names a migration file: ${detail}`);
    assert.match(response.body?.error ?? '', /pending database update/, `message does not mention a pending database update: ${detail}`);
    if (noSqlText) assert.doesNotMatch(response.body.error, /\b(SELECT|FROM|INSERT|relation ")/i, `message leaks SQL: ${detail}`);
  }

  // ── Case A ─────────────────────────────────────────────────────────────────
  test('Case A: GET /project-mentor/2024/teams with 42P01 returns 503 SCHEMA_MIGRATION_PENDING naming a .sql file', async () => {
    await withSchemaError(pgError('42P01', 'relation "project_mentor_teams" does not exist'), async logged => {
      assertSchemaPending(await get('/project-mentor/2024/teams', coordinator));
      assert.ok(logged.some(line => /project_mentor_teams/.test(line)), 'underlying database error was not logged');
    });
  });

  // ── Case B ─────────────────────────────────────────────────────────────────
  test('Case B: GET /student/project-mentor/form1 with 42703 returns 503 SCHEMA_MIGRATION_PENDING naming a .sql file', async () => {
    await withSchemaError(pgError('42703', 'column submission.team_name does not exist'), async () => {
      assertSchemaPending(await get('/student/project-mentor/form1', student));
    });
  });

  // ── Case C ─────────────────────────────────────────────────────────────────
  test('Case C: GET /project-form1/submissions?year=2024 with 42703 returns 503 SCHEMA_MIGRATION_PENDING naming a .sql file', async () => {
    await withSchemaError(pgError('42703', 'column submission.faculty_preferences does not exist'), async () => {
      assertSchemaPending(await get('/project-form1/submissions?year=2024', coordinator));
    });
  });

  // ── Case D ─────────────────────────────────────────────────────────────────
  test('Case D1: GET /project-schedule?year=2024 with 42P01 returns 503 whose message names a .sql file', async () => {
    await withSchemaError(pgError('42P01', 'relation "project_schedule" does not exist'), async () => {
      assertSchemaPending(await get('/project-schedule?year=2024', coordinator));
    });
  });

  test('Case D2: GET /panel-management/project?year=2024 with 42P01 returns 503 whose message names a .sql file', async () => {
    await withSchemaError(pgError('42P01', 'relation "project_panel_batches" does not exist'), async () => {
      assertSchemaPending(await get('/panel-management/project?year=2024', coordinator));
    });
  });

  // ── Case E ─────────────────────────────────────────────────────────────────
  test('Case E: an authenticated request with a token past half its lifetime gets a renewed smvdu_token cookie', async () => {
    // Default lifetime is 30m; 10m remaining is under half.
    const response = await get('/auth/me', student, '10m');
    assert.equal(response.status, 200);
    const cookies = response.headers.getSetCookie();
    const renewed = cookies.find(cookie => cookie.startsWith('smvdu_token='));
    assert.ok(renewed, `no renewed smvdu_token Set-Cookie on an authenticated request near expiry (Set-Cookie: ${JSON.stringify(cookies)})`);
    const newToken = renewed.split(';')[0].slice('smvdu_token='.length);
    const remainingMs = jwt.decode(newToken).exp * 1000 - Date.now();
    assert.ok(remainingMs > 25 * 60 * 1000, `renewed token only has ${Math.round(remainingMs / 1000)}s left`);
  });

  // ── Case F ─────────────────────────────────────────────────────────────────
  test('Case F: AuthProvider clears the user and flags sessionExpired when an /api/ call returns 401', () => {
    const source = fs.readFileSync(new URL('../src/context/AuthContext.tsx', import.meta.url), 'utf8');
    assert.match(source, /sessionExpired/, 'AuthContext exposes no sessionExpired flag');
    assert.match(source, /clearSessionExpired/, 'AuthContext exposes no clearSessionExpired');
    assert.match(source, /window\.fetch\s*=/, 'AuthContext installs no window.fetch wrapper to observe 401 responses');
    assert.match(source, /status\s*===\s*401/, 'AuthContext never inspects a 401 response, so the UI stays signed in after expiry');
  });
}
