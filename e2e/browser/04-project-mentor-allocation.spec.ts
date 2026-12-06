import { expect, test } from '@playwright/test';
import { api, handles, openPool, professorToken, shot, signIn, S } from './support';

/**
 * Project Mentor Allocation: School B, session 2025, Project Coordinator B.
 * Five single-member teams all prefer the one mentor (cap of four teams): preview
 * shows 4 allocated and 1 waitlisted, execute saves it, a second execution is blocked.
 */
test.describe.serial('Project Mentor Allocation', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectB, mentorB } = h.professors;
    const students = Array.from({ length: 5 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2025, i + 1));
    const windowId = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2025, type: 'Project', formType: 'FORM1',
    });
    for (const student of students) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2025, members: [student] });
      await S.seedProjectForm1(pool, { team, windowId, domain: 'Alpha' });
      await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
        [team.id, JSON.stringify([{ professorId: mentorB.professor_id, rank: 1 }])]);
    }
  });
  test.afterAll(async () => { await pool.end(); });

  const runs = async () => (await pool.query(
    `SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = $1 AND academic_session = 2025`,
    [S.SCHOOL_B])).rows[0].n;

  test('preview, execute, waitlist display and a blocked second execution', async ({ page, context }) => {
    const token = professorToken(h.professors.projectB);
    await signIn(context, token);
    page.on('dialog', d => void d.accept());
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Mentor Allocation', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Project Mentor Allocation' });
    await dialog.getByLabel('Academic session').fill('2025');
    await expect(dialog.getByText('No allocation run yet')).toBeVisible();
    await expect(dialog.getByText(/Synthetic Mentor B/).first()).toBeVisible();
    await expect(dialog.getByText('load 0/4')).toBeVisible();

    // Preview is read-only: 4 allocated, 1 waitlisted, nothing written.
    await dialog.getByRole('button', { name: 'Preview FIFO allocation' }).click();
    await expect(dialog.getByRole('heading', { name: /read-only preview/ })).toBeVisible();
    await expect(dialog.getByText('ALLOCATED', { exact: true })).toHaveCount(4);
    await expect(dialog.getByText('WAITLISTED', { exact: true })).toHaveCount(1);
    expect(await runs()).toBe(0);
    await shot(page, '04-mentor-preview');

    // Execute saves the result.
    await dialog.getByRole('button', { name: 'Execute allocation' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Allocation saved: 4 assigned, 1 waitlisted.' })).toBeVisible();
    await expect(dialog.getByText('ALLOCATED', { exact: true })).toHaveCount(4);
    await expect(dialog.getByText('WAITLISTED', { exact: true })).toHaveCount(1);
    await expect(dialog.getByText('load 4/4')).toBeVisible();
    await expect(dialog.getByText(/^Executed/)).toBeVisible();
    expect(await runs()).toBe(1);

    // Second execution: blocked in the UI, and refused by the server.
    await expect(dialog.getByRole('button', { name: 'Execute allocation' })).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Preview FIFO allocation' })).toBeDisabled();
    const again = await api(token, 'POST', '/project-mentor/2025/execute', {});
    expect(again.status, JSON.stringify(again.body)).toBe(409);
    expect(await runs()).toBe(1);
    await shot(page, '04-mentor-executed-waitlist');
  });
});
