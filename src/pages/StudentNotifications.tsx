import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { PanelNotificationActions, type PanelNotificationAttachment } from '@/components/PanelNotificationActions';

interface StudentNotification extends PanelNotificationAttachment {
  id: number;
  notification_type: string;
  title: string;
  message: string;
  related_role: string | null;
  is_read: boolean;
  created_at: string;
}

export default function StudentNotifications() {
  const [notifications, setNotifications] = useState<StudentNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/student/notifications', { credentials: 'include' });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
      setNotifications(body?.data ?? []);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadNotifications(); }, [loadNotifications]);

  async function markRead(id: number) {
    setError(null);
    try {
      const response = await fetch(`/api/student/notifications/${id}/read`, {
        method: 'PATCH',
        credentials: 'include',
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
      setNotifications(previous => previous.map(item => item.id === id ? { ...item, is_read: true } : item));
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : 'Failed to mark notification as read.');
    }
  }

  return (
    <main style={pageStyle}>
      <Link to="/student/dashboard" style={backStyle}>Back to dashboard</Link>
      <h1 style={titleStyle}>Notifications</h1>
      <p style={subtitleStyle}>Schedule updates, announcements, and finalized project or internship allocations.</p>
      {error && <p role="alert" style={errorStyle}>{error}</p>}
      {loading ? (
        <p style={emptyStyle}>Loading notifications…</p>
      ) : notifications.length === 0 ? (
        error ? null : <p style={emptyStyle}>No notifications yet.</p>
      ) : (
        <div style={{ display: 'grid', gap: 10 }}>
          {notifications.map(notification => (
            <article key={notification.id} style={{
              ...cardStyle,
              borderLeft: `4px solid ${notification.is_read ? 'var(--ds-border-strong)' : 'var(--ds-gold)'}`,
              background: notification.is_read ? 'var(--ds-surface)' : 'var(--ds-x-bg-fffef7)',
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <h2 style={cardTitleStyle}>{notification.title}</h2>
                {!notification.is_read && (
                  <button type="button" onClick={() => void markRead(notification.id)} style={readButtonStyle}>
                    Mark read
                  </button>
                )}
              </div>
              <p style={messageStyle}>{notification.message}</p>
              {notification.notification_type === 'BEST_PROJECTS_SELECTED' && (
                <Link to="/student/dashboard?view=find-projects#best-projects" style={resultsButtonStyle}>View Results</Link>
              )}
              <p style={dateStyle}>{new Date(notification.created_at).toLocaleString('en-IN')}</p>
              <PanelNotificationActions notification={notification} accentColor="var(--ds-brand)" />
            </article>
          ))}
        </div>
      )}
    </main>
  );
}

const pageStyle: React.CSSProperties = { minHeight: '100vh', padding: '32px clamp(16px, 5vw, 64px)', background: 'var(--ds-bg)' };
const backStyle: React.CSSProperties = { color: 'var(--ds-brand-text)', fontWeight: 600, fontSize: 13, textDecoration: 'none' };
const titleStyle: React.CSSProperties = { margin: '26px 0 4px', color: 'var(--ds-text-strong)', fontSize: 28 };
const subtitleStyle: React.CSSProperties = { margin: '0 0 22px', color: 'var(--ds-text-secondary)', fontSize: 14 };
const cardStyle: React.CSSProperties = { padding: 18, border: '1px solid var(--ds-border)', borderRadius: 9 };
const cardTitleStyle: React.CSSProperties = { margin: 0, color: 'var(--ds-text-strong)', fontSize: 15 };
const messageStyle: React.CSSProperties = { margin: '10px 0', color: 'var(--ds-text-body)', fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' };
const dateStyle: React.CSSProperties = { margin: 0, color: 'var(--ds-text-subtle)', fontSize: 11 };
const readButtonStyle: React.CSSProperties = { border: 0, background: 'none', color: 'var(--ds-brand-text)', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const resultsButtonStyle: React.CSSProperties = { display: 'inline-flex', margin: '0 0 10px', padding: '7px 11px', borderRadius: 6, background: 'var(--ds-brand)', color: 'var(--ds-on-brand)', fontSize: 12, fontWeight: 700, textDecoration: 'none' };
const emptyStyle: React.CSSProperties = { padding: 28, textAlign: 'center', color: 'var(--ds-text-secondary)', background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 9 };
const errorStyle: React.CSSProperties = { padding: 12, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)', borderRadius: 8 };
