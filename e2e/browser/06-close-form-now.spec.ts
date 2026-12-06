import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, signIn, S } from './support';

/**
 * Close Form Now (task 4.12, addition A): the confirm dialog names form, session and end date;
 * Cancel changes nothing; Confirm closes the window; the button is then disabled with a reason.
 */
test.describe.serial('Close Form Now', () => {
  let pool: any;
  test.beforeAll(() => { pool = openPool(); });
  test.afterAll(async () => { await pool.end(); });

  for (const kind of ['Internship', 'Project'] as const) {
    test(`${kind}: confirm dialog, cancel, close and disabled state`, async ({ page, context }) => {
      const coordinator = handles().professors[kind === 'Internship' ? 'internshipA' : 'projectA'];
      const windowId = await S.seedWindow(pool, {
        professorId: coordinator.professor_id, year: 2026, type: kind, formType: 'FORM2',
        startDate: '2000-01-01', endDate: '2099-12-31',
      });
      const endDate = async () => (await pool.query(
        `SELECT to_char(end_date, 'YYYY-MM-DD') AS d FROM public.submission WHERE submission_id = $1`, [windowId])).rows[0].d;

      await signIn(context, professorToken(coordinator));
      await page.goto(kind === 'Internship' ? '/internship-coordinator/dashboard' : '/project-coordinator/dashboard');
      await page.getByRole('button', { name: 'Workflow' }).click();

      const section = page.getByRole('region', { name: 'Form-II publication' });
      // The seeded window is the only Form-II window of this coordinator in the browser seed.
      const closeButton = section.getByRole('button', { name: 'Close Form-II Now' });
      await expect(closeButton).toHaveCount(1);
      await expect(closeButton).toBeEnabled();
      await expect(section.getByText(/^Open · /)).toBeVisible();

      await closeButton.click();
      const dialog = page.getByRole('dialog', { name: 'Confirm close form' });
      await expect(dialog).toContainText(`${kind} Form-II for session 2026`);
      await expect(dialog).toContainText('31 Dec 2099');
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await expect(dialog).toBeHidden();
      expect(await endDate()).toBe('2099-12-31');

      await closeButton.click();
      await page.getByRole('dialog', { name: 'Confirm close form' }).getByRole('button', { name: 'Close Form-II Now' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'is now closed' })).toBeVisible();
      expect(await endDate()).not.toBe('2099-12-31');

      const closedButton = section.getByRole('button', { name: 'Form-II Closed' }).first();
      await expect(closedButton).toBeDisabled();
      await expect(closedButton).toHaveAttribute('title', 'Form-II is already closed.');
    });
  }
});
