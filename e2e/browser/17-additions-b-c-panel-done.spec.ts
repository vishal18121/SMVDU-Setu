import { expect, test, type Locator, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, studentToken, S } from './support';
import {
  addFaculty, downloadCsvText, openCoordinatorNotifications, openCoordinatorWorkflow, plainFaculty,
} from './support/stabilization';

/**
 * BROWSER, task 5.11 (Additions B and C, Req 2.17 and 2.18), both dashboards, School B:
 *   Internship: session 2025, Internship Coordinator B. Project: session 2029, Project Coordinator B (four teams).
 * Six faculty exist, five are selected (minimum 2): one panel of three, one of two, one unassigned.
 * In the Panel creation window the spec moves a faculty member, swaps two, sees the refusal reason when removing
 * a member from the panel at its minimum, removes that absent member with a replacement, saves, and clicks Done.
 * Then a student, a plain faculty member and the coordinator each open their Notifications view, see the
 * "Panels Finalized" notification with its CSV link, and download the CSV.
 * Screenshots: test-results/screenshots/17-*.png
 */
type Kind = 'Internship' | 'Project';
const CONFIG = {
  Internship: { year: '2025', tables: 'internship', dashboard: 'Internship', coordinatorKey: 'internshipB' },
  Project: { year: '2029', tables: 'project', dashboard: 'Project', coordinatorKey: 'projectB' },
} as const;

