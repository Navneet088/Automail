import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  browserAlertsSupported, browserAlertPermission, requestBrowserAlertPermission,
  pickUnseenAlerts, showBrowserAlert,
} from './browser-alerts.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('browser alerts', () => {
  it('reports unsupported when Notification is missing', async () => {
    vi.stubGlobal('Notification', undefined);
    expect(browserAlertsSupported()).toBe(false);
    expect(browserAlertPermission()).toBe('unsupported');
    expect(await requestBrowserAlertPermission()).toBe('unsupported');
    expect(showBrowserAlert({ id: 'a', category: 'urgent' })).toBe(false);
  });

  it('picks only open alerts that have not been seen', () => {
    const alerts = [
      { id: 'a', acknowledged: false },
      { id: 'b', acknowledged: true },
      { id: 'c', acknowledged: false },
      null,
      { acknowledged: false },
    ];
    expect(pickUnseenAlerts(alerts, new Set(['a'])).map((x) => x.id)).toEqual(['c']);
    expect(pickUnseenAlerts(alerts, ['c']).map((x) => x.id)).toEqual(['a']);
    expect(pickUnseenAlerts(null, new Set())).toEqual([]);
    expect(pickUnseenAlerts(alerts, null).map((x) => x.id)).toEqual(['a', 'c']);
  });

  it('creates a desktop notification only when permission is granted', () => {
    const created = [];
    class FakeNotification {
      static permission = 'granted';
      static requestPermission = vi.fn(async () => 'granted');
      constructor(title, options) {
        created.push({ title, options });
        this.close = vi.fn();
      }
    }
    vi.stubGlobal('Notification', FakeNotification);
    expect(browserAlertsSupported()).toBe(true);
    expect(browserAlertPermission()).toBe('granted');

    expect(showBrowserAlert({ id: 'log-1', category: 'urgent', senderName: 'Asha', sender: 'asha@example.com', subject: 'Payment failed' })).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0].title).toBe('Urgent email from Asha');
    expect(created[0].options.body).toContain('Payment failed');
    expect(created[0].options.tag).toBe('automail-alert-log-1');

    FakeNotification.permission = 'denied';
    expect(showBrowserAlert({ id: 'log-2', category: 'complaint', sender: 'ram@example.com' })).toBe(false);
    expect(created).toHaveLength(1);
  });

  it('requests permission through the browser API', async () => {
    const requestPermission = vi.fn(async () => 'denied');
    class FakeNotification {
      static permission = 'default';
      static requestPermission = requestPermission;
    }
    vi.stubGlobal('Notification', FakeNotification);
    expect(browserAlertsSupported()).toBe(true);
    expect(await requestBrowserAlertPermission()).toBe('denied');
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  it('falls back to the current permission when the request throws', async () => {
    class FakeNotification {
      static permission = 'default';
      static requestPermission = vi.fn(async () => { throw new Error('dismissed'); });
    }
    vi.stubGlobal('Notification', FakeNotification);
    expect(await requestBrowserAlertPermission()).toBe('default');
  });
});
