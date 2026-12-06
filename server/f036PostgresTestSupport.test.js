import assert from 'node:assert/strict';
import pg from 'pg';
import test from 'node:test';
import { inspectF036TestConfiguration, f036Target } from './f036PostgresTestSupport.js';

const validEnvironment = Object.freeze({
  RUN_F036_POSTGRES_INTEGRATION: '1',
  F036_TEST_DB_HOST: '127.0.0.1',
  F036_TEST_DB_PORT: '55432',
  F036_TEST_DB_NAME: 'smvdu_setu_integration_test',
  F036_TEST_DB_USER: 'smvdu_test_runner',
  F036_TEST_DB_PASSWORD: 'synthetic-test-secret',
  DATABASE_URL: 'postgres://ignored.invalid/ignored',
  PGHOST: '192.0.2.10',
  PGPORT: '5432',
  PGDATABASE: 'smvdu_setu_db',
  PGUSER: 'postgres',
  PGPASSWORD: 'ambient-placeholder',
  PGSSLMODE: 'require',
  PGSSLNEGOTIATION: 'direct',
  PGOPTIONS: '-c role=postgres',
  PGCLIENTENCODING: 'SQL_ASCII',
  PGREPLICATION: 'database',
  PGAPPNAME: 'ambient-app-name',
  PGCONNECT_TIMEOUT: '99',
});

test('F-03.6 integration configuration skips only when no opt-in or prefixed variables exist', () => {
  const result = inspectF036TestConfiguration({});
  assert.equal(result.enabled, false);
  assert.match(result.skipReason, /RUN_F036_POSTGRES_INTEGRATION=1/);
  assert.throws(
    () => inspectF036TestConfiguration({ F036_TEST_DB_PASSWORD: '' }),
    /RUN_F036_POSTGRES_INTEGRATION=1 is required/,
  );
});

test('F-03.6 integration configuration requires every non-empty setting before pool creation', () => {
  for (const missing of [
    'F036_TEST_DB_HOST', 'F036_TEST_DB_PORT', 'F036_TEST_DB_NAME',
    'F036_TEST_DB_USER', 'F036_TEST_DB_PASSWORD',
  ]) {
    const partial = { ...validEnvironment };
    delete partial[missing];
    assert.throws(() => inspectF036TestConfiguration(partial), new RegExp(missing));
  }
  assert.throws(
    () => inspectF036TestConfiguration({ ...validEnvironment, F036_TEST_DB_PASSWORD: '' }),
    /missing or empty F036_TEST_DB_PASSWORD/,
  );
  assert.throws(
    () => inspectF036TestConfiguration({ ...validEnvironment, F036_TEST_DB_PASSWORD: ' \t  ' }),
    /must not be whitespace-only/,
  );
  assert.throws(
    () => inspectF036TestConfiguration({ ...validEnvironment, F036_TEST_DB_PASSWORD: 'bad\0password' }),
    /contains an invalid NUL character/,
  );
  assert.throws(
    () => inspectF036TestConfiguration({ ...validEnvironment, RUN_F036_POSTGRES_INTEGRATION: 'true' }),
    /must be exactly "1"/,
  );
});

test('F-03.6 integration configuration accepts only the exact approved target and variables', () => {
  const result = inspectF036TestConfiguration(validEnvironment);
  assert.equal(result.enabled, true);
  assert.deepEqual({
    host: result.poolConfig.host,
    port: result.poolConfig.port,
    database: result.poolConfig.database,
    user: result.poolConfig.user,
  }, f036Target);
  assert.equal(typeof result.poolConfig.password, 'string');
  assert.ok(result.poolConfig.password.length > 0);
  assert.equal(result.poolConfig.connectionString, undefined,
    'the application DATABASE_URL and ambient PGHOST/PGPORT values do not enter pool configuration');
  assert.equal(result.poolConfig.ssl, false, 'loopback test connections explicitly disable TLS');
  assert.equal(result.poolConfig.sslnegotiation, 'postgres');
  assert.equal(result.poolConfig.options, '-c search_path=public');
  assert.equal(result.poolConfig.client_encoding, 'UTF8');
  assert.equal(result.poolConfig.replication, 'false');
  for (const [name, value] of [
    ['F036_TEST_DB_HOST', 'localhost'],
    ['F036_TEST_DB_HOST', '127.0.0.2'],
    ['F036_TEST_DB_PORT', '5432'],
    ['F036_TEST_DB_PORT', '55432.0'],
    ['F036_TEST_DB_NAME', 'smvdu_setu_db'],
    ['F036_TEST_DB_USER', 'postgres'],
  ]) {
    assert.throws(() => inspectF036TestConfiguration({ ...validEnvironment, [name]: value }), /must be/);
  }
  assert.throws(
    () => inspectF036TestConfiguration({ ...validEnvironment, F036_TEST_DB_OTHER: 'present' }),
    /unsupported F036_TEST_DB_OTHER/,
  );

  const environmentNames = [
    'PGHOST', 'PGPORT', 'PGDATABASE', 'PGUSER', 'PGPASSWORD', 'PGSSLMODE',
    'PGSSLNEGOTIATION', 'PGOPTIONS', 'PGCLIENTENCODING', 'PGREPLICATION',
    'PGAPPNAME', 'PGCONNECT_TIMEOUT',
  ];
  const originalValues = new Map(environmentNames.map(name => [name, process.env[name]]));
  try {
    for (const name of environmentNames) process.env[name] = validEnvironment[name];
    const client = new pg.Client(result.poolConfig);
    assert.equal(client.connectionParameters.host, '127.0.0.1');
    assert.equal(client.connectionParameters.port, 55432);
    assert.equal(client.connectionParameters.database, 'smvdu_setu_integration_test');
    assert.equal(client.connectionParameters.user, 'smvdu_test_runner');
    assert.equal(client.connectionParameters.ssl, false);
    assert.equal(client.connectionParameters.sslnegotiation, 'postgres');
    assert.equal(client.connectionParameters.options, '-c search_path=public');
    assert.equal(client.connectionParameters.client_encoding, 'UTF8');
    assert.equal(client.connectionParameters.replication, 'false');
    assert.equal(client.connectionParameters.application_name, 'smvdu-f036-form2-integration-test');
    assert.equal(client.connectionParameters.connect_timeout, 5);
  } finally {
    for (const [name, value] of originalValues) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
