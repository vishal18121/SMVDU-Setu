import { useCallback, useEffect, useRef, useState } from 'react';

interface Faculty {
  professor_id: string;
  professor_name: string;
  domains: string[];
  max_teams: number;
  is_available: boolean;
  current_load: number;
}

interface Allocation {
  // project_mentor_teams.id is BIGSERIAL; node-postgres returns it as a string.
  team_id: string;
  group_id: string;
  project_title: string;
  domain: string;
  submission_sequence: number;
  team_members: { entryNumber: string; name: string }[];
  status?: 'ALLOCATED' | 'WAITLISTED';
  faculty_preferences?: unknown;
  reason?: string | null;
  assignedProfessorId?: string | null;
  assignedProfessorName?: string | null;
  assignment?: {
    status: 'ALLOCATED' | 'WAITLISTED';
    professor_id: string | null;
    professor_name: string | null;
    preference_rank: number | null;
  } | null;
}

interface AllocationRun {
  // project_mentor_allocation_runs.id is BIGSERIAL; node-postgres returns it as a string.
  id: string;
  status: 'EXECUTED' | 'PUBLISHED';
  executed_at: string;
  published_at?: string | null;
}

interface Props {
  accentColor: string;
  sessionYear: string;
  onClose: () => void;
}

export const MAX_TEAMS_PER_FACULTY = 4;

export function clampCapacity(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(MAX_TEAMS_PER_FACULTY, Math.max(0, Math.trunc(value)));
}

function rankedPreferences(value: unknown): { professorId: string; rank: number }[] {
  let list = value;
  if (typeof list === 'string') {
    try { list = JSON.parse(list); } catch { return []; }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map((item, index) => typeof item === 'string'
      ? { professorId: item, rank: index + 1 }
      : { professorId: String(item?.professorId ?? item?.professor_id ?? ''), rank: Number(item?.rank ?? index + 1) })
    .filter(item => item.professorId)
    .sort((a, b) => a.rank - b.rank);
}

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: 'include',
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  });
  const text = await response.text();
  let data: Record<string, unknown> = {};
  try {
    if (text) data = JSON.parse(text);
  } catch {
    throw new Error(`Unexpected server response (${response.status}).`);
  }
  if (!response.ok) throw new Error(String(data.error ?? `Request failed (${response.status}).`));
  return data as T;
}

