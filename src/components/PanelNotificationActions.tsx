import { Link } from 'react-router-dom';

export interface PanelNotificationAttachment {
  attachment_id: number | string | null;
  attachment_file_name: string | null;
  panel_kind: 'PROJECT' | 'INTERNSHIP' | null;
  panel_year: string | null;
}

export function PanelNotificationActions({
  notification,
  accentColor = 'var(--ds-brand)',
}: {
  notification: PanelNotificationAttachment;
  accentColor?: string;
}) {
  if (!notification.attachment_id || !notification.panel_kind || !notification.panel_year) return null;
  const type = notification.panel_kind.toLowerCase();
  const assignmentUrl = `/panel-allocations/${type}/${notification.panel_year}`;
  const downloadUrl = `/api/panel-files/${notification.attachment_id}`;

  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 10 }}>
      <Link to={assignmentUrl} style={buttonStyle(accentColor)}>
        View panel assignments
      </Link>
      <a href={downloadUrl} download={notification.attachment_file_name ?? undefined} style={buttonStyle(accentColor, true)}>
        Download CSV
      </a>
    </div>
  );
}

function buttonStyle(accentColor: string, secondary = false): React.CSSProperties {
  return {
    display: 'inline-flex',
    alignItems: 'center',
    padding: '7px 11px',
    borderRadius: 6,
    border: `1px solid ${accentColor}`,
    background: secondary ? 'var(--ds-surface)' : accentColor,
    color: secondary ? accentColor : 'var(--ds-on-brand)',
    fontSize: 12,
    fontWeight: 600,
    textDecoration: 'none',
  };
}
