/**
 * Support for the REAL PostgreSQL acceptance suites (Internship and Project
 * workflows). Every row it writes is synthetic and goes only to the local test
 * database `smvdu_setu_e2e_test`.
 *
 * HOW TO RUN (PowerShell, repository root):
 *   $env:E2E_PG_TEST = '1'
 *   $env:DB_NAME     = 'smvdu_setu_e2e_test'
 *   node --env-file=.env --test server/e2eTestSupport.smoke.postgres.test.js
 *
 * `node --env-file` does NOT override variables that are already set in the
 * process environment, so the `$env:` overrides above win over DB_NAME in .env.
 * The remaining DB_HOST / DB_PORT / DB_USER / DB_PASSWORD / JWT_SECRET come from
 * .env. DB_HOST must be localhost, 127.0.0.1 or ::1.
 *
 * Safety:
 *  - `assertE2eEnvironment()` throws unless E2E_PG_TEST=1, DB_NAME equals the
 *    test database and DB_HOST is local. It runs before server/index.js is
 *    imported, so the app can never open a pool to another database.
 *  - `connectGuarded()` also checks `current_database()` on the live connection.
 *  - Certificate files go to a temp directory (SMVDU_PRIVATE_STORAGE_DIR).
 *
 * Importing server/index.js starts no listener and no background timers; this
 * module mounts the app under /api on an ephemeral port in `startApp()`.
 * Authentication is the `smvdu_token` cookie holding a JWT signed with
 * JWT_SECRET, with the claims the login routes issue.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { certificateStorageEnvironment } from './certificateStorage.js';
import { TEST_DB_NAME, assertSafeTarget, resetTestData } from './scripts/e2eTestDatabase.mjs';

export { TEST_DB_NAME };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);

/** True when the gated suites should run (used for `skip:` in test files). */
export function e2eEnabled() {
  return process.env.E2E_PG_TEST === '1' && process.env.DB_NAME === TEST_DB_NAME;
}

export function assertE2eEnvironment() {
  if (process.env.E2E_PG_TEST !== '1') throw new Error('E2E_PG_TEST=1 is required.');
  if (process.env.DB_NAME !== TEST_DB_NAME) {
    throw new Error(`DB_NAME must be ${TEST_DB_NAME} for the E2E suites.`);
  }
  const host = String(process.env.DB_HOST ?? '').trim().toLowerCase();
  if (!LOCAL_HOSTS.has(host)) throw new Error('DB_HOST must be localhost, 127.0.0.1 or ::1.');
  assertSafeTarget(process.env.DB_NAME, process.env.DB_HOST);
  for (const name of ['DB_USER', 'DB_PASSWORD', 'DB_PORT', 'JWT_SECRET']) {
    if (!process.env[name]) throw new Error(`${name} must be set (from .env or the environment).`);
  }
}

// ── Connections ──────────────────────────────────────────────────────────────

export function createGuardedPool() {
  assertE2eEnvironment();
  return new pg.Pool({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    database: TEST_DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    connectionTimeoutMillis: 5000,
    max: 5,
  });
}

/** Checks out a client and verifies the live database name before use. */
export async function connectGuarded(pool) {
  const client = await pool.connect();
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    if (row.db !== TEST_DB_NAME) throw new Error(`Connected to ${row.db}, expected ${TEST_DB_NAME}.`);
    return client;
  } catch (err) {
    client.release();
    throw err;
  }
}

/** Column list and CHECK/FK definitions of a table (for diagnosing seed errors). */
export async function describeTable(pool, table) {
  const client = await connectGuarded(pool);
  try {
    const cols = await client.query(
      `SELECT column_name, data_type, is_nullable, column_default
         FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = $1
        ORDER BY ordinal_position`, [table]);
    const cons = await client.query(
      `SELECT conname, pg_get_constraintdef(oid) AS def
         FROM pg_constraint
        WHERE conrelid = ('public.' || quote_ident($1))::regclass AND contype IN ('c', 'f', 'u')`,
      [table]);
    return { columns: cols.rows, constraints: cons.rows };
  } finally {
    client.release();
  }
}

// ── App startup ──────────────────────────────────────────────────────────────

/**
 * Starts the real Express app (server/index.js) against the Test DB on an
 * ephemeral loopback port. Returns { baseUrl, request, close }.
 */
