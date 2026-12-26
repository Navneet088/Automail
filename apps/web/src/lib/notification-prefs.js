// Client-side notification display preferences, persisted inside `user.preferences.notifications`
// via PATCH /users/me (which shallow-merges the `preferences` object).
//
// The server always records important in-app notifications. These preferences control which
// categories are surfaced in the Topbar bell and counted in its unread badge; hidden
// notifications stay in your history and reappear as soon as you switch the category back on.

export const NOTIFICATION_CATEGORIES = [
  {
    key: 'scheduler',
    label: 'Scheduled sends',
    description: 'Confirmations when a scheduled email is sent, and alerts when one fails.',
    examples: ['Scheduled email sent', 'Scheduled email failed'],
    types: ['schedule_sent', 'schedule_failed'],
  },
  {
    key: 'followups',
    label: 'Follow-up sequences',
    description: 'Draft steps awaiting your approval, paused sequences and automatic stops when a contact replies.',
    examples: ['Follow-up draft ready for approval', 'Reply detected — follow-ups stopped', 'Follow-up step failed'],
    types: ['followup_stopped', 'followup_paused', 'followup_awaiting_approval', 'followup_failed'],
  },
  {
    key: 'campaigns',
    label: 'Campaigns',
    description: 'When a campaign finishes sending or is paused automatically because of a delivery problem.',
    examples: ['Campaign completed', 'Campaign paused'],
    types: ['campaign_completed', 'campaign_paused'],
  },
  {
    key: 'workflows',
    label: 'Workflow reminders & alerts',
    description: 'Notifications and reminders created by your automation workflows.',
    examples: ['Workflow reminder', 'Matched email needs your attention'],
    types: ['automation', 'automation_reminder'],
  },
  {
    key: 'replyAlerts',
    label: 'Reply agent alerts',
    description: 'Complaints and urgent emails flagged by the reply agent before any reply is sent.',
    examples: ['Urgent email from a customer', 'Complaint needs attention'],
    types: ['agent_alert'],
  },
  {
    key: 'system',
    label: 'Welcome & system messages',
    description: 'Onboarding tips and other workspace announcements from AutoMail.',
    examples: ['Your AutoMail workspace is ready'],
    types: ['welcome', 'system'],
  },
];

const ALL_KEYS = NOTIFICATION_CATEGORIES.map((c) => c.key);

/** Normalise whatever is stored in `preferences.notifications` into a complete boolean map. */
export function getNotificationPrefs(user) {
  const stored = user?.preferences?.notifications;
  const prefs = {};
  for (const key of ALL_KEYS) {
    prefs[key] = typeof stored?.[key] === 'boolean' ? stored[key] : true;
  }
  return prefs;
}

export function allNotificationsEnabled(prefs) {
  return ALL_KEYS.every((key) => prefs?.[key] !== false);
}

/** Resolve a notification `type` to its preference category key. */
export function notificationCategory(type) {
  const value = String(type || '');
  if (value.startsWith('schedule_')) return 'scheduler';
  if (value.startsWith('followup_')) return 'followups';
  if (value.startsWith('campaign_')) return 'campaigns';
  if (value === 'automation' || value === 'automation_reminder') return 'workflows';
  if (value === 'agent_alert') return 'replyAlerts';
  return 'system';
}

export function isNotificationEnabled(prefs, type) {
  return prefs?.[notificationCategory(type)] !== false;
}

export function filterEnabledNotifications(items, prefs) {
  if (!Array.isArray(items)) return [];
  if (allNotificationsEnabled(prefs)) return items;
  return items.filter((item) => isNotificationEnabled(prefs, item?.type));
}

/** Stable string for React Query keys. */
export function prefsKey(prefs) {
  return ALL_KEYS.map((key) => (prefs?.[key] === false ? `${key}:0` : `${key}:1`)).join(',');
}

export { ALL_KEYS as NOTIFICATION_PREF_KEYS };
