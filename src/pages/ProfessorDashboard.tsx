import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { ThemeToggle } from '@/components/ThemeToggle';
import { PanelNotificationActions } from '@/components/PanelNotificationActions';
import { ProfessorNotificationsView } from '@/components/ProfessorNotificationsView';
import { FacultyProjectMentorView } from '@/components/ProjectMentorViews';
import mountainSvg from '../assets/sidebar-mountain-light.svg';

// ─── Palette ──────────────────────────────────────────────────────────────────
const C = {
  navy:         'var(--ds-navy-bg)',
  maroon:       'var(--ds-brand)',
  maroonLight:  'var(--ds-brand-strong)',
  maroonMid:    'var(--ds-brand-hover)',
  gold:         'var(--ds-gold)',
  goldLight:    'var(--ds-gold-light)',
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

type View = 'home' | 'internship' | 'project-mentors' | 'notifications' | 'profile';

interface Props { _unused?: never }

const NAV: { id: View; label: string; icon: React.ReactNode }[] = [
  {
    id: 'home', label: 'Home',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 9l9-7 9 7v11a2 2 0 01-2 2H5a2 2 0 01-2-2z"/><polyline points="9 22 9 12 15 12 15 22"/></svg>,
  },
  {
    id: 'internship', label: 'Internship',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/></svg>,
  },
  {
    id: 'project-mentors', label: 'Project Mentoring',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20v-6m0 0l-4 4m4-4l4 4M5 10a7 7 0 0114 0M3 10a9 9 0 0118 0"/></svg>,
  },
  {
    id: 'notifications', label: 'Notifications',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M10 21h4"/></svg>,
  },
  {
    id: 'profile', label: 'My Profile',
    icon: <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>,
  },
];

// ─── Sidebar ──────────────────────────────────────────────────────────────────
function Sidebar({ active, onChange, unreadCount }: { active: View; onChange: (v: View) => void; unreadCount: number }) {
  return (
    <aside style={{
      width: 187, flexShrink: 0,
      background: 'var(--ds-navy-bg)',
      display: 'flex', flexDirection: 'column',
      height: '100%',
    }}>
      {/* Sidebar header */}
      <div style={{
        padding: '20px 20px 16px',
        borderBottom: 'rgba(255,255,255,0.1) solid 1px',
      }}>
        <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-gold)', marginBottom: 3 }}>
          Faculty Portal
        </p>
        <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.72)' }}>SMVDU Setu</p>
      </div>

      {/* Nav items */}
      <nav style={{ flex: 1, padding: '12px 0', overflowY: 'auto' }}>
        {NAV.map(({ id, label, icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              onClick={() => onChange(id)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10,
                width: '100%', padding: '10px 20px', textAlign: 'left',
                background: isActive ? 'rgba(255,255,255,0.10)' : 'none',
                border: 'none',
                borderLeft: isActive ? `3px solid var(--ds-gold)` : '3px solid transparent',
                color: isActive ? 'var(--ds-on-brand)' : C.sidebarText,
                fontSize: 13, fontWeight: isActive ? 600 : 400,
                cursor: 'pointer',
                transition: 'background 120ms, color 120ms',
              }}
              onMouseEnter={e => { if (!isActive) e.currentTarget.style.background = 'rgba(255,255,255,0.06)'; }}
              onMouseLeave={e => { if (!isActive) e.currentTarget.style.background = 'none'; }}
            >
              <span style={{ color: isActive ? 'var(--ds-gold)' : C.sidebarText, flexShrink: 0 }}>{icon}</span>
              {label}
            </button>
          );
        })}
      </nav>

      {/* Mountain image */}
      <div style={{ flexShrink: 0, overflow: 'hidden', padding: '16px 0' }}>
        <img
          src={mountainSvg}
          alt=""
          width={800}
          height={1200}
          decoding="async"
          style={{ width: '60%', height: 'auto', display: 'block', objectFit: 'cover', margin: '0 auto', opacity: 0.6 }}
        />
      </div>
    </aside>
  );
}

// ─── Header ───────────────────────────────────────────────────────────────────
interface DbNotif {
  id: number;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
  attachment_id: number | string | null;
  attachment_file_name: string | null;
  panel_kind: 'PROJECT' | 'INTERNSHIP' | null;
  panel_year: string | null;
}

