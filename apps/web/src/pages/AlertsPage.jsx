import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, BellRing, CheckCheck, Clock, Mail, RefreshCw, Siren, Sparkles, TriangleAlert,
} from 'lucide-react';
import { replyAgentApi } from '@/lib/endpoints.js';
import {
  browserAlertPermission, browserAlertsSupported, requestBrowserAlertPermission,
} from '@/lib/browser-alerts.js';
import { cn, formatDateTime, getErrorMessage, timeAgo } from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonList } from '@/components/ui/skeleton.jsx';
import { CategoryBadge, LanguageTag } from '@/components/reply-agent/ReplyAgentUi.jsx';

const PAGE_SIZE = 10;

function AlertCard({ alert, acknowledging, onAcknowledge, disabled }) {
  const urgent = alert.category === 'urgent';
  const open = !alert.acknowledged;
  return (
    <li
      className={cn(
        'card-surface overflow-hidden border-l-4',
        urgent ? 'border-l-rose-500' : 'border-l-amber-500',
        !open && 'opacity-90',
      )}
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-1.5">
          <CategoryBadge category={alert.category} />
          <LanguageTag language={alert.language} />
          {open ? (
            <Badge variant="danger" dot>Open</Badge>
          ) : (
            <Badge variant="success" dot>Acknowledged</Badge>
          )}
          {alert.status && <StatusBadge status={alert.status} />}
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {alert.alertAt ? `Flagged ${timeAgo(alert.alertAt)}` : `Received ${timeAgo(alert.receivedAt)}`}
          </span>
        </div>

        <div className="min-w-0">
          <p className="break-words font-display text-base font-semibold leading-snug tracking-tight text-foreground">
            {alert.subject || '(no subject)'}
          </p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">
            {alert.senderName ? `${alert.senderName} · ` : ''}{alert.sender}
            {alert.folder === 'spam' ? ' · found in Spam' : ''}
            {' · '}received {formatDateTime(alert.receivedAt)}
          </p>
        </div>

        {alert.summary && (
          <p className="flex items-start gap-1.5 rounded-xl bg-primary/[0.06] px-3.5 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span><span className="font-medium text-foreground">What the agent saw: </span>{alert.summary}</span>
          </p>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {alert.draftId && (
            <Button asChild size="sm" variant={open ? 'default' : 'outline'}>
              <Link to={`/approvals?draft=${encodeURIComponent(alert.draftId)}`}>
                {alert.draftStatus === 'sent' ? 'View sent reply' : alert.draftStatus === 'rejected' ? 'View rejected draft' : 'Review reply draft'}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
            </Button>
          )}
          {alert.emailMessageId && (
            <Button asChild size="sm" variant="outline">
              <Link to={`/mail/${alert.folder || 'inbox'}?message=${encodeURIComponent(alert.emailMessageId)}`}>
                <Mail className="h-3.5 w-3.5" aria-hidden="true" /> Open email
              </Link>
            </Button>
          )}
          {open && (
            <Button
              size="sm"
              variant="subtle"
              className="sm:ml-auto"
              onClick={() => onAcknowledge(alert.id)}
              loading={acknowledging}
              disabled={disabled}
            >
              {!acknowledging && <CheckCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              Acknowledge
            </Button>
          )}
          {!open && alert.alertAcknowledgedAt && (
            <span className="text-[11px] text-muted-foreground sm:ml-auto">
              Acknowledged {formatDateTime(alert.alertAcknowledgedAt)}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}

export default function AlertsPage() {
  usePageTitle('Alerts');
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('open');
  const [page, setPage] = useState(1);
  const [confirmAll, setConfirmAll] = useState(false);
  const [permission, setPermission] = useState(() => browserAlertPermission());

  useEffect(() => {
    setPage(1);
  }, [status]);

  const alertsQuery = useQuery({
    queryKey: ['reply-agent', 'alerts', { status, page }],
    queryFn: async () => {
      const res = await replyAgentApi.alerts({ status, page, limit: PAGE_SIZE });
      return {
        items: res.data || [],
        pagination: res.meta?.pagination || null,
        openCount: res.meta?.openCount ?? 0,
      };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  const overviewQuery = useQuery({
    queryKey: ['reply-agent', 'overview'],
    queryFn: async () => (await replyAgentApi.overview()).data,
    refetchInterval: 30_000,
  });
  const paused = Boolean(overviewQuery.data?.paused);

  function invalidate() {
    for (const key of [['reply-agent', 'alerts'], ['reply-agent', 'overview'], ['reply-agent', 'approvals'], ['notifications'], ['counts']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }

  const ackMutation = useMutation({
    mutationFn: async (id) => (await replyAgentApi.ackAlert(id)).data,
    onSuccess: () => {
      toast.success('Alert acknowledged');
      invalidate();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'The alert could not be acknowledged.')),
  });

  const ackAllMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.ackAllAlerts()).data,
    onSuccess: (data) => {
      setConfirmAll(false);
      toast.success(
        data.acknowledged > 0
          ? `Acknowledged ${data.acknowledged} alert${data.acknowledged === 1 ? '' : 's'}`
          : 'No open alerts were left',
      );
      invalidate();
    },
    onError: (err) => {
      setConfirmAll(false);
      toast.error(getErrorMessage(err, 'Alerts could not be acknowledged.'));
    },
  });

  async function enableDesktopAlerts() {
    const result = await requestBrowserAlertPermission();
    setPermission(result);
    if (result === 'granted') toast.success('Desktop alerts are on for new complaints and urgent emails');
    else if (result === 'denied') toast.info('Desktop alerts are blocked in your browser settings. In-app alerts still work.');
  }

  const items = alertsQuery.data?.items || [];
  const pagination = alertsQuery.data?.pagination || null;
  const openCount = alertsQuery.data?.openCount ?? 0;
  const supported = browserAlertsSupported();

  return (
    <div>
      <PageHeader
        title="Alerts"
        eyebrow="Reply agent"
        icon={Siren}
        description="Complaints and urgent emails are flagged here before any reply is written. Review the email and its draft, then acknowledge the alert once you have handled it. Acknowledging never sends anything."
        actions={
          <>
            <IconButton label="Refresh alerts" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => alertsQuery.refetch()}>
              <RefreshCw className={cn('h-4 w-4', alertsQuery.isFetching && 'animate-spin')} />
            </IconButton>
            {supported && permission !== 'granted' && permission !== 'unsupported' && (
              <Button variant="outline" size="sm" className="h-9" onClick={enableDesktopAlerts}>
                <BellRing className="h-4 w-4" aria-hidden="true" /> Enable desktop alerts
              </Button>
            )}
            {openCount > 0 && (
              <Button variant="outline" size="sm" className="h-9" onClick={() => setConfirmAll(true)} disabled={ackAllMutation.isPending}>
                <CheckCheck className="h-4 w-4" aria-hidden="true" /> Acknowledge all
              </Button>
            )}
          </>
        }
      />

      {paused && (
        <Alert variant="warning" className="mb-4" title="The reply agent is paused">
          New emails are logged but not classified, so no new alerts will be raised until you resume the agent on the Approvals page.
        </Alert>
      )}
      {supported && permission === 'denied' && (
        <Alert variant="info" className="mb-4">
          Desktop alerts are blocked in your browser settings. The bell in the top bar and this page still show every alert.
        </Alert>
      )}
      {supported && permission === 'granted' && (
        <p className="mb-4 inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
          <BellRing className="h-3.5 w-3.5" aria-hidden="true" /> Desktop alerts are on for new complaints and urgent emails
        </p>
      )}

      {/* Open-alert summary */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-card p-4 shadow-soft sm:flex-row sm:items-center sm:justify-between sm:p-5">
        <div className="flex items-center gap-3">
          <span className={cn(
            'flex h-11 w-11 shrink-0 items-center justify-center rounded-xl',
            openCount > 0 ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300' : 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
          )}>
            {openCount > 0 ? <TriangleAlert className="h-5 w-5" aria-hidden="true" /> : <CheckCheck className="h-5 w-5" aria-hidden="true" />}
          </span>
          <div>
            <p className="font-display text-xl font-bold tracking-tight text-foreground">
              {openCount > 0 ? `${openCount} open alert${openCount === 1 ? '' : 's'}` : 'No open alerts'}
            </p>
            <p className="text-xs text-muted-foreground">
              {openCount > 0
                ? 'Complaints and urgent emails wait here until you mark them handled. Drafts still need your approval before anything is sent.'
                : 'When the agent classifies an email as a complaint or urgent, it shows up here before any draft is written.'}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-1.5" role="group" aria-label="Filter alerts">
          {[{ value: 'open', label: 'Open' }, { value: 'all', label: 'All alerts' }].map((tab) => (
            <button
              key={tab.value}
              type="button"
              aria-pressed={status === tab.value}
              onClick={() => setStatus(tab.value)}
              className={cn(
                'rounded-full border px-3.5 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                status === tab.value
                  ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                  : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {alertsQuery.isLoading ? (
        <div className="card-surface p-5"><SkeletonList count={4} /></div>
      ) : alertsQuery.isError ? (
        <ErrorState title="Could not load alerts" error={alertsQuery.error} onRetry={() => alertsQuery.refetch()} />
      ) : items.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={Siren}
            title={status === 'open' ? 'No open alerts' : 'No alerts yet'}
            description={
              status === 'open'
                ? 'Complaints and urgent emails flagged by the reply agent appear here until you acknowledge them.'
                : 'Nothing has been flagged yet. When the agent classifies an inbound email as a complaint or urgent, it is recorded here with the sender, subject and language.'
            }
            action={status === 'all' ? (
              <Button asChild variant="outline" size="sm">
                <Link to="/approvals">Go to Approvals <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></Link>
              </Button>
            ) : undefined}
          />
        </div>
      ) : (
        <>
          <ul className={cn('space-y-2.5 transition-opacity', alertsQuery.isFetching && !alertsQuery.isLoading && 'opacity-70')}>
            {items.map((alert) => (
              <AlertCard
                key={alert.id}
                alert={alert}
                acknowledging={ackMutation.isPending && ackMutation.variables === alert.id}
                onAcknowledge={(id) => ackMutation.mutate(id)}
                disabled={ackMutation.isPending || ackAllMutation.isPending}
              />
            ))}
          </ul>
          {pagination && (
            <div className="card-surface mt-3 overflow-hidden">
              <Pagination pagination={pagination} itemLabel="alerts" onPageChange={setPage} className="border-t-0" />
            </div>
          )}
        </>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
        Alerts are raised before the agent drafts a reply. Acknowledging an alert marks it handled and clears the matching notification, but the draft still waits for your approval. Email content is treated as untrusted data, and the agent never sends on its own.
      </p>

      <ConfirmDialog
        open={confirmAll}
        onOpenChange={(next) => { if (!ackAllMutation.isPending) setConfirmAll(next); }}
        title="Acknowledge all open alerts?"
        description={`This marks ${openCount} open alert${openCount === 1 ? '' : 's'} as handled and clears the matching in-app notifications. Nothing is sent and drafts stay in Approvals for your decision.`}
        confirmLabel="Acknowledge all"
        icon={CheckCheck}
        loading={ackAllMutation.isPending}
        onConfirm={() => ackAllMutation.mutate()}
      />
    </div>
  );
}
