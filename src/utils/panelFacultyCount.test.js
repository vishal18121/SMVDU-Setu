import assert from 'node:assert/strict';
import test from 'node:test';
import { isValidFacultyCount as serverValid, PanelDistributionError, generateAssignments, validatePanelEdits } from '../../server/panelManagement.js';
import { isValidFacultyCount, facultyCountError, panelSizeError, parseMinimumFaculty } from './panelFacultyCount.ts';

test('frontend faculty-count helper agrees with the backend for n in 0..200, k in 1..10', () => {
  for (let k = 1; k <= 10; k += 1) {
    for (let n = 0; n <= 200; n += 1) {
      assert.equal(isValidFacultyCount(n, k), serverValid(n, k), `n=${n} k=${k}`);
      const message = facultyCountError(n, k);
      assert.equal(message === null, serverValid(n, k), `message n=${n} k=${k}`);
      if (n < k) continue;
      const ids = Array.from({ length: n }, (_, i) => `F${i}`);
      let backend = null;
      try { generateAssignments(ids, [], k); } catch (error) {
        assert.ok(error instanceof PanelDistributionError);
        backend = error.message;
      }
      assert.equal(message, backend, `wording n=${n} k=${k}`);
    }
  }
});

test('error wording matches the documented examples', () => {
  assert.equal(facultyCountError(7, 4), "7 faculty can't form panels of 4–5; select 4–5 or 8–10 faculty.");
  assert.equal(facultyCountError(5, 3), "5 faculty can't form panels of 3–4; select 3–4 or 6 or more faculty.");
});

test('panelSizeError matches validatePanelEdits size rules for a minimum edit', () => {
  for (let k = 1; k <= 5; k += 1) {
    for (let a = 1; a <= 7; a += 1) {
      for (let b = 1; b <= 7; b += 1) {
        const sizes = [a, b];
        const batch = {
          facultyPerPanel: k, maxFacultyPerPanel: k + 1,
          panels: sizes.map((_, i) => ({ panelNumber: i + 1 })),
        };
        let id = 0;
        const edits = sizes.map((size, i) => ({
          panelNumber: i + 1,
          faculty: Array.from({ length: size }, (_, j) => ({ professorId: `F${id++}`, isChair: j === 0 })),
        }));
        const server = validatePanelEdits(edits, batch);
        const client = panelSizeError(sizes.map((facultyCount, i) => ({ panelNumber: i + 1, facultyCount })), k);
        assert.equal(client, server, `sizes=${sizes} k=${k}`);
      }
    }
  }
});

test('parseMinimumFaculty keeps empty or partial text as NaN instead of 0', () => {
  assert.ok(Number.isNaN(parseMinimumFaculty('')));
  assert.ok(Number.isNaN(parseMinimumFaculty('2.5')));
  assert.equal(parseMinimumFaculty('4'), 4);
  assert.equal(panelSizeError([{ panelNumber: 1, facultyCount: 2 }], Number.NaN), 'Minimum faculty per panel must be at least 1.');
});