import { useEffect, useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  Activity, Bot, ChevronDown, Contact, FileText, Filter, History, KeyRound, Mail, Megaphone, RefreshCw,
  Repeat, Search, Send, Settings, ShieldCheck, Sparkles, UserCog, Users, Workflow, X,
} from 'lucide-react';
import { auditApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, formatNumber, relativeFromNow, titleCase } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge } from '@/components/ui/badge.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonList } from '@/components/ui/skeleton.jsx';
import { JsonBlock } from '@/components/common/Misc.jsx';

const PAGE_SIZE = 20;

const RESOURCE_TYPES = [
  { value: '', label: 'All resource types' },
  { value: 'email_message', label: 'Email message' },
  { value: 'scheduled_email', label: 'Scheduled email' },
  { value: 'connected_account', label: 'Connected account' },
  { value: 'contact', label: 'Contact' },
  { value: 'contact_group', label: 'Contact group' },
  { value: 'email_template', label: 'Template' },
  { value: 'campaign', label: 'Campaign' },
  { value: 'followup_sequence', label: 'Follow-up sequence' },
  { value: 'followup_enrollment', label: 'Follow-up enrollment' },
  { value: 'automation_workflow', label: 'Workflow' },
  { value: 'automation_execution', label: 'Workflow execution' },
  { value: 'agent_run', label: 'Agent run' },
  { value: 'ai_generation', label: 'AI generation' },
  { value: 'session', label: 'Session' },
  { value: 'user', label: 'User' },
  { value: 'workspace', label: 'Workspace' },
];

const CATEGORIES = [
  { value: '', label: 'All categories', icon: Activity },
  { value: 'auth.', label: 'Authentication & security', icon: KeyRound },
  { value: 'email.', label: 'Email actions', icon: Mail },
  { value: 'gmail.', label: 'Gmail connection', icon: Send },
  { value: 'scheduler.', label: 'Scheduler', icon: Send },
  { value: 'contact.', label: 'Contacts', icon: Contact },
  { value: 'contacts.', label: 'Contacts', icon: Contact },
  { value: 'group.', label: 'Contact groups', icon: Users },
  { value: 'template.', label: 'Templates', icon: FileText },
  { value: 'campaign.', label: 'Campaigns', icon: Megaphone },
  { value: 'followup.', label: 'Follow-ups', icon: Repeat },
  { value: 'automation.', label: 'Workflow builder', icon: Workflow },
  { value: 'ai.', label: 'AI Studio', icon: Sparkles },
  { value: 'agent.', label: 'AI agents', icon: Bot },
  { value: 'admin.', label: 'Administration', icon: UserCog },
  { value: 'onboarding.', label: 'Onboarding', icon: Settings },
];