export async function startApp() {
  assertE2eEnvironment();
  // Force test mode: `.env` may set NODE_ENV=development, which would make the
  // storage resolver prefer SMVDU_DEV_PRIVATE_STORAGE_DIR over the temp directory.
  process.env.NODE_ENV = 'test';
  delete process.env.SMVDU_DEV_PRIVATE_STORAGE_DIR;
  // Always use a fresh temp directory, even if .env defines the production path.
  const storageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-e2e-storage-'));
  process.env.SMVDU_PRIVATE_STORAGE_DIR = storageDir;
  if (certificateStorageEnvironment() !== 'test') {
    throw new Error('E2E harness must run certificate storage in the test environment.');
  }
  const logLog = console.log;
  console.log = () => {};
  let mod;
  try {
    mod = await import('./index.js');
  } finally {
    console.log = logLog;
  }
  await mod.certificateStorageCapacity.start();

  const root = express();
  root.use('/api', mod.app);
  const server = http.createServer(root);
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api`;

  /** request('GET', '/path', { token, body, headers }) -> { status, body } */
  async function request(method, route, { token, body, headers = {} } = {}) {
    const finalHeaders = { ...headers };
    if (token) finalHeaders.Cookie = `smvdu_token=${token}`;
    let payload;
    if (body !== undefined) {
      finalHeaders['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${route}`, { method, headers: finalHeaders, body: payload });
    const text = await response.text();
    let parsed = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
    return { status: response.status, body: parsed, headers: response.headers };
  }

  async function close() {
    await new Promise(resolve => server.close(resolve));
    await mod.certificateStorageCapacity.stop().catch(() => {});
    await mod.pool.end().catch(() => {});
    fs.rmSync(storageDir, { recursive: true, force: true });
  }

  return { baseUrl, request, close, appModule: mod };
}

// ── Tokens ───────────────────────────────────────────────────────────────────

// Same defaults the professor login route grants (server/index.js BUILTIN_PERMISSIONS).
const ROLE_PERMISSIONS = {
  HOD: [
    'ASSIGN_INTERNSHIP_COORDINATOR', 'ASSIGN_PROJECT_COORDINATOR',
    'CREATE_INTERNSHIP_SCHEDULE', 'EDIT_INTERNSHIP_SCHEDULE', 'PUBLISH_INTERNSHIP_SCHEDULE',
    'CREATE_PROJECT_SCHEDULE', 'EDIT_PROJECT_SCHEDULE', 'PUBLISH_PROJECT_SCHEDULE', 'VIEW_AUDIT_LOG',
  ],
  INTERNSHIP_COORDINATOR: [
    'MANAGE_INTERNSHIP_FORMS', 'MANAGE_INTERNSHIP_SUBMISSIONS', 'MANAGE_INTERNSHIP_PANELS',
    'EVALUATE_INTERNSHIP', 'DOWNLOAD_INTERNSHIP_ATTENDANCE', 'DOWNLOAD_INTERNSHIP_MARKSHEET',
  ],
  PROJECT_COORDINATOR: [
    'MANAGE_PROJECT_FORMS', 'MANAGE_PROJECT_SUBMISSIONS', 'MANAGE_PROJECT_TEAMS',
    'ALLOCATE_PROJECT_MENTORS', 'EVALUATE_PROJECT', 'DOWNLOAD_PROJECT_ATTENDANCE',
    'DOWNLOAD_PROJECT_MARKSHEET',
  ],
};

function signWithAppSecret(claims) {
  return jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: '30m' });
}

/** Student token: claims issued by POST /auth/student. */
export function signStudentToken(student) {
  return signWithAppSecret({
    role: 'student',
    name: student.name,
    school: student.school,
    email: student.college_email,
    entryNumber: student.entry_number,
  });
}

/**
 * Professor token: claims issued by POST /auth/professor. `roles` defaults to
 * the professor's seeded roles; `permissions` to the built-in role defaults.
 */
export function signProfessorToken(professor, overrides = {}) {
  const roles = overrides.roles ?? professor.roles ?? [];
  const permissions = overrides.permissions
    ?? [...new Set(roles.flatMap(role => ROLE_PERMISSIONS[role] ?? []))];
  const roleSessionYears = overrides.roleSessionYears ?? professor.roleSessionYears ?? {};
  return signWithAppSecret({
    role: 'professor',
    name: professor.name_of_professor,
    school: overrides.school ?? professor.school,
    email: professor.professor_mail,
    professorId: professor.professor_id,
    roles,
    permissions,
    sessionYear: overrides.sessionYear ?? professor.sessionYear ?? null,
    roleSessionYears,
  });
}

// ── Synthetic data ───────────────────────────────────────────────────────────

export const SCHOOL_A = 'Synthetic School A';
export const SCHOOL_B = 'Synthetic School B';
export const YEAR_1 = 2025;
export const YEAR_2 = 2026;

const SCHOOL_CODE = { [SCHOOL_A]: 'SA', [SCHOOL_B]: 'SB' };
const pad3 = n => String(n).padStart(3, '0');

/** Entry numbers match ^2.*[0-9]{3}$ and are at most 10 characters, e.g. 26SA001. */
export function entryNumberFor(school, year, n) {
  return `${String(year).slice(2)}${SCHOOL_CODE[school]}${pad3(n)}`;
}

