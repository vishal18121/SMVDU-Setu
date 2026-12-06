import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, professorToken, shot, signIn, S } from './support';
import { addFaculty } from './support/stabilization';

/**
 * BROWSER, task 5.3 (Issue 3, Req 2.4): School B, session 2027, Project Coordinator B.
 *  1. Schema applied (smvdu_setu_e2e_test): the dialog lists the allocated Form-I candidates.
 *  2. Test-only database state: project_best_project_selections is renamed away and always renamed
 *     back (finally and afterAll). The dialog then shows the "pending database update" message
 *     (no file name, no table name, no fake candidates). Nothing is done on smvdu_setu_db.
 * Screenshots: test-results/screenshots/09-*.png
 */
const TABLE = 'project_best_project_selections';
const HIDDEN = 'project_best_project_selections_e2e_hidden';

test.describe.serial('Issue 3: Best Projects readiness (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;

  const tableExists = async (name: string) => (await pool.query(
    `SELECT to_regclass($1) IS NOT NULL AS present`, [`public.${name}`])).rows[0].present as boolean;
  async function restoreTable() {
    if (!await tableExists(TABLE) && await tableExists(HIDDEN)) await pool.query(`ALTER TABLE public.${HIDDEN} RENAME TO ${TABLE}`);
  }

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    await restoreTable(); // recover from an interrupted earlier run
    const { projectB } = h.professors;
    const sb = Array.from({ length: 3 }, (_, i) => S.buildStudent(S.SCHOOL_B, 2026, i + 1));
    const windowId = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: 2027, type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    // A fresh mentor: one professor may hold at most 4 ALLOCATED teams per school across sessions, and earlier specs use the others.
    const [mentor] = await addFaculty(pool, S.SCHOOL_B, 'BP', 1);
    const teams = [];
    for (const [index, student] of sb.entries()) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: 2027, members: [student] });
      await S.seedProjectForm1(pool, { team, windowId, title: `Readiness project ${index + 1}`, status: 'ALLOCATED' });
      teams.push(team);
    }
    await S.seedAllocation(pool, {
      school: S.SCHOOL_B, session: 2027, executedBy: projectB.professor_id,
      assignments: teams.map(team => ({ teamId: team.id, professorId: mentor.professor_id })),
    });
  });
  test.afterAll(async () => {
    try { await restoreTable(); } finally { await pool.end(); }
  });

  async function openBestProjects(page: Page) {
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('combobox').selectOption('2027');
    await page.getByRole('button', { name: 'Best Project', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Select Best Projects/ });
    await expect(dialog.getByText('Select Best Projects · 2027')).toBeVisible();
    return dialog;
  }

  test('with the schema applied the candidates load and nothing is reported as pending', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    const dialog = await openBestProjects(page);
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await expect(dialog.getByText('Readiness project 1')).toBeVisible();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await shot(page, '09-best-projects-schema-ready');
  });

  test('with the table temporarily absent the dialog shows the pending message and no candidates', async ({ page, context }) => {
    await signIn(context, professorToken(h.professors.projectB));
    try {
      await pool.query(`ALTER TABLE public.${TABLE} RENAME TO ${HIDDEN}`);
      const dialog = await openBestProjects(page);
      const alert = dialog.getByRole('alert');
      await expect(alert).toContainText('Best Projects are not available yet');
      await expect(alert).toContainText('administrator must apply a pending database update');
      const text = (await alert.textContent()) ?? '';
      expect(text).not.toMatch(/\.sql|20261202|project_best_project/i);
      await expect(dialog.getByRole('checkbox')).toHaveCount(0);
      await shot(page, '09-best-projects-schema-pending');
    } finally {
      await restoreTable();
    }
    expect(await tableExists(TABLE)).toBe(true);

    // After the table is back, the same page works again without a restart.
    const dialog = await openBestProjects(page);
    await expect(dialog.getByRole('checkbox')).toHaveCount(3);
    await expect(dialog.getByRole('alert')).toHaveCount(0);
  });
});
