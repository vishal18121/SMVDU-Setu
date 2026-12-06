import { expect, test, type Locator, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';

/**
 * BROWSER, task 5.4 (Issue 6, Req 2.8 and 2.9): School B, session 2028, Project Coordinator B.
 * Four single-member teams with a submitted Form-I. The Project Panel Management dialog loads, shows
 * the empty state, refuses invalid minimums with a reason, generates panels, then edits the stored
 * minimum on the DRAFT batch (validation messages, success state, persistence after refresh) and
 * shows an error state for a failed save (that one response is stubbed in the browser, the rest is real).
 * Screenshots: test-results/screenshots/10-*.png
 */
/** Current faculty count of each panel card, read from the "n/max members" line. */
async function panelSizes(dialog: Locator): Promise<number[]> {
  const lines = await dialog.locator('article small').filter({ hasText: /\/\d+ members/ }).allInnerTexts();
  return lines.map(line => Number(/(\d+)\/\d+ members/.exec(line)![1]));
}

/** Minimums m (1..10) for which every panel size lies in [m, m + 1]. */
function validMinimums(sizes: number[]): number[] {
  return Array.from({ length: 10 }, (_, i) => i + 1).filter(m => sizes.every(size => size >= m && size <= m + 1));
}

test.describe.serial('Issue 6: Project Panel Management (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  let facultyCount = 0;

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectB } = h.professors;
    const students = Array.from({ length: 4 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2026, i + 1));
    const windowId = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2028, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    for (const student of students) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2028, members: [student] });
      await S.seedProjectForm1(pool, { team, windowId });
    }
    facultyCount = (await pool.query(
      `SELECT count(DISTINCT professor_id)::int AS n FROM public.panel_table_list WHERE school = $1`, [S.SCHOOL_B])).rows[0].n;
  });
  test.afterAll(async () => { await pool.end(); });

  async function openDialog(page: Page) {
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Create / Manage Project Panels' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Project Panel Management')).toBeVisible();
    await dialog.getByLabel('Session year').selectOption('2028');
    return dialog;
  }
  const storedMinimum = async () => (await pool.query(
    `SELECT faculty_per_panel FROM public.project_panel_batches WHERE school = $1 AND session_year = '2028'`, [S.SCHOOL_B])).rows[0]?.faculty_per_panel;

  test('loads, shows the empty state and refuses invalid minimums with a reason', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openDialog(page);
    await expect(dialog.getByRole('heading', { name: 'Generate panels for 2028' })).toBeVisible();
    await expect(dialog.getByText('4 teams / 4 students')).toBeVisible();
    await expect(dialog.getByText(`${facultyCount} faculty selected`)).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveCount(0); // no schema-pending or load error on the test database

    await dialog.getByRole('button', { name: 'Review Panels' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'No project panels have been generated for 2028. Generate panels to begin.' })).toBeVisible();

    const generate = dialog.getByRole('button', { name: 'Generate Panels' });
    // Use exactly the four original School B faculty (other specs add more).
    const keep = new Set([h.professors.internshipB, h.professors.projectB, h.professors.mentorB, h.extrasB[0]].map(p => p.professor_id));
    const { rows: everyone } = await pool.query('SELECT DISTINCT professor_id FROM public.panel_table_list WHERE school = $1', [S.SCHOOL_B]);
    for (const { professor_id: id } of everyone) await dialog.locator('label').filter({ hasText: id }).getByRole('checkbox').setChecked(keep.has(id));
    await expect(dialog.getByText('4 faculty selected')).toBeVisible();
    await dialog.getByLabel('Minimum faculty per panel').fill('5');
    await expect(dialog.getByRole('alert').filter({ hasText: 'Not enough faculty to form a panel.' })).toBeVisible();
    await expect(generate).toBeDisabled();
    await dialog.getByLabel('Minimum faculty per panel').fill('0');
    await expect(dialog.getByRole('alert').filter({ hasText: 'Minimum faculty per panel must be at least 1.' })).toBeVisible();
    await expect(generate).toBeDisabled();
    await shot(page, '10-project-minimum-validation');

    await dialog.getByLabel('Minimum faculty per panel').fill('2');
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(generate).toBeEnabled();
    await generate.click();
    const panels = 2;
    await expect(dialog.getByRole('status').filter({ hasText: `Generated and saved ${panels} panels for 2028.` })).toBeVisible();
    await expect(dialog.locator('article')).toHaveCount(panels);
    expect(await storedMinimum()).toBe(2);
    await shot(page, '10-project-generated-draft');
  });

  test('the minimum on the DRAFT batch is editable with validation messages, and persists after a refresh', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openDialog(page);
    await expect(dialog.locator('article')).toHaveCount(2);
    const minimum = dialog.getByLabel('Minimum faculty per panel');
    const save = dialog.getByRole('button', { name: 'Save minimum' });
    await expect(minimum).toHaveValue('2');
    await expect(save).toBeDisabled(); // unchanged

    // Too high for the current panels: reason shown, save disabled.
    await minimum.fill('5');
    await expect(dialog.getByRole('status').filter({ hasText: /must have at least 5 faculty members/ })).toBeVisible();
    await expect(save).toBeDisabled();
    const sizes = await panelSizes(dialog);
    // Too low: a panel would exceed the new maximum (minimum + 1). Only possible when a panel holds 3 or more.
    if (Math.max(...sizes) >= 3) {
      await minimum.fill('1');
      await expect(dialog.getByRole('status').filter({ hasText: /exceeds the maximum of 2 faculty members/ })).toBeVisible();
      await expect(save).toBeDisabled();
    }
    // Cleared field: no snapping to 0, save disabled.
    await minimum.fill('');
    await expect(minimum).toHaveValue('');
    await expect(save).toBeDisabled();
    await minimum.fill('0');
    await expect(save).toBeDisabled();
    await shot(page, '10-project-minimum-edit-validation');

    // A valid edit: every panel size must lie in [minimum, minimum + 1]; pick one different from the stored 2.
    const validMinimum = validMinimums(sizes).find(value => value !== 2)!;
    expect(validMinimum).toBeGreaterThanOrEqual(1);
    await minimum.fill(String(validMinimum));
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog.getByRole('status').filter({ hasText: `Minimum faculty per panel saved: ${validMinimum} (maximum ${validMinimum + 1}).` })).toBeVisible();
    expect(await storedMinimum()).toBe(validMinimum);
    await shot(page, '10-project-minimum-saved');

    // Refresh: the saved minimum is read back from the server.
    await page.reload();
    const reopened = await openDialog(page);
    await expect(reopened.getByLabel('Minimum faculty per panel')).toHaveValue(String(validMinimum));
    await expect(reopened.getByText(new RegExp(`minimum ${validMinimum}`)).first()).toBeVisible();
  });

  test('a failed save shows an error state and keeps the edit (the PUT response is stubbed in the browser)', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openDialog(page);
    const before = await storedMinimum();
    await page.route('**/api/panel-management/project/2028', async route => {
      if (route.request().method() === 'PUT') {
        await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'Simulated save failure.' }) });
      } else {
        await route.continue();
      }
    });
    const minimum = dialog.getByLabel('Minimum faculty per panel');
    const sizes = await panelSizes(dialog);
    const alternative = validMinimums(sizes).find(value => value !== before);
    test.skip(alternative === undefined, 'No alternative valid minimum for the generated panels.');
    await minimum.fill(String(alternative));
    const save = dialog.getByRole('button', { name: 'Save minimum' });
    await expect(save).toBeEnabled();
    await save.click();
    await expect(dialog.getByRole('alert').filter({ hasText: 'Simulated save failure.' })).toBeVisible();
    expect(await storedMinimum()).toBe(before);
    await shot(page, '10-project-minimum-save-error');
  });
});
