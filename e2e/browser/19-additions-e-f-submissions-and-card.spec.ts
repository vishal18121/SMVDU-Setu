import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, studentToken, S } from './support';
import {
  addFaculty, fillInternshipForm, internshipFormLocator, openStudentSubmissions, sharedInternshipWindow, submitInternshipViaApi,
} from './support/stabilization';

/**
 * BROWSER, tasks 5.13 (Additions E and F, Req 2.20 and 2.21).
 * E, Internship: School A 2026, student 26SA004 fills Form-I in the browser; the Internship Coordinator's Submissions
 *    page then lists that Form-I (title, "Form-II: Not submitted"), and shows Form-II as submitted with a certificate
 *    link after the student's Form-II.
 * E, Project: School B 2026, student 26BCS901 (session 2028; School B session 2026 already has an executed mentor allocation, which locks Project submissions) registers a team and submits Project Form-I in the browser (a
 *    synthetic student whose entry number has the BCS format the team route requires); the Project Coordinator's
 *    Submissions page lists the Project Form-I and no Form-II archive rows.
 * F: student 26SA005 (Form-I and Form-II) sees one larger My Opportunities card with a header, two detail sections
 *    side by side on a wide screen, stacked on a narrow one.
 * Screenshots: test-results/screenshots/19-*.png
 */
