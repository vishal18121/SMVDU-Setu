import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import {
  downloadCsvText, openCoordinatorWorkflow, seedAllocatedProjectTeam, sharedInternshipWindow, submitInternshipViaApi,
} from './support/stabilization';

/**
 * BROWSER, task 5.6 (Issue 8, Req 2.12): Attendance and Marksheet downloads are enabled on the Home
 * checklist and in Workflow Management of both coordinator dashboards and return real CSV files.
 * Addition D removed the Evaluation page, so there is no "Evaluation Workflow" step to mark unavailable:
 * the spec asserts that no step is labelled Unavailable and that no Evaluation entry exists.
 * Data: Internship School A 2026 (student 26SA006, Form-I and Form-II); Project School B 2026 (one allocated team
 * made from School B 2025 students 25SB006-25SB007).
 * Screenshots: test-results/screenshots/12-*.png
 */
test.describe.serial('Issue 8: Attendance and Marksheet downloads (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_A, 2026, 6);

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const coordinator = h.professors.internshipA;
    const form1 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM1');
    const form2 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM2');
    await submitInternshipViaApi(student, { windowId: form1, year: 2026, title: 'Download Work' });
    await submitInternshipViaApi(student, { windowId: form2, year: 2026, form2: true, title: 'Download Work' });
    await seedAllocatedProjectTeam(pool, h.professors.projectB, 2026,
      [S.buildStudent(S.SCHOOL_B, 2025, 6), S.buildStudent(S.SCHOOL_B, 2025, 7)], 'Download Project');
  });
  test.afterAll(async () => { await pool.end(); });

  async function homeChecklist(page: Page, enabled: number) {
    await expect(page.getByText('Your Workflow Responsibilities')).toBeVisible();
    await expect(page.getByText('Attendance Download', { exact: true })).toBeVisible();
    await expect(page.getByText('Marksheet Download', { exact: true })).toBeVisible();
    await expect(page.getByText('Enabled', { exact: true })).toHaveCount(enabled);
    await expect(page.getByText('Unavailable', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Evaluation Workflow')).toHaveCount(0);
  }

  test('Internship: downloads are enabled on Home and Workflow and return the CSV', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.internshipA));
    await page.goto('/internship-coordinator/dashboard');
    await homeChecklist(page, 4);
    await shot(page, '12-internship-home-checklist');

    await openCoordinatorWorkflow(page, 'Internship');
    const attendance = page.getByRole('button', { name: 'Download Attendance CSV' });
    const marksheet = page.getByRole('button', { name: 'Download Marksheet CSV' });
    await expect(attendance).toBeEnabled();
    await expect(marksheet).toBeEnabled();
    for (const [button, prefix] of [[attendance, 'internship-attendance'], [marksheet, 'internship-marksheet']] as const) {
      const file = await downloadCsvText(page, button);
      expect(file.name).toBe(`${prefix}-2026.csv`);
      expect(file.text).toContain(student.entry_number);
      expect(file.text).toContain('Download Work');
    }
    await expect(page.getByRole('status').filter({ hasText: 'Marksheet CSV downloaded.' })).toBeVisible();
    await shot(page, '12-internship-workflow-downloads');
  });

  test('Project: downloads are enabled on Home and Workflow and return the CSV', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    await page.goto('/project-coordinator/dashboard');
    await homeChecklist(page, 6);

    await openCoordinatorWorkflow(page, 'Project');
    const attendance = page.getByRole('button', { name: 'Download Attendance CSV' });
    const marksheet = page.getByRole('button', { name: 'Download Marksheet CSV' });
    await expect(attendance).toBeEnabled();
    await expect(marksheet).toBeEnabled();
    for (const [button, prefix] of [[attendance, 'project-attendance'], [marksheet, 'project-marksheet']] as const) {
      const file = await downloadCsvText(page, button);
      expect(file.name).toBe(`${prefix}-2026.csv`);
      expect(file.text).toContain('Download Project');
    }
    await shot(page, '12-project-workflow-downloads');
  });
});
