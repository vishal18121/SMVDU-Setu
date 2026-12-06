import { useState } from 'react';

// ─── Type ─────────────────────────────────────────────────────────────────────

export interface InternshipListing {
  professorId:      string | number;
  mentorName:       string;
  designation:      string;
  school:           string;
  internshipArea:   string;
  internshipTitle:  string;
  labAssistantName: string | null;
  labSchool:        string | null;
  timePeriod:       string;
  mode:             string; // 'ONLINE' | 'OFFLINE' | 'HYBRID'
}

// ─── Mode badge ───────────────────────────────────────────────────────────────

type ModeCfg = { label: string; bg: string; color: string; dot: string };

const MODE_MAP: Record<string, ModeCfg> = {
  ONLINE:  { label: 'Online',  bg: 'var(--ds-mode-online-bg)', color: 'var(--ds-mode-online-fg)', dot: 'var(--ds-mode-online-dot)' },
  OFFLINE: { label: 'Offline', bg: 'var(--ds-mode-offline-bg)', color: 'var(--ds-mode-offline-fg)', dot: 'var(--ds-mode-offline-dot)' },
  HYBRID:  { label: 'Hybrid',  bg: 'var(--ds-mode-hybrid-bg)', color: 'var(--ds-mode-hybrid-fg)', dot: 'var(--ds-mode-hybrid-dot)' },
};

function getModeCfg(mode: string): ModeCfg {
  return MODE_MAP[mode.toUpperCase()] ?? { label: mode || 'Unknown', bg: 'var(--ds-mode-offline-bg)', color: 'var(--ds-mode-offline-fg)', dot: 'var(--ds-mode-offline-dot)' };
}

// ─── InternshipCard ───────────────────────────────────────────────────────────

export function InternshipCard({ item }: { item: InternshipListing }) {
  const [hov, setHov] = useState(false);
  const mode = getModeCfg(item.mode);

  return (
    <article
      onMouseEnter={() => setHov(true)}
      onMouseLeave={() => setHov(false)}
      style={{
        background: 'var(--ds-surface-warm)',
        border: `1px solid ${hov ? 'var(--ds-border-strong)' : 'var(--ds-border)'}`,
        borderTop: '3px solid var(--ds-brand)',
        borderRadius: 8,
        padding: '22px 24px 20px',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 260,
        boxShadow: hov ? '0 8px 24px rgba(138,21,56,0.10)' : '0 1px 4px rgba(0,0,0,0.05)',
        transform: hov ? 'translateY(-3px)' : 'translateY(0)',
        transition: 'box-shadow 180ms ease, border-color 180ms ease, transform 180ms ease',
      }}
    >
      {/* ── Row 1: mode badge + person icon ── */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        {/* Mode badge */}
        <span style={{
          display: 'inline-flex', alignItems: 'center', gap: 5,
          padding: '3px 10px',
          background: mode.bg,
          color: mode.color,
          borderRadius: 20,
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.1em',
          textTransform: 'uppercase',
        }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: mode.dot, flexShrink: 0 }} />
          {mode.label}
        </span>

        {/* Person icon */}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="var(--ds-x-fg-cbd5e1)"
          strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
          <circle cx="12" cy="7" r="4"/>
        </svg>
      </div>

      {/* ── Mentor name (primary heading) ── */}
      <h3 style={{
        fontSize: 17,
        fontWeight: 700,
        color: 'var(--ds-text-strong)',
        lineHeight: 1.3,
        marginBottom: 4,
      }}>
        {item.mentorName}
      </h3>

      {/* ── Professor ID badge ── */}
      <div style={{ marginBottom: 6 }}>
        <span style={{
          display: 'inline-block',
          padding: '2px 8px',
          background: 'var(--ds-surface-warm)',
          color: 'var(--ds-brand-text)',
          border: '1px solid var(--ds-x-bd-ffccbc)',
          borderRadius: 4,
          fontSize: 11,
          fontWeight: 700,
          letterSpacing: '0.06em',
        }}>
          ID: {item.professorId}
        </span>
      </div>

      {/* ── Designation + school (supporting text) ── */}
      <p style={{
        fontSize: 13,
        color: 'var(--ds-text-body)',
        lineHeight: 1.5,
        marginBottom: 14,
      }}>
        {item.designation}
        {item.designation && item.school ? ' · ' : ''}
        {item.school}
      </p>

      {/* ── Internship area tag ── */}
      {item.internshipArea && (
        <div style={{ marginBottom: 12 }}>
          <span style={{
            display: 'inline-block',
            padding: '3px 10px',
            background: 'var(--ds-info-soft)',
            color: 'var(--ds-info-text)',
            border: '1px solid var(--ds-info-border)',
            borderRadius: 4,
            fontSize: 12,
            fontWeight: 600,
          }}>
            {item.internshipArea}
          </span>
        </div>
      )}

      {/* ── Internship title (body description) ── */}
      {item.internshipTitle && (
        <p style={{
          fontSize: 14,
          color: 'var(--ds-x-fg-334155)',
          lineHeight: 1.6,
          marginBottom: 12,
          display: '-webkit-box',
          WebkitLineClamp: 3,
          WebkitBoxOrient: 'vertical',
          overflow: 'hidden',
        }}>
          {item.internshipTitle}
        </p>
      )}

      {/* ── Lab assistant + lab school (secondary info) ── */}
      {(item.labAssistantName || item.labSchool) && (
        <div style={{
          padding: '8px 10px',
          background: 'var(--ds-x-bg-fff9f0)',
          border: '1px solid var(--ds-warm-accent)',
          borderRadius: 6,
          marginBottom: 12,
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
        }}>
          {item.labAssistantName && (
            <p style={{ fontSize: 12, color: 'var(--ds-text-body)', lineHeight: 1.4 }}>
              <span style={{ fontWeight: 600 }}>Lab Assistant:</span> {item.labAssistantName}
            </p>
          )}
          {item.labSchool && (
            <p style={{ fontSize: 12, color: 'var(--ds-text-body)', lineHeight: 1.4 }}>
              <span style={{ fontWeight: 600 }}>Lab School:</span> {item.labSchool}
            </p>
          )}
        </div>
      )}

      {/* ── Spacer ── */}
      <div style={{ flex: 1 }} />

      {/* ── Divider ── */}
      <div style={{ height: 1, background: 'var(--ds-warm-accent)', margin: '12px 0' }} />

      {/* ── Duration row ── */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
        {/* Calendar icon */}
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--ds-text-subtle)"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
          <line x1="16" y1="2" x2="16" y2="6"/>
          <line x1="8" y1="2" x2="8" y2="6"/>
          <line x1="3" y1="10" x2="21" y2="10"/>
        </svg>
        <span style={{ fontSize: 12, color: 'var(--ds-text-subtle)', lineHeight: 1.4 }}>
          <span style={{ fontWeight: 600, color: 'var(--ds-text-body)' }}>Duration:</span>{' '}
          {item.timePeriod || 'TBA'}
        </span>
      </div>
    </article>
  );
}
