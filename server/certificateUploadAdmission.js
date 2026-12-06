export function readPositiveIntegerSetting(name, defaultValue, environment = process.env) {
  const rawValue = environment[name];
  if (rawValue === undefined) return defaultValue;
  if (typeof rawValue !== 'string' || !/^[1-9]\d*$/.test(rawValue))
    throw new Error(`${name} must be a positive integer.`);
  const parsedValue = Number(rawValue);
  if (!Number.isSafeInteger(parsedValue))
    throw new Error(`${name} must be a positive safe integer.`);
  return parsedValue;
}

// A value of 0 is meaningful (for example "no waiting queue"), so it is
// accepted here in addition to positive integers.
export function readNonNegativeIntegerSetting(name, defaultValue, environment = process.env) {
  const rawValue = environment[name];
  if (rawValue === undefined) return defaultValue;
  if (typeof rawValue !== 'string' || !/^(0|[1-9]\d*)$/.test(rawValue))
    throw new Error(`${name} must be a non-negative integer.`);
  const parsedValue = Number(rawValue);
  if (!Number.isSafeInteger(parsedValue))
    throw new Error(`${name} must be a non-negative safe integer.`);
  return parsedValue;
}

export const DEFAULT_CERTIFICATE_UPLOAD_MAX_QUEUE = 5;
export const DEFAULT_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS = 5000;

// Concurrency cap with a bounded FIFO wait queue. An upload that finds all
// slots busy waits (at most maxQueueLength waiters, at most queueTimeoutMs
// each). The existing 503 "capacity is busy" contract is returned only when
// the queue is full or the wait times out. A released slot is handed directly
// to the oldest waiter, so back-to-back uploads cannot be starved by a request
// that happens to arrive between release and the next admission.
export function createCertificateUploadAdmission({
  maxConcurrent = 3,
  maxQueueLength = DEFAULT_CERTIFICATE_UPLOAD_MAX_QUEUE,
  queueTimeoutMs = DEFAULT_CERTIFICATE_UPLOAD_QUEUE_TIMEOUT_MS,
  retryAfterSeconds = 5,
  onRejected,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
} = {}) {
  if (!Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1)
    throw new TypeError('maxConcurrent must be a positive integer.');
  if (!Number.isSafeInteger(maxQueueLength) || maxQueueLength < 0)
    throw new TypeError('maxQueueLength must be a non-negative integer.');
  if (!Number.isSafeInteger(queueTimeoutMs) || queueTimeoutMs < 1)
    throw new TypeError('queueTimeoutMs must be a positive integer.');
  if (!Number.isSafeInteger(retryAfterSeconds) || retryAfterSeconds < 1)
    throw new TypeError('retryAfterSeconds must be a positive integer.');

  let activeCount = 0;
  const waiters = [];

  function reject(req, res) {
    try { onRejected?.('concurrent'); } catch {}
    // A capacity rejection is the server's fault: it must not consume the
    // student's upload allowance.
    try { req.certificateUploadAttempt?.refund?.(); } catch {}
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(503).json({ error: 'Certificate upload capacity is busy. Please retry shortly.' });
  }

  function grant(req) {
    let released = false;
    req.certificateUploadAdmission = {
      release() {
        if (released) return false;
        released = true;
        try { req.certificateUploadAttempt?.finish?.(); } catch {}
        const waiter = waiters.shift();
        if (waiter) {
          // Hand the slot over: activeCount is unchanged.
          waiter.admit();
        } else {
          activeCount -= 1;
        }
        return true;
      },
    };
  }

  const middleware = function certificateUploadAdmissionMiddleware(req, res, next) {
    if (activeCount < maxConcurrent) {
      activeCount += 1;
      grant(req);
      return next();
    }
    if (waiters.length >= maxQueueLength) return reject(req, res);

    const waiter = {
      timer: undefined,
      admit() {
        clearTimeoutFn(waiter.timer);
        res.removeListener?.('close', waiter.abort);
        grant(req);
        try { next(); } catch {}
      },
      abort() {
        const index = waiters.indexOf(waiter);
        if (index === -1) return;
        waiters.splice(index, 1);
        clearTimeoutFn(waiter.timer);
        try { req.certificateUploadAttempt?.refund?.(); } catch {}
      },
    };
    waiter.timer = setTimeoutFn(() => {
      const index = waiters.indexOf(waiter);
      if (index === -1) return;
      waiters.splice(index, 1);
      res.removeListener?.('close', waiter.abort);
      reject(req, res);
    }, queueTimeoutMs);
    waiter.timer?.unref?.();
    // Client gave up while waiting: leave the queue without taking a slot.
    res.once?.('close', waiter.abort);
    waiters.push(waiter);
  };

  Object.defineProperty(middleware, 'activeCount', { get: () => activeCount });
  Object.defineProperty(middleware, 'queuedCount', { get: () => waiters.length });
  return middleware;
}

