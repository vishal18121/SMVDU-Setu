// Pure faculty-edit helpers for DRAFT panel batches (Internship and Project).
// Each helper returns new panels that satisfy the same rules as validatePanelEdits in
// server/panelManagement.js (size between minimum and maximum, one chair, each faculty
// member on one panel), or a reason. The server stays authoritative; the minimum is never relaxed.
export interface PanelMember {
  professorId: string;
  name: string;
  order: number;
  isChair: boolean;
}

export interface EditablePanel {
  panelNumber: number;
  faculty: PanelMember[];
  facultyCount: number;
}

export type EditResult<P> = { ok: true; panels: P[]; note: string | null } | { ok: false; reason: string };

function rebuild<P extends EditablePanel>(panel: P, members: PanelMember[]): P {
  return {
    ...panel,
    faculty: members.map((member, index) => ({ ...member, order: index + 1 })),
    facultyCount: members.length,
  };
}

function locate<P extends EditablePanel>(panels: P[], professorId: string): P | undefined {
  return panels.find(panel => panel.faculty.some(member => member.professorId === professorId));
}

function fail<P>(reason: string): EditResult<P> {
  return { ok: false, reason };
}

/** Remove the chair flag from a departing chair and give it to `preferredId` or the first remaining member. */
function reassignChair(
  remaining: PanelMember[],
  departing: PanelMember,
  panelNumber: number,
  preferredId?: string,
): { members: PanelMember[]; note: string | null } {
  if (!departing.isChair) return { members: remaining, note: null };
  const chosen = remaining.find(member => member.professorId === preferredId) ?? remaining[0];
  return {
    members: remaining.map(member => ({ ...member, isChair: member.professorId === chosen.professorId })),
    note: `${departing.name} was chair of Panel ${panelNumber}; ${chosen.name} is now chair. Use Set chair to change it.`,
  };
}

export function removeBlockedReason(panel: EditablePanel, minimum: number): string | null {
  return panel.faculty.length - 1 < minimum
    ? `Panel ${panel.panelNumber} must retain at least ${minimum} faculty members. Use Replace or Swap instead.`
    : null;
}

/** Remove a faculty member. Refused when the panel would fall below the minimum. */
export function removeMember<P extends EditablePanel>(
  panels: P[], panelNumber: number, professorId: string, minimum: number, newChairId?: string,
): EditResult<P> {
  const panel = panels.find(item => item.panelNumber === panelNumber);
  const member = panel?.faculty.find(item => item.professorId === professorId);
  if (!panel || !member) return fail('That faculty member is not on this panel.');
  const blocked = removeBlockedReason(panel, minimum);
  if (blocked) return fail(blocked);
  const chair = reassignChair(
    panel.faculty.filter(item => item.professorId !== professorId), member, panelNumber, newChairId,
  );
  return { ok: true, panels: panels.map(item => item === panel ? rebuild(item, chair.members) : item), note: chair.note };
}

/** Replace a member with a faculty member who is on no panel. The substitute keeps the slot and chair role. */
export function replaceMember<P extends EditablePanel>(
  panels: P[], panelNumber: number, outId: string, incoming: { professorId: string; name: string },
): EditResult<P> {
  const panel = panels.find(item => item.panelNumber === panelNumber);
  const outgoing = panel?.faculty.find(item => item.professorId === outId);
  if (!panel || !outgoing) return fail('That faculty member is not on this panel.');
  if (locate(panels, incoming.professorId)) return fail(`${incoming.name} is already assigned to a panel. Use Swap or Move instead.`);
  const members = panel.faculty.map(item => item.professorId === outId
    ? { professorId: incoming.professorId, name: incoming.name, order: item.order, isChair: item.isChair }
    : item);
  return {
    ok: true,
    panels: panels.map(item => item === panel ? rebuild(item, members) : item),
    note: outgoing.isChair ? `${incoming.name} replaces ${outgoing.name} as chair of Panel ${panelNumber}.` : null,
  };
}

/** Add an unassigned faculty member to a panel below the maximum. */
export function addMember<P extends EditablePanel>(
  panels: P[], panelNumber: number, incoming: { professorId: string; name: string }, maximum: number,
): EditResult<P> {
  const panel = panels.find(item => item.panelNumber === panelNumber);
  if (!panel) return fail('Panel not found.');
  if (locate(panels, incoming.professorId)) return fail(`${incoming.name} is already assigned to a panel. Use Move or Swap instead.`);
  if (panel.faculty.length >= maximum)
    return fail(`Panel ${panelNumber} already has the maximum of ${maximum} faculty members. Use Replace or Swap instead.`);
  const members = [...panel.faculty, { professorId: incoming.professorId, name: incoming.name, order: 0, isChair: false }];
  return { ok: true, panels: panels.map(item => item === panel ? rebuild(item, members) : item), note: null };
}

