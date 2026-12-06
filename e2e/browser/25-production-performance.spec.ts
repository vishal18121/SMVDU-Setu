import { expect, test } from '@playwright/test';
import { createHash } from 'node:crypto';

/**
 * BROWSER (guest), production-performance-optimization. Task 3.2 covers Property 4 (no flash of wrong theme).
 * Task 7 extends this file.
 */
const ROUTES = ['/', '/login?portal=student'];

type Probe = { theme: string | null; rootEmpty: boolean };

/** Records data-theme at DOMContentLoaded, before the deferred module bundle can mount React. */
async function installProbe(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const root = document.getElementById('root');
      (window as unknown as { __themeProbe: Probe }).__themeProbe = {
        theme: document.documentElement.getAttribute('data-theme'),
        rootEmpty: !!root && root.childElementCount === 0,
      };
    });
  });
}

async function readProbe(page: import('@playwright/test').Page): Promise<Probe> {
  await page.waitForFunction(() => !!(window as unknown as { __themeProbe?: Probe }).__themeProbe);
  return page.evaluate(() => (window as unknown as { __themeProbe: Probe }).__themeProbe);
}

test.describe('theme init', () => {
  for (const url of ROUTES) {
    test(`saved dark is applied before React mounts on ${url}`, async ({ page }) => {
      await page.addInitScript(() => localStorage.setItem('smvdu-theme', 'dark'));
      await installProbe(page);
      await page.goto(url);
      const probe = await readProbe(page);
      expect(probe.rootEmpty).toBe(true);
      expect(probe.theme).toBe('dark');
    });

    test(`dark system preference without a saved value is applied before React mounts on ${url}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await installProbe(page);
      await page.goto(url);
      const probe = await readProbe(page);
      expect(probe.rootEmpty).toBe(true);
      expect(probe.theme).toBe('dark');
    });

    test(`saved light wins over dark system preference on ${url}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.addInitScript(() => localStorage.setItem('smvdu-theme', 'light'));
      await installProbe(page);
      await page.goto(url);
      const probe = await readProbe(page);
      expect(probe.rootEmpty).toBe(true);
      expect(probe.theme).not.toBe('dark');
    });
  }

  test('theme init is inline: no /theme-init.js request', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', r => urls.push(r.url()));
    await page.goto('/');
    expect(urls.filter(u => u.includes('theme-init'))).toEqual([]);
  });
});

test.describe('network', () => {
  // The browser suite runs against the Vite dev server, where React.StrictMode double-invokes effects, so the
  // listings effect starts two requests on mount. The effect aborts its fetch on cleanup, so the first one is
  // cancelled and exactly one request may complete. (A production build starts exactly one; see the report.)
  test('guest / completes exactly one GET /api/internships', async ({ page }) => {
    const started: string[] = [];
    const failed: string[] = [];
    const finished: string[] = [];
    const isListings = (r: import('@playwright/test').Request) => r.method() === 'GET' && new URL(r.url()).pathname === '/api/internships';
    page.on('request', r => { if (isListings(r)) started.push(r.url()); });
    page.on('requestfailed', r => { if (isListings(r)) failed.push(r.failure()?.errorText ?? ''); });
    page.on('requestfinished', r => { if (isListings(r)) finished.push(r.url()); });
    await page.goto('/');
    await expect.poll(() => finished.length).toBe(1);
    await page.waitForTimeout(1000);
    expect(finished).toHaveLength(1);
    expect(started.length).toBeLessThanOrEqual(2);
    expect(failed.every(e => /ABORTED/i.test(e))).toBe(true);
    expect(started.length - failed.length).toBe(1);
  });
});

test.describe('seo', () => {
  const PAGES: Array<[string, RegExp]> = [
    ['/', /^SMVDU Setu — Internships and Projects$/],
    ['/about', /^About — SMVDU Setu$/],
    ['/login', /^Sign in — SMVDU Setu$/],
    ['/resume', /^Resume — SMVDU Setu$/],
  ];
  for (const [url, title] of PAGES) {
    test(`${url} has a title and exactly one meta description`, async ({ page }) => {
      await page.goto(url);
      await expect(page).toHaveTitle(title);
      const meta = page.locator('meta[name="description"]');
      await expect(meta).toHaveCount(1);
      const content = (await meta.getAttribute('content')) ?? '';
      expect(content.length).toBeGreaterThan(50);
      expect(content.length).toBeLessThanOrEqual(200);
    });
  }

  test('client-side navigation from / to /about updates the title and description', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveTitle(/Internships and Projects/);
    const before = await page.locator('meta[name="description"]').getAttribute('content');
    await page.locator('a[href="/about"]').first().click();
    await expect(page).toHaveURL(/\/about$/);
    await expect(page).toHaveTitle('About — SMVDU Setu');
    await expect(page.locator('meta[name="description"]')).toHaveCount(1);
    expect(await page.locator('meta[name="description"]').getAttribute('content')).not.toBe(before);
  });

  test('/about heading levels never skip', async ({ page }) => {
    await page.goto('/about');
    await expect(page.locator('h1')).toHaveCount(1);
    const levels = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll((els) =>
      els.map((e) => Number(e.tagName.slice(1))),
    );
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i++) {
      expect(levels[i] - levels[i - 1]).toBeLessThanOrEqual(1);
    }
  });
});

