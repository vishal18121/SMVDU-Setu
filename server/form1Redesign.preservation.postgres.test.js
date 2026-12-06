/**
 * Preservation tests (spec form1-redesign-and-pending-schema-fixes, task 2).
 * They record behavior that must NOT change (none of isBugCondition_schema, _fields, _form1,
 * _entry holds) and must PASS on the UNFIXED code.
 *
 * Database: `smvdu_setu_e2e_test` ONLY (synthetic data). Never `smvdu_setu_db`.
 * The 503 checks rename a table inside the E2E database for the length of one request and
 * restore it in `finally`.
 *
 * Observations (unfixed code) recorded here:
 *  - 3.11  upper-case stored entry numbers: team create accepted for in-school members in any
 *          typed case, refused (400) for other-school or unknown members, 409 for a member who is
 *          already in a team for the session.
 *  - 3.6   Form-I submit: closed, unpublished or session-mismatched window -> 403.
 *  - 3.7   second Form-I for a team -> 409; a student who is not in the team -> 404.
 *  - 3.8   after execute: Form-I submit and preference edits are refused and change nothing.
 *  - 3.9   per-professor cap of four teams and first-come order by submission_sequence.
 *  - 3.12  manual /report.csv and /report.xls output is byte-exact for a fixed seed.
 *  - 3.1   a missing schedule or panel object answers 503 SCHEMA_MIGRATION_PENDING.
 *  - 3.2   coordinator scope: 403 for everyone except the Project Coordinator of that school
 *          and session.
 *  - 3.5   Internship Form-I, project Form-II and notification routes keep their responses and rows.
 *
 * Run (disposable database only):
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/form1Redesign.preservation.postgres.test.js
 *
 * Tests share state and run in file order.
 *
 * **Validates: Requirements 3.1, 3.2, 3.5, 3.6, 3.7, 3.8, 3.9, 3.11, 3.12**
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, YEAR_1, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedPublication, seedTeam, seedWindow,
  signProfessorToken, signStudentToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';
const SEED_PASSWORD = 'synthetic-not-a-real-password-hash';
const DOMAIN = 'Alpha';
const NO_INTERNALS = /\.sql|\d{8}_\d{3}|relation|does not exist|SELECT |public\.|SQLSTATE/i;

let pool;
let app;
let data;
const state = {};

/** Deterministic PRNG (mulberry32) so any counterexample is reproducible. */
function prng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const caseVariant = (value, random) =>
  [...value].map(ch => (random() < 0.5 ? ch.toLowerCase() : ch.toUpperCase())).join('');
function shuffle(list, random) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const P = () => data.professors;
const studentsA = () => data.students[SCHOOL_A][YEAR_2];
const studentsB = () => data.students[SCHOOL_B][YEAR_2];
const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;
const stud = student => signStudentToken(student);
const coordA = () => signProfessorToken(P().projectA);   // School A, session 2026 only
const coordB = () => signProfessorToken(P().projectB);   // School B, any session

before(async () => {
  if (skip) return;
  await resetData();
  pool = createGuardedPool();
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME);
  } finally {
    client.release();
  }
  app = await startApp();
  data = await seedBaseData(pool, { studentsPerGroup: 12 });
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
     VALUES ($1, $2, $3, $4)`,
    [P().mentorA.professor_id, P().mentorA.name_of_professor, SCHOOL_A, DOMAIN]);
});

after(async () => {
  if (skip) return;
  try {
    await app?.close();
    await pool?.end();
  } finally {
    await resetData();
  }
});

async function addMentor(school, label, n, domains = DOMAIN) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, $3, $4, $5, 'Professor') RETURNING professor_id`,
    [`SYNP${n}`, `Synthetic ${label}`, SEED_PASSWORD, school, `synp${n}@example.invalid`]);
  await pool.query(
    `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains) VALUES ($1, $2, $3, $4)`,
    [row.professor_id, `Synthetic ${label}`, school, domains]);
  return { professor_id: row.professor_id, name: `Synthetic ${label}` };
}

