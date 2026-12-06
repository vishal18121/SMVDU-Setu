import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, shot, signIn, studentToken, S } from './support';

/**
 * Bug condition exploration (spec form1-redesign-and-pending-schema-fixes, task 1, issue 4).
 * Property 1: every input, select and textarea on Project Form-I has an `id` or `name`, and every
 * label is nested around, or has a `for` that matches, a field.
 *
 * Targets the single-step Form-I (src/pages/StudentDashboard.tsx), including the 10 faculty selects and member fields.
 * Runs only against smvdu_setu_e2e_test (see global-setup.ts).
 *
 * **Validates: Requirements 1.5, 1.6, 2.5, 2.6**
 */
interface Violation { kind: string; tag: string; text: string }

async function scanForm1(page: Page): Promise<Violation[]> {
  const heading = page.getByRole('heading', { name: 'Project Mentor Allocation — Form-I' });
  await expect(heading).toBeVisible();
  return heading.evaluate((node) => {
    const root = node.parentElement as HTMLElement;
    const out: Array<{ kind: string; tag: string; text: string }> = [];
    root.querySelectorAll('input, select, textarea').forEach((el) => {
      const field = el as HTMLInputElement;
      if (['hidden', 'submit', 'button', 'reset'].includes(field.type)) return;
      if (!field.id && !field.getAttribute('name')) {
        out.push({ kind: 'field without id or name', tag: el.tagName.toLowerCase(),
          text: (el.getAttribute('placeholder') ?? el.previousElementSibling?.textContent ?? '').slice(0, 60) });
      }
    });
    root.querySelectorAll('label').forEach((el) => {
      const label = el as HTMLLabelElement;
      if (!label.control) out.push({ kind: 'label without associated field', tag: 'label', text: (label.textContent ?? '').slice(0, 60) });
    });
    return out;
  });
}

test.describe('Form-I fields scan (BROWSER, exploration)', () => {
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_A, 2026, 9);
  
  test.beforeAll(async () => {
    pool = openPool();
    const coordinator = handles().professors.projectA;
    // beforeAll re-runs when a failed test restarts the worker; keep exactly one window.
    const { rows } = await pool.query(
      `SELECT 1 FROM public.submission WHERE year = 2026 AND type = 'Project' AND form_type = 'FORM1'`);
    if (rows.length) return;
    const windowId = await S.seedWindow(pool, {
      professorId: coordinator.professor_id, year: 2026, type: 'Project', formType: 'FORM1',
    });
    await S.seedPublication(pool, windowId, 'PROJECT');
  });
  test.afterAll(async () => { await pool.end(); });

  async function openForm1(page: Page) {
    await page.goto('/student/dashboard');
    await page.getByRole('button', { name: 'Submissions', exact: true }).click();
    // The single-step Form-I renders its fields once loading finishes.
    await page.locator('select#form1-pref-9').waitFor();
  }

  test('no field lacks id/name and no label is unassociated (single-step Form-I)', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    await openForm1(page);

    // Every expected control is present: 10 faculty selects and the member fields.
    const form = page.locator('form').filter({ has: page.locator('select#form1-pref-0') });
    await expect(form.locator('select')).toHaveCount(10);
    for (let i = 0; i < 10; i++) {
      await expect(page.locator('select#form1-pref-' + i)).toHaveAttribute('name', 'facultyPreference' + (i + 1));
    }
    for (const id of ['form1-member-1-name', 'form1-member-1-entry', 'form1-member-2-name', 'form1-member-2-entry']) {
      await expect(page.locator('#' + id)).toHaveCount(1);
    }

    const violations = await scanForm1(page);
    await shot(page, '22-form1-single-step');
    expect(violations, 'violations:\n' + JSON.stringify(violations, null, 2)).toEqual([]);
  });
});