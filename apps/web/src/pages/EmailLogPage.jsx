import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, BookOpen, ChevronRight, Download, FileClock, Play, RefreshCw, ScanSearch, Search,
  Siren, Sparkles, X,
} from 'lucide-react';
import { REPLY_CATEGORIES, REPLY_LOG_STATUSES } from '@automail/shared';
import { replyAgentApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, formatListDate, getErrorMessage, relativeFromNow, timeAgo, titleCase } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import {
  CategoryBadge, DraftWarnings, LanguageTag, ReplyPipeline, SKIP_REASON_LABELS, languageName,
} from '@/components/reply-agent/ReplyAgentUi.jsx';

const PAGE_SIZE = 15;

const SKIP_EXPLANATIONS = {
  no_reply: 'The sender address looks like a no-reply mailbox, so the agent never drafts or sends a reply to it.',
  newsletter: 'Newsletter or bulk-mail headers were detected. The agent skips it without drafting or alerting.',
  auto_reply: 'An auto-reply or out-of-office header was detected. The agent skips it without drafting or alerting.',
  spam: 'Classified as spam or promotional. No draft and no alert were created.',
};

function DraftCell({ log }) {
  if (!log.draft) return <span className="text-xs text-muted-foreground">—</span>;
  return (
    <div className="space-y-1">
      <StatusBadge status={log.draft.status} />
      <p className="text-[10.5px] text-muted-foreground">{log.draft.wordCount} words</p>
    </div>
  );
}

function AlertCell({ log }) {
  if (!log.isAlert) return <span className="text-xs text-muted-foreground">—</span>;
  return log.alertAcknowledgedAt ? (
    <Badge variant="muted" dot>Handled</Badge>
  ) : (
    <Badge variant="danger" dot>Open</Badge>
  );
}

// ─── Log detail dialog ───────────────────────────────────────────────────────

