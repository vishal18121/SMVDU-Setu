import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CERTIFICATE_UPLOAD_PEAK_BYTES,
  GIBIBYTE,
  CertificateCapacityError,
  createCertificateStorageCapacity,
  createCertificateStorageCapacityMiddleware,
  readCertificateCapacitySettings,
} from './certificateStorageCapacity.js';

function settings(overrides = {}) {
  return {
    quotaBytes: 100n * 1024n * 1024n,
    minFreeBytes: 1n,
    sampleIntervalMs: 30_000,
    maxSampleAgeMs: 60_000,
    orphanGraceMs: 7 * 24 * 60 * 60 * 1000,
    ...overrides,
  };
}

function fixture({ files = [], freeBytes = 100n * GIBIBYTE, inventoryError = null, statfsError = null, now = () => 10_000, settings: config = settings() } = {}) {
  let inventoryCalls = 0;
  let statfsCalls = 0;
  let currentFiles = [...files];
  let currentFreeBytes = freeBytes;
  const storage = {
    rootDirectory: 'synthetic-private-root',
    async inspectFiles() {
      inventoryCalls += 1;
      if (inventoryError) throw inventoryError;
      return [...currentFiles];
    },
  };
  const filesystem = {
    async statfs() {
      statfsCalls += 1;
      if (statfsError) throw statfsError;
      return { bsize: 1n, bavail: currentFreeBytes, blocks: 200n * GIBIBYTE };
    },
  };
  const manager = createCertificateStorageCapacity({
    storage, settings: config, filesystem, now, schedule: () => ({ unref() {} }), cancel() {}, logger: {},
  });
  return {
    manager,
    storage,
    setFiles(value) { currentFiles = [...value]; },
    setFreeBytes(value) { currentFreeBytes = value; },
    setInventoryError(value) { inventoryError = value; },
    get inventoryCalls() { return inventoryCalls; },
    get statfsCalls() { return statfsCalls; },
  };
}

test('uses the pilot defaults and validates capacity configuration', () => {
  const defaults = readCertificateCapacitySettings({});
  assert.equal(defaults.quotaBytes, 5n * GIBIBYTE);
  assert.equal(defaults.minFreeBytes, 30n * GIBIBYTE);
  assert.equal(defaults.sampleIntervalMs, 30_000);
  assert.equal(defaults.maxSampleAgeMs, 60_000);
  assert.equal(defaults.orphanGraceMs, 7 * 24 * 60 * 60 * 1000);
  for (const value of ['', '0', '-1', '1.5', 'unsafe']) {
    assert.throws(() => readCertificateCapacitySettings({ SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES: value }));
  }
  assert.throws(() => readCertificateCapacitySettings({
    SMVDU_CERTIFICATE_STORAGE_SAMPLE_INTERVAL_MS: '60001',
    SMVDU_CERTIFICATE_STORAGE_MAX_SAMPLE_AGE_MS: '60000',
  }), /at least the sample interval/i);
  assert.throws(() => readCertificateCapacitySettings({ SMVDU_CERTIFICATE_STORAGE_QUOTA_BYTES: '1' }), /one maximum-size upload/i);
});

test('reserves 20 MiB per request and 60 MiB for three simultaneous uploads', async () => {
  const { manager } = fixture();
  await manager.initialize();
  const reservations = await Promise.all([manager.reserve(), manager.reserve(), manager.reserve()]);
  assert.equal(CERTIFICATE_UPLOAD_PEAK_BYTES, 20n * 1024n * 1024n);
  assert.equal(manager.getMetrics().activeReservedBytes, String(60n * 1024n * 1024n));
  assert.equal(manager.getMetrics().activeUploads, 3);
  for (const reservation of reservations) assert.equal(await manager.finish(reservation, {}), true);
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
  assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '0',
    'confirmed cleanup with no remaining files releases reservations without adding volume growth');
});

