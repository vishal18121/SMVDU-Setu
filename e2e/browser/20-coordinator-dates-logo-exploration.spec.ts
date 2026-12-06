import { expect, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import { ROOT } from './support/env';

/**
 * BROWSER, bug condition exploration: coordinator-dates-logo-and-pending-schema-fixes, task 1.
 * Runs only against smvdu_setu_e2e_test (see support/env.ts and global-setup.ts).
 * These tests encode EXPECTED behavior and are expected to FAIL on unfixed code. Do not fix them here.
 */
const WIDTHS: Array<[number, number]> = [[1280, 100], [900, 80], [700, 70], [400, 64]];

for (const [width, barHeight] of WIDTHS) {
  for (const route of ['/', '/login']) {
    test(`logo fits inside the brand bar at ${width}px on ${route}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(route);
      const logo = page.getByRole('img', { name: 'SMVDU Logo' }).first();
      await expect(logo).toBeVisible();
      const logoBox = await logo.evaluate((img: HTMLImageElement) => img.getBoundingClientRect().height);
      const barBox = await page.locator('.brand-bar-inner').first().evaluate((el: HTMLElement) => el.getBoundingClientRect().height);
      await shot(page, `20-logo-${width}-${route === '/' ? 'home' : 'login'}`);
      expect(logoBox, `logo height ${logoBox}px, brand bar height ${barBox}px (CSS height ${barHeight}px)`).toBeLessThanOrEqual(barBox);
    });
  }
}

test.describe.serial('Key Dates card (BROWSER)', () => {
  test('a saved key date survives a page reload and has a Remove button', async ({ page, context }) => {
    const h = handles();
    const pool = openPool();
    try {
      const client = await S.connectGuarded(pool);
      try {
        const { rows: [t] } = await client.query(`SELECT to_regclass('public.project_schedule_events') AS t`);
        if (!t.t) {
          for (const file of ['20261128_001_project_schedule_notification_idempotency.sql', '20261203_001_project_schedule_five_events.sql'])
            await client.query(fs.readFileSync(path.join(ROOT, 'server', 'migrations', file), 'utf8'));
        }
      } finally { client.release(); }
    } finally { await pool.end(); }

    await signIn(context, professorToken(h.professors.projectA));
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).first().click();
    const card = page.locator('main');
    const dateInput = card.locator('input[type="date"]').first();
    await expect(dateInput).toBeVisible();
    await dateInput.fill('2026-12-12');
    await card.getByRole('button', { name: /Notify All|Save & Notify/ }).first().click();
    await page.waitForTimeout(1500);
    await page.reload();

    await page.getByRole('button', { name: 'Workflow' }).first().click();
    const afterReload = page.locator('main');
    const value = await afterReload.locator('input[type="date"]').first().inputValue();
    const removeCount = await afterReload.getByRole('button', { name: /Remove/ }).count();
    await shot(page, '20-key-dates-after-reload');
    expect({ value, removeCount }, 'date field value after reload and number of Remove buttons').toEqual({ value: '2026-12-12', removeCount: 1 });
  });
});