/** Creates a window, publishes it on request, runs `work`, and removes it again. */
async function withWindow({ year, startDate, endDate, publish }, work) {
  const id = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year, type: 'Project', formType: 'FORM1', startDate, endDate,
  });
  if (publish) await seedPublication(pool, id, 'PROJECT');
  try {
    return await work(id);
  } finally {
    await pool.query('DELETE FROM public.project_form_publication WHERE submission_id = $1', [id]);
    await pool.query('DELETE FROM public.submission WHERE submission_id = $1', [id]);
  }
}

const createTeam = (student, members, session = YEAR_2) =>
  app.request('POST', '/student/project-mentor/teams', {
    token: stud(student), body: { academicSession: session, members: members.map(m => (typeof m === 'string' ? m : m.entry_number)) },
  });

const legacySubmit = (student, teamId, windowId, overrides = {}) =>
  app.request('POST', `/student/project-mentor/teams/${teamId}/submission`, {
    token: stud(student),
    body: {
      windowId: String(windowId), projectTitle: 'Preserved project', description: 'Preserved description',
      domain: DOMAIN, facultyPreferences: [P().mentorA.professor_id], ...overrides,
    },
  });

// ── Internship Form-I baseline (3.5) is taken first, compared at the end ─────

test('PRESERVE 3.5: Internship Form-I still stores one row per student and session', { skip }, async () => {
  const student = studentsA()[9];
  const windowId = await seedWindow(pool, {
    professorId: P().internshipA.professor_id, year: YEAR_2, type: 'Internship', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'INTERNSHIP');
  const form = new FormData();
  for (const [key, value] of Object.entries({
    window_id: String(windowId), mode: 'OFFLINE', internship_area: 'Preserved area',
    title_of_work: 'Preserved work', description: 'Preserved description', location: 'Preserved place',
    start_date: '2026-01-01', end_date: '2026-02-01',
  })) form.append(key, value);
  const post = () => fetch(`${app.baseUrl}/internship-submission-form`, {
    method: 'POST', headers: { Cookie: `smvdu_token=${stud(student)}` }, body: form,
  });
  const first = await post();
  assert.equal(first.status, 201, await first.text());
  const list = await app.request('GET', '/student/internship-submissions', { token: stud(student) });
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.equal(list.body.data.length, 1);
  assert.equal(list.body.data[0].title_of_work, 'Preserved work');
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_submission_form1'), 1);

  // A notification row created outside the project flow, read back by the student route.
  const reader = studentsA()[10];
  await pool.query(
    `INSERT INTO public.notifications (notification_type, title, message, recipient_student_entry_number, event_key)
     VALUES ('SYNTHETIC_PRESERVE', 'Preserved title', 'Preserved message', $1, 'PRESERVE:1')`, [reader.entry_number]);
  state.internshipSnapshot = (await pool.query(
    `SELECT * FROM public.internship_submission_form1 ORDER BY entry_number, session_year`)).rows;
  state.notificationSnapshot = (await pool.query(
    `SELECT notification_id::text, notification_type, title, message, recipient_student_entry_number, event_key, is_read
       FROM public.notifications WHERE notification_type = 'SYNTHETIC_PRESERVE'`)).rows;
  assert.equal(state.notificationSnapshot.length, 1);
});

// ── 3.11: upper-case stored entry numbers ────────────────────────────────────

test('PRESERVE 3.11: in-school members stored in upper case are accepted for any typed case and stored upper-case', { skip }, async () => {
  const random = prng(20261205);
  const students = studentsA();
  for (let i = 0; i < 8; i += 1) {
    const session = 2030 + i;
    const size = 1 + Math.floor(random() * 3);
    const picked = shuffle(students, random).slice(0, size);
    const typed = picked.map(s => {
      const padded = `${random() < 0.3 ? ' ' : ''}${caseVariant(s.entry_number, random)}${random() < 0.3 ? ' ' : ''}`;
      return padded;
    });
    const response = await app.request('POST', '/student/project-mentor/teams', {
      token: stud(picked[0]), body: { academicSession: session, members: typed },
    });
    assert.equal(response.status, 201, `session ${session} typed ${JSON.stringify(typed)}: ${JSON.stringify(response.body)}`);
    const { rows } = await pool.query(
      `SELECT member.entry_number FROM public.project_mentor_team_members member
        WHERE member.team_id = $1 ORDER BY member.entry_number`, [response.body.data.id]);
    assert.deepEqual(rows.map(r => r.entry_number), picked.map(s => s.entry_number).sort());
  }
});

test('PRESERVE 3.11: other-school, unknown and missing-self members are refused; nothing is stored', { skip }, async () => {
  const random = prng(7);
  const [a0, a1, a2] = studentsA();
  const foreign = studentsB()[0];
  const before = await count('SELECT count(*)::int AS n FROM public.project_mentor_teams WHERE academic_session = 2060');
  const attempts = [
    [a0, [a0.entry_number, foreign.entry_number]],
    [a0, [caseVariant(a0.entry_number, random), '26SA999']],
    [a0, [a1.entry_number]],
    [a0, []],
    [a0, [a0.entry_number, a1.entry_number, a2.entry_number, studentsA()[3].entry_number]],
    [a0, [a0.entry_number, a0.entry_number]],
  ];
  for (const [student, members] of attempts) {
    const response = await app.request('POST', '/student/project-mentor/teams', {
      token: stud(student), body: { academicSession: 2060, members },
    });
    assert.equal(response.status, 400, `${JSON.stringify(members)}: ${JSON.stringify(response.body)}`);
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_teams WHERE academic_session = 2060'), before);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_team_members WHERE academic_session = 2060'), 0);
});

