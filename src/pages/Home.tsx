import { useState, useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { InternshipCard, type InternshipListing } from '@/components/InternshipCard';
import { SiteHeader, SiteFooter } from '@/components/SiteLayout';
import smvduLogo from '../assets/SMVDU_Logo_144.png';
import smvduLogo72Webp from '../assets/SMVDU_Logo_72.webp';
import smvduLogo144Webp from '../assets/SMVDU_Logo_144.webp';

const LOGO_WEBP_SRCSET = `${smvduLogo72Webp} 1x, ${smvduLogo144Webp} 2x`;

// Palette

const C = {
  navy:       'var(--ds-brand)', // primary brand — Deep Maroon
  navyMid:    'var(--ds-brand-hover)',
  navyLight:  'var(--ds-brand-strong)',
  maroon:     'var(--ds-brand)',
  maroonLight:'var(--ds-brand-strong)',
  green:      'var(--ds-gold)', // Institutional Gold — DECORATIVE ONLY
  greenLight: 'var(--ds-gold-dark)',
  offWhite:   'var(--ds-bg)',
  warmGray:   'var(--ds-hover-bg)',
  rule:       'var(--ds-border)',
  text:       'var(--ds-text-strong)',
  textMuted:  'var(--ds-text-body)',
  textSubtle: 'var(--ds-text-secondary)',
  white:      'var(--ds-surface)',
} as const;

// Nav

const navLinks = [
  { label: 'Home',     href: '#home' },
  { label: 'Internship', href: '#internships' },
  { label: 'About Us', href: '/about', isRoute: true },
  { label: 'Resume',   href: '#resume' },
];

// Social icon paths
const SocialIcons = {
  Facebook: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>
    </svg>
  ),
  LinkedIn: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2z"/><circle cx="4" cy="4" r="2"/>
    </svg>
  ),
  Twitter: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
    </svg>
  ),
  YouTube: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
      <path d="M22.54 6.42a2.78 2.78 0 0 0-1.95-1.96C18.88 4 12 4 12 4s-6.88 0-8.59.46A2.78 2.78 0 0 0 1.46 6.42 29 29 0 0 0 1 12a29 29 0 0 0 .46 5.58A2.78 2.78 0 0 0 3.41 19.6C5.12 20 12 20 12 20s6.88 0 8.59-.46a2.78 2.78 0 0 0 1.95-1.95A29 29 0 0 0 23 12a29 29 0 0 0-.46-5.58z"/><polygon points="9.75 15.02 15.5 12 9.75 8.98 9.75 15.02" fill="var(--ds-navy-text)"/>
    </svg>
  ),
  Instagram: () => (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5"/><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/><line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/>
    </svg>
  ),
};

