import { expect, test, type Page } from '@playwright/test';
import { handles, openPool, professorToken, signIn, S } from './support';

/**
 * BROWSER, project-teams-card-expand task 1 (bug condition exploration, Req 1.1, 1.2, 2.1, 2.2).
 * School B, Project Coordinator B. Session 2034 has 3 submitted teams and session 2035 has 2.
 * Expanding one team card must grow only that card. On unfixed code the cards grid stretches every
 * card in the row, so a sibling grows to the expanded card's height with no details.
 * Property: for team count 2..3 and every expanded index, other cards keep their collapsed height
 * and show no "Members" text; collapsing returns every card to its collapsed height.
 */
const SESSIONS = [
  { year: '2034', count: 3, firstStudent: 60 },
  { year: '2035', count: 2, firstStudent: 70 },
];

test.describe('Project teams: expanding one card leaves siblings collapsed (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectB } = h.professors;
    for (const { year, count, firstStudent } of SESSIONS) {
      const windowId = await S.seedWindow(pool, {
        professorId: projectB.professor_id, year: Number(year), type: 'Project', formType: 'FORM1',
        startDate: '2000-01-01', endDate: '2000-12-31',
      });
      for (let i = 0; i < count; i++) {
        const student = S.buildStudent(S.SCHOOL_B, 2026, firstStudent + i);
        const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: Number(year), members: [student] });
        await S.seedProjectForm1(pool, { team, windowId, title: `Card expand ${year} project ${i + 1}` });
      }
    }
  });
  test.afterAll(async () => { await pool.end(); });

  async function openTeams(page: Page, year: string) {
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('combobox').selectOption(year);
    const grid = page.locator('div[style*="grid-template-columns"]');
    await expect(grid.locator('> div')).toHaveCount(SESSIONS.find(s => s.year === year)!.count);
    return grid.locator('> div');
  }

  const heights = async (cards: ReturnType<Page['locator']>) => {
    const out: number[] = [];
    for (let i = 0; i < await cards.count(); i++) out.push((await cards.nth(i).boundingBox())!.height);
    return out;
  };

  for (const { year, count } of SESSIONS) {
    test(`${count} teams: only the expanded card grows, for every expanded index`, async ({ page, context }) => {
      const { projectB } = h.professors;
      await signIn(context, professorToken(projectB, {
        roleSessionYears: {
          ...Object.fromEntries(Object.entries(projectB.roleSessionYears ?? {}).map(([k, v]) => [k, v.map(String)])),
          PROJECT_COORDINATOR: SESSIONS.map(s => s.year),
        },
        sessionYear: year,
      }));
      const cards = await openTeams(page, year);
      const collapsed = await heights(cards);

      for (let expandedIndex = 0; expandedIndex < count; expandedIndex++) {
        await cards.nth(expandedIndex).getByRole('button').first().click();
        await expect(cards.nth(expandedIndex).getByText('Members', { exact: true })).toBeVisible();
        const open = await heights(cards);
        const note = `${count} teams, card ${expandedIndex + 1} expanded: collapsed ${JSON.stringify(collapsed)} -> ${JSON.stringify(open)}`;
        console.log(`[27] ${note}`);
        for (let other = 0; other < count; other++) {
          if (other === expandedIndex) continue;
          await expect.soft(cards.nth(other).getByText('Members', { exact: true }), note).toHaveCount(0);
          expect.soft(open[other], `card ${other + 1} height grew while card ${expandedIndex + 1} expanded. ${note}`)
            .toBe(collapsed[other]);
        }

        await cards.nth(expandedIndex).getByRole('button').first().click();
        await expect(cards.nth(expandedIndex).getByText('Members', { exact: true })).toHaveCount(0);
        const closed = await heights(cards);
        expect.soft(closed, `after collapsing card ${expandedIndex + 1}`).toEqual(collapsed);
      }
    });
  }
});

/**
 * BROWSER, project-teams-card-expand task 2 (preservation, Req 3.1 to 3.4). Observed on unfixed code.
 * Own session (2036, 2 teams: team 1 has 2 members) so these tests do not depend on the exploration
 * tests above or on their seeding. Seeding is idempotent so a worker restart does not break it.
 * Sibling heights are NOT asserted in the multi-column layout (that is the bug being fixed).
 */
const PRES_YEAR = '2036';
const PRES_TITLES = ['Card preserve 2036 project 1', 'Card preserve 2036 project 2'];