test('PRESERVE 3.7: a member who is already in a team for the session gets 409 and nothing is stored', { skip }, async () => {
  const [a0, a1, a2] = studentsA();
  const first = await createTeam(a0, [a0, a1], 2061);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const teams = await count('SELECT count(*)::int AS n FROM public.project_mentor_teams WHERE academic_session = 2061');
  const second = await createTeam(a1, [a1, a2], 2061);
  assert.equal(second.status, 409, JSON.stringify(second.body));
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_mentor_teams WHERE academic_session = 2061'), teams);
});

// ── 3.6 / 3.7: Form-I window, duplicate and membership checks (current two-step route) ──

test('PRESERVE 3.6: a closed, unpublished or session-mismatched Form-I window answers 403 and stores nothing', { skip }, async () => {
  const [a0, a1, a2] = studentsA();
  const team = await createTeam(a0, [a0, a1]);
  assert.equal(team.status, 201, JSON.stringify(team.body));
  state.team1 = team.body.data;
  state.team1Leader = a0;
  state.team1Mate = a1;

  const cases = [
    ['closed', { year: YEAR_2, startDate: '2000-01-01', endDate: '2000-01-02', publish: true }],
    ['not yet open', { year: YEAR_2, startDate: '2098-01-01', endDate: '2098-12-31', publish: true }],
    ['unpublished', { year: YEAR_2, publish: false }],
    ['other session', { year: YEAR_1, publish: true }],
  ];
  for (const [label, options] of cases) {
    await withWindow(options, async windowId => {
      const response = await legacySubmit(a0, state.team1.id, windowId);
      assert.equal(response.status, 403, `${label}: ${JSON.stringify(response.body)}`);
    });
  }
  const badWindow = await legacySubmit(a0, state.team1.id, 'not-a-number');
  assert.equal(badWindow.status, 400, JSON.stringify(badWindow.body));
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form1'), 0);
  void a2;
});

