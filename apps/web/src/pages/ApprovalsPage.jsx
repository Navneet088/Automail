import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, BookOpen, CheckCircle2, ClipboardCheck, Clock, Languages, Play, RefreshCw,
  ScanSearch, Search, Send, Siren, Sparkles, ThumbsDown, Timer, TriangleAlert, XCircle,
} from 'lucide-react';
import { REPLY_DRAFT_MAX_WORDS } from '@automail/shared';
import { replyAgentApi } from '@/lib/endpoints.js';
import { cn, formatDateTime, getErrorMessage, relativeFromNow, timeAgo } from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import {
  CategoryBadge, DraftWarnings, LanguageTag, ReplyPipeline, countWords, languageName,
} from '@/components/reply-agent/ReplyAgentUi.jsx';

const PAGE_SIZE = 8;

const STATUS_TABS = [
  { value: 'pending', label: 'Needs review', countKey: 'pending' },
  { value: 'pending_approval', label: 'Awaiting approval', countKey: 'pending_approval' },
  { value: 'manual_required', label: 'Manual review', countKey: 'manual_required' },
  { value: 'sent', label: 'Sent', countKey: 'sent' },
  { value: 'rejected', label: 'Rejected', countKey: 'rejected' },
  { value: 'all', label: 'All', countKey: 'all' },
];

function truncateText(text, length = 180) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (s.length <= length) return s;
  return `${s.slice(0, length - 1).trimEnd()}…`;
}

// ─── Draft card ──────────────────────────────────────────────────────────────

