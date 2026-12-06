/**
 * Visual, theme and accessibility check for every major route (light + dark, 390/768/820/1024/1440).
 * Runs against an already running dev server (BASE_URL, default http://localhost:8443) with ALL /api calls mocked,
 * so no request reaches any database. Writes screenshots and _results.json to test-results/design/final/.
 * Run: node e2e/design/verify-ui.mjs
 */
import { chromium } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import fs from 'node:fs';
import path from 'node:path';
const BASE = process.env.BASE_URL || 'http://localhost:8443';
const OUT = 'test-results/design/final';
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(',')) : null;
const U = {
  student: { role: 'student', name: 'Test Student', school: 'School of Test', email: 't@example.test', entryNumber: 'T0001' },
  faculty: { role: 'professor', name: 'Test Faculty', school: 'School of Test', email: 'f@example.test', professorId: 'F1', roles: [] },
  hod: { role: 'professor', name: 'Test HOD', school: 'School of Test', email: 'h@example.test', professorId: 'F2', roles: ['HOD'] },
  internship: { role: 'professor', name: 'Test IC', school: 'School of Test', email: 'i@example.test', professorId: 'F3', roles: ['INTERNSHIP_COORDINATOR'] },
  project: { role: 'professor', name: 'Test PC', school: 'School of Test', email: 'p@example.test', professorId: 'F4', roles: ['PROJECT_COORDINATOR'] },
  multi: { role: 'professor', name: 'Test Multi', school: 'School of Test', email: 'm@example.test', professorId: 'F5', roles: ['INTERNSHIP_COORDINATOR', 'PROJECT_COORDINATOR'] },
  guest: null,
};
// Mock bodies mirror the real response shapes (server/index.js, server/panelManagement.js, server/projectMentorAllocation.js).
// A generic { data: [] } is wrong for endpoints whose payload is an object: the page then receives an array and throws.
const PANEL_BATCH = { id: 'b1', panelKind: 'INTERNSHIP', sessionYear: '2025', allocationFileId: null, allocationFileName: null,
  panels: [{ id: 'p1', panelNumber: 1, panelName: 'Panel 1', faculty: [{ professorId: 'P1', name: 'Dr. Test One', isChair: true }], students: [{ entryNumber: 'T0001', name: 'Test Student' }], facultyCount: 1, studentCount: 1 }],
  stats: { panelCount: 1, facultyCount: 1, studentCount: 1, averageStudentsPerPanel: 1 } };
const MENTOR_PROFILE = { professorId: 'F1', professorName: 'Test Faculty', domains: ['AI'], maxTeams: 4, currentLoad: 0, isAvailable: true, assignments: [], form2Submissions: [] };
const FACULTY_PROFILE = { professorId: 'F1', name: 'Test Faculty', school: 'School of Test', email: 'f@example.test', designation: 'Professor', status: 'Active', domains: 'AI, ML' };
const LISTINGS = [
  { professorId: 'P1', mentorName: 'Dr. Test One', designation: 'Professor', school: 'School of Computer Science and Engineering', internshipArea: 'AI', internshipTitle: 'Synthetic opportunity one', labAssistantName: null, labSchool: null, timePeriod: '8 weeks', mode: 'ONLINE' },
  { professorId: 'P2', mentorName: 'Dr. Test Two', designation: 'Associate Professor', school: 'School of Civil Engineering', internshipArea: 'Structures', internshipTitle: 'Synthetic opportunity two', labAssistantName: 'Asst', labSchool: 'School of Civil Engineering', timePeriod: '6 months', mode: 'HYBRID' },
  { professorId: 'P3', mentorName: 'Dr. Test Three', designation: 'Professor', school: 'School of Mechanical Engineering', internshipArea: 'Thermal', internshipTitle: 'Synthetic opportunity three', labAssistantName: null, labSchool: null, timePeriod: '4 weeks', mode: 'OFFLINE' }];
