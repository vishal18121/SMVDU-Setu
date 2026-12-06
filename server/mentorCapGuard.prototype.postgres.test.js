/**
 * REAL PostgreSQL test: evaluation-allocation-management-v1, tasks 12.4 and 13.3.
 * Database-level guard for "at most four ALLOCATED teams per professor per school"
 * on public.project_mentor_assignments. The guard is installed by migration
 * server/migrations/20261202_003_mentor_allocation_cap_guard.sql (applied by
 * server/scripts/e2eTestDatabase.mjs). This test does NOT create or drop it; it
 * asserts the migration-installed guard is present before and after the run (the only
 * temporary change, DISABLE TRIGGER in the overhead test, is restored in `finally`).
 * Runs only on `smvdu_setu_e2e_test`. All data is synthetic.
 *
 * Run:
 *   $env:E2E_PG_TEST='1'; $env:DB_NAME='smvdu_setu_e2e_test';
 *   node --env-file=.env --test --test-concurrency=1 server/mentorCapGuard.prototype.postgres.test.js
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SCHOOL_A, SCHOOL_B, TEST_DB_NAME, connectGuarded, createGuardedPool, e2eEnabled,
  resetData, seedAllocation, seedBaseData, seedProjectForm1, seedTeam, seedWindow,
  signProfessorToken, startApp,
} from './e2eTestSupport.js';

const skip = e2eEnabled() ? false : 'set E2E_PG_TEST=1 and DB_NAME=smvdu_setu_e2e_test to run';

// ── The migration-installed guard (20261202_003) ────────────────────────────
// BEFORE INSERT OR UPDATE row trigger. It takes the SAME advisory lock the app takes in
// advisoryCapacityLock(school): pg_advisory_xact_lock(hashtext('project-mentor:<school>'),
// hashtext('faculty-capacity')). That lock is re-entrant within one session, so the app,
// which already holds it, never waits on itself. Then it counts committed ALLOCATED rows
// in a new statement (new snapshot under READ COMMITTED) and rejects the fifth.
const GUARD_NAME = 'trg_project_mentor_assignments_max_four_allocated';
const GUARD_FUNCTION = 'enforce_project_mentor_max_four_allocated';
const GUARD_INDEX = 'idx_project_mentor_assignments_school_prof_allocated';

async function guardObjects(pool) {
  const { rows } = await pool.query(
    `SELECT (SELECT count(*)::int FROM pg_trigger WHERE tgname = $1 AND NOT tgisinternal) AS triggers,
            (SELECT count(*)::int FROM pg_proc WHERE proname = $3) AS functions,
            (SELECT count(*)::int FROM pg_indexes WHERE indexname = $2) AS indexes`,
    [GUARD_NAME, GUARD_INDEX, GUARD_FUNCTION]);
  return rows[0];
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const GUARD_PRESENT = { triggers: 1, functions: 1, indexes: 1 };

test('REAL: mentor four-team migration guard (tasks 12.4, 13.3)', { skip }, async (t) => {
  const pool = createGuardedPool();
  let app;
  try {
    await resetData();
    const client0 = await connectGuarded(pool);
    try {
      const { rows: [row] } = await client0.query('SELECT current_database() AS db');
      assert.equal(row.db, TEST_DB_NAME);
    } finally {
      client0.release();
    }

    const data = await seedBaseData(pool, { studentsPerGroup: 14 });
    const { projectA, mentorA } = data.professors;
    const students = data.students[SCHOOL_A];
    const count = async (sql, params = []) => (await pool.query(sql, params)).rows[0].n;
    const load = (prof, school = SCHOOL_A) => count(
      `SELECT count(*)::int AS n FROM public.project_mentor_assignments
        WHERE school = $1 AND professor_id = $2 AND status = 'ALLOCATED'`, [school, prof]);
    const wipe = () => pool.query('DELETE FROM public.project_mentor_assignments');

    // Teams (1 member each): 8 in 2025, 6 in 2026. Assignments only reference them.
    const T25 = [];
    for (let i = 0; i < 8; i += 1) {
      T25.push(await seedTeam(pool, { school: SCHOOL_A, session: 2025, members: [students[2025][i]] }));
    }
    const T26 = [];
    for (let i = 0; i < 6; i += 1) {
      T26.push(await seedTeam(pool, { school: SCHOOL_A, session: 2026, members: [students[2026][i]] }));
    }
    const run25 = await seedAllocation(pool, {
      school: SCHOOL_A, session: 2025, executedBy: projectA.professor_id, assignments: [] });
    const run26 = await seedAllocation(pool, {
      school: SCHOOL_A, session: 2026, executedBy: projectA.professor_id, assignments: [] });

    const SQL_ASSIGN = `INSERT INTO public.project_mentor_assignments
      (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
      VALUES ($1, $2, $3, $4, $5, $6, $7)`;
    const allocated = (db, run, team, prof, session = 2025, school = SCHOOL_A) =>
      db.query(SQL_ASSIGN, [run, team.id, school, session, prof, 1, 'ALLOCATED']);
    const waitlisted = (db, run, team, session = 2025) =>
      db.query(SQL_ASSIGN, [run, team.id, SCHOOL_A, session, null, null, 'WAITLISTED']);
    const rejectsAsCap = (promise, label) => assert.rejects(promise,
      err => err.code === '23514' && /at most 4 ALLOCATED/.test(err.message), label);

    // ── The guard comes from migration 20261202_003; everything below runs with it present ──
    try {
      await t.test('the migration installed the guard (trigger, function, partial index)', async () => {
        assert.deepEqual(await guardObjects(pool), GUARD_PRESENT);
        const { rows: [trg] } = await pool.query(
          `SELECT t.tgenabled, t.tgtype FROM pg_trigger t
            WHERE t.tgrelid = 'public.project_mentor_assignments'::regclass AND t.tgname = $1`, [GUARD_NAME]);
        assert.equal(trg.tgenabled, 'O');
        assert.equal(trg.tgtype, 23);
      });

      await t.test('sequential: four accepted, fifth rejected with 23514 and nothing is written', async () => {
        for (let i = 0; i < 4; i += 1) await allocated(pool, run25, T25[i], 'PROTOSEQ');
        await rejectsAsCap(allocated(pool, run25, T25[4], 'PROTOSEQ'), 'fifth');
        assert.equal(await load('PROTOSEQ'), 4);
        await wipe();
      });

      await t.test('multi-row INSERT of five rows in one statement is rejected as a whole', async () => {
        const params = [];
        const tuples = T25.slice(0, 5).map((team, i) => {
          params.push(run25, team.id, SCHOOL_A, 2025, 'PROTOMULTI', 1, 'ALLOCATED');
          const o = i * 7;
          return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, $${o + 6}, $${o + 7})`;
        });
        await rejectsAsCap(pool.query(
          `INSERT INTO public.project_mentor_assignments
             (run_id, team_id, school, academic_session, professor_id, preference_rank, status)
           VALUES ${tuples.join(', ')}`, params), 'five-row insert');
        assert.equal(await load('PROTOMULTI'), 0, 'statement rolled back as a whole');
      });

      await t.test('cap counts across sessions of one school, and is per school and per professor', async () => {
        await allocated(pool, run25, T25[0], 'PROTOX');
        await allocated(pool, run25, T25[1], 'PROTOX');
        await allocated(pool, run26, T26[0], 'PROTOX', 2026);
        await allocated(pool, run26, T26[1], 'PROTOX', 2026);
        await rejectsAsCap(allocated(pool, run26, T26[2], 'PROTOX', 2026), '2 + 2 across sessions, fifth');
        await allocated(pool, run26, T26[2], 'PROTOY', 2026); // other professor: fine
        // Same professor id in another school is a separate count (the cap is per school).
        const runB = await seedAllocation(pool, {
          school: SCHOOL_B, session: 2026, executedBy: data.professors.projectB.professor_id, assignments: [] });
        const tb = [];
        for (let i = 0; i < 5; i += 1) {
          tb.push(await seedTeam(pool, { school: SCHOOL_B, session: 2026, members: [data.students[SCHOOL_B][2026][i]] }));
        }
        for (let i = 0; i < 4; i += 1) await allocated(pool, runB, tb[i], 'PROTOX', 2026, SCHOOL_B);
        await rejectsAsCap(allocated(pool, runB, tb[4], 'PROTOX', 2026, SCHOOL_B), 'fifth in school B');
        assert.equal(await load('PROTOX'), 4);
        assert.equal(await load('PROTOX', SCHOOL_B), 4);
        await wipe();
        await pool.query('DELETE FROM public.project_mentor_allocation_runs WHERE id = $1', [runB]);
      });

      await t.test('WAITLISTED rows never count and never fire the cap', async () => {
        for (let i = 0; i < 4; i += 1) await allocated(pool, run25, T25[i], 'PROTOW');
        for (let i = 4; i < 8; i += 1) await waitlisted(pool, run25, T25[i]);
        assert.equal(await count(`SELECT count(*)::int AS n FROM public.project_mentor_assignments WHERE status = 'WAITLISTED'`), 4);
        await wipe();
      });

      await t.test('UPDATE: WAITLISTED to ALLOCATED and reassigning professor are guarded; unrelated UPDATE is not', async () => {
        for (let i = 0; i < 4; i += 1) await allocated(pool, run25, T25[i], 'PROTOU');
        await waitlisted(pool, run25, T25[4]);
        await allocated(pool, run25, T25[5], 'PROTOV');
        const flip = `UPDATE public.project_mentor_assignments
                         SET status = 'ALLOCATED', professor_id = 'PROTOU', preference_rank = 1
                       WHERE team_id = $1`;
        await rejectsAsCap(pool.query(flip, [T25[4].id]), 'waitlisted -> allocated at cap');
        await rejectsAsCap(pool.query(
          `UPDATE public.project_mentor_assignments SET professor_id = 'PROTOU' WHERE team_id = $1`, [T25[5].id]),
        'reassign to a full professor');
        // Four rows at cap: touching an unrelated column or re-writing the same values is allowed.
        await pool.query(`UPDATE public.project_mentor_assignments SET assigned_at = NOW() WHERE professor_id = 'PROTOU'`);
        await pool.query(`UPDATE public.project_mentor_assignments SET status = 'ALLOCATED' WHERE professor_id = 'PROTOU'`);
        // Freeing a slot lets the flip through.
        await pool.query(`DELETE FROM public.project_mentor_assignments WHERE team_id = $1`, [T25[0].id]);
        await pool.query(flip, [T25[4].id]);
        assert.equal(await load('PROTOU'), 4);
        await wipe();
      });

      await t.test('rollback: a rejected insert inside a transaction leaves the earlier rows of that transaction rollable', async () => {
        const c = await connectGuarded(pool);
        try {
          await c.query('BEGIN');
          for (let i = 0; i < 4; i += 1) await allocated(c, run25, T25[i], 'PROTORB');
          await rejectsAsCap(allocated(c, run25, T25[4], 'PROTORB'), 'fifth in txn');
          await c.query('ROLLBACK');
        } finally {
          c.release();
        }
        assert.equal(await load('PROTORB'), 0);
      });

      await t.test('concurrency: two direct inserts race for the 4th slot from separate connections', async () => {
        for (let round = 0; round < 5; round += 1) {
          const prof = `PROTORC${round}`;
          for (let i = 0; i < 3; i += 1) await allocated(pool, run25, T25[i], prof);
          const [a, b] = await Promise.all([connectGuarded(pool), connectGuarded(pool)]);
          try {
            const results = await Promise.allSettled([
              allocated(a, run25, T25[3], prof),
              allocated(b, run25, T25[4], prof),
            ]);
            const ok = results.filter(r => r.status === 'fulfilled').length;
            const bad = results.filter(r => r.status === 'rejected');
            assert.equal(ok, 1, `round ${round}: exactly one wins`);
            assert.equal(bad.length, 1);
            assert.equal(bad[0].reason.code, '23514');
          } finally {
            a.release();
            b.release();
          }
          assert.equal(await load(prof), 4, `round ${round}: load is exactly 4`);
          await wipe();
        }
      });

      await t.test('concurrency: the loser blocks on the capacity lock until the winner commits, then is rejected', async () => {
        const prof = 'PROTOLK';
        for (let i = 0; i < 3; i += 1) await allocated(pool, run25, T25[i], prof);
        const a = await connectGuarded(pool);
        const b = await connectGuarded(pool);
        try {
          await a.query('BEGIN');
          await allocated(a, run25, T25[3], prof); // A holds the capacity lock, row not yet committed
          await b.query('BEGIN');
          const { rows: [{ pid }] } = await b.query('SELECT pg_backend_pid() AS pid');
          let settled = false;
          const bInsert = allocated(b, run25, T25[4], prof).then(
            () => { settled = true; return 'ok'; },
            err => { settled = true; return err; });
          await sleep(400);
          assert.equal(settled, false, 'B must wait for A');
          const { rows: waiting } = await pool.query(
            `SELECT 1 FROM pg_locks WHERE pid = $1 AND locktype = 'advisory' AND NOT granted`, [pid]);
          assert.equal(waiting.length, 1, 'B waits on an advisory lock');
          await a.query('COMMIT');
          const outcome = await bInsert;
          assert.equal(outcome.code, '23514', 'after A commits, B sees A row under READ COMMITTED and is rejected');
          await b.query('ROLLBACK');
        } finally {
          a.release();
          b.release();
        }
        assert.equal(await load(prof), 4);
        await wipe();
      });

      await t.test('concurrency: five simultaneous inserts with two slots left admit exactly two', async () => {
        const prof = 'PROTOFV';
        for (let i = 0; i < 2; i += 1) await allocated(pool, run25, T25[i], prof);
        const results = await Promise.allSettled(
          T25.slice(2, 7).map(team => allocated(pool, run25, team, prof)));
        assert.equal(results.filter(r => r.status === 'fulfilled').length, 2);
        assert.ok(results.filter(r => r.status === 'rejected').every(r => r.reason.code === '23514'));
        assert.equal(await load(prof), 4);
        await wipe();
      });

      await t.test('concurrency: opposite-order multi-row transactions on two professors do not deadlock', async () => {
        // A single school-level lock means there is no per-professor lock order to invert.
        const a = await connectGuarded(pool);
        const b = await connectGuarded(pool);
        try {
          await Promise.all([a.query('BEGIN'), b.query('BEGIN')]);
          const runA = (async () => {
            await allocated(a, run25, T25[0], 'PROTOD1');
            await sleep(100);
            await allocated(a, run25, T25[1], 'PROTOD2');
            await a.query('COMMIT');
          })();
          const runB = (async () => {
            await sleep(50);
            await allocated(b, run25, T25[2], 'PROTOD2');
            await allocated(b, run25, T25[3], 'PROTOD1');
            await b.query('COMMIT');
          })();
          await Promise.all([runA, runB]); // would reject with 40P01 on a deadlock
        } finally {
          a.release();
          b.release();
        }
        assert.equal(await load('PROTOD1'), 2);
        assert.equal(await load('PROTOD2'), 2);
        await wipe();
      });

      await t.test('limitation: under REPEATABLE READ the guard counts from the transaction snapshot (characterization)', async () => {
        const prof = 'PROTORR';
        for (let i = 0; i < 3; i += 1) await allocated(pool, run25, T25[i], prof);
        const a = await connectGuarded(pool);
        try {
          await a.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
          await a.query('SELECT 1 FROM public.project_mentor_assignments LIMIT 1'); // snapshot taken here
          await allocated(pool, run25, T25[3], prof); // 4th committed by another connection
          let outcome = 'accepted';
          try {
            await allocated(a, run25, T25[4], prof);
            await a.query('COMMIT');
          } catch (err) {
            outcome = err.code;
            await a.query('ROLLBACK').catch(() => {});
          }
          console.log(`# 12.4 REPEATABLE READ characterization: fifth row ${outcome}; load now ${await load(prof)}`);
          assert.ok(outcome === 'accepted' || outcome === '23514' || outcome === '40001');
        } finally {
          a.release();
        }
        await wipe();
      });

      await t.test('write overhead: 300 insert+delete pairs without and with the guard (informational)', async () => {
        const measure = async () => {
          const started = process.hrtime.bigint();
          for (let i = 0; i < 300; i += 1) {
            await allocated(pool, run25, T25[0], 'PROTOPERF');
            await pool.query('DELETE FROM public.project_mentor_assignments WHERE team_id = $1', [T25[0].id]);
          }
          return Number(process.hrtime.bigint() - started) / 1e6 / 300;
        };
        const withGuard = await measure();
        let withoutGuard;
        await pool.query(`ALTER TABLE public.project_mentor_assignments DISABLE TRIGGER ${GUARD_NAME}`);
        try {
          withoutGuard = await measure();
        } finally {
          await pool.query(`ALTER TABLE public.project_mentor_assignments ENABLE TRIGGER ${GUARD_NAME}`);
        }
        console.log(`# 12.4 overhead per insert+delete: without guard ${withoutGuard.toFixed(3)} ms, with guard ${withGuard.toFixed(3)} ms`);
        assert.ok(Number.isFinite(withGuard) && Number.isFinite(withoutGuard));
      });

      // ── App compatibility: the real execute route with the guard present ──
      await t.test('app: normal execute works with the guard present (re-entrant lock, cross-session load, cap respected)', async () => {
        await wipe();
        await pool.query('DELETE FROM public.project_mentor_allocation_runs WHERE id = $1', [run26]);
        await pool.query(
          `INSERT INTO public.mentor_table (professor_id, professor_name, school_name, domains)
           VALUES ($1, $2, $3, 'Alpha')`, [mentorA.professor_id, mentorA.name_of_professor, SCHOOL_A]);
        // Prior load of 2 for the mentor in session 2025 (inserted under the guard).
        await allocated(pool, run25, T25[0], mentorA.professor_id);
        await allocated(pool, run25, T25[1], mentorA.professor_id);
        const windowId = await seedWindow(pool, {
          professorId: projectA.professor_id, year: 2026, type: 'Project', formType: 'FORM1' });
        for (const team of T26) {
          await seedProjectForm1(pool, { team, windowId, domain: 'Alpha' });
          await pool.query('UPDATE public.project_submission_form1 SET faculty_preferences = $2::jsonb WHERE team_id = $1',
            [team.id, JSON.stringify([{ professorId: mentorA.professor_id, rank: 1 }])]);
        }
        app = await startApp();
        const response = await app.request('POST', '/project-mentor/2026/execute', {
          token: signProfessorToken(projectA) });
        assert.equal(response.status, 201, JSON.stringify(response.body));
        assert.deepEqual(response.body.counts, { allocated: 2, waitlisted: 4 }, 'cap of 4 incl. 2 from session 2025');
        assert.equal(await load(mentorA.professor_id), 4);
        // Direct SQL cannot push the same professor past four after the app filled the slots.
        await rejectsAsCap(allocated(pool, run25, T25[2], mentorA.professor_id), 'direct fifth after app execute');
        assert.equal(await load(mentorA.professor_id), 4);
      });
    } finally {
      // Restore a possibly disabled trigger; never drop the migration-installed guard.
      await pool.query(`ALTER TABLE public.project_mentor_assignments ENABLE TRIGGER ${GUARD_NAME}`);
    }

    await t.test('the guard is still installed and enabled after the run', async () => {
      assert.deepEqual(await guardObjects(pool), GUARD_PRESENT);
      await wipe();
      for (let i = 0; i < 4; i += 1) await allocated(pool, run25, T25[i], 'PROTOZ');
      await rejectsAsCap(allocated(pool, run25, T25[4], 'PROTOZ'), 'fifth after run');
      await wipe();
    });
  } finally {
    try {
      await app?.close();
    } catch { /* ignore */ }
    try {
      await resetData();
    } finally {
      await pool.end();
    }
  }
});
