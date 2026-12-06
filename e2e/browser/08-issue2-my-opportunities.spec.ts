import { expect, test, type Page } from '@playwright/test';
import { api, handles, openPool, shot, signIn, studentToken, S } from './support';
import { sharedInternshipWindow, submitInternshipViaApi } from './support/stabilization';

/**
 * BROWSER, task 5.2 (Issue 2, Req 2.3): School A, session 2026.
 * Student 26SA002 has Form-I and Form-II, student 26SA003 has Form-I only. My Opportunities shows
 * exactly one card per internship after the first load, a refresh and repeated loads.
 * Screenshots: test-results/screenshots/08-*.png
 */
test.describe.serial('Issue 2: one My Opportunities card per internship (BROWSER)', () => {
  let pool: any;
  const both = S.buildStudent(S.SCHOOL_A, 2026, 2);
  const only1 = S.buildStudent(S.SCHOOL_A, 2026, 3);

  test.beforeAll(async () => {
    pool = openPool();
    const coordinator = handles().professors.internshipA;
    const form1 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM1');
    const form2 = await sharedInternshipWindow(pool, coordinator, 2026, 'FORM2');
    await submitInternshipViaApi(both, { windowId: form1, year: 2026, title: 'Opportunity Both', area: 'Area Both' });
    await submitInternshipViaApi(both, { windowId: form2, year: 2026, form2: true, title: 'Opportunity Both', area: 'Area Both' });
    await submitInternshipViaApi(only1, { windowId: form1, year: 2026, title: 'Opportunity Form-I Only', area: 'Area One' });
  });
  test.afterAll(async () => { await pool.end(); });

  async function openMyOpportunities(page: Page) {
    await page.goto('/student/dashboard');
    await page.getByRole('button', { name: 'My Opportunities', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'My Opportunities' })).toBeVisible();
    await expect(page.getByText('Loading your internships…')).toBeHidden();
  }

  test('a student with Form-I and Form-II sees one card after the first load, a refresh and repeated loads', async ({ page, context }) => {
    await signIn(context, studentToken(both));
    await openMyOpportunities(page);
    const cards = page.getByTestId('opportunity-card');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Opportunity Both');
    await expect(cards.first().getByTestId('opportunity-form1')).toBeVisible();
    await expect(cards.first().getByTestId('opportunity-form2')).toContainText('View certificate');
    await expect(cards.first()).toContainText('Form-II submitted');
    await shot(page, '08-opportunities-one-card');

    await page.reload();
    await page.getByRole('button', { name: 'My Opportunities', exact: true }).click();
    await expect(cards).toHaveCount(1);

    // Repeated loads: leave the view and return several times.
    for (let round = 0; round < 3; round += 1) {
      await page.getByRole('button', { name: 'Submissions', exact: true }).click();
      await page.getByRole('button', { name: 'My Opportunities', exact: true }).click();
      await expect(page.getByText('Loading your internships…')).toBeHidden();
      await expect(cards).toHaveCount(1);
    }

    // The API behind the page returns one row for the student.
    const response = await api(studentToken(both), 'GET', '/student/internship-opportunities');
    expect(response.status).toBe(200);
    expect(response.body.data).toHaveLength(1);
  });

  test('a student with Form-I only sees one card with Form-II pending', async ({ page, context }) => {
    await signIn(context, studentToken(only1));
    await openMyOpportunities(page);
    const cards = page.getByTestId('opportunity-card');
    await expect(cards).toHaveCount(1);
    await expect(cards.first()).toContainText('Opportunity Form-I Only');
    await expect(cards.first()).toContainText('Form-II pending');
    await expect(cards.first().getByTestId('opportunity-form2')).toContainText('Form-II has not been submitted for this session.');
    await shot(page, '08-opportunities-form1-only');
  });
});
