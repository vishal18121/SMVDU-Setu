#!/usr/bin/env node
/**
 * Production Lighthouse harness (dev tooling, not shipped).
 *
 *   node e2e/perf/lighthouse-run.mjs --phase baseline [--routes /,/about] [--modes mobile,desktop] [--runs 3]
 *
 * What it does
 *  1. Verifies the isolated E2E identity (same guard as e2e/isolated/run.mjs). Refuses to start on failure.
 *  2. Builds the app to a temp --outDir and serves it with `vite preview` on 127.0.0.1:18445
 *     (expressApiPlugin mounts the API) against smvdu_setu_e2e_test only, with temp private storage.
 *     The preview's own "[DB] Connected to <name>" line must name the test database.
 *  3. For signed-in routes, seeds synthetic data INSIDE the isolated test database (the same seed helper the
 *     browser suite uses) and signs the same JWT the login routes issue (seed passwords are not real, so
 *     POST /api/auth/* cannot be used). The cookie is set through the Edge DevTools protocol for 127.0.0.1:18445
 *     only, so it is never sent to third-party origins.
 *  4. For every route, mode and run: launches a fresh Edge (headless, fresh profile) and runs Lighthouse 13 via npx.
 *  5. Writes JSON + HTML per run and summary.json / summary.md to test-results/lighthouse/<phase>/.
 *  6. Always stops the server and Edge and deletes temp dirs (also on error, Ctrl+C).
 * No secret value is printed.
 */
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import {
  readE2eSettings, assertStaticIdentity, applyE2eEnvironment, verifyLiveIdentity, ENV_FILE_NAME, TEST_DB,
} from '../isolated/dbIdentityGuard.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PREVIEW_PORT = 18445;
const DEBUG_PORT = 18446;
const ORIGIN = `http://127.0.0.1:${PREVIEW_PORT}`;
const ALL_ROUTES = ['/', '/about', '/login', '/student/dashboard', '/faculty/dashboard', '/hod/dashboard',
  '/internship-coordinator/dashboard', '/project-coordinator/dashboard'];
const DEV_URL_RE = /\/@vite\/|\/@react-refresh|\/src\/|\/node_modules\//;
const EDGE_CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
];

