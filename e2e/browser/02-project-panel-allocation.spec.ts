import { expect, test, type Page } from '@playwright/test';
import { api, expandDetails, handles, openPool, professorToken, shot, signIn, S } from './support';

/**
 * Project Panel Allocation.
 * Main flow: School A, session 2026, Project Coordinator A (assigned for 2026 only).
 * Legacy note: School B, session 2026, batch with project_team_allocation_enabled = FALSE.
 */
test.describe.serial('Project Panel Allocation', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  let teamsA: any[] = [];

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectA, projectB } = h.professors;
    const sa = Array.from({ length: 10 }, (_, i) => S.buildStudent(S.SCHOOL_A, 2026, i + 1));
    const windowA = await S.seedWindow(pool, {
      professorId: projectA.professor_id, year: 2026, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    let cursor = 0;
    for (const size of [3, 2, 1, 1, 2, 1]) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_A, session: 2026, members: sa.slice(cursor, cursor + size) });
      cursor += size;
      await S.seedProjectForm1(pool, { team, windowId: windowA });
      teamsA.push(team);
    }

    // School B: a generated batch that is then marked legacy (as batches created before team tracking are).
    const sb = Array.from({ length: 4 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2026, i + 1));
    const windowB = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2026, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    for (const members of [sb.slice(0, 2), sb.slice(2, 4)]) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2026, members });
      await S.seedProjectForm1(pool, { team, windowId: windowB });
    }
    const generated = await api(professorToken(projectB), 'POST', '/panel-management/project/2026/generate', {
      facultyIds: [projectB.professor_id, h.professors.mentorB.professor_id], facultyPerPanel: 2,
    });
    expect(generated.status, JSON.stringify(generated.body)).toBe(201);
    await pool.query(
      `UPDATE public.project_panel_batches SET project_team_allocation_enabled = FALSE WHERE school = $1 AND session_year = '2026'`,
      [S.SCHOOL_B]);
  });
  test.afterAll(async () => { await pool.end(); });

  async function openPanelDialog(page: Page) {
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Workflow' }).click();
    await page.getByRole('button', { name: 'Create / Manage Project Panels' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByText('Project Panel Management')).toBeVisible();
    await dialog.getByLabel('Session year').selectOption('2026');
    return dialog;
  }

  test('generate project panels from the submitted teams', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectA));
    const dialog = await openPanelDialog(page);
    await expect(dialog.getByRole('heading', { name: 'Generate panels for 2026' })).toBeVisible();
    await expect(dialog.getByText('6 teams / 10 students')).toBeVisible();
    await shot(page, '02-project-setup');
    await dialog.getByRole('button', { name: 'Generate Panels' }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Generated and saved 3 panels for 2026.' })).toBeVisible();
    await expect(dialog.locator('article')).toHaveCount(3);
    await expandDetails(dialog);
    // Every team appears once, with all of its members.
    for (const team of teamsA) await expect(dialog.getByText(team.group_id, { exact: true })).toHaveCount(1);
    await shot(page, '02-project-generated-draft');
  });

  test('move a whole team to another panel', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectA));
    const dialog = await openPanelDialog(page);
    await expect(dialog.locator('article')).toHaveCount(3);
    await expandDetails(dialog);

    const team = teamsA[0]; // three members
    const select = dialog.getByLabel(`Move team ${team.group_id} to another panel`, { exact: true });
    const toPanel = Number(await select.locator('option').nth(1).getAttribute('value'));
    await select.selectOption({ index: 1 });
    await expect(dialog.getByRole('status').filter({ hasText: `Team moved to Panel ${toPanel}.` })).toBeVisible();

    const { rows } = await pool.query(
      `SELECT p.panel_number FROM public.project_panel_students s JOIN public.project_panels p ON p.id = s.panel_id
        WHERE s.entry_number = ANY($1::varchar[])`, [team.members.map((m: any) => m.entry_number)]);
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r: any) => r.panel_number))).toEqual(new Set([toPanel]));
    // In the UI the team now sits inside the destination panel card, all three members with it.
    const card = dialog.locator('article').filter({ hasText: team.group_id });
    await expect(card).toHaveCount(1);
    for (const member of team.members) await expect(card.getByText(`(${member.entry_number})`)).toBeVisible();
    await shot(page, '02-project-team-moved');
  });

  test('finalize makes the project panels read-only', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectA));
    page.on('dialog', d => void d.accept());
    const dialog = await openPanelDialog(page);
    await dialog.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(dialog.getByRole('status').filter({ hasText: 'Finalized project panels for 2026.' })).toBeVisible();
    await expect(dialog.getByText('These assignments are finalized and read-only.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Download finalized CSV' })).toBeVisible();
    await expandDetails(dialog);
    await expect(dialog.locator('select[aria-label^="Move "]')).toHaveCount(0);
    await shot(page, '02-project-finalized');
  });

  test('a legacy batch shows the note and offers no team moves', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openPanelDialog(page);
    await expect(dialog.getByText(/generated before team assignments were tracked/)).toBeVisible();
    await expandDetails(dialog);
    await expect(dialog.getByText(/Historical assigned students/)).toBeVisible();
    await expect(dialog.locator('select[aria-label^="Move "]')).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Done', exact: true })).toBeEnabled();
    await shot(page, '02-project-legacy-batch-note');
  });
});
