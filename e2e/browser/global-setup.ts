/**
 * Seeds synthetic data into `smvdu_setu_e2e_test`, starts the Vite dev server
 * (Express mounted at /api) against that database only, and stops it afterwards.
 *
 * Database guard (three independent checks, none of them can reach smvdu_setu_db):
 *  1. env.ts takes credentials only from E2E_* / .env.e2e (never .env);
 *     assertE2eEnvironment() requires DB_NAME === smvdu_setu_e2e_test, E2E_PG_TEST=1
 *     and a local DB_HOST, and verifyLiveIdentity() checks the live session
 *     (database, role, local server address, no elevated rights, no CONNECT on smvdu_setu_db).
 *  2. The seeding pool verifies `current_database()` on every connection.
 *  3. The dev server's own startup line "[DB] Connected to <name>" is read from its
 *     stdout and must name the test database, otherwise the server is killed.
 */
import { spawn, execFileSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BASE_URL, BROWSER_PORT, ROOT, TEST_DB } from './support/env';

const SERVER_START_TIMEOUT_MS = 120_000;
const SYNTHETIC_PASSWORD = 'synthetic-not-a-real-password-hash';

function killTree(child: ChildProcess | undefined) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch { /* already gone */ }
}

async function seed(support: any) {
  const pool = support.createGuardedPool();
  const client = await support.connectGuarded(pool); // asserts current_database()
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    if (row.db !== TEST_DB || row.db === 'smvdu_setu_db') throw new Error(`Refusing to seed database ${row.db}.`);
  } finally {
    client.release();
  }

  await support.resetData();
  const data = await support.seedBaseData(pool, { studentsPerGroup: 10 });

  const addProfessor = async (school: string, label: string, n: number) => {
    const { rows: [row] } = await pool.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ($1, $2, $3, $4, $5, 'Professor') RETURNING professor_id`,
      [`SYNX${n}`, `Synthetic ${label}`, SYNTHETIC_PASSWORD, school, `synx${n}@example.invalid`]);
    return { professor_id: row.professor_id as string, name_of_professor: `Synthetic ${label}`, school };
  };
  const extrasA = [];
  for (let n = 1; n <= 3; n += 1) extrasA.push(await addProfessor(support.SCHOOL_A, `Extra A${n}`, n));
  const extrasB = [await addProfessor(support.SCHOOL_B, 'Extra B1', 4)];

  const { professors } = data;
  for (const professor of [professors.internshipA, professors.projectA, professors.mentorA, ...extrasA,
    professors.internshipB, professors.projectB, professors.mentorB, ...extrasB]) {
    await pool.query(
      `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
       VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
      [professor.professor_id, professor.name_of_professor, professor.school]);
  }
  // Mentor roster for the Project Mentor Allocation spec (School B, session 2025).
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
     VALUES ($1, $2, $3, 'Alpha')`,
    [professors.mentorB.professor_id, professors.mentorB.name_of_professor, support.SCHOOL_B]);
  await pool.end();
  return { professors, extrasA, extrasB };
}

export default async function globalSetup() {
  const support: any = await import('../../server/e2eTestSupport.js');
  support.assertE2eEnvironment();

  // Live identity check before anything is seeded or started.
  const guard: any = await import('../isolated/dbIdentityGuard.mjs');
  const identityPool = support.createGuardedPool();
  const identityClient = await support.connectGuarded(identityPool);
  try {
    const evidence = await guard.verifyLiveIdentity(identityClient, guard.readE2eSettings({ root: ROOT }).settings);
    console.log('[browser-e2e] identity verified', JSON.stringify(evidence));
  } finally {
    identityClient.release();
    await identityPool.end();
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-browser-e2e-'));
  const storage = path.join(tmp, 'private-storage');
  fs.mkdirSync(storage, { recursive: true });
  process.env.E2E_BROWSER_TMP = tmp; // inherited by the worker process

  const handles = await seed(support);
  fs.writeFileSync(path.join(tmp, 'handles.json'), JSON.stringify(handles));

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    DB_NAME: TEST_DB,
    E2E_PG_TEST: '1',
    PORT: String(BROWSER_PORT),
    FIGMA_DEV_SERVER_HOST: '127.0.0.1',
    FIGMA_PUBLIC_URL: '',
    SMVDU_DEV_PRIVATE_STORAGE_DIR: storage,
    SMVDU_PRIVATE_STORAGE_DIR: storage,
  };
  const server = spawn(process.execPath,
    [path.join('node_modules', 'vite', 'bin', 'vite.js')],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });

  let output = '';
  server.stdout?.on('data', chunk => { output += chunk.toString(); });
  server.stderr?.on('data', chunk => { output += chunk.toString(); });
  const teardown = async () => {
    killTree(server);
    fs.rmSync(tmp, { recursive: true, force: true });
  };

  try {
    const started = Date.now();
    let connectedTo: string | null = null;
    while (Date.now() - started < SERVER_START_TIMEOUT_MS) {
      if (server.exitCode !== null) throw new Error(`Dev server exited early (code ${server.exitCode}).`);
      const match = /\[DB\][^\n]*Connected to (\S+)/.exec(output);
      if (match) connectedTo = match[1];
      if (/\[DB\][^\n]*Connection failed/.test(output)) throw new Error('Dev server could not connect to the database.');
      if (connectedTo) {
        if (connectedTo !== TEST_DB) throw new Error(`Dev server connected to ${connectedTo}; expected ${TEST_DB}.`);
        const health = await fetch(`${BASE_URL}/api/health`).catch(() => null);
        if (health?.ok) break;
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    if (connectedTo !== TEST_DB) throw new Error('Dev server did not report a database connection in time.');
    console.log(`[browser-e2e] dev server on ${BASE_URL} connected to ${connectedTo}`);
  } catch (error) {
    await teardown();
    throw error;
  }
  return teardown;
}
