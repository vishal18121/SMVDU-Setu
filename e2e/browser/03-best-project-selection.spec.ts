import { expect, test, type Page } from '@playwright/test';
import { api, handles, openPool, professorToken, shot, signIn, S } from './support';

/**
 * Best Project Selection: School B, session 2026, Project Coordinator B (all sessions).
 * Select and save, then a stale revision (another save in between) returns 409 and the
 * UI reloads the list and shows the explanatory message.
 */
test.describe.serial('Best Project Selection', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  let teams: Record<string, any> = {};
  const url = '/project-mentor/2026/best-projects';

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    // A mentor outside mentor_table, so the 4-team load of this spec never counts against spec 04's mentor.
    const { projectB } = h.professors;
    const mentorB = h.extrasB[0];
    const sb = Array.from({ length: 10 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2026, i + 1));
    const { rows } = await pool.query(
      `SELECT submission_id FROM public.submission WHERE professor_id = $1 AND year = 2026 AND form_type = 'FORM1' LIMIT 1`,
      [projectB.professor_id]);
    const windowId = rows[0]?.submission_id ?? await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2026, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    const make = async (members: any[], status: string, title: string) => {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2026, members });
      await S.seedProjectForm1(pool, { team, windowId, title, status });
      return team;
    };
    teams.t1 = await make(sb.slice(4, 6), 'ALLOCATED', 'Synthetic Alpha project');
    teams.t2 = await make(sb.slice(6, 7), 'ALLOCATED', 'Synthetic Beta project');
    teams.t3 = await make(sb.slice(7, 8), 'ALLOCATED', 'Synthetic Gamma project');
    teams.pending = await make(sb.slice(8, 9), 'SUBMITTED', 'Synthetic Unallocated project');
    await S.seedAllocation(pool, {
      school: S.SCHOOL_B, session: 2026, executedBy: projectB.professor_id,
      assignments: [teams.t1, teams.t2, teams.t3].map(team => ({ teamId: team.id, professorId: mentorB.professor_id })),
    });
  });
  test.afterAll(async () => { await pool.end(); });

  const selected = async () => (await pool.query(
    `SELECT team_id::text AS id FROM public.project_best_project_selections WHERE school = $1 AND academic_session = 2026 ORDER BY team_id`,
    [S.SCHOOL_B])).rows.map((r: any) => r.id);

  async function openBestProjects(page: Page) {
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('combobox').selectOption('2026');
    await page.getByRole('button', { name: 'Best Project', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Select Best Projects/ });
    await expect(dialog.getByText('Select Best Projects · 2026')).toBeVisible();
    return dialog;
  }
  const boxFor = (dialog: any, title: string) => dialog.locator('label').filter({ hasText: title }).getByRole('checkbox');

  test('select eligible projects and save', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openBestProjects(page);
    // Only allocated Form-I submissions are candidates.
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await expect(dialog.getByText('Synthetic Unallocated project')).toHaveCount(0);
    await boxFor(dialog, 'Synthetic Alpha project').check();
    await boxFor(dialog, 'Synthetic Beta project').check();
    await shot(page, '03-best-project-selected');
    await dialog.getByRole('button', { name: 'Save & Lock' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Best Project selections saved and locked.' })).toBeVisible();
    expect(await selected()).toEqual([String(teams.t1.id), String(teams.t2.id)]);
    await expect(boxFor(dialog, 'Synthetic Alpha project')).toBeChecked();
    await shot(page, '03-best-project-saved');
  });

  test('a stale revision returns 409 and the UI reloads with an explanation', async ({ page, context }) => {
    const token = professorToken(h.professors.projectB);
    await signIn(context, token);
    const dialog = await openBestProjects(page);
    await expect(boxFor(dialog, 'Synthetic Alpha project')).toBeChecked();

    // Another coordinator session replaces the selection after this dialog loaded its revision.
    const current = await api(token, 'GET', url);
    expect(current.status).toBe(200);
    const other = await api(token, 'PUT', url, { teamIds: [String(teams.t3.id)], expectedRevision: current.body.revision });
    expect(other.status, JSON.stringify(other.body)).toBe(200);

    await boxFor(dialog, 'Synthetic Beta project').uncheck();
    await dialog.getByRole('button', { name: 'Save & Lock' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Someone else changed the Best Project selection');
    // The list and selection were reloaded from the server: only the third project is selected.
    await expect(boxFor(dialog, 'Synthetic Gamma project')).toBeChecked();
    await expect(boxFor(dialog, 'Synthetic Alpha project')).not.toBeChecked();
    expect(await selected()).toEqual([String(teams.t3.id)]);
    await shot(page, '03-best-project-stale-revision-409');
  });
});