function Header({ onSignOut, onBellClick, onProfileClick, unreadCount }: {
  onSignOut: () => void;
  onBellClick: () => void;
  onProfileClick: () => void;
  unreadCount: number;
}) {
  const { user }  = useAuth();
  const [menuOpen,   setMenuOpen]   = useState(false);
  const [notifOpen,  setNotifOpen]  = useState(false);
  const [notifs,     setNotifs]     = useState<DbNotif[]>([]);
  const [notifLoading, setNotifLoading] = useState(false);

  const displayName    = user?.name ?? 'Faculty';
  const displayInitial = displayName.split(' ').map((w: string) => w[0]).slice(0, 2).join('').toUpperCase();

  // Fetch on first open
  const loadNotifs = useCallback(async () => {
    if (notifLoading) return;
    setNotifLoading(true);
    try {
      const res  = await fetch('/api/professor/notifications', { credentials: 'include' });
      const data = await res.json();
      setNotifs((data.data ?? []).slice(0, 5));
    } catch { /* silent */ }
    finally { setNotifLoading(false); }
  }, [notifLoading]);

  function toggleNotif() {
    const opening = !notifOpen;
    setNotifOpen(opening);
    setMenuOpen(false);
    if (opening) loadNotifs();
  }

  function fmtTime(d: string) {
    try {
      const diff = Date.now() - new Date(d).getTime();
      if (diff < 3600000)  return `${Math.max(1, Math.floor(diff / 60000))} min ago`;
      if (diff < 86400000) return `${Math.floor(diff / 3600000)} hr ago`;
      return new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
    } catch { return ''; }
  }

  return (
    <header style={{
      background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)`,
      height: 60, display: 'flex', alignItems: 'center',
      padding: '0 28px', justifyContent: 'space-between', flexShrink: 0,
    }}>
      {/* Brand */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <span style={{ color: 'var(--ds-on-brand)', fontSize: 15, fontWeight: 700 }}>S</span>
        </div>
        <div>
          <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>SMVDU Setu</p>
          <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>Faculty Portal</p>
        </div>
      </div>

      {/* Right controls */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>

        <ThemeToggle />

        {/* 🔔 Notification bell — real DB */}
        <div style={{ position: 'relative' }}>
          <button
            type="button"
            aria-label="Notifications"
            onClick={toggleNotif}
            style={{ width: 36, height: 36, borderRadius: '50%', background: 'none', border: `1px solid var(--ds-border)`, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'var(--ds-text-body)', position: 'relative' }}
            onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 01-3.46 0"/>
            </svg>
            {unreadCount > 0 && (
              <span style={{ position: 'absolute', top: 4, right: 4, minWidth: 16, height: 16, borderRadius: 8, background: 'var(--ds-brand)', border: '1.5px solid var(--ds-surface)', color: 'var(--ds-on-brand)', fontSize: 9, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 3px' }}>
                {unreadCount > 9 ? '9+' : unreadCount}
              </span>
            )}
          </button>

          {notifOpen && (
            <div style={{ position: 'absolute', top: 'calc(100% + 8px)', right: 0, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 8, boxShadow: '0 4px 20px rgba(0,0,0,0.10)', width: 320, zIndex: 200, overflow: 'hidden' }}>
              <div style={{ padding: '12px 16px 10px', borderBottom: `1px solid var(--ds-border)`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)' }}>Notifications</p>
                <button type="button" onClick={() => { setNotifOpen(false); onBellClick(); }}
                  style={{ fontSize: 11, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600 }}>
                  View all
                </button>
              </div>
              {notifLoading ? (
                <div style={{ padding: '20px', textAlign: 'center', color: 'var(--ds-text-subtle)', fontSize: 13 }}>Loading…</div>
              ) : notifs.length === 0 ? (
                <div style={{ padding: '20px', textAlign: 'center', color: 'var(--ds-text-subtle)', fontSize: 13 }}>No notifications yet.</div>
              ) : notifs.map((n, i) => (
                <div key={n.id} style={{ padding: '11px 16px', borderBottom: i < notifs.length - 1 ? `1px solid var(--ds-border)` : 'none', display: 'flex', gap: 10, alignItems: 'flex-start', background: n.is_read ? 'transparent' : 'var(--ds-x-bg-fefce8)' }}>
                  <div style={{ width: 7, height: 7, borderRadius: '50%', background: n.is_read ? 'var(--ds-border-strong)' : 'var(--ds-brand)', marginTop: 5, flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <p style={{ fontSize: 12, fontWeight: n.is_read ? 400 : 600, color: 'var(--ds-text-strong)', lineHeight: 1.5 }}>{n.title}</p>
                    <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', marginTop: 2 }}>{fmtTime(n.created_at)}</p>
                    <PanelNotificationActions notification={n} accentColor={C.maroon} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Profile menu */}
        <div style={{ position: 'relative' }}>
          <button
            onClick={() => { setMenuOpen(v => !v); setNotifOpen(false); }}
            style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'none', border: `1px solid var(--ds-border)`, borderRadius: 99, padding: '4px 12px 4px 5px', cursor: 'pointer' }}
            onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
            onMouseLeave={e => e.currentTarget.style.background = 'none'}
          >
            <div style={{ width: 28, height: 28, borderRadius: '50%', background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{displayInitial}</span>
            </div>
            <div style={{ textAlign: 'left' }}>
              <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-strong)', lineHeight: 1.1 }}>{displayName}</p>
              <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)' }}>{user?.professorId ?? ''}</p>
            </div>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>

          {menuOpen && (
            <div style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.10)', minWidth: 160, overflow: 'hidden', zIndex: 200 }}>
              <button onClick={() => { setMenuOpen(false); onProfileClick(); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px', fontSize: 13, color: 'var(--ds-text-strong)', background: 'none', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}>My Profile</button>
              <div style={{ borderTop: `1px solid var(--ds-border)` }} />
              <button onClick={onSignOut} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '9px 14px', fontSize: 13, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-error-soft)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}>Sign Out</button>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}

// ─── Profile view ─────────────────────────────────────────────────────────────
function ProfileView() {
  const { user } = useAuth();
  const [domains, setDomains] = useState<string[]>([]);
  const [domainsError, setDomainsError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/faculty/profile', { credentials: 'include' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Unable to load faculty domains.');
        return data;
      })
      .then(data => {
        if (active) {
          setDomains(String(data.domains ?? '').split(',').map((domain: string) => domain.trim()).filter(Boolean));
        }
      })
      .catch(reason => {
        if (active) setDomainsError(reason instanceof Error ? reason.message : 'Unable to load faculty domains.');
      });
    return () => { active = false; };
  }, []);

  // Role awareness — show current assigned roles
  const roles = user?.roles ?? [];
  const ROLE_LABELS: Record<string, string> = {
    HOD:                    'Head of Department',
    INTERNSHIP_COORDINATOR: 'Internship Coordinator',
    PROJECT_COORDINATOR:    'Project Coordinator',
  };

  const lblSt: React.CSSProperties = {
    display: 'block', fontSize: 11, fontWeight: 700,
    color: 'var(--ds-text-subtle)', marginBottom: 6,
    textTransform: 'uppercase', letterSpacing: '0.08em',
  };

  return (
    <div style={{ padding: '40px clamp(18px, 4vw, 48px)', width: '100%', boxSizing: 'border-box' }}>
      <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>
        Faculty Portal · Profile
      </p>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 32 }}>
        <div>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>My Profile</h1>
          <p style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>Your personal details and role information.</p>
        </div>
      </div>

      {/* Identity card — read-only */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, overflow: 'hidden', marginBottom: 24 }}>
        <div style={{ background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, var(--ds-brand) 100%)`, padding: '28px 32px', display: 'flex', alignItems: 'center', gap: 20 }}>
          <div style={{ width: 60, height: 60, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: `2px solid var(--ds-gold)`, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
            <span style={{ fontSize: 24, fontWeight: 800, color: 'var(--ds-gold)' }}>
              {(user?.name ?? 'F').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase()}
            </span>
          </div>
          <div>
            <p style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-on-brand)', marginBottom: 2 }}>{user?.name ?? '—'}</p>
            <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.7)' }}>{user?.school ?? '—'}</p>
          </div>
        </div>
        <div style={{ padding: '18px 32px', display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 0, background: 'var(--ds-bg)' }}>
          {[
            { label: 'Faculty ID',   value: user?.professorId ?? '—' },
            { label: 'School',       value: (user?.school ?? '—').split(' ').slice(-2).join(' ') },
            { label: 'Status',       value: 'Active', green: true },
          ].map((item, i, arr) => (
            <div key={item.label} style={{ paddingLeft: i === 0 ? 0 : 24, paddingRight: i === arr.length-1 ? 0 : 24, borderLeft: i > 0 ? `1px solid var(--ds-border)` : 'none' }}>
              <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{item.label}</p>
              <p style={{ fontSize: 14, color: item.green ? 'var(--ds-success-text)' : C.text, fontWeight: 600 }}>{item.value}</p>
            </div>
          ))}
        </div>
      </div>

      {/* The current profile API is read-only and does not persist contact edits. */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, padding: '24px 32px', marginBottom: 24 }}>
        <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 20 }}>Contact & Schedule · Read-only</p>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div>
            <span style={lblSt}>College Email</span>
            <p style={{ fontSize: 14, color: 'var(--ds-text-strong)', margin: 0 }}>{user?.email || 'Not available'}</p>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div>
              <span style={lblSt}>Phone Number</span>
              <p style={{ fontSize: 14, color: 'var(--ds-text-body)', margin: 0 }}>Not available in profile data</p>
            </div>
            <div>
              <span style={lblSt}>Office Hours</span>
              <p style={{ fontSize: 14, color: 'var(--ds-text-body)', margin: 0 }}>Not available in profile data</p>
            </div>
          </div>
        </div>
      </div>

      {/* Role awareness */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, padding: '24px 32px' }}>
        <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 16 }}>Assigned Roles</p>
        {roles.length === 0 ? (
          <div style={{ padding: '16px 18px', background: 'var(--ds-bg)', border: `1px solid var(--ds-border-strong)`, borderRadius: 8 }}>
            <p style={{ fontSize: 14, color: 'var(--ds-text-subtle)' }}>No special roles assigned. You have regular faculty access.</p>
            <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)', marginTop: 4 }}>If you are assigned a new role (e.g. HOD or Coordinator), sign out and sign back in — your dashboard will update automatically.</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            {roles.map(r => (
              <div key={r} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 16px', borderRadius: 10, background: 'var(--ds-info-soft)', border: '1px solid var(--ds-info-border)' }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--ds-info-text)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-info-text)' }}>{ROLE_LABELS[r] ?? r}</p>
              </div>
            ))}
          </div>
        )}
        <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 12, padding: '24px 32px', marginTop: 24 }}>
          <p style={{ fontSize: 13, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 16 }}>Domains</p>
          {domainsError && <p role="alert" style={{ color: 'var(--ds-error-text)', fontSize: 13 }}>{domainsError}</p>}
          {!domainsError && domains.length === 0 && <p style={{ color: 'var(--ds-text-subtle)', fontSize: 14 }}>No domains are listed for this faculty member.</p>}
          {domains.length > 0 && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9 }}>
              {domains.map(domain => <span key={domain} style={{ padding: '7px 12px', borderRadius: 20, color: 'var(--ds-brand-text)', background: 'var(--ds-x-bg-fdf2f5)', border: '1px solid var(--ds-x-bd-e8b4c3)', fontSize: 13, fontWeight: 600 }}>{domain}</span>)}
            </div>
          )}
        </div>
        <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)', marginTop: 14 }}>
          Role changes take effect on next login. Current session roles: <strong>{roles.length === 0 ? 'None (Regular Faculty)' : roles.join(', ')}</strong>
        </p>
      </div>
    </div>
  );
}

