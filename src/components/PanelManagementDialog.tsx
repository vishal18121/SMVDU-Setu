import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/context/AuthContext';
import { facultyCountError, panelSizeError, parseMinimumFaculty } from '@/utils/panelFacultyCount';
import {
  addMember, moveBlockedReason, moveInDonors, moveMember, removeBlockedReason, removeMember, removeWithMoveIn,
  replaceMember, swapMembers, unassignedFaculty,
} from '@/utils/panelFacultyEdits';
import type { EditResult } from '@/utils/panelFacultyEdits';

const SCHEMA_PENDING_MESSAGE =
  'Project panel allocation is not ready yet. An administrator must apply a pending database update before project panels can be viewed or generated. Your faculty selection is kept.';

type PanelKind = 'project' | 'internship';
type PanelMode = PanelKind | 'both';

interface FacultyOption {
  professor_id: string;
  name_of_professor: string;
  school: string;
  status: string | null;
}

interface StudentAssignment {
  entryNumber: string;
  name: string;
  order: number;
}

interface ProjectTeamOption {
  teamId: string;
  groupId: string;
  members: Array<{ entry_number: string; name: string; member_order: number }>;
}

interface FacultyAssignment {
  professorId: string;
  name: string;
  order: number;
  isChair: boolean;
}

interface Panel {
  id: string;
  panelNumber: number;
  panelName: string;
  faculty: FacultyAssignment[];
  students: StudentAssignment[];
  teams?: Array<{ teamId: string; groupId: string; members: StudentAssignment[] }>;
  facultyCount: number;
  studentCount: number;
}

interface PanelBatch {
  id: string;
  panelKind: string;
  sessionYear: string;
  projectTeamAllocationEnabled?: boolean;
  status: 'DRAFT' | 'FINALIZED';
  facultyPerPanel: number;
  maxFacultyPerPanel: number;
  allocationFileId: string | null;
  allocationFileName: string | null;
  panels: Panel[];
  stats: {
    panelCount: number;
    facultyCount: number;
    studentCount: number;
    averageFacultyPerPanel: number;
    averageStudentsPerPanel: number;
  };
}

interface Props {
  mode: PanelMode;
  accentColor: string;
  onClose: () => void;
}

class SchemaPendingError extends Error {}

const YEARS = Array.from({ length: 10 }, (_, index) => String(2023 + index));

