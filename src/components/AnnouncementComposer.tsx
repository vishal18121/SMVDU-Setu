import { useState } from 'react';

export function AnnouncementComposer({
  accentColor,
  onPublished,
}: {
  accentColor: string;
  onPublished: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function publish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch('/api/announcements', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, message }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
      setTitle('');
      setMessage('');
      setOpen(false);
      onPublished();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish announcement.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={() => { setOpen(true); setError(null); }}
        style={{ padding: '8px 16px', border: 'none', borderRadius: 7, background: accentColor, color: 'var(--ds-on-brand)', fontSize: 13, fontWeight: 700, cursor: 'pointer' }}
      >
        New Announcement
      </button>
      {open && (
        <div
          role="presentation"
          onClick={() => setOpen(false)}
          style={{ position: 'fixed', inset: 0, zIndex: 500, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <form
            onSubmit={publish}
            onClick={event => event.stopPropagation()}
            style={{ width: '100%', maxWidth: 520, background: 'var(--ds-surface)', borderRadius: 12, padding: 24, display: 'flex', flexDirection: 'column', gap: 16, boxShadow: '0 16px 60px rgba(0,0,0,0.25)' }}
          >
            <div>
              <h2 style={{ margin: 0, color: 'var(--ds-text-strong)', fontSize: 20 }}>New Announcement</h2>
              <p style={{ margin: '6px 0 0', color: 'var(--ds-text-secondary)', fontSize: 13 }}>This will be shared with faculty and students in your school.</p>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--ds-text-body)', fontSize: 12, fontWeight: 700 }}>
              Title
              <input name="title" required maxLength={255} value={title} onChange={event => setTitle(event.target.value)} style={fieldStyle} />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, color: 'var(--ds-text-body)', fontSize: 12, fontWeight: 700 }}>
              Message
              <textarea name="message" required rows={5} value={message} onChange={event => setMessage(event.target.value)} style={{ ...fieldStyle, resize: 'vertical' }} />
            </label>
            {error && <p role="alert" style={{ margin: 0, color: 'var(--ds-error-text)', fontSize: 13 }}>{error}</p>}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button type="button" onClick={() => setOpen(false)} style={secondaryButtonStyle}>Cancel</button>
              <button type="submit" disabled={saving} style={{ ...secondaryButtonStyle, border: 'none', background: accentColor, color: 'var(--ds-on-brand)', opacity: saving ? 0.7 : 1 }}>
                {saving ? 'Publishing…' : 'Publish'}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

const fieldStyle: React.CSSProperties = {
  boxSizing: 'border-box',
  width: '100%',
  border: '1px solid var(--ds-border)',
  borderRadius: 7,
  padding: '10px 12px',
  color: 'var(--ds-text-strong)',
  font: 'inherit',
  fontWeight: 400,
  outlineColor: 'var(--ds-text-subtle)',
};

const secondaryButtonStyle: React.CSSProperties = {
  padding: '8px 16px',
  border: '1px solid var(--ds-border)',
  borderRadius: 7,
  background: 'var(--ds-bg)',
  color: 'var(--ds-text-body)',
  fontSize: 13,
  fontWeight: 600,
  cursor: 'pointer',
};