test('atomically rejects concurrent reservations at the application quota boundary', async () => {
  const { manager } = fixture({ settings: settings({ quotaBytes: 40n * 1024n * 1024n }) });
  await manager.initialize();
  const attempts = await Promise.allSettled([manager.reserve(), manager.reserve(), manager.reserve()]);
  assert.equal(attempts.filter(item => item.status === 'fulfilled').length, 2);
  assert.equal(attempts.filter(item => item.status === 'rejected' && item.reason.code === 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED').length, 1);
  for (const item of attempts) if (item.status === 'fulfilled') await manager.finish(item.value, {});
  assert.equal(manager.getMetrics().rejected.quota, 1);
});

test('inventory occupancy is included in the application quota', async () => {
  const { manager } = fixture({
    files: [{ area: 'objects', name: 'existing-object', size: 30n * 1024n * 1024n }],
    settings: settings({ quotaBytes: 40n * 1024n * 1024n }),
  });
  await manager.initialize();
  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED');
  assert.equal(manager.getMetrics().settledApplicationBytes, String(30n * 1024n * 1024n));
});

test('enforces the minimum volume free-space reserve', async () => {
  const { manager } = fixture({
    freeBytes: 30n * 1024n * 1024n,
    settings: settings({ minFreeBytes: 11n * 1024n * 1024n }),
  });
  await manager.initialize();
  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_VOLUME_RESERVE_REACHED');
  assert.equal(manager.getMetrics().rejected.volumeReserve, 1);
});

test('committed upload growth is charged against the sampled volume reserve', async () => {
  const mib = 1024n * 1024n;
  const { manager, setFiles } = fixture({
    freeBytes: 30n * mib,
    settings: settings({ minFreeBytes: 10n * mib }),
  });
  await manager.initialize();

  const reservation = await manager.reserve();
  manager.trackFile(reservation, 'objects', 'ten-megabyte-object');
  setFiles([{ area: 'objects', name: 'ten-megabyte-object', size: 10n * mib }]);
  assert.equal(await manager.finish(reservation, { expectedObjectKey: 'ten-megabyte-object' }), true);
  assert.equal(manager.getMetrics().settledApplicationBytes, String(10n * mib));
  assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(10n * mib));
  assert.equal(manager.getMetrics().activeReservedBytes, '0');

  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_VOLUME_RESERVE_REACHED');
  assert.equal(manager.getMetrics().rejected.volumeReserve, 1);
});

test('multiple completed uploads remain charged until a refreshed statfs baseline reflects them once', async () => {
  const mib = 1024n * 1024n;
  const { manager, setFiles, setFreeBytes } = fixture({
    freeBytes: 50n * mib,
    settings: settings({ minFreeBytes: 10n * mib }),
  });
  await manager.initialize();

  const files = [];
  for (let index = 1; index <= 3; index += 1) {
    const key = `object-${index}`;
    const reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', key);
    files.push({ area: 'objects', name: key, size: 10n * mib });
    setFiles(files);
    assert.equal(await manager.finish(reservation, { expectedObjectKey: key }), true);
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(BigInt(index) * 10n * mib));
  }

  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_VOLUME_RESERVE_REACHED');
  setFreeBytes(20n * mib);
  await manager.runMonitor();
  assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '0',
    'a successful sample taken after the completed uploads rebases their volume charge');
  assert.equal(manager.getMetrics().settledApplicationBytes, String(30n * mib));
  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_VOLUME_RESERVE_REACHED',
    'the refreshed free-space value already includes the three objects and is not charged twice');
  await manager.stop();
});

test('different reservations remain protected while a volume measurement is pending', async () => {
  const measurement = deferred();
  const measurementStarted = deferred();
  const monitorInventory = deferred();
  const monitorInventoryStarted = deferred();
  const firstVerification = deferred();
  const firstVerificationStarted = deferred();
  const secondVerification = deferred();
  const secondVerificationStarted = deferred();
  const firstBytes = 10n * 1024n * 1024n;
  const secondBytes = 10n * 1024n * 1024n;
  let currentFiles = [];
  let inventoryCalls = 0;
  let statfsCalls = 0;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryCalls += 1;
        const snapshot = [...currentFiles];
        if (inventoryCalls === 2) {
          monitorInventoryStarted.resolve();
          return monitorInventory.promise.then(() => snapshot);
        }
        if (inventoryCalls === 3) {
          firstVerificationStarted.resolve();
          return firstVerification.promise.then(() => snapshot);
        }
        if (inventoryCalls === 4) {
          secondVerificationStarted.resolve();
          return secondVerification.promise.then(() => snapshot);
        }
        return Promise.resolve(snapshot);
      },
    },
    settings: settings({ quotaBytes: 40n * 1024n * 1024n }),
    filesystem: {
      statfs() {
        statfsCalls += 1;
        if (statfsCalls === 2) {
          measurementStarted.resolve();
          return measurement.promise;
        }
        return Promise.resolve({ bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE });
      },
    },
    schedule: () => ({ unref() {} }),
    cancel() {},
    logger: {},
  });

  let monitor;
  let firstFinalization;
  let secondFinalization;
  let firstReservation;
  let secondReservation;
  const postMonitorReservations = [];
  try {
    await manager.start();
    firstReservation = await manager.reserve();
    secondReservation = await manager.reserve();
    manager.trackFile(firstReservation, 'objects', 'first-object');
    manager.trackFile(secondReservation, 'objects', 'second-object');

    monitor = manager.runMonitor();
    await Promise.all([measurementStarted.promise, monitorInventoryStarted.promise]);
    currentFiles = [
      { area: 'objects', name: 'first-object', size: firstBytes },
      { area: 'objects', name: 'second-object', size: secondBytes },
    ];

    firstFinalization = manager.finish(firstReservation, { expectedObjectKey: 'first-object' });
    monitorInventory.resolve();
    await firstVerificationStarted.promise;
    secondFinalization = manager.finish(secondReservation, { expectedObjectKey: 'second-object' });
    assert.equal(manager.getMetrics().activeReservedBytes, String(2n * CERTIFICATE_UPLOAD_PEAK_BYTES),
      'both reservations remain held while their post-outcome verification is pending');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '0');

    firstVerification.resolve();
    assert.equal(await firstFinalization, true);
    await secondVerificationStarted.promise;
    assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES),
      'the first reservation settles once while the second remains protected');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(firstBytes));
    assert.equal(manager.getMetrics().settledApplicationBytes, String(firstBytes));

    secondVerification.resolve();
    assert.equal(await secondFinalization, true);
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(firstBytes + secondBytes));
    assert.equal(manager.getMetrics().settledApplicationBytes, String(firstBytes + secondBytes));
    assert.equal(await manager.finish(firstReservation, { expectedObjectKey: 'first-object' }), true);
    assert.equal(await manager.finish(secondReservation, { expectedObjectKey: 'second-object' }), true);
    assert.equal(manager.getMetrics().activeReservedBytes, '0', 'repeated finalization releases neither reservation twice');

    measurement.resolve({ bsize: 1n, bavail: 100n * GIBIBYTE - firstBytes - secondBytes, blocks: 200n * GIBIBYTE });
    await monitor;
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(firstBytes + secondBytes),
      'growth committed after the measurement started remains charged conservatively');
    assert.equal(manager.getMetrics().settledApplicationBytes, String(firstBytes + secondBytes),
      'monitor completion must not replace newer settled inventory with its older snapshot');
    postMonitorReservations.push(await manager.reserve());
    await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED',
      'admission uses the preserved settled usage after the stale monitor snapshot is rejected');
  } finally {
    monitorInventory.resolve();
    firstVerification.resolve();
    secondVerification.resolve();
    measurement.resolve({ bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE });
    await Promise.allSettled([monitor, firstFinalization, secondFinalization].filter(Boolean));
    for (const reservation of postMonitorReservations)
      await manager.finish(reservation, {});
    await manager.stop();
  }
});

