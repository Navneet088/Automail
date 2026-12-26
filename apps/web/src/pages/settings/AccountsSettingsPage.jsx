import { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  AlertTriangle, CheckCircle2, Clock, Cloud, ExternalLink, Info, Inbox, Laptop, Mail, Plug, Plus,
  RefreshCw, Send, ShieldCheck, Tags, Trash2, Unplug, Webhook,
} from 'lucide-react';
import { gmailApi, accountsApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, formatNumber, getErrorMessage, isValidEmail, relativeFromNow, timeAgo } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';

const OAUTH_ERRORS = {
  GMAIL_OAUTH_DENIED: 'Google authorization was cancelled or denied. No account was connected.',
  GMAIL_OAUTH_STATE_INVALID: 'The connection attempt expired or could not be verified. Please try connecting Gmail again.',
  GMAIL_OAUTH_STATE_USED: 'That Google sign-in link was already used. Start the connection again.',
  GMAIL_NOT_CONFIGURED: 'Gmail OAuth is not configured on this server.',
  GMAIL_CONNECT_FAILED: 'Connecting Gmail failed. Please try again.',
};

const SCOPE_LABELS = {
  'gmail.readonly': 'Read mail',
  'gmail.send': 'Send mail',
  'gmail.modify': 'Manage mail',
  'gmail.labels': 'Manage labels',
  'https://www.googleapis.com/auth/gmail.readonly': 'Read mail',
  'https://www.googleapis.com/auth/gmail.send': 'Send mail',
  'https://www.googleapis.com/auth/gmail.modify': 'Manage mail',
  'https://www.googleapis.com/auth/userinfo.email': 'Email address',
  'https://www.googleapis.com/auth/userinfo.profile': 'Basic profile',
  openid: 'Sign-in identity',
  email: 'Email address',
  profile: 'Basic profile',
  'demo:mailbox': 'Simulated mailbox',
};

function shortScope(scope) {
  return SCOPE_LABELS[scope] || String(scope).replace('https://www.googleapis.com/auth/', '');
}

function StatusPill({ ok, label, detail, tone = 'success', icon: Icon }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-border bg-card px-3.5 py-3">
      <span className={cn(
        'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
        tone === 'success' && 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300',
        tone === 'warning' && 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
        tone === 'info' && 'bg-sky-500/10 text-sky-600 dark:text-sky-300',
        tone === 'muted' && 'bg-muted text-muted-foreground',
      )}>
        <Icon className="h-4 w-4" aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-foreground">
          {label}
          <Badge variant={ok ? 'success' : 'muted'} className="text-[10px]">{ok ? 'Ready' : detail?.badge || 'Off'}</Badge>
        </p>
        <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{detail?.text}</p>
      </div>
    </div>
  );
}

// ─── Connect demo dialog ─────────────────────────────────────────────────────

