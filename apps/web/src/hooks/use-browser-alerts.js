import { useEffect, useRef } from 'react';
import { pickUnseenAlerts, showBrowserAlert } from '@/lib/browser-alerts.js';

/**
 * Watches the open alerts returned by the reply-agent overview poll and raises a desktop
 * notification for each alert that appears after the first load. Seeding the seen set on
 * the first payload avoids replaying old alerts right after sign-in.
 */
export function useBrowserAlertBridge(recentAlerts) {
  const seenRef = useRef(null);

  useEffect(() => {
    if (!Array.isArray(recentAlerts)) return;
    if (seenRef.current === null) {
      seenRef.current = new Set(recentAlerts.map((alert) => alert?.id).filter(Boolean));
      return;
    }
    const fresh = pickUnseenAlerts(recentAlerts, seenRef.current);
    if (!fresh.length) return;
    for (const alert of fresh) {
      seenRef.current.add(alert.id);
      showBrowserAlert(alert);
    }
  }, [recentAlerts]);
}
