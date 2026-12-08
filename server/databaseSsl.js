// Maps the DB_SSL environment setting to the `ssl` option of the pg Pool.
//   unset / empty / false -> undefined (no ssl key; plain connection as before)
//   true                  -> { rejectUnauthorized: true } (verified TLS, Node default CAs)
//   anything else         -> throws
// Certificate verification is never disabled here.
export function readDatabaseSslOption(env = process.env) {
  const raw = env.DB_SSL;
  const value = raw === undefined || raw === null ? '' : String(raw).trim().toLowerCase();
  if (value === '' || value === 'false') return undefined;
  if (value === 'true') return { rejectUnauthorized: true };
  throw new Error('DB_SSL must be "true" or "false".');
}
