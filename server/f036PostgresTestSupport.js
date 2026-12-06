import pg from 'pg';

const INTEGRATION_FLAG = 'RUN_F036_POSTGRES_INTEGRATION';
const ENV_PREFIX = 'F036_TEST_DB_';
const REQUIRED_DATABASE_VARIABLES = [
  'F036_TEST_DB_HOST',
  'F036_TEST_DB_PORT',
  'F036_TEST_DB_NAME',
  'F036_TEST_DB_USER',
  'F036_TEST_DB_PASSWORD',
];
const EXPECTED_TARGET = Object.freeze({
  host: '127.0.0.1',
  port: 55432,
  database: 'smvdu_setu_integration_test',
  user: 'smvdu_test_runner',
});

const owns = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

function configurationError(message) {
  return new Error(`F-03.6 PostgreSQL integration configuration error: ${message}`);
}

export function inspectF036TestConfiguration(env = process.env) {
  const suppliedDatabaseVariables = Object.keys(env).filter(name => name.startsWith(ENV_PREFIX));
  const flagPresent = owns(env, INTEGRATION_FLAG);

  if (!flagPresent) {
    if (suppliedDatabaseVariables.length) {
      throw configurationError(`${INTEGRATION_FLAG}=1 is required when any ${ENV_PREFIX} variable is present.`);
    }
    return {
      enabled: false,
      skipReason: `F-03.6 PostgreSQL integration tests not enabled; set ${INTEGRATION_FLAG}=1 to run them.`,
    };
  }

  if (env[INTEGRATION_FLAG] !== '1') {
    throw configurationError(`${INTEGRATION_FLAG} must be exactly "1" when present.`);
  }

  const missing = REQUIRED_DATABASE_VARIABLES.filter(name =>
    !owns(env, name) || typeof env[name] !== 'string' || env[name].length === 0);
  if (missing.length) throw configurationError(`missing or empty ${missing.join(', ')}.`);

  const unexpected = suppliedDatabaseVariables.filter(name => !REQUIRED_DATABASE_VARIABLES.includes(name));
  if (unexpected.length) throw configurationError(`unsupported ${unexpected.join(', ')}.`);

  if (env.F036_TEST_DB_HOST !== EXPECTED_TARGET.host) {
    throw configurationError('F036_TEST_DB_HOST must be 127.0.0.1.');
  }
  if (env.F036_TEST_DB_PORT !== String(EXPECTED_TARGET.port)) {
    throw configurationError('F036_TEST_DB_PORT must be 55432.');
  }
  if (env.F036_TEST_DB_NAME !== EXPECTED_TARGET.database) {
    throw configurationError(`F036_TEST_DB_NAME must be ${EXPECTED_TARGET.database}.`);
  }
  if (env.F036_TEST_DB_USER !== EXPECTED_TARGET.user) {
    throw configurationError(`F036_TEST_DB_USER must be ${EXPECTED_TARGET.user}.`);
  }
  if (!env.F036_TEST_DB_PASSWORD.trim()) {
    throw configurationError('F036_TEST_DB_PASSWORD must not be whitespace-only.');
  }
  if (env.F036_TEST_DB_PASSWORD.includes('\0')) {
    throw configurationError('F036_TEST_DB_PASSWORD contains an invalid NUL character.');
  }

  return {
    enabled: true,
    skipReason: undefined,
    poolConfig: {
      host: EXPECTED_TARGET.host,
      port: EXPECTED_TARGET.port,
      database: EXPECTED_TARGET.database,
      user: EXPECTED_TARGET.user,
      password: env.F036_TEST_DB_PASSWORD,
      ssl: false,
      sslnegotiation: 'postgres',
      client_encoding: 'UTF8',
      options: '-c search_path=public',
      replication: 'false',
      connectionTimeoutMillis: 5000,
      max: 8,
      application_name: 'smvdu-f036-form2-integration-test',
    },
  };
}

export const f036TestConfiguration = inspectF036TestConfiguration();

export async function assertF036ServerIdentity(client) {
  const { rows: [identity] } = await client.query(
    `SELECT current_database() AS database,
            current_user AS role,
            current_setting('port') AS port,
            host(inet_server_addr()) AS server_address`,
  );
  if (identity.database !== EXPECTED_TARGET.database ||
      identity.role !== EXPECTED_TARGET.user ||
      identity.port !== String(EXPECTED_TARGET.port) ||
      identity.server_address !== EXPECTED_TARGET.host) {
    throw configurationError('server-reported connection identity does not match the approved isolated target.');
  }
}

export function createF036Pool() {
  const configuration = f036TestConfiguration;
  if (!configuration.enabled || !configuration.poolConfig) {
    throw configurationError('integration opt-in and all exact target variables are required before pool creation.');
  }

  // The config is built only from the five F036_TEST_DB_* variables above;
  // application .env, DATABASE_URL and PostgreSQL defaults are never consulted.
  const pool = new pg.Pool(configuration.poolConfig);
  let ended = false;

  const acquireClient = async () => {
    if (ended) throw new Error('F-03.6 integration pool is already closed.');
    const client = await pool.connect();
    try {
      await assertF036ServerIdentity(client);
      return client;
    } catch (error) {
      client.release(error);
      throw error;
    }
  };

  const guardedPool = {
    connect: acquireClient,
    async query(...args) {
      const client = await acquireClient();
      try {
        return await client.query(...args);
      } finally {
        client.release();
      }
    },
    on(...args) {
      pool.on(...args);
      return guardedPool;
    },
    async end() {
      if (ended) return;
      ended = true;
      await pool.end();
    },
  };
  return guardedPool;
}

export const f036Target = EXPECTED_TARGET;
