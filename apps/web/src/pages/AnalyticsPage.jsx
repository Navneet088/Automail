import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Activity, ArrowRight, BarChart3, Bot, CalendarClock, CheckCircle2, Download, FileText, Inbox, Layers,
  Megaphone, RefreshCw, Repeat, Send, Sparkles, TrendingUp, UserCheck, Users, Workflow,
} from 'lucide-react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Pie, PieChart, ResponsiveContainer, Tooltip,
  XAxis, YAxis,
} from 'recharts';
import { analyticsApi } from '@/lib/endpoints.js';
import { cn, formatDate, formatDateTime, formatNumber, getErrorMessage, relativeFromNow, timeAgo, titleCase } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';
import { StatCard } from '@/components/common/StatCard.jsx';

const RANGES = [
  { days: 7, label: '7 days' },
  { days: 14, label: '14 days' },
  { days: 30, label: '30 days' },
  { days: 60, label: '60 days' },
  { days: 90, label: '90 days' },
];

const SERIES_COLORS = {
  received: 'hsl(var(--primary))',
  sent: '#10b981',
  aiRequests: '#0ea5e9',
  automationRuns: '#f59e0b',
  campaignSends: '#e11d48',
};

const TOOLTIP_STYLE = {
  backgroundColor: 'hsl(var(--card))',
  border: '1px solid hsl(var(--border))',
  borderRadius: 12,
  fontSize: 12,
  color: 'hsl(var(--foreground))',
  boxShadow: '0 12px 32px -12px rgba(15, 23, 42, 0.28)',
};
const TOOLTIP_LABEL_STYLE = { color: 'hsl(var(--foreground))', fontWeight: 600, marginBottom: 4 };
const AXIS_TICK = { fill: 'var(--chart-text)', fontSize: 11 };
const GRID_STROKE = 'var(--chart-grid)';

const CATEGORY_COLORS = ['#10b981', '#f59e0b', '#94a3b8'];

function ChartCard({ title, description, children, className, action }) {
  return (
    <Card className={cn('min-w-0', className)}>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div className="min-w-0">
          <CardTitle>{title}</CardTitle>
          {description && <CardDescription className="mt-0.5 text-xs">{description}</CardDescription>}
        </div>
        {action}
      </CardHeader>
      <CardContent className="min-w-0 pt-1">{children}</CardContent>
    </Card>
  );
}

function ChartLegend({ items }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-muted-foreground">
      {items.map((item) => (
        <span key={item.label} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: item.color }} aria-hidden="true" />
          {item.label}
        </span>
      ))}
    </div>
  );
}

function CountRow({ label, value, status, muted = false }) {
  return (
    <div className="flex items-center justify-between gap-2 py-1 text-xs">
      {status ? (
        <StatusBadge status={status} />
      ) : (
        <span className={cn(muted && 'text-muted-foreground')}>{label}</span>
      )}
      <span className={cn('font-semibold tabular-nums', Number(value) > 0 ? 'text-foreground' : 'text-muted-foreground')}>
        {formatNumber(value || 0)}
      </span>
    </div>
  );
}

function ActivityItem({ log, dense = false }) {
  const target = log.resourceType ? `${titleCase(log.resourceType)}${log.resourceId ? ` · ${String(log.resourceId).slice(0, 8)}` : ''}` : null;
  return (
    <li className={cn('flex items-start gap-2.5', dense ? 'py-2' : 'py-2.5')}>
      <span className="mt-1 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <Activity className="h-3 w-3" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="break-words text-xs font-medium text-foreground">{titleCase(log.action || 'activity')}</p>
        {target && <p className="truncate text-[11px] text-muted-foreground">{target}</p>}
      </div>
      <span className="shrink-0 text-[11px] text-muted-foreground" title={formatDateTime(log.createdAt)}>
        {relativeFromNow(log.createdAt)}
      </span>
    </li>
  );
}

function AnalyticsSkeleton() {
  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} className="h-[116px] w-full rounded-2xl" />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-[330px] w-full rounded-2xl" />
        <Skeleton className="h-[330px] w-full rounded-2xl" />
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Skeleton className="h-[300px] w-full rounded-2xl" />
        <Skeleton className="h-[300px] w-full rounded-2xl" />
        <Skeleton className="h-[300px] w-full rounded-2xl" />
      </div>
    </div>
  );
}