function Header({ onLoginClick, onResumeClick }: { onLoginClick: () => void; onResumeClick: () => void }) {
  const [mobileOpen, setMobileOpen] = useState(false);
  const navigate = useNavigate();

  // Utility bar colors
  const utilBg   = 'var(--ds-util-bg)';
  const utilText = 'rgba(255,255,255,0.85)';
  const orange   = 'var(--ds-orange)';

  return (
    <header style={{ position: 'sticky', top: 0, zIndex: 100 }}>

      {/*  Tier 1: Utility bar — full width, no container */}
      <div style={{ background: utilBg }}>
        <div className="util-bar">
          <span className="util-bar-lang">English</span>
          <div className="util-bar-socials">
            {(
              [
                { Icon: SocialIcons.Facebook,  href: 'https://www.bing.com/ck/a?!&&p=afe71fc736bce6cd456bd13f4e26bf3b64ddf467b4d8495a6a4a30a31c66f4a1JmltdHM9MTc5MDM4MDgwMA&ptn=3&ver=2&hsh=4&fclid=28316160-f81a-6914-3a5d-761bf9b36870&psq=SMVDU+facebook&u=a1aHR0cHM6Ly93d3cuZmFjZWJvb2suY29tL1NNVkRVbml2ZXJzaXR5Lw' },
                { Icon: SocialIcons.LinkedIn,  href: 'https://www.bing.com/ck/a?!&&p=db4c1191ffe0a46d3bf427c65eee61d843e2560c5ac2d5a19b8398a8a1afce56JmltdHM9MTc5MDM4MDgwMA&ptn=3&ver=2&hsh=4&fclid=28316160-f81a-6914-3a5d-761bf9b36870&psq=SMVDU+linkedin&u=a1aHR0cHM6Ly9pbi5saW5rZWRpbi5jb20vc2Nob29sL3NtdmR1bml2ZXJzaXR5Lw' },
                { Icon: SocialIcons.Twitter,   href: 'https://www.bing.com/ck/a?!&&p=61aeda0ecb6b58033fa1d286c9fc0bb6efad9e897d67410d04b2ad6300d0c3b8JmltdHM9MTc5MDM4MDgwMA&ptn=3&ver=2&hsh=4&fclid=28316160-f81a-6914-3a5d-761bf9b36870&psq=SMVDU++twitter&u=a1aHR0cHM6Ly94LmNvbS9zbXZkdW9mZmljaWFs' },
                { Icon: SocialIcons.YouTube,   href: 'https://www.bing.com/ck/a?!&&p=86e47ccbc952e92f7714989135bafd48f003f1b422d6b5d20ed8d39b05347cf7JmltdHM9MTc5MDM4MDgwMA&ptn=3&ver=2&hsh=4&fclid=28316160-f81a-6914-3a5d-761bf9b36870&psq=SMVDU+Youtube&u=a1aHR0cHM6Ly93d3cueW91dHViZS5jb20vQFNNVkRVbml2ZXJzaXR5L3ZpZGVvcw' },
                { Icon: SocialIcons.Instagram, href: 'https://www.bing.com/ck/a?!&&p=bb8d8306c53d65bed43a9ddb7e81b596ca2a410508987388969b2fbd35a985a6JmltdHM9MTc5MDM4MDgwMA&ptn=3&ver=2&hsh=4&fclid=28316160-f81a-6914-3a5d-761bf9b36870&psq=SMVDU+Instagram&u=a1aHR0cHM6Ly93d3cuaW5zdGFncmFtLmNvbS9zbXZkdW5pdmVyc2l0eW9mZmljaWFsLw' },
              ] as const
            ).map(({ Icon, href }, i) => (
              <a key={i} href={href}>
                <Icon />
              </a>
            ))}
          </div>
        </div>
      </div>

      {/*Tier 2: Brand bar */}
      <div style={{ background: 'var(--ds-surface)', borderBottom: `1px solid var(--ds-border)` }}>
        <div className="brand-bar-inner">
          {/* Logo + name */}
          <a href="#home" style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', flexShrink: 0 }}>
            <picture style={{ display: 'contents' }}>
              <source type="image/webp" srcSet={LOGO_WEBP_SRCSET} />
              <img src={smvduLogo} alt="SMVDU Logo" width={146} height={144} className="brand-logo" />
            </picture>

            <div>
              <p style={{
                fontSize: 'clamp(18px, 2.2vw, 26px)', fontWeight: 800,
                color: 'var(--ds-navy-text)', lineHeight: 1.0, margin: 0,
                fontFamily: "'Inter', system-ui, sans-serif",
              }}>
                Shri Mata Vaishno Devi University
              </p>
              <p style={{
                fontSize: 14, color: 'var(--ds-text-body)', marginTop: 4, lineHeight: 1.4,
              }}>
                A State University recognized under Section 2&nbsp;(f) &amp; 12&nbsp;(B) of UGC Act of 1956
              </p>
            </div>
          </a>

          {/* Desktop nav + CTA */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4 }} className="hidden md:flex">
            {navLinks.map(l => (
              <a
                key={l.label}
                href={l.label === 'Resume' ? '/resume' : l.href}
                onClick={
                  l.isRoute
                    ? (e) => { e.preventDefault(); navigate(l.href); }
                    : l.label === 'Resume'
                      ? (e) => { e.preventDefault(); onResumeClick(); }
                      : undefined
                }
                style={{
                  fontSize: 15, fontWeight: 600,
                  color: 'var(--ds-text-body)', padding: '8px 16px',
                  textDecoration: 'none', borderRadius: 4, cursor: 'pointer',
                  transition: 'color 120ms, background 120ms',
                  whiteSpace: 'nowrap',
                }}
                onMouseEnter={e => {
                  (e.currentTarget as HTMLAnchorElement).style.color = utilBg;
                  (e.currentTarget as HTMLAnchorElement).style.background = 'var(--ds-hover-bg)';
                }}
                onMouseLeave={e => {
                  (e.currentTarget as HTMLAnchorElement).style.color = 'var(--ds-text-body)';
                  (e.currentTarget as HTMLAnchorElement).style.background = 'none';
                }}>
                {l.label}
              </a>
            ))}
          </div>

          {/* Mobile hamburger */}
          <button
            className="md:hidden"
            onClick={() => setMobileOpen(!mobileOpen)}
            style={{ padding: 6, color: utilBg, background: 'none', border: 'none', cursor: 'pointer' }}
          >
            <svg width="22" height="22" viewBox="0 0 22 22" fill="none">
              {mobileOpen
                ? <path d="M4 4l14 14M18 4L4 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                : <path d="M3 5.5h16M3 11h16M3 16.5h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
              }
            </svg>
          </button>
        </div>

        {/* Mobile menu */}
        {mobileOpen && (
          <div style={{ borderTop: `1px solid var(--ds-border)`, padding: '12px 24px 16px', background: 'var(--ds-surface)' }} className="md:hidden">
            {navLinks.map(l => (
              <a key={l.label} href={l.href}
                onClick={(e) => {
                  setMobileOpen(false);
                  if (l.isRoute) { e.preventDefault(); navigate(l.href); }
                }}
                style={{
                  display: 'block', padding: '10px 0',
                  fontSize: 15, fontWeight: 600, color: utilBg,
                  borderBottom: `1px solid var(--ds-x-bd-eef1f4)`, textDecoration: 'none',
                }}>
                {l.label}
              </a>
            ))}
          </div>
        )}
      </div>
    </header>
  );
}

