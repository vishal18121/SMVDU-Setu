export function shouldShowPanelNotificationActions(userRole, notificationType) {
  return userRole !== 'HOD' || notificationType !== 'PANEL_FINALIZED';
}