/** CHECK email_entry_match: the address starts with the entry number and ends with @smvdu.ac.in. */
export function collegeEmailFor(entryNumber) {
  return `${entryNumber}@smvdu.ac.in`;
}

const SEED_PASSWORD = 'synthetic-not-a-real-password-hash';

export function buildStudent(school, year, n) {
  const entry = entryNumberFor(school, year, n);
  return {
    entry_number: entry,
    name: `Synthetic Student ${SCHOOL_CODE[school]} ${year} ${n}`,
    college_email: collegeEmailFor(entry),
    school,
    year,
  };
}

async function insertStudent(client, student) {
  await client.query(
    `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [student.name, SEED_PASSWORD, student.college_email, student.entry_number, student.school, student.year],
  );
}

async function insertProfessor(client, professor) {
  // A BEFORE INSERT trigger (generate_professor_id) overwrites professor_id with
  // CSE### from a sequence, so the supplied id is only a placeholder. Read back the
  // real id and store it on the handle.
  const { rows: [row] } = await client.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING professor_id`,
    [professor.professor_id, professor.name_of_professor, SEED_PASSWORD, professor.school,
      professor.professor_mail, professor.designation ?? 'Professor'],
  );
  professor.professor_id = row.professor_id;
}

async function insertAssignment(client, professorId, roleCode, school, sessionYear) {
  await client.query(
    `INSERT INTO public.professor_role_assignments
       (professor_id, role_code, school, session_year, is_active)
     VALUES ($1, $2, $3, $4, TRUE)`,
    [professorId, roleCode, school, sessionYear],
  );
}

function buildProfessor(id, school, label, roleAssignments = []) {
  const roleSessionYears = {};
  for (const { role, sessionYear } of roleAssignments) {
    if (sessionYear) (roleSessionYears[role] ??= []).push(sessionYear);
  }
  return {
    professor_id: id,
    name_of_professor: `Synthetic ${label}`,
    school,
    professor_mail: `${id.toLowerCase()}@example.invalid`,
    roles: [...new Set(roleAssignments.map(r => r.role))],
    roleSessionYears,
    sessionYear: Object.values(roleSessionYears).flat()[0] ?? null,
    assignments: roleAssignments,
  };
}

/**
 * Seeds the base data set and returns handles to it:
 *  - two schools (A, B), two session years (2025, 2026)
 *  - students: `studentsPerGroup` (default 4) per school and year
 *  - School A: general INTERNSHIP_COORDINATOR (session NULL); PROJECT_COORDINATOR for 2026 only
 *  - School B: INTERNSHIP_COORDINATOR for 2025 only; general PROJECT_COORDINATOR
 *  - a mentor professor per school (no coordinator role), to own allocations
 */
