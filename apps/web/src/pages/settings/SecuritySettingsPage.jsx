import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle, CheckCircle2, Clock, Eye, EyeOff, Globe, KeyRound, Laptop, Lock, LogOut, Monitor,
  RefreshCw, ShieldCheck, Smartphone, XCircle,
} from 'lucide-react';
import { authApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, getErrorMessage, relativeFromNow, timeAgo } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { SkeletonList } from '@/components/ui/skeleton.jsx';

function passwordChecks(password) {
  return [
    { label: 'At least 8 characters', ok: password.length >= 8 },
    { label: 'Includes a letter', ok: /[A-Za-z]/.test(password) },
    { label: 'Includes a number', ok: /[0-9]/.test(password) },
    { label: 'Not the same as your current password', ok: password.length > 0 && password !== undefined },
  ];
}

function describeDevice(userAgent) {
  const ua = String(userAgent || '');
  if (!ua) return { label: 'Unknown device', icon: Monitor, detail: 'No user agent was recorded.' };
  const browser =
    /Edg\//.test(ua) ? 'Edge'
      : /OPR\/|Opera/.test(ua) ? 'Opera'
        : /Chrome\//.test(ua) && !/Chromium/.test(ua) ? 'Chrome'
          : /Firefox\//.test(ua) ? 'Firefox'
            : /Safari\//.test(ua) && !/Chrome/.test(ua) ? 'Safari'
              : 'Browser';
  const os =
    /Windows/.test(ua) ? 'Windows'
      : /iPhone|iPad|iPod/.test(ua) ? 'iOS'
        : /Android/.test(ua) ? 'Android'
          : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
            : /Linux/.test(ua) ? 'Linux'
              : '';
  const isMobile = /iPhone|iPad|iPod|Android|Mobile/.test(ua);
  const Icon = /iPhone|iPad|iPod|Android/.test(ua) ? Smartphone : /Windows|Macintosh|Linux/.test(ua) ? Laptop : Monitor;
  return {
    label: `${browser}${os ? ` on ${os}` : ''}`,
    icon: Icon,
    detail: isMobile ? 'Mobile device' : 'Desktop device',
  };
}

function SessionRow({ session, onRevoke, revoking }) {
  const device = describeDevice(session.userAgent);
  const Icon = device.icon;
  return (
    <li className={cn(
      'flex flex-col gap-3 rounded-xl border p-3.5 sm:flex-row sm:items-center',
      session.current ? 'border-emerald-500/40 bg-emerald-500/[0.04]' : 'border-border bg-card',
    )}>
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <Icon className="h-5 w-5" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <p className="text-sm font-semibold text-foreground">{device.label}</p>
          {session.current && <Badge variant="success" dot>This device</Badge>}
        </div>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
          <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> Signed in {relativeFromNow(session.createdAt)}</span>
          <span>· last active {timeAgo(session.lastUsedAt)}</span>
          {session.ipAddress && <span className="inline-flex items-center gap-1">· <Globe className="h-3 w-3" /> {session.ipAddress}</span>}
        </p>
        <p className="mt-0.5 text-[11px] text-muted-foreground">
          Session expires {formatDateTime(session.expiresAt, 'MMM d, yyyy · h:mm a')}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className={cn(
          'shrink-0',
          !session.current && 'border-destructive/30 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive',
        )}
        onClick={() => onRevoke(session)}
        loading={revoking}
      >
        {!revoking && (session.current ? <LogOut className="h-3.5 w-3.5" /> : <XCircle className="h-3.5 w-3.5" />)}
        {session.current ? 'Sign out' : 'Revoke'}
      </Button>
    </li>
  );
}

