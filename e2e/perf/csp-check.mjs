#!/usr/bin/env node
/**
 * CSP / security-header harness (dev tooling, not shipped).
 *
 *   node e2e/perf/csp-check.mjs [--out test-results/security/csp-results.json]
 *
 * Builds the production bundle to a temp dir, serves it with `vite preview` (isolated E2E database only, same guard
 * and seed as e2e/perf/lighthouse-run.mjs), then drives Edge through Playwright. The candidate headers are added to
 * every DOCUMENT response with page.route (no server or Vite header configuration). Matrix:
 *   header mode (report-only | enforcing) x 8 representative routes x light/dark.
 * Records securitypolicyviolation events, console CSP messages, failed/4xx-5xx API calls and a render check.
 * Extra flows: student Guide views (DOCX through mammoth, PDF in an iframe), frame-ancestors 'none' vs 'self',
 * COOP same-origin. No secret or cookie value is printed.
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { chromium } from '@playwright/test';
import {
  readE2eSettings, assertStaticIdentity, applyE2eEnvironment, verifyLiveIdentity, ENV_FILE_NAME, TEST_DB,
} from '../isolated/dbIdentityGuard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 18445;
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROUTES = ['/', '/about', '/login', '/student/dashboard', '/faculty/dashboard', '/hod/dashboard',
  '/internship-coordinator/dashboard', '/project-coordinator/dashboard'];
const EDGE = ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe']
  .find(p => fs.existsSync(p));

const children = new Set();
const tempDirs = [];
let cleaned = false;
function killTree(c) {
  if (!c?.pid || c.exitCode !== null) return;
  try { execFileSync('taskkill', ['/pid', String(c.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
}
function cleanup() {
  if (cleaned) return; cleaned = true;
  for (const c of children) killTree(c);
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.on('exit', cleanup);
for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(s, () => { cleanup(); process.exit(130); });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (code, msg) => { console.error(msg); cleanup(); process.exit(code); };
const portInUse = port => new Promise(res => { const s = net.createServer(); s.once('error', () => res(true)); s.once('listening', () => s.close(() => res(false))); s.listen(port, '127.0.0.1'); });
function runToEnd(cmd, args, opts = {}) {
  return new Promise(resolve => {
    const c = spawn(cmd, args, { windowsHide: true, ...opts }); children.add(c);
    let out = ''; c.stdout?.on('data', d => { out += d; }); c.stderr?.on('data', d => { out += d; });
    c.on('exit', code => { children.delete(c); resolve({ code: code ?? 1, out }); });
    c.on('error', e => { children.delete(c); resolve({ code: 1, out: String(e) }); });
  });
}

async function guardOrExit() {
  const { settings, missing } = readE2eSettings({ root: ROOT });
  if (missing.length) fail(2, `BLOCKED: missing ${ENV_FILE_NAME} keys: ${missing.join(', ')}`);
  let target;
  try { target = assertStaticIdentity(settings); } catch (e) { fail(2, `REJECTED: ${e.message}`); }
  applyE2eEnvironment(settings, process.env);
  const client = new pg.Client({ host: target.host, port: target.port, database: target.database, user: target.user,
    password: settings.E2E_DB_PASSWORD, connectionTimeoutMillis: 5000 });
  try { await client.connect(); const ev = await verifyLiveIdentity(client, settings); console.log('[csp] identity OK:', ev.database, 'as', ev.role); }
  catch (e) { await client.end().catch(() => {}); fail(/Aborting|Refusing/.test(e.message) ? 2 : 3, `BLOCKED/REJECTED: ${e.message}`); }
  await client.end();
}

async function seedUsers() {
  const support = await import(pathToFileURL(path.join(ROOT, 'server', 'e2eTestSupport.js')).href);
  support.assertE2eEnvironment();
  const pool = support.createGuardedPool();
  try {
    const client = await support.connectGuarded(pool);
    try { const { rows: [r] } = await client.query('SELECT current_database() AS db'); if (r.db !== TEST_DB) throw new Error(`Refusing to seed ${r.db}`); }
    finally { client.release(); }
    await support.resetData();
    const data = await support.seedBaseData(pool, { studentsPerGroup: 3 });
    const { rows: [hodRow] } = await pool.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ('SYNHOD', 'Synthetic HOD A', 'synthetic-not-a-real-password-hash', $1, 'synhod@example.invalid', 'Professor') RETURNING professor_id`, [support.SCHOOL_A]);
    await pool.query(`INSERT INTO public.professor_role_assignments (professor_id, role_code, school, session_year, is_active) VALUES ($1, 'HOD', $2, NULL, TRUE)`, [hodRow.professor_id, support.SCHOOL_A]);
    const hod = { professor_id: hodRow.professor_id, name_of_professor: 'Synthetic HOD A', school: support.SCHOOL_A, professor_mail: 'synhod@example.invalid', roles: ['HOD'], roleSessionYears: {}, sessionYear: null };
    const prof = p => support.signProfessorToken(p, {
      roleSessionYears: Object.fromEntries(Object.entries(p.roleSessionYears ?? {}).map(([k, v]) => [k, v.map(String)])),
      sessionYear: p.sessionYear == null ? null : String(p.sessionYear) });
    const student = data.students[support.SCHOOL_A][support.YEAR_2][0];
    const { professors } = data;
    return {
      '/student/dashboard': () => support.signStudentToken(student),
      '/faculty/dashboard': () => prof(professors.mentorA),
      '/hod/dashboard': () => prof(hod),
      '/internship-coordinator/dashboard': () => prof(professors.internshipA),
      '/project-coordinator/dashboard': () => prof(professors.projectA),
    };
  } finally { await pool.end().catch(() => {}); }
}

async function buildAndServe() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'smvdu-csp-')); tempDirs.push(tmp);
  const outDir = path.join(tmp, 'dist'); const storage = path.join(tmp, 'private-storage'); fs.mkdirSync(storage, { recursive: true });
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  console.log('[csp] building ...');
  const b = await runToEnd(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir'], { cwd: ROOT, env: { ...process.env, NODE_ENV: 'production', FIGMA_PUBLIC_URL: '' } });
  if (b.code !== 0) fail(1, `Build failed:\n${b.out.slice(-2000)}`);
  if (await portInUse(PORT)) fail(1, `Port ${PORT} in use.`);
  const env = { ...process.env, DB_NAME: TEST_DB, E2E_PG_TEST: '1', PORT: String(PORT), FIGMA_DEV_SERVER_HOST: '127.0.0.1', FIGMA_PUBLIC_URL: '',
    SMVDU_DEV_PRIVATE_STORAGE_DIR: storage, SMVDU_PRIVATE_STORAGE_DIR: storage };
  const server = spawn(process.execPath, [vite, 'preview', '--outDir', outDir, '--port', String(PORT), '--strictPort', '--host', '127.0.0.1'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.add(server);
  let output = ''; server.stdout.on('data', c => { output += c; }); server.stderr.on('data', c => { output += c; });
  const t0 = Date.now(); let db = null;
  while (Date.now() - t0 < 120000) {
    if (server.exitCode !== null) fail(1, 'Preview exited early.');
    const m = /\[DB\][^\n]*Connected to (\S+)/.exec(output); if (m) db = m[1];
    if (db) { if (db !== TEST_DB) fail(2, `REJECTED: preview connected to ${db}`); const h = await fetch(`${ORIGIN}/api/health`).catch(() => null); if (h?.ok) break; }
    await sleep(500);
  }
  if (db !== TEST_DB) fail(1, 'No DB connection reported.');
  console.log(`[csp] preview ${ORIGIN} -> ${db}`);
  return outDir;
}

function inlineScriptHashes(distDir) {
  const html = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
  const hashes = [];
  for (const m of html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)) {
    hashes.push(`'sha256-${crypto.createHash('sha256').update(m[1], 'utf8').digest('base64')}'`);
  }
  const inlineHandlers = [...html.matchAll(/\son[a-z]+=/g)].length;
  return { hashes, inlineHandlers };
}

function policy(hashes, frameAncestors) {
  return [
    "default-src 'self'",
    `script-src 'self' ${hashes.join(' ')}`,
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self'",
    "img-src 'self' data: https://smvdu.ac.in",
    "connect-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join('; ');
}
const EXTRA = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

async function newPage(browser, { theme, header, token, cspValue, extra }) {
  const context = await browser.newContext({ colorScheme: theme, viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  if (token) await context.addCookies([{ name: 'smvdu_token', value: token, url: `${ORIGIN}/`, httpOnly: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', e => {
      window.__csp.push({ directive: e.effectiveDirective, blocked: String(e.blockedURI).slice(0, 120), disposition: e.disposition, sample: (e.sample || '').slice(0, 60) });
    });
  });
  await context.route('**/*', async route => {
    const req = route.request();
    if (req.resourceType() !== 'document' || !req.url().startsWith(ORIGIN)) return route.continue();
    const res = await route.fetch();
    const headers = { ...res.headers() };
    if (cspValue) headers[header.toLowerCase()] = cspValue;
    if (extra) for (const [k, v] of Object.entries(extra)) headers[k.toLowerCase()] = v;
    await route.fulfill({ response: res, headers });
  });
  const page = await context.newPage();
  const log = { console: [], apiBad: [], apiOk: 0, requestFailed: [], pageErrors: [] };
  page.on('console', m => { if (/content security policy|csp|refused to/i.test(m.text())) log.console.push(m.text().slice(0, 200)); });
  page.on('pageerror', e => log.pageErrors.push(String(e.message).slice(0, 160)));
  page.on('response', r => { const u = new URL(r.url()); if (u.origin === ORIGIN && u.pathname.startsWith('/api/')) { r.status() >= 400 ? log.apiBad.push(`${r.status()} ${u.pathname}`) : (log.apiOk += 1); } });
  page.on('requestfailed', r => { if (!/smvdu\.ac\.in/.test(r.url())) log.requestFailed.push(`${r.url().slice(0, 100)} ${r.failure()?.errorText}`); });
  return { context, page, log };
}