test('monitor applies fresh inventory when no newer inventory revision exists', async () => {
  const { manager, setFiles } = fixture();
  try {
    await manager.initialize();
    setFiles([{ area: 'objects', name: 'monitor-discovered-object', size: 4096n }]);
    await manager.runMonitor();
    assert.equal(manager.getMetrics().settledApplicationBytes, '4096');
    assert.equal(manager.getMetrics().permanentObjectBytes, '4096');
  } finally {
    await manager.stop();
  }
});

test('refreshes stale volume samples once for concurrent reservations', async () => {
  let clock = 1_000;
  let finishProbe;
  let probes = 0;
  const storage = { rootDirectory: 'synthetic', async inspectFiles() { return []; } };
  const filesystem = {
    async statfs() {
      probes += 1;
      if (probes === 2) await new Promise(resolve => { finishProbe = resolve; });
      return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE };
    },
  };
  const manager = createCertificateStorageCapacity({
    storage, settings: settings({ maxSampleAgeMs: 100 }), filesystem,
    now: () => clock, schedule: () => ({ unref() {} }), cancel() {}, logger: {},
  });
  await manager.initialize();
  clock += 101;
  const first = manager.reserve();
  const second = manager.reserve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(probes, 2, 'both requests share one stale-sample refresh');
  finishProbe();
  const reservations = await Promise.all([first, second]);
  for (const reservation of reservations) await manager.finish(reservation, {});
});

test('fails closed on failed or invalid statfs measurements', async t => {
  await t.test('measurement error', async () => {
    let calls = 0;
    const storage = { rootDirectory: 'synthetic', async inspectFiles() { return []; } };
    const filesystem = { async statfs() { calls += 1; throw Object.assign(new Error('hidden'), { code: 'EIO' }); } };
    const manager = createCertificateStorageCapacity({ storage, settings: settings(), filesystem, logger: {} });
    await assert.rejects(manager.reserve(), CertificateCapacityError);
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
    assert.ok(calls >= 1);
  });
  await t.test('invalid measurement', async () => {
    const { manager } = fixture({ freeBytes: -1n });
    await assert.rejects(manager.reserve(), error => error.code === 'CAPACITY_MEASUREMENT_INVALID');
    assert.equal(manager.getMetrics().activeUploads, 0);
  });
});

test('fails closed when startup inventory is incomplete', async () => {
  const { manager } = fixture({ inventoryError: new Error('private path unavailable') });
  await assert.rejects(manager.reserve(), error => error.code === 'STORAGE_INVENTORY_UNAVAILABLE');
  assert.equal(manager.getMetrics().inventoryReady, false);
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
});

test('startup inventory rebuilds settled staging and object usage', async () => {
  const { manager } = fixture({ files: [
    { area: 'staging', name: 'old.part', size: 123n },
    { area: 'objects', name: 'opaque-key', size: 456n },
  ] });
  await manager.initialize();
  const metrics = manager.getMetrics();
  assert.equal(metrics.settledApplicationBytes, '579');
  assert.equal(metrics.stagingBytes, '123');
  assert.equal(metrics.permanentObjectBytes, '456');
});

test('monitoring uses an unreferenced timer and stops it cleanly', async () => {
  let scheduled;
  let cancelled;
  let unreferenced = false;
  const timer = { unref() { unreferenced = true; } };
  const { storage } = fixture();
  const manager = createCertificateStorageCapacity({
    storage,
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule(callback) { scheduled = callback; return timer; },
    cancel(handle) { cancelled = handle; },
    logger: {},
  });
  await manager.start();
  assert.equal(typeof scheduled, 'function');
  assert.equal(unreferenced, true);
  await manager.stop();
  assert.equal(cancelled, timer);
});

