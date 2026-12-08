import { useState, useEffect, useCallback, useRef, lazy, Suspense } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { ThemeToggle } from '@/components/ThemeToggle';
import { AnnouncementComposer } from '@/components/AnnouncementComposer';
import { FacultyProfileView } from '@/components/FacultyProfileView';
import { PanelNotificationActions } from '@/components/PanelNotificationActions';

// Both dialogs open only on a button click, so they load on first open instead of with the dashboard.
const PanelManagementDialog = lazy(() =>
  import('@/components/PanelManagementDialog').then(m => ({ default: m.PanelManagementDialog })));
const ProjectMentorAllocationDialog = lazy(() =>
  import('@/components/ProjectMentorAllocationDialog').then(m => ({ default: m.ProjectMentorAllocationDialog })));
import mountainSvg from '../assets/sidebar-mountain-light.svg';

// ─── Palette ──────────────────────────────────────────────────────────────────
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

// ─── Role-aware config ────────────────────────────────────────────────────────
type CoordRole = 'INTERNSHIP_COORDINATOR' | 'PROJECT_COORDINATOR';

interface RoleConfig {
  label: string;
  short: string;
  accentColor: string;
  portalLabel: string;
  permissions: {
    manageForms:        string;
    manageSubmissions:  string;
    evaluate:           string;
    downloadAttendance: string;
    downloadMarksheet:  string;
    managePanels:       string;
    manageTeams?:       string;
    allocateMentors?:   string;
  };
}

const ROLE_CONFIG: Record<CoordRole, RoleConfig> = {
  INTERNSHIP_COORDINATOR: {
    label:       'Internship Coordinator',
    short:       'Internship',
    accentColor: 'var(--ds-brand)',
    portalLabel: 'Internship Coordinator Portal',
    permissions: {
      manageForms:        'MANAGE_INTERNSHIP_FORMS',
      manageSubmissions:  'MANAGE_INTERNSHIP_SUBMISSIONS',
      evaluate:           'EVALUATE_INTERNSHIP',
      downloadAttendance: 'DOWNLOAD_INTERNSHIP_ATTENDANCE',
      downloadMarksheet:  'DOWNLOAD_INTERNSHIP_MARKSHEET',
      managePanels:       'MANAGE_INTERNSHIP_PANELS',
    },
  },
  PROJECT_COORDINATOR: {
    label:       'Project Coordinator',
    short:       'Project',
    accentColor: 'var(--ds-brand)',
    portalLabel: 'Project Coordinator Portal',
    permissions: {
      manageForms:        'MANAGE_PROJECT_FORMS',
      manageSubmissions:  'MANAGE_PROJECT_SUBMISSIONS',
      evaluate:           'EVALUATE_PROJECT',
      downloadAttendance: 'DOWNLOAD_PROJECT_ATTENDANCE',
      downloadMarksheet:  'DOWNLOAD_PROJECT_MARKSHEET',
      managePanels:       'MANAGE_PROJECT_TEAMS',
      manageTeams:        'MANAGE_PROJECT_TEAMS',
      allocateMentors:    'ALLOCATE_PROJECT_MENTORS',
    },
  },
};

// ─── Types ────────────────────────────────────────────────────────────────────
// Teams and mentor allocation only appear for PROJECT_COORDINATOR.
type CoordView = 'home' | 'workflow' | 'teams' | 'submissions' | 'notifications' | 'profile';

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

interface TeamMember { entryNumber: string; name: string }
interface Team {
  id: string;
  groupId: string;
  members: TeamMember[];
  projectTitle: string;
  domain: string;
  submissionStatus: string;
  mentorName: string | null;
  mentorStatus: string | null;
}
interface BestProjectCandidate {
  team_id: string;
  group_id: string;
  project_title: string;
  description: string | null;
  members: { entry_number: string; name: string }[];
  mentor_name: string | null;
}

function coordinatorYearOptions(
  user: ReturnType<typeof useAuth>['user'],
  role: CoordRole,
): string[] {
  const assignedYears = user?.roleSessionYears?.[role]
    ?.filter(year => typeof year === 'string' && /^\d{4}$/.test(year));
  if (assignedYears?.length) return [...new Set(assignedYears)].sort((a, b) => b.localeCompare(a));

  const currentYear = new Date().getFullYear();
  return Array.from({ length: 7 }, (_, index) => String(currentYear - 3 + index));
}

function coordinatorDefaultYear(
  user: ReturnType<typeof useAuth>['user'],
  role: CoordRole,
): string {
  const roleYears = user?.roleSessionYears?.[role]
    ?.filter(year => typeof year === 'string' && /^\d{4}$/.test(year));
  if (roleYears?.length) return [...roleYears].sort((a, b) => b.localeCompare(a))[0];
  if (!user?.roleSessionYears && typeof user?.sessionYear === 'string' && /^\d{4}$/.test(user.sessionYear))
    return user.sessionYear;
  return String(new Date().getFullYear());
}

// ─── Shared cell styles ───────────────────────────────────────────────────────
const thSt: React.CSSProperties = {
  padding: '10px 16px', textAlign: 'left', fontSize: 11, fontWeight: 700,
  letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--ds-text-subtle)',
  borderBottom: '1px solid var(--ds-border)', whiteSpace: 'nowrap', background: 'var(--ds-surface-muted)',
};
const tdSt: React.CSSProperties = {
  padding: '13px 16px', color: 'var(--ds-text-strong)', verticalAlign: 'middle', fontSize: 14,
};
const labelSt: React.CSSProperties = {
  display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--ds-text-body)',
  marginBottom: 6, textTransform: 'uppercase', letterSpacing: '0.08em',
};
const inpSt: React.CSSProperties = {
  width: '100%', padding: '10px 12px', fontSize: 14,
  border: '1px solid var(--ds-border)', borderRadius: 7,
  background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none', boxSizing: 'border-box',
};

// ─── Permission gate ──────────────────────────────────────────────────────────
function PermGate({ permission, children }: { permission: string; children: React.ReactNode }) {
  const { user } = useAuth();
  if (user?.permissions?.includes(permission)) return <>{children}</>;
  return (
    <div style={{ padding: '20px 24px', background: 'var(--ds-surface-muted)', border: `1.5px dashed var(--ds-border-strong)`, borderRadius: 10, display: 'flex', alignItems: 'center', gap: 12 }}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/>
      </svg>
      <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)' }}>
        Permission required: <code style={{ background: 'var(--ds-border)', color: 'var(--ds-text-strong)', padding: '1px 6px', borderRadius: 4, fontSize: 12 }}>{permission}</code>
      </p>
    </div>
  );
}

// ─── Action button helper ─────────────────────────────────────────────────────
function ActionBtn({ label, accent, onClick }: { label: string; accent: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick}
      style={{ padding: '8px 18px', fontSize: 13, fontWeight: 600, background: 'var(--ds-bg)', border: `1.5px solid var(--ds-border-strong)`, borderRadius: 7, color: 'var(--ds-text-strong)', cursor: 'pointer' }}
      onMouseEnter={e => { e.currentTarget.style.borderColor = accent; e.currentTarget.style.color = accent; }}
      onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--ds-border-strong)'; e.currentTarget.style.color = 'var(--ds-text-strong)'; }}
    >
      {label}
    </button>
  );
}

