import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';

interface PanelAllocation {
  id: string;
  panelKind: 'PROJECT' | 'INTERNSHIP';
  sessionYear: string;
  allocationFileId: string | null;
  allocationFileName: string | null;
  panels: Array<{
    id: string;
    panelNumber: number;
    panelName: string;
    faculty: Array<{ professorId: string; name: string; isChair: boolean }>;
    students: Array<{ entryNumber: string; name: string }>;
    facultyCount: number;
    studentCount: number;
  }>;
  stats: {
    panelCount: number;
    facultyCount: number;
    studentCount: number;
    averageStudentsPerPanel: number;
  };
}

export function PanelAllocationsView() {
  const { type = '', year = '' } = useParams();
  const { user } = useAuth();
  const [data, setData] = useState<PanelAllocation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`/api/panel-allocations/${encodeURIComponent(type)}/${encodeURIComponent(year)}`, {
          credentials: 'include',
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error ?? `Request failed (HTTP ${response.status}).`);
        if (active) setData(body.data);
      } catch (loadError) {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Failed to load panel assignments.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [type, year]);

  const title = type.toLowerCase() === 'internship' ? 'Internship' : 'Project';
  const dashboardPath = user?.role === 'student'
    ? '/student/dashboard'
    : user?.roles?.includes('HOD')
      ? '/hod/dashboard'
      : user?.roles?.includes('INTERNSHIP_COORDINATOR')
        ? '/internship-coordinator/dashboard'
        : user?.roles?.includes('PROJECT_COORDINATOR')
          ? '/project-coordinator/dashboard'
          : '/faculty/dashboard';

  return (
    <main style={pageStyle}>
      <Link to={dashboardPath} style={backLinkStyle}>Back to dashboard</Link>
      <p style={eyebrowStyle}>{title} panels · {year}</p>
      <h1 style={titleStyle}>Finalized Panel Allocations</h1>
      {loading ? (
        <p style={emptyStyle}>Loading finalized assignments…</p>
      ) : error ? (
        <p role="alert" style={errorStyle}>{error}</p>
      ) : !data ? (
        <p style={emptyStyle}>No finalized assignments are available.</p>
      ) : (
        <>
          <div style={statsStyle}>
            <Stat label="Panels" value={data.stats.panelCount} />
            <Stat label="Faculty" value={data.stats.facultyCount} />
            <Stat label="Students" value={data.stats.studentCount} />
            <Stat label="Avg. students / panel" value={data.stats.averageStudentsPerPanel} />
          </div>
          {data.allocationFileId && (
            <a href={`/api/panel-files/${data.allocationFileId}`} download={data.allocationFileName ?? undefined} style={downloadStyle}>
              Download finalized CSV
            </a>
          )}
          <div style={panelGridStyle}>
            {data.panels.map(panel => (
              <article key={panel.id} style={panelCardStyle}>
                <header style={panelHeaderStyle}>
                  <div>
                    <h2 style={{ margin: 0, color: 'var(--ds-text-strong)', fontSize: 17 }}>{panel.panelName}</h2>
                    <small style={{ color: 'var(--ds-text-secondary)' }}>Panel ID {panel.id}</small>
                  </div>
                  <span style={badgeStyle}>{panel.facultyCount} faculty · {panel.studentCount} students</span>
                </header>
                <h3 style={subheadingStyle}>Faculty and chair</h3>
                <ul style={listStyle}>
                  {panel.faculty.map(member => (
                    <li key={member.professorId}>
                      {member.name} <span style={mutedStyle}>({member.professorId})</span>
                      {member.isChair && <strong style={chairStyle}> · Chair</strong>}
                    </li>
                  ))}
                </ul>
                <h3 style={subheadingStyle}>Assigned students</h3>
                {panel.students.length ? (
                  <ul style={listStyle}>
                    {panel.students.map(student => (
                      <li key={student.entryNumber}>
                        {student.name} <span style={mutedStyle}>({student.entryNumber})</span>
                      </li>
                    ))}
                  </ul>
                ) : <p style={mutedStyle}>No students assigned.</p>}
              </article>
            ))}
          </div>
        </>
      )}
    </main>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div style={statStyle}>
      <strong style={{ display: 'block', fontSize: 20, color: 'var(--ds-brand-text)' }}>{value}</strong>
      <span style={mutedStyle}>{label}</span>
    </div>
  );
}

const pageStyle: React.CSSProperties = { minHeight: '100vh', padding: '32px clamp(16px, 5vw, 64px)', background: 'var(--ds-bg)' };
const backLinkStyle: React.CSSProperties = { color: 'var(--ds-brand-text)', fontWeight: 600, fontSize: 13, textDecoration: 'none' };
const eyebrowStyle: React.CSSProperties = { margin: '26px 0 6px', color: 'var(--ds-brand-text)', fontSize: 12, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em' };
const titleStyle: React.CSSProperties = { margin: '0 0 20px', color: 'var(--ds-text-strong)', fontSize: 28 };
const statsStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 16 };
const statStyle: React.CSSProperties = { background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 9, padding: 14 };
const panelGridStyle: React.CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 360px), 1fr))', gap: 12, marginTop: 16 };
const panelCardStyle: React.CSSProperties = { background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 10, padding: 16, minWidth: 0 };
const panelHeaderStyle: React.CSSProperties = { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, paddingBottom: 12, borderBottom: '1px solid var(--ds-border)' };
const badgeStyle: React.CSSProperties = { padding: '5px 9px', borderRadius: 20, background: 'var(--ds-surface-subtle)', color: 'var(--ds-text-body)', fontSize: 11, fontWeight: 700 };
const subheadingStyle: React.CSSProperties = { margin: '14px 0 6px', color: 'var(--ds-x-fg-334155)', fontSize: 13 };
const listStyle: React.CSSProperties = { margin: 0, paddingLeft: 20, color: 'var(--ds-text-strong)', fontSize: 13, lineHeight: 1.8 };
const mutedStyle: React.CSSProperties = { color: 'var(--ds-text-secondary)', fontSize: 12 };
const chairStyle: React.CSSProperties = { color: 'var(--ds-warning-text)', fontSize: 12 };
const emptyStyle: React.CSSProperties = { padding: 28, textAlign: 'center', color: 'var(--ds-text-secondary)', background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 9 };
const errorStyle: React.CSSProperties = { padding: 14, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)', borderRadius: 8 };
const downloadStyle: React.CSSProperties = { display: 'inline-flex', padding: '9px 14px', borderRadius: 7, background: 'var(--ds-brand)', color: 'var(--ds-on-brand)', textDecoration: 'none', fontSize: 13, fontWeight: 700 };
