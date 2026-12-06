import { SiteHeader, SiteFooter } from '@/components/SiteLayout';

// ─── Palette ──────────────────────────────────────────────────────────────────
const C = {
  navy:       'var(--ds-brand)',
  navyLight:  'var(--ds-brand-strong)',
  maroon:     'var(--ds-brand)',
  offWhite:   'var(--ds-bg)',
  rule:       'var(--ds-border)',
  text:       'var(--ds-text-strong)',
  textMuted:  'var(--ds-text-body)',
  textSubtle: 'var(--ds-text-subtle)',
  white:      'var(--ds-surface)',
  saffron:    'var(--ds-surface-warm)',
  gold:       'var(--ds-gold)',
  utilBg:     'var(--ds-navy-bg)',
} as const;

// ─── Step data ────────────────────────────────────────────────────────────────
interface Step {
  num: string;
  label: string;
  desc: string | string[];
  accentColor: string;
  icon: React.ReactNode;
}

/** Brand fills stay brand; text and icons use the theme-aware brand text tone. */
const tone = (c: string) => (c === C.navyLight ? 'var(--ds-brand-strong-text)' : 'var(--ds-brand-text)');

const STEPS: Step[] = [
  {
    num: '01', label: 'Discover', accentColor: C.navy,
    desc: 'Browse research projects, internships, and faculty opportunities posted by SMVDU professors across every department.',
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <circle cx="14" cy="14" r="8.5" stroke="currentColor" strokeWidth="2"/>
        <path d="M20.5 20.5L27 27" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"/>
      </svg>
    ),
  },
  {
    num: '02', label: 'Connect', accentColor: C.maroon,
    desc: 'Express interest, request more information, or schedule a meeting directly with the faculty mentor of your chosen project.',
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <circle cx="10" cy="12" r="5" stroke="currentColor" strokeWidth="2"/>
        <circle cx="22" cy="12" r="5" stroke="currentColor" strokeWidth="2"/>
        <path d="M2 26c0-4 3.6-7 8-7m12 0c4.4 0 8 3 8 7" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
      </svg>
    ),
  },
  {
    num: '03', label: 'Build', accentColor: C.navyLight,
    desc: 'Enrol in a project or internship, log weekly progress, submit deliverables, and receive mentor feedback in real time.',
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="5" y="5" width="22" height="22" rx="3" stroke="currentColor" strokeWidth="2"/>
        <path d="M10 16l5 5 8-9" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    ),
  },
  {
    num: '04', label: 'Grow', accentColor: C.navy,
    desc: 'Earn verified certificates, build your academic portfolio, and export a professional resume to showcase your achievements.',
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M16 4v24M5 15l11-11 11 11" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"/>
        <path d="M8 28h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
      </svg>
    ),
  },
  {
    num: '05', label: 'Design Methodology', accentColor: C.maroon,
    desc: [
      'Clearly divide the problem into appropriate modules.',
      'Select a suitable computing framework and justify the design methodology and choices.',
    ],
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="3" y="12" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="2"/>
        <rect x="21" y="4" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="2"/>
        <rect x="21" y="20" width="8" height="8" rx="2" stroke="currentColor" strokeWidth="2"/>
        <path d="M11 16h5M16 8v16M16 8h5M16 24h5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round"/>
      </svg>
    ),
  },
  {
    num: '06', label: 'Planning of Project Work', accentColor: C.navyLight,
    desc: [
      'Define a clear project timeline.',
      'Ensure planned activities are followed as scheduled.',
      'Present this as a timeline with milestones and checkpoints.',
    ],
    icon: (
      <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="4" y="6" width="24" height="22" rx="2" stroke="currentColor" strokeWidth="2"/>
        <path d="M21 3v6M11 3v6M4 14h24" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/>
        <circle cx="10" cy="21" r="1.5" fill="currentColor"/>
        <circle cx="16" cy="21" r="1.5" fill="currentColor"/>
        <circle cx="22" cy="21" r="1.5" fill="currentColor"/>
      </svg>
    ),
  },
];

// ─── Arrow connector — fixed 40×20 viewport, centred ─────────────────────────
function Arrow({ color, flip = false }: { color: string; flip?: boolean }) {
  return (
    <div style={{
      width: 40, flexShrink: 0,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      transform: flip ? 'scaleX(-1)' : 'none',
    }}>
      <svg width="40" height="20" viewBox="0 0 40 20" fill="none" aria-hidden="true">
        <path d="M0 10h30" stroke={color} strokeWidth="2" strokeLinecap="round"/>
        <path d="M24 3l9 7-9 7" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
      </svg>
    </div>
  );
}

// ─── StepCard — fixed min-height so all cards are the same size ───────────────
function StepCard({ step }: { step: Step }) {
  const lines = Array.isArray(step.desc) ? step.desc : [step.desc];
  return (
    <div style={{
      flex: 1,
      minWidth: 0,
      display: 'flex',
      flexDirection: 'column',
      background: 'var(--ds-surface)',
      border: `1px solid var(--ds-border)`,
      borderTop: `3px solid ${step.accentColor}`,
      borderRadius: 8,
      padding: '24px 22px',
      minHeight: 220,           /* all cards same minimum height */
      boxSizing: 'border-box',
    }}>
      {/* Number + icon */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 14 }}>
        <span aria-hidden="true" style={{
          fontFamily: "'JetBrains Mono', monospace",
          fontSize: 26, fontWeight: 500,
          color: tone(step.accentColor), opacity: 0.6, lineHeight: 1,
        }}>
          {step.num}
        </span>
        <span style={{ color: tone(step.accentColor) }}>{step.icon}</span>
      </div>

      {/* Title */}
      <h2 style={{ fontSize: 17, fontWeight: 700, color: 'var(--ds-text-strong)', lineHeight: 1.3, marginBottom: 10, letterSpacing: '-0.01em' }}>
        {step.label}
      </h2>

      {/* Description */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {lines.map((line, i) => (
          <p key={i} style={{ fontSize: 13, color: 'var(--ds-text-body)', lineHeight: 1.7, display: 'flex', alignItems: 'flex-start', gap: lines.length > 1 ? 7 : 0 }}>
            {lines.length > 1 && (
              <span style={{ width: 5, height: 5, borderRadius: '50%', background: step.accentColor, flexShrink: 0, marginTop: 7 }} />
            )}
            {line}
          </p>
        ))}
      </div>
    </div>
  );
}

