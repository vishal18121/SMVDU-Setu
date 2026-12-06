import { expect, test, type Page } from '@playwright/test';
import { expandDetails, handles, openPool, professorToken, shot, signIn, studentToken, S } from './support';

/**
 * Internship Panel Allocation: School A, session 2026, Internship Coordinator A.
 * Generate with a valid count, invalid count blocked in the UI, move a student,
 * finalize, and the student sees only their own panel.
 */
test.describe.serial('Internship Panel Allocation', () => {
  let coordinator: ReturnType<typeof handles>['professors'][string];
  let pool: any;
  const students: any[] = [];
  let moved: any; // 26SA001

  test.beforeAll(() => {
    coordinator = handles().professors.internshipA;
    pool = openPool();
    for (let i = 1; i <= 10; i += 1) students.push(S.buildStudent(S.SCHOOL_A, 2026, i));
    moved = students[0];
  });
  test.afterAll(async () => { await pool.end(); });

  async function openPanelDialog(page: Page) {
    await page.goto('/internship-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Create / Manage Internship Panels' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Internship Panel Management')).toBeVisible();
    await dialog.getByLabel('Session year').selectOption('2026');
    return dialog;
  }

  test('invalid faculty count is blocked in the UI, a valid count generates panels', async ({ page, context }) => {
    await signIn(context, professorToken(coordinator));
    const dialog = await openPanelDialog(page);
    await expect(dialog.getByRole('heading', { name: 'Generate panels for 2026' })).toBeVisible();
    await expect(dialog.getByText('6 faculty selected')).toBeVisible();
    await expect(dialog.getByText('10 students')).toBeVisible();

    // 6 faculty cannot form panels of 4-5: Generate stays disabled and the valid ranges are shown.
    const generate = dialog.getByRole('button', { name: 'Generate Panels' });
    await dialog.getByLabel('Minimum faculty per panel').fill('4');
    await expect(dialog.getByRole('alert').filter({ hasText: "6 faculty can't form panels of 4–5" })).toContainText('select 4–5 or 8');
    await expect(generate).toBeDisabled();
    await shot(page, '01-internship-invalid-faculty-count');

    await dialog.getByLabel('Minimum faculty per panel').fill('2');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(generate).toBeEnabled();
    await generate.click();

    await expect(dialog.getByRole('status').filter({ hasText: 'Generated and saved 3 panels for 2026.' })).toBeVisible();
    await expect(dialog.getByText('Draft', { exact: true })).toBeVisible();
    await expect(dialog.locator('article')).toHaveCount(3);
    const { rows: [batch] } = await pool.query(
      `SELECT count(*)::int AS panels FROM public.internship_panels p JOIN public.internship_panel_batches b ON b.id = p.batch_id
        WHERE b.school = $1 AND b.session_year = '2026' AND b.status = 'DRAFT'`, [S.SCHOOL_A]);
    expect(batch.panels).toBe(3);
    await shot(page, '01-internship-generated-draft');
  });

  test('a coordinator who is also HOD gets no management actions', async ({ browser }) => {
    const context = await browser.newContext();
    await signIn(context, professorToken(coordinator, { roles: ['HOD', 'INTERNSHIP_COORDINATOR'] }));
    const page = await context.newPage();
    const dialog = await openPanelDialog(page);
    await expect(dialog.getByRole('alert').first()).toContainText('Requires an active INTERNSHIP_COORDINATOR assignment');
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0);
    await expect(dialog.locator('select[aria-label^="Move "]')).toHaveCount(0);
    await shot(page, '01-internship-hod-no-actions');
    await context.close();
  });

  test('move a student to another panel', async ({ page, context }) => {
    await signIn(context, professorToken(coordinator));
    const dialog = await openPanelDialog(page);
    await expect(dialog.locator('article')).toHaveCount(3);
    await expandDetails(dialog);

    const select = dialog.getByLabel(`Move ${moved.name} to another panel`, { exact: true });
    const target = select.locator('option').nth(1);
    const toPanel = Number(await target.getAttribute('value'));
    await select.selectOption({ index: 1 });
    await expect(dialog.getByRole('status').filter({ hasText: `Student moved to Panel ${toPanel}.` })).toBeVisible();

    const { rows: [row] } = await pool.query(
      `SELECT p.panel_number FROM public.internship_panel_students s JOIN public.internship_panels p ON p.id = s.panel_id
        WHERE s.entry_number = $1`, [moved.entry_number]);
    expect(row.panel_number).toBe(toPanel);
    const { rows: [audit] } = await pool.query(
      `SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE panel_kind = 'INTERNSHIP' AND school = $1 AND action = 'MOVE'`, [S.SCHOOL_A]);
    expect(audit.n).toBe(1);
    await shot(page, '01-internship-student-moved');
  });

  test('finalize makes the panels read-only', async ({ page, context }) => {
    await signIn(context, professorToken(coordinator));
    page.on('dialog', d => void d.accept());
    const dialog = await openPanelDialog(page);
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Finalized internship panels for 2026.' })).toBeVisible();
    await expect(dialog.getByText('These assignments are finalized and read-only.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Download finalized CSV' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toHaveCount(0);
    await expandDetails(dialog);
    await expect(dialog.locator('select[aria-label^="Move "]')).toHaveCount(0);
    await shot(page, '01-internship-finalized');
  });

  test('the student sees only their own panel', async ({ page, context }) => {
    await signIn(context, studentToken(moved));
    await page.goto('/panel-allocations/internship/2026');
    await expect(page.getByRole('heading', { name: 'Finalized Panel Allocations' })).toBeVisible();
    await expect(page.locator('article')).toHaveCount(1);
    await expect(page.locator('article').getByText(moved.name)).toBeVisible();

    const { rows } = await pool.query(
      `SELECT s.entry_number FROM public.internship_panel_students s
        WHERE s.panel_id <> (SELECT panel_id FROM public.internship_panel_students WHERE entry_number = $1) LIMIT 1`,
      [moved.entry_number]);
    const other = students.find((s: any) => s.entry_number === rows[0].entry_number);
    await expect(page.getByText(other.name, { exact: false })).toHaveCount(0);
    await shot(page, '01-internship-student-own-panel');
  });
});
