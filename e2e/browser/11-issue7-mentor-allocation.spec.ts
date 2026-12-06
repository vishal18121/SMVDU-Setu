import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import { addFaculty } from './support/stabilization';

/**
 * BROWSER, task 5.5 (Issue 7, Req 2.10 and 2.11): School B, session 2031, Project Coordinator B.
 * Mentors: Synthetic MM 1 (domain Alpha) and Synthetic MM 2 (domain Beta).
 * Teams: two Alpha teams that rank Mentor B first, one Alpha team that ranks Extra B1 first.
 * Checks the workflow explanation, ranked preferences, the faculty table, capacity edit (0 to 4, saved,
 * persisted) and the waitlist reasons in a read-only preview. Nothing is executed.
 * Screenshots: test-results/screenshots/11-*.png
 */
test.describe.serial('Issue 7: Project Mentor Allocation (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectB } = h.professors;
    // Fresh mentors: load is counted per school across sessions, so earlier specs' mentors may already be full.
    const [mentorB, extra] = await addFaculty(pool, S.SCHOOL_B, 'MM', 2);
    for (const [person, domain] of [[mentorB, 'Alpha'], [extra, 'Beta']] as const) {
      await pool.query(
        `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
         VALUES ($1, $2, $3, $4) ON CONFLICT (professor_id) DO NOTHING`,
        [person.professor_id, person.name_of_professor, S.SCHOOL_B, domain]);
    }
    const students = Array.from({ length: 3 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2026, i + 5));
    const windowId = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2031, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    const prefs = [mentorB.professor_id, mentorB.professor_id, extra.professor_id];
    for (const [index, student] of students.entries()) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2031, members: [student] });
      await S.seedProjectForm1(pool, { team, windowId, title: `Mentor project ${index + 1}`, domain: 'Alpha' });
      await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
        [team.id, JSON.stringify([{ professorId: prefs[index], rank: 1 }])]);
    }
  });
  test.afterAll(async () => { await pool.end(); });

  const capacityRow = (dialog: any, name: string) =>
    dialog.locator(`xpath=//strong[normalize-space()="${name}"]/ancestor::div[.//input][1]`);

  test('explanation, ranked preferences, faculty table, capacity edit and reasons', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Mentor Allocation', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Project Mentor Allocation' });
    await dialog.getByLabel('Academic session').fill('2031');

    // Workflow explanation.
    const how = dialog.getByRole('region', { name: 'How allocation works' });
    for (const step of ['Refresh', 'Preview', 'Execute', 'Review', 'Publish']) await expect(how.getByText(step, { exact: true }).first()).toBeVisible();
    await expect(how).toContainText('Nothing is saved');
    await expect(how).toContainText('at most 4 teams');

    // Teams with ranked preferences.
    await expect(dialog.getByText('Mentor project 3')).toBeVisible();
    await expect(dialog.getByText('Preferences: #1 Synthetic MM 1')).toHaveCount(2);
    await expect(dialog.getByText('Preferences: #1 Synthetic MM 2')).toHaveCount(1);

    // Faculty table: domains, load and capacity.
    const mentorRow = capacityRow(dialog, 'Synthetic MM 1');
    await expect(mentorRow).toContainText('load 0/4');
    await expect(mentorRow).toContainText('Alpha');
    await expect(capacityRow(dialog, 'Synthetic MM 2')).toContainText('Beta');
    await shot(page, '11-mentor-overview');

    // Capacity input is limited to 0..4 and unsaved edits block the preview with a reason.
    const capacity = mentorRow.getByRole('spinbutton');
    await expect(capacity).toHaveAttribute('max', '4');
    await capacity.fill('9');
    await expect(capacity).toHaveValue('4');
    await capacity.fill('1');
    await expect(dialog.getByText('1 unsaved faculty setting.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Preview FIFO allocation' })).toBeDisabled();
    await expect(dialog.getByTestId('mentor-disabled-reasons')).toContainText('Save the faculty changes first.');
    await dialog.getByRole('button', { name: 'Save changes' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Saved settings for 1 faculty member.' })).toBeVisible();
    await expect(mentorRow).toContainText('load 0/1');
    // Persisted after a refresh.
    await page.reload();
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Mentor Allocation', exact: true }).click();
    const reopened = page.getByRole('dialog', { name: 'Project Mentor Allocation' });
    await reopened.getByLabel('Academic session').fill('2031');
    await expect(capacityRow(reopened, 'Synthetic MM 1')).toContainText('load 0/1');

    // Read-only preview with reasons.
    await reopened.getByRole('button', { name: 'Preview FIFO allocation' }).click();
    await expect(reopened.getByRole('heading', { name: /read-only preview/ })).toBeVisible();
    // Domain no longer filters ranked faculty (form1 redesign): the Beta-ranked team is allocated.
    await expect(reopened.getByText('ALLOCATED', { exact: true })).toHaveCount(2);
    await expect(reopened.getByText('WAITLISTED', { exact: true })).toHaveCount(1);
    const reasons = reopened.getByTestId('waitlist-reason');
    await expect(reasons).toHaveCount(1);
    await expect(reasons.filter({ hasText: 'at capacity' })).toHaveCount(1);
    const runs = (await pool.query(
      `SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1 AND academic_session = 2031`, [S.SCHOOL_B])).rows[0].n;
    expect(runs).toBe(0);
    await shot(page, '11-mentor-preview-reasons');
  });
});