test('PRESERVE 3.7: a valid submission is stored once; a second one answers 409; a non-member gets 404', { skip }, async () => {
  const [a0, , a2] = studentsA();
  const windowId = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  await seedPublication(pool, windowId, 'PROJECT');
  state.form1Window = windowId;

  const outsider = await legacySubmit(a2, state.team1.id, windowId);
  assert.equal(outsider.status, 404, JSON.stringify(outsider.body));
  assert.equal((await app.request('POST', `/student/project-mentor/teams/${state.team1.id}/submission`,
    { body: { windowId: String(windowId) } })).status, 401);

  for (const overrides of [{ projectTitle: '' }, { description: '   ' }, { domain: '' }]) {
    const invalid = await legacySubmit(a0, state.team1.id, windowId, overrides);
    assert.equal(invalid.status, 400, `${JSON.stringify(overrides)}: ${JSON.stringify(invalid.body)}`);
  }
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form1'), 0);

  const ok = await legacySubmit(a0, state.team1.id, windowId);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const { rows } = await pool.query(
    `SELECT entry_number, project_title, domain, session_year, num_members, team_id::text, submission_status,
            jsonb_array_length(faculty_preferences) AS n
       FROM public.project_submission_form1`);
  assert.equal(rows.length, 1);
  assert.deepEqual(
    [rows[0].entry_number, rows[0].project_title, rows[0].domain, Number(rows[0].session_year),
      Number(rows[0].num_members), rows[0].team_id, rows[0].submission_status, rows[0].n],
    [a0.entry_number, 'Preserved project', DOMAIN, YEAR_2, 2, String(state.team1.id), 'SUBMITTED', 1]);

  const again = await legacySubmit(a0, state.team1.id, windowId);
  assert.equal(again.status, 409, JSON.stringify(again.body));
  const mate = await legacySubmit(state.team1Mate, state.team1.id, windowId);
  assert.equal(mate.status, 409, JSON.stringify(mate.body));
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form1'), 1);
});

// ── 3.8: lock after execute ──────────────────────────────────────────────────

