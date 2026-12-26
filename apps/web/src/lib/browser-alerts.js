// Optional desktop notifications for new reply-agent alerts, built on the browser
// Notification API. When the browser does not support it or permission is not granted,
// everything here is a silent no-op — in-app notifications and the Alerts page still work.

export function browserAlertsSupported() {
  return typeof window !== 'undefined' && typeof window.Notification === 'function';
}

export function browserAlertPermission() {
  if (!browserAlertsSupported()) return 'unsupported';
  return window.Notification.permission || 'default';
}

export async function requestBrowserAlertPermission() {
  if (!browserAlertsSupported()) return 'unsupported';
  try {
    return await window.Notification.requestPermission();
  } catch {
    return browserAlertPermission();
  }
}

/** Open alerts that have not been seen yet. Acknowledged alerts never trigger a desktop alert. */
export function pickUnseenAlerts(alerts, seenIds) {
  if (!Array.isArray(alerts)) return [];
  const seen = seenIds instanceof Set ? seenIds : new Set(seenIds || []);
  return alerts.filter((alert) => alert && alert.id && !alert.acknowledged && !seen.has(alert.id));
}

export function showBrowserAlert(alert) {
  if (!alert || browserAlertPermission() !== 'granted') return false;
  const who = alert.senderName || alert.sender || 'a sender';
  const label = alert.category === 'urgent' ? 'Urgent email' : alert.category === 'complaint' ? 'New complaint' : 'Reply agent alert';
  const subject = alert.subject ? `“${alert.subject}”` : 'an email';
  try {
    const notification = new window.Notification(`${label} from ${who}`, {
      body: `${subject} needs attention before any reply is sent.`,
      tag: `automail-alert-${alert.id}`,
    });
    notification.onclick = () => {
      try {
        window.focus();
      } catch {
        /* focus is best-effort */
      }
      notification.close?.();
    };
    return true;
  } catch {
    return false;
  }
}