export async function seedBaseData(pool, { studentsPerGroup = 4 } = {}) {
  const students = { [SCHOOL_A]: { [YEAR_1]: [], [YEAR_2]: [] }, [SCHOOL_B]: { [YEAR_1]: [], [YEAR_2]: [] } };
  const professors = {
    internshipA: buildProfessor('SYNIA', SCHOOL_A, 'Internship Coordinator A',
      [{ role: 'INTERNSHIP_COORDINATOR', sessionYear: null }]),
    projectA: buildProfessor('SYNPA', SCHOOL_A, 'Project Coordinator A',
      [{ role: 'PROJECT_COORDINATOR', sessionYear: YEAR_2 }]),
    internshipB: buildProfessor('SYNIB', SCHOOL_B, 'Internship Coordinator B',
      [{ role: 'INTERNSHIP_COORDINATOR', sessionYear: YEAR_1 }]),
    projectB: buildProfessor('SYNPB', SCHOOL_B, 'Project Coordinator B',
      [{ role: 'PROJECT_COORDINATOR', sessionYear: null }]),
    mentorA: buildProfessor('SYNMA', SCHOOL_A, 'Mentor A'),
    mentorB: buildProfessor('SYNMB', SCHOOL_B, 'Mentor B'),
  };

  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    for (const school of [SCHOOL_A, SCHOOL_B]) {
      for (const year of [YEAR_1, YEAR_2]) {
        for (let n = 1; n <= studentsPerGroup; n += 1) {
          const student = buildStudent(school, year, n);
          await insertStudent(client, student);
          students[school][year].push(student);
        }
      }
    }
    for (const professor of Object.values(professors)) {
      await insertProfessor(client, professor);
      for (const { role, sessionYear } of professor.assignments) {
        await insertAssignment(client, professor.professor_id, role, professor.school, sessionYear);
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
  return { students, professors };
}

/** Creates a window in public.submission. Does not publish it. */
export async function seedWindow(pool, {
  professorId, year, type, formType,
  startDate = '2000-01-01', endDate = '2099-12-31',
}) {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query(
      `INSERT INTO public.submission (professor_id, year, type, form_type, start_date, end_date)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING submission_id`,
      [professorId, year, type, formType, startDate, endDate],
    );
    return row.submission_id;
  } finally {
    client.release();
  }
}

/** Publishes a window directly (test setup only; the routes do this in production). */
export async function seedPublication(pool, windowId, workflow) {
  const table = workflow === 'INTERNSHIP' ? 'internship_form_publication' : 'project_form_publication';
  const client = await connectGuarded(pool);
  try {
    await client.query(
      `INSERT INTO public.${table} (submission_id) VALUES ($1) ON CONFLICT DO NOTHING`, [windowId]);
  } finally {
    client.release();
  }
}

/** Creates a project_mentor_teams row with members (1 to 3 students). */
export async function seedTeam(pool, { school, session, members, status = 'DRAFT', groupId }) {
  if (members.length < 1 || members.length > 3) throw new Error('A team has 1 to 3 members.');
  const gid = groupId ?? `PRJ-${session}-${members.map(m => m.entry_number.replace(/\D/g, '').slice(-3)).join('-')}-${school === SCHOOL_A ? 'A' : 'B'}`;
  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    const { rows: [team] } = await client.query(
      `INSERT INTO public.project_mentor_teams
         (group_id, school, academic_session, admission_year, degree, created_by, status)
       VALUES ($1, $2, $3, $4, 'BCS', $5, $6)
       RETURNING id, group_id, school, academic_session, status`,
      [gid, school, session, session - 2, members[0].entry_number, status],
    );
    for (const [index, member] of members.entries()) {
      await client.query(
        `INSERT INTO public.project_mentor_team_members
           (team_id, academic_session, entry_number, student_name, member_order)
         VALUES ($1, $2, $3, $4, $5)`,
        [team.id, session, member.entry_number, member.name, index + 1],
      );
    }
    await client.query('COMMIT');
    return { ...team, members };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Inserts a Form-I row for a team (same columns the route writes) and marks the team SUBMITTED. */
export async function seedProjectForm1(pool, { team, windowId, title = 'Synthetic project', domain = 'Synthetic domain', status = 'SUBMITTED' }) {
  const [m1, m2] = team.members;
  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query(
      `INSERT INTO public.project_submission_form1
         (window_id, entry_number, name, project_title, description, project_area,
          member1_name, member1_entry, member2_name, member2_entry,
          session_year, team_name, num_members, team_id, group_id, domain,
          faculty_preferences, submission_sequence, submission_status)
       VALUES ($1, $2, $3, $4, 'Synthetic description', $5, $3, $2, $6, $7,
               $8, $9, $10, $11, $9, $5, '[]'::jsonb,
               nextval('public.project_submission_form1_submission_sequence'), $12)
       RETURNING id`,
      [windowId, m1.entry_number, m1.name, title, domain,
        m2?.name ?? null, m2?.entry_number ?? null,
        team.academic_session, team.group_id, String(team.members.length), team.id, status],
    );
    await client.query(
      `UPDATE public.project_mentor_teams SET status = $2, updated_at = NOW() WHERE id = $1`,
      [team.id, status === 'SUBMITTED' ? 'SUBMITTED' : status]);
    await client.query('COMMIT');
    return row.id;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Seeds an allocation run for a school and session with one assignment per team.
 * `assignments`: [{ teamId, professorId }]; professorId null means WAITLISTED.
 * `published` true gives run status PUBLISHED (Form-II requires this).
 */
export async function seedAllocation(pool, { school, session, executedBy, assignments, published = true }) {
  const client = await connectGuarded(pool);
  try {
    await client.query('BEGIN');
    const { rows: [run] } = await client.query(
      `INSERT INTO public.project_mentor_allocation_runs
         (school, academic_session, status, executed_by, published_by, published_at)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id`,
      [school, session, published ? 'PUBLISHED' : 'EXECUTED', executedBy,
        published ? executedBy : null, published ? new Date() : null],
    );
    for (const { teamId, professorId } of assignments) {
      await client.query(
        `INSERT INTO public.project_mentor_assignments
           (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [run.id, teamId, school, session, professorId, professorId ? 1 : null,
          professorId ? 'ALLOCATED' : 'WAITLISTED'],
      );
      await client.query(
        `UPDATE public.project_mentor_teams SET status = $2, updated_at = NOW() WHERE id = $1`,
        [teamId, professorId ? 'ALLOCATED' : 'WAITLISTED']);
    }
    await client.query('COMMIT');
    return run.id;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Truncates every public table in the Test DB (guarded by the shared helper). */
export async function resetData() {
  assertE2eEnvironment();
  return resetTestData();
}
