/**
 * Helpers for the student-coordinator-workflow-stabilization-v1 browser specs (07 to 19).
 * They reuse the allocation 13.2 setup (global-setup.ts, guarded pool, signIn, shot); nothing
 * here starts a server or touches a database other than smvdu_setu_e2e_test (openPool is guarded).
 *
 * Screenshots: test-results/screenshots/<spec>-<step>.png (see SCREENSHOT_DIR in ./index.ts).
 */
import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';
import { BASE_URL, S, studentToken } from './index';

/** A tiny file that passes the certificate magic-byte check (%PDF-). */
export const TINY_PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');

export interface SeededFaculty { professor_id: string; name_of_professor: string; school: string }

/**
 * Adds `count` synthetic faculty to a school (professor_login for Internship panels and
 * panel_table_list for Project panels). Idempotent per (tag, n) through the synthetic mail address.
 */
export async function addFaculty(pool: any, school: string, tag: string, count: number): Promise<SeededFaculty[]> {
  const out: SeededFaculty[] = [];
  for (let n = 1; n <= count; n += 1) {
    const mail = `stab-${tag.toLowerCase()}${n}@example.invalid`;
    const name = `Synthetic ${tag} ${n}`;
    let { rows: [row] } = await pool.query('SELECT professor_id FROM public.professor_login WHERE professor_mail = $1', [mail]);
    if (!row) {
      ({ rows: [row] } = await pool.query(
        `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
         VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
        [`ST${tag}${n}`.slice(0, 10), name, school, mail]));
    }
    await pool.query(
      `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
       VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
      [row.professor_id, name, school]);
    out.push({ professor_id: row.professor_id, name_of_professor: name, school });
  }
  return out;
}

/** Plain faculty handle (no coordinator role) usable with professorToken. */
export function plainFaculty(f: { professor_id: string; name_of_professor: string; school: string }) {
  return {
    professor_id: f.professor_id, name_of_professor: f.name_of_professor, school: f.school,
    professor_mail: `${f.professor_id.toLowerCase()}@example.invalid`,
    roles: [] as string[], roleSessionYears: {}, sessionYear: null,
  };
}

/**
 * The open, published Internship window of a school and session that this suite shares
 * (start 2000-01-01, end 2099-12-31). Created and published when it does not exist yet.
 */
export async function sharedInternshipWindow(
  pool: any, coordinator: { professor_id: string; school: string }, year: number, formType: 'FORM1' | 'FORM2',
): Promise<number> {
  const { rows } = await pool.query(
    `SELECT s.submission_id
       FROM public.submission s
       JOIN public.professor_login p ON p.professor_id = s.professor_id
       JOIN public.internship_form_publication pub ON pub.submission_id = s.submission_id
      WHERE s.type = 'Internship' AND s.form_type = $1 AND s.year = $2 AND p.school = $3
        AND s.start_date = DATE '2000-01-01' AND s.end_date = DATE '2099-12-31'
      LIMIT 1`, [formType, year, coordinator.school]);
  if (rows[0]) return rows[0].submission_id;
  const id = await S.seedWindow(pool, {
    professorId: coordinator.professor_id, year, type: 'Internship', formType,
    startDate: '2000-01-01', endDate: '2099-12-31',
  });
  await S.seedPublication(pool, id, 'INTERNSHIP');
  return id;
}

/** Moves a window into the past (test clean-up, so later specs see only their own open windows). */
export async function retireWindows(pool: any, ids: number[]) {
  if (ids.length) {
    await pool.query(
      `UPDATE public.submission SET start_date = DATE '2000-01-01', end_date = DATE '2000-12-31'
        WHERE submission_id = ANY($1::int[])`, [ids]);
  }
}

/** Submits an Internship Form-I or Form-II through the real route as the given student. */
export async function submitInternshipViaApi(
  student: any, { windowId, year, form2 = false, title = 'Synthetic work', area = 'Synthetic area' }:
    { windowId: number; year: number; form2?: boolean; title?: string; area?: string },
) {
  const fd = new FormData();
  fd.set('window_id', String(windowId));
  fd.set('year', String(year));
  fd.set('mode', 'OFFLINE');
  fd.set('internship_area', area);
  fd.set('title_of_work', title);
  fd.set('description', `Description of ${title}`);
  fd.set('location', 'Synthetic city');
  fd.set('start_date', `${year}-06-01`);
  fd.set('end_date', `${year}-07-15`);
  if (form2) fd.set('certificate_image', new Blob([TINY_PDF], { type: 'application/pdf' }), 'certificate.pdf');
  const response = await fetch(`${BASE_URL}/api/internship-submission-form`, {
    method: 'POST', headers: { Cookie: `smvdu_token=${studentToken(student)}` }, body: fd,
  });
  const text = await response.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* keep text */ }
  if (!response.ok) throw new Error(`Internship submission failed (${response.status}): ${text}`);
  return body;
}

/** The scoped form element for an Internship Form-I or Form-II on the student Submissions page. */
export function internshipFormLocator(page: Page, form2: boolean): Locator {
  return form2
    ? page.locator('form:has(input[name=github_link])')
    : page.locator('form:has(input[name=title_of_work]):not(:has(input[name=github_link]))');
}

/** Fills the student Internship form shown in `form`. Dates are inside the 365-day limit. */
export async function fillInternshipForm(form: Locator, year: number, values: { area: string; title: string; certificate?: boolean }) {
  await form.locator('input[name=internship_area]').fill(values.area);
  await form.locator('input[name=title_of_work]').fill(values.title);
  await form.locator('textarea[name=description]').fill(`Description of ${values.title}`);
  await form.locator('input[name=location]').fill('Synthetic city');
  await form.locator('input[name=start_date]').fill(`${year}-06-01`);
  await form.locator('input[name=end_date]').fill(`${year}-07-15`);
  if (values.certificate) {
    await form.locator('input[type=file]').setInputFiles({ name: 'certificate.pdf', mimeType: 'application/pdf', buffer: TINY_PDF });
  }
}

/** Opens a student's Submissions page. */
export async function openStudentSubmissions(page: Page) {
  await page.goto('/student/dashboard');
  await page.getByRole('button', { name: 'Submissions', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Submissions' })).toBeVisible();
}

/** Signs a student out through the header menu. */
export async function studentSignOut(page: Page) {
  await page.locator('header button').filter({ hasText: 'Synthetic' }).click();
  await page.getByRole('button', { name: 'Sign Out' }).click();
  // The app navigates to "/" and the guest guard may then forward to /login.
  await expect(page).toHaveURL(/\/(login)?$/);
  expect((await page.context().cookies()).some(cookie => cookie.name === 'smvdu_token' && cookie.value)).toBe(false);
}

/** Opens the Workflow view of an Internship or Project coordinator dashboard. */
export async function openCoordinatorWorkflow(page: Page, kind: 'Internship' | 'Project') {
  await page.goto(kind === 'Internship' ? '/internship-coordinator/dashboard' : '/project-coordinator/dashboard');
  await page.getByRole('button', { name: 'Workflow' }).click();
  await expect(page.getByRole('heading', { name: 'Workflow Management' })).toBeVisible();
}

/** Opens the coordinator Notifications view through the sidebar. */
export async function openCoordinatorNotifications(page: Page, kind: 'Internship' | 'Project') {
  await page.goto(kind === 'Internship' ? '/internship-coordinator/dashboard' : '/project-coordinator/dashboard');
  await page.locator('nav').getByRole('button', { name: /^Notifications/ }).click();
  await expect(page.getByRole('heading', { name: 'Notifications' })).toBeVisible();
}

/** The row of a published/closed window inside a "Form-I publication" section, found by its unique end date. */
export function windowRow(page: Page, label: 'Form-I' | 'Form-II', endDate: string): Locator {
  return page.getByRole('region', { name: `${label} publication` }).locator(':scope > div').filter({ hasText: endDate });
}

/** Clicks a CSV download button and returns the downloaded file name and text. */
export async function downloadCsvText(page: Page, button: Locator): Promise<{ name: string; text: string }> {
  const [download] = await Promise.all([page.waitForEvent('download'), button.click()]);
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return { name: download.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') };
}

/** Seeds one ALLOCATED Project team (Form-I status ALLOCATED) so Project attendance and marksheet CSVs have a row. */
export async function seedAllocatedProjectTeam(
  pool: any, projectCoordinator: { professor_id: string }, session: number, students: any[], title: string,
) {
  const windowId = await S.seedWindow(pool, {
    professorId: projectCoordinator.professor_id, year: session, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session, members: students });
  await S.seedProjectForm1(pool, { team, windowId, title, status: 'ALLOCATED' });
  return team;
}
