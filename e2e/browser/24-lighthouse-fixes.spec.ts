import { expect, test, type Page } from '@playwright/test';

/**
 * BROWSER (guest), lighthouse-fixes task 4. Covers design.md Properties 1 to 4 plus favicon, font link and nav behaviour.
 * Uses the Playwright baseURL (dev server on the e2e test database); no login and no Google Fonts access is needed.
 */
const PAGES = ['/', '/login?portal=student'];

async function open(page: Page, url: string) {
  await page.goto(url);
  await expect(page.locator('footer')).toBeVisible();
}

for (const url of PAGES) {
  test.describe(`lighthouse fixes on ${url} (BROWSER)`, () => {
    test('footer lists contain only li, and every li sits in a ul/ol', async ({ page }) => {
      await open(page, url);
      const result = await page.evaluate(() => {
        const bad: string[] = [];
        const uls = Array.from(document.querySelectorAll('footer ul'));
        uls.forEach(ul => Array.from(ul.children).forEach(c => { if (c.tagName !== 'LI') bad.push(`ul child ${c.tagName}`); }));
        document.querySelectorAll('footer li').forEach(li => {
          const p = li.parentElement?.tagName;
          if (p !== 'UL' && p !== 'OL') bad.push(`li parent ${p}`);
        });
        return { bad, uls: uls.length };
      });
      expect(result.uls).toBeGreaterThan(0);
      expect(result.bad).toEqual([]);
    });

    test('every header, nav and footer link has a non-empty href (desktop)', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await open(page, url);
      const hrefs = await page.evaluate(() =>
        Array.from(document.querySelectorAll('header a, nav a, footer a')).map(a => ({
          text: (a.textContent || a.getAttribute('aria-label') || '').trim(),
          href: a.getAttribute('href'),
        })));
      expect(hrefs.length).toBeGreaterThan(5);
      expect(hrefs.filter(h => !h.href || !h.href.trim())).toEqual([]);
    });

    test('mobile menu links have a non-empty href', async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 800 });
      await open(page, url);
      await page.getByRole('button', { name: 'Toggle menu' }).click();
      const links = await page.evaluate(() =>
        Array.from(document.querySelectorAll('header .md\\:hidden a')).map(a => a.getAttribute('href')));
      expect(links.length).toBeGreaterThanOrEqual(4);
      expect(links.filter(h => !h || !h.trim())).toEqual([]);
    });

    test('social icon links are at least 24 x 24', async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await open(page, url);
      const boxes = await page.locator('.util-bar-socials a').evaluateAll(els =>
        els.map(e => { const r = e.getBoundingClientRect(); return { w: r.width, h: r.height }; }));
      expect(boxes.length).toBeGreaterThan(0);
      for (const b of boxes) { expect(b.w).toBeGreaterThanOrEqual(24); expect(b.h).toBeGreaterThanOrEqual(24); }
    });

    test('brand logo has width and height matching its intrinsic ratio', async ({ page }) => {
      await open(page, url);
      const logo = page.locator('img.brand-logo').first();
      await expect.poll(() => logo.evaluate((i: HTMLImageElement) => i.complete && i.naturalWidth > 0)).toBe(true);
      const d = await logo.evaluate((i: HTMLImageElement) => ({
        w: Number(i.getAttribute('width')), h: Number(i.getAttribute('height')), nw: i.naturalWidth, nh: i.naturalHeight,
      }));
      expect(d.w).toBeGreaterThan(0);
      expect(d.h).toBeGreaterThan(0);
      expect(Math.abs(d.w / d.h - d.nw / d.nh) / (d.nw / d.nh)).toBeLessThanOrEqual(0.02);
    });
  });
}

test.describe('lighthouse fixes: other checks (BROWSER)', () => {
  test('/login has exactly one main and a 24 x 24 show-password button', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, '/login?portal=student');
    await expect(page.locator('main')).toHaveCount(1);
    const btn = page.getByRole('button', { name: /show password/i });
    await expect(btn).toBeVisible();
    const box = await btn.boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(24);
    expect(box!.height).toBeGreaterThanOrEqual(24);
  });

  test('favicon link exists and its URL returns 200', async ({ page }) => {
    await open(page, '/');
    const href = await page.locator('link[rel=icon]').first().getAttribute('href');
    expect(href).toBeTruthy();
    const res = await page.request.get(new URL(href!, page.url()).toString());
    expect(res.status()).toBe(200);
  });

  test('fonts are self-hosted with font-display swap, no third-party font link or CSS @import', async ({ page }) => {
    await open(page, '/');
    const html = await (await page.request.get('/')).text();
    // Spec production-performance-optimization task 3.1: fonts are self-hosted, so there must be
    // no render-blocking third-party font stylesheet; @font-face uses font-display: swap (below).
    expect(html).not.toMatch(/<link[^>]*rel="stylesheet"[^>]*fonts\.googleapis\.com[^>]*>/i);
    const fontCss = await (await page.request.get('/src/index.css')).text().catch(() => '');
    expect(fontCss).toMatch(/@font-face\s*\{[^}]*font-display:\s*swap/);
    const importsFont = await page.evaluate(() => {
      for (const sheet of Array.from(document.styleSheets)) {
        if (sheet.href && sheet.href.includes('fonts.googleapis.com')) continue;
        let rules: CSSRuleList;
        try { rules = sheet.cssRules; } catch { continue; }
        for (const r of Array.from(rules)) {
          if (r instanceof CSSImportRule && r.href.includes('fonts.googleapis.com')) return true;
        }
      }
      return false;
    });
    expect(importsFont).toBe(false);
    const css = await (await page.request.get('/src/index.css')).text().catch(() => '');
    expect(css).not.toMatch(/@import\s+url\([^)]*fonts\.googleapis\.com/);
  });

  test('desktop nav links reach the same destinations; route links do not reload', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await open(page, '/');
    const nav = () => page.locator('header').getByRole('link');
    await page.evaluate(() => { (window as any).__marker = 'alive'; });

    await nav().filter({ hasText: /^About Us$/ }).first().click();
    await expect(page).toHaveURL(/\/about$/);
    expect(await page.evaluate(() => (window as any).__marker)).toBe('alive');

    await nav().filter({ hasText: /^Resume$/ }).first().click();
    await expect(page).toHaveURL(/\/resume$/);
    expect(await page.evaluate(() => (window as any).__marker)).toBe('alive');

    await nav().filter({ hasText: /^Home$/ }).first().click();
    await expect(page).toHaveURL(/\/$/);
    expect(await page.evaluate(() => (window as any).__marker)).toBe('alive');

    // Internship is an in-page hash link on Home (not a route link).
    await nav().filter({ hasText: /^Internship$/ }).first().click();
    await expect(page).toHaveURL(/\/#internships$/);
    await expect(page.locator('#internships')).toBeAttached();
  });
});