// ─── Placeholder ──────────────────────────────────────────────────────────────
function PlaceholderView({ label }: { label: string }) {
  return (
    <div style={{ padding: '48px 40px' }}>
      <p style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 8 }}>{label}</p>
      <p style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>This section is coming soon.</p>
    </div>
  );
}

// ─── Home view ────────────────────────────────────────────────────────────────
function HomeView() {
  const { user } = useAuth();
  const [facultyProfile, setFacultyProfile] = useState<{
    professorId: string;
    designation: string;
    status: string;
  } | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);

  useEffect(() => {
    async function fetchProfile() {
      try {
        const res = await fetch('/api/faculty/profile', { credentials: 'include' });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error ?? 'Unable to load faculty profile.');
        setFacultyProfile({
          professorId: data.professorId,
          designation: data.designation,
          status: data.status,
        });
      } catch (err) {
        setProfileError(err instanceof Error ? err.message : 'Unable to load faculty profile.');
      }
    }
    void fetchProfile();
  }, [user?.professorId]);

  return (
    <div style={{ padding: '40px 48px', maxWidth: '100%' }}>

      {/* Welcome banner */}
      <div style={{ marginBottom: 36 }}>
        <p style={{
          fontSize: 11, fontWeight: 700, letterSpacing: '0.16em',
          textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10,
        }}>
          Faculty Portal · SMVDU Setu
        </p>
        <h1 style={{ fontSize: 32, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6, lineHeight: 1.2 }}>
          Welcome, {user?.name ?? 'Faculty'}!
        </h1>
        <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
          Manage your internships, projects, and student mentoring from one place.
        </p>
      </div>

      {/* Department card — full width */}
      <div style={{
        background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
        borderRadius: 12, overflow: 'hidden', marginBottom: 32,
        borderTop: `3px solid var(--ds-brand)`,
      }}>
        {/* Visual header band */}
        <div style={{
          background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, var(--ds-brand) 100%)`,
          padding: '36px 40px 32px',
          position: 'relative', overflow: 'hidden',
        }}>
          {/* Decorative circles */}
          <div style={{ position: 'absolute', top: -30, right: -30, width: 200, height: 200, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
          <div style={{ position: 'absolute', bottom: -20, right: 120, width: 120, height: 120, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
          <div style={{ position: 'absolute', top: 20, right: 80, width: 80, height: 80, borderRadius: '50%', background: `rgba(227,168,51,0.15)` }} />

          <div style={{ position: 'relative', zIndex: 1 }}>
            {/* SMVDU crest mark */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 22 }}>
              <div style={{
                width: 52, height: 52, borderRadius: '50%',
                background: 'rgba(255,255,255,0.12)',
                border: `2px solid var(--ds-gold)`,
                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
              }}>
                <span style={{ fontSize: 22, fontWeight: 800, color: 'var(--ds-gold)' }}>S</span>
              </div>
              <div>
                <p style={{ fontSize: 20, fontWeight: 700, color: 'var(--ds-on-brand)', lineHeight: 1.2 }}>
                  Shri Mata Vaishno Devi University
                </p>
                <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.55)', letterSpacing: '0.08em' }}>
                  Katra, Jammu &amp; Kashmir · Est. 1999
                </p>
              </div>
            </div>

            <div style={{ width: 40, height: 2, background: 'var(--ds-gold)', marginBottom: 16 }} />

            <p style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-on-brand)', marginBottom: 4 }}>
              {user?.school ?? '—'}
            </p>
          </div>
        </div>

        {/* Faculty detail strip — evenly spread across full width */}
        <div style={{
          padding: '22px 40px',
          display: 'grid',
          gridTemplateColumns: 'repeat(3, 1fr)',
          gap: 0,
          borderTop: `1px solid var(--ds-border)`,
          background: 'var(--ds-bg)',
        }}>
          {[
            { label: 'Faculty ID',   value: facultyProfile?.professorId || user?.professorId || '—' },
            { label: 'Designation',  value: facultyProfile?.designation || '—' },
            { label: 'Status',       value: facultyProfile?.status || '—', green: Boolean(facultyProfile?.status) },
          ].map((item, i, arr) => (
            <div key={item.label} style={{
              paddingLeft: i === 0 ? 0 : 32,
              paddingRight: i === arr.length - 1 ? 0 : 32,
              borderLeft: i > 0 ? `1px solid var(--ds-border)` : 'none',
            }}>
              <p style={{ fontSize: 11, color: 'var(--ds-text-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 4 }}>{item.label}</p>
              <p style={{ fontSize: 15, color: item.green ? 'var(--ds-success-text)' : C.text, fontWeight: 600 }}>{item.value}</p>
            </div>
          ))}
        </div>
        {profileError && <p role="alert" style={{ padding: '10px 40px', color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)' }}>{profileError}</p>}
      </div>

    </div>
  );
}

// ─── Panel algorithm (TypeScript port of Python assign_internship_panels) ────
// ─── Internship view ─────────────────────────────────────────────────────────

const EMPTY_OPP_FORM = {
  professor_id: '', mentor_name: '', designation: '', school: '',
  internship_area: '', internship_title: '',
  lab_assistant_name: '', lab_school: '',
  time_period: '', mode: 'OFFLINE',
};

interface MyOpportunity {
  professor_id: string;
  mentor_name: string;
  designation: string;
  school: string;
  internship_area: string;
  internship_title: string;
  time_period: string;
  mode: string;
}

function InternshipView() {
  const { user } = useAuth();

  // ── Create Opportunity overlay ──
  const [showOverlay, setShowOverlay]     = useState(false);
  const [oppForm, setOppForm]             = useState({ ...EMPTY_OPP_FORM });
  const [saving, setSaving]               = useState(false);
  const [saveError, setSaveError]         = useState<string | null>(null);
  const [saveSuccess, setSaveSuccess]     = useState(false);

  // ── Manage My Internship overlay ──
  const [showManageOverlay, setShowManageOverlay] = useState(false);
  const [myOpp, setMyOpp]                         = useState<MyOpportunity | null | 'none'>('none');
  const [myOppLoading, setMyOppLoading]           = useState(false);
  const [myOppError, setMyOppError]               = useState<string | null>(null);

  // ── Manage My Internship overlay handlers ──
  async function openManageOverlay() {
    setShowManageOverlay(true);
    setMyOppLoading(true);
    setMyOppError(null);
    try {
      const res  = await fetch('/api/faculty/internship-opportunity', { credentials: 'include' });
      const text = await res.text();
      const data = text ? JSON.parse(text) : {};
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setMyOpp(data.data ?? null);
    } catch (error: unknown) {
      setMyOppError(error instanceof Error ? error.message : 'Unable to load your opportunity.');
    } finally {
      setMyOppLoading(false);
    }
  }

  // Pre-fill professor_id and name from auth when opening overlay
  function openOverlay() {
    setOppForm({
      ...EMPTY_OPP_FORM,
      professor_id: user?.professorId ?? '',
      mentor_name:  user?.name        ?? '',
      school:       user?.school      ?? '',
    });
    setSaveError(null);
    setSaveSuccess(false);
    setShowOverlay(true);
  }

  async function handleCreateOpportunity(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveError(null);
    try {
      const res = await fetch('/api/opportunity', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(oppForm),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Failed to save.');
      setSaveSuccess(true);
      setTimeout(() => { setShowOverlay(false); setSaveSuccess(false); }, 1200);
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : 'Failed to save.');
    } finally {
      setSaving(false);
    }
  }

  // shared input style
  const inp: React.CSSProperties = {
    width: '100%', padding: '9px 12px', fontSize: 14,
    border: `1px solid var(--ds-border)`, borderRadius: 6,
    background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none',
    boxSizing: 'border-box',
  };

  return (
    <div style={{ padding: '48px 60px', maxWidth: '100%' }}>

      {/* ── Heading (unchanged) ── */}
      <div style={{ marginBottom: 36 }}>
        <p style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 10 }}>
          Faculty Portal · Internship
        </p>
        <h1 style={{ fontSize: 36, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 8, lineHeight: 1.2 }}>
          Internship Opportunities
        </h1>
        <p style={{ fontSize: 16, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
          Create, publish, and manage internship opportunities for students.
        </p>
      </div>

      {/* ── Action buttons card ── */}
      <div style={{
        background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, var(--ds-brand) 100%)`,
        borderRadius: 14, padding: '28px 32px', marginBottom: 36,
        display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'center',
      }}>
        {[
          { label: 'Create Opportunity',   primary: false, onClick: openOverlay },
          { label: 'Manage My Internship', primary: false, onClick: openManageOverlay },
        ].map(btn => (
          <button
            key={btn.label}
            type="button"
            onClick={btn.onClick}
            style={{
              padding: '12px 24px', fontSize: 15, fontWeight: 600,
              borderRadius: 8, cursor: 'pointer', transition: 'all 150ms',
              background: btn.primary ? 'var(--ds-surface)' : 'rgba(255,255,255,0.12)',
              color: btn.primary ? 'var(--ds-brand-text)' : 'var(--ds-on-brand)',
              border: btn.primary ? 'none' : '1.5px solid rgba(255,255,255,0.35)',
            }}
            onMouseEnter={e => {
              e.currentTarget.style.background = btn.primary ? 'var(--ds-x-bg-f3f4f6)' : 'rgba(255,255,255,0.22)';
            }}
            onMouseLeave={e => {
              e.currentTarget.style.background = btn.primary ? 'var(--ds-surface)' : 'rgba(255,255,255,0.12)';
            }}
          >
            {btn.label}
          </button>
        ))}
      </div>

      {/* ── Create Opportunity overlay ── */}
      {showOverlay && (
        <div
          style={{
            position: 'absolute', inset: 0,
            background: 'rgba(15,23,42,0.55)',
            display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
            zIndex: 200, padding: '40px 24px', overflowY: 'auto',
          }}
          onClick={() => setShowOverlay(false)}
        >
          <div
            style={{
              background: 'var(--ds-surface)', borderRadius: 14, width: '100%', maxWidth: 640,
              boxShadow: '0 16px 60px rgba(0,0,0,0.25)', overflow: 'hidden',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Overlay header */}
            <div style={{
              background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-brand) 100%)`,
              padding: '20px 28px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            }}>
              <div>
                <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-on-brand)', margin: 0 }}>Create Opportunity</p>
                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.65)', marginTop: 3 }}>Fill in the details to post a new internship opportunity</p>
              </div>
              <button type="button" onClick={() => setShowOverlay(false)}
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 6, cursor: 'pointer', padding: '6px 8px', color: 'var(--ds-on-brand)', display: 'flex', alignItems: 'center' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>

            {/* Form */}
            <form onSubmit={handleCreateOpportunity} style={{ padding: '28px', display: 'flex', flexDirection: 'column', gap: 18 }}>

              {/* Row 1 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="professordashboard-professor-id" style={labelStyle}>Professor ID *</label>
                  <input id="professordashboard-professor-id" name="professor-id" required value={oppForm.professor_id} onChange={e => setOppForm(p => ({ ...p, professor_id: e.target.value }))} placeholder="e.g. CSE006" style={inp} />
                </div>
                <div>
                  <label htmlFor="professordashboard-name" style={labelStyle}>Name *</label>
                  <input id="professordashboard-name" name="name" required value={oppForm.mentor_name} onChange={e => setOppForm(p => ({ ...p, mentor_name: e.target.value }))} placeholder="Full name" style={inp} />
                </div>
              </div>

              {/* Row 2 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="professordashboard-designation" style={labelStyle}>Designation</label>
                  <input id="professordashboard-designation" name="designation" value={oppForm.designation} onChange={e => setOppForm(p => ({ ...p, designation: e.target.value }))} placeholder="e.g. Associate Professor" style={inp} />
                </div>
                <div>
                  <label htmlFor="professordashboard-school" style={labelStyle}>School</label>
                  <input id="professordashboard-school" name="school" value={oppForm.school} onChange={e => setOppForm(p => ({ ...p, school: e.target.value }))} placeholder="e.g. School of CSE" style={inp} />
                </div>
              </div>

              {/* Row 3 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="professordashboard-internship-area" style={labelStyle}>Internship Area *</label>
                  <input id="professordashboard-internship-area" name="internship-area" required value={oppForm.internship_area} onChange={e => setOppForm(p => ({ ...p, internship_area: e.target.value }))} placeholder="e.g. Machine Learning" style={inp} />
                </div>
                <div>
                  <label htmlFor="professordashboard-internship-title" style={labelStyle}>Internship Title</label>
                  <input id="professordashboard-internship-title" name="internship-title" value={oppForm.internship_title} onChange={e => setOppForm(p => ({ ...p, internship_title: e.target.value }))} placeholder="e.g. ML Research Intern" style={inp} />
                </div>
              </div>

              {/* Row 4 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="professordashboard-lab-assistant-name" style={labelStyle}>Lab Assistant Name</label>
                  <input id="professordashboard-lab-assistant-name" name="lab-assistant-name" value={oppForm.lab_assistant_name} onChange={e => setOppForm(p => ({ ...p, lab_assistant_name: e.target.value }))} placeholder="Leave blank if none" style={inp} />
                </div>
                <div>
                  <label htmlFor="professordashboard-lab-school" style={labelStyle}>Lab School</label>
                  <input id="professordashboard-lab-school" name="lab-school" value={oppForm.lab_school} onChange={e => setOppForm(p => ({ ...p, lab_school: e.target.value }))} placeholder="Leave blank if none" style={inp} />
                </div>
              </div>

              {/* Row 5 */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
                <div>
                  <label htmlFor="professordashboard-time-period" style={labelStyle}>Time Period</label>
                  <input id="professordashboard-time-period" name="time-period" value={oppForm.time_period} onChange={e => setOppForm(p => ({ ...p, time_period: e.target.value }))} placeholder="e.g. Jun 2026 – Aug 2026" style={inp} />
                </div>
                <div>
                  <label htmlFor="professordashboard-mode" style={labelStyle}>Mode</label>
                  <select id="professordashboard-mode" name="mode" value={oppForm.mode} onChange={e => setOppForm(p => ({ ...p, mode: e.target.value }))} style={inp}>
                    <option value="OFFLINE">Offline</option>
                    <option value="ONLINE">Online</option>
                    <option value="HYBRID">Hybrid</option>
                  </select>
                </div>
              </div>

              {/* Error / success */}
              {saveError && (
                <p style={{ fontSize: 13, color: 'var(--ds-error)', background: 'var(--ds-error-soft)', padding: '8px 12px', borderRadius: 6, margin: 0 }}>{saveError}</p>
              )}
              {saveSuccess && (
                <p style={{ fontSize: 13, color: 'var(--ds-success)', background: 'var(--ds-success-soft)', padding: '8px 12px', borderRadius: 6, margin: 0 }}>✓ Opportunity created successfully!</p>
              )}

              {/* Footer */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 10, paddingTop: 4, borderTop: `1px solid var(--ds-border)` }}>
                <button type="button" onClick={() => setShowOverlay(false)}
                  style={{ padding: '10px 20px', fontSize: 14, fontWeight: 500, background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 7, color: 'var(--ds-text-body)', cursor: 'pointer' }}>
                  Cancel
                </button>
                <button type="submit" disabled={saving}
                  style={{ padding: '10px 24px', fontSize: 14, fontWeight: 700, background: saving ? 'var(--ds-border-strong)' : 'var(--ds-brand)', border: 'none', borderRadius: 7, color: 'var(--ds-on-brand)', cursor: saving ? 'not-allowed' : 'pointer' }}
                  onMouseEnter={e => { if (!saving) e.currentTarget.style.background = 'var(--ds-brand-strong)'; }}
                  onMouseLeave={e => { if (!saving) e.currentTarget.style.background = 'var(--ds-brand)'; }}
                >
                  {saving ? 'Saving…' : 'Create Opportunity'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Manage My Internship overlay ── */}
      {showManageOverlay && (
        <div
          style={{
            position: 'absolute', inset: 0,
            background: 'rgba(15,23,42,0.60)',
            display: 'flex', alignItems: 'flex-start', justifyContent: 'center',
            zIndex: 300, padding: '32px 24px', overflowY: 'auto',
          }}
          onClick={() => setShowManageOverlay(false)}
        >
          <div
            style={{
              background: 'var(--ds-surface)', borderRadius: 14,
              width: '100%', maxWidth: 700,
              boxShadow: '0 16px 60px rgba(0,0,0,0.28)', overflow: 'hidden',
            }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{
              background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-brand) 100%)`,
              padding: '20px 28px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
            }}>
              <div>
                <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-on-brand)', margin: 0 }}>Manage My Internship</p>
                <p style={{ fontSize: 13, color: 'rgba(255,255,255,0.65)', marginTop: 3 }}>Your current internship opportunity and communication</p>
              </div>
              <button type="button" onClick={() => setShowManageOverlay(false)}
                style={{ background: 'rgba(255,255,255,0.15)', border: 'none', borderRadius: 6, cursor: 'pointer', padding: '6px 8px', color: 'var(--ds-on-brand)', display: 'flex', alignItems: 'center' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>

            <div style={{ padding: '28px 32px', display: 'flex', flexDirection: 'column', gap: 24 }}>

              {/* Opportunity card */}
              {myOppLoading ? (
                <div style={{ padding: '32px', textAlign: 'center', color: 'var(--ds-text-body)', fontSize: 14 }}>Loading…</div>
              ) : myOppError ? (
                <p role="alert" style={{ padding: '14px 16px', color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)', borderRadius: 8, margin: 0 }}>
                  {myOppError}
                </p>
              ) : myOpp === null || myOpp === 'none' || !myOpp ? (
                <div style={{
                  padding: '28px 24px', background: 'var(--ds-surface-subtle)',
                  border: '1.5px solid var(--ds-border-strong)', borderRadius: 10,
                  textAlign: 'center',
                }}>
                  <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ margin: '0 auto 12px' }}>
                    <rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/>
                  </svg>
                  <p style={{ fontSize: 16, fontWeight: 600, color: 'var(--ds-text-secondary)', marginBottom: 4 }}>
                    You haven't created any Internship Opportunity Yet!
                  </p>
                  <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)' }}>
                    Use "Create Opportunity" to post your first internship slot.
                  </p>
                </div>
              ) : (
                <div style={{
                  border: `2px solid var(--ds-brand)`, borderRadius: 12, overflow: 'hidden',
                }}>
                  <div style={{ padding: '16px 22px', background: `linear-gradient(135deg, color-mix(in srgb, var(--ds-navy-bg) 7.8%, transparent) 0%, color-mix(in srgb, var(--ds-brand) 7.1%, transparent) 100%)`, borderBottom: `1px solid var(--ds-border)` }}>
                    <p style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: 'var(--ds-brand-text)', marginBottom: 4 }}>Your Internship Opportunity</p>
                    <p style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-text-strong)' }}>{myOpp.internship_title || myOpp.internship_area}</p>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0, padding: '0' }}>
                    {[
                      { label: 'Professor ID',     value: myOpp.professor_id },
                      { label: 'Internship Area',  value: myOpp.internship_area },
                      { label: 'School',           value: myOpp.school },
                      { label: 'Mode',             value: myOpp.mode },
                    ].map((item, i) => (
                      <div key={item.label} style={{
                        padding: '14px 22px',
                        borderRight: i % 2 === 0 ? `1px solid var(--ds-border)` : 'none',
                        borderBottom: i < 2 ? `1px solid var(--ds-border)` : 'none',
                      }}>
                        <p style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.08em', color: 'var(--ds-text-subtle)', marginBottom: 4 }}>{item.label}</p>
                        <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)' }}>{item.value || '—'}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {myOpp && myOpp !== 'none' && (
                <div role="status" style={{
                  border: `1px solid var(--ds-border)`, borderRadius: 12,
                  padding: '16px 20px', background: 'var(--ds-bg)',
                }}>
                  <p style={{ fontSize: 15, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 4 }}>Student messaging unavailable</p>
                  <p style={{ fontSize: 13, color: 'var(--ds-text-body)', margin: 0 }}>
                    Messages are not connected to a saved or delivered communication workflow.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// shared table cell styles (module-level so they don't re-create each render)
const thStyle: React.CSSProperties = {
  padding: '11px 14px', textAlign: 'left',
  fontSize: 11, fontWeight: 700, letterSpacing: '0.08em',
  textTransform: 'uppercase', color: 'var(--ds-text-subtle)',
  borderBottom: '1px solid var(--ds-border)', whiteSpace: 'nowrap',
};
const tdStyle: React.CSSProperties = {
  padding: '13px 14px', color: 'var(--ds-text-strong)', verticalAlign: 'middle',
};
const labelStyle: React.CSSProperties = {
  display: 'block', fontSize: 12, fontWeight: 700,
  color: 'var(--ds-text-body)', marginBottom: 5,
  textTransform: 'uppercase', letterSpacing: '0.07em',
};

// ─── Projects view ───────────────────────────────────────────────────────────

// Shared types & data used by ProjectsView
type OppStatus = 'Published' | 'Draft' | 'Closed';

interface Opportunity {
  id: number; title: string; domain: string;
  duration: string; seats: number; enrolled: number; status: OppStatus;
}

const STATUS_STYLE: Record<OppStatus, { bg: string; color: string }> = {
  Published: { bg: 'var(--ds-success-soft)', color: 'var(--ds-success)' },
  Draft:     { bg: 'var(--ds-warning-soft)', color: 'var(--ds-warning)' },
  Closed:    { bg: 'var(--ds-surface-subtle)', color: 'var(--ds-text-secondary)' },
};

const EMPTY_FORM = { title: '', domain: '', duration: '', seats: '' };

const INITIAL_PROJECTS: Opportunity[] = [];

function ProjectsView() {
  const [projects, setProjects] = useState<Opportunity[]>(INITIAL_PROJECTS);
  const [showModal, setShowModal]   = useState(false);
  const [form, setForm]             = useState(EMPTY_FORM);
  const [formStatus, setFormStatus] = useState<OppStatus>('Draft');
  const [filterStatus, setFilterStatus] = useState<OppStatus | 'All'>('All');

  function handleCreate() {
    if (!form.title.trim()) return;
    setProjects(prev => [{
      id: Date.now(),
      title: form.title,
      domain: form.domain || 'General',
      duration: form.duration || 'TBD',
      seats: parseInt(form.seats) || 1,
      enrolled: 0,
      status: formStatus,
    }, ...prev]);
    setForm(EMPTY_FORM);
    setFormStatus('Draft');
    setShowModal(false);
  }

  function toggleStatus(id: number, current: OppStatus) {
    const next: OppStatus = current === 'Draft' ? 'Published' : current === 'Published' ? 'Closed' : 'Draft';
    setProjects(prev => prev.map(p => p.id === id ? { ...p, status: next } : p));
  }

  const displayed = filterStatus === 'All' ? projects : projects.filter(p => p.status === filterStatus);
  const inputStyle: React.CSSProperties = {
    width: '100%', padding: '8px 12px', fontSize: 13,
    border: `1px solid var(--ds-border)`, borderRadius: 5,
    background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none',
  };

  return (
    <div style={{ padding: '60px 80px', maxWidth: '100%' }}>

      {/* Page heading */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 50, gap: 20 }}>
        <div>
          <p style={{ fontSize: 14, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 12 }}>
            Faculty Portal · Projects
          </p>
          <h1 style={{ fontSize: 40, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 10, lineHeight: 1.2 }}>
            Projects
          </h1>
          <p style={{ fontSize: 18, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
            Create, publish, and manage projects for students.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowModal(true)}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 10,
            padding: '14px 28px', fontSize: 16, fontWeight: 600,
            background: 'var(--ds-brand)', color: 'var(--ds-on-brand)',
            border: 'none', borderRadius: 10, cursor: 'pointer',
            flexShrink: 0, transition: 'background 150ms',
          }}
          onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-brand-strong)'}
          onMouseLeave={e => e.currentTarget.style.background = 'var(--ds-brand)'}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>
          Create Project
        </button>
      </div>

      {/* Filter tabs */}
      <div style={{ display: 'flex', borderBottom: `1px solid var(--ds-border)`, marginBottom: 40 }}>
        {(['All', 'Published', 'Draft', 'Closed'] as const).map(f => {
          const active = filterStatus === f;
          return (
            <button key={f} type="button" onClick={() => setFilterStatus(f)}
              style={{
                padding: '12px 28px', fontSize: 16, fontWeight: active ? 600 : 400,
                color: active ? 'var(--ds-brand-text)' : 'var(--ds-text-body)',
                background: 'none', border: 'none', cursor: 'pointer',
                borderBottom: active ? `4px solid var(--ds-brand)` : '4px solid transparent',
                marginBottom: -1,
              }}>
              {f}
              <span style={{
                marginLeft: 10, padding: '3px 12px', borderRadius: 14, fontSize: 14,
                background: active ? 'var(--ds-brand)' : 'var(--ds-border)',
                color: active ? 'var(--ds-on-brand)' : 'var(--ds-text-body)',
              }}>
                {f === 'All' ? projects.length : projects.filter(p => p.status === f).length}
              </span>
            </button>
          );
        })}
      </div>

      {/* Active Projects */}
      <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-text-body)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 24 }}>
        Active Projects
      </p>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {displayed.length === 0 && (
          <div style={{ padding: '40px 24px', textAlign: 'center', color: 'var(--ds-text-subtle)', fontSize: 14, background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 8 }}>
            No projects found.
          </div>
        )}
        {displayed.map(proj => {
          const s = STATUS_STYLE[proj.status];
          return (
            <div key={proj.id} style={{
              background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
              borderRadius: 16, padding: '32px 36px',
              borderLeft: `5px solid ${proj.status === 'Published' ? 'var(--ds-success)' : proj.status === 'Draft' ? 'var(--ds-warning)' : 'var(--ds-text-subtle)'}`,
            }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 24, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 350 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 14, marginBottom: 12 }}>
                    <p style={{ fontSize: 22, fontWeight: 700, color: 'var(--ds-text-strong)' }}>{proj.title}</p>
                    <span style={{ fontSize: 14, fontWeight: 600, padding: '5px 14px', borderRadius: 14, background: s.bg, color: s.color }}>{proj.status}</span>
                  </div>
                  <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
                    {[
                      { label: 'Domain',   value: proj.domain },
                      { label: 'Duration', value: proj.duration },
                      { label: 'Seats',    value: `${proj.seats} available` },
                      { label: 'Enrolled', value: `${proj.enrolled} student${proj.enrolled !== 1 ? 's' : ''}` },
                    ].map(({ label, value }) => (
                      <div key={label}>
                        <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.07em' }}>{label}</p>
                        <p style={{ fontSize: 17, color: 'var(--ds-text-strong)', fontWeight: 500 }}>{value}</p>
                      </div>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexShrink: 0 }}>
                  <button type="button" onClick={() => toggleStatus(proj.id, proj.status)}
                    style={{ fontSize: 15, fontWeight: 500, padding: '10px 18px', borderRadius: 8, border: `1px solid var(--ds-border)`, background: 'var(--ds-bg)', color: 'var(--ds-text-body)', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--ds-brand)'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--ds-border)'}>
                    {proj.status === 'Draft' ? 'Publish' : proj.status === 'Published' ? 'Close' : 'Reopen'}
                  </button>
                  <button type="button"
                    style={{ fontSize: 15, fontWeight: 500, padding: '10px 18px', borderRadius: 8, border: `1px solid var(--ds-border)`, background: 'var(--ds-bg)', color: 'var(--ds-text-body)', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--ds-brand)'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--ds-border)'}>
                    Edit
                  </button>
                  <button type="button"
                    style={{ fontSize: 15, fontWeight: 500, padding: '10px 18px', borderRadius: 8, border: `1px solid var(--ds-border)`, background: 'var(--ds-bg)', color: 'var(--ds-text-body)', cursor: 'pointer' }}
                    onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--ds-brand)'}
                    onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--ds-border)'}>
                    View Students
                  </button>
                  <button type="button"
                    style={{ fontSize: 15, fontWeight: 600, padding: '10px 20px', borderRadius: 8, border: `1px solid var(--ds-brand)`, background: 'none', color: 'var(--ds-brand-text)', cursor: 'pointer' }}
                    onMouseEnter={e => { e.currentTarget.style.background = 'var(--ds-brand)'; e.currentTarget.style.color = 'var(--ds-on-brand)'; }}
                    onMouseLeave={e => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = 'var(--ds-brand-text)'; }}>
                    Manage
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Create Project Modal */}
      {showModal && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.45)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300 }}
          onClick={() => setShowModal(false)}>
          <div style={{ background: 'var(--ds-surface)', borderRadius: 10, width: 500, boxShadow: '0 8px 40px rgba(0,0,0,0.18)', overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>
            <div style={{ padding: '18px 24px', borderBottom: `1px solid var(--ds-border)`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-text-strong)' }}>New Project</p>
              <button type="button" onClick={() => setShowModal(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-subtle)' }}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
              </button>
            </div>
            <div style={{ padding: '20px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
              {[
                { label: 'Project Title *', key: 'title',    placeholder: 'e.g. Smart Grid Optimization System' },
                { label: 'Domain',          key: 'domain',   placeholder: 'e.g. Artificial Intelligence' },
                { label: 'Duration',        key: 'duration', placeholder: 'e.g. 6 Months' },
                { label: 'Available Seats', key: 'seats',    placeholder: 'e.g. 3' },
              ].map(f => (
                <div key={f.key}>
                  <label htmlFor={`prof-form-${f.key}`} style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--ds-text-body)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.07em' }}>{f.label}</label>
                  <input id={`prof-form-${f.key}`} name={f.key} value={form[f.key as keyof typeof form]} onChange={e => setForm(p => ({ ...p, [f.key]: e.target.value }))} placeholder={f.placeholder} style={inputStyle} />
                </div>
              ))}
              <div>
                <label htmlFor="professordashboard-status" style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--ds-text-body)', marginBottom: 5, textTransform: 'uppercase', letterSpacing: '0.07em' }}>Status</label>
                <select id="professordashboard-status" name="status" value={formStatus} onChange={e => setFormStatus(e.target.value as OppStatus)} style={inputStyle}>
                  <option value="Draft">Draft</option>
                  <option value="Published">Published</option>
                </select>
              </div>
            </div>
            <div style={{ padding: '14px 24px', borderTop: `1px solid var(--ds-border)`, display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setShowModal(false)}
                style={{ padding: '8px 18px', fontSize: 13, fontWeight: 500, background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 5, color: 'var(--ds-text-body)', cursor: 'pointer' }}>
                Cancel
              </button>
              <button type="button" onClick={handleCreate}
                style={{ padding: '8px 20px', fontSize: 13, fontWeight: 600, background: 'var(--ds-brand)', border: 'none', borderRadius: 5, color: 'var(--ds-on-brand)', cursor: 'pointer' }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-brand-strong)'}
                onMouseLeave={e => e.currentTarget.style.background = 'var(--ds-brand)'}>
                Create Project
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Students view ───────────────────────────────────────────────────────────

type StudentType = 'Internship' | 'Project';
type StudentStatus = 'Active' | 'Completed' | 'Pending';

interface Student {
  id: number;
  name: string;
  uid: string;
  department: string;
  opportunity: string;
  type: StudentType;
  status: StudentStatus;
  email: string;
  semester: string;
  startDate: string;
  endDate: string;
  submissions: number;
}

const STUDENTS: Student[] = [];

const STUDENT_STATUS_STYLE: Record<StudentStatus, { bg: string; color: string }> = {
  Active:    { bg: 'var(--ds-success-soft)', color: 'var(--ds-success)' },
  Completed: { bg: 'var(--ds-info-soft)', color: 'var(--ds-x-fg-2563eb)' },
  Pending:   { bg: 'var(--ds-warning-soft)', color: 'var(--ds-warning)' },
};

function StudentsView() {
  const [filter, setFilter]         = useState<'All' | StudentType>('All');
  const [search, setSearch]         = useState('');
  const [selected, setSelected]     = useState<Student | null>(null);

  const displayed = STUDENTS.filter(s => {
    if (filter !== 'All' && s.type !== filter) return false;
    if (search && !s.name.toLowerCase().includes(search.toLowerCase()) &&
        !s.uid.toLowerCase().includes(search.toLowerCase())) return false;
    return true;
  });

  return (
    <div style={{ padding: '36px 44px', maxWidth: 960 }}>

      {/* Page heading */}
      <div style={{ marginBottom: 28 }}>
        <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.14em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 8 }}>
          Faculty Portal · Students
        </p>
        <h1 style={{ fontSize: 26, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6, lineHeight: 1.2 }}>Students</h1>
        <p style={{ fontSize: 14, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
          View and manage students participating in your internships and projects.
        </p>
      </div>

      {/* Filters + search row */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, marginBottom: 0 }}>
        {/* Tabs */}
        <div style={{ display: 'flex', borderBottom: `1px solid var(--ds-border)`, flex: 1 }}>
          {(['All', 'Internship', 'Project'] as const).map(f => {
            const active = filter === f;
            const count  = f === 'All' ? STUDENTS.length : STUDENTS.filter(s => s.type === f).length;
            return (
              <button key={f} type="button" onClick={() => setFilter(f)}
                style={{
                  padding: '7px 18px', fontSize: 13, fontWeight: active ? 600 : 400,
                  color: active ? 'var(--ds-brand-text)' : 'var(--ds-text-body)',
                  background: 'none', border: 'none', cursor: 'pointer',
                  borderBottom: active ? `2px solid var(--ds-brand)` : '2px solid transparent',
                  marginBottom: -1,
                }}>
                {f}
                <span style={{
                  marginLeft: 5, padding: '1px 6px', borderRadius: 10, fontSize: 11,
                  background: active ? 'var(--ds-brand)' : 'var(--ds-border)',
                  color: active ? 'var(--ds-on-brand)' : 'var(--ds-text-body)',
                }}>{count}</span>
              </button>
            );
          })}
        </div>

        {/* Search */}
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
            style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)' }}>
            <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
          </svg>
          <input name="search" aria-label="Search by name or ID"
            value={search}
            onChange={e => setSearch(e.target.value)}
            placeholder="Search by name or ID…"
            style={{
              padding: '7px 12px 7px 30px', fontSize: 13,
              border: `1px solid var(--ds-border)`, borderRadius: 6,
              background: 'var(--ds-surface)', color: 'var(--ds-text-strong)', outline: 'none', width: 220,
            }}
          />
        </div>
      </div>

      {/* Table */}
      <div style={{ background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`, borderRadius: 8, overflow: 'hidden', marginTop: 20 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr style={{ background: 'var(--ds-surface-muted)' }}>
              {['Student Name', 'University ID', 'Dept.', 'Opportunity', 'Type', 'Status', ''].map((h, i) => (
                <th key={i} style={{
                  padding: '10px 16px', textAlign: 'left',
                  fontSize: 11, fontWeight: 700, textTransform: 'uppercase',
                  letterSpacing: '0.07em', color: 'var(--ds-text-subtle)',
                  borderBottom: `1px solid var(--ds-border)`,
                  whiteSpace: 'nowrap',
                }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayed.length === 0 && (
              <tr><td colSpan={7} style={{ padding: '36px 16px', textAlign: 'center', color: 'var(--ds-text-subtle)', fontSize: 14 }}>No students found.</td></tr>
            )}
            {displayed.map((s, i) => {
              const ss = STUDENT_STATUS_STYLE[s.status];
              return (
                <tr key={s.id}
                  style={{ borderBottom: i < displayed.length - 1 ? `1px solid var(--ds-border)` : 'none' }}
                  onMouseEnter={e => (e.currentTarget.style.background = 'var(--ds-surface-muted)')}
                  onMouseLeave={e => (e.currentTarget.style.background = 'none')}
                >
                  <td style={{ padding: '13px 16px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <div style={{
                        width: 30, height: 30, borderRadius: '50%',
                        background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                      }}>
                        <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{s.name.charAt(0)}</span>
                      </div>
                      <p style={{ fontSize: 13, fontWeight: 600, color: 'var(--ds-text-strong)' }}>{s.name}</p>
                    </div>
                  </td>
                  <td style={{ padding: '13px 16px', fontSize: 12, color: 'var(--ds-text-body)' }}>{s.uid}</td>
                  <td style={{ padding: '13px 16px', fontSize: 12, color: 'var(--ds-text-body)' }}>{s.department}</td>
                  <td style={{ padding: '13px 16px', fontSize: 12, color: 'var(--ds-text-strong)', maxWidth: 220 }}>
                    <span style={{ display: 'block', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 200 }}>{s.opportunity}</span>
                  </td>
                  <td style={{ padding: '13px 16px' }}>
                    <span style={{
                      fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10,
                      background: s.type === 'Internship' ? 'var(--ds-mode-hybrid-bg)' : 'var(--ds-x-bg-f0f4ff)',
                      color: s.type === 'Internship' ? 'var(--ds-mode-hybrid-fg)' : 'var(--ds-x-fg-3b4ed8)',
                    }}>{s.type}</span>
                  </td>
                  <td style={{ padding: '13px 16px' }}>
                    <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: ss.bg, color: ss.color }}>{s.status}</span>
                  </td>
                  <td style={{ padding: '13px 16px' }}>
                    <button type="button" onClick={() => setSelected(s)}
                      style={{ fontSize: 12, fontWeight: 500, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer', whiteSpace: 'nowrap' }}
                      onMouseEnter={e => e.currentTarget.style.textDecoration = 'underline'}
                      onMouseLeave={e => e.currentTarget.style.textDecoration = 'none'}>
                      View Details →
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Detail panel overlay */}
      {selected && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 300 }}
          onClick={() => setSelected(null)}>
          <div style={{ background: 'var(--ds-surface)', borderRadius: 10, width: 480, boxShadow: '0 8px 40px rgba(0,0,0,0.18)', overflow: 'hidden' }}
            onClick={e => e.stopPropagation()}>

            {/* Panel header */}
            <div style={{ background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-brand) 100%)`, padding: '20px 24px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <div style={{ width: 44, height: 44, borderRadius: '50%', background: 'rgba(255,255,255,0.15)', border: '2px solid rgba(255,255,255,0.3)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <span style={{ fontSize: 18, fontWeight: 700, color: 'var(--ds-on-brand)' }}>{selected.name.charAt(0)}</span>
                  </div>
                  <div>
                    <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-on-brand)', lineHeight: 1.2 }}>{selected.name}</p>
                    <p style={{ fontSize: 12, color: 'rgba(255,255,255,0.65)', marginTop: 2 }}>{selected.uid} · Sem {selected.semester}</p>
                  </div>
                </div>
                <button type="button" onClick={() => setSelected(null)}
                  style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'rgba(255,255,255,0.7)' }}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                </button>
              </div>
            </div>

            {/* Panel body */}
            <div style={{ padding: '22px 24px', display: 'flex', flexDirection: 'column', gap: 18 }}>
              {/* Opportunity info */}
              <div style={{ background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 7, padding: '14px 16px' }}>
                <p style={{ fontSize: 11, fontWeight: 700, color: 'var(--ds-text-subtle)', textTransform: 'uppercase', letterSpacing: '0.08em', marginBottom: 8 }}>
                  {selected.type} Details
                </p>
                <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-text-strong)', marginBottom: 4 }}>{selected.opportunity}</p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: selected.type === 'Internship' ? 'var(--ds-mode-hybrid-bg)' : 'var(--ds-x-bg-f0f4ff)', color: selected.type === 'Internship' ? 'var(--ds-mode-hybrid-fg)' : 'var(--ds-x-fg-3b4ed8)' }}>{selected.type}</span>
                  <span style={{ fontSize: 11, fontWeight: 600, padding: '2px 8px', borderRadius: 10, background: STUDENT_STATUS_STYLE[selected.status].bg, color: STUDENT_STATUS_STYLE[selected.status].color }}>{selected.status}</span>
                </div>
              </div>

              {/* Grid of details */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
                {[
                  { label: 'Department',   value: selected.department },
                  { label: 'Email',        value: selected.email },
                  { label: 'Start Date',   value: selected.startDate },
                  { label: 'End Date',     value: selected.endDate },
                  { label: 'Semester',     value: `Semester ${selected.semester}` },
                  { label: 'Submissions',  value: `${selected.submissions} submitted` },
                ].map(({ label, value }) => (
                  <div key={label}>
                    <p style={{ fontSize: 11, fontWeight: 600, color: 'var(--ds-text-subtle)', textTransform: 'uppercase', letterSpacing: '0.07em', marginBottom: 3 }}>{label}</p>
                    <p style={{ fontSize: 13, color: 'var(--ds-text-strong)', fontWeight: 500 }}>{value}</p>
                  </div>
                ))}
              </div>
            </div>

            <div style={{ padding: '14px 24px', borderTop: `1px solid var(--ds-border)`, display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setSelected(null)}
                style={{ padding: '8px 20px', fontSize: 13, fontWeight: 500, background: 'var(--ds-bg)', border: `1px solid var(--ds-border)`, borderRadius: 5, color: 'var(--ds-text-body)', cursor: 'pointer' }}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Root ─────────────────────────────────────────────────────────────────────
export default function ProfessorDashboard() {
  const navigate = useNavigate();
  const { logout, user } = useAuth();
  const [view, setView]         = useState<View>('home');
  const [unreadCount, setUnreadCount] = useState(0);

  // ── Role-awareness redirect ────────────────────────────────────────────────
  // If the professor now has a specific role (HOD, coordinator), redirect to the
  // appropriate dashboard. This handles the case where a role was assigned after
  // the current session started and the page is refreshed.
  useEffect(() => {
    if (!user?.roles) return;
    if (user.roles.includes('HOD')) {
      navigate('/hod/dashboard', { replace: true });
    } else if (user.roles.includes('INTERNSHIP_COORDINATOR')) {
      navigate('/internship-coordinator/dashboard', { replace: true });
    } else if (user.roles.includes('PROJECT_COORDINATOR')) {
      navigate('/project-coordinator/dashboard', { replace: true });
    }
  }, [user, navigate]);

  // ── Unread notification count ─────────────────────────────────────────────
  const fetchUnread = useCallback(async () => {
    try {
      const res  = await fetch('/api/professor/notifications', { credentials: 'include' });
      if (!res.ok) return;
      const data = await res.json();
      setUnreadCount((data.data ?? []).filter((n: { is_read: boolean }) => !n.is_read).length);
    } catch { /* silent */ }
  }, []);

  useEffect(() => { fetchUnread(); }, [fetchUnread]);

  async function handleSignOut() {
    await logout();
    navigate('/', { replace: true });
  }

  const labels: Record<View, string> = {
    home: 'Home', internship: 'Internship', 'project-mentors': 'Project Mentoring',
    notifications: 'Notifications', profile: 'My Profile',
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100vh', background: 'var(--ds-bg)', overflow: 'hidden' }}>
      <Header
        onSignOut={handleSignOut}
        unreadCount={unreadCount}
        onBellClick={() => setView('notifications')}
        onProfileClick={() => setView('profile')}
      />

      {/* Gold-to-maroon accent bar */}
      <div style={{ height: 3, background: `linear-gradient(90deg, var(--ds-brand) 0%, var(--ds-gold) 55%, transparent 100%)`, flexShrink: 0 }} />

      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar active={view} onChange={setView} unreadCount={unreadCount} />
        <main tabIndex={0} style={{ flex: 1, overflowY: 'auto' }}>
          {view === 'home'          ? <HomeView /> :
           view === 'internship'    ? <InternshipView /> :
           view === 'project-mentors' ? <FacultyProjectMentorView /> :
           view === 'notifications' ? <ProfessorNotificationsView onUnreadChange={setUnreadCount} /> :
           view === 'profile'       ? <ProfileView /> :
           <PlaceholderView label={labels[view]} />}
        </main>
      </div>
    </div>
  );
}