export default function SecuritySettingsPage() {
  usePageTitle('Security settings');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { logout } = useAuth();

  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [show, setShow] = useState({ current: false, next: false, confirm: false });
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');
  const [revokeTarget, setRevokeTarget] = useState(null);

  const sessionsQuery = useQuery({
    queryKey: ['auth', 'sessions'],
    queryFn: async () => (await authApi.sessions()).data.sessions || [],
  });

  const sessions = sessionsQuery.data || [];
  const otherCount = useMemo(() => sessions.filter((s) => !s.current).length, [sessions]);

  const checks = useMemo(() => {
    const base = passwordChecks(form.newPassword);
    base[3] = {
      label: 'Different from your current password',
      ok: form.newPassword.length > 0 && form.newPassword !== form.currentPassword,
    };
    return base;
  }, [form.newPassword, form.currentPassword]);
  const allChecks = checks.every((c) => c.ok);

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
    setServerError('');
  }

  const changeMutation = useMutation({
    mutationFn: async (body) => (await authApi.changePassword(body)).data,
    onSuccess: () => {
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
      setErrors({});
      setServerError('');
      toast.success('Password changed — all other sessions have been signed out');
      queryClient.invalidateQueries({ queryKey: ['auth', 'sessions'] });
    },
    onError: (err) => {
      setServerError(getErrorMessage(err, 'Could not change your password.'));
    },
  });

  function submit(e) {
    e.preventDefault();
    setServerError('');
    const next = {};
    if (!form.currentPassword) next.currentPassword = 'Enter your current password.';
    if (!form.newPassword) next.newPassword = 'Choose a new password.';
    else if (form.newPassword.length < 8) next.newPassword = 'Password must be at least 8 characters.';
    else if (!/[A-Za-z]/.test(form.newPassword)) next.newPassword = 'Password must include a letter.';
    else if (!/[0-9]/.test(form.newPassword)) next.newPassword = 'Password must include a number.';
    else if (form.newPassword.length > 128) next.newPassword = 'Password is too long.';
    else if (form.newPassword === form.currentPassword) next.newPassword = 'Choose a password different from your current one.';
    if (!form.confirmPassword) next.confirmPassword = 'Re-enter your new password.';
    else if (form.confirmPassword !== form.newPassword) next.confirmPassword = 'The passwords do not match.';
    setErrors(next);
    if (Object.keys(next).length) return;
    changeMutation.mutate({ currentPassword: form.currentPassword, newPassword: form.newPassword });
  }

  const revokeMutation = useMutation({
    mutationFn: async (session) => ({ session, data: (await authApi.revokeSession(session.id)).data }),
    onSuccess: async ({ session, data }) => {
      setRevokeTarget(null);
      if (data?.current || session.current) {
        toast.success('You have been signed out of this device');
        await logout();
        navigate('/login', { replace: true });
        return;
      }
      toast.success('Session revoked');
      queryClient.invalidateQueries({ queryKey: ['auth', 'sessions'] });
    },
    onError: (err) => {
      setRevokeTarget(null);
      toast.error(getErrorMessage(err, 'Could not revoke that session.'));
    },
  });

  const strengthScore = checks.filter((c) => c.ok).length;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><KeyRound className="h-4 w-4 text-primary" /> Change password</CardTitle>
          <CardDescription>
            Choose a strong password that you do not use anywhere else. Changing your password signs out every other active session; this device stays signed in.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-5" noValidate>
            {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}

            <Field label="Current password" htmlFor="current-password" required error={errors.currentPassword}>
              <div className="relative">
                <Input
                  id="current-password"
                  type={show.current ? 'text' : 'password'}
                  value={form.currentPassword}
                  onChange={(e) => set('currentPassword', e.target.value)}
                  autoComplete="current-password"
                  placeholder="Your current password"
                  className="pr-11"
                  invalid={Boolean(errors.currentPassword)}
                />
                <button
                  type="button"
                  onClick={() => setShow((p) => ({ ...p, current: !p.current }))}
                  className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={show.current ? 'Hide current password' : 'Show current password'}
                >
                  {show.current ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </Field>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="New password" htmlFor="new-password" required error={errors.newPassword}>
                <div className="relative">
                  <Input
                    id="new-password"
                    type={show.next ? 'text' : 'password'}
                    value={form.newPassword}
                    onChange={(e) => set('newPassword', e.target.value)}
                    autoComplete="new-password"
                    placeholder="Create a new password"
                    className="pr-11"
                    invalid={Boolean(errors.newPassword)}
                  />
                  <button
                    type="button"
                    onClick={() => setShow((p) => ({ ...p, next: !p.next }))}
                    className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={show.next ? 'Hide new password' : 'Show new password'}
                  >
                    {show.next ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </Field>
              <Field label="Confirm new password" htmlFor="confirm-password" required error={errors.confirmPassword}>
                <div className="relative">
                  <Input
                    id="confirm-password"
                    type={show.confirm ? 'text' : 'password'}
                    value={form.confirmPassword}
                    onChange={(e) => set('confirmPassword', e.target.value)}
                    autoComplete="new-password"
                    placeholder="Re-enter the new password"
                    className="pr-11"
                    invalid={Boolean(errors.confirmPassword)}
                  />
                  <button
                    type="button"
                    onClick={() => setShow((p) => ({ ...p, confirm: !p.confirm }))}
                    className="absolute right-1.5 top-1/2 inline-flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    aria-label={show.confirm ? 'Hide confirmation password' : 'Show confirmation password'}
                  >
                    {show.confirm ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </Field>
            </div>

            <div className="rounded-xl border border-border bg-muted/25 p-3.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-foreground">Password requirements</p>
                <div className="flex items-center gap-1" aria-label={`Password strength ${strengthScore} of 4`}>
                  {[0, 1, 2, 3].map((i) => (
                    <span
                      key={i}
                      className={cn(
                        'h-1.5 w-7 rounded-full transition-colors',
                        i < strengthScore
                          ? strengthScore >= 4 ? 'bg-emerald-500' : strengthScore >= 3 ? 'bg-amber-500' : 'bg-rose-500'
                          : 'bg-muted-foreground/20',
                      )}
                    />
                  ))}
                </div>
              </div>
              <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                {checks.map((c) => (
                  <li key={c.label} className={cn('flex items-center gap-1.5 text-[11px]', c.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-muted-foreground')}>
                    {c.ok ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /> : <span className="h-3.5 w-3.5 shrink-0 rounded-full border border-current/40" aria-hidden="true" />}
                    {c.label}
                  </li>
                ))}
              </ul>
            </div>

            <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" /> Passwords are hashed with bcrypt and never stored or logged in plain text.
              </p>
              <Button type="submit" loading={changeMutation.isPending} disabled={!form.currentPassword || !form.newPassword || !form.confirmPassword}>
                {!changeMutation.isPending && <KeyRound className="h-4 w-4" />} Update password
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-col items-start gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Monitor className="h-4 w-4 text-primary" /> Active sessions</CardTitle>
            <CardDescription className="mt-0.5">
              Devices signed in to your account. Revoking a session signs that device out immediately.
              {sessions.length > 0 && ` ${sessions.length} active · ${otherCount} other${otherCount === 1 ? '' : 's'}.`}
            </CardDescription>
          </div>
          <IconButton label="Refresh sessions" size="icon-sm" variant="outline" className="h-8 w-8" onClick={() => sessionsQuery.refetch()}>
            <RefreshCw className={cn('h-3.5 w-3.5', sessionsQuery.isFetching && 'animate-spin')} />
          </IconButton>
        </CardHeader>
        <CardContent>
          {sessionsQuery.isLoading ? (
            <SkeletonList count={3} />
          ) : sessionsQuery.isError ? (
            <ErrorState compact title="Could not load sessions" error={sessionsQuery.error} onRetry={() => sessionsQuery.refetch()} />
          ) : sessions.length === 0 ? (
            <EmptyState compact icon={Monitor} title="No active sessions found" description="Your current session may have expired. Sign in again to see active devices." />
          ) : (
            <ul className="space-y-2">
              {sessions.map((session) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  onRevoke={setRevokeTarget}
                  revoking={revokeMutation.isPending && revokeTarget?.id === session.id}
                />
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /> How AutoMail protects your account</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-2.5 text-xs leading-relaxed text-muted-foreground sm:grid-cols-2">
            <li className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-3">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span><span className="font-medium text-foreground">Short-lived access tokens.</span> Access tokens stay in memory for minutes; refresh tokens live in an HttpOnly, SameSite cookie and rotate on every use.</span>
            </li>
            <li className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-3">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span><span className="font-medium text-foreground">Session control.</span> Every signed-in device gets its own session that can be revoked here at any time; disabling an account revokes all of its sessions.</span>
            </li>
            <li className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-3">
              <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
              <span><span className="font-medium text-foreground">Encrypted Gmail credentials.</span> Gmail refresh tokens are encrypted at rest with AES-256-GCM and never sent to the browser.</span>
            </li>
            <li className="flex items-start gap-2 rounded-xl border border-border bg-amber-500/[0.06] p-3">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <span><span className="font-medium text-foreground">No multi-factor authentication.</span> This build does not include MFA. Use a long, unique password and review your active sessions regularly.</span>
            </li>
          </ul>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(v) => { if (!v && !revokeMutation.isPending) setRevokeTarget(null); }}
        title={revokeTarget?.current ? 'Sign out of this device?' : 'Revoke this session?'}
        description={
          revokeTarget?.current
            ? 'Your current session will be ended and you will be returned to the sign-in page. Any unsaved changes will be lost.'
            : `The device "${describeDevice(revokeTarget?.userAgent).label}" will be signed out immediately and must sign in again to access AutoMail.`
        }
        confirmLabel={revokeTarget?.current ? 'Sign out' : 'Revoke session'}
        icon={revokeTarget?.current ? LogOut : XCircle}
        destructive={Boolean(revokeTarget?.current)}
        loading={revokeMutation.isPending}
        onConfirm={() => revokeMutation.mutate(revokeTarget)}
      />
    </div>
  );
}
