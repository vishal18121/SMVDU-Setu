import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import smvduLogo from '../assets/SMVDU_Logo_144.png';
import smvduLogo72Webp from '../assets/SMVDU_Logo_72.webp';
import smvduLogo144Webp from '../assets/SMVDU_Logo_144.webp';

const LOGO_WEBP_SRCSET = `${smvduLogo72Webp} 1x, ${smvduLogo144Webp} 2x`;
import { ThemeToggle } from '@/components/ThemeToggle';

// ─── Shared palette ───────────────────────────────────────────────────────────
// Values come from the design tokens in index.css (same colours as before in light mode).
export const SC = {
  navy:     'var(--ds-brand)',
  navyMid:  'var(--ds-brand-hover)',
  utilBg:   'var(--ds-util-bg)',
  rule:     'var(--ds-border)',
  warmGray: 'var(--ds-hover-bg)',
  textMuted:'var(--ds-text-body)',
  white:    'var(--ds-surface)',
  saffron:  'var(--ds-surface-warm)',
} as const;

const SOCIAL_LINKS = [
  { label: 'Facebook',  href: 'https://www.facebook.com/SMVDUniversity/' },
  { label: 'LinkedIn',  href: 'https://in.linkedin.com/school/smvduniversity/' },
  { label: 'Twitter',   href: 'https://x.com/smvduofficial' },
  { label: 'YouTube',   href: 'https://www.youtube.com/@SMVDUniversity/videos' },
  { label: 'Instagram', href: 'https://www.instagram.com/smvduniversityofficial/' },
];

const SocialIcon = ({ name }: { name: string }) => {
  if (name === 'Facebook') return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18 2h-3a5 5 0 0 0-5 5v3H7v4h3v8h4v-8h3l1-4h-4V7a1 1 0 0 1 1-1h3z"/>
    </svg>
  );
  if (name === 'LinkedIn') return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-4 0v7h-4v-7a6 6 0 0 1 6-6zM2 9h4v12H2z"/>
      <circle cx="4" cy="4" r="2"/>
    </svg>
  );
  if (name === 'Twitter') return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
    </svg>
  );
  if (name === 'YouTube') return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M22.54 6.42a2.78 2.78 0 0 0-1.95-1.96C18.88 4 12 4 12 4s-6.88 0-8.59.46A2.78 2.78 0 0 0 1.46 6.42 29 29 0 0 0 1 12a29 29 0 0 0 .46 5.58A2.78 2.78 0 0 0 3.41 19.6C5.12 20 12 20 12 20s6.88 0 8.59-.46a2.78 2.78 0 0 0 1.95-1.95A29 29 0 0 0 23 12a29 29 0 0 0-.46-5.58z"/>
      <polygon points="9.75 15.02 15.5 12 9.75 8.98 9.75 15.02" fill="var(--ds-navy-text)"/>
    </svg>
  );
  // Instagram
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2" y="2" width="20" height="20" rx="5" ry="5"/>
      <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/>
      <line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/>
    </svg>
  );
};

// ─── Nav links shared across all pages ───────────────────────────────────────
const NAV_LINKS = [
  { label: 'Home',       href: '/',         isRoute: true  },
  { label: 'Internship', href: '/#internships', isRoute: false },
  { label: 'About Us',   href: '/about',    isRoute: true  },
  { label: 'Resume',     href: '/resume',   isRoute: true  },
];

// ─── SiteHeader ───────────────────────────────────────────────────────────────
// Identical utility bar + brand bar used on every page.