test('successful and verified ambiguous commits convert reservations into settled object bytes', async t => {
  await t.test('successful commit verifies the object and settles actual size', async () => {
    const { manager, setFiles } = fixture();
    await manager.initialize();
    const reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', 'committed-key');
    setFiles([{ area: 'objects', name: 'committed-key', size: 777n }]);
    assert.equal(await manager.finish(reservation, { expectedObjectKey: 'committed-key' }), true);
    assert.equal(manager.getMetrics().settledApplicationBytes, '777');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
  });
  await t.test('ambiguous commit retains the object in settled usage', async () => {
    const { manager, setFiles } = fixture();
    await manager.initialize();
    const reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', 'uncertain-key');
    setFiles([{ area: 'objects', name: 'uncertain-key', size: 999n }]);
    assert.equal(await manager.finish(reservation, { retainedObjectKey: 'uncertain-key' }), true);
    assert.equal(manager.getMetrics().settledApplicationBytes, '999');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '999',
      'ambiguous retained object is charged at its measured size');
    await manager.runMonitor();
    assert.equal(manager.getMetrics().settledApplicationBytes, '999', 'subsequent inventory does not count the object twice');
  });
  await t.test('missing ambiguous object keeps the reservation until a later inventory finds it', async () => {
    const { manager, setFiles, setFreeBytes } = fixture();
    await manager.initialize();
    const reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', 'uncertain-key');
    assert.equal(await manager.finish(reservation, { retainedObjectKey: 'uncertain-key' }), false);
    assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));
    assert.equal(manager.getMetrics().inventoryReady, false);

    setFiles([{ area: 'objects', name: 'uncertain-key', size: 999n }]);
    setFreeBytes(100n * GIBIBYTE - 999n);
    await manager.runMonitor();
    assert.equal(manager.getMetrics().settledApplicationBytes, '999');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '999',
      'later inventory converts the held reservation to measured retained growth');
    assert.equal(manager.getMetrics().inventoryReady, true);
  });
  await t.test('inventory failure during ambiguous finalization retains capacity until verified', async () => {
    const { manager, setFiles, setInventoryError } = fixture();
    await manager.initialize();
    const reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', 'uncertain-key');
    setFiles([{ area: 'objects', name: 'uncertain-key', size: 999n }]);
    setInventoryError(new Error('synthetic inventory failure'));
    assert.equal(await manager.finish(reservation, { retainedObjectKey: 'uncertain-key' }), false);
    assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));
    assert.equal(manager.getMetrics().inventoryReady, false);

    setInventoryError(null);
    await manager.initialize();
    assert.equal(manager.getMetrics().settledApplicationBytes, '999');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
    assert.equal(manager.getMetrics().inventoryReady, true);
  });
  await t.test('repeated finalization cannot release another request reservation', async () => {
    const { manager, setFiles } = fixture();
    await manager.initialize();
    const first = await manager.reserve();
    const second = await manager.reserve();
    manager.trackFile(first, 'objects', 'first-key');
    setFiles([{ area: 'objects', name: 'first-key', size: 999n }]);

    assert.equal(await manager.finish(first, { retainedObjectKey: 'first-key' }), true);
    assert.equal(await manager.finish(first, { retainedObjectKey: 'first-key' }), true,
      're-finalizing the same completed reservation is idempotently successful');
    assert.equal(manager.getMetrics().settledApplicationBytes, '999');
    assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));
    assert.equal(manager.getMetrics().activeUploads, 1);

    assert.equal(await manager.finish(second, {}), true);
    assert.equal(manager.getMetrics().settledApplicationBytes, '999');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
  });
});

test('failed cleanup retains the full reservation until a successful inventory accounts for leftovers', async () => {
  const { manager, setFiles, setFreeBytes, setInventoryError } = fixture();
  await manager.initialize();
  const reservation = await manager.reserve();
  manager.trackFile(reservation, 'staging', 'leftover.part');
  setInventoryError(new Error('synthetic inventory failure'));
  assert.equal(await manager.finish(reservation, {}), false);
  assert.equal(manager.getMetrics().activeUploads, 0);
  assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));

  // A later complete inventory counts the orphaned bytes as settled usage
  // before releasing the retained reservation.
  setInventoryError(null);
  setFiles([{ area: 'staging', name: 'leftover.part', size: 2048n }]);
  setFreeBytes(100n * GIBIBYTE - 2048n);
  await manager.runMonitor();
  assert.equal(manager.getMetrics().settledApplicationBytes, '2048');
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
  assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, '2048',
    'reconciliation accounts for the measured leftover staging file');
});

test('capacity admission maps quota and unavailable conditions and releases concurrency on rejection', async t => {
  await t.test('quota', async () => {
    let releases = 0;
    const middleware = createCertificateStorageCapacityMiddleware({
      capacity: { async reserve() { throw new CertificateCapacityError('CERTIFICATE_STORAGE_QUOTA_EXCEEDED'); } },
      releaseAdmission() { releases += 1; },
    });
    const response = responseRecorder();
    await middleware({}, response, () => assert.fail('rejected request must not proceed'));
    assert.equal(response.statusCode, 507);
    assert.deepEqual(response.body, { code: 'CERTIFICATE_STORAGE_QUOTA_EXCEEDED', error: 'Certificate storage quota is full.' });
    assert.equal(releases, 1);
  });
  await t.test('measurement unavailable', async () => {
    let releases = 0;
    const middleware = createCertificateStorageCapacityMiddleware({
      capacity: { async reserve() { throw new CertificateCapacityError('CAPACITY_MEASUREMENT_UNAVAILABLE'); } },
      releaseAdmission() { releases += 1; },
    });
    const response = responseRecorder();
    await middleware({}, response, () => assert.fail('rejected request must not proceed'));
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['retry-after'], '60');
    assert.equal(releases, 1);
  });
});

function responseRecorder() {
  return {
    statusCode: 200,
    body: undefined,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name.toLowerCase()] = String(value); },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

