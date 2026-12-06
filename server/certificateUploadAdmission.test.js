import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import {
  acceptCertificateUploadAttempt,
  createCertificateUploadAdmission,
  createStudentCertificateUploadLimiter,
  readNonNegativeIntegerSetting,
  refundCertificateUploadAttempt,
  releaseCertificateUploadAdmission,
} from './certificateUploadAdmission.js';
import {
  createCertificateStorageCapacity,
  createCertificateStorageCapacityMiddleware,
} from './certificateStorageCapacity.js';

function response() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.status = code => { res.statusCode = code; return res; };
  res.json = body => { res.body = body; return res; };
  res.setHeader = (name, value) => { res.headers[name.toLowerCase()] = String(value); };
  return res;
}

function admit(middleware, req = {}) {
  const res = response();
  let admitted = false;
  middleware(req, res, () => { admitted = true; });
  return { req, res, get admitted() { return admitted; } };
}

const busyBody = { error: 'Certificate upload capacity is busy. Please retry shortly.' };

test('readNonNegativeIntegerSetting accepts 0 and positive integers only', () => {
  assert.equal(readNonNegativeIntegerSetting('Q', 5, {}), 5);
  assert.equal(readNonNegativeIntegerSetting('Q', 5, { Q: '0' }), 0);
  assert.equal(readNonNegativeIntegerSetting('Q', 5, { Q: '12' }), 12);
  for (const value of ['', '-1', '01', '1.5', 'abc', '9007199254740992'])
    assert.throws(() => readNonNegativeIntegerSetting('Q', 5, { Q: value }), /non-negative/);
});

test('a request arriving right after a completed upload is admitted immediately', () => {
  const middleware = createCertificateUploadAdmission({ maxConcurrent: 1, maxQueueLength: 0 });
  for (let round = 0; round < 10; round += 1) {
    const upload = admit(middleware);
    assert.equal(upload.admitted, true, `round ${round}`);
    assert.equal(releaseCertificateUploadAdmission(upload.req), true);
    assert.equal(middleware.activeCount, 0);
  }
});

test('cap N with N+1 concurrent uploads: the extra one waits and is admitted on release', () => {
  const middleware = createCertificateUploadAdmission({ maxConcurrent: 3, maxQueueLength: 2, queueTimeoutMs: 60_000 });
  const running = [admit(middleware), admit(middleware), admit(middleware)];
  const extra = admit(middleware);
  assert.equal(extra.admitted, false);
  assert.equal(extra.res.body, undefined, 'the waiting upload is not rejected');
  assert.equal(middleware.queuedCount, 1);
  releaseCertificateUploadAdmission(running[1].req);
  assert.equal(extra.admitted, true, 'the released slot is handed to the waiter synchronously');
  assert.equal(middleware.activeCount, 3);
  assert.equal(middleware.queuedCount, 0);
  for (const upload of [...running, extra]) releaseCertificateUploadAdmission(upload.req);
  assert.equal(middleware.activeCount, 0);
});

test('queue overflow returns the existing 503 contract', () => {
  const rejections = [];
  const middleware = createCertificateUploadAdmission({
    maxConcurrent: 1, maxQueueLength: 1, queueTimeoutMs: 60_000, onRejected: reason => rejections.push(reason),
  });
  const running = admit(middleware);
  const queued = admit(middleware);
  const overflow = admit(middleware);
  assert.equal(overflow.admitted, false);
  assert.equal(overflow.res.statusCode, 503);
  assert.equal(overflow.res.headers['retry-after'], '5');
  assert.deepEqual(overflow.res.body, busyBody);
  assert.deepEqual(rejections, ['concurrent']);
  releaseCertificateUploadAdmission(running.req);
  releaseCertificateUploadAdmission(queued.req);
  assert.equal(middleware.activeCount, 0);
});

test('a waiter that times out gets the 503 contract and never holds a slot', () => {
  const timers = [];
  const middleware = createCertificateUploadAdmission({
    maxConcurrent: 1, maxQueueLength: 3, queueTimeoutMs: 250,
    setTimeoutFn: (fn, ms) => { const timer = { fn, ms, cleared: false }; timers.push(timer); return timer; },
    clearTimeoutFn: timer => { if (timer) timer.cleared = true; },
  });
  const running = admit(middleware);
  const waiting = admit(middleware);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, 250);
  timers[0].fn();
  assert.equal(waiting.res.statusCode, 503);
  assert.deepEqual(waiting.res.body, busyBody);
  assert.equal(middleware.queuedCount, 0);
  releaseCertificateUploadAdmission(running.req);
  assert.equal(waiting.admitted, false, 'a timed-out waiter is not admitted later');
  assert.equal(middleware.activeCount, 0);
});

