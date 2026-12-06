import { expect, test } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, studentToken, S } from './support';
import {
  fillInternshipForm, internshipFormLocator, openStudentSubmissions, sharedInternshipWindow, studentSignOut,
} from './support/stabilization';

/**
 * BROWSER, task 5.1 (Issue 1, Req 2.1): School A, session 2026, student 26SA001.
 * Submit Form-I with a repeated click, sign out, sign in with a new token, refresh and navigate
 * directly: the stored submission is shown locked each time and never the empty form. Then the
 * same for Form-II (certificate), including a repeated click that must store one record.
 * Screenshots: test-results/screenshots/07-*.png
 */
test.describe.serial('Issue 1: Form-I and Form-II persistence (BROWSER)', () => {
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_A, 2026, 1);
  const count = async (table: string) => (await pool.query(
    `SELECT count(*)::int AS n FROM public.${table} WHERE entry_number = $1 AND session_year = 2026`, [student.entry_number])).rows[0].n;

  test.beforeAll(async () => {
    pool = openPool();
    const coordinator = handles().professors.internshipA;
    await sharedInternshipWindow(pool, coordinator, 2026, 'FORM1');
  });
  test.afterAll(async () => { await pool.end(); });

  test('Form-I: a repeated click sends one request, and the locked record survives sign-out, sign-in, refresh and direct navigation', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    const posts: string[] = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/internship-submission-form')) posts.push(request.url()); });

    await openStudentSubmissions(page);
    const form = internshipFormLocator(page, false);
    await expect(form).toBeVisible();
    await fillInternshipForm(form, 2026, { area: 'Browser Area One', title: 'Browser Work One' });
    await shot(page, '07-form1-filled');
    await form.getByRole('button', { name: 'Submit Internship Info' }).dblclick();

    const locked = page.getByTestId('internship-submission-locked');
    await expect(page.getByText('Your internship Form-I has been recorded.')).toBeVisible();
    await page.getByRole('button', { name: 'View submitted details' }).click();
    await expect(locked).toContainText('Browser Work One');
    expect(posts).toHaveLength(1);
    expect(await count('internship_submission_form1')).toBe(1);
    await shot(page, '07-form1-locked-after-submit');

    // Sign out, then sign in again (a new token, as the login route would issue).
    await studentSignOut(page);
    await signIn(context, studentToken(student));
    await openStudentSubmissions(page);
    await expect(locked).toContainText('Browser Work One');
    await expect(locked).toContainText('This submission is locked.');
    await expect(internshipFormLocator(page, false)).toHaveCount(0);
    await shot(page, '07-form1-locked-after-relogin');

    // Refresh.
    await page.reload();
    await page.getByRole('button', { name: 'Submissions', exact: true }).click();
    await expect(locked).toContainText('Browser Work One');
    await expect(internshipFormLocator(page, false)).toHaveCount(0);

    // Direct navigation: leave the app and come back to the Submissions page.
    await page.goto('/student/notifications');
    await openStudentSubmissions(page);
    await expect(locked).toContainText('Browser Work One');
    await expect(internshipFormLocator(page, false)).toHaveCount(0);
    expect(await count('internship_submission_form1')).toBe(1);
  });

  test('Form-II: a repeated click stores one record and the locked view shows the certificate link after sign-in and refresh', async ({ page, context }) => {
    const coordinator = handles().professors.internshipA;
    await sharedInternshipWindow(pool, coordinator, 2026, 'FORM2');
    await signIn(context, studentToken(student));
    const posts: string[] = [];
    page.on('request', request => { if (request.method() === 'POST' && request.url().endsWith('/api/internship-submission-form')) posts.push(request.url()); });

    await openStudentSubmissions(page);
    const form2 = internshipFormLocator(page, true);
    await expect(form2).toBeVisible();
    await fillInternshipForm(form2, 2026, { area: 'Browser Area Two', title: 'Browser Work Two', certificate: true });
    await form2.getByRole('button', { name: 'Submit Internship Info' }).dblclick();
    await expect(page.getByText('Your internship Form-II has been recorded.')).toBeVisible();
    expect(posts).toHaveLength(1);
    expect(await count('internship_submission_form2')).toBe(1);

    await studentSignOut(page);
    await signIn(context, studentToken(student));
    await openStudentSubmissions(page);
    const lockedCards = page.getByTestId('internship-submission-locked');
    await expect(lockedCards).toHaveCount(2); // Form-I and Form-II
    await expect(lockedCards.filter({ hasText: 'Form-II' })).toContainText('Browser Work Two');
    await expect(lockedCards.filter({ hasText: 'Form-II' }).getByRole('link', { name: 'View certificate' })).toBeVisible();
    await expect(internshipFormLocator(page, true)).toHaveCount(0);

    await page.reload();
    await page.getByRole('button', { name: 'Submissions', exact: true }).click();
    await expect(lockedCards).toHaveCount(2);
    expect(await count('internship_submission_form2')).toBe(1);
    await shot(page, '07-form2-locked-after-refresh');
  });
});