// Hero

function Hero({ onStudentLogin, onFacultyLogin }: { onStudentLogin: () => void; onFacultyLogin: () => void }) {
  // Light saffron palette for hero
  const saffron      = 'var(--ds-surface-warm)';
  const saffronDeep  = 'var(--ds-warm-accent)';
  const saffronRule  = 'var(--ds-warm-border)';
  const textDark     = 'var(--ds-navy-text)';

  return (
    <section id="home" style={{ background: saffron, position: 'relative', overflow: 'hidden' }}>
      {/* Top accent stripe */}
      <div style={{ height: 3, background: 'var(--ds-brand)' }} />

      {/* Container lifted 50px via negative margin-top on outer wrapper */}
      <div style={{ marginTop: -50, paddingTop: 50 }}>
        <div className="hero-inner">

          {/* Left: text content */}
          <div>
            {/* Kicker */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 24 }}>
              <div style={{ width: 28, height: 2, background: 'var(--ds-brand)', borderRadius: 2 }} />
              <p style={{ fontSize: 13, fontWeight: 700, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--ds-brand-text)' }}>
                Academic Platform · Katra, J&K
              </p>
            </div>

            {/* Main heading */}
            <h1 className="font-garamond" style={{
              fontSize: 'clamp(52px, 6vw, 82px)', fontWeight: 500,
              color: textDark, lineHeight: 1.0, letterSpacing: '-0.01em',
              marginBottom: 16,
            }}>
              SMVDU Setu
            </h1>

            <p className="font-garamond" style={{
              fontSize: 'clamp(17px, 2vw, 22px)',
              color: 'var(--ds-brand-text)', marginBottom: 18, lineHeight: 1.4,
            }}>
              "Bridging Students, Faculty &amp; Opportunities"
            </p>

            <p style={{
              fontSize: 17, color: 'var(--ds-text-body)', lineHeight: 1.8,
              maxWidth: 500, marginBottom: 44,
            }}>
              A unified academic platform for Shri Mata Vaishno Devi University — connecting
              students with faculty, internship opportunities, and real-world projects
              across departments.
            </p>

            {/* Login cards */}
            <div className="login-cards-row">
              <LoginCard
                role="STUDENT"
                sub="Access internship and project opportunities."
                accent="var(--ds-orange)"
                labelColor="var(--ds-warning-text)"
                onClick={onStudentLogin}
                dark={false}
              />
              <LoginCard
                role="FACULTY"
                sub="Create opportunities and guide students."
                accent={C.navy}
                labelColor="var(--ds-brand-text)"
                onClick={onFacultyLogin}
                dark={false}
              />
            </div>
          </div>

          {/* Right: SMVDU college image */}
          <div className="hero-image-col">
            {/* Glowing border frame */}
            <div style={{
              position: 'absolute', top: -4, left: -4,
              width: 'calc(100% + 8px)', height: 'calc(100% + 8px)',
              borderRadius: 14,
              background: 'transparent',
              boxShadow: '0 0 0 2px var(--ds-x-bd-fff3e0), 0 0 18px 4px rgba(255,243,224,0.45), 0 0 40px 8px rgba(255,243,224,0.20)',
              zIndex: 0,
              pointerEvents: 'none',
            }} />
            <img
              src="https://smvdu.ac.in/wp-content/uploads/2023/07/dsc_001011ff1-1.jpg"
              alt="SMVDU University Campus, Katra — Aerial View"
              width={651}
              height={465}
              fetchPriority="high"
              decoding="async"
              style={{
                width: '100%', height: 420,
                objectFit: 'cover', display: 'block',
                borderRadius: 10, position: 'relative', zIndex: 1,
                border: '6px solid var(--ds-x-bd-fff3e0)',
                boxShadow: '0 0 0 1px var(--ds-x-bd-fff3e0), 0 0 20px 6px rgba(255,243,224,0.5), 0 0 40px 12px rgba(255,243,224,0.3), 0 0 60px 18px rgba(255,243,224,0.15)',
              }}
            />
            {/* Caption overlay */}
            <div style={{
              position: 'absolute', bottom: 0, left: 0, right: 0, zIndex: 2,
              background: 'linear-gradient(transparent, rgba(26,39,68,0.72))',
              padding: '32px 20px 16px',
              borderBottomLeftRadius: 10, borderBottomRightRadius: 10,
            }}>
              <p style={{ fontSize: 14, fontWeight: 600, color: 'rgba(255,255,255,0.90)', letterSpacing: '0.06em' }}>
                Shri Mata Vaishno Devi University · Katra, J&K
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* Bottom wave/fade into next section */}
      <div style={{
        height: 36,
        background: `linear-gradient(to bottom, transparent, var(--ds-surface))`,
      }} />
    </section>
  );
}