test('a client that disconnects while queued leaves the queue without taking a slot', () => {
  const middleware = createCertificateUploadAdmission({ maxConcurrent: 1, maxQueueLength: 2, queueTimeoutMs: 60_000 });
  const running = admit(middleware);
  const leaving = admit(middleware);
  const staying = admit(middleware);
  leaving.res.emit('close');
  assert.equal(middleware.queuedCount, 1);
  releaseCertificateUploadAdmission(running.req);
  assert.equal(leaving.admitted, false);
  assert.equal(staying.admitted, true);
  releaseCertificateUploadAdmission(staying.req);
  assert.equal(middleware.activeCount, 0);
});

test('property: random admit/release/timeout/abort sequences keep the cap, the queue bound and slot accounting', () => {
  // Deterministic LCG so a failure is reproducible from the printed seed.
  for (let seed = 1; seed <= 200; seed += 1) {
    let state = seed;
    const random = () => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648; };
    const maxConcurrent = 1 + Math.floor(random() * 4);
    const maxQueueLength = Math.floor(random() * 4);
    const timers = new Set();
    const middleware = createCertificateUploadAdmission({
      maxConcurrent, maxQueueLength, queueTimeoutMs: 1000,
      setTimeoutFn: fn => { const timer = { fn }; timers.add(timer); return timer; },
      clearTimeoutFn: timer => timers.delete(timer),
    });
    const uploads = [];
    for (let step = 0; step < 60; step += 1) {
      const choice = random();
      if (choice < 0.45) uploads.push(admit(middleware));
      else if (choice < 0.8) {
        const holders = uploads.filter(upload => upload.admitted && !upload.done);
        if (holders.length) {
          const holder = holders[Math.floor(random() * holders.length)];
          holder.done = true;
          releaseCertificateUploadAdmission(holder.req);
        }
      } else if (choice < 0.9 && timers.size) {
        const [timer] = timers;
        timers.delete(timer);
        timer.fn();
      } else {
        const waiting = uploads.filter(upload => !upload.admitted && upload.res.body === undefined && !upload.left);
        if (waiting.length) { waiting[0].left = true; waiting[0].res.emit('close'); }
      }
      const holding = uploads.filter(upload => upload.admitted && !upload.done).length;
      const waiting = uploads.filter(upload => !upload.admitted && upload.res.body === undefined && !upload.left).length;
      assert.ok(middleware.activeCount <= maxConcurrent, `seed ${seed}: cap exceeded`);
      assert.equal(middleware.activeCount, holding, `seed ${seed}: slot accounting`);
      assert.equal(middleware.queuedCount, waiting, `seed ${seed}: queue accounting`);
      assert.ok(middleware.queuedCount <= maxQueueLength, `seed ${seed}: queue bound exceeded`);
      if (middleware.queuedCount > 0) assert.equal(middleware.activeCount, maxConcurrent, `seed ${seed}: waiter while a slot is free`);
      for (const upload of uploads)
        if (upload.res.statusCode === 503) assert.deepEqual(upload.res.body, busyBody);
    }
    for (const upload of uploads) if (upload.admitted && !upload.done) releaseCertificateUploadAdmission(upload.req);
    assert.equal(middleware.activeCount, 0, `seed ${seed}: every slot released`);
  }
});

function limiterRequest(entryNumber = '24BCS001') {
  return { user: { entryNumber } };
}

function runLimiter(limiter, req = limiterRequest()) {
  const res = response();
  let passed = false;
  limiter(req, res, () => { passed = true; });
  return { req, res, passed };
}

test('only accepted uploads consume the per-student quota', () => {
  const limiter = createStudentCertificateUploadLimiter({ limit: 2, windowMs: 60_000, now: () => 1000 });
  for (let failure = 0; failure < 10; failure += 1) {
    const attempt = runLimiter(limiter);
    assert.equal(attempt.passed, true, 'failed uploads (validation, 409, 500) do not consume the quota');
    releaseCertificateUploadAdmission(attempt.req);
    attempt.req.certificateUploadAttempt.finish();
  }
  for (let accepted = 0; accepted < 2; accepted += 1) {
    const attempt = runLimiter(limiter);
    assert.equal(attempt.passed, true);
    assert.equal(acceptCertificateUploadAttempt(attempt.req), true);
    assert.equal(acceptCertificateUploadAttempt(attempt.req), false, 'acceptance is counted once');
  }
  const denied = runLimiter(limiter);
  assert.equal(denied.passed, false);
  assert.equal(denied.res.statusCode, 429);
  assert.equal(denied.res.headers['retry-after'], '60');
  assert.deepEqual(denied.res.body, { error: 'Too many certificate upload attempts. Please try again later.' });
  assert.equal(runLimiter(limiter, limiterRequest('24BCS002')).passed, true, 'students are independent');
});

