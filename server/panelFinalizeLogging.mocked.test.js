/**
 * MOCKED suite: project-panel-finalize-500, task 4, Property 3 (safe failure logs).
 * No database. A scripted pool throws pg-like errors inside the real finalize and
 * generate handlers, and the objects handed to console.error are inspected.
 * describePanelError is exercised through the routes (it is not exported).
 *
 * Run: node --test server/panelFinalizeLogging.mocked.test.js
 * **Validates: Requirements 2.2, 2.3**
 */
import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import express from 'express';
import { registerPanelManagementRoutes } from './panelManagement.js';

const ENTRY = '24SA001';

async function withApp(pool, work) {
  const app = express();
  app.use(express.json());
  const requireAuth = (req, res, next) => {
    const raw = req.headers['x-test-user'];
    if (!raw) return res.status(401).json({ error: 'Authentication required.' });
    req.user = JSON.parse(raw);
    return next();
  };
  registerPanelManagementRoutes(app, { pool, requireAuth, requireStudent: (req, res, next) => next() });
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, user, body) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-test-user': JSON.stringify(user) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  try {
    await work(call);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

const norm = sql => String(sql).replace(/\s+/g, ' ').trim();

function scriptedPool(handler) {
  const statements = [];
  const client = {
    query: async (sql, params) => {
      const text = norm(sql);
      statements.push(text);
      return (await handler(text, params)) ?? { rows: [] };
    },
    release() {},
  };
  const pool = {
    query: async sql => {
      if (/professor_role_assignments/.test(sql)) return { rows: [{ ok: 1 }] };
      throw new Error('unexpected pool query');
    },
    connect: async () => client,
  };
  return { pool, statements };
}

const coordinator = {
  role: 'professor', professorId: 'P1', school: 'S',
  roles: ['INTERNSHIP_COORDINATOR'], permissions: ['MANAGE_INTERNSHIP_PANELS'],
};

/** Run `work` with every console method recorded, then restore them. */
async function captureConsole(work) {
  const methods = ['log', 'info', 'warn', 'error', 'debug'];
  const originals = Object.fromEntries(methods.map(m => [m, console[m]]));
  const calls = [];
  for (const m of methods) console[m] = (...args) => { calls.push({ method: m, args }); };
  try {
    await work();
  } finally {
    for (const m of methods) console[m] = originals[m];
  }
  return calls;
}

function pgError(overrides = {}) {
  const error = new Error(
    `insert or update on table "notifications" violates foreign key constraint "fk_notification_student_recipient" for ${ENTRY}`);
  error.code = '23503';
  error.constraint = 'fk_notification_student_recipient';
  error.table = 'notifications';
  error.detail = `Key (recipient_student_entry_number)=(${ENTRY}) is not present in table "student_login".`;
  return Object.assign(error, overrides);
}

/** Throws `error` on the first statement after BEGIN (the panel advisory lock). */
const failAtLock = error => sql => {
  if (/pg_advisory_xact_lock/.test(sql)) throw error;
  return undefined;
};

const serialized = calls => JSON.stringify(calls.map(c => c.args.map(a => (a instanceof Error ? a.message : a))));

const ROUTES = [
  { label: 'finalize', method: 'POST', path: '/panel-management/internship/2026/finalize', body: undefined, status500: 'Failed to finalize panels and notify recipients.' },
  { label: 'generate', method: 'POST', path: '/panel-management/internship/2026/generate', body: { facultyIds: ['A', 'B'], facultyPerPanel: 2 }, status500: 'Failed to generate and save panels.' },
];

for (const route of ROUTES) {
  test(`MOCKED ${route.label}: catch block logs a safe object (code, constraint, table, column, masked message, no detail)`, async () => {
    const { pool } = scriptedPool(failAtLock(pgError()));
    let response;
    const calls = await captureConsole(async () => {
      await withApp(pool, async call => { response = await call(route.method, route.path, coordinator, route.body); });
    });
    assert.equal(response.status, 500);
    assert.equal(response.body.error, route.status500, 'response is unchanged');
    assert.ok(!JSON.stringify(response.body).includes(ENTRY));

    const labelled = calls.filter(c => c.method === 'error' && typeof c.args[0] === 'string' && c.args[0].includes(`/${route.label}]`));
    assert.equal(labelled.length, 1, 'exactly one failure log line');
    const [label, logged] = labelled[0].args;
    assert.equal(label, `[POST /panel-management/INTERNSHIP/2026/${route.label}]`);
    assert.equal(logged.code, '23503');
    assert.equal(logged.constraint, 'fk_notification_student_recipient');
    assert.equal(logged.table, 'notifications');
    assert.equal(logged.column, 'recipient_student_entry_number');
    assert.ok(!('detail' in logged), 'detail is not logged');
    assert.ok(logged.message.includes('***'), 'entry number masked in message');
    assert.ok(!serialized(calls).includes(ENTRY), 'entry number appears nowhere in the logs');
  });

  test(`MOCKED ${route.label}: a long message is truncated to 300 characters and still masked`, async () => {
    const long = `${'x'.repeat(290)} ${ENTRY} ${'y'.repeat(200)}`;
    const { pool } = scriptedPool(failAtLock(pgError({ message: `${ENTRY} ${long}` })));
    const calls = await captureConsole(async () => {
      await withApp(pool, async call => { await call(route.method, route.path, coordinator, route.body); });
    });
    const logged = calls.find(c => c.method === 'error' && typeof c.args[0] === 'string' && c.args[0].includes(`/${route.label}]`)).args[1];
    assert.ok(logged.message.length <= 300, `message length ${logged.message.length}`);
    assert.ok(logged.message.length > 0);
    assert.ok(!serialized(calls).includes(ENTRY));
  });

  test(`MOCKED ${route.label}: an error with no detail or constraint logs undefined fields without throwing`, async () => {
    const plain = new Error('connection terminated');
    const { pool } = scriptedPool(failAtLock(plain));
    let response;
    const calls = await captureConsole(async () => {
      await withApp(pool, async call => { response = await call(route.method, route.path, coordinator, route.body); });
    });
    assert.equal(response.status, 500);
    const logged = calls.find(c => c.method === 'error' && typeof c.args[0] === 'string' && c.args[0].includes(`/${route.label}]`)).args[1];
    assert.equal(logged.column, undefined);
    assert.equal(logged.code, undefined);
    assert.equal(logged.message, 'connection terminated');
  });
}