async function violations(page) { return page.evaluate(() => window.__csp ?? []).catch(() => []); }

async function main() {
  if (!EDGE) fail(1, 'Edge not found.');
  await guardOrExit();
  const mint = await seedUsers();
  const dist = await buildAndServe();
  const { hashes, inlineHandlers } = inlineScriptHashes(dist);
  console.log('[csp] inline script hashes:', hashes.join(' '), '| inline on* handlers in index.html:', inlineHandlers);
  const TT = process.argv.includes('--tt');
  const csp = policy(hashes, "'self'") + (TT ? "; require-trusted-types-for 'script'" : '');
  const results = { generatedAt: new Date().toISOString(), policy: csp, extraHeaders: EXTRA, inlineScriptHashes: hashes, matrix: [], flows: [] };
  const browser = await chromium.launch({ executablePath: EDGE, headless: true });
  try {
    for (const mode of (TT ? ['report-only'] : ['report-only', 'enforcing'])) {
      const header = mode === 'enforcing' ? 'Content-Security-Policy' : 'Content-Security-Policy-Report-Only';
      for (const route of ROUTES) {
        for (const theme of ['light', 'dark']) {
          const { context, page, log } = await newPage(browser, { theme, header, token: mint[route]?.(), cspValue: csp, extra: mode === 'enforcing' ? EXTRA : null });
          let rendered = false; let finalPath = '';
          try {
            await page.goto(`${ORIGIN}${route}`, { waitUntil: 'load' });
            await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
            await sleep(1200);
            finalPath = new URL(page.url()).pathname;
            rendered = await page.evaluate(() => (document.getElementById('root')?.innerText ?? '').trim().length > 40);
          } catch (e) { log.pageErrors.push(`nav: ${e.message.slice(0, 120)}`); }
          const v = await violations(page);
          const darkApplied = await page.evaluate(() => document.documentElement.getAttribute('data-theme')).catch(() => null);
          results.matrix.push({ mode, route, theme, finalPath, rendered, dataTheme: darkApplied, violations: v, consoleCsp: log.console,
            apiOk: log.apiOk, apiBad: log.apiBad, requestFailed: log.requestFailed, pageErrors: log.pageErrors });
          console.log(`[csp] ${mode} ${route} ${theme}: violations=${v.length} rendered=${rendered} final=${finalPath} apiOk=${log.apiOk} apiBad=${log.apiBad.length}`);
          await context.close();
        }
      }
    }

    // Flow: student Guide views (DOCX via mammoth + dangerouslySetInnerHTML, PDF in iframe), enforcing, light + dark.
    for (const [label, fa] of (TT ? [["TT report-only", "'self'"]] : [["frame-ancestors 'self'", "'self'"], ["frame-ancestors 'none'", "'none'"]])) {
      for (const theme of ['light', 'dark']) {
        const { context, page, log } = await newPage(browser, { theme, header: TT ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy', token: mint['/student/dashboard'](), cspValue: policy(hashes, fa) + (TT ? "; require-trusted-types-for 'script'" : ''), extra: EXTRA });
        const flow = { label: `student Guide views, enforcing, ${label}`, theme, steps: [] };
        try {
          await page.goto(`${ORIGIN}/student/dashboard`, { waitUntil: 'load' });
          await sleep(1000);
          const guideButtons = page.getByRole('button', { name: /^guide$/i });
          const count = await guideButtons.count();
          for (let g = 0; g < count; g += 1) {
            await guideButtons.nth(g).click();
            await sleep(800);
            const docButtons = page.locator('main button').filter({ hasText: /\.(docx|pdf)|Format|Guidelines|Synopsis|Rubric|Log|Report/i });
            const n = await docButtons.count();
            for (let i = 0; i < n; i += 1) {
              await docButtons.nth(i).click();
              await sleep(1800);
              const iframe = await page.locator('main iframe').count();
              const frameUrls = page.frames().filter(f => f !== page.mainFrame()).map(f => f.url().split('?')[0]);
              const docText = await page.locator('main').innerText().then(t => t.length).catch(() => 0);
              const imgs = await page.locator('main img').evaluateAll(els => els.map(e => ({ data: e.src.startsWith('data:'), ok: e.naturalWidth > 0 }))).catch(() => []);
              flow.steps.push({ guideTab: g, doc: (await docButtons.nth(i).innerText()).split('\n')[0].slice(0, 60), iframe, frameUrls, errorFrames: frameUrls.filter(u => u.startsWith('chrome-error')).length, mainTextLength: docText, dataImages: imgs.length });
            }
          }
        } catch (e) { flow.error = e.message.slice(0, 200); }
        flow.violations = await violations(page);
        flow.consoleCsp = log.console;
        results.flows.push(flow);
        console.log(`[csp] flow ${flow.label} ${theme}: steps=${flow.steps.length} violations=${flow.violations.length} errorFrames=${flow.steps.reduce((a, s) => a + s.errorFrames, 0)}${flow.error ? ' ERROR ' + flow.error : ''}`);
        await context.close();
      }
    }

    if (!TT) {
    // Flow: does frame-ancestors actually block same-origin framing in this harness? (HTML page and PDF), 'none' vs 'self'.
    for (const [label, fa] of [["'self'", "'self'"], ["'none'", "'none'"]]) {
      const { context, page } = await newPage(browser, { theme: 'light', header: 'Content-Security-Policy', cspValue: policy(hashes, fa), extra: EXTRA });
      await page.goto(`${ORIGIN}/about`, { waitUntil: 'load' });
      const targets = ['/about', '/assets/Project/Mid%20Sem%20Project%20Evaluation%20Guidelines%20and%20PPT%20Template.pdf'];
      const out = [];
      for (const t of targets) {
        await page.evaluate(src => new Promise(res => { const f = document.createElement('iframe'); f.id = 'probe'; f.src = src; f.onload = res; f.onerror = res; document.body.appendChild(f); setTimeout(res, 4000); }), t);
        await sleep(800);
        const urls = page.frames().filter(f => f !== page.mainFrame()).map(f => f.url().split('?')[0].replace(ORIGIN, ''));
        out.push({ target: t.length > 30 ? 'PDF' : t, frameUrls: urls.map(u => (u.length > 40 ? u.slice(0, 40) + '...' : u)) });
        await page.evaluate(() => document.getElementById('probe')?.remove());
      }
      results.flows.push({ label: `framing probe, frame-ancestors ${label}`, out });
      console.log(`[csp] framing probe ${label}:`, JSON.stringify(out));
      await context.close();
    }

    // Flow: campus image loads under the policy + Referrer-Policy (needs internet; reported either way).
    {
      const { context, page } = await newPage(browser, { theme: 'light', header: 'Content-Security-Policy', cspValue: csp, extra: EXTRA });
      await page.goto(`${ORIGIN}/`, { waitUntil: 'load' }); await sleep(2500);
      const img = await page.evaluate(() => { const i = document.querySelector('img[src*="smvdu.ac.in"]'); return i ? { complete: i.complete, naturalWidth: i.naturalWidth } : null; });
      results.flows.push({ label: 'campus image hot-link under enforcing policy', result: img, violations: await violations(page) });
      console.log('[csp] campus image:', JSON.stringify(img));
      await context.close();
    }

    // Flow: COOP same-origin, window.opener-dependent behaviour: external links open with noopener, so just confirm isolation flag.
    {
      const { context, page } = await newPage(browser, { theme: 'light', header: 'Content-Security-Policy', cspValue: csp, extra: EXTRA });
      await page.goto(`${ORIGIN}/`, { waitUntil: 'load' });
      const iso = await page.evaluate(() => ({ crossOriginIsolated: self.crossOriginIsolated, hasOpener: !!window.opener }));
      const linkAttrs = await page.evaluate(() => [...document.querySelectorAll('a[target="_blank"]')].map(a => a.rel));
      results.flows.push({ label: 'COOP same-origin', iso, blankLinks: linkAttrs.length, blankLinksWithoutNoopener: linkAttrs.filter(r => !/noopener|noreferrer/.test(r)).length });
      console.log('[csp] COOP:', JSON.stringify(results.flows.at(-1)));
      await context.close();
    }
    }
  } finally { await browser.close().catch(() => {}); }

  const outArg = process.argv.indexOf('--out');
  const outFile = path.resolve(ROOT, outArg > -1 ? process.argv[outArg + 1] : 'test-results/security/csp-results.json');
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(results, null, 2));
  const total = results.matrix.filter(r => r.mode === 'enforcing').reduce((a, r) => a + r.violations.length, 0);
  const totalRo = results.matrix.filter(r => r.mode === 'report-only').reduce((a, r) => a + r.violations.length, 0);
  console.log(`[csp] wrote ${path.relative(ROOT, outFile)}; report-only violations=${totalRo}; enforcing violations=${total}`);
}

try { await main(); } catch (e) { console.error('[csp] ERROR:', e?.message ?? e); process.exitCode = 1; } finally { cleanup(); }
