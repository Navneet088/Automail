import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, Bell, Bot, CheckCircle2, Clock, Copy, GitBranch, Layers, Pause, Play, Plus, RefreshCw,
  Search, ShieldCheck, SlidersHorizontal, Trash2, Workflow, Zap, XCircle, AlertTriangle,
} from 'lucide-react';
import { WORKFLOW_ACTIONS, WORKFLOW_TRIGGERS } from '@automail/shared';
import { automationsApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, formatNumber, getErrorMessage, relativeFromNow, titleCase } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';

const TRIGGER_LABEL = Object.fromEntries(WORKFLOW_TRIGGERS.map((t) => [t.value, t.label]));
const ACTION_LABEL = Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.value, a.label]));
const ACTION_ICON = {
  apply_label: Layers,
  create_draft: Bot,
  generate_summary: Zap,
  create_reminder: Clock,
  notify_user: Bell,
  send_approved_message: ShieldCheck,
};

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'draft', label: 'Draft' },
  { value: 'paused', label: 'Paused' },
];

function ruleSummary(rule) {
  const field = String(rule.field || 'subject').replaceAll('_', ' ');
  if (rule.operator === 'exists' || rule.operator === 'not_exists') return `${field} ${rule.operator.replaceAll('_', ' ')}`;
  return `${field} ${rule.operator.replaceAll('_', ' ')} “${String(rule.value ?? '').slice(0, 40)}”`;
}

