import { Link, useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip as ReTooltip, XAxis, YAxis } from 'recharts';
import { format } from 'date-fns';
import {
  ArrowRight, Bot, CalendarClock, Clock, Inbox, Mail, MailOpen, Megaphone, Plus, RefreshCw, Send,
  Sparkles, SquarePen, TrendingUp, Workflow, Zap, Plug,
} from 'lucide-react';
import { accountsApi, agentsApi, analyticsApi, emailsApi, schedulerApi } from '@/lib/endpoints.js';
import {
  cn, formatDateTime, formatListDate, formatNumber, getErrorMessage, greetingForNow, relativeFromNow,
} from '@/lib/utils.js';
import { useAuth } from '@/store/auth.js';
import { useComposeStore } from '@/store/compose.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { StatCard } from '@/components/common/StatCard.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Skeleton, SkeletonCard } from '@/components/ui/skeleton.jsx';

const QUICK_ACTIONS = [
  { label: 'Compose', to: null, action: 'compose', icon: SquarePen, hint: 'Write or schedule an email' },
  { label: 'AI Studio', to: '/ai-studio', icon: Sparkles, hint: 'Compose, reply, summarize, translate' },
  { label: 'Workflow builder', to: '/workflows/new', icon: Workflow, hint: 'Automate incoming mail' },
  { label: 'New campaign', to: '/campaigns', icon: Megaphone, hint: 'Reach contacts with a template' },
];

