import './env';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { BASE_URL, ROOT } from './env';
// Server-side helpers: token signing with the server's JWT_SECRET, guarded pool, seed functions.
// @ts-ignore plain JS module
import * as support from '../../../server/e2eTestSupport.js';

export { BASE_URL };
export const S: any = support;
export const SCREENSHOT_DIR = path.join(ROOT, 'test-results', 'screenshots');

export interface Professor {
  professor_id: string;
  name_of_professor: string;
  school: string;
  professor_mail: string;
  roles: string[];
  roleSessionYears: Record<string, Array<string | number>>;
  sessionYear: string | number | null;
}

export function handles(): { professors: Record<string, Professor>; extrasA: Professor[]; extrasB: Professor[] } {
  const tmp = process.env.E2E_BROWSER_TMP;
  if (!tmp) throw new Error('E2E_BROWSER_TMP is not set; global setup did not run.');
  return JSON.parse(fs.readFileSync(path.join(tmp, 'handles.json'), 'utf8'));
}

/** Guarded pool: only ever connects to smvdu_setu_e2e_test. */
export function openPool() {
  return S.createGuardedPool();
}

/**
 * Professor token with the claims POST /auth/professor issues. Session years are
 * strings, as they are in real tokens (the seed helper stores numbers).
 */
export function professorToken(professor: Professor, overrides: Record<string, unknown> = {}): string {
  const roleSessionYears = Object.fromEntries(
    Object.entries(professor.roleSessionYears ?? {}).map(([role, years]) => [role, years.map(String)]));
  const sessionYear = professor.sessionYear == null ? null : String(professor.sessionYear);
  return S.signProfessorToken(professor, { roleSessionYears, sessionYear, ...overrides });
}

export function studentToken(student: unknown): string {
  return S.signStudentToken(student);
}

/** Logs in by setting the same HttpOnly cookie the login routes set. */
export async function signIn(context: BrowserContext, token: string) {
  await context.addCookies([{ name: 'smvdu_token', value: token, url: BASE_URL, httpOnly: true, sameSite: 'Strict' }]);
}

export async function shot(page: Page, name: string) {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SCREENSHOT_DIR, `${name}.png`), fullPage: false });
}

/** Authenticated API call from the test process (used to arrange concurrent changes). */
export async function api(token: string, method: string, route: string, body?: unknown) {
  const response = await fetch(`${BASE_URL}/api${route}`, {
    method,
    headers: { Cookie: `smvdu_token=${token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = text;
  try { parsed = text ? JSON.parse(text) : null; } catch { /* keep text */ }
  return { status: response.status, body: parsed };
}

/** Opens every collapsed <details> inside a locator so its contents become interactive. */
export async function expandDetails(scope: { locator: Page['locator'] }) {
  const closed = scope.locator('details:not([open]) > summary');
  for (let guard = 0; guard < 100 && await closed.count() > 0; guard += 1) await closed.first().click();
}