export function ProjectMentorAllocationDialog({ accentColor, sessionYear, onClose }: Props) {
  const [year, setYear] = useState(sessionYear);
  const [faculty, setFaculty] = useState<Faculty[]>([]);
  const [savedFaculty, setSavedFaculty] = useState<Faculty[]>([]);
  const [teams, setTeams] = useState<Allocation[]>([]);
  const [preview, setPreview] = useState<Allocation[] | null>(null);
  const [run, setRun] = useState<AllocationRun | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Only the most recent load may write state; a slower response for a previous
  // session must not overwrite the session now selected.
  const loadSeq = useRef(0);
  const load = useCallback(async () => {
    if (!/^\d{4}$/.test(year)) {
      setError('Enter a four-digit academic session.');
      return;
    }
    const seq = ++loadSeq.current;
    setLoading(true);
    setError('');
    setPreview(null);
    try {
      const [teamData, facultyData] = await Promise.all([
        api<{ data: Allocation[]; run: AllocationRun | null }>(`/api/project-mentor/${year}/teams`),
        api<{ data: Faculty[] }>(`/api/project-mentor/${year}/faculty`),
      ]);
      if (seq !== loadSeq.current) return;
      setTeams(teamData.data);
      setRun(teamData.run);
      setFaculty(facultyData.data);
      setSavedFaculty(facultyData.data);
    } catch (reason) {
      if (seq !== loadSeq.current) return;
      setError(reason instanceof Error ? reason.message : 'Unable to load project mentor data.');
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [year]);

  useEffect(() => { void load(); }, [load]);

  async function runPreview() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ data: Allocation[] }>(`/api/project-mentor/${year}/preview`, { method: 'POST', body: '{}' });
      setPreview(result.data);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to preview allocation.');
    } finally {
      setBusy(false);
    }
  }

  async function executeAllocation() {
    if (!window.confirm(`Execute FIFO mentor allocation for ${year}? This is final for this session.`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ counts: { allocated: number; waitlisted: number } }>(
        `/api/project-mentor/${year}/execute`,
        { method: 'POST', body: '{}' },
      );
      setNotice(`Allocation saved: ${result.counts.allocated} assigned, ${result.counts.waitlisted} waitlisted.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to execute allocation.');
    } finally {
      setBusy(false);
    }
  }

  async function publishAllocation() {
    if (!window.confirm(`Publish the ${year} mentor allocations so students can view their results?`)) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(`/api/project-mentor/${year}/publish`, { method: 'POST', body: '{}' });
      setNotice('Project mentor allocation is now published.');
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to publish allocation.');
    } finally {
      setBusy(false);
    }
  }

  const changedFaculty = faculty.filter(person => {
    const saved = savedFaculty.find(item => item.professor_id === person.professor_id);
    return !saved || person.max_teams !== saved.max_teams || person.is_available !== saved.is_available;
  });
  const hasUnsavedFacultyChanges = changedFaculty.length > 0;

  async function saveFacultySettings() {
    if (!hasUnsavedFacultyChanges) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api<{ updated: number }>(`/api/project-mentor/${year}/faculty-settings`, {
        method: 'PUT',
        body: JSON.stringify({
          settings: changedFaculty.map(person => ({
            professorId: person.professor_id,
            maxTeams: person.max_teams,
            isAvailable: person.is_available,
          })),
        }),
      });
      setNotice(`Saved settings for ${result.updated} faculty ${result.updated === 1 ? 'member' : 'members'}.`);
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save faculty settings.');
    } finally {
      setBusy(false);
    }
  }

  const updateFaculty = (id: string, update: Partial<Faculty>) => {
    setPreview(null);
    setFaculty(current => current.map(person => person.professor_id === id ? { ...person, ...update } : person));
  };

  const displayedTeams = preview ?? teams;
  const executionComplete = Boolean(run);
  const busyNow = loading || busy;
  const lockedReason = executionComplete ? 'Locked: allocation has already been executed for this session.' : '';
  const previewReason = busyNow ? 'Please wait for the current request to finish.'
    : executionComplete ? 'Preview is unavailable after allocation has been executed.'
    : hasUnsavedFacultyChanges ? 'Save the faculty changes first.' : '';
  const executeReason = previewReason || (!teams.length ? 'There are no submitted project teams to allocate.' : '');
  const publishReason = busyNow ? 'Please wait for the current request to finish.'
    : !run ? 'Execute the allocation before publishing.'
    : run.status === 'PUBLISHED' ? 'Results are already published.' : '';
  const facultyName = (id: string) => faculty.find(person => person.professor_id === id)?.professor_name ?? id;

  async function downloadReport(format: 'csv' | 'xls') {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/project-mentor/${year}/report.${format}`, { credentials: 'include' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(body.error ?? `Unable to download report (${response.status}).`);
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `project_mentor_allocations_${year}.${format}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to download report.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="mentor-allocation-title"
      onClick={onClose}
      style={{ position: 'fixed', inset: 0, zIndex: 600, background: 'rgba(15,23,42,.58)', display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 12 }}>
      <section onClick={event => event.stopPropagation()}
        style={{ width: 'min(1120px, 100%)', maxHeight: '94vh', overflow: 'auto', background: 'var(--ds-surface-neutral)', borderRadius: 14, boxShadow: '0 20px 70px rgba(0,0,0,.28)' }}>
        <header style={{ position: 'sticky', top: 0, zIndex: 2, padding: '18px 22px', color: 'var(--ds-on-brand)', background: `linear-gradient(120deg, var(--ds-navy-bg), ${accentColor})`, display: 'flex', gap: 16, alignItems: 'center', justifyContent: 'space-between' }}>
          <div>
            <h2 id="mentor-allocation-title" style={{ fontSize: 20, fontWeight: 700, margin: 0 }}>Project Mentor Allocation</h2>
            <p style={{ fontSize: 12, opacity: .8, margin: '4px 0 0' }}>First come, first served allocation using each team's ranked faculty preferences and the mentors' domains.</p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} style={{ border: 0, background: 'rgba(255,255,255,.15)', color: 'var(--ds-on-brand)', fontSize: 22, borderRadius: 7, cursor: 'pointer', padding: '2px 10px' }}>×</button>
        </header>

        <div style={{ padding: 22, display: 'grid', gap: 18 }}>
          <section style={cardStyle}>
            <div style={{ display: 'flex', alignItems: 'end', gap: 10, flexWrap: 'wrap' }}>
              <label style={{ fontSize: 12, fontWeight: 700, color: 'var(--ds-text-body)' }}>
                Academic session
                <input name="year" value={year} onChange={event => setYear(event.target.value)} inputMode="numeric" maxLength={4}
                  style={{ ...fieldStyle, display: 'block', marginTop: 6, width: 140 }} />
              </label>
              <button type="button" disabled={loading || busy} onClick={() => void load()} style={primaryButton(accentColor, loading || busy)}>Refresh</button>
              <span style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--ds-text-secondary)' }}>
                {run ? `${run.status === 'PUBLISHED' ? 'Published' : 'Executed'}${run.executed_at ? ` · ${new Date(run.executed_at).toLocaleString()}` : ''}` : 'No allocation run yet'}
              </span>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
              <button type="button" title={previewReason || undefined} disabled={Boolean(previewReason)} onClick={() => void runPreview()} style={secondaryButton(accentColor, Boolean(previewReason))}>Preview FIFO allocation</button>
              <button type="button" title={executeReason || undefined} disabled={Boolean(executeReason)} onClick={() => void executeAllocation()} style={primaryButton(accentColor, Boolean(executeReason))}>Execute allocation</button>
              <button type="button" title={publishReason || undefined} disabled={Boolean(publishReason)} onClick={() => void publishAllocation()} style={secondaryButton(accentColor, Boolean(publishReason))}>Publish results</button>
              {run && <button type="button" disabled={busy} onClick={() => void downloadReport('csv')} style={secondaryButton(accentColor, busy)}>Download CSV</button>}
              {run && <button type="button" disabled={busy} onClick={() => void downloadReport('xls')} style={secondaryButton(accentColor, busy)}>Download Excel</button>}
            </div>
          </section>

          {(previewReason || executeReason || publishReason) && (
            <p data-testid="mentor-disabled-reasons" style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-secondary)' }}>
              {previewReason && <span style={{ display: 'block' }}>Preview: {previewReason}</span>}
              {executeReason && <span style={{ display: 'block' }}>Execute: {executeReason}</span>}
              {publishReason && <span style={{ display: 'block' }}>Publish: {publishReason}</span>}
            </p>
          )}

          <section style={cardStyle} aria-label="How allocation works">
            <h3 style={sectionTitle}>How allocation works</h3>
            <ol style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: 'var(--ds-x-fg-334155)', lineHeight: 1.6 }}>
              <li><strong>Refresh</strong>: reload teams and faculty for the session.</li>
              <li><strong>Preview</strong>: shows who would be assigned. Nothing is saved.</li>
              <li><strong>Execute</strong>: saves the allocation in first-come, first-served order and locks faculty capacity. It cannot be repeated for the session.</li>
              <li><strong>Review</strong>: check assignments, waitlisted teams and the reason for each.</li>
              <li><strong>Publish</strong>: makes the results visible to students.</li>
            </ol>
            <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--ds-text-secondary)' }}>A mentor takes at most {MAX_TEAMS_PER_FACULTY} teams, must be available, and must list the team's domain.</p>
          </section>

          {error && <p role="alert" style={messageStyle('var(--ds-error-soft)', 'var(--ds-error-text)')}>{error}</p>}
          {notice && <p role="status" style={messageStyle('var(--ds-success-soft)', 'var(--ds-success-text)')}>{notice}</p>}
          {loading && <p style={{ ...cardStyle, color: 'var(--ds-text-secondary)', textAlign: 'center' }}>Loading project teams and faculty…</p>}

          <section style={cardStyle}>
            <h3 style={sectionTitle}>Allocation results {preview ? '(read-only preview)' : ''}</h3>
            {!loading && displayedTeams.length === 0 ? (
              <p style={{ color: 'var(--ds-text-secondary)', fontSize: 14, margin: 0 }}>No submitted project teams are available for session {year}.</p>
            ) : (
              <div style={{ display: 'grid', gap: 10 }}>
                {displayedTeams.map(team => {
                  const status = team.status ?? team.assignment?.status;
                  const mentorName = team.assignedProfessorName ?? team.assignment?.professor_name;
                  const mentorId = team.assignedProfessorId ?? team.assignment?.professor_id;
                  return (
                    <article key={team.team_id} style={{ border: '1px solid var(--ds-border)', borderRadius: 9, background: 'var(--ds-surface)', padding: '13px 15px', display: 'grid', gridTemplateColumns: 'minmax(160px,1.3fr) minmax(180px,1fr) minmax(150px,1fr)', gap: 12 }}>
                      <div>
                        <strong style={{ color: 'var(--ds-text-strong)', fontSize: 14 }}>{team.group_id}</strong>
                        <p style={{ margin: '4px 0 0', color: 'var(--ds-text-body)', fontSize: 13 }}>{team.project_title}</p>
                        <p style={{ margin: '3px 0 0', color: 'var(--ds-text-secondary)', fontSize: 12 }}>{team.domain}</p>
                        {rankedPreferences(team.faculty_preferences).length > 0 && (
                          <p style={{ margin: '5px 0 0', color: 'var(--ds-text-body)', fontSize: 11 }}>
                            Preferences: {rankedPreferences(team.faculty_preferences).map(item => '#' + item.rank + ' ' + facultyName(item.professorId)).join(', ')}
                          </p>
                        )}
                      </div>
                      <div>
                        <p style={{ margin: 0, color: 'var(--ds-text-secondary)', fontSize: 11, fontWeight: 700, textTransform: 'uppercase' }}>Team</p>
                        <p style={{ margin: '4px 0 0', color: 'var(--ds-x-fg-334155)', fontSize: 12, lineHeight: 1.5 }}>
                          {(team.team_members ?? []).map(member => `${member.name} (${member.entryNumber})`).join(', ') || 'No member data'}
                        </p>
                        <p style={{ margin: '4px 0 0', color: 'var(--ds-text-secondary)', fontSize: 11 }}>FIFO #{team.submission_sequence ?? '—'}</p>
                      </div>
                      <div>
                        <span style={{ display: 'inline-block', padding: '4px 9px', borderRadius: 20, background: status === 'ALLOCATED' ? 'var(--ds-x-bg-dcfce7)' : status === 'WAITLISTED' ? 'var(--ds-x-bg-fef3c7)' : 'var(--ds-surface-subtle)', color: status === 'ALLOCATED' ? 'var(--ds-x-fg-166534)' : status === 'WAITLISTED' ? 'var(--ds-warning-text)' : 'var(--ds-text-body)', fontSize: 11, fontWeight: 700 }}>
                          {status ?? 'SUBMITTED'}
                        </span>
                        <p style={{ margin: '7px 0 0', color: 'var(--ds-x-fg-334155)', fontSize: 13 }}>{mentorName ? `${mentorName} (${mentorId})` : 'No mentor assigned'}</p>
                        {team.reason && status !== 'ALLOCATED' && (
                          <p data-testid="waitlist-reason" style={{ margin: '5px 0 0', color: 'var(--ds-warning-text)', fontSize: 11 }}>{team.reason}</p>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>

          <section style={cardStyle}>
            <h3 style={sectionTitle}>Faculty availability and capacity</h3>
            {faculty.length === 0 ? <p style={{ color: 'var(--ds-text-secondary)', fontSize: 14 }}>No faculty mentor profiles for this school. Faculty need a mentor profile with domains before they can be allocated teams.</p> : (
              <div style={{ display: 'grid', gap: 9 }}>
                {faculty.map(person => (
                  <div key={person.professor_id} style={{ display: 'grid', gridTemplateColumns: 'minmax(160px,1.3fr) minmax(150px,1.8fr) 100px 120px', gap: 10, alignItems: 'center', borderBottom: '1px solid var(--ds-border)', padding: '8px 0' }}>
                    <div>
                      <strong style={{ display: 'block', fontSize: 13, color: 'var(--ds-text-strong)' }}>{person.professor_name}</strong>
                      <span style={{ fontSize: 11, color: 'var(--ds-text-secondary)' }}>{person.professor_id} · load {person.current_load}/{person.max_teams}</span>
                    </div>
                    <span style={{ fontSize: 11, color: 'var(--ds-text-secondary)' }}>{person.domains.length ? person.domains.join(', ') : 'No domains set'}
                      {!person.is_available && <em style={{ display: 'block', color: 'var(--ds-x-fg-b45309)' }}>Unavailable: skipped during allocation.</em>}
                      {person.is_available && person.current_load >= person.max_teams && <em style={{ display: 'block', color: 'var(--ds-x-fg-b45309)' }}>At capacity.</em>}</span>
                    <label style={{ fontSize: 11, color: 'var(--ds-text-body)' }}>Max teams
                      <input name="person" type="number" min={0} max={4} value={person.max_teams} disabled={busyNow || executionComplete}
                        title={lockedReason || ('0 to ' + MAX_TEAMS_PER_FACULTY + ' teams')}
                        onChange={event => updateFaculty(person.professor_id, { max_teams: clampCapacity(Number(event.target.value)) })}
                        style={{ ...fieldStyle, display: 'block', padding: '6px 8px', marginTop: 3 }} />
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--ds-text-body)' }}>
                      <input name="input" type="checkbox" checked={person.is_available} disabled={busyNow || executionComplete} title={lockedReason || undefined}
                        onChange={event => updateFaculty(person.professor_id, { is_available: event.target.checked })} />
                      Available
                    </label>
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginTop: 16, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 12, color: hasUnsavedFacultyChanges ? 'var(--ds-x-fg-b45309)' : 'var(--ds-text-secondary)' }}>
                {hasUnsavedFacultyChanges ? `${changedFaculty.length} unsaved faculty setting${changedFaculty.length === 1 ? '' : 's'}.` : 'Faculty settings are saved.'}
              </span>
              <button type="button" title={lockedReason || (!hasUnsavedFacultyChanges ? 'No unsaved changes.' : undefined)} disabled={loading || busy || executionComplete || !hasUnsavedFacultyChanges}
                onClick={() => void saveFacultySettings()}
                style={primaryButton(accentColor, loading || busy || executionComplete || !hasUnsavedFacultyChanges)}>
                Save changes
              </button>
            </div>
          </section>
        </div>
      </section>
    </div>
  );
}

const cardStyle: React.CSSProperties = {
  background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 10, padding: 16,
};
const fieldStyle: React.CSSProperties = {
  border: '1px solid var(--ds-border-strong)', borderRadius: 7, padding: '9px 10px', fontSize: 13, color: 'var(--ds-text-strong)', boxSizing: 'border-box',
};
const sectionTitle: React.CSSProperties = {
  fontSize: 14, fontWeight: 700, color: 'var(--ds-text-strong)', margin: '0 0 13px',
};
const messageStyle = (background: string, color: string): React.CSSProperties => ({
  margin: 0, padding: '10px 13px', borderRadius: 8, background, color, fontSize: 13,
});
const primaryButton = (color: string, disabled: boolean): React.CSSProperties => ({
  border: 0, borderRadius: 7, padding: '9px 14px', color: 'var(--ds-on-brand)', background: disabled ? 'var(--ds-x-bg-94a3b8)' : color,
  fontSize: 12, fontWeight: 700, cursor: disabled ? 'not-allowed' : 'pointer',
});
const secondaryButton = (color: string, disabled: boolean): React.CSSProperties => ({
  border: `1px solid ${disabled ? 'var(--ds-border-strong)' : color}`, borderRadius: 7, padding: '8px 12px',
  color: disabled ? 'var(--ds-text-subtle)' : color, background: 'var(--ds-surface)', fontSize: 12, fontWeight: 700,
  cursor: disabled ? 'not-allowed' : 'pointer',
});
