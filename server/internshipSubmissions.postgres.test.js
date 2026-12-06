import assert from 'node:assert/strict';
import pg from 'pg';
import test from 'node:test';
import {
  activeInternshipCoordinatorAssignmentQuery,
  coordinatorInternshipSubmissionsQuery,
} from './internshipSubmissionsQuery.js';

const integrationFlagName = 'RUN_F13_POSTGRES_INTEGRATION';
const dedicatedDatabase = 'smvdu_f13_integration_test';
const requiredDatabaseVariables = [
  'F13_TEST_DB_HOST',
  'F13_TEST_DB_PORT',
  'F13_TEST_DB_NAME',
  'F13_TEST_DB_USER',
  'F13_TEST_DB_PASSWORD',
];
const hasOwnEnvironmentVariable = name => Object.prototype.hasOwnProperty.call(process.env, name);
const suppliedDatabaseVariables = Object.keys(process.env).filter(name => name.startsWith('F13_TEST_DB_'));
const integrationFlagPresent = hasOwnEnvironmentVariable(integrationFlagName);
const integrationFlag = process.env[integrationFlagName];
let integrationSkipReason;
let integrationPoolConfig;

if (!integrationFlagPresent) {
  if (suppliedDatabaseVariables.length > 0) {
    throw new Error(
      `F-13 PostgreSQL integration configuration error: ${integrationFlagName}=1 is required when any F13_TEST_DB_* variable is present.`,
    );
  }
  integrationSkipReason = 'F-13 PostgreSQL integration test not enabled; set RUN_F13_POSTGRES_INTEGRATION=1 to run it.';
} else {
  if (integrationFlag !== '1') {
    throw new Error(`F-13 PostgreSQL integration configuration error: ${integrationFlagName} must be exactly "1" when present.`);
  }

  const missingVariables = requiredDatabaseVariables.filter(name =>
    !hasOwnEnvironmentVariable(name) || process.env[name].length === 0);
  if (missingVariables.length > 0) {
    throw new Error(`F-13 PostgreSQL integration configuration error: missing or empty ${missingVariables.join(', ')}.`);
  }

  const unexpectedVariables = suppliedDatabaseVariables.filter(name => !requiredDatabaseVariables.includes(name));
  if (unexpectedVariables.length > 0) {
    throw new Error(`F-13 PostgreSQL integration configuration error: unsupported ${unexpectedVariables.join(', ')}.`);
  }

  if (process.env.F13_TEST_DB_HOST !== '127.0.0.1') {
    throw new Error('F-13 PostgreSQL integration configuration error: F13_TEST_DB_HOST must be 127.0.0.1.');
  }
  if (process.env.F13_TEST_DB_PORT !== '5433') {
    throw new Error('F-13 PostgreSQL integration configuration error: F13_TEST_DB_PORT must be 5433.');
  }
  if (process.env.F13_TEST_DB_NAME !== dedicatedDatabase) {
    throw new Error(`F-13 PostgreSQL integration configuration error: F13_TEST_DB_NAME must be ${dedicatedDatabase}.`);
  }
  if (!process.env.F13_TEST_DB_USER.trim() ||
      process.env.F13_TEST_DB_USER !== process.env.F13_TEST_DB_USER.trim() ||
      process.env.F13_TEST_DB_USER.includes('\0')) {
    throw new Error('F-13 PostgreSQL integration configuration error: F13_TEST_DB_USER is malformed.');
  }
  if (process.env.F13_TEST_DB_PASSWORD.includes('\0')) {
    throw new Error('F-13 PostgreSQL integration configuration error: F13_TEST_DB_PASSWORD is malformed.');
  }

  integrationPoolConfig = {
    host: process.env.F13_TEST_DB_HOST,
    port: Number(process.env.F13_TEST_DB_PORT),
    database: process.env.F13_TEST_DB_NAME,
    user: process.env.F13_TEST_DB_USER,
    password: process.env.F13_TEST_DB_PASSWORD,
    connectionTimeoutMillis: 3000,
    max: 1,
  };
}

