import { expect, test, type Page } from '@playwright/test';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { BASE_URL, SCREENSHOT_DIR, shot } from './support';
import { ROOT } from './support/env';

/**
 * BROWSER, task 5.9 (Issue 11, Req 2.15): the SMVDU logo is served from this application on the home page,
 * in the dev server and in a production build, with no request to an external logo host.
 * Implementation note: the code imports src/assets/SMVDU_Logo.png (bundled by Vite), not public/smvdu.png.
 * The built output is produced with `vite build --outDir test-results/logo-dist` and served with
 * `vite preview` on port 18444 (same pinned test-database environment; the home page needs no data).
 * Screenshots: test-results/screenshots/15-*.png
 */
const PREVIEW_PORT = 18444;
const PREVIEW_URL = `http://127.0.0.1:${PREVIEW_PORT}`;
const OUT_DIR = path.join(ROOT, 'test-results', 'logo-dist');
const VITE = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');

async function assertLocalLogo(page: Page, origin: string, name: string) {
  const logoRequests: string[] = [];
  page.on('request', request => { if (/logo/i.test(request.url())) logoRequests.push(request.url()); });
  await page.goto(`${origin}/`);
  const logo = page.getByRole('img', { name: 'SMVDU Logo' }).first();
  await expect(logo).toBeVisible();
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  const src = await logo.evaluate((img: HTMLImageElement) => img.currentSrc);
  expect(new URL(src).origin).toBe(origin);
  expect(src).not.toMatch(/gdgjammu|^https?:\/\/(?!127\.0\.0\.1)/);
  expect(logoRequests.length).toBeGreaterThan(0);
  expect(logoRequests.every(url => new URL(url).origin === origin)).toBe(true);
  await shot(page, name);
  return src;
}

test.describe.serial('Issue 11: SMVDU logo is local (BROWSER)', () => {
  let preview: ChildProcess | undefined;

  test.afterAll(() => {
    if (preview?.pid && preview.exitCode === null) {
      try { execFileSync('taskkill', ['/pid', String(preview.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ }
    }
  });

  test('dev server: the logo loads from the application origin', async ({ page }) => {
    const src = await assertLocalLogo(page, BASE_URL, '15-logo-dev-server');
    expect(src).toMatch(/SMVDU_Logo/);
  });

  test('production build: the logo loads from the built assets', async ({ page }) => {
    test.setTimeout(240_000);
    fs.rmSync(OUT_DIR, { recursive: true, force: true });
    // Isolated storage; the shared .env is no longer loaded for this server.
    const previewStorage = path.join(process.env.E2E_BROWSER_TMP ?? '', 'preview-storage');
    fs.mkdirSync(previewStorage, { recursive: true });
    const env = {
      ...process.env, FIGMA_PUBLIC_URL: '', PORT: String(PREVIEW_PORT), FIGMA_DEV_SERVER_HOST: '127.0.0.1',
      SMVDU_PRIVATE_STORAGE_DIR: previewStorage, SMVDU_DEV_PRIVATE_STORAGE_DIR: previewStorage,
    };
    execFileSync(process.execPath, [VITE, 'build', '--outDir', OUT_DIR, '--emptyOutDir'], { cwd: ROOT, env, stdio: 'ignore', timeout: 180_000 });
    const built = fs.readdirSync(path.join(OUT_DIR, 'assets')).filter(file => /SMVDU_Logo.*\.png$/.test(file));
    expect(built).toHaveLength(1);
    // The header logo is a <picture>: WebP 1x/2x sources with the PNG as fallback. Either is a local built asset.
    const builtWebp = fs.readdirSync(path.join(OUT_DIR, 'assets')).filter(file => /SMVDU_Logo.*\.webp$/.test(file));
    expect(builtWebp.length).toBeGreaterThan(0);

    preview = spawn(process.execPath, [VITE, 'preview', '--outDir', OUT_DIR, '--port', String(PREVIEW_PORT), '--strictPort'],
      { cwd: ROOT, env, stdio: 'ignore', windowsHide: true });
    await expect.poll(async () => (await fetch(`${PREVIEW_URL}/`).catch(() => null))?.ok ?? false, { timeout: 90_000 }).toBe(true);

    const src = await assertLocalLogo(page, PREVIEW_URL, '15-logo-built-output');
    expect([built[0], ...builtWebp].some(file => src.includes(`/assets/${file}`))).toBe(true);
    fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  });
});