test('start is awaitable, completes inventory readiness, and does not schedule duplicate timers', async () => {
  const inventory = deferred();
  let inventoryStarted;
  let timerCount = 0;
  let timerCallback;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryStarted?.resolve();
        return inventory.promise;
      },
    },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule(callback) { timerCount += 1; timerCallback = callback; return { unref() {} }; },
    cancel() {},
    logger: {},
  });
  inventoryStarted = deferred();

  const firstStart = manager.start();
  const secondStart = manager.start();
  assert.equal(typeof firstStart.then, 'function');
  assert.equal(timerCount, 1);
  await inventoryStarted.promise;
  let startupResolved = false;
  firstStart.then(() => { startupResolved = true; });
  await Promise.resolve();
  assert.equal(startupResolved, false, 'startup remains pending while initial inventory is incomplete');

  inventory.resolve([]);
  await Promise.all([firstStart, secondStart]);
  assert.equal(manager.getMetrics().inventoryReady, true);
  await manager.stop();
  timerCallback();
});

test('stop waits for initial inventory and rejects new reservations', async () => {
  const inventory = deferred();
  const started = deferred();
  let cancelled = 0;
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', inspectFiles() { started.resolve(); return inventory.promise; } },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }), cancel() { cancelled += 1; }, logger: {},
  });
  const startup = manager.start();
  await started.promise;
  let stopped = false;
  const firstShutdown = manager.stop();
  const shutdown = firstShutdown.then(() => { stopped = true; });
  const repeatedShutdown = manager.stop();
  assert.strictEqual(firstShutdown, repeatedShutdown, 'repeated stop calls share one shutdown promise');
  await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_CAPACITY_MANAGER_STOPPED');
  assert.equal(cancelled, 1);
  assert.equal(stopped, false, 'shutdown waits for inventory before resolving');

  inventory.resolve([]);
  await Promise.all([startup, shutdown]);
  assert.equal(stopped, true);
  assert.equal(manager.getMetrics().inventoryReady, true);
});

test('stop waits for an in-flight volume measurement and prevents reservation admission', async () => {
  const measurement = deferred();
  const measurementStarted = deferred();
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', async inspectFiles() { return []; } },
    settings: settings(),
    filesystem: { statfs() { measurementStarted.resolve(); return measurement.promise; } },
    schedule: () => ({ unref() {} }), cancel() {}, logger: {},
  });
  const startup = manager.start();
  await measurementStarted.promise;
  let stopped = false;
  const shutdown = manager.stop().then(() => { stopped = true; });
  assert.equal(stopped, false);
  measurement.resolve({ bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE });
  await Promise.all([startup, shutdown]);
  assert.equal(stopped, true);
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
});

test('stop drains an in-flight monitor and no queued callback starts another scan', async () => {
  const monitorInventory = deferred();
  const monitorStarted = deferred();
  let inventoryCalls = 0;
  let statfsCalls = 0;
  let timerCallback;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryCalls += 1;
        if (inventoryCalls === 2) {
          monitorStarted.resolve();
          return monitorInventory.promise;
        }
        return Promise.resolve([]);
      },
    },
    settings: settings(),
    filesystem: { async statfs() {
      statfsCalls += 1;
      return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE };
    } },
    schedule(callback) { timerCallback = callback; return { unref() {} }; },
    cancel() {},
    logger: {},
  });
  await manager.start();
  timerCallback();
  await monitorStarted.promise;
  let stopped = false;
  const shutdown = manager.stop().then(() => { stopped = true; });
  const callsAtShutdown = { inventoryCalls, statfsCalls };
  timerCallback();
  assert.deepEqual({ inventoryCalls, statfsCalls }, callsAtShutdown, 'queued timer callback does not start work after stop');
  assert.equal(stopped, false, 'shutdown waits for the active monitor');

  monitorInventory.resolve([]);
  await shutdown;
  assert.equal(stopped, true);
  assert.equal(inventoryCalls, 2);
});

test('temporary storage cleanup waits until the manager has drained its filesystem work', async () => {
  const inventory = deferred();
  const started = deferred();
  let storageRemoved = false;
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', inspectFiles() { started.resolve(); return inventory.promise; } },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }), cancel() {}, logger: {},
  });
  const startup = manager.start();
  await started.promise;
  const cleanup = manager.stop().then(() => { storageRemoved = true; });
  assert.equal(storageRemoved, false);
  inventory.resolve([]);
  await Promise.all([startup, cleanup]);
  assert.equal(storageRemoved, true);
});

test('failed startup inventory can be stopped and cleaned up safely', async () => {
  let cancelled = 0;
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', async inspectFiles() { throw new Error('synthetic inventory failure'); } },
    settings: settings(),
    filesystem: { async statfs() { assert.fail('volume measurement must not follow failed inventory'); } },
    schedule: () => ({ unref() {} }), cancel() { cancelled += 1; }, logger: {},
  });
  await assert.rejects(manager.start(), error => error.code === 'STORAGE_INVENTORY_UNAVAILABLE');
  await manager.stop();
  assert.equal(cancelled, 1);
  assert.equal(manager.getMetrics().inventoryReady, false);
  await assert.rejects(manager.initialize(), error => error.code === 'CERTIFICATE_CAPACITY_MANAGER_STOPPED');
});

test('stop preserves existing reservation accounting', async () => {
  const { manager } = fixture();
  await manager.start();
  const reservation = await manager.reserve();
  const reservedBeforeStop = manager.getMetrics().activeReservedBytes;
  await manager.stop();
  assert.equal(manager.getMetrics().activeReservedBytes, reservedBeforeStop);
  assert.equal(manager.getMetrics().activeUploads, 1);
  assert.equal(await manager.finish(reservation, {}), false, 'shutdown does not silently release an existing reservation');
  assert.equal(manager.getMetrics().activeReservedBytes, reservedBeforeStop);
});

