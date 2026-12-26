import { useEffect, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  AlertTriangle, CheckCircle2, Database, Download, FileJson, HardDrive, Info, KeyRound, Lock, ShieldCheck,
  Timer, Trash2, UserRoundX,
} from 'lucide-react';
import { usersApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, getErrorMessage } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';

const EXPORT_CONTENTS = [
  { label: 'Profile & preferences', detail: 'Name, email, timezone, avatar and notification preferences.' },
  { label: 'Connected accounts', detail: 'Mailbox addresses, scopes, status and sync timestamps — never tokens or credentials.' },
  { label: 'Mailbox data', detail: 'Synced messages, threads, labels and attachment metadata from your connected accounts.' },
  { label: 'CRM & outreach', detail: 'Contacts, groups, templates, campaigns with recipients, and follow-up sequences with enrollments.' },
  { label: 'Automation & AI', detail: 'Workflows, up to 1,000 recent executions, up to 1,000 recent AI generations and every agent run with its proposals.' },
  { label: 'Activity & usage', detail: 'Up to 500 notifications, 2,000 audit events, 2,000 usage records and every scheduled email.' },
];

const RETENTION_ROWS = [
  {
    data: 'Synced emails, threads, labels & attachment metadata',
    store: 'PostgreSQL',
    onDelete: 'Deleted immediately via cascading delete. Message bodies and snippets are also cleared automatically after the retention window (365 days by default).',
    icon: HardDrive,
  },
  {
    data: 'Contacts, groups, templates, campaigns, recipients, scheduled emails & follow-ups',
    store: 'PostgreSQL',
    onDelete: 'Deleted immediately via cascading delete.',
    icon: Database,
  },
  {
    data: 'Workflows, executions, notifications & usage records',
    store: 'PostgreSQL',
    onDelete: 'Deleted immediately via cascading delete.',
    icon: FileJson,
  },
  {
    data: 'AI generations & agent runs',
    store: 'PostgreSQL',
    onDelete: 'Removed automatically after 90 days; the rest are deleted immediately via cascading delete.',
    icon: FileJson,
  },
  {
    data: 'Gmail OAuth tokens (refresh & access)',
    store: 'PostgreSQL, AES-256-GCM encrypted',
    onDelete: 'Google grant revoked first (when a real Gmail account), then records and credentials are deleted.',
    icon: KeyRound,
  },
  {
    data: 'Sessions & verification tokens',
    store: 'PostgreSQL (session refresh tokens hashed)',
    onDelete: 'Revoked and deleted immediately.',
    icon: Lock,
  },
  {
    data: 'Audit logs',
    store: 'PostgreSQL',
    onDelete: 'Retained in anonymised form: your user link is cleared (userId set to null), the deletion itself is recorded without identifying you, and entries older than 365 days are deleted automatically.',
    icon: ShieldCheck,
  },
  {
    data: 'Provider data at Google',
    store: 'Google Gmail',
    onDelete: 'Deleting AutoMail never deletes your Gmail mailbox. AutoMail’s OAuth access is revoked.',
    icon: Timer,
  },
];

