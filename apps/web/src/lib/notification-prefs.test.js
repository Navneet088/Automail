import { describe, it, expect } from 'vitest';
import {
  NOTIFICATION_CATEGORIES, NOTIFICATION_PREF_KEYS, getNotificationPrefs, allNotificationsEnabled,
  notificationCategory, isNotificationEnabled, filterEnabledNotifications, prefsKey,
} from './notification-prefs.js';

const allTrue = () => Object.fromEntries(NOTIFICATION_PREF_KEYS.map((key) => [key, true]));

describe('notification preferences', () => {
  it('exposes a stable set of categories with unique keys', () => {
    expect(NOTIFICATION_PREF_KEYS).toEqual(['scheduler', 'followups', 'campaigns', 'workflows', 'replyAlerts', 'system']);
    expect(new Set(NOTIFICATION_CATEGORIES.map((c) => c.key)).size).toBe(NOTIFICATION_CATEGORIES.length);
    for (const category of NOTIFICATION_CATEGORIES) {
      expect(category.label.length).toBeGreaterThan(0);
      expect(category.description.length).toBeGreaterThan(0);
      expect(category.types.length).toBeGreaterThan(0);
    }
  });

  it('defaults every category to enabled when nothing is stored', () => {
    for (const user of [undefined, null, {}, { preferences: null }, { preferences: {} }, { preferences: { notifications: null } }]) {
      expect(getNotificationPrefs(user)).toEqual(allTrue());
    }
  });

  it('keeps stored booleans and ignores malformed stored values', () => {
    const prefs = getNotificationPrefs({
      preferences: {
        theme: 'dark',
        notifications: { scheduler: false, campaigns: 'nope', workflows: 0, replyAlerts: false, system: true, unknown: false },
      },
    });
    expect(prefs).toEqual({ scheduler: false, followups: true, campaigns: true, workflows: true, replyAlerts: false, system: true });
    expect(Object.keys(prefs)).toEqual(NOTIFICATION_PREF_KEYS);
  });

  it('detects when all categories are enabled', () => {
    expect(allNotificationsEnabled(allTrue())).toBe(true);
    expect(allNotificationsEnabled(undefined)).toBe(true);
    expect(allNotificationsEnabled({ ...allTrue(), scheduler: false })).toBe(false);
  });

  it('maps notification types onto the right category', () => {
    expect(notificationCategory('schedule_sent')).toBe('scheduler');
    expect(notificationCategory('schedule_failed')).toBe('scheduler');
    expect(notificationCategory('followup_stopped')).toBe('followups');
    expect(notificationCategory('followup_awaiting_approval')).toBe('followups');
    expect(notificationCategory('campaign_completed')).toBe('campaigns');
    expect(notificationCategory('campaign_paused')).toBe('campaigns');
    expect(notificationCategory('automation')).toBe('workflows');
    expect(notificationCategory('automation_reminder')).toBe('workflows');
    expect(notificationCategory('agent_alert')).toBe('replyAlerts');
    expect(notificationCategory('welcome')).toBe('system');
    expect(notificationCategory('system')).toBe('system');
    expect(notificationCategory(undefined)).toBe('system');
    expect(notificationCategory('something_new')).toBe('system');
  });

  it('decides whether an individual notification type is enabled', () => {
    const prefs = { ...allTrue(), scheduler: false, workflows: false };
    expect(isNotificationEnabled(prefs, 'schedule_failed')).toBe(false);
    expect(isNotificationEnabled(prefs, 'automation_reminder')).toBe(false);
    expect(isNotificationEnabled(prefs, 'followup_paused')).toBe(true);
    expect(isNotificationEnabled(prefs, 'welcome')).toBe(true);
    expect(isNotificationEnabled(undefined, 'schedule_sent')).toBe(true);
    expect(isNotificationEnabled(null, 'anything')).toBe(true);
  });

  it('filters notification lists by category and returns the original array when nothing is hidden', () => {
    const items = [
      { id: '1', type: 'schedule_sent' },
      { id: '2', type: 'followup_awaiting_approval' },
      { id: '3', type: 'automation' },
      { id: '4', type: 'welcome' },
      { id: '5' },
      { id: '6', type: 'agent_alert' },
    ];
    expect(filterEnabledNotifications(null, allTrue())).toEqual([]);
    expect(filterEnabledNotifications(undefined, {})).toEqual([]);
    expect(filterEnabledNotifications(items, allTrue())).toBe(items);
    expect(filterEnabledNotifications(items, {})).toBe(items);

    const filtered = filterEnabledNotifications(items, { ...allTrue(), scheduler: false, workflows: false });
    expect(filtered.map((item) => item?.id)).toEqual(['2', '4', '5', '6']);
    expect(filterEnabledNotifications(items, { ...allTrue(), system: false }).map((item) => item?.id)).toEqual(['1', '2', '3', '6']);
    expect(filterEnabledNotifications(items, { ...allTrue(), replyAlerts: false }).map((item) => item?.id)).toEqual(['1', '2', '3', '4', '5']);
  });

  it('builds a stable cache key that changes only when a flag flips', () => {
    expect(prefsKey(allTrue())).toBe('scheduler:1,followups:1,campaigns:1,workflows:1,replyAlerts:1,system:1');
    expect(prefsKey({})).toBe('scheduler:1,followups:1,campaigns:1,workflows:1,replyAlerts:1,system:1');
    expect(prefsKey({ scheduler: false })).toBe('scheduler:0,followups:1,campaigns:1,workflows:1,replyAlerts:1,system:1');
    const partial = prefsKey({ campaigns: false, system: false });
    expect(partial).toBe('scheduler:1,followups:1,campaigns:0,workflows:1,replyAlerts:1,system:0');
    expect(prefsKey({ campaigns: false, system: false, unknown: true })).toBe(partial);
    expect(prefsKey({ scheduler: 'no' })).toBe(prefsKey(allTrue()), 'non-boolean values do not change the key');
  });
});