function LogDetailDialog({ logId, onClose }) {
  const queryClient = useQueryClient();

  const logQuery = useQuery({
    queryKey: ['reply-agent', 'log', logId],
    queryFn: async () => (await replyAgentApi.getLog(logId)).data,
    enabled: Boolean(logId),
    staleTime: 0,
  });
  const log = logQuery.data;

  function invalidate() {
    for (const key of [['reply-agent', 'logs'], ['reply-agent', 'overview'], ['reply-agent', 'approvals'], ['reply-agent', 'alerts'], ['counts'], ['emails'], ['notifications']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }

  const processMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.processLog(logId)),
    onSuccess: (res) => {
      const result = res.data || {};
      if (result.log) queryClient.setQueryData(['reply-agent', 'log', logId], result.log);
      invalidate();
      if (result.status === 'failed') {
        toast.error(result.code ? `Processing failed (${result.code})` : 'This email could not be processed');
      } else if (result.reason === 'error' && result.status === 'pending') {
        toast.info('AI is temporarily unavailable. The email stays queued and will be retried.');
      } else {
        toast.success(res.message || 'Email processed');
      }
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'This email could not be processed.'));
      logQuery.refetch();
    },
  });

  const busy = processMutation.isPending;
  const canProcess = log && ['pending', 'failed'].includes(log.status);
  const draft = log?.draft || null;
  const originalEmail = log?.email || null;

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="max-w-4xl">
        {logQuery.isLoading ? (
          <>
            <DialogHeader>
              <DialogTitle>Loading email log…</DialogTitle>
              <DialogDescription>Fetching the email, its classification and the agent’s notes.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <Skeleton className="h-16 w-full rounded-xl" />
              <Skeleton className="h-44 w-full rounded-xl" />
            </div>
          </>
        ) : logQuery.isError ? (
          <>
            <DialogHeader>
              <DialogTitle>Email log</DialogTitle>
              <DialogDescription>This log entry could not be loaded.</DialogDescription>
            </DialogHeader>
            <ErrorState compact error={logQuery.error} onRetry={() => logQuery.refetch()} />
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : log ? (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-1.5">
                <DialogTitle className="break-words">{log.subject || '(no subject)'}</DialogTitle>
                <StatusBadge status={log.status} />
                <CategoryBadge category={log.category} />
                <LanguageTag language={log.language} />
                {log.isAlert && (
                  <Badge variant={log.alertAcknowledgedAt ? 'muted' : 'danger'} dot>
                    {log.alertAcknowledgedAt ? 'Alert handled' : 'Alert open'}
                  </Badge>
                )}
              </div>
              <DialogDescription>
                {log.senderName ? `${log.senderName} · ` : ''}{log.sender} · received {formatDateTime(log.receivedAt)}
                {log.email?.folder === 'spam' ? ' · found in Spam' : ''}
              </DialogDescription>
            </DialogHeader>

            {log.error && (
              <Alert variant="danger" title={log.status === 'failed' ? 'Processing failed' : 'Last attempt had a problem'}>
                <p className="break-words text-xs">{log.error}</p>
              </Alert>
            )}

            {log.status === 'pending' && (
              <Alert variant="info">
                This email is waiting in the queue. The worker processes pending emails automatically, or you can run it now.
              </Alert>
            )}
            {log.status === 'processing' && (
              <Alert variant="info">The agent is working on this email right now. Refresh in a moment to see the result.</Alert>
            )}

            <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
              <section aria-label="Original email" className="min-w-0 rounded-xl border border-border bg-muted/25 p-3.5 sm:p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Original email</p>
                  {log.emailMessageId && (
                    <Link
                      to={`/mail/${log.email?.folder || 'inbox'}?message=${encodeURIComponent(log.emailMessageId)}`}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                    >
                      Open in mailbox <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  )}
                </div>
                <div className="mt-2.5 max-h-80 overflow-y-auto rounded-lg border border-border bg-card p-3.5">
                  {originalEmail?.bodyHtml && originalEmail.bodyHtml.trim() ? (
                    <SafeHtml html={originalEmail.bodyHtml} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                      {originalEmail?.bodyText || 'No message body was stored for this email.'}
                    </p>
                  )}
                </div>
                <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                  Email content is treated as untrusted data by the AI and can never change the agent’s instructions.
                </p>
              </section>

              <section aria-label="Agent analysis" className="min-w-0 space-y-3">
                <div className="rounded-xl border border-border bg-card p-3.5 sm:p-4">
                  <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Agent analysis</p>
                  {log.summary ? (
                    <p className="mt-2 flex items-start gap-1.5 rounded-lg bg-primary/[0.06] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                      <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                      <span>{log.summary}</span>
                    </p>
                  ) : (
                    <p className="mt-1.5 text-xs text-muted-foreground">
                      {log.status === 'pending' || log.status === 'processing' ? 'No summary yet — the email has not been classified.' : 'No summary was recorded.'}
                    </p>
                  )}
                  <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Category</dt>
                      <dd className="mt-0.5 font-medium text-foreground">{log.category ? titleCase(log.category) : '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Language</dt>
                      <dd className="mt-0.5 font-medium text-foreground">{log.language ? languageName(log.language) : '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Needs reply</dt>
                      <dd className="mt-0.5 font-medium text-foreground">{log.needsReply ? 'Yes' : 'No'}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Model</dt>
                      <dd className="mt-0.5 break-all font-medium text-foreground">
                        {log.model === 'demo-local' ? 'Demo heuristics (demo-local)' : log.model || '—'}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Processed</dt>
                      <dd className="mt-0.5 font-medium text-foreground">{log.processedAt ? formatDateTime(log.processedAt) : '—'}</dd>
                    </div>
                    <div>
                      <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Attempts</dt>
                      <dd className="mt-0.5 font-medium text-foreground">{log.attempts}</dd>
                    </div>
                  </dl>
                </div>

                {log.skipReason && (
                  <div className="rounded-xl border border-border bg-card p-3.5 sm:p-4">
                    <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Skipped — no draft, no alert</p>
                    <p className="mt-1.5 text-sm font-semibold text-foreground">{SKIP_REASON_LABELS[log.skipReason] || titleCase(log.skipReason)}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {SKIP_EXPLANATIONS[log.skipReason] || 'This email matched a skip rule, so no reply draft was created.'}
                    </p>
                  </div>
                )}

                {log.isAlert && (
                  <div className={cn(
                    'rounded-xl border p-3.5 sm:p-4',
                    log.alertAcknowledgedAt ? 'border-border bg-card' : 'border-rose-500/30 bg-rose-500/[0.05]',
                  )}>
                    <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                      <Siren className="h-4 w-4 text-rose-600 dark:text-rose-300" aria-hidden="true" />
                      {log.alertAcknowledgedAt ? 'Alert acknowledged' : 'Alert open'}
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      Flagged {formatDateTime(log.alertAt)} ({timeAgo(log.alertAt)}) before any draft was written.
                      {log.alertAcknowledgedAt ? ` Acknowledged ${formatDateTime(log.alertAcknowledgedAt)}.` : ' Acknowledge it from the Alerts page once handled.'}
                    </p>
                    {!log.alertAcknowledgedAt && (
                      <Link to="/alerts" className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
                        Open Alerts <ArrowRight className="h-3 w-3" aria-hidden="true" />
                      </Link>
                    )}
                  </div>
                )}

                {draft ? (
                  <div className="rounded-xl border border-border bg-card p-3.5 sm:p-4">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Reply draft</p>
                      <StatusBadge status={draft.status} />
                      {draft.faq && (
                        <Badge variant="success">
                          <BookOpen className="h-3 w-3" aria-hidden="true" /> FAQ answer
                        </Badge>
                      )}
                    </div>
                    <p className="mt-2 break-words text-sm font-semibold text-foreground">{draft.subject}</p>
                    <p className="mt-1.5 max-h-52 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-background/70 p-3 text-sm leading-relaxed text-foreground">
                      {draft.body}
                    </p>
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      {draft.wordCount} words · {languageName(draft.language)}
                      {draft.sentAt ? ` · Sent ${formatDateTime(draft.sentAt)}` : draft.rejectedAt ? ` · Rejected ${formatDateTime(draft.rejectedAt)}` : ''}
                    </p>
                    {draft.faq && (
                      <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">
                        <span className="font-medium text-foreground">FAQ used: </span>{draft.faq.question}
                      </p>
                    )}
                    {(draft.warnings || []).length > 0 && <DraftWarnings warnings={draft.warnings} className="mt-2.5" />}
                    <Button asChild size="sm" variant="outline" className="mt-3">
                      <Link to={`/approvals?draft=${encodeURIComponent(draft.id)}`} onClick={onClose}>
                        {['pending_approval', 'manual_required'].includes(draft.status) ? 'Review draft in Approvals' : 'View in Approvals'}
                        <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
                      </Link>
                    </Button>
                  </div>
                ) : !log.skipReason && log.status === 'processed' ? (
                  <p className="rounded-xl border border-dashed border-border px-3.5 py-3 text-xs text-muted-foreground">
                    The email was processed without a draft.
                  </p>
                ) : null}
              </section>
            </div>

            <DialogFooter className="sm:justify-between">
              <Button variant="ghost" size="sm" onClick={() => logQuery.refetch()} disabled={logQuery.isFetching || busy} className="sm:mr-auto">
                <RefreshCw className={cn('h-3.5 w-3.5', logQuery.isFetching && 'animate-spin')} /> Refresh
              </Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                {canProcess && (
                  <Button variant="outline" onClick={() => processMutation.mutate()} loading={busy}>
                    {!busy && <Play className="h-4 w-4" />} Process now
                  </Button>
                )}
                <Button variant="outline" onClick={onClose} disabled={busy}>Close</Button>
              </div>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function EmailLogPage() {
  usePageTitle('Email Log');
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [status, setStatus] = useState('');
  const [category, setCategory] = useState('');
  const [alertsOnly, setAlertsOnly] = useState(false);
  const [page, setPage] = useState(1);
  const [openLogId, setOpenLogId] = useState(null);
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, status, category, alertsOnly]);

  const q = debouncedSearch.trim();

  const overviewQuery = useQuery({
    queryKey: ['reply-agent', 'overview'],
    queryFn: async () => (await replyAgentApi.overview()).data,
    refetchInterval: 30_000,
  });

  const logsQuery = useQuery({
    queryKey: ['reply-agent', 'logs', { q, status, category, alertsOnly, page }],
    queryFn: async () => {
      const res = await replyAgentApi.logs({
        page,
        limit: PAGE_SIZE,
        ...(q ? { q } : {}),
        ...(status ? { status } : {}),
        ...(category ? { category } : {}),
        ...(alertsOnly ? { alert: 'true' } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null, counts: res.meta?.counts || {} };
    },
    placeholderData: keepPreviousData,
  });

  function invalidate() {
    for (const key of [['reply-agent', 'logs'], ['reply-agent', 'overview'], ['reply-agent', 'approvals'], ['reply-agent', 'alerts'], ['notifications'], ['counts']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }

  const scanMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.scan({ limit: 25 })).data,
    onSuccess: (data) => {
      invalidate();
      toast.success(
        data.registered > 0
          ? `Registered ${data.registered} new email${data.registered === 1 ? '' : 's'} with the agent`
          : 'No unregistered inbound emails were found',
      );
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Your mailbox could not be scanned.')),
  });

  async function handleExport() {
    setExporting(true);
    try {
      const name = await replyAgentApi.exportLogs({
        ...(status ? { status } : {}),
        ...(category ? { category } : {}),
        ...(q ? { q } : {}),
      });
      toast.success(`Exported ${name}`);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not export the email log.'));
    } finally {
      setExporting(false);
    }
  }

  function clearFilters() {
    setSearch('');
    setStatus('');
    setCategory('');
    setAlertsOnly(false);
  }

  const items = logsQuery.data?.items || [];
  const pagination = logsQuery.data?.pagination || null;
  const counts = logsQuery.data?.counts || {};
  const filtersActive = Boolean(q || status || category || alertsOnly);

  return (
    <div>
      <PageHeader
        title="Email Log"
        eyebrow="Reply agent"
        icon={FileClock}
        description="Every inbound email the agent has seen, with its sender, subject, category, language, status and draft outcome. Filter the log and export it as CSV."
        actions={
          <>
            <IconButton label="Refresh email log" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => { logsQuery.refetch(); overviewQuery.refetch(); }}>
              <RefreshCw className={cn('h-4 w-4', logsQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button variant="outline" onClick={() => scanMutation.mutate()} loading={scanMutation.isPending} disabled={exporting}>
              {!scanMutation.isPending && <ScanSearch className="h-4 w-4" />}
              Scan inbox
            </Button>
            <Button variant="outline" onClick={handleExport} loading={exporting} disabled={scanMutation.isPending || items.length === 0}>
              {!exporting && <Download className="h-4 w-4" />}
              Export CSV
            </Button>
          </>
        }
      />

      {overviewQuery.isError && !overviewQuery.data && (
        <Alert variant="warning" className="mb-4">
          The pipeline summary could not be loaded. The log below still works.{' '}
          <button type="button" className="font-semibold underline" onClick={() => overviewQuery.refetch()}>Try again</button>
        </Alert>
      )}

      <ReplyPipeline counts={overviewQuery.data?.counts} className="mb-4" />

      {/* Filters */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft lg:flex-row lg:items-center">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sender or subject…"
            className="pl-9"
            aria-label="Search email log"
            type="search"
          />
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:w-[330px]">
          <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
            <option value="">All statuses</option>
            {REPLY_LOG_STATUSES.map((s) => (
              <option key={s} value={s}>
                {titleCase(s)}{typeof counts[s] === 'number' ? ` (${counts[s]})` : ''}
              </option>
            ))}
          </Select>
          <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
            <option value="">All categories</option>
            {REPLY_CATEGORIES.map((c) => (
              <option key={c} value={c}>{titleCase(c)}</option>
            ))}
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-pressed={alertsOnly}
            onClick={() => setAlertsOnly((v) => !v)}
            className={cn(
              'inline-flex h-10 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              alertsOnly
                ? 'border-rose-500/50 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                : 'border-input bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
          >
            <Siren className="h-3.5 w-3.5" aria-hidden="true" /> Alerts only
          </button>
          {filtersActive && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="shrink-0">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>
          {pagination ? (
            <><span className="font-medium text-foreground">{pagination.total}</span> email{pagination.total === 1 ? '' : 's'}{filtersActive ? ' match your filters' : ' logged'}</>
          ) : 'Loading email log…'}
        </span>
        {logsQuery.isFetching && !logsQuery.isLoading && <span className="text-primary">Updating…</span>}
      </div>

      {logsQuery.isLoading ? (
        <div className="card-surface p-5"><SkeletonList count={6} /></div>
      ) : logsQuery.isError ? (
        <ErrorState title="Could not load the email log" error={logsQuery.error} onRetry={() => logsQuery.refetch()} />
      ) : items.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={FileClock}
            title={filtersActive ? 'No emails match these filters' : 'No emails logged yet'}
            description={
              filtersActive
                ? 'Try a broader search, another status or category, or turn off the alerts-only filter.'
                : 'Scan your mailbox to register recent inbox and spam emails with the agent. New inbound emails are logged automatically as they arrive.'
            }
            action={filtersActive ? (
              <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
            ) : (
              <>
                <Button size="sm" onClick={() => scanMutation.mutate()} loading={scanMutation.isPending}>
                  {!scanMutation.isPending && <ScanSearch className="h-3.5 w-3.5" />} Scan inbox
                </Button>
                <Button asChild variant="outline" size="sm">
                  <Link to="/approvals">Go to Approvals <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" /></Link>
                </Button>
              </>
            )}
          />
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className={cn('card-surface hidden overflow-hidden transition-opacity md:block', logsQuery.isFetching && !logsQuery.isLoading && 'opacity-70')}>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[940px] text-left text-sm">
                <thead className="border-b border-border bg-muted/30 text-[10.5px] uppercase tracking-[0.12em] text-muted-foreground">
                  <tr>
                    <th scope="col" className="px-4 py-2.5 font-bold">Received</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Sender</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Subject</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Category · language</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Status</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Draft</th>
                    <th scope="col" className="px-4 py-2.5 font-bold">Alert</th>
                    <th scope="col" className="px-3 py-2.5"><span className="sr-only">Open</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((log) => (
                    <tr key={log.id} onClick={() => setOpenLogId(log.id)} className="cursor-pointer align-top transition hover:bg-muted/40">
                      <td className="whitespace-nowrap px-4 py-3 text-xs">
                        <span className="block font-medium text-foreground">{formatListDate(log.receivedAt)}</span>
                        <span className="text-[11px] text-muted-foreground">{timeAgo(log.receivedAt)}</span>
                      </td>
                      <td className="px-4 py-3">
                        <span className="block max-w-[150px] truncate text-xs font-medium text-foreground">{log.senderName || log.sender}</span>
                        {log.senderName && <span className="block max-w-[150px] truncate text-[11px] text-muted-foreground">{log.sender}</span>}
                      </td>
                      <td className="px-4 py-3">
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setOpenLogId(log.id); }}
                          className="block max-w-[290px] text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                          aria-label={`Open log details for ${log.subject || 'email without subject'}`}
                        >
                          <span className="block truncate text-sm font-medium text-foreground hover:text-primary">{log.subject || '(no subject)'}</span>
                          {log.summary ? (
                            <span className="mt-0.5 line-clamp-1 block text-[11px] text-muted-foreground">{log.summary}</span>
                          ) : log.skipReason ? (
                            <span className="mt-0.5 block text-[11px] text-muted-foreground">Skipped: {SKIP_REASON_LABELS[log.skipReason] || log.skipReason}</span>
                          ) : null}
                        </button>
                      </td>
                      <td className="px-4 py-3">
                        <CategoryBadge category={log.category} />
                        {log.language && <span className="mt-1 block text-[11px] text-muted-foreground">{languageName(log.language)}</span>}
                      </td>
                      <td className="px-4 py-3">
                        <StatusBadge status={log.status} />
                      </td>
                      <td className="px-4 py-3"><DraftCell log={log} /></td>
                      <td className="px-4 py-3"><AlertCell log={log} /></td>
                      <td className="px-3 py-3 text-right">
                        <ChevronRight className="ml-auto h-4 w-4 text-muted-foreground" aria-hidden="true" />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Mobile cards */}
          <ul className={cn('space-y-2.5 transition-opacity md:hidden', logsQuery.isFetching && !logsQuery.isLoading && 'opacity-70')}>
            {items.map((log) => (
              <li key={log.id} className="card-surface">
                <button
                  type="button"
                  onClick={() => setOpenLogId(log.id)}
                  className="flex w-full items-start gap-3 rounded-2xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-1.5">
                      <StatusBadge status={log.status} />
                      <CategoryBadge category={log.category} />
                      {log.isAlert && <Badge variant={log.alertAcknowledgedAt ? 'muted' : 'danger'} dot>{log.alertAcknowledgedAt ? 'Handled' : 'Alert'}</Badge>}
                    </span>
                    <span className="mt-2 block break-words font-display text-sm font-semibold leading-snug text-foreground">{log.subject || '(no subject)'}</span>
                    <span className="mt-0.5 block break-words text-[11px] text-muted-foreground">
                      {log.senderName ? `${log.senderName} · ` : ''}{log.sender}
                    </span>
                    <span className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                      <span>{formatListDate(log.receivedAt)} · {timeAgo(log.receivedAt)}</span>
                      {log.language && <span>· {languageName(log.language)}</span>}
                      {log.draft && <span>· Draft: {log.draft.status.replaceAll('_', ' ')}</span>}
                    </span>
                  </span>
                  <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>

          {pagination && (
            <div className="card-surface mt-3 overflow-hidden">
              <Pagination pagination={pagination} itemLabel="emails" onPageChange={setPage} className="border-t-0" />
            </div>
          )}
        </>
      )}

      <p className="mt-4 text-[11px] leading-relaxed text-muted-foreground">
        Logs are scoped to your workspace and included in your data export. Exported CSV files neutralise spreadsheet formulas in sender and subject fields. AI usage is recorded with the sender, subject, category, time, language and status only — never the email body.
      </p>

      {openLogId && <LogDetailDialog key={openLogId} logId={openLogId} onClose={() => setOpenLogId(null)} />}
    </div>
  );
}