test('in-flight uploads hold quota so parallel requests cannot exceed it, and give it back on failure', () => {
  const limiter = createStudentCertificateUploadLimiter({ limit: 2, windowMs: 60_000, now: () => 0 });
  const first = runLimiter(limiter);
  const second = runLimiter(limiter);
  assert.equal(runLimiter(limiter).passed, false, 'two uploads in flight fill a quota of two');
  second.req.certificateUploadAttempt.finish();
  assert.equal(runLimiter(limiter).passed, true, 'a failed in-flight upload gives its quota back');
  void first;
});

test('capacity rejections are refunded from the abuse guard; other failures count toward it', () => {
  const limiter = createStudentCertificateUploadLimiter({ limit: 1, abuseLimit: 3, windowMs: 60_000, now: () => 0 });
  for (let rejection = 0; rejection < 10; rejection += 1) {
    const attempt = runLimiter(limiter);
    assert.equal(attempt.passed, true, 'server-side capacity rejections are never held against the student');
    assert.equal(refundCertificateUploadAttempt(attempt.req), true);
  }
  for (let invalid = 0; invalid < 3; invalid += 1) {
    const attempt = runLimiter(limiter);
    assert.equal(attempt.passed, true);
    attempt.req.certificateUploadAttempt.finish();
  }
  assert.equal(runLimiter(limiter).res.statusCode, 429, 'repeated invalid uploads trip the abuse guard');
});

test('the quota window resets after windowMs', () => {
  let currentTime = 0;
  const limiter = createStudentCertificateUploadLimiter({ limit: 1, windowMs: 1000, now: () => currentTime });
  acceptCertificateUploadAttempt(runLimiter(limiter).req);
  assert.equal(runLimiter(limiter).passed, false);
  currentTime = 1000;
  assert.equal(runLimiter(limiter).passed, true);
});

test('a capacity rejection from the admission queue refunds the student attempt', () => {
  const limiter = createStudentCertificateUploadLimiter({ limit: 1, abuseLimit: 1, windowMs: 60_000, now: () => 0 });
  const middleware = createCertificateUploadAdmission({ maxConcurrent: 1, maxQueueLength: 0 });
  const holder = runLimiter(limiter, limiterRequest('HOLDER'));
  admit(middleware, holder.req);
  for (let retry = 0; retry < 5; retry += 1) {
    const attempt = runLimiter(limiter);
    assert.equal(attempt.passed, true, `retry ${retry} is not rate limited`);
    const upload = admit(middleware, attempt.req);
    assert.equal(upload.res.statusCode, 503);
  }
  releaseCertificateUploadAdmission(holder.req);
  const finalAttempt = runLimiter(limiter);
  admit(middleware, finalAttempt.req);
  acceptCertificateUploadAttempt(finalAttempt.req);
  releaseCertificateUploadAdmission(finalAttempt.req);
  assert.equal(runLimiter(limiter).res.statusCode, 429);
});

// ── Task 18 verification tests ──────────────────────────────────────────────

test('a disconnected waiter clears its timer, never gets a slot, and later releases follow FIFO order over live waiters', () => {
  const timers = [];
  const middleware = createCertificateUploadAdmission({
    maxConcurrent: 1, maxQueueLength: 3, queueTimeoutMs: 1000,
    setTimeoutFn: fn => { const timer = { fn, cleared: false }; timers.push(timer); return timer; },
    clearTimeoutFn: timer => { if (timer) timer.cleared = true; },
  });
  const running = admit(middleware);
  const first = admit(middleware);
  const second = admit(middleware);
  const third = admit(middleware);
  assert.equal(middleware.queuedCount, 3);
  second.res.emit('close');
  assert.equal(timers[1].cleared, true, 'the leaving waiter timer is cleared');
  assert.equal(timers[0].cleared, false);
  assert.equal(middleware.queuedCount, 2);
  assert.equal(middleware.activeCount, 1);
  timers[1].fn(); // a stray late timer callback must not reject or re-queue anything
  assert.equal(second.res.body, undefined);
  second.res.emit('close'); // duplicate close is a no-op
  assert.equal(middleware.queuedCount, 2);

  releaseCertificateUploadAdmission(running.req);
  assert.equal(first.admitted, true);
  assert.equal(second.admitted, false);
  assert.equal(third.admitted, false);
  assert.equal(timers[0].cleared, true, 'the admitted waiter timer is cleared');
  releaseCertificateUploadAdmission(first.req);
  assert.equal(second.admitted, false, 'the stale entry never receives the slot');
  assert.equal(third.admitted, true);
  releaseCertificateUploadAdmission(third.req);
  assert.equal(middleware.activeCount, 0);
  assert.equal(middleware.queuedCount, 0);
});

