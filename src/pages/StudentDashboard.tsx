import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { ThemeToggle } from '@/components/ThemeToggle';
import { InternshipCard, type InternshipListing } from '@/components/InternshipCard';
import { StudentProjectStatusView } from '@/components/ProjectMentorViews';
import mountainSvg from '../assets/sidebar-mountain.svg';

/** Fetch JSON; on non-OK throw the server `error` message (or `HTTP <status>`). */
async function fetchJsonOrThrow<T>(url: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, { credentials: 'include', signal });
  const body = await response.json().catch(() => null) as (T & { error?: unknown }) | null;
  if (!response.ok) {
    throw new Error(typeof body?.error === 'string' && body.error ? body.error : `HTTP ${response.status}`);
  }
  return (body ?? {}) as T;
}

// ─── Palette ──────────────────────────────────────────────────────────────────
const C = {
  navy:        'var(--ds-brand)',
  navyLight:   'var(--ds-brand-strong)',
  navyMid:     'var(--ds-brand-hover)',
  gold:        'var(--ds-gold)',
  offWhite:    'var(--ds-bg)',
  surface:     'var(--ds-surface)',
  rule:        'var(--ds-border)',
  ruleDark:    'var(--ds-border-strong)',
  text:        'var(--ds-text-strong)',
  textMuted:   'var(--ds-text-body)',
  textSubtle:  'var(--ds-text-subtle)',
  sidebarBg:   'var(--ds-sidebar-bg)',
  sidebarBorder:'var(--ds-sidebar-border)',
} as const;

type View =
  | 'dashboard'
  | 'my-opportunities' | 'find-opportunities' | 'submissions' | 'guidelines'
  | 'my-projects'      | 'find-projects'       | 'project-guide';

// ─── Sidebar ──────────────────────────────────────────────────────────────────
const NAV: { section: string; items: { id: View; label: string; icon?: React.ReactNode }[] }[] = [
  {
    section: 'DASHBOARD',
    items: [
      { id: 'dashboard', label: 'Dashboard', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg> },
      { id: 'submissions', label: 'Submissions', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/><polyline points="10 9 9 9 8 9"/></svg> },
    ],
  },
  {
    section: 'INTERNSHIP',
    items: [
      { id: 'my-opportunities',   label: 'My Opportunities', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> },
      { id: 'find-opportunities', label: 'Find Opportunities', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg> },
      { id: 'guidelines',         label: 'Guide', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> },
    ],
  },
  {
    section: 'PROJECT',
    items: [
      { id: 'my-projects',        label: 'My Projects', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg> },
      { id: 'find-projects',      label: 'Find Projects', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg> },
      { id: 'project-guide',      label: 'Guide', icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg> },
    ],
  },
];