export function PanelManagementDialog({ mode, accentColor, onClose }: Props) {
  const { user } = useAuth();
  const [kind, setKind] = useState<PanelKind>(mode === 'internship' ? 'internship' : 'project');
  const [year, setYear] = useState(user?.sessionYear ?? String(new Date().getFullYear()));
  const [faculty, setFaculty] = useState<FacultyOption[]>([]);
  const [students, setStudents] = useState<Array<{ entry_number: string; name: string }>>([]);
  const [projectTeams, setProjectTeams] = useState<ProjectTeamOption[]>([]);
  const [selectedFacultyIds, setSelectedFacultyIds] = useState<string[]>([]);
  // Text state, so an empty or partly typed field is not snapped to 0.
  const [minimumText, setMinimumText] = useState('2');
  const [savingMinimum, setSavingMinimum] = useState(false);
  const facultyPerPanel = parseMinimumFaculty(minimumText);
  const [panels, setPanels] = useState<Panel[]>([]);
  const [batch, setBatch] = useState<PanelBatch | null>(null);
  const [step, setStep] = useState<'setup' | 'review'>('setup');
  const [facultySearch, setFacultySearch] = useState('');
  const [panelSearch, setPanelSearch] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [finalizing, setFinalizing] = useState(false);
  // Set synchronously so a double click cannot send two finalize requests.
  const finalizeInFlight = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [movingKey, setMovingKey] = useState<string | null>(null);
  const [schemaPending, setSchemaPending] = useState<string | null>(null);
  // Reasons and notes for faculty edits, shown inside the panel the user acted on.
  const [panelNotes, setPanelNotes] = useState<Record<number, { type: 'error' | 'info'; text: string }>>({});
  const [editor, setEditor] = useState<{ mode: 'replace' | 'swap' | 'move' | 'absent'; panelNumber: number; professorId: string } | null>(null);

  const endpoint = `/api/panel-management/${kind}`;
  const assignedFacultyIds = useMemo(
    () => new Set(panels.flatMap(panel => panel.faculty.map(member => member.professorId))),
    [panels],
  );
  const facultyById = useMemo(
    () => new Map(faculty.map(member => [member.professor_id, member])),
    [faculty],
  );
  const facultyLoad = useMemo(() => {
    const load = new Map<string, number>();
    for (const panel of panels) {
      for (const member of panel.faculty) load.set(member.professorId, (load.get(member.professorId) ?? 0) + 1);
    }
    return load;
  }, [panels]);
  const minimumFaculty = batch?.facultyPerPanel ?? (Number.isNaN(facultyPerPanel) ? 1 : facultyPerPanel);
  const maximumFaculty = batch?.maxFacultyPerPanel ?? minimumFaculty + 1;
  const facultyCountProblem = facultyCountError(selectedFacultyIds.length, facultyPerPanel);
  const isFinalized = batch?.status === 'FINALIZED';
  // Move actions need the coordinator role and panel permission for this kind (HOD never qualifies).
  // The server remains the authority and re-checks school, session and role.
  const canManageAssignments = user?.role === 'professor' &&
    !user.roles?.includes('HOD') &&
    !!user.roles?.includes(kind === 'project' ? 'PROJECT_COORDINATOR' : 'INTERNSHIP_COORDINATOR') &&
    !!user.permissions?.includes(kind === 'project' ? 'MANAGE_PROJECT_TEAMS' : 'MANAGE_INTERNSHIP_PANELS');
  const isLegacyProjectBatch = kind === 'project' && !!batch && batch.projectTeamAllocationEnabled !== true;
  const canMoveAssignments = canManageAssignments && !!batch && batch.status === 'DRAFT' &&
    (kind === 'internship' || batch.projectTeamAllocationEnabled === true);
  const unassignedList = useMemo(() => unassignedFaculty(panels, faculty), [panels, faculty]);
  const visibleFaculty = faculty.filter(member => {
    const search = facultySearch.trim().toLowerCase();
    return !search || member.name_of_professor.toLowerCase().includes(search) ||
      member.professor_id.toLowerCase().includes(search);
  });

  const loadData = useCallback(async (showLoading = true): Promise<{ batch: PanelBatch | null; failed: boolean }> => {
    if (showLoading) setLoading(true);
    setError(null);
    setSchemaPending(null);
    try {
      const [optionsResponse, batchResponse] = await Promise.all([
        fetch(`${endpoint}/options?year=${encodeURIComponent(year)}`, { credentials: 'include' }),
        fetch(`${endpoint}?year=${encodeURIComponent(year)}`, { credentials: 'include' }),
      ]);
      const [optionsData, batchData] = await Promise.all([
        optionsResponse.json().catch(() => ({})),
        batchResponse.json().catch(() => ({})),
      ]);
      if ([optionsResponse, batchResponse].some(item => item.status === 503) &&
          [optionsData, batchData].some(item => item?.code === 'SCHEMA_MIGRATION_PENDING')) {
        throw new SchemaPendingError();
      }
      if (!optionsResponse.ok) throw new Error(optionsData.error ?? `HTTP ${optionsResponse.status}`);
      if (!batchResponse.ok) throw new Error(batchData.error ?? `HTTP ${batchResponse.status}`);

      const nextFaculty: FacultyOption[] = optionsData.data?.faculty ?? [];
      const savedBatch: PanelBatch | null = batchData.data ?? null;
      setFaculty(nextFaculty);
      setStudents(optionsData.data?.students ?? []);
      setProjectTeams(optionsData.data?.teams ?? []);
      setBatch(savedBatch);
      setPanels(savedBatch?.panels ?? []);
      setSelectedFacultyIds(savedBatch
        ? savedBatch.panels.flatMap(panel => panel.faculty.map(member => member.professorId))
        : nextFaculty.map(member => member.professor_id));
      if (savedBatch) {
        setMinimumText(String(savedBatch.facultyPerPanel));
        setStep('review');
      } else {
        setStep('setup');
      }
      setDirty(false);
      return { batch: savedBatch, failed: false };
    } catch (loadError) {
      // The faculty list, teams and the user's selection are kept, so a transient or
      // pending-schema failure does not discard what the coordinator already chose.
      setBatch(null);
      setPanels([]);
      setStep('setup');
      if (loadError instanceof SchemaPendingError) {
        setSchemaPending(SCHEMA_PENDING_MESSAGE);
      } else {
        setError(loadError instanceof Error ? loadError.message : 'Failed to load panel data.');
      }
      return { batch: null, failed: true };
    } finally {
      if (showLoading) setLoading(false);
    }
  }, [endpoint, year]);

  useEffect(() => { void loadData(); }, [loadData]);

  function getError(data: { error?: string }, response: Response) {
    return data.error ?? `Request failed (HTTP ${response.status}).`;
  }

  async function reviewPanels() {
    if (dirty && !window.confirm('Discard unsaved panel edits and reload the saved assignments?')) return;
    setNotice(null);
    const result = await loadData();
    if (!result.failed && !result.batch)
      setNotice(`No ${kind} panels have been generated for ${year}. Generate panels to begin.`);
  }

  async function generatePanels() {
    setError(null);
    setNotice(null);
    setSaving(true);
    try {
      const response = await fetch(`${endpoint}/${year}/generate`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facultyIds: selectedFacultyIds, facultyPerPanel }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(getError(data, response));
      setBatch(data.data);
      setPanels(data.data.panels);
      setDirty(false);
      setStep('review');
      setNotice(`Generated and saved ${data.data.panels.length} panels for ${year}.`);
    } catch (generateError) {
      setError(generateError instanceof Error ? generateError.message : 'Failed to generate panels.');
    } finally {
      setSaving(false);
    }
  }

  function updatePanels(nextPanels: Panel[]) {
    setPanels(nextPanels);
    setDirty(true);
    setError(null);
    setNotice(null);
    setPanelNotes({});
  }

  function setPanelNote(panelNumber: number, type: 'error' | 'info', text: string) {
    setPanelNotes(previous => ({ ...previous, [panelNumber]: { type, text } }));
  }

  // Applies a helper result. Reasons and notes are shown inside the panel the user acted on.
  function applyEdit(panelNumber: number, result: EditResult<Panel>): boolean {
    if (!result.ok) {
      setPanelNote(panelNumber, 'error', result.reason);
      return false;
    }
    updatePanels(result.panels);
    setEditor(null);
    if (result.note) setPanelNote(panelNumber, 'info', result.note);
    return true;
  }

  function addFaculty(panelNumber: number, professorId: string) {
    if (!professorId || isFinalized || !batch) return;
    const selected = facultyById.get(professorId);
    if (!selected) return;
    const previousPanel = panels.find(panel => panel.faculty.some(member => member.professorId === professorId));
    if (previousPanel?.panelNumber === panelNumber) {
      setPanelNote(panelNumber, 'error', `${selected.name_of_professor} is already on this panel.`);
      return;
    }
    if (previousPanel) {
      const reason = moveBlockedReason(
        previousPanel, panels.find(panel => panel.panelNumber === panelNumber)!, minimumFaculty, maximumFaculty,
      );
      if (reason) {
        setPanelNote(panelNumber, 'error', reason);
        return;
      }
      if (!window.confirm(
        `This faculty is already assigned to Panel ${previousPanel.panelNumber}. Move faculty to current panel?`,
      )) return;
      applyEdit(panelNumber, moveMember(panels, professorId, panelNumber, minimumFaculty, maximumFaculty));
    } else {
      applyEdit(panelNumber, addMember(
        panels, panelNumber, { professorId, name: selected.name_of_professor }, maximumFaculty,
      ));
    }
    setPanelSearch(previous => ({ ...previous, [panelNumber]: '' }));
  }

  function removeFaculty(panelNumber: number, professorId: string) {
    const panel = panels.find(item => item.panelNumber === panelNumber);
    const member = panel?.faculty.find(item => item.professorId === professorId);
    if (!panel || !member || isFinalized) return;
    const blocked = removeBlockedReason(panel, minimumFaculty);
    if (blocked) {
      // At the minimum: show the reason next to the panel and offer Replace or move-in.
      setPanelNote(panelNumber, 'error', blocked);
      setEditor({ mode: 'absent', panelNumber, professorId });
      return;
    }
    if (!window.confirm(`Remove ${member.name} from ${panel.panelName}?`)) return;
    applyEdit(panelNumber, removeMember(panels, panelNumber, professorId, minimumFaculty));
  }

  function replaceFaculty(panelNumber: number, outId: string, incomingId: string) {
    const incoming = facultyById.get(incomingId);
    if (!incoming || !incomingId) return;
    applyEdit(panelNumber, replaceMember(
      panels, panelNumber, outId, { professorId: incomingId, name: incoming.name_of_professor },
    ));
  }

  function swapFaculty(panelNumber: number, firstId: string, secondId: string) {
    if (!secondId) return;
    applyEdit(panelNumber, swapMembers(panels, firstId, secondId));
  }

  function moveFacultyToPanel(panelNumber: number, professorId: string, targetPanel: string) {
    if (!targetPanel) return;
    applyEdit(panelNumber, moveMember(panels, professorId, Number(targetPanel), minimumFaculty, maximumFaculty));
  }

  function removeAbsentWithMoveIn(panelNumber: number, absentId: string, donorId: string) {
    if (!donorId) return;
    applyEdit(panelNumber, removeWithMoveIn(
      panels, panelNumber, absentId, donorId, minimumFaculty, maximumFaculty,
    ));
  }
  function setChair(panelNumber: number, professorId: string) {
    if (isFinalized) return;
    updatePanels(panels.map(panel => panel.panelNumber === panelNumber
      ? {
          ...panel,
          faculty: panel.faculty.map(member => ({ ...member, isChair: member.professorId === professorId })),
        }
      : panel));
  }

  function moveFaculty(panelNumber: number, index: number, direction: -1 | 1) {
    if (isFinalized) return;
    updatePanels(panels.map(panel => {
      if (panel.panelNumber !== panelNumber) return panel;
      const target = index + direction;
      if (target < 0 || target >= panel.faculty.length) return panel;
      const members = [...panel.faculty];
      [members[index], members[target]] = [members[target], members[index]];
      return { ...panel, faculty: members.map((member, order) => ({ ...member, order: order + 1 })) };
    }));
  }

  async function moveAssignment(itemKey: string, toPanelNumber: number) {
    if (!canMoveAssignments || movingKey || dirty) return;
    const body = kind === 'project'
      ? { moves: [{ teamId: itemKey, toPanelNumber }] }
      : { moves: [{ entryNumber: itemKey, toPanelNumber }] };
    setMovingKey(itemKey);
    setError(null);
    setNotice(null);
    setSchemaPending(null);
    try {
      const response = await fetch(`${endpoint}/${year}/assignments`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 503 && data.code === 'SCHEMA_MIGRATION_PENDING') {
        setSchemaPending(SCHEMA_PENDING_MESSAGE);
        return;
      }
      if (!response.ok) throw new Error(getError(data, response));
      setBatch(data.data);
      setPanels(data.data.panels);
      setNotice(kind === 'project'
        ? `Team moved to Panel ${toPanelNumber}.`
        : `Student moved to Panel ${toPanelNumber}.`);
    } catch (moveError) {
      setError(moveError instanceof Error ? moveError.message : 'Failed to move the assignment.');
    } finally {
      setMovingKey(null);
    }
  }

  function renderMoveControl(panel: Panel, itemKey: string, label: string) {
    const targets = panels.filter(other => other.panelNumber !== panel.panelNumber);
    return (
      <select name="select"
        aria-label={`Move ${label} to another panel`}
        value=""
        disabled={!!movingKey || dirty || targets.length === 0}
        title={dirty ? 'Save or discard faculty edits before moving assignments.' : undefined}
        onChange={event => { if (event.target.value) void moveAssignment(itemKey, Number(event.target.value)); }}
        style={{ ...inputStyle, width: 'auto', minWidth: 120, marginLeft: 8, padding: '3px 6px', fontSize: 12 }}
      >
        <option value="">{movingKey === itemKey ? 'Moving…' : 'Move to…'}</option>
        {targets.map(target => (
          <option key={target.panelNumber} value={target.panelNumber}>{target.panelName}</option>
        ))}
      </select>
    );
  }

  async function saveModifications() {
    if (!batch || isFinalized) return false;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`${endpoint}/${year}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          panels: panels.map(panel => ({
            panelNumber: panel.panelNumber,
            faculty: panel.faculty.map(member => ({
              professorId: member.professorId,
              isChair: member.isChair,
            })),
          })),
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(getError(data, response));
      setBatch(data.data);
      setPanels(data.data.panels);
      setDirty(false);
      setNotice('Panel modifications saved.');
      return true;
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save panel modifications.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  // D1: change the stored minimum of a DRAFT batch. Pending panel edits are sent in the same
  // request, so the server validates exactly what the user sees against the new bounds.
  const reviewMinimum = parseMinimumFaculty(minimumText);
  const minimumUnchanged = !!batch && reviewMinimum === batch.facultyPerPanel;
  const minimumProblem = batch
    ? panelSizeError(panels.map(panel => ({ panelNumber: panel.panelNumber, facultyCount: panel.faculty.length })), reviewMinimum)
    : null;

  async function applyMinimum() {
    if (!batch || isFinalized || minimumProblem || minimumUnchanged) return;
    setSavingMinimum(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`${endpoint}/${year}`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          facultyPerPanel: reviewMinimum,
          panels: panels.map(panel => ({
            panelNumber: panel.panelNumber,
            faculty: panel.faculty.map(member => ({ professorId: member.professorId, isChair: member.isChair })),
          })),
        }),
      });
      const data = await response.json().catch(() => ({}));
      if (response.status === 503 && data.code === 'SCHEMA_MIGRATION_PENDING') {
        setSchemaPending(SCHEMA_PENDING_MESSAGE);
        return;
      }
      if (!response.ok) throw new Error(getError(data, response));
      setBatch(data.data);
      setPanels(data.data.panels);
      setMinimumText(String(data.data.facultyPerPanel));
      setDirty(false);
      setNotice(`Minimum faculty per panel saved: ${data.data.facultyPerPanel} (maximum ${data.data.maxFacultyPerPanel}).`);
    } catch (minimumError) {
      setError(minimumError instanceof Error ? minimumError.message : 'Failed to save the minimum faculty per panel.');
    } finally {
      setSavingMinimum(false);
    }
  }

  async function finalizePanels() {
    if (!batch || isFinalized || finalizeInFlight.current) return;
    if (!window.confirm(
      `Mark ${kind} panels for ${year} as Done?\n\n`
      + 'The panels become read-only and cannot be edited again. Students, faculty and coordinators '
      + 'will each receive a notification with a link to the panel allocation CSV.',
    )) return;
    finalizeInFlight.current = true;
    try {
      if (dirty && !(await saveModifications())) return;
      setFinalizing(true);
      setError(null);
      setNotice(null);
      const response = await fetch(`${endpoint}/${year}/finalize`, {
        method: 'POST',
        credentials: 'include',
      });
      const data = await response.json();
      if (!response.ok) throw new Error(getError(data, response));
      const students = Number(data.studentNotificationCount);
      const facultyCount = Number(data.facultyNotificationCount);
      const counts = Number.isFinite(students) && Number.isFinite(facultyCount)
        ? ` Notifications sent with the CSV link: ${students} student(s), ${facultyCount} faculty and coordinator(s).`
        : ` Notifications sent with the CSV link: ${Number(data.notificationCount) || 0}.`;
      const refresh = await loadData(false);
      if (!refresh.failed) setNotice(`Finalized ${kind} panels for ${year}.${counts}`);
    } catch (finalizeError) {
      setError(finalizeError instanceof Error ? finalizeError.message : 'Failed to finalize panels.');
    } finally {
      finalizeInFlight.current = false;
      setFinalizing(false);
    }
  }

  function downloadFinalCsv() {
    if (!batch?.allocationFileId) return;
    window.location.assign(`/api/panel-files/${batch.allocationFileId}`);
  }

  function closeDialog() {
    if (dirty && !window.confirm('Discard unsaved panel edits and close panel management?')) return;
    onClose();
  }

  const kindLabel = kind === 'project' ? 'Project' : 'Internship';

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="panel-management-title" style={overlayStyle}>
      <section style={dialogStyle}>
        <header style={{ ...headerStyle, background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, ${accentColor} 100%)` }}>
          <div>
            <p id="panel-management-title" style={{ margin: 0, color: 'var(--ds-on-brand)', fontSize: 18, fontWeight: 700 }}>
              {kindLabel} Panel Management
            </p>
            <p style={{ margin: '4px 0 0', color: 'rgba(255,255,255,0.75)', fontSize: 13 }}>
              Generate once, review assignments, manage faculty, and finalize.
            </p>
          </div>
          <button type="button" aria-label="Close panel management" onClick={closeDialog} style={closeButtonStyle}>×</button>
        </header>

        <div style={bodyStyle}>
          <div style={toolbarStyle}>
            {mode === 'both' && (
              <label style={labelStyle}>
                Panel type
                <select name="kind"
                  value={kind}
                  onChange={event => {
                    if (dirty && !window.confirm('Discard unsaved panel edits and switch panel type?')) return;
                    setKind(event.target.value as PanelKind);
                  }}
                  style={inputStyle}
                >
                  <option value="project">Project Panels</option>
                  <option value="internship">Internship Panels</option>
                </select>
              </label>
            )}
            <label style={labelStyle}>
              Session year
              <select name="year"
                value={year}
                onChange={event => {
                  if (dirty && !window.confirm('Discard unsaved panel edits and switch session year?')) return;
                  setYear(event.target.value);
                }}
                style={inputStyle}
              >
                {[...new Set([...YEARS, year])].sort().map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <button type="button" disabled={loading} onClick={() => void reviewPanels()} style={secondaryButtonStyle}>
              {loading ? 'Loading…' : 'Review Panels'}
            </button>
            {batch && <span style={statusStyle(batch.status, accentColor)}>{batch.status === 'FINALIZED' ? 'Finalized' : 'Draft'}</span>}
          </div>

          {schemaPending && <div role="alert" style={messageStyle('error')}>{schemaPending}</div>}
          {error && <div role="alert" style={messageStyle('error')}>{error}</div>}
          {notice && <div role="status" style={messageStyle('success')}>{notice}</div>}
          {loading ? (
            <div style={emptyStyle}>Loading faculty, students, and saved panels…</div>
          ) : step === 'setup' ? (
            <div style={sectionStyle}>
              <div>
                <h2 style={sectionTitleStyle}>Generate panels for {year}</h2>
                <p style={helperStyle}>
                  Faculty and students are loaded from your school. Generation is saved immediately and can only run once per panel type and year.
                </p>
              </div>
              <label style={labelStyle}>
                Search faculty
                <input name="search-name-or-faculty-id" value={facultySearch} onChange={event => setFacultySearch(event.target.value)} placeholder="Search name or faculty ID" style={inputStyle} />
              </label>
              {faculty.length === 0 ? (
                <div style={emptyStyle}>No faculty are available for this school and panel type.</div>
              ) : (
                <div style={facultyGridStyle}>
                  {visibleFaculty.map(person => (
                    <label key={person.professor_id} style={facultyCardStyle}>
                      <input name="input"
                        type="checkbox"
                        checked={selectedFacultyIds.includes(person.professor_id)}
                        onChange={() => setSelectedFacultyIds(previous => previous.includes(person.professor_id)
                          ? previous.filter(id => id !== person.professor_id)
                          : [...previous, person.professor_id])}
                      />
                      <span>
                        <strong>{person.name_of_professor}</strong>
                        <small style={mutedTextStyle}>{person.professor_id} · {person.school}{person.status ? ` · ${person.status}` : ''}</small>
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <div style={toolbarStyle}>
                <label style={labelStyle}>
                  Minimum faculty per panel
                  <input name="minimumtext"
                    type="number"
                    min={1}
                    max={selectedFacultyIds.length}
                    value={minimumText}
                    onChange={event => setMinimumText(event.target.value)}
                    style={inputStyle}
                  />
                </label>
                <span style={helperStyle}>
                  {selectedFacultyIds.length} faculty selected · {kind === 'project'
                    ? `${projectTeams.length} teams / ${students.length} students`
                    : `${students.length} students`}
                </span>
              </div>
              {!batch && facultyCountProblem && <div role="alert" style={helperStyle}>{facultyCountProblem}</div>}
              {kind === 'project' && projectTeams.length > 0 && (
                <details style={studentsDetailsStyle}>
                  <summary>Eligible Form-1 teams ({projectTeams.length}) · assigned as indivisible units</summary>
                  <ul style={studentListStyle}>
                    {projectTeams.map(team => (
                      <li key={team.teamId}>
                        <strong>{team.groupId}</strong>: {team.members.map(member =>
                          `${member.name} (${member.entry_number})`,
                        ).join(', ')}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {batch ? (
                <div style={emptyStyle}>A panel set already exists for this year. Review the saved panels instead of generating again.</div>
              ) : (
                <button
                  type="button"
                  disabled={saving || facultyCountProblem !== null || schemaPending !== null}
                  title={schemaPending ? 'Unavailable until the pending database update is applied.' : undefined}
                  onClick={() => void generatePanels()}
                  style={primaryButtonStyle(accentColor)}
                >
                  {saving ? 'Generating and saving…' : 'Generate Panels'}
                </button>
              )}
            </div>
          ) : (
            <div style={sectionStyle}>
              <div style={statsGridStyle}>
                {[
                  ['Panels', batch?.stats.panelCount ?? panels.length],
                  ['Faculty', batch?.stats.facultyCount ?? assignedFacultyIds.size],
                  ['Students', batch?.stats.studentCount ?? students.length],
                  ['Avg. students / panel', batch?.stats.averageStudentsPerPanel ?? 0],
                ].map(([label, value]) => (
                  <div key={label} style={statCardStyle}>
                    <strong style={{ display: 'block', fontSize: 20, color: 'var(--ds-brand-text)' }}>{value}</strong>
                    <span style={helperStyle}>{label}</span>
                  </div>
                ))}
              </div>
              {batch && canManageAssignments && !isFinalized && (
                <div style={toolbarStyle}>
                  <label style={labelStyle}>
                    Minimum faculty per panel
                    <input name="minimumtext-2"
                      type="number"
                      min={1}
                      value={minimumText}
                      onChange={event => setMinimumText(event.target.value)}
                      style={{ ...inputStyle, minWidth: 120 }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={savingMinimum || saving || finalizing || minimumUnchanged || minimumProblem !== null}
                    title={minimumProblem ?? (minimumUnchanged ? 'Change the value to save a new minimum.' : undefined)}
                    onClick={() => void applyMinimum()}
                    style={secondaryButtonStyle}
                  >
                    {savingMinimum ? 'Saving…' : 'Save minimum'}
                  </button>
                  <span style={helperStyle}>
                    Maximum is the minimum plus one.
                    {panels.length > 0 && ` Current panels hold ${Math.min(...panels.map(panel => panel.faculty.length))}–${Math.max(...panels.map(panel => panel.faculty.length))} members.`}
                  </span>
                  {minimumProblem && minimumText.trim() !== '' && !minimumUnchanged && (
                    <div role="status" style={helperStyle}>{minimumProblem}</div>
                  )}
                </div>
              )}
              {panels.length > 0 && !isFinalized && (
                <div style={unassignedStyle} data-testid="unassigned-faculty">
                  <strong>Unassigned faculty ({unassignedList.length})</strong>
                  <small style={mutedTextStyle}>
                    {unassignedList.length === 0
                      ? 'Every faculty member of the school is on a panel. Use Swap or Move to rearrange.'
                      : unassignedList.map(person => `${person.name_of_professor} (${person.professor_id})`).join(', ') + '. Use Replace to substitute one for an absent member.'}
                  </small>
                </div>
              )}
              {panels.length === 0 ? (
                <div style={emptyStyle}>No panels have been generated for this year.</div>
              ) : (
                <div style={panelGridStyle}>
                  {panels.map(panel => {
                    const assignedElsewhere = new Set(
                      panels.flatMap(other => other.panelNumber === panel.panelNumber
                        ? []
                        : other.faculty.map(member => member.professorId)),
                    );
                    const query = panelSearch[panel.panelNumber]?.trim().toLowerCase() ?? '';
                    const choices = faculty.filter(person =>
                      (!query || person.name_of_professor.toLowerCase().includes(query) ||
                        person.professor_id.toLowerCase().includes(query)),
                    );
                    return (
                      <article key={panel.id} style={panelCardStyle}>
                        <header style={panelHeaderStyle}>
                          <div>
                            <strong style={{ color: 'var(--ds-brand-text)' }}>{panel.panelName}</strong>
                            <small style={{ display: 'block', color: 'var(--ds-text-secondary)', marginTop: 3 }}>Panel ID: {panel.id}</small>
                          </div>
                          <span style={statusStyle('DRAFT', accentColor)}>
                            {panel.facultyCount} faculty · {panel.studentCount} students
                          </span>
                        </header>

                        <div style={memberListStyle}>
                          {panel.faculty.map((member, index) => (
                            <div key={member.professorId} style={memberRowStyle}>
                              <span style={orderStyle}>{index + 1}</span>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <strong style={{ display: 'block', color: 'var(--ds-text-strong)' }}>{member.name}</strong>
                                <small style={mutedTextStyle}>
                                  {member.professorId} · Load {facultyLoad.get(member.professorId) ?? 0} panel(s)
                                </small>
                              </div>
                              {!isFinalized && (
                                <div style={memberActionsStyle}>
                                  <button type="button" title="Set as panel chair" aria-label={`Set ${member.name} as chair`} onClick={() => setChair(panel.panelNumber, member.professorId)} style={member.isChair ? chairButtonStyle : iconButtonStyle}>
                                    {member.isChair ? 'Chair' : 'Set chair'}
                                  </button>
                                  <button type="button" aria-label="Move faculty up" title={index === 0 ? 'Already first on this panel.' : 'Move up'} disabled={index === 0} onClick={() => moveFaculty(panel.panelNumber, index, -1)} style={iconButtonStyle}>↑</button>
                                  <button type="button" aria-label="Move faculty down" title={index === panel.faculty.length - 1 ? 'Already last on this panel.' : 'Move down'} disabled={index === panel.faculty.length - 1} onClick={() => moveFaculty(panel.panelNumber, index, 1)} style={iconButtonStyle}>↓</button>
                                  <button type="button" aria-label={`Replace ${member.name}`} onClick={() => setEditor(editor?.mode === 'replace' && editor.professorId === member.professorId ? null : { mode: 'replace', panelNumber: panel.panelNumber, professorId: member.professorId })} style={iconButtonStyle}>Replace</button>
                                  <button type="button" aria-label={`Swap ${member.name}`} disabled={panels.length < 2} title={panels.length < 2 ? 'Swap needs at least two panels.' : undefined} onClick={() => setEditor(editor?.mode === 'swap' && editor.professorId === member.professorId ? null : { mode: 'swap', panelNumber: panel.panelNumber, professorId: member.professorId })} style={iconButtonStyle}>Swap</button>
                                  <button type="button" aria-label={`Move ${member.name} to another panel`} disabled={panels.length < 2} title={panels.length < 2 ? 'Move needs at least two panels.' : undefined} onClick={() => setEditor(editor?.mode === 'move' && editor.professorId === member.professorId ? null : { mode: 'move', panelNumber: panel.panelNumber, professorId: member.professorId })} style={iconButtonStyle}>Move</button>
                                  <button type="button" aria-label={`Remove ${member.name} (absent)`} title={removeBlockedReason(panel, minimumFaculty) ?? 'Remove an absent faculty member'} onClick={() => removeFaculty(panel.panelNumber, member.professorId)} style={removeButtonStyle}>Remove (absent)</button>
                                </div>
                              )}
                              {!isFinalized && editor?.professorId === member.professorId && editor.panelNumber === panel.panelNumber && (
                                <div style={editorStyle} data-testid="faculty-edit-panel">
                                  {editor.mode === 'replace' && (
                                    unassignedList.length === 0 ? (
                                      <small style={mutedTextStyle}>No unassigned faculty are available to replace {member.name}. Use Swap or Move.</small>
                                    ) : (
                                      <select name="select-2" aria-label={`Replace ${member.name} with`} value="" onChange={event => replaceFaculty(panel.panelNumber, member.professorId, event.target.value)} style={inputStyle}>
                                        <option value="">Replace {member.name} with unassigned faculty…</option>
                                        {unassignedList.map(person => <option key={person.professor_id} value={person.professor_id}>{person.name_of_professor} ({person.professor_id})</option>)}
                                      </select>
                                    )
                                  )}
                                  {editor.mode === 'swap' && (
                                    <select name="select-3" aria-label={`Swap ${member.name} with`} value="" onChange={event => swapFaculty(panel.panelNumber, member.professorId, event.target.value)} style={inputStyle}>
                                      <option value="">Swap {member.name} with…</option>
                                      {panels.filter(other => other.panelNumber !== panel.panelNumber).flatMap(other => other.faculty.map(person => (
                                        <option key={person.professorId} value={person.professorId}>{person.name} — {other.panelName}</option>
                                      )))}
                                    </select>
                                  )}
                                  {editor.mode === 'move' && (
                                    <>
                                      <select name="select-4" aria-label={`Move ${member.name} to`} value="" onChange={event => moveFacultyToPanel(panel.panelNumber, member.professorId, event.target.value)} style={inputStyle}>
                                        <option value="">Move {member.name} to…</option>
                                        {panels.filter(other => other.panelNumber !== panel.panelNumber).map(other => {
                                          const reason = moveBlockedReason(panel, other, minimumFaculty, maximumFaculty);
                                          return <option key={other.panelNumber} value={other.panelNumber} disabled={reason !== null}>{other.panelName}{reason ? ' — unavailable' : ''}</option>;
                                        })}
                                      </select>
                                      {panels.filter(other => other.panelNumber !== panel.panelNumber).map(other => moveBlockedReason(panel, other, minimumFaculty, maximumFaculty)).find(Boolean) && (
                                        <small style={mutedTextStyle}>
                                          {Array.from(new Set(panels.filter(other => other.panelNumber !== panel.panelNumber).map(other => moveBlockedReason(panel, other, minimumFaculty, maximumFaculty)).filter(Boolean))).join(' ')}
                                        </small>
                                      )}
                                    </>
                                  )}
                                  {editor.mode === 'absent' && (
                                    <>
                                      <small style={mutedTextStyle}>
                                        {removeBlockedReason(panel, minimumFaculty) ?? `${member.name} can be removed.`}
                                      </small>
                                      {unassignedList.length > 0 ? (
                                        <select name="select-5" aria-label={`Replace absent ${member.name} with`} value="" onChange={event => replaceFaculty(panel.panelNumber, member.professorId, event.target.value)} style={inputStyle}>
                                          <option value="">Replace with unassigned faculty…</option>
                                          {unassignedList.map(person => <option key={person.professor_id} value={person.professor_id}>{person.name_of_professor} ({person.professor_id})</option>)}
                                        </select>
                                      ) : (
                                        <small style={mutedTextStyle}>No unassigned faculty are available to replace {member.name}.</small>
                                      )}
                                      {(() => {
                                        const donors = moveInDonors(panels, panel.panelNumber, minimumFaculty).filter(person => panel.faculty.length < maximumFaculty && person.professorId !== member.professorId);
                                        return donors.length > 0 ? (
                                          <select name="select-6" aria-label={`Move in faculty to replace ${member.name}`} value="" onChange={event => removeAbsentWithMoveIn(panel.panelNumber, member.professorId, event.target.value)} style={inputStyle}>
                                            <option value="">Move in from a panel above its minimum…</option>
                                            {donors.map(person => <option key={person.professorId} value={person.professorId}>{person.name} — {panels.find(other => other.faculty.some(item => item.professorId === person.professorId))?.panelName}</option>)}
                                          </select>
                                        ) : (
                                          <small style={mutedTextStyle}>No panel has a spare member above its minimum of {minimumFaculty} to move in.</small>
                                        );
                                      })()}
                                    </>
                                  )}
                                  <button type="button" onClick={() => setEditor(null)} style={iconButtonStyle}>Cancel</button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                        {panelNotes[panel.panelNumber] && (
                          <div role={panelNotes[panel.panelNumber].type === 'error' ? 'alert' : 'status' } data-testid="panel-note" style={panelNoteStyle(panelNotes[panel.panelNumber].type)}>
                            {panelNotes[panel.panelNumber].text}
                          </div>
                        )}

                        {!isFinalized && (
                          <div style={addFacultyStyle}>
                            <label style={labelStyle}>
                              Add or move faculty
                              <input name="search-faculty-name-or-id"
                                value={panelSearch[panel.panelNumber] ?? ''}
                                onChange={event => setPanelSearch(previous => ({ ...previous, [panel.panelNumber]: event.target.value }))}
                                placeholder="Search faculty name or ID"
                                style={inputStyle}
                              />
                            </label>
                            <select name="select-7"
                              aria-label={`Add faculty to ${panel.panelName}`}
                              value=""
                              disabled={panel.faculty.length >= maximumFaculty}
                              title={panel.faculty.length >= maximumFaculty ? `Panel is at the maximum of ${maximumFaculty}. Use Replace, Swap or Move out first.` : undefined}
                              onChange={event => addFaculty(panel.panelNumber, event.target.value)}
                              style={inputStyle}
                            >
                              <option value="">Select faculty…</option>
                              {choices.map(person => (
                                <option key={person.professor_id} value={person.professor_id}>
                                  {person.name_of_professor} ({person.professor_id})
                                  {assignedElsewhere.has(person.professor_id) ? ' — assigned elsewhere' : ''}
                                </option>
                              ))}
                            </select>
                            <small style={mutedTextStyle}>
                              {panel.faculty.length}/{maximumFaculty} members · minimum {minimumFaculty}
                              {panel.faculty.length >= maximumFaculty && ` · At the maximum: use Replace, Swap or Move out before adding.`}
                              {panel.faculty.length <= minimumFaculty && ` · At the minimum: use Replace or Swap instead of removing.`}
                            </small>
                          </div>
                        )}

                        {kind === 'project' && batch?.projectTeamAllocationEnabled ? (
                          <details style={studentsDetailsStyle}>
                            <summary>Assigned teams ({panel.teams?.length ?? 0}) · {panel.studentCount} students</summary>
                            {!panel.teams?.length ? (
                              <p style={helperStyle}>No teams are assigned to this panel.</p>
                            ) : (
                              <ul style={studentListStyle}>
                                {panel.teams.map(team => (
                                  <li key={team.teamId}>
                                    <strong>{team.groupId}</strong>
                                    {canMoveAssignments && renderMoveControl(panel, team.teamId, `team ${team.groupId}`)}
                                    <ul>
                                      {team.members.map(student => (
                                        <li key={student.entryNumber}>
                                          {student.name} <span style={mutedTextStyle}>({student.entryNumber})</span>
                                        </li>
                                      ))}
                                    </ul>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </details>
                        ) : (
                          <details style={studentsDetailsStyle}>
                            <summary>{kind === 'project' ? 'Historical assigned students' : 'Assigned students'} ({panel.studentCount})</summary>
                            {panel.students.length === 0 ? (
                              <p style={helperStyle}>No students are assigned to this panel.</p>
                            ) : (
                              <ul style={studentListStyle}>
                                {panel.students.map(student => (
                                  <li key={student.entryNumber}>
                                    {student.name} <span style={mutedTextStyle}>({student.entryNumber})</span>
                                    {kind === 'internship' && canMoveAssignments &&
                                      renderMoveControl(panel, student.entryNumber, student.name)}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </details>
                        )}
                      </article>
                    );
                  })}
                </div>
              )}

              {isLegacyProjectBatch && canManageAssignments && batch?.status === 'DRAFT' && (
                <div role="status" style={emptyStyle}>
                  These panels were generated before team assignments were tracked, so teams cannot be moved between panels. Faculty can still be edited.
                </div>
              )}
              {isFinalized && <div role="status" style={messageStyle('success')}>These assignments are finalized and read-only.</div>}
              <div style={footerStyle}>
                {!isFinalized && (
                  <button type="button" disabled={!dirty || saving || finalizing} onClick={() => void saveModifications()} style={secondaryButtonStyle}>
                    {saving ? 'Saving…' : 'Save modifications'}
                  </button>
                )}
                {isFinalized && batch?.allocationFileId && (
                  <button type="button" onClick={downloadFinalCsv} style={secondaryButtonStyle}>
                    Download finalized CSV
                  </button>
                )}
                {!isFinalized && (
                  <button type="button" disabled={saving || finalizing || dirty} onClick={() => void finalizePanels()} style={primaryButtonStyle(accentColor)}>
                    {finalizing ? 'Sending…' : 'Done'}
                  </button>
                )}
                <button type="button" onClick={closeDialog} style={secondaryButtonStyle}>Close</button>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

const overlayStyle: React.CSSProperties = {
  position: 'fixed', inset: 0, zIndex: 600, background: 'rgba(15,23,42,0.62)',
  display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
};
const dialogStyle: React.CSSProperties = {
  width: '100%', maxWidth: 1120, maxHeight: '94vh', display: 'flex', flexDirection: 'column',
  background: 'var(--ds-surface)', borderRadius: 14, overflow: 'hidden', boxShadow: '0 16px 60px rgba(0,0,0,0.28)',
};
const headerStyle: React.CSSProperties = {
  padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16,
};
const bodyStyle: React.CSSProperties = { padding: 24, display: 'flex', flexDirection: 'column', gap: 16, overflowY: 'auto' };
const toolbarStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 12 };
const sectionStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 16 };
const sectionTitleStyle: React.CSSProperties = { margin: 0, color: 'var(--ds-text-strong)', fontSize: 18 };
const labelStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--ds-text-body)', fontSize: 12, fontWeight: 700 };
const inputStyle: React.CSSProperties = { width: '100%', minWidth: 170, padding: '9px 11px', border: '1px solid var(--ds-border-strong)', borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', fontSize: 13 };
const helperStyle: React.CSSProperties = { margin: '4px 0 0', color: 'var(--ds-text-secondary)', fontSize: 13 };
const mutedTextStyle: React.CSSProperties = { display: 'block', color: 'var(--ds-text-secondary)', fontSize: 11, marginTop: 3 };
const facultyGridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 8, maxHeight: 300, overflowY: 'auto' };
const facultyCardStyle: React.CSSProperties = { display: 'flex', alignItems: 'flex-start', gap: 10, padding: 12, border: '1px solid var(--ds-border)', borderRadius: 8, color: 'var(--ds-text-strong)', fontSize: 13 };
const statsGridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10 };
const statCardStyle: React.CSSProperties = { padding: 14, border: '1px solid var(--ds-border)', borderRadius: 9, background: 'var(--ds-surface-neutral)' };
const panelGridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 390px), 1fr))', gap: 12 };
const panelCardStyle: React.CSSProperties = { border: '1px solid var(--ds-border)', borderRadius: 10, padding: 14, minWidth: 0 };
const panelHeaderStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingBottom: 10, marginBottom: 10, borderBottom: '1px solid var(--ds-border)' };
const memberListStyle: React.CSSProperties = { display: 'flex', flexDirection: 'column', gap: 6 };
const memberRowStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 4px', borderBottom: '1px solid var(--ds-surface-subtle)' };
const memberActionsStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 4 };
const orderStyle: React.CSSProperties = { width: 22, color: 'var(--ds-text-subtle)', fontSize: 12 };
const addFacultyStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 220px), 1fr))', alignItems: 'end', gap: 8, marginTop: 12 };
const studentsDetailsStyle: React.CSSProperties = { marginTop: 12, paddingTop: 10, borderTop: '1px solid var(--ds-border)', color: 'var(--ds-x-fg-334155)', fontSize: 13 };
const studentListStyle: React.CSSProperties = { maxHeight: 150, overflowY: 'auto', paddingLeft: 20, lineHeight: 1.8 };
const footerStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8, paddingTop: 12, borderTop: '1px solid var(--ds-border)' };
const closeButtonStyle: React.CSSProperties = { background: 'rgba(255,255,255,0.16)', border: 0, borderRadius: 6, color: 'var(--ds-on-brand)', fontSize: 24, width: 34, height: 34, cursor: 'pointer' };
const secondaryButtonStyle: React.CSSProperties = { padding: '8px 13px', border: '1px solid var(--ds-border-strong)', borderRadius: 7, background: 'var(--ds-bg)', color: 'var(--ds-x-fg-334155)', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const removeButtonStyle: React.CSSProperties = { padding: '5px 7px', border: '1px solid var(--ds-error-border)', borderRadius: 6, background: 'var(--ds-error-soft)', color: 'var(--ds-error-text)', fontSize: 11, cursor: 'pointer' };
const iconButtonStyle: React.CSSProperties = { width: 28, height: 28, border: '1px solid var(--ds-border)', borderRadius: 6, background: 'var(--ds-surface)', color: 'var(--ds-text-body)', cursor: 'pointer' };
const chairButtonStyle: React.CSSProperties = { padding: '5px 7px', border: '1px solid var(--ds-warning-border)', borderRadius: 6, background: 'var(--ds-warning-soft)', color: 'var(--ds-warning-text)', fontSize: 11, cursor: 'default' };
const emptyStyle: React.CSSProperties = { padding: 24, textAlign: 'center', background: 'var(--ds-surface-neutral)', border: '1px solid var(--ds-border)', borderRadius: 8, color: 'var(--ds-text-secondary)', fontSize: 13 };

function primaryButtonStyle(accentColor: string): React.CSSProperties {
  return { padding: '9px 15px', border: 0, borderRadius: 7, background: accentColor, color: 'var(--ds-on-brand)', fontSize: 13, fontWeight: 700, cursor: 'pointer' };
}

function statusStyle(status: 'DRAFT' | 'FINALIZED', accentColor: string): React.CSSProperties {
  return {
    padding: '5px 10px', borderRadius: 20,
    background: status === 'FINALIZED' ? 'var(--ds-success-soft)' : `color-mix(in srgb, ${accentColor} 7.8%, transparent)`,
    color: status === 'FINALIZED' ? 'var(--ds-success-text)' : 'var(--ds-brand-text)',
    fontSize: 11, fontWeight: 700,
  };
}

function messageStyle(type: 'error' | 'success'): React.CSSProperties {
  return {
    margin: 0, padding: '10px 12px', borderRadius: 7,
    background: type === 'error' ? 'var(--ds-error-soft)' : 'var(--ds-success-soft)',
    border: `1px solid ${type === 'error' ? 'var(--ds-error-border)' : 'var(--ds-success-border)'}`,
    color: type === 'error' ? 'var(--ds-error-text)' : 'var(--ds-success-text)', fontSize: 13,
  };
}

const editorStyle: React.CSSProperties = { flexBasis: '100%', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 8, background: 'var(--ds-surface-neutral)', borderRadius: 7 };
const unassignedStyle: React.CSSProperties = { padding: 12, border: '1px dashed var(--ds-border-strong)', borderRadius: 9, color: 'var(--ds-x-fg-334155)', fontSize: 13 };
const panelNoteStyle = (type: 'error' | 'info'): React.CSSProperties => ({ marginTop: 8, padding: '8px 10px', borderRadius: 7, fontSize: 12, background: type === 'error' ? 'var(--ds-error-soft)' : 'var(--ds-info-soft)', color: type === 'error' ? 'var(--ds-error-text)' : 'var(--ds-info-text)', border: type === 'error' ? '1px solid var(--ds-error-border)' : '1px solid var(--ds-info-border)' });
