/**
 * REAL PostgreSQL suite: stabilization tasks 4.9 and 4.14 (faculty swap, replace and removal
 * on DRAFT panel batches, Internship and Project). Edits are built with the same pure helpers
 * the dialog uses (src/utils/panelFacultyEdits.ts) and saved through the existing
 * `PUT /panel-management/:kind/:year`. Runs the real Express app against `smvdu_setu_e2e_test` only.
 * All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/panelFacultyEdits.e2e.postgres.test.js
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import {
  SCHOOL_A, TEST_DB_NAME, YEAR_2, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedBaseData, seedProjectForm1, seedTeam, seedWindow, signProfessorToken, startApp,
} from './e2eTestSupport.js';
import { addMember, moveMember, removeMember, replaceMember, swapMembers } from '../src/utils/panelFacultyEdits.ts';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

let pool;
let app;
let data;
const state = { extras: [] };

async function addProfessor(label, n) {
  const { rows: [row] } = await pool.query(
    `INSERT INTO public.professor_login (professor_id, name_of_professor, password, school, professor_mail, designation)
     VALUES ($1, $2, 'synthetic-not-a-real-password-hash', $3, $4, 'Professor') RETURNING professor_id`,
    [`SYNE${n}`, `Synthetic ${label}`, SCHOOL_A, `syne${n}@example.invalid`]);
  return { professor_id: row.professor_id, name_of_professor: `Synthetic ${label}`, school: SCHOOL_A };
}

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
  data = await seedBaseData(pool, { studentsPerGroup: 10 });
  for (let n = 1; n <= 3; n += 1) state.extras.push(await addProfessor(`Extra ${n}`, n));
  const { professors } = data;
  for (const professor of [professors.internshipA, professors.projectA, professors.mentorA, ...state.extras]) {
    await pool.query(
      `INSERT INTO public.panel_table_list (professor_id, name_of_professor, school, status)
       VALUES ($1, $2, $3, 'available') ON CONFLICT (professor_id) DO NOTHING`,
      [professor.professor_id, professor.name_of_professor, professor.school]);
  }
  // Project teams need a closed Form-I window; the dates are in the past.
  const windowId = await seedWindow(pool, {
    professorId: professors.projectA.professor_id, year: YEAR_2, type: 'Project', formType: 'FORM1',
    startDate: '2000-01-01', endDate: '2000-12-31',
  });
  const students = data.students[SCHOOL_A][YEAR_2];
  let cursor = 0;
  for (const size of [3, 2, 1, 1, 2, 1]) {
    const team = await seedTeam(pool, { school: SCHOOL_A, session: YEAR_2, members: students.slice(cursor, cursor + size) });
    cursor += size;
    await seedProjectForm1(pool, { team, windowId });
  }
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

const KINDS = [
  { kind: 'internship', label: 'INTERNSHIP', coordinator: () => data.professors.internshipA },
  { kind: 'project', label: 'PROJECT', coordinator: () => data.professors.projectA },
];

const toBody = panels => ({
  panels: panels.map(panel => ({
    panelNumber: panel.panelNumber,
    faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
  })),
});
const audits = async label => (await pool.query(
  `SELECT count(*)::int AS n FROM public.panel_audit_logs WHERE panel_kind = $1 AND school = $2 AND action = 'UPDATE'`,
  [label, SCHOOL_A])).rows[0].n;
const idsByPanel = panels => panels.map(panel => panel.faculty.map(member => member.professorId));

for (const { kind, label, coordinator } of KINDS) {
  test(`REAL ${label}: swap and replace at the minimum persist, show on re-read and write audit rows; removal below the minimum is refused; FINALIZED is read-only`, { skip }, async () => {
    const token = signProfessorToken(coordinator());
    const url = `/panel-management/${kind}/2026`;
    const professors = data.professors;
    const assigned = [professors.projectA, professors.mentorA, professors.internshipA, state.extras[0]].map(p => p.professor_id);
    const generated = await app.request('POST', `${url}/generate`, { token, body: { facultyIds: assigned, facultyPerPanel: 2 } });
    assert.equal(generated.status, 201, JSON.stringify(generated.body));
    const read = async () => (await app.request('GET', `/panel-management/${kind}?year=2026`, { token })).body.data;
    let batch = await read();
    assert.deepEqual(batch.panels.map(panel => panel.faculty.length), [2, 2], 'both panels sit at the minimum');
    const startAudits = await audits(label);

    // Swap: impossible one step at a time at the minimum, valid as one edit.
    const swapped = swapMembers(batch.panels, batch.panels[0].faculty[1].professorId, batch.panels[1].faculty[1].professorId);
    assert.equal(swapped.ok, true);
    let response = await app.request('PUT', url, { token, body: toBody(swapped.panels) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    batch = await read();
    assert.deepEqual(idsByPanel(batch.panels), idsByPanel(swapped.panels), 'swap visible on re-read');
    assert.equal(batch.panels.every(panel => panel.faculty.filter(member => member.isChair).length === 1), true);
    assert.equal(await audits(label), startAudits + 1, 'swap wrote one UPDATE audit row');

    // Replace an absent member with school faculty who is on no panel.
    const absent = batch.panels[1].faculty[1];
    const spare = state.extras[1];
    const replaced = replaceMember(batch.panels, 2, absent.professorId, { professorId: spare.professor_id, name: spare.name_of_professor });
    assert.equal(replaced.ok, true);
    response = await app.request('PUT', url, { token, body: toBody(replaced.panels) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    batch = await read();
    const nowAssigned = batch.panels.flatMap(panel => panel.faculty.map(member => member.professorId));
    assert.ok(nowAssigned.includes(spare.professor_id), 'replacement visible on re-read');
    assert.equal(nowAssigned.includes(absent.professorId), false, 'absent member is off every panel');
    assert.equal(await audits(label), startAudits + 2, 'replace wrote one more UPDATE audit row');
    const { rows: [lastAudit] } = await pool.query(
      `SELECT details FROM public.panel_audit_logs WHERE panel_kind = $1 AND school = $2 AND action = 'UPDATE' ORDER BY id DESC LIMIT 1`,
      [label, SCHOOL_A]);
    assert.ok(lastAudit.details.panels.some(panel => panel.facultyIds.includes(spare.professor_id)));

    // Move and removal above the minimum (4.14): add a spare to panel 1, move one member to panel 2,
    // then remove the absent chair of panel 2 so a new chair is assigned in the same edit.
    const extra = state.extras[2];
    const added = addMember(batch.panels, 1, { professorId: extra.professor_id, name: extra.name_of_professor }, 3);
    assert.equal(added.ok, true);
    response = await app.request('PUT', url, { token, body: toBody(added.panels) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    batch = await read();
    assert.deepEqual(batch.panels.map(panel => panel.faculty.length), [3, 2]);
    const mover = batch.panels[0].faculty[2].professorId;
    const moved = moveMember(batch.panels, mover, 2, 2, 3);
    assert.equal(moved.ok, true);
    response = await app.request('PUT', url, { token, body: toBody(moved.panels) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    batch = await read();
    assert.deepEqual(batch.panels.map(panel => panel.faculty.length), [2, 3]);
    assert.ok(batch.panels[1].faculty.some(member => member.professorId === mover), 'move visible on re-read');
    const absentChair = batch.panels[1].faculty.find(member => member.isChair);
    const removed = removeMember(batch.panels, 2, absentChair.professorId, 2);
    assert.equal(removed.ok, true);
    assert.match(removed.note, /is now chair/);
    response = await app.request('PUT', url, { token, body: toBody(removed.panels) });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    batch = await read();
    assert.deepEqual(batch.panels.map(panel => panel.faculty.length), [2, 2]);
    assert.equal(batch.panels[1].faculty.filter(member => member.isChair).length, 1);
    assert.equal(batch.panels.flatMap(panel => panel.faculty).some(member => member.professorId === absentChair.professorId), false);
    assert.equal(await audits(label), startAudits + 5, 'add, move and removal each wrote an UPDATE audit row');

    // A removal below the minimum is refused by the helper and by the server; nothing changes.
    const refused = removeMember(batch.panels, 1, batch.panels[0].faculty[1].professorId, 2);
    assert.equal(refused.ok, false);
    assert.match(refused.reason, /Replace or Swap/);
    const shortPanels = structuredClone(batch.panels);
    shortPanels[0].faculty.pop();
    const before = idsByPanel(batch.panels);
    response = await app.request('PUT', url, { token, body: toBody(shortPanels) });
    assert.equal(response.status, 400);
    assert.deepEqual(idsByPanel((await read()).panels), before);
    assert.equal(await audits(label), startAudits + 5, 'a refused edit writes no audit row');

    // FINALIZED batches stay read-only.
    const finalized = await app.request('POST', `${url}/finalize`, { token });
    assert.equal(finalized.status, 200, JSON.stringify(finalized.body));
    const finalAudits = await audits(label);
    const again = swapMembers(batch.panels, batch.panels[0].faculty[1].professorId, batch.panels[1].faculty[1].professorId);
    response = await app.request('PUT', url, { token, body: toBody(again.panels) });
    assert.ok([404, 409].includes(response.status), `status ${response.status}`);
    assert.deepEqual(idsByPanel((await read()).panels), before);
    assert.equal(await audits(label), finalAudits);
  });
}