// ─── Vertical connector between rows ─────────────────────────────────────────
function DownArrow({ color }: { color: string }) {
  return (
    <svg width="20" height="28" viewBox="0 0 20 28" fill="none" aria-hidden="true">
      <path d="M10 0v20" stroke={color} strokeWidth="2" strokeLinecap="round"/>
      <path d="M3 16l7 9 7-9" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/>
    </svg>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────
export default function AboutUs() {
  return (
    <div style={{ fontFamily: "'Inter', system-ui, sans-serif", background: 'var(--ds-surface)', minHeight: '100vh' }}>
      <SiteHeader activePage="About Us" />

      <main>
        {/* Hero banner */}
        <section style={{ background: 'var(--ds-surface-warm)', borderBottom: '1px solid var(--ds-warm-accent)', padding: '56px 24px 52px' }}>
          <div style={{ maxWidth: 1280, margin: '0 auto' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 20 }}>
              <div style={{ width: 28, height: 2, background: 'var(--ds-brand)', borderRadius: 2 }} />
              <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.18em', textTransform: 'uppercase', color: 'var(--ds-brand-text)' }}>
                About the Platform
              </p>
            </div>
            <h1 style={{ fontSize: 'clamp(36px, 5vw, 64px)', fontWeight: 700, color: 'var(--ds-navy-text)', lineHeight: 1.05, letterSpacing: '-0.02em', marginBottom: 20 }}>
              How SMVDU Setu Works
            </h1>
            <p style={{ fontSize: 18, color: 'var(--ds-text-body)', maxWidth: 620, lineHeight: 1.75 }}>
              A step-by-step guide to discovering opportunities, connecting with faculty,
              and building your academic career at Shri Mata Vaishno Devi University.
            </p>
          </div>
        </section>

        {/* Flowchart timeline */}
        <section style={{ padding: '64px 24px 80px', background: 'var(--ds-surface)' }}>
          <div style={{ maxWidth: 1280, margin: '0 auto' }}>

            {/* Section label */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 48 }}>
              <span style={{ fontFamily: "'JetBrains Mono', monospace", fontSize: 13, color: 'var(--ds-text-subtle)', letterSpacing: '0.08em' }}>01</span>
              <div style={{ flex: 1, height: 1, background: 'var(--ds-border)' }} />
              <p style={{ fontSize: 12, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase', color: 'var(--ds-text-body)' }}>
                Flowchart Timeline
              </p>
            </div>

            {/* Desktop: two rows of 3 with arrows */}
            <div className="about-timeline-desktop">
              {/* Row 1 — Steps 01 → 02 → 03, left-to-right */}
              <div style={{ display: 'flex', alignItems: 'stretch' }}>
                {STEPS.slice(0, 3).map((step, i) => (
                  <div key={step.num} style={{ display: 'contents' }}>
                    <StepCard step={step} />
                    {i < 2 && <Arrow color={STEPS[i + 1].accentColor} />}
                  </div>
                ))}
              </div>

              {/* Down arrow — aligns to right third (below step 03) */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', paddingRight: 'calc(16.66% - 10px)', margin: '8px 0' }}>
                <DownArrow color={STEPS[3].accentColor} />
              </div>

              {/* Row 2 — Steps 06 ← 05 ← 04, right-to-left visual */}
              <div style={{ display: 'flex', alignItems: 'stretch' }}>
                {STEPS.slice(3, 6).map((step, i) => (
                  <div key={step.num} style={{ display: 'contents' }}>
                    <StepCard step={step} />
                    {i < 2 && <Arrow color={STEPS[3 + i + 1].accentColor} flip />}
                  </div>
                ))}
              </div>
            </div>

            {/* Mobile / tablet: vertical stack */}
            <div className="about-timeline-mobile">
              {STEPS.map((step, i) => (
                <div key={step.num} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
                  <StepCard step={step} />
                  {i < STEPS.length - 1 && (
                    <div style={{ margin: '6px 0' }}>
                      <DownArrow color={STEPS[i + 1].accentColor} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        </section>

        {/* Stats banner */}
        <section style={{ background: 'var(--ds-navy-bg)', padding: '48px 24px' }}>
          <div style={{ maxWidth: 1280, margin: '0 auto' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 32, textAlign: 'center' }}>
              {[
                { value: '50+',  label: 'Faculty Mentors' },
                { value: '200+', label: 'Internship Openings' },
                { value: '8',    label: 'Departments' },
                { value: '100%', label: 'Free to Use' },
              ].map(s => (
                <div key={s.label}>
                  <p style={{ fontSize: 'clamp(32px, 4vw, 48px)', fontWeight: 800, color: 'var(--ds-gold)', lineHeight: 1, marginBottom: 8 }}>
                    {s.value}
                  </p>
                  <p style={{ fontSize: 15, color: 'rgba(255,255,255,0.70)', letterSpacing: '0.04em' }}>
                    {s.label}
                  </p>
                </div>
              ))}
            </div>
          </div>
        </section>
      </main>

      <SiteFooter />
    </div>
  );
}