test.describe('Project teams: toggle, content and layout preservation (BROWSER)', () => {
  let h: ReturnType<typeof handles>;
  let pool: any;
  let entries: string[][] = [];

  test.beforeAll(async () => {
    h = handles();
    pool = openPool();
    const { projectB } = h.professors;
    const memberSets = [[90, 91], [92]].map(ns => ns.map(n => S.buildStudent(S.SCHOOL_B, 2026, n)));
    entries = memberSets.map(ms => ms.map(m => m.entry_number));
    const existing = await pool.query(
      'SELECT 1 FROM public.project_mentor_teams WHERE academic_session = $1 AND group_id LIKE $2 LIMIT 1',
      [Number(PRES_YEAR), `PRJ-${PRES_YEAR}-%`]);
    if (existing.rowCount && existing.rowCount > 0) return;
    const windowId = await S.seedWindow(pool, {
      professorId: projectB.professor_id, year: Number(PRES_YEAR), type: 'Project', formType: 'FORM1',
      startDate: '2000-01-01', endDate: '2000-12-31',
    });
    for (const [i, members] of memberSets.entries()) {
      const team = await S.seedTeam(pool, { school: S.SCHOOL_B, session: Number(PRES_YEAR), members });
      await S.seedProjectForm1(pool, { team, windowId, title: PRES_TITLES[i] });
    }
  });
  test.afterAll(async () => { await pool.end(); });

  async function openTeams(page: Page, context: any, width: number) {
    const { projectB } = h.professors;
    await signIn(context, professorToken(projectB, {
      roleSessionYears: {
        ...Object.fromEntries(Object.entries(projectB.roleSessionYears ?? {}).map(([k, v]) => [k, (v as any[]).map(String)])),
        PROJECT_COORDINATOR: [PRES_YEAR],
      },
      sessionYear: PRES_YEAR,
    }));
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/project-coordinator/dashboard');
    await page.getByRole('button', { name: 'Teams', exact: true }).click();
    await page.getByRole('combobox').selectOption(PRES_YEAR);
    const cards = page.locator('div[style*="grid-template-columns"]').locator('> div');
    await expect(cards).toHaveCount(2);
    return cards;
  }
  const header = (card: any) => card.getByRole('button').first();
  const members = (card: any) => card.getByText('Members', { exact: true });

  test('one card per seeded team; header click toggles one card and opening another closes the first', async ({ page, context }) => {
    const cards = await openTeams(page, context, 1400);
    await expect(members(cards.nth(0))).toHaveCount(0);
    await expect(members(cards.nth(1))).toHaveCount(0);

    await header(cards.nth(0)).click();
    await expect(members(cards.nth(0))).toBeVisible();
    await expect(members(cards.nth(1))).toHaveCount(0);

    await header(cards.nth(1)).click();
    await expect(members(cards.nth(1))).toBeVisible();
    await expect(members(cards.nth(0))).toHaveCount(0);

    await header(cards.nth(1)).click();
    await expect(members(cards.nth(0))).toHaveCount(0);
    await expect(members(cards.nth(1))).toHaveCount(0);
  });

  test('Enter and Space on a focused header toggle the card', async ({ page, context }) => {
    const cards = await openTeams(page, context, 1400);
    const first = cards.nth(0);
    await header(first).focus();
    await page.keyboard.press('Enter');
    await expect(members(first)).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(members(first)).toHaveCount(0);
    await page.keyboard.press(' ');
    await expect(members(first)).toBeVisible();
    await page.keyboard.press(' ');
    await expect(members(first)).toHaveCount(0);
    await expect(members(cards.nth(1))).toHaveCount(0);
  });

  test('expanded card shows title, domain, mentor allocation and member entry numbers', async ({ page, context }) => {
    const cards = await openTeams(page, context, 1400);
    for (const [i, title] of PRES_TITLES.entries()) {
      await header(cards.nth(i)).click();
      const card = cards.nth(i);
      await expect(card.getByText(title, { exact: true })).toBeVisible();
      await expect(card.getByText('Domain: Synthetic domain')).toBeVisible();
      await expect(card.getByText(/Mentor allocation: /)).toBeVisible();
      await expect(members(card)).toBeVisible();
      for (const entry of entries[i]) await expect(card.getByText(entry, { exact: true })).toBeVisible();
    }
  });

  test('single-column viewport (500px): card heights are unchanged by expanding and collapsing', async ({ page, context }) => {
    const cards = await openTeams(page, context, 500);
    const measure = async () => [
      (await cards.nth(0).boundingBox())!.height, (await cards.nth(1).boundingBox())!.height,
    ];
    const collapsed = await measure();
    await header(cards.nth(0)).click();
    await expect(members(cards.nth(0))).toBeVisible();
    const open = await measure();
    expect(open[0]).toBeGreaterThan(collapsed[0]);
    expect(open[1]).toBe(collapsed[1]);
    await header(cards.nth(0)).click();
    await expect(members(cards.nth(0))).toHaveCount(0);
    expect(await measure()).toEqual(collapsed);
  });
});
