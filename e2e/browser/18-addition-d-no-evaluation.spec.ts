import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import {
  downloadCsvText, openCoordinatorWorkflow, seedAllocatedProjectTeam, sharedInternshipWindow, submitInternshipViaApi,
} from './support/stabilization';

/**
 * BROWSER, task 5.12 (Addition D, Req 2.19): neither coordinator dashboard has an Evaluation navigation entry or
 * page, no view calls an evaluation route, and Attendance and Marksheet downloads still work.
 * Data: Internship School A 2026 (student 26SA007 with Form-I and Form-II); Project School B 2026
 * (allocated team of School B 2025 students 25SB009-25SB010).
 * Known remnants that are NOT a navigation entry or page (reported, not asserted away): the Home intro sentence
 * "...submissions, and evaluations for your department." and the Workflow card titled "Final Evaluation & Marksheet".
 * Screenshots: test-results/screenshots/18-*.png
 */
test.describe.serial('Addition D: no Evaluation page (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_A, 2026, 7);

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const coordinator = h.professors.internshipA;
    const form1 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM1');
    const form2 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM2');
    await submitInternshipViaApi(student, { windowId: form1, year: 2026, title: 'No Evaluation Work' });
    await submitInternshipViaApi(student, { windowId: form2, year: 2026, form2: true, title: 'No Evaluation Work' });
    await seedAllocatedProjectTeam(pool, h.professors.projectB, 2026,
      [S.buildStudent(S.SCHOOL_B, 2025, 9), S.buildStudent(S.SCHOOL_B, 2025, 10)], 'No Evaluation Project');
  });
  test.afterAll(async () => { await pool.end(); });

  for (const kind of ['Internship', 'Project'] as const) {
    test(`${kind}: no Evaluation entry or page, and the downloads still work`, async ({ page, context }) => {
      const coordinator = kind === 'Internship' ? h.professors.internshipA : h.professors.projectB;
      await signIn(context, professorToken(coordinator));
      const evaluationRequests: string[] = [];
      page.on('request', request => { if (/^\/api\/.*evaluation/i.test(new URL(request.url()).pathname)) evaluationRequests.push(request.url()); });

      await page.goto(kind === 'Internship' ? '/internship-coordinator/dashboard' : '/project-coordinator/dashboard');
      const nav = page.locator('nav');
      const expected = kind === 'Internship'
        ? ['Home', 'Workflow', 'Submissions', 'Notifications', 'My Profile']
        : ['Home', 'Workflow', 'Teams', 'Submissions', 'Notifications', 'My Profile'];
      await expect(nav.getByRole('button')).toHaveText(expected);
      await expect(nav.getByText(/evaluation/i)).toHaveCount(0);
      await shot(page, `18-${kind.toLowerCase()}-navigation`);

      // Visit every view: none is an Evaluation page and none requests an evaluation route.
      for (const name of expected) {
        await nav.getByRole('button', { name: new RegExp(`^${name}`) }).click();
        await expect(page.getByRole('heading', { name: /^Evaluation/ })).toHaveCount(0);
        await expect(page.getByRole('heading').first()).toBeVisible();
      }
      await page.goto(`${kind === 'Internship' ? '/internship-coordinator' : '/project-coordinator'}/evaluation`);
      await expect(page).toHaveURL(/\/$/); // unknown routes fall back to the home page
      expect(evaluationRequests).toEqual([]);

      // Downloads still work from Workflow Management.
      await openCoordinatorWorkflow(page, kind);
      await expect(page.getByText('Evaluation Workflow')).toHaveCount(0);
      const prefix = kind.toLowerCase();
      for (const action of ['Attendance', 'Marksheet']) {
        const file = await downloadCsvText(page, page.getByRole('button', { name: `Download ${action} CSV` }));
        expect(file.name).toBe(`${prefix}-${action.toLowerCase()}-2026.csv`);
        expect(file.text).toContain(kind === 'Internship' ? 'No Evaluation Work' : 'No Evaluation Project');
      }
      await shot(page, `18-${prefix}-downloads`);
    });
  }
});