test('PRESERVE 3.8: after execute, Form-I submissions and preference edits are refused and change nothing', { skip }, async () => {
  const students = studentsA();
  const x = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: [students[4], students[5]] });
  await seedProjectForm1(pool, { team: x, windowId: state.form1Window, domain: DOMAIN });
  await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
    [x.id, JSON.stringify([{ professorId: P().mentorA.professor_id, rank: 1 }])]);
  const draft = await createTeam(students[6], [students[6], students[7]]);
  assert.equal(draft.status, 201, JSON.stringify(draft.body));

  const executed = await app.request('POST', `/project-mentor/${YEAR_2}/execute`, { token: coordA() });
  assert.equal(executed.status, 201, JSON.stringify(executed.body));
  assert.deepEqual(executed.body.counts, { allocated: 2, waitlisted: 0 });

  const prefsBefore = (await pool.query(
    'SELECT team_id::text, faculty_preferences FROM public.project_submission_form1 ORDER BY team_id')).rows;
  const submit = await legacySubmit(students[6], draft.body.data.id, state.form1Window);
  assert.equal(submit.status, 409, JSON.stringify(submit.body));
  assert.match(submit.body.error, /locked/i);
  const edit = await app.request('PUT', `/student/project-mentor/teams/${x.id}/preferences`, {
    token: stud(students[4]), body: { facultyPreferences: [P().mentorA.professor_id] },
  });
  assert.ok([404, 409].includes(edit.status), `edit answered ${edit.status} ${JSON.stringify(edit.body)}`);
  const editTeam1 = await app.request('PUT', `/student/project-mentor/teams/${state.team1.id}/preferences`, {
    token: stud(state.team1Leader), body: { facultyPreferences: [P().mentorA.professor_id] },
  });
  assert.ok([404, 409].includes(editTeam1.status), `edit answered ${editTeam1.status} ${JSON.stringify(editTeam1.body)}`);
  assert.deepEqual((await pool.query(
    'SELECT team_id::text, faculty_preferences FROM public.project_submission_form1 ORDER BY team_id')).rows, prefsBefore);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form1'), 2);
  assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_allocation_runs WHERE school = '${SCHOOL_A}'`), 1);
  state.teamX = x;
});

// ── 3.2: coordinator scope ───────────────────────────────────────────────────

test('PRESERVE 3.2: only the Project Coordinator of the school and session reaches mentor allocation routes', { skip }, async () => {
  const snapshot = async () => (await pool.query(
    `SELECT (SELECT count(*) FROM public.project_mentor_allocation_runs)::int AS runs,
            (SELECT count(*) FROM public.project_mentor_assignments)::int AS assignments,
            (SELECT count(*) FROM public.project_mentor_audit_logs)::int AS audits`)).rows[0];
  const before = await snapshot();
  const callers = [
    ['coordinator, other session', coordA(), YEAR_1],
    ['internship coordinator', signProfessorToken(P().internshipA), YEAR_2],
    ['mentor without role', signProfessorToken(P().mentorA), YEAR_2],
    ['student', stud(studentsA()[0]), YEAR_2],
    ['school B coordinator claiming school A', signProfessorToken(P().projectB, { school: SCHOOL_A }), YEAR_2],
  ];
  for (const [label, token, year] of callers) {
    // The read routes answer 200 with an empty list to the school's coordinator for another session
    // (observed on unfixed code), so for that caller only the write routes are recorded.
    const readRoutes = label === 'coordinator, other session' ? [] : [
      ['GET', `/project-mentor/${year}/teams`],
      ['GET', `/project-mentor/${year}/faculty`],
      ['POST', `/project-mentor/${year}/preview`],
      ['GET', `/project-mentor/${year}/report.csv`],
      ['GET', `/project-mentor/${year}/report.xls`],
    ];
    for (const [method, url] of [
      ...readRoutes,
      ['POST', `/project-mentor/${year}/execute`],
      ['POST', `/project-mentor/${year}/publish`],
    ]) {
      const response = await app.request(method, url, { token, body: method === 'POST' ? {} : undefined });
      assert.equal(response.status, 403, `${label}: ${method} ${url} answered ${response.status} ${JSON.stringify(response.body)}`);
    }
  }
  assert.equal((await app.request('GET', `/project-mentor/${YEAR_2}/teams`)).status, 401);
  assert.deepEqual(await snapshot(), before);
  const own = await app.request('GET', `/project-mentor/${YEAR_2}/teams`, { token: coordA() });
  assert.equal(own.status, 200, JSON.stringify(own.body));
  assert.equal(own.body.data.length, 2);
});

// ── 3.5: Form-II (project) after publish ─────────────────────────────────────

test('PRESERVE 3.5: project Form-II still requires a published allocation and stores one row per team', { skip }, async () => {
  const windowId = await seedWindow(pool, {
    professorId: P().projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM2',
  });
  await seedPublication(pool, windowId, 'PROJECT');
  const body = { windowId: String(windowId), projectTitle: 'Preserved final', description: 'Preserved final description', domain: DOMAIN };
  const post = student => app.request('POST', '/student/project-mentor/form2', { token: stud(student), body });

  // Executed, not yet published: refused.
  const early = await post(state.team1Leader);
  assert.ok([403, 409].includes(early.status), `before publish: ${early.status} ${JSON.stringify(early.body)}`);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form2'), 0);

  const published = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token: coordA() });
  assert.equal(published.status, 200, JSON.stringify(published.body));
  assert.equal(published.body.run.status, 'PUBLISHED');
  const again = await app.request('POST', `/project-mentor/${YEAR_2}/publish`, { token: coordA() });
  assert.equal(again.status, 409, JSON.stringify(again.body));

  const ok = await post(state.team1Leader);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const dup = await post(state.team1Mate);
  assert.equal(dup.status, 409, JSON.stringify(dup.body));
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form2'), 1);
  const outsider = await post(studentsA()[11]);
  assert.ok([403, 404, 409].includes(outsider.status), `${outsider.status} ${JSON.stringify(outsider.body)}`);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.project_submission_form2'), 1);
});

// ── 3.9: per-professor cap and first-come order ──────────────────────────────

test('PRESERVE 3.9: for random team sets a professor never gets more than four teams and the first four by submission_sequence win', { skip }, async () => {
  const random = prng(20261206);
  const students = studentsB();
  const windowId = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  for (let round = 0; round < 6; round += 1) {
    const session = 2040 + round;
    const mentor = await addMentor(SCHOOL_B, `Cap Mentor ${round}`, 100 + round);
    const size = 1 + Math.floor(random() * 8);
    const teams = [];
    for (let i = 0; i < size; i += 1) {
      const team = await seedTeam(pool, { school: SCHOOL_B, session, members: [students[i]] });
      await seedProjectForm1(pool, { team, windowId, domain: DOMAIN });
      await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
        [team.id, JSON.stringify([{ professorId: mentor.professor_id, rank: 1 }])]);
      teams.push(team);
    }
    // Submission order differs from creation order.
    const order = shuffle(teams, random);
    for (const team of order) {
      await pool.query(
        `UPDATE public.project_submission_form1
            SET submission_sequence = nextval('public.project_submission_form1_submission_sequence')
          WHERE team_id = $1`, [team.id]);
    }
    const response = await app.request('POST', `/project-mentor/${session}/execute`, { token: coordB() });
    assert.equal(response.status, 201, `round ${round}: ${JSON.stringify(response.body)}`);
    const { rows } = await pool.query(
      `SELECT team_id::text, status, professor_id, preference_rank FROM public.project_mentor_assignments
        WHERE school = $1 AND academic_session = $2`, [SCHOOL_B, session]);
    const byTeam = new Map(rows.map(r => [r.team_id, r]));
    assert.equal(rows.length, size);
    const winners = order.slice(0, 4);
    for (const team of order) {
      const row = byTeam.get(String(team.id));
      if (winners.includes(team)) {
        assert.deepEqual([row.status, row.professor_id, row.preference_rank], ['ALLOCATED', mentor.professor_id, 1],
          `round ${round}: a first-come team was not allocated`);
      } else {
        assert.deepEqual([row.status, row.professor_id, row.preference_rank], ['WAITLISTED', null, null],
          `round ${round}: a team past the cap was allocated`);
      }
    }
    assert.equal(rows.filter(r => r.status === 'ALLOCATED').length, Math.min(size, 4));
    assert.deepEqual(response.body.data.map(r => String(r.team_id)), order.map(t => String(t.id)),
      'results follow submission_sequence');
  }
});

// ── 3.12: manual report, byte-exact for a fixed seed ─────────────────────────

const csvCellOf = value => {
  let text = String(value ?? '');
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
};
const xmlCellOf = value => {
  const text = String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
  return `<Cell><Data ss:Type="String">${text}</Data></Cell>`;
};

test('PRESERVE 3.12: the manual CSV and XLS reports keep their exact content, header and guard', { skip }, async () => {
  const session = 2050;
  const students = studentsB();
  const mentor = await addMentor(SCHOOL_B, 'Report Mentor', 200);
  const windowId = await seedWindow(pool, {
    professorId: P().projectB.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
  });
  const specs = [
    { members: [students[0], students[1]], title: 'Alpha Project', domain: DOMAIN, ranked: true },
    { members: [students[2]], title: '=cmd|calc', domain: DOMAIN, ranked: true },
    { members: [students[3], students[4], students[5]], title: 'Gamma, "quoted" & <more>', domain: 'Zeta', ranked: true },
  ];
  const teams = [];
  for (const spec of specs) {
    const team = await seedTeam(pool, { school: SCHOOL_B, session, members: spec.members });
    await seedProjectForm1(pool, { team, windowId, title: spec.title, domain: spec.domain });
    await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
      [team.id, JSON.stringify([{ professorId: mentor.professor_id, rank: 1 }])]);
    await pool.query(
      `UPDATE public.project_submission_form1
          SET submission_sequence = nextval('public.project_submission_form1_submission_sequence') WHERE team_id = $1`, [team.id]);
    teams.push(team);
  }
  assert.equal((await app.request('POST', `/project-mentor/${session}/execute`, { token: coordB() })).status, 201);
  assert.equal((await app.request('POST', `/project-mentor/${session}/publish`, { token: coordB() })).status, 200);

  const header = ['Group ID', 'Project Title', 'Project Domain', 'Mentor Assigned', 'Faculty ID', 'Team Members'];
  const rows = [header, ...specs.map((spec, index) => [
    teams[index].group_id,
    spec.title,
    spec.domain,
    // Domain filtering removed (task 8.1): all teams are allocated to the mentor regardless of domain.
    mentor.name,
    mentor.professor_id,
    spec.members.map(m => `${m.name} (${m.entry_number})`).join('; '),
  ])];
  assert.deepEqual(rows.map(row => row[0]).slice(1), ['PRJ-2050-001-002-B', 'PRJ-2050-003-B', 'PRJ-2050-004-005-006-B']);

  const csv = await app.request('GET', `/project-mentor/${session}/report.csv`, { token: coordB() });
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type'), /^text\/csv; charset=utf-8/);
  assert.equal(csv.headers.get('content-disposition'), `attachment; filename="project_mentor_allocations_${session}.csv"`);
  assert.equal(csv.headers.get('cache-control'), 'private, no-store');
  assert.equal(csv.body, rows.map(row => row.map(csvCellOf).join(',')).join('\r\n') + '\r\n');
  assert.ok(csv.body.includes(`"'=cmd|calc"`), 'formula cell is guarded');

  const xls = await app.request('GET', `/project-mentor/${session}/report.xls`, { token: coordB() });
  assert.equal(xls.status, 200);
  assert.match(xls.headers.get('content-type'), /^application\/vnd\.ms-excel; charset=utf-8/);
  assert.equal(xls.headers.get('content-disposition'), `attachment; filename="project_mentor_allocations_${session}.xls"`);
  const expectedXml = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Mentor Allocations"><Table>${rows.map(row => `<Row>${row.map(xmlCellOf).join('')}</Row>`).join('')}</Table></Worksheet></Workbook>`;
  assert.equal(xls.body, expectedXml);

  assert.equal((await app.request('GET', `/project-mentor/${session}/report.pdf`, { token: coordB() })).status, 404);
  assert.equal((await app.request('GET', `/project-mentor/${session}/report.csv`, { token: stud(students[0]) })).status, 403);
  assert.equal((await app.request('GET', `/project-mentor/${session}/report.csv`)).status, 401);
  assert.equal((await app.request('GET', `/project-mentor/2099/report.csv`, { token: coordB() })).status, 404);
});