test.describe.serial('Additions B and C: faculty edits and Done (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  const names = new Map<string, string>();
  const results: Record<string, { studentName: string; fileId: string }> = {};

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    await addFaculty(pool, S.SCHOOL_B, 'PB', 2);
    const { rows } = await pool.query('SELECT professor_id, name_of_professor FROM public.professor_login WHERE school = $1', [S.SCHOOL_B]);
    for (const row of rows) names.set(row.professor_id, row.name_of_professor);
    // Project teams for session 2029.
    const windowId = await S.seedWindow(pool, {
      professorId: h.professors.projectB.professor_id, year: 2029, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    for (let n = 1; n <= 4; n += 1) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2029, members: [S.buildStudent(S.SCHOOL_B, 2026, n)] });
      await S.seedProjectForm1(pool, { team, windowId });
    }
  });
  test.afterAll(async () => { await pool.end(); });

  const nameOf = (id: string) => names.get(id)!;
  async function layout(kind: Kind): Promise<Map<number, string[]>> {
    const t = CONFIG[kind].tables;
    const { rows } = await pool.query(
      `SELECT p.panel_number, m.professor_id
         FROM public.${t}_panel_members m
         JOIN public.${t}_panels p ON p.id = m.panel_id
         JOIN public.${t}_panel_batches b ON b.id = m.batch_id
        WHERE b.school = $1 AND b.session_year = $2 ORDER BY p.panel_number, m.id`, [S.SCHOOL_B, CONFIG[kind].year]);
    const out = new Map<number, string[]>();
    for (const row of rows) out.set(row.panel_number, [...(out.get(row.panel_number) ?? []), row.professor_id]);
    return out;
  }
  async function openDialog(page: Page, kind: Kind) {
    await openCoordinatorWorkflow(page, kind);
    await page.getByRole('button', { name: `Create / Manage ${kind} Panels` }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText(`${kind} Panel Management`)).toBeVisible();
    await dialog.getByLabel('Session year').selectOption(CONFIG[kind].year);
    return dialog;
  }
  const card = (dialog: Locator, n: number) =>
    dialog.locator('article').filter({ has: dialog.page().locator('header > div > strong', { hasText: new RegExp(`^Panel ${n}$`) }) });
  const button = (dialog: Locator, name: string) => dialog.getByRole('button', { name, exact: true });

  for (const kind of ['Internship', 'Project'] as const) {
    test(`${kind}: generate, move, swap, refused removal, replace absent, save and Done`, async ({ page, context }) => {
      const cfg = CONFIG[kind];
      const coordinator = h.professors[cfg.coordinatorKey];
      await signIn(context, professorToken(coordinator));
      page.on('dialog', d => void d.accept());
      const dialog = await openDialog(page, kind);

      await expect(dialog.getByRole('heading', { name: `Generate panels for ${cfg.year}` })).toBeVisible();
      await expect(dialog.getByText('Loading faculty, students, and saved panels…')).toBeHidden();
      // Select exactly five faculty (other specs add more School B faculty); Synthetic PB 2 stays unassigned as the spare.
      const keep = new Set([h.professors.internshipB, h.professors.projectB, h.professors.mentorB, h.extrasB[0]].map(p => p.professor_id));
      keep.add([...names.entries()].find(([, name]) => name === 'Synthetic PB 1')![0]);
      for (const id of names.keys()) await dialog.locator('label').filter({ hasText: id }).getByRole('checkbox').setChecked(keep.has(id));
      await expect(dialog.getByText('5 faculty selected', { exact: false })).toBeVisible();
      await dialog.getByLabel('Minimum faculty per panel').fill('2');
      await button(dialog, 'Generate Panels').click();
      await expect(dialog.getByRole('status').filter({ hasText: `Generated and saved 2 panels for ${cfg.year}.` })).toBeVisible();

      const initial = [...(await layout(kind)).entries()].sort((a, b) => b[1].length - a[1].length);
      const [bigNo, big] = initial[0];
      const [smallNo, small] = initial[1];
      expect([big.length, small.length]).toEqual([3, 2]);
      const spare = [...names.entries()].find(([, name]) => name === 'Synthetic PB 2')![0];
      const [b1, b2, b3] = big;
      const [s1] = small;

      // Move b3 (panel of three) to the panel of two; the panels now hold 2 and 3.
      await button(dialog, `Move ${nameOf(b3)} to another panel`).click();
      await dialog.getByLabel(`Move ${nameOf(b3)} to`, { exact: true }).selectOption(String(smallNo));
      await expect(card(dialog, smallNo)).toContainText('3/3 members');
      await expect(card(dialog, bigNo)).toContainText('2/3 members');

      // Swap b2 with s1.
      await button(dialog, `Swap ${nameOf(b2)}`).click();
      await dialog.getByLabel(`Swap ${nameOf(b2)} with`, { exact: true }).selectOption(s1);
      await expect(card(dialog, bigNo)).toContainText('2/3 members');

      // Removing an absent member from the panel at its minimum is refused, with the reason beside the panel.
      const absent = s1; // s1 is now on the big panel (2 members)
      await button(dialog, `Remove ${nameOf(absent)} (absent)`).click();
      await expect(card(dialog, bigNo).getByTestId('panel-note')).toContainText('must retain at least 2 faculty members. Use Replace or Swap instead.');
      await shot(page, `17-${kind.toLowerCase()}-removal-refused`);

      // Replace the absent member with the unassigned faculty member.
      await dialog.getByLabel(`Replace absent ${nameOf(absent)} with`, { exact: true }).selectOption(spare);
      await expect(card(dialog, bigNo)).toContainText(nameOf(spare));
      await button(dialog, 'Save modifications').click();
      await expect(dialog.getByRole('status').filter({ hasText: 'Panel modifications saved.' })).toBeVisible();
      const saved = await layout(kind);
      expect([...saved.values()].flat()).toContain(spare);
      expect([...saved.values()].flat()).not.toContain(absent);
      expect(saved.get(smallNo)).toContain(b3);
      await shot(page, `17-${kind.toLowerCase()}-edits-saved`);

      // Done: confirm, notifications sent, panels read-only, CSV available.
      await button(dialog, 'Done').click();
      const finalized = dialog.getByRole('status').filter({ hasText: `Finalized ${kind.toLowerCase()} panels for ${cfg.year}.` });
      await expect(finalized).toBeVisible();
      await expect(finalized).toContainText('student(s)');
      await expect(finalized).toContainText('faculty and coordinator(s)');
      await expect(dialog.getByText('These assignments are finalized and read-only.')).toBeVisible();
      await expect(dialog.getByRole('button', { name: 'Download finalized CSV' })).toBeVisible();
      await shot(page, `17-${kind.toLowerCase()}-done`);

      const { rows: [file] } = await pool.query(
        `SELECT id::text AS id FROM public.panel_allocation_files WHERE panel_kind = $1 AND school = $2 AND session_year = $3`,
        [kind.toUpperCase(), S.SCHOOL_B, cfg.year]);
      const { rows: [student] } = await pool.query(
        `SELECT s.entry_number, (SELECT name FROM public.student_login l WHERE l.entry_number = s.entry_number) AS name FROM public.${cfg.tables}_panel_students s
           JOIN public.${cfg.tables}_panel_batches b ON b.id = s.batch_id
          WHERE b.school = $1 AND b.session_year = $2 ORDER BY s.entry_number LIMIT 1`, [S.SCHOOL_B, cfg.year]);
      results[kind] = { studentName: student.name, fileId: file.id };
      expect(student.entry_number).toBeTruthy();
    });

    test(`${kind}: a student, a faculty member and the coordinator each read the notification and download the CSV`, async ({ page, context }) => {
      const cfg = CONFIG[kind];
      const title = `${kind} Panels Finalized`;
      const { studentName, fileId } = results[kind];
      const { rows: [student] } = await pool.query('SELECT entry_number, name, college_email, school, year FROM public.student_login WHERE name = $1', [studentName]);
      const csvHref = `/api/panel-files/${fileId}`;

      // Student.
      await signIn(context, studentToken(student));
      await page.goto('/student/notifications');
      let item = page.locator('article').filter({ hasText: title });
      await expect(item).toHaveCount(1);
      await expect(item.getByRole('link', { name: 'Download CSV' })).toHaveAttribute('href', csvHref);
      await expect(item.getByRole('link', { name: 'View panel assignments' })).toHaveAttribute('href', `/panel-allocations/${kind.toLowerCase()}/${cfg.year}`);
      let file = await downloadCsvText(page, item.getByRole('link', { name: 'Download CSV' }));
      expect(file.name).toBe(`${kind.toLowerCase()}_panel_allocations_${cfg.year}.csv`);
      expect(file.text).toContain(student.entry_number);
      await shot(page, `17-${kind.toLowerCase()}-student-notification`);

      // Plain faculty member (no coordinator or HOD role).
      const facultyContext = await page.context().browser()!.newContext();
      await signIn(facultyContext, professorToken(plainFaculty({ ...h.professors.mentorB })));
      const facultyPage = await facultyContext.newPage();
      await facultyPage.goto('/faculty/dashboard');
      await facultyPage.locator('aside').getByRole('button', { name: /Notifications/ }).click();
      item = facultyPage.locator('article').filter({ hasText: title });
      await expect(item).toHaveCount(1);
      file = await downloadCsvText(facultyPage, item.getByRole('link', { name: 'Download CSV' }));
      expect(file.text).toContain('Panel Chair');
      await shot(facultyPage, `17-${kind.toLowerCase()}-faculty-notification`);
      await facultyContext.close();

      // Coordinator.
      const coordinatorContext = await page.context().browser()!.newContext();
      await signIn(coordinatorContext, professorToken(h.professors[cfg.coordinatorKey]));
      const coordinatorPage = await coordinatorContext.newPage();
      await openCoordinatorNotifications(coordinatorPage, kind);
      const notice = coordinatorPage.getByText(title, { exact: true });
      await expect(notice).toHaveCount(1);
      const link = coordinatorPage.locator(`a[href="${csvHref}"]`);
      await expect(link).toHaveAttribute('href', csvHref);
      file = await downloadCsvText(coordinatorPage, link);
      expect(file.text).toContain('Panel Name');
      await shot(coordinatorPage, `17-${kind.toLowerCase()}-coordinator-notification`);
      await coordinatorContext.close();
    });
  }
});