function LoginCard({
  role, sub, accent, labelColor, onClick, dark = true,
}: {
  role: string; sub: string; accent: string; labelColor?: string; onClick: () => void; dark?: boolean;
}) {
  const [hovered, setHovered] = useState(false);
  const bg       = dark ? (hovered ? 'rgba(255,255,255,0.10)' : 'rgba(255,255,255,0.06)')
                        : (hovered ? 'var(--ds-x-bg-fff0dc)' : 'var(--ds-x-bg-ffe8cc)');
  const border   = dark ? (hovered ? 'rgba(255,255,255,0.30)' : 'rgba(255,255,255,0.14)')
                        : (hovered ? 'var(--ds-border-strong)' : 'var(--ds-border)');
  const titleCol = dark ? C.white : 'var(--ds-navy-text)';
  const subCol   = dark ? 'rgba(255,255,255,0.50)' : C.textMuted;
  return (
    <button
      onClick={onClick}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        background: bg,
        borderTop: `3px solid ${accent}`,
        borderRight: `1px solid ${border}`,
        borderBottom: `1px solid ${border}`,
        borderLeft: `1px solid ${border}`,
        borderRadius: 6, padding: '22px 28px', cursor: 'pointer',
        textAlign: 'left', width: 240,
        transition: 'background 200ms, border-color 200ms',
      }}
    >
      <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.18em', textTransform: 'uppercase', color: labelColor ?? accent, marginBottom: 8 }}>
        {role}
      </p>
      <p className="font-garamond" style={{ fontSize: 23, fontWeight: 500, color: titleCol, lineHeight: 1.2, marginBottom: 8 }}>
        {role.charAt(0) + role.slice(1).toLowerCase()} Login
        <span style={{ marginLeft: 8, fontSize: 19, opacity: 0.6 }}>→</span>
      </p>
      <p style={{ fontSize: 14, color: subCol, lineHeight: 1.5 }}>{sub}</p>
    </button>
  );
}

// What is section 

