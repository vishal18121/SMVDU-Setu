import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ThemeToggle } from '@/components/ThemeToggle';

const SocialBar = () => {
  const utilBg = 'var(--ds-util-bg)', utilText = 'rgba(255,255,255,0.85)';
  const icons = [
    { d: 'M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z', type: 'fill', label: 'Facebook' },
    { d: 'M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2z', type: 'fill', label: 'LinkedIn' },
    { d: 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z', type: 'fill', label: 'X (Twitter)' },
  ];
  return (
    <div style={{ background: utilBg }}>
      <div className="sw-util-inner" style={{ maxWidth: 1280, margin: '0 auto', padding: '0 32px', height: 36, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <span style={{ fontSize: 14, fontWeight: 600, color: utilText, letterSpacing: '0.04em' }}>English</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          {icons.map((ic, i) => (
            <a key={i} href="#" aria-label={ic.label} style={{ color: utilText, display: 'flex', alignItems: 'center' }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-on-brand)')}
              onMouseLeave={e => (e.currentTarget.style.color = utilText)}>
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d={ic.d}/></svg>
            </a>
          ))}
          <a href="#" aria-label="Instagram" style={{ color: utilText, display: 'flex', alignItems: 'center' }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-on-brand)')}
            onMouseLeave={e => (e.currentTarget.style.color = utilText)}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/></svg>
          </a>
          <a href="#" aria-label="YouTube" style={{ color: utilText, display: 'flex', alignItems: 'center' }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-on-brand)')}
            onMouseLeave={e => (e.currentTarget.style.color = utilText)}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M22.54 6.42a2.78 2.78 0 0 0-1.95-1.96C18.88 4 12 4 12 4s-6.88 0-8.59.46A2.78 2.78 0 0 0 1.46 6.42 29 29 0 0 0 1 12a29 29 0 0 0 .46 5.58A2.78 2.78 0 0 0 3.41 19.6C5.12 20 12 20 12 20s6.88 0 8.59-.46a2.78 2.78 0 0 0 1.95-1.95A29 29 0 0 0 23 12a29 29 0 0 0-.46-5.58z"/><polygon points="9.75 15.02 15.5 12 9.75 8.98 9.75 15.02" fill="var(--ds-navy-text)"/></svg>
          </a>
        </div>
      </div>
    </div>
  );
};


const C = {
  navy:       'var(--ds-brand)',  // Primary brand — Deep Maroon
  navyLight:  'var(--ds-brand-strong)',
  maroon:     'var(--ds-brand)',
  maroonLight:'var(--ds-brand-strong)',
  green:      'var(--ds-gold)',  // Institutional Gold (decorative only)
  greenLight: 'var(--ds-gold-dark)',
  offWhite:   'var(--ds-bg)',
  rule:       'var(--ds-border)',
  text:       'var(--ds-text-strong)',
  textMuted:  'var(--ds-text-body)',
  textSubtle: 'var(--ds-text-subtle)',
  white:      'var(--ds-surface)',
} as const;

function Header({ onNotifications, onSignOut, onHome }: { onNotifications: () => void; onSignOut: () => void; onHome: () => void }) {
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <header style={{ position: 'sticky', top: 0, zIndex: 100 }}>
      <SocialBar />
      <div style={{
        background: 'var(--ds-surface)',
        borderBottom: `1px solid var(--ds-border)`,
      }}>
      <div className="sw-header-inner" style={{
        maxWidth: 1160, margin: '0 auto', padding: '0 32px',
        height: 68, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
      }}>
        {/* Logo */}
        <div className="sw-brand" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{
            width: 38, height: 38, borderRadius: '50%',
            background: 'var(--ds-brand)', display: 'flex', alignItems: 'center',
            justifyContent: 'center', flexShrink: 0,
          }}>
            <span className="font-garamond" style={{ color: 'var(--ds-on-brand)', fontSize: 20, fontWeight: 500 }}>S</span>
          </div>
          <div>
            <p className="font-garamond" style={{ fontSize: 19, fontWeight: 600, color: 'var(--ds-brand-text)', lineHeight: 1.1 }}>
              SMVDU Setu
            </p>
            <p className="sw-brand-sub" style={{ fontSize: 11, color: 'var(--ds-text-body)', letterSpacing: '0.12em', textTransform: 'uppercase', lineHeight: 1.2 }}>
              Shri Mata Vaishno Devi University
            </p>
          </div>
        </div>

        {/* Right controls */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {/* Back to Home */}
          <button
            type="button"
            onClick={onHome}
            aria-label="Home"
            style={{
              display: 'flex', alignItems: 'center', gap: 5,
              background: 'none', border: `1px solid var(--ds-border)`,
              borderRadius: 6, padding: '6px 12px',
              fontSize: 15, color: 'var(--ds-text-body)', cursor: 'pointer',
              transition: 'background 150ms, color 150ms, border-color 150ms',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'var(--ds-surface-warm)'; e.currentTarget.style.color = 'var(--ds-brand-text)'; e.currentTarget.style.borderColor = 'var(--ds-warm-border)'; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'none'; e.currentTarget.style.color = 'var(--ds-text-body)'; e.currentTarget.style.borderColor = 'var(--ds-border)'; }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="15 18 9 12 15 6"/></svg>
            <span className="sw-home-label">Home</span>
          </button>
          <ThemeToggle size={38} />
          {/* Notifications */}
          <button
            onClick={onNotifications}
            style={{
              width: 38, height: 38, borderRadius: '50%',
              background: 'none', border: `1px solid var(--ds-border)`,
              cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'var(--ds-text-body)', transition: 'background 150ms, border-color 150ms',
            }}
            onMouseEnter={e => { e.currentTarget.style.background = 'var(--ds-bg)'; e.currentTarget.style.borderColor = 'var(--ds-border)'; }}
            onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}
            aria-label="Notifications"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M18 8A6 6 0 006 8c0 7-3 9-3 9h18s-3-2-3-9"/>
              <path d="M13.73 21a2 2 0 01-3.46 0"/>
            </svg>
          </button>

          {/* Profile */}
          <div style={{ position: 'relative' }}>
            <button
              onClick={() => setMenuOpen(v => !v)}
              style={{
                display: 'flex', alignItems: 'center', gap: 9,
                background: 'none', border: `1px solid var(--ds-border)`,
                borderRadius: 99, padding: '5px 12px 5px 6px',
                cursor: 'pointer', transition: 'background 150ms',
              }}
              onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
              onMouseLeave={e => e.currentTarget.style.background = 'none'}
            >
              <div style={{
                width: 28, height: 28, borderRadius: '50%',
                background: 'var(--ds-brand)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-on-brand)' }}>V</span>
              </div>
              <span className="sw-profile-name" style={{ fontSize: 15, fontWeight: 500, color: 'var(--ds-text-strong)' }}>Vishal</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="6 9 12 15 18 9"/>
              </svg>
            </button>

            {menuOpen && (
              <div
                style={{
                  position: 'absolute', top: 'calc(100% + 8px)', right: 0,
                  background: 'var(--ds-surface)', border: `1px solid var(--ds-border)`,
                  borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,0.10)',
                  minWidth: 160, overflow: 'hidden', zIndex: 200,
                }}
              >
                {['My Profile', 'Settings'].map(label => (
                  <button key={label} onClick={() => setMenuOpen(false)} style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '10px 14px', fontSize: 15, color: 'var(--ds-text-strong)',
                    background: 'none', border: 'none', cursor: 'pointer',
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-bg)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'none'}
                  >
                    {label}
                  </button>
                ))}
                <div style={{ borderTop: `1px solid var(--ds-border)` }} />
                <button onClick={onSignOut} style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '10px 14px', fontSize: 15, color: 'var(--ds-brand-text)',
                  background: 'none', border: 'none', cursor: 'pointer',
                }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--ds-error-soft)'}
                onMouseLeave={e => e.currentTarget.style.background = 'none'}
                >
                  Sign Out
                </button>
              </div>
            )}
          </div>
        </div>
      </div>
      </div>
    </header>
  );
}