// ── 409 refusal path makes no console call ───────────────────────────────────

function refusalHandler({ snapshot, registered }) {
  return sql => {
    if (/^SELECT id, status FROM public.internship_panel_batches/.test(sql)) return { rows: [{ id: '5', status: 'DRAFT' }] };
    if (/FROM public.internship_panel_batches batch LEFT JOIN/.test(sql)) {
      return { rows: [{
        id: '5', session_year: '2026', status: 'DRAFT', faculty_per_panel: 2, max_faculty_per_panel: 3,
        project_team_allocation_enabled: false,
      }] };
    }
    if (/^SELECT id, panel_number, panel_name FROM public.internship_panels/.test(sql))
      return { rows: [{ id: '10', panel_number: 1, panel_name: 'Panel 1' }] };
    if (/FROM public.internship_panel_members member/.test(sql)) {
      return { rows: [
        { panel_id: '10', professor_id: 'A', member_order: 1, is_chair: true, name_of_professor: 'A' },
        { panel_id: '10', professor_id: 'B', member_order: 2, is_chair: false, name_of_professor: 'B' },
      ] };
    }
    if (/FROM public.internship_panel_students assignment/.test(sql))
      return { rows: snapshot.map((entry_number, i) => ({ panel_id: '10', entry_number, student_order: i + 1, name: 'S' })) };
    if (/^SELECT entry_number FROM public.internship_panel_students WHERE batch_id/.test(sql))
      return { rows: snapshot.map(entry_number => ({ entry_number })) };
    if (/FROM public.student_login WHERE upper\(btrim\(entry_number\)\) = ANY/.test(sql))
      return { rows: registered.map(entry_number => ({ entry_number })) };
    if (/^(BEGIN|ROLLBACK|COMMIT)$/.test(sql) || /pg_advisory_xact_lock/.test(sql)) return undefined;
    throw new Error(`unscripted statement: ${sql}`);
  };
}

test('MOCKED finalize: the 409 refusal for a missing student makes no console call and writes nothing', async () => {
  const { pool, statements } = scriptedPool(refusalHandler({ snapshot: [ENTRY, '24SA002'], registered: ['24SA002'] }));
  let response;
  const calls = await captureConsole(async () => {
    await withApp(pool, async call => {
      response = await call('POST', '/panel-management/internship/2026/finalize', coordinator);
    });
  });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.code, 'PANEL_STUDENTS_NOT_REGISTERED');
  assert.deepEqual(response.body.missingEntryNumbers, [ENTRY]);
  assert.deepEqual(calls, [], 'no console call of any kind on the refusal path');
  assert.ok(statements.includes('ROLLBACK'));
  assert.ok(!statements.includes('COMMIT'));
  assert.ok(!statements.some(s => /^(INSERT|UPDATE|DELETE)/.test(s)), 'no write statement ran');
  assert.ok(statements.some(s => /FOR KEY SHARE/.test(s)), 'student_login rows are key-share locked');
  assert.ok(statements.some(s => /student_login WHERE upper\(btrim\(/.test(s) && /FOR KEY SHARE/.test(s)),
    'the pre-check compares upper(btrim(...)) and key-share locks in one statement');
});

test('MOCKED finalize: an ambiguous student identity answers 409, makes no console call and writes nothing', async () => {
  // Two student_login rows differ only by case and both match the snapshot value.
  const { pool, statements } = scriptedPool(refusalHandler({
    snapshot: [ENTRY, '24SA002'], registered: ['24sa001', '24SA001', '24SA002'],
  }));
  let response;
  const calls = await captureConsole(async () => {
    await withApp(pool, async call => {
      response = await call('POST', '/panel-management/internship/2026/finalize', coordinator);
    });
  });
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.code, 'PANEL_STUDENT_IDENTITY_AMBIGUOUS');
  assert.deepEqual(response.body.ambiguousEntryNumbers, [ENTRY]);
  assert.deepEqual(calls, [], 'no console call of any kind on the refusal path');
  assert.ok(statements.includes('ROLLBACK'));
  assert.ok(!statements.includes('COMMIT'));
  assert.ok(!statements.some(s => /^(INSERT|UPDATE|DELETE)/.test(s)), 'no write statement ran');
});

test('MOCKED finalize: more than 20 missing students are all in the array and the message says "and N more"', async () => {
  const snapshot = Array.from({ length: 23 }, (_, i) => `24SA${String(i + 1).padStart(3, '0')}`);
  const { pool } = scriptedPool(refusalHandler({ snapshot, registered: [] }));
  let response;
  const calls = await captureConsole(async () => {
    await withApp(pool, async call => {
      response = await call('POST', '/panel-management/internship/2026/finalize', coordinator);
    });
  });
  assert.equal(response.status, 409);
  assert.deepEqual(response.body.missingEntryNumbers, [...snapshot].sort());
  assert.match(response.body.error, /and 3 more\. Regenerate or fix the draft before finalizing\.$/);
  assert.ok(!response.body.error.includes('24SA023'), 'only the first 20 are named in the text');
  assert.deepEqual(calls, []);
});