test('F-13 PostgreSQL integration: general assignment remains school and year scoped', {
  skip: integrationSkipReason ?? false,
}, async () => {
  const pool = new pg.Pool(integrationPoolConfig);
  let client;
  let transactionStarted = false;

  try {
    client = await pool.connect();
    const { rows: [metadata] } = await client.query(
      `SELECT current_database() AS database,
              current_setting('port') AS port,
              host(inet_server_addr()) AS server_address`,
    );
    assert.equal(metadata.database, dedicatedDatabase, 'connected to the dedicated F-13 test database');
    assert.equal(metadata.port, '5433', 'server reports the isolated port');
    assert.equal(metadata.server_address, '127.0.0.1', 'server reports loopback address');

    const { rows: [catalog] } = await client.query(
      `SELECT count(*)::integer AS relation_count
         FROM pg_class AS relation
         JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname NOT IN ('pg_catalog', 'information_schema')
          AND namespace.nspname NOT LIKE 'pg_toast%'
          AND relation.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
    );
    assert.equal(catalog.relation_count, 0, 'dedicated database must be blank before synthetic fixtures are created');

    await client.query('BEGIN');
    transactionStarted = true;

    await client.query(`CREATE TABLE public.student_login (
      entry_number text PRIMARY KEY,
      school text NOT NULL
    )`);
    await client.query(`CREATE TABLE public.professor_role_assignments (
      professor_id text NOT NULL,
      role_code text NOT NULL,
      school text NOT NULL,
      is_active boolean NOT NULL,
      session_year integer NULL
    )`);
    await client.query(`CREATE TABLE public.internship_submission_form2 (
      entry_number text NOT NULL REFERENCES public.student_login(entry_number),
      name text NOT NULL,
      college_email text NOT NULL,
      mode text NOT NULL,
      title_of_work text NOT NULL,
      internship_area text NOT NULL,
      location text NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      github_link text NULL,
      certificate_image text NULL,
      session_year integer NULL
    )`);
    await client.query(`CREATE TABLE public.internship_submission_form1 (
      entry_number text NOT NULL REFERENCES public.student_login(entry_number),
      name text NOT NULL,
      college_email text NOT NULL,
      mode text NOT NULL,
      title_of_work text NOT NULL,
      internship_area text NOT NULL,
      location text NULL,
      start_date date NOT NULL,
      end_date date NOT NULL,
      session_year integer NOT NULL
    )`);

    await client.query(
      `INSERT INTO public.student_login (entry_number, school)
       VALUES ($1, $2), ($3, $4), ($5, $6)`,
      [
        'F13-SYNTH-A-2026', 'F13 Test School A',
        'F13-SYNTH-A-2025', 'F13 Test School A',
        'F13-SYNTH-B-2026', 'F13 Test School B',
      ],
    );
    await client.query(
      `INSERT INTO public.professor_role_assignments
         (professor_id, role_code, school, is_active, session_year)
       VALUES ($1, 'INTERNSHIP_COORDINATOR', $2, TRUE, NULL)`,
      ['F13-SYNTH-PROF-A', 'F13 Test School A'],
    );
    await client.query(
      `INSERT INTO public.internship_submission_form2
         (entry_number, name, college_email, mode, title_of_work,
          internship_area, location, start_date, end_date, github_link, session_year)
       VALUES
         ('F13-SYNTH-A-2026', 'Synthetic A 2026', 'a2026@example.invalid', 'online',
          'Synthetic internship A 2026', 'Testing', NULL, DATE '2026-01-01', DATE '2026-02-01', NULL, 2026),
         ('F13-SYNTH-A-2025', 'Synthetic A 2025', 'a2025@example.invalid', 'online',
          'Synthetic internship A 2025', 'Testing', NULL, DATE '2025-01-01', DATE '2025-02-01', NULL, 2025),
         ('F13-SYNTH-B-2026', 'Synthetic B 2026', 'b2026@example.invalid', 'online',
          'Synthetic internship B 2026', 'Testing', NULL, DATE '2026-01-01', DATE '2026-02-01', NULL, 2026)`,
    );

    await client.query(
      `INSERT INTO public.internship_submission_form1
         (entry_number, name, college_email, mode, title_of_work, internship_area, location, start_date, end_date, session_year)
       SELECT entry_number, name, college_email, mode, title_of_work, internship_area, location, start_date, end_date, session_year
         FROM public.internship_submission_form2`,
    );

    await client.query(
      `INSERT INTO public.internship_submission_form1
         (entry_number, name, college_email, mode, title_of_work, internship_area, location, start_date, end_date, session_year)
       SELECT entry_number, name, college_email, mode, title_of_work, internship_area, location, start_date, end_date, session_year
         FROM public.internship_submission_form2`,
    );

    const assignment = await client.query(
      activeInternshipCoordinatorAssignmentQuery,
      ['F13-SYNTH-PROF-A', 'F13 Test School A', 2026],
    );
    assert.equal(assignment.rowCount, 1, 'the NULL-year general assignment authorizes its school coordinator');

    const { rows } = await client.query(
      coordinatorInternshipSubmissionsQuery,
      [2026, 'F13 Test School A'],
    );
    assert.deepEqual(
      rows.map(row => ({ session_year: row.session_year, entry_number: row.entry_number })),
      [{ session_year: 2026, entry_number: 'F13-SYNTH-A-2026' }],
      'only School A submissions for the requested year should be returned',
    );
    assert.equal(rows.some(row => row.entry_number === 'F13-SYNTH-B-2026'), false, 'School B record is excluded');
    assert.equal(rows.some(row => row.entry_number === 'F13-SYNTH-A-2025'), false, 'other-year record is excluded');
    assert.equal(rows.some(row => 'certificate_image' in row || 'certificate_url' in row), false, 'certificate storage keys and URLs are not selected');
  } finally {
    try {
      if (client && transactionStarted) await client.query('ROLLBACK');
    } finally {
      try {
        if (client) client.release();
      } finally {
        await pool.end();
      }
    }
  }
});
