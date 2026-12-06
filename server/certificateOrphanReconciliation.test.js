import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildCertificateOrphanDryRun,
  runCertificateOrphanDryRun,
} from './certificateOrphanReconciliation.js';

const graceMs = 1000;
const oldAt = 1000;

test('dry-run reports stale staging and unreferenced opaque objects without classifying legacy paths', () => {
  const referenced = '00000000-0000-4000-8000-000000000001';
  const orphan = '00000000-0000-4000-8000-000000000002';
  const report = buildCertificateOrphanDryRun([
    { area: 'staging', name: `${orphan}.part`, size: 11n, modifiedAt: oldAt },
    { area: 'objects', name: referenced, size: 12n, modifiedAt: oldAt },
    { area: 'objects', name: orphan, size: 13n, modifiedAt: oldAt },
    { area: 'objects', name: '/uploads/legacy.pdf', size: 14n, modifiedAt: oldAt },
    { area: 'objects', name: '00000000-0000-4000-8000-000000000003', size: 15n, modifiedAt: 2500 },
  ], new Set([referenced]), { now: 3000, graceMs });

  assert.equal(report.mode, 'dry-run');
  assert.deepEqual(report.staging, {
    count: 1,
    bytes: '11',
    candidates: [{ key: `${orphan}.part`, bytes: '11', ageMs: 2000 }],
  });
  assert.deepEqual(report.unreferencedObjects, {
    count: 1,
    bytes: '13',
    candidates: [{ key: orphan, bytes: '13', ageMs: 2000 }],
  });
  assert.deepEqual(report.unclassified, { count: 1, bytes: '14' });
});

test('operator reconciliation requires an explicit dry-run opt-in before constructing a client', async () => {
  let constructed = false;
  class ForbiddenClient {
    constructor() { constructed = true; }
  }
  await assert.rejects(runCertificateOrphanDryRun({
    environment: {},
    argv: [],
    Client: ForbiddenClient,
  }), /explicit dry-run required/i);
  assert.equal(constructed, false);
});