export default function AnalyticsPage() {
  usePageTitle('Analytics');
  const [days, setDays] = useState(30);
  const [exporting, setExporting] = useState(false);

  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview', days],
    queryFn: async () => (await analyticsApi.overview(days)).data,
    placeholderData: (prev) => prev,
  });

  const data = overviewQuery.data;

  async function handleExport() {
    setExporting(true);
    try {
      const name = await analyticsApi.exportCsv(days);
      toast.success(`Exported ${name}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not export analytics.'));
    } finally {
      setExporting(false);
    }
  }

  const consentData = useMemo(() => {
    if (!data) return [];
    return [
      { name: 'Subscribed', value: data.contacts.subscribed || 0 },
      { name: 'Pending', value: data.contacts.pending || 0 },
      { name: 'Unsubscribed', value: data.contacts.unsubscribed || 0 },
    ].filter((d) => d.value > 0);
  }, [data]);

  const series = data?.series || [];
  const consentTotal = data ? data.contacts.total : 0;
  const aiMax = data ? Math.max(1, ...data.ai.tasks.map((t) => t.count)) : 1;
  const shortDay = (value) => formatDate(value, 'MMM d');

  const headerActions = (
    <>
      <div className="flex items-center gap-1 rounded-xl border border-border bg-card p-1" role="group" aria-label="Analytics date range">
        {RANGES.map((r) => (
          <button
            key={r.days}
            type="button"
            onClick={() => setDays(r.days)}
            aria-pressed={days === r.days}
            className={cn(
              'rounded-lg px-2.5 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              days === r.days ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {r.label}
          </button>
        ))}
      </div>
      <IconButton label="Refresh analytics" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => overviewQuery.refetch()}>
        <RefreshCw className={cn('h-4 w-4', overviewQuery.isFetching && 'animate-spin')} />
      </IconButton>
      <Button size="sm" variant="outline" className="h-9" onClick={handleExport} loading={exporting}>
        {!exporting && <Download className="h-4 w-4" />} Export CSV
      </Button>
    </>
  );

  return (
    <div>
      <PageHeader
        title="Analytics"
        description="A private, workspace-only view of your email volume, campaigns, follow-ups, automations and AI usage. Pick a date range to update every metric and chart, or export the daily series as CSV."
        icon={BarChart3}
        actions={headerActions}
      />

      {overviewQuery.isLoading && !data ? (
        <AnalyticsSkeleton />
      ) : overviewQuery.isError && !data ? (
        <ErrorState title="Could not load analytics" error={overviewQuery.error} onRetry={() => overviewQuery.refetch()} />
      ) : !data ? null : (
        <div className="space-y-5">
          {data.range && (
            <p className="-mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
              <CalendarClock className="h-3.5 w-3.5" aria-hidden="true" />
              Showing <span className="font-medium text-foreground">{formatDate(data.range.from)}</span> –{' '}
              <span className="font-medium text-foreground">{formatDate(data.range.to)}</span>
              <span>· {data.range.days} days</span>
              <span>· generated {timeAgo(data.generatedAt)}</span>
              {overviewQuery.isFetching && <span className="text-primary">· updating…</span>}
            </p>
          )}

          {/* KPI tiles */}
          <section aria-label="Key metrics" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <StatCard
              label={`Emails received · ${days}d`}
              value={formatNumber(data.emails.received)}
              hint={`${formatNumber(data.emails.receivedTotal)} total received · ${formatNumber(data.emails.unreadInbox)} unread in inbox`}
              icon={Inbox}
              tone="info"
              to="/mail/inbox"
            />
            <StatCard
              label={`Emails sent · ${days}d`}
              value={formatNumber(data.emails.sent)}
              hint={`${formatNumber(data.emails.drafts)} drafts · ${formatNumber(data.emails.archived)} archived · ${formatNumber(data.emails.inboxTotal)} in inbox`}
              icon={Send}
              tone="success"
              to="/mail/sent"
            />
            <StatCard
              label={`Campaign emails sent · ${days}d`}
              value={formatNumber(data.campaigns.sentInRange)}
              hint={`${formatNumber(data.campaigns.total)} campaigns · ${formatNumber(data.campaigns.recipients.sent)} recipients sent all-time`}
              icon={Megaphone}
              tone="purple"
              to="/campaigns"
            />
            <StatCard
              label={`AI requests · ${days}d`}
              value={formatNumber(data.ai.rangeRequests)}
              hint={`${formatNumber(data.ai.tokensInRange)} tokens in range · ${formatNumber(data.ai.totalRequests)} requests all-time`}
              icon={Sparkles}
              tone="primary"
              to="/ai-studio"
            />
            <StatCard
              label={`Automation runs · ${days}d`}
              value={formatNumber(data.automations.executionsInRange.total)}
              hint={`${formatNumber(data.automations.active)} active of ${formatNumber(data.automations.total)} workflows · ${formatNumber(data.automations.executionsInRange.failed)} failed`}
              icon={Workflow}
              tone="info"
              to="/workflows"
            />
            <StatCard
              label={`Follow-up steps sent · ${days}d`}
              value={formatNumber(data.followups.stepsSentInRange)}
              hint={`${formatNumber(data.followups.activeSequences)} active sequences · ${formatNumber(data.followups.awaitingApproval)} awaiting approval`}
              icon={Repeat}
              tone="warning"
              to="/followups"
            />
            <StatCard
              label="Subscribed contacts"
              value={formatNumber(data.contacts.subscribed)}
              hint={`${formatNumber(data.contacts.total)} total · ${formatNumber(data.contacts.pending)} pending · ${formatNumber(data.contacts.suppressed)} suppressed · ${formatNumber(data.contacts.groups)} groups`}
              icon={Users}
              tone="success"
              to="/contacts"
            />
            <StatCard
              label="Agent runs"
              value={formatNumber(data.agents.total)}
              hint={`${formatNumber(data.agents.byStatus.awaiting_approval || 0)} awaiting approval · ${formatNumber(data.agents.byStatus.approved || 0)} approved · ${formatNumber(data.agents.byStatus.completed || 0)} completed`}
              icon={Bot}
              tone="purple"
              to="/agents"
            />
          </section>

          {/* Time-series charts */}
          <section aria-label="Trends" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            <ChartCard
              title="Email volume"
              description="Inbound received vs. outbound sent per day"
              action={<Badge variant="outline"><TrendingUp className="h-3 w-3" /> {days}d</Badge>}
            >
              <div role="img" aria-label={`Area chart of received and sent emails per day over the last ${days} days`}>
                <ResponsiveContainer width="100%" height={254}>
                  <AreaChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="fillReceived" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={SERIES_COLORS.received} stopOpacity={0.32} />
                        <stop offset="100%" stopColor={SERIES_COLORS.received} stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="fillSent" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={SERIES_COLORS.sent} stopOpacity={0.3} />
                        <stop offset="100%" stopColor={SERIES_COLORS.sent} stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} vertical={false} />
                    <XAxis dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={shortDay} minTickGap={24} />
                    <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={48} />
                    <Tooltip
                      contentStyle={TOOLTIP_STYLE}
                      labelStyle={TOOLTIP_LABEL_STYLE}
                      labelFormatter={(label) => formatDate(label, 'EEE, MMM d yyyy')}
                      formatter={(value, name) => [formatNumber(value), name === 'received' ? 'Received' : 'Sent']}
                    />
                    <Area type="monotone" dataKey="received" stroke={SERIES_COLORS.received} strokeWidth={2} fill="url(#fillReceived)" activeDot={{ r: 4 }} />
                    <Area type="monotone" dataKey="sent" stroke={SERIES_COLORS.sent} strokeWidth={2} fill="url(#fillSent)" activeDot={{ r: 4 }} />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <ChartLegend items={[{ label: 'Received', color: SERIES_COLORS.received }, { label: 'Sent', color: SERIES_COLORS.sent }]} />
                <span className="text-[11px] text-muted-foreground">
                  {formatNumber(data.emails.received)} received · {formatNumber(data.emails.sent)} sent in range
                </span>
              </div>
            </ChartCard>

            <ChartCard
              title="Automation & outreach"
              description="AI requests, workflow runs and campaign sends per day"
              action={<Badge variant="outline"><Sparkles className="h-3 w-3" /> activity mix</Badge>}
            >
              <div role="img" aria-label={`Bar chart of AI requests, automation runs and campaign sends per day over the last ${days} days`}>
                <ResponsiveContainer width="100%" height={254}>
                  <BarChart data={series} margin={{ top: 8, right: 8, left: -18, bottom: 0 }} barGap={2}>
                    <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} vertical={false} />
                    <XAxis dataKey="date" tick={AXIS_TICK} tickLine={false} axisLine={false} tickFormatter={shortDay} minTickGap={24} />
                    <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={48} />
                    <Tooltip
                      contentStyle={TOOLTIP_STYLE}
                      labelStyle={TOOLTIP_LABEL_STYLE}
                      labelFormatter={(label) => formatDate(label, 'EEE, MMM d yyyy')}
                      formatter={(value, name) => [
                        formatNumber(value),
                        name === 'aiRequests' ? 'AI requests' : name === 'automationRuns' ? 'Automation runs' : 'Campaign sends',
                      ]}
                      cursor={{ fill: 'hsl(var(--muted) / 0.5)' }}
                    />
                    <Bar dataKey="aiRequests" fill={SERIES_COLORS.aiRequests} radius={[4, 4, 0, 0]} maxBarSize={14} />
                    <Bar dataKey="automationRuns" fill={SERIES_COLORS.automationRuns} radius={[4, 4, 0, 0]} maxBarSize={14} />
                    <Bar dataKey="campaignSends" fill={SERIES_COLORS.campaignSends} radius={[4, 4, 0, 0]} maxBarSize={14} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                <ChartLegend
                  items={[
                    { label: 'AI requests', color: SERIES_COLORS.aiRequests },
                    { label: 'Automation runs', color: SERIES_COLORS.automationRuns },
                    { label: 'Campaign sends', color: SERIES_COLORS.campaignSends },
                  ]}
                />
                <span className="text-[11px] text-muted-foreground">
                  {formatNumber(data.ai.rangeRequests + data.automations.executionsInRange.total + data.campaigns.sentInRange)} total events
                </span>
              </div>
            </ChartCard>
          </section>

          {/* Audience + AI usage + recent activity */}
          <section aria-label="Audience, AI usage and recent activity" className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            <ChartCard
              title="Audience consent"
              description="Contacts by consent status (non-archived)"
              action={<Badge variant="outline"><UserCheck className="h-3 w-3" /> {formatNumber(consentTotal)} contacts</Badge>}
            >
              {consentTotal === 0 ? (
                <EmptyState
                  compact
                  icon={Users}
                  title="No contacts yet"
                  description="Import or add contacts to see their consent breakdown here."
                  action={<Button asChild size="sm" variant="outline"><Link to="/contacts">Go to Contacts</Link></Button>}
                />
              ) : (
                <>
                  <div className="relative mx-auto h-[200px] w-full max-w-[280px]" role="img" aria-label="Donut chart of contacts by consent status">
                    <ResponsiveContainer width="100%" height="100%">
                      <PieChart>
                        <Pie
                          data={consentData}
                          dataKey="value"
                          nameKey="name"
                          innerRadius={58}
                          outerRadius={84}
                          paddingAngle={2}
                          stroke="hsl(var(--card))"
                          strokeWidth={2}
                        >
                          {consentData.map((entry) => (
                            <Cell key={entry.name} fill={CATEGORY_COLORS[['Subscribed', 'Pending', 'Unsubscribed'].indexOf(entry.name)] || '#94a3b8'} />
                          ))}
                        </Pie>
                        <Tooltip
                          contentStyle={TOOLTIP_STYLE}
                          labelStyle={TOOLTIP_LABEL_STYLE}
                          formatter={(value, name) => [formatNumber(value), name]}
                        />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                      <span className="font-display text-2xl font-bold leading-none text-foreground">{formatNumber(consentTotal)}</span>
                      <span className="mt-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">contacts</span>
                    </div>
                  </div>
                  <ul className="mt-2 space-y-1.5">
                    {[
                      { name: 'Subscribed', value: data.contacts.subscribed, color: CATEGORY_COLORS[0], hint: 'Eligible for campaigns' },
                      { name: 'Pending', value: data.contacts.pending, color: CATEGORY_COLORS[1], hint: 'Not yet confirmed' },
                      { name: 'Unsubscribed', value: data.contacts.unsubscribed, color: CATEGORY_COLORS[2], hint: 'Excluded from campaigns' },
                    ].map((row) => (
                      <li key={row.name} className="flex items-center gap-2 text-xs">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} aria-hidden="true" />
                        <span className="font-medium text-foreground">{row.name}</span>
                        <span className="text-[11px] text-muted-foreground">· {row.hint}</span>
                        <span className="ml-auto font-semibold tabular-nums text-foreground">{formatNumber(row.value)}</span>
                        <span className="w-9 text-right text-[11px] tabular-nums text-muted-foreground">
                          {consentTotal ? `${Math.round((row.value / consentTotal) * 100)}%` : '0%'}
                        </span>
                      </li>
                    ))}
                  </ul>
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border pt-3 text-[11px] text-muted-foreground">
                    <Badge variant={data.contacts.suppressed ? 'warning' : 'muted'}>{formatNumber(data.contacts.suppressed)} suppressed</Badge>
                    <Badge variant={data.contacts.bounced ? 'danger' : 'muted'}>{formatNumber(data.contacts.bounced)} bounced</Badge>
                    <Badge variant="outline">{formatNumber(data.contacts.groups)} groups</Badge>
                  </div>
                </>
              )}
            </ChartCard>

            <ChartCard
              title="AI usage by task"
              description={`Requests in the last ${days} days, with token usage`}
              action={<Badge variant="outline"><Sparkles className="h-3 w-3" /> {formatNumber(data.ai.tokensInRange)} tokens</Badge>}
            >
              {data.ai.tasks.length === 0 ? (
                <EmptyState
                  compact
                  icon={Sparkles}
                  title="No AI requests in range"
                  description="Generate a draft, summary or classification in AI Studio or use an agent to see usage here."
                  action={<Button asChild size="sm" variant="outline"><Link to="/ai-studio">Open AI Studio</Link></Button>}
                />
              ) : (
                <ul className="space-y-3">
                  {data.ai.tasks.map((task, i) => (
                    <li key={task.task}>
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-foreground">{titleCase(task.task)}</span>
                        <span className="tabular-nums text-muted-foreground">
                          <span className="font-semibold text-foreground">{formatNumber(task.count)}</span> request{task.count === 1 ? '' : 's'} · {formatNumber(task.promptTokens + task.completionTokens)} tokens
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${Math.max(4, Math.round((task.count / aiMax) * 100))}%`, backgroundColor: SERIES_COLORS.aiRequests, opacity: 1 - i * 0.09 }}
                        />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              <div className="mt-4 grid grid-cols-2 gap-2 border-t border-border pt-3 text-xs">
                <div className="rounded-lg bg-muted/40 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Requests in range</p>
                  <p className="mt-0.5 font-display text-base font-bold text-foreground">{formatNumber(data.ai.rangeRequests)}</p>
                </div>
                <div className="rounded-lg bg-muted/40 px-3 py-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">All-time requests</p>
                  <p className="mt-0.5 font-display text-base font-bold text-foreground">{formatNumber(data.ai.totalRequests)}</p>
                </div>
              </div>
            </ChartCard>

            <Card>
              <CardHeader className="flex-row items-start justify-between gap-3 space-y-0 pb-2">
                <div>
                  <CardTitle>Recent activity</CardTitle>
                  <CardDescription className="mt-0.5 text-xs">Latest audit events in your workspace</CardDescription>
                </div>
                <Button asChild variant="ghost" size="sm" className="h-7 shrink-0 text-xs">
                  <Link to="/activity">View all <ArrowRight className="h-3.5 w-3.5" /></Link>
                </Button>
              </CardHeader>
              <CardContent className="pt-1">
                {(data.recentActivity || []).length === 0 ? (
                  <EmptyState compact icon={Activity} title="No activity yet" description="Actions you take — sign-ins, sends, campaigns, workflows — will be logged here." />
                ) : (
                  <ul className="divide-y divide-border">
                    {data.recentActivity.slice(0, 8).map((log) => <ActivityItem key={log.id} log={log} dense />)}
                  </ul>
                )}
              </CardContent>
            </Card>
          </section>

          {/* Operational breakdowns */}
          <section aria-label="Operational breakdowns" className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2"><Megaphone className="h-4 w-4 text-violet-500" /> Campaigns</CardTitle>
                <CardDescription className="text-xs">
                  {formatNumber(data.campaigns.total)} campaigns · {formatNumber(data.campaigns.sentInRange)} emails sent in the last {days} days
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-x-5 gap-y-0 pt-1">
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Campaign status</p>
                  <CountRow status="draft" label="Draft" value={data.campaigns.byStatus.draft} />
                  <CountRow status="scheduled" label="Scheduled" value={data.campaigns.byStatus.scheduled} />
                  <CountRow status="running" label="Running" value={data.campaigns.byStatus.running} />
                  <CountRow status="paused" label="Paused" value={data.campaigns.byStatus.paused} />
                  <CountRow status="completed" label="Completed" value={data.campaigns.byStatus.completed} />
                  <CountRow status="cancelled" label="Cancelled" value={data.campaigns.byStatus.cancelled} />
                </div>
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Recipients</p>
                  <CountRow label="Pending" value={data.campaigns.recipients.pending} muted />
                  <CountRow label="Queued" value={data.campaigns.recipients.queued} muted />
                  <CountRow status="sent" label="Sent" value={data.campaigns.recipients.sent} />
                  <CountRow status="failed" label="Failed" value={data.campaigns.recipients.failed} />
                  <CountRow status="skipped" label="Skipped" value={data.campaigns.recipients.skipped} />
                  <CountRow status="unsubscribed" label="Unsubscribed" value={data.campaigns.recipients.unsubscribed} />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2"><CalendarClock className="h-4 w-4 text-sky-500" /> Scheduler &amp; follow-ups</CardTitle>
                <CardDescription className="text-xs">Scheduled email delivery and follow-up enrollments</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-x-5 gap-y-0 pt-1">
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Scheduled emails · {formatNumber(data.schedules.total)}</p>
                  <CountRow status="pending" value={data.schedules.pending} />
                  <CountRow status="queued" value={data.schedules.queued} />
                  <CountRow status="sending" value={data.schedules.sending} />
                  <CountRow status="sent" value={data.schedules.sent} />
                  <CountRow status="cancelled" value={data.schedules.cancelled} />
                  <CountRow status="failed" value={data.schedules.failed} />
                </div>
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Follow-up enrollments · {formatNumber(data.followups.totalEnrollments)}</p>
                  {['active', 'awaiting_approval', 'completed', 'stopped', 'cancelled', 'paused'].map((s) => (
                    <CountRow key={s} status={s} value={data.followups.enrollments[s]} />
                  ))}
                  <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                    {formatNumber(data.followups.activeSequences)} active of {formatNumber(data.followups.totalSequences)} sequences · {formatNumber(data.followups.stepsSentInRange)} steps sent in range
                  </p>
                </div>
              </CardContent>
            </Card>

            <Card className="md:col-span-2 xl:col-span-1">
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2"><Workflow className="h-4 w-4 text-emerald-500" /> Automations, agents &amp; accounts</CardTitle>
                <CardDescription className="text-xs">Workflow executions in range, agent runs and connected mailboxes</CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-x-5 gap-y-0 pt-1">
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Workflow executions · {formatNumber(data.automations.executionsInRange.total)}</p>
                  <CountRow status="success" label="Success" value={data.automations.executionsInRange.success} />
                  <CountRow status="failed" label="Failed" value={data.automations.executionsInRange.failed} />
                  <CountRow status="skipped" label="Skipped" value={data.automations.executionsInRange.skipped} />
                  <CountRow status="running" label="Running" value={data.automations.executionsInRange.running} />
                  <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                    Workflows: {formatNumber(data.automations.byStatus.active)} active · {formatNumber(data.automations.byStatus.draft)} draft · {formatNumber(data.automations.byStatus.paused)} paused
                  </p>
                </div>
                <div>
                  <p className="mb-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Agent runs · {formatNumber(data.agents.total)}</p>
                  {['completed', 'awaiting_approval', 'approved', 'rejected', 'failed'].map((s) => (
                    <CountRow key={s} status={s} value={data.agents.byStatus[s]} />
                  ))}
                  <p className="mt-2 border-t border-border pt-2 text-[11px] text-muted-foreground">
                    Accounts: {formatNumber(data.accounts.connected)} connected · {formatNumber(data.accounts.gmail)} Gmail · {formatNumber(data.accounts.demo)} demo
                  </p>
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Templates: {formatNumber(data.templates.active)} active · {formatNumber(data.templates.archived)} archived
                  </p>
                </div>
              </CardContent>
            </Card>
          </section>

          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 text-[11px] text-muted-foreground">
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            All metrics are calculated only from data owned by your account. Series dates are bucketed in UTC.
          </p>
        </div>
      )}
    </div>
  );
}