// ── arguments ────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { phase: 'adhoc', routes: ALL_ROUTES, modes: ['mobile', 'desktop'], runs: 3 };
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const val = argv[i + 1];
    if (key === '--phase') { out.phase = val; i += 1; }
    else if (key === '--routes') { out.routes = val.split(',').map(s => s.trim()).filter(Boolean); i += 1; }
    else if (key === '--modes') { out.modes = val.split(',').map(s => s.trim()).filter(Boolean); i += 1; }
    else if (key === '--runs') { out.runs = Number(val); i += 1; }
    else throw new Error(`Unknown argument ${key}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(out.phase)) throw new Error('--phase may only contain letters, digits, . _ -');
  for (const m of out.modes) if (!['mobile', 'desktop'].includes(m)) throw new Error(`Unknown mode ${m}`);
  for (const r of out.routes) if (!ALL_ROUTES.includes(r)) throw new Error(`Unknown route ${r}`);
  if (!Number.isInteger(out.runs) || out.runs < 1) throw new Error('--runs must be a positive integer');
  return out;
}

// ── cleanup registry ─────────────────────────────────────────────────────────
const children = new Set();
const tempDirs = [];
let cleanedUp = false;

function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(-child.pid, 'SIGTERM');
  } catch { /* already gone */ }
}
function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  for (const c of children) killTree(c);
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.on('exit', cleanup);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => { cleanup(); process.exit(130); });

const sleep = ms => new Promise(r => setTimeout(r, ms));
const fail = (code, msg) => { console.error(msg); cleanup(); process.exit(code); };

function mkTemp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(d);
  return d;
}
function portInUse(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.once('error', () => resolve(true));
    s.once('listening', () => s.close(() => resolve(false)));
    s.listen(port, '127.0.0.1');
  });
}
function runToEnd(command, args, opts = {}) {
  return new Promise(resolve => {
    const child = spawn(command, args, { windowsHide: true, ...opts });
    children.add(child);
    let out = '';
    child.stdout?.on('data', d => { out += d; });
    child.stderr?.on('data', d => { out += d; });
    child.on('exit', code => { children.delete(child); resolve({ code: code ?? 1, out }); });
    child.on('error', err => { children.delete(child); resolve({ code: 1, out: String(err) }); });
  });
}

// ── isolated identity ────────────────────────────────────────────────────────
async function guardOrExit() {
  const { settings, missing, fileFound } = readE2eSettings({ root: ROOT });
  if (missing.length) {
    fail(2, `BLOCKED: isolated E2E credentials are missing.\n  Missing: ${missing.join(', ')}\n  ${ENV_FILE_NAME} ${fileFound ? 'exists but lacks these keys' : 'was not found'} in ${ROOT}.`);
  }
  let target;
  try { target = assertStaticIdentity(settings); } catch (e) { fail(2, `REJECTED: ${e.message}`); }
  applyE2eEnvironment(settings, process.env);
  const client = new pg.Client({ host: target.host, port: target.port, database: target.database, user: target.user,
    password: settings.E2E_DB_PASSWORD, connectionTimeoutMillis: 5000 });
  try {
    await client.connect();
    const evidence = await verifyLiveIdentity(client, settings);
    console.log('[perf] identity OK:', evidence.database, 'as', evidence.role);
  } catch (e) {
    const guardRejection = /Aborting|Refusing/.test(e.message);
    await client.end().catch(() => {});
    fail(guardRejection ? 2 : 3, `${guardRejection ? 'REJECTED' : 'BLOCKED: cannot reach the isolated test database'}: ${e.message}`);
  }
  await client.end();
  return settings;
}

// ── seeding (isolated database only) ────────────────────────────────────────
async function seedUsers() {
  const support = await import(pathToFileURL(path.join(ROOT, 'server', 'e2eTestSupport.js')).href);
  support.assertE2eEnvironment();
  const pool = support.createGuardedPool();
  try {
    const client = await support.connectGuarded(pool);
    try {
      const { rows: [row] } = await client.query('SELECT current_database() AS db');
      if (row.db !== TEST_DB) throw new Error(`Refusing to seed database ${row.db}.`);
    } finally { client.release(); }

    await support.resetData();
    const data = await support.seedBaseData(pool, { studentsPerGroup: 3 });

    // The base seed has no HOD. Add one inside the isolated test database.
    const { rows: [hodRow] } = await pool.query(
      `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
       VALUES ('SYNHOD', 'Synthetic HOD A', 'synthetic-not-a-real-password-hash', $1, 'synhod@example.invalid', 'Professor')
       RETURNING professor_id`, [support.SCHOOL_A]);
    await pool.query(
      `INSERT INTO public.professor_role_assignments (professor_id, role_code, school, session_year, is_active)
       VALUES ($1, 'HOD', $2, NULL, TRUE)`, [hodRow.professor_id, support.SCHOOL_A]);
    const hod = {
      professor_id: hodRow.professor_id, name_of_professor: 'Synthetic HOD A', school: support.SCHOOL_A,
      professor_mail: 'synhod@example.invalid', roles: ['HOD'], roleSessionYears: {}, sessionYear: null,
    };

    const professorToken = p => {
      const roleSessionYears = Object.fromEntries(
        Object.entries(p.roleSessionYears ?? {}).map(([role, years]) => [role, years.map(String)]));
      const sessionYear = p.sessionYear == null ? null : String(p.sessionYear);
      return support.signProfessorToken(p, { roleSessionYears, sessionYear });
    };
    const student = data.students[support.SCHOOL_A][support.YEAR_2][0];
    const { professors } = data;
    // Tokens are 30 minutes; mint a fresh one per Lighthouse run through these factories.
    return {
      '/student/dashboard': { label: `student ${student.entry_number}`, mint: () => support.signStudentToken(student) },
      '/faculty/dashboard': { label: `professor ${professors.mentorA.professor_id} (no role)`, mint: () => professorToken(professors.mentorA) },
      '/hod/dashboard': { label: `professor ${hod.professor_id} (HOD)`, mint: () => professorToken(hod) },
      '/internship-coordinator/dashboard': { label: `professor ${professors.internshipA.professor_id} (INTERNSHIP_COORDINATOR)`, mint: () => professorToken(professors.internshipA) },
      '/project-coordinator/dashboard': { label: `professor ${professors.projectA.professor_id} (PROJECT_COORDINATOR)`, mint: () => professorToken(professors.projectA) },
    };
  } finally {
    await pool.end().catch(() => {});
  }
}

// ── build + preview ──────────────────────────────────────────────────────────
async function buildAndServe() {
  const tmp = mkTemp('smvdu-perf-');
  const outDir = path.join(tmp, 'dist');
  const storage = path.join(tmp, 'private-storage');
  fs.mkdirSync(storage, { recursive: true });
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

  console.log('[perf] building to temp outDir ...');
  const buildEnv = { ...process.env, NODE_ENV: 'production', FIGMA_PUBLIC_URL: '' };
  const build = await runToEnd(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir'], { cwd: ROOT, env: buildEnv });
  if (build.code !== 0) fail(1, `Build failed:\n${build.out.slice(-2000)}`);

  if (await portInUse(PREVIEW_PORT)) fail(1, `Port ${PREVIEW_PORT} is already in use.`);
  const env = {
    ...process.env,
    DB_NAME: TEST_DB, E2E_PG_TEST: '1', PORT: String(PREVIEW_PORT), FIGMA_DEV_SERVER_HOST: '127.0.0.1', FIGMA_PUBLIC_URL: '',
    SMVDU_DEV_PRIVATE_STORAGE_DIR: storage, SMVDU_PRIVATE_STORAGE_DIR: storage,
  };
  const server = spawn(process.execPath, [vite, 'preview', '--outDir', outDir, '--port', String(PREVIEW_PORT), '--strictPort', '--host', '127.0.0.1'],
    { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  children.add(server);
  let output = '';
  server.stdout.on('data', c => { output += c; });
  server.stderr.on('data', c => { output += c; });

  const started = Date.now();
  let connectedTo = null;
  while (Date.now() - started < 120_000) {
    if (server.exitCode !== null) fail(1, `Preview server exited early (code ${server.exitCode}).`);
    const m = /\[DB\][^\n]*Connected to (\S+)/.exec(output);
    if (m) connectedTo = m[1];
    if (/\[DB\][^\n]*Connection failed/.test(output)) fail(1, 'Preview server could not connect to the database.');
    if (connectedTo) {
      if (connectedTo !== TEST_DB) fail(2, `REJECTED: preview connected to ${connectedTo}; expected ${TEST_DB}.`);
      const health = await fetch(`${ORIGIN}/api/health`).catch(() => null);
      if (health?.ok) break;
    }
    await sleep(500);
  }
  if (connectedTo !== TEST_DB) fail(1, 'Preview server did not report a database connection in time.');
  console.log(`[perf] preview on ${ORIGIN} connected to ${connectedTo}`);
  return { outDir };
}

// ── Edge ─────────────────────────────────────────────────────────────────────
function findEdge() {
  const fromEnv = process.env.CHROME_PATH;
  for (const p of [fromEnv, ...EDGE_CANDIDATES]) if (p && fs.existsSync(p)) return p;
  fail(1, 'Microsoft Edge was not found. Set CHROME_PATH.');
}

async function launchEdge(edge) {
  if (await portInUse(DEBUG_PORT)) fail(1, `Debug port ${DEBUG_PORT} is already in use.`);
  const profile = mkTemp('smvdu-perf-profile-');
  const child = spawn(edge, [
    '--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, '--remote-debugging-address=127.0.0.1', `--user-data-dir=${profile}`,
    '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync', '--disable-component-update',
    // Diagnostic only (default unset): extra browser flags, e.g. LH_EDGE_FLAGS=--disable-gpu.
    ...(process.env.LH_EDGE_FLAGS ? process.env.LH_EDGE_FLAGS.split(' ').filter(Boolean) : []),
    'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  children.add(child);
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/version`);
      if (res.ok) return { child, profile, wsUrl: (await res.json()).webSocketDebuggerUrl };
    } catch { /* not ready */ }
    await sleep(500);
  }
  killTree(child);
  throw new Error('Edge did not open its debugging port.');
}