function ConnectDemoDialog({ open, onOpenChange, user }) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');

  useEffect(() => {
    if (!open) return;
    setEmail('');
    setName('');
    setErrors({});
    setServerError('');
  }, [open]);

  const mutation = useMutation({
    mutationFn: async (body) => (await accountsApi.connectDemo(body)).data,
    onSuccess: () => {
      onOpenChange(false);
      toast.success('Demo Gmail mailbox connected — sample mailbox and starter workspace are ready');
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['scheduler'] });
      queryClient.invalidateQueries({ queryKey: ['contacts'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => setServerError(getErrorMessage(err, 'Could not connect the demo mailbox.')),
  });

  function submit(e) {
    e.preventDefault();
    setServerError('');
    const next = {};
    const trimmedEmail = email.trim().toLowerCase();
    if (trimmedEmail && !isValidEmail(trimmedEmail)) next.email = 'Enter a valid email address, or leave blank to use your sign-in email.';
    if (name.trim().length > 80) next.name = 'Name must be 80 characters or fewer.';
    setErrors(next);
    if (Object.keys(next).length) return;
    const body = {};
    if (trimmedEmail) body.email = trimmedEmail;
    if (name.trim()) body.name = name.trim();
    mutation.mutate(body);
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!mutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <div className="flex items-start gap-3">
            <span className="mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Plug className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="space-y-1.5">
              <DialogTitle>Connect a demo Gmail mailbox</DialogTitle>
              <DialogDescription>
                Creates a realistic sample Gmail mailbox stored entirely in AutoMail&apos;s database — no Google account, OAuth consent or external network call is used.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}

        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field
            label="Mailbox email"
            htmlFor="demo-email"
            hint="Optional"
            error={errors.email}
            description="Defaults to your sign-in email. Use a distinct address if you want to connect more than one demo mailbox."
          >
            <Input
              id="demo-email"
              type="email"
              value={email}
              onChange={(e) => { setEmail(e.target.value); setErrors((p) => ({ ...p, email: undefined })); }}
              placeholder={user?.email || 'you@example.com'}
              autoComplete="off"
              invalid={Boolean(errors.email)}
            />
          </Field>
          <Field label="Display name" htmlFor="demo-name" hint="Optional" error={errors.name}>
            <Input
              id="demo-name"
              value={name}
              onChange={(e) => { setName(e.target.value); setErrors((p) => ({ ...p, name: undefined })); }}
              placeholder={user?.name || 'Your name'}
              maxLength={80}
              autoComplete="off"
            />
          </Field>
          <div className="rounded-xl border border-border bg-muted/30 p-3.5 text-xs leading-relaxed text-muted-foreground">
            <p className="flex items-center gap-1.5 font-semibold text-foreground"><Info className="h-3.5 w-3.5 text-primary" /> What gets created</p>
            <ul className="mt-1.5 space-y-1">
              <li>• A demo inbox, sent folder, drafts, archive and labels with realistic sample conversations.</li>
              <li>• On your first connection, a starter workspace: templates, contacts, groups, example workflows and a follow-up sequence.</li>
              <li>• Sending works end-to-end — demo messages are saved to Sent and delivered to the demo mailbox rather than to real recipients.</li>
            </ul>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={mutation.isPending}>Cancel</Button>
            <Button type="submit" loading={mutation.isPending}>
              {!mutation.isPending && <Plug className="h-4 w-4" />} Connect demo mailbox
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// ─── Labels dialog ───────────────────────────────────────────────────────────

function LabelsDialog({ account, onClose }) {
  const labelsQuery = useQuery({
    queryKey: ['accounts', account?.id, 'labels'],
    queryFn: async () => (await accountsApi.labels(account.id)).data.labels || [],
    enabled: Boolean(account?.id),
  });
  const labels = labelsQuery.data || [];
  return (
    <Dialog open={Boolean(account)} onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><Tags className="h-4 w-4 text-primary" /> Labels · {account?.email}</DialogTitle>
          <DialogDescription>
            Labels available on this mailbox. Workflow “Apply label” actions and mailbox filters use these labels; new labels are created automatically on real Gmail accounts when a workflow applies one that does not exist.
          </DialogDescription>
        </DialogHeader>
        {labelsQuery.isLoading ? (
          <div className="py-1"><SkeletonList count={6} /></div>
        ) : labelsQuery.isError ? (
          <ErrorState compact error={labelsQuery.error} onRetry={() => labelsQuery.refetch()} />
        ) : labels.length === 0 ? (
          <EmptyState compact icon={Tags} title="No labels yet" description="Labels appear here after the mailbox syncs." />
        ) : (
          <ul className="max-h-[52vh] space-y-1.5 overflow-y-auto pr-1">
            {labels.map((label) => (
              <li key={label.id} className="flex items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-sm">
                <span
                  className="h-2.5 w-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: label.color || '#6366f1' }}
                  aria-hidden="true"
                />
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">{label.name}</span>
                <Badge variant={label.type === 'system' ? 'muted' : 'secondary'}>{label.type === 'system' ? 'System' : 'Custom'}</Badge>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Account card ────────────────────────────────────────────────────────────

function AccountCard({ account, syncing, onSync, onLabels, onDisconnect }) {
  const scopes = Array.isArray(account.scopes) ? account.scopes : [];
  const pushed = account.watchExpiration && new Date(account.watchExpiration).getTime() > Date.now();
  return (
    <article className="card-surface p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <Avatar name={account.displayName} email={account.email} src={account.avatarUrl || undefined} size="lg" />
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h3 className="truncate font-display text-base font-semibold tracking-tight text-foreground">
                {account.displayName || account.email}
              </h3>
              <Badge variant={account.isDemo ? 'warning' : 'secondary'}>{account.isDemo ? 'Demo' : 'Gmail'}</Badge>
              <StatusBadge status={account.status} />
            </div>
            <p className="truncate text-sm text-muted-foreground">{account.email}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1"><Inbox className="h-3 w-3" /> {formatNumber(account.messageCount)} messages</span>
              <span>· {formatNumber(account.unreadCount)} unread</span>
              <span>· added {formatDateTime(account.createdAt, 'MMM d, yyyy')}</span>
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 sm:justify-end">
          {account.status === 'connected' ? (
            <Button variant="outline" size="sm" onClick={onSync} loading={syncing}>
              {!syncing && <RefreshCw className="h-3.5 w-3.5" />} Sync now
            </Button>
          ) : null}
          <Button variant="outline" size="sm" onClick={onLabels}>
            <Tags className="h-3.5 w-3.5" /> Labels
          </Button>
          {account.status === 'connected' ? (
            <Button
              variant="outline"
              size="sm"
              className="border-destructive/30 text-destructive hover:border-destructive/50 hover:bg-destructive/10 hover:text-destructive"
              onClick={onDisconnect}
            >
              <Unplug className="h-3.5 w-3.5" /> Disconnect
            </Button>
          ) : (
            <Badge variant="muted">Reconnect to resume</Badge>
          )}
        </div>
      </div>

      {account.lastSyncError && (
        <Alert variant="danger" className="mt-3 py-2.5 text-xs" title="Last sync reported an error">
          {account.lastSyncError}
        </Alert>
      )}

      <dl className="mt-4 grid gap-3 rounded-xl border border-border bg-muted/25 p-3.5 text-xs sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"><Clock className="h-3 w-3" /> Last synced</dt>
          <dd className="mt-1 font-medium text-foreground">{account.lastSyncedAt ? `${relativeFromNow(account.lastSyncedAt)}` : 'Never synced'}</dd>
          {account.lastSyncedAt && <dd className="text-[11px] text-muted-foreground">{formatDateTime(account.lastSyncedAt)}</dd>}
        </div>
        <div>
          <dt className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"><Cloud className="h-3 w-3" /> Live updates</dt>
          <dd className="mt-1 font-medium text-foreground">
            {account.isDemo ? 'Demo mailbox (in-app)' : pushed ? 'Push notifications active' : 'Polling / manual sync'}
          </dd>
          {account.watchExpiration && (
            <dd className="text-[11px] text-muted-foreground">
              {pushed ? `Until ${formatDateTime(account.watchExpiration, 'MMM d, h:mm a')}` : `Expired ${relativeFromNow(account.watchExpiration)}`}
            </dd>
          )}
        </div>
        <div className="sm:col-span-2">
          <dt className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground"><ShieldCheck className="h-3 w-3" /> Granted access</dt>
          <dd className="mt-1 flex flex-wrap gap-1">
            {scopes.length ? scopes.map((s) => (
              <span key={s} className="inline-flex items-center rounded-md border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium text-foreground/90" title={s}>
                {shortScope(s)}
              </span>
            )) : <span className="text-[11px] text-muted-foreground">No scopes recorded</span>}
          </dd>
        </div>
      </dl>
    </article>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AccountsSettingsPage() {
  usePageTitle('Connected Gmail accounts');
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [demoOpen, setDemoOpen] = useState(false);
  const [labelsAccount, setLabelsAccount] = useState(null);
  const [disconnectTarget, setDisconnectTarget] = useState(null);
  const [syncingId, setSyncingId] = useState(null);

  const verified = Boolean(user?.emailVerified);

  const statusQuery = useQuery({
    queryKey: ['gmail', 'status'],
    queryFn: async () => (await gmailApi.status()).data,
    staleTime: 5 * 60_000,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    refetchInterval: 20_000,
  });

  // Handle the redirect back from Google OAuth (`?connected=1&account=...` or `?error=CODE`).
  useEffect(() => {
    const connected = searchParams.get('connected');
    const errorCode = searchParams.get('error');
    if (!connected && !errorCode) return;
    if (connected) {
      toast.success('Gmail account connected');
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
    }
    if (errorCode) {
      toast.error(OAUTH_ERRORS[errorCode] || `Connecting Gmail failed (${errorCode}).`);
    }
    const next = new URLSearchParams(searchParams);
    next.delete('connected');
    next.delete('error');
    next.delete('account');
    setSearchParams(next, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  const status = statusQuery.data;
  const accounts = accountsQuery.data || [];
  const connectedCount = accounts.filter((a) => a.status === 'connected').length;

  const gmailConnectMutation = useMutation({
    mutationFn: async () => (await gmailApi.connectUrl()).data,
    onSuccess: (data) => {
      if (data?.url) {
        toast.info('Redirecting to Google to choose your account…');
        window.location.assign(data.url);
      }
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not start the Gmail connection.')),
  });

  const syncMutation = useMutation({
    mutationFn: async (id) => (await accountsApi.sync(id)).data,
    onMutate: (id) => setSyncingId(id),
    onSuccess: (data) => {
      if (data?.queued) {
        toast.success('Sync queued — new messages will appear in your mailbox shortly.');
      } else if (data?.status === 'synced') {
        const created = Number(data.created) || 0;
        toast.success(
          data.mode === 'initial'
            ? `Inbox synced — ${created} message${created === 1 ? '' : 's'} imported.`
            : created > 0
              ? `Synced — ${created} new message${created === 1 ? '' : 's'}.`
              : 'Mailbox is up to date.',
        );
      } else {
        toast.success('Sync requested.');
      }
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
    },
    onError: (err) => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.error(getErrorMessage(err, 'Could not sync the mailbox. Please try again.'));
    },
    onSettled: () => setSyncingId(null),
  });

  const disconnectMutation = useMutation({
    mutationFn: async (id) => (await accountsApi.disconnect(id)).data,
    onSuccess: () => {
      setDisconnectTarget(null);
      toast.success('Gmail account disconnected — access tokens revoked and credentials removed');
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['scheduler'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      setDisconnectTarget(null);
      toast.error(getErrorMessage(err, 'Could not disconnect the account.'));
    },
  });

  return (
    <div className="space-y-5">
      {/* Connection status */}
      <Card>
        <CardHeader className="flex-col items-start gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Mail className="h-4 w-4 text-primary" /> Gmail connections</CardTitle>
            <CardDescription className="mt-0.5">
              AutoMail supports Gmail only. {connectedCount > 0 ? `${connectedCount} connected mailbox${connectedCount === 1 ? '' : 'es'} ready to sync and send.` : 'Connect a demo mailbox or a real Gmail account to get started.'}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {status?.demoMode && (
              <Button size="sm" variant="outline" onClick={() => setDemoOpen(true)} disabled={!verified}>
                <Plug className="h-3.5 w-3.5" /> Connect demo mailbox
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => gmailConnectMutation.mutate()}
              loading={gmailConnectMutation.isPending}
              disabled={!status?.oauthConfigured || !verified}
              title={!status?.oauthConfigured ? 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET on the API server to enable real Gmail OAuth' : undefined}
            >
              {!gmailConnectMutation.isPending && <ExternalLink className="h-3.5 w-3.5" />} Connect Gmail
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {!verified && (
            <Alert variant="warning" className="text-xs">
              Verify your email address before connecting a mailbox. Check your inbox for the verification link.
            </Alert>
          )}

          {statusQuery.isLoading ? (
            <div className="grid gap-2.5 sm:grid-cols-3">
              {[0, 1, 2].map((i) => <Skeleton key={i} className="h-[74px] w-full rounded-xl" />)}
            </div>
          ) : statusQuery.isError ? (
            <Alert variant="warning" title="Could not read server connection status">
              {getErrorMessage(statusQuery.error, 'The Gmail status endpoint is unavailable.')}
            </Alert>
          ) : status ? (
            <>
              <div className="grid gap-2.5 sm:grid-cols-3">
                <StatusPill
                  ok={status.oauthConfigured}
                  label="Real Gmail OAuth"
                  icon={status.oauthConfigured ? CheckCircle2 : AlertTriangle}
                  tone={status.oauthConfigured ? 'success' : 'warning'}
                  detail={{
                    badge: status.oauthConfigured ? 'Ready' : 'Not configured',
                    text: status.oauthConfigured
                      ? 'Google OAuth is configured. Connect real Gmail accounts with the button above.'
                      : 'Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI to the API environment to enable real Gmail.',
                  }}
                />
                <StatusPill
                  ok={status.pubsubConfigured}
                  label="Gmail push webhook"
                  icon={status.pubsubConfigured ? Webhook : Clock}
                  tone={status.pubsubConfigured ? 'success' : 'muted'}
                  detail={{
                    badge: status.pubsubConfigured ? 'Ready' : 'Polling fallback',
                    text: status.pubsubConfigured
                      ? 'Google Pub/Sub push notifications deliver new mail in near real time, with history resync.'
                      : 'GOOGLE_PUBSUB_TOPIC is not set, so new mail arrives through Sync now and inbox Refresh instead of real-time push.',
                  }}
                />
                <StatusPill
                  ok={Boolean(status.demoMode)}
                  label="Demo mailbox mode"
                  icon={Cloud}
                  tone={status.demoMode ? 'info' : 'muted'}
                  detail={{
                    badge: status.demoMode ? 'Enabled' : 'Disabled',
                    text: status.demoMode
                      ? 'You can connect simulated mailboxes backed by AutoMail’s own database — ideal for local trials.'
                      : 'Demo mailboxes are disabled on this server (DEMO_MODE=false or production).',
                  }}
                />
              </div>
              {status.queueMode === 'inline' && (
                <p className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                  <span>
                    <span className="font-semibold text-foreground">On-demand sync:</span> no background worker is running on this server, so Gmail is checked when you connect an account or press{' '}
                    <span className="font-medium text-foreground">Sync now</span> (or <span className="font-medium text-foreground">Refresh</span> in the inbox).
                  </span>
                </p>
              )}
              {!status.oauthConfigured && (
                <div className="rounded-xl border border-border bg-muted/30 px-3.5 py-3 text-xs leading-relaxed text-muted-foreground">
                  <p className="flex items-center gap-1.5 font-semibold text-foreground"><Info className="h-3.5 w-3.5 text-primary" /> Enabling real Gmail</p>
                  <p className="mt-1">
                    Create a Google Cloud OAuth 2.0 Web client, enable the Gmail API and set <code className="rounded bg-background px-1 font-mono text-[11px]">GOOGLE_CLIENT_ID</code>,{' '}
                    <code className="rounded bg-background px-1 font-mono text-[11px]">GOOGLE_CLIENT_SECRET</code>,{' '}
                    <code className="rounded bg-background px-1 font-mono text-[11px]">GOOGLE_REDIRECT_URI</code> (must match <code className="rounded bg-background px-1 font-mono text-[11px]">/api/v1/gmail/callback</code>) and{' '}
                    <code className="rounded bg-background px-1 font-mono text-[11px]">TOKEN_ENCRYPTION_KEY</code> on the API server, then restart it. Refresh tokens are encrypted at rest with AES-256-GCM and never exposed to the browser.
                  </p>
                </div>
              )}
            </>
          ) : null}
        </CardContent>
      </Card>

      {/* Connected accounts */}
      <section aria-label="Mailboxes">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-foreground">
            Mailboxes {accounts.length > 0 && <span className="ml-1 text-xs font-normal text-muted-foreground">({accounts.length})</span>}
          </h2>
          <IconButton label="Refresh mailboxes" size="icon-sm" variant="outline" className="h-8 w-8" onClick={() => accountsQuery.refetch()}>
            <RefreshCw className={cn('h-3.5 w-3.5', accountsQuery.isFetching && 'animate-spin')} />
          </IconButton>
        </div>

        {accountsQuery.isLoading ? (
          <div className="space-y-3">
            {[0, 1].map((i) => (
              <div key={i} className="card-surface space-y-3 p-5">
                <div className="flex items-center gap-3">
                  <Skeleton className="h-12 w-12 rounded-full" />
                  <div className="space-y-1.5"><Skeleton className="h-5 w-48" /><Skeleton className="h-3.5 w-64" /></div>
                </div>
                <Skeleton className="h-16 w-full rounded-xl" />
              </div>
            ))}
          </div>
        ) : accountsQuery.isError ? (
          <ErrorState title="Could not load connected mailboxes" error={accountsQuery.error} onRetry={() => accountsQuery.refetch()} />
        ) : accounts.length === 0 ? (
          <div className="card-surface">
            <EmptyState
              icon={Mail}
              title="No mailboxes connected"
              description={
                status?.demoMode
                  ? 'Connect a demo Gmail mailbox to explore AutoMail with realistic sample mail, or connect a real Gmail account if OAuth is configured.'
                  : 'Connect a real Gmail account to start syncing and sending email with AutoMail.'
              }
              action={
                <>
                  {status?.demoMode && (
                    <Button size="sm" onClick={() => setDemoOpen(true)} disabled={!verified}>
                      <Plug className="h-4 w-4" /> Connect demo mailbox
                    </Button>
                  )}
                  {status?.oauthConfigured && (
                    <Button size="sm" variant="outline" onClick={() => gmailConnectMutation.mutate()} disabled={!verified} loading={gmailConnectMutation.isPending}>
                      {!gmailConnectMutation.isPending && <ExternalLink className="h-4 w-4" />} Connect Gmail
                    </Button>
                  )}
                </>
              }
            />
          </div>
        ) : (
          <div className="space-y-3">
            {accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                syncing={syncingId === account.id && syncMutation.isPending}
                onSync={() => syncMutation.mutate(account.id)}
                onLabels={() => setLabelsAccount(account)}
                onDisconnect={() => setDisconnectTarget(account)}
              />
            ))}
          </div>
        )}
      </section>

      <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        Gmail refresh tokens are encrypted at rest (AES-256-GCM) and stay on the server. Access tokens are short-lived and never sent to the browser. Disconnecting revokes access and wipes stored credentials immediately.
      </p>

      <ConnectDemoDialog open={demoOpen} onOpenChange={setDemoOpen} user={user} />
      <LabelsDialog account={labelsAccount} onClose={() => setLabelsAccount(null)} />

      <ConfirmDialog
        open={Boolean(disconnectTarget)}
        onOpenChange={(v) => { if (!v && !disconnectMutation.isPending) setDisconnectTarget(null); }}
        title={`Disconnect ${disconnectTarget?.email}?`}
        description={
          <>
            <span className="block">
              AutoMail will revoke its access to this mailbox{disconnectTarget?.isDemo ? '' : ' (including asking Google to revoke the grant)'} and permanently delete the stored credentials.
            </span>
            <span className="mt-2 block">
              Sync stops immediately. Pending scheduled emails on this account are cancelled, running campaigns are paused and active follow-ups are paused. Emails already synced remain in your workspace, but nothing can be sent from or synced with this mailbox until you reconnect it.
            </span>
          </>
        }
        confirmLabel="Disconnect mailbox"
        icon={Unplug}
        destructive
        loading={disconnectMutation.isPending}
        onConfirm={() => disconnectMutation.mutate(disconnectTarget.id)}
      />
    </div>
  );
}