function ExploreCard({
  label, eyebrow, description, buttonText, accent, icon, onClick,
}: {
  label: string; eyebrow: string; description: string;
  buttonText: string; accent: string; icon: React.ReactNode; onClick: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [btnHovered, setBtnHovered] = useState(false);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onClick={onClick}
      style={{ cursor: 'pointer',
        background: 'var(--ds-surface-warm)',
        borderTop: `3px solid ${accent}`,
        borderRight: `1px solid ${hovered ? 'var(--ds-border-strong)' : 'var(--ds-border)'}`,
        borderBottom: `1px solid ${hovered ? 'var(--ds-border-strong)' : 'var(--ds-border)'}`,
        borderLeft: `1px solid ${hovered ? 'var(--ds-border-strong)' : 'var(--ds-border)'}`,
        borderRadius: 4,
        padding: '40px 40px 36px',
        flex: '1 1 0',
        minWidth: 280,
        boxShadow: hovered ? '0 6px 28px rgba(21,34,56,0.09)' : '0 2px 8px rgba(21,34,56,0.05)',
        transition: 'box-shadow 200ms, border-color 200ms',
        display: 'flex', flexDirection: 'column',
      }}
    >
      {/* Icon + eyebrow */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 24 }}>
        <div style={{
          width: 44, height: 44, borderRadius: 8,
          background: `color-mix(in srgb, ${accent} 7.8%, transparent)`,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          flexShrink: 0,
        }}>
          {icon}
        </div>
        <p style={{
          fontSize: 12, fontWeight: 700, letterSpacing: '0.18em',
          textTransform: 'uppercase', color: 'var(--ds-brand-text)',
        }}>
          {eyebrow}
        </p>
      </div>

      <h2 className="font-garamond" style={{
        fontSize: 36, fontWeight: 500, color: 'var(--ds-brand-text)',
        lineHeight: 1.1, marginBottom: 16, letterSpacing: '-0.01em',
      }}>
        {label}
      </h2>

      <p style={{
        fontSize: 17, color: 'var(--ds-text-body)', lineHeight: 1.75,
        marginBottom: 36, flex: 1,
      }}>
        {description}
      </p>

      <button
        type="button"
        onClick={e => { e.stopPropagation(); onClick(); }}
        onMouseEnter={() => setBtnHovered(true)}
        onMouseLeave={() => setBtnHovered(false)}
        style={{
          alignSelf: 'flex-start',
          padding: '11px 24px',
          fontSize: 15, fontWeight: 600, letterSpacing: '0.03em',
          background: btnHovered ? 'var(--ds-brand-strong)' : 'var(--ds-brand)',
          color: 'var(--ds-on-brand)',
          border: 'none', borderRadius: 6, cursor: 'pointer',
          transition: 'background 150ms',
        }}
      >
        {buttonText}
      </button>
    </div>
  );
}

