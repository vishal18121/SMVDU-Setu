import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { ThemeToggle } from '@/components/ThemeToggle';
import { AnnouncementComposer } from '@/components/AnnouncementComposer';
import { FacultyProfileView } from '@/components/FacultyProfileView';
import { PanelNotificationActions } from '@/components/PanelNotificationActions';
import { shouldShowPanelNotificationActions } from '@/components/panelNotificationPolicy';
import mountainSvg from '../assets/sidebar-mountain-light.svg';

// ─── Palette (matches ProfessorDashboard exactly) ─────────────────────────────
const C = {
  navy:         'var(--ds-navy-bg)',
  maroon:       'var(--ds-brand)',
  maroonLight:  'var(--ds-brand-strong)',
  gold:         'var(--ds-gold)',
  offWhite:     'var(--ds-bg)',
  surface:      'var(--ds-surface)',
  rule:         'var(--ds-border)',
  ruleDark:     'var(--ds-border-strong)',
  text:         'var(--ds-text-strong)',
  textMuted:    'var(--ds-text-body)',
  textSubtle:   'var(--ds-text-subtle)',
  sidebarBg:    'var(--ds-navy-bg)',
  sidebarText:  'rgba(255,255,255,0.75)',
  sidebarActive:'var(--ds-surface)',
} as const;

// ─── Types ────────────────────────────────────────────────────────────────────
type HodView = 'home' | 'coordinators' | 'notifications' | 'audit' | 'profile';

interface Professor {
  professor_id: string;
  name_of_professor: string;
  school: string;
  designation?: string;
}

interface Coordinator {
  professor_id: string;
  role_code: string;
  effective_from: string;
  session_year?: string;
  name_of_professor: string;
  designation?: string;
}

interface Notification {
  id: number;
  notification_type: string;
  title: string;
  message: string;
  related_role: string | null;
  sender_name: string | null;
  is_read: boolean;
  created_at: string;
  attachment_id: number | string | null;
  attachment_file_name: string | null;
  panel_kind: 'PROJECT' | 'INTERNSHIP' | null;
  panel_year: string | null;
}

interface AuditLog {
  action: string;
  details: Record<string, unknown> | null;
  created_at: string;
  actor_professor_id: string;
  actor_name: string | null;
  target_professor_id: string | null;
  target_name: string | null;
}

// ─── Shared styles ────────────────────────────────────────────────────────────
const thStyle: React.CSSProperties = {
  padding: '10px 16px', textAlign: 'left',
  fontSize: 11, fontWeight: 700, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--ds-text-subtle)',
  borderBottom: '1px solid var(--ds-border)', whiteSpace: 'nowrap',
  background: 'var(--ds-surface-muted)',
};
const tdStyle: React.CSSProperties = {
  padding: '13px 16px', color: 'var(--ds-text-strong)', verticalAlign: 'middle', fontSize: 14,
};
const labelSt: React.CSSProperties = {
  display: 'block', fontSize: 11, fontWeight: 700,
  color: 'var(--ds-text-body)', marginBottom: 6,
  textTransform: 'uppercase', letterSpacing: '0.08em',
};
const inpSt: React.CSSProperties = {
  width: '100%', padding: '10px 12px', fontSize: 14,
  border: '1px solid var(--ds-border)', borderRadius: 7,
  background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none',
  boxSizing: 'border-box',
};

// ─── Sidebar ──────────────────────────────────────────────────────────────────
const NAV: { id: HodView; label: string; icon: React.ReactNode }[] = [
  {
    id: 'home', label: 'Home',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>,
  },
  {
    id: 'coordinators', label: 'Coordinators',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg>,
  },
  {
    id: 'notifications', label: 'Notifications',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg>,
  },
  {
    id: 'audit', label: 'Audit Logs',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>,
  },
  {
    id: 'profile', label: 'My Profile',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>,
  },
];