const ROUTES = [
  ['guest', '/', 'home'], ['guest', '/about', 'about'], ['guest', '/resume', 'resume'], ['guest', '/login', 'login'],
  ['student', '/student/welcome', 'student-welcome'], ['student', '/student/dashboard', 'student-dashboard'], ['student', '/student/notifications', 'student-notifications'],
  ['faculty', '/faculty/dashboard', 'faculty'], ['hod', '/hod/dashboard', 'hod'],
  ['internship', '/internship-coordinator/dashboard', 'internship'], ['project', '/project-coordinator/dashboard', 'project'],
  ['multi', '/select-role', 'select-role'], ['internship', '/panel-allocations/internship/2025', 'panel-allocations'],
].filter(r => !ONLY || ONLY.has(r[2]));
const DASH = new Set(['student-dashboard', 'faculty', 'hod', 'internship', 'project']);
const WIDTHS = [390, 768, 820, 1024, 1440];
const b = await chromium.launch({ channel: 'msedge', headless: true });
const res = [];
async function open(who, route, theme, w) {
  const ctx = await b.newContext({ viewport: { width: w, height: 900 }, reducedMotion: 'reduce' });
  await ctx.addInitScript(t => { try { localStorage.setItem('smvdu-theme', t); } catch {} }, theme);
  const p = await ctx.newPage();
  const st = { errs: [], failed: [], finished: new Set(), aborted: [] };
  p.on('pageerror', e => st.errs.push(e.message.slice(0, 120)));
  p.on('console', m => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) st.errs.push('console: ' + m.text().slice(0, 120)); });
  p.on('requestfinished', r => st.finished.add(r.method() + ' ' + r.url()));
  // React StrictMode (dev) mounts effects twice and the AbortController cleanup aborts the first request (net::ERR_ABORTED).
  // That is expected: an aborted request counts as failed only if no identical request completed (see row.failed below).
  p.on('requestfailed', r => { const u = r.url(); if (u.includes('fonts.g')) return;
    if (/ERR_ABORTED/.test(r.failure()?.errorText || '')) st.aborted.push([r.method() + ' ' + u, new URL(u).pathname]);
    else st.failed.push(new URL(u).pathname); });
  await p.route('https://fonts.googleapis.com/**', r => r.abort());
  await p.route('**/api/**', r => { const u = new URL(r.request().url());
    if (u.pathname === '/api/auth/me') return U[who] ? r.fulfill({ status: 200, json: { user: U[who] } }) : r.fulfill({ status: 401, json: { error: 'Not authenticated.' } });
    if (u.pathname === '/api/internships') return r.fulfill({ status: 200, json: { data: LISTINGS } });
    if (u.pathname === '/api/faculty/profile') return r.fulfill({ status: 200, json: FACULTY_PROFILE });
    if (u.pathname === '/api/faculty/project-mentor') return r.fulfill({ status: 200, json: { data: MENTOR_PROFILE } });
    if (u.pathname === '/api/faculty/internship-opportunity') return r.fulfill({ status: 200, json: { data: null } });
    if (u.pathname.startsWith('/api/panel-allocations/')) return r.fulfill({ status: 200, json: { data: PANEL_BATCH } });
    return r.fulfill({ status: 200, json: r.request().method() === 'GET' ? { data: [] } : { ok: true } }); });
  await p.goto(BASE + route, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(1400);
  return { ctx, p, st };
}
const measure = p => p.evaluate(() => {
  const W = innerWidth; const lum = c => { const m = c.match(/[\d.]+/g); if (!m) return null; const [r, g, bl, a = 1] = m.map(Number); if (a < 0.5) return null; return (0.2126 * r + 0.7152 * g + 0.0722 * bl) / 255; };
  let light = 0, boxes = 0; const lightEls = [];
  for (const e of document.querySelectorAll('body *')) { const r = e.getBoundingClientRect(); if (r.width * r.height < 6000 || r.bottom < 0) continue; const l = lum(getComputedStyle(e).backgroundColor); if (l === null) continue; boxes++; if (l > 0.8) { light++; if (lightEls.length < 4) lightEls.push(e.tagName + ':' + (e.textContent || '').trim().slice(0, 30)); } }
  return { scrollW: document.documentElement.scrollWidth, W, theme: document.documentElement.getAttribute('data-theme') || 'light', bodyBg: getComputedStyle(document.body).backgroundColor, boxes, light, lightEls };
});
for (const [who, route, name] of ROUTES) for (const theme of ['light', 'dark']) {
  const dir = path.join(OUT, theme); fs.mkdirSync(dir, { recursive: true });
  const row = { name, theme, widths: {}, errs: [], failed: [] };
  for (const w of WIDTHS) {
    const { ctx, p, st } = await open(who, route, theme, w);
    const m = await measure(p);
    row.widths[w] = { overflow: m.scrollW > m.W ? m.scrollW : 0, light: m.light, boxes: m.boxes, appliedTheme: m.theme };
    if (w === 1440 || w === 390) await p.screenshot({ path: path.join(dir, `${name}-${w}.png`), fullPage: true });
    if (w === 1440) {
      row.lightEls = m.lightEls;
      const axe = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
      row.axe = axe.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0]?.target?.join(' ') }));
      if (name === 'internship' || name === 'project') {
        row.brand = await p.evaluate(() => { const el = Array.from(document.querySelectorAll('p')).find(x => /Coordinator Portal/.test(x.textContent || '')); const av = document.querySelector('header div[style*="border-radius: 50%"]'); return { portalLabel: el ? getComputedStyle(el).color : null, logoMark: av ? getComputedStyle(av).backgroundColor : null }; });
      }
      if (DASH.has(name)) {
        const labels = await p.evaluate(() => [...new Set(Array.from(document.querySelectorAll('aside button')).map(e => (e.textContent || '').trim().replace(/\s+/g, ' ')).filter(t => t && t.length < 40))]);
        row.views = [];
        for (const label of labels) {
          try { await p.locator('aside button', { hasText: label }).first().click({ timeout: 2500 }); await p.waitForTimeout(450);
            const vm = await measure(p); const vaxe = await new AxeBuilder({ page: p }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
            await p.screenshot({ path: path.join(dir, `${name}--${label.replace(/[^A-Za-z0-9]+/g, '_').slice(0, 24)}-1440.png`), fullPage: true });
            row.views.push({ label, light: vm.light, boxes: vm.boxes, overflow: vm.scrollW > vm.W, lightEls: vm.lightEls, axe: vaxe.violations.map(v => ({ id: v.id, impact: v.impact, n: v.nodes.length, sample: v.nodes[0]?.target?.join(' ') })) });
          } catch (e) { row.views.push({ label, error: String(e.message).slice(0, 60) }); }
        }
      }
    }
    row.errs.push(...st.errs);
    row.failed.push(...st.failed, ...st.aborted.filter(([key]) => !st.finished.has(key)).map(([, pathname]) => pathname));
    await ctx.close();
  }
  row.errs = [...new Set(row.errs)]; row.failed = [...new Set(row.failed)];
  res.push(row);
}
// theme persistence + toggle behaviour (fresh profile)
if (!ONLY || ONLY.has('theme-mechanism')) {
  const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' }); const p = await ctx.newPage();
  await p.route('**/api/**', r => new URL(r.request().url()).pathname === '/api/auth/me' ? r.fulfill({ status: 401, json: {} }) : r.fulfill({ status: 200, json: { data: [] } }));
  await p.goto(BASE + '/'); await p.waitForTimeout(800);
  const t0 = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await p.getByRole('button', { name: 'Switch to dark theme' }).click();
  const t1 = await p.evaluate(() => [document.documentElement.getAttribute('data-theme'), localStorage.getItem('smvdu-theme')]);
  await p.goto(BASE + '/about'); await p.waitForTimeout(300);
  const t2 = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await p.reload(); const t3 = await p.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await ctx.close();
  const ctx2 = await b.newContext({ viewport: { width: 800, height: 600 }, colorScheme: 'dark' }); const p2 = await ctx2.newPage();
  await p2.route('**/api/**', r => r.fulfill({ status: 401, json: {} }));
  let firstPaint = null; await p2.goto(BASE + '/login', { waitUntil: 'commit' });
  firstPaint = await p2.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await p2.waitForTimeout(500); const sys = await p2.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await p2.evaluate(() => localStorage.setItem('smvdu-theme', 'light')); await p2.reload(); const override = await p2.evaluate(() => document.documentElement.getAttribute('data-theme'));
  await ctx2.close();
  const pass = t0 === null && t1[0] === 'dark' && t1[1] === 'dark' && t2 === 'dark' && t3 === 'dark' && sys === 'dark' && firstPaint === 'dark' && override === null;
  // errs/failed/axe/theme keep this row the same shape as the route rows, so a consumer reading row.errs.length gets a value.
  res.push({ name: 'theme-mechanism', theme: 'n/a', pass, errs: [], failed: [], axe: [], defaultLight: t0 === null, afterToggle: t1, afterNavigation: t2, afterReload: t3, systemDarkNoChoice: sys, atCommit: firstPaint, explicitLightBeatsSystemDark: override === null });
}
await b.close();
fs.writeFileSync(path.join(OUT, `_results${process.env.TAG || ''}.json`), JSON.stringify(res, null, 1));
