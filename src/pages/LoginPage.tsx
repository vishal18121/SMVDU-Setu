import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '@/context/AuthContext';
import { SiteHeader, SiteFooter } from '@/components/SiteLayout';

// ─── Palette ──────────────────────────────────────────────────────────────────
const C = {
  navy:        'var(--ds-brand)',
  navyMid:     'var(--ds-brand-hover)',
  navyLight:   'var(--ds-brand-strong)',
  offWhite:    'var(--ds-bg)',
  saffron:     'var(--ds-surface-warm)',
  rule:        'var(--ds-border)',
  text:        'var(--ds-text-strong)',
  textMuted:   'var(--ds-text-body)',
  textSubtle:  'var(--ds-text-secondary)',
  white:       'var(--ds-surface)',
  error:       'var(--ds-error)',
  errorBg:     'var(--ds-error-soft)',
  errorBorder: 'var(--ds-error-border)',
} as const;

type Portal = 'student' | 'professor';

// ─── Validation ───────────────────────────────────────────────────────────────
const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

function validateIdentifier(v: string, portal: Portal): string {
  const t = v.trim();
  if (!t) return portal === 'student'
    ? 'Entry number or email is required.'
    : 'Faculty ID or email is required.';
  const maxLen = 10;
  if (!EMAIL_RE.test(t) && t.length > maxLen)
    return portal === 'student'
      ? 'Entry number must be 10 characters or fewer.'
      : 'Faculty ID must be 10 characters or fewer.';
  return '';
}

function validatePassword(v: string): string {
  if (!v)       return 'Password is required.';
  if (v.length < 8) return 'Password must be at least 8 characters.';
  return '';
}

// ─── Eye icon ─────────────────────────────────────────────────────────────────
function EyeIcon({ open }: { open: boolean }) {
  return open ? (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 015.06-5.94"/>
      <path d="M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19"/>
      <line x1="1" y1="1" x2="23" y2="23"/>
    </svg>
  ) : (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
      <circle cx="12" cy="12" r="3"/>
    </svg>
  );
}

// ─── Reusable Field ───────────────────────────────────────────────────────────
function Field({
  id, label, type = 'text', value, onChange, onBlur,
  error, placeholder, autoComplete, suffix,
}: {
  id: string; label: string; type?: string; value: string;
  onChange: (v: string) => void; onBlur?: () => void;
  error?: string; placeholder?: string; autoComplete?: string;
  suffix?: React.ReactNode;
}) {
  const [focused, setFocused] = useState(false);

  const border = error
    ? `1px solid ${C.error}`
    : focused ? `1px solid ${C.navyLight}` : `1px solid ${C.rule}`;
  const shadow = focused && !error ? '0 0 0 3px rgba(138,21,56,0.10)' : 'none';

  return (
    <div>
      <label htmlFor={id} style={{
        display: 'block', fontSize: 12, fontWeight: 700,
        color: 'var(--ds-text-body)', letterSpacing: '0.08em',
        textTransform: 'uppercase', marginBottom: 6,
      }}>
        {label}
      </label>
      <div style={{ position: 'relative' }}>
        <input
          id={id}
          type={type}
          value={value}
          autoComplete={autoComplete}
          placeholder={placeholder}
          onChange={e => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => { setFocused(false); onBlur?.(); }}
          style={{
            width: '100%', padding: '11px 14px',
            paddingRight: suffix ? 44 : 14,
            fontSize: 15, color: 'var(--ds-text-strong)',
            background: 'var(--ds-surface)', border, borderRadius: 6,
            outline: 'none', boxSizing: 'border-box',
            boxShadow: shadow,
            transition: 'border-color 150ms, box-shadow 150ms',
          }}
          aria-invalid={!!error}
          aria-describedby={error ? `${id}-err` : undefined}
        />
        {suffix && (
          <div style={{
            position: 'absolute', right: 12, top: '50%',
            transform: 'translateY(-50%)', display: 'flex', alignItems: 'center',
          }}>
            {suffix}
          </div>
        )}
      </div>
      {error && (
        <p id={`${id}-err`} role="alert" style={{
          fontSize: 13, color: 'var(--ds-error)', marginTop: 5,
          display: 'flex', alignItems: 'center', gap: 5,
        }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="10"/>
            <line x1="12" y1="8" x2="12" y2="12"/>
            <line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          {error}
        </p>
      )}
    </div>
  );
}

// ─── Spinner ──────────────────────────────────────────────────────────────────
function Spinner() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2.5" strokeLinecap="round"
      style={{ animation: 'spin 0.8s linear infinite', flexShrink: 0 }}
      aria-hidden="true">
      <path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/>
    </svg>
  );
}

