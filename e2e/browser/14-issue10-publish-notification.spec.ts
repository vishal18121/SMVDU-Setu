import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import { openCoordinatorNotifications, openCoordinatorWorkflow, retireWindows, windowRow } from './support/stabilization';

/**
 * BROWSER, task 5.8 (Issue 10, Req 2.14): the coordinator publishes Form-I and Form-II in the browser and
 * then reads the coordinator notification in the Notifications view, once per form.
 *  - Internship: School B, session 2025, Internship Coordinator B (ten students).
 *  - Project: School A, session 2026, Project Coordinator A (one team of two School A 2025 students, so Form-II has recipients).
 * Windows are created unpublished with their own end dates and are moved into the past when the spec ends.
 * Screenshots: test-results/screenshots/14-*.png
 */
test.describe.serial('Issue 10: coordinator notification on publication (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const windowIds: number[] = [];

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { internshipB, projectA } = h.professors;
    for (const [coordinator, type, year, month] of [
      [internshipB, 'Internship', 2025, '06'], [projectA, 'Project', 2026, '07'],
    ] as const) {
      for (const formType of ['FORM1', 'FORM2'] as const) {
        windowIds.push(await S.seedWindow(pool, {
          professorId: coordinator.professor_id, year, type, formType,
          startDate: '2000-01-01', endDate: `${formType === 'FORM1' ? 2091 : 2092}-${month}-15`,
        }));
      }
    }
    const members = [S.buildStudent(S.SCHOOL_A, 2025, 9), S.buildStudent(S.SCHOOL_A, 2025, 10)];
    const team = await S.seedTeam(pool, { school: S.SCHOOL_A, session: 2026, members });
    await S.seedProjectForm1(pool, { team, windowId: windowIds[2] });
  });
  test.afterAll(async () => {
    try { await retireWindows(pool, windowIds); } finally { await pool.end(); }
  });

  const coordinatorNotices = async (professorId: string, like: string) => (await pool.query(
    `SELECT count(*)::int AS n FROM public.notifications WHERE recipient_professor_id = $1 AND title = $2`, [professorId, like])).rows[0].n;

  for (const kind of ['Internship', 'Project'] as const) {
    test(`${kind}: publish Form-I and Form-II, then read the coordinator notification`, async ({ page, context }) => {
      const coordinator = kind === 'Internship' ? h.professors.internshipB : h.professors.projectA;
      const session = kind === 'Internship' ? 2025 : 2026;
      const month = kind === 'Internship' ? '2091-06' : '2091-07';
      await signIn(context, professorToken(coordinator));
      await openCoordinatorWorkflow(page, kind);

      for (const [label, endPrefix] of [['Form-I', month], ['Form-II', month.replace('2091', '2092')]] as const) {
        const row = windowRow(page, label, endPrefix);
        await expect(row).toHaveCount(1);
        await expect(row).toContainText('Unpublished');
        await row.getByRole('button', { name: `Publish ${label}` }).click();
        const status = page.getByRole('status').filter({ hasText: new RegExp(`^${label} published for ${session}\\. Eligible: \\d+, notified: \\d+, skipped: \\d+\\.`) });
        await expect(status).toBeVisible();
        const text = (await status.textContent()) ?? '';
        const [, eligible, notified] = /Eligible: (\d+), notified: (\d+)/.exec(text)!.map(Number);
        expect(notified).toBe(eligible);
        if (kind === 'Internship') expect(eligible).toBe(10);
        else expect(eligible).toBeGreaterThanOrEqual(label === 'Form-I' ? 10 : 2);
        await expect(row.getByRole('button', { name: `${label} Published` })).toBeDisabled();
        await shot(page, `14-${kind.toLowerCase()}-${label.toLowerCase()}-published`);
      }

      await openCoordinatorNotifications(page, kind);
      for (const label of ['Form-I', 'Form-II']) {
        const title = `${kind} ${label} published`;
        await expect(page.getByText(title, { exact: true })).toHaveCount(1);
        await expect(page.getByText(`${kind} ${label} for session ${session} has been published. Status: Published.`, { exact: true })).toHaveCount(1);
        expect(await coordinatorNotices(coordinator.professor_id, title)).toBe(1);
      }
      await shot(page, `14-${kind.toLowerCase()}-coordinator-notifications`);
    });
  }
});