test('concurrent initialization and start callers share readiness through volume measurement', async () => {
  const inventory = deferred();
  const measurement = deferred();
  const inventoryStarted = deferred();
  const measurementStarted = deferred();
  let timerCount = 0;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() { inventoryStarted.resolve(); return inventory.promise; },
    },
    settings: settings(),
    filesystem: { statfs() { measurementStarted.resolve(); return measurement.promise; } },
    schedule: () => { timerCount += 1; return { unref() {} }; },
    cancel() {},
    logger: {},
  });

  const firstStart = manager.start();
  await inventoryStarted.promise;
  inventory.resolve([]);
  await measurementStarted.promise;
  assert.equal(manager.getMetrics().inventoryReady, false,
    'readiness remains false until inventory and the first capacity sample both complete');

  const concurrentInitialize = manager.initialize();
  const concurrentStart = manager.start();
  assert.strictEqual(concurrentInitialize, firstStart);
  assert.strictEqual(concurrentStart, firstStart);
  assert.equal(timerCount, 1, 'concurrent start does not add a monitoring interval');

  let readinessResolved = false;
  Promise.all([firstStart, concurrentInitialize, concurrentStart]).then(() => { readinessResolved = true; });
  await Promise.resolve();
  assert.equal(readinessResolved, false, 'all readiness callers remain pending until initialization settles');

  measurement.resolve({ bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE });
  await Promise.all([firstStart, concurrentInitialize, concurrentStart]);
  assert.equal(readinessResolved, true);
  await manager.stop();
});

test('initial volume measurement failure is shared, blocks admission, and can be retried', async () => {
  const measurement = deferred();
  const measurementStarted = deferred();
  const mib = 1024n * 1024n;
  let calls = 0;
  let timerCount = 0;
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', async inspectFiles() { return []; } },
    settings: settings({ minFreeBytes: 10n * mib }),
    filesystem: {
      statfs() {
        calls += 1;
        if (calls === 1) {
          measurementStarted.resolve();
          return measurement.promise;
        }
        return Promise.resolve({ bsize: 1n, bavail: 30n * mib, blocks: 200n * GIBIBYTE });
      },
    },
    schedule: () => { timerCount += 1; return { unref() {} }; },
    cancel() {},
    logger: {},
  });

  const startup = manager.start();
  await measurementStarted.promise;
  const concurrentInitialize = manager.initialize();
  const pendingReservation = manager.reserve();
  assert.strictEqual(concurrentInitialize, startup, 'concurrent callers share initial readiness');
  assert.equal(manager.getMetrics().inventoryReady, false,
    'successful inventory alone does not make capacity admission ready');
  assert.equal(manager.getMetrics().activeReservedBytes, '0', 'no reservation is admitted during measurement');
  await Promise.resolve();
  assert.equal(manager.getMetrics().activeReservedBytes, '0');

  measurement.reject(Object.assign(new Error('synthetic statfs failure'), { code: 'EIO' }));
  const startupResults = await Promise.allSettled([startup, concurrentInitialize, pendingReservation]);
  assert.equal(startupResults[0].status, 'rejected');
  assert.equal(startupResults[1].status, 'rejected');
  assert.equal(startupResults[2].status, 'rejected');
  assert.equal(startupResults[0].reason.code, 'CAPACITY_MEASUREMENT_UNAVAILABLE');
  assert.strictEqual(startupResults[0].reason, startupResults[1].reason,
    'concurrent initialization callers observe the same initial failure');
  assert.equal(manager.getMetrics().inventoryReady, false);
  assert.equal(manager.getMetrics().activeReservedBytes, '0');

  await manager.initialize();
  assert.equal(calls, 2, 'transient measurement failure is retried on the next initialization');
  assert.equal(timerCount, 1, 'retry does not add a second monitoring timer');
  assert.equal(manager.getMetrics().inventoryReady, true);
  const reservation = await manager.reserve();
  assert.ok(reservation, 'admission succeeds only after inventory and volume measurement succeed');
  await manager.finish(reservation, {});
  await manager.stop();
});

test('failed volume refresh preserves committed growth and rejects admission on a stale sample', async () => {
  const mib = 1024n * 1024n;
  const measurement = deferred();
  const measurementStarted = deferred();
  let clock = 0;
  let statfsCalls = 0;
  let currentFiles = [];
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      async inspectFiles() { return [...currentFiles]; },
    },
    settings: settings({ minFreeBytes: 10n * mib, sampleIntervalMs: 1, maxSampleAgeMs: 10 }),
    filesystem: {
      statfs() {
        statfsCalls += 1;
        if (statfsCalls === 2) {
          measurementStarted.resolve();
          return measurement.promise;
        }
        if (statfsCalls > 2) throw Object.assign(new Error('synthetic statfs failure'), { code: 'EIO' });
        return Promise.resolve({ bsize: 1n, bavail: 50n * mib, blocks: 100n * mib });
      },
    },
    now: () => clock,
    schedule: () => ({ unref() {} }),
    cancel() {},
    logger: {},
  });

  let monitor;
  let reservation;
  try {
    await manager.start();
    reservation = await manager.reserve();
    manager.trackFile(reservation, 'objects', 'committed-object');
    currentFiles = [{ area: 'objects', name: 'committed-object', size: 10n * mib }];
    assert.equal(await manager.finish(reservation, { expectedObjectKey: 'committed-object' }), true);
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(10n * mib));
    assert.equal(manager.getMetrics().activeReservedBytes, '0');

    clock = 11;
    monitor = manager.runMonitor();
    await measurementStarted.promise;
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(10n * mib),
      'committed growth stays charged while the refresh is pending');
    measurement.reject(Object.assign(new Error('synthetic statfs failure'), { code: 'EIO' }));
    await monitor;

    assert.equal(manager.getMetrics().availableVolumeBytes, String(50n * mib),
      'a failed probe does not replace the last successful sample');
    assert.equal(manager.getMetrics().committedGrowthSinceSampleBytes, String(10n * mib),
      'a failed probe does not clear committed growth');
    await assert.rejects(manager.reserve(), error => error.code === 'CAPACITY_MEASUREMENT_UNAVAILABLE',
      'the expired sample cannot admit an upload after measurement fails');
    assert.equal(manager.getMetrics().activeReservedBytes, '0');
  } finally {
    measurement.resolve({ bsize: 1n, bavail: 50n * mib, blocks: 100n * mib });
    await Promise.allSettled([monitor].filter(Boolean));
    if (reservation) await manager.finish(reservation, {});
    await manager.stop();
  }
});

