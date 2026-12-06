import { useEffect, useState } from 'react';
import { useAuth } from '@/context/AuthContext';

interface FacultyProfile {
  professorId: string;
  name: string;
  school: string;
  email: string | null;
  designation: string | null;
  status: string;
  domains: string[];
}

const roleLabels: Record<string, string> = {
  HOD: 'Head of Department',
  INTERNSHIP_COORDINATOR: 'Internship Coordinator',
  PROJECT_COORDINATOR: 'Project Coordinator',
};

export function FacultyProfileView({ accentColor = 'var(--ds-brand)' }: { accentColor?: string }) {
  const { user } = useAuth();
  const roles = user?.roles ?? [];
  const [profile, setProfile] = useState<FacultyProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    fetch('/api/faculty/profile', { credentials: 'include' })
      .then(async response => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? 'Unable to load faculty profile.');
        return data;
      })
      .then(data => {
        if (!active) return;
        const rawDomains: unknown = data.domains;
        const domainValues: unknown[] = Array.isArray(rawDomains)
          ? rawDomains
          : typeof rawDomains === 'string'
            ? rawDomains.split(',')
            : [];
        const domains = [...new Set(
          domainValues
            .filter((domain): domain is string => typeof domain === 'string')
            .map(domain => domain.trim())
            .filter(domain => domain.length > 0),
        )];
        setProfile({
          professorId: data.professorId ?? user?.professorId ?? '',
          name: data.name ?? user?.name ?? '',
          school: data.school ?? user?.school ?? '',
          email: data.email ?? user?.email ?? null,
          designation: data.designation ?? null,
          status: data.status ?? 'Active',
          domains,
        });
      })
      .catch(reason => {
        if (active) setError(reason instanceof Error ? reason.message : 'Unable to load faculty profile.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [user?.email, user?.name, user?.professorId, user?.school]);

  const cardStyle: React.CSSProperties = {
    background: 'var(--ds-surface)',
    border: '1px solid var(--ds-border)',
    borderRadius: 12,
    padding: '24px clamp(18px, 3vw, 36px)',
  };
  const labelStyle: React.CSSProperties = {
    margin: '0 0 5px',
    color: 'var(--ds-text-subtle)',
    fontSize: 11,
    fontWeight: 700,
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
  };
  const valueStyle: React.CSSProperties = {
    margin: 0,
    color: 'var(--ds-text-strong)',
    fontSize: 14,
    fontWeight: 600,
    overflowWrap: 'anywhere',
  };

  return (
    <div style={{ width: '100%', boxSizing: 'border-box', padding: '40px clamp(18px, 4vw, 48px)' }}>
      <header style={{ marginBottom: 28 }}>
        <p style={{ margin: '0 0 8px', color: 'var(--ds-brand-text)', fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase' }}>
          Faculty Portal · Profile
        </p>
        <h1 style={{ margin: '0 0 5px', color: 'var(--ds-text-strong)', fontSize: 28, fontWeight: 700 }}>My Profile</h1>
        <p style={{ margin: 0, color: 'var(--ds-text-body)', fontSize: 14 }}>Faculty details, expertise, and assigned roles.</p>
      </header>

      {loading && <p style={{ ...cardStyle, color: 'var(--ds-text-secondary)' }}>Loading profile…</p>}
      {error && <p role="alert" style={{ ...cardStyle, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)' }}>{error}</p>}
      {profile && (
        <div style={{ display: 'grid', gap: 20 }}>
          <section style={{ ...cardStyle, padding: 0, overflow: 'hidden', borderTop: `3px solid ${accentColor}` }}>
            <div style={{ padding: '28px clamp(18px, 3vw, 36px)', color: 'var(--ds-on-brand)', background: `linear-gradient(135deg, var(--ds-navy-bg) 0%, var(--ds-x-bg-2d3f6b) 60%, ${accentColor} 100%)` }}>
              <h2 style={{ margin: '0 0 5px', fontSize: 22, fontWeight: 700 }}>{profile.name || 'Faculty'}</h2>
              <p style={{ margin: 0, color: 'rgba(255,255,255,0.75)', fontSize: 14 }}>{profile.school || '—'}</p>
            </div>
            <div style={{ padding: '22px clamp(18px, 3vw, 36px)', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '20px 28px', background: 'var(--ds-bg)' }}>
              {[
                ['Faculty ID', profile.professorId],
                ['Designation', profile.designation],
                ['Email', profile.email],
                ['Status', profile.status],
              ].map(([label, value]) => (
                <div key={label}>
                  <p style={labelStyle}>{label}</p>
                  <p style={valueStyle}>{value || '—'}</p>
                </div>
              ))}
            </div>
          </section>

          <section style={cardStyle}>
            <h2 style={{ margin: '0 0 14px', color: 'var(--ds-text-strong)', fontSize: 16, fontWeight: 700 }}>Domains</h2>
            {profile.domains.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9 }}>
                {profile.domains.map(domain => (
                  <span key={domain} style={{ padding: '7px 12px', borderRadius: 20, color: 'var(--ds-brand-text)', background: `color-mix(in srgb, ${accentColor} 7.1%, transparent)`, border: `1px solid color-mix(in srgb, ${accentColor} 25.1%, transparent)`, fontSize: 13, fontWeight: 600 }}>
                    {domain}
                  </span>
                ))}
              </div>
            ) : (
              <p style={{ margin: 0, color: 'var(--ds-text-secondary)', fontSize: 14 }}>No domains are listed for this faculty member.</p>
            )}
          </section>

          <section style={cardStyle}>
            <h2 style={{ margin: '0 0 14px', color: 'var(--ds-text-strong)', fontSize: 16, fontWeight: 700 }}>Assigned Roles</h2>
            {roles.length ? (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 9 }}>
                {roles.map(role => (
                  <span key={role} style={{ padding: '7px 12px', borderRadius: 20, color: 'var(--ds-brand-text)', background: 'var(--ds-bg)', border: '1px solid var(--ds-border)', fontSize: 13, fontWeight: 600 }}>
                    {roleLabels[role] ?? role}
                  </span>
                ))}
              </div>
            ) : (
              <p style={{ margin: 0, color: 'var(--ds-text-secondary)', fontSize: 14 }}>Regular faculty access</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
