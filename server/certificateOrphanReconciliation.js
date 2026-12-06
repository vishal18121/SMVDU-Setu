import path from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { inspectPrivateCertificateStorageFiles } from './certificateStorage.js';
import { readCertificateCapacitySettings } from './certificateStorageCapacity.js';

const opaqueKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const stagingKeyPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.part$/i;

export function buildCertificateOrphanDryRun(files, referencedKeys, { now = Date.now(), graceMs } = {}) {
  if (!Array.isArray(files) || !(referencedKeys instanceof Set) || !Number.isSafeInteger(graceMs) || graceMs < 1)
    throw new TypeError('Files, reference keys, and a positive grace period are required.');

  const staleBefore = now - graceMs;
  const stagingCandidates = [];
  const objectCandidates = [];
  let unclassifiedCount = 0;
  let unclassifiedBytes = 0n;

  for (const file of files) {
    const bytes = typeof file.size === 'bigint' ? file.size : BigInt(file.size);
    const modifiedAt = Number(file.modifiedAt);
    const ageMs = now - modifiedAt;
    if (!Number.isFinite(modifiedAt) || modifiedAt > staleBefore) continue;

    if (file.area === 'staging' && stagingKeyPattern.test(file.name)) {
      stagingCandidates.push({ key: file.name, bytes: bytes.toString(), ageMs });
    } else if (file.area === 'objects' && opaqueKeyPattern.test(file.name)) {
      if (!referencedKeys.has(file.name))
        objectCandidates.push({ key: file.name, bytes: bytes.toString(), ageMs });
    } else {
      unclassifiedCount += 1;
      unclassifiedBytes += bytes;
    }
  }

  const summarize = list => ({
    count: list.length,
    bytes: list.reduce((total, item) => total + BigInt(item.bytes), 0n).toString(),
    candidates: list.sort((a, b) => a.key.localeCompare(b.key)),
  });
  return Object.freeze({
    mode: 'dry-run',
    graceMs,
    staleBefore,
    staging: summarize(stagingCandidates),
    unreferencedObjects: summarize(objectCandidates),
    unclassified: { count: unclassifiedCount, bytes: unclassifiedBytes.toString() },
  });
}

function requiredDatabaseConfig(environment) {
  const config = {
    host: environment.DB_HOST,
    port: Number(environment.DB_PORT),
    database: environment.DB_NAME,
    user: environment.DB_USER,
    password: environment.DB_PASSWORD,
  };
  if (Object.values(config).some(value => value === undefined || value === '') ||
      !Number.isInteger(config.port) || config.port < 1 || config.port > 65535)
    throw new Error('Database connection configuration is incomplete.');
  return config;
}

export async function runCertificateOrphanDryRun({ environment = process.env, argv = process.argv.slice(2), Client = pg.Client } = {}) {
  if (argv.length !== 1 || argv[0] !== '--dry-run' || environment.SMVDU_CERTIFICATE_ORPHAN_RECONCILIATION !== '1')
    throw new Error('Explicit dry-run required: set SMVDU_CERTIFICATE_ORPHAN_RECONCILIATION=1 and pass --dry-run.');
  const settings = readCertificateCapacitySettings(environment);
  const files = await inspectPrivateCertificateStorageFiles(environment.SMVDU_PRIVATE_STORAGE_DIR);
  const client = new Client(requiredDatabaseConfig(environment));
  let connected = false;
  let transactionStarted = false;
  try {
    await client.connect();
    connected = true;
    await client.query('BEGIN READ ONLY');
    transactionStarted = true;
    const { rows } = await client.query(
      `SELECT certificate_image
         FROM public.internship_submission_form2
        WHERE certificate_image ~* $1`,
      ['^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'],
    );
    const referencedKeys = new Set(rows.map(row => row.certificate_image).filter(value => typeof value === 'string'));
    const report = buildCertificateOrphanDryRun(files, referencedKeys, {
      now: Date.now(),
      graceMs: settings.orphanGraceMs,
    });
    await client.query('ROLLBACK');
    transactionStarted = false;
    return report;
  } catch {
    if (connected && transactionStarted) {
      try { await client.query('ROLLBACK'); } catch {}
    }
    throw new Error('Certificate orphan dry-run could not complete safely.');
  } finally {
    if (connected) await client.end().catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runCertificateOrphanDryRun()
    .then(report => process.stdout.write(`${JSON.stringify(report, null, 2)}\n`))
    .catch(error => {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 1;
    });
}
