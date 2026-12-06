import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import { openCoordinatorWorkflow } from './support/stabilization';

/**
 * BROWSER, coordinator-dates-logo-and-pending-schema-fixes, task 3.5.
 * Runs only against smvdu_setu_e2e_test (support/env.ts and global-setup.ts).
 * Key Dates: five dates saved, kept after reload and after logout/login, one removed, notifications match.
 * Form-I: blocked by a DRAFT panel batch, summary shown, discard, then Form-I is created.
 * Logo: screenshots at four widths. Screenshots: test-results/screenshots/21-*.png
 */
const DATES = ['2026-12-01', '2026-12-03', '2026-12-05', '2026-12-07', '2026-12-09'];

test.describe.serial('Key Dates card and Form-I discard (BROWSER)', () => {
  let pool: any;
  let h: ReturnType<typeof handles>;

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const client = await S.connectGuarded(pool);
    try {
      const { rows: [t] } = await client.query(`SELECT to_regclass('public.project_schedule_events') AS t`);
      if (!t.t) {
        for (const file of ['20261128_001_project_schedule_notification_idempotency.sql'])
          await client.query((await import('node:fs')).readFileSync(`server/migrations/${file}`, 'utf8'));
      }
      await client.query((await import('node:fs')).readFileSync('server/migrations/20261203_001_project_schedule_five_events.sql', 'utf8'));
      await client.query('DELETE FROM public.project_schedule');
      await client.query(`DELETE FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED'`);
    } finally { client.release(); }
  });
  test.afterAll(async () => { await pool.end(); });

  test('five dates survive reload and re-login, one can be removed, and recipients see the saved dates', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectA));
    await openCoordinatorWorkflow(page, 'Project');
    const inputs = page.locator('main input[type="date"]');
    for (let i = 0; i < 5; i += 1) {
      await inputs.nth(i).fill(DATES[i]);
      await page.getByRole('button', { name: 'Save & Notify' }).nth(i).click();
      await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(i + 1);
    }
    await shot(page, '21-key-dates-saved');

    await page.reload();
    await page.getByRole('button', { name: 'Workflow' }).first().click();
    for (let i = 0; i < 5; i += 1) await expect(inputs.nth(i)).toHaveValue(DATES[i]);
    await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(5);

    // Logout and login again: a new session with the same coordinator.
    await context.clearCookies();
    await signIn(context, professorToken(h.professors.projectA));
    await openCoordinatorWorkflow(page, 'Project');
    for (let i = 0; i < 5; i += 1) await expect(inputs.nth(i)).toHaveValue(DATES[i]);

    // Remove the third date through the confirm dialog.
    page.once('dialog', dialog => { void dialog.accept(); });
    await page.getByRole('button', { name: 'Remove' }).nth(2).click();
    await expect(page.getByRole('button', { name: 'Remove' })).toHaveCount(4);
    await expect(inputs.nth(2)).toHaveValue('');
    await shot(page, '21-key-dates-after-remove');

    const { rows: events } = await pool.query(
      `SELECT event_type, start_date::text AS d FROM public.project_schedule_events ORDER BY start_date`);
    expect(events.map((row: any) => row.d)).toEqual([DATES[0], DATES[1], DATES[3], DATES[4]]);
    const { rows: notes } = await pool.query(
      `SELECT DISTINCT message FROM public.notifications WHERE notification_type = 'SCHEDULE_PUBLISHED' AND recipient_student_entry_number IS NOT NULL`);
    expect(notes).toHaveLength(4);
    for (const date of [DATES[0], DATES[1], DATES[3], DATES[4]])
      expect(notes.some((row: any) => row.message.includes(`on ${date}`))).toBe(true);
    expect(notes.some((row: any) => row.message.includes(DATES[2]))).toBe(false);
  });

  test('Form-I blocked by a DRAFT batch: summary, discard, then Form-I is created', async ({ page, context }) => {
    await pool.query(`DELETE FROM public.project_submission_form1 WHERE window_id IN (SELECT submission_id FROM public.submission WHERE type = 'Project')`);
    await pool.query(`DELETE FROM public.submission WHERE type = 'Project'`);
    await pool.query('DELETE FROM public.project_panel_batches');
    await pool.query(
      `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel)
       VALUES ($1, '2026', $2, 'DRAFT', 2, 3)`, [S.SCHOOL_A, h.professors.projectA.professor_id]);
    await signIn(context, professorToken(h.professors.projectA));
    await openCoordinatorWorkflow(page, 'Project');
    await page.getByRole('button', { name: 'Create Form-I', exact: true }).click();
    await page.getByText('Starting Date').locator('..').locator('input').fill('2026-12-01');
    await page.getByText('Ending Date').locator('..').locator('input').fill('2026-12-31');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText(/Existing Project panel batch: DRAFT, 0 panels, 0 students/)).toBeVisible();
    await shot(page, '21-form1-blocked-summary');

    page.once('dialog', dialog => {
      expect(dialog.message()).toContain('1 batch, 0 panels, 0 panel members, 0 students will be deleted');
      void dialog.accept();
    });
    await page.getByRole('button', { name: 'Discard batch' }).click();
    await expect(page.getByText(/batch was discarded/)).toBeVisible();
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByText(/Form-I window created unpublished for 2026/)).toBeVisible();
    const { rows: [left] } = await pool.query('SELECT count(*)::int AS n FROM public.project_panel_batches');
    expect(left.n).toBe(0);
    await pool.query(`DELETE FROM public.project_submission_form1 WHERE window_id IN (SELECT submission_id FROM public.submission WHERE type = 'Project')`);
    await pool.query(`DELETE FROM public.submission WHERE type = 'Project'`);
  });
});

for (const [width, barHeight] of [[1280, 100], [900, 80], [700, 70], [400, 64]] as const) {
  test(`logo fits inside the brand bar at ${width}px with a small transparent image`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/');
    const logo = page.getByRole('img', { name: 'SMVDU Logo' }).first();
    await expect(logo).toBeVisible();
    const box = await logo.boundingBox();
    const bar = await page.locator('.brand-bar-inner').first().boundingBox();
    expect(bar!.height).toBe(barHeight);
    expect(box!.y).toBeGreaterThanOrEqual(bar!.y);
    expect(box!.y + box!.height).toBeLessThanOrEqual(bar!.y + bar!.height);
    await shot(page, `21-logo-${width}`);
  });
}