test('reservation waits through a transient initialization retry measurement', async () => {
  const measurement = deferred();
  const measurementStarted = deferred();
  const mib = 1024n * 1024n;
  let statfsCalls = 0;
  let timerCount = 0;
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', async inspectFiles() { return []; } },
    settings: settings({ minFreeBytes: 10n * mib }),
    filesystem: {
      statfs() {
        statfsCalls += 1;
        if (statfsCalls === 1)
          return Promise.reject(Object.assign(new Error('transient initial statfs failure'), { code: 'EIO' }));
        if (statfsCalls === 2) {
          measurementStarted.resolve();
          return measurement.promise;
        }
        return Promise.resolve({ bsize: 1n, bavail: 30n * mib, blocks: 100n * GIBIBYTE });
      },
    },
    schedule: () => { timerCount += 1; return { unref() {} }; },
    cancel() {},
    logger: {},
  });

  let retry;
  let pendingReservation;
  let admittedReservation;
  try {
    await assert.rejects(manager.start(), error => error.code === 'CAPACITY_MEASUREMENT_UNAVAILABLE');
    retry = manager.initialize();
    await measurementStarted.promise;
    pendingReservation = manager.reserve();
    let reservationSettled = false;
    pendingReservation.then(() => { reservationSettled = true; }, () => { reservationSettled = true; });
    await Promise.resolve();
    assert.equal(reservationSettled, false, 'admission remains pending until retry measurement completes');
    assert.equal(manager.getMetrics().inventoryReady, false);
    assert.equal(manager.getMetrics().activeReservedBytes, '0');

    measurement.resolve({ bsize: 1n, bavail: 30n * mib, blocks: 100n * GIBIBYTE });
    const [retryResult, reservationResult] = await Promise.all([retry, pendingReservation]);
    admittedReservation = reservationResult;
    assert.equal(retryResult, undefined);
    assert.equal(manager.getMetrics().inventoryReady, true);
    assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));
    assert.equal(timerCount, 1, 'initialization retry does not create another monitoring timer');
    await assert.rejects(manager.reserve(), error => error.code === 'CERTIFICATE_VOLUME_RESERVE_REACHED',
      'normal volume-reserve checks resume after retry readiness');
  } finally {
    measurement.resolve({ bsize: 1n, bavail: 30n * mib, blocks: 100n * GIBIBYTE });
    await Promise.allSettled([retry, pendingReservation].filter(Boolean));
    if (admittedReservation) await manager.finish(admittedReservation, {});
    await manager.stop();
  }
});

test('finalization waits for post-cleanup inventory when a monitor snapshot predates cleanup', async () => {
  const staleScan = deferred();
  const freshScan = deferred();
  const monitorScanStarted = deferred();
  const verificationScanStarted = deferred();
  let currentFiles = [];
  let inventoryCalls = 0;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryCalls += 1;
        const snapshot = [...currentFiles];
        if (inventoryCalls === 2) {
          monitorScanStarted.resolve();
          return staleScan.promise.then(() => snapshot);
        }
        if (inventoryCalls === 3) {
          verificationScanStarted.resolve();
          return freshScan.promise.then(() => snapshot);
        }
        return Promise.resolve(snapshot);
      },
    },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }),
    cancel() {},
    logger: {},
  });
  await manager.start();
  const reservation = await manager.reserve();
  manager.trackFile(reservation, 'staging', 'partial-upload.part');

  const monitor = manager.runMonitor();
  await monitorScanStarted.promise;
  assert.deepEqual(currentFiles, [], 'the monitor snapshot precedes the simulated cleanup failure');
  currentFiles = [{ area: 'staging', name: 'partial-upload.part', size: 4096n }];
  const finalization = manager.finish(reservation, {});

  staleScan.resolve();
  await monitor;
  assert.equal(inventoryCalls, 3, 'finalization starts a second scan after the stale scan settles');
  await verificationScanStarted.promise;
  assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES),
    'reservation remains held until post-cleanup verification completes');
  assert.equal(manager.getMetrics().settledApplicationBytes, '0');

  freshScan.resolve();
  assert.equal(await finalization, true);
  await monitor;
  assert.equal(manager.getMetrics().settledApplicationBytes, '4096',
    'fresh inventory accounts for the partial file at its actual size');
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
  await manager.stop();
});

