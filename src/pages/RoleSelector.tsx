import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { useEffect } from 'react';

// ─── Palette ──────────────────────────────────────────────────────────────────
const C = {
  navy:       'var(--ds-navy-bg)',
  maroon:     'var(--ds-brand)',
  maroonLight:'var(--ds-brand-strong)',
  gold:       'var(--ds-gold)',
  offWhite:   'var(--ds-bg)',
  surface:    'var(--ds-surface)',
  rule:       'var(--ds-border)',
  text:       'var(--ds-text-strong)',
  textMuted:  'var(--ds-text-body)',
  textSubtle: 'var(--ds-text-subtle)',
} as const;

// Maps a role_code to its dashboard route + display metadata
const ROLE_META: Record<string, { path: string; label: string; description: string; color: string; icon: React.ReactNode }> = {
  HOD: {
    path: '/hod/dashboard',
    label: 'Head of Department',
    description: 'Manage coordinators, audit logs, and department governance.',
    color: 'var(--ds-brand-text)',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 2L2 7l10 5 10-5-10-5z"/><path d="M2 17l10 5 10-5"/><path d="M2 12l10 5 10-5"/>
      </svg>
    ),
  },
  INTERNSHIP_COORDINATOR: {
    path: '/internship-coordinator/dashboard',
    label: 'Internship Coordinator',
    description: 'Manage internship workflows, submissions, and evaluations.',
    color: 'var(--ds-brand-text)',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/>
      </svg>
    ),
  },
  PROJECT_COORDINATOR: {
    path: '/project-coordinator/dashboard',
    label: 'Project Coordinator',
    description: 'Oversee project submissions, evaluations, and student progress.',
    color: 'var(--ds-brand-text)',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3h6l2 3H21a1 1 0 011 1v11a1 1 0 01-1 1H3a1 1 0 01-1-1V4a1 1 0 011-1z"/>
      </svg>
    ),
  },
  PROFESSOR: {
    path: '/faculty/dashboard',
    label: 'Regular Faculty',
    description: 'Manage your internship opportunities, projects, and students.',
    color: 'var(--ds-text-secondary)',
    icon: (
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 21v-2a4 4 0 00-4-4H5a4 4 0 00-4 4v2"/><circle cx="9" cy="7" r="4"/>
        <path d="M23 21v-2a4 4 0 00-3-3.87"/><path d="M16 3.13a4 4 0 010 7.75"/>
      </svg>
    ),
  },
};

export default function RoleSelector() {
  const navigate     = useNavigate();
  const { user, logout } = useAuth();

  // If somehow only one role, skip this screen
  useEffect(() => {
    if (!user) { navigate('/login', { replace: true }); return; }
    const roles = user.roles ?? [];
    if (roles.length === 0) { navigate('/faculty/dashboard', { replace: true }); return; }
    if (roles.length === 1) {
      const meta = ROLE_META[roles[0]];
      navigate(meta?.path ?? '/faculty/dashboard', { replace: true });
    }
  }, [user, navigate]);

  if (!user) return null;

  const roles = user.roles ?? [];
  const displayInitial = (user.name ?? 'P').split(' ').map(w => w[0]).slice(0, 2).join('').toUpperCase();

  async function handleSignOut() {
    await logout();
    navigate('/', { replace: true });
  }

  return (
    <div style={{
      minHeight: '100vh', background: 'var(--ds-bg)',
      display: 'flex', flexDirection: 'column',
    }}>
      {/* Top bar */}
      <header style={{
        background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)`,
        height: 60, display: 'flex', alignItems: 'center',
        padding: '0 32px', justifyContent: 'space-between',
      }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ color: 'var(--ds-on-brand)', fontSize: 15, fontWeight: 700 }}>S</span>
          </div>
          <div>
            <p style={{ fontSize: 14, fontWeight: 700, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>SMVDU Setu</p>
            <p style={{ fontSize: 10, color: 'var(--ds-text-subtle)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>Role Selection</p>
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--ds-navy-bg)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--ds-gold)' }}>{displayInitial}</span>
          </div>
          <button onClick={handleSignOut}
            style={{ fontSize: 13, color: 'var(--ds-text-body)', background: 'none', border: 'none', cursor: 'pointer' }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--ds-brand-text)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--ds-text-body)'}>
            Sign out
          </button>
        </div>
      </header>

      {/* Gold accent */}
      <div style={{ height: 3, background: `linear-gradient(90deg, var(--ds-brand) 0%, var(--ds-gold) 55%, transparent 100%)` }} />

      {/* Main content */}
      <main style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '48px 24px' }}>

        {/* Heading */}
        <div style={{ textAlign: 'center', marginBottom: 40, maxWidth: 520 }}>
          <p style={{ fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-brand-text)', marginBottom: 12 }}>
            Multiple Roles Detected
          </p>
          <h1 style={{ fontSize: 28, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 10, lineHeight: 1.3 }}>
            Welcome, {user.name}
          </h1>
          <p style={{ fontSize: 15, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>
            You have been assigned <strong>{roles.length}</strong> roles. Choose which dashboard you'd like to open.
          </p>
        </div>

        {/* Role cards */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: roles.length <= 2 ? `repeat(${roles.length}, 1fr)` : 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: 20, width: '100%', maxWidth: 860,
        }}>
          {roles.map(roleCode => {
            const meta = ROLE_META[roleCode] ?? ROLE_META['PROFESSOR'];
            return (
              <button
                key={roleCode}
                type="button"
                onClick={() => navigate(meta.path)}
                style={{
                  background: 'var(--ds-surface)', border: `2px solid var(--ds-border)`,
                  borderRadius: 14, padding: '28px 28px 24px',
                  textAlign: 'left', cursor: 'pointer',
                  transition: 'border-color 150ms, box-shadow 150ms, transform 150ms',
                  display: 'flex', flexDirection: 'column', gap: 16,
                }}
                onMouseEnter={e => {
                  e.currentTarget.style.borderColor = meta.color;
                  e.currentTarget.style.boxShadow = `0 4px 20px ${meta.color}22`;
                  e.currentTarget.style.transform = 'translateY(-2px)';
                }}
                onMouseLeave={e => {
                  e.currentTarget.style.borderColor = 'var(--ds-border)';
                  e.currentTarget.style.boxShadow = 'none';
                  e.currentTarget.style.transform = 'translateY(0)';
                }}
              >
                {/* Icon circle */}
                <div style={{
                  width: 56, height: 56, borderRadius: 12,
                  background: `color-mix(in srgb, ${meta.color} 7.8%, transparent)`, border: `1.5px solid color-mix(in srgb, ${meta.color} 20%, transparent)`,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: meta.color,
                }}>
                  {meta.icon}
                </div>

                {/* Text */}
                <div>
                  <p style={{ fontSize: 16, fontWeight: 700, color: 'var(--ds-text-strong)', marginBottom: 6 }}>{meta.label}</p>
                  <p style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.6 }}>{meta.description}</p>
                </div>

                {/* CTA */}
                <div style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  fontSize: 13, fontWeight: 600, color: meta.color, marginTop: 'auto',
                }}>
                  Open Dashboard
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="5" y1="12" x2="19" y2="12"/><polyline points="12 5 19 12 12 19"/>
                  </svg>
                </div>
              </button>
            );
          })}
        </div>

        <p style={{ fontSize: 12, color: 'var(--ds-text-subtle)', marginTop: 32 }}>
          You can switch dashboards by signing out and selecting again.
        </p>
      </main>
    </div>
  );
}
