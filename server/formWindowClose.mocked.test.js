/**
 * MOCKED tests (stubbed pool): statement shape and authorization of "Close Form Now" (task 4.12).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import http from 'node:http';
import { closeSubmissionWindow, registerProjectFormPublicationRoutes } from './projectFormPublication.js';

function stubPool({ windows = [{ submission_id: 5, year: 2026, form_type: 'FORM1', start_date: 'x', end_date: 'y', already_closed: false }],
  assignments = [{ '?column?': 1 }], auditPresent = true, auditFails = false } = {}) {
  const log = [];
  const client = {
    released: 0,
    async query(sql, params) {
      const text = String(sql).replace(/\s+/g, ' ').trim();
      log.push({ text, params });
      if (text.startsWith('SELECT submission.submission_id')) return { rows: windows };
      if (text.startsWith('SELECT 1 FROM public.professor_role_assignments')) return { rows: assignments };
      if (text.startsWith('UPDATE public.submission')) {
        return { rows: [{ id: 5, year: 2026, form_type: 'FORM1', start_date: 's', end_date: 'e' }] };
      }
      if (text.includes('to_regclass')) return { rows: [{ present: auditPresent }] };
      if (text.startsWith('INSERT INTO public.audit_logs') && auditFails) throw new Error('audit boom');
      return { rows: [] };
    },
    release() { this.released += 1; },
  };
  return { log, client, pool: { connect: async () => client } };
}
const args = { windowId: 5, professorId: 'P1', school: 'S', type: 'Internship', roleCode: 'INTERNSHIP_COORDINATOR', label: 'Internship', routeName: 'test' };
const texts = log => log.map(entry => entry.text);

test('MOCKED close: one transaction, FOR UPDATE lock, assignment check, single UPDATE with the designed dates', async () => {
  const { pool, log, client } = stubPool();
  const result = await closeSubmissionWindow(pool, args);
  assert.equal(result.status, 200);
  const sql = texts(log);
  assert.equal(sql[0], 'BEGIN');
  assert.match(sql[1], /FROM public\.submission submission JOIN public\.professor_login professor .* professor\.school = \$2 FOR UPDATE OF submission$/);
  assert.deepEqual(log[1].params, [5, 'S', 'Internship']);
  assert.match(sql[2], /role_code = \$4/);
  assert.deepEqual(log[2].params, ['P1', 'S', 2026, 'INTERNSHIP_COORDINATOR']);
  const update = sql.find(text => text.startsWith('UPDATE public.submission'));
  assert.match(update, /SET end_date = CURRENT_DATE - 1, start_date = LEAST\(start_date, CURRENT_DATE - 1\) WHERE submission_id = \$1/);
  assert.equal(sql.filter(text => /^UPDATE /.test(text)).length, 1);
  assert.ok(!sql.some(text => /publication/.test(text) && /^(UPDATE|DELETE|INSERT)/.test(text)), 'publication untouched');
  assert.ok(!sql.some(text => /^DELETE/.test(text)), 'nothing deleted');
  assert.equal(sql.at(-1), 'COMMIT');
  assert.ok(sql.some(text => text.startsWith('INSERT INTO public.audit_logs')));
  assert.equal(client.released, 1);
});

test('MOCKED close: unknown window rolls back with 404, no UPDATE', async () => {
  const { pool, log } = stubPool({ windows: [] });
  const result = await closeSubmissionWindow(pool, args);
  assert.equal(result.status, 404);
  assert.ok(!texts(log).some(text => text.startsWith('UPDATE')));
  assert.equal(texts(log).at(-1), 'ROLLBACK');
});

test('MOCKED close: no active assignment for the session gives 403 and no UPDATE', async () => {
  const { pool, log } = stubPool({ assignments: [] });
  const result = await closeSubmissionWindow(pool, args);
  assert.equal(result.status, 403);
  assert.ok(!texts(log).some(text => text.startsWith('UPDATE')));
});

test('MOCKED close: already closed gives 409 with alreadyClosed and no UPDATE', async () => {
  const { pool, log } = stubPool({ windows: [{ submission_id: 5, year: 2026, form_type: 'FORM1', already_closed: true }] });
  const result = await closeSubmissionWindow(pool, args);
  assert.equal(result.status, 409);
  assert.equal(result.body.alreadyClosed, true);
  assert.ok(!texts(log).some(text => text.startsWith('UPDATE')));
});

test('MOCKED close: absent audit_logs table skips the audit insert and still commits', async () => {
  const { pool, log } = stubPool({ auditPresent: false });
  const result = await closeSubmissionWindow(pool, args);
  assert.equal(result.status, 200);
  assert.ok(!texts(log).some(text => text.startsWith('INSERT INTO public.audit_logs')));
  assert.equal(texts(log).at(-1), 'COMMIT');
});

test('MOCKED close: a failing audit insert is rolled back to its savepoint and the close still commits', async () => {
  const { pool, log } = stubPool({ auditFails: true });
  const originalError = console.error;
  console.error = () => {};
  try {
    const result = await closeSubmissionWindow(pool, args);
    assert.equal(result.status, 200);
  } finally {
    console.error = originalError;
  }
  assert.ok(texts(log).includes('ROLLBACK TO SAVEPOINT close_window_audit'));
  assert.equal(texts(log).at(-1), 'COMMIT');
});

test('MOCKED Project close route: coordinator identity, role and id are validated before any query', async () => {
  const pool = { connect: async () => { throw new Error('must not connect'); } };
  let user;
  const app = express();
  registerProjectFormPublicationRoutes(app, { pool, requireAuth: (req, _res, next) => { req.user = user; next(); } });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const post = async id => (await fetch(`http://127.0.0.1:${server.address().port}/project-form/windows/${id}/close`, { method: 'POST' })).status;
  try {
    user = { role: 'student' };
    assert.equal(await post(1), 403);
    user = { role: 'professor', professorId: 'P', school: 'S', roles: ['INTERNSHIP_COORDINATOR'], permissions: ['MANAGE_PROJECT_FORMS'] };
    assert.equal(await post(1), 403);
    user = { role: 'professor', professorId: 'P', school: 'S', roles: ['PROJECT_COORDINATOR'], permissions: [] };
    assert.equal(await post(1), 403);
    user = { role: 'professor', professorId: 'P', school: 'S', roles: ['PROJECT_COORDINATOR'], permissions: ['MANAGE_PROJECT_FORMS'] };
    assert.equal(await post('abc'), 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});