function Sidebar({ active, onChange }: { active: View; onChange: (v: View) => void }) {
  return (
    <aside style={{
      width: 187, flexShrink: 0,
      background: 'var(--ds-sidebar-bg)',
      borderRight: `1px solid var(--ds-sidebar-border)`,
      display: 'flex', flexDirection: 'column',
      height: '100%', overflow: 'visible',
    }}>
      <div style={{ flex: 1, overflowY: 'visible', padding: '12px 0' }}>
        {NAV.map(({ section, items }) => (
          <div key={section} style={{ marginBottom: 6 }}>
            <p style={{
              padding: '12px 20px 6px',
              fontSize: 10, fontWeight: 700, letterSpacing: '0.12em',
              textTransform: 'uppercase', color: 'var(--ds-text-subtle)',
            }}>
              {section}
            </p>
            {items.map(({ id, label, icon }) => {
              const isActive = active === id;
              return (
                <button
                  key={id}
                  onClick={() => onChange(id)}
                  className={`nav-item${isActive ? ' active' : ''}`}
                >
                  {icon && <span style={{ flexShrink: 0 }}>{icon}</span>}
                  {label}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {/* Mountain image */}
      <div style={{ borderTop: 'none', flexShrink: 0, overflow: 'hidden', padding: '16px 0' }}>
        <img
          src={mountainSvg}
          alt=""
          width={800}
          height={1200}
          decoding="async"
          style={{ width: '60%', height: 'auto', display: 'block', objectFit: 'cover', margin: '0 auto' }}
        />
      </div>
    </aside>
  );
}

// ─── Header ───────────────────────────────────────────────────────────────────
function Header() {
  const navigate  = useNavigate();
  const { user, logout } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const displayName  = user?.name  ?? 'Student';
  const displayInitial = displayName.charAt(0).toUpperCase();

  async function handleSignOut() {
    await logout();
    navigate('/', { replace: true });
  }
  return (
    <header style={{
      background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)`,
      height: 60, display: 'flex', alignItems: 'center',
      padding: '0 28px', justifyContent: 'space-between',
      flexShrink: 0, zIndex: 50,
    }}>
      {/* Logo */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{
          width: 32, height: 32, borderRadius: '50%',
          background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          <span style={{ color: 'var(--ds-on-brand)', fontSize: 15, fontWeight: 700 }}>S</span>
        </div>
        <div>
          <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>SMVDU Setu</p>
          <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>
            Student Portal
          </p>
        </div>
      </div>

      {/* Right */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <ThemeToggle size={32} />
        <button
          type="button"
          onClick={() => navigate('/student/notifications')}
          style={{ padding: '7px 11px', border: `1px solid var(--ds-border)`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-brand-text)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
        >
          Notifications
        </button>
        {/* Profile dropdown */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setMenuOpen(v => !v)}
            style={{
              display: 'flex', alignItems: 'center', gap: 7,
              background: 'none', border: `1px solid var(--ds-border)`,
              borderRadius: 99, padding: '4px 10px 4px 5px', cursor: 'pointer',
            }}
            onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
          >
            <div style={{
              width: 26, height: 26, borderRadius: '50%',
              background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{displayInitial}</span>
            </div>
            <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--ds-text-strong)' }}>{displayName.split(' ')[0]}</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          {menuOpen && (
            <div style={{
              position: 'absolute', top: 'calc(100% + 6px)', right: 0,
              background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
              borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.1)',
              minWidth: 150, overflow: 'hidden', zIndex: 200,
            }}>
              <button onClick={() => setMenuOpen(false)} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px', fontSize: 13, color: 'var(--ds-text-strong)', background: 'none', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}>My Profile</button>
              <div style={{ borderTop: `1px solid var(--ds-border)` }} />
              <button onClick={handleSignOut} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px', fontSize: 13, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-error-soft)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}>Sign Out</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

// ─── Placeholder view ─────────────────────────────────────────────────────────
function PlaceholderView({ label }: { label: string }) {
  return (
    <div style={{ padding: '60px 80px' }}>
      <p style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 10 }}>{label}</p>
      <p style={{ fontSize: 16, color: 'var(--ds-text-body)' }}>This section is coming soon.</p>
    </div>
  );
}

// ─── Shared components ────────────────────────────────────────────────────────

function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div style={{ marginBottom: 36 }}>
      <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>{title}</h1>
      {subtitle && <p style={{ fontSize: 16, color: 'var(--ds-text-body)' }}>{subtitle}</p>}
    </div>
  );
}

function SearchBar({ value, onChange, placeholder }: {
  value: string; onChange: (v: string) => void; placeholder: string;
}) {
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10,
      background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
      borderRadius: 8, padding: '0 16px', height: 46,
      maxWidth: 420, marginBottom: 32,
    }}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
      </svg>
      <input
        id="student-search" name="search" aria-label={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{ border: 'none', background: 'none', outline: 'none', fontSize: 15, color: 'var(--ds-text-strong)', width: '100%' }}
      />
    </div>
  );
}

function ActionBtn({ children, onClick, variant = 'outline' }: {
  children: React.ReactNode; onClick?: () => void; variant?: 'outline' | 'filled';
}) {
  return (
    <button
      onClick={onClick}
      style={{
        fontSize: 15, fontWeight: 500,
        color: variant === 'filled' ? 'var(--ds-on-brand)' : 'var(--ds-brand-text)',
        background: variant === 'filled' ? 'var(--ds-brand)' : 'none',
        border: `1px solid var(--ds-brand)`,
        borderRadius: 8, padding: '8px 18px', cursor: 'pointer', whiteSpace: 'nowrap',
      }}
      onMouseEnter={e => {
        e.currentTarget.style.background = 'var(--ds-brand)';
        e.currentTarget.style.color = 'var(--ds-on-brand)';
      }}
      onMouseLeave={e => {
        e.currentTarget.style.background = variant === 'filled' ? 'var(--ds-brand)' : 'none';
        e.currentTarget.style.color = variant === 'filled' ? 'var(--ds-on-brand)' : 'var(--ds-brand-text)';
      }}
    >
      {children}
    </button>
  );
}

interface PastProject {
  sno: number;
  title: string;
  year: number;
  entryNumbers: string[];
  description: string;
  mentor: string;
  studentName?: string | null;
  teamName?: string | null;
  projectArea?: string | null;
  domain?: string | null;
  subdomain?: string | null;
}

interface BestProjectResult {
  academic_session: number;
  team_id: string;
  group_id: string;
  project_title: string;
  description: string | null;
  members: { entry_number: string; name: string }[];
  mentor_name: string | null;
}

// ─── 5. Find Projects ─────────────────────────────────────────────────────────
function FindProjectsView() {
  const [projects, setProjects] = useState<PastProject[]>([]);
  const [years, setYears] = useState<number[]>([]);
  const [activeYear, setActiveYear] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bestProjects, setBestProjects] = useState<BestProjectResult[]>([]);
  const [bestProjectsLoading, setBestProjectsLoading] = useState(true);
  const [bestProjectsError, setBestProjectsError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    fetch('/api/student/projects/past', { credentials: 'include' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Unable to load archived projects.');
        return data as { data: PastProject[]; years: number[] };
      })
      .then(data => {
        if (!active) return;
        setProjects(data.data ?? []);
        setYears(data.years ?? []);
        setActiveYear(data.years?.[0] ?? null);
      })
      .catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load archived projects.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/student/best-projects', { credentials: 'include' })
      .then(async response => {
        const body = await response.json().catch(() => ({}));
        if (response.status === 503 && body?.code === 'SCHEMA_MIGRATION_PENDING')
          throw new Error(body.error ?? 'Best Projects are not available yet. An administrator must apply a pending database update.');
        if (!response.ok) throw new Error(body.error ?? `Unable to load Best Projects (HTTP ${response.status}).`);
        if (!body || !Array.isArray(body.data)) throw new Error('The Best Projects response was invalid.');
        return body.data as BestProjectResult[];
      })
      .then(data => { if (active) setBestProjects(data); })
      .catch(reason => { if (active) setBestProjectsError(reason instanceof Error ? reason.message : 'Unable to load Best Projects.'); })
      .finally(() => { if (active) setBestProjectsLoading(false); });
    return () => { active = false; };
  }, []);

  const tableRows = projects.filter(project => project.year === activeYear);

  return (
    <div style={{ padding: '40px 60px', maxWidth: '100%' }}>
      <PageTitle title="Find Projects" subtitle="Browse past-year projects." />

      {/* ── Best Projects container ── */}
      <div id="best-projects" style={{
        background: 'var(--ds-surface)',
        border: '3px solid var(--ds-brand)',
        borderRadius: 14,
        padding: '28px 32px',
        marginBottom: 40,
      }}>
        <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 20 }}>
          🏆 Best Projects
        </h2>
        {bestProjectsLoading ? <p role="status" style={{ color: 'var(--ds-text-body)' }}>Loading selected projects…</p> : bestProjectsError ? (
          <p role="alert" style={{ color: 'var(--ds-error-text)' }}>{bestProjectsError}</p>
        ) : bestProjects.length === 0 ? (
          <p style={{ color: 'var(--ds-text-body)', fontSize: 14 }}>No Best Projects have been published for your school and session.</p>
        ) : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))', gap: 18 }}>
            {bestProjects.map(project => (
              <article key={`${project.academic_session}-${project.team_id}`} style={{ border: `1px solid var(--ds-border)`, borderRadius: 10, padding: 18, background: 'var(--ds-surface)' }}>
                <p style={{ margin: '0 0 5px', fontSize: 11, fontWeight: 700, color: 'var(--ds-brand-text)', textTransform: 'uppercase' }}>Session {project.academic_session} · {project.group_id}</p>
                <h3 style={{ margin: '0 0 8px', fontSize: 17, color: 'var(--ds-text-strong)' }}>{project.project_title}</h3>
                <p style={{ margin: '0 0 10px', color: 'var(--ds-text-body)', fontSize: 13, whiteSpace: 'pre-wrap' }}>{project.description || 'No project description available.'}</p>
                <p style={{ margin: '0 0 7px', color: 'var(--ds-text-body)', fontSize: 12 }}><strong>Members:</strong> {project.members.map(member => `${member.name} (${member.entry_number})`).join(', ') || '—'}</p>
                <p style={{ margin: 0, color: 'var(--ds-text-body)', fontSize: 12 }}><strong>Mentor:</strong> {project.mentor_name || 'Not available'}</p>
              </article>
            ))}
          </div>
        )}
      </div>

      {/* ── Project list table container ── */}
      <div style={{
        background: 'var(--ds-surface)',
        border: '3px solid var(--ds-brand)',
        borderRadius: 14,
        overflow: 'hidden',
      }}>
        {/* Container title */}
        <div style={{
          padding: '20px 28px',
          borderBottom: `1px solid var(--ds-border)`,
          background: 'var(--ds-surface-warm)',
        }}>
          <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', margin: 0 }}>
            Projects — {activeYear ?? '—'}
          </h2>
        </div>

        {/* Year tabs */}
        <div style={{ display: 'flex', borderBottom: `1px solid var(--ds-border)`, padding: '0 28px' }}>
          {years.map(yr => {
            const isActive = activeYear === yr;
            return (
              <button
                key={yr}
                onClick={() => setActiveYear(yr)}
                style={{
                  padding: '12px 20px', fontSize: 15, fontWeight: isActive ? 700 : 500,
                  color: isActive ? 'var(--ds-brand-text)' : 'var(--ds-text-body)',
                  borderBottom: isActive ? `3px solid var(--ds-brand)` : '3px solid transparent',
                  marginBottom: -1, background: 'none', transition: 'color 100ms',
                }}
              >
                {yr}
              </button>
            );
          })}
        </div>

        {/* Table */}
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
            <thead>
              <tr style={{ background: 'var(--ds-surface-muted)' }}>
                {['S.No', 'Title of Project', 'Year', 'Entry Numbers', 'Short Description', 'Mentor Name'].map(h => (
                  <th key={h} style={{
                    padding: '12px 16px', textAlign: 'left',
                    fontSize: 12, fontWeight: 700, letterSpacing: '0.08em',
                    textTransform: 'uppercase', color: 'var(--ds-text-subtle)',
                    borderBottom: `1px solid var(--ds-border)`,
                    whiteSpace: 'nowrap',
                  }}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {error && (
                <tr><td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: 'var(--ds-error)' }}>{error}</td></tr>
              )}
              {loading && (
                <tr><td colSpan={6} style={{ padding: '24px', textAlign: 'center', color: 'var(--ds-text-subtle)' }}>Loading projects…</td></tr>
              )}
              {!loading && !error && tableRows.map((row, i) => (
                <tr
                  key={row.sno}
                  style={{ borderBottom: i < tableRows.length - 1 ? `1px solid var(--ds-border)` : 'none' }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--ds-surface-muted)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'transparent')}
                >
                  <td style={{ padding: '14px 16px', color: 'var(--ds-text-subtle)', fontWeight: 600 }}>{i + 1}</td>
                  <td style={{ padding: '14px 16px', color: 'var(--ds-text-strong)', fontWeight: 600, maxWidth: 220 }}>
                    {row.title}
                    {(row.domain || row.subdomain || row.projectArea || row.teamName) && (
                      <p style={{ margin: '5px 0 0', color: 'var(--ds-text-subtle)', fontSize: 12, fontWeight: 400 }}>
                        {[row.domain, row.subdomain, row.projectArea, row.teamName].filter(Boolean).join(' · ')}
                      </p>
                    )}
                  </td>
                  <td style={{ padding: '14px 16px', color: 'var(--ds-text-body)', whiteSpace: 'nowrap' }}>{row.year}</td>
                  <td style={{ padding: '14px 16px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      {row.entryNumbers.map(en => (
                        <span key={en} style={{
                          display: 'inline-block', padding: '2px 8px',
                          background: 'var(--ds-info-soft)', color: 'var(--ds-info-text)',
                          border: '1px solid var(--ds-info-border)',
                          borderRadius: 4, fontSize: 12, fontWeight: 600,
                          whiteSpace: 'nowrap',
                        }}>{en}</span>
                      ))}
                      {row.entryNumbers.length === 0 && <span style={{ color: 'var(--ds-text-subtle)' }}>—</span>}
                    </div>
                  </td>
                  <td style={{ padding: '14px 16px', color: 'var(--ds-text-body)', lineHeight: 1.5, maxWidth: 260 }}>{row.description || '—'}</td>
                  <td style={{ padding: '14px 16px', color: 'var(--ds-text-body)', whiteSpace: 'nowrap' }}>{row.mentor || '—'}</td>
                </tr>
              ))}
              {!loading && !error && tableRows.length === 0 && (
                <tr>
                  <td colSpan={6} style={{ padding: '40px', textAlign: 'center', color: 'var(--ds-text-subtle)' }}>
                    No projects found for {activeYear}.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ─── 1. Find Opportunities ────────────────────────────────────────────────────
function FindOpportunitiesView() {
  const [listings, setListings] = useState<InternshipListing[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetch('/api/internships', { signal: controller.signal })
      .then(res => {
        if (!res.ok) throw new Error(`Server returned ${res.status}`);
        return res.json() as Promise<{ data: InternshipListing[] }>;
      })
      .then(({ data }) => {
        if (!cancelled) {
          setListings(data);
          setLoading(false);
        }
      })
      .catch(err => {
        if (!cancelled) {
          console.error('[FindOpportunities] fetch error:', err);
          setError('Unable to load internship listings. Please try again later.');
          setLoading(false);
        }
      });

    return () => { cancelled = true; controller.abort(); };
  }, []);

  return (
    <div style={{ padding: '60px 80px', maxWidth: '100%' }}>
      <PageTitle title="Find Opportunities" subtitle="Self-Financed In-house Summer Internship - 2026" />

      {/* Program Details */}
      <div style={{
        background: 'var(--ds-surface-warm)',
        border: '3px solid var(--ds-brand)',
        borderRadius: 12,
        padding: '28px 32px',
        marginBottom: 32,
      }}>
        <h3 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 16 }}>Program Details</h3>
        <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.8, marginBottom: 24 }}>
          The In-house Internship Program will enable the student to work closely with the faculty member (Internship Mentor) at SMVDU and shall promote the effective learning culture. These Internships will offer the opportunity of practical experience to the students. The Interns will work on research projects and on specific problems within the specific academic schools at SMVDU. The Internships will be conducted in OFFLINE/ONLINE/HYBRID mode as per the schedule given by the Internship Mentor.
        </p>

        <h3 style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 12 }}>Eligibility</h3>
        <ul style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.8, paddingLeft: 20, margin: 0 }}>
          <li style={{ marginBottom: 8 }}>Open to all students as per the Internship Curriculum requirements.</li>
          <li>Preference will be given to students with a good academic record and a strong willingness to work on research-oriented projects.</li>
        </ul>
      </div>

      {/* Internship Listings */}
      {loading ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 20 }}>
          {[1, 2, 3, 4, 5, 6].map(i => (
            <div key={i} style={{
              background: 'var(--ds-surface)',
              border: '1px solid var(--ds-border)',
              borderTop: '3px solid var(--ds-border)',
              borderRadius: 8,
              padding: 24,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              animation: 'pulse 1.8s ease-in-out infinite',
            }}>
              <div style={{ width: 64, height: 22, background: 'var(--ds-surface-subtle)', borderRadius: 20 }} />
              <div style={{ width: '70%', height: 20, background: 'var(--ds-surface-subtle)', borderRadius: 4 }} />
              <div style={{ width: '55%', height: 16, background: 'var(--ds-surface-subtle)', borderRadius: 4 }} />
              <div style={{ flex: 1, minHeight: 20 }} />
              <div style={{ height: 1, background: 'var(--ds-surface-subtle)' }} />
              <div style={{ width: '60%', height: 13, background: 'var(--ds-surface-subtle)', borderRadius: 4 }} />
            </div>
          ))}
        </div>
      ) : error ? (
        <div style={{
          padding: '20px 24px',
          background: 'var(--ds-error-soft)',
          border: '1px solid var(--ds-error-border)',
          borderRadius: 8,
          color: 'var(--ds-error)',
          fontSize: 15,
        }}>
          {error}
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
          {listings.map((item, listingIndex) => {
            const mode = item.mode.toUpperCase();
            const modeConfig = {
              ONLINE: { label: 'Online', bg: 'var(--ds-mode-online-bg)', color: 'var(--ds-mode-online-fg)' },
              OFFLINE: { label: 'Offline', bg: 'var(--ds-surface-subtle)', color: 'var(--ds-text-body)' },
              HYBRID: { label: 'Hybrid', bg: 'var(--ds-mode-hybrid-bg)', color: 'var(--ds-mode-hybrid-fg)' },
            }[mode] || { label: mode, bg: 'var(--ds-surface-subtle)', color: 'var(--ds-text-body)' };

            return (
              <div key={item.professorId} style={{
                background: 'var(--ds-surface-warm)',
                border: '3px solid var(--ds-brand)',
                borderRadius: 12,
                padding: '24px 32px',
                display: 'flex',
                alignItems: 'center',
                gap: 32,
                minWidth: 0,
              }}>
                {/* Left side - Card content */}
                <div style={{ flex: 1, minWidth: 0 }}>
                  {/* Mode badge */}
                  <span style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    padding: '4px 12px',
                    background: modeConfig.bg,
                    color: modeConfig.color,
                    borderRadius: 20,
                    fontSize: 11,
                    fontWeight: 700,
                    letterSpacing: '0.1em',
                    textTransform: 'uppercase',
                    marginBottom: 12,
                  }}>
                    {modeConfig.label}
                  </span>

                  {/* Mentor name */}
                  <h3 style={{
                    fontSize: 18,
                    fontWeight: 700,
                    color: 'var(--ds-text-strong)',
                    lineHeight: 1.3,
                    marginBottom: 4,
                  }}>
                    {item.mentorName}
                  </h3>

                  {/* Professor ID */}
                  <p style={{
                    fontSize: 13,
                    color: 'var(--ds-text-subtle)',
                    marginBottom: 4,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}>
                    <span style={{
                      display: 'inline-block',
                      padding: '2px 8px',
                      background: 'var(--ds-surface-warm)',
                      color: 'var(--ds-brand-text)',
                      border: '1px solid var(--ds-x-bd-ffccbc)',
                      borderRadius: 4,
                      fontSize: 12,
                      fontWeight: 700,
                      letterSpacing: '0.06em',
                    }}>
                      ID: {item.professorId}
                    </span>
                  </p>

                  {/* Designation + school */}
                  <p style={{
                    fontSize: 14,
                    color: 'var(--ds-text-body)',
                    lineHeight: 1.5,
                    marginBottom: 12,
                  }}>
                    {item.designation}
                    {item.designation && item.school ? ' · ' : ''}
                    {item.school}
                  </p>

                  {/* Internship area */}
                  {item.internshipArea && (
                    <div style={{ marginBottom: 12 }}>
                      <span style={{
                        display: 'inline-block',
                        padding: '4px 12px',
                        background: 'var(--ds-info-soft)',
                        color: 'var(--ds-info-text)',
                        border: '1px solid var(--ds-info-border)',
                        borderRadius: 6,
                        fontSize: 13,
                        fontWeight: 600,
                      }}>
                        {item.internshipArea}
                      </span>
                    </div>
                  )}

                  {/* Internship title */}
                  {item.internshipTitle && (
                    <p style={{
                      fontSize: 15,
                      color: 'var(--ds-text-strong)',
                      lineHeight: 1.6,
                      marginBottom: 12,
                    }}>
                      {item.internshipTitle}
                    </p>
                  )}

                  {/* Lab assistant + lab school */}
                  {(item.labAssistantName || item.labSchool) && (
                    <div style={{
                      padding: '8px 12px',
                      background: 'var(--ds-x-bg-fff9f0)',
                      border: '1px solid var(--ds-warm-accent)',
                      borderRadius: 6,
                      marginBottom: 12,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}>
                      {item.labAssistantName && (
                        <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.4 }}>
                          <span style={{ fontWeight: 600 }}>Lab Assistant:</span> {item.labAssistantName}
                        </p>
                      )}
                      {item.labSchool && (
                        <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.4 }}>
                          <span style={{ fontWeight: 600 }}>Lab School:</span> {item.labSchool}
                        </p>
                      )}
                    </div>
                  )}

                  {/* Duration */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                      <line x1="16" y1="2" x2="16" y2="6"/>
                      <line x1="8" y1="2" x2="8" y2="6"/>
                      <line x1="3" y1="10" x2="21" y2="10"/>
                    </svg>
                    <span style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.4 }}>
                      <span style={{ fontWeight: 600, color: 'var(--ds-text-strong)' }}>Duration:</span>{' '}
                      {item.timePeriod || 'TBA'}
                    </span>
                  </div>
                </div>

                {/* Right side - Apply button */}
                <div style={{ flexShrink: 0, textAlign: 'center' }}>
                  <button
                    type="button"
                    disabled
                    aria-describedby={`opportunity-application-unavailable-${listingIndex}`}
                    style={{
                      padding: '14px 32px',
                      fontSize: 15,
                      fontWeight: 600,
                      color: 'var(--ds-on-brand)',
                      background: 'var(--ds-x-bg-64748b)',
                      border: '2px solid var(--ds-x-bd-64748b)',
                      borderRadius: 8,
                      cursor: 'not-allowed',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Applications unavailable
                  </button>
                  <p
                    id={`opportunity-application-unavailable-${listingIndex}`}
                    style={{ maxWidth: 220, margin: '8px 0 0', color: 'var(--ds-text-body)', fontSize: 12, lineHeight: 1.4 }}
                  >
                    Application submission is not available through this portal.
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <style>{`
        @keyframes pulse {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.5; }
        }
      `}</style>
    </div>
  );
}

// ─── 2. My Opportunities ─────────────────────────────────────────────────────
function MyOpportunitiesView() {
  interface OpportunityRecord {
    session_year: number;
    internship_area: string | null;
    title_of_work: string | null;
    description: string | null;
    mode: string | null;
    location: string | null;
    start_date: string | null;
    end_date: string | null;
    form2_submitted: boolean;
    form2_internship_area: string | null;
    form2_title_of_work: string | null;
    form2_description: string | null;
    form2_mode: string | null;
    form2_location: string | null;
    form2_start_date: string | null;
    form2_end_date: string | null;
    github_link: string | null;
    certificate_url: string | null;
  }
  const [items, setItems] = useState<OpportunityRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    fetchJsonOrThrow<{ data: OpportunityRecord[] }>('/api/student/internship-opportunities', controller.signal)
      .then(body => body.data)
      .then(data => { if (active) setItems(data ?? []); })
      .catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load your internships.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; controller.abort(); };
  }, []);

  const fmt = (value: string | null) => (value ? new Date(value).toLocaleDateString('en-IN') : '—');
  const badge = (text: string, ok: boolean) => (
    <span style={{
      padding: '4px 12px', borderRadius: 999, fontSize: 12, fontWeight: 600,
      background: ok ? 'var(--ds-x-bg-dcfce7)' : 'var(--ds-x-bg-fef3c7)', color: ok ? 'var(--ds-x-fg-166534)' : 'var(--ds-warning-text)',
    }}>{text}</span>
  );
  const field = (label: string, value: React.ReactNode) => (
    <div>
      <dt style={{ fontSize: 12, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--ds-text-body)' }}>{label}</dt>
      <dd style={{ margin: '4px 0 0', fontSize: 15, color: 'var(--ds-text-strong)' }}>{value}</dd>
    </div>
  );
  const sectionStyle: React.CSSProperties = {
    padding: 20, border: `1px solid var(--ds-border)`, borderRadius: 10, background: 'var(--ds-surface)',
  };
  const detailsGrid: React.CSSProperties = {
    display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 16, margin: 0,
  };

  return (
    <div style={{ padding: '60px 80px', maxWidth: '100%' }}>
      <PageTitle title="My Opportunities" subtitle="Your submitted internship information." />
      {loading && <p style={{ color: 'var(--ds-text-body)' }}>Loading your internships…</p>}
      {error && <p role="alert" style={{ color: 'var(--ds-error-text)' }}>{error}</p>}
      {!loading && !error && items.length === 0 && (
        <div style={{ padding: 28, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, color: 'var(--ds-text-body)' }}>
          No internship submissions found.
        </div>
      )}
      <div style={{ display: 'grid', gap: 28 }}>
        {items.map(item => (
          <article
            key={item.session_year}
            data-testid="opportunity-card"
            style={{ padding: 32, background: 'var(--ds-surface)', border: `2px solid var(--ds-border)`, borderRadius: 14, width: '100%', maxWidth: 1100 }}
          >
            <header data-testid="opportunity-header" style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', gap: 12, marginBottom: 24 }}>
              <div>
                <h2 style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-text-strong)', margin: 0 }}>{item.title_of_work || item.internship_area || 'Internship'}</h2>
                <p style={{ margin: '8px 0 0', color: 'var(--ds-text-body)' }}>{item.internship_area || '—'} · Session {item.session_year}</p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                {badge('Form-I submitted', true)}
                {badge(item.form2_submitted ? 'Form-II submitted' : 'Form-II pending', item.form2_submitted)}
              </div>
            </header>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 20 }}>
              <section data-testid="opportunity-form1" style={sectionStyle}>
                <h3 style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-text-strong)', margin: '0 0 16px' }}>Form-I</h3>
                <dl style={detailsGrid}>
                  {field('Mode', item.mode || '—')}
                  {field('Location', item.location || '—')}
                  {field('Start', fmt(item.start_date))}
                  {field('End', fmt(item.end_date))}
                </dl>
                {item.description && (
                  <p style={{ margin: '16px 0 0', fontSize: 15, lineHeight: 1.6, color: 'var(--ds-text-strong)', whiteSpace: 'pre-wrap' }}>{item.description}</p>
                )}
              </section>
              <section data-testid="opportunity-form2" style={sectionStyle}>
                <h3 style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-text-strong)', margin: '0 0 16px' }}>Form-II</h3>
                {item.form2_submitted ? (
                  <>
                    <dl style={detailsGrid}>
                      {field('Mode', item.form2_mode || '—')}
                      {field('Location', item.form2_location || '—')}
                      {field('Start', fmt(item.form2_start_date))}
                      {field('End', fmt(item.form2_end_date))}
                      {field('GitHub', item.github_link
                        ? <a href={item.github_link} target="_blank" rel="noreferrer" style={{ color: 'var(--ds-brand-text)' }}>Open repository</a>
                        : '—')}
                      {field('Certificate', item.certificate_url
                        ? <a href={item.certificate_url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ds-brand-text)' }}>View certificate</a>
                        : '—')}
                    </dl>
                    {item.form2_description && (
                      <p style={{ margin: '16px 0 0', fontSize: 15, lineHeight: 1.6, color: 'var(--ds-text-strong)', whiteSpace: 'pre-wrap' }}>{item.form2_description}</p>
                    )}
                  </>
                ) : (
                  <p style={{ margin: 0, color: 'var(--ds-text-body)' }}>Form-II has not been submitted for this session.</p>
                )}
              </section>
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
// ─── 3. Submissions ───────────────────────────────────────────────────────────

interface SubmissionWindow {
  id: number;
  professor_id: string;
  year: number;
  type: 'Project' | 'Internship';
  form_type: 'FORM1' | 'FORM2';
  start_date: string;
  end_date: string;
  is_open: boolean;
}

/* ── Shared field style ─────────────────────────────────────── */
const sfInp: React.CSSProperties = {
  width: '100%', padding: '11px 14px', fontSize: 15,
  border: '1px solid var(--ds-border)', borderRadius: 8,
  outline: 'none', color: 'var(--ds-text-strong)', background: 'var(--ds-surface)',
  boxSizing: 'border-box', fontFamily: 'inherit',
};
const sfLabel: React.CSSProperties = {
  display: 'block', fontSize: 13, fontWeight: 600,
  color: 'var(--ds-text-body)', marginBottom: 7,
};

/* ── Project submission form (Form-I redesign, task 7.1) ────── */
interface Form1Stored {
  id: number;
  entry_number: string;
  name: string;
  project_title: string;
  description: string;
  project_area: string;
  team_name: string;
  domain: string;
  member1_name: string | null;
  member1_entry: string | null;
  member2_name: string | null;
  member2_entry: string | null;
  faculty_preferences: { professorId: string; rank: number }[] | null;
  submitted_at: string | null;
  session_year: number | null;
  num_members: number | null;
  team_id: string | null;
  group_id: string | null;
  submission_status: string | null;
  allocation_status?: string | null;
  allocation_run_status?: string | null;
  mentor_name?: string | null;
}

interface FacultyItem { id: string; name: string; department: string | null; }

function ProjectSubmissionForm({ window: win, user }: { window: SubmissionWindow; user: ReturnType<typeof useAuth>['user'] }) {
  const academicSession = String(win.year);

  // ── server state ───────────────────────────────────────────────────────────
  const [stored, setStored]   = useState<Form1Stored | null>(null);
  const [faculty, setFaculty] = useState<FacultyItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving,  setSaving]  = useState(false);
  const [error,   setError]   = useState<string | null>(null);
  const [notice,  setNotice]  = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  // ── form field state ───────────────────────────────────────────────────────
  const [entryNumber,  setEntryNumber]  = useState(user?.entryNumber ?? '');
  const [name,         setName]         = useState(user?.name ?? '');
  const [projectTitle, setProjectTitle] = useState('');
  const [description,  setDescription]  = useState('');
  const [projectArea,  setProjectArea]  = useState('');
  const [teamName,     setTeamName]     = useState('');
  const [domain,       setDomain]       = useState('');
  const [member1Name,  setMember1Name]  = useState('');
  const [member1Entry, setMember1Entry] = useState('');
  const [member2Name,  setMember2Name]  = useState('');
  const [member2Entry, setMember2Entry] = useState('');

  // 10 ranked selects (positions 1–10)
  const [preferences, setPreferences] = useState<string[]>(Array(10).fill(''));
  const [prefSaving,  setPrefSaving]  = useState(false);

  // ── Load saved Form-I and faculty list on mount ────────────────────────────
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const [form1Res, facultyRes] = await Promise.all([
          fetch(`/api/student/project-mentor/form1?sessionYear=${encodeURIComponent(academicSession)}`, { credentials: 'include' }),
          fetch('/api/student/project-mentor/faculty', { credentials: 'include' }),
        ]);
        const form1Data: { data: Form1Stored | null; error?: string } = await form1Res.json();
        const facultyData: { data: FacultyItem[]; error?: string } = await facultyRes.json();
        if (!form1Res.ok) throw new Error(form1Data.error ?? 'Unable to load your Form-I.');
        if (!facultyRes.ok) throw new Error(facultyData.error ?? 'Unable to load faculty list.');
        if (!active) return;
        setFaculty(facultyData.data ?? []);
        const saved = form1Data.data;
        if (saved) {
          setStored(saved);
          setEntryNumber(saved.entry_number ?? user?.entryNumber ?? '');
          setName(saved.name ?? user?.name ?? '');
          setProjectTitle(saved.project_title ?? '');
          setDescription(saved.description ?? '');
          setProjectArea(saved.project_area ?? '');
          setTeamName(saved.team_name ?? '');
          setDomain(saved.domain ?? '');
          setMember1Name(saved.member1_name ?? '');
          setMember1Entry(saved.member1_entry ?? '');
          setMember2Name(saved.member2_name ?? '');
          setMember2Entry(saved.member2_entry ?? '');
          if (saved.faculty_preferences?.length) {
            const sorted = saved.faculty_preferences.slice().sort((a, b) => a.rank - b.rank);
            const filled = Array(10).fill('');
            sorted.forEach(p => { if (p.rank >= 1 && p.rank <= 10) filled[p.rank - 1] = p.professorId; });
            setPreferences(filled);
          }
        }
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load Form-I.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [academicSession]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Submit entire Form-I in one step ───────────────────────────────────────
  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    setFieldErrors({});
    try {
      const facultyPreferences = preferences
        .map((professorId, index) => ({ professorId, rank: index + 1 }))
        .filter(p => p.professorId !== '');
      const response = await fetch('/api/student/project-mentor/form1', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          windowId: win.id,
          entryNumber,
          name,
          projectTitle,
          description,
          projectArea,
          domain,
          teamName,
          member1Name,
          member1Entry,
          member2Name,
          member2Entry,
          facultyPreferences,
        }),
      });
      const data: { data?: Form1Stored; error?: string; fields?: Record<string, string> } = await response.json();
      if (!response.ok) {
        if (data.fields) setFieldErrors(data.fields);
        throw new Error(data.error ?? 'Form-I submission failed.');
      }
      if (data.data) {
        setStored(data.data);
        if (data.data.faculty_preferences?.length) {
          const sorted = data.data.faculty_preferences.slice().sort((a, b) => a.rank - b.rank);
          const filled = Array(10).fill('');
          sorted.forEach(p => { if (p.rank >= 1 && p.rank <= 10) filled[p.rank - 1] = p.professorId; });
          setPreferences(filled);
        }
      }
      setNotice('Form-I submitted successfully.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Form-I submission failed.');
    } finally {
      setSaving(false);
    }
  }

  // ── Save faculty preferences separately ───────────────────────────────────
  async function savePreferences() {
    setPrefSaving(true);
    setError(null);
    setNotice(null);
    setFieldErrors({});
    try {
      const facultyPreferences = preferences
        .map((professorId, index) => ({ professorId, rank: index + 1 }))
        .filter(p => p.professorId !== '');
      const response = await fetch('/api/student/project-mentor/form1/preferences', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ facultyPreferences }),
      });
      const data: { data?: { faculty_preferences?: { professorId: string; rank: number }[] }; error?: string; fields?: Record<string, string> } = await response.json();
      if (!response.ok) {
        if (data.fields) setFieldErrors(data.fields);
        throw new Error(data.error ?? 'Unable to save faculty preferences.');
      }
      // Reload saved preferences from server response if available
      if (data.data?.faculty_preferences?.length) {
        const sorted = data.data.faculty_preferences.slice().sort((a, b) => a.rank - b.rank);
        const filled = Array(10).fill('');
        sorted.forEach(p => { if (p.rank >= 1 && p.rank <= 10) filled[p.rank - 1] = p.professorId; });
        setPreferences(filled);
      }
      if (stored) setStored({ ...stored, faculty_preferences: facultyPreferences });
      setNotice('Faculty preferences saved.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Unable to save faculty preferences.');
    } finally {
      setPrefSaving(false);
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────
  const isLocked = !!(stored?.submission_status);
  const allPrefsChosen = preferences.every(p => p !== '');
  const noDuplicates = new Set(preferences).size === preferences.length;
  const prefsSaveEnabled = allPrefsChosen && noDuplicates && !prefSaving;

  function FieldError({ name: fieldName }: { name: string }) {
    const msg = fieldErrors[fieldName];
    return msg ? <p role="alert" style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--ds-error-text)' }}>{msg}</p> : null;
  }

  const readonlyInp: React.CSSProperties = { ...sfInp, background: 'var(--ds-surface-muted)', color: 'var(--ds-text-secondary)', cursor: 'default' };

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div style={{ background: 'var(--ds-surface)', border: '3px solid var(--ds-brand)', borderRadius: 12, padding: '32px 40px' }}>
      <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Project Mentor Allocation — Form-I</h2>
      <p style={{ fontSize: 14, color: 'var(--ds-text-secondary)', marginBottom: 24 }}>
        {isLocked
          ? `Submitted for session ${stored?.session_year ?? academicSession}. Use the faculty section below to update ranked preferences.`
          : `Fill in your project details and rank all 10 faculty members in order of preference for session ${academicSession}.`}
      </p>

      {loading ? (
        <p style={{ color: 'var(--ds-text-secondary)' }}>Loading Form-I…</p>
      ) : (
        <>
          {/* ── Read-only server fields (shown once submitted) ── */}
          {stored && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 10, padding: '14px 18px', background: 'var(--ds-mode-online-bg)', border: '1px solid var(--ds-x-bd-bbf7d0)', borderRadius: 8, marginBottom: 24 }}>
              {stored.group_id && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Group ID</p><p style={{ margin: '3px 0 0', fontSize: 15, fontWeight: 600, color: 'var(--ds-x-fg-166534)' }}>{stored.group_id}</p></div>
              )}
              {stored.team_id && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Team ID</p><p style={{ margin: '3px 0 0', fontSize: 15, color: 'var(--ds-text-strong)' }}>{stored.team_id}</p></div>
              )}
              {stored.num_members != null && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Members</p><p style={{ margin: '3px 0 0', fontSize: 15, color: 'var(--ds-text-strong)' }}>{stored.num_members}</p></div>
              )}
              {stored.session_year != null && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Session</p><p style={{ margin: '3px 0 0', fontSize: 15, color: 'var(--ds-text-strong)' }}>{stored.session_year}</p></div>
              )}
              {stored.submitted_at && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Submitted</p><p style={{ margin: '3px 0 0', fontSize: 15, color: 'var(--ds-text-strong)' }}>{new Date(stored.submitted_at).toLocaleString('en-IN')}</p></div>
              )}
              {stored.allocation_run_status === 'PUBLISHED' && stored.allocation_status === 'ALLOCATED' && stored.mentor_name && (
                <div><p style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em' }}>Mentor</p><p style={{ margin: '3px 0 0', fontSize: 15, color: 'var(--ds-success-text)' }}>{stored.mentor_name}</p></div>
              )}
              {stored.allocation_run_status === 'PUBLISHED' && stored.allocation_status === 'WAITLISTED' && (
                <div><p style={{ margin: 0, fontSize: 13, color: 'var(--ds-warning-text)' }}>Waitlisted — no capacity in your 10 preferences.</p></div>
              )}
              {stored.allocation_run_status === 'EXECUTED' && (
                <div style={{ gridColumn: '1 / -1' }}><p style={{ margin: 0, fontSize: 13, color: 'var(--ds-text-secondary)' }}>Allocation is being finalized; preferences are locked.</p></div>
              )}
            </div>
          )}

          {/* ── Main form ── */}
          <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

            {/* Row 1: entry number + name */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div>
                <label htmlFor="form1-entry-number" style={sfLabel}>Entry Number</label>
                <input id="form1-entry-number" name="entryNumber" value={entryNumber} onChange={e => setEntryNumber(e.target.value.toUpperCase())} required placeholder="e.g. 24BCS001" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="entryNumber" />
              </div>
              <div>
                <label htmlFor="form1-name" style={sfLabel}>Name</label>
                <input id="form1-name" name="name" value={name} onChange={e => setName(e.target.value)} required placeholder="Your full name" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="name" />
              </div>
            </div>

            {/* Project title */}
            <div>
              <label htmlFor="form1-project-title" style={sfLabel}>Project Title</label>
              <input id="form1-project-title" name="projectTitle" value={projectTitle} onChange={e => setProjectTitle(e.target.value)} maxLength={255} required placeholder="Enter project title" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
              <FieldError name="projectTitle" />
            </div>

            {/* Description */}
            <div>
              <label htmlFor="form1-description" style={sfLabel}>Project Description</label>
              <textarea id="form1-description" name="description" value={description} onChange={e => setDescription(e.target.value)} required rows={4} placeholder="Describe the project" style={{ ...(isLocked ? readonlyInp : sfInp), resize: 'vertical' }} readOnly={isLocked} />
              <FieldError name="description" />
            </div>

            {/* Row 2: project area + team name */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div>
                <label htmlFor="form1-project-area" style={sfLabel}>Project Area</label>
                <input id="form1-project-area" name="projectArea" value={projectArea} onChange={e => setProjectArea(e.target.value)} maxLength={255} required placeholder="e.g. Machine Learning" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="projectArea" />
              </div>
              <div>
                <label htmlFor="form1-team-name" style={sfLabel}>Team Name</label>
                <input id="form1-team-name" name="teamName" value={teamName} onChange={e => setTeamName(e.target.value)} maxLength={255} required placeholder="Your team's name" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="teamName" />
              </div>
            </div>

            {/* Domain */}
            <div>
              <label htmlFor="form1-domain" style={sfLabel}>Domain</label>
              <input id="form1-domain" name="domain" value={domain} onChange={e => setDomain(e.target.value)} maxLength={255} required placeholder="e.g. Data Science" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
              <FieldError name="domain" />
            </div>

            {/* Member 1 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div>
                <label htmlFor="form1-member-1-name" style={sfLabel}>Member 1 Name <span style={{ fontWeight: 400, color: 'var(--ds-text-subtle)' }}>(optional)</span></label>
                <input id="form1-member-1-name" name="member1Name" value={member1Name} onChange={e => setMember1Name(e.target.value)} placeholder="Teammate's full name" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="member1Name" />
              </div>
              <div>
                <label htmlFor="form1-member-1-entry" style={sfLabel}>Member 1 Entry Number <span style={{ fontWeight: 400, color: 'var(--ds-text-subtle)' }}>{member1Name ? '(required)' : '(optional)'}</span></label>
                <input id="form1-member-1-entry" name="member1Entry" value={member1Entry} onChange={e => setMember1Entry(e.target.value.toUpperCase())} placeholder="e.g. 24BCS105" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="member1Entry" />
              </div>
            </div>

            {/* Member 2 */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <div>
                <label htmlFor="form1-member-2-name" style={sfLabel}>Member 2 Name <span style={{ fontWeight: 400, color: 'var(--ds-text-subtle)' }}>(optional)</span></label>
                <input id="form1-member-2-name" name="member2Name" value={member2Name} onChange={e => setMember2Name(e.target.value)} placeholder="Teammate's full name" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="member2Name" />
              </div>
              <div>
                <label htmlFor="form1-member-2-entry" style={sfLabel}>Member 2 Entry Number <span style={{ fontWeight: 400, color: 'var(--ds-text-subtle)' }}>{member2Name ? '(required)' : '(optional)'}</span></label>
                <input id="form1-member-2-entry" name="member2Entry" value={member2Entry} onChange={e => setMember2Entry(e.target.value.toUpperCase())} placeholder="e.g. 24BCS106" style={isLocked ? readonlyInp : sfInp} readOnly={isLocked} />
                <FieldError name="member2Entry" />
              </div>
            </div>

            {/* Faculty preferences section */}
            <div style={{ marginTop: 8, padding: '20px 24px', background: 'var(--ds-surface-muted)', border: '1px solid var(--ds-border)', borderRadius: 10 }}>
              <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>Faculty Preferences (Ranked 1–10)</h3>
              <p style={{ fontSize: 13, color: 'var(--ds-text-secondary)', marginBottom: 16 }}>Select all 10 professors in order of preference. No duplicates allowed.</p>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {preferences.map((selected, index) => (
                  <div key={index}>
                    <label htmlFor={`form1-pref-${index}`} style={sfLabel}>Preference {index + 1}</label>
                    <select
                      id={`form1-pref-${index}`}
                      name={`facultyPreference${index + 1}`}
                      value={selected}
                      onChange={e => setPreferences(current => current.map((v, i) => i === index ? e.target.value : v))}
                      style={sfInp}
                      disabled={isLocked && !!(stored?.allocation_run_status)}
                    >
                      <option value="">Select a faculty member</option>
                      {faculty
                        .filter(f => !preferences.includes(f.id) || f.id === selected)
                        .map(f => (
                          <option key={f.id} value={f.id}>
                            {f.name}{f.department ? ` — ${f.department}` : ''} ({f.id})
                          </option>
                        ))}
                    </select>
                    <FieldError name={`facultyPreference${index + 1}`} />
                  </div>
                ))}
              </div>
              <FieldError name="facultyPreferences" />
              {/* Save Preferences button */}
              {stored && !(stored.allocation_run_status) && (
                <button
                  type="button"
                  disabled={!prefsSaveEnabled}
                  onClick={() => void savePreferences()}
                  style={{ marginTop: 16, padding: '10px 20px', fontSize: 14, fontWeight: 700, color: 'var(--ds-on-brand)', background: prefsSaveEnabled ? 'var(--ds-brand)' : 'var(--ds-border-strong)', border: 'none', borderRadius: 8, cursor: prefsSaveEnabled ? 'pointer' : 'not-allowed' }}
                >
                  {prefSaving ? 'Saving…' : 'Save Preferences'}
                </button>
              )}
            </div>

            {/* Submit button — hidden once submitted */}
            {!isLocked && (
              <button
                type="submit"
                disabled={saving}
                style={{ alignSelf: 'flex-start', padding: '12px 28px', fontSize: 14, fontWeight: 700, color: 'var(--ds-on-brand)', background: saving ? 'var(--ds-border-strong)' : 'var(--ds-brand)', border: 'none', borderRadius: 8, cursor: saving ? 'not-allowed' : 'pointer', marginTop: 4 }}
              >
                {saving ? 'Submitting…' : 'Submit Form-I'}
              </button>
            )}
          </form>

          {error  && <p role="alert"  style={{ fontSize: 13, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)', padding: '8px 12px', borderRadius: 6, marginTop: 14 }}>{error}</p>}
          {notice && <p role="status" style={{ fontSize: 13, color: 'var(--ds-success-text)', background: 'var(--ds-success-soft)', padding: '8px 12px', borderRadius: 6, marginTop: 14 }}>{notice}</p>}
        </>
      )}
    </div>
  );
}

/* ── Internship submission form ─────────────────────────────── */
interface StoredInternshipSubmission {
  form_type: 'FORM1' | 'FORM2';
  session_year: number;
  internship_area: string;
  title_of_work: string;
  description: string;
  mode: string;
  location: string | null;
  start_date: string | null;
  end_date: string | null;
  github_link: string | null;
}

function InternshipSubmissionForm({ window: win, user }: { window: SubmissionWindow; user: ReturnType<typeof useAuth>['user'] }) {
  const form2 = win.form_type === 'FORM2';
  const formLabel = form2 ? 'Form-II' : 'Form-I';
  const [certFile, setCertFile]   = useState<File | null>(null);
  const [saving, setSaving]       = useState(false);
  const [saved, setSaved]         = useState(false);
  const [error, setError]         = useState<string | null>(null);
  const [stored, setStored]       = useState<StoredInternshipSubmission | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const inFlightRef = useRef(false);

  // Load the student's stored submission for this window so a remount, refresh or
  // new login shows the locked record instead of an empty form.
  useEffect(() => {
    const controller = new AbortController();
    setLoadState('loading'); setLoadError(null);
    fetchJsonOrThrow<{ data: StoredInternshipSubmission[] }>('/api/student/internship-submissions', controller.signal)
      .then(body => {
        const rows = Array.isArray(body.data) ? body.data : [];
        setStored(rows.find(r => r.form_type === win.form_type && Number(r.session_year) === Number(win.year)) ?? null);
        setLoadState('ready');
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setLoadError(err instanceof Error ? err.message : 'Failed to load your submission.');
        setLoadState('error');
      });
    return () => controller.abort();
  }, [win.form_type, win.year, reloadKey]);

  const fmt = (d: string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (inFlightRef.current) return;
    if (form2 && !certFile) {
      setError('A certificate file is required.');
      return;
    }
    inFlightRef.current = true;
    setSaving(true); setError(null);
    const raw = new FormData(e.currentTarget);
    const fd  = new FormData();
    raw.forEach((v, k) => fd.append(k, v));
    if (form2 && certFile) fd.set('certificate_image', certFile);
    fd.set('window_id', String(win.id));
    fd.set('year', String(win.year));

    try {
      const res = await fetch('/api/internship-submission-form', {
        method: 'POST', credentials: 'include', body: fd,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Submission failed.');
      setSaved(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Submission failed.');
    } finally { setSaving(false); inFlightRef.current = false; }
  }

  if (loadState === 'loading') return (
    <div role="status" style={{ padding: '40px', textAlign: 'center', color: 'var(--ds-text-secondary)', fontSize: 15 }}>
      Loading your {formLabel} submission…
    </div>
  );

  if (loadState === 'error') return (
    <div role="alert" style={{ padding: '24px 32px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 12 }}>
      <p style={{ fontSize: 14, color: 'var(--ds-error-text)', marginBottom: 12 }}>{loadError}</p>
      <button type="button" onClick={() => setReloadKey(k => k + 1)}
        style={{ padding: '8px 20px', fontSize: 14, fontWeight: 600, color: 'var(--ds-on-brand)', background: 'var(--ds-brand)', border: 'none', borderRadius: 6, cursor: 'pointer' }}>
        Retry
      </button>
    </div>
  );

  if (saved && !stored) return (
    <div style={{ padding: '40px', textAlign: 'center', background: 'var(--ds-success-soft)', border: '1px solid var(--ds-success-border)', borderRadius: 12 }}>
      <p style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-success-strong)', marginBottom: 8 }}>✓ Submitted Successfully!</p>
      <p style={{ fontSize: 15, color: 'var(--ds-success-text)' }}>Your internship {formLabel} has been recorded.</p>
      <button type="button" onClick={() => { setSaved(false); setReloadKey(k => k + 1); }}
        style={{ marginTop: 16, fontSize: 14, color: 'var(--ds-success-strong)', background: 'none', border: 'none', textDecoration: 'underline', cursor: 'pointer' }}>
        View submitted details
      </button>
    </div>
  );

  if (stored) {
    const rows: [string, string][] = [
      ['Internship Area', stored.internship_area],
      ['Title of Work', stored.title_of_work],
      ['Description', stored.description],
      ['Mode', stored.mode],
      ['Location', stored.location || '—'],
      ['Start Date', stored.start_date ? fmt(stored.start_date) : '—'],
      ['End Date', stored.end_date ? fmt(stored.end_date) : '—'],
    ];
    return (
      <div data-testid="internship-submission-locked" style={{ background: 'var(--ds-surface)', border: '3px solid var(--ds-brand)', borderRadius: 12, padding: '32px 40px' }}>
        <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Internship Information · {formLabel}</h2>
        <p style={{ fontSize: 14, color: 'var(--ds-success-text)', marginBottom: 24 }}>
          ✓ Submitted for session {stored.session_year}. This submission is locked.
        </p>
        <dl style={{ display: 'grid', gridTemplateColumns: '180px 1fr', gap: '10px 16px', margin: 0 }}>
          {rows.map(([label, value]) => (
            <div key={label} style={{ display: 'contents' }}>
              <dt style={sfLabel}>{label}</dt>
              <dd style={{ margin: 0, fontSize: 15, color: 'var(--ds-text-strong)', whiteSpace: 'pre-wrap' }}>{value}</dd>
            </div>
          ))}
          {form2 && stored.github_link && (
            <div style={{ display: 'contents' }}>
              <dt style={sfLabel}>GitHub Link</dt>
              <dd style={{ margin: 0, fontSize: 15 }}>
                <a href={stored.github_link} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ds-brand-text)' }}>{stored.github_link}</a>
              </dd>
            </div>
          )}
          {form2 && (
            <div style={{ display: 'contents' }}>
              <dt style={sfLabel}>Certificate</dt>
              <dd style={{ margin: 0, fontSize: 15 }}>
                <a href={`/api/internship-submissions/${encodeURIComponent(String(stored.session_year))}/certificate`}
                  target="_blank" rel="noopener noreferrer" style={{ color: 'var(--ds-brand-text)' }}>View certificate</a>
              </dd>
            </div>
          )}
        </dl>
      </div>
    );
  }

  return (
    <div style={{ background: 'var(--ds-surface)', border: '3px solid var(--ds-brand)', borderRadius: 12, padding: '32px 40px' }}>
      <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Internship Information · {formLabel}</h2>
      <p style={{ fontSize: 14, color: 'var(--ds-text-secondary)', marginBottom: 24 }}>
        Window open: <strong>{fmt(win.start_date)}</strong> → <strong>{fmt(win.end_date)}</strong>
      </p>

      <form onSubmit={handleSubmit} style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>

        {/* Row 1 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div>
            <label htmlFor="internship-entry_number" style={sfLabel}>Entry Number</label>
            <input id="internship-entry_number" name="entry_number" defaultValue={user?.entryNumber ?? ''} required style={sfInp} />
          </div>
          <div>
            <label htmlFor="internship-name" style={sfLabel}>Name</label>
            <input id="internship-name" name="name" defaultValue={user?.name ?? ''} required style={sfInp} />
          </div>
        </div>

        {/* Row 2 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div>
            <label htmlFor="internship-college_email" style={sfLabel}>College Email</label>
            <input id="internship-college_email" name="college_email" type="email" defaultValue={user?.email ?? ''} required style={sfInp} />
          </div>
          <div>
            <label htmlFor="internship-mode" style={sfLabel}>Mode</label>
            <select id="internship-mode" name="mode" required style={sfInp}>
              <option value="OFFLINE">Offline</option>
              <option value="ONLINE">Online</option>
              <option value="HYBRID">Hybrid</option>
            </select>
          </div>
        </div>

        {/* Row 3 */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div>
            <label htmlFor="internship-internship_area" style={sfLabel}>Internship Area</label>
            <input id="internship-internship_area" name="internship_area" placeholder="e.g. Machine Learning" required style={sfInp} />
          </div>
          <div>
            <label htmlFor="internship-title_of_work" style={sfLabel}>Title of Work</label>
            <input id="internship-title_of_work" name="title_of_work" placeholder="e.g. Image Classification System" required style={sfInp} />
          </div>
        </div>

        {/* Description */}
        <div>
          <label htmlFor="internship-description" style={sfLabel}>Description</label>
          <textarea id="internship-description" name="description" placeholder="Brief description of work done" rows={3}
            required style={{ ...sfInp, resize: 'vertical' }} />
        </div>

        {/* Location */}
        <div>
          <label htmlFor="internship-location" style={sfLabel}>Location</label>
          <input id="internship-location" name="location" placeholder="City / Organisation" style={sfInp} />
        </div>

        {/* Start / End Date */}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <div>
            <label htmlFor="internship-start_date" style={sfLabel}>Start Date</label>
            <input id="internship-start_date" name="start_date" type="date" required style={sfInp} />
          </div>
          <div>
            <label htmlFor="internship-end_date" style={sfLabel}>End Date</label>
            <input id="internship-end_date" name="end_date" type="date" required style={sfInp} />
          </div>
        </div>

        {form2 && (
          <>
            {/* GitHub is optional in Form-II only. */}
            <div>
              <label htmlFor="internship-github_link" style={sfLabel}>GitHub Link (optional)</label>
              <input id="internship-github_link" name="github_link" type="url" placeholder="https://github.com/…" style={sfInp} />
            </div>

            {/* A certificate is required for Form-II only. */}
            <div>
              <label htmlFor="internship-certificate" style={sfLabel}>Certificate / Proof * (PDF, PNG, JPG — max 10 MB)</label>
              <div
                onClick={() => fileRef.current?.click()}
                style={{
                  border: `2px dashed ${certFile ? 'var(--ds-brand)' : 'var(--ds-border-strong)'}`,
                  borderRadius: 8, padding: '20px', textAlign: 'center',
                  cursor: 'pointer', background: certFile ? 'var(--ds-surface-warm)' : 'var(--ds-surface-muted)',
                  transition: 'all 150ms',
                }}
              >
                {certFile ? (
                  <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-brand-text)' }}>
                    📎 {certFile.name}{' '}
                    <span style={{ fontSize: 12, color: 'var(--ds-text-secondary)', fontWeight: 400 }}>
                      ({(certFile.size / 1024).toFixed(0)} KB)
                    </span>
                  </p>
                ) : (
                  <>
                    <p style={{ fontSize: 14, color: 'var(--ds-text-secondary)', marginBottom: 4 }}>Click to upload or drag and drop</p>
                    <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)' }}>PDF, PNG, JPG up to 10 MB</p>
                  </>
                )}
              </div>
              <input
                ref={fileRef}
                id="internship-certificate"
                type="file"
                accept=".pdf,.png,.jpg,.jpeg"
                style={{ display: 'none' }}
                onChange={e => setCertFile(e.target.files?.[0] ?? null)}
              />
              {certFile && (
                <button type="button" onClick={() => { setCertFile(null); if (fileRef.current) fileRef.current.value = ''; }}
                  style={{ marginTop: 6, fontSize: 13, color: 'var(--ds-error)', background: 'none', border: 'none', cursor: 'pointer', padding: 0 }}>
                  ✕ Remove file
                </button>
              )}
            </div>
          </>
        )}

        {error && <p style={{ fontSize: 13, color: 'var(--ds-error)', background: 'var(--ds-error-soft)', padding: '8px 12px', borderRadius: 6 }}>{error}</p>}

        <div style={{ display: 'flex', justifyContent: 'center', marginTop: 8 }}>
          <button type="submit" disabled={saving}
            style={{ padding: '14px 48px', fontSize: 15, fontWeight: 700, color: 'var(--ds-on-brand)', background: saving ? 'var(--ds-border-strong)' : 'var(--ds-brand)', border: 'none', borderRadius: 8, cursor: saving ? 'not-allowed' : 'pointer' }}
            onMouseEnter={e => { if (!saving) e.currentTarget.style.background = 'var(--ds-brand-strong)'; }}
            onMouseLeave={e => { if (!saving) e.currentTarget.style.background = 'var(--ds-brand)'; }}
          >
            {saving ? 'Submitting…' : 'Submit Internship Info'}
          </button>
        </div>
      </form>
    </div>
  );
}

interface ProjectForm2Record {
  project_title?: string | null;
  description?: string | null;
  description_in_details?: string | null;
  project_area?: string | null;
  domain?: string | null;
  subdomain?: string | null;
  entry_numbers?: { entryNumber: string; name: string }[] | null;
}

interface ProjectForm2State {
  canSubmit: boolean;
  blockedReason: string | null;
  team: { groupId: string; academicSession: number };
  mentor: { professorId: string; name: string } | null;
  submission: ProjectForm2Record | null;
}

function ProjectForm2SubmissionForm({ window: win }: { window: SubmissionWindow }) {
  const [state, setState] = useState<ProjectForm2State | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const response = await fetch(`/api/student/project-mentor/form2?windowId=${encodeURIComponent(String(win.id))}`, { credentials: 'include' });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Unable to load Form-II details.');
        if (active) setState(data.data as ProjectForm2State);
      } catch (reason) {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load Form-II details.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => { active = false; };
  }, [win.id]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!state?.canSubmit || saving) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    const form = new FormData(event.currentTarget);
    const payload = {
      windowId: String(win.id),
      projectTitle: form.get('projectTitle'),
      description: form.get('description'),
      descriptionInDetails: form.get('descriptionInDetails'),
      projectArea: form.get('projectArea'),
      domain: form.get('domain'),
      subdomain: form.get('subdomain'),
    };
    try {
      const response = await fetch('/api/student/project-mentor/form2', {
        method: state.submission ? 'PUT' : 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? 'Form-II submission failed.');
      setState(current => current ? { ...current, submission: data.data } : current);
      setNotice(state.submission ? 'Form-II correction saved.' : 'Form-II submitted successfully.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Form-II submission failed.');
    } finally {
      setSaving(false);
    }
  }

  const submission = state?.submission ?? null;
  return (
    <section style={{ background: 'var(--ds-surface)', border: '3px solid var(--ds-brand)', borderRadius: 12, padding: '28px 32px' }}>
      <h2 style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-text-strong)', margin: '0 0 8px' }}>Project Form-II · Session {win.year}</h2>
      {loading ? <p>Checking team membership and published mentor allocation…</p> : error ? <p role="alert" style={{ color: 'var(--ds-error-text)' }}>{error}</p> : (
        <>
          {state?.team && <p style={{ color: 'var(--ds-text-body)' }}>Team {state.team.groupId}{state.mentor ? ` · Published mentor: ${state.mentor.name}` : ''}</p>}
          {!state?.canSubmit && <p role="status" style={{ color: 'var(--ds-warning-text)' }}>{state?.blockedReason ?? 'Form-II is not available for this team.'}</p>}
          {submission && <p style={{ color: 'var(--ds-text-body)' }}>Existing submission found. Current team members may correct it while this window is open.</p>}
          <form onSubmit={save} style={{ display: 'grid', gap: 14 }}>
            <label style={sfLabel}>Project title
              <input name="projectTitle" required maxLength={255} defaultValue={submission?.project_title ?? ''} disabled={!state?.canSubmit || saving} style={sfInp} />
            </label>
            <label style={sfLabel}>Project description
              <textarea name="description" required maxLength={20000} rows={4} defaultValue={submission?.description ?? ''} disabled={!state?.canSubmit || saving} style={{ ...sfInp, resize: 'vertical' }} />
            </label>
            <label style={sfLabel}>Detailed description (optional)
              <textarea name="descriptionInDetails" maxLength={50000} rows={5} defaultValue={submission?.description_in_details ?? ''} disabled={!state?.canSubmit || saving} style={{ ...sfInp, resize: 'vertical' }} />
            </label>
            <label style={sfLabel}>Project area (optional)
              <input name="projectArea" maxLength={255} defaultValue={submission?.project_area ?? ''} disabled={!state?.canSubmit || saving} style={sfInp} />
            </label>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 }}>
              <label style={sfLabel}>Domain (optional)
                <input name="domain" maxLength={255} defaultValue={submission?.domain ?? ''} disabled={!state?.canSubmit || saving} style={sfInp} />
              </label>
              <label style={sfLabel}>Subdomain (optional)
                <input name="subdomain" maxLength={255} defaultValue={submission?.subdomain ?? ''} disabled={!state?.canSubmit || saving} style={sfInp} />
              </label>
            </div>
            {state?.canSubmit && <button type="submit" disabled={saving} style={{ justifySelf: 'start', padding: '11px 22px', border: 0, borderRadius: 7, color: 'var(--ds-on-brand)', background: saving ? 'var(--ds-border-strong)' : 'var(--ds-brand)', fontWeight: 700, cursor: saving ? 'wait' : 'pointer' }}>
              {saving ? 'Saving…' : submission ? 'Save Form-II correction' : 'Submit Form-II'}
            </button>}
          </form>
          {notice && <p role="status" style={{ color: 'var(--ds-success-text)' }}>{notice}</p>}
          {error && <p role="alert" style={{ color: 'var(--ds-error-text)' }}>{error}</p>}
        </>
      )}
    </section>
  );
}

/* ── Main SubmissionsView ────────────────────────────────────── */
function SubmissionsView() {
  const { user } = useAuth();
  const [windows, setWindows] = useState<SubmissionWindow[]>([]);
  const [loading, setLoading]                     = useState(true);
  const [fetchError, setFetchError]               = useState<string | null>(null);
  const [partialError, setPartialError]           = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFetchError(null);
    setPartialError(null);

    type WindowsBody = { data?: SubmissionWindow[] };
    Promise.allSettled([
      fetchJsonOrThrow<WindowsBody>('/api/submission-window/active?type=Project&includeUpcoming=true'),
      fetchJsonOrThrow<WindowsBody>('/api/submission-window/active?type=Internship&includeUpcoming=true'),
    ]).then(results => {
      if (cancelled) return;
      const labels = ['Project forms', 'Internship forms'];
      const loaded: SubmissionWindow[] = [];
      const failures: string[] = [];
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') {
          loaded.push(...(result.value.data ?? []));
        } else {
          const msg = result.reason instanceof Error ? result.reason.message : 'Unable to check active submission windows.';
          console.error('[SubmissionsView] Fetch failed:', msg);
          failures.push(`${labels[index]}: ${msg}`);
        }
      });
      setWindows(loaded);
      if (failures.length === results.length) {
        setFetchError(failures.join(' '));
      } else if (failures.length > 0) {
        setPartialError(failures.join(' '));
      }
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, []);

  const formWindows = windows.filter(window => window.is_open && ['FORM1', 'FORM2'].includes(window.form_type));
  const hasAny = windows.length > 0;
  const formatDate = (date: string) => new Date(date).toLocaleDateString('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric',
  });

  return (
    <div style={{ padding: '40px 60px', maxWidth: '100%' }}>
      <PageTitle title="Submissions" subtitle="Submit your project or internship information here." />

      {/* Loading */}
      {loading && (
        <div style={{ padding: '60px', textAlign: 'center', color: 'var(--ds-text-body)', fontSize: 15 }}>
          Checking active submission windows…
        </div>
      )}

      {/* Error */}
      {!loading && fetchError && (
        <div style={{ padding: '16px 20px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 8, color: 'var(--ds-error)', fontSize: 14 }}>
          {fetchError}
        </div>
      )}

      {/* Partial error: one window type failed, the other loaded */}
      {!loading && partialError && (
        <div role="alert" style={{ padding: '16px 20px', marginBottom: 16, background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 8, color: 'var(--ds-error)', fontSize: 14 }}>
          {partialError}
        </div>
      )}

      {/* No active windows */}
      {!loading && !fetchError && !partialError && !hasAny && (
        <div style={{
          padding: '48px 32px', textAlign: 'center',
          background: 'var(--ds-surface-warm)', border: '3px solid var(--ds-brand)',
          borderRadius: 12,
        }}>
          <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto 16px' }}>
            <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
          </svg>
          <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 8 }}>No Active Submission Windows</p>
          <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
            No coordinator has opened a submission window yet.<br />
            Check back once the submission period begins.
          </p>
        </div>
      )}

      {/* Active windows status strip */}
      {!loading && !fetchError && hasAny && (
        <div style={{
          background: 'var(--ds-surface-warm)', border: '3px solid var(--ds-brand)',
          borderRadius: 12, padding: '20px 28px', marginBottom: 32,
          display: 'flex', flexWrap: 'wrap', gap: 24,
        }}>
          {windows.map(window => (
            <div key={`${window.type}-${window.form_type}-${window.id}`}>
              <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>
                {window.type} Form-{window.form_type === 'FORM1' ? 'I' : 'II'} · Session {window.year}
              </p>
              <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--ds-text-strong)' }}>
                <span style={{ display: 'inline-block', width: 8, height: 8, borderRadius: '50%', background: window.is_open ? 'var(--ds-mode-online-dot)' : 'var(--ds-gold)', marginRight: 7, verticalAlign: 'middle' }} />
                {window.is_open ? 'Open' : 'Opens'}{' '}
                {formatDate(window.start_date)} – {formatDate(window.end_date)}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Forms — stack vertically if both active */}
      {!loading && !fetchError && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 40 }}>
          {formWindows.map(window => window.type === 'Project' && window.form_type === 'FORM2'
            ? <ProjectForm2SubmissionForm key={window.id} window={window} />
            : window.type === 'Project'
              ? <ProjectSubmissionForm key={window.id} window={window} user={user} />
              : <InternshipSubmissionForm key={window.id} window={window} user={user} />)}
        </div>
      )}
    </div>
  );
}

// ─── 4. Guidelines ────────────────────────────────────────────────────────────
interface InternshipFile {
  name: string;
  label: string;
  type: 'docx';
  path: string;
}

/** mammoth emits empty TOC links (<a href="#_Toc..."> </a>); they have no text and no accessible name. */
function stripEmptyLinks(html: string): string {
  return html.replace(/<a\b[^>]*>\s*<\/a>/g, '');
}

const INTERNSHIP_FILES: InternshipFile[] = [
  {
    name:  'Format for Internship Report.docx',
    label: 'Format for Internship Report',
    type:  'docx',
    path:  '/assets/Format for Internship Report.docx',
  },
];

function GuidelinesView() {
  const [selected, setSelected] = useState<InternshipFile>(INTERNSHIP_FILES[0]);
  const [docContent, setDocContent] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setDocContent('');
    setError(null);
    setLoading(true);

    fetch(selected.path)
      .then(response => {
        if (!response.ok) throw new Error('Failed to load document');
        return response.arrayBuffer();
      })
      .then(async arrayBuffer => {
        const [{ default: mammoth }, { sanitizeGuideHtml }] = await Promise.all([
          import('mammoth'),
          import('../utils/sanitizeGuideHtml'),
        ]);
        const converted = await mammoth.convertToHtml({ arrayBuffer });
        return sanitizeGuideHtml(stripEmptyLinks(converted.value));
      })
      .then(result => {
        if (!cancelled) { setDocContent(result); setLoading(false); }
      })
      .catch(err => {
        if (!cancelled) {
          console.error('[GuidelinesView] Failed to load document:', err);
          setError('Unable to load the document. Please use the Download button.');
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [selected]);

  return (
    <div style={{ padding: '40px 60px', maxWidth: '100%' }}>
      <PageTitle title="Create your Internship Report" subtitle="Use guidelines to create your report properly" />

      {/* ── Main container — two-panel layout ── */}
      <div style={{
        border: '3px solid var(--ds-brand)',
        borderRadius: 14,
        overflow: 'hidden',
        display: 'flex',
        minHeight: 640,
        background: 'var(--ds-surface)',
      }}>

        {/* ── Left: file list ── */}
        <div style={{
          width: 270, flexShrink: 0,
          borderRight: `1px solid var(--ds-border)`,
          background: 'var(--ds-sidebar-bg)',
          display: 'flex', flexDirection: 'column',
        }}>
          <div style={{
            padding: '16px 20px',
            borderBottom: `1px solid var(--ds-border)`,
            background: 'var(--ds-surface-warm)',
          }}>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ds-brand-text)' }}>
              Documents
            </p>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '10px 0' }}>
            {INTERNSHIP_FILES.map(f => {
              const isActive = f.path === selected.path;
              return (
                <button
                  key={f.path}
                  onClick={() => setSelected(f)}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: 12,
                    width: '100%', textAlign: 'left',
                    padding: '12px 16px', background: isActive ? 'var(--ds-surface-warm)' : 'none',
                    borderLeft: isActive ? `3px solid var(--ds-brand)` : '3px solid transparent',
                    transition: 'background 100ms',
                  }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'var(--ds-surface-muted)'; }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none'; }}
                >
                  <div style={{
                    width: 32, height: 32, borderRadius: 6, flexShrink: 0,
                    background: 'var(--ds-info-soft)',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    <span style={{ fontSize: 9, fontWeight: 800, color: 'var(--ds-x-fg-2563eb)' }}>DOCX</span>
                  </div>
                  <p style={{
                    fontSize: 13, lineHeight: 1.4, margin: 0,
                    color: isActive ? 'var(--ds-brand-text)' : C.text,
                    fontWeight: isActive ? 600 : 400,
                  }}>
                    {f.label}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Right: viewer ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>

          {/* Viewer header */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '16px 28px', borderBottom: `1px solid var(--ds-border)`,
            background: 'var(--ds-surface-warm)', gap: 16, flexShrink: 0,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <div style={{
                width: 40, height: 40, borderRadius: 8, flexShrink: 0,
                background: 'var(--ds-info-soft)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <span style={{ fontSize: 10, fontWeight: 800, color: 'var(--ds-x-fg-2563eb)' }}>DOCX</span>
              </div>
              <div style={{ minWidth: 0 }}>
                <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)', margin: 0, lineHeight: 1.3 }}>{selected.label}</p>
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', marginTop: 2 }}>Microsoft Word Document</p>
              </div>
            </div>

            {/* Download button */}
            <a
              href={selected.path}
              download={selected.name}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 8,
                padding: '9px 18px', fontSize: 14, fontWeight: 600,
                color: 'var(--ds-on-brand)', background: 'var(--ds-brand)',
                border: '2px solid var(--ds-brand)', borderRadius: 8,
                textDecoration: 'none', flexShrink: 0,
              }}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--ds-brand-strong)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'var(--ds-brand)'; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              Download
            </a>
          </div>

          {/* Document content */}
          <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
            {loading ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ animation: 'spin 1s linear infinite' }}>
                  <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
                </svg>
                <p style={{ fontSize: 15, color: 'var(--ds-text-body)' }}>Loading document…</p>
              </div>
            ) : error ? (
              <div style={{
                height: '100%', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 12,
                background: 'var(--ds-error-soft)', padding: 32,
              }}>
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--ds-error)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="8" x2="12" y2="12"/>
                  <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                <p style={{ fontSize: 15, color: 'var(--ds-error)', textAlign: 'center' }}>{error}</p>
              </div>
            ) : (
              <div
                style={{
                  height: '100%', overflowY: 'auto',
                  padding: '32px 40px',
                  background: 'var(--ds-surface)',
                  fontSize: 15, lineHeight: 1.8, color: 'var(--ds-text-strong)',
                }}
                dangerouslySetInnerHTML={{ __html: docContent }}
              />
            )}
          </div>
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ─── 5b. Project Guide ────────────────────────────────────────────────────────
type DocType = 'pdf' | 'docx';

interface ProjectFile {
  name: string;
  label: string;
  type: DocType;
  path: string;
  size: string;
}

const PROJECT_FILES: ProjectFile[] = [
  {
    name:  'Mid Sem Project Evaluation Guidelines and PPT Template.pdf',
    label: 'Mid Sem Evaluation Guidelines & PPT Template',
    type:  'pdf',
    path:  '/assets/Project/Mid Sem Project Evaluation Guidelines and PPT Template.pdf',
    size:  'PDF',
  },
  {
    name:  'Mini Project 1 2026 Log_Report for Mid Sem Evaluation.pdf',
    label: 'Mini Project 1 – 2026 Log / Report (Mid Sem)',
    type:  'pdf',
    path:  '/assets/Project/Mini Project 1 2026 Log_Report for Mid Sem Evaluation.pdf',
    size:  'PDF',
  },
  {
    name:  'Project_Synopsis_Format.docx',
    label: 'Project Synopsis Format',
    type:  'docx',
    path:  '/assets/Project/Project_Synopsis_Format.docx',
    size:  'DOCX',
  },
  {
    name:  'Rubrics R2 for Mid Semester Project Evaluation Student Version.pdf',
    label: 'Rubrics R2 – Mid Semester Evaluation (Student Version)',
    type:  'pdf',
    path:  '/assets/Project/Rubrics R2 for Mid Semester Project Evaluation Student Version.pdf',
    size:  'PDF',
  },
];

function ProjectGuideView() {
  const [selected, setSelected]   = useState<ProjectFile>(PROJECT_FILES[0]);
  const [docHtml, setDocHtml]     = useState<string>('');
  const [loading, setLoading]     = useState(false);
  const [error, setError]         = useState<string | null>(null);

  // When selected file changes, load it
  useEffect(() => {
    let cancelled = false;
    setDocHtml('');
    setError(null);

    if (selected.type === 'docx') {
      setLoading(true);
      fetch(selected.path)
        .then(r => { if (!r.ok) throw new Error('Failed to load'); return r.arrayBuffer(); })
        .then(async buf => {
          const [{ default: mammoth }, { sanitizeGuideHtml }] = await Promise.all([
            import('mammoth'),
            import('../utils/sanitizeGuideHtml'),
          ]);
          const converted = await mammoth.convertToHtml({ arrayBuffer: buf });
          return sanitizeGuideHtml(stripEmptyLinks(converted.value));
        })
        .then(result => { if (!cancelled) { setDocHtml(result); setLoading(false); } })
        .catch(err => {
          if (!cancelled) {
            console.error('[ProjectGuide] docx load error:', err);
            setError('Unable to load this document. Please use the Download button.');
            setLoading(false);
          }
        });
    } else {
      // PDFs render via <iframe>, no fetch needed
      setLoading(false);
    }

    return () => { cancelled = true; };
  }, [selected]);

  // File type badge colours
  const typeBadge = selected.type === 'pdf'
    ? { bg: 'var(--ds-error-soft)', color: 'var(--ds-error)', text: 'PDF' }
    : { bg: 'var(--ds-info-soft)', color: 'var(--ds-x-fg-2563eb)', text: 'DOCX' };

  return (
    <div style={{ padding: '40px 60px', maxWidth: '100%' }}>
      <PageTitle
        title="Create your Project Submission."
        subtitle="Use guidelines to create your work properly"
      />

      {/* ── Main container ── */}
      <div style={{
        border: '3px solid var(--ds-brand)',
        borderRadius: 14,
        overflow: 'hidden',
        display: 'flex',
        minHeight: 640,
        background: 'var(--ds-surface)',
      }}>

        {/* ── Left: file list ── */}
        <div style={{
          width: 270, flexShrink: 0,
          borderRight: `1px solid var(--ds-border)`,
          background: 'var(--ds-sidebar-bg)',
          display: 'flex', flexDirection: 'column',
        }}>
          <div style={{
            padding: '16px 20px',
            borderBottom: `1px solid var(--ds-border)`,
            background: 'var(--ds-surface-warm)',
          }}>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.1em', textTransform: 'uppercase', color: 'var(--ds-brand-text)' }}>
              Documents
            </p>
          </div>

          <div style={{ flex: 1, overflowY: 'auto', padding: '10px 0' }}>
            {PROJECT_FILES.map(f => {
              const isActive = f.path === selected.path;
              const badge = f.type === 'pdf'
                ? { bg: 'var(--ds-error-soft)', color: 'var(--ds-error)' }
                : { bg: 'var(--ds-info-soft)', color: 'var(--ds-x-fg-2563eb)' };
              return (
                <button
                  key={f.path}
                  onClick={() => setSelected(f)}
                  style={{
                    display: 'flex', alignItems: 'flex-start', gap: 12,
                    width: '100%', textAlign: 'left',
                    padding: '12px 16px', background: isActive ? 'var(--ds-surface-warm)' : 'none',
                    borderLeft: isActive ? `3px solid var(--ds-brand)` : '3px solid transparent',
                    transition: 'background 100ms',
                  }}
                  onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'var(--ds-surface-muted)'; }}
                  onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none'; }}
                >
                  {/* Type icon */}
                  <div style={{
                    width: 32, height: 32, borderRadius: 6, flexShrink: 0,
                    background: badge.bg,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                  }}>
                    <span style={{ fontSize: 9, fontWeight: 800, color: badge.color }}>{f.type.toUpperCase()}</span>
                  </div>
                  <p style={{
                    fontSize: 13, lineHeight: 1.4,
                    color: isActive ? 'var(--ds-brand-text)' : C.text,
                    fontWeight: isActive ? 600 : 400,
                    margin: 0,
                  }}>
                    {f.label}
                  </p>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── Right: viewer ── */}
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0 }}>

          {/* Viewer header */}
          <div style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '16px 28px', borderBottom: `1px solid var(--ds-border)`,
            background: 'var(--ds-surface-warm)', gap: 16, flexShrink: 0,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <div style={{
                width: 40, height: 40, borderRadius: 8, flexShrink: 0,
                background: typeBadge.bg,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <span style={{ fontSize: 10, fontWeight: 800, color: typeBadge.color }}>{typeBadge.text}</span>
              </div>
              <div style={{ minWidth: 0 }}>
                <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)', margin: 0, lineHeight: 1.3 }}>{selected.label}</p>
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', marginTop: 2 }}>
                  {selected.type === 'pdf' ? 'PDF Document' : 'Microsoft Word Document'}
                </p>
              </div>
            </div>

            {/* Download button */}
            <a
              href={selected.path}
              download={selected.name}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 8,
                padding: '9px 18px', fontSize: 14, fontWeight: 600,
                color: 'var(--ds-on-brand)', background: 'var(--ds-brand)',
                border: '2px solid var(--ds-brand)', borderRadius: 8,
                textDecoration: 'none', flexShrink: 0,
              }}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--ds-brand-strong)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'var(--ds-brand)'; }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
                <polyline points="7 10 12 15 17 10"/>
                <line x1="12" y1="15" x2="12" y2="3"/>
              </svg>
              Download
            </a>
          </div>

          {/* Document content area */}
          <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
            {loading ? (
              <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 14 }}>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ animation: 'spin 1s linear infinite' }}>
                  <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
                </svg>
                <p style={{ fontSize: 15, color: 'var(--ds-text-body)' }}>Loading document…</p>
              </div>
            ) : error ? (
              <div style={{
                height: '100%', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', gap: 12,
                background: 'var(--ds-error-soft)', padding: 32,
              }}>
                <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--ds-error)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="10"/>
                  <line x1="12" y1="8" x2="12" y2="12"/>
                  <line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                <p style={{ fontSize: 15, color: 'var(--ds-error)', textAlign: 'center' }}>{error}</p>
              </div>
            ) : selected.type === 'pdf' ? (
              /* PDF — native browser iframe renderer */
              <iframe
                key={selected.path}
                src={selected.path}
                title={selected.label}
                style={{ width: '100%', height: '100%', border: 'none', display: 'block' }}
              />
            ) : (
              /* DOCX — mammoth HTML output */
              <div
                style={{
                  height: '100%', overflowY: 'auto',
                  padding: '32px 40px',
                  background: 'var(--ds-surface)',
                  fontSize: 15, lineHeight: 1.8, color: 'var(--ds-text-strong)',
                }}
                dangerouslySetInnerHTML={{ __html: docHtml }}
              />
            )}
          </div>
        </div>
      </div>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
    </div>
  );
}

// ─── 6. My Projects ───────────────────────────────────────────────────────────
function MyProjectsView() {
  return (
    <div style={{ padding: '40px clamp(18px, 5vw, 60px)', maxWidth: '100%' }}>
      <PageTitle title="My Projects" subtitle="View your registered project team and published mentor allocation." />
      <StudentProjectStatusView />
    </div>
  );
}

// ─── Main Dashboard view ──────────────────────────────────────────────────────
function DashboardView() {
  const { user } = useAuth();
  interface StudentNotice {
    id: number;
    notification_type: string;
    title: string;
    message: string;
    created_at: string;
  }
  interface StudentWindow {
    id: number;
    type: 'Project' | 'Internship';
    form_type: 'FORM1' | 'FORM2';
    start_date: string;
    end_date: string;
  }
  interface StudentTeam {
    project_title?: string | null;
  }
  const [internshipCount, setInternshipCount] = useState<number | null>(null);
  const [projectTitle, setProjectTitle] = useState<string | null>(null);
  const [openWindowCount, setOpenWindowCount] = useState<number | null>(null);
  const [notices, setNotices] = useState<StudentNotice[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const fetchData = fetchJsonOrThrow;

    Promise.allSettled([
      fetchData<{ data: { start_date: string; end_date: string }[] }>('/api/student/internship-submissions'),
      fetchData<{ data: StudentTeam[] }>('/api/student/project-mentor/teams'),
      fetchData<{ data: StudentWindow[] }>('/api/submission-window/active?type=Project'),
      fetchData<{ data: StudentWindow[] }>('/api/submission-window/active?type=Internship'),
      fetchData<{ data: StudentNotice[] }>('/api/student/notifications'),
    ]).then(([internships, teams, projectWindows, internshipWindows, notifications]) => {
      if (!active) return;
      const failures: string[] = [];
      const reasonText = (reason: unknown) =>
        reason instanceof Error ? reason.message : 'Unable to load dashboard data.';

      if (internships.status === 'fulfilled') {
        const now = Date.now();
        setInternshipCount((internships.value.data ?? []).filter(item =>
          (!item.start_date || new Date(item.start_date).getTime() <= now) &&
          (!item.end_date || new Date(item.end_date).getTime() >= now),
        ).length);
      } else failures.push(`Internships: ${reasonText(internships.reason)}`);

      if (teams.status === 'fulfilled') {
        setProjectTitle(teams.value.data?.find(team => team.project_title)?.project_title ?? null);
      } else failures.push(`Project: ${reasonText(teams.reason)}`);

      // Open-form count is shown only when both window lookups succeed; otherwise it stays "—".
      if (projectWindows.status === 'fulfilled' && internshipWindows.status === 'fulfilled') {
        setOpenWindowCount((projectWindows.value.data?.length ?? 0) + (internshipWindows.value.data?.length ?? 0));
      } else {
        if (projectWindows.status === 'rejected') failures.push(`Project forms: ${reasonText(projectWindows.reason)}`);
        if (internshipWindows.status === 'rejected') failures.push(`Internship forms: ${reasonText(internshipWindows.reason)}`);
      }

      if (notifications.status === 'fulfilled') {
        setNotices(notifications.value.data ?? []);
      } else failures.push(`Updates: ${reasonText(notifications.reason)}`);

      if (failures.length > 0) setLoadError(failures.join(' '));
    });

    return () => { active = false; };
  }, []);

  return (
    <div style={{ padding: '60px 80px', maxWidth: '100%' }}>

      {/* Welcome banner */}
      <div style={{ marginBottom: 48 }}>
        <p style={{ fontSize: 14, fontWeight: 600, letterSpacing: '0.15em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>
          Student Portal · SMVDU Setu
        </p>
        <h1 style={{ fontSize: 36, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 10, lineHeight: 1.25 }}>
          Welcome back, {user?.name?.split(' ')[0] ?? 'Student'}!
        </h1>
        <p style={{ fontSize: 18, color: 'var(--ds-text-body)', lineHeight: 1.6, maxWidth: 560 }}>
          Explore internships and projects, manage your work, and build your academic experience.
        </p>
      </div>

      {/* Summary cards */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 20, marginBottom: 48 }}>
        {[
          { label: 'Active Internships', value: internshipCount },
          { label: 'Current Project', value: projectTitle },
          { label: 'Open Submission Forms', value: openWindowCount },
        ].map(({ label, value }) => (
          <div key={label} style={{
            background: 'var(--ds-surface-warm)',
            border: '3px solid var(--ds-brand)',
            borderRadius: 12, padding: '28px 32px',
          }}>
            <p style={{ fontSize: label === 'Current Project' ? 18 : 36, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.2, marginBottom: 8, wordBreak: 'break-word' }}>
              {value ?? '—'}
            </p>
            <p style={{ fontSize: 15, color: 'var(--ds-text-body)', fontWeight: 500 }}>{label}</p>
          </div>
        ))}
      </div>

      {/* Announcements */}
      <div style={{ marginBottom: 48 }}>
        <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 20 }}>Updates</p>
        {loadError && <p role="alert" style={{ color: 'var(--ds-error-text)', marginBottom: 12 }}>{loadError}</p>}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {notices.length === 0 && !loadError && (
            <div style={{ padding: '20px 24px', background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, color: 'var(--ds-text-body)' }}>
              No updates to show.
            </div>
          )}
          {notices.map(notice => (
            <div key={notice.id} style={{
              background: 'var(--ds-surface)',
              border: `1px solid var(--ds-border)`,
              borderRadius: 12, padding: '20px 24px',
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 8 }}>
                <span style={{
                  display: 'inline-block',
                  padding: '4px 12px',
                  background: 'var(--ds-info-soft)',
                  color: 'var(--ds-info-text)',
                  border: '1px solid var(--ds-info-border)',
                  borderRadius: 6,
                  fontSize: 12,
                  fontWeight: 700,
                  letterSpacing: '0.05em',
                  textTransform: 'uppercase',
                }}>
                  {notice.notification_type}
                </span>
                <span style={{ fontSize: 13, color: 'var(--ds-text-subtle)' }}>
                  {new Date(notice.created_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
              </div>
              <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--ds-text-strong)', marginBottom: 5 }}>{notice.title}</p>
              <p style={{ fontSize: 15, color: 'var(--ds-text-strong)', lineHeight: 1.6 }}>{notice.message}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function StudentDashboard() {
  const [view, setView] = useState<View>(() => new URLSearchParams(window.location.search).get('view') === 'find-projects' ? 'find-projects' : 'dashboard');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--ds-bg)', overflow: 'hidden' }}>
      <Header />

      {/* Gold accent bar */}
      <div style={{ height: 3, background: `linear-gradient(90deg, var(--ds-brand) 0%, var(--ds-gold) 60%, transparent 100%)`, flexShrink: 0 }} />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar active={view} onChange={setView} />

        <main tabIndex={0} style={{ flex: 1, overflowY: 'auto' }}>
          {view === 'dashboard'          && <DashboardView />}
          {view === 'find-opportunities' && <FindOpportunitiesView />}
          {view === 'my-opportunities'   && <MyOpportunitiesView />}
          {view === 'submissions'        && <SubmissionsView />}
          {view === 'guidelines'         && <GuidelinesView />}
          {view === 'find-projects'      && <FindProjectsView />}
          {view === 'project-guide'      && <ProjectGuideView />}
          {view === 'my-projects'        && <MyProjectsView />}
        </main>
      </div>
    </div>
  );
}
