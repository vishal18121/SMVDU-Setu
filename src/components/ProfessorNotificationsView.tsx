import { useCallback, useEffect, useState } from 'react';
import { PanelNotificationActions, type PanelNotificationAttachment } from '@/components/PanelNotificationActions';

interface ProfessorNotification extends PanelNotificationAttachment {
  id: number;
  notification_type: string;
  title: string;
  message: string;
  related_role: string | null;
  sender_name: string | null;
  is_read: boolean;
  created_at: string;
}

export function ProfessorNotificationsView({ onUnreadChange }: { onUnreadChange: (count: number) => void }) {
  const [notifications, setNotifications] = useState<ProfessorNotification[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/professor/notifications', { credentials: 'include' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `Request failed (HTTP ${response.status}).`);
      const items: ProfessorNotification[] = body.data ?? [];
      setNotifications(items);
      onUnreadChange(items.filter(item => !item.is_read).length);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load notifications.');
    } finally {
      setLoading(false);
    }
  }, [onUnreadChange]);

  useEffect(() => { void loadNotifications(); }, [loadNotifications]);

  async function markRead(id: number) {
    setError(null);
    try {
      const response = await fetch(`/api/professor/notifications/${id}/read`, {
        method: 'PATCH',
        credentials: 'include',
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `Request failed (HTTP ${response.status}).`);
      setNotifications(previous => previous.map(item => item.id === id ? { ...item, is_read: true } : item));
      onUnreadChange(notifications.filter(item => !item.is_read && item.id !== id).length);
    } catch (readError) {
      setError(readError instanceof Error ? readError.message : 'Failed to mark notification as read.');
    }
  }

  return (
    <div style={pageStyle}>
      <p style={eyebrowStyle}>Faculty Portal · Notifications</p>
      <h1 style={titleStyle}>Notifications</h1>
      <p style={subtitleStyle}>Announcements, coordinator updates, and finalized panel allocations.</p>
      {error && <p role="alert" style={errorStyle}>{error}</p>}
      {loading ? (
        <p style={emptyStyle}>Loading notifications…</p>
      ) : notifications.length === 0 ? (
        <p style={emptyStyle}>No notifications yet.</p>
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
              <p style={dateStyle}>
                {notification.sender_name ? `From ${notification.sender_name} · ` : ''}
                {new Date(notification.created_at).toLocaleString('en-IN')}
              </p>
              <PanelNotificationActions notification={notification} />
            </article>
          ))}
        </div>
      )}
    </div>
  );
}

const pageStyle: React.CSSProperties = { padding: '40px clamp(16px, 5vw, 48px)' };
const eyebrowStyle: React.CSSProperties = { margin: '0 0 8px', color: 'var(--ds-brand-text)', fontSize: 11, fontWeight: 700, letterSpacing: '0.16em', textTransform: 'uppercase' };
const titleStyle: React.CSSProperties = { margin: '0 0 4px', color: 'var(--ds-text-strong)', fontSize: 28 };
const subtitleStyle: React.CSSProperties = { margin: '0 0 22px', color: 'var(--ds-text-secondary)', fontSize: 14 };
const cardStyle: React.CSSProperties = { padding: 18, border: '1px solid var(--ds-border)', borderRadius: 9 };
const cardTitleStyle: React.CSSProperties = { margin: 0, color: 'var(--ds-text-strong)', fontSize: 15 };
const messageStyle: React.CSSProperties = { margin: '10px 0', color: 'var(--ds-text-body)', fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap' };
const dateStyle: React.CSSProperties = { margin: 0, color: 'var(--ds-text-subtle)', fontSize: 11 };
const readButtonStyle: React.CSSProperties = { border: 0, background: 'none', color: 'var(--ds-brand-text)', fontSize: 12, fontWeight: 600, cursor: 'pointer' };
const emptyStyle: React.CSSProperties = { padding: 28, textAlign: 'center', color: 'var(--ds-text-secondary)', background: 'var(--ds-surface)', border: '1px solid var(--ds-border)', borderRadius: 9 };
const errorStyle: React.CSSProperties = { padding: 12, color: 'var(--ds-error-text)', background: 'var(--ds-error-soft)', borderRadius: 8 };