test('disconnect racing with the release that would have admitted it does not leak a slot', () => {
  for (const order of ['close-then-release', 'release-then-close']) {
    const refunds = [];
    const middleware = createCertificateUploadAdmission({ maxConcurrent: 1, maxQueueLength: 2, queueTimeoutMs: 60_000 });
    const running = admit(middleware);
    const racing = admit(middleware, { certificateUploadAttempt: { refund: () => refunds.push('refund'), finish: () => refunds.push('finish') } });
    if (order === 'close-then-release') {
      racing.res.emit('close');
      releaseCertificateUploadAdmission(running.req);
      assert.equal(racing.admitted, false, order);
      assert.equal(middleware.activeCount, 0, order);
      assert.deepEqual(refunds, ['refund'], order);
    } else {
      releaseCertificateUploadAdmission(running.req);
      assert.equal(racing.admitted, true, order);
      racing.res.emit('close'); // the response closing after admission is not a queue abort
      assert.equal(middleware.activeCount, 1, `${order}: the admitted upload still owns its slot`);
      assert.deepEqual(refunds, [], order);
      assert.equal(releaseCertificateUploadAdmission(racing.req), true);
      assert.equal(middleware.activeCount, 0, order);
    }
    assert.equal(middleware.queuedCount, 0, order);
  }
});

test('10 simultaneous uploads by one student: exactly 5 are accepted, the rest get the 429 contract', () => {
  const limiter = createStudentCertificateUploadLimiter({ limit: 5, windowMs: 15 * 60 * 1000, now: () => 0 });
  const attempts = Array.from({ length: 10 }, () => runLimiter(limiter));
  const passed = attempts.filter(attempt => attempt.passed);
  const denied = attempts.filter(attempt => !attempt.passed);
  assert.equal(passed.length, 5);
  assert.equal(denied.length, 5);
  for (const attempt of denied) {
    assert.equal(attempt.res.statusCode, 429);
    assert.deepEqual(attempt.res.body, { error: 'Too many certificate upload attempts. Please try again later.' });
  }
  for (const attempt of passed) assert.equal(acceptCertificateUploadAttempt(attempt.req), true);
  assert.equal(runLimiter(limiter).res.statusCode, 429, 'no sixth accepted upload inside the window');
});

test('after shutdown starts, queued uploads are resolved with 503 as the slot is handed on, and no slot leaks', async () => {
  const capacity = createCertificateStorageCapacity({ storage: { inspectFiles: async () => [] } });
  const capacityMiddleware = createCertificateStorageCapacityMiddleware({
    capacity,
    releaseAdmission: req => { refundCertificateUploadAttempt(req); return releaseCertificateUploadAdmission(req); },
  });
  const middleware = createCertificateUploadAdmission({ maxConcurrent: 1, maxQueueLength: 2, queueTimeoutMs: 60_000 });
  const limiter = createStudentCertificateUploadLimiter({ limit: 5, windowMs: 60_000, now: () => 0 });
  const submit = () => {
    const attempt = runLimiter(limiter);
    const res = attempt.res;
    const done = new Promise(resolve => {
      const json = res.json;
      res.json = body => { json(body); resolve(); return res; };
    });
    middleware(attempt.req, res, () => { capacityMiddleware(attempt.req, res, () => {}); });
    return { attempt, done };
  };
  // The upload already running when shutdown starts holds the only slot.
  const running = runLimiter(limiter);
  middleware(running.req, running.res, () => {});
  assert.equal(middleware.activeCount, 1);
  const queuedA = submit();
  const queuedB = submit();
  assert.equal(middleware.queuedCount, 2);

  await capacity.stop();
  assert.equal(capacity.isShuttingDown(), true);
  const fresh = submit();
  assert.equal(fresh.attempt.res.statusCode, 503, 'with the queue full a new admission is refused immediately');

  assert.equal(releaseCertificateUploadAdmission(running.req), true);
  await Promise.all([queuedA.done, queuedB.done]);
  for (const queued of [queuedA, queuedB]) {
    assert.equal(queued.attempt.res.statusCode, 503);
    assert.equal(queued.attempt.res.body.code, 'CERTIFICATE_STORAGE_UNAVAILABLE');
  }
  assert.equal(middleware.activeCount, 0);
  assert.equal(middleware.queuedCount, 0);
  assert.equal(capacity.getMetrics().cleanupFailures, 0);
});
