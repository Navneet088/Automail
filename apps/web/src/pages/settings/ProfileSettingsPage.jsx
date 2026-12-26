import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  BadgeCheck, CalendarDays, Clock, Globe2, Image as ImageIcon, Mail, RotateCcw, Save, ShieldCheck, UserRound,
} from 'lucide-react';
import { usersApi } from '@/lib/endpoints.js';
import {
  COMMON_TIMEZONES, browserTimezone, cn, formatDateTime, getErrorMessage, timezoneLabel, titleCase,
} from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Alert } from '@/components/ui/alert.jsx';

function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function isValidHttpUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:';
  } catch {
    return false;
  }
}

function initialsForm(user) {
  return {
    name: user?.name || '',
    timezone: user?.timezone || 'UTC',
    avatarUrl: user?.avatarUrl || '',
  };
}

export default function ProfileSettingsPage() {
  usePageTitle('Profile settings');
  const { user, patchCurrentUser } = useAuth();
  const [form, setForm] = useState(() => initialsForm(user));
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');

  // Sync the form when the signed-in account changes (not on every background profile refresh).
  const userId = user?.id;
  useEffect(() => {
    setForm(initialsForm(user));
    setErrors({});
    setServerError('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  const original = useMemo(() => initialsForm(user), [user]);
  const dirty = form.name !== original.name || form.timezone !== original.timezone || form.avatarUrl !== original.avatarUrl;

  const browserTz = useMemo(() => browserTimezone(), []);
  const timezoneOptions = useMemo(() => {
    const set = new Set(COMMON_TIMEZONES);
    if (form.timezone) set.add(form.timezone);
    if (browserTz) set.add(browserTz);
    return [...set];
  }, [form.timezone, browserTz]);

  function set(field, value) {
    setForm((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => ({ ...prev, [field]: undefined }));
    setServerError('');
  }

  function validate() {
    const next = {};
    const name = form.name.trim();
    if (name.length < 2) next.name = 'Name must be at least 2 characters.';
    else if (name.length > 80) next.name = 'Name must be 80 characters or fewer.';
    if (!form.timezone) next.timezone = 'Choose your timezone.';
    else if (!isValidTimezone(form.timezone)) next.timezone = 'Choose a valid IANA timezone.';
    const avatar = form.avatarUrl.trim();
    if (avatar && !isValidHttpUrl(avatar)) next.avatarUrl = 'Enter a full image URL starting with http:// or https://.';
    if (avatar.length > 500) next.avatarUrl = 'Avatar URL is too long.';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  const saveMutation = useMutation({
    mutationFn: async (payload) => (await usersApi.updateProfile(payload)).data.user,
    onSuccess: (updated) => {
      patchCurrentUser(updated);
      setForm(initialsForm(updated));
      setErrors({});
      setServerError('');
      toast.success('Profile updated');
    },
    onError: (err) => {
      setServerError(getErrorMessage(err, 'Could not update your profile.'));
    },
  });

  function submit(e) {
    e.preventDefault();
    setServerError('');
    if (!validate()) return;
    saveMutation.mutate({
      name: form.name.trim(),
      timezone: form.timezone,
      avatarUrl: form.avatarUrl.trim() || null,
    });
  }

  function reset() {
    setForm(initialsForm(user));
    setErrors({});
    setServerError('');
  }

  const previewSrc = form.avatarUrl.trim() && isValidHttpUrl(form.avatarUrl.trim()) ? form.avatarUrl.trim() : undefined;

  return (
    <div className="space-y-5">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><UserRound className="h-4 w-4 text-primary" /> Profile</CardTitle>
          <CardDescription>
            This information appears on emails you send, in campaign merge fields and on shared activity. Your timezone is the default for scheduling, follow-up quiet hours and displayed dates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={submit} className="space-y-5" noValidate>
            {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}

            <div className="flex flex-col gap-4 rounded-xl border border-border bg-muted/25 p-4 sm:flex-row sm:items-center">
              <Avatar name={form.name || user?.name} email={user?.email} src={previewSrc} size="2xl" />
              <div className="min-w-0">
                <p className="font-display text-base font-semibold text-foreground">{form.name.trim() || user?.name}</p>
                <p className="truncate text-sm text-muted-foreground">{user?.email}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  <Badge variant={user?.emailVerified ? 'success' : 'warning'} dot>
                    {user?.emailVerified ? 'Email verified' : 'Email not verified'}
                  </Badge>
                  <Badge variant={user?.role === 'admin' ? 'purple' : 'secondary'}>
                    {user?.role === 'admin' ? 'Administrator' : 'Member'}
                  </Badge>
                </div>
                <p className="mt-2 text-[11px] text-muted-foreground">
                  {previewSrc ? 'Avatar preview from your image URL. ' : 'Initials avatar — add an image URL below to personalise it. '}
                  If the image fails to load, your initials remain visible.
                </p>
              </div>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Full name" htmlFor="profile-name" required error={errors.name} hint={`${form.name.length}/80`}>
                <Input
                  id="profile-name"
                  value={form.name}
                  onChange={(e) => set('name', e.target.value)}
                  autoComplete="name"
                  maxLength={80}
                  invalid={Boolean(errors.name)}
                  placeholder="Your name"
                />
              </Field>
              <Field label="Email address" htmlFor="profile-email" hint="Read-only" description="Used to sign in and receive verification and password-reset links in non-demo deployments.">
                <div className="relative">
                  <Mail className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                  <Input id="profile-email" value={user?.email || ''} readOnly disabled className="pl-9 disabled:cursor-not-allowed disabled:opacity-80" />
                </div>
              </Field>
            </div>

            <Field
              label="Timezone"
              htmlFor="profile-timezone"
              required
              error={errors.timezone}
              description={`IANA timezone used for scheduling defaults and quiet hours${browserTz ? `. Your browser reports ${timezoneLabel(browserTz)}.` : '.'}`}
            >
              <div className="flex flex-col gap-2 sm:flex-row">
                <Select
                  id="profile-timezone"
                  value={form.timezone}
                  onChange={(e) => set('timezone', e.target.value)}
                  invalid={Boolean(errors.timezone)}
                  className="sm:flex-1"
                >
                  {timezoneOptions.map((tz) => (
                    <option key={tz} value={tz}>
                      {timezoneLabel(tz)}{tz === browserTz ? ' · this browser' : ''}{tz === 'UTC' ? ' · Coordinated Universal Time' : ''}
                    </option>
                  ))}
                </Select>
                {browserTz && form.timezone !== browserTz && (
                  <Button type="button" variant="outline" size="default" className="shrink-0" onClick={() => set('timezone', browserTz)}>
                    <Globe2 className="h-4 w-4" /> Use browser timezone
                  </Button>
                )}
              </div>
            </Field>

            <Field
              label="Avatar image URL"
              htmlFor="profile-avatar"
              hint="Optional"
              error={errors.avatarUrl}
              description="A public https:// image URL (for example a Gravatar or company headshot). Leave blank to use your initials."
            >
              <div className="relative">
                <ImageIcon className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  id="profile-avatar"
                  type="url"
                  inputMode="url"
                  value={form.avatarUrl}
                  onChange={(e) => set('avatarUrl', e.target.value)}
                  placeholder="https://example.com/avatar.jpg"
                  className="pl-9"
                  maxLength={500}
                  invalid={Boolean(errors.avatarUrl)}
                />
              </div>
            </Field>

            <div className="flex flex-col-reverse gap-2 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
              <p className="text-xs text-muted-foreground">
                {dirty ? 'You have unsaved changes.' : 'All changes are saved.'}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="button" variant="outline" onClick={reset} disabled={!dirty || saveMutation.isPending}>
                  <RotateCcw className="h-4 w-4" /> Reset
                </Button>
                <Button type="submit" loading={saveMutation.isPending} disabled={!dirty}>
                  {!saveMutation.isPending && <Save className="h-4 w-4" />} Save changes
                </Button>
              </div>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-primary" /> Account details</CardTitle>
          <CardDescription>Read-only information about your AutoMail account.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Email verification</dt>
              <dd className="mt-1 flex flex-wrap items-center gap-1.5 text-sm text-foreground">
                {user?.emailVerified ? (
                  <><BadgeCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" /> Verified{user.emailVerifiedAt ? ` · ${formatDateTime(user.emailVerifiedAt, 'MMM d, yyyy')}` : ''}</>
                ) : (
                  <><Mail className="h-4 w-4 text-amber-600 dark:text-amber-400" /> Not verified yet</>
                )}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Account role</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                <ShieldCheck className="h-4 w-4 text-muted-foreground" /> {titleCase(user?.role || 'user')}
                {user?.role === 'admin' && <Badge variant="purple">Admin console access</Badge>}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Member since</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                <CalendarDays className="h-4 w-4 text-muted-foreground" /> {formatDateTime(user?.createdAt, 'MMM d, yyyy')}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Last sign-in</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                <Clock className="h-4 w-4 text-muted-foreground" /> {user?.lastLoginAt ? formatDateTime(user.lastLoginAt) : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Account status</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                <span className={cn('h-2 w-2 rounded-full', user?.status === 'active' ? 'bg-emerald-500' : 'bg-destructive')} aria-hidden="true" />
                {titleCase(user?.status || 'active')}
              </dd>
            </div>
            <div>
              <dt className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Timezone</dt>
              <dd className="mt-1 flex items-center gap-1.5 text-sm text-foreground">
                <Globe2 className="h-4 w-4 text-muted-foreground" /> {timezoneLabel(user?.timezone || 'UTC')}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}
