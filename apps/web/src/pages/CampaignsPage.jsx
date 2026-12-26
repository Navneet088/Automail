import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarClock, ChevronRight, Clock, Megaphone, Plus, RefreshCw, Send, Users,
} from 'lucide-react';
import { accountsApi, campaignsApi, contactsApi, templatesApi } from '@/lib/endpoints.js';
import {
  browserTimezone, cn, formatDateTime, formatNumber, getErrorMessage,
} from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Progress } from '@/components/ui/checkbox.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonTable } from '@/components/ui/skeleton.jsx';
import { RecipientPicker } from '@/components/campaigns/RecipientPicker.jsx';

const PAGE_SIZE = 9;

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'draft', label: 'Draft' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'running', label: 'Running' },
  { value: 'paused', label: 'Paused' },
  { value: 'completed', label: 'Completed' },
  { value: 'cancelled', label: 'Cancelled' },
];

export function CampaignProgress({ campaign }) {
  const counts = campaign.statusCounts || {};
  const total = campaign.recipientCount || 0;
  const done = (counts.sent || 0) + (counts.failed || 0) + (counts.skipped || 0) + (counts.unsubscribed || 0);
  return (
    <div>
      <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
        <span>
          <span className="font-semibold text-foreground">{formatNumber(counts.sent || 0)}</span> sent
          {counts.failed > 0 && <> · <span className="font-semibold text-destructive">{formatNumber(counts.failed)}</span> failed</>}
          {counts.skipped > 0 && <> · {formatNumber(counts.skipped)} skipped</>}
          {counts.unsubscribed > 0 && <> · {formatNumber(counts.unsubscribed)} unsubscribed</>}
        </span>
        <span className="shrink-0 font-medium text-foreground">{done}/{formatNumber(total)}</span>
      </div>
      <Progress
        value={campaign.progress || 0}
        className="mt-1.5"
        indicatorClassName={cn(counts.failed > 0 && done === total ? 'bg-destructive' : campaign.status === 'completed' ? 'bg-emerald-500' : campaign.status === 'paused' ? 'bg-amber-500' : undefined)}
        label={`${campaign.name} progress`}
      />
    </div>
  );
}