function DraftCard({ draft, onReview }) {
  const original = draft.originalEmail || {};
  const snippet = truncateText(draft.body, 190);
  return (
    <li className="card-surface transition hover:border-primary/30">
      <button
        type="button"
        onClick={() => onReview(draft.id)}
        className="flex w-full flex-col gap-3 rounded-2xl p-4 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:p-5"
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={draft.status} />
          <CategoryBadge category={original.category} />
          <LanguageTag language={draft.language || original.language} />
          {original.isAlert && (
            <Badge variant="danger" dot>
              {original.alertAcknowledged ? 'Alert acknowledged' : 'Alert open'}
            </Badge>
          )}
          {draft.faq && (
            <Badge variant="success">
              <BookOpen className="h-3 w-3" aria-hidden="true" /> FAQ answer
            </Badge>
          )}
          {draft.editedByUser && <Badge variant="muted">Edited</Badge>}
          <span className="ml-auto inline-flex items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="h-3 w-3" aria-hidden="true" />
            {draft.status === 'sent' && draft.sentAt ? `Sent ${timeAgo(draft.sentAt)}` : draft.status === 'rejected' && draft.rejectedAt ? `Rejected ${timeAgo(draft.rejectedAt)}` : `Received ${timeAgo(original.receivedAt)}`}
          </span>
        </div>

        <div className="min-w-0">
          <p className="break-words font-display text-base font-semibold leading-snug tracking-tight text-foreground">
            {draft.subject || '(no subject)'}
          </p>
          <p className="mt-0.5 break-words text-xs text-muted-foreground">
            To {original.senderName ? `${original.senderName} · ` : ''}{original.sender || 'unknown sender'}
            {original.subject ? <> · Re: “{truncateText(original.subject, 70)}”</> : null}
          </p>
        </div>

        {snippet && (
          <p className="rounded-xl border border-border bg-muted/30 px-3.5 py-2.5 text-sm leading-relaxed text-foreground/85">
            {snippet}
          </p>
        )}

        {draft.status === 'manual_required' && (
          <p className="flex items-start gap-1.5 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
            <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            The AI draft went over {REPLY_DRAFT_MAX_WORDS} words even after a retry. Edit it down and approve, or reject it.
          </p>
        )}
        {draft.sendError && draft.status !== 'sent' && (
          <p className="text-xs leading-relaxed text-destructive">Last send attempt failed: {draft.sendError}</p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className={cn('font-medium', draft.wordCount > REPLY_DRAFT_MAX_WORDS && 'text-destructive')}>
              {draft.wordCount} / {REPLY_DRAFT_MAX_WORDS} words
            </span>
            <span>{languageName(draft.language || original.language)}</span>
            {(draft.warnings || []).length > 0 && (
              <span className="font-medium text-amber-700 dark:text-amber-300">{(draft.warnings || []).length} check{(draft.warnings || []).length === 1 ? '' : 's'} flagged</span>
            )}
          </span>
          <span className="inline-flex items-center gap-1 font-semibold text-primary">
            {draft.status === 'sent' || draft.status === 'rejected' ? 'View reply' : 'Review draft'} <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </div>
      </button>
    </li>
  );
}

// ─── Review dialog ───────────────────────────────────────────────────────────

function ReviewDialog({ draftId, onClose }) {
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [initialized, setInitialized] = useState(false);
  const [confirming, setConfirming] = useState(null); // 'approve' | 'reject'
  const [actionError, setActionError] = useState('');

  const draftQuery = useQuery({
    queryKey: ['reply-agent', 'draft', draftId],
    queryFn: async () => (await replyAgentApi.getDraft(draftId)).data,
    enabled: Boolean(draftId),
    staleTime: 0,
  });
  const draft = draftQuery.data;

  useEffect(() => {
    if (draft && !initialized) {
      setSubject(draft.subject || '');
      setBody(draft.body || '');
      setInitialized(true);
    }
  }, [draft, initialized]);

  function invalidateAfterChange() {
    for (const key of [['reply-agent', 'overview'], ['reply-agent', 'approvals'], ['reply-agent', 'logs'], ['reply-agent', 'alerts'], ['counts'], ['emails'], ['notifications']]) {
      queryClient.invalidateQueries({ queryKey: key });
    }
  }

  const saveMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.updateDraft(draftId, { subject: subject.trim(), body: body.trim() })).data,
    onSuccess: (updated) => {
      setActionError('');
      setConfirming(null);
      queryClient.setQueryData(['reply-agent', 'draft', draftId], updated);
      setSubject(updated.subject || '');
      setBody(updated.body || '');
      invalidateAfterChange();
      toast.success(updated.status === 'pending_approval' && draft?.status === 'manual_required'
        ? 'Draft saved and moved to awaiting approval'
        : 'Draft saved');
    },
    onError: (err) => {
      const msg = getErrorMessage(err, 'The draft could not be saved.');
      setActionError(msg);
      toast.error(msg);
    },
  });

  const approveMutation = useMutation({
    mutationFn: async () => {
      const dirty = subject.trim() !== (draft?.subject || '') || body.trim() !== (draft?.body || '');
      const payload = dirty ? { subject: subject.trim(), body: body.trim() } : {};
      return (await replyAgentApi.approveDraft(draftId, payload)).data;
    },
    onSuccess: (data) => {
      setActionError('');
      setConfirming(null);
      if (data.draft) {
        queryClient.setQueryData(['reply-agent', 'draft', draftId], data.draft);
        setSubject(data.draft.subject || '');
        setBody(data.draft.body || '');
      }
      invalidateAfterChange();
      toast.success(data.idempotent ? 'This reply had already been sent' : 'Reply approved and sent');
    },
    onError: (err) => {
      const msg = getErrorMessage(err, 'The reply could not be sent.');
      setActionError(msg);
      setConfirming(null);
      toast.error(msg);
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.rejectDraft(draftId)).data,
    onSuccess: (data) => {
      setActionError('');
      setConfirming(null);
      if (data.draft) queryClient.setQueryData(['reply-agent', 'draft', draftId], data.draft);
      invalidateAfterChange();
      toast.success(data.idempotent ? 'This draft was already rejected' : 'Draft rejected — nothing was sent');
    },
    onError: (err) => {
      const msg = getErrorMessage(err, 'The draft could not be rejected.');
      setActionError(msg);
      setConfirming(null);
      toast.error(msg);
    },
  });

  const busy = saveMutation.isPending || approveMutation.isPending || rejectMutation.isPending;
  const editable = Boolean(draft && ['pending_approval', 'manual_required'].includes(draft.status));
  const wordCount = countWords(body);
  const overLimit = wordCount > REPLY_DRAFT_MAX_WORDS;
  const trimmedSubject = subject.trim();
  const trimmedBody = body.trim();
  const dirty = Boolean(draft && (trimmedSubject !== (draft.subject || '') || trimmedBody !== (draft.body || '')));
  const canApprove = editable && trimmedSubject.length > 0 && trimmedBody.length > 0 && !overLimit && !busy;
  const canSave = editable && dirty && trimmedSubject.length > 0 && trimmedBody.length > 0 && !overLimit && !busy;
  const original = draft?.originalEmail || null;

  return (
    <Dialog open onOpenChange={(next) => { if (!next && !busy) onClose(); }}>
      <DialogContent className="max-w-5xl">
        {draftQuery.isLoading ? (
          <>
            <DialogHeader>
              <DialogTitle>Loading reply draft…</DialogTitle>
              <DialogDescription>Fetching the original email and the agent’s draft.</DialogDescription>
            </DialogHeader>
            <div className="grid gap-4 lg:grid-cols-2">
              <Skeleton className="h-64 w-full rounded-xl" />
              <div className="space-y-3">
                <Skeleton className="h-10 w-full rounded-lg" />
                <Skeleton className="h-44 w-full rounded-xl" />
              </div>
            </div>
          </>
        ) : draftQuery.isError ? (
          <>
            <DialogHeader>
              <DialogTitle>Reply draft</DialogTitle>
              <DialogDescription>This draft could not be loaded.</DialogDescription>
            </DialogHeader>
            <ErrorState compact error={draftQuery.error} onRetry={() => draftQuery.refetch()} />
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : draft ? (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-1.5">
                <DialogTitle>Review reply</DialogTitle>
                <StatusBadge status={draft.status} />
                <CategoryBadge category={original?.category} />
                <LanguageTag language={draft.language || original?.language} />
                {original?.isAlert && (
                  <Badge variant="danger" dot>{original.alertAcknowledged ? 'Alert acknowledged' : 'Alert open'}</Badge>
                )}
              </div>
              <DialogDescription>
                {draft.status === 'pending_approval' && 'Check the draft, edit it if you like, then approve to send. Nothing is sent until you approve.'}
                {draft.status === 'manual_required' && `The AI draft went over ${REPLY_DRAFT_MAX_WORDS} words. Shorten it to move it back to awaiting approval, or reject it.`}
                {draft.status === 'sent' && 'This reply has been approved and sent. It is kept here for your records.'}
                {draft.status === 'rejected' && 'This draft was rejected. Nothing was sent.'}
                {draft.status === 'approved' && 'This reply is being sent right now. Refresh in a moment if the status does not update.'}
              </DialogDescription>
            </DialogHeader>

            {actionError && <Alert variant="danger" onDismiss={() => setActionError('')}>{actionError}</Alert>}

            {draft.sendError && editable && (
              <Alert variant="danger" title="The last send attempt failed">
                <p className="break-words text-xs">{draft.sendError} Check your connected account, then try approving again.</p>
              </Alert>
            )}

            <div className="grid gap-4 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
              {/* Original email */}
              <section aria-label="Original email" className="min-w-0 rounded-xl border border-border bg-muted/25 p-3.5 sm:p-4">
                <div className="flex flex-wrap items-center gap-1.5">
                  <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Original email</p>
                  {original?.emailMessageId && (
                    <Link
                      to={`/mail/${original.folder || 'inbox'}?message=${encodeURIComponent(original.emailMessageId)}`}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                    >
                      Open in mailbox <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  )}
                </div>
                <p className="mt-2 break-words text-sm font-semibold text-foreground">{original?.subject || '(no subject)'}</p>
                <p className="mt-0.5 break-words text-xs text-muted-foreground">
                  {original?.senderName ? `${original.senderName} · ` : ''}{original?.sender || 'Unknown sender'}
                </p>
                <p className="mt-0.5 text-[11px] text-muted-foreground">
                  {formatDateTime(original?.receivedAt)} · {relativeFromNow(original?.receivedAt)}
                </p>
                {original?.summary && (
                  <p className="mt-2.5 flex items-start gap-1.5 rounded-lg bg-primary/[0.06] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
                    <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                    <span><span className="font-medium text-foreground">Agent summary: </span>{original.summary}</span>
                  </p>
                )}
                <div className="mt-3 max-h-60 overflow-y-auto rounded-lg border border-border bg-card p-3.5">
                  {original?.bodyHtml && original.bodyHtml.trim() ? (
                    <SafeHtml html={original.bodyHtml} />
                  ) : (
                    <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-foreground">
                      {original?.body || 'No message body was stored for this email.'}
                    </p>
                  )}
                </div>
              </section>

              {/* Draft */}
              <section aria-label="Reply draft" className="min-w-0 space-y-3.5">
                {editable ? (
                  <>
                    <Field label="Subject" htmlFor="reply-draft-subject" required>
                      <Input
                        id="reply-draft-subject"
                        value={subject}
                        onChange={(e) => { setSubject(e.target.value); setConfirming(null); }}
                        disabled={busy}
                        maxLength={300}
                        autoComplete="off"
                      />
                    </Field>
                    <Field
                      label="Reply body"
                      htmlFor="reply-draft-body"
                      required
                      hint={`${wordCount} / ${REPLY_DRAFT_MAX_WORDS} words`}
                    >
                      <Textarea
                        id="reply-draft-body"
                        rows={10}
                        value={body}
                        onChange={(e) => { setBody(e.target.value); setConfirming(null); }}
                        disabled={busy}
                        invalid={overLimit}
                        className="min-h-[220px] text-sm"
                      />
                    </Field>
                    <div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                        <div
                          className={cn(
                            'h-full rounded-full transition-[width] duration-200',
                            overLimit ? 'bg-destructive' : wordCount > 100 ? 'bg-amber-500' : 'bg-emerald-500',
                          )}
                          style={{ width: `${Math.min(100, (wordCount / REPLY_DRAFT_MAX_WORDS) * 100)}%` }}
                        />
                      </div>
                      {overLimit && (
                        <p className="mt-1.5 text-xs font-medium text-destructive" role="alert">
                          Cut {wordCount - REPLY_DRAFT_MAX_WORDS} word{wordCount - REPLY_DRAFT_MAX_WORDS === 1 ? '' : 's'}. Drafts must stay at {REPLY_DRAFT_MAX_WORDS} words or fewer.
                        </p>
                      )}
                      {!overLimit && draft.status === 'manual_required' && (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          Within the limit — saving moves this draft back to awaiting approval.
                        </p>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="space-y-2.5">
                    <div>
                      <p className="text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">Reply sent</p>
                      <p className="mt-1 break-words font-display text-base font-semibold text-foreground">{draft.subject}</p>
                    </div>
                    <div className="whitespace-pre-wrap break-words rounded-xl border border-border bg-card p-3.5 text-sm leading-relaxed text-foreground">
                      {draft.body}
                    </div>
                    <p className="text-[11px] text-muted-foreground">
                      {draft.wordCount} words · {languageName(draft.language)}
                      {draft.sentAt ? ` · Sent ${formatDateTime(draft.sentAt)}` : draft.rejectedAt ? ` · Rejected ${formatDateTime(draft.rejectedAt)}` : ''}
                    </p>
                  </div>
                )}

                {draft.status === 'sent' && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-3.5">
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
                    <div className="min-w-0 text-xs leading-relaxed">
                      <p className="font-semibold text-foreground">Sent {formatDateTime(draft.sentAt)}</p>
                      {draft.sentMessageId && <p className="mt-0.5 break-all font-mono text-[10.5px] text-muted-foreground">Message ID: {draft.sentMessageId}</p>}
                    </div>
                  </div>
                )}
                {draft.status === 'rejected' && (
                  <div className="flex items-start gap-2.5 rounded-xl border border-border bg-muted/30 p-3.5">
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      Rejected{draft.rejectedAt ? ` ${formatDateTime(draft.rejectedAt)}` : ''}. Nothing was sent to {original?.sender || 'the sender'}.
                    </p>
                  </div>
                )}

                {(draft.warnings || []).length > 0 && (
                  <DraftWarnings
                    warnings={draft.warnings}
                    title={dirty ? 'Checks flagged on the saved draft — save to re-check your edits' : 'Check before sending'}
                  />
                )}

                {draft.faq ? (
                  <div className="rounded-xl border border-border bg-card p-3.5">
                    <p className="flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.14em] text-muted-foreground">
                      <BookOpen className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" /> Grounded in your FAQ
                    </p>
                    <p className="mt-1.5 text-xs font-semibold text-foreground">{draft.faq.question}</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{draft.faq.answer}</p>
                    <Link to="/faq" className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold text-primary hover:underline">
                      Manage FAQs <ArrowRight className="h-3 w-3" aria-hidden="true" />
                    </Link>
                  </div>
                ) : (
                  <p className="flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
                    <Languages className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    No FAQ matched this email, so the draft uses a holding reply in {languageName(draft.language)}. Add an FAQ to answer this kind of question directly.
                  </p>
                )}
              </section>
            </div>

            {editable && dirty && (
              <p className="text-xs text-muted-foreground">
                Unsaved edits. Approving sends the text above; saving keeps it as a draft for later.
              </p>
            )}

            {/* Inline confirmation steps (kept inside the dialog to avoid stacked modals) */}
            {confirming === 'approve' && (
              <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/[0.06] p-3.5">
                <p className="text-sm font-semibold text-foreground">Approve and send this reply?</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  The reply goes to <span className="font-medium text-foreground">{original?.sender || 'the sender'}</span> from your connected account{dirty ? ', using your edits' : ''}. It is sent once and cannot be unsent.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="success" onClick={() => approveMutation.mutate()} loading={approveMutation.isPending} disabled={rejectMutation.isPending || !canApprove}>
                    {!approveMutation.isPending && <Send className="h-3.5 w-3.5" />} Approve &amp; send
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming(null)} disabled={approveMutation.isPending}>Cancel</Button>
                </div>
              </div>
            )}
            {confirming === 'reject' && (
              <div className="rounded-xl border border-border bg-muted/30 p-3.5">
                <p className="text-sm font-semibold text-foreground">Reject this draft?</p>
                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  Nothing will be sent. The draft is kept under Rejected so you can see what the agent suggested.
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" variant="destructive" onClick={() => rejectMutation.mutate()} loading={rejectMutation.isPending} disabled={approveMutation.isPending}>
                    {!rejectMutation.isPending && <ThumbsDown className="h-3.5 w-3.5" />} Reject draft
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => setConfirming(null)} disabled={rejectMutation.isPending}>Cancel</Button>
                </div>
              </div>
            )}

            <DialogFooter className="sm:justify-between">
              {editable ? (
                <>
                  <Button
                    variant="outline"
                    size="sm"
                    className="text-destructive hover:bg-destructive/10 hover:text-destructive sm:mr-auto"
                    onClick={() => setConfirming('reject')}
                    disabled={busy || confirming === 'reject'}
                  >
                    <ThumbsDown className="h-3.5 w-3.5" /> Reject
                  </Button>
                  <div className="flex flex-col-reverse gap-2 sm:flex-row">
                    <Button
                      variant="outline"
                      onClick={() => saveMutation.mutate()}
                      loading={saveMutation.isPending}
                      disabled={!canSave || approveMutation.isPending}
                    >
                      Save changes
                    </Button>
                    <Button
                      variant="success"
                      onClick={() => setConfirming('approve')}
                      disabled={!canApprove || confirming === 'approve'}
                    >
                      <Send className="h-4 w-4" /> Approve &amp; send
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  <Button variant="ghost" size="sm" onClick={() => draftQuery.refetch()} disabled={draftQuery.isFetching || busy} className="sm:mr-auto">
                    <RefreshCw className={cn('h-3.5 w-3.5', draftQuery.isFetching && 'animate-spin')} /> Refresh
                  </Button>
                  <Button variant="outline" onClick={onClose}>Close</Button>
                </>
              )}
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function ApprovalsPage() {
  usePageTitle('Approvals');
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const draftId = searchParams.get('draft');

  const [status, setStatus] = useState('pending');
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [page, setPage] = useState(1);

  useEffect(() => {
    setPage(1);
  }, [debouncedSearch, status]);

  const overviewQuery = useQuery({
    queryKey: ['reply-agent', 'overview'],
    queryFn: async () => (await replyAgentApi.overview()).data,
    refetchInterval: 30_000,
  });
  const overview = overviewQuery.data;

  const approvalsQuery = useQuery({
    queryKey: ['reply-agent', 'approvals', { status, q: debouncedSearch.trim(), page }],
    queryFn: async () => {
      const res = await replyAgentApi.approvals({
        status,
        page,
        limit: PAGE_SIZE,
        ...(debouncedSearch.trim() ? { q: debouncedSearch.trim() } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null, counts: res.meta?.counts || {} };
    },
    placeholderData: keepPreviousData,
  });

  const refreshAll = () => {
    queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
    queryClient.invalidateQueries({ queryKey: ['counts'] });
  };

  const pauseMutation = useMutation({
    mutationFn: async (paused) => (await replyAgentApi.setPaused(paused)).data,
    onSuccess: (data) => {
      toast.success(data.paused ? 'Reply agent paused — new emails will wait in the queue' : 'Reply agent resumed');
      refreshAll();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'The setting could not be saved.')),
  });

  const processMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.processPending({ limit: 10 })).data,
    onSuccess: (data) => {
      refreshAll();
      if (data.aiConfigured === false) {
        toast.info('AI is not configured, so pending emails stay queued.');
        return;
      }
      const drafted = Math.max(0, (data.processed || 0) - (data.skipped || 0));
      const parts = [];
      if (drafted) parts.push(`${drafted} drafted`);
      if (data.skipped) parts.push(`${data.skipped} skipped`);
      if (data.failed) parts.push(`${data.failed} failed`);
      if (!parts.length) parts.push(`0 processed`);
      const queued = data.pending ? ` · ${data.pending} still queued` : '';
      toast.success(`Processed ${data.picked}: ${parts.join(', ')}${queued}`);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Pending emails could not be processed.')),
  });

  const scanMutation = useMutation({
    mutationFn: async () => (await replyAgentApi.scan({ limit: 25 })).data,
    onSuccess: (data) => {
      refreshAll();
      toast.success(
        data.registered > 0
          ? `Registered ${data.registered} new email${data.registered === 1 ? '' : 's'} with the agent`
          : 'No unregistered inbound emails were found',
      );
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Your mailbox could not be scanned.')),
  });

  function openReview(id) {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.set('draft', id);
      return next;
    });
  }

  function closeReview() {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('draft');
      return next;
    }, { replace: true });
  }

  const items = approvalsQuery.data?.items || [];
  const pagination = approvalsQuery.data?.pagination || null;
  const counts = approvalsQuery.data?.counts || {};
  const ai = overview?.ai || null;
  const paused = Boolean(overview?.paused);
  const aiAvailable = ai ? ai.configured !== false : true;
  const pendingCount = overview?.counts?.pending || 0;
  const searchActive = Boolean(debouncedSearch.trim());
  const filtersActive = searchActive || status !== 'pending';

  function clearFilters() {
    setSearch('');
    setStatus('pending');
  }

  const emptyCopy = {
    pending: {
      title: searchActive ? 'No drafts match your search' : 'No drafts waiting for review',
      description: searchActive
        ? 'Try a different sender or subject.'
        : 'When an inbound email needs a reply, the agent classifies it and drafts an answer here. Approve it to send.',
    },
    pending_approval: { title: 'No drafts awaiting approval', description: 'Drafts the agent finished within the word limit appear here.' },
    manual_required: { title: 'Nothing needs manual shortening', description: `Drafts that stay over ${REPLY_DRAFT_MAX_WORDS} words after a retry land here for a human edit.` },
    sent: { title: 'No replies sent yet', description: 'Replies you approve from Approvals are sent from your connected account and listed here.' },
    rejected: { title: 'No rejected drafts', description: 'Rejected drafts are kept here for reference. Nothing is ever sent from a rejected draft.' },
    all: { title: 'No reply drafts yet', description: 'Drafts appear after the reply agent processes inbound email. Scan your inbox or process queued emails to start.' },
  }[status] || { title: 'No reply drafts yet', description: 'Drafts appear after the reply agent processes inbound email.' };

  return (
    <div>
      <PageHeader
        title="Approvals"
        eyebrow="Reply agent"
        icon={ClipboardCheck}
        description="Review and edit the replies the agent drafted. Nothing is sent until you approve it. Every decision is logged in your Email Log."
        actions={
          <>
            <IconButton label="Refresh approvals" size="icon-sm" variant="outline" className="h-9 w-9" onClick={refreshAll}>
              <RefreshCw className={cn('h-4 w-4', (approvalsQuery.isFetching || overviewQuery.isFetching) && 'animate-spin')} />
            </IconButton>
            <Button variant="outline" onClick={() => scanMutation.mutate()} loading={scanMutation.isPending} disabled={processMutation.isPending}>
              {!scanMutation.isPending && <ScanSearch className="h-4 w-4" />}
              Scan inbox
            </Button>
            <Button
              onClick={() => processMutation.mutate()}
              loading={processMutation.isPending}
              disabled={!aiAvailable || paused || scanMutation.isPending}
              title={paused ? 'Resume the reply agent to process queued emails' : !aiAvailable ? 'AI is not configured' : undefined}
            >
              {!processMutation.isPending && <Play className="h-4 w-4" />}
              Process queued{pendingCount > 0 ? ` (${pendingCount})` : ''}
            </Button>
          </>
        }
      />

      {overviewQuery.isError && !overview && (
        <Alert variant="danger" className="mb-4" title="Could not load the reply agent status">
          <p className="text-xs">{getErrorMessage(overviewQuery.error, 'The agent overview is unavailable right now.')}</p>
          <Button variant="outline" size="sm" className="mt-2" onClick={() => overviewQuery.refetch()}>Try again</Button>
        </Alert>
      )}
      {overview && !aiAvailable && (
        <Alert variant="warning" className="mb-4" title="AI is not configured">
          New and pending emails are logged and stay queued until an AI provider is available. Nothing is drafted or sent.
        </Alert>
      )}

      <ReplyPipeline counts={overview?.counts} className="mb-4" />

      {/* Agent control strip */}
      <section aria-label="Reply agent controls" className="card-surface mb-4 flex flex-col gap-4 p-4 sm:p-5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <span className={cn(
            'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl',
            paused ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300' : 'bg-primary/10 text-primary',
          )}>
            {paused ? <Timer className="h-5 w-5" aria-hidden="true" /> : <Sparkles className="h-5 w-5" aria-hidden="true" />}
          </span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <p className="font-display text-sm font-semibold text-foreground">Reply agent</p>
              <Badge variant={paused ? 'warning' : 'success'} dot>{paused ? 'Paused' : 'Active'}</Badge>
              {ai && ai.configured !== false && (
                <Badge variant={ai.mode === 'demo' ? 'purple' : 'info'}>
                  {ai.mode === 'demo' ? 'Demo heuristics' : 'Groq AI'}
                </Badge>
              )}
              {ai?.model && ai.configured !== false && <span className="font-mono text-[10.5px] text-muted-foreground">{ai.model}</span>}
            </div>
            <p className="mt-1 max-w-2xl text-xs leading-relaxed text-muted-foreground">
              {paused
                ? 'Paused. New inbound emails are still logged, but they wait as pending until you resume. Nothing is drafted or sent while paused.'
                : `Inbound inbox and spam emails are classified, alerts are raised for complaints and urgent mail, and drafts are written to ${REPLY_DRAFT_MAX_WORDS} words or fewer. The agent never sends on its own.`}
            </p>
            {ai?.mode === 'demo' && ai.configured !== false && (
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                No Groq API key is active, so classification and drafts come from built-in demo rules (model demo-local).
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-3 rounded-xl border border-border bg-background/60 px-3.5 py-2.5">
          <div className="min-w-0">
            <label htmlFor="reply-agent-active" className="block text-sm font-medium text-foreground">Agent active</label>
            <p className="text-[11px] text-muted-foreground">{paused ? 'Off — emails wait in the queue' : 'On — new emails are processed'}</p>
          </div>
          <Switch
            id="reply-agent-active"
            checked={!paused}
            disabled={!overview || pauseMutation.isPending || overviewQuery.isLoading}
            onCheckedChange={(checked) => pauseMutation.mutate(!checked)}
            aria-label="Reply agent active"
          />
        </div>
      </section>

      {/* Filters */}
      <div className="mb-4 flex flex-col gap-3 rounded-2xl border border-border bg-card p-3.5 shadow-soft lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto pb-0.5" role="group" aria-label="Filter drafts by status">
          {STATUS_TABS.map((tab) => {
            const active = status === tab.value;
            const count = counts[tab.countKey];
            return (
              <button
                key={tab.value}
                type="button"
                aria-pressed={active}
                onClick={() => setStatus(tab.value)}
                className={cn(
                  'inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  active
                    ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                    : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                )}
              >
                {tab.label}
                {typeof count === 'number' && count > 0 && (
                  <span className={cn('rounded-full px-1.5 text-[10.5px] font-bold leading-4', active ? 'bg-primary-foreground/20' : 'bg-muted text-foreground/70')}>
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search sender or subject…"
            className="pl-9"
            aria-label="Search drafts"
            type="search"
          />
        </div>
      </div>

      {approvalsQuery.isLoading ? (
        <div className="card-surface p-5"><SkeletonList count={4} /></div>
      ) : approvalsQuery.isError ? (
        <ErrorState title="Could not load reply drafts" error={approvalsQuery.error} onRetry={() => approvalsQuery.refetch()} />
      ) : items.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={ClipboardCheck}
            title={emptyCopy.title}
            description={emptyCopy.description}
            action={
              filtersActive ? (
                <Button variant="outline" size="sm" onClick={clearFilters}>Show drafts needing review</Button>
              ) : (status === 'pending' || status === 'all') ? (
                <>
                  <Button size="sm" onClick={() => processMutation.mutate()} loading={processMutation.isPending} disabled={!aiAvailable || paused}>
                    {!processMutation.isPending && <Play className="h-3.5 w-3.5" />} Process queued
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => scanMutation.mutate()} loading={scanMutation.isPending}>
                    {!scanMutation.isPending && <ScanSearch className="h-3.5 w-3.5" />} Scan inbox
                  </Button>
                </>
              ) : undefined
            }
          />
        </div>
      ) : (
        <>
          <ul className={cn('space-y-2.5 transition-opacity', approvalsQuery.isFetching && !approvalsQuery.isLoading && 'opacity-70')}>
            {items.map((draft) => <DraftCard key={draft.id} draft={draft} onReview={openReview} />)}
          </ul>
          {pagination && (
            <div className="card-surface mt-3 overflow-hidden">
              <Pagination pagination={pagination} itemLabel="drafts" onPageChange={setPage} className="border-t-0" />
            </div>
          )}
        </>
      )}

      <div className="mt-4 flex flex-col gap-2 text-[11px] leading-relaxed text-muted-foreground sm:flex-row sm:items-center sm:justify-between">
        <p className="flex items-start gap-2">
          <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          Approving sends the reply once from your connected account. The agent never sends without your approval, and retries never send duplicates.
        </p>
        <span className="flex shrink-0 items-center gap-3">
          <Link to="/alerts" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
            <Siren className="h-3 w-3" aria-hidden="true" /> Alerts
          </Link>
          <Link to="/email-log" className="inline-flex items-center gap-1 font-semibold text-primary hover:underline">
            Email log <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </Link>
        </span>
      </div>

      {draftId && <ReviewDialog key={draftId} draftId={draftId} onClose={closeReview} />}
    </div>
  );
}
