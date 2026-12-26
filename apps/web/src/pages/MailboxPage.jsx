import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  Archive, ArchiveRestore, ChevronLeft, FileText, Filter, Forward, Inbox, Mail, MailOpen, Paperclip, Pencil,
  RefreshCw, Reply, RotateCcw, Search, Send, Sparkles, Star, Trash2, Wand2, X,
} from 'lucide-react';
import { accountsApi, aiApi, emailsApi } from '@/lib/endpoints.js';
import {
  cn, formatBytes, formatDateTime, formatListDate, formatNumber, getErrorMessage, htmlToText,
} from '@/lib/utils.js';
import { useComposeStore } from '@/store/compose.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { useMediaQuery } from '@/hooks/use-media-query.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { SafeHtml, sanitizeHtml } from '@/components/common/SafeHtml.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { AttachmentCount, AttachmentList } from '@/components/email/RecipientField.jsx';
import { Alert } from '@/components/ui/alert.jsx';

const PAGE_SIZE = 15;

const FOLDER_META = {
  inbox: { title: 'Inbox', icon: Inbox, emptyTitle: 'Your inbox is clear', emptyText: 'New conversations will appear here after the next sync.' },
  sent: { title: 'Sent', icon: Send, emptyTitle: 'Nothing sent yet', emptyText: 'Messages you send or schedule will be listed here.' },
  drafts: { title: 'Drafts', icon: FileText, emptyTitle: 'No drafts', emptyText: 'Save an unfinished message or let AI compose one — it will wait here as a draft.' },
  archive: { title: 'Archive', icon: Archive, emptyTitle: 'Archive is empty', emptyText: 'Archive conversations you want out of your inbox but still want to keep.' },
};

function escapeHtml(value) {
  return String(value || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function displayName(m) {
  if (m.folder === 'sent' || m.folder === 'drafts' || m.direction === 'outbound') {
    const to = m.recipients?.to || [];
    if (to.length) return to.length > 1 ? `${to[0]} +${to.length - 1}` : to[0];
    return 'No recipients';
  }
  return m.sender?.name || m.sender?.email || 'Unknown sender';
}

function MessageRow({ message: m, active, onSelect, onToggleStar, starring }) {
  const labels = (m.labels || []).filter((l) => l.type === 'user');
  const unread = !m.read && m.folder !== 'sent' && m.folder !== 'drafts';
  return (
    <li>
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(m)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(m);
          }
        }}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'group relative flex w-full cursor-pointer gap-3 border-l-[3px] px-3.5 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-4',
          active ? 'border-primary bg-primary/[0.065]' : 'border-transparent hover:bg-muted/50',
        )}
      >
        <Avatar name={m.sender?.name} email={m.sender?.email} size="sm" className="mt-0.5" />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline justify-between gap-2">
            <span className={cn('truncate text-[13px]', unread ? 'font-bold text-foreground' : 'font-medium text-foreground/90')}>
              {displayName(m)}
            </span>
            <span className="shrink-0 text-[11px] text-muted-foreground">{formatListDate(m.receivedAt)}</span>
          </div>
          <div className="mt-0.5 flex items-center gap-1.5">
            {unread && <span className="h-2 w-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
            <span className={cn('truncate text-[13px]', unread ? 'font-semibold text-foreground' : 'text-foreground/80')}>
              {m.subject || '(no subject)'}
            </span>
          </div>
          <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{m.snippet || ' '}</p>
          {(labels.length > 0 || (m.attachments?.length || 0) > 0 || m.draft) && (
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              {m.draft && <Badge variant="secondary">Draft</Badge>}
              {labels.slice(0, 2).map((l) => (
                <span key={l.id} className="inline-flex max-w-[130px] items-center gap-1 truncate rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ backgroundColor: l.color || '#6366f1' }} />
                  {l.name}
                </span>
              ))}
              <AttachmentCount count={m.attachments?.length || 0} />
            </div>
          )}
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleStar(m);
          }}
          disabled={starring}
          className={cn(
            'absolute bottom-2.5 right-2.5 rounded-md p-1 transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            m.starred ? 'text-amber-500' : 'text-muted-foreground/40 opacity-0 group-hover:opacity-100 focus-visible:opacity-100',
          )}
          aria-label={m.starred ? 'Unstar conversation' : 'Star conversation'}
          aria-pressed={m.starred}
        >
          <Star className={cn('h-3.5 w-3.5', m.starred && 'fill-current')} />
        </button>
      </div>
    </li>
  );
}

