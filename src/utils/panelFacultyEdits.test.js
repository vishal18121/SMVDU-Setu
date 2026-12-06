import assert from 'node:assert/strict';
import test from 'node:test';
import { validatePanelEdits } from '../../server/panelManagement.js';
import {
  addMember, moveInDonors, moveMember, removeBlockedReason, removeMember, removeWithMoveIn,
  replaceMember, swapMembers, unassignedFaculty, validateEdits,
} from './panelFacultyEdits.ts';

// MOCKED: pure helpers checked against the real validatePanelEdits; no database.
function build(sizes) {
  let id = 0;
  return sizes.map((size, index) => {
    const faculty = Array.from({ length: size }, (_, slot) => {
      id += 1;
      return { professorId: `F${id}`, name: `Faculty ${id}`, order: slot + 1, isChair: slot === 0 };
    });
    return { id: `P${index + 1}`, panelNumber: index + 1, faculty, facultyCount: size };
  });
}
const toEdits = panels => panels.map(panel => ({
  panelNumber: panel.panelNumber,
  faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
}));
const batchOf = (panels, min) => ({
  panels: panels.map(panel => ({ panelNumber: panel.panelNumber })), facultyPerPanel: min, maxFacultyPerPanel: min + 1,
});
const serverReason = (panels, min) => validatePanelEdits(toEdits(panels), batchOf(panels, min));

for (const kind of ['INTERNSHIP', 'PROJECT']) {
  test(`MOCKED ${kind}: swap between two panels at the minimum passes the server rules`, () => {
    const panels = build([3, 3]);
    const result = swapMembers(panels, 'F2', 'F5');
    assert.equal(result.ok, true);
    assert.equal(serverReason(result.panels, 3), null);
    assert.deepEqual(result.panels[0].faculty.map(m => m.professorId), ['F1', 'F5', 'F3']);
    assert.deepEqual(result.panels[1].faculty.map(m => m.professorId), ['F4', 'F2', 'F6']);
  });

  test(`MOCKED ${kind}: swapping chairs keeps one chair per panel`, () => {
    const result = swapMembers(build([2, 2]), 'F1', 'F3');
    assert.equal(result.ok, true);
    assert.equal(serverReason(result.panels, 2), null);
    assert.equal(result.panels[0].faculty[0].professorId, 'F3');
    assert.equal(result.panels[0].faculty[0].isChair, true);
    assert.ok(result.note);
  });

  test(`MOCKED ${kind}: replace with an unassigned member passes; an assigned member is refused`, () => {
    const panels = build([3, 3]);
    const ok = replaceMember(panels, 1, 'F1', { professorId: 'X1', name: 'Spare' });
    assert.equal(ok.ok, true);
    assert.equal(serverReason(ok.panels, 3), null);
    assert.equal(ok.panels[0].faculty[0].isChair, true);
    assert.equal(replaceMember(panels, 1, 'F1', { professorId: 'F4', name: 'Faculty 4' }).ok, false);
  });

  test(`MOCKED ${kind}: removal below the minimum is refused with Replace or Swap guidance`, () => {
    const panels = build([3, 3]);
    const result = removeMember(panels, 1, 'F2', 3);
    assert.equal(result.ok, false);
    assert.match(result.reason, /at least 3/);
    assert.match(result.reason, /Replace or Swap/);
    assert.equal(removeBlockedReason(panels[0], 3), result.reason);
  });

  test(`MOCKED ${kind}: removing the chair above the minimum keeps exactly one chair and says so`, () => {
    const panels = build([4, 3]);
    const result = removeMember(panels, 1, 'F1', 3);
    assert.equal(result.ok, true);
    assert.equal(serverReason(result.panels, 3), null);
    assert.match(result.note, /is now chair/);
    assert.equal(removeMember(panels, 1, 'F1', 3, 'F3').panels[0].faculty.find(m => m.isChair).professorId, 'F3');
  });

  test(`MOCKED ${kind}: move needs room and surplus; move-in lets an absent member leave a panel at its minimum`, () => {
    const panels = build([3, 3]);
    assert.equal(moveMember(panels, 'F1', 2, 3, 4).ok, false);
    const uneven = build([3, 4]);
    const moved = moveMember(uneven, 'F4', 1, 3, 4);
    assert.equal(moved.ok, true);
    assert.equal(serverReason(moved.panels, 3), null);
    assert.equal(moveMember(uneven, 'F1', 2, 3, 4).ok, false);
    assert.deepEqual(moveInDonors(uneven, 1, 3).map(m => m.professorId), ['F4', 'F5', 'F6', 'F7']);
    const absent = removeWithMoveIn(uneven, 1, 'F2', 'F5', 3, 4);
    assert.equal(absent.ok, true);
    assert.equal(serverReason(absent.panels, 3), null);
    assert.equal(absent.panels[0].faculty.some(m => m.professorId === 'F2'), false);
  });

  test(`MOCKED ${kind}: add above the maximum, duplicate and chairless edits fail the rules`, () => {
    const panels = build([4, 3]);
    assert.equal(addMember(panels, 1, { professorId: 'X1', name: 'Spare' }, 4).ok, false);
    assert.equal(addMember(panels, 1, { professorId: 'F5', name: 'Faculty 5' }, 5).ok, false);
    const duplicate = structuredClone(panels);
    duplicate[1].faculty[0].professorId = 'F1';
    assert.ok(serverReason(duplicate, 3));
    assert.ok(validateEdits(duplicate, 3, 4));
    const chairless = structuredClone(panels);
    chairless[0].faculty[0].isChair = false;
    assert.match(serverReason(chairless, 3), /exactly one chair/);
    assert.match(validateEdits(chairless, 3, 4), /exactly one chair/);
  });
}