const PUBLIC_ROUTES = ['/', '/about', '/login'];

test.describe('chunks', () => {
  // Property 2. Matches built chunk names (production) and dev module paths (/src/pages/*.tsx, deps), because
  // this suite runs against the Vite dev server.
  const PRIVATE = /(StudentDashboard|ProfessorDashboard|HODDashboard|InternshipCoordinatorDashboard|PanelManagementDialog|ProjectMentorAllocationDialog|mammoth|[/.]lib-[\w-]+\.js)/;
  for (const url of PUBLIC_ROUTES) {
    test(`guest ${url} loads no dashboard or coordinator modules`, async ({ page }) => {
      const loaded: string[] = [];
      page.on('request', r => {
        const u = new URL(r.url());
        if (!/^(127\.0\.0\.1|localhost)$/.test(u.hostname)) return;
        if (r.resourceType() === 'script' || /\.(tsx?|jsx?|mjs)(\?|$)/.test(u.pathname)) loaded.push(u.pathname);
      });
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      expect(loaded.length).toBeGreaterThan(0); // the probe actually saw module requests
      expect(loaded.filter(p => PRIVATE.test(p))).toEqual([]);
    });
  }
});

test.describe('images', () => {
  // Property 3.
  for (const url of PUBLIC_ROUTES) {
    test(`every img on ${url} reserves space`, async ({ page }) => {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      const bad = await page.locator('img').evaluateAll(imgs =>
        imgs
          .filter(i => !((i.getAttribute('width') && i.getAttribute('height')) || getComputedStyle(i).aspectRatio !== 'auto'))
          .map(i => i.outerHTML.slice(0, 120)),
      );
      expect(bad).toEqual([]);
    });
  }

  test('campus image on / is eager with high fetch priority', async ({ page }) => {
    await page.goto('/');
    const campus = page.locator('img[src*="dsc_001011ff1"]');
    await expect(campus).toHaveCount(1);
    expect(await campus.getAttribute('loading')).not.toBe('lazy');
    expect(await campus.getAttribute('fetchpriority')).toBe('high');
  });

  for (const url of PUBLIC_ROUTES) {
    test(`header logo on ${url} is a <picture> with a webp source`, async ({ page }) => {
      await page.goto(url);
      const logo = page.locator('picture:has(source[type="image/webp"]) img[alt="SMVDU Logo"]').first();
      await expect(logo).toHaveCount(1);
      expect(await logo.evaluate(i => i.parentElement?.tagName)).toBe('PICTURE');
    });
  }
});

test.describe('csp', () => {
  // Property 5. The policy is the enforcing header from docs/security/production-headers.md. The suite runs
  // against the Vite dev server, which adds artifacts a production build does not have: inline scripts (React
  // Refresh preamble) and an HMR websocket. To keep the test meaningful without weakening the policy for the app's
  // own code, the injected header differs from production only by (a) sha256 hashes of the inline scripts found in
  // that same response and (b) the dev server's ws: origin in connect-src. No 'unsafe-inline' or 'unsafe-eval' is
  // added for scripts. The production build itself is covered by e2e/perf/csp-check.mjs.
  const BASE_CSP = "default-src 'self'; script-src 'self' 'sha256-iXp4odVjEfU4cF2AWraJctG7yAaGneCWqCl+G2YJ3ao='; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: https://smvdu.ac.in; connect-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";

  for (const url of PUBLIC_ROUTES) {
    test(`enforcing CSP gives zero violations and renders ${url}`, async ({ page }) => {
      await page.route('**/*', async route => {
        const req = route.request();
        if (req.resourceType() !== 'document') return route.continue();
        const res = await route.fetch();
        const body = await res.text();
        const hashes = [...body.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)]
          .map(m => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
        const origin = new URL(req.url()).host;
        const csp = BASE_CSP
          .replace("script-src 'self'", `script-src 'self' ${hashes.join(' ')}`)
          .replace("connect-src 'self'", `connect-src 'self' ws://${origin}`);
        await route.fulfill({ response: res, body, headers: { ...res.headers(), 'content-security-policy': csp } });
      });
      await page.addInitScript(() => {
        (window as unknown as { __cspV: string[] }).__cspV = [];
        document.addEventListener('securitypolicyviolation', e => {
          (window as unknown as { __cspV: string[] }).__cspV.push(`${e.violatedDirective} ${e.blockedURI}`);
        });
      });
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await expect(page.locator('#root > *').first()).toBeVisible();
      await expect(page.locator('h1, h2').first()).toBeVisible();
      expect(await page.evaluate(() => (window as unknown as { __cspV: string[] }).__cspV)).toEqual([]);
    });
  }
});
