// Mirrors isValidFacultyCount and facultyCountMessage in server/panelManagement.js.
// The server stays authoritative; src/utils/panelFacultyCount.test.js checks both agree.

/** n faculty with k minimum per panel: n >= k and n mod k <= floor(n / k). */
export function isValidFacultyCount(facultyCount: number, facultyPerPanel: number): boolean {
  if (!Number.isInteger(facultyCount) || !Number.isInteger(facultyPerPanel) || facultyPerPanel < 1) return false;
  return facultyCount >= facultyPerPanel &&
    facultyCount % facultyPerPanel <= Math.floor(facultyCount / facultyPerPanel);
}

function formatRange(low: number, high: number, open = false): string {
  if (open) return `${low} or more`;
  return low === high ? `${low}` : `${low}–${high}`;
}

/** Returns null when the count is valid, otherwise the same message the server returns. */
export function facultyCountError(facultyCount: number, facultyPerPanel: number): string | null {
  if (!Number.isInteger(facultyPerPanel) || facultyPerPanel < 1) return 'Minimum faculty per panel must be at least 1.';
  if (!Number.isInteger(facultyCount) || facultyCount < facultyPerPanel) return 'Not enough faculty to form a panel.';
  if (isValidFacultyCount(facultyCount, facultyPerPanel)) return null;

  const valid = (count: number) => isValidFacultyCount(count, facultyPerPanel);
  let lowEnd = facultyCount;
  while (lowEnd > facultyPerPanel && !valid(lowEnd)) lowEnd -= 1;
  let lowStart = lowEnd;
  while (lowStart - 1 >= facultyPerPanel && valid(lowStart - 1)) lowStart -= 1;
  let highStart = facultyCount;
  while (!valid(highStart)) highStart += 1;
  const cap = facultyPerPanel * (facultyPerPanel + 1);
  let highEnd = highStart;
  while (highEnd < cap && valid(highEnd + 1)) highEnd += 1;
  return `${facultyCount} faculty can't form panels of ${facultyPerPanel}–${facultyPerPanel + 1}; select ` +
    `${formatRange(lowStart, lowEnd)} or ${formatRange(highStart, highEnd, highEnd >= cap)} faculty.`;
}

/** Parses the text of a minimum-faculty field. Returns NaN for empty or non-integer text, so the field can be cleared while typing. */
export function parseMinimumFaculty(text: string): number {
  return /^\s*\d+\s*$/.test(text) ? Number(text) : Number.NaN;
}

/**
 * Per-panel size check for a minimum edit on an existing DRAFT batch. Mirrors the size rules of
 * validatePanelEdits in server/panelManagement.js with maximum = minimum + 1. Returns null when valid.
 * `panels` are the panel numbers with their current faculty counts.
 */
export function panelSizeError(
  panels: Array<{ panelNumber: number; facultyCount: number }>,
  minimum: number,
): string | null {
  if (!Number.isInteger(minimum) || minimum < 1) return 'Minimum faculty per panel must be at least 1.';
  for (const panel of panels) {
    if (panel.facultyCount < minimum)
      return `Panel ${panel.panelNumber} must have at least ${minimum} faculty members.`;
    if (panel.facultyCount > minimum + 1)
      return `Panel ${panel.panelNumber} exceeds the maximum of ${minimum + 1} faculty members.`;
  }
  return null;
}