test('MOCKED: unassignedFaculty lists school faculty on no panel', () => {
  const panels = build([2]);
  const school = [{ professor_id: 'F1' }, { professor_id: 'X1' }];
  assert.deepEqual(unassignedFaculty(panels, school), [{ professor_id: 'X1' }]);
});

// MOCKED property test: for random valid batches and random edits, helper output either passes
// validatePanelEdits (and keeps every member exactly once) or yields a reason and changes nothing.
test('MOCKED property: helper output passes validatePanelEdits or yields a reason', () => {
  let seed = 91;
  const random = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
  const pick = list => list[Math.floor(random() * list.length)];
  let accepted = 0;
  let refused = 0;
  for (let run = 0; run < 3000; run += 1) {
    const min = 1 + Math.floor(random() * 4);
    const max = min + 1;
    const sizes = Array.from({ length: 2 + Math.floor(random() * 4) }, () => min + Math.floor(random() * 2));
    const panels = build(sizes);
    assert.equal(serverReason(panels, min), null);
    const all = panels.flatMap(panel => panel.faculty.map(member => member.professorId));
    const spare = { professorId: 'X1', name: 'Spare' };
    const before = JSON.stringify(panels);
    const panel = pick(panels);
    const op = pick(['swap', 'replace', 'move', 'remove', 'add', 'moveIn']);
    let result;
    if (op === 'swap') result = swapMembers(panels, pick(all), pick(all));
    else if (op === 'replace') result = replaceMember(panels, panel.panelNumber, pick(panel.faculty).professorId, random() < 0.8 ? spare : { professorId: pick(all), name: 'x' });
    else if (op === 'move') result = moveMember(panels, pick(all), pick(panels).panelNumber, min, max);
    else if (op === 'remove') result = removeMember(panels, panel.panelNumber, pick(panel.faculty).professorId, min);
    else if (op === 'add') result = addMember(panels, panel.panelNumber, spare, max);
    else result = removeWithMoveIn(panels, panel.panelNumber, pick(panel.faculty).professorId, pick(all), min, max);
    assert.equal(JSON.stringify(panels), before, 'input must not be mutated');
    if (result.ok) {
      accepted += 1;
      assert.equal(serverReason(result.panels, min), null, `${op} min=${min} sizes=${sizes}`);
      assert.equal(validateEdits(result.panels, min, max), null);
      const ids = result.panels.flatMap(p => p.faculty.map(m => m.professorId));
      assert.equal(new Set(ids).size, ids.length);
      for (const p of result.panels) assert.equal(p.facultyCount, p.faculty.length);
    } else {
      refused += 1;
      assert.ok(typeof result.reason === 'string' && result.reason.length > 0);
    }
  }
  assert.ok(accepted > 100 && refused > 100, `accepted=${accepted} refused=${refused}`);
});