function setCookie(wsUrl, token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error('Cookie injection timed out.')); }, 15000);
    ws.onopen = () => ws.send(JSON.stringify({
      id: 1, method: 'Storage.setCookies',
      params: { cookies: [{ name: 'smvdu_token', value: token, url: `${ORIGIN}/`, httpOnly: true, sameSite: 'Strict' }] },
    }));
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      msg.error ? reject(new Error(`Cookie injection failed: ${msg.error.message}`)) : resolve();
    };
    ws.onerror = () => { clearTimeout(timer); reject(new Error('Cookie injection socket error.')); };
  });
}

// ── Lighthouse ───────────────────────────────────────────────────────────────
async function lighthouseOnce({ edge, url, mode, basePath, token }) {
  const browser = await launchEdge(edge);
  try {
    if (token) await setCookie(browser.wsUrl, token);
    const args = ['--yes', 'lighthouse@13', url, `--port=${DEBUG_PORT}`, '--output=json', '--output=html',
      `--output-path=${basePath}`, '--quiet', '--max-wait-for-load=45000'];
    if (mode === 'desktop') args.push('--preset=desktop');
    if (process.env.LH_SAVE_ASSETS === '1') args.push('--save-assets');
    if (process.env.LH_TRACE_CATEGORIES) args.push(`--additional-trace-categories=${process.env.LH_TRACE_CATEGORIES}`);
    const res = await runToEnd('npx.cmd', args, { cwd: ROOT, shell: true, env: process.env });
    const jsonFile = `${basePath}.report.json`;
    if (res.code !== 0 || !fs.existsSync(jsonFile)) throw new Error(`Lighthouse failed (code ${res.code}): ${res.out.slice(-1500)}`);
    return JSON.parse(fs.readFileSync(jsonFile, 'utf8'));
  } finally {
    killTree(browser.child);
    children.delete(browser.child);
    await sleep(800);
    fs.rmSync(browser.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    tempDirs.splice(tempDirs.indexOf(browser.profile), 1);
  }
}

/**
 * Diagnostic only (LH_CDP_TRACE=1): loads the URL in a fresh Edge with mobile emulation and 4x CPU throttling and
 * records a raw CDP trace, with no Lighthouse and no screenshot category. Writes <basePath>.cdp-trace.json.
 */
async function cdpTraceOnce({ edge, url, basePath, token }) {
  const browser = await launchEdge(edge);
  try {
    if (token) await setCookie(browser.wsUrl, token);
    const ws = new WebSocket(browser.wsUrl);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP socket error')); });
    let nextId = 0;
    const pending = new Map();
    const events = [];
    let tracingDone = null;
    ws.onmessage = ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && pending.has(msg.id)) { const p = pending.get(msg.id); pending.delete(msg.id); msg.error ? p.rej(new Error(msg.error.message)) : p.res(msg.result); return; }
      if (msg.method === 'Tracing.dataCollected') events.push(...msg.params.value);
      if (msg.method === 'Tracing.tracingComplete') tracingDone?.();
    };
    const send = (method, params = {}, sessionId) => new Promise((res, rej) => {
      nextId += 1; pending.set(nextId, { res, rej });
      ws.send(JSON.stringify({ id: nextId, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Page.enable', {}, sessionId);
    await send('Emulation.setDeviceMetricsOverride', { width: 412, height: 823, deviceScaleFactor: 1.75, mobile: true }, sessionId);
    await send('Emulation.setCPUThrottlingRate', { rate: 4 }, sessionId);
    const done = new Promise(r => { tracingDone = r; });
    await send('Tracing.start', {
      transferMode: 'ReportEvents',
      traceConfig: { includedCategories: ['-*', 'toplevel', 'devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.stack', 'v8.execute', 'blink.user_timing', 'loading', 'gpu', 'viz'] },
    });
    await send('Page.navigate', { url }, sessionId);
    await sleep(5000);
    await send('Tracing.end');
    await done;
    fs.writeFileSync(`${basePath}.cdp-trace.json`, JSON.stringify({ traceEvents: events }));
    ws.close();
  } finally {
    killTree(browser.child);
    children.delete(browser.child);
    await sleep(800);
    fs.rmSync(browser.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    tempDirs.splice(tempDirs.indexOf(browser.profile), 1);
  }
}

const median = arr => {
  const s = arr.filter(v => typeof v === 'number' && !Number.isNaN(v)).sort((a, b) => a - b);
  if (!s.length) return null;
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Flattens a dependency/chain tree of unknown shape into the longest path of URLs. */
function longestChain(details) {
  let best = [];
  const walk = (node, trail) => {
    if (!node || typeof node !== 'object') return;
    const url = node.url ?? node.request?.url;
    const next = url ? [...trail, url] : trail;
    if (next.length > best.length) best = next;
    const kids = node.children ?? node.chains;
    if (Array.isArray(kids)) kids.forEach(k => walk(k, next));
    else if (kids && typeof kids === 'object') Object.values(kids).forEach(k => walk(k, next));
  };
  const roots = details?.chains ?? details?.items ?? details?.tree ?? details?.root ?? details;
  if (Array.isArray(roots)) roots.forEach(r => walk(r, []));
  else if (roots && typeof roots === 'object') {
    if (roots.url || roots.children) walk(roots, []);
    else Object.values(roots).forEach(r => walk(r, []));
  }
  return best;
}

function extract(lhr) {
  const a = lhr.audits;
  const requests = a['network-requests']?.details?.items ?? [];
  const byType = {};
  let total = 0;
  for (const r of requests) {
    const t = r.resourceType ?? 'Other';
    byType[t] = (byType[t] ?? 0) + (r.transferSize ?? 0);
    total += r.transferSize ?? 0;
  }
  const lcpNode = a['largest-contentful-paint-element']?.details?.items?.[0]?.items?.[0]?.node ?? a['lcp-breakdown-insight']?.details?.items?.find(i => i.type === 'node') ?? null;
  const insightRaw = a['network-dependency-tree-insight']?.details ?? a['critical-request-chains']?.details ?? null;
  const insight = insightRaw?.items?.find(i => i?.value?.chains)?.value ?? insightRaw;
  const lcpImgUrl = (/src="([^"]+)"/.exec(lcpNode?.snippet ?? '') ?? [])[1] ?? null;
  const lcpRequest = lcpImgUrl ? requests.find(r => r.url === lcpImgUrl || r.url.endsWith(lcpImgUrl)) : null;
  return {
    finalUrl: lhr.finalDisplayedUrl,
    scores: Object.fromEntries(Object.entries(lhr.categories).map(([k, c]) => [k, c.score == null ? null : Math.round(c.score * 100)])),
    fcp: a['first-contentful-paint']?.numericValue ?? null,
    lcp: a['largest-contentful-paint']?.numericValue ?? null,
    tbt: a['total-blocking-time']?.numericValue ?? null,
    cls: a['cumulative-layout-shift']?.numericValue ?? null,
    speedIndex: a['speed-index']?.numericValue ?? null,
    totalTransfer: total,
    totalByteWeight: a['total-byte-weight']?.numericValue ?? null,
    transferByType: byType,
    requestCount: requests.length,
    lcpElement: lcpNode ? { selector: lcpNode.selector, snippet: lcpNode.snippet } : null,
    lcpRequest: lcpRequest ? { url: lcpRequest.url, transferSize: lcpRequest.transferSize, startTime: lcpRequest.networkRequestTime } : null,
    lcpChain: longestChain(insight),
    lcpBreakdown: a['lcp-breakdown-insight']?.details ?? null,
    devUrls: requests.map(r => r.url).filter(u => DEV_URL_RE.test(u)),
    runWarnings: lhr.runWarnings ?? [],
  };
}

// ── main ─────────────────────────────────────────────────────────────────────
async function main() {
  const args = parseArgs(process.argv.slice(2));
  const edge = findEdge();
  await guardOrExit();

  const needsAuth = args.routes.some(r => r.endsWith('/dashboard'));
  const users = needsAuth ? await seedUsers() : {};
  await buildAndServe();

  const outDir = path.join(ROOT, 'test-results', 'lighthouse', args.phase);
  fs.mkdirSync(outDir, { recursive: true });
  const summary = { phase: args.phase, startedAt: new Date().toISOString(), runs: args.runs, origin: ORIGIN, users: {}, results: [] };
  for (const [route, u] of Object.entries(users)) summary.users[route] = u.label;

  for (const route of args.routes) {
    for (const mode of args.modes) {
      const slug = (route === '/' ? 'home' : route.slice(1).replace(/\//g, '-'));
      const perRun = [];
      for (let i = 1; i <= args.runs; i += 1) {
        const basePath = path.join(outDir, `${slug}-${mode}-run${i}`);
        const token = users[route]?.mint();
        console.log(`[perf] ${route} ${mode} run ${i}/${args.runs}`);
        if (process.env.LH_CDP_TRACE === '1') { await cdpTraceOnce({ edge, url: `${ORIGIN}${route}`, basePath, token }); continue; }
        const lhr = await lighthouseOnce({ edge, url: `${ORIGIN}${route}`, mode, basePath, token });
        const ex = extract(lhr);
        perRun.push(ex);
        console.log(`[perf]   perf=${ex.scores.performance} a11y=${ex.scores.accessibility} bp=${ex.scores['best-practices']} seo=${ex.scores.seo} lcp=${Math.round(ex.lcp)}ms final=${ex.finalUrl}`);
      }
      if (process.env.LH_CDP_TRACE === '1') continue;
      const keys = ['fcp', 'lcp', 'tbt', 'cls', 'speedIndex', 'totalTransfer'];
      const med = Object.fromEntries(keys.map(k => [k, median(perRun.map(r => r[k]))]));
      const medScores = Object.fromEntries(Object.keys(perRun[0].scores).map(k => [k, median(perRun.map(r => r.scores[k]))]));
      const lcpMed = median(perRun.map(r => r.lcp));
      const rep = perRun.reduce((b, r) => (Math.abs(r.lcp - lcpMed) < Math.abs(b.lcp - lcpMed) ? r : b), perRun[0]);
      const expectedPath = route;
      const authOk = perRun.every(r => new URL(r.finalUrl).pathname === expectedPath);
      summary.results.push({
        route, mode, runs: perRun.length, medianScores: medScores, median: med,
        transferByType: rep.transferByType, lcpElement: rep.lcpElement, lcpRequest: rep.lcpRequest, lcpChain: rep.lcpChain, lcpBreakdown: rep.lcpBreakdown,
        finalUrls: perRun.map(r => r.finalUrl), finalUrlMatchesRoute: authOk,
        devUrls: [...new Set(perRun.flatMap(r => r.devUrls))],
        perRun: perRun.map(r => ({ scores: r.scores, lcp: r.lcp, fcp: r.fcp, tbt: r.tbt, cls: r.cls, speedIndex: r.speedIndex, totalTransfer: r.totalTransfer })),
        warnings: [...new Set(perRun.flatMap(r => r.runWarnings))],
      });
      fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
    }
  }

  summary.finishedAt = new Date().toISOString();
  summary.devUrlCheck = summary.results.every(r => r.devUrls.length === 0) ? 'PASS: no dev-only URL requested' : 'FAIL: dev-only URLs requested';
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary, null, 2));
  fs.writeFileSync(path.join(outDir, 'summary.md'), toMarkdown(summary));
  console.log(`[perf] wrote ${path.relative(ROOT, outDir)}\\summary.md  (${summary.devUrlCheck})`);
}

function toMarkdown(s) {
  const f0 = v => (v == null ? '-' : Math.round(v));
  const lines = [`# Lighthouse summary: ${s.phase}`, '', `Medians of ${s.runs} run(s). Origin ${s.origin}. ${s.devUrlCheck}.`, '',
    '| Route | Mode | Perf | A11y | BP | SEO | FCP ms | LCP ms | TBT ms | CLS | SI ms | Transfer KiB | Final URL ok |',
    '|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
  for (const r of s.results) {
    const sc = r.medianScores; const m = r.median;
    lines.push(`| ${r.route} | ${r.mode} | ${f0(sc.performance)} | ${f0(sc.accessibility)} | ${f0(sc['best-practices'])} | ${f0(sc.seo)} | ${f0(m.fcp)} | ${f0(m.lcp)} | ${f0(m.tbt)} | ${m.cls == null ? '-' : m.cls.toFixed(3)} | ${f0(m.speedIndex)} | ${m.totalTransfer == null ? '-' : (m.totalTransfer / 1024).toFixed(1)} | ${r.finalUrlMatchesRoute ? 'yes' : 'NO'} |`);
  }
  lines.push('', '## LCP element and request chain', '');
  for (const r of s.results) {
    lines.push(`### ${r.route} (${r.mode})`, '',
      `- LCP element: ${r.lcpElement ? `\`${r.lcpElement.selector}\` ${'`' + String(r.lcpElement.snippet).replace(/`/g, "'").slice(0, 160) + '`'}` : 'none'}`,
      `- LCP request: ${r.lcpRequest ? `${r.lcpRequest.url} (${r.lcpRequest.transferSize} B)` : 'n/a (text or no image request)'}`,
      `- Longest chain: ${r.lcpChain.length ? r.lcpChain.join(' -> ') : 'n/a'}`,
      `- Transfer by type (KiB): ${Object.entries(r.transferByType).map(([k, v]) => `${k} ${(v / 1024).toFixed(1)}`).join(', ')}`, '');
  }
  if (Object.keys(s.users).length) {
    lines.push('## Seed users (isolated database)', '', ...Object.entries(s.users).map(([k, v]) => `- ${k}: ${v}`), '');
  }
  return lines.join('\n');
}

try {
  await main();
} catch (e) {
  console.error('[perf] ERROR:', e?.message ?? e);
  process.exitCode = 1;
} finally {
  cleanup();
}