function WhatIsSection() {
  return (
    <section id="about" style={{ background: 'var(--ds-surface)', padding: '52px 0' }}>
      <div className="section-inner">

        {/* Section header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 36 }}>
          <span className="font-code" style={{ fontSize: 13, color: 'var(--ds-text-secondary)', letterSpacing: '0.08em' }}>01</span>
          <div style={{ flex: 1, height: 1, background: 'var(--ds-border)' }} />
          <p style={{
            fontSize: 13, fontWeight: 600, letterSpacing: '0.16em',
            textTransform: 'uppercase', color: 'var(--ds-text-body)',
          }}>
            About the Platform
          </p>
        </div>

        <div className="whatis-grid">

          <div>
            <h2 className="font-garamond" style={{
              fontSize: 'clamp(34px, 4vw, 50px)', fontWeight: 500,
              color: 'var(--ds-brand-text)', lineHeight: 1.1, marginBottom: 24,
              letterSpacing: '-0.01em',
            }}>
              What is<br />SMVDU-Setu?
            </h2>
            <div style={{ width: 40, height: 2, background: 'var(--ds-brand)', marginBottom: 28 }} />
            <p style={{ fontSize: 17, color: 'var(--ds-text-body)', lineHeight: 1.8, marginBottom: 16 }}>
              SMVDU-Setu is a centralized academic project and internship management platform
              developed for Shri Mata Vaishno Devi University. It brings students, faculty and
              academic coordinators together to manage project and internship activities through
              structured, transparent and role-based workflows.
            </p>
            <p style={{ fontSize: 17, color: 'var(--ds-text-body)', lineHeight: 1.8 }}>
              From student submissions and faculty mentor allocation to evaluation panel
              management, academic scheduling and administrative coordination, SMVDU-Setu
              provides a unified digital environment for managing the academic project and
              internship lifecycle.
            </p>
          </div>

          <div>
            <div style={{
              background: 'var(--ds-surface)',
              borderTop: `1px solid var(--ds-border)`,
              borderRight: `1px solid var(--ds-border)`,
              borderBottom: `1px solid var(--ds-border)`,
              borderLeft: `3px solid var(--ds-brand)`,
              borderRadius: 4, padding: '28px 32px', marginBottom: 20,
            }}>
              <p className="font-garamond" style={{ fontSize: 20, color: 'var(--ds-brand-text)', lineHeight: 1.5,  }}>
                Connecting students, faculty and academic administration through one
                integrated platform for academic projects and internships.
              </p>
            </div>
            <div className="whatis-feature-grid">
              {[
                { label: 'Project Management', desc: 'Team submissions, mentor allocation and project coordination.' },
                { label: 'Internship Management', desc: 'Internship submissions, publication and evaluation coordination.' },
                { label: 'Evaluation Coordination', desc: 'Project and internship panels, assignments and academic evaluation workflows.' },
                { label: 'Academic Administration', desc: 'Scheduling, notifications and school-level coordination.' },
              ].map(item => (
                <div key={item.label} style={{
                  padding: '16px 18px',
                  background: 'var(--ds-surface)',
                  border: `1px solid var(--ds-border)`,
                  borderRadius: 4,
                }}>
                  <p style={{ fontSize: 15, fontWeight: 600, color: 'var(--ds-brand-text)', marginBottom: 4 }}>{item.label}</p>
                  <p style={{ fontSize: 14, color: 'var(--ds-text-body)', lineHeight: 1.5 }}>{item.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

// Internship Listings 

function SkeletonCard() {
  return (
    <div style={{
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
      <div style={{ width: '85%', height: 14, background: 'var(--ds-surface-subtle)', borderRadius: 4 }} />
      <div style={{ flex: 1, minHeight: 20 }} />
      <div style={{ height: 1, background: 'var(--ds-surface-subtle)' }} />
      <div style={{ width: '60%', height: 13, background: 'var(--ds-surface-subtle)', borderRadius: 4 }} />
    </div>
  );
}

type ModeFilter = 'ALL' | 'ONLINE' | 'OFFLINE' | 'HYBRID';
type SortKey = 'name' | 'duration-asc' | 'duration-desc';

const MODE_FILTERS: { value: ModeFilter; label: string }[] = [
  { value: 'ALL', label: 'All' },
  { value: 'ONLINE', label: 'Online' },
  { value: 'OFFLINE', label: 'Offline' },
  { value: 'HYBRID', label: 'Hybrid' },
];

// Best-effort duration in days from free text such as "8 weeks" or "2 months".
// Returns null when no recognisable duration is present; the source value is never changed.
function parseDurationDays(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = /(\d+(?:\.\d+)?)\s*(day|week|month|year)s?/i.exec(raw);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = m[2].toLowerCase();
  const perUnit = unit === 'day' ? 1 : unit === 'week' ? 7 : unit === 'month' ? 30 : 365;
  return n * perUnit;
}

const controlStyle: React.CSSProperties = {
  width: '100%', boxSizing: 'border-box', height: 42, padding: '0 12px',
  fontSize: 15, color: 'var(--ds-text-strong)', background: 'var(--ds-surface)',
  border: '1px solid var(--ds-border-strong)', borderRadius: 6,
};

function InternshipListings() {
  const [listings, setListings]   = useState<InternshipListing[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);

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
          console.error('[InternshipListings] fetch error:', err);
          setError('Unable to load internship listings. Please try again later.');
          setLoading(false);
        }
      });

    return () => { cancelled = true; controller.abort(); };
  }, []);

  // Normalise raw school strings so variant spellings map to one canonical name
  function normaliseSchool(raw: string): string {
    const s = raw.trim();

    // Electronics / ECE variants
    if (/electronics/i.test(s)) {
      return 'School of Electronics and Communication Engineering';
    }
    // Civil Engineering variants
    if (/civil/i.test(s)) {
      return 'School of Civil Engineering';
    }
    // Mechanical Engineering variants
    if (/mechanical/i.test(s)) {
      return 'School of Mechanical Engineering';
    }
    // Computer Science variants (handles both '&' and 'and')
    if (/computer\s+science/i.test(s)) {
      return 'School of Computer Science and Engineering';
    }

    return s || 'Other';
  }

  // Client-side discovery controls (operate only on the already loaded listings)
  const [query, setQuery]               = useState('');
  const [modeFilter, setModeFilter]     = useState<ModeFilter>('ALL');
  const [schoolFilter, setSchoolFilter] = useState('ALL');
  const [sortKey, setSortKey]           = useState<SortKey>('name');

  const allSchools = useMemo(
    () => Array.from(new Set(listings.map(i => normaliseSchool(i.school || '')))).sort(),
    [listings],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matches = listings.filter(item => {
      const school = normaliseSchool(item.school || '');
      if (modeFilter !== 'ALL' && (item.mode || '').toUpperCase() !== modeFilter) return false;
      if (schoolFilter !== 'ALL' && school !== schoolFilter) return false;
      if (!q) return true;
      const haystack = [
        item.mentorName, String(item.professorId ?? ''), item.internshipTitle,
        item.internshipArea, item.school, school, item.designation,
      ].filter(Boolean).join(' ').toLowerCase();
      return haystack.includes(q);
    });
    const byName = (a: InternshipListing, b: InternshipListing) =>
      (a.mentorName || '').localeCompare(b.mentorName || '');
    return [...matches].sort((a, b) => {
      if (sortKey === 'name') return byName(a, b);
      const da = parseDurationDays(a.timePeriod);
      const db = parseDurationDays(b.timePeriod);
      if (da === null && db === null) return byName(a, b);
      if (da === null) return 1;   // missing / unrecognised durations always last
      if (db === null) return -1;
      return da === db ? byName(a, b) : sortKey === 'duration-asc' ? da - db : db - da;
    });
  }, [listings, query, modeFilter, schoolFilter, sortKey]);

  // Group the displayed results by school
  const listingsBySchool = filtered.reduce((acc, item) => {
    const school = normaliseSchool(item.school || '');
    if (!acc[school]) {
      acc[school] = [];
    }
    acc[school].push(item);
    return acc;
  }, {} as Record<string, InternshipListing[]>);

  const schools = Object.keys(listingsBySchool).sort();
  const filtersActive = query.trim() !== '' || modeFilter !== 'ALL' || schoolFilter !== 'ALL' || sortKey !== 'name';
  const clearFilters = () => { setQuery(''); setModeFilter('ALL'); setSchoolFilter('ALL'); setSortKey('name'); };

  return (
    <section id="internships" style={{ background: 'var(--ds-surface)', padding: '48px 0' }}>
      <div className="section-inner">

        {/* Section header */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 48 }}>
          <span className="font-code" style={{ fontSize: 13, color: 'var(--ds-text-secondary)', letterSpacing: '0.08em' }}>02</span>
          <div style={{ flex: 1, height: 1, background: 'var(--ds-border)' }} />
          <p style={{ fontSize: 13, fontWeight: 600, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-text-body)' }}>
            Internship Listings
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', flexWrap: 'wrap', gap: 16, marginBottom: 36 }}>
          <div>
            <h2 className="font-garamond" style={{
              fontSize: 'clamp(30px, 3.5vw, 44px)', fontWeight: 500,
              color: 'var(--ds-brand-text)', lineHeight: 1.1, letterSpacing: '-0.01em', marginBottom: 10,
            }}>
              Academic Opportunities
            </h2>
            <p style={{ fontSize: 16, color: 'var(--ds-text-body)', maxWidth: 560 }}>
              Explore faculty-led projects and academic opportunities across different schools and departments at SMVDU.
            </p>
          </div>

          {/* Live count badge */}
          {!loading && !error && (
            <span style={{
              padding: '6px 14px',
              background: 'var(--ds-brand-soft)',
              color: 'var(--ds-brand-text)',
              border: '1px solid var(--ds-brand-soft-border)',
              borderRadius: 20,
              fontSize: 14,
              fontWeight: 600,
              whiteSpace: 'nowrap',
            }}>
              {filtered.length} {filtered.length === 1 ? 'listing' : 'listings'}
            </span>
          )}
        </div>

        {/* Error state */}
        {error && (
          <div style={{
            padding: '20px 24px',
            background: 'var(--ds-error-soft)',
            border: '1px solid var(--ds-error-border)',
            borderRadius: 8,
            color: 'var(--ds-error)',
            fontSize: 15,
            display: 'flex',
            alignItems: 'center',
            gap: 10,
          }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            {error}
          </div>
        )}

        {/* Skeleton loaders */}
        {loading && (
          <>
            <style>{`@keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.5} }`}</style>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 20 }}>
              {Array.from({ length: 4 }).map((_, i) => <SkeletonCard key={i} />)}
            </div>
          </>
        )}

        {/* Card grid by school */}
        {!loading && !error && listings.length === 0 && (
          <p style={{ fontSize: 15, color: 'var(--ds-text-body)', padding: '32px 0' }}>
            No internship listings are available at the moment. Check back soon.
          </p>
        )}

        {!loading && !error && listings.length > 0 && (
          <div role="search" aria-label="Filter academic opportunities" style={{ marginBottom: 32 }}>
            <div className="opp-toolbar">
              <input
                type="search"
                value={query}
                onChange={e => setQuery(e.target.value)}
                placeholder="Search faculty, ID, domain, description or school"
                aria-label="Search opportunities"
                style={controlStyle}
              />
              <select
                value={schoolFilter}
                onChange={e => setSchoolFilter(e.target.value)}
                aria-label="Filter by school"
                style={controlStyle}
              >
                <option value="ALL">All schools</option>
                {allSchools.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
              <select
                value={sortKey}
                onChange={e => setSortKey(e.target.value as SortKey)}
                aria-label="Sort opportunities"
                style={controlStyle}
              >
                <option value="name">Sort: Faculty name</option>
                <option value="duration-asc">Sort: Duration (shortest first)</option>
                <option value="duration-desc">Sort: Duration (longest first)</option>
              </select>
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 12 }}>
              {MODE_FILTERS.map(f => {
                const active = modeFilter === f.value;
                return (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setModeFilter(f.value)}
                    style={{
                      padding: '7px 16px', fontSize: 14, fontWeight: 600, borderRadius: 20, cursor: 'pointer',
                      border: `1px solid ${active ? 'var(--ds-brand)' : 'var(--ds-border-strong)'}`,
                      background: active ? 'var(--ds-brand)' : 'var(--ds-surface)',
                      color: active ? 'var(--ds-on-brand)' : 'var(--ds-text-body)',
                    }}
                  >
                    {f.label}
                  </button>
                );
              })}
              {filtersActive && (
                <button
                  type="button"
                  onClick={clearFilters}
                  style={{ marginLeft: 4, padding: '7px 8px', fontSize: 14, fontWeight: 600, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer', textDecoration: 'underline' }}
                >
                  Clear filters
                </button>
              )}
              <span role="status" aria-live="polite" style={{ marginLeft: 'auto', fontSize: 14, color: 'var(--ds-text-body)' }}>
                Showing {filtered.length} of {listings.length}
              </span>
            </div>
          </div>
        )}

        {!loading && !error && listings.length > 0 && filtered.length === 0 && (
          <div style={{ padding: '32px 0', fontSize: 15, color: 'var(--ds-text-body)' }}>
            <p style={{ marginBottom: 12 }}>No opportunities match your search or filters.</p>
            <button
              type="button"
              onClick={clearFilters}
              style={{ padding: '8px 16px', fontSize: 14, fontWeight: 600, color: 'var(--ds-brand-text)', background: 'var(--ds-surface)', border: '1px solid var(--ds-brand)', borderRadius: 6, cursor: 'pointer' }}
            >
              Clear filters
            </button>
          </div>
        )}

        {!loading && !error && filtered.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 48 }}>
            {schools.map(school => (
              <div key={school}>
                {/* School heading */}
                <h3 style={{
                  fontSize: 24,
                  fontWeight: 600,
                  color: 'var(--ds-brand-text)',
                  marginBottom: 20,
                  paddingBottom: 12,
                  borderBottom: `2px solid var(--ds-brand-strong)`,
                }}>
                  {school}
                  <span style={{
                    marginLeft: 12, padding: '2px 10px', fontSize: 13, fontWeight: 600, verticalAlign: 'middle',
                    color: 'var(--ds-brand-text)', background: 'var(--ds-brand-soft)', border: '1px solid var(--ds-brand-soft-border)', borderRadius: 20,
                  }}>
                    {listingsBySchool[school].length}
                  </span>
                </h3>
                {/* Cards for this school */}
                <div className="opp-grid">
                  {listingsBySchool[school].map(item => (
                    <InternshipCard key={item.professorId} item={item} />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

// Footer 

interface LinkItem {
  label: string;
  href?: string;
  onClick?: () => void;
  isExternal?: boolean;
}

interface FooterProps {
  onStudentLoginClick?: () => void;
  onFacultyLoginClick?: () => void;
}

function Footer({ onStudentLoginClick, onFacultyLoginClick }: FooterProps) {
  // Official SMVDU institutional URLs
  const usefulLinks: LinkItem[] = [
    {
      label: 'SMVDU Official Website',
      href: 'https://www.smvdu.ac.in/',
      isExternal: true,
    },
    {
      label: 'Academic Calendar',
      href: 'https://www.smvdu.ac.in/index.php/academics/academic-calendar',
      isExternal: true,
    },
    {
      label: 'Examination Portal',
      href: 'https://www.smvdu.ac.in/index.php/examinations',
      isExternal: true,
    },
    {
      label: 'Library Resources',
      href: 'https://library.smvdu.ac.in/',
      isExternal: true,
    },
    {
      label: 'Student Grievance Cell',
      href: 'https://www.smvdu.ac.in/index.php/grievance-redressal-cell',
      isExternal: true,
    },
  ];

  // Internal platform navigation & modal triggers
  const platformLinks: LinkItem[] = [
    { label: 'Student Login', onClick: onStudentLoginClick },
    { label: 'Faculty Login', onClick: onFacultyLoginClick },
    { label: 'About Us', href: '/about' },
    { label: 'About SMVDU Setu', href: '#about' },
    { label: 'Contact Support', href: 'mailto:support@smvdusetu.ac.in' },
  ];

  const renderLink = (item: LinkItem) => {
    if (item.onClick) {
      return (
        <li key={item.label}>
          <button
            type="button"
            onClick={item.onClick}
            style={{
              fontSize: 15, color: 'var(--ds-ink)',
              background: 'none', border: 'none', cursor: 'pointer',
              padding: 0, textAlign: 'left',
              transition: 'color 150ms',
            }}
            onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-brand-text)')}
            onMouseLeave={e => (e.currentTarget.style.color = 'var(--ds-ink)')}
          >
            {item.label}
          </button>
        </li>
      );
    }

    return (
      <li key={item.label}>
      <a
        href={item.href}
        target={item.isExternal ? '_blank' : undefined}
        rel={item.isExternal ? 'noopener noreferrer' : undefined}
        style={{
          fontSize: 15, color: 'var(--ds-ink)',
          textDecoration: 'none', transition: 'color 150ms',
          display: 'flex', alignItems: 'center', gap: 6,
        }}
        onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-brand-text)')}
        onMouseLeave={e => (e.currentTarget.style.color = 'var(--ds-ink)')}
      >
        {item.isExternal && <span style={{ width: 4, height: 4, borderRadius: '50%', background: 'var(--ds-orange)', flexShrink: 0 }} />}
        {item.label}
      </a>
      </li>
    );
  };

  return (
    <footer style={{ background: 'var(--ds-surface-warm)' }}>
      {/* Top accent rule */}
      <div style={{ height: 3, background: 'var(--ds-brand)' }} />

      {/* Main footer body */}
      <div className="footer-inner">
        <div className="footer-grid">

          {/* University info */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <div style={{
                width: 34, height: 34, borderRadius: '50%',
                background: 'var(--ds-brand)',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <span className="font-garamond" style={{ color: 'var(--ds-on-brand)', fontSize: 18, fontWeight: 500 }}>S</span>
              </div>
              <div>
                <p className="font-garamond" style={{ fontSize: 17, fontWeight: 600, color: 'var(--ds-navy-text)', lineHeight: 1.2 }}>SMVDU Setu</p>
                <p style={{ fontSize: 11, color: 'var(--ds-warm-ink)', letterSpacing: '0.1em', textTransform: 'uppercase' }}>Academic Platform</p>
              </div>
            </div>
            <p style={{ fontSize: 15, color: 'var(--ds-ink)', lineHeight: 1.75, marginBottom: 16 }}>
              Shri Mata Vaishno Devi University<br />
              Sub Post Office Kakryal<br />
              Katra, Reasi, Jammu &amp; Kashmir — 182320
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {[
                { icon: '✉', text: 'info@smvdu.ac.in' },
                { icon: '☎', text: '+91-1991-285534' },
                { icon: '🌐', text: 'www.smvdu.ac.in' },
              ].map(c => (
                <p key={c.text} style={{ fontSize: 14, color: 'var(--ds-ink)', display: 'flex', alignItems: 'center', gap: 8 }}>
                  {c.icon} {c.text}
                </p>
              ))}
            </div>
          </div>

          {/* Useful links */}
          <div>
            <p style={{
              fontSize: 12, fontWeight: 700, letterSpacing: '0.16em',
              textTransform: 'uppercase', color: 'var(--ds-warm-ink)',
              marginBottom: 16,
            }}>
              Useful Links
            </p>
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 9 }}>
              {usefulLinks.map(renderLink)}
            </ul>
          </div>

          {/* Platform */}
          <div>
            <p style={{
              fontSize: 12, fontWeight: 700, letterSpacing: '0.16em',
              textTransform: 'uppercase', color: 'var(--ds-warm-ink)',
              marginBottom: 16,
            }}>
              Platform
            </p>
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {platformLinks.map(renderLink)}
            </ul>
          </div>

          {/* Student Support — standalone 4th column */}
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-warm-ink)', marginBottom: 16 }}>
              Student Support
            </p>
            <div style={{ padding: '16px 18px', background: 'color-mix(in srgb, var(--ds-surface) 55%, transparent)', border: '1px solid var(--ds-warm-border)', borderRadius: 4 }}>
              <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-navy-text)', marginBottom: 6 }}>Help Desk Hours</p>
              <p style={{ fontSize: 14, color: 'var(--ds-ink)', lineHeight: 1.6 }}>
                Mon – Fri<br />9:00 AM – 5:00 PM
              </p>
              <p style={{ fontSize: 14, color: 'var(--ds-ink)', marginTop: 10 }}>
                <a href="mailto:setu@smvdu.ac.in" style={{ color: 'var(--ds-brand-text)', textDecoration: 'none', fontWeight: 600 }}>
                  setu@smvdu.ac.in
                </a>
              </p>
            </div>
          </div>
        </div>

        {/* Divider */}
        <div style={{ height: 1, background: 'var(--ds-warm-border)', marginBottom: 24 }} />

        {/* Bottom bar */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
          <p style={{ fontSize: 14, color: 'var(--ds-ink-muted)' }}>
            © {new Date().getFullYear()} Shri Mata Vaishno Devi University. All rights reserved.
            &nbsp;·&nbsp; SMVDU Setu Academic Portal
          </p>
          <div style={{ display: 'flex', gap: 20 }}>
            {['Privacy Policy', 'Terms of Use', 'Accessibility'].map(l => (
              <a key={l} href="#" style={{ fontSize: 14, color: 'var(--ds-ink-muted)', textDecoration: 'none', transition: 'color 150ms' }}
                onMouseEnter={e => (e.currentTarget.style.color = 'var(--ds-brand-text)')}
                onMouseLeave={e => (e.currentTarget.style.color = 'var(--ds-ink-muted)')}>
                {l}
              </a>
            ))}
          </div>
        </div>
      </div>
    </footer>
  );
}

// Page 

export default function Home() {
  const navigate = useNavigate();
  return (
    <div className="home-page">
      <SiteHeader activePage="Home" />
      <main>
        <Hero onStudentLogin={() => navigate('/login?portal=student')} onFacultyLogin={() => navigate('/login?portal=faculty')} />
        <WhatIsSection />
        <InternshipListings />
      </main>
      <SiteFooter />
    </div>
  );
}