// More specific prefixes must be checked before their shorter look-alikes.
const ACTION_VISUALS = [
  { prefix: 'auth.', icon: KeyRound, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-300' },
  { prefix: 'admin.', icon: UserCog, tone: 'bg-rose-500/10 text-rose-600 dark:text-rose-300' },
  { prefix: 'gmail.', icon: Send, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' },
  { prefix: 'scheduler.', icon: Send, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-300' },
  { prefix: 'campaign.', icon: Megaphone, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-300' },
  { prefix: 'followup.', icon: Repeat, tone: 'bg-amber-500/15 text-amber-700 dark:text-amber-300' },
  { prefix: 'automation.', icon: Workflow, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' },
  { prefix: 'ai.', icon: Sparkles, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-300' },
  { prefix: 'agent.', icon: Bot, tone: 'bg-violet-500/10 text-violet-600 dark:text-violet-300' },
  { prefix: 'email.', icon: Mail, tone: 'bg-sky-500/10 text-sky-600 dark:text-sky-300' },
  { prefix: 'contact.', icon: Contact, tone: 'bg-teal-500/10 text-teal-600 dark:text-teal-300' },
  { prefix: 'contacts.', icon: Contact, tone: 'bg-teal-500/10 text-teal-600 dark:text-teal-300' },
  { prefix: 'group.', icon: Users, tone: 'bg-teal-500/10 text-teal-600 dark:text-teal-300' },
  { prefix: 'template.', icon: FileText, tone: 'bg-indigo-500/10 text-indigo-600 dark:text-indigo-300' },
  { prefix: 'onboarding.', icon: Settings, tone: 'bg-slate-500/10 text-slate-600 dark:text-slate-300' },
];

function visualForAction(action = '') {
  if (action.startsWith('account.')) return { icon: ShieldCheck, tone: 'bg-rose-500/10 text-rose-600 dark:text-rose-300' };
  if (action.startsWith('connect_gmail') || action.startsWith('gmail.')) return { icon: Send, tone: 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-300' };
  if (action.startsWith('contacts.imported') || action.startsWith('contacts.merged')) return { icon: Contact, tone: 'bg-teal-500/10 text-teal-600 dark:text-teal-300' };
  return ACTION_VISUALS.find((v) => action.startsWith(v.prefix)) || { icon: Activity, tone: 'bg-primary/10 text-primary' };
}

function humanizeAction(action = '') {
  const [scope, ...rest] = String(action).split('.');
  const verb = rest.join(' ').replaceAll('_', ' ');
  if (!verb) return titleCase(action);
  return `${titleCase(scope)} · ${verb.charAt(0).toUpperCase()}${verb.slice(1)}`;
}

function resourceLabel(type) {
  return RESOURCE_TYPES.find((r) => r.value === type)?.label || titleCase(type || 'resource');
}

function actionTone(action = '') {
  if (/deleted|failed|cancelled|rejected|skipped|archived|disconnected|revoked/.test(action)) return 'danger';
  if (/created|sent|approved|completed|connected|verified|registered|imported/.test(action)) return 'success';
  if (/updated|paused|retried|resumed|duplicated|draft/.test(action)) return 'info';
  return 'secondary';
}

function metadataPreview(metadata) {
  if (!metadata || typeof metadata !== 'object') return '';
  const parts = [];
  for (const [key, value] of Object.entries(metadata)) {
    if (value === null || value === undefined || typeof value === 'object') continue;
    parts.push(`${key}: ${String(value)}`);
    if (parts.length >= 3) break;
  }
  const text = parts.join(' · ');
  return text.length > 120 ? `${text.slice(0, 117)}…` : text;
}

function EventRow({ log }) {
  const [expanded, setExpanded] = useState(false);
  const visual = visualForAction(log.action);
  const Icon = visual.icon;
  const hasMetadata = log.metadata && typeof log.metadata === 'object' && Object.keys(log.metadata).length > 0;
  const preview = metadataPreview(log.metadata);
  return (
    <li className="rounded-xl border border-border bg-card transition hover:border-primary/25">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-start gap-3 rounded-xl px-3.5 py-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className={cn('mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', visual.tone)}>
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="break-words text-sm font-medium text-foreground">{humanizeAction(log.action)}</span>
            <Badge variant={actionTone(log.action)} className="text-[10px]">{log.action}</Badge>
          </span>
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1"><History className="h-3 w-3" /> {formatDateTime(log.createdAt)}</span>
            <span>· {relativeFromNow(log.createdAt)}</span>
            <span>· {resourceLabel(log.resourceType)}</span>
            {log.resourceId && <span className="font-mono text-[10px]">#{String(log.resourceId).slice(0, 10)}</span>}
            {log.ipAddress && <span>· IP {log.ipAddress}</span>}
          </span>
          {preview && !expanded && <span className="mt-1 block truncate text-[11px] text-muted-foreground/90">{preview}</span>}
        </span>
        <ChevronDown className={cn('mt-1 h-4 w-4 shrink-0 text-muted-foreground transition', expanded && 'rotate-180')} aria-hidden="true" />
      </button>
      {expanded && (
        <div className="space-y-3 border-t border-border px-3.5 py-3">
          <dl className="grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Action</dt><dd className="mt-0.5 break-all font-mono text-[11px] text-foreground">{log.action}</dd></div>
            <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Resource</dt><dd className="mt-0.5 break-all text-foreground">{resourceLabel(log.resourceType)}{log.resourceId ? ` · ${log.resourceId}` : ''}</dd></div>
            <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Timestamp</dt><dd className="mt-0.5 text-foreground">{formatDateTime(log.createdAt, 'MMM d, yyyy · h:mm:ss a')}</dd></div>
            <div><dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">IP address</dt><dd className="mt-0.5 font-mono text-[11px] text-foreground">{log.ipAddress || '—'}</dd></div>
          </dl>
          <div>
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Metadata</p>
            {hasMetadata ? <JsonBlock value={log.metadata} maxHeight="max-h-56" /> : <p className="text-xs text-muted-foreground">No extra metadata recorded for this event.</p>}
          </div>
        </div>
      )}
    </li>
  );
}

export default function ActivityPage() {
  usePageTitle('Activity History');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 350);
  const [category, setCategory] = useState('');
  const [resourceType, setResourceType] = useState('');
  const [page, setPage] = useState(1);

  // Reset to the first page whenever a filter changes.
  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, category, resourceType]);

  const filtersActive = Boolean(search.trim() || category || resourceType);

  const logsQuery = useQuery({
    queryKey: ['audit', 'list', { search: debouncedSearch.trim(), category, resourceType, page }],
    queryFn: async () => {
      const res = await auditApi.list({
        page,
        limit: PAGE_SIZE,
        ...(debouncedSearch.trim() ? { search: debouncedSearch.trim() } : {}),
        ...(category ? { action: category } : {}),
        ...(resourceType ? { resourceType } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
  });

  const logs = logsQuery.data?.items || [];
  const pagination = logsQuery.data?.pagination || null;

  const categoryOptions = useMemo(() => CATEGORIES, []);

  function clearFilters() {
    setSearch('');
    setCategory('');
    setResourceType('');
  }

  return (
    <div>
      <PageHeader
        title="Activity History"
        description="A chronological audit trail of every meaningful action in your workspace — sign-ins, sends, drafts, campaign and follow-up events, workflow runs, AI generations, agent approvals and setting changes. Entries are recorded automatically and include the actor's IP address."
        icon={History}
        actions={
          <>
            <IconButton label="Refresh activity" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => logsQuery.refetch()}>
              <RefreshCw className={cn('h-4 w-4', logsQuery.isFetching && 'animate-spin')} />
            </IconButton>
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by action, resource or resource ID…"
            className="pl-9"
            aria-label="Search activity"
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:w-[430px]">
          <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
            {categoryOptions.map((c) => (
              <option key={c.value || 'all'} value={c.value}>{c.label}{c.value ? '' : ''}</option>
            ))}
          </Select>
          <Select value={resourceType} onChange={(e) => setResourceType(e.target.value)} aria-label="Filter by resource type">
            {RESOURCE_TYPES.map((r) => (
              <option key={r.value || 'all'} value={r.value}>{r.label}</option>
            ))}
          </Select>
        </div>
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={clearFilters} className="shrink-0">
            <X className="h-3.5 w-3.5" /> Clear filters
          </Button>
        )}
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <Filter className="h-3.5 w-3.5" aria-hidden="true" />
          {pagination ? (
            <>{formatNumber(pagination.total)} event{pagination.total === 1 ? '' : 's'}{filtersActive ? ' match your filters' : ' recorded'}</>
          ) : (
            'Loading events…'
          )}
        </span>
        {logsQuery.isFetching && !logsQuery.isLoading && <span className="text-primary">Updating…</span>}
      </div>

      {logsQuery.isLoading ? (
        <div className="card-surface p-5"><SkeletonList count={6} /></div>
      ) : logsQuery.isError ? (
        <ErrorState title="Could not load activity history" error={logsQuery.error} onRetry={() => logsQuery.refetch()} />
      ) : logs.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={History}
            title={filtersActive ? 'No activity matches these filters' : 'No activity recorded yet'}
            description={
              filtersActive
                ? 'Try a broader search, another category or a different resource type.'
                : 'As you send email, run workflows, approve agent proposals and update settings, each action is recorded here.'
            }
            action={filtersActive ? <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button> : undefined}
          />
        </div>
      ) : (
        <>
          <ul className={cn('space-y-2 transition-opacity', logsQuery.isFetching && !logsQuery.isLoading && 'opacity-70')}>
            {logs.map((log) => <EventRow key={log.id} log={log} />)}
          </ul>
          {pagination && (
            <div className="card-surface mt-3 overflow-hidden">
              <Pagination pagination={pagination} itemLabel="events" onPageChange={setPage} className="border-t-0" />
            </div>
          )}
        </>
      )}

      <p className="mt-4 flex items-start gap-2 text-[11px] leading-relaxed text-muted-foreground">
        <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        Audit entries are immutable and scoped to your workspace. They are included in your data export and removed when your account is deleted.
      </p>
    </div>
  );
}