export default function MailboxPage() {
  const { folder: folderParam } = useParams();
  const folder = FOLDER_META[folderParam] ? folderParam : null;
  const meta = FOLDER_META[folder] || FOLDER_META.inbox;
  usePageTitle(meta.title);

  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const openCompose = useComposeStore((s) => s.openCompose);
  const isDesktop = useMediaQuery('(min-width: 768px)');

  const messageId = searchParams.get('message') || '';
  const q = searchParams.get('q') || '';
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  const accountId = searchParams.get('accountId') || '';
  const labelId = searchParams.get('labelId') || '';
  const unreadOnly = searchParams.get('unread') === 'true';
  const starredOnly = searchParams.get('starred') === 'true';

  const [searchInput, setSearchInput] = useState(q);
  const debouncedSearch = useDebouncedValue(searchInput, 350);
  const markedReadRef = useRef(new Set());
  const [summary, setSummary] = useState(null); // { data, loading, error }
  const [aiReplyBusy, setAiReplyBusy] = useState(false);
  const [downloadingId, setDownloadingId] = useState(null);

  useEffect(() => {
    setSearchInput(q);
  }, [q]);

  function patchParams(patch, { replace = true } = {}) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === null || value === '' || value === false) next.delete(key);
      else next.set(key, String(value));
    }
    if (!('message' in patch)) next.delete('message');
    setSearchParams(next, { replace });
  }

  // Push debounced search into the URL (resets page + selection).
  useEffect(() => {
    if (debouncedSearch === q) return;
    patchParams({ q: debouncedSearch.trim() || undefined }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [debouncedSearch]);

  const listQuery = useQuery({
    queryKey: ['emails', folder, { page, accountId, q, labelId, unreadOnly, starredOnly }],
    queryFn: async () => {
      const res = await emailsApi.list({
        folder,
        page,
        limit: PAGE_SIZE,
        accountId: accountId || undefined,
        q: q || undefined,
        labelId: labelId || undefined,
        unread: unreadOnly ? 'true' : undefined,
        starred: starredOnly ? 'true' : undefined,
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null, unreadCount: res.meta?.unreadCount ?? null };
    },
    enabled: Boolean(folder),
    placeholderData: keepPreviousData,
  });

  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    staleTime: 60_000,
  });
  const accounts = accountsQuery.data || [];
  const labelsAccountId = accountId || accounts.find((a) => a.status === 'connected')?.id || '';
  const labelsQuery = useQuery({
    queryKey: ['labels', labelsAccountId],
    queryFn: async () => (await accountsApi.labels(labelsAccountId)).data.labels || [],
    enabled: Boolean(labelsAccountId),
    staleTime: 120_000,
  });
  const userLabels = (labelsQuery.data || []).filter((l) => l.type === 'user');

  const items = listQuery.data?.items || [];
  const pagination = listQuery.data?.pagination || null;

  // Auto-select the first conversation on desktop when nothing is selected.
  useEffect(() => {
    if (!folder || !isDesktop || messageId || !items.length) return;
    if (listQuery.isPlaceholderData) return;
    patchParams({ message: items[0].id }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder, isDesktop, messageId, items, listQuery.isPlaceholderData]);

  const detailQuery = useQuery({
    queryKey: ['emails', 'detail', messageId],
    queryFn: async () => (await emailsApi.get(messageId)).data,
    enabled: Boolean(messageId && folder),
    retry: (count, err) => (err?.status === 404 ? false : count < 1),
  });
  const message = detailQuery.data?.message || null;
  const threadMessages = detailQuery.data?.threadMessages || (message ? [message] : []);

  // Reset per-message local state.
  useEffect(() => {
    setSummary(null);
  }, [messageId]);

  // Mark inbound unread messages as read when opened.
  useEffect(() => {
    if (!message) return;
    if (message.folder === 'drafts' || message.folder === 'sent' || message.draft) return;
    if (message.read) return;
    if (markedReadRef.current.has(message.id)) return;
    markedReadRef.current.add(message.id);
    emailsApi
      .setRead(message.id, true)
      .then(() => {
        queryClient.invalidateQueries({ queryKey: ['emails'] });
        queryClient.invalidateQueries({ queryKey: ['counts'] });
        queryClient.invalidateQueries({ queryKey: ['notifications'] });
      })
      .catch(() => {
        markedReadRef.current.delete(message.id);
      });
  }, [message, queryClient]);

  const patchMutation = useMutation({
    mutationFn: ({ id, patch }) => emailsApi.patch(id, patch),
    onSuccess: (_res, vars) => {
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (vars?.toast) toast.success(vars.toast);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not update the conversation.')),
  });

  // Refresh pulls new mail from Gmail as well as re-reading the local list. On queue-less
  // deployments (Vercel) the API runs a bounded sync inline before responding.
  const syncMutation = useMutation({
    mutationFn: async () => {
      const targets = accounts.filter((a) => a.status === 'connected' && (!accountId || a.id === accountId));
      let created = 0;
      let queued = 0;
      let synced = 0;
      for (const account of targets) {
        const data = (await accountsApi.sync(account.id)).data || {};
        if (data.queued) queued += 1;
        else if (data.status === 'synced') {
          synced += 1;
          created += Number(data.created) || 0;
        }
      }
      return { targets: targets.length, created, queued, synced };
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['reply-agent'] });
      if (result.created > 0) {
        toast.success(`Synced — ${result.created} new message${result.created === 1 ? '' : 's'}`);
      } else if (result.queued > 0) {
        toast.info('Gmail sync queued — new mail will appear shortly.');
      }
    },
    onError: (err) => {
      queryClient.invalidateQueries({ queryKey: ['accounts'] });
      toast.error(getErrorMessage(err, 'Could not sync with Gmail. Please try again.'));
    },
  });

  function selectMessage(m) {
    const next = new URLSearchParams(searchParams);
    next.set('message', m.id);
    setSearchParams(next, { replace: false });
  }

  function clearSelection() {
    const next = new URLSearchParams(searchParams);
    next.delete('message');
    setSearchParams(next, { replace: false });
  }

  function toggleStar(m) {
    patchMutation.mutate({ id: m.id, patch: { starred: !m.starred } });
  }

  function toggleRead(m) {
    patchMutation.mutate({
      id: m.id,
      patch: { read: !m.read },
      toast: m.read ? 'Marked as unread' : 'Marked as read',
    });
  }

  function archiveMessage(m) {
    patchMutation.mutate({
      id: m.id,
      patch: { archived: true },
      toast: 'Conversation archived',
    });
    if (messageId === m.id) clearSelection();
  }

  function restoreMessage(m) {
    patchMutation.mutate({ id: m.id, patch: { archived: false }, toast: 'Moved back to inbox' });
    if (messageId === m.id) clearSelection();
  }

  function trashMessage(m) {
    patchMutation.mutate({ id: m.id, patch: { trashed: true }, toast: 'Moved to trash' });
    if (messageId === m.id) clearSelection();
    const next = new URLSearchParams(searchParams);
    next.delete('message');
    setSearchParams(next, { replace: true });
  }

  function replyTo(m, { forward = false } = {}) {
    const quoted = `<p><br></p><p style="color:#64748b;font-size:13px">${forward ? 'Forwarded message' : 'On ' + escapeHtml(formatDateTime(m.receivedAt)) + ', ' + escapeHtml(m.sender?.name || m.sender?.email || '') + ' wrote:'}</p><blockquote>${sanitizeHtml(m.bodyHtml || `<p>${escapeHtml(m.bodyText || '')}</p>`)}</blockquote>`;
    const subject = forward
      ? /^fwd:/i.test(m.subject || '') ? m.subject : `Fwd: ${m.subject || ''}`
      : /^re:/i.test(m.subject || '') ? m.subject : `Re: ${m.subject || ''}`;
    openCompose({
      accountId: m.accountId,
      to: forward ? [] : [m.sender?.email].filter(Boolean),
      subject: subject.trim(),
      bodyHtml: quoted,
      replyToMessageId: m.id,
    });
  }

  function editDraft(m) {
    openCompose({
      draftId: m.id,
      accountId: m.accountId,
      to: m.recipients?.to || [],
      cc: m.recipients?.cc || [],
      bcc: m.recipients?.bcc || [],
      subject: m.subject || '',
      bodyHtml: m.bodyHtml || '',
    });
  }

  async function handleSummarize(m) {
    setSummary({ loading: true, data: null, error: null });
    try {
      const res = await aiApi.summarize({ messageId: m.id, maxPoints: 4 });
      setSummary({ loading: false, data: { ...res.data.result, model: res.data.model, demo: res.data.demo }, error: null });
    } catch (err) {
      setSummary({ loading: false, data: null, error: getErrorMessage(err, 'Could not summarize this message.') });
    }
  }

  async function handleAiReply(m) {
    setAiReplyBusy(true);
    try {
      const res = await aiApi.reply({ messageId: m.id, tone: 'professional', saveAsDraft: true });
      const data = res.data;
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      if (data.draft) {
        toast.success('AI reply saved as a draft — review it before sending.');
        openCompose({
          draftId: data.draft.id,
          accountId: data.draft.accountId || m.accountId,
          to: data.draft.recipients?.to || [m.sender?.email].filter(Boolean),
          cc: data.draft.recipients?.cc || [],
          bcc: data.draft.recipients?.bcc || [],
          subject: data.draft.subject || data.result?.subject,
          bodyHtml: data.draft.bodyHtml || data.result?.bodyHtml || '',
          replyToMessageId: m.id,
        });
      } else {
        if (data.draftError) toast.warning(`The draft was not saved: ${data.draftError}`);
        else toast.info('AI reply generated — review and send.');
        openCompose({
          accountId: m.accountId,
          to: [m.sender?.email].filter(Boolean),
          subject: data.result?.subject || `Re: ${m.subject || ''}`,
          bodyHtml: data.result?.bodyHtml || '',
          replyToMessageId: m.id,
        });
      }
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not generate a reply.'));
    } finally {
      setAiReplyBusy(false);
    }
  }

  async function handleDownload(m, attachment) {
    setDownloadingId(attachment.id);
    try {
      await emailsApi.downloadAttachment(m.id, attachment.id, attachment.filename);
    } catch (err) {
      toast.error(getErrorMessage(err, 'Could not download the attachment.'));
    } finally {
      setDownloadingId(null);
    }
  }

  const hasFilters = Boolean(accountId || labelId || unreadOnly || starredOnly || q);

  function clearFilters() {
    setSearchInput('');
    patchParams({ q: undefined, accountId: undefined, labelId: undefined, unread: undefined, starred: undefined, page: undefined });
  }

  function refresh() {
    listQuery.refetch();
    if (messageId) detailQuery.refetch();
    if (accounts.some((a) => a.status === 'connected' && (!accountId || a.id === accountId))) {
      syncMutation.mutate();
    }
  }

  if (!folder) return <Navigate to="/mail/inbox" replace />;

  const FolderIcon = meta.icon;
  const totalCount = pagination?.total ?? 0;

  return (
    <div>
      {/* Header */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex items-center gap-2.5">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <FolderIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">{meta.title}</h1>
            <p className="text-xs text-muted-foreground">
              {folder === 'inbox' && listQuery.data?.unreadCount !== null && listQuery.data?.unreadCount !== undefined
                ? `${formatNumber(listQuery.data.unreadCount)} unread · ${formatNumber(totalCount)} matching conversations`
                : `${formatNumber(totalCount)} conversations${q ? ` matching “${q}”` : ''}`}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {folder !== 'sent' && folder !== 'drafts' && (
            <Button variant="outline" size="sm" onClick={() => patchParams({ unread: unreadOnly ? undefined : 'true' })} aria-pressed={unreadOnly} className={cn(unreadOnly && 'border-primary/50 bg-primary/10 text-primary hover:bg-primary/15')}>
              <Mail className="h-3.5 w-3.5" /> Unread
            </Button>
          )}
          <Button variant="outline" size="sm" onClick={() => patchParams({ starred: starredOnly ? undefined : 'true' })} aria-pressed={starredOnly} className={cn(starredOnly && 'border-amber-500/50 bg-amber-500/10 text-amber-700 hover:bg-amber-500/15 dark:text-amber-300')}>
            <Star className={cn('h-3.5 w-3.5', starredOnly && 'fill-current')} /> Starred
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={refresh}
            disabled={syncMutation.isPending}
            aria-label="Sync with Gmail and refresh conversations"
            aria-busy={syncMutation.isPending || listQuery.isFetching}
          >
            <RefreshCw className={cn('h-3.5 w-3.5', (listQuery.isFetching || syncMutation.isPending) && 'animate-spin')} />
            {syncMutation.isPending ? 'Syncing…' : 'Refresh'}
          </Button>
          <Button size="sm" onClick={() => openCompose()} className="hidden sm:inline-flex">
            <Pencil className="h-3.5 w-3.5" /> Compose
          </Button>
        </div>
      </div>

      {/* Toolbar */}
      <div className="card-surface mb-4 flex flex-col gap-2.5 p-3 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 flex-1 sm:min-w-[220px]">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder={folder === 'sent' ? 'Search sent mail…' : folder === 'drafts' ? 'Search drafts…' : 'Search sender, subject or content…'}
            aria-label="Search conversations"
            className="h-9 w-full rounded-lg border border-input bg-card pl-9 pr-3 text-sm text-foreground shadow-sm placeholder:text-muted-foreground/70 focus-visible:border-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select
            value={accountId}
            onChange={(e) => patchParams({ accountId: e.target.value || undefined, labelId: undefined })}
            aria-label="Filter by account"
            className="h-9 w-full min-w-[160px] text-xs sm:w-auto"
            wrapperClassName="flex-1 sm:flex-none"
          >
            <option value="">All accounts</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>
            ))}
          </Select>
          {userLabels.length > 0 && (
            <Select
              value={labelId}
              onChange={(e) => patchParams({ labelId: e.target.value || undefined })}
              aria-label="Filter by label"
              className="h-9 w-full min-w-[140px] text-xs sm:w-auto"
              wrapperClassName="flex-1 sm:flex-none"
            >
              <option value="">All labels</option>
              {userLabels.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </Select>
          )}
          {hasFilters && (
            <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9 text-xs text-muted-foreground">
              <X className="h-3.5 w-3.5" /> Clear
            </Button>
          )}
        </div>
      </div>

      {/* Split view */}
      <div className="card-surface grid min-h-[560px] overflow-hidden p-0 md:grid-cols-[minmax(0,380px)_minmax(0,1fr)] xl:grid-cols-[minmax(0,420px)_minmax(0,1fr)]">
        {/* Message list */}
        <section
          aria-label={`${meta.title} conversations`}
          className={cn('flex min-w-0 flex-col border-border md:border-r', messageId ? 'hidden md:flex' : 'flex')}
        >
          {listQuery.isLoading ? (
            <SkeletonList rows={7} />
          ) : listQuery.isError ? (
            <div className="p-4">
              <ErrorState compact title="Could not load conversations" error={listQuery.error} onRetry={() => listQuery.refetch()} />
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              icon={hasFilters ? Filter : FolderIcon}
              title={hasFilters ? 'No conversations match your filters' : meta.emptyTitle}
              description={hasFilters ? 'Try a different search term or clear the active filters.' : meta.emptyText}
              action={
                hasFilters ? (
                  <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
                ) : folder === 'inbox' || folder === 'drafts' ? (
                  <Button size="sm" onClick={() => openCompose()}><Pencil className="h-3.5 w-3.5" /> Compose</Button>
                ) : null
              }
            />
          ) : (
            <>
              <ul className={cn('flex-1 divide-y divide-border overflow-y-auto transition-opacity', listQuery.isFetching && listQuery.isPlaceholderData && 'opacity-60')}>
                {items.map((m) => (
                  <MessageRow
                    key={m.id}
                    message={m}
                    active={m.id === messageId}
                    onSelect={selectMessage}
                    onToggleStar={toggleStar}
                    starring={patchMutation.isPending}
                  />
                ))}
              </ul>
              {pagination && pagination.total > pagination.limit && (
                <Pagination
                  pagination={pagination}
                  itemLabel="conversations"
                  onPageChange={(p) => patchParams({ page: p > 1 ? p : undefined })}
                  className="px-3 py-2.5"
                />
              )}
            </>
          )}
        </section>

        {/* Reading pane */}
        <section
          aria-label="Reading pane"
          className={cn('min-w-0 flex-col bg-card', messageId ? 'flex' : 'hidden md:flex')}
        >
          {!messageId ? (
            <div className="flex flex-1 items-center justify-center">
              <EmptyState
                icon={MailOpen}
                title="Select a conversation"
                description="Choose a message from the list to read it here. Use J/K-style arrow keys after clicking a row to move through your inbox."
              />
            </div>
          ) : detailQuery.isLoading ? (
            <div className="space-y-4 p-5">
              <div className="flex items-center gap-3">
                <Skeleton className="h-11 w-11 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-4 w-1/3" />
                  <Skeleton className="h-3 w-1/2" />
                </div>
              </div>
              <Skeleton className="h-7 w-3/4" />
              <div className="space-y-2 pt-3">
                <Skeleton className="h-3.5 w-full" />
                <Skeleton className="h-3.5 w-11/12" />
                <Skeleton className="h-3.5 w-4/5" />
                <Skeleton className="h-3.5 w-2/3" />
              </div>
            </div>
          ) : detailQuery.isError ? (
            <div className="p-5">
              <ErrorState
                compact
                title="This conversation could not be opened"
                error={detailQuery.error}
                onRetry={() => detailQuery.refetch()}
              />
              <div className="mt-3 flex justify-center">
                <Button variant="outline" size="sm" onClick={clearSelection}>
                  <ChevronLeft className="h-4 w-4" /> Back to list
                </Button>
              </div>
            </div>
          ) : message ? (
            <>
              {/* Pane toolbar */}
              <div className="flex flex-wrap items-center gap-1 border-b border-border px-3 py-2">
                <Button variant="ghost" size="sm" className="md:hidden" onClick={clearSelection}>
                  <ChevronLeft className="h-4 w-4" /> Back
                </Button>
                <div className="hidden items-center gap-1 md:flex">
                  <IconButton
                    label={message.starred ? 'Unstar' : 'Star'}
                    size="icon-sm"
                    onClick={() => toggleStar(message)}
                    disabled={patchMutation.isPending}
                    className={cn(message.starred && 'text-amber-500 hover:text-amber-600')}
                  >
                    <Star className={cn('h-4 w-4', message.starred && 'fill-current')} />
                  </IconButton>
                  <IconButton
                    label={message.read ? 'Mark as unread' : 'Mark as read'}
                    size="icon-sm"
                    onClick={() => toggleRead(message)}
                    disabled={patchMutation.isPending}
                  >
                    {message.read ? <Mail className="h-4 w-4" /> : <MailOpen className="h-4 w-4" />}
                  </IconButton>
                  {!message.draft && (
                    <>
                      {message.archived || folder === 'archive' ? (
                        <IconButton label="Move to inbox" size="icon-sm" onClick={() => restoreMessage(message)} disabled={patchMutation.isPending}>
                          <RotateCcw className="h-4 w-4" />
                        </IconButton>
                      ) : (
                        <IconButton label="Archive" size="icon-sm" onClick={() => archiveMessage(message)} disabled={patchMutation.isPending}>
                          <Archive className="h-4 w-4" />
                        </IconButton>
                      )}
                      <IconButton label="Move to trash" size="icon-sm" onClick={() => trashMessage(message)} disabled={patchMutation.isPending} className="hover:text-destructive">
                        <Trash2 className="h-4 w-4" />
                      </IconButton>
                    </>
                  )}
                  {message.draft && (
                    <IconButton label="Delete draft" size="icon-sm" onClick={() => trashMessage(message)} disabled={patchMutation.isPending} className="hover:text-destructive">
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  )}
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  {message.draft ? (
                    <Button size="sm" onClick={() => editDraft(message)}>
                      <Pencil className="h-3.5 w-3.5" /> Edit draft
                    </Button>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" onClick={() => replyTo(message)}>
                        <Reply className="h-3.5 w-3.5" /> Reply
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => replyTo(message, { forward: true })}>
                        <Forward className="h-3.5 w-3.5" /> Forward
                      </Button>
                    </>
                  )}
                  <Button variant="subtle" size="sm" onClick={() => handleSummarize(message)} loading={summary?.loading}>
                    {!summary?.loading && <Sparkles className="h-3.5 w-3.5" />}
                    Summarize
                  </Button>
                  {!message.draft && (
                    <Button variant="subtle" size="sm" onClick={() => handleAiReply(message)} loading={aiReplyBusy}>
                      {!aiReplyBusy && <Wand2 className="h-3.5 w-3.5" />}
                      AI reply
                    </Button>
                  )}
                </div>
              </div>

              <div className="flex-1 overflow-y-auto">
                {/* Subject */}
                <div className="border-b border-border px-5 pb-4 pt-5">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <h2 className="font-display text-xl font-bold leading-snug tracking-tight text-foreground">{message.subject || '(no subject)'}</h2>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {message.draft && <Badge variant="secondary">Draft</Badge>}
                      {message.trashed && <Badge variant="danger">Trash</Badge>}
                      {message.archived && <Badge variant="muted">Archived</Badge>}
                    </div>
                  </div>
                  {(message.labels || []).filter((l) => l.type === 'user').length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {message.labels.filter((l) => l.type === 'user').map((l) => (
                        <span key={l.id} className="inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] font-medium text-foreground/80">
                          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: l.color || '#6366f1' }} />
                          {l.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                {/* AI summary */}
                {summary && (
                  <div className="border-b border-border bg-primary/[0.035] px-5 py-4">
                    <div className="flex items-center justify-between gap-2">
                      <p className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-primary">
                        <Sparkles className="h-3.5 w-3.5" /> AI summary
                        {summary.data?.model && (
                          <span className="rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold normal-case text-primary">
                            {summary.data.model}
                          </span>
                        )}
                      </p>
                      <button type="button" onClick={() => setSummary(null)} className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Dismiss summary">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    {summary.loading ? (
                      <div className="mt-3 space-y-2">
                        <Skeleton className="h-3.5 w-full" />
                        <Skeleton className="h-3.5 w-10/12" />
                        <Skeleton className="h-3.5 w-7/12" />
                      </div>
                    ) : summary.error ? (
                      <p className="mt-2 text-sm text-destructive">{summary.error}</p>
                    ) : (
                      <div className="mt-2 space-y-3 text-sm">
                        <p className="leading-relaxed text-foreground">{summary.data.summary}</p>
                        {summary.data.keyPoints?.length > 0 && (
                          <ul className="space-y-1">
                            {summary.data.keyPoints.map((point, i) => (
                              <li key={i} className="flex gap-2 text-sm leading-relaxed text-foreground/90">
                                <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />
                                <span>{point}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {summary.data.actionItems?.length > 0 && (
                          <div>
                            <p className="text-[11px] font-bold uppercase tracking-wide text-muted-foreground">Suggested actions</p>
                            <ul className="mt-1 space-y-1">
                              {summary.data.actionItems.map((a, i) => (
                                <li key={i} className="flex flex-wrap items-center gap-2 text-xs text-foreground/90">
                                  <Badge variant="warning">To do</Badge>
                                  <span className="font-medium">{a.task}</span>
                                  {a.dueDate && <span className="text-muted-foreground">· due {a.dueDate}</span>}
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                        {summary.data.sentiment && (
                          <p className="text-[11px] text-muted-foreground">
                            Tone: <span className="font-semibold capitalize text-foreground/80">{summary.data.sentiment}</span>
                            {summary.data.demo ? ' · generated locally in demo mode' : ''} · AI suggestions only
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Thread messages */}
                <div className="space-y-0">
                  {threadMessages.map((tm) => {
                    const isCurrent = tm.id === message.id;
                    const body = (
                      <>
                        <div className="flex items-start gap-3">
                          <Avatar name={tm.sender?.name} email={tm.sender?.email} size="md" />
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
                              <p className="text-sm font-semibold text-foreground">
                                {tm.sender?.name || tm.sender?.email}
                                {tm.sender?.name && <span className="ml-1.5 text-xs font-normal text-muted-foreground">&lt;{tm.sender?.email}&gt;</span>}
                              </p>
                              <time className="text-[11px] text-muted-foreground" dateTime={tm.receivedAt}>{formatDateTime(tm.receivedAt, 'MMM d, yyyy · h:mm a')}</time>
                            </div>
                            <p className="mt-0.5 truncate text-xs text-muted-foreground">
                              to {(tm.recipients?.to || []).join(', ') || '—'}
                              {(tm.recipients?.cc || []).length > 0 && ` · cc ${tm.recipients.cc.join(', ')}`}
                              {(tm.recipients?.bcc || []).length > 0 && ` · bcc ${tm.recipients.bcc.join(', ')}`}
                            </p>
                            {!isCurrent && <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">{tm.snippet}</p>}
                          </div>
                        </div>
                        {(isCurrent || !tm.id) && null}
                      </>
                    );

                    if (!isCurrent) {
                      return (
                        <details key={tm.id} className="group border-b border-border px-5 py-3.5 open:bg-muted/20">
                          <summary className="flex cursor-pointer list-none items-start gap-3 [&::-webkit-details-marker]:hidden">
                            <Avatar name={tm.sender?.name} email={tm.sender?.email} size="sm" className="mt-0.5" />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline justify-between gap-2">
                                <p className="truncate text-sm font-semibold text-foreground">{tm.sender?.name || tm.sender?.email}</p>
                                <time className="shrink-0 text-[11px] text-muted-foreground">{formatDateTime(tm.receivedAt, 'MMM d · h:mm a')}</time>
                              </div>
                              <p className="mt-0.5 line-clamp-1 text-xs text-muted-foreground group-open:hidden">{tm.snippet}</p>
                              <p className="mt-0.5 hidden text-[11px] font-medium text-primary group-open:inline">Collapse message</p>
                            </div>
                          </summary>
                          <div className="mt-3 pl-0 sm:pl-11">
                            <p className="mb-3 truncate text-xs text-muted-foreground">to {(tm.recipients?.to || []).join(', ') || '—'}</p>
                            <SafeHtml html={tm.bodyHtml} emptyText={tm.bodyText || 'This message has no content.'} />
                            <AttachmentList attachments={tm.attachments} onDownload={(a) => handleDownload(tm, a)} downloadingId={downloadingId} className="mt-4" />
                          </div>
                        </details>
                      );
                    }

                    return (
                      <article key={tm.id} className="border-b border-border px-5 py-4 last:border-b-0">
                        {body}
                        <div className="mt-4">
                          <SafeHtml html={tm.bodyHtml} emptyText={tm.bodyText || 'This message has no content.'} />
                        </div>
                        {(tm.attachments?.length || 0) > 0 && (
                          <div className="mt-5">
                            <p className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-muted-foreground">
                              <Paperclip className="h-3 w-3" /> {tm.attachments.length} attachment{tm.attachments.length === 1 ? '' : 's'}
                            </p>
                            <AttachmentList attachments={tm.attachments} onDownload={(a) => handleDownload(tm, a)} downloadingId={downloadingId} />
                            {tm.attachments.some((a) => !a.downloadable) && (
                              <p className="mt-2 text-[11px] text-muted-foreground">
                                Demo attachments are metadata previews and cannot be downloaded.
                              </p>
                            )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-2 px-5 py-4">
                  {message.draft ? (
                    <Button size="sm" onClick={() => editDraft(message)}>
                      <Pencil className="h-3.5 w-3.5" /> Open in composer
                    </Button>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" onClick={() => replyTo(message)}>
                        <Reply className="h-3.5 w-3.5" /> Reply
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => replyTo(message, { forward: true })}>
                        <Forward className="h-3.5 w-3.5" /> Forward
                      </Button>
                      {message.folder !== 'sent' && (
                        <Button variant="outline" size="sm" onClick={() => navigate(`/ai-studio?task=reply&messageId=${encodeURIComponent(message.id)}`)}>
                          <Sparkles className="h-3.5 w-3.5" /> More AI options
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          ) : null}
        </section>
      </div>

      {message && summary && (
        <div className="mt-3">
          <Alert variant="info" className="py-2.5 text-xs">
            AI summaries are suggestions generated from this message’s content. Email content is treated as untrusted — verify important details before acting.
          </Alert>
        </div>
      )}
    </div>
  );
}