export default function StudentWelcome() {
  const navigate = useNavigate();
  return (
    <div style={{ minHeight: '100vh', background: 'var(--ds-surface)', display: 'flex', flexDirection: 'column' }}>
      <Header
        onNotifications={() => navigate('/student/dashboard')}
        onSignOut={() => navigate('/')}
        onHome={() => navigate('/')}
      />

      {/* Maroon accent bar */}
      <div style={{ height: 3, background: 'var(--ds-gold)' }} />

      <main style={{
        flex: 1, maxWidth: 1160, margin: '0 auto',
        padding: '72px 32px 80px', width: '100%',
      }}>
        {/* Greeting */}
        <div style={{ marginBottom: 64 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 20 }}>
            <div style={{ width: 24, height: 1, background: 'var(--ds-brand)' }} />
            <p style={{
              fontSize: 12, fontWeight: 600, letterSpacing: '0.18em',
              textTransform: 'uppercase', color: 'var(--ds-brand-text)',
            }}>
              Student Portal · SMVDU Setu
            </p>
          </div>

          <h1 className="font-garamond" style={{
            fontSize: 'clamp(40px, 5vw, 58px)', fontWeight: 500,
            color: 'var(--ds-brand-text)', lineHeight: 1.05, marginBottom: 16,
            letterSpacing: '-0.01em',
          }}>
            Welcome, Vishal! 👋
          </h1>

          <div style={{ width: 40, height: 2, background: 'var(--ds-brand)', marginBottom: 20 }} />

          <p style={{ fontSize: 19, color: 'var(--ds-text-body)', lineHeight: 1.6, maxWidth: 480 }}>
            What would you like to explore today?
          </p>
        </div>

        {/* Cards */}
        <div style={{ display: 'flex', gap: 28, flexWrap: 'wrap' }}>
          <ExploreCard
            eyebrow="Internship"
            label="Internship"
            description="Find internship opportunities and faculty-guided opportunities."
            buttonText="Explore Internships →"
            accent={C.green}
            icon={
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--ds-gold)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="7" width="20" height="14" rx="2"/>
                <path d="M16 7V5a2 2 0 00-2-2h-4a2 2 0 00-2 2v2"/>
                <line x1="12" y1="12" x2="12" y2="16"/>
                <line x1="10" y1="14" x2="14" y2="14"/>
              </svg>
            }
            onClick={() => navigate('/student/dashboard')}
          />
          <ExploreCard
            eyebrow="Project"
            label="Project"
            description="Discover projects, project ideas and faculty-guided projects."
            buttonText="Explore Projects →"
            accent={C.navy}
            icon={
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--ds-brand-text)" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M3 3h6l2 3H21a1 1 0 011 1v11a1 1 0 01-1 1H3a1 1 0 01-1-1V4a1 1 0 011-1z"/>
              </svg>
            }
            onClick={() => navigate('/student/dashboard')}
          />
        </div>
      </main>

      {/* Footer strip */}
      <div style={{ borderTop: `1px solid var(--ds-border)`, padding: '16px 32px', textAlign: 'center' }}>
        <p style={{ fontSize: 13, color: 'var(--ds-text-subtle)' }}>
          © {new Date().getFullYear()} Shri Mata Vaishno Devi University · Katra, Jammu &amp; Kashmir
        </p>
      </div>
    </div>
  );
}