function Sidebar({ active, onChange, unreadCount }: {
  active: HodView;
  onChange: (v: HodView) => void;
  unreadCount: number;
}) {
  return (
    <aside style={{
      width: 200, flexShrink: 0, background: 'var(--ds-navy-bg)',
      display: 'flex', flexDirection: 'column', height: '100%',
    }}>
      <div style={{ padding: '20px 20px 16px', borderBottom: 'rgba(255,255,255,0.1) solid 1px' }}>
        <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-gold)', marginBottom: 3 }}>
          HOD Portal
        </p>
        <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.72)' }}>SMVDU Setu</p>
      </div>

      <nav style={{ flex: 1, padding: '12px 0', overflowY: 'auto' }}>
        {NAV.map(({ id, label, icon }) => {
          const isActive = active === id;
          return (
            <button key={id} onClick={() => onChange(id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                width: '100%', padding: '10px 20px', textAlign: 'left',
                background: isActive ? 'rgba(255,255,255,0.10)' : 'none',
                border: 'none',
                borderLeft: isActive ? `3px solid var(--ds-gold)` : '3px solid transparent',
                color: isActive ? 'var(--ds-on-brand)' : C.sidebarText,
                fontSize: 13, fontWeight: isActive ? 600 : 400,
                cursor: 'pointer', transition: 'background 120ms, color 120ms',
                position: 'relative',
              }}
              onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none'; }}
            >
              <span style={{ color: isActive ? 'var(--ds-gold)' : C.sidebarText, flexShrink: 0 }}>{icon}</span>
              {label}
              {id === 'notifications' && unreadCount > 0 && (
                <span style={{
                  marginLeft: 'auto', minWidth: 18, height: 18,
                  borderRadius: 9, background: 'var(--ds-brand)',
                  color: 'var(--ds-on-brand)', fontSize: 10, fontWeight: 700,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  padding: '0 4px',
                }}>
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      <div style={{ flexShrink: 0, overflow: 'hidden', padding: '16px 0' }}>
        <img src={mountainSvg} alt="" width={800} height={1200} decoding="async" style={{ width: '60%', height: 'auto', display: 'block', margin: '0 auto', opacity: 0.6 }} />
      </div>
    </aside>
  );
}

// ─── Header ───────────────────────────────────────────────────────────────────
function Header({ onSignOut, unreadCount, onBellClick }: {
  onSignOut: () => void;
  unreadCount: number;
  onBellClick: () => void;
}) {
  const { user } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);

  const displayName    = user?.name ?? 'HOD';
  const displayInitial = displayName.split(' ').map((w: string) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <header style={{
      background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)`,
      height: 60, display: 'flex', alignItems: 'center',
      padding: '0 28px', justifyContent: 'space-between', flexShrink: 0,
    }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ color: 'var(--ds-on-brand)', fontSize: 15, fontWeight: 700 }}>S</span>
        </div>
        <div>
          <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>SMVDU Setu</p>
          <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>HOD Portal</p>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ThemeToggle />
        {/* 🔔 Notification bell */}
        <button
          onClick={onBellClick}
          title="Notifications"
          style={{
            position: 'relative', width: 36, height: 36, borderRadius: '50%',
            background: 'none', border: `1px solid var(--ds-border)`,
            display: 'flex', alignItems: 'center', justifyContent: 'center',
            cursor: 'pointer', color: 'var(--ds-text-body)',
          }}
          onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
          onMouseLeave={e => e.currentTarget.style.background = 'none'}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/>
            <path d="M13.73 21a2 2 0 01-3.46 0"/>
          </svg>
          {unreadCount > 0 && (
            <span style={{
              position: 'absolute', top: 4, right: 4,
              minWidth: 16, height: 16, borderRadius: 8,
              background: 'var(--ds-brand)', border: '1.5px solid var(--ds-surface)',
              color: 'var(--ds-on-brand)', fontSize: 9, fontWeight: 700,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              padding: '0 3px',
            }}>
              {unreadCount > 9 ? '9+' : unreadCount}
            </span>
          )}
        </button>

        {/* Profile menu */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => setMenuOpen(v => !v)}
            style={{
              display: 'flex', alignItems: 'center', gap: 8,
              background: 'none', border: `1px solid var(--ds-border)`,
              borderRadius: 99, padding: '4px 12px 4px 5px', cursor: 'pointer',
            }}
            onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
          >
            <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--ds-navy-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ds-gold)' }}>{displayInitial}</span>
            </div>
            <div style={{ textAlign: 'left' }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-strong)', lineHeight: 1.1 }}>{displayName}</p>
              <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)' }}>HOD · {user?.school?.split(' ').pop()}</p>
            </div>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>

          {menuOpen && (
            <div style={{
              position: 'absolute', top: 'calc(100% + 6px)', right: 0,
              background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
              borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.10)',
              minWidth: 160, overflow: 'hidden', zIndex: 200,
            }}>
              <button onClick={onSignOut}
                style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px', fontSize: 13, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-error-soft)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}>
                Sign Out
              </button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

// ─── HOD Home view ────────────────────────────────────────────────────────────
function HomeView() {
  const { user } = useAuth();

  const [recentLogs, setRecentLogs] = useState<AuditLog[]>([]);

  useEffect(() => {
    fetch('/api/hod/audit-logs', { credentials: 'include' })
      .then(r => r.ok ? r.json() : { data: [] })
      .then(d => setRecentLogs((d.data ?? []).slice(0, 3)))
      .catch(() => {});
  }, []);

  const ACTION_LABELS: Record<string, string> = {
    ASSIGNED_INTERNSHIP_COORDINATOR: 'Internship Coordinator',
    ASSIGNED_PROJECT_COORDINATOR:    'Project Coordinator',
    PUBLISHED_INTERNSHIP_SCHEDULE:   'Published Internship Schedule',
  };

  function fmtDate(d: string) {
    try { return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch { return d; }
  }

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      {/* Welcome banner */}
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>
        HOD Portal · SMVDU Setu
      </p>
      <h1 style={{ fontSize: 32, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6, lineHeight: 1.2 }}>
        Welcome, {user?.name ?? 'HOD'}!
      </h1>
      <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.6, marginBottom: 36 }}>
        Manage coordinators, schedules, and department governance from one place.
      </p>

      {/* Identity card */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden', marginBottom: 28, borderTop: `3px solid var(--ds-brand)` }}>
        <div style={{
          background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, var(--ds-brand) 100%)`,
          padding: '32px 40px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 18 }}>
            <div style={{
              width: 52, height: 52, borderRadius: '50%',
              background: 'rgba(255,255,255,0.12)', border: `2px solid var(--ds-gold)`,
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--ds-gold)' }}>S</span>
            </div>
            <div>
              <p style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-on-brand)', lineHeight: 1.2 }}>Shri Mata Vaishno Devi University</p>
              <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.55)' }}>Katra, Jammu & Kashmir</p>
            </div>
          </div>
          <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{user?.school}</p>
        </div>
        <div style={{ padding: '20px 40px', display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 0, background: 'var(--ds-bg)' }}>
          {[
            { label: 'Faculty ID',   value: user?.professorId ?? '—' },
            { label: 'Role',         value: 'Head of Department' },
            { label: 'Status',       value: 'Active', green: true },
          ].map((item, i, arr) => (
            <div key={item.label} style={{ paddingLeft: i === 0 ? 0 : 28, paddingRight: i === arr.length-1 ? 0 : 28, borderLeft: i > 0 ? `1px solid var(--ds-border)` : 'none' }}>
              <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{item.label}</p>
              <p style={{ fontSize: 15, color: item.green ? 'var(--ds-success-text)' : C.text, fontWeight: 600 }}>{item.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Recent Actions — full width */}
      <div>
        <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 14 }}>Recent Actions</p>
        {recentLogs.length === 0 ? (
          <div style={{ padding: '18px 20px', background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 8 }}>
            <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)' }}>No actions recorded yet.</p>
          </div>
        ) : (
          <div>
            {recentLogs.map((log, i) => (
              <div key={i} style={{
                background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
                borderRadius: 10, borderLeft: `3px solid var(--ds-brand)`,
                padding: '14px 18px', marginBottom: 10,
              }}>
                <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>
                  {ACTION_LABELS[log.action] ?? log.action.replace(/_/g, ' ')}
                </p>
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', marginBottom: 4 }}>
                  {log.target_name ?? log.target_professor_id ?? '—'}
                  {log.target_professor_id && (
                    <span style={{ fontSize: 11, color: 'var(--ds-text-subtle)', marginLeft: 6 }}>({log.target_professor_id})</span>
                  )}
                </p>
                <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>{fmtDate(log.created_at)}</p>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Coordinators view ────────────────────────────────────────────────────────
function CoordinatorsView() {
  const { user } = useAuth();
  const canAssignInternship = user?.permissions?.includes('ASSIGN_INTERNSHIP_COORDINATOR');
  const canAssignProject    = user?.permissions?.includes('ASSIGN_PROJECT_COORDINATOR');

  const [profsForInternship, setProfsForInternship] = useState<Professor[]>([]);
  const [profsForProject,    setProfsForProject]    = useState<Professor[]>([]);
  const [coordinators, setCoordinators] = useState<Coordinator[]>([]);
  const [loading,  setLoading]  = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving,   setSaving]   = useState<'internship' | 'project' | null>(null);
  const [saveError,  setSaveError]  = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess] = useState<'internship' | 'project' | null>(null);
  const [studentNotificationCount, setStudentNotificationCount] = useState<number | null>(null);
  const [removing,     setRemoving]     = useState<'internship' | 'project' | null>(null);
  const [removeError,  setRemoveError]  = useState<string | null>(null);
  const [removeSuccess,setRemoveSuccess] = useState<'internship' | 'project' | null>(null);
  const [removedStudentNotificationCount, setRemovedStudentNotificationCount] = useState<number | null>(null);
  const [selectedInternship, setSelectedInternship] = useState('');
  const [selectedProject,    setSelectedProject]    = useState('');
  const [sessionYear, setSessionYear] = useState(String(new Date().getFullYear()));
  const currentYear = new Date().getFullYear();
  const sessionYears = Array.from(
    { length: Math.max(1, currentYear - 2023 + 1) },
    (_, index) => String(2023 + index),
  );
  const [selectedYearFilter, setSelectedYearFilter] = useState<string>('all');

  const fetchAll = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [piRes, ppRes, cRes] = await Promise.all([
        fetch(`/api/hod/professors?${new URLSearchParams({ exclude: 'INTERNSHIP_COORDINATOR', sessionYear })}`, { credentials: 'include' }),
        fetch(`/api/hod/professors?${new URLSearchParams({ exclude: 'PROJECT_COORDINATOR', sessionYear })}`,    { credentials: 'include' }),
        fetch('/api/hod/coordinators', { credentials: 'include' }),
      ]);
      const [piData, ppData, cData] = await Promise.all([piRes, ppRes, cRes].map(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? `Unable to load coordinator data (${response.status}).`);
        return data;
      }));
      setProfsForInternship(piData.data ?? []);
      setProfsForProject(ppData.data ?? []);
      setCoordinators(cData.data ?? []);
    } catch (reason) {
      setLoadError(reason instanceof Error ? reason.message : 'Unable to load coordinator data.');
    } finally {
      setLoading(false);
    }
  }, [sessionYear]);

  useEffect(() => { fetchAll(); }, [fetchAll]);

  // Filter coordinators by selected year or show all
  const filteredCoordinators = selectedYearFilter === 'all' 
    ? coordinators 
    : coordinators.filter(c => c.session_year === selectedYearFilter);

  // Get unique years from coordinators
  const availableYears = [...new Set(coordinators.map(c => c.session_year).filter(Boolean))].sort().reverse();

  async function assign(type: 'internship' | 'project') {
    const id = type === 'internship' ? selectedInternship : selectedProject;
    if (!id) return;
    setSaveError(null); setSaveSuccess(null); setStudentNotificationCount(null);
    const roleCode = type === 'internship' ? 'INTERNSHIP_COORDINATOR' : 'PROJECT_COORDINATOR';
    if (coordinators.some(c => c.role_code === roleCode && String(c.session_year) === sessionYear)) {
      setSaveError('To assign a new coordinator, remove the previously assigned coordinator.');
      return;
    }
    if (coordinators.some(c => c.professor_id === id)) {
      setSaveError('A faculty member can be assigned as a coordinator for only one role and one session year.');
      return;
    }
    setSaving(type);
    try {
      const res  = await fetch(`/api/hod/coordinators/${type}`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ professorId: id, sessionYear }),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setStudentNotificationCount(
        typeof data.studentNotificationCount === 'number' ? data.studentNotificationCount : null,
      );
      setSaveSuccess(type);
      if (type === 'internship') setSelectedInternship('');
      else setSelectedProject('');
      await fetchAll();
      setTimeout(() => setSaveSuccess(null), 3000);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Failed to assign.');
    } finally {
      setSaving(null);
    }
  }

  async function remove(type: 'internship' | 'project', sessionYear: string) {
    setRemoving(type); setRemoveError(null); setRemoveSuccess(null); setRemovedStudentNotificationCount(null);
    try {
      const res  = await fetch(`/api/hod/coordinators/${type}`, { 
        method: 'DELETE', 
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionYear })
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setRemovedStudentNotificationCount(
        typeof data.studentNotificationCount === 'number' ? data.studentNotificationCount : null,
      );
      setRemoveSuccess(type);
      await fetchAll();
      setTimeout(() => setRemoveSuccess(null), 3000);
    } catch (err: unknown) {
      setRemoveError(err instanceof Error ? err.message : 'Failed to remove.');
    } finally {
      setRemoving(null);
    }
  }

  function fmtDate(d: string) {
    try { return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch { return d; }
  }

  if (loading) return (
    <div style={{ padding: '60px', textAlign: 'center', color: 'var(--ds-text-body)', fontSize: 15 }}>Loading…</div>
  );

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%', paddingRight: '60px' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>HOD Portal · Coordinators</p>
      <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Coordinator Management</h1>
      <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 36 }}>
        Assign internship and project coordinators for <strong>{user?.school}</strong>.
      </p>

      {loadError && (
        <div role="alert" style={{ padding: '12px 16px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 8, color: 'var(--ds-error)', fontSize: 13, marginBottom: 20 }}>
          {loadError}
        </div>
      )}

      {saveError && (
        <div role="alert" style={{ padding: '12px 16px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 8, color: 'var(--ds-error)', fontSize: 13, marginBottom: 20 }}>
          {saveError}
        </div>
      )}
      {removeError && (
        <div style={{ padding: '12px 16px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 8, color: 'var(--ds-error)', fontSize: 13, marginBottom: 20 }}>
          {removeError}
        </div>
      )}

      {/* Year Filter */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
        <label htmlFor="hoddashboard-view-coordinators-for-year" style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)' }}>View Coordinators for Year:</label>
        <select id="hoddashboard-view-coordinators-for-year" name="view-coordinators-for-year"
          value={selectedYearFilter}
          onChange={e => setSelectedYearFilter(e.target.value)}
          style={{ padding: '8px 12px', fontSize: 14, border: `1px solid var(--ds-border)`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none' }}
        >
          <option value="all">All Years</option>
          {availableYears.map(y => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
      </div>

      {/* Session Year selector for new assignment */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 28 }}>
        <label htmlFor="hoddashboard-assign-for-session-year" style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)' }}>Assign for Session Year:</label>
        <select id="hoddashboard-assign-for-session-year" name="assign-for-session-year"
          value={sessionYear}
          onChange={e => {
            setSessionYear(e.target.value);
            setSelectedInternship('');
            setSelectedProject('');
          }}
          style={{ padding: '8px 12px', fontSize: 14, border: `1px solid var(--ds-border)`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none' }}
        >
          {sessionYears.map(y => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
        {/* ── Internship Coordinator ── */}
        <CoordinatorCard
          title="Internship Coordinator"
          roleCode="INTERNSHIP_COORDINATOR"
          coordinators={filteredCoordinators.filter(c => c.role_code === 'INTERNSHIP_COORDINATOR')}
          professors={profsForInternship}
          selected={selectedInternship}
          onSelect={setSelectedInternship}
          onAssign={() => assign('internship')}
          onRemove={year => remove('internship', year)}
          removing={removing === 'internship'}
          removeSuccess={removeSuccess === 'internship'}
          removeNotificationCount={removedStudentNotificationCount}
          saving={saving === 'internship'}
          success={saveSuccess === 'internship'}
          notificationCount={studentNotificationCount}
          canAssign={!!canAssignInternship}
          fmtDate={fmtDate}
          sessionYear={sessionYear}
        />

        {/* ── Project Coordinator ── */}
        <CoordinatorCard
          title="Project Coordinator"
          roleCode="PROJECT_COORDINATOR"
          coordinators={filteredCoordinators.filter(c => c.role_code === 'PROJECT_COORDINATOR')}
          professors={profsForProject}
          selected={selectedProject}
          onSelect={setSelectedProject}
          onAssign={() => assign('project')}
          onRemove={year => remove('project', year)}
          removing={removing === 'project'}
          removeSuccess={removeSuccess === 'project'}
          removeNotificationCount={removedStudentNotificationCount}
          saving={saving === 'project'}
          success={saveSuccess === 'project'}
          notificationCount={studentNotificationCount}
          canAssign={!!canAssignProject}
          fmtDate={fmtDate}
          sessionYear={sessionYear}
        />
      </div>
    </div>
  );
}

function CoordinatorCard({
  title, roleCode, coordinators, professors, selected, onSelect, onAssign,
  onRemove, removing, removeSuccess, removeNotificationCount,
  saving, success, notificationCount, canAssign, fmtDate, sessionYear,
}: {
  title: string;
  roleCode: string;
  coordinators: Coordinator[];
  professors: Professor[];
  selected: string;
  onSelect: (v: string) => void;
  onAssign: () => void;
  onRemove: (sessionYear: string) => void;
  removing: boolean;
  removeSuccess: boolean;
  removeNotificationCount: number | null;
  saving: boolean;
  success: boolean;
  notificationCount: number | null;
  canAssign: boolean;
  fmtDate: (d: string) => string;
  sessionYear: string;
}) {
  return (
    <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden' }}>
      {/* Card header */}
      <div style={{ padding: '16px 24px', background: 'var(--ds-bg)', borderBottom: `1px solid var(--ds-border)`, display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ width: 8, height: 8, borderRadius: '50%', background: roleCode === 'INTERNSHIP_COORDINATOR' ? 'var(--ds-x-bg-0ea5e9)' : 'var(--ds-x-bg-8b5cf6)', flexShrink: 0 }} />
        <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)' }}>{title}</p>
      </div>

      <div style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
        {/* Assigned coordinators */}
        <div>
          <p style={labelSt}>Allotted Coordinators</p>
          {removeSuccess && (
            <p style={{ fontSize: 12, color: 'var(--ds-success)', fontWeight: 600, marginBottom: 8 }}>
              Coordinator removed. {studentNotificationSummary(removeNotificationCount)}
            </p>
          )}
          {coordinators.length ? (
            <div style={{ overflowX: 'auto', border: `1px solid var(--ds-border)`, borderRadius: 8 }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 620 }}>
                <thead>
                  <tr>
                    {['S.No', 'Professor ID', 'Professor Name', 'Assigned at', 'Session year', ...(canAssign ? [''] : [])].map((heading, index) => (
                      <th key={`${heading}-${index}`} style={thStyle}>{heading}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {[...coordinators]
                    .sort((left, right) => new Date(right.effective_from).getTime() - new Date(left.effective_from).getTime())
                    .map((coordinator, index) => (
                      <tr key={`${coordinator.role_code}-${coordinator.professor_id}-${coordinator.session_year ?? ''}`} style={{ borderBottom: `1px solid var(--ds-border)` }}>
                        <td style={tdStyle}>{index + 1}</td>
                        <td style={tdStyle}>{coordinator.professor_id}</td>
                        <td style={{ ...tdStyle, fontWeight: 600 }}>{coordinator.name_of_professor}</td>
                        <td style={tdStyle}>{fmtDate(coordinator.effective_from)}</td>
                        <td style={tdStyle}>{coordinator.session_year ?? '—'}</td>
                        {canAssign && (
                          <td style={tdStyle}>
                            <button type="button"
                              onClick={() => coordinator.session_year && onRemove(coordinator.session_year)}
                              disabled={removing || !coordinator.session_year}
                              style={{ padding: '5px 10px', border: '1px solid var(--ds-error-border)', borderRadius: 6, color: 'var(--ds-error)', background: 'var(--ds-error-soft)', cursor: removing ? 'not-allowed' : 'pointer' }}>
                              {removing ? 'Removing…' : 'Remove'}
                            </button>
                          </td>
                        )}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div style={{ padding: '14px 16px', background: 'var(--ds-surface-subtle)', border: '1px solid var(--ds-border-strong)', borderRadius: 8 }}>
              <p style={{ fontSize: 14, color: 'var(--ds-text-subtle)' }}>No coordinators are assigned for this year.</p>
            </div>
          )}
        </div>

        {/* Assign new */}
        {canAssign && (
          <div>
            <p style={labelSt}>Assign New Coordinator</p>
            <p style={{ fontSize: 12, color: 'var(--ds-text-body)', marginBottom: 8 }}>Session Year: <strong>{sessionYear}</strong></p>
            <div style={{ display: 'flex', gap: 10 }}>
              <select name="selected" aria-label="Select professor" value={selected} onChange={e => onSelect(e.target.value)}
                style={{ ...inpSt, flex: 1 }}>
                <option value="">— Select a professor —</option>
                {professors.map(p => (
                  <option key={p.professor_id} value={p.professor_id}>
                    {p.name_of_professor} ({p.professor_id})
                    {p.designation ? ` · ${p.designation}` : ''}
                  </option>
                ))}
              </select>
              <button type="button" onClick={onAssign}
                disabled={saving || !selected}
                style={{
                  padding: '10px 24px', fontSize: 14, fontWeight: 700, flexShrink: 0,
                  background: saving || !selected ? 'var(--ds-border-strong)' : 'var(--ds-brand)',
                  color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7,
                  cursor: saving || !selected ? 'not-allowed' : 'pointer',
                  transition: 'background 150ms',
                }}
                onMouseEnter={e => { if (!saving && selected) e.currentTarget.style.background = 'var(--ds-brand-strong)'; }}
                onMouseLeave={e => { if (!saving && selected) e.currentTarget.style.background = 'var(--ds-brand)'; }}
              >
                {saving ? 'Assigning…' : 'Assign'}
              </button>
            </div>
            {success && (
              <p style={{ fontSize: 13, color: 'var(--ds-success)', marginTop: 8 }}>
                ✓ Coordinator assigned successfully. {studentNotificationSummary(notificationCount)}
              </p>
            )}
          </div>
        )}

        {!canAssign && (
          <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)', padding: '10px 14px', background: 'var(--ds-bg)', borderRadius: 6 }}>
            You do not have permission to assign this coordinator.
          </p>
        )}
      </div>
    </div>
  );
}

function studentNotificationSummary(count: number | null) {
  if (count === null) return 'Student notification delivery count is unavailable.';
  if (count === 0) return 'No students matched this session cohort; no student notifications were sent.';
  return `Student notifications sent to ${count} students.`;
}

// ─── Notifications view ───────────────────────────────────────────────────────
function NotificationsView({ onUnreadChange }: { onUnreadChange: (n: number) => void }) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter]   = useState<'all' | 'unread'>('all');

  const fetchNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res  = await fetch('/api/hod/notifications', { credentials: 'include' });
      const data = await res.json();
      const list: Notification[] = data.data ?? [];
      setNotifications(list);
      onUnreadChange(list.filter(n => !n.is_read).length);
    } catch {
      // handled by empty state
    } finally {
      setLoading(false);
    }
  }, [onUnreadChange]);

  useEffect(() => { fetchNotifications(); }, [fetchNotifications]);

  async function markAllRead() {
    await fetch('/api/hod/notifications/read-all', { method: 'PATCH', credentials: 'include' });
    setNotifications(prev => prev.map(n => ({ ...n, is_read: true })));
    onUnreadChange(0);
  }

  const displayed = filter === 'unread' ? notifications.filter(n => !n.is_read) : notifications;

  const TYPE_COLOR: Record<string, { bg: string; color: string }> = {
    ROLE_ASSIGNMENT:        { bg: 'var(--ds-info-soft)', color: 'var(--ds-info-text)' },
    SCHEDULE_PUBLISHED:     { bg: 'var(--ds-mode-online-bg)', color: 'var(--ds-success)' },
    EVALUATION:             { bg: 'var(--ds-mode-hybrid-bg)', color: 'var(--ds-mode-hybrid-fg)' },
  };

  function fmtTime(d: string) {
    try { return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return d; }
  }

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%', paddingRight: '60px' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>HOD Portal · Notifications</p>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 28 }}>
        <div>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>Notifications</h1>
          <p style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>Role assignments, schedule updates, evaluations, and faculty announcements.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
          <AnnouncementComposer accentColor={C.maroon} onPublished={() => { void fetchNotifications(); }} />
          {notifications.some(n => !n.is_read) && (
            <button type="button" onClick={markAllRead}
              style={{
                padding: '6px 16px', fontSize: 13, fontWeight: 600, borderRadius: 20, cursor: 'pointer',
                background: 'var(--ds-brand)', color: 'var(--ds-on-brand)', border: 'none',
              }}>
              Mark All Read
            </button>
          )}
          {(['all', 'unread'] as const).map(f => (
            <button key={f} type="button" onClick={() => setFilter(f)}
              style={{
                padding: '6px 16px', fontSize: 13, fontWeight: 600, borderRadius: 20, cursor: 'pointer',
                background: filter === f ? 'var(--ds-brand)' : 'var(--ds-bg)',
                color: filter === f ? 'var(--ds-on-brand)' : 'var(--ds-text-body)',
                border: filter === f ? 'none' : `1px solid var(--ds-border)`,
              }}>
              {f === 'all' ? 'All' : 'Unread'}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div style={{ padding: '48px', textAlign: 'center', color: 'var(--ds-text-body)' }}>Loading…</div>
      ) : displayed.length === 0 ? (
        <div style={{ padding: '48px 24px', textAlign: 'center', background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 10 }}>
          <p style={{ fontSize: 15, color: 'var(--ds-text-subtle)' }}>{filter === 'unread' ? 'No unread notifications.' : 'No notifications yet.'}</p>
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {displayed.map((n, i) => {
            const tc = TYPE_COLOR[n.notification_type] ?? { bg: 'var(--ds-surface-subtle)', color: 'var(--ds-text-body)' };
            return (
              <div key={n.id} style={{
                background: n.is_read ? 'var(--ds-surface)' : 'var(--ds-x-bg-fefce8)',
                border: `1px solid ${n.is_read ? 'var(--ds-border)' : 'var(--ds-warning-border)'}`,
                borderLeft: `4px solid ${n.is_read ? 'var(--ds-border-strong)' : 'var(--ds-gold)'}`,
                borderRadius: 8, padding: '16px 20px',
                display: 'flex', gap: 16, alignItems: 'flex-start',
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                    <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)' }}>{n.title}</p>
                    <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: tc.bg, color: tc.color }}>
                      {n.notification_type.replace(/_/g, ' ')}
                    </span>
                    {!n.is_read && (
                      <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--ds-brand)', display: 'inline-block', flexShrink: 0 }} />
                    )}
                  </div>
                  <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.6, marginBottom: 6 }}>{n.message}</p>
                  {n.notification_type === 'ANNOUNCEMENT' && n.sender_name && (
                    <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', marginBottom: 6 }}>From {n.sender_name}</p>
                  )}
                  {shouldShowPanelNotificationActions('HOD', n.notification_type) && (
                    <PanelNotificationActions notification={n} accentColor={C.maroon} />
                  )}
                  <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>{fmtTime(n.created_at)}</p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ─── Audit Logs view ──────────────────────────────────────────────────────────
function AuditLogsView() {
  const [logs,    setLogs]    = useState<AuditLog[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetch('/api/hod/audit-logs', { credentials: 'include' })
      .then(r => r.json())
      .then(d => { setLogs(d.data ?? []); })
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const ACTION_LABELS: Record<string, string> = {
    ASSIGNED_INTERNSHIP_COORDINATOR: 'Internship Coordinator',
    ASSIGNED_PROJECT_COORDINATOR:    'Project Coordinator',
    PUBLISHED_INTERNSHIP_SCHEDULE:   'Published Internship Schedule',
  };

  function fmtTime(d: string) {
    try { return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return d; }
  }

  function humanise(log: AuditLog) {
    const actor  = log.actor_name  ?? log.actor_professor_id;
    const target = log.target_name ?? log.target_professor_id ?? '';
    const label  = ACTION_LABELS[log.action] ?? log.action.replace(/_/g, ' ');
    return target ? `${actor} → ${label} → ${target}` : `${actor} → ${label}`;
  }

  const rowSt: React.CSSProperties = { marginBottom: 10 };
  const rowLabelSt: React.CSSProperties = {
    fontSize: 10, fontWeight: 700, textTransform: 'uppercase' as const,
    letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 2,
  };
  const rowValSt: React.CSSProperties = { fontSize: 13, color: 'var(--ds-text-strong)', fontWeight: 500 };

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>HOD Portal · Audit</p>
      <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Audit Logs</h1>
      <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 28 }}>Full history of actions performed under your authority.</p>

      {loading ? (
        <div style={{ padding: '48px', textAlign: 'center', color: 'var(--ds-text-body)' }}>Loading…</div>
      ) : logs.length === 0 ? (
        <div style={{ padding: '48px 24px', textAlign: 'center', background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 10 }}>
          <p style={{ fontSize: 15, color: 'var(--ds-text-subtle)' }}>No audit entries yet.</p>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(420px, 1fr))', gap: 20 }}>
          {logs.map((log, i) => (
            <div key={i} style={{
              background: 'var(--ds-surface)', border: '1px solid var(--ds-border)',
              borderRadius: 12, borderLeft: '3px solid var(--ds-brand)', padding: 20,
            }}>
              <div style={rowSt}>
                <p style={rowLabelSt}>Assigned by</p>
                <p style={rowValSt}>{log.actor_name ?? log.actor_professor_id}</p>
              </div>
              <div style={rowSt}>
                <p style={rowLabelSt}>Assigned on</p>
                <p style={rowValSt}>{fmtTime(log.created_at)}</p>
              </div>
              <div style={rowSt}>
                <p style={rowLabelSt}>Assigned professor</p>
                <p style={rowValSt}>{log.target_name ?? log.target_professor_id ?? '—'}</p>
              </div>
              <div style={rowSt}>
                <p style={rowLabelSt}>Role</p>
                <p style={rowValSt}>{ACTION_LABELS[log.action] ?? log.action.replace(/_/g, ' ')}</p>
              </div>
              <div style={rowSt}>
                <p style={rowLabelSt}>Professor ID</p>
                <p style={rowValSt}>{log.target_professor_id ?? '—'}</p>
              </div>
              <div style={rowSt}>
                <p style={rowLabelSt}>Session Year</p>
                <p style={rowValSt}>{(log.details as any)?.sessionYear ?? '—'}</p>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Human-readable summary */}
      {logs.length > 0 && (
        <div style={{ marginTop: 28 }}>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-body)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 12 }}>Activity Summary</p>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {logs.slice(0, 10).map((log, i) => (
              <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
                <div style={{ width: 6, height: 6, borderRadius: '50%', background: 'var(--ds-brand)', flexShrink: 0, marginTop: 1 }} />
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', flex: 1 }}>
                  {humanise(log)}
                  <span style={{ color: 'var(--ds-text-subtle)', marginLeft: 8, fontSize: 12 }}>— {new Date(log.created_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                </p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function HODDashboard() {
  const navigate = useNavigate();
  const { logout, user } = useAuth();
  const [view, setView]           = useState<HodView>('home');
  const [unreadCount, setUnreadCount] = useState(0);

  // Guard: if not HOD, redirect to regular faculty dashboard
  useEffect(() => {
    if (user && !user.roles?.includes('HOD')) {
      navigate('/faculty/dashboard', { replace: true });
    }
  }, [user, navigate]);

  async function handleSignOut() {
    await logout();
    navigate('/', { replace: true });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--ds-bg)', overflow: 'hidden' }}>
      <Header onSignOut={handleSignOut} unreadCount={unreadCount} onBellClick={() => setView('notifications')} />

      {/* Accent bar */}
      <div style={{ height: 3, background: `linear-gradient(90deg, var(--ds-brand) 0%, var(--ds-gold) 55%, transparent 100%)`, flexShrink: 0 }} />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar active={view} onChange={setView} unreadCount={unreadCount} />
        <main tabIndex={0} style={{ flex: 1, overflowY: 'auto' }}>
          {view === 'home'          && <HomeView />}
          {view === 'coordinators'  && <CoordinatorsView />}
          {view === 'notifications' && <NotificationsView onUnreadChange={setUnreadCount} />}
          {view === 'audit'         && <AuditLogsView />}
          {view === 'profile'       && <FacultyProfileView accentColor={C.maroon} />}
        </main>
      </div>
    </div>
  );
}