export function moveBlockedReason(
  from: EditablePanel, to: EditablePanel, minimum: number, maximum: number,
): string | null {
  if (from.panelNumber === to.panelNumber) return 'The faculty member is already on this panel.';
  if (to.faculty.length >= maximum)
    return `Panel ${to.panelNumber} already has the maximum of ${maximum} faculty members. Use Swap instead.`;
  if (from.faculty.length - 1 < minimum)
    return `Panel ${from.panelNumber} must retain at least ${minimum} faculty members. Use Swap instead.`;
  return null;
}

/** Move a member to another panel. Needs room below the maximum there and a surplus above the minimum here. */
export function moveMember<P extends EditablePanel>(
  panels: P[], professorId: string, toPanelNumber: number, minimum: number, maximum: number,
): EditResult<P> {
  const from = locate(panels, professorId);
  const to = panels.find(item => item.panelNumber === toPanelNumber);
  const member = from?.faculty.find(item => item.professorId === professorId);
  if (!from || !to || !member) return fail('Faculty member or panel not found.');
  const blocked = moveBlockedReason(from, to, minimum, maximum);
  if (blocked) return fail(blocked);
  const chair = reassignChair(from.faculty.filter(item => item.professorId !== professorId), member, from.panelNumber);
  const arriving = { ...member, isChair: false };
  return {
    ok: true,
    panels: panels.map(item => item === from
      ? rebuild(item, chair.members)
      : item === to ? rebuild(item, [...item.faculty, arriving]) : item),
    note: chair.note,
  };
}

/** Exchange two members on different panels. Sizes stay the same; each slot keeps its chair role. */
export function swapMembers<P extends EditablePanel>(panels: P[], firstId: string, secondId: string): EditResult<P> {
  const firstPanel = locate(panels, firstId);
  const secondPanel = locate(panels, secondId);
  const first = firstPanel?.faculty.find(item => item.professorId === firstId);
  const second = secondPanel?.faculty.find(item => item.professorId === secondId);
  if (!firstPanel || !secondPanel || !first || !second) return fail('Both faculty members must be on a panel.');
  if (firstPanel.panelNumber === secondPanel.panelNumber) return fail('Choose a faculty member from a different panel to swap with.');
  const put = (panel: P, outId: string, incoming: PanelMember, slot: PanelMember) => rebuild(panel,
    panel.faculty.map(item => item.professorId === outId ? { ...incoming, order: slot.order, isChair: slot.isChair } : item));
  const notes = [first, second].filter(item => item.isChair).map(item => {
    const other = item === first ? second : first;
    const panel = item === first ? firstPanel : secondPanel;
    return `${other.name} takes the chair of Panel ${panel.panelNumber}.`;
  });
  return {
    ok: true,
    panels: panels.map(item => item === firstPanel
      ? put(item, firstId, second, first)
      : item === secondPanel ? put(item, secondId, first, second) : item),
    note: notes.length ? notes.join(' ') : null,
  };
}

/** Remove an absent member from a panel at its minimum by first moving in a member from a panel above its minimum. */
export function removeWithMoveIn<P extends EditablePanel>(
  panels: P[], panelNumber: number, absentId: string, donorId: string, minimum: number, maximum: number,
): EditResult<P> {
  const moved = moveMember(panels, donorId, panelNumber, minimum, maximum);
  if (!moved.ok) return moved;
  const removed = removeMember(moved.panels, panelNumber, absentId, minimum);
  if (!removed.ok) return removed;
  return { ok: true, panels: removed.panels, note: [moved.note, removed.note].filter(Boolean).join(' ') || null };
}

/** Donors for move-in: members of other panels whose panel stays at or above the minimum after losing one. */
export function moveInDonors<P extends EditablePanel>(panels: P[], panelNumber: number, minimum: number): PanelMember[] {
  return panels
    .filter(panel => panel.panelNumber !== panelNumber && panel.faculty.length - 1 >= minimum)
    .flatMap(panel => panel.faculty);
}

export function unassignedFaculty<F extends { professor_id: string }>(panels: EditablePanel[], faculty: F[]): F[] {
  const assigned = new Set(panels.flatMap(panel => panel.faculty.map(member => member.professorId)));
  return faculty.filter(person => !assigned.has(person.professor_id));
}

/** Mirrors validatePanelEdits for a batch whose panel set is unchanged. Returns null when valid. */
export function validateEdits(panels: EditablePanel[], minimum: number, maximum: number): string | null {
  const seen = new Set<string>();
  for (const panel of panels) {
    if (panel.faculty.length < minimum) return `Panel ${panel.panelNumber} must have at least ${minimum} faculty members.`;
    if (panel.faculty.length > maximum) return `Panel ${panel.panelNumber} exceeds the maximum of ${maximum} faculty members.`;
    let chairs = 0;
    for (const member of panel.faculty) {
      if (seen.has(member.professorId)) return 'Each faculty member can be assigned to only one panel.';
      seen.add(member.professorId);
      if (member.isChair) chairs += 1;
    }
    if (chairs !== 1) return `Panel ${panel.panelNumber} must have exactly one chair.`;
  }
  return null;
}
