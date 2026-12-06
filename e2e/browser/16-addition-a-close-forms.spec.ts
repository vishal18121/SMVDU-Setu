import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, studentToken, S } from './support';
import { openCoordinatorWorkflow, openStudentSubmissions, submitInternshipViaApi, windowRow } from './support/stabilization';

/**
 * BROWSER, task 5.10 (Addition A, Req 2.16): School B, session 2025, student 25SB008.
 * Four published, open windows: Internship Form-I and Form-II (Internship Coordinator B) and Project Form-I
 * and Form-II (Project Coordinator B). Each coordinator closes both forms through the confirm dialog and the
 * student's Submissions page then shows the forms as closed; a late submission is refused by the server.
 * (06-close-form-now.spec.ts covers cancel and the disabled state for Form-II.)
 * Screenshots: test-results/screenshots/16-*.png
 */
test.describe.serial('Addition A: close Form-I and Form-II early (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_B, 2025, 8);
  const ids: Record<string, number> = {};
  const labels = ['Internship Form-I', 'Internship Form-II', 'Project Form-I', 'Project Form-II'];

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    for (const [kind, coordinator, month] of [
      ['Internship', h.professors.internshipB, '06'], ['Project', h.professors.projectB, '07'],
    ] as const) {
      for (const formType of ['FORM1', 'FORM2'] as const) {
        const id = await S.seedWindow(pool, {
          professorId: coordinator.professor_id, year: 2025, type: kind, formType,
          startDate: '2000-01-01', endDate: `${formType === 'FORM1' ? 2093 : 2094}-${month}-15`,
        });
        await S.seedPublication(pool, id, kind === 'Internship' ? 'INTERNSHIP' : 'PROJECT');
        ids[`${kind}-${formType}`] = id;
      }
    }
  });
  test.afterAll(async () => { await pool.end(); });

  async function studentStrip(page: Page) {
    await openStudentSubmissions(page);
    await expect(page.getByText('Checking active submission windows…')).toBeHidden();
  }

  async function closeBoth(page: Page, kind: 'Internship' | 'Project') {
    const month = kind === 'Internship' ? '06' : '07';
    await openCoordinatorWorkflow(page, kind);
    for (const [label, year] of [['Form-I', 2093], ['Form-II', 2094]] as const) {
      const row = windowRow(page, label, `${year}-${month}`);
      await expect(row).toContainText('Open · ');
      const closedButtons = page.getByRole('region', { name: `${label} publication` }).getByRole('button', { name: `${label} Closed` });
      const closedBefore = await closedButtons.count();
      await row.getByRole('button', { name: `Close ${label} Now` }).click();
      const dialog = page.getByRole('dialog', { name: 'Confirm close form' });
      await expect(dialog).toContainText(`${kind} ${label} for session 2025`);
      await expect(dialog).toContainText('Existing submissions are kept.');
      await shot(page, `16-${kind.toLowerCase()}-${label.toLowerCase()}-confirm`);
      await dialog.getByRole('button', { name: `Close ${label} Now` }).click();
      await expect(page.getByRole('status').filter({ hasText: `${label} for 2025 is now closed.` })).toBeVisible();
      // The closed window loses its old end date, so it is found by the growing count of closed forms.
      await expect(closedButtons).toHaveCount(closedBefore + 1);
      await expect(closedButtons.first()).toBeDisabled();
      await expect(row).toHaveCount(0);
    }
  }

  test('the student sees all four forms open', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    await studentStrip(page);
    for (const label of labels) await expect(page.getByText(`${label} · Session 2025`).first()).toBeVisible();
    await shot(page, '16-student-before-close');
  });

  test('the Internship Coordinator closes Form-I and Form-II, and the student sees the Internship forms closed', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.internshipB));
    await closeBoth(page, 'Internship');
    const { rows } = await pool.query('SELECT form_type, end_date < CURRENT_DATE AS closed FROM public.submission WHERE submission_id = ANY($1::int[])',
      [[ids['Internship-FORM1'], ids['Internship-FORM2']]]);
    expect(rows.every((row: any) => row.closed === true)).toBe(true);

    const studentContext = await page.context().browser()!.newContext();
    await signIn(studentContext, studentToken(student));
    const studentPage = await studentContext.newPage();
    await studentStrip(studentPage);
    await expect(studentPage.getByText('Internship Form-I · Session 2025')).toHaveCount(0);
    await expect(studentPage.getByText('Internship Form-II · Session 2025')).toHaveCount(0);
    await expect(studentPage.getByText('Project Form-I · Session 2025').first()).toBeVisible();
    await expect(studentPage.getByText('Project Form-II · Session 2025').first()).toBeVisible();
    await shot(studentPage, '16-student-internship-closed');
    await studentContext.close();

    await expect(submitInternshipViaApi(student, { windowId: ids['Internship-FORM1'], year: 2025 })).rejects.toThrow(/403/);
  });

  test('the Project Coordinator closes Form-I and Form-II, and the student sees every form closed', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    await closeBoth(page, 'Project');

    const studentContext = await page.context().browser()!.newContext();
    await signIn(studentContext, studentToken(student));
    const studentPage = await studentContext.newPage();
    await studentStrip(studentPage);
    await expect(studentPage.getByText('No Active Submission Windows')).toBeVisible();
    await expect(studentPage.getByText(/Project Form-I · Session 2025/)).toHaveCount(0);
    await shot(studentPage, '16-student-all-closed');
    await studentContext.close();
  });
});
