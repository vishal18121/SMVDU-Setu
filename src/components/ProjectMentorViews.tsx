import { useEffect, useState } from 'react';

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { credentials: 'include' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `Request failed (${response.status}).`);
  return data as T;
}

interface FacultyProfile {
  professorId: string;
  professorName: string;
  domains: string[];
  maxTeams: number;
  currentLoad: number;
  isAvailable: boolean;
  assignments: {
    group_id: string;
    project_title: string;
    domain: string;
    academic_session: number;
    team_members: { entryNumber: string; name: string }[];
  }[];
  form2Submissions: {
    window_id: number | null;
    entry_number: string | null;
    name: string | null;
    project_title: string | null;
    description_in_details: string | null;
    project_area: string | null;
    member1_name: string | null;
    member1_entry: string | null;
    member2_name: string | null;
    member2_entry: string | null;
    member3_name: string | null;
    member3_entry: string | null;
    submitted_at: string | null;
    session_year: string | null;
    team_name: string | null;
    num_members: number | null;
    // PostgreSQL BIGINT values are serialized as strings by node-postgres.
    team_id: string | null;
    group_id: string | null;
    academic_session: number | null;
    domain: string | null;
    subdomain: string | null;
    mentor_faculty: string | null;
  }[];
}

interface Form2Member {
  name: string | null;
  entry: string | null;
}

