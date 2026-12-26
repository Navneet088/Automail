import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Bell, BellOff, CalendarClock, CheckCircle2, Eye, EyeOff, Info, Megaphone, Repeat, RotateCcw, Sparkles, Workflow,
} from 'lucide-react';
import { usersApi } from '@/lib/endpoints.js';
import {
  NOTIFICATION_CATEGORIES, allNotificationsEnabled, getNotificationPrefs,
} from '@/lib/notification-prefs.js';
import { cn, getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Switch } from '@/components/ui/switch.jsx';

const CATEGORY_ICON = {
  scheduler: CalendarClock,
  followups: Repeat,
  campaigns: Megaphone,
  workflows: Workflow,
  system: Sparkles,
};

const CATEGORY_TONE = {
  scheduler: 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
  followups: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  campaigns: 'bg-violet-500/10 text-violet-600 dark:text-violet-300',
  workflows: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
  system: 'bg-primary/10 text-primary',
};

export default function NotificationsSettingsPage() {
  usePageTitle('Notification settings');
  const { user, patchCurrentUser } = useAuth();
  const prefs = useMemo(() => getNotificationPrefs(user), [user]);
  const [pendingKey, setPendingKey] = useState(null);
  const [serverError, setServerError] = useState('');

  const enabledCount = NOTIFICATION_CATEGORIES.filter((c) => prefs[c.key] !== false).length;
  const allEnabled = allNotificationsEnabled(prefs);
  const noneEnabled = enabledCount === 0;

  const saveMutation = useMutation({
    mutationFn: async (nextPrefs) => (await usersApi.updateProfile({ preferences: { notifications: nextPrefs } })).data.user,
    onSuccess: (updated) => {
      patchCurrentUser(updated);
      setServerError('');
    },
    onError: (err) => {
      const message = getErrorMessage(err, 'Could not save your notification preferences.');
      setServerError(message);
      toast.error(message);
    },
    onSettled: () => setPendingKey(null),
  });

  function updatePrefs(nextPrefs, key) {
    setPendingKey(key);
    saveMutation.mutate(nextPrefs);
  }

  function toggle(key, checked) {
    updatePrefs({ ...prefs, [key]: checked }, key);
  }

  function showAll() {
    const next = Object.fromEntries(NOTIFICATION_CATEGORIES.map((c) => [c.key, true]));
    updatePrefs(next, '__all__');
  }

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader className="flex-col items-start gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Bell className="h-4 w-4 text-primary" /> In-app notifications</CardTitle>
            <CardDescription className="mt-0.5">
              Choose which categories appear in the notification bell and count towards its unread badge.
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant={allEnabled ? 'success' : noneEnabled ? 'warning' : 'info'} dot>
              {allEnabled ? 'All categories shown' : `${enabledCount} of ${NOTIFICATION_CATEGORIES.length} shown`}
            </Badge>
            {!allEnabled && (
              <Button size="sm" variant="outline" onClick={showAll} loading={pendingKey === '__all__'} disabled={saveMutation.isPending && pendingKey !== '__all__'}>
                {pendingKey !== '__all__' && <RotateCcw className="h-3.5 w-3.5" />} Show all
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}
          {noneEnabled && (
            <Alert variant="warning" className="text-xs">
              Every category is switched off, so the notification bell will stay silent. Alerts are still recorded and will reappear as soon as you switch a category back on.
            </Alert>
          )}

          <ul className="space-y-2.5">
            {NOTIFICATION_CATEGORIES.map((category) => {
              const Icon = CATEGORY_ICON[category.key] || Bell;
              const enabled = prefs[category.key] !== false;
              const pending = pendingKey === category.key && saveMutation.isPending;
              const switchId = `notify-${category.key}`;
              return (
                <li
                  key={category.key}
                  className={cn(
                    'rounded-xl border p-3.5 transition-colors',
                    enabled ? 'border-border bg-card' : 'border-dashed border-border bg-muted/25',
                  )}
                >
                  <div className="flex items-start gap-3">
                    <span className={cn(
                      'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition',
                      enabled ? CATEGORY_TONE[category.key] : 'bg-muted text-muted-foreground',
                    )}>
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <label htmlFor={switchId} className="flex cursor-pointer flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">{category.label}</span>
                        {!enabled && <Badge variant="muted" className="text-[10px]"><EyeOff className="h-3 w-3" /> Hidden</Badge>}
                      </label>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">{category.description}</p>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {category.examples.map((example) => (
                          <span key={example} className="inline-flex items-center rounded-md border border-border bg-muted/40 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                            {example}
                          </span>
                        ))}
                      </div>
                    </div>
                    <Switch
                      id={switchId}
                      checked={enabled}
                      onCheckedChange={(checked) => toggle(category.key, checked)}
                      disabled={saveMutation.isPending}
                      aria-label={`Show ${category.label} in the notification bell`}
                      className="mt-1"
                    />
                  </div>
                  {pending && (
                    <p className="mt-2 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <span className="h-3 w-3 animate-spin rounded-full border-2 border-primary/30 border-t-primary" aria-hidden="true" />
                      Saving…
                    </p>
                  )}
                </li>
              );
            })}
          </ul>

          <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/25 p-3.5 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span>
              Switching a category off only <span className="font-medium text-foreground">hides</span> it in the notification bell — the notification itself is still recorded in your workspace and stays available in your data export. Preferences are saved to your profile immediately.
            </span>
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Eye className="h-4 w-4 text-primary" /> What AutoMail notifies you about</CardTitle>
          <CardDescription>Notifications are delivered in-app only in this build. AutoMail does not send notification emails or browser push messages.</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[520px] text-left text-xs">
              <thead className="bg-muted/40 text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">Category</th>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">In-app bell</th>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">Email / push</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {NOTIFICATION_CATEGORIES.map((category) => {
                  const enabled = prefs[category.key] !== false;
                  return (
                    <tr key={category.key} className="bg-card">
                      <th scope="row" className="px-3.5 py-2.5 font-medium text-foreground">{category.label}</th>
                      <td className="px-3.5 py-2.5">
                        {enabled ? (
                          <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300"><CheckCircle2 className="h-3.5 w-3.5" /> Shown</span>
                        ) : (
                          <span className="inline-flex items-center gap-1.5 text-muted-foreground"><BellOff className="h-3.5 w-3.5" /> Hidden by you</span>
                        )}
                      </td>
                      <td className="px-3.5 py-2.5 text-muted-foreground">Not available</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            Looking for a full history of what happened in your workspace? The{' '}
            <Link to="/activity" className="font-medium text-primary hover:underline">Activity History</Link>{' '}
            page records every action, including sign-ins, sends and workflow runs. Transactional account emails (verification and password reset) are only sent when the server has SMTP configured.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