export default function DataPrivacySettingsPage() {
  usePageTitle('Data & privacy');
  const navigate = useNavigate();
  const { user, logout } = useAuth();

  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const [lastExport, setLastExport] = useState(null);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});

  useEffect(() => {
    if (!deleteOpen) {
      setPassword('');
      setConfirmation('');
      setDeleteError('');
      setFieldErrors({});
    }
  }, [deleteOpen]);

  async function handleExport() {
    setExporting(true);
    setExportError('');
    try {
      const filename = await usersApi.exportData();
      setLastExport({ filename, at: new Date().toISOString() });
      toast.success(`Your data export was downloaded${filename ? ` as ${filename}` : ''}`);
    } catch (err) {
      const message = getErrorMessage(err, 'Could not export your data. Please try again.');
      setExportError(message);
      toast.error(message);
    } finally {
      setExporting(false);
    }
  }

  const deleteMutation = useMutation({
    mutationFn: async (body) => (await usersApi.deleteAccount(body)).data,
    onSuccess: async () => {
      setDeleteOpen(false);
      toast.success('Your account and personal data have been deleted');
      // The server already cleared the refresh cookie and deleted the session; logout clears local state.
      await logout();
      navigate('/login', { replace: true });
    },
    onError: (err) => {
      const message = getErrorMessage(err, 'Your account could not be deleted. Please try again.');
      if (err?.code === 'INVALID_PASSWORD') setFieldErrors((p) => ({ ...p, password: 'That password is incorrect.' }));
      else if (err?.code === 'LAST_ADMIN') setDeleteError('You are the only active administrator. Promote another administrator before deleting your account.');
      else setDeleteError(message);
    },
  });

  function submitDelete() {
    setDeleteError('');
    const next = {};
    if (!password) next.password = 'Enter your password to confirm.';
    if (confirmation !== 'DELETE') next.confirmation = 'Type DELETE exactly (all uppercase) to confirm.';
    setFieldErrors(next);
    if (Object.keys(next).length) return;
    deleteMutation.mutate({ password, confirmation: 'DELETE' });
  }

  const canDelete = password.length > 0 && confirmation === 'DELETE' && !deleteMutation.isPending;
  const isLastAdminHint = user?.role === 'admin';

  return (
    <div className="space-y-5">
      {/* Export */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Download className="h-4 w-4 text-primary" /> Export your data</CardTitle>
          <CardDescription>
            Download a portable JSON copy of everything AutoMail stores for your account. The export is generated on demand and downloaded directly to your device — no email is sent.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ul className="grid gap-2 sm:grid-cols-2">
            {EXPORT_CONTENTS.map((item) => (
              <li key={item.label} className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/20 p-3">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-foreground">{item.label}</p>
                  <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">{item.detail}</p>
                </div>
              </li>
            ))}
          </ul>

          {exportError && <Alert variant="danger" onDismiss={() => setExportError('')}>{exportError}</Alert>}

          <div className="flex flex-col gap-3 rounded-xl border border-border bg-card p-3.5 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                <FileJson className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                automail-export.json
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {lastExport
                  ? `Last downloaded ${formatDateTime(lastExport.at)}${lastExport.filename ? ` · ${lastExport.filename}` : ''}`
                  : 'Signed-in account export · plain JSON, readable in any text editor'}
              </p>
            </div>
            <Button onClick={handleExport} loading={exporting} className="shrink-0">
              {!exporting && <Download className="h-4 w-4" />} Download my data
            </Button>
          </div>
          <p className="flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            OAuth refresh/access tokens, password hashes, verification tokens and raw session secrets are never included in exports. Treat the downloaded file as sensitive — it contains your email content and contacts.
          </p>
        </CardContent>
      </Card>

      {/* Retention */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Timer className="h-4 w-4 text-primary" /> What is stored &amp; what deletion removes</CardTitle>
          <CardDescription>
            AutoMail removes old content on a schedule (message bodies after 365 days, AI history after 90 days, audit logs after 365 days by default) and deletes the rest of your data when you delete your account or disconnect a mailbox.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="overflow-x-auto rounded-xl border border-border">
            <table className="w-full min-w-[640px] text-left text-xs">
              <thead className="bg-muted/40 text-[10px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">Data</th>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">Where it lives</th>
                  <th scope="col" className="px-3.5 py-2.5 font-semibold">When you delete your account</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {RETENTION_ROWS.map((row) => {
                  const Icon = row.icon;
                  return (
                    <tr key={row.data} className="bg-card align-top">
                      <td className="px-3.5 py-3">
                        <span className="flex items-start gap-2">
                          <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                          <span className="font-medium text-foreground">{row.data}</span>
                        </span>
                      </td>
                      <td className="px-3.5 py-3 text-muted-foreground">{row.store}</td>
                      <td className="px-3.5 py-3 leading-relaxed text-muted-foreground">{row.onDelete}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Disconnecting a single mailbox is separate from deleting your account: it revokes AutoMail’s Google access, wipes that account’s stored tokens and stops its sync, schedules and campaigns. You can also export before deleting.
          </p>
        </CardContent>
      </Card>

      {/* Danger zone */}
      <Card className="border-destructive/30">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-destructive"><AlertTriangle className="h-4 w-4" /> Danger zone</CardTitle>
          <CardDescription>
            Deleting your account is permanent and cannot be undone. Export your data first if you want to keep a copy.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-col gap-3 rounded-xl border border-destructive/30 bg-destructive/[0.04] p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><UserRoundX className="h-4 w-4 text-destructive" aria-hidden="true" /> Delete account and all data</p>
              <p className="mt-1 max-w-xl text-xs leading-relaxed text-muted-foreground">
                Revokes AutoMail’s access to every connected mailbox (including asking Google to revoke the grant), then permanently deletes your profile, synced mail, contacts, templates, campaigns, follow-ups, workflows, AI history and notifications. Audit logs are anonymised, not deleted.
              </p>
            </div>
            <Button
              variant="destructive"
              onClick={() => setDeleteOpen(true)}
              disabled={deleteMutation.isPending}
              className="shrink-0"
            >
              <Trash2 className="h-4 w-4" /> Delete my account…
            </Button>
          </div>
        </CardContent>
      </Card>

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={(v) => { if (!deleteMutation.isPending) setDeleteOpen(v); }}
        title="Permanently delete your account?"
        description="This immediately revokes connected mailbox access and deletes your workspace data. This action cannot be undone."
        confirmLabel={deleteMutation.isPending ? 'Deleting…' : 'Delete account forever'}
        icon={Trash2}
        destructive
        loading={deleteMutation.isPending}
        confirmDisabled={!canDelete}
        onConfirm={submitDelete}
      >
        {deleteError && <Alert variant="danger">{deleteError}</Alert>}
        {isLastAdminHint && (
          <Alert variant="warning" className="text-xs">
            You are signed in as an administrator. If you are the only active administrator, deletion will be blocked until another administrator exists.
          </Alert>
        )}
        <div className="rounded-xl border border-border bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
          <p className="font-semibold text-foreground">What will be removed</p>
          <ul className="mt-1.5 space-y-1">
            <li>• Connected mailboxes, synced emails and Gmail tokens (access revoked with Google for real accounts)</li>
            <li>• Contacts, groups, templates, campaigns, scheduled emails and follow-up sequences</li>
            <li>• Workflows, executions, AI history, agent runs and in-app notifications</li>
            <li>• Your profile and all active sessions — you will be signed out</li>
          </ul>
        </div>
        <Field label="Confirm your password" htmlFor="delete-password" required error={fieldErrors.password}>
          <Input
            id="delete-password"
            type="password"
            value={password}
            onChange={(e) => { setPassword(e.target.value); setFieldErrors((p) => ({ ...p, password: undefined })); setDeleteError(''); }}
            autoComplete="current-password"
            placeholder="Your current password"
            invalid={Boolean(fieldErrors.password)}
            disabled={deleteMutation.isPending}
          />
        </Field>
        <Field
          label="Type DELETE to confirm"
          htmlFor="delete-confirmation"
          required
          error={fieldErrors.confirmation}
          hint="All uppercase"
        >
          <Input
            id="delete-confirmation"
            value={confirmation}
            onChange={(e) => { setConfirmation(e.target.value); setFieldErrors((p) => ({ ...p, confirmation: undefined })); setDeleteError(''); }}
            autoComplete="off"
            placeholder="DELETE"
            invalid={Boolean(fieldErrors.confirmation)}
            disabled={deleteMutation.isPending}
            className={cn(confirmation === 'DELETE' && 'border-emerald-500/60 focus-visible:border-emerald-500 focus-visible:ring-emerald-500/20')}
          />
        </Field>
      </ConfirmDialog>
    </div>
  );
}