// ── 3.1: missing schema still answers 503 ────────────────────────────────────

async function withMissingTable(table, work) {
  const client = await connectGuarded(pool);
  const hidden = `${table}__hidden_by_test`;
  await client.query(`ALTER TABLE public.${table} RENAME TO ${hidden}`);
  try {
    return await work();
  } finally {
    await client.query(`ALTER TABLE public.${hidden} RENAME TO ${table}`);
    client.release();
  }
}

test('PRESERVE 3.1: a missing project schedule table answers 503 SCHEMA_MIGRATION_PENDING without SQL or file names', { skip }, async () => {
  await withMissingTable('project_schedule', async () => {
    const response = await app.request('GET', `/project-schedule?year=${YEAR_2}`, { token: coordA() });
    assert.equal(response.status, 503, JSON.stringify(response.body));
    assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
    assert.doesNotMatch(JSON.stringify(response.body), NO_INTERNALS);
  });
  const healthy = await app.request('GET', `/project-schedule?year=${YEAR_2}`, { token: coordA() });
  assert.equal(healthy.status, 200, JSON.stringify(healthy.body));
});

test('PRESERVE 3.1: a missing panel allocation column answers 503 SCHEMA_MIGRATION_PENDING and exposes no SQL', { skip }, async () => {
  const { rows: [batch] } = await pool.query(
    `INSERT INTO public.project_panel_batches (school, session_year, created_by, status, faculty_per_panel, max_faculty_per_panel, finalized_at)
     VALUES ($1, $2, $3, 'FINALIZED', 2, 3, NOW()) RETURNING id`,
    [SCHOOL_A, String(YEAR_2), P().projectA.professor_id]);
  try {
    // The batch read selects project_team_allocation_enabled, so a missing column is the 503 trigger.
    const client = await connectGuarded(pool);
    await client.query('ALTER TABLE public.project_panel_batches RENAME COLUMN project_team_allocation_enabled TO project_team_allocation_enabled__hidden');
    try {
      const response = await app.request('GET', `/panel-allocations/project/${YEAR_2}`, { token: coordA() });
      assert.equal(response.status, 503, JSON.stringify(response.body));
      assert.equal(response.body.code, 'SCHEMA_MIGRATION_PENDING');
      assert.doesNotMatch(JSON.stringify(response.body), /SELECT |relation|does not exist|SQLSTATE|public\./i);
    } finally {
      await client.query('ALTER TABLE public.project_panel_batches RENAME COLUMN project_team_allocation_enabled__hidden TO project_team_allocation_enabled');
      client.release();
    }
    const healthy = await app.request('GET', `/panel-allocations/project/${YEAR_2}`, { token: coordA() });
    assert.notEqual(healthy.status, 503, JSON.stringify(healthy.body));
  } finally {
    await pool.query('DELETE FROM public.project_panel_batches WHERE id = $1', [batch.id]);
  }
});

