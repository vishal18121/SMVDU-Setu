import { expect, test, type Locator, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';

/**
 * BROWSER, task 5.7 (Issue 9, Req 2.13): Internship Panel Management, School A, session 2025,
 * Internship Coordinator A. Five of the six School A faculty are selected (minimum 2), giving one panel of
 * three and one of two, and one unassigned faculty member. The spec then performs Swap, Replace, Move,
 * a refused removal (with the reason shown next to the panel) with a replacement, and an allowed removal.
 * Every step is saved and compared with the database; the final layout is read again after a refresh.
 * Screenshots: test-results/screenshots/13-*.png
 */
test.describe.serial('Issue 9: Internship panel faculty edits (BROWSER)', () => {
  let pool: any;
  let coordinator: ReturnType<typeof handles>['professors'][string];
  const names = new Map<string, string>();

  test.beforeAll(async () => {
    pool = openPool();
    coordinator = handles().professors.internshipA;
    const { rows } = await pool.query('SELECT professor_id, name_of_professor FROM public.professor_login WHERE school = $1', [S.SCHOOL_A]);
    for (const row of rows) names.set(row.professor_id, row.name_of_professor);
  });
  test.afterAll(async () => { await pool.end(); });

  /** panel number -> professor ids, read from the database. */
  async function layout(): Promise<Map<number, string[]>> {
    const { rows } = await pool.query(
      `SELECT p.panel_number, m.professor_id
         FROM public.internship_panel_members m
         JOIN public.internship_panels p ON p.id = m.panel_id
         JOIN public.internship_panel_batches b ON b.id = m.batch_id
        WHERE b.school = $1 AND b.session_year = '2025' ORDER BY p.panel_number, m.id`, [S.SCHOOL_A]);
    const out = new Map<number, string[]>();
    for (const row of rows) out.set(row.panel_number, [...(out.get(row.panel_number) ?? []), row.professor_id]);
    return out;
  }
  const nameOf = (id: string) => names.get(id)!;
  const sizeOrder = (map: Map<number, string[]>) => [...map.entries()].sort((a, b) => b[1].length - a[1].length);

  async function openDialog(page: Page) {
    await page.goto('/internship-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Create / Manage Internship Panels' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Internship Panel Management')).toBeVisible();
    await dialog.getByLabel('Session year').selectOption('2025');
    return dialog;
  }
  const card = (dialog: Locator, panelNumber: number) =>
    dialog.locator('article').filter({ has: dialog.page().locator('header > div > strong', { hasText: new RegExp(`^Panel ${panelNumber}$`) }) });
  const button = (dialog: Locator, name: string) => dialog.getByRole('button', { name, exact: true });
  async function save(dialog: Locator) {
    await button(dialog, 'Save modifications').click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Panel modifications saved.' })).toBeVisible();
  }

  test('generate a draft with five of six faculty', async ({ page, context }) => {
    await signIn(context, professorToken(coordinator));
    const dialog = await openDialog(page);
    await expect(dialog.getByRole('heading', { name: 'Generate panels for 2025' })).toBeVisible();
    await expect(dialog.getByText('Loading faculty, students, and saved panels…')).toBeHidden();
    await dialog.locator('label').filter({ hasText: 'Synthetic Extra A3' }).getByRole('checkbox').uncheck();
    await expect(dialog.getByText('5 faculty selected')).toBeVisible();
    await dialog.getByLabel('Minimum faculty per panel').fill('2');
    await button(dialog, 'Generate Panels').click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Generated and saved 2 panels for 2025.' })).toBeVisible();
    const sizes = [...(await layout()).values()].map(list => list.length).sort();
    expect(sizes).toEqual([2, 3]);
    await expect(dialog.getByTestId('unassigned-faculty')).toContainText('Synthetic Extra A3');
    await shot(page, '13-internship-faculty-draft');
  });

  test('swap, replace, move, refused removal with replacement, allowed removal, and persistence after refresh', async ({ page, context }) => {
    await signIn(context, professorToken(coordinator));
    page.on('dialog', d => void d.accept());
    const dialog = await openDialog(page);

    const initial = sizeOrder(await layout());
    const [bigNo, big] = initial[0];
    const [smallNo, small] = initial[1];
    const unassigned = [...names.keys()].find(id => !big.includes(id) && !small.includes(id) && nameOf(id) === 'Synthetic Extra A3')!;
    const [b1, b2, b3] = big;
    const [s1, s2] = small;

    // Swap b2 with s1.
    await button(dialog, `Swap ${nameOf(b2)}`).click();
    await dialog.getByLabel(`Swap ${nameOf(b2)} with`, { exact: true }).selectOption(s1);
    await expect(card(dialog, bigNo)).toContainText(nameOf(s1));
    await expect(card(dialog, smallNo)).toContainText(nameOf(b2));
    await save(dialog);
    let now = await layout();
    expect(now.get(bigNo)).toContain(s1);
    expect(now.get(smallNo)).toContain(b2);
    await shot(page, '13-internship-faculty-swapped');

    // Replace b1 with the unassigned faculty member.
    await button(dialog, `Replace ${nameOf(b1)}`).click();
    await dialog.getByLabel(`Replace ${nameOf(b1)} with`, { exact: true }).selectOption(unassigned);
    await expect(card(dialog, bigNo)).toContainText(nameOf(unassigned));
    await save(dialog);
    now = await layout();
    expect(now.get(bigNo)).toContain(unassigned);
    expect([...now.values()].flat()).not.toContain(b1);

    // Move b3 from the panel of three to the panel of two.
    await button(dialog, `Move ${nameOf(b3)} to another panel`).click();
    await dialog.getByLabel(`Move ${nameOf(b3)} to`, { exact: true }).selectOption(String(smallNo));
    await save(dialog);
    now = await layout();
    expect(now.get(smallNo)).toContain(b3);
    expect(now.get(bigNo)).toHaveLength(2);
    expect(now.get(smallNo)).toHaveLength(3);

    // Removing from the panel at its minimum is refused with a reason next to that panel; replace the absent member instead.
    const atMinimum = now.get(bigNo)!;
    const absent = atMinimum[0];
    await button(dialog, `Remove ${nameOf(absent)} (absent)`).click();
    const note = card(dialog, bigNo).getByTestId('panel-note');
    await expect(note).toContainText('must retain at least 2 faculty members. Use Replace or Swap instead.');
    await shot(page, '13-internship-faculty-removal-refused');
    await dialog.getByLabel(`Replace absent ${nameOf(absent)} with`, { exact: true }).selectOption(b1);
    await expect(card(dialog, bigNo)).toContainText(nameOf(b1));
    await save(dialog);
    now = await layout();
    expect(now.get(bigNo)).toContain(b1);
    expect([...now.values()].flat()).not.toContain(absent);

    // Removing from the panel of three is allowed (confirmation accepted by the page handler).
    const removable = now.get(smallNo)!.find(id => id !== now.get(smallNo)![0])!;
    await button(dialog, `Remove ${nameOf(removable)} (absent)`).click();
    await expect(card(dialog, smallNo)).toContainText('2/3 members');
    await save(dialog);
    const final = await layout();
    expect(final.get(smallNo)).toHaveLength(2);
    expect([...final.values()].flat()).not.toContain(removable);

    // After a refresh the dialog shows exactly the stored layout.
    await page.reload();
    const reopened = await openDialog(page);
    for (const [number, ids] of final) {
      for (const id of ids) await expect(card(reopened, number)).toContainText(nameOf(id));
    }
    await expect(card(reopened, smallNo)).toContainText('2/3 members');
    await expect(reopened.getByTestId('unassigned-faculty')).toContainText(nameOf(removable));
    await shot(page, '13-internship-faculty-after-refresh');
    expect(s2).toBeTruthy();
  });
});