export function SiteHeader({ activePage }: { activePage?: string }) {
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const utilText = 'rgba(255,255,255,0.85)';

  return (
    <header style={{ position: 'sticky', top: 0, zIndex: 100 }}>

      {/* ── Tier 1: Utility bar — full width, no inner container ── */}
      <div style={{ background: SC.utilBg }}>
        {/* util-bar class handles layout, spacing, height via index.css */}
        <div className="util-bar">
          <span className="util-bar-lang">English</span>
          <div className="util-bar-socials">
            {SOCIAL_LINKS.map(({ label, href }) => (
              <a key={label} href={href} target="_blank" rel="noopener noreferrer" aria-label={label}>
                <SocialIcon name={label} />
              </a>
            ))}
          </div>
        </div>
      </div>

      {/* ── Tier 2: Brand bar ── */}
      <div style={{ background: SC.white, borderBottom: `1px solid ${SC.rule}` }}>
        <div className="brand-bar-inner">

          {/* Logo + university name */}
          <a
            href="/"
            onClick={e => { e.preventDefault(); navigate('/'); }}
            style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', flexShrink: 1, minWidth: 0 }}
          >
            <picture style={{ display: 'contents' }}>
              <source type="image/webp" srcSet={LOGO_WEBP_SRCSET} />
              <img
                src={smvduLogo}
                alt="SMVDU Logo"
                width={146}
                height={144}
                className="brand-logo"
              />
            </picture>
            <div style={{ minWidth: 0 }}>
              <p className="site-brand-title" style={{
                fontSize: 'clamp(16px, 2.2vw, 24px)', fontWeight: 800,
                color: 'var(--ds-navy-text)', lineHeight: 1.05, margin: 0,
              }}>
                Shri Mata Vaishno Devi University
              </p>
              <p className="site-brand-sub" style={{ fontSize: 13, color: SC.textMuted, marginTop: 3, lineHeight: 1.4 }}>
                A State University recognized under Section 2&nbsp;(f) &amp; 12&nbsp;(B) of UGC Act of 1956
              </p>
            </div>
          </a>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
          {/* Desktop nav. No inline display here: the "hidden md:flex" classes decide visibility. */}
          <nav aria-label="Primary" style={{ alignItems: 'center', gap: 4, flexShrink: 0 }} className="hidden md:flex">
            {NAV_LINKS.map(l => {
              const isActive = activePage === l.label;
              return (
                <a
                  key={l.label}
                  href={l.href}
                  aria-current={isActive ? 'page' : undefined}
                  className="site-focus"
                  onClick={l.isRoute ? e => { e.preventDefault(); navigate(l.href); } : undefined}
                  style={{
                    fontSize: 15, fontWeight: isActive ? 700 : 600,
                    color: isActive ? 'var(--ds-brand-text)' : SC.textMuted,
                    padding: '8px 14px',
                    textDecoration: 'none', borderRadius: 4, cursor: 'pointer',
                    background: isActive ? SC.saffron : 'none',
                    borderBottom: isActive ? `2px solid ${SC.navy}` : '2px solid transparent',
                    transition: 'color 120ms, background 120ms',
                    whiteSpace: 'nowrap',
                  }}
                  onMouseEnter={e => {
                    if (!isActive) {
                      (e.currentTarget as HTMLAnchorElement).style.color = 'var(--ds-navy-text)';
                      (e.currentTarget as HTMLAnchorElement).style.background = SC.warmGray;
                    }
                  }}
                  onMouseLeave={e => {
                    if (!isActive) {
                      (e.currentTarget as HTMLAnchorElement).style.color = SC.textMuted;
                      (e.currentTarget as HTMLAnchorElement).style.background = isActive ? SC.saffron : 'none';
                    }
                  }}
                >
                  {l.label}
                </a>
              );
            })}
          </nav>

          <ThemeToggle />

          {/* Mobile hamburger */}
          <button
            type="button"
            className="md:hidden site-focus"
            onClick={() => setMobileOpen(o => !o)}
            style={{
              minWidth: 44, minHeight: 44, flexShrink: 0, padding: 0, textAlign: 'center',
              color: 'var(--ds-navy-text)', background: 'none', border: 'none', cursor: 'pointer',
            }}
            aria-label="Toggle menu"
            aria-expanded={mobileOpen}
            aria-controls="site-mobile-menu"
          >
            <svg width="22" height="22" viewBox="0 0 22 22" fill="none" style={{ display: 'block', margin: '0 auto' }} aria-hidden="true">
              {mobileOpen
                ? <path d="M4 4l14 14M18 4L4 18" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
                : <path d="M3 5.5h16M3 11h16M3 16.5h16" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
              }
            </svg>
          </button>
          </div>
        </div>

        {/* Mobile menu */}
        {mobileOpen && (
          <nav id="site-mobile-menu" aria-label="Mobile" style={{ borderTop: `1px solid ${SC.rule}`, padding: '12px 16px 16px', background: SC.white }} className="md:hidden">
            {NAV_LINKS.map(l => (
              <a
                key={l.label}
                href={l.href}
                aria-current={activePage === l.label ? 'page' : undefined}
                className="site-focus"
                onClick={e => {
                  setMobileOpen(false);
                  if (l.isRoute) { e.preventDefault(); navigate(l.href); }
                }}
                style={{
                  display: 'block', padding: '12px 0', minHeight: 44, boxSizing: 'border-box',
                  fontSize: 15, fontWeight: activePage === l.label ? 700 : 600,
                  color: activePage === l.label ? 'var(--ds-brand-text)' : 'var(--ds-navy-text)',
                  borderBottom: `1px solid ${SC.warmGray}`, textDecoration: 'none',
                }}
              >
                {l.label}
              </a>
            ))}
          </nav>
        )}
      </div>
    </header>
  );
}