// ─── Sidebar ──────────────────────────────────────────────────────────────────
function Sidebar({ active, onChange, config, unread, role }: {
  active: CoordView;
  onChange: (v: CoordView) => void;
  config: RoleConfig;
  unread: number;
  role: CoordRole;
}) {
  const isProject = role === 'PROJECT_COORDINATOR';

  const NAV_BASE: { id: CoordView; label: string; icon: React.ReactNode }[] = [
    { id: 'home', label: 'Home',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg> },
    { id: 'workflow', label: 'Workflow',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg> },
  ];

  const NAV_PROJECT: { id: CoordView; label: string; icon: React.ReactNode }[] = [
    { id: 'teams', label: 'Teams',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/></svg> },
  ];

  const NAV_TAIL: { id: CoordView; label: string; icon: React.ReactNode }[] = [
    { id: 'submissions', label: 'Submissions',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/></svg> },
    { id: 'notifications', label: 'Notifications',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/></svg> },
    { id: 'profile', label: 'My Profile',
      icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg> },
  ];

  const NAV = [...NAV_BASE, ...(isProject ? NAV_PROJECT : []), ...NAV_TAIL];

  return (
    <aside style={{ width: 210, flexShrink: 0, background: 'var(--ds-navy-bg)', display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '20px 20px 16px', borderBottom: 'rgba(255,255,255,0.1) solid 1px' }}>
        <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-on-navy-accent)', marginBottom: 3 }}>
          {config.short} Coordinator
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
                border: 'none', borderLeft: isActive ? '3px solid var(--ds-on-navy-accent)' : '3px solid transparent',
                color: isActive ? 'var(--ds-on-brand)' : C.sidebarText,
                fontSize: 13, fontWeight: isActive ? 600 : 400,
                cursor: 'pointer', transition: 'background 120ms',
              }}
              onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none'; }}
            >
              <span style={{ color: isActive ? 'var(--ds-on-navy-accent)' : C.sidebarText, flexShrink: 0 }}>{icon}</span>
              {label}
              {id === 'notifications' && unread > 0 && (
                <span style={{ marginLeft: 'auto', minWidth: 18, height: 18, borderRadius: 9, background: 'var(--ds-brand)', color: 'var(--ds-on-brand)', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>
                  {unread > 99 ? '99+' : unread}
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
function Header({ onSignOut, config, unread, onBellClick }: {
  onSignOut: () => void;
  config: RoleConfig;
  unread: number;
  onBellClick: () => void;
}) {
  const { user } = useAuth();
  const [menuOpen, setMenuOpen] = useState(false);
  const displayName    = user?.name ?? 'Coordinator';
  const displayInitial = displayName.split(' ').map((w: string) => w[0]).slice(0, 2).join('').toUpperCase();

  return (
    <header style={{ background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)`, height: 60, display: 'flex', alignItems: 'center', padding: '0 28px', justifyContent: 'space-between', flexShrink: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', background: config.accentColor, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ color: 'var(--ds-on-brand)', fontSize: 15, fontWeight: 700 }}>S</span>
        </div>
        <div>
          <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>SMVDU Setu</p>
          <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>{config.short} Coordinator</p>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <ThemeToggle />
        {/* Bell */}
        <button onClick={onBellClick} title="Notifications"
          style={{ position: 'relative', width: 36, height: 36, borderRadius: '50%', background: 'none', border: `1px solid var(--ds-border)`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--ds-text-body)' }}
          onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
          onMouseLeave={e => e.currentTarget.style.background = 'none'}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/>
          </svg>
          {unread > 0 && (
            <span style={{ position: 'absolute', top: 4, right: 4, minWidth: 16, height: 16, borderRadius: 8, background: 'var(--ds-brand)', border: '1.5px solid var(--ds-surface)', color: 'var(--ds-on-brand)', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>
              {unread > 9 ? '9+' : unread}
            </span>
          )}
        </button>

        <div style={{ position: 'relative' }}>
          <button onClick={() => setMenuOpen(v => !v)}
            style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: `1px solid var(--ds-border)`, borderRadius: 99, padding: '4px 12px 4px 5px', cursor: 'pointer' }}
            onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
          >
            <div style={{ width: 28, height: 28, borderRadius: '50%', background: config.accentColor, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{displayInitial}</span>
            </div>
            <div style={{ textAlign: 'left' }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-strong)', lineHeight: 1.1 }}>{displayName}</p>
              <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)' }}>{config.label}</p>
            </div>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          {menuOpen && (
            <div style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.10)', minWidth: 160, overflow: 'hidden', zIndex: 200 }}>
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

// ─── Home view ────────────────────────────────────────────────────────────────
function HomeView({ config, role }: { config: RoleConfig; role: CoordRole }) {
  const { user } = useAuth();
  const perms = user?.permissions ?? [];
  const isProject = role === 'PROJECT_COORDINATOR';

  const WORKFLOW_STEPS = [
    ...(isProject ? [
      { label: 'Team Management',  desc: 'Create project teams, add members, assign leaders.', perm: config.permissions.manageTeams!, available: true },
      { label: 'Mentor Allocation', desc: 'Allocate faculty guides to project teams and balance workload across professors.', perm: config.permissions.allocateMentors!, available: true },
    ] : []),
    { label: `${config.short} Information Form`, desc: 'Create and publish the form for students.', perm: config.permissions.manageForms, available: true },
    { label: 'Submission Tracking',              desc: 'Monitor report and form submissions.',       perm: config.permissions.manageSubmissions, available: true },
    { label: 'Attendance Download',              desc: 'Download the attendance roster CSV. The signature column is left blank for manual entry.', perm: config.permissions.downloadAttendance, available: true, download: 'attendance' as const },
    { label: 'Marksheet Download',               desc: 'Download the marksheet roster CSV. The marks column is left blank for manual entry.', perm: config.permissions.downloadMarksheet, available: true, download: 'marksheet' as const },
  ] as { label: string; desc: string; perm: string; available: boolean; download?: 'attendance' | 'marksheet' }[];
  const downloadYear = coordinatorDefaultYear(user, role);

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>
        {config.portalLabel}
      </p>
      <h1 style={{ fontSize: 30, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Welcome, {user?.name ?? 'Coordinator'}!</h1>
      <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.6, marginBottom: 36 }}>
        Manage {config.short.toLowerCase()} workflows, submissions, and evaluations for your department.
      </p>

      {/* Identity card */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden', marginBottom: 32, borderTop: `3px solid ${config.accentColor}` }}>
        <div style={{ background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, color-mix(in srgb, ${config.accentColor} 60%, transparent) 100%)`, padding: '28px 36px' }}>
          <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-on-brand)', marginBottom: 2 }}>{user?.school}</p>
          <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.6)' }}>Shri Mata Vaishno Devi University</p>
        </div>
        <div style={{ padding: '18px 36px', display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 0, background: 'var(--ds-bg)' }}>
          {[
            { label: 'Faculty ID', value: user?.professorId ?? '—' },
            { label: 'Role',       value: config.label },
            { label: 'Status',     value: 'Active', green: true },
          ].map((item, i, arr) => (
            <div key={item.label} style={{ paddingLeft: i === 0 ? 0 : 24, paddingRight: i === arr.length-1 ? 0 : 24, borderLeft: i > 0 ? `1px solid var(--ds-border)` : 'none' }}>
              <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{item.label}</p>
              <p style={{ fontSize: 14, color: item.green ? 'var(--ds-success-text)' : C.text, fontWeight: 600 }}>{item.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* Workflow checklist */}
      <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 16 }}>Your Workflow Responsibilities</p>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {WORKFLOW_STEPS.map((step, i) => {
          const hasPerm = perms.includes(step.perm);
          const enabled = hasPerm && step.available;
          return (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '16px 20px', borderRadius: 10, background: enabled ? 'var(--ds-surface)' : 'var(--ds-bg)', border: `1px solid ${enabled ? 'var(--ds-border)' : 'var(--ds-border-strong)'}` }}>
              <div style={{ width: 32, height: 32, borderRadius: '50%', flexShrink: 0, background: enabled ? `color-mix(in srgb, ${config.accentColor} 9.4%, transparent)` : 'var(--ds-surface-subtle)', border: `1.5px solid ${enabled ? config.accentColor : 'var(--ds-border-strong)'}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontWeight: 700, color: enabled ? config.accentColor : 'var(--ds-text-subtle)' }}>
                {enabled ? i + 1 : '—'}
              </div>
              <div style={{ flex: 1 }}>
                <p style={{ fontSize: 14, fontWeight: 600, color: enabled ? C.text : 'var(--ds-text-subtle)', marginBottom: 2 }}>{step.label}</p>
                <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)' }}>{step.desc}</p>
                {enabled && step.download && (
                  <div style={{ marginTop: 10 }}>
                    <CoordinatorCsvDownload action={step.download} isProject={isProject} year={downloadYear} accentColor={config.accentColor} />
                  </div>
                )}
              </div>
              <span style={{ fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: enabled ? 'var(--ds-mode-online-bg)' : 'var(--ds-surface-subtle)', color: enabled ? 'var(--ds-success-text)' : 'var(--ds-text-subtle)', border: `1px solid ${enabled ? 'var(--ds-success-border)' : 'var(--ds-border-strong)'}` }}>
                {!hasPerm ? 'No permission' : step.available ? 'Enabled' : 'Unavailable'}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── Workflow view ─────────────────────────────────────────────────────────────
interface WorkflowStage {
  title: string;
  desc: string;
  perm: string;
  status: 'Available' | 'Unavailable';
  customActions?: boolean;
  panelAction?: boolean;
  mentorAction?: boolean;
  downloadAction?: 'attendance' | 'marksheet';
  actions?: string[];
}

interface InternshipFormWindow {
  id: number;
  year: number;
  formType: 'FORM1' | 'FORM2';
  published: boolean;
  closed?: boolean;
  startDate: string;
  endDate: string;
}

function WorkflowView({
  config,
  role,
  internshipFormWindows,
  setInternshipFormWindows,
  formsLoading,
  formsError,
  refreshInternshipFormWindows,
}: {
  config: RoleConfig;
  role: CoordRole;
  internshipFormWindows: { form1: InternshipFormWindow[]; form2: InternshipFormWindow[] };
  setInternshipFormWindows: React.Dispatch<React.SetStateAction<{ form1: InternshipFormWindow[]; form2: InternshipFormWindow[] }>>;
  formsLoading: boolean;
  formsError: string | null;
  refreshInternshipFormWindows: () => Promise<void>;
}) {
  const { user } = useAuth();
  const isProject = role === 'PROJECT_COORDINATOR';
  const [showPanelManager, setShowPanelManager] = useState(false);
  const [showMentorAllocation, setShowMentorAllocation] = useState(false);

  // Form-I date window modal state
  const [showFormModal, setShowFormModal] = useState<'form1' | 'form2' | null>(null);
  const [formWindow, setFormWindow] = useState({
    startDate: '',
    endDate: '',
    sessionYear: coordinatorDefaultYear(user, role),
  });
  const [formSaving, setFormSaving]       = useState(false);
  const [formError,  setFormError]        = useState<string | null>(null);
  const [formSuccess, setFormSuccess]     = useState<string | null>(null);
  const [publishingForms, setPublishingForms] = useState<Set<number>>(() => new Set());
  const publishingRef = useRef<Set<number>>(new Set());
  const [publishError, setPublishError] = useState<string | null>(null);
  const [publishSuccess, setPublishSuccess] = useState<string | null>(null);
  // Close Form Now (addition A): confirm dialog target, in-flight guard and messages.
  const [closeTarget, setCloseTarget] = useState<{ type: 'form1' | 'form2'; form: InternshipFormWindow } | null>(null);
  const [closingForms, setClosingForms] = useState<Set<number>>(() => new Set());
  const closingRef = useRef<Set<number>>(new Set());
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closeSuccess, setCloseSuccess] = useState<string | null>(null);
  const assignedYear = coordinatorDefaultYear(user, role);
  const assignedYears = user?.roleSessionYears?.[role] ?? [];
  // Form-I blocked by a Project panel batch: summary from the 409 and the confirmed discard action.
  const [blockingBatch, setBlockingBatch] = useState<{ id: string; status: string; panelCount: number; studentCount: number } | null>(null);
  const [discarding, setDiscarding] = useState(false);

  async function discardBlockingBatch() {
    if (!blockingBatch || discarding) return;
    const detail = await fetch(`/api/project-panel/batch-status?sessionYear=${encodeURIComponent(formWindow.sessionYear)}`, { credentials: 'include' })
      .then(r => (r.ok ? r.json() : null)).catch(() => null);
    const memberCount = Number(detail?.memberCount ?? 0);
    const confirmed = window.confirm(
      `Discard this Project panel batch? 1 batch, ${blockingBatch.panelCount} panels, ${memberCount} panel members, ${blockingBatch.studentCount} students will be deleted. This cannot be undone.`,
    );
    if (!confirmed) return;
    setDiscarding(true); setFormError(null);
    try {
      const res = await fetch(`/api/project-panel/batches/${encodeURIComponent(blockingBatch.id)}`, {
        method: 'DELETE', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirm: true, sessionYear: formWindow.sessionYear }),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setBlockingBatch(null);
      setFormSuccess('The Project panel batch was discarded. Press Send to create Form-I.');
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to discard the batch.');
    } finally {
      setDiscarding(false);
    }
  }

  async function sendFormWindow(type: 'form1' | 'form2') {
    if (!formWindow.startDate || !formWindow.endDate) { setFormError('Both dates are required.'); return; }
    setFormSaving(true); setFormError(null); setBlockingBatch(null); setFormSuccess(null);
    try {
      const endpoint = isProject ? '/api/project-form1/window' : '/api/submission-window';
      const body = isProject
        ? {
            startDate: formWindow.startDate,
            endDate: formWindow.endDate,
            sessionYear: formWindow.sessionYear,
            formType: type.toUpperCase(),
          }
        : {
            year: formWindow.sessionYear,
            type: 'Internship',
            formType: type.toUpperCase(),
            start_date: formWindow.startDate,
            end_date: formWindow.endDate,
          };
      const res  = await fetch(endpoint, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) {
        if (res.status === 409 && data.batch) setBlockingBatch(data.batch);
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      {
        const windowId = Number(isProject ? data.windowId : data.id);
        if (!Number.isSafeInteger(windowId) || windowId <= 0)
          throw new Error('The server did not return a valid form window ID.');
        const formType = type === 'form1' ? 'FORM1' : 'FORM2';
        const createdWindow: InternshipFormWindow = {
          id: windowId,
          year: Number(formWindow.sessionYear),
          formType,
          published: false,
          startDate: formWindow.startDate,
          endDate: formWindow.endDate,
        };
        setInternshipFormWindows(current => ({
          ...current,
          [type]: [createdWindow, ...current[type].filter(form => form.id !== windowId)],
        }));
        void refreshInternshipFormWindows();
        setPublishError(null);
        setPublishSuccess(null);
      }
      setFormSuccess(`Form-${type === 'form1' ? 'I' : 'II'} window created unpublished for ${formWindow.sessionYear}. Publish it when ready.`);
      setTimeout(() => {
        setShowFormModal(null);
        setFormSuccess(null);
        setFormWindow({ startDate: '', endDate: '', sessionYear: assignedYear });
      }, 2000);
    } catch (err: unknown) {
      setFormError(err instanceof Error ? err.message : 'Failed to create window.');
    } finally {
      setFormSaving(false);
    }
  }

  async function publishInternshipForm(type: 'form1' | 'form2', formWindow: InternshipFormWindow) {
    if (formWindow.published || publishingRef.current.has(formWindow.id)) return;
    publishingRef.current.add(formWindow.id);
    setPublishingForms(new Set(publishingRef.current));
    setPublishError(null);
    setPublishSuccess(null);
    try {
      const res = await fetch(`/api/${isProject ? 'project-form/windows' : 'submission-window'}/${encodeURIComponent(formWindow.id)}/publish`, {
        method: 'POST',
        credentials: 'include',
      });
      const text = await res.text();
      let data: { error?: string; alreadyPublished?: boolean; notificationCount?: number; eligibleCount?: number; skippedCount?: number } = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setInternshipFormWindows(current => ({
        ...current,
        [type]: current[type].map(form => form.id === formWindow.id ? { ...form, published: true } : form),
      }));
      await refreshInternshipFormWindows();
      const label = `Form-${type === 'form1' ? 'I' : 'II'}`;
      if (data.alreadyPublished) {
        setPublishSuccess(`${label} was already published for ${formWindow.year}.`);
      } else {
        const notifiedCount = Number(data.notificationCount) || 0;
        const eligibleCount = Number(data.eligibleCount ?? notifiedCount) || 0;
        const skippedCount = Number(data.skippedCount ?? Math.max(eligibleCount - notifiedCount, 0)) || 0;
        let message = `${label} published for ${formWindow.year}. Eligible: ${eligibleCount}, notified: ${notifiedCount}, skipped: ${skippedCount}.`;
        if (eligibleCount === 0) {
          message += type === 'form2' && isProject
            ? ' No eligible teams: Form-II goes to members of teams with a submitted Form-I.'
            : ' No eligible students were found for this school and session.';
        }
        setPublishSuccess(message);
      }
    } catch (err: unknown) {
      setPublishError(err instanceof Error ? err.message : 'Failed to publish form.');
    } finally {
      publishingRef.current.delete(formWindow.id);
      setPublishingForms(new Set(publishingRef.current));
    }
  }

  async function closeFormNow(type: 'form1' | 'form2', target: InternshipFormWindow) {
    if (target.closed || closingRef.current.has(target.id)) return;
    closingRef.current.add(target.id);
    setClosingForms(new Set(closingRef.current));
    setCloseError(null);
    setCloseSuccess(null);
    try {
      const res = await fetch(`/api/${isProject ? 'project-form/windows' : 'submission-window'}/${encodeURIComponent(target.id)}/close`, {
        method: 'POST',
        credentials: 'include',
      });
      const text = await res.text();
      let data: { error?: string; alreadyClosed?: boolean } = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
      if (!res.ok && !data.alreadyClosed) throw new Error(data.error ?? `HTTP ${res.status}`);
      await refreshInternshipFormWindows();
      const label = `Form-${type === 'form1' ? 'I' : 'II'}`;
      setCloseSuccess(data.alreadyClosed
        ? `${label} for ${target.year} was already closed.`
        : `${label} for ${target.year} is now closed. Students can no longer submit it.`);
    } catch (err: unknown) {
      setCloseError(err instanceof Error ? err.message : 'Failed to close form.');
    } finally {
      closingRef.current.delete(target.id);
      setClosingForms(new Set(closingRef.current));
    }
  }

  // Cards for Project: Schedule is #1; rest numbered from 2
  // Cards for Internship: same as before but no Schedule card
  const STAGES_PROJECT: WorkflowStage[] = [
    { title: 'Project Information Form', desc: 'Open Form-I and Form-II windows for students to register teams, submit project details, and rank mentor preferences.', perm: config.permissions.manageForms, status: 'Available',
      customActions: true },
    { title: 'Panel Creation',           desc: 'Generate and manage evaluation panels, faculty assignments, chairs, and student allocations.', perm: config.permissions.managePanels, status: 'Available',
      panelAction: true },
    { title: 'Mentor Allocation', desc: 'Allocate faculty guides to project teams. Ensure balanced workload across professors.', perm: config.permissions.allocateMentors!, status: 'Available',
      mentorAction: true },
    { title: 'Attendance Tracking', desc: 'Download the authorized project attendance CSV.', perm: config.permissions.downloadAttendance, status: 'Available', downloadAction: 'attendance' },
    { title: 'Final Evaluation & Marksheet', desc: 'Download the authorized project marksheet CSV. Marks remain blank for Version 1.', perm: config.permissions.downloadMarksheet, status: 'Available', downloadAction: 'marksheet' },
  ];

  const STAGES_INTERNSHIP: WorkflowStage[] = [
    { title: 'Internship Information Form', desc: 'Open Form-I and Form-II windows for students to submit internship information.', perm: config.permissions.manageForms, status: 'Available', customActions: true },
    { title: 'Panel Creation',              desc: 'Generate and manage internship evaluation panels, faculty assignments, chairs, and student allocations.', perm: config.permissions.managePanels, status: 'Available', panelAction: true },
    { title: 'Attendance Tracking', desc: 'Download the authorized internship attendance CSV.', perm: config.permissions.downloadAttendance, status: 'Available', downloadAction: 'attendance' },
    { title: 'Final Evaluation & Marksheet', desc: 'Download the authorized internship marksheet CSV. Marks remain blank for Version 1.', perm: config.permissions.downloadMarksheet, status: 'Available', downloadAction: 'marksheet' },
  ];

  const STAGES = isProject ? STAGES_PROJECT : STAGES_INTERNSHIP;
  // Project: Schedule is item 1, stages start at 2; Internship: stages start at 1
  const stageOffset = isProject ? 2 : 1;

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>{config.portalLabel} · Workflow</p>
      <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Workflow Management</h1>
      <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 32 }}>Manage each stage of the {config.short.toLowerCase()} lifecycle from start to evaluation.</p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>

        {/* ── Project Schedule card is always #1 for PROJECT_COORDINATOR ── */}
        {isProject && <ProjectScheduleCard accentColor={config.accentColor} serialNumber={1} assignedYears={assignedYears} />}

        {/* ── Workflow stage cards ── */}
        {STAGES.map((stage, i) => {
          const serial = i + stageOffset;
          return (
            <div key={i} style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden' }}>
              <div style={{ padding: '16px 24px', borderBottom: `1px solid var(--ds-border)`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 28, height: 28, borderRadius: '50%', background: `color-mix(in srgb, ${config.accentColor} 9.4%, transparent)`, border: `1.5px solid ${config.accentColor}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: 'var(--ds-brand-text)', flexShrink: 0 }}>{serial}</div>
                  <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)' }}>{stage.title}</p>
                </div>
                <span style={{ fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: stage.status === 'Available' ? 'var(--ds-mode-online-bg)' : 'var(--ds-surface-subtle)', color: stage.status === 'Available' ? 'var(--ds-success-text)' : 'var(--ds-text-subtle)' }}>{stage.status}</span>
              </div>
              <div style={{ padding: '16px 24px' }}>
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.6, marginBottom: 16 }}>{stage.desc}</p>
                <PermGate permission={stage.perm}>
                  {stage.customActions ? (
                    /* Form-I / Form-II buttons */
                    <>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button type="button" onClick={() => { setShowFormModal('form1'); setFormError(null); setFormSuccess(null); setBlockingBatch(null); }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '9px 20px', fontSize: 13, fontWeight: 700, background: config.accentColor, color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: 'pointer' }}
                        onMouseEnter={e => e.currentTarget.style.opacity = '0.85'}
                        onMouseLeave={e => e.currentTarget.style.opacity = '1'}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                        Create Form-I
                      </button>
                      <button type="button" onClick={() => { setShowFormModal('form2'); setFormError(null); setFormSuccess(null); setBlockingBatch(null); }}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: 7, padding: '9px 20px', fontSize: 13, fontWeight: 600, background: 'var(--ds-bg)', color: 'var(--ds-brand-text)', border: `1.5px solid ${config.accentColor}`, borderRadius: 7, cursor: 'pointer' }}
                        onMouseEnter={e => e.currentTarget.style.opacity = '0.85'}
                        onMouseLeave={e => e.currentTarget.style.opacity = '1'}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
                        Create Form-II
                      </button>
                    </div>
                    {(
                      <div style={{ marginTop: 14, display: 'grid', gap: 12 }}>
                        {formsLoading && <p role="status" style={{ margin: 0, fontSize: 12, color: 'var(--ds-text-body)' }}>Loading existing {isProject ? 'Project' : 'Internship'} forms…</p>}
                        {formsError && <p role="alert" style={{ margin: 0, fontSize: 12, color: 'var(--ds-error)' }}>{formsError}</p>}
                        {(['form1', 'form2'] as const).map(type => {
                          const label = type === 'form1' ? 'Form-I' : 'Form-II';
                          const forms = internshipFormWindows[type];
                          return (
                            <section key={type} aria-label={`${label} publication`} style={{ display: 'grid', gap: 7 }}>
                              <strong style={{ fontSize: 12, color: 'var(--ds-text-strong)' }}>{label}</strong>
                              {forms.length === 0 && !formsLoading ? (
                                <span style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>{formsError ?? 'No saved forms for your assigned school/session.'}</span>
                              ) : forms.map(form => {
                                const publishing = publishingForms.has(form.id);
                                const disabled = form.published || publishing;
                                const closing = closingForms.has(form.id);
                                const closeDisabled = form.closed === true || closing;
                                return (
                                  <div key={form.id} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <button type="button" onClick={() => void publishInternshipForm(type, form)}
                                      disabled={disabled}
                                      style={{ padding: '8px 14px', fontSize: 12, fontWeight: 700, background: disabled ? 'var(--ds-border-strong)' : config.accentColor, color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: disabled ? 'not-allowed' : 'pointer' }}>
                                      {publishing ? `Publishing ${label}…` : form.published ? `${label} Published` : `Publish ${label}`}
                                    </button>
                                    <button type="button" onClick={() => { setCloseError(null); setCloseSuccess(null); setCloseTarget({ type, form }); }}
                                      disabled={closeDisabled}
                                      title={form.closed ? `${label} is already closed.` : closing ? 'Closing…' : `Close ${label} now so students can no longer submit it.`}
                                      style={{ padding: '8px 14px', fontSize: 12, fontWeight: 700, background: closeDisabled ? 'var(--ds-border-strong)' : 'var(--ds-x-bg-b91c1c)', color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: closeDisabled ? 'not-allowed' : 'pointer' }}>
                                      {closing ? `Closing ${label}…` : form.closed ? `${label} Closed` : `Close ${label} Now`}
                                    </button>
                                    <span style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>
                                      {form.closed ? 'Closed · ' : 'Open · '}
                                      {form.published ? `Published · Session ${form.year}` : `Unpublished · Session ${form.year}`}
                                      {form.startDate && form.endDate ? ` · ${form.startDate} to ${form.endDate}` : ''}
                                    </span>
                                  </div>
                                );
                              })}
                            </section>
                          );
                        })}
                        {publishError && <p role="alert" style={{ width: '100%', margin: 0, fontSize: 12, color: 'var(--ds-error)' }}>{publishError}</p>}
                        {publishSuccess && <p role="status" style={{ width: '100%', margin: 0, fontSize: 12, color: 'var(--ds-success)' }}>{publishSuccess}</p>}
                        {closeError && <p role="alert" style={{ width: '100%', margin: 0, fontSize: 12, color: 'var(--ds-error)' }}>{closeError}</p>}
                        {closeSuccess && <p role="status" style={{ width: '100%', margin: 0, fontSize: 12, color: 'var(--ds-success)' }}>{closeSuccess}</p>}
                        {closeTarget && (
                          <div role="dialog" aria-modal="true" aria-label="Confirm close form"
                            style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
                            <div style={{ background: 'var(--ds-surface)', borderRadius: 10, padding: 24, maxWidth: 420, width: '90%', display: 'grid', gap: 12 }}>
                              <strong style={{ fontSize: 15, color: 'var(--ds-text-strong)' }}>
                                Close Form-{closeTarget.type === 'form1' ? 'I' : 'II'} now?
                              </strong>
                              <p style={{ margin: 0, fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
                                {isProject ? 'Project' : 'Internship'} Form-{closeTarget.type === 'form1' ? 'I' : 'II'} for session {closeTarget.form.year} is currently set to end on {closeTarget.form.endDate && !Number.isNaN(new Date(closeTarget.form.endDate).getTime())
                                  ? new Date(closeTarget.form.endDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
                                  : 'an unknown date'}.
                                Closing it now ends submissions today. Existing submissions are kept. This cannot be undone from this page.
                              </p>
                              <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
                                <button type="button" onClick={() => setCloseTarget(null)}
                                  style={{ padding: '8px 14px', fontSize: 12, fontWeight: 600, background: 'var(--ds-bg)', color: 'var(--ds-text-strong)', border: `1px solid var(--ds-border)`, borderRadius: 7, cursor: 'pointer' }}>
                                  Cancel
                                </button>
                                <button type="button"
                                  onClick={() => { const target = closeTarget; setCloseTarget(null); void closeFormNow(target.type, target.form); }}
                                  style={{ padding: '8px 14px', fontSize: 12, fontWeight: 700, background: 'var(--ds-x-bg-b91c1c)', color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: 'pointer' }}>
                                  Close Form-{closeTarget.type === 'form1' ? 'I' : 'II'} Now
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                    </>
                  ) : stage.panelAction ? (
                    <ActionBtn label={`Create / Manage ${isProject ? 'Project' : 'Internship'} Panels`} accent={config.accentColor} onClick={() => setShowPanelManager(true)} />
                  ) : stage.mentorAction ? (
                    <ActionBtn label="Mentor Allocation" accent={config.accentColor} onClick={() => setShowMentorAllocation(true)} />
                  ) : stage.downloadAction ? (
                    <CoordinatorCsvDownload action={stage.downloadAction} isProject={isProject} year={assignedYear} accentColor={config.accentColor} />
                  ) : (
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      {stage.actions?.map(a => <ActionBtn key={a} label={a} accent={config.accentColor} />)}
                    </div>
                  )}
                </PermGate>
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Form date window modal ── */}
      {showFormModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 400 }}
          onClick={() => setShowFormModal(null)}>
          <div style={{ background: 'var(--ds-surface)', borderRadius: 14, width: '100%', maxWidth: 460, boxShadow: '0 16px 60px rgba(0,0,0,0.28)', overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>
            {/* Modal header */}
            <div style={{ background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, ${config.accentColor} 100%)`, padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-on-brand)', margin: 0 }}>
                  Create Form-{showFormModal === 'form1' ? 'I' : 'II'} Window
                </p>
                <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', marginTop: 3 }}>
                  Students can submit only within these dates
                </p>
              </div>
              <button type="button" onClick={() => setShowFormModal(null)}
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 6, cursor: 'pointer', padding: '6px 8px', color: 'var(--ds-on-brand)', display: 'flex', alignItems: 'center' }}>
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>

            {/* Modal body */}
            <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* Session year — read-only, set by HOD at assignment */}
              <div>
                <span style={labelSt}>Session Year</span>
                <div style={{ padding: '10px 14px', background: 'var(--ds-bg)', border: '1px solid ' + 'var(--ds-border)', borderRadius: 7, fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)' }}>
                  {assignedYear}
                </div>
                <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', marginTop: 5 }}>Session year is fixed by your coordinator assignment.</p>
              </div>
              {/* Dates */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                <div>
                  <label htmlFor="internshipcoordinatordashboard-starting-date" style={labelSt}>Starting Date</label>
                  <input id="internshipcoordinatordashboard-starting-date" name="starting-date" type="date" value={formWindow.startDate} onChange={e => setFormWindow(p => ({ ...p, startDate: e.target.value }))} style={inpSt} />
                </div>
                <div>
                  <label htmlFor="internshipcoordinatordashboard-ending-date" style={labelSt}>Ending Date</label>
                  <input id="internshipcoordinatordashboard-ending-date" name="ending-date" type="date" value={formWindow.endDate} min={formWindow.startDate || undefined} onChange={e => setFormWindow(p => ({ ...p, endDate: e.target.value }))} style={inpSt} />
                </div>
              </div>

              {/* Preview */}
              {formWindow.startDate && formWindow.endDate && (
                <div style={{ padding: '10px 14px', background: 'var(--ds-mode-online-bg)', border: '1px solid var(--ds-success-border)', borderRadius: 8, fontSize: 13, color: 'var(--ds-success-strong)', lineHeight: 1.6 }}>
                  Form-{showFormModal === 'form1' ? 'I' : 'II'} open for{' '}
                  <strong>{Math.ceil((new Date(formWindow.endDate).getTime() - new Date(formWindow.startDate).getTime()) / 86400000)} day(s)</strong>
                  {' '}— {new Date(formWindow.startDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })} to {new Date(formWindow.endDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                </div>
              )}

              {formError   && <p style={{ fontSize: 13, color: 'var(--ds-error)', background: 'var(--ds-error-soft)', padding: '8px 12px', borderRadius: 6 }}>{formError}</p>}
              {blockingBatch && (
                <div style={{ fontSize: 13, color: 'var(--ds-text-strong)', background: 'var(--ds-warning-soft)', border: '1px solid var(--ds-x-bd-fcd34d)', padding: '10px 12px', borderRadius: 6 }}>
                  <p>
                    Existing Project panel batch: {blockingBatch.status}, {blockingBatch.panelCount} panels, {blockingBatch.studentCount} students.
                  </p>
                  {blockingBatch.status === 'DRAFT' ? (
                    <button type="button" onClick={discardBlockingBatch} disabled={discarding}
                      style={{ marginTop: 8, padding: '6px 14px', fontSize: 12, fontWeight: 700, background: 'var(--ds-error)', color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: discarding ? 'not-allowed' : 'pointer' }}>
                      {discarding ? 'Discarding…' : 'Discard batch'}
                    </button>
                  ) : (
                    <p style={{ marginTop: 6 }}>A finalized batch cannot be discarded.</p>
                  )}
                </div>
              )}

              {formSuccess && <p style={{ fontSize: 13, color: 'var(--ds-success)', background: 'var(--ds-success-soft)', padding: '8px 12px', borderRadius: 6 }}>{formSuccess}</p>}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 4, borderTop: `1px solid var(--ds-border)` }}>
                <button type="button" onClick={() => setShowFormModal(null)}
                  style={{ padding: '9px 18px', fontSize: 13, fontWeight: 500, background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 7, color: 'var(--ds-text-body)', cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="button" onClick={() => sendFormWindow(showFormModal)}
                  disabled={formSaving || !formWindow.startDate || !formWindow.endDate}
                  style={{ padding: '9px 24px', fontSize: 13, fontWeight: 700, background: formSaving || !formWindow.startDate || !formWindow.endDate ? 'var(--ds-border-strong)' : config.accentColor, color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7, cursor: formSaving || !formWindow.startDate || !formWindow.endDate ? 'not-allowed' : 'pointer' }}>
                  {formSaving ? 'Sending…' : 'Send'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {showPanelManager && (
        <Suspense fallback={null}>
          <PanelManagementDialog
            mode={isProject ? 'project' : 'internship'}
            accentColor={config.accentColor}
            onClose={() => setShowPanelManager(false)}
          />
        </Suspense>
      )}
      {showMentorAllocation && isProject && (
        <Suspense fallback={null}>
          <ProjectMentorAllocationDialog
            accentColor={config.accentColor}
            sessionYear={assignedYear}
            onClose={() => setShowMentorAllocation(false)}
          />
        </Suspense>
      )}
    </div>
  );
}
// ─── ProjectScheduleCard ─────────────────────────────────────────────────────
function ProjectScheduleCard({ accentColor, serialNumber, assignedYears }: {
  accentColor: string;
  serialNumber?: number;
  assignedYears: string[];
}) {
  const YEARS = assignedYears.length ? assignedYears : [String(new Date().getFullYear())];
  const [selectedYear, setSelectedYear] = useState(YEARS[0]);
  const [dates, setDates]               = useState<Record<string, string>>({});
  const [saved, setSaved]               = useState<Record<string, { id: string; date: string }>>({});
  const [scheduleId, setScheduleId]     = useState<string | null>(null);
  const [notifying, setNotifying]       = useState<string | null>(null);
  const [notifyResult, setNotifyResult] = useState<Record<string, { ok: boolean; msg: string }>>({});
  const notifyingRef                    = useRef(false);

  useEffect(() => {
    if (!YEARS.includes(selectedYear)) {
      setSelectedYear(YEARS[0]);
      setDates({});
      setSaved({});
      setScheduleId(null);
      setNotifyResult({});
    }
  }, [assignedYears.join(','), selectedYear]);

  const EVENTS = [
    { type: 'REGISTRATION_TEAMS_MENTOR_PREFERENCES', label: 'Registration of Project Teams & Mentor Preferences',                               detail: 'Students register project teams, submit project details, and rank eligible faculty preferences.' },
    { type: 'MENTOR_ALLOCATION',                     label: 'Project Mentor Allocation',                                                        detail: 'Coordinator reviews FIFO allocation results and publishes mentor assignments.' },
    { type: 'PROPOSAL_SYNOPSIS_SUBMISSION',          label: 'Submission of Proposal and Synopsis Report to Guide & Soft Copy to Project Coordinator', detail: 'Teams submit project proposal and synopsis to their guide and coordinator.'      },
    { type: 'MID_SEMESTER_PRESENTATION_I',           label: 'Mid-Semester Project Presentation — I',                                             detail: 'First mid-semester evaluation: teams present their progress to the panel.'            },
    { type: 'FINAL_PRESENTATION_II_REPORT',          label: 'Final Project Presentation — II & Submission and Evaluation of the Project Report', detail: 'Final viva/presentation and complete project report submitted for evaluation.'        },
  ];

  async function scheduleRequest(method: string, path: string, body?: unknown) {
    const res = await fetch(`/api/project-schedule${path}`, {
      method, credentials: 'include',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data: Record<string, any> = {};
    try { data = text ? JSON.parse(text) : {}; } catch { /* non-JSON error body */ }
    if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
    return data;
  }

  // Load the saved dates for the selected year (on mount and when the year changes).
  useEffect(() => {
    let cancelled = false;
    setDates({});
    setSaved({});
    setScheduleId(null);
    setNotifyResult({});
    (async () => {
      try {
        const data = await scheduleRequest('GET', `?year=${encodeURIComponent(selectedYear)}`);
        if (cancelled) return;
        const schedule = Array.isArray(data.data) ? data.data[0] : undefined;
        if (!schedule) return;
        const nextSaved: Record<string, { id: string; date: string }> = {};
        for (const event of schedule.events ?? [])
          nextSaved[event.event_type] = { id: String(event.id), date: String(event.start_date).slice(0, 10) };
        setScheduleId(String(schedule.id));
        setSaved(nextSaved);
        setDates(Object.fromEntries(Object.entries(nextSaved).map(([type, item]) => [type, item.date])));
      } catch (err: unknown) {
        if (!cancelled) setNotifyResult({ _load: { ok: false, msg: err instanceof Error ? err.message : 'Unable to load saved dates.' } });
      }
    })();
    return () => { cancelled = true; };
  }, [selectedYear]);

  const yearQuery = `?year=${encodeURIComponent(selectedYear)}`;

  async function saveAndNotify(type: string) {
    if (!dates[type] || notifyingRef.current) return;
    notifyingRef.current = true;
    setNotifying(type);
    setNotifyResult(prev => { const n = { ...prev }; delete n[type]; return n; });
    try {
      let sid = scheduleId;
      if (!sid) {
        const created = await scheduleRequest('POST', '', { year: selectedYear, title: `Project Schedule ${selectedYear}` });
        sid = String(created.data.id);
        setScheduleId(sid);
      }
      const upserted = await scheduleRequest('PUT', `/${sid}/events/by-type/${type}${yearQuery}`, { date: dates[type] });
      const eventId = String(upserted.data.id);
      setSaved(prev => ({ ...prev, [type]: { id: eventId, date: dates[type] } }));
      const published = await scheduleRequest('POST', `/${sid}/events/${eventId}/publish${yearQuery}`);
      setNotifyResult(prev => ({
        ...prev,
        [type]: {
          ok: true,
          msg: `✓ Saved. Notified ${published.studentCount ?? 0} students and ${published.professorCount ?? 0} faculty/coordinators.`,
        },
      }));
    } catch (err: unknown) {
      // The entered date stays in `dates`; only the result line changes.
      setNotifyResult(prev => ({ ...prev, [type]: { ok: false, msg: err instanceof Error ? err.message : 'Failed' } }));
    } finally {
      notifyingRef.current = false;
      setNotifying(null);
    }
  }

  async function removeDate(type: string) {
    const item = saved[type];
    if (!item || !scheduleId || notifyingRef.current) return;
    if (!window.confirm('This deletes the saved date and the notifications already sent for it. Remove it?')) return;
    notifyingRef.current = true;
    setNotifying(type);
    setNotifyResult(prev => { const n = { ...prev }; delete n[type]; return n; });
    try {
      await scheduleRequest('DELETE', `/${scheduleId}/events/${item.id}${yearQuery}`);
      setSaved(prev => { const n = { ...prev }; delete n[type]; return n; });
      setDates(prev => { const n = { ...prev }; delete n[type]; return n; });
      setNotifyResult(prev => ({ ...prev, [type]: { ok: true, msg: '✓ Date removed.' } }));
    } catch (err: unknown) {
      setNotifyResult(prev => ({ ...prev, [type]: { ok: false, msg: err instanceof Error ? err.message : 'Failed' } }));
    } finally {
      notifyingRef.current = false;
      setNotifying(null);
    }
  }

  return (
    <div style={{ marginTop: 28, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden' }}>

      {/* Card header */}
      <div style={{ padding: '16px 24px', borderBottom: `1px solid var(--ds-border)`, background: `color-mix(in srgb, ${accentColor} 5.1%, transparent)`, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 28, height: 28, borderRadius: '50%', background: `color-mix(in srgb, ${accentColor} 12.5%, transparent)`, border: `1.5px solid ${accentColor}`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={accentColor} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/>
            </svg>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {serialNumber !== undefined && (
              <div style={{ width: 28, height: 28, borderRadius: '50%', background: `color-mix(in srgb, ${accentColor} 9.4%, transparent)`, border: `1.5px solid ${accentColor}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: 'var(--ds-brand-text)', flexShrink: 0 }}>{serialNumber}</div>
            )}
            <div>
            <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)' }}>Project Schedule — Key Dates</p>
            <p style={{ fontSize: 12, color: 'var(--ds-text-body)', marginTop: 1 }}>Set targeted milestones and notify students for the selected session year</p>
            </div>
          </div>
        </div>

        {/* Year selector */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <p style={{ fontSize: 12, fontWeight: 600, color: 'var(--ds-text-body)' }}>Session Year</p>
          <select name="selectedyear" aria-label="Session year"
            value={selectedYear}
            onChange={e => { setSelectedYear(e.target.value); }}
            disabled={YEARS.length === 1}
            style={{ padding: '6px 12px', fontSize: 13, fontWeight: 600, border: `1.5px solid ${accentColor}`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-brand-text)', outline: 'none', cursor: YEARS.length === 1 ? 'default' : 'pointer' }}
          >
            {YEARS.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
      </div>

      {notifyResult._load && (
        <p style={{ padding: '12px 24px 0', fontSize: 12, fontWeight: 600, color: 'var(--ds-error)' }}>{notifyResult._load.msg}</p>
      )}

      {/* Events */}
      <div style={{ padding: '0 24px' }}>
        {EVENTS.map((ev, i) => (
          <div key={ev.type} style={{ padding: '18px 0', borderBottom: i < EVENTS.length - 1 ? `1px solid var(--ds-border)` : 'none' }}>

            {/* Label row */}
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 12 }}>
              <div style={{ width: 22, height: 22, borderRadius: '50%', flexShrink: 0, background: `color-mix(in srgb, ${accentColor} 8.2%, transparent)`, border: `1.5px solid color-mix(in srgb, ${accentColor} 25.1%, transparent)`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700, color: 'var(--ds-brand-text)', marginTop: 1 }}>
                {i + 1}
              </div>
              <div>
                <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)', lineHeight: 1.5 }}>{ev.label}</p>
                <p style={{ fontSize: 12, color: 'var(--ds-text-body)', marginTop: 3, lineHeight: 1.5 }}>{ev.detail}</p>
              </div>
            </div>

            {/* Date + Notify row */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, paddingLeft: 34, flexWrap: 'wrap' }}>
              <input name="dates" aria-label="Date"
                type="date"
                value={dates[ev.type] ?? ''}
                onChange={e => { setDates(prev => ({ ...prev, [ev.type]: e.target.value })); setNotifyResult(prev => { const n = { ...prev }; delete n[ev.type]; return n; }); }}
                style={{ padding: '6px 10px', fontSize: 13, border: `1px solid var(--ds-border)`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none', cursor: 'pointer' }}
              />

              {dates[ev.type] && (
                <span style={{ fontSize: 12, fontWeight: 600, padding: '4px 12px', borderRadius: 20, background: `color-mix(in srgb, ${accentColor} 8.2%, transparent)`, color: 'var(--ds-brand-text)', border: `1px solid color-mix(in srgb, ${accentColor} 25.1%, transparent)`, whiteSpace: 'nowrap' }}>
                  {new Date(dates[ev.type]).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                </span>
              )}

              <button
                type="button"
                disabled={!dates[ev.type] || notifying !== null}
                onClick={() => saveAndNotify(ev.type)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '6px 16px', fontSize: 12, fontWeight: 700,
                  background: !dates[ev.type] || (notifying !== null && notifying !== ev.type) ? 'var(--ds-border-strong)' : notifying === ev.type ? `color-mix(in srgb, ${accentColor} 50.2%, transparent)` : accentColor,
                  color: 'var(--ds-on-brand)', border: 'none', borderRadius: 7,
                  cursor: !dates[ev.type] || notifying !== null ? 'not-allowed' : 'pointer',
                  transition: 'background 150ms',
                }}
                onMouseEnter={e => { if (dates[ev.type] && notifying === null) e.currentTarget.style.opacity = '0.85'; }}
                onMouseLeave={e => { e.currentTarget.style.opacity = '1'; }}
              >
                {notifying === ev.type ? (
                  <>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ animation: 'spin 0.8s linear infinite' }}>
                      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
                    </svg>
                    Sending…
                  </>
                ) : (
                  <>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 01-3.46 0"/>
                    </svg>
                    Save & Notify
                  </>
                )}
              </button>

              {saved[ev.type] && (
                <button
                  type="button"
                  disabled={notifying !== null}
                  onClick={() => removeDate(ev.type)}
                  style={{ padding: '6px 14px', fontSize: 12, fontWeight: 700, background: 'transparent', color: 'var(--ds-error)', border: '1px solid var(--ds-error)', borderRadius: 7, cursor: notifying !== null ? 'not-allowed' : 'pointer' }}
                >
                  Remove
                </button>
              )}

              {notifyResult[ev.type] && (
                <span style={{ fontSize: 12, fontWeight: 600, color: notifyResult[ev.type].ok ? 'var(--ds-success)' : 'var(--ds-error)' }}>
                  {notifyResult[ev.type].msg}
                </span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
// ─── Teams view (PROJECT_COORDINATOR only) ────────────────────────────────────
function TeamsView({ config }: { config: RoleConfig }) {
  const { user } = useAuth();
  const yearOptions = coordinatorYearOptions(user, 'PROJECT_COORDINATOR');
  const [teams, setTeams]           = useState<Team[]>([]);
  const [expanded, setExpanded]     = useState<string | null>(null);
  const [loadingSubmissions, setLoadingSubmissions] = useState(true);
  const [loadError, setLoadError]   = useState<string | null>(null);
  const [year, setYear]             = useState(() => coordinatorDefaultYear(user, 'PROJECT_COORDINATOR'));
  const [bestProjectsOpen, setBestProjectsOpen] = useState(false);
  const [bestProjects, setBestProjects] = useState<BestProjectCandidate[]>([]);
  const [selectedBestProjects, setSelectedBestProjects] = useState<string[]>([]);
  const [bestProjectsLoading, setBestProjectsLoading] = useState(false);
  const [bestProjectsSaving, setBestProjectsSaving] = useState(false);
  const [bestProjectsError, setBestProjectsError] = useState<string | null>(null);
  const [bestProjectsMessage, setBestProjectsMessage] = useState<string | null>(null);
  const [bestProjectsRevision, setBestProjectsRevision] = useState<string | null>(null);

  const loadBestProjects = useCallback(async () => {
    setBestProjectsLoading(true);
    setBestProjectsError(null);
    try {
      const response = await fetch(`/api/project-mentor/${encodeURIComponent(year)}/best-projects`, { credentials: 'include' });
      const body = await response.json().catch(() => ({}));
      if (response.status === 503 && body?.code === 'SCHEMA_MIGRATION_PENDING')
        throw new Error(body.error ?? 'Best Projects are not available yet. An administrator must apply a pending database update.');
      if (!response.ok) throw new Error(body.error ?? `Unable to load Best Project candidates (HTTP ${response.status}).`);
      if (!body || !Array.isArray(body.data) || !Array.isArray(body.selectedTeamIds))
        throw new Error('The Best Project response was invalid.');
      setBestProjects(body.data as BestProjectCandidate[]);
      setSelectedBestProjects(body.selectedTeamIds.map(String));
      setBestProjectsRevision(typeof body.revision === 'string' || typeof body.revision === 'number' ? String(body.revision) : null);
    } catch (reason) {
      setBestProjectsError(reason instanceof Error ? reason.message : 'Unable to load Best Project candidates.');
    } finally {
      setBestProjectsLoading(false);
    }
  }, [year]);

  async function saveBestProjects() {
    setBestProjectsSaving(true);
    setBestProjectsError(null);
    setBestProjectsMessage(null);
    try {
      const response = await fetch(`/api/project-mentor/${encodeURIComponent(year)}/best-projects`, {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          teamIds: selectedBestProjects,
          ...(bestProjectsRevision !== null ? { expectedRevision: bestProjectsRevision } : {}),
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (response.status === 409) {
        await loadBestProjects();
        setBestProjectsError('Someone else changed the Best Project selection. The list and your selection were reloaded; review them and save again.');
        return;
      }
      if (response.status === 503 && body?.code === 'SCHEMA_MIGRATION_PENDING')
        throw new Error(body.error ?? 'Best Projects are not available yet. An administrator must apply a pending database update.');
      if (!response.ok) throw new Error(body.error ?? `Unable to save Best Projects (HTTP ${response.status}).`);
      if (typeof body.revision === 'string' || typeof body.revision === 'number') setBestProjectsRevision(String(body.revision));
      setBestProjectsMessage('Best Project selections saved and locked.');
      await loadBestProjects();
    } catch (reason) {
      setBestProjectsError(reason instanceof Error ? reason.message : 'Unable to save Best Projects.');
    } finally {
      setBestProjectsSaving(false);
    }
  }

  // Read authoritative team and member records from the coordinator-scoped API.
  useEffect(() => {
    let active = true;
    setLoadingSubmissions(true);
    setLoadError(null);
    fetch(`/api/project-mentor/${encodeURIComponent(year)}/teams`, { credentials: 'include' })
      .then(async response => {
        const body: unknown = await response.json();
        if (!response.ok) {
          const message = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string'
            ? body.error
            : 'Unable to load project teams.';
          throw new Error(message);
        }
        if (typeof body !== 'object' || body === null || !('data' in body) || !Array.isArray(body.data))
          throw new Error('The project teams response was invalid.');

        const responseRows: unknown[] = body.data;
        const normalized = responseRows.flatMap((value): Team[] => {
          if (typeof value !== 'object' || value === null) return [];
          const row = value as Record<string, unknown>;
          const id = row.team_id;
          if ((typeof id !== 'string' && typeof id !== 'number') || !Number.isFinite(Number(id))) return [];
          const assignment = typeof row.assignment === 'object' && row.assignment !== null
            ? row.assignment as Record<string, unknown>
            : null;
          const members = Array.isArray(row.team_members)
            ? row.team_members.flatMap((member): TeamMember[] => {
                if (typeof member !== 'object' || member === null) return [];
                const item = member as Record<string, unknown>;
                if (typeof item.entryNumber !== 'string' || !item.entryNumber.trim()) return [];
                return [{ entryNumber: item.entryNumber, name: typeof item.name === 'string' ? item.name : '' }];
              })
            : [];
          return [{
            id: String(id),
            groupId: typeof row.group_id === 'string' && row.group_id.trim() ? row.group_id : `Team ${id}`,
            members,
            projectTitle: typeof row.project_title === 'string' ? row.project_title : '',
            domain: typeof row.domain === 'string' ? row.domain : '',
            submissionStatus: typeof row.submission_status === 'string' ? row.submission_status : 'Unknown',
            mentorName: typeof assignment?.professor_name === 'string' ? assignment.professor_name : null,
            mentorStatus: typeof assignment?.status === 'string' ? assignment.status : null,
          }];
        });
        if (active) setTeams(normalized);
      })
      .catch(reason => {
        if (active) {
          setTeams([]);
          setLoadError(reason instanceof Error ? reason.message : 'Unable to load project teams.');
        }
      })
      .finally(() => { if (active) setLoadingSubmissions(false); });
    return () => { active = false; };
  }, [year]);

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>{config.portalLabel} · Teams</p>

      {/* Header row */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 28, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>Project teams</h1>
          <p style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>View persisted teams and member rosters for your authorized school and session.</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          {user?.permissions?.includes('MANAGE_PROJECT_TEAMS') && (
            <button type="button" onClick={() => { setBestProjectsOpen(true); setBestProjectsMessage(null); void loadBestProjects(); }}
              style={{ padding: '9px 14px', border: 0, borderRadius: 7, background: config.accentColor, color: 'var(--ds-on-brand)', fontWeight: 700, cursor: 'pointer' }}>
              Best Project
            </button>
          )}
          {/* Year picker */}
          <select name="year" aria-label="Session year" value={year} onChange={e => setYear(e.target.value)}
            style={{ padding: '8px 12px', fontSize: 13, fontWeight: 600, border: `1.5px solid ${config.accentColor}`, borderRadius: 7, background: 'var(--ds-surface)', color: 'var(--ds-brand-text)', outline: 'none', cursor: 'pointer' }}>
            {yearOptions.map(y => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
      </div>

      {bestProjectsOpen && (
        <div role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !bestProjectsSaving) setBestProjectsOpen(false); }}
          style={{ position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15, 23, 42, 0.55)', display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <section role="dialog" aria-modal="true" aria-labelledby="best-project-title" style={{ width: 'min(900px, 100%)', maxHeight: '90vh', overflow: 'auto', background: 'var(--ds-surface)', borderRadius: 12, padding: 24 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 12 }}>
              <div>
                <h2 id="best-project-title" style={{ margin: 0, color: 'var(--ds-text-strong)' }}>Select Best Projects · {year}</h2>
                <p style={{ margin: '6px 0 0', color: 'var(--ds-text-body)', fontSize: 13 }}>Choose from allocated Form-I submissions. Saving replaces and locks the selection set for this session.</p>
              </div>
              <button type="button" onClick={() => setBestProjectsOpen(false)} disabled={bestProjectsSaving} aria-label="Close Best Project selection">Close</button>
            </div>
            {bestProjectsError && <p role="alert" style={{ color: 'var(--ds-error-text)' }}>{bestProjectsError}</p>}
            {bestProjectsMessage && <p role="status" style={{ color: 'var(--ds-success-text)' }}>{bestProjectsMessage}</p>}
            {bestProjectsLoading ? <p role="status">Loading eligible projects…</p> : bestProjects.length === 0 ? (
              <p>No eligible allocated project submissions are available for this session.</p>
            ) : (
              <div style={{ display: 'grid', gap: 10, margin: '16px 0' }}>
                {bestProjects.map(project => {
                  const checked = selectedBestProjects.includes(String(project.team_id));
                  return (
                    <label key={project.team_id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: 14, border: `1px solid var(--ds-border)`, borderRadius: 8, cursor: 'pointer' }}>
                      <input name="input" type="checkbox" checked={checked} onChange={event => setSelectedBestProjects(previous => event.target.checked
                        ? [...previous, String(project.team_id)]
                        : previous.filter(id => id !== String(project.team_id)))} />
                      <span>
                        <strong>{project.project_title || 'Untitled project'}</strong> · {project.group_id || `Team ${project.team_id}`}
                        <br /><span style={{ color: 'var(--ds-text-body)', fontSize: 13 }}>Members: {project.members.map(member => `${member.name} (${member.entry_number})`).join(', ') || '—'}</span>
                        <br /><span style={{ color: 'var(--ds-text-body)', fontSize: 13 }}>Description: {project.description || '—'}</span>
                        <br /><span style={{ color: 'var(--ds-text-body)', fontSize: 13 }}>Allocated mentor: {project.mentor_name || 'Not available'}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10 }}>
              <button type="button" onClick={() => setBestProjectsOpen(false)} disabled={bestProjectsSaving}>Cancel</button>
              <button type="button" onClick={() => void saveBestProjects()} disabled={bestProjectsLoading || bestProjectsSaving || Boolean(bestProjectsError)}
                style={{ padding: '9px 14px', border: 0, borderRadius: 7, background: config.accentColor, color: 'var(--ds-on-brand)', fontWeight: 700, cursor: 'pointer' }}>
                {bestProjectsSaving ? 'Saving…' : 'Save & Lock'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Summary chips: Teams count + Total Submissions (member count) */}
      <div style={{ display: 'flex', gap: 12, marginBottom: 24, flexWrap: 'wrap' }}>
        <div style={{ padding: '12px 18px', borderRadius: 10, background: 'var(--ds-bg)', border: '1px solid ' + 'var(--ds-border)' }}>
          <p style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 3 }}>Teams</p>
          <p style={{ fontSize: 22, fontWeight: 800, color: 'var(--ds-text-strong)', lineHeight: 1 }}>{teams.length}</p>
        </div>
        <div style={{ padding: '12px 18px', borderRadius: 10, background: 'var(--ds-success-soft)', border: '1px solid ' + 'var(--ds-border)' }}>
          <p style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 3 }}>Total Submissions</p>
          <p style={{ fontSize: 22, fontWeight: 800, color: 'var(--ds-success)', lineHeight: 1 }}>{teams.reduce((acc, t) => acc + t.members.length, 0)}</p>
        </div>
      </div>

            {loadingSubmissions ? (
        <div style={{ padding: '48px', textAlign: 'center', color: 'var(--ds-text-body)', fontSize: 14 }}>Loading teams from Form-I submissions…</div>
      ) : loadError ? (
        <div role="alert" style={{ padding: '20px 24px', background: 'var(--ds-error-soft)', border: '1px solid var(--ds-error-border)', borderRadius: 10, color: 'var(--ds-error-strong)' }}>
          {loadError}
        </div>
      ) : teams.length === 0 ? (
        <div style={{ padding: '48px 24px', textAlign: 'center', background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 10 }}>
          <p style={{ fontSize: 15, color: 'var(--ds-text-subtle)' }}>No team submissions found for {year}.</p>
          <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)', marginTop: 6 }}>Students must complete Form-I before teams appear here.</p>
        </div>
      ) : (
        /* Team cards grid */
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 16, alignItems: 'start' }}>
            {teams.map(team => {
            const isOpen = expanded === team.id;
            return (
              <div key={team.id} style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden', boxShadow: isOpen ? '0 4px 16px rgba(0,0,0,0.08)' : 'none', transition: 'box-shadow 150ms' }}>
                {/* Card header — clickable */}
                <div style={{ padding: '18px 20px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 14 }}
                  onClick={() => setExpanded(isOpen ? null : team.id)}
                  role="button" tabIndex={0} aria-expanded={isOpen}
                  onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setExpanded(isOpen ? null : team.id); } }}>
                  <div style={{ width: 40, height: 40, borderRadius: 10, background: `color-mix(in srgb, ${config.accentColor} 9.4%, transparent)`, border: `1.5px solid color-mix(in srgb, ${config.accentColor} 20%, transparent)`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={config.accentColor} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 00-3-3.87M16 3.13a4 4 0 010 7.75"/>
                    </svg>
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 2 }}>{team.groupId}</p>
                    <p style={{ fontSize: 12, color: 'var(--ds-text-body)' }}>{team.members.length} member{team.members.length !== 1 ? 's' : ''}</p>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    <span style={{ fontSize: 11, fontWeight: 600, padding: '3px 10px', borderRadius: 20, background: 'var(--ds-info-soft)', color: 'var(--ds-info-text)' }}>{team.submissionStatus}</span>
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ transform: isOpen ? 'rotate(180deg)' : 'none', transition: 'transform 150ms' }}>
                      <polyline points="6 9 12 15 18 9"/>
                    </svg>
                  </div>
                </div>

                {/* Expanded detail */}
                {isOpen && (
                  <div style={{ borderTop: `1px solid var(--ds-border)`, padding: '16px 20px', background: 'var(--ds-bg)' }}>
                    {team.projectTitle && <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)', marginBottom: 4 }}>{team.projectTitle}</p>}
                    {team.domain && <p style={{ fontSize: 12, color: 'var(--ds-text-body)', marginBottom: 12 }}>Domain: {team.domain}</p>}
                    <p style={{ fontSize: 12, color: 'var(--ds-text-body)', marginBottom: 12 }}>
                      Mentor allocation: {team.mentorStatus ?? 'Not assigned'}{team.mentorName ? ` · ${team.mentorName}` : ''}
                    </p>
                    <p style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 12 }}>Members</p>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 16 }}>
                      {team.members.length === 0 ? (
                        <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)', fontStyle: 'italic' }}>No members.</p>
                      ) : team.members.map((m, mi) => (
                        <div key={`${m.entryNumber}-${mi}`} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--ds-surface)', borderRadius: 7, border: `1px solid var(--ds-border)` }}>
                          <div style={{ width: 28, height: 28, borderRadius: '50%', background: config.accentColor, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                            <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{(m.name || '?').charAt(0)}</span>
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-strong)' }}>{m.name || '—'}</p>
                            <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>{m.entryNumber}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
// ─── Submissions view ─────────────────────────────────────────────────────────
function SubmissionsView({ config, role }: { config: RoleConfig; role: CoordRole }) {
  const { user } = useAuth();
  const yearOptions = coordinatorYearOptions(user, role);
  const isProject = role === 'PROJECT_COORDINATOR';
  interface SubmissionRow {
    id: string;
    entry: string;
    name: string;
    type: string;
    submitted: string | null;
    status: string;
    form2?: { submitted: boolean; certificateUrl: string | null };
    members?: string[];
  }
  interface Form1Submission {
    id: number;
    members?: { entryNumber: string; name?: string | null }[];
    entry_number: string;
    name?: string | null;
    project_title?: string | null;
    team_name?: string | null;
    submitted_at?: string | null;
    submission_status?: string;
  }
  interface InternshipSubmission {
    session_year: number;
    entry_number: string;
    name: string;
    title_of_work?: string | null;
    internship_area?: string | null;
    start_date?: string | null;
    form2_submitted?: boolean;
    has_certificate?: boolean;
  }
  const [rows, setRows] = useState<SubmissionRow[]>([]);
  const [year, setYear] = useState(() => coordinatorDefaultYear(user, role));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    const fetchData = async <T,>(url: string): Promise<T[]> => {
      const response = await fetch(url, { credentials: 'include' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `Unable to load submissions (${response.status}).`);
      return (data.data ?? []) as T[];
    };

    const requests: Promise<SubmissionRow[]> = isProject
      ? fetchData<Form1Submission>(`/api/project-form1/submissions?year=${encodeURIComponent(year)}`)
          .then((form1): SubmissionRow[] => form1.map(item => ({
            id: `form1-${item.id}`,
            entry: item.team_name || item.entry_number,
            name: item.project_title?.trim() || 'Untitled project',
            type: 'Project Form-I',
            submitted: item.submitted_at ?? null,
            status: item.submission_status || 'Submitted',
            members: (item.members ?? []).map(member => {
              const memberName = member.name?.trim();
              return `${member.entryNumber.toUpperCase()}${memberName ? ` (${memberName})` : ''}`;
            }),
          })))
      : fetchData<InternshipSubmission>(`/api/internship-submissions?year=${encodeURIComponent(year)}`)
          .then((items): SubmissionRow[] => items.map(item => ({
            id: `internship-${item.entry_number}-${item.session_year}`,
            entry: item.entry_number,
            name: item.title_of_work?.trim() || item.internship_area?.trim() || 'Internship submission',
            type: 'Internship Form-I',
            submitted: item.start_date ?? null,
            status: 'Submitted',
            form2: {
              submitted: item.form2_submitted === true,
              certificateUrl: item.form2_submitted === true && item.has_certificate === true
                ? `/api/internship-submissions/${encodeURIComponent(String(item.session_year))}/certificate?entry_number=${encodeURIComponent(item.entry_number)}`
                : null,
            },
          })));

    requests
      .then(data => { if (active) setRows(data); })
      .catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load submissions.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [isProject, year]);

  const formatDate = (value: string | null) => value
    ? new Date(value).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

  const STATUS_STYLE: Record<string, { bg: string; color: string }> = {
    Submitted: { bg: 'var(--ds-success-soft)', color: 'var(--ds-success)' },
    Approved:  { bg: 'var(--ds-info-soft)', color: 'var(--ds-info-text)' },
    Pending:   { bg: 'var(--ds-x-bg-fef3c7)', color: 'var(--ds-warning)' },
    Rejected:  { bg: 'var(--ds-error-soft)', color: 'var(--ds-error)' },
  };

  const TYPE_COLOR: Record<string, { bg: string; color: string }> = {
    Form:         { bg: 'var(--ds-info-soft)', color: 'var(--ds-info-text)'  },
    Report:       { bg: 'var(--ds-mode-online-bg)', color: 'var(--ds-success)'  },
    Proposal:     { bg: 'var(--ds-purple-soft)', color: 'var(--ds-purple)'  },
    Presentation: { bg: 'var(--ds-mode-hybrid-bg)', color: 'var(--ds-mode-hybrid-fg)'  },
  };

  const submitted  = rows.filter(r => r.status.toLowerCase() === 'submitted' || r.status.toLowerCase() === 'approved').length;
  const pending    = rows.filter(r => r.status.toLowerCase() === 'pending').length;

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>{config.portalLabel} · Submissions</p>
      <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>Submission Management</h1>
      <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 28 }}>Track and review all {config.short.toLowerCase()} submissions. Approve or reject as needed.</p>

      <PermGate permission={config.permissions.manageSubmissions}>
        <>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
            <label htmlFor="submission-year" style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-body)' }}>Session year</label>
            <select id="submission-year" value={year} onChange={event => setYear(event.target.value)}
              style={{ padding: '7px 10px', border: `1px solid var(--ds-border)`, borderRadius: 6, background: 'var(--ds-surface)', color: 'var(--ds-text-strong)' }}>
              {yearOptions.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </div>
          <div style={{ display: 'flex', gap: 14, marginBottom: 28, flexWrap: 'wrap' }}>
            {[
              { label: 'Total',     value: rows.length, color: 'var(--ds-text-strong)',    bg: 'var(--ds-bg)' },
              { label: 'Submitted', value: submitted,   color: 'var(--ds-success)', bg: 'var(--ds-success-soft)'  },
              { label: 'Pending',   value: pending,     color: 'var(--ds-warning)', bg: 'var(--ds-x-bg-fef3c7)'  },
            ].map(s => (
              <div key={s.label} style={{ padding: '14px 20px', borderRadius: 10, background: s.bg, border: `1px solid var(--ds-border)`, minWidth: 110 }}>
                <p style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 4 }}>{s.label}</p>
                <p style={{ fontSize: 26, fontWeight: 800, color: s.color, lineHeight: 1 }}>{s.value}</p>
              </div>
            ))}
          </div>

          <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 10, overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>{[isProject ? 'Team' : 'Entry No.', 'Submission', 'Type', 'Submitted On', 'Status', 'Action'].map(h => <th key={h} style={thSt}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {loading && <tr><td colSpan={6} style={{ ...tdSt, textAlign: 'center' }}>Loading submissions…</td></tr>}
                {error && <tr><td colSpan={6} style={{ ...tdSt, color: 'var(--ds-error)' }}>{error}</td></tr>}
                {!loading && !error && rows.length === 0 && (
                  <tr><td colSpan={6} style={{ ...tdSt, textAlign: 'center', color: 'var(--ds-text-subtle)' }}>No submissions found for {year}.</td></tr>
                )}
                {!loading && !error && rows.map((row, i) => {
                  const normalizedStatus = row.status.toLowerCase() === 'approved' ? 'Approved' : row.status.toLowerCase() === 'rejected' ? 'Rejected' : row.status.toLowerCase() === 'pending' ? 'Pending' : 'Submitted';
                  const ss = STATUS_STYLE[normalizedStatus] ?? STATUS_STYLE['Submitted'];
                  const tc = TYPE_COLOR[row.type]    ?? { bg: 'var(--ds-surface-subtle)', color: 'var(--ds-text-body)' };
                  return (
                    <tr key={row.id} style={{ borderBottom: `1px solid var(--ds-border)` }}
                      onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-surface-muted)'}
                      onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                      <td style={{ ...tdSt, fontWeight: 600 }}>
                        {row.entry}
                        {row.members?.map(line => (
                          <div key={line} style={{ fontSize: 12, fontWeight: 400, color: 'var(--ds-text-body)' }}>{line}</div>
                        ))}
                      </td>
                      <td style={tdSt}>{row.name}</td>
                      <td style={tdSt}><span style={{ fontSize: 12, fontWeight: 600, padding: '2px 10px', borderRadius: 20, background: tc.bg, color: tc.color }}>{row.type}</span></td>
                      <td style={{ ...tdSt, color: 'var(--ds-text-body)' }}>{formatDate(row.submitted)}</td>
                      <td style={tdSt}><span style={{ fontSize: 12, fontWeight: 600, padding: '2px 10px', borderRadius: 20, background: ss.bg, color: ss.color }}>{normalizedStatus}</span></td>
                      <td style={tdSt}>
                        {row.form2 ? (
                          <span style={{ fontSize: 12, color: 'var(--ds-text-body)' }}>
                            Form-II: {row.form2.submitted ? 'Submitted' : 'Not submitted'}
                            {row.form2.certificateUrl && <> · <a href={row.form2.certificateUrl} style={{ color: 'var(--ds-brand-text)' }}>Certificate</a></>}
                          </span>
                        ) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      </PermGate>
    </div>
  );
}

// ─── CSV download ─────────────────────────────────────────────────────────────
function CoordinatorCsvDownload({ action, isProject, year, accentColor }: {
  action: 'attendance' | 'marksheet'; isProject: boolean; year: string; accentColor: string;
}) {
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function download() {
    setLoading(true);
    setMessage(null);
    setError(null);
    try {
      const type = isProject ? 'project' : 'internship';
      const response = await fetch(`/api/${type}-${action}?year=${encodeURIComponent(year)}`, { credentials: 'include' });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : `Download failed (HTTP ${response.status}).`);
      }
      const count = response.headers.get('X-Export-Row-Count');
      if (count === null || !/^\d+$/.test(count)) throw new Error('The server returned an invalid CSV response.');
      if (Number(count) === 0) {
        setMessage('No records are available for this session year.');
        return;
      }
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = objectUrl;
      link.download = `${type}-${action}-${year}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
      setMessage(`${action === 'attendance' ? 'Attendance' : 'Marksheet'} CSV downloaded.`);
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : 'CSV download failed.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div>
      <button type="button" onClick={download} disabled={loading}
        style={{ padding: '9px 18px', border: 'none', borderRadius: 7, background: accentColor, color: 'var(--ds-on-brand)', fontSize: 13, fontWeight: 700, cursor: loading ? 'wait' : 'pointer', opacity: loading ? 0.7 : 1 }}>
        {loading ? 'Preparing CSV…' : `Download ${action === 'attendance' ? 'Attendance' : 'Marksheet'} CSV`}
      </button>
      {message && <p role="status" style={{ margin: '8px 0 0', color: 'var(--ds-text-body)', fontSize: 12 }}>{message}</p>}
      {error && <p role="alert" style={{ margin: '8px 0 0', color: 'var(--ds-error-text)', fontSize: 12 }}>{error}</p>}
    </div>
  );
}

// ─── Notifications view ───────────────────────────────────────────────────────
function NotificationsView({ onUnreadChange, accentColor }: { onUnreadChange: (n: number) => void; accentColor: string }) {
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter]   = useState<'all' | 'unread'>('all');

  const fetchNotifs = useCallback(async () => {
    setLoading(true);
    try {
      const res  = await fetch('/api/professor/notifications', { credentials: 'include' });
      const data = await res.json();
      const list: Notification[] = data.data ?? [];
      setNotifications(list);
      onUnreadChange(list.filter(n => !n.is_read).length);
    } catch { /* empty state */ }
    finally { setLoading(false); }
  }, [onUnreadChange]);

  useEffect(() => { fetchNotifs(); }, [fetchNotifs]);

  async function markRead(id: number) {
    await fetch(`/api/professor/notifications/${id}/read`, { method: 'PATCH', credentials: 'include' });
    setNotifications(prev => prev.map(n => n.id === id ? { ...n, is_read: true } : n));
    onUnreadChange(notifications.filter(n => !n.is_read && n.id !== id).length);
  }

  const displayed = filter === 'unread' ? notifications.filter(n => !n.is_read) : notifications;

  function fmtTime(d: string) {
    try { return new Date(d).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
    catch { return d; }
  }

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>Notifications</p>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 28 }}>
        <div>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>Notifications</h1>
          <p style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>Role assignments, schedule alerts, and faculty announcements.</p>
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 4, alignItems: 'center' }}>
          <AnnouncementComposer accentColor={accentColor} onPublished={() => { void fetchNotifs(); }} />
          {(['all', 'unread'] as const).map(f => (
            <button key={f} type="button" onClick={() => setFilter(f)}
              style={{ padding: '6px 16px', fontSize: 13, fontWeight: 600, borderRadius: 20, cursor: 'pointer', background: filter === f ? accentColor : 'var(--ds-bg)', color: filter === f ? 'var(--ds-on-brand)' : 'var(--ds-text-body)', border: filter === f ? 'none' : `1px solid var(--ds-border)` }}>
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
          {displayed.map(n => (
            <div key={n.id} style={{ background: n.is_read ? 'var(--ds-surface)' : 'var(--ds-x-bg-fefce8)', border: `1px solid ${n.is_read ? 'var(--ds-border)' : 'var(--ds-warning-border)'}`, borderLeft: `4px solid ${n.is_read ? 'var(--ds-border-strong)' : 'var(--ds-gold)'}`, borderRadius: 8, padding: '16px 20px', display: 'flex', gap: 16, alignItems: 'flex-start' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' }}>
                  <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)' }}>{n.title}</p>
                  {!n.is_read && <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--ds-brand)', display: 'inline-block' }} />}
                </div>
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.6, marginBottom: 6 }}>{n.message}</p>
                {n.notification_type === 'ANNOUNCEMENT' && n.sender_name && (
                  <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', marginBottom: 6 }}>From {n.sender_name}</p>
                )}
                <PanelNotificationActions notification={n} accentColor={accentColor} />
                <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)' }}>{fmtTime(n.created_at)}</p>
              </div>
              {!n.is_read && (
                <button type="button" onClick={() => markRead(n.id)}
                  style={{ fontSize: 12, fontWeight: 500, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap' }}
                  onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                  onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}>
                  Mark read
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function InternshipCoordinatorDashboard() {
  const navigate         = useNavigate();
  const { logout, user } = useAuth();
  const [view, setView]   = useState<CoordView>('home');
  const [unread, setUnread] = useState(0);

  const activeRole = (user?.roles ?? []).find(
    r => r === 'INTERNSHIP_COORDINATOR' || r === 'PROJECT_COORDINATOR'
  ) as CoordRole | undefined;
  const role   = activeRole ?? 'INTERNSHIP_COORDINATOR';
  const config = ROLE_CONFIG[role];
  const [internshipFormWindows, setInternshipFormWindows] = useState<{ form1: InternshipFormWindow[]; form2: InternshipFormWindow[] }>({ form1: [], form2: [] });
  const [formsLoading, setFormsLoading] = useState(false);
  const [formsError, setFormsError] = useState<string | null>(null);
  const refreshInternshipFormWindows = useCallback(async () => {
    const workflowLabel = role === 'PROJECT_COORDINATOR' ? 'Project' : 'Internship';
    if (role !== 'INTERNSHIP_COORDINATOR' && role !== 'PROJECT_COORDINATOR') return;
    setFormsLoading(true);
    setFormsError(null);
    try {
      const response = await fetch(role === 'PROJECT_COORDINATOR' ? '/api/project-form/windows' : '/api/submission-window/internship', { credentials: 'include' });
      const text = await response.text();
      let data: { error?: string; data?: unknown } = {};
      try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      const forms = (data.data ?? {}) as { form1?: InternshipFormWindow[]; form2?: InternshipFormWindow[] };
      setInternshipFormWindows({ form1: forms.form1 ?? [], form2: forms.form2 ?? [] });
    } catch (err: unknown) {
      setFormsError(err instanceof Error ? err.message : `Failed to load existing ${workflowLabel} forms.`);
    } finally {
      setFormsLoading(false);
    }
  }, [role]);

  useEffect(() => {
    void refreshInternshipFormWindows();
  }, [refreshInternshipFormWindows]);

  async function handleSignOut() {
    await logout();
    navigate('/', { replace: true });
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--ds-bg)', overflow: 'hidden' }}>
      <Header onSignOut={handleSignOut} config={config} unread={unread} onBellClick={() => setView('notifications')} />
      <div style={{ height: 3, background: `linear-gradient(90deg, ${config.accentColor} 0%, var(--ds-gold) 55%, transparent 100%)`, flexShrink: 0 }} />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar active={view} onChange={setView} config={config} unread={unread} role={role} />
        <main tabIndex={0} style={{ flex: 1, overflowY: 'auto' }}>
          {view === 'home'          && <HomeView        config={config} role={role} />}
          {view === 'workflow'      && <WorkflowView    config={config} role={role} internshipFormWindows={internshipFormWindows} setInternshipFormWindows={setInternshipFormWindows} formsLoading={formsLoading} formsError={formsError} refreshInternshipFormWindows={refreshInternshipFormWindows} />}
          {view === 'teams'         && <TeamsView       config={config} />}
          {view === 'submissions'   && <SubmissionsView config={config} role={role} />}
          {view === 'notifications' && <NotificationsView onUnreadChange={setUnread} accentColor={config.accentColor} />}
          {view === 'profile'       && <FacultyProfileView accentColor={config.accentColor} />}
        </main>
      </div>
    </div>
  );
}