test.describe.serial('Additions E and F: coordinator Submissions and the My Opportunities card (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const internshipStudent = S.buildStudent(S.SCHOOL_A, 2026, 4);
  const cardStudent = S.buildStudent(S.SCHOOL_A, 2026, 5);
  const projectStudent = {
    entry_number: '26BCS901', name: 'Synthetic Student BCS 901', college_email: '26BCS901@smvdu.ac.in', school: S.SCHOOL_B, year: 2028,
  };

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    await sharedInternshipWindow(pool, h.professors.internshipA, 2026, 'FORM1');
    await sharedInternshipWindow(pool, h.professors.internshipA, 2026, 'FORM2');
    await pool.query(
      `INSERT INTO public.student_login (name, password, college_email, entry_number, school, year)
       VALUES ($1, 'synthetic-not-a-real-password-hash', $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
      [projectStudent.name, projectStudent.college_email, projectStudent.entry_number, projectStudent.school, projectStudent.year]);
    const windowId = await S.seedWindow(pool, {
      professorId: h.professors.projectB.professor_id, year: 2028, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2099-12-31',
    });
    await S.seedPublication(pool, windowId, 'PROJECT');
    await addFaculty(pool, S.SCHOOL_B, 'F19', 10); // Form-I needs 10 distinct faculty in the student's school
  });
  test.afterAll(async () => { await pool.end(); });

  test('Internship: the coordinator sees the Form-I details right after the student fills Form-I', async ({ page, context, browser }) => {
    await signIn(context, studentToken(internshipStudent));
    await openStudentSubmissions(page);
    const form = internshipFormLocator(page, false);
    await fillInternshipForm(form, 2026, { area: 'Coordinator View Area', title: 'Coordinator View Work' });
    await form.getByRole('button', { name: 'Submit Internship Info' }).click();
    await expect(page.getByText('Your internship Form-I has been recorded.')).toBeVisible();

    const coordinatorContext = await browser.newContext();
    await signIn(coordinatorContext, professorToken(h.professors.internshipA));
    const coordinator = await coordinatorContext.newPage();
    await coordinator.goto('/internship-coordinator/dashboard');
    await coordinator.locator('nav').getByRole('button', { name: 'Submissions' }).click();
    await expect(coordinator.getByLabel('Session year')).toHaveValue('2026');
    const row = coordinator.locator('tr').filter({ hasText: internshipStudent.entry_number });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Coordinator View Work');
    await expect(row).toContainText('Internship Form-I');
    await expect(row).toContainText('Form-II: Not submitted');
    await expect(row.locator('td').first()).toContainText(internshipStudent.entry_number);
    await shot(coordinator, '19-internship-submissions-form1');

    // After the student's Form-II the same row shows Form-II as submitted with a certificate link.
    const form2Window = await sharedInternshipWindow(pool, h.professors.internshipA, 2026, 'FORM2');
    await submitInternshipViaApi(internshipStudent, { windowId: form2Window, year: 2026, form2: true, title: 'Coordinator View Work' });
    await coordinator.reload();
    await coordinator.locator('nav').getByRole('button', { name: 'Submissions' }).click();
    const updated = coordinator.locator('tr').filter({ hasText: internshipStudent.entry_number });
    await expect(updated).toHaveCount(1);
    await expect(updated).toContainText('Form-II: Submitted');
    await expect(updated.getByRole('link', { name: 'Certificate' })).toBeVisible();
    await shot(coordinator, '19-internship-submissions-form2');
    await coordinatorContext.close();
  });

  test('Project: the coordinator sees the Project Form-I right after the student submits it, with no Form-II archive rows', async ({ page, context, browser }) => {
    await signIn(context, studentToken(projectStudent));
    await openStudentSubmissions(page);
    // Single-step Form-I (form1 redesign): all fields plus 10 ranked faculty in one submit.
    await page.locator('#form1-entry-number').fill(projectStudent.entry_number);
    await page.locator('#form1-name').fill(projectStudent.name);
    await page.locator('#form1-project-title').fill('Browser Project Form-I');
    await page.locator('#form1-description').fill('Project description typed in the browser.');
    await page.locator('#form1-project-area').fill('Browser Area');
    await page.locator('#form1-team-name').fill('Browser Team');
    await page.locator('#form1-domain').fill('Alpha');
    for (let i = 0; i < 10; i++) {
      const select = page.locator(`select#form1-pref-${i}`);
      await expect(select.locator('option')).not.toHaveCount(1); // faculty list loaded
      await select.selectOption({ index: 1 }); // already-chosen faculty are removed from sibling selects
    }
    await page.getByRole('button', { name: 'Submit Form-I' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Form-I submitted successfully.' })).toBeVisible();

    // Add a second member to the Form-I row so the list shows every member's entry number.
    await pool.query(
      `INSERT INTO public.project_mentor_team_members (team_id, academic_session, entry_number, student_name, member_order)
       SELECT m.team_id, m.academic_session, '26bcs902', 'Second Member', 99
         FROM public.project_mentor_team_members m
         JOIN public.project_submission_form1 f ON f.team_id = m.team_id
        WHERE upper(btrim(f.entry_number)) = $1 AND f.session_year::text = '2028'
        LIMIT 1`, [projectStudent.entry_number]);

    const coordinatorContext = await browser.newContext();
    await signIn(coordinatorContext, professorToken(h.professors.projectB));
    const coordinator = await coordinatorContext.newPage();
    await coordinator.goto('/project-coordinator/dashboard');
    await coordinator.locator('nav').getByRole('button', { name: 'Submissions' }).click();
    await coordinator.getByLabel('Session year').selectOption('2028');
    const row = coordinator.locator('tr').filter({ hasText: 'Browser Project Form-I' });
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Project Form-I');
    await expect(row).toContainText('Submitted');
    await expect(row.locator('td').first()).toContainText('26BCS901');
    await expect(row.locator('td').first()).toContainText('26BCS902 (Second Member)');
    await expect(coordinator.locator('tbody').getByText(/Form-II/)).toHaveCount(0);
    await shot(coordinator, '19-project-submissions-form1');
    await coordinatorContext.close();
  });

  test('My Opportunities shows one larger card per internship, two sections side by side and stacked on a narrow screen', async ({ page, context }) => {
    const form1 = await sharedInternshipWindow(pool, h.professors.internshipA, 2026, 'FORM1');
    const form2 = await sharedInternshipWindow(pool, h.professors.internshipA, 2026, 'FORM2');
    await submitInternshipViaApi(cardStudent, { windowId: form1, year: 2026, title: 'Large Card Work', area: 'Large Card Area' });
    await submitInternshipViaApi(cardStudent, { windowId: form2, year: 2026, form2: true, title: 'Large Card Work', area: 'Large Card Area' });

    await signIn(context, studentToken(cardStudent));
    await page.goto('/student/dashboard');
    await page.getByRole('button', { name: 'My Opportunities', exact: true }).click();
    const cards = page.getByTestId('opportunity-card');
    await expect(cards).toHaveCount(1);
    const header = cards.first().getByTestId('opportunity-header');
    await expect(header).toContainText('Large Card Work');
    await expect(header).toContainText('Large Card Area · Session 2026');
    await expect(header).toContainText('Form-I submitted');
    await expect(header).toContainText('Form-II submitted');

    const box = (await cards.first().boundingBox())!;
    const one = (await cards.first().getByTestId('opportunity-form1').boundingBox())!;
    const two = (await cards.first().getByTestId('opportunity-form2').boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(900);
    expect(two.x).toBeGreaterThan(one.x + one.width - 2); // side by side
    expect(Math.abs(two.y - one.y)).toBeLessThan(4);
    await shot(page, '19-opportunity-card-wide');

    await page.setViewportSize({ width: 760, height: 1000 });
    const narrowOne = (await cards.first().getByTestId('opportunity-form1').boundingBox())!;
    const narrowTwo = (await cards.first().getByTestId('opportunity-form2').boundingBox())!;
    expect(narrowTwo.y).toBeGreaterThan(narrowOne.y + narrowOne.height - 2); // stacked
    await shot(page, '19-opportunity-card-narrow');
  });
});
