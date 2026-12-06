import fs from 'node:fs';
import { MAX_CERTIFICATE_SIZE } from './certificateStorage.js';

export const CERTIFICATE_UPLOAD_PEAK_BYTES = BigInt(MAX_CERTIFICATE_SIZE) * 2n;
export const GIBIBYTE = 1024n ** 3n;

const DEFAULTS = Object.freeze({
  quotaBytes: 5n * GIBIBYTE,
  minFreeBytes: 30n * GIBIBYTE,
  sampleIntervalMs: 30_000,
  maxSampleAgeMs: 60_000,
  orphanGraceMs: 7 * 24 * 60 * 60 * 1000,
});

export class CertificateCapacityError extends Error {
  constructor(code) {
    super(code);
    this.name = 'CertificateCapacityError';
    this.code = code;
  }
}

export function createCertificateStorageCapacityMiddleware({ capacity, releaseAdmission, retryAfterSeconds = 60 } = {}) {
  if (!capacity || typeof capacity.reserve !== 'function' || typeof releaseAdmission !== 'function')
    throw new TypeError('Capacity and upload-admission release handlers are required.');
  return async function certificateStorageCapacityAdmission(req, res, next) {
    try {
      req.certificateStorageReservation = await capacity.reserve();
      return next();
    } catch (error) {
      releaseAdmission(req);
      if (error instanceof CertificateCapacityError && error.code === 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED')
        return res.status(507).json({ code: error.code, error: 'Certificate storage quota is full.' });
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(503).json({ code: 'CERTIFICATE_STORAGE_UNAVAILABLE', error: 'Certificate storage is temporarily unavailable.' });
    }
  };
}

function readPositiveSafeInteger(environment, key, fallback) {
  const value = environment[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
    throw new Error(`${key} must be a positive integer.`);
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) throw new Error(`${key} must be a positive safe integer.`);
  return parsed;
}

function readByteSetting(environment, key, fallback) {
  const value = environment[key];
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
    throw new Error(`${key} must be a positive integer number of bytes.`);
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${key} exceeds the supported safe integer range.`);
  return parsed;
}

export function readCertificateCapacitySettings(environment = process.env) {
  const settings = {
    quotaBytes: readByteSetting(environment, 'SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES', DEFAULTS.quotaBytes),
    minFreeBytes: readByteSetting(environment, 'SMVDU_CERTIFICATE_STORAGE_MIN_FREE_BYTES', DEFAULTS.minFreeBytes),
    sampleIntervalMs: readPositiveSafeInteger(environment, 'SMVDU_CERTIFICATE_STORAGE_SAMPLE_INTERVAL_MS', DEFAULTS.sampleIntervalMs),
    maxSampleAgeMs: readPositiveSafeInteger(environment, 'SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS', DEFAULTS.maxSampleAgeMs),
    orphanGraceMs: readPositiveSafeInteger(environment, 'SMVDU_CERTIFICATE_STORAGE_ORPHAN_GRACE_MS', DEFAULTS.orphanGraceMs),
  };
  if (settings.quotaBytes < CERTIFICATE_UPLOAD_PEAK_BYTES)
    throw new Error('SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES must allow one maximum-size upload promotion.');
  if (settings.maxSampleAgeMs < settings.sampleIntervalMs)
    throw new Error('SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS must be at least the sample interval.');
  return Object.freeze(settings);
}

function byteCount(value) {
  if (typeof value === 'bigint') return value >= 0n ? value : null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value);
  return null;
}

function readStatfsCapacity(stats) {
  const blockSize = byteCount(stats?.bsize);
  const availableBlocks = byteCount(stats?.bavail ?? stats?.bfree);
  const totalBlocks = byteCount(stats?.blocks);
  if (blockSize === null || blockSize === 0n || availableBlocks === null || totalBlocks === null)
    throw new CertificateCapacityError('CAPACITY_MEASUREMENT_INVALID');
  return {
    availableBytes: blockSize * availableBlocks,
    totalBytes: blockSize * totalBlocks,
  };
}

function sumInventory(files) {
  let totalBytes = 0n;
  let stagingBytes = 0n;
  let objectBytes = 0n;
  for (const file of files) {
    const size = byteCount(file.size);
    if (size === null || (file.area !== 'staging' && file.area !== 'objects') || typeof file.name !== 'string')
      throw new CertificateCapacityError('STORAGE_INVENTORY_INVALID');
    totalBytes += size;
    if (file.area === 'staging') stagingBytes += size;
    else objectBytes += size;
  }
  return { totalBytes, stagingBytes, objectBytes };
}

function fileIdentity(area, name) {
  return `${area}/${name}`;
}

export function createCertificateStorageCapacity({
  storage,
  settings = readCertificateCapacitySettings(),
  filesystem = fs.promises,
  now = Date.now,
  schedule = setInterval,
  cancel = clearInterval,
  logger = console,
} = {}) {
  if (!storage || typeof storage.inspectFiles !== 'function')
    throw new TypeError('A certificate storage inventory provider is required.');

  let settledBytes = 0n;
  let observedStorage = { totalBytes: 0n, stagingBytes: 0n, objectBytes: 0n };
  let inventoryReady = false;
  let inventoryFailure = false;
  let inventoryRevision = 0;
  let initializationPromise;
  let inventoryPromise;
  let volumePromise;
  let monitorPromise;
  let monitorTimer;
  let shutdownPromise;
  let lifecycle = 'new';
  const pendingOperations = new Set();
  let lastSample = null;
  let lastInventoryAt = null;
  let committedGrowthBytes = 0n;
  let reservedBytes = 0n;
  let reservationSequence = 0;
  const reservations = new Map();
  const counters = {
    rejected: { concurrent: 0, quota: 0, volumeReserve: 0, unavailable: 0, rateLimit: 0, uploadError: 0 },
    cleanupFailures: 0,
    inventoryFailures: 0,
    capacityMeasurementFailures: 0,
  };

  function reportWarning(reason, details) {
    try { logger.warn?.('[CERTIFICATE_CAPACITY]', JSON.stringify({ event: reason, ...details })); } catch {}
  }

  function stoppedError() {
    const error = new CertificateCapacityError('CERTIFICATE_CAPACITY_MANAGER_STOPPED');
    error.message = 'Certificate capacity manager is stopping or stopped.';
    return error;
  }

  function trackOperation(operation, onSettled) {
    let tracked;
    tracked = operation.finally(() => {
      pendingOperations.delete(tracked);
      onSettled?.(tracked);
    });
    pendingOperations.add(tracked);
    // Startup intentionally has both a background owner and an awaitable
    // caller-facing promise. Attach a handler so an ignored start() result
    // cannot become an unhandled rejection; callers still receive rejection.
    tracked.catch(() => {});
    return tracked;
  }

  function rejectedAfterStop() {
    const rejected = Promise.reject(stoppedError());
    rejected.catch(() => {});
    return rejected;
  }

  async function inspectStorage() {
    if (inventoryPromise) return inventoryPromise;
    const operation = (async () => {
      try {
        const files = await storage.inspectFiles();
        const totals = sumInventory(files);
        observedStorage = totals;
        lastInventoryAt = now();
        inventoryFailure = false;
        inventoryRevision += 1;
        return { files, revision: inventoryRevision };
      } catch {
        counters.inventoryFailures += 1;
        inventoryFailure = true;
        inventoryRevision += 1;
        reportWarning('storage_inventory_failed');
        const error = new CertificateCapacityError('STORAGE_INVENTORY_UNAVAILABLE');
        error.inventoryRevision = inventoryRevision;
        throw error;
      } finally {
        // The public field is cleared by trackOperation after this operation
        // settles, so shutdown can drain the same promise callers are awaiting.
      }
    })();
    inventoryPromise = trackOperation(operation, tracked => {
      if (inventoryPromise === tracked) inventoryPromise = null;
    });
    return inventoryPromise;
  }

  async function inspectCurrentStorage() {
    let inspection = await inspectStorage();
    while (inspection.revision !== inventoryRevision) inspection = await inspectStorage();
    return inspection;
  }

  function inspectStorageAfterOutcome() {
    const inventoryBeforeOutcome = inventoryPromise;
    if (!inventoryBeforeOutcome) return inspectCurrentStorage();

    // A scan already in flight may reflect the filesystem before cleanup or
    // promotion finished. Let it settle, then obtain (or join) a scan that
    // necessarily starts after this finalization boundary.
    const operation = (async () => {
      await inventoryBeforeOutcome.catch(() => {});
      return inspectCurrentStorage();
    })();
    return trackOperation(operation);
  }

  function adjustSettledFromInventory(files, finishingReservation) {
    const activeFileIdentities = new Set();
    for (const reservation of reservations.values()) {
      if (!reservation.active || reservation === finishingReservation) continue;
      for (const identity of reservation.files) activeFileIdentities.add(identity);
    }
    let nextSettled = 0n;
    for (const file of files) {
      if (!activeFileIdentities.has(fileIdentity(file.area, file.name))) nextSettled += BigInt(file.size);
    }
    settledBytes = nextSettled;
    inventoryRevision += 1;
  }

  function releaseReconciledReservations(files) {
    let unresolvedRequiredObjects = false;
    for (const [id, reservation] of reservations) {
      if (!reservation.active) {
        if (reservation.requiredObjectKey &&
            !files.some(file => file.area === 'objects' && file.name === reservation.requiredObjectKey)) {
          unresolvedRequiredObjects = true;
          continue;
        }
        committedGrowthBytes += reservationFileBytes(reservation, files);
        reservation.finalized = true;
        reservations.delete(id);
        reservedBytes -= reservation.bytes;
      }
    }
    return unresolvedRequiredObjects;
  }

  function reservationFileBytes(reservation, files) {
    let totalBytes = 0n;
    for (const file of files) {
      if (reservation.files.has(fileIdentity(file.area, file.name))) totalBytes += BigInt(file.size);
    }
    return totalBytes;
  }

  async function refreshVolumeSample() {
    if (volumePromise) return volumePromise;
    // Only growth committed before this measurement began can be considered
    // reflected by the new free-space baseline. Growth finalized while the
    // asynchronous probe is running remains charged conservatively.
    const committedGrowthAtSampleStart = committedGrowthBytes;
    const operation = (async () => {
      try {
        const stats = await filesystem.statfs(storage.rootDirectory, { bigint: true });
        const capacity = readStatfsCapacity(stats);
        lastSample = { ...capacity, sampledAt: now() };
        committedGrowthBytes -= committedGrowthAtSampleStart;
        return lastSample;
      } catch (error) {
        counters.capacityMeasurementFailures += 1;
        reportWarning('volume_capacity_measurement_failed');
        if (error instanceof CertificateCapacityError) throw error;
        throw new CertificateCapacityError('CAPACITY_MEASUREMENT_UNAVAILABLE');
      } finally {
        // Cleared by trackOperation once the probe has fully settled.
      }
    })();
    volumePromise = trackOperation(operation, tracked => {
      if (volumePromise === tracked) volumePromise = null;
    });
    return volumePromise;
  }

  function initialize() {
    if (lifecycle === 'stopping' || lifecycle === 'stopped') return rejectedAfterStop();
    if (initializationPromise) return initializationPromise;
    if (inventoryReady && !inventoryFailure) return Promise.resolve();
    const operation = (async () => {
      let appliedRevision = inventoryRevision;
      try {
        inventoryReady = false;
        const inspection = await inspectCurrentStorage();
        const { files } = inspection;
        adjustSettledFromInventory(files, null);
        inventoryFailure = releaseReconciledReservations(files);
        appliedRevision = inventoryRevision;
        await refreshVolumeSample();
        if (inventoryRevision === appliedRevision) inventoryReady = true;
      } catch (error) {
        const failedRevision = error?.inventoryRevision ?? appliedRevision;
        if (failedRevision === inventoryRevision) inventoryReady = false;
        throw error;
      }
    })();
    initializationPromise = trackOperation(operation, tracked => {
      if (initializationPromise === tracked) initializationPromise = null;
    });
    return initializationPromise;
  }

  async function freshVolumeSample() {
    if (!lastSample || now() - lastSample.sampledAt > settings.maxSampleAgeMs)
      await refreshVolumeSample();
    if (!lastSample || now() - lastSample.sampledAt > settings.maxSampleAgeMs)
      throw new CertificateCapacityError('CAPACITY_MEASUREMENT_STALE');
    return lastSample;
  }

  function reserve() {
    if (lifecycle === 'stopping' || lifecycle === 'stopped') return rejectedAfterStop();
    const operation = (async () => {
      try {
        await initialize();
        if (lifecycle === 'stopping' || lifecycle === 'stopped') throw stoppedError();
        const sample = await freshVolumeSample();
        if (lifecycle === 'stopping' || lifecycle === 'stopped') throw stoppedError();
        if (inventoryFailure || !inventoryReady)
          throw new CertificateCapacityError('STORAGE_INVENTORY_UNAVAILABLE');
        if (settledBytes + reservedBytes + CERTIFICATE_UPLOAD_PEAK_BYTES > settings.quotaBytes)
          throw new CertificateCapacityError('CERTIFICATE_STORAGE_QUOTA_EXCEEDED');
        if (sample.availableBytes - reservedBytes - committedGrowthBytes - CERTIFICATE_UPLOAD_PEAK_BYTES < settings.minFreeBytes)
          throw new CertificateCapacityError('CERTIFICATE_VOLUME_RESERVE_REACHED');

        // There is intentionally no await between the comparisons and updates:
        // this is an atomic reservation within the single Node.js process.
        const reservation = {
          id: ++reservationSequence,
          bytes: CERTIFICATE_UPLOAD_PEAK_BYTES,
          active: true,
          files: new Set(),
        };
        reservations.set(reservation.id, reservation);
        reservedBytes += reservation.bytes;
        return reservation;
      } catch (error) {
        const reason = error instanceof CertificateCapacityError ? error.code : 'CAPACITY_MEASUREMENT_UNAVAILABLE';
        if (reason === 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED') counters.rejected.quota += 1;
        else if (reason === 'CERTIFICATE_VOLUME_RESERVE_REACHED') counters.rejected.volumeReserve += 1;
        else counters.rejected.unavailable += 1;
        if (!(error instanceof CertificateCapacityError)) reportWarning('capacity_admission_failed');
        throw error instanceof CertificateCapacityError ? error : new CertificateCapacityError(reason);
      }
    })();
    return trackOperation(operation);
  }

  function trackFile(reservation, area, name) {
    if (!reservation || !reservations.has(reservation.id) ||
        (area !== 'staging' && area !== 'objects') || typeof name !== 'string') return false;
    reservation.files.add(fileIdentity(area, name));
    return true;
  }

  function finish(reservation, { retainedObjectKey = null, expectedObjectKey = null } = {}) {
    if (!reservation) return false;
    if (!reservations.has(reservation.id)) return reservation.finalized === true;
    if (reservation.finalizationPromise) return reservation.finalizationPromise;
    if (lifecycle === 'stopping' || lifecycle === 'stopped') return Promise.resolve(false);
    const operation = (async () => {
      const requiredObjectKey = expectedObjectKey ?? retainedObjectKey;
      if (requiredObjectKey !== null) reservation.requiredObjectKey = requiredObjectKey;
      try {
        let inspection = await inspectStorageAfterOutcome();
        while (inspection.revision !== inventoryRevision) inspection = await inspectCurrentStorage();
        const { files } = inspection;
        const objectEntry = requiredObjectKey === null
          ? undefined
          : files.find(file => file.area === 'objects' && file.name === requiredObjectKey);
        if (expectedObjectKey !== null && !objectEntry) {
          reservation.active = false;
          inventoryFailure = true;
          inventoryRevision += 1;
          reportWarning('expected_certificate_object_missing_after_commit');
          return false;
        }
        if (retainedObjectKey !== null && !objectEntry) {
          reservation.active = false;
          inventoryFailure = true;
          inventoryRevision += 1;
          reportWarning('uncertain_certificate_object_missing');
          return false;
        }

        // Keep this reservation active until a post-outcome inventory has
        // completed, so an older monitor scan cannot reconcile it early.
        if (!reservations.has(reservation.id)) return reservation.finalized === true;
        adjustSettledFromInventory(files, reservation);
        committedGrowthBytes += reservationFileBytes(reservation, files);
        reservations.delete(reservation.id);
        reservedBytes -= reservation.bytes;
        reservation.finalized = true;
        if (requiredObjectKey !== null) delete reservation.requiredObjectKey;
        return true;
      } catch (error) {
        reservation.active = false;
        reservation.retained = true;
        const failedRevision = error?.inventoryRevision ?? inventoryRevision;
        if (failedRevision === inventoryRevision) {
          inventoryReady = false;
          inventoryFailure = true;
          inventoryRevision += 1;
        }
        return false;
      }
    })();
    const tracked = trackOperation(operation, settled => {
      if (reservation.finalizationPromise === settled) reservation.finalizationPromise = null;
    });
    reservation.finalizationPromise = tracked;
    return tracked;
  }

  function runMonitor() {
    if (lifecycle === 'stopping' || lifecycle === 'stopped') return Promise.resolve([]);
    if (monitorPromise) return monitorPromise;
    const operation = (async () => {
    const inventoryRevisionAtStart = inventoryRevision;
    const results = await Promise.allSettled([refreshVolumeSample(), inspectStorage()]);
    if (results[1].status === 'fulfilled') {
      const inspection = results[1].value;
      // A later scan or finalization may have committed newer inventory state
      // while this monitor waited for statfs. Do not apply its stale snapshot.
      if (inspection.revision === inventoryRevision && inspection.revision >= inventoryRevisionAtStart) {
        const { files } = inspection;
        adjustSettledFromInventory(files, null);
        // An inactive reservation is retained only when a prior inventory failed.
        // A fresh complete scan now accounts for all remaining bytes directly.
        inventoryFailure = releaseReconciledReservations(files);
        if (results[0].status === 'fulfilled') inventoryReady = true;
      }
    }
    const sample = lastSample;
    try {
      logger.info?.('[CERTIFICATE_CAPACITY]', JSON.stringify({
        event: 'capacity_sample',
        availableVolumeBytes: sample?.availableBytes.toString() ?? null,
        totalVolumeBytes: sample?.totalBytes.toString() ?? null,
        settledApplicationBytes: settledBytes.toString(),
        committedGrowthSinceSampleBytes: committedGrowthBytes.toString(),
        stagingBytes: observedStorage.stagingBytes.toString(),
        permanentObjectBytes: observedStorage.objectBytes.toString(),
        activeReservedBytes: reservedBytes.toString(),
        activeUploads: [...reservations.values()].filter(item => item.active).length,
        lastSampleAt: sample?.sampledAt ?? null,
        inventoryAt: lastInventoryAt,
        rejected: counters.rejected,
        cleanupFailures: counters.cleanupFailures,
        inventoryFailures: counters.inventoryFailures,
        capacityMeasurementFailures: counters.capacityMeasurementFailures,
      }));
    } catch {}
    return results;
    })();
    monitorPromise = trackOperation(operation, tracked => {
      if (monitorPromise === tracked) monitorPromise = null;
    });
    return monitorPromise;
  }

  function start() {
    if (lifecycle === 'stopping' || lifecycle === 'stopped') return rejectedAfterStop();
    lifecycle = 'running';
    if (!monitorTimer) {
      monitorTimer = schedule(() => {
        if (lifecycle !== 'running') return;
        void runMonitor().catch(() => {});
      }, settings.sampleIntervalMs);
      monitorTimer?.unref?.();
    }
    const readiness = initialize();
    readiness.catch(() => {});
    return readiness;
  }

  function stop() {
    if (shutdownPromise) return shutdownPromise;
    lifecycle = 'stopping';
    let timerCancellationError = null;
    if (monitorTimer) {
      try {
        cancel(monitorTimer);
        monitorTimer = null;
      } catch (error) {
        timerCancellationError = error;
      }
    }
    const shutdown = (async () => {
      // Drain until quiescent. An operation already in progress may have
      // started a tracked child operation before shutdown took effect.
      while (pendingOperations.size > 0) {
        await Promise.allSettled([...pendingOperations]);
      }
      if (timerCancellationError) throw new Error('Unable to confirm certificate capacity monitoring stopped.', { cause: timerCancellationError });
      lifecycle = 'stopped';
    })();
    shutdownPromise = shutdown;
    shutdown.then(
      () => {},
      () => {
        // Keep a failed cancellation retryable after this drain attempt has
        // settled; queued callbacks remain harmless while lifecycle is stopping.
        if (timerCancellationError && shutdownPromise === shutdown) shutdownPromise = null;
      },
    );
    shutdown.catch(() => {});
    return shutdown;
  }

  function recordRejection(reason) {
    if (Object.hasOwn(counters.rejected, reason)) counters.rejected[reason] += 1;
  }

  // context: { operation, reference, code, entryNumber }. Only opaque staging
  // ids / object keys are logged, never filesystem paths.
  function recordCleanupFailure(context = {}) {
    counters.cleanupFailures += 1;
    const details = {};
    for (const key of ['operation', 'reference', 'code', 'entryNumber']) {
      const value = context?.[key];
      if (typeof value === 'string' && value) details[key] = value.slice(0, 100);
    }
    reportWarning('certificate_cleanup_failed', details);
  }

  // True once stop() has begun. A reservation finished after that point could
  // not be inventoried; it is in-memory only and vanishes with the process.
  function isShuttingDown() {
    return lifecycle === 'stopping' || lifecycle === 'stopped';
  }

  function getMetrics() {
    return Object.freeze({
      availableVolumeBytes: lastSample?.availableBytes.toString() ?? null,
      totalVolumeBytes: lastSample?.totalBytes.toString() ?? null,
      settledApplicationBytes: settledBytes.toString(),
      committedGrowthSinceSampleBytes: committedGrowthBytes.toString(),
      stagingBytes: observedStorage.stagingBytes.toString(),
      permanentObjectBytes: observedStorage.objectBytes.toString(),
      activeReservedBytes: reservedBytes.toString(),
      activeUploads: [...reservations.values()].filter(item => item.active).length,
      lastSampleAt: lastSample?.sampledAt ?? null,
      inventoryAt: lastInventoryAt,
      inventoryReady: inventoryReady && !inventoryFailure,
      rejected: { ...counters.rejected },
      cleanupFailures: counters.cleanupFailures,
      inventoryFailures: counters.inventoryFailures,
      capacityMeasurementFailures: counters.capacityMeasurementFailures,
    });
  }

  return Object.freeze({
    settings,
    initialize,
    start,
    stop,
    reserve,
    finish,
    trackFile,
    recordRejection,
    recordCleanupFailure,
    isShuttingDown,
    runMonitor,
    getMetrics,
    get peakReservationBytes() { return CERTIFICATE_UPLOAD_PEAK_BYTES; },
  });
}