// ─── SiteFooter ───────────────────────────────────────────────────────────────
// Full 4-column footer identical to the one in Home.tsx, reusable on every page.

interface FooterLinkItem {
  label: string;
  href?: string;
  onClick?: () => void;
  isExternal?: boolean;
}

export function SiteFooter() {
  const navigate = useNavigate();

  const usefulLinks: FooterLinkItem[] = [
    { label: 'SMVDU Official Website',   href: 'https://www.smvdu.ac.in/',                                              isExternal: true },
    { label: 'Academic Calendar',        href: 'https://www.smvdu.ac.in/index.php/academics/academic-calendar',         isExternal: true },
    { label: 'Examination Portal',       href: 'https://www.smvdu.ac.in/index.php/examinations',                        isExternal: true },
    { label: 'Library Resources',        href: 'https://library.smvdu.ac.in/',                                          isExternal: true },
    { label: 'Student Grievance Cell',   href: 'https://www.smvdu.ac.in/index.php/grievance-redressal-cell',            isExternal: true },
  ];

  const platformLinks: FooterLinkItem[] = [
    { label: 'Student Login',   onClick: () => navigate('/login?portal=student') },
    { label: 'Faculty Login',   onClick: () => navigate('/login?portal=faculty') },
    { label: 'About Us',        onClick: () => navigate('/about') },
    { label: 'About SMVDU Setu', href: '/#about' },
    { label: 'Contact Support', href: 'mailto:support@smvdusetu.ac.in' },
  ];

  const renderLink = (item: FooterLinkItem) => {
    const baseStyle: React.CSSProperties = {
      fontSize: 15, color: 'var(--ds-ink)',
      textDecoration: 'none', transition: 'color 150ms',
      display: 'flex', alignItems: 'center', gap: 6,
      background: 'none', border: 'none', cursor: 'pointer',
      padding: 0, textAlign: 'left',
    };
    const enter = (e: React.MouseEvent<HTMLElement>) => (e.currentTarget.style.color = 'var(--ds-brand-text)');
    const leave = (e: React.MouseEvent<HTMLElement>) => (e.currentTarget.style.color = 'var(--ds-ink)');

    if (item.onClick) {
      return (
        <li key={item.label}>
          <button type="button" onClick={item.onClick} style={baseStyle}
            onMouseEnter={enter} onMouseLeave={leave}>
            {item.label}
          </button>
        </li>
      );
    }
    return (
      <li key={item.label}>
      <a href={item.href}
        target={item.isExternal ? '_blank' : undefined}
        rel={item.isExternal ? 'noopener noreferrer' : undefined}
        style={baseStyle} onMouseEnter={enter} onMouseLeave={leave}>
        {item.isExternal && <span style={{ width: 4, height: 4, borderRadius: '50%', background: 'var(--ds-orange)', flexShrink: 0 }} />}
        {item.label}
      </a>
      </li>
    );
  };

  return (
    <footer style={{ background: 'var(--ds-surface-warm)' }}>
      <div style={{ height: 3, background: SC.navy }} />
      <div className="footer-inner">
        <div className="footer-grid">

          {/* Col 1 — University info */}
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 16 }}>
              <div style={{
                width: 34, height: 34, borderRadius: '50%',
                background: SC.navy, display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>
                <span style={{ color: 'var(--ds-on-brand)', fontSize: 18, fontWeight: 700 }}>S</span>
              </div>
              <div>
                <p style={{ fontSize: 17, fontWeight: 600, color: 'var(--ds-navy-text)', lineHeight: 1.2 }}>SMVDU Setu</p>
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

          {/* Col 2 — Useful links */}
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-warm-ink)', marginBottom: 16 }}>
              Useful Links
            </p>
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 9 }}>
              {usefulLinks.map(renderLink)}
            </ul>
          </div>

          {/* Col 3 — Platform */}
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-warm-ink)', marginBottom: 16 }}>
              Platform
            </p>
            <ul style={{ listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
              {platformLinks.map(renderLink)}
            </ul>
          </div>

          {/* Col 4 — Student Support */}
          <div>
            <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-warm-ink)', marginBottom: 16 }}>
              Student Support
            </p>
            <div style={{ padding: '16px 18px', background: 'color-mix(in srgb, var(--ds-surface) 55%, transparent)', border: '1px solid var(--ds-warm-border)', borderRadius: 4 }}>
              <p style={{ fontSize: 14, fontWeight: 600, color: 'var(--ds-navy-text)', marginBottom: 6 }}>Help Desk Hours</p>
              <p style={{ fontSize: 14, color: 'var(--ds-ink)', lineHeight: 1.6 }}>Mon – Fri<br />9:00 AM – 5:00 PM</p>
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