test('failed post-outcome inventory retains the reservation', async () => {
  const staleScan = deferred();
  const monitorScanStarted = deferred();
  const verificationScanStarted = deferred();
  let currentFiles = [];
  let inventoryCalls = 0;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryCalls += 1;
        const snapshot = [...currentFiles];
        if (inventoryCalls === 2) {
          monitorScanStarted.resolve();
          return staleScan.promise.then(() => snapshot);
        }
        if (inventoryCalls === 3) {
          verificationScanStarted.resolve();
          throw new Error('synthetic post-outcome inventory failure');
        }
        return Promise.resolve(snapshot);
      },
    },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }),
    cancel() {},
    logger: {},
  });
  await manager.start();
  const reservation = await manager.reserve();
  manager.trackFile(reservation, 'staging', 'partial-upload.part');
  const monitor = manager.runMonitor();
  await monitorScanStarted.promise;
  currentFiles = [{ area: 'staging', name: 'partial-upload.part', size: 4096n }];
  const finalization = manager.finish(reservation, {});

  staleScan.resolve();
  await monitor;
  assert.equal(inventoryCalls, 3, 'failed finalization still starts a post-outcome verification scan');
  await verificationScanStarted.promise;
  assert.equal(await finalization, false);
  assert.equal(manager.getMetrics().activeReservedBytes, String(CERTIFICATE_UPLOAD_PEAK_BYTES));
  assert.equal(manager.getMetrics().inventoryReady, false);
  await manager.stop();
});

test('concurrent finalization shares verification and settles an ambiguous object once', async () => {
  const verification = deferred();
  const verificationStarted = deferred();
  const objectBytes = 8192n;
  let inventoryCalls = 0;
  const manager = createCertificateStorageCapacity({
    storage: {
      rootDirectory: 'synthetic',
      inspectFiles() {
        inventoryCalls += 1;
        if (inventoryCalls === 2) {
          verificationStarted.resolve();
          return verification.promise;
        }
        return Promise.resolve([{ area: 'objects', name: 'retained-key', size: objectBytes }]);
      },
    },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }),
    cancel() {},
    logger: {},
  });
  await manager.start();
  const reservation = await manager.reserve();
  manager.trackFile(reservation, 'objects', 'retained-key');
  const first = manager.finish(reservation, { retainedObjectKey: 'retained-key' });
  const second = manager.finish(reservation, { retainedObjectKey: 'retained-key' });
  assert.strictEqual(second, first, 'simultaneous finalization callers share one operation');
  await verificationStarted.promise;
  verification.resolve([{ area: 'objects', name: 'retained-key', size: objectBytes }]);
  assert.equal(await first, true);
  assert.equal(manager.getMetrics().settledApplicationBytes, String(objectBytes));
  assert.equal(manager.getMetrics().activeReservedBytes, '0');
  assert.equal(await manager.finish(reservation, { retainedObjectKey: 'retained-key' }), true,
    'later repeated finalization remains idempotent');
  assert.equal(manager.getMetrics().settledApplicationBytes, String(objectBytes));
  await manager.stop();
});

test('failed timer cancellation preserves the handle for a later stop retry', async () => {
  let timerCallback;
  let cancelCalls = 0;
  let allowCancellation = false;
  let inventoryCalls = 0;
  const timer = { unref() {} };
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'synthetic', async inspectFiles() { inventoryCalls += 1; return []; } },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule(callback) { timerCallback = callback; return timer; },
    cancel(handle) {
      cancelCalls += 1;
      assert.strictEqual(handle, timer);
      if (!allowCancellation) throw new Error('synthetic cancellation failure');
    },
    logger: {},
  });
  await manager.start();
  await assert.rejects(manager.stop(), /Unable to confirm certificate capacity monitoring stopped/);
  const scansAtFailure = inventoryCalls;
  timerCallback();
  assert.equal(inventoryCalls, scansAtFailure, 'queued timer callback is inert during shutdown retry');

  allowCancellation = true;
  await manager.stop();
  assert.equal(cancelCalls, 2, 'later stop retries cancellation with the retained handle');
  await assert.rejects(manager.start(), error => error.code === 'CERTIFICATE_CAPACITY_MANAGER_STOPPED');
});

test('cleanup failures log diagnostic context without paths; shutdown is observable', async () => {
  const warnings = [];
  const manager = createCertificateStorageCapacity({
    storage: { rootDirectory: 'C:\\private\\root', async inspectFiles() { return []; } },
    settings: settings(),
    filesystem: { async statfs() { return { bsize: 1n, bavail: 100n * GIBIBYTE, blocks: 200n * GIBIBYTE }; } },
    schedule: () => ({ unref() {} }), cancel() {},
    logger: { warn: (...args) => warnings.push(args) },
  });
  manager.recordCleanupFailure({
    operation: 'cleanup_staged_file', reference: 'abc.part', code: 'EPERM', entryNumber: '26SA001',
    absolutePath: 'C:\\private\\root\\staging\\abc.part',
  });
  manager.recordCleanupFailure();
  assert.deepEqual(JSON.parse(warnings[0][1]), {
    event: 'certificate_cleanup_failed', operation: 'cleanup_staged_file',
    reference: 'abc.part', code: 'EPERM', entryNumber: '26SA001',
  });
  assert.deepEqual(JSON.parse(warnings[1][1]), { event: 'certificate_cleanup_failed' });
  assert.equal(manager.getMetrics().cleanupFailures, 2);

  assert.equal(manager.isShuttingDown(), false);
  const reservation = await manager.reserve();
  await manager.stop();
  assert.equal(manager.isShuttingDown(), true);
  assert.equal(await manager.finish(reservation), false, 'finish after shutdown cannot inventory');
});
