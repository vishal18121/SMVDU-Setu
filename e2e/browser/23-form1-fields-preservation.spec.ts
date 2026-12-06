import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, signIn, studentToken, S } from './support';

/**
 * Preservation (spec form1-redesign-and-pending-schema-fixes, task 2, issue 4).
 * Fields that already have a valid `id` or `name` and an associated label must keep the same
 * attributes and must keep submitting under the same names after the accessibility fix.
 *
 * EXPECTED TO PASS on unfixed code. Runs only against smvdu_setu_e2e_test (see global-setup.ts).
 *
 * Observed on unfixed code:
 *  - /login: `#login-identifier` and `#login-password`, each with a matching `<label for>`.
 *  - Form-I project step: `name="projectTitle"` and `name="description"` already exist and are
 *    submitted by name through FormData.
 *
 * **Validates: Requirements 3.4, 3.5**
 */
interface FieldInfo { tag: string; id: string; name: string; type: string; labelText: string | null }

async function scan(page: Page, rootSelector: string): Promise<FieldInfo[]> {
  return page.locator(rootSelector).first().evaluate(root => {
    const out: Array<{ tag: string; id: string; name: string; type: string; labelText: string | null }> = [];
    root.querySelectorAll('input, select, textarea').forEach(el => {
      const field = el as HTMLInputElement;
      if (['hidden', 'submit', 'button', 'reset'].includes(field.type)) return;
      const label = field.labels?.[0];
      out.push({
        tag: el.tagName.toLowerCase(), id: field.id, name: field.getAttribute('name') ?? '', type: field.type,
        labelText: label ? (label.textContent ?? '').trim() : null,
      });
    });
    return out;
  });
}

test.describe('Existing field attributes are preserved (BROWSER)', () => {
  let pool: any;
  const student = S.buildStudent(S.SCHOOL_A, 2026, 8);

  test.beforeAll(async () => {
    pool = openPool();
    const coordinator = handles().professors.projectA;
    const { rows } = await pool.query(
      `SELECT 1 FROM public.submission WHERE year = 2026 AND type = 'Project' AND form_type = 'FORM1'`);
    if (!rows.length) {
      const windowId = await S.seedWindow(pool, {
        professorId: coordinator.professor_id, year: 2026, type: 'Project', formType: 'FORM1',
      });
      await S.seedPublication(pool, windowId, 'PROJECT');
    }
  });
  test.afterAll(async () => { await pool.end(); });

  test('login page: identifier and password keep their ids and their associated labels', async ({ page }) => {
    await page.goto('/login');
    await expect(page.locator('#login-identifier')).toBeVisible();
    const fields = await scan(page, 'form');
    const identifier = fields.find(f => f.id === 'login-identifier');
    const password = fields.find(f => f.id === 'login-password');
    expect(identifier, JSON.stringify(fields)).toBeTruthy();
    expect(password, JSON.stringify(fields)).toBeTruthy();
    expect(identifier!.tag).toBe('input');
    expect(password!.type).toBe('password');
    expect(identifier!.labelText).toBeTruthy();
    expect(password!.labelText?.toLowerCase()).toBe('password');
    // The two labelled controls stay associated by `for`/`id` (the "Remember me" label is not
    // associated today and is not part of this baseline).
    for (const id of ['login-identifier', 'login-password']) {
      await expect(page.locator(`label[for="${id}"]`)).toHaveCount(1);
    }
  });

  test('Form-I project step: existing named fields keep their names and submit under them', async ({ page, context }) => {
    await signIn(context, studentToken(student));
    await page.goto('/student/dashboard');
    await page.getByRole('button', { name: 'Submissions', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Project Mentor Allocation — Form-I' })).toBeVisible();

    // Scope to the Form-I fields: the Submissions tab also renders Form-II and Internship forms
    // that reuse the same names.
    const title = page.locator('#form1-project-title[name="projectTitle"]');
    const description = page.locator('#form1-description[name="description"]');
    await expect(title).toHaveCount(1);
    await expect(description).toHaveCount(1);
    await title.fill('Preserved title');
    await description.fill('Preserved description');
    const submitted = await page.locator('form').filter({ has: title }).evaluate(form => {
      const data = new FormData(form as HTMLFormElement);
      return { projectTitle: data.get('projectTitle'), description: data.get('description') };
    });
    expect(submitted).toEqual({ projectTitle: 'Preserved title', description: 'Preserved description' });
    // maxLength and required stay as they are.
    await expect(title).toHaveAttribute('maxlength', '255');
    await expect(title).toHaveAttribute('required', '');
    await expect(description).toHaveAttribute('required', '');
  });
});
