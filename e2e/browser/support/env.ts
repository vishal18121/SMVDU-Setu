/**
 * Environment for the browser suite. Imported FIRST by playwright.config.ts and
 * by every support module, so the isolated settings are in place before any
 * server helper reads process.env.
 *
 * Credentials come ONLY from E2E_* variables or the dedicated .env.e2e file
 * (see e2e/isolated/dbIdentityGuard.mjs). The shared .env is never read, and any
 * DB_*, PG*, JWT_* or storage variable inherited from the shell is replaced.
 * If the isolated settings are missing or point anywhere but smvdu_setu_e2e_test
 * on a local host, loading this module throws and nothing runs.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
export const TEST_DB = 'smvdu_setu_e2e_test';
export const BROWSER_PORT = 18443;
export const BASE_URL = `http://127.0.0.1:${BROWSER_PORT}`;

// @ts-ignore plain ESM guard shared with the isolated runner
import { readE2eSettings, applyE2eEnvironment, ENV_FILE_NAME } from '../../isolated/dbIdentityGuard.mjs';

const { settings, missing } = readE2eSettings({ root: ROOT });
if (missing.length) {
  throw new Error(`Isolated E2E configuration is incomplete. Missing: ${missing.join(', ')}. Provide them as E2E_* variables or in ${ENV_FILE_NAME} (see .env.e2e.example). The shared .env is not used.`);
}
applyE2eEnvironment(settings, process.env);
process.env.PORT = String(BROWSER_PORT);
process.env.FIGMA_DEV_SERVER_HOST = '127.0.0.1';

if (process.env.DB_NAME !== TEST_DB) throw new Error(`DB_NAME must be ${TEST_DB} for the browser suite.`);