function CreateCampaignDialog({ open, onOpenChange }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', description: '', templateId: '', accountId: '', sendIntervalSeconds: 5, scheduledAt: '' });
  const [groupIds, setGroupIds] = useState([]);
  const [contactIds, setContactIds] = useState([]);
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
  const groupsQuery = useQuery({
    queryKey: ['groups'],
    queryFn: async () => (await contactsApi.groups()).data.groups || [],
    enabled: open,
  });

  useEffect(() => {
    if (!open) return;
    setForm({ name: '', description: '', templateId: '', accountId: '', sendIntervalSeconds: 5, scheduledAt: '' });
    setGroupIds([]);
    setContactIds([]);
    setErrors({});
  }, [open]);

  const templates = templatesQuery.data || [];
  const connectedAccounts = (accountsQuery.data || []).filter((a) => a.status === 'connected');
  const groups = groupsQuery.data || [];

  // Preselect the first connected account once it loads.
  useEffect(() => {
    if (open && !form.accountId && connectedAccounts.length) {
      setForm((prev) => ({ ...prev, accountId: connectedAccounts[0].id }));
    }
  }, [open, connectedAccounts, form.accountId]);

  const createMutation = useMutation({
    mutationFn: (payload) => campaignsApi.create(payload),
    onSuccess: (res) => {
      const created = res.data?.campaign || res.data;
      toast.success('Campaign created');
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      onOpenChange(false);
      if (created?.id) navigate(`/campaigns/${created.id}`);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not create the campaign.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Campaign name is required.';
    if (!contactIds.length && !groupIds.length) next.recipients = 'Choose at least one group or contact.';
    if (form.scheduledAt && new Date(form.scheduledAt).getTime() <= Date.now()) next.scheduledAt = 'Pick a future date and time.';
    const interval = Number(form.sendIntervalSeconds);
    if (!Number.isFinite(interval) || interval < 3) next.interval = 'Use at least 3 seconds between batches.';
    setErrors(next);
    if (Object.keys(next).length) return;

    const payload = {
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      templateId: form.templateId || undefined,
      accountId: form.accountId || undefined,
      contactIds,
      groupIds,
      sendIntervalSeconds: interval,
    };
    if (form.scheduledAt) payload.scheduledAt = new Date(form.scheduledAt).toISOString();
    createMutation.mutate(payload);
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!createMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>New campaign</DialogTitle>
          <DialogDescription>Create a draft with a template, sender account and audience. Nothing is sent until you start the campaign — and you can review every recipient first.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Campaign name" htmlFor="camp-name" required error={errors.name} className="sm:col-span-2">
              <Input id="camp-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Spring product update" maxLength={120} invalid={Boolean(errors.name)} autoFocus />
            </Field>
            <Field label="Template" htmlFor="camp-template" hint="Can be chosen later">
              <Select id="camp-template" value={form.templateId} onChange={(e) => set('templateId', e.target.value)}>
                <option value="">No template yet</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
            <Field label="Send from" htmlFor="camp-account" hint="Connected Gmail or demo mailbox">
              <Select id="camp-account" value={form.accountId} onChange={(e) => set('accountId', e.target.value)}>
                <option value="">Choose an account…</option>
                {connectedAccounts.map((a) => <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Description" htmlFor="camp-desc" hint="Optional" className="sm:col-span-2">
              <Textarea id="camp-desc" rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="What is this campaign about?" maxLength={500} />
            </Field>
            <Field label="Send interval (seconds)" htmlFor="camp-interval" required error={errors.interval} description="Delay between delivery batches. Higher values are gentler on Gmail sending limits.">
              <Input id="camp-interval" type="number" min={3} max={3600} value={form.sendIntervalSeconds} onChange={(e) => set('sendIntervalSeconds', e.target.value)} invalid={Boolean(errors.interval)} />
            </Field>
            <Field label="Schedule start (optional)" htmlFor="camp-schedule" error={errors.scheduledAt} description="Leave empty to keep as a draft and start manually.">
              <Input id="camp-schedule" type="datetime-local" value={form.scheduledAt} onChange={(e) => set('scheduledAt', e.target.value)} invalid={Boolean(errors.scheduledAt)} />
            </Field>
          </div>

          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">Audience <span className="text-destructive">*</span></p>
            <RecipientPicker
              groups={groups}
              groupIds={groupIds}
              contactIds={contactIds}
              onChange={({ groupIds: g, contactIds: c }) => { setGroupIds(g); setContactIds(c); setErrors((p) => ({ ...p, recipients: undefined })); }}
            />
            {errors.recipients && <p className="text-xs font-medium text-destructive" role="alert">{errors.recipients}</p>}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={createMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={createMutation.isPending}>Create campaign</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function CampaignsPage() {
  usePageTitle('Campaigns');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [createOpen, setCreateOpen] = useState(false);

  const listQuery = useQuery({
    queryKey: ['campaigns', { status, page }],
    queryFn: async () => {
      const res = await campaignsApi.list({ status: status || undefined, page, limit: PAGE_SIZE });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 15_000,
  });

  const items = listQuery.data?.items || [];
  const pagination = listQuery.data?.pagination || null;

  const totals = useMemo(() => {
    const sum = { sent: 0, failed: 0, pending: 0 };
    for (const c of items) {
      sum.sent += c.statusCounts?.sent || 0;
      sum.failed += c.statusCounts?.failed || 0;
      sum.pending += (c.statusCounts?.pending || 0) + (c.statusCounts?.queued || 0);
    }
    return sum;
  }, [items]);

  function changeStatus(next) {
    setStatus(next);
    setPage(1);
  }

  return (
    <div>
      <PageHeader
        title="Campaigns"
        description="Send a template to a group or hand-picked contacts with paced delivery, automatic unsubscribe links and full suppression checks. Campaigns process in background batches and can be paused, cancelled or retried."
        icon={Megaphone}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => listQuery.refetch()} aria-label="Refresh campaigns">
              <RefreshCw className={cn('h-4 w-4', listQuery.isFetching && 'animate-spin')} /> Refresh
            </Button>
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="h-4 w-4" /> New campaign
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter campaigns by status">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value || 'all'}
            type="button"
            role="tab"
            aria-selected={status === tab.value}
            onClick={() => changeStatus(tab.value)}
            className={cn(
              'rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              status === tab.value ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {listQuery.isLoading ? (
        <div className="card-surface overflow-hidden"><SkeletonTable rows={5} cols={4} /></div>
      ) : listQuery.isError ? (
        <ErrorState title="Could not load campaigns" error={listQuery.error} onRetry={() => listQuery.refetch()} />
      ) : items.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={Megaphone}
            title={status ? `No ${status} campaigns` : 'No campaigns yet'}
            description={status ? 'Try a different status filter.' : 'Create a campaign to send a template to a group of contacts. You review the audience and content before anything goes out.'}
            action={status ? <Button variant="outline" size="sm" onClick={() => changeStatus('')}>Show all campaigns</Button> : <Button size="sm" onClick={() => setCreateOpen(true)}><Plus className="h-4 w-4" /> Create your first campaign</Button>}
          />
        </div>
      ) : (
        <>
          <div className="mb-4 grid grid-cols-3 gap-3">
            {[
              { label: 'Sent on this page', value: totals.sent, tone: 'text-emerald-600 dark:text-emerald-400' },
              { label: 'Pending delivery', value: totals.pending, tone: 'text-sky-600 dark:text-sky-400' },
              { label: 'Failed', value: totals.failed, tone: totals.failed ? 'text-destructive' : 'text-foreground' },
            ].map((s) => (
              <div key={s.label} className="card-surface px-4 py-3">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{s.label}</p>
                <p className={cn('mt-0.5 font-display text-xl font-bold', s.tone)}>{formatNumber(s.value)}</p>
              </div>
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {items.map((c) => (
              <Link
                key={c.id}
                to={`/campaigns/${c.id}`}
                className="card-surface group flex flex-col p-5 transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h3 className="truncate font-display text-base font-bold tracking-tight text-foreground group-hover:text-primary">{c.name}</h3>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">
                      {c.template?.name ? `Template: ${c.template.name}` : 'No template selected'} · {c.account?.email || 'No sender'}
                    </p>
                  </div>
                  <StatusBadge status={c.status} />
                </div>

                {c.description && <p className="mt-2 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{c.description}</p>}

                <div className="mt-3.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1"><Users className="h-3 w-3" /> {formatNumber(c.recipientCount)} recipient{c.recipientCount === 1 ? '' : 's'}</span>
                  <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {c.sendIntervalSeconds}s pacing</span>
                  {c.scheduledAt && (
                    <span className="inline-flex items-center gap-1"><CalendarClock className="h-3 w-3" /> {formatDateTime(c.scheduledAt, 'MMM d, h:mm a')}</span>
                  )}
                </div>

                <div className="mt-auto pt-4">
                  <CampaignProgress campaign={c} />
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-border pt-3 text-xs">
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    {c.status === 'draft' && 'Ready to review & start'}
                    {c.status === 'scheduled' && `Starts ${formatDateTime(c.scheduledAt)}`}
                    {c.status === 'running' && 'Delivering in background batches…'}
                    {c.status === 'paused' && 'Paused — resume any time'}
                    {c.status === 'completed' && (c.completedAt ? `Completed ${formatDateTime(c.completedAt, 'MMM d, h:mm a')}` : 'Completed')}
                    {c.status === 'cancelled' && 'Cancelled — remaining recipients skipped'}
                  </span>
                  <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-primary">
                    Open <ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" />
                  </span>
                </div>
              </Link>
            ))}
          </div>

          {pagination && <div className="card-surface mt-4 overflow-hidden"><Pagination pagination={pagination} itemLabel="campaigns" onPageChange={setPage} className="border-t-0" /></div>}
          <p className="mt-3 text-[11px] text-muted-foreground">
            {status === 'running' ? 'This list refreshes automatically every 15 seconds while campaigns are running. ' : ''}
            Every campaign email includes an unsubscribe link that immediately marks the contact unsubscribed.
          </p>
        </>
      )}

      <CreateCampaignDialog open={createOpen} onOpenChange={setCreateOpen} />
    </div>
  );
}