export function FacultyProjectMentorView() {
  const [profile, setProfile] = useState<FacultyProfile | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    fetchJson<{ data: FacultyProfile }>('/api/faculty/project-mentor')
      .then(result => { if (active) setProfile(result.data); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load mentor assignments.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <div style={{ padding: '36px clamp(18px, 4vw, 48px)', display: 'grid', gap: 18 }}>
      <header>
        <p style={{ margin: '0 0 7px', color: 'var(--ds-brand-text)', fontSize: 11, fontWeight: 700, letterSpacing: '.12em', textTransform: 'uppercase' }}>Faculty Portal · Project Mentoring</p>
        <h1 style={{ margin: 0, color: 'var(--ds-text-strong)', fontSize: 28 }}>My Mentor Profile</h1>
        <p style={{ margin: '7px 0 0', color: 'var(--ds-text-secondary)', fontSize: 14 }}>Published project assignments and dynamically calculated workload.</p>
      </header>
      {loading && <p style={{ ...cardStyle, color: 'var(--ds-text-secondary)' }}>Loading faculty profile…</p>}
      {error && <p role="alert" style={{ ...cardStyle, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)' }}>{error}</p>}
      {profile && <>
        <section style={cardStyle}>
          <h2 style={titleStyle}>{profile.professorName} ({profile.professorId})</h2>
          <p style={smallStyle}>Expertise: {profile.domains.join(', ')}</p>
          <p style={{ ...smallStyle, marginBottom: 0 }}>Workload: {profile.currentLoad}/{profile.maxTeams} teams · {profile.isAvailable ? 'Available' : 'Unavailable'}</p>
        </section>
        <section style={cardStyle}>
          <h2 style={titleStyle}>Published assigned teams</h2>
          {profile.assignments.length === 0 ? <p style={emptyStyle}>No published project assignments.</p> : (
            <div style={{ display: 'grid', gap: 9 }}>
              {profile.assignments.map(team => (
                <article key={`${team.academic_session}-${team.group_id}`} style={rowStyle}>
                  <div>
                    <strong>{team.group_id} · {team.project_title}</strong>
                    <p style={smallStyle}>{team.domain} · session {team.academic_session}</p>
                    <p style={smallStyle}>{team.team_members.map(member => `${member.name} (${member.entryNumber})`).join(', ')}</p>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
        <section style={cardStyle}>
          <h2 style={titleStyle}>Form-II project submissions</h2>
          {profile.form2Submissions.length === 0 ? <p style={emptyStyle}>No Form-II submissions are assigned to you.</p> : (
            <div style={{ display: 'grid', gap: 9 }}>
              {profile.form2Submissions.map((submission, index) => {
                const members: Form2Member[] = [
                  { name: submission.name, entry: submission.entry_number },
                  { name: submission.member1_name, entry: submission.member1_entry },
                  { name: submission.member2_name, entry: submission.member2_entry },
                  { name: submission.member3_name, entry: submission.member3_entry },
                ].filter(member => member.name || member.entry);
                return (
                  <article key={`${submission.window_id ?? 'window'}-${submission.team_id ?? submission.group_id ?? index}-${submission.entry_number ?? index}`} style={rowStyle}>
                    <div style={{ minWidth: 0 }}>
                      <strong>{submission.project_title || submission.team_name || 'Project submission'}</strong>
                      <p style={smallStyle}>
                        {[submission.team_name, submission.group_id && `Group ${submission.group_id}`, submission.session_year ?? submission.academic_session]
                          .filter(Boolean).join(' · ') || 'Session not specified'}
                      </p>
                      <p style={smallStyle}>
                        {[submission.domain, submission.subdomain, submission.project_area].filter(Boolean).join(' · ') || 'Project domain not specified'}
                      </p>
                      {submission.description_in_details && <p style={smallStyle}>{submission.description_in_details}</p>}
                      {members.length > 0 && (
                        <p style={smallStyle}>
                          {members.map(member => member.name && member.entry
                            ? `${member.name} (${member.entry})`
                            : member.name ?? member.entry).join(', ')}
                        </p>
                      )}
                    </div>
                    <span style={{ flexShrink: 0, color: 'var(--ds-text-secondary)', fontSize: 12 }}>
                      {submission.submitted_at ? new Date(submission.submitted_at).toLocaleDateString('en-IN') : '—'}
                    </span>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </>}
    </div>
  );
}

interface StudentTeam {
  // project_mentor_teams.id is BIGSERIAL; node-postgres returns it as a string.
  id: string;
  group_id: string;
  academic_session: number;
  project_title?: string | null;
  domain?: string | null;
  allocation_status?: 'ALLOCATED' | 'WAITLISTED' | null;
  mentor_name?: string | null;
  members: { entryNumber: string; name: string }[];
}

export function StudentProjectStatusView() {
  const [teams, setTeams] = useState<StudentTeam[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetchJson<{ data: StudentTeam[] }>('/api/student/project-mentor/teams')
      .then(result => { if (active) setTeams(result.data); })
      .catch(reason => { if (active) setError(reason instanceof Error ? reason.message : 'Unable to load project team status.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  return (
    <section style={cardStyle}>
      <h2 style={titleStyle}>Project team status</h2>
      {loading && <p style={emptyStyle}>Loading project teams…</p>}
      {error && <p role="alert" style={{ ...emptyStyle, color: 'var(--ds-error-text)' }}>{error}</p>}
      {!loading && !error && teams.length === 0 && <p style={emptyStyle}>You are not registered in a project team.</p>}
      {teams.map(team => (
        <article key={team.id} style={{ ...rowStyle, marginTop: 9 }}>
          <div>
            <strong>{team.group_id} · Session {team.academic_session}</strong>
            <p style={smallStyle}>{team.project_title ?? 'Project submission pending'}{team.domain ? ` · ${team.domain}` : ''}</p>
            <p style={smallStyle}>{team.members.map(member => `${member.name} (${member.entryNumber})`).join(', ')}</p>
          </div>
          <div style={{ textAlign: 'right' }}>
            <span style={badgeStyle(team.allocation_status ?? (team.project_title ? 'SUBMITTED' : undefined))}>
              {team.allocation_status ?? (team.project_title ? 'SUBMITTED' : 'DRAFT')}
            </span>
            {team.allocation_status === 'ALLOCATED' && team.mentor_name && <p style={smallStyle}>Mentor: {team.mentor_name}</p>}
            {!team.allocation_status && team.project_title && <p style={smallStyle}>Allocation details appear after publication.</p>}
          </div>
        </article>
      ))}
    </section>
  );
}

const cardStyle: React.CSSProperties = {
  background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 10, padding: 18,
};
const titleStyle: React.CSSProperties = {
  margin: '0 0 12px', fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)',
};
const emptyStyle: React.CSSProperties = {
  margin: 0, color: 'var(--ds-text-secondary)', fontSize: 14,
};
const smallStyle: React.CSSProperties = {
  margin: '4px 0 0', color: 'var(--ds-text-secondary)', fontSize: 12, lineHeight: 1.5,
};
const rowStyle: React.CSSProperties = {
  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16,
  border: '1px solid var(--ds-border)', borderRadius: 8, padding: '12px 14px',
  color: 'var(--ds-text-strong)', fontSize: 13,
};
const badgeStyle = (status?: string): React.CSSProperties => ({
  display: 'inline-block', padding: '4px 9px', borderRadius: 20, fontSize: 11, fontWeight: 700,
  background: status === 'ALLOCATED' ? 'var(--ds-x-bg-dcfce7)' : status === 'WAITLISTED' ? 'var(--ds-x-bg-fef3c7)' : 'var(--ds-surface-subtle)',
  color: status === 'ALLOCATED' ? 'var(--ds-x-fg-166534)' : status === 'WAITLISTED' ? 'var(--ds-warning-text)' : 'var(--ds-text-body)',
});
