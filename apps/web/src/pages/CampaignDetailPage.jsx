import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft, CalendarClock, CheckCircle2, Clock, Download, FileText, MailCheck, Megaphone, Pause, Pencil, Play,
  Plus, RefreshCw, RotateCcw, Send, Settings2, Trash2, UserPlus, Users, XCircle, AlertTriangle,
} from 'lucide-react';
import { accountsApi, campaignsApi, contactsApi, templatesApi } from '@/lib/endpoints.js';
import {
  cn, formatDateTime, formatNumber, getErrorMessage, relativeFromNow, toDateTimeLocal,
} from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonTable } from '@/components/ui/skeleton.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { StatCard } from '@/components/common/StatCard.jsx';
import { CampaignProgress } from './CampaignsPage.jsx';
import { RecipientPicker } from '@/components/campaigns/RecipientPicker.jsx';

const RECIPIENT_PAGE_SIZE = 20;

function EditCampaignDialog({ campaign, open, onOpenChange }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', description: '', templateId: '', accountId: '', sendIntervalSeconds: 5, scheduledAt: '' });
  const [errors, setErrors] = useState({});

  const templatesQuery = useQuery({
    queryKey: ['templates', 'campaign-picker'],
    queryFn: async () => (await templatesApi.list({})).data.templates || [],
    enabled: open,
  });
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    enabled: open,
  });

  useEffect(() => {
    if (!open || !campaign) return;
    setForm({
      name: campaign.name || '',
      description: campaign.description || '',
      templateId: campaign.templateId || '',
      accountId: campaign.accountId || '',
      sendIntervalSeconds: campaign.sendIntervalSeconds || 5,
      scheduledAt: campaign.scheduledAt ? toDateTimeLocal(campaign.scheduledAt) : '',
    });
    setErrors({});
  }, [open, campaign]);

  const templates = templatesQuery.data || [];
  const accounts = (accountsQuery.data || []).filter((a) => a.status === 'connected');
  // Keep the currently linked template selectable even if it was archived.
  const templateOptions = useMemo(() => {
    const list = [...templates];
    if (campaign?.templateId && campaign?.template && !list.some((t) => t.id === campaign.templateId)) {
      list.unshift({ id: campaign.templateId, name: `${campaign.template.name} (archived)` });
    }
    return list;
  }, [templates, campaign]);

  const saveMutation = useMutation({
    mutationFn: (payload) => campaignsApi.update(campaign.id, payload),
    onSuccess: () => {
      toast.success('Campaign updated');
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not update the campaign.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Campaign name is required.';
    const interval = Number(form.sendIntervalSeconds);
    if (!Number.isFinite(interval) || interval < 3 || interval > 3600) next.interval = 'Use a value between 3 and 3600 seconds.';
    if (form.scheduledAt && new Date(form.scheduledAt).getTime() <= Date.now()) next.scheduledAt = 'Pick a future date and time, or clear the field.';
    setErrors(next);
    if (Object.keys(next).length) return;
    saveMutation.mutate({
      name: form.name.trim(),
      description: form.description.trim() || null,
      templateId: form.templateId || null,
      accountId: form.accountId || null,
      sendIntervalSeconds: interval,
      scheduledAt: form.scheduledAt ? new Date(form.scheduledAt).toISOString() : null,
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Campaign settings</DialogTitle>
          <DialogDescription>Change the template, sender account, pacing or scheduled start. The audience is managed separately from the recipients tab.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-3.5" noValidate>
          <Field label="Campaign name" htmlFor="edit-camp-name" required error={errors.name}>
            <Input id="edit-camp-name" value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={120} invalid={Boolean(errors.name)} />
          </Field>
          <Field label="Description" htmlFor="edit-camp-desc">
            <Textarea id="edit-camp-desc" rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={500} />
          </Field>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Template" htmlFor="edit-camp-template">
              <Select id="edit-camp-template" value={form.templateId} onChange={(e) => set('templateId', e.target.value)}>
                <option value="">No template</option>
                {templateOptions.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Send from" htmlFor="edit-camp-account">
              <Select id="edit-camp-account" value={form.accountId} onChange={(e) => set('accountId', e.target.value)}>
                <option value="">Choose an account…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Send interval (seconds)" htmlFor="edit-camp-interval" required error={errors.interval}>
              <Input id="edit-camp-interval" type="number" min={3} max={3600} value={form.sendIntervalSeconds} onChange={(e) => set('sendIntervalSeconds', e.target.value)} invalid={Boolean(errors.interval)} />
            </Field>
            <Field label="Schedule start" htmlFor="edit-camp-schedule" error={errors.scheduledAt} description="Clear to start manually only.">
              <Input id="edit-camp-schedule" type="datetime-local" value={form.scheduledAt} onChange={(e) => set('scheduledAt', e.target.value)} invalid={Boolean(errors.scheduledAt)} />
            </Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>Save changes</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AddRecipientsDialog({ campaign, open, onOpenChange }) {
  const queryClient = useQueryClient();
  const [groupIds, setGroupIds] = useState([]);
  const [contactIds, setContactIds] = useState([]);
  const groupsQuery = useQuery({
    queryKey: ['groups'],
    queryFn: async () => (await contactsApi.groups()).data.groups || [],
    enabled: open,
  });

  useEffect(() => {
    if (!open) return;
    setGroupIds([]);
    setContactIds([]);
  }, [open]);

  const addMutation = useMutation({
    mutationFn: () => campaignsApi.addRecipients(campaign.id, { groupIds, contactIds }),
    onSuccess: (res) => {
      const d = res.data || {};
      toast.success(`Added ${d.added ?? 0} recipient${(d.added ?? 0) === 1 ? '' : 's'}`, {
        description: d.duplicatesIgnored ? `${d.duplicatesIgnored} already in the campaign or ineligible were skipped.` : undefined,
      });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not add recipients.')),
  });

  return (
    <Dialog open={open} onOpenChange={(v) => (!addMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Add recipients</DialogTitle>
          <DialogDescription>New recipients are added as pending. Contacts already in the campaign, unsubscribed, suppressed, bounced or archived are skipped automatically.</DialogDescription>
        </DialogHeader>
        <RecipientPicker
          groups={groupsQuery.data || []}
          groupIds={groupIds}
          contactIds={contactIds}
          onChange={({ groupIds: g, contactIds: c }) => { setGroupIds(g); setContactIds(c); }}
        />
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={addMutation.isPending}>Cancel</Button>
          <Button onClick={() => addMutation.mutate()} loading={addMutation.isPending} disabled={!groupIds.length && !contactIds.length}>
            <UserPlus className="h-4 w-4" /> Add recipients
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const RECIPIENT_STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'unsubscribed', label: 'Unsubscribed' },
];

export default function CampaignDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [editOpen, setEditOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [confirm, setConfirm] = useState(null); // 'start' | 'pause' | 'cancel' | 'retry' | 'delete' | { removeRecipient }
  const [statusFilter, setStatusFilter] = useState('');
  const [recipientPage, setRecipientPage] = useState(1);

  const campaignQuery = useQuery({
    queryKey: ['campaigns', 'detail', id],
    queryFn: async () => (await campaignsApi.get(id)).data.campaign,
    enabled: Boolean(id),
  });
  const campaign = campaignQuery.data;
  usePageTitle(campaign?.name || 'Campaign');

  const isActive = ['running', 'scheduled'].includes(campaign?.status);
  useEffect(() => {
    if (!isActive) return undefined;
    const timer = setInterval(() => {
      queryClient.invalidateQueries({ queryKey: ['campaigns', 'detail', id] });
    }, 4000);
    return () => clearInterval(timer);
  }, [isActive, id, queryClient]);

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['campaigns'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const actionMutation = useMutation({
    mutationFn: async (kind) => {
      if (kind === 'start') return campaignsApi.start(id);
      if (kind === 'pause') return campaignsApi.pause(id);
      if (kind === 'cancel') return campaignsApi.cancel(id);
      if (kind === 'retry') return campaignsApi.retryFailed(id);
      if (kind === 'delete') return campaignsApi.remove(id);
      throw new Error('Unknown action');
    },
    onSuccess: (res, kind) => {
      const messages = {
        start: campaign?.status === 'paused' ? 'Campaign resumed' : res?.data?.campaign?.status === 'scheduled' || res?.data?.status === 'scheduled' ? 'Campaign scheduled' : 'Campaign started',
        pause: 'Campaign paused',
        cancel: 'Campaign cancelled',
        retry: 'Failed recipients requeued — the campaign is running again',
        delete: 'Campaign deleted',
      };
      toast.success(messages[kind] || 'Done');
      setConfirm(null);
      invalidate();
      if (kind === 'delete') navigate('/campaigns');
    },
    onError: (err) => toast.error(getErrorMessage(err, 'The action could not be completed.')),
  });

  const removeRecipientMutation = useMutation({
    mutationFn: (recipientId) => campaignsApi.removeRecipient(id, recipientId),
    onSuccess: () => {
      toast.success('Recipient removed');
      setConfirm(null);
      queryClient.invalidateQueries({ queryKey: ['campaigns', 'detail', id] });
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not remove this recipient.'));
      setConfirm(null);
    },
  });

  async function handleExport() {
    try {
      await campaignsApi.reportCsv(id);
      toast.success('Campaign report downloaded');
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not download the report.'));
    }
  }

  useEffect(() => {
    setRecipientPage(1);
  }, [statusFilter]);

  const recipients = campaign?.recipients || [];
  const filteredRecipients = useMemo(
    () => (statusFilter ? recipients.filter((r) => r.status === statusFilter) : recipients),
    [recipients, statusFilter],
  );
  const pagedRecipients = filteredRecipients.slice((recipientPage - 1) * RECIPIENT_PAGE_SIZE, recipientPage * RECIPIENT_PAGE_SIZE);
  const recipientPagination = {
    page: recipientPage,
    limit: RECIPIENT_PAGE_SIZE,
    total: filteredRecipients.length,
    totalPages: Math.max(1, Math.ceil(filteredRecipients.length / RECIPIENT_PAGE_SIZE)),
    hasPrevious: recipientPage > 1,
    hasNext: recipientPage * RECIPIENT_PAGE_SIZE < filteredRecipients.length,
  };

  if (campaignQuery.isLoading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-6 w-32" />
        <div className="card-surface space-y-3 p-6">
          <Skeleton className="h-8 w-72" />
          <Skeleton className="h-4 w-96" />
          <Skeleton className="h-2 w-full" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-28 w-full rounded-2xl" />)}
        </div>
      </div>
    );
  }

  if (campaignQuery.isError) {
    return (
      <div>
        <Link to="/campaigns" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to campaigns
        </Link>
        <ErrorState title="This campaign could not be loaded" error={campaignQuery.error} onRetry={() => campaignQuery.refetch()} />
      </div>
    );
  }

  if (!campaign) return null;

  const counts = campaign.statusCounts || {};
  const editable = !['running', 'completed', 'cancelled'].includes(campaign.status);
  const canAddRecipients = !['running', 'completed', 'cancelled'].includes(campaign.status);
  const canStart = ['draft', 'scheduled', 'paused'].includes(campaign.status);
  const pendingTotal = (counts.pending || 0) + (counts.queued || 0);
  const scheduledInFuture = campaign.scheduledAt && new Date(campaign.scheduledAt).getTime() > Date.now();
  const missingSetup = !campaign.templateId || !campaign.accountId || campaign.recipientCount === 0;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to="/campaigns" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to campaigns
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={handleExport}>
            <Download className="h-4 w-4" /> Export report
          </Button>
          {editable && (
            <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>
              <Settings2 className="h-4 w-4" /> Settings
            </Button>
          )}
          {canStart && (
            <Button size="sm" onClick={() => setConfirm('start')}>
              {campaign.status === 'paused' ? <Play className="h-4 w-4" /> : <Send className="h-4 w-4" />}
              {campaign.status === 'paused' ? 'Resume campaign' : scheduledInFuture ? 'Confirm schedule' : 'Start campaign'}
            </Button>
          )}
          {['running', 'scheduled'].includes(campaign.status) && (
            <Button variant="outline" size="sm" onClick={() => setConfirm('pause')}>
              <Pause className="h-4 w-4" /> Pause
            </Button>
          )}
          {['running', 'paused', 'scheduled', 'draft'].includes(campaign.status) && (
            <Button variant="outline" size="sm" className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirm('cancel')}>
              <XCircle className="h-4 w-4" /> Cancel campaign
            </Button>
          )}
          {!['running', 'cancelled'].includes(campaign.status) && (
            <IconButton label="Delete campaign" size="icon-sm" variant="outline" className="hover:border-destructive/40 hover:text-destructive" onClick={() => setConfirm('delete')}>
              <Trash2 className="h-4 w-4" />
            </IconButton>
          )}
        </div>
      </div>

      {/* Hero */}
      <div className="card-surface mb-5 p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Megaphone className="h-5 w-5" aria-hidden="true" />
              </span>
              <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">{campaign.name}</h1>
              <StatusBadge status={campaign.status} />
            </div>
            {campaign.description && <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{campaign.description}</p>}
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><FileText className="h-3.5 w-3.5" /> {campaign.template?.name || 'No template selected'}</span>
              <span className="inline-flex items-center gap-1.5"><Send className="h-3.5 w-3.5" /> {campaign.account?.email || 'No sender account'}{campaign.account?.isDemo ? ' (demo)' : ''}</span>
              <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> {campaign.sendIntervalSeconds}s between batches</span>
              {campaign.scheduledAt && (
                <span className="inline-flex items-center gap-1.5"><CalendarClock className="h-3.5 w-3.5" /> Scheduled for {formatDateTime(campaign.scheduledAt)}{campaign.status === 'scheduled' ? ` (${relativeFromNow(campaign.scheduledAt)})` : ''}</span>
              )}
            </div>
          </div>
          <div className="w-full shrink-0 lg:w-80">
            <CampaignProgress campaign={campaign} />
            <p className="mt-2 text-[11px] text-muted-foreground">
              {campaign.status === 'running' && 'This page refreshes automatically while delivery is in progress.'}
              {campaign.status === 'scheduled' && `Delivery begins ${relativeFromNow(campaign.scheduledAt)}. Pause or cancel before then if plans change.`}
              {campaign.status === 'draft' && (missingSetup ? 'Complete the setup: choose a template, sender account and at least one eligible recipient.' : 'Ready to start. You will be asked to confirm before sending begins.')}
              {campaign.status === 'paused' && 'No further emails are being sent. Resume to continue with the remaining pending recipients.'}
              {campaign.status === 'completed' && `Completed ${campaign.completedAt ? formatDateTime(campaign.completedAt) : ''}.`}
              {campaign.status === 'cancelled' && 'This campaign was cancelled. Remaining recipients were not emailed.'}
            </p>
          </div>
        </div>
      </div>

      {missingSetup && editable && (
        <Alert variant="warning" className="mb-5" title="Finish setting up this campaign">
          {!campaign.templateId && 'Choose a template in campaign settings. '}
          {!campaign.accountId && 'Choose a connected sender account. '}
          {campaign.recipientCount === 0 && 'Add at least one eligible recipient. '}
        </Alert>
      )}

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard label="Recipients" value={formatNumber(campaign.recipientCount)} hint={`${formatNumber(pendingTotal)} waiting to send`} icon={Users} tone="primary" />
        <StatCard label="Sent" value={formatNumber(counts.sent || 0)} hint={campaign.recipientCount ? `${Math.round(((counts.sent || 0) / campaign.recipientCount) * 100)}% of audience` : 'No recipients yet'} icon={MailCheck} tone="success" />
        <StatCard label="Failed" value={formatNumber(counts.failed || 0)} hint={(counts.failed || 0) > 0 ? 'Retry available when paused or completed' : 'No delivery failures'} icon={AlertTriangle} tone={(counts.failed || 0) > 0 ? 'danger' : 'info'} />
        <StatCard label="Skipped / unsubscribed" value={formatNumber((counts.skipped || 0) + (counts.unsubscribed || 0))} hint="Suppressed, bounced or unsubscribed contacts" icon={CheckCircle2} tone="purple" />
      </div>

      {(counts.failed || 0) > 0 && ['paused', 'draft', 'scheduled'].includes(campaign.status) && (
        <div className="mt-4 flex flex-col gap-3 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-foreground">
            <span className="font-semibold">{formatNumber(counts.failed)} recipient{(counts.failed || 0) === 1 ? '' : 's'} failed</span> during the last run. You can reset them to pending and start the campaign again.
          </p>
          <Button size="sm" variant="outline" onClick={() => setConfirm('retry')}>
            <RotateCcw className="h-3.5 w-3.5" /> Retry failed &amp; resume
          </Button>
        </div>
      )}

      {/* Recipients */}
      <Card className="mt-6">
        <CardHeader className="flex-col items-start gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2">
              <Users className="h-4 w-4 text-primary" aria-hidden="true" /> Recipients
            </CardTitle>
            <CardDescription>Resolved audience with per-recipient delivery status. Consent is checked again at send time.</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => campaignQuery.refetch()} aria-label="Refresh recipients">
              <RefreshCw className={cn('h-3.5 w-3.5', campaignQuery.isFetching && 'animate-spin')} /> Refresh
            </Button>
            {canAddRecipients && (
              <Button size="sm" onClick={() => setAddOpen(true)}>
                <Plus className="h-3.5 w-3.5" /> Add recipients
              </Button>
            )}
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0 pt-0">
          <div className="flex flex-wrap gap-1.5 border-b border-border px-5 pb-3" role="tablist" aria-label="Filter recipients by status">
            {RECIPIENT_STATUS_TABS.map((tab) => {
              const count = tab.value ? (counts[tab.value] ?? 0) : campaign.recipientCount;
              const active = statusFilter === tab.value;
              return (
                <button
                  key={tab.value || 'all'}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(tab.value)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  {tab.label} <span className={cn('ml-0.5 tabular-nums', active ? 'opacity-80' : 'opacity-70')}>{formatNumber(count)}</span>
                </button>
              );
            })}
          </div>

          {recipients.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No recipients yet"
              description="Add groups or individual contacts to this campaign. Unsubscribed, suppressed and archived contacts are filtered out automatically."
              action={canAddRecipients ? <Button size="sm" onClick={() => setAddOpen(true)}><Plus className="h-4 w-4" /> Add recipients</Button> : null}
            />
          ) : filteredRecipients.length === 0 ? (
            <EmptyState compact icon={Users} title={`No ${statusFilter} recipients`} description="Choose another status filter to see more recipients." action={<Button variant="outline" size="sm" onClick={() => setStatusFilter('')}>Show all</Button>} />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <th className="px-5 py-2.5">Contact</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Processed</th>
                      <th className="px-4 py-2.5">Details</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {pagedRecipients.map((r) => (
                      <tr key={r.id} className="align-top transition hover:bg-muted/25">
                        <td className="px-5 py-3">
                          <div className="flex items-center gap-2.5">
                            <Avatar name={r.contact?.name} email={r.contact?.email} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate text-sm font-medium text-foreground">{r.contact?.name || '(no name)'}</p>
                              <p className="truncate text-xs text-muted-foreground">{r.contact?.email}{r.contact?.company ? ` · ${r.contact.company}` : ''}</p>
                            </div>
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <StatusBadge status={r.status} />
                          {r.contact?.consentStatus && r.contact.consentStatus !== 'subscribed' && r.status !== 'sent' && (
                            <p className="mt-1 text-[10px] text-muted-foreground">consent: {r.contact.consentStatus}</p>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                          {r.sentAt ? <>Sent {formatDateTime(r.sentAt, 'MMM d · h:mm a')}</> : r.processedAt ? formatDateTime(r.processedAt, 'MMM d · h:mm a') : '—'}
                        </td>
                        <td className="max-w-[280px] px-4 py-3 text-xs">
                          {r.error ? (
                            <span className="flex items-start gap-1 text-destructive"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> <span className="break-words">{r.error}</span></span>
                          ) : r.status === 'skipped' ? (
                            <span className="text-muted-foreground">Skipped — unsubscribed, suppressed or bounced</span>
                          ) : r.status === 'unsubscribed' ? (
                            <span className="text-muted-foreground">Unsubscribed before delivery</span>
                          ) : r.status === 'sent' ? (
                            <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400"><CheckCircle2 className="h-3 w-3" /> Delivered</span>
                          ) : (
                            <span className="text-muted-foreground">Waiting in queue</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {r.status !== 'sent' && campaign.status !== 'running' && ['draft', 'paused', 'scheduled', 'cancelled'].includes(campaign.status) && (
                            <IconButton label={`Remove ${r.contact?.email || 'recipient'}`} size="icon-sm" className="hover:text-destructive" onClick={() => setConfirm({ removeRecipient: r })}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </IconButton>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {filteredRecipients.length > RECIPIENT_PAGE_SIZE && (
                <Pagination pagination={recipientPagination} itemLabel="recipients" onPageChange={setRecipientPage} />
              )}
            </>
          )}
        </CardContent>
      </Card>

      {campaign.template && (
        <Card className="mt-5">
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <div>
              <CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-primary" /> Template used</CardTitle>
              <CardDescription>{campaign.template.name} — merge fields are personalised for every recipient and an unsubscribe link is appended automatically.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/templates">Manage templates</Link>
            </Button>
          </CardHeader>
        </Card>
      )}

      {editOpen && <EditCampaignDialog campaign={campaign} open={editOpen} onOpenChange={setEditOpen} />}
      {addOpen && <AddRecipientsDialog campaign={campaign} open={addOpen} onOpenChange={setAddOpen} />}

      {/* Action confirmations */}
      <ConfirmDialog
        open={confirm === 'start'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={campaign.status === 'paused' ? 'Resume this campaign?' : scheduledInFuture ? 'Confirm scheduled campaign?' : 'Start sending this campaign?'}
        description={
          scheduledInFuture
            ? `The campaign will be scheduled to begin at ${formatDateTime(campaign.scheduledAt)}. ${formatNumber(pendingTotal)} recipient${pendingTotal === 1 ? '' : 's'} will receive “${campaign.template?.name || 'your template'}” from ${campaign.account?.email || 'the selected account'}, paced ${campaign.sendIntervalSeconds}s apart. Each email includes an unsubscribe link, and suppressed contacts are skipped.`
            : `“${campaign.template?.name || 'The template'}” will be sent from ${campaign.account?.email || 'the selected account'} to ${formatNumber(pendingTotal)} pending recipient${pendingTotal === 1 ? '' : 's'}, paced ${campaign.sendIntervalSeconds}s apart. Each email includes an unsubscribe link; unsubscribed, suppressed or bounced contacts are skipped. This cannot be undone once emails are delivered — you can pause or cancel at any time.`
        }
        confirmLabel={scheduledInFuture ? 'Confirm schedule' : campaign.status === 'paused' ? 'Resume sending' : 'Start campaign'}
        icon={Send}
        loading={actionMutation.isPending}
        onConfirm={() => actionMutation.mutate('start')}
      />
      <ConfirmDialog
        open={confirm === 'pause'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Pause this campaign?"
        description="No further emails will be sent until you resume. Emails already handed to the worker may still finish delivering."
        confirmLabel="Pause campaign"
        icon={Pause}
        loading={actionMutation.isPending}
        onConfirm={() => actionMutation.mutate('pause')}
      />
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Cancel this campaign?"
        description={`Remaining pending recipients${pendingTotal ? ` (${formatNumber(pendingTotal)})` : ''} will not be emailed and the campaign can no longer be restarted. Already-sent emails cannot be recalled.`}
        confirmLabel="Cancel campaign"
        cancelLabel="Keep campaign"
        destructive
        icon={XCircle}
        loading={actionMutation.isPending}
        onConfirm={() => actionMutation.mutate('cancel')}
      />
      <ConfirmDialog
        open={confirm === 'retry'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Retry failed recipients?"
        description={`${formatNumber(counts.failed || 0)} failed recipient${(counts.failed || 0) === 1 ? '' : 's'} will be reset to pending and the campaign will start again, sending to everyone still pending.`}
        confirmLabel="Retry & resume"
        icon={RotateCcw}
        loading={actionMutation.isPending}
        onConfirm={() => actionMutation.mutate('retry')}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Delete this campaign?"
        description={`“${campaign.name}” and its recipient list and report will be permanently removed. Sent emails are not deleted from your mailbox.`}
        confirmLabel="Delete campaign"
        destructive
        icon={Trash2}
        loading={actionMutation.isPending}
        onConfirm={() => actionMutation.mutate('delete')}
      />
      <ConfirmDialog
        open={Boolean(confirm?.removeRecipient)}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Remove recipient from campaign?"
        description={confirm?.removeRecipient ? `${confirm.removeRecipient.contact?.name || confirm.removeRecipient.contact?.email} will not receive this campaign. The contact is not deleted.` : ''}
        confirmLabel="Remove recipient"
        destructive
        icon={Trash2}
        loading={removeRecipientMutation.isPending}
        onConfirm={() => confirm?.removeRecipient && removeRecipientMutation.mutate(confirm.removeRecipient.id)}
      />
    </div>
  );
}
