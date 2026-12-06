import { expect, test } from '@playwright/test';
import { handles, professorToken, shot, signIn, studentToken, S } from './support';

/** Users without the coordinator role or permission cannot see the management actions. */
test.describe('Unauthorized access', () => {
  let h: ReturnType<typeof handles>;
  test.beforeAll(() => { h = handles(); });

  test('anonymous visitors are sent to the login page', async ({ page }) => {
    await page.goto('/internship-coordinator/dashboard');
    await expect(page).toHaveURL(/\/login/);
    await expect(page.getByText('Create / Manage')).toHaveCount(0);
  });

  test('a student is redirected away from the coordinator dashboard', async ({ page, context }) => {
    await signIn(context, studentToken(S.buildStudent(S.SCHOOL_A, 2026, 1)));
    await page.goto('/project-coordinator/dashboard');
    await expect(page).toHaveURL(/\/student\/dashboard/);
    await expect(page.getByText('Create / Manage')).toHaveCount(0);
    await shot(page, '05-unauthorized-student');
  });

  test('plain faculty and HOD get Access Denied on both coordinator dashboards', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.mentorA));
    for (const route of ['/internship-coordinator/dashboard', '/project-coordinator/dashboard']) {
      await page.goto(route);
      await expect(page.getByText('Access Denied')).toBeVisible();
      await expect(page.getByText('Create / Manage')).toHaveCount(0);
    }
    await shot(page, '05-unauthorized-faculty');

    await context.clearCookies();
    await signIn(context, professorToken(h.professors.internshipA, { roles: ['HOD'] }));
    for (const route of ['/internship-coordinator/dashboard', '/project-coordinator/dashboard']) {
      await page.goto(route);
      await expect(page.getByText('Access Denied')).toBeVisible();
    }
    await shot(page, '05-unauthorized-hod');
  });

  test('a Project Coordinator without permissions sees no management actions', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectA, { permissions: [] }));
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await expect(page.getByText('Permission required').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create / Manage Project Panels' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mentor Allocation', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Best Project', exact: true })).toHaveCount(0);
    await shot(page, '05-unauthorized-no-permission');
  });
});