export default function DashboardPage() {
  usePageTitle('Dashboard');
  const navigate = useNavigate();
  const { user } = useAuth();
  const openCompose = useComposeStore((s) => s.openCompose);

  const overviewQuery = useQuery({
    queryKey: ['analytics', 'overview', 30],
    queryFn: async () => (await analyticsApi.overview(30)).data,
  });
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
  });
  const inboxQuery = useQuery({
    queryKey: ['emails', 'dashboard', 'inbox'],
    queryFn: async () => (await emailsApi.list({ folder: 'inbox', limit: 6 })).data || [],
  });
  const schedulesQuery = useQuery({
    queryKey: ['scheduler', 'dashboard', 'pending'],
    queryFn: async () => (await schedulerApi.list({ status: 'pending', limit: 4 })).data || [],
  });
  const approvalsQuery = useQuery({
    queryKey: ['followups', 'dashboard', 'awaiting'],
    queryFn: async () => (await agentsApi.runs({ status: 'awaiting_approval', limit: 4 })).data || [],
  });

  const overview = overviewQuery.data;
  const accounts = accountsQuery.data || [];
  const series = overview?.series || [];
  const chartData = series.map((d) => ({ ...d, label: format(new Date(`${d.date}T00:00:00`), 'MMM d') }));
  const hasAnyActivity = series.some((d) => d.received || d.sent || d.aiRequests || d.campaignSends || d.automationRuns);
  const firstName = (user?.name || 'there').split(' ')[0];

  function refreshAll() {
    overviewQuery.refetch();
    accountsQuery.refetch();
    inboxQuery.refetch();
    schedulesQuery.refetch();
    approvalsQuery.refetch();
  }

  const connectedAccounts = accounts.filter((a) => a.status === 'connected');

  return (
    <div>
      <PageHeader
        eyebrow={format(new Date(), 'EEEE, MMMM d')}
        title={`${greetingForNow()}, ${firstName}`}
        description="Here is what is happening across your inbox, follow-ups and automations. AI drafts wait for your approval — nothing sends itself."
        actions={
          <>
            <Button variant="outline" size="sm" onClick={refreshAll} aria-label="Refresh dashboard">
              <RefreshCw className={cn('h-4 w-4', overviewQuery.isFetching && 'animate-spin')} />
              Refresh
            </Button>
            <Button size="sm" onClick={() => openCompose()}>
              <SquarePen className="h-4 w-4" />
              Compose
            </Button>
          </>
        }
      />

      {!accountsQuery.isLoading && connectedAccounts.length === 0 && (
        <Card className="mb-6 overflow-hidden border-primary/25 bg-primary/[0.04]">
          <div className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center sm:justify-between sm:p-6">
            <div className="flex items-start gap-4">
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-glow">
                <Plug className="h-6 w-6" aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-display text-lg font-bold tracking-tight text-foreground">Connect your first mailbox</h2>
                <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
                  Connect a Gmail account with OAuth, or start instantly with a local demo mailbox pre-filled with realistic conversations, contacts and automations.
                </p>
              </div>
            </div>
            <Button asChild className="shrink-0">
              <Link to="/settings/accounts">
                <Plus className="h-4 w-4" /> Connect an account
              </Link>
            </Button>
          </div>
        </Card>
      )}

      {overviewQuery.isError && (
        <ErrorState
          className="mb-6"
          title="Dashboard data could not be loaded"
          error={overviewQuery.error}
          onRetry={() => overviewQuery.refetch()}
        />
      )}

      {/* Stats */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          label="Unread in inbox"
          value={formatNumber(overview?.emails?.unreadInbox)}
          hint={`${formatNumber(overview?.emails?.inboxTotal)} conversations in inbox`}
          icon={MailOpen}
          tone="primary"
          to="/mail/inbox"
          loading={overviewQuery.isLoading}
        />
        <StatCard
          label="Sent · last 30 days"
          value={formatNumber(overview?.emails?.sent)}
          hint={`${formatNumber(overview?.emails?.received)} received in the same period`}
          icon={Send}
          tone="success"
          to="/mail/sent"
          loading={overviewQuery.isLoading}
        />
        <StatCard
          label="Active automations"
          value={formatNumber(overview?.automations?.active)}
          hint={`${formatNumber(overview?.automations?.executionsInRange?.total || 0)} runs in the last 30 days`}
          icon={Zap}
          tone="purple"
          to="/workflows"
          loading={overviewQuery.isLoading}
        />
        <StatCard
          label="Pending schedules"
          value={formatNumber(overview?.schedules?.pending)}
          hint={`${formatNumber(overview?.schedules?.failed || 0)} failed deliveries`}
          icon={CalendarClock}
          tone="info"
          to="/scheduler"
          loading={overviewQuery.isLoading}
        />
      </div>

      {/* Quick actions */}
      <div className="mt-4 grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {QUICK_ACTIONS.map((qa) => {
          const Icon = qa.icon;
          const content = (
            <>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-muted text-primary transition group-hover:bg-primary group-hover:text-primary-foreground">
                <Icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-foreground">{qa.label}</span>
                <span className="mt-0.5 hidden text-xs text-muted-foreground sm:block">{qa.hint}</span>
              </span>
            </>
          );
          return qa.action === 'compose' ? (
            <button key={qa.label} type="button" onClick={() => openCompose()} className="card-surface group flex items-center gap-3 p-3.5 text-left transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4">
              {content}
            </button>
          ) : (
            <Link key={qa.label} to={qa.to} className="card-surface group flex items-center gap-3 p-3.5 transition hover:-translate-y-0.5 hover:border-primary/30 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-4">
              {content}
            </Link>
          );
        })}
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-3">
        {/* Mail flow chart */}
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-primary" aria-hidden="true" />
                Mail & activity flow
              </CardTitle>
              <CardDescription>Daily received, sent, campaign and automation activity over the last 30 days.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/analytics">
                Analytics <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent>
            {overviewQuery.isLoading ? (
              <Skeleton className="h-[260px] w-full" />
            ) : !hasAnyActivity ? (
              <EmptyState
                compact
                icon={TrendingUp}
                title="No activity yet"
                description="Send an email, run a workflow or connect a mailbox and your activity will appear here."
              />
            ) : (
              <div className="h-[260px] w-full" role="img" aria-label="Activity chart for the last 30 days">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={chartData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                    <defs>
                      <linearGradient id="dashReceived" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="hsl(var(--primary))" stopOpacity={0.32} />
                        <stop offset="95%" stopColor="hsl(var(--primary))" stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="dashSent" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#10b981" stopOpacity={0.3} />
                        <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                      </linearGradient>
                      <linearGradient id="dashAuto" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.25} />
                        <stop offset="95%" stopColor="#f59e0b" stopOpacity={0.02} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: 'var(--chart-text)' }} tickLine={false} axisLine={false} minTickGap={28} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'var(--chart-text)' }} tickLine={false} axisLine={false} width={42} />
                    <ReTooltip
                      contentStyle={{
                        background: 'hsl(var(--card))',
                        border: '1px solid hsl(var(--border))',
                        borderRadius: 12,
                        fontSize: 12,
                        color: 'hsl(var(--foreground))',
                        boxShadow: '0 12px 30px -12px rgb(15 23 42 / 0.25)',
                      }}
                      labelStyle={{ color: 'hsl(var(--foreground))', fontWeight: 600, marginBottom: 4 }}
                    />
                    <Area type="monotone" dataKey="received" name="Received" stroke="hsl(var(--primary))" strokeWidth={2} fill="url(#dashReceived)" />
                    <Area type="monotone" dataKey="sent" name="Sent" stroke="#10b981" strokeWidth={2} fill="url(#dashSent)" />
                    <Area type="monotone" dataKey="automationRuns" name="Automation runs" stroke="#f59e0b" strokeWidth={1.8} fill="url(#dashAuto)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" /> Received</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-emerald-500" /> Sent</span>
              <span className="inline-flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-amber-500" /> Automation runs</span>
            </div>
          </CardContent>
        </Card>

        {/* Needs attention */}
        <Card className="min-w-0">
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
                Needs your attention
              </CardTitle>
              <CardDescription>Agent proposals waiting for approval.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/agents">
                All runs <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="pt-1">
            {approvalsQuery.isLoading ? (
              <div className="space-y-3">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-16 w-full rounded-xl" />
                ))}
              </div>
            ) : approvalsQuery.isError ? (
              <ErrorState compact error={approvalsQuery.error} onRetry={() => approvalsQuery.refetch()} />
            ) : (approvalsQuery.data || []).length === 0 ? (
              <EmptyState
                compact
                icon={Bot}
                title="No approvals pending"
                description="When an agent prepares a reply, follow-up or campaign, it will wait here for your review."
                action={
                  <Button asChild size="sm" variant="outline">
                    <Link to="/agents">
                      <Bot className="h-3.5 w-3.5" /> Open Agent Activity
                    </Link>
                  </Button>
                }
              />
            ) : (
              <ul className="space-y-2.5">
                {approvalsQuery.data.map((run) => (
                  <li key={run.id}>
                    <Link
                      to="/agents"
                      className="block rounded-xl border border-border bg-background/50 p-3 transition hover:border-primary/35 hover:bg-primary/[0.03]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <Badge variant="warning" dot>Awaiting approval</Badge>
                        <span className="text-[10px] text-muted-foreground">{relativeFromNow(run.createdAt)}</span>
                      </div>
                      <p className="mt-1.5 line-clamp-1 text-sm font-semibold text-foreground">{run.agentLabel || run.agentType}</p>
                      <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{run.goal}</p>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <div className="mt-6 grid grid-cols-1 gap-5 xl:grid-cols-3">
        {/* Recent inbox */}
        <Card className="min-w-0 xl:col-span-2">
          <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
            <div className="min-w-0">
              <CardTitle className="flex items-center gap-2">
                <Inbox className="h-4 w-4 text-primary" aria-hidden="true" />
                Latest in your inbox
              </CardTitle>
              <CardDescription>Your most recent conversations across connected accounts.</CardDescription>
            </div>
            <Button asChild variant="ghost" size="sm">
              <Link to="/mail/inbox">
                Open inbox <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </Button>
          </CardHeader>
          <CardContent className="px-2 pb-2 pt-0 sm:px-3">
            {inboxQuery.isLoading ? (
              <div className="space-y-2 p-2">
                {[0, 1, 2, 3].map((i) => (
                  <Skeleton key={i} className="h-14 w-full rounded-xl" />
                ))}
              </div>
            ) : inboxQuery.isError ? (
              <ErrorState compact className="m-3" error={inboxQuery.error} onRetry={() => inboxQuery.refetch()} />
            ) : (inboxQuery.data || []).length === 0 ? (
              <EmptyState
                compact
                icon={Inbox}
                title="Your inbox is empty"
                description={connectedAccounts.length ? 'New messages will appear here once they are synced.' : 'Connect an account to start receiving messages.'}
              />
            ) : (
              <ul className="divide-y divide-border">
                {inboxQuery.data.map((m) => (
                  <li key={m.id}>
                    <button
                      type="button"
                      onClick={() => navigate(`/mail/inbox?message=${encodeURIComponent(m.id)}`)}
                      className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3"
                    >
                      <Avatar name={m.sender?.name} email={m.sender?.email} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className={cn('truncate text-sm', m.read ? 'font-medium text-foreground' : 'font-bold text-foreground')}>
                            {m.sender?.name || m.sender?.email}
                          </span>
                          <span className="shrink-0 text-[11px] text-muted-foreground">{formatListDate(m.receivedAt)}</span>
                        </span>
                        <span className={cn('block truncate text-[13px]', m.read ? 'text-muted-foreground' : 'font-semibold text-foreground')}>{m.subject || '(no subject)'}</span>
                        <span className="mt-0.5 line-clamp-1 block text-xs text-muted-foreground">{m.snippet}</span>
                      </span>
                      {!m.read && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        {/* Upcoming + snapshot */}
        <div className="space-y-5">
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-4 w-4 text-primary" aria-hidden="true" />
                  Upcoming sends
                </CardTitle>
                <CardDescription>Pending scheduled emails.</CardDescription>
              </div>
              <Button asChild variant="ghost" size="sm">
                <Link to="/scheduler">View all</Link>
              </Button>
            </CardHeader>
            <CardContent className="pt-1">
              {schedulesQuery.isLoading ? (
                <div className="space-y-2">
                  {[0, 1].map((i) => (
                    <Skeleton key={i} className="h-14 w-full rounded-xl" />
                  ))}
                </div>
              ) : (schedulesQuery.data || []).length === 0 ? (
                <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs leading-relaxed text-muted-foreground">
                  Nothing scheduled right now. Use <span className="font-semibold text-foreground">Schedule send</span> from the compose window to plan ahead.
                </p>
              ) : (
                <ul className="space-y-2.5">
                  {schedulesQuery.data.map((s) => (
                    <li key={s.id} className="rounded-xl border border-border bg-background/50 p-3">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold text-foreground">{s.subject || '(no subject)'}</p>
                        <StatusBadge status={s.status} />
                      </div>
                      <p className="mt-1 truncate text-xs text-muted-foreground">To {(s.to || []).join(', ') || '—'}</p>
                      <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                        <CalendarClock className="h-3 w-3" />
                        {formatDateTime(s.scheduledAt)} · {relativeFromNow(s.scheduledAt)}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle>Workspace snapshot</CardTitle>
              <CardDescription>Last 30 days at a glance.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5 pt-1">
              {overviewQuery.isLoading ? (
                <SkeletonCard className="border-0 p-0 shadow-none" />
              ) : (
                [
                  { icon: Megaphone, label: 'Campaign emails sent', value: overview?.campaigns?.sentInRange ?? 0 },
                  { icon: Sparkles, label: 'AI requests', value: overview?.ai?.rangeRequests ?? 0 },
                  { icon: Send, label: 'Follow-up steps sent', value: overview?.followups?.stepsSentInRange ?? 0 },
                  { icon: Bot, label: 'Agent runs', value: overview?.agents?.total ?? 0 },
                  { icon: Mail, label: 'Contacts reachable', value: overview?.contacts?.subscribed ?? 0 },
                ].map((row) => (
                  <div key={row.label} className="flex items-center justify-between gap-3 rounded-lg px-1 py-1.5 text-sm">
                    <span className="flex items-center gap-2 text-muted-foreground">
                      <row.icon className="h-3.5 w-3.5" aria-hidden="true" />
                      {row.label}
                    </span>
                    <span className="font-semibold text-foreground">{formatNumber(row.value)}</span>
                  </div>
                ))
              )}
              {overviewQuery.isError && (
                <p className="text-xs text-destructive">{getErrorMessage(overviewQuery.error)}</p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