// ── 3.5: other forms and notifications stay unchanged ────────────────────────

test('PRESERVE 3.5: Internship Form-I rows and unrelated notifications are unchanged by the project flows', { skip }, async () => {
  const rows = (await pool.query(`SELECT * FROM public.internship_submission_form1 ORDER BY entry_number, session_year`)).rows;
  assert.deepEqual(rows, state.internshipSnapshot);
  assert.equal(await count('SELECT count(*)::int AS n FROM public.internship_submission_form2'), 0);

  const reader = studentsA()[10];
  const response = await app.request('GET', '/student/notifications', { token: stud(reader) });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  const mine = response.body.data.filter(n => n.notification_type === 'SYNTHETIC_PRESERVE');
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].title, mine[0].message, mine[0].is_read], ['Preserved title', 'Preserved message', false]);
  assert.deepEqual((await pool.query(
    `SELECT notification_id::text, notification_type, title, message, recipient_student_entry_number, event_key, is_read
       FROM public.notifications WHERE notification_type = 'SYNTHETIC_PRESERVE'`)).rows, state.notificationSnapshot);

  const read = await app.request('PATCH', `/student/notifications/${mine[0].id}/read`, { token: stud(reader) });
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const other = await app.request('GET', '/student/notifications', { token: stud(studentsA()[8]) });
  assert.equal(other.body.data.filter(n => n.notification_type === 'SYNTHETIC_PRESERVE').length, 0);
});

test('every query ran against the test database only', { skip }, async () => {
  const client = await connectGuarded(pool);
  try {
    const { rows: [row] } = await client.query('SELECT current_database() AS db');
    assert.equal(row.db, TEST_DB_NAME);
  } finally {
    client.release();
  }
  void seedAllocation;
});