export function releaseCertificateUploadAdmission(req) {
  return req?.certificateUploadAdmission?.release?.() ?? false;
}

// Marks the request's upload attempt as accepted (a successful certificate
// acceptance). Only accepted attempts consume the per-student upload quota.
export function acceptCertificateUploadAttempt(req) {
  return req?.certificateUploadAttempt?.accept?.() ?? false;
}

// Gives back the attempt-guard allowance for a request that failed because of
// server-side capacity (queue full, wait timeout, storage unavailable).
export function refundCertificateUploadAttempt(req) {
  return req?.certificateUploadAttempt?.refund?.() ?? false;
}

// Per-student upload quota.
//   limit      successful uploads per window (consumed only by accepted uploads)
//   abuseLimit attempts per window of any outcome except server-side capacity
//              rejections, a coarse guard against hammering the endpoint with
//              invalid uploads. Defaults to limit * 10.
// Uploads still in flight count against `limit` so that parallel requests
// cannot exceed it, but they are given back if the upload does not succeed.
export function createStudentCertificateUploadLimiter({
  limit = 5,
  abuseLimit = limit * 10,
  windowMs = 15 * 60 * 1000,
  now = Date.now,
  onRejected,
} = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1)
    throw new TypeError('limit must be a positive integer.');
  if (!Number.isSafeInteger(abuseLimit) || abuseLimit < limit)
    throw new TypeError('abuseLimit must be an integer no smaller than limit.');
  if (!Number.isSafeInteger(windowMs) || windowMs < 1)
    throw new TypeError('windowMs must be a positive integer.');

  const recordsByStudent = new Map();
  let nextCleanupAt = 0;

  const middleware = function studentCertificateUploadLimiter(req, res, next) {
    const studentId = typeof req.user?.entryNumber === 'string' ? req.user.entryNumber.trim() : '';
    if (!studentId) return res.status(403).json({ error: 'Authenticated student identity is incomplete.' });

    const currentTime = now();
    if (currentTime >= nextCleanupAt) {
      for (const [key, value] of recordsByStudent) {
        if (value.resetAt <= currentTime && value.inFlight === 0) recordsByStudent.delete(key);
      }
      nextCleanupAt = currentTime + Math.min(windowMs, 60_000);
    }

    let record = recordsByStudent.get(studentId);
    if (!record) {
      record = { successes: 0, attempts: 0, inFlight: 0, resetAt: currentTime + windowMs };
      recordsByStudent.set(studentId, record);
    } else if (record.resetAt <= currentTime) {
      record.successes = 0;
      record.attempts = 0;
      record.resetAt = currentTime + windowMs;
    }

    if (record.successes + record.inFlight >= limit || record.attempts >= abuseLimit) {
      try { onRejected?.('rateLimit'); } catch {}
      const retryAfterSeconds = Math.max(1, Math.ceil((record.resetAt - currentTime) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({ error: 'Too many certificate upload attempts. Please try again later.' });
    }

    record.attempts += 1;
    record.inFlight += 1;
    const windowResetAt = record.resetAt;
    let settled = false;
    req.certificateUploadAttempt = {
      // Successful acceptance: the only outcome that consumes the quota.
      accept() {
        if (settled) return false;
        settled = true;
        record.inFlight -= 1;
        if (record.resetAt === windowResetAt) record.successes += 1;
        return true;
      },
      // Request is over without being accepted: nothing consumed from `limit`.
      finish() {
        if (settled) return false;
        settled = true;
        record.inFlight -= 1;
        return true;
      },
      // Server-side capacity rejection: also give back the abuse-guard count.
      refund() {
        if (settled) return false;
        if (record.resetAt === windowResetAt && record.attempts > 0) record.attempts -= 1;
        return this.finish();
      },
    };
    return next();
  };

  middleware.reset = () => recordsByStudent.clear();
  return middleware;
}