// ─── Main page ────────────────────────────────────────────────────────────────
export default function LoginPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { loginStudent, loginProfessor, sessionExpired, clearSessionExpired } = useAuth();

  // ── Tab state — read ?portal= from URL, default to 'student' ──
  const initialPortal: Portal = searchParams.get('portal') === 'faculty' ? 'professor' : 'student';
  const [portal, setPortal] = useState<Portal>(initialPortal);

  // ── Form state ──
  const [identifier, setIdentifier] = useState('');
  const [password,   setPassword]   = useState('');
  const [showPw,     setShowPw]     = useState(false);
  const [remember,   setRemember]   = useState(false);

  // ── Status state ──
  const [submitting,   setSubmitting]   = useState(false);
  const [errors,       setErrors]       = useState({ identifier: '', password: '' });
  const [serverError,  setServerError]  = useState('');
  const [attempts,     setAttempts]     = useState(0);

  // Reset form when switching portals
  function switchPortal(p: Portal) {
    setPortal(p);
    setIdentifier('');
    setPassword('');
    setErrors({ identifier: '', password: '' });
    setServerError('');
    clearSessionExpired();
  }

  function blurField(field: 'identifier' | 'password') {
    setErrors(prev => ({
      ...prev,
      [field]: field === 'identifier'
        ? validateIdentifier(identifier, portal)
        : validatePassword(password),
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setServerError('');

    const fieldErrors = {
      identifier: validateIdentifier(identifier, portal),
      password:   validatePassword(password),
    };
    setErrors(fieldErrors);
    if (fieldErrors.identifier || fieldErrors.password) return;

    setSubmitting(true);
    try {
      if (portal === 'student') {
        await loginStudent(identifier.trim(), password);
        navigate('/student/dashboard', { replace: true });
      } else {
        await loginProfessor(identifier.trim(), password);
        navigate('/faculty/dashboard', { replace: true });
      }
    } catch (err: unknown) {
      const e = err as Error & { field?: string };
      setAttempts(a => a + 1);
      if (e.field === 'identifier') {
        setErrors(prev => ({ ...prev, identifier: e.message }));
      } else if (e.field === 'password') {
        setErrors(prev => ({ ...prev, password: e.message }));
      } else {
        setServerError(e.message || 'Invalid credentials.');
      }
    } finally {
      setSubmitting(false);
    }
  }

  const locked      = attempts >= 5;
  const attemptsLeft = Math.max(0, 5 - attempts);

  // ── Derived labels ──
  const isStudent = portal === 'student';
  const idLabel   = isStudent ? 'Entry Number / University Email' : 'Faculty ID / Faculty Email';
  const idPlaceholder = isStudent
    ? 'e.g. 22BCS001 or 22bcs001@smvdu.ac.in'
    : 'e.g. FAC001 or dr.name@smvdu.ac.in';

  return (
    <div style={{ minHeight: '100vh', background: 'var(--ds-bg)', display: 'flex', flexDirection: 'column' }}>
      <SiteHeader activePage="Home" />

      {/* Accent stripe */}
      <div style={{ height: 3, background: `linear-gradient(90deg, var(--ds-brand), var(--ds-brand-strong), transparent)` }} />

      <main style={{
        flex: 1, display: 'flex', alignItems: 'center',
        justifyContent: 'center', padding: '48px 24px',
      }}>
        <div style={{ width: '100%', maxWidth: 480 }}>

          {/* Platform kicker */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 28, justifyContent: 'center' }}>
            <div style={{ width: 24, height: 2, background: 'var(--ds-brand)', borderRadius: 2 }} />
            <p style={{
              fontSize: 12, fontWeight: 700, letterSpacing: '0.18em',
              textTransform: 'uppercase', color: 'var(--ds-brand-text)',
            }}>
              SMVDU Setu Portal
            </p>
            <div style={{ width: 24, height: 2, background: 'var(--ds-brand)', borderRadius: 2 }} />
          </div>

          {/* Card */}
          <div style={{
            background: 'var(--ds-surface)',
            border: `1px solid var(--ds-border)`,
            borderTop: `3px solid var(--ds-brand)`,
            borderRadius: 10,
            boxShadow: '0 4px 28px rgba(138,21,56,0.09)',
            overflow: 'hidden',
          }}>

            {/* ── Toggle tab bar ── */}
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr',
              background: 'var(--ds-bg)',
              borderBottom: `1px solid var(--ds-border)`,
            }}>
              {(['student', 'professor'] as Portal[]).map(p => {
                const active = portal === p;
                return (
                  <button
                    key={p}
                    type="button"
                    onClick={() => switchPortal(p)}
                    style={{
                      padding: '14px 0',
                      fontSize: 14, fontWeight: active ? 700 : 500,
                      color: active ? 'var(--ds-brand-text)' : 'var(--ds-text-body)',
                      background: active ? 'var(--ds-surface)' : 'transparent',
                      border: 'none',
                      borderBottom: active ? `2px solid var(--ds-brand)` : '2px solid transparent',
                      cursor: 'pointer',
                      transition: 'color 150ms, background 150ms',
                      letterSpacing: '0.04em',
                      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 7,
                    }}
                  >
                    {p === 'student' ? (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M22 10v6M2 10l10-5 10 5-10 5z"/>
                        <path d="M6 12v5c3 3 9 3 12 0v-5"/>
                      </svg>
                    ) : (
                      <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/>
                        <circle cx="12" cy="7" r="4"/>
                      </svg>
                    )}
                    {p === 'student' ? 'Student Login' : 'Faculty Login'}
                  </button>
                );
              })}
            </div>

            {/* ── Form body ── */}
            <div style={{ padding: '36px 40px 32px' }}>
              <h1 style={{
                fontSize: 26, fontWeight: 700, color: 'var(--ds-brand-text)',
                lineHeight: 1.2, marginBottom: 6,
              }}>
                {isStudent ? 'Student Sign In' : 'Faculty Sign In'}
              </h1>
              <p style={{ fontSize: 14, color: 'var(--ds-text-body)', marginBottom: 28, lineHeight: 1.5 }}>
                {isStudent
                  ? 'Use your entry number or university email to sign in.'
                  : 'Use your Faculty ID or faculty email to sign in.'}
              </p>

              {/* Rate-limit warning */}
              {attempts >= 3 && attemptsLeft > 0 && (
                <div role="alert" style={{
                  padding: '10px 13px', marginBottom: 18,
                  background: 'var(--ds-warning-soft)', border: '1px solid var(--ds-warning-border)',
                  borderRadius: 6, fontSize: 13, color: 'var(--ds-warning-text)',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"/>
                    <line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/>
                  </svg>
                  {attemptsLeft} attempt{attemptsLeft !== 1 ? 's' : ''} remaining before temporary lockout.
                </div>
              )}

              {/* Session expired notice */}
              {sessionExpired && (
                <div role="alert" style={{
                  padding: '11px 13px', marginBottom: 18,
                  background: 'var(--ds-warning-soft)', border: '1px solid var(--ds-warning-border)',
                  borderRadius: 6, fontSize: 14, color: 'var(--ds-warning-text)',
                }}>
                  Your session expired. Please log in again.
                </div>
              )}

              {/* Server / generic error */}
              {serverError && (
                <div role="alert" style={{
                  padding: '11px 13px', marginBottom: 18,
                  background: 'var(--ds-error-soft)', border: `1px solid var(--ds-error-border)`,
                  borderRadius: 6, fontSize: 14, color: 'var(--ds-error)',
                  display: 'flex', alignItems: 'center', gap: 8,
                }}>
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <circle cx="12" cy="12" r="10"/>
                    <line x1="12" y1="8" x2="12" y2="12"/>
                    <line x1="12" y1="16" x2="12.01" y2="16"/>
                  </svg>
                  {serverError}
                </div>
              )}

              <form onSubmit={handleSubmit} noValidate style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>

                {/* Identifier field */}
                <Field
                  id="login-identifier"
                  label={idLabel}
                  value={identifier}
                  onChange={v => {
                    setIdentifier(v);
                    if (errors.identifier) setErrors(p => ({ ...p, identifier: '' }));
                    setServerError('');
                  }}
                  onBlur={() => blurField('identifier')}
                  error={errors.identifier}
                  placeholder={idPlaceholder}
                  autoComplete="username"
                />

                {/* Password field */}
                <Field
                  id="login-password"
                  label="Password"
                  type={showPw ? 'text' : 'password'}
                  value={password}
                  onChange={v => {
                    setPassword(v);
                    if (errors.password) setErrors(p => ({ ...p, password: '' }));
                    setServerError('');
                  }}
                  onBlur={() => blurField('password')}
                  error={errors.password}
                  placeholder="Your password"
                  autoComplete="current-password"
                  suffix={
                    <button
                      type="button"
                      onClick={() => setShowPw(v => !v)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-secondary)', padding: 0, display: 'flex', minWidth: 24, minHeight: 24, alignItems: 'center', justifyContent: 'center' }}
                      aria-label={showPw ? 'Hide password' : 'Show password'}
                    >
                      <EyeIcon open={showPw} />
                    </button>
                  }
                />

                {/* Remember me + Forgot password */}
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <label htmlFor="login-remember" style={{ position: 'relative', display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', userSelect: 'none' }}>
<input id="login-remember" name="remember" type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} style={{ position: 'absolute', left: 0, top: 0, width: 16, height: 16, margin: 0, opacity: 0, cursor: 'pointer' }} />
<span aria-hidden="true" style={{
                        width: 16, height: 16, borderRadius: 3, flexShrink: 0, cursor: 'pointer',
                        border: `1.5px solid ${remember ? 'var(--ds-brand)' : 'var(--ds-border)'}`,
                        background: remember ? 'var(--ds-brand)' : 'var(--ds-surface)',
                        display: 'flex', alignItems: 'center', justifyContent: 'center',
                        transition: 'background 150ms, border-color 150ms',
                      }}>
                      {remember && (
                        <svg width="9" height="7" viewBox="0 0 9 7" fill="none" aria-hidden="true">
                          <path d="M1 3.5L3.5 6L8 1" stroke="white" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
                        </svg>
                      )}
                    </span>
                    <span style={{ fontSize: 14, color: 'var(--ds-text-body)' }}>Remember me</span>
                  </label>

                  <button
                    type="button"
                    style={{ fontSize: 14, color: 'var(--ds-brand-text)', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 600, padding: 0 }}
                  >
                    Forgot Password?
                  </button>
                </div>

                {/* Submit button */}
                <button
                  type="submit"
                  disabled={submitting || locked}
                  style={{
                    width: '100%', padding: '12px 0', marginTop: 4,
                    fontSize: 15, fontWeight: 700, letterSpacing: '0.04em',
                    color: 'var(--ds-on-brand)', border: 'none', borderRadius: 6,
                    background: submitting || locked ? 'var(--ds-border-strong)' : 'var(--ds-brand)',
                    cursor: submitting || locked ? 'not-allowed' : 'pointer',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                    transition: 'background 150ms',
                  }}
                  onMouseEnter={e => { if (!submitting && !locked) (e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-brand-hover)'; }}
                  onMouseLeave={e => { if (!submitting && !locked) (e.currentTarget as HTMLButtonElement).style.background = 'var(--ds-brand)'; }}
                >
                  {submitting ? (
                    <><Spinner /> Signing in…</>
                  ) : locked ? (
                    'Account temporarily locked'
                  ) : (
                    `Sign in as ${isStudent ? 'Student' : 'Faculty'} →`
                  )}
                </button>
              </form>
            </div>

            {/* ── Card footer ── */}
            <div style={{
              padding: '14px 40px',
              background: 'var(--ds-bg)',
              borderTop: `1px solid var(--ds-border)`,
              display: 'flex', justifyContent: 'center',
            }}>
              {isStudent ? (
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)' }}>
                  Are you faculty?{' '}
                  <button
                    type="button"
                    onClick={() => switchPortal('professor')}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-brand-text)', fontWeight: 600, fontSize: 13, padding: 0 }}
                  >
                    Switch to Faculty Login
                  </button>
                </p>
              ) : (
                <p style={{ fontSize: 13, color: 'var(--ds-text-body)' }}>
                  Are you a student?{' '}
                  <button
                    type="button"
                    onClick={() => switchPortal('student')}
                    style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-brand-text)', fontWeight: 600, fontSize: 13, padding: 0 }}
                  >
                    Switch to Student Login
                  </button>
                </p>
              )}
            </div>
          </div>

          {/* Back link */}
          <p style={{ textAlign: 'center', marginTop: 20, fontSize: 13, color: 'var(--ds-text-secondary)' }}>
            <button
              type="button"
              onClick={() => navigate('/')}
              style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--ds-text-secondary)', fontSize: 13, padding: 0, display: 'inline-flex', alignItems: 'center', gap: 4 }}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="15 18 9 12 15 6"/>
              </svg>
              Back to Home
            </button>
          </p>
        </div>
      </main>

      <style>{`@keyframes spin { to { transform: rotate(360deg); } }`}</style>
      <SiteFooter />
    </div>
  );
}
