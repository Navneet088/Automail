import { useState } from 'react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  CalendarClock, CalendarPlus, Clock, Pencil, RefreshCw, RotateCcw, Send, XCircle, AlertTriangle,
} from 'lucide-react';
import { schedulerApi } from '@/lib/endpoints.js';
import {
  COMMON_TIMEZONES, cn, formatDateTime, formatInTimezone, formatNumber, getErrorMessage, htmlToText,
  isValidEmail, relativeFromNow, timezoneLabel, toZonedDateTimeLocal,
} from '@/lib/utils.js';
import { useComposeStore } from '@/store/compose.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { SkeletonTable } from '@/components/ui/skeleton.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Input } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { RichTextEditor } from '@/components/email/RichTextEditor.jsx';
import { RecipientField } from '@/components/email/RecipientField.jsx';

const PAGE_SIZE = 10;

const STATUS_TABS = [
  { value: '', label: 'All' },
  { value: 'pending', label: 'Pending' },
  { value: 'queued', label: 'Queued' },
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'cancelled', label: 'Cancelled' },
];

function EditScheduleDialog({ schedule, open, onOpenChange, onSaved }) {
  const [to, setTo] = useState(schedule?.to || []);
  const [subject, setSubject] = useState(schedule?.subject || '');
  const [bodyHtml, setBodyHtml] = useState(schedule?.bodyHtml || '');
  const [when, setWhen] = useState(() => toZonedDateTimeLocal(schedule?.scheduledAt, schedule?.timezone));
  const [timezone, setTimezone] = useState(schedule?.timezone || 'UTC');
  const [errors, setErrors] = useState({});
  const [instance, setInstance] = useState(0);

  // Re-initialise whenever a new schedule is opened.
  const [lastId, setLastId] = useState(null);
  if (open && schedule && schedule.id !== lastId) {
    setLastId(schedule.id);
    setTo(schedule.to || []);
    setSubject(schedule.subject || '');
    setBodyHtml(schedule.bodyHtml || '');
    setWhen(toZonedDateTimeLocal(schedule.scheduledAt, schedule.timezone));
    setTimezone(schedule.timezone || 'UTC');
    setErrors({});
    setInstance((n) => n + 1);
  }
  if (!open && lastId) setLastId(null);

  const saveMutation = useMutation({
    mutationFn: (payload) => schedulerApi.update(schedule.id, payload),
    onSuccess: () => {
      toast.success('Scheduled email updated');
      onSaved?.();
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not update the scheduled email.')),
  });

  function handleSave() {
    const next = {};
    if (!to.length || to.some((v) => !isValidEmail(v))) next.to = 'Enter at least one valid recipient.';
    if (!subject.trim()) next.subject = 'Subject is required.';
    if (!htmlToText(bodyHtml)) next.body = 'Message body is required.';
    if (!when) next.when = 'Choose a date and time.';
    else if (new Date(when).getTime() <= Date.now()) next.when = 'Pick a future date and time.';
    setErrors(next);
    if (Object.keys(next).length) return;
    saveMutation.mutate({
      to,
      subject: subject.trim(),
      bodyHtml,
      bodyText: htmlToText(bodyHtml),
      scheduledAt: when,
      timezone,
    });
  }

  if (!schedule) return null;

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit scheduled email</DialogTitle>
          <DialogDescription>Changes apply only while the email is still pending. The UTC execution time is recalculated from the timezone you choose.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3.5">
          <Field label="To" htmlFor="edit-sched-to" required error={errors.to}>
            <RecipientField id="edit-sched-to" value={to} onChange={(v) => { setTo(v); setErrors((p) => ({ ...p, to: undefined })); }} ariaLabel="Recipients" />
          </Field>
          <Field label="Subject" htmlFor="edit-sched-subject" required error={errors.subject}>
            <Input id="edit-sched-subject" value={subject} onChange={(e) => { setSubject(e.target.value); setErrors((p) => ({ ...p, subject: undefined })); }} invalid={Boolean(errors.subject)} maxLength={500} />
          </Field>
          <div className="space-y-1.5">
            <p className="text-sm font-medium text-foreground">Message</p>
            <RichTextEditor key={instance} value={bodyHtml} onChange={(v) => { setBodyHtml(v); setErrors((p) => ({ ...p, body: undefined })); }} minHeight="min-h-[140px]" ariaLabel="Email body" />
            {errors.body && <p className="text-xs font-medium text-destructive" role="alert">{errors.body}</p>}
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Send at" htmlFor="edit-sched-when" required error={errors.when}>
              <Input id="edit-sched-when" type="datetime-local" value={when} onChange={(e) => { setWhen(e.target.value); setErrors((p) => ({ ...p, when: undefined })); }} invalid={Boolean(errors.when)} />
            </Field>
            <Field label="Timezone" htmlFor="edit-sched-tz" required>
              <Select id="edit-sched-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                {[...new Set([timezone, ...COMMON_TIMEZONES])].map((tz) => (
                  <option key={tz} value={tz}>{tz}</option>
                ))}
              </Select>
            </Field>
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            Currently stored for <span className="font-medium text-foreground">{formatInTimezone(schedule.scheduledAt, schedule.timezone)}</span> ({schedule.timezone}). Recipients and sender account stay the same.
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
          <Button onClick={handleSave} loading={saveMutation.isPending}>Save changes</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function SchedulerPage() {
  usePageTitle('Scheduler');
  const queryClient = useQueryClient();
  const openCompose = useComposeStore((s) => s.openCompose);
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState(null);
  const [cancelling, setCancelling] = useState(null);

  const listQuery = useQuery({
    queryKey: ['scheduler', { status, page }],
    queryFn: async () => {
      const res = await schedulerApi.list({ status: status || undefined, page, limit: PAGE_SIZE });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['scheduler'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const cancelMutation = useMutation({
    mutationFn: (id) => schedulerApi.cancel(id),
    onSuccess: () => {
      toast.success('Scheduled email cancelled');
      setCancelling(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not cancel the scheduled email.'));
      setCancelling(null);
    },
  });

  const retryMutation = useMutation({
    mutationFn: (id) => schedulerApi.retry(id),
    onSuccess: () => {
      toast.success('Retry scheduled — the worker will attempt delivery again.');
      invalidate();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not retry this email.')),
  });

  const items = listQuery.data?.items || [];
  const pagination = listQuery.data?.pagination || null;

  function changeStatus(next) {
    setStatus(next);
    setPage(1);
  }

  return (
    <div>
      <PageHeader
        title="Scheduler"
        description="Plan emails for a specific date, time and timezone. Each send is stored in UTC, executed once by the background worker and can be cancelled before delivery."
        icon={CalendarClock}
        actions={
          <>
            <Button variant="outline" size="sm" onClick={() => listQuery.refetch()} aria-label="Refresh schedules">
              <RefreshCw className={cn('h-4 w-4', listQuery.isFetching && 'animate-spin')} /> Refresh
            </Button>
            <Button size="sm" onClick={() => openCompose({ openSchedule: true })}>
              <CalendarPlus className="h-4 w-4" /> Schedule email
            </Button>
          </>
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by status">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value || 'all'}
            type="button"
            role="tab"
            aria-selected={status === tab.value}
            onClick={() => changeStatus(tab.value)}
            className={cn(
              'rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
              status === tab.value
                ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="card-surface overflow-hidden">
        {listQuery.isLoading ? (
          <SkeletonTable rows={5} cols={5} />
        ) : listQuery.isError ? (
          <div className="p-5">
            <ErrorState title="Could not load scheduled emails" error={listQuery.error} onRetry={() => listQuery.refetch()} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState
            icon={CalendarClock}
            title={status ? `No ${status} scheduled emails` : 'Nothing scheduled yet'}
            description={status ? 'Try another status filter to see more scheduled emails.' : 'Schedule an email from here or from the compose window — it will be delivered at the exact time you choose, even if you are offline.'}
            action={
              status ? (
                <Button variant="outline" size="sm" onClick={() => changeStatus('')}>Show all statuses</Button>
              ) : (
                <Button size="sm" onClick={() => openCompose({ openSchedule: true })}>
                  <CalendarPlus className="h-4 w-4" /> Schedule your first email
                </Button>
              )
            }
          />
        ) : (
          <>
            {/* Desktop table */}
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[860px] text-left text-sm">
                <thead>
                  <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                    <th className="px-4 py-3">Email</th>
                    <th className="px-4 py-3">Recipients</th>
                    <th className="px-4 py-3">Scheduled for</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {items.map((s) => (
                    <tr key={s.id} className="align-top transition-colors hover:bg-muted/25">
                      <td className="max-w-[280px] px-4 py-3.5">
                        <p className="truncate font-semibold text-foreground">{s.subject || '(no subject)'}</p>
                        <p className="mt-0.5 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{s.bodyText || htmlToText(s.bodyHtml)}</p>
                        <p className="mt-1.5 text-[11px] text-muted-foreground">
                          From {s.account?.email || 'account'}
                          {s.account?.isDemo && <Badge variant="muted" className="ml-1.5">Demo</Badge>}
                        </p>
                      </td>
                      <td className="max-w-[200px] px-4 py-3.5">
                        <div className="flex flex-wrap gap-1">
                          {(s.to || []).slice(0, 3).map((addr) => (
                            <span key={addr} className="max-w-[180px] truncate rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-foreground/80">{addr}</span>
                          ))}
                          {(s.to || []).length > 3 && <span className="text-[11px] text-muted-foreground">+{s.to.length - 3} more</span>}
                        </div>
                        {(s.cc?.length > 0 || s.bcc?.length > 0) && (
                          <p className="mt-1 text-[11px] text-muted-foreground">{s.cc?.length || 0} cc · {s.bcc?.length || 0} bcc</p>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-medium text-foreground">{formatInTimezone(s.scheduledAt, s.timezone)}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">{timezoneLabel(s.timezone)}</p>
                        {s.status === 'pending' && (
                          <p className="mt-1 inline-flex items-center gap-1 text-[11px] font-medium text-primary">
                            <Clock className="h-3 w-3" /> {relativeFromNow(s.scheduledAt)}
                          </p>
                        )}
                        {s.status === 'sent' && s.sentAt && (
                          <p className="mt-1 text-[11px] text-emerald-600 dark:text-emerald-400">Sent {formatDateTime(s.sentAt, 'MMM d · h:mm a')}</p>
                        )}
                        {s.status === 'cancelled' && s.cancelledAt && (
                          <p className="mt-1 text-[11px] text-muted-foreground">Cancelled {formatDateTime(s.cancelledAt, 'MMM d · h:mm a')}</p>
                        )}
                        {s.attempts > 0 && s.status !== 'sent' && (
                          <p className="mt-1 text-[11px] text-muted-foreground">{s.attempts} attempt{s.attempts === 1 ? '' : 's'}</p>
                        )}
                        {s.error && (
                          <p className="mt-1.5 flex max-w-[240px] items-start gap-1 rounded-md bg-destructive/10 px-1.5 py-1 text-[11px] text-destructive">
                            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" /> <span className="break-words">{s.error}</span>
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <StatusBadge status={s.status} />
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="flex items-center justify-end gap-1">
                          {s.status === 'pending' && (
                            <>
                              <IconButton label="Edit scheduled email" size="icon-sm" variant="outline" onClick={() => setEditing(s)}>
                                <Pencil className="h-3.5 w-3.5" />
                              </IconButton>
                              <Button variant="outline" size="sm" className="h-8 text-xs text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setCancelling(s)}>
                                <XCircle className="h-3.5 w-3.5" /> Cancel
                              </Button>
                            </>
                          )}
                          {s.status === 'failed' && (
                            <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => retryMutation.mutate(s.id)} disabled={retryMutation.isPending && retryMutation.variables === s.id}>
                              <RotateCcw className={cn('h-3.5 w-3.5', retryMutation.isPending && retryMutation.variables === s.id && 'animate-spin')} /> Retry
                            </Button>
                          )}
                          {s.status === 'sent' && (
                            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Send className="h-3 w-3" /> Delivered</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Mobile cards */}
            <ul className="divide-y divide-border md:hidden">
              {items.map((s) => (
                <li key={s.id} className="space-y-2.5 p-4">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 flex-1 text-sm font-semibold text-foreground">{s.subject || '(no subject)'}</p>
                    <StatusBadge status={s.status} />
                  </div>
                  <p className="text-xs text-muted-foreground">To {(s.to || []).join(', ') || '—'}</p>
                  <p className="text-xs text-muted-foreground line-clamp-2">{s.bodyText || htmlToText(s.bodyHtml)}</p>
                  <div className="rounded-lg bg-muted/50 px-2.5 py-2 text-xs">
                    <p className="inline-flex items-center gap-1.5 font-medium text-foreground"><CalendarClock className="h-3.5 w-3.5 text-primary" /> {formatInTimezone(s.scheduledAt, s.timezone)}</p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">{timezoneLabel(s.timezone)} · from {s.account?.email}</p>
                  </div>
                  {s.error && <p className="rounded-md bg-destructive/10 px-2 py-1.5 text-[11px] text-destructive">{s.error}</p>}
                  <div className="flex flex-wrap gap-2">
                    {s.status === 'pending' && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => setEditing(s)}><Pencil className="h-3.5 w-3.5" /> Edit</Button>
                        <Button variant="outline" size="sm" className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setCancelling(s)}><XCircle className="h-3.5 w-3.5" /> Cancel</Button>
                      </>
                    )}
                    {s.status === 'failed' && (
                      <Button variant="outline" size="sm" onClick={() => retryMutation.mutate(s.id)} disabled={retryMutation.isPending}>
                        <RotateCcw className="h-3.5 w-3.5" /> Retry sending
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>

            {pagination && <Pagination pagination={pagination} itemLabel="scheduled emails" onPageChange={setPage} />}
          </>
        )}
      </div>

      <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
        Showing {formatNumber(pagination?.total ?? items.length)} scheduled email{(pagination?.total ?? items.length) === 1 ? '' : 's'}. Failed deliveries are retried with bounded exponential backoff before they are marked failed; you can retry any failed email manually.
      </p>

      {editing && <EditScheduleDialog schedule={editing} open={Boolean(editing)} onOpenChange={(v) => { if (!v) setEditing(null); }} onSaved={invalidate} />}

      <ConfirmDialog
        open={Boolean(cancelling)}
        onOpenChange={(v) => { if (!v) setCancelling(null); }}
        title="Cancel this scheduled email?"
        description={cancelling ? `“${cancelling.subject}” will not be sent. You can schedule a new email at any time.` : ''}
        confirmLabel="Cancel email"
        cancelLabel="Keep scheduled"
        destructive
        icon={XCircle}
        loading={cancelMutation.isPending}
        onConfirm={() => cancelling && cancelMutation.mutate(cancelling.id)}
      />
    </div>
  );
}