export default function WorkflowsPage() {
  usePageTitle('Workflow Builder');
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [statusTab, setStatusTab] = useState('');
  const [search, setSearch] = useState('');
  const [confirm, setConfirm] = useState(null); // { kind: 'activate'|'pause'|'delete', workflow }
  const [busyId, setBusyId] = useState(null);

  const workflowsQuery = useQuery({
    queryKey: ['automations', 'list'],
    queryFn: async () => (await automationsApi.list()).data.workflows || [],
  });

  const workflows = workflowsQuery.data || [];
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return workflows.filter((w) => {
      if (statusTab && w.status !== statusTab) return false;
      if (!q) return true;
      return `${w.name} ${w.description || ''} ${TRIGGER_LABEL[w.definition?.trigger?.type] || ''}`.toLowerCase().includes(q);
    });
  }, [workflows, statusTab, search]);

  const totals = useMemo(() => {
    const t = { total: workflows.length, active: 0, draft: 0, paused: 0, success: 0, failed: 0 };
    for (const w of workflows) {
      if (w.status in t) t[w.status] += 1;
      t.success += w.stats?.success || 0;
      t.failed += w.stats?.failed || 0;
    }
    return t;
  }, [workflows]);

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['automations'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const activateMutation = useMutation({
    mutationFn: (id) => automationsApi.activate(id),
    onSuccess: () => {
      toast.success('Workflow activated — it will run automatically when its trigger matches');
      setConfirm(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not activate the workflow.'));
      setConfirm(null);
    },
  });

  const pauseMutation = useMutation({
    mutationFn: (id) => automationsApi.pause(id),
    onSuccess: () => {
      toast.success('Workflow paused');
      setConfirm(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not pause the workflow.'));
      setConfirm(null);
    },
  });

  const duplicateMutation = useMutation({
    mutationFn: (id) => automationsApi.duplicate(id),
    onMutate: (id) => setBusyId(id),
    onSuccess: (res) => {
      const created = res.data?.workflow;
      toast.success('Workflow duplicated as a draft');
      invalidate();
      if (created?.id) navigate(`/workflows/${created.id}`);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not duplicate the workflow.')),
    onSettled: () => setBusyId(null),
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => automationsApi.remove(id),
    onSuccess: () => {
      toast.success('Workflow deleted');
      setConfirm(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not delete the workflow.'));
      setConfirm(null);
    },
  });

  const pending = confirm?.kind === 'activate' ? activateMutation.isPending : confirm?.kind === 'pause' ? pauseMutation.isPending : deleteMutation.isPending;

  return (
    <div>
      <PageHeader
        title="Workflow Builder"
        description="Build visual automations that react to new mail, schedules or contacts. Conditions decide whether a run proceeds; actions can label messages, draft replies with AI, summarise, create reminders or notify you. Nothing is ever sent without an explicit pre-approved draft."
        icon={Workflow}
        actions={
          <>
            <IconButton label="Refresh workflows" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => workflowsQuery.refetch()}>
              <RefreshCw className={cn('h-4 w-4', workflowsQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button size="sm" onClick={() => navigate('/workflows/new')}>
              <Plus className="h-4 w-4" /> New workflow
            </Button>
          </>
        }
      />

      {/* Summary tiles */}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: 'Workflows', value: totals.total, tone: 'text-foreground' },
          { label: 'Active', value: totals.active, tone: 'text-emerald-600 dark:text-emerald-400' },
          { label: 'Drafts', value: totals.draft, tone: 'text-foreground' },
          { label: 'Runs (7d)', value: totals.success, tone: 'text-sky-600 dark:text-sky-400', icon: CheckCircle2 },
          { label: 'Failures (7d)', value: totals.failed, tone: totals.failed ? 'text-destructive' : 'text-foreground', icon: AlertTriangle },
        ].map((s) => (
          <div key={s.label} className="card-surface px-3.5 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{s.label}</p>
            <p className={cn('mt-0.5 font-display text-xl font-bold', s.tone)}>{formatNumber(s.value)}</p>
          </div>
        ))}
      </div>

      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter workflows by status">
          {STATUS_TABS.map((tab) => (
            <button
              key={tab.value || 'all'}
              type="button"
              role="tab"
              aria-selected={statusTab === tab.value}
              onClick={() => setStatusTab(tab.value)}
              className={cn(
                'rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                statusTab === tab.value ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
              )}
            >
              {tab.label}
              <span className="ml-1 opacity-70">
                {tab.value === '' ? workflows.length : workflows.filter((w) => w.status === tab.value).length}
              </span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search workflows…" className="pl-9" aria-label="Search workflows" />
        </div>
      </div>

      {workflowsQuery.isLoading ? (
        <div className="grid gap-4 lg:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="card-surface space-y-3 p-5">
              <div className="flex items-center justify-between"><Skeleton className="h-6 w-48" /><Skeleton className="h-5 w-16 rounded-full" /></div>
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-8 w-40" />
            </div>
          ))}
        </div>
      ) : workflowsQuery.isError ? (
        <ErrorState title="Could not load workflows" error={workflowsQuery.error} onRetry={() => workflowsQuery.refetch()} />
      ) : workflows.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={Workflow}
            title="No workflows yet"
            description="Create your first automation with the visual builder: pick a trigger, add optional conditions, then chain actions such as labelling mail, drafting an AI reply or sending yourself a reminder."
            action={<Button size="sm" onClick={() => navigate('/workflows/new')}><Plus className="h-4 w-4" /> Build your first workflow</Button>}
          />
        </div>
      ) : filtered.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={Search}
            title="No workflows match"
            description="Try a different status filter or clear the search."
            action={<Button variant="outline" size="sm" onClick={() => { setStatusTab(''); setSearch(''); }}>Clear filters</Button>}
          />
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {filtered.map((w) => {
            const d = w.definition || {};
            const trigger = d.trigger || { type: 'manual_run', config: {} };
            const rules = d.conditions?.rules || [];
            const actions = d.actions || [];
            const stats = w.stats || { success: 0, failed: 0, skipped: 0, running: 0 };
            return (
              <article key={w.id} className="card-surface flex flex-col p-5 transition hover:border-primary/25">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/workflows/${w.id}`} className="truncate font-display text-lg font-bold tracking-tight text-foreground hover:text-primary">
                        {w.name}
                      </Link>
                      <StatusBadge status={w.status} />
                      <Badge variant="outline">v{w.version}</Badge>
                    </div>
                    {w.description && <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{w.description}</p>}
                  </div>
                  <span className={cn(
                    'flex h-9 w-9 shrink-0 items-center justify-center rounded-xl',
                    w.status === 'active' ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' : w.status === 'paused' ? 'bg-amber-500/10 text-amber-600 dark:text-amber-300' : 'bg-primary/10 text-primary',
                  )}>
                    <GitBranch className="h-4 w-4" aria-hidden="true" />
                  </span>
                </div>

                {/* Flow summary */}
                <div className="mt-3.5 space-y-2 rounded-xl border border-border bg-muted/25 p-3">
                  <div className="flex items-center gap-2 text-xs">
                    <Badge variant="info" className="shrink-0"><Zap className="h-3 w-3" /> Trigger</Badge>
                    <span className="truncate font-medium text-foreground">{TRIGGER_LABEL[trigger.type] || titleCase(trigger.type)}</span>
                    {trigger.type === 'no_reply_after' && trigger.config?.minutes && <span className="shrink-0 text-muted-foreground">· {trigger.config.minutes} min</span>}
                  </div>
                  <div className="flex items-start gap-2 text-xs">
                    <Badge variant={rules.length ? 'warning' : 'muted'} className="shrink-0"><SlidersHorizontal className="h-3 w-3" /> Conditions</Badge>
                    <span className="min-w-0 flex-1 text-muted-foreground">
                      {rules.length === 0
                        ? 'Always run'
                        : `${d.conditions?.operator === 'any' ? 'Any' : 'All'} of ${rules.length}: ${rules.slice(0, 2).map(ruleSummary).join('; ')}${rules.length > 2 ? ` +${rules.length - 2} more` : ''}`}
                    </span>
                  </div>
                  <div className="flex items-start gap-2 text-xs">
                    <Badge variant="purple" className="shrink-0"><Layers className="h-3 w-3" /> Actions</Badge>
                    <span className="flex min-w-0 flex-1 flex-wrap gap-1">
                      {actions.slice(0, 4).map((a, i) => {
                        const Icon = ACTION_ICON[a.type] || Zap;
                        return (
                          <span key={i} className="inline-flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-0.5 text-[10px] font-medium text-foreground/90">
                            <Icon className="h-2.5 w-2.5" /> {ACTION_LABEL[a.type] || titleCase(a.type)}
                          </span>
                        );
                      })}
                      {actions.length > 4 && <span className="text-[10px] text-muted-foreground">+{actions.length - 4} more</span>}
                    </span>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1"><CheckCircle2 className="h-3 w-3 text-emerald-600 dark:text-emerald-400" /> {formatNumber(stats.success)} success</span>
                  {(stats.failed || 0) > 0 && <span className="inline-flex items-center gap-1 text-destructive"><XCircle className="h-3 w-3" /> {formatNumber(stats.failed)} failed</span>}
                  {(stats.skipped || 0) > 0 && <span>{formatNumber(stats.skipped)} skipped</span>}
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" /> {w.lastRunAt ? `Last run ${relativeFromNow(w.lastRunAt)}` : 'Never run yet'}
                  </span>
                </div>

                <div className="mt-auto flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3.5">
                  <Button asChild size="sm" variant="subtle">
                    <Link to={`/workflows/${w.id}`}>Open builder <ArrowRight className="h-3.5 w-3.5" /></Link>
                  </Button>
                  <div className="flex items-center gap-1">
                    {w.status === 'active' ? (
                      <Button variant="outline" size="sm" onClick={() => setConfirm({ kind: 'pause', workflow: w })}>
                        <Pause className="h-3.5 w-3.5" /> Pause
                      </Button>
                    ) : (
                      <Button variant="outline" size="sm" className={w.status === 'paused' ? 'border-emerald-500/40 text-emerald-700 hover:bg-emerald-500/10 dark:text-emerald-300' : ''} onClick={() => setConfirm({ kind: 'activate', workflow: w })}>
                        <Play className="h-3.5 w-3.5" /> {w.status === 'paused' ? 'Resume' : 'Activate'}
                      </Button>
                    )}
                    <IconButton
                      label={`Duplicate ${w.name}`}
                      size="icon-sm"
                      variant="outline"
                      className="hover:text-primary"
                      disabled={busyId === w.id && duplicateMutation.isPending}
                      onClick={() => duplicateMutation.mutate(w.id)}
                    >
                      <Copy className={cn('h-3.5 w-3.5', busyId === w.id && duplicateMutation.isPending && 'animate-pulse')} />
                    </IconButton>
                    <IconButton
                      label={`Delete ${w.name}`}
                      size="icon-sm"
                      variant="outline"
                      className="hover:border-destructive/40 hover:text-destructive"
                      onClick={() => setConfirm({ kind: 'delete', workflow: w })}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </IconButton>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <ConfirmDialog
        open={confirm?.kind === 'activate'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={`Activate “${confirm?.workflow?.name}”?`}
        description="Once active, this workflow runs automatically whenever its trigger matches — including new incoming emails and schedules. Actions only label mail, create drafts/reminders or notify you; a send action requires an explicitly pre-approved draft. You can pause it at any time."
        confirmLabel="Activate workflow"
        icon={Play}
        loading={pending}
        onConfirm={() => activateMutation.mutate(confirm.workflow.id)}
      />
      <ConfirmDialog
        open={confirm?.kind === 'pause'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={`Pause “${confirm?.workflow?.name}”?`}
        description="While paused, triggers will not start new runs. Existing executions and history are kept, and you can resume whenever you like."
        confirmLabel="Pause workflow"
        icon={Pause}
        loading={pending}
        onConfirm={() => pauseMutation.mutate(confirm.workflow.id)}
      />
      <ConfirmDialog
        open={confirm?.kind === 'delete'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={`Delete “${confirm?.workflow?.name}”?`}
        description="The workflow and its execution history will be permanently removed. Labels, drafts and notifications it already created are not deleted, and the workflow stops running immediately."
        confirmLabel="Delete workflow"
        destructive
        icon={Trash2}
        loading={pending}
        onConfirm={() => deleteMutation.mutate(confirm.workflow.id)}
      />
    </div>
  );
}
