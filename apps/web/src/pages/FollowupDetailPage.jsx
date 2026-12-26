import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowLeft, BellOff, CheckCheck, Clock, Eye, FileText, Hourglass, MailOpen, Moon, Pause, Pencil, Play, Plus,
  RefreshCw, Repeat, RotateCcw, Search, ShieldCheck, ThumbsDown, ThumbsUp, Trash2, UserPlus, Users, XCircle, X,
  Mail, History, AlertTriangle, Settings2, Send,
} from 'lucide-react';
import { accountsApi, contactsApi, followupsApi, templatesApi } from '@/lib/endpoints.js';
import {
  COMMON_TIMEZONES, cn, formatDateTime, formatDelay, formatNumber, getErrorMessage, htmlToText,
  minutesToTimeInput, timeInputToMinutes, timezoneLabel,
} from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field, Label } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonTable } from '@/components/ui/skeleton.jsx';
import { Avatar } from '@/components/ui/avatar.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import { RichTextEditor } from '@/components/email/RichTextEditor.jsx';

const PAGE_SIZE = 15;

const ENROLLMENT_TABS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'awaiting_approval', label: 'Awaiting approval' },
  { value: 'completed', label: 'Completed' },
  { value: 'stopped', label: 'Stopped' },
  { value: 'cancelled', label: 'Cancelled' },
  { value: 'paused', label: 'Paused' },
];

const EVENT_STATUS_VARIANT = { sent: 'success', awaiting_approval: 'warning', skipped: 'muted', failed: 'danger', planned: 'outline', scheduled: 'info', cancelled: 'muted' };

function EnrollDialog({ sequenceId, open, onOpenChange }) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 300);
  const [contactId, setContactId] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSearch('');
    setContactId('');
    setError('');
  }, [open]);

  const contactsQuery = useQuery({
    queryKey: ['contacts', 'enroll-picker', debouncedSearch],
    queryFn: async () => (await contactsApi.list({ search: debouncedSearch.trim() || undefined, limit: 25, sort: 'name' })).data || [],
    enabled: open,
  });

  const enrollMutation = useMutation({
    mutationFn: () => followupsApi.enroll(sequenceId, { contactId }),
    onSuccess: () => {
      toast.success('Contact enrolled — the first step will be processed by the worker');
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      onOpenChange(false);
    },
    onError: (err) => setError(getErrorMessage(err, 'Could not enroll this contact.')),
  });

  const contacts = contactsQuery.data || [];
  const selected = contacts.find((c) => c.id === contactId);

  return (
    <Dialog open={open} onOpenChange={(v) => (!enrollMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Enroll a contact</DialogTitle>
          <DialogDescription>The contact is added to this sequence at step 1. Only subscribed, active and unarchived contacts with an email address can be enrolled, and a contact can only be enrolled once per sequence.</DialogDescription>
        </DialogHeader>
        {error && <Alert variant="danger" onDismiss={() => setError('')}>{error}</Alert>}
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input value={search} onChange={(e) => { setSearch(e.target.value); setContactId(''); }} placeholder="Search contacts by name, email or company…" className="pl-9" aria-label="Search contacts to enroll" />
        </div>
        <div className="max-h-[300px] overflow-y-auto rounded-xl border border-border">
          {contactsQuery.isLoading ? (
            <div className="space-y-2 p-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-11 w-full" />)}</div>
          ) : contacts.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">No contacts match your search.</p>
          ) : (
            <ul className="divide-y divide-border">
              {contacts.map((c) => {
                const eligible = c.consentStatus === 'subscribed' && c.suppressionStatus === 'active' && !c.archived;
                const active = contactId === c.id;
                return (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => { setContactId(c.id); setError(''); }}
                      aria-pressed={active}
                      className={cn('flex w-full items-center gap-3 px-3 py-2.5 text-left transition', active ? 'bg-primary/[0.07]' : 'hover:bg-muted/40')}
                    >
                      <span className={cn('flex h-4 w-4 shrink-0 items-center justify-center rounded-full border', active ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                        {active && <span className="h-1.5 w-1.5 rounded-full bg-current" />}
                      </span>
                      <Avatar name={c.name} email={c.email} size="sm" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-foreground">{c.name || '(no name)'}</span>
                        <span className="block truncate text-xs text-muted-foreground">{c.email}{c.company ? ` · ${c.company}` : ''}</span>
                      </span>
                      {!eligible && (
                        <Badge variant={c.archived ? 'muted' : c.consentStatus === 'unsubscribed' ? 'purple' : 'warning'}>
                          {c.archived ? 'archived' : c.consentStatus !== 'subscribed' ? c.consentStatus : c.suppressionStatus}
                        </Badge>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {selected && !(selected.consentStatus === 'subscribed' && selected.suppressionStatus === 'active' && !selected.archived) && (
          <p className="text-[11px] text-amber-700 dark:text-amber-300">This contact is not currently eligible (consent, suppression or archived). The server will refuse the enrollment.</p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={enrollMutation.isPending}>Cancel</Button>
          <Button onClick={() => enrollMutation.mutate()} loading={enrollMutation.isPending} disabled={!contactId}>
            <UserPlus className="h-4 w-4" /> Enroll contact
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EditSequenceDialog({ sequence, open, onOpenChange, templates }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({ name: '', description: '', stopOnReply: true, draftFirst: true, quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', timezone: 'UTC' });
  const [steps, setSteps] = useState([]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!open || !sequence) return;
    const hasQuiet = sequence.quietHoursStart !== null && sequence.quietHoursStart !== undefined && sequence.quietHoursEnd !== null && sequence.quietHoursEnd !== undefined;
    setForm({
      name: sequence.name || '',
      description: sequence.description || '',
      stopOnReply: Boolean(sequence.stopOnReply),
      draftFirst: Boolean(sequence.draftFirst),
      quietEnabled: hasQuiet,
      quietStart: hasQuiet ? minutesToTimeInput(sequence.quietHoursStart) : '22:00',
      quietEnd: hasQuiet ? minutesToTimeInput(sequence.quietHoursEnd) : '08:00',
      timezone: sequence.timezone || 'UTC',
    });
    setSteps((sequence.steps || []).map((s, i) => ({ key: s.id || `s-${i}`, templateId: s.templateId, delayMinutes: s.delayMinutes, subjectOverride: s.subjectOverride || '' })));
    setErrors({});
  }, [open, sequence]);

  const saveMutation = useMutation({
    mutationFn: (payload) => followupsApi.updateSequence(sequence.id, payload),
    onSuccess: () => {
      toast.success('Sequence updated');
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      onOpenChange(false);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not update the sequence.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function updateStep(key, patch) {
    setSteps((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Sequence name is required.';
    steps.forEach((s, i) => {
      if (!s.templateId) next.steps = `Choose a template for step ${i + 1}.`;
      const delay = Number(s.delayMinutes);
      if (!Number.isFinite(delay) || delay < 0 || delay > 525600) next.steps = `Step ${i + 1}: delay must be between 0 and 525,600 minutes.`;
    });
    let qStart = null;
    let qEnd = null;
    if (form.quietEnabled) {
      qStart = timeInputToMinutes(form.quietStart);
      qEnd = timeInputToMinutes(form.quietEnd);
      if (qStart === null || qEnd === null || qStart === qEnd) next.quiet = 'Choose two different quiet-hour times.';
    }
    setErrors(next);
    if (Object.keys(next).length) return;
    saveMutation.mutate({
      name: form.name.trim(),
      description: form.description.trim() || null,
      stopOnReply: form.stopOnReply,
      draftFirst: form.draftFirst,
      quietHoursStart: qStart,
      quietHoursEnd: qEnd,
      timezone: form.timezone,
      steps: steps.map((s) => ({ templateId: s.templateId, delayMinutes: Number(s.delayMinutes), ...(s.subjectOverride.trim() ? { subjectOverride: s.subjectOverride.trim() } : {}) })),
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!saveMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Edit sequence</DialogTitle>
          <DialogDescription>Changes apply to future steps. Delays are measured from the previous step; existing enrollments keep their next scheduled run unless their step is re-run.</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <Field label="Sequence name" htmlFor="efu-name" required error={errors.name}>
            <Input id="efu-name" value={form.name} onChange={(e) => set('name', e.target.value)} maxLength={120} invalid={Boolean(errors.name)} />
          </Field>
          <Field label="Description" htmlFor="efu-desc">
            <Textarea id="efu-desc" rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} maxLength={400} />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3">
              <Switch checked={form.stopOnReply} onCheckedChange={(v) => set('stopOnReply', v)} aria-label="Stop on reply" />
              <span><span className="block text-sm font-medium text-foreground">Stop on reply</span><span className="text-xs text-muted-foreground">End the sequence when the contact replies.</span></span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border p-3">
              <Switch checked={form.draftFirst} onCheckedChange={(v) => set('draftFirst', v)} aria-label="Review before send" />
              <span><span className="block text-sm font-medium text-foreground">Review before send</span><span className="text-xs text-muted-foreground">Approve each step draft before it is sent.</span></span>
            </label>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <p className="text-sm font-medium text-foreground">Steps ({steps.length})</p>
              <Button type="button" variant="outline" size="sm" onClick={() => setSteps((prev) => [...prev, { key: `new-${Date.now()}`, templateId: '', delayMinutes: 4320, subjectOverride: '' }])} disabled={steps.length >= 10}>
                <Plus className="h-3.5 w-3.5" /> Add step
              </Button>
            </div>
            {errors.steps && <p className="text-xs font-medium text-destructive" role="alert">{errors.steps}</p>}
            {steps.map((s, index) => (
              <div key={s.key} className="grid gap-2 rounded-xl border border-border bg-muted/20 p-3 sm:grid-cols-[1fr_120px_auto]">
                <div className="sm:col-span-2 grid gap-2 sm:grid-cols-2">
                  <div>
                    <label htmlFor={`efu-tpl-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Step {index + 1} template</label>
                    <Select id={`efu-tpl-${s.key}`} value={s.templateId} onChange={(e) => updateStep(s.key, { templateId: e.target.value })} className="h-9 text-xs">
                      <option value="">Choose a template…</option>
                      {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                    </Select>
                  </div>
                  <div>
                    <label htmlFor={`efu-subj-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Subject override (optional)</label>
                    <Input id={`efu-subj-${s.key}`} value={s.subjectOverride} onChange={(e) => updateStep(s.key, { subjectOverride: e.target.value })} className="h-9 text-xs" maxLength={300} />
                  </div>
                </div>
                <div>
                  <label htmlFor={`efu-delay-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Delay (minutes)</label>
                  <Input id={`efu-delay-${s.key}`} type="number" min={0} max={525600} value={s.delayMinutes} onChange={(e) => updateStep(s.key, { delayMinutes: e.target.value })} className="h-9 text-xs" disabled={index === 0} />
                </div>
                <div className="flex items-end justify-end sm:col-span-3">
                  <Button type="button" variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setSteps((prev) => prev.filter((x) => x.key !== s.key))} disabled={steps.length === 1}>
                    <Trash2 className="h-3.5 w-3.5" /> Remove step
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-border bg-muted/20 p-3.5">
            <label className="flex cursor-pointer items-center gap-2.5">
              <Switch checked={form.quietEnabled} onCheckedChange={(v) => set('quietEnabled', v)} aria-label="Enable quiet hours" />
              <span className="text-sm font-medium text-foreground">Quiet hours</span>
            </label>
            {form.quietEnabled && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field label="From" htmlFor="efu-q1"><Input id="efu-q1" type="time" value={form.quietStart} onChange={(e) => set('quietStart', e.target.value)} /></Field>
                <Field label="To" htmlFor="efu-q2"><Input id="efu-q2" type="time" value={form.quietEnd} onChange={(e) => set('quietEnd', e.target.value)} /></Field>
                <Field label="Timezone" htmlFor="efu-tz">
                  <Select id="efu-tz" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                    {[...new Set([form.timezone, ...COMMON_TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                  </Select>
                </Field>
              </div>
            )}
            {errors.quiet && <p className="mt-2 text-xs font-medium text-destructive" role="alert">{errors.quiet}</p>}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={saveMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={saveMutation.isPending}>Save changes</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EventTimeline({ enrollment }) {
  const events = enrollment.events || [];
  if (!events.length) {
    return <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-xs text-muted-foreground">No step events yet. The worker will create the first planned step shortly, or you can run this enrollment now.</p>;
  }
  return (
    <ol className="relative space-y-3 border-l-2 border-border pl-5">
      {events.map((ev) => {
        const variant = EVENT_STATUS_VARIANT[ev.status] || 'outline';
        const detail = ev.detail && typeof ev.detail === 'object' ? ev.detail : {};
        const failedReason = ev.error || detail.error || detail.reason || detail.skipReason;
        return (
          <li key={ev.id} className="relative">
            <span className={cn(
              'absolute -left-[27px] top-1.5 h-3 w-3 rounded-full border-2 border-card',
              ev.status === 'sent' ? 'bg-emerald-500' : ev.status === 'awaiting_approval' ? 'bg-amber-500' : ev.status === 'failed' ? 'bg-destructive' : ev.status === 'planned' ? 'bg-primary' : 'bg-muted-foreground/50',
            )} />
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground">Step {ev.stepOrder}</span>
                <Badge variant={variant}>{String(ev.status || '').replaceAll('_', ' ')}</Badge>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-[11px] text-muted-foreground">
                {ev.scheduledFor && <span>Scheduled {formatDateTime(ev.scheduledFor)}</span>}
                {ev.executedAt && <span>Executed {formatDateTime(ev.executedAt)}</span>}
                {ev.createdAt && <span>Created {formatDateTime(ev.createdAt, 'MMM d · h:mm a')}</span>}
              </div>
              {(detail.subject || detail.templateName) && (
                <p className="mt-1.5 text-xs text-foreground/90">
                  {detail.templateName && <span className="text-muted-foreground">Template: {detail.templateName}. </span>}
                  {detail.subject && <span className="font-medium">“{detail.subject}”</span>}
                </p>
              )}
              {failedReason && <p className="mt-1.5 rounded-md bg-destructive/10 px-2 py-1 text-[11px] text-destructive">{String(failedReason)}</p>}
              {detail.rejectedByUser && <p className="mt-1.5 text-[11px] text-muted-foreground">Rejected by you — the draft was discarded and the sequence moved on.</p>}
              {detail.approvedByUser && <p className="mt-1.5 text-[11px] text-emerald-700 dark:text-emerald-300">Approved and sent by you.</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function EnrollmentDialog({ enrollmentId, onClose, onChanged }) {
  const queryClient = useQueryClient();
  const [approveOpen, setApproveOpen] = useState(false);
  const [confirm, setConfirm] = useState(null); // 'reject' | 'cancel'
  const [draftSubject, setDraftSubject] = useState('');
  const [draftHtml, setDraftHtml] = useState('');
  const [editorKey, setEditorKey] = useState(0);

  const enrollmentQuery = useQuery({
    queryKey: ['followups', 'enrollment', enrollmentId],
    queryFn: async () => (await followupsApi.enrollment(enrollmentId)).data.enrollment,
    enabled: Boolean(enrollmentId),
  });
  const enrollment = enrollmentQuery.data;

  const pendingEvent = useMemo(
    () => (enrollment?.events || []).filter((e) => e.status === 'awaiting_approval').sort((a, b) => (b.stepOrder - a.stepOrder))[0] || null,
    [enrollment],
  );
  const pendingDetail = pendingEvent?.detail && typeof pendingEvent.detail === 'object' ? pendingEvent.detail : {};
  const nextStepOrder = (enrollment?.currentStep || 0) + 1;

  useEffect(() => {
    if (approveOpen && pendingEvent) {
      setDraftSubject(pendingDetail.subject || '');
      setDraftHtml(pendingDetail.bodyHtml || `<p>${(pendingDetail.bodyText || '').replace(/</g, '&lt;')}</p>`);
      setEditorKey((n) => n + 1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approveOpen, pendingEvent?.id]);

  function invalidateAll() {
    queryClient.invalidateQueries({ queryKey: ['followups'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
    onChanged?.();
  }

  const runMutation = useMutation({
    mutationFn: () => followupsApi.runEnrollment(enrollmentId),
    onSuccess: (res) => {
      const status = res.data?.result?.status;
      if (status === 'awaiting_approval') toast.info('Step processed — a draft is awaiting your approval.');
      else if (status === 'sent') toast.success('Follow-up step sent');
      else if (status === 'skipped' || status === 'stopped') toast.info(`Step skipped (${res.data?.result?.reason || 'not eligible'}).`);
      else toast.success('Enrollment processed');
      invalidateAll();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not process this enrollment right now.')),
  });

  const approveMutation = useMutation({
    mutationFn: () => followupsApi.approveEnrollment(enrollmentId, {
      ...(draftSubject.trim() ? { subject: draftSubject.trim() } : {}),
      ...(htmlToText(draftHtml).trim() ? { bodyHtml: draftHtml } : {}),
    }),
    onSuccess: () => {
      toast.success('Follow-up approved and sent');
      setApproveOpen(false);
      invalidateAll();
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not approve and send this follow-up.')),
  });

  const rejectMutation = useMutation({
    mutationFn: () => followupsApi.rejectEnrollment(enrollmentId),
    onSuccess: () => {
      toast.success('Follow-up draft rejected — the sequence moved to the next step');
      setConfirm(null);
      invalidateAll();
    },
    onError: (err) => { toast.error(getErrorMessage(err, 'Could not reject this draft.')); setConfirm(null); },
  });

  const cancelMutation = useMutation({
    mutationFn: () => followupsApi.cancelEnrollment(enrollmentId),
    onSuccess: () => {
      toast.success('Enrollment cancelled');
      setConfirm(null);
      invalidateAll();
    },
    onError: (err) => { toast.error(getErrorMessage(err, 'Could not cancel this enrollment.')); setConfirm(null); },
  });

  return (
    <>
      <Dialog open={Boolean(enrollmentId) && !confirm && !approveOpen} onOpenChange={(v) => (!v ? onClose() : null)}>
        <DialogContent className="max-w-2xl">
          {enrollmentQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-32 w-full" />
            </div>
          ) : enrollmentQuery.isError ? (
            <ErrorState error={enrollmentQuery.error} onRetry={() => enrollmentQuery.refetch()} />
          ) : enrollment ? (
            <>
              <DialogHeader>
                <div className="flex items-start gap-3">
                  <Avatar name={enrollment.contact?.name} email={enrollment.contact?.email} size="lg" />
                  <div className="min-w-0 flex-1">
                    <DialogTitle className="truncate">{enrollment.contact?.name || enrollment.contact?.email || 'Enrollment'}</DialogTitle>
                    <DialogDescription className="truncate">
                      {enrollment.contact?.email} · {enrollment.sequence?.name || 'Follow-up sequence'}
                    </DialogDescription>
                  </div>
                  <StatusBadge status={enrollment.status} />
                </div>
              </DialogHeader>

              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                {[
                  { label: 'Progress', value: `${Math.min(enrollment.currentStep || 0, enrollment.stepsTotal || 0)} / ${enrollment.stepsTotal || 0} steps` },
                  { label: 'Next run', value: enrollment.nextRunAt ? formatDateTime(enrollment.nextRunAt, 'MMM d, h:mm a') : '—' },
                  { label: 'Last sent', value: enrollment.lastSentAt ? formatDateTime(enrollment.lastSentAt, 'MMM d, h:mm a') : '—' },
                  { label: 'Sender', value: enrollment.account?.email || '—' },
                ].map((s) => (
                  <div key={s.label} className="rounded-lg border border-border bg-muted/25 px-2.5 py-2">
                    <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{s.label}</p>
                    <p className="mt-0.5 truncate text-xs font-medium text-foreground" title={s.value}>{s.value}</p>
                  </div>
                ))}
              </div>

              {enrollment.status === 'awaiting_approval' && pendingEvent && (
                <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="inline-flex items-center gap-1.5 text-sm font-semibold text-foreground">
                      <ShieldCheck className="h-4 w-4 text-amber-600 dark:text-amber-300" /> Step {pendingEvent.stepOrder} needs your approval
                    </p>
                    <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Mail className="h-3 w-3" /> To {enrollment.contact?.email}</span>
                  </div>
                  <div className="mt-3 rounded-lg border border-border bg-card px-3.5 py-3">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Subject</p>
                    <p className="mt-0.5 text-sm font-semibold text-foreground">{pendingDetail.subject || '—'}</p>
                    <div className="mt-3 max-h-44 overflow-y-auto border-t border-border pt-3">
                      <SafeHtml html={pendingDetail.bodyHtml} emptyText={pendingDetail.bodyText || 'No body preview available.'} />
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <Button size="sm" onClick={() => setApproveOpen(true)}>
                      <ThumbsUp className="h-3.5 w-3.5" /> Review &amp; approve to send
                    </Button>
                    <Button size="sm" variant="outline" className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirm('reject')}>
                      <ThumbsDown className="h-3.5 w-3.5" /> Reject draft
                    </Button>
                    <span className="ml-auto text-[11px] text-muted-foreground">Nothing is sent until you approve.</span>
                  </div>
                </div>
              )}

              {enrollment.stopReason && (
                <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">Stop reason:</span> {String(enrollment.stopReason).replaceAll('_', ' ')}
                </p>
              )}

              <div>
                <div className="mb-2 flex items-center justify-between">
                  <p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><History className="h-3.5 w-3.5" /> Step activity</p>
                  <Button variant="outline" size="sm" onClick={() => enrollmentQuery.refetch()} aria-label="Refresh enrollment">
                    <RefreshCw className={cn('h-3.5 w-3.5', enrollmentQuery.isFetching && 'animate-spin')} /> Refresh
                  </Button>
                </div>
                <div className="max-h-[34vh] overflow-y-auto pr-1">
                  <EventTimeline enrollment={enrollment} />
                </div>
              </div>

              <DialogFooter className="flex-wrap gap-2 sm:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  {enrollment.status === 'active' && (
                    <Button variant="outline" size="sm" onClick={() => runMutation.mutate()} loading={runMutation.isPending}>
                      {!runMutation.isPending && <RotateCcw className="h-3.5 w-3.5" />} Run next step now
                    </Button>
                  )}
                  {['active', 'awaiting_approval', 'paused'].includes(enrollment.status) && (
                    <Button variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirm('cancel')}>
                      <XCircle className="h-3.5 w-3.5" /> Cancel enrollment
                    </Button>
                  )}
                </div>
                <Button variant="outline" onClick={onClose}>Close</Button>
              </DialogFooter>
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {/* Approve dialog with editable subject/body */}
      <Dialog open={approveOpen} onOpenChange={(v) => (!approveMutation.isPending ? setApproveOpen(v) : null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>Approve follow-up step {nextStepOrder}</DialogTitle>
            <DialogDescription>
              This sends immediately from {enrollment?.account?.email || 'the sequence account'} to {enrollment?.contact?.name || enrollment?.contact?.email} ({enrollment?.contact?.email}). You can edit the subject and body first.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <Field label="To" htmlFor="fu-approve-to">
              <Input id="fu-approve-to" value={enrollment?.contact?.email || ''} readOnly disabled className="bg-muted/50" />
            </Field>
            <Field label="Subject" htmlFor="fu-approve-subject" required>
              <Input id="fu-approve-subject" value={draftSubject} onChange={(e) => setDraftSubject(e.target.value)} maxLength={500} />
            </Field>
            <div className="space-y-1.5">
              <Label>Message</Label>
              <RichTextEditor key={editorKey} value={draftHtml} onChange={setDraftHtml} minHeight="min-h-[180px]" ariaLabel="Follow-up message body" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setApproveOpen(false)} disabled={approveMutation.isPending}>Back</Button>
            <Button onClick={() => approveMutation.mutate()} loading={approveMutation.isPending} disabled={!draftSubject.trim() || !htmlToText(draftHtml).trim()}>
              <Send className="h-4 w-4" /> Approve &amp; send
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirm === 'reject'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Reject this follow-up draft?"
        description={`The draft for step ${pendingEvent?.stepOrder || ''} will be discarded and the enrollment will advance to the next step${enrollment?.sequence?.stopOnReply ? '' : ''}. Sent emails are not affected.`}
        confirmLabel="Reject draft"
        destructive
        icon={ThumbsDown}
        loading={rejectMutation.isPending}
        onConfirm={() => rejectMutation.mutate()}
      />
      <ConfirmDialog
        open={confirm === 'cancel'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Cancel this enrollment?"
        description={`${enrollment?.contact?.name || enrollment?.contact?.email || 'This contact'} will receive no further follow-ups from ${enrollment?.sequence?.name || 'this sequence'}. Pending drafts for this enrollment are discarded.`}
        confirmLabel="Cancel enrollment"
        cancelLabel="Keep enrollment"
        destructive
        icon={XCircle}
        loading={cancelMutation.isPending}
        onConfirm={() => cancelMutation.mutate()}
      />
    </>
  );
}

export default function FollowupDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [statusTab, setStatusTab] = useState('');
  const [page, setPage] = useState(1);
  const [enrolling, setEnrolling] = useState(false);
  const [editing, setEditing] = useState(false);
  const [detailId, setDetailId] = useState(null);
  const [confirm, setConfirm] = useState(null); // 'activate' | 'pause' | 'delete'

  const sequenceQuery = useQuery({
    queryKey: ['followups', 'sequence', id],
    queryFn: async () => (await followupsApi.sequence(id)).data.sequence,
    enabled: Boolean(id),
  });
  const sequence = sequenceQuery.data;
  usePageTitle(sequence?.name || 'Follow-up sequence');

  const enrollmentsQuery = useQuery({
    queryKey: ['followups', 'enrollments', id, { statusTab, page }],
    queryFn: async () => {
      const res = await followupsApi.enrollments({ sequenceId: id, status: statusTab || undefined, page, limit: PAGE_SIZE });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    enabled: Boolean(id),
    placeholderData: keepPreviousData,
    refetchInterval: 20_000,
  });

  const templatesQuery = useQuery({
    queryKey: ['templates', 'followup-detail-picker'],
    queryFn: async () => (await templatesApi.list({})).data.templates || [],
    enabled: editing,
  });

  const enrollments = enrollmentsQuery.data?.items || [];
  const pagination = enrollmentsQuery.data?.pagination || null;

  useEffect(() => { setPage(1); }, [statusTab]);

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['followups'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const statusMutation = useMutation({
    mutationFn: (action) => (action === 'activate' ? followupsApi.activateSequence(id) : followupsApi.pauseSequence(id)),
    onSuccess: (_res, action) => {
      toast.success(action === 'activate' ? 'Sequence activated — the worker will start processing enrollments' : 'Sequence paused — no further steps will be processed');
      setConfirm(null);
      invalidate();
    },
    onError: (err) => { toast.error(getErrorMessage(err, 'Could not change the sequence status.')); setConfirm(null); },
  });

  const deleteMutation = useMutation({
    mutationFn: () => followupsApi.deleteSequence(id),
    onSuccess: () => {
      toast.success('Sequence deleted');
      invalidate();
      navigate('/followups');
    },
    onError: (err) => { toast.error(getErrorMessage(err, 'Could not delete the sequence.')); setConfirm(null); },
  });

  if (sequenceQuery.isLoading) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-5 w-32" />
        <div className="card-surface space-y-3 p-6">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-4 w-96" />
        </div>
        <Skeleton className="h-48 w-full rounded-2xl" />
        <SkeletonTable rows={4} cols={4} />
      </div>
    );
  }

  if (sequenceQuery.isError) {
    return (
      <div>
        <Link to="/followups" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" /> Back to follow-ups</Link>
        <ErrorState title="This follow-up sequence could not be loaded" error={sequenceQuery.error} onRetry={() => sequenceQuery.refetch()} />
      </div>
    );
  }

  if (!sequence) return null;

  const counts = sequence.enrollmentCounts || {};
  const totalEnrollments = sequence.enrollmentCount ?? 0;
  const quietActive = sequence.quietHoursStart !== null && sequence.quietHoursStart !== undefined && sequence.quietHoursEnd !== null && sequence.quietHoursEnd !== undefined;
  const isActive = sequence.status === 'active';

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to="/followups" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to follow-ups
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
            <Pencil className="h-4 w-4" /> Edit sequence
          </Button>
          {isActive ? (
            <Button variant="outline" size="sm" onClick={() => setConfirm('pause')}>
              <Pause className="h-4 w-4" /> Pause
            </Button>
          ) : (
            <Button size="sm" onClick={() => setConfirm('activate')}>
              <Play className="h-4 w-4" /> Activate
            </Button>
          )}
          <Button variant="outline" size="sm" className="text-destructive hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirm('delete')}>
            <Trash2 className="h-4 w-4" /> Delete
          </Button>
        </div>
      </div>

      {/* Hero */}
      <div className="card-surface mb-5 p-5 sm:p-6">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary"><Repeat className="h-5 w-5" aria-hidden="true" /></span>
              <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">{sequence.name}</h1>
              <StatusBadge status={sequence.status} />
              {sequence.draftFirst && <Badge variant="info"><ShieldCheck className="h-3 w-3" /> Review before send</Badge>}
              {sequence.stopOnReply && <Badge variant="muted"><BellOff className="h-3 w-3" /> Stops on reply</Badge>}
            </div>
            {sequence.description && <p className="mt-2.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{sequence.description}</p>}
            <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> {sequence.account?.email || 'No sender account'}{sequence.account?.isDemo ? ' (demo)' : ''}</span>
              <span className="inline-flex items-center gap-1.5"><Moon className="h-3.5 w-3.5" /> {quietActive ? `Quiet hours ${minutesToTimeInput(sequence.quietHoursStart)}–${minutesToTimeInput(sequence.quietHoursEnd)} (${timezoneLabel(sequence.timezone)})` : `No quiet hours · ${timezoneLabel(sequence.timezone || 'UTC')}`}</span>
              <span className="inline-flex items-center gap-1.5"><Hourglass className="h-3.5 w-3.5" /> {sequence.steps?.length || sequence.maxSteps} step{(sequence.steps?.length || sequence.maxSteps) === 1 ? '' : 's'}</span>
            </div>
          </div>
          <div className="grid w-full shrink-0 grid-cols-3 gap-2 lg:w-80">
            {[
              { label: 'Active', value: counts.active || 0, tone: 'text-emerald-600 dark:text-emerald-400' },
              { label: 'Awaiting approval', value: counts.awaiting_approval || 0, tone: (counts.awaiting_approval || 0) > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-foreground' },
              { label: 'Total', value: totalEnrollments, tone: 'text-foreground' },
            ].map((s) => (
              <div key={s.label} className="rounded-xl border border-border bg-background/60 px-2.5 py-2.5 text-center">
                <p className={cn('font-display text-xl font-bold leading-none', s.tone)}>{formatNumber(s.value)}</p>
                <p className="mt-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">{s.label}</p>
              </div>
            ))}
          </div>
        </div>
        {sequence.status === 'draft' && (
          <Alert variant="info" className="mt-4 py-2.5 text-xs">
            This sequence is a draft. Activate it so the worker starts processing enrolled contacts, and enroll contacts below. {sequence.draftFirst ? 'Each step will wait for your approval before sending.' : 'Steps will send automatically once due.'}
          </Alert>
        )}
      </div>

      {/* Steps */}
      <Card className="mb-5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-primary" /> Sequence steps</CardTitle>
          <CardDescription>Steps run in order. Each step uses a template and is scheduled relative to the previous step.</CardDescription>
        </CardHeader>
        <CardContent>
          <ol className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {(sequence.steps || []).map((step, index) => (
              <li key={step.id || index} className="rounded-xl border border-border bg-muted/20 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-primary">
                    <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold">{step.stepOrder || index + 1}</span>
                    Step {step.stepOrder || index + 1}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground"><Hourglass className="h-3 w-3" /> {index === 0 ? 'Immediately' : `after ${formatDelay(step.delayMinutes)}`}</span>
                </div>
                <p className="mt-2.5 text-sm font-semibold text-foreground">{step.template?.name || 'Template'}</p>
                <p className="mt-0.5 truncate text-xs text-muted-foreground">{step.subjectOverride || step.template?.subject || 'No subject'}</p>
                {step.subjectOverride && <Badge variant="secondary" className="mt-1.5">Subject overridden</Badge>}
              </li>
            ))}
          </ol>
          <p className="mt-3 text-[11px] leading-relaxed text-muted-foreground">
            {sequence.draftFirst ? 'Review before send is on: each step is drafted into your mailbox and appears in “Awaiting approval” until you approve or reject it.' : 'Review before send is off: due steps send automatically.'} Delays: {formatDelay(1440)} = 1 day, {formatDelay(10080)} = 1 week.
          </p>
        </CardContent>
      </Card>

      {/* Enrollments */}
      <Card>
        <CardHeader className="flex-col items-start gap-3 space-y-0 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <CardTitle className="flex items-center gap-2"><Users className="h-4 w-4 text-primary" /> Enrolled contacts</CardTitle>
            <CardDescription>Track every contact through the sequence, approve drafts and inspect step history.</CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => { sequenceQuery.refetch(); enrollmentsQuery.refetch(); }} aria-label="Refresh enrollments">
              <RefreshCw className={cn('h-3.5 w-3.5', enrollmentsQuery.isFetching && 'animate-spin')} /> Refresh
            </Button>
            <Button size="sm" onClick={() => setEnrolling(true)}>
              <UserPlus className="h-3.5 w-3.5" /> Enroll contact
            </Button>
          </div>
        </CardHeader>
        <CardContent className="px-0 pb-0 pt-0">
          <div className="flex flex-wrap gap-1.5 border-b border-border px-5 pb-3" role="tablist" aria-label="Filter enrollments by status">
            {ENROLLMENT_TABS.map((tab) => {
              const count = tab.value ? (counts[tab.value] ?? 0) : totalEnrollments;
              const active = statusTab === tab.value;
              return (
                <button
                  key={tab.value || 'all'}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusTab(tab.value)}
                  className={cn(
                    'rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                  )}
                >
                  {tab.label} <span className={cn('ml-0.5 tabular-nums', active ? 'opacity-80' : 'opacity-70')}>{formatNumber(count)}</span>
                </button>
              );
            })}
          </div>

          {enrollmentsQuery.isLoading ? (
            <SkeletonTable rows={4} cols={5} />
          ) : enrollmentsQuery.isError ? (
            <div className="p-5"><ErrorState compact error={enrollmentsQuery.error} onRetry={() => enrollmentsQuery.refetch()} /></div>
          ) : enrollments.length === 0 ? (
            <EmptyState
              icon={Users}
              title={statusTab ? `No ${statusTab.replaceAll('_', ' ')} enrollments` : 'No contacts enrolled yet'}
              description={statusTab ? 'Choose another status filter to see more enrollments.' : 'Enroll a contact to start the sequence. Only subscribed, active contacts can be enrolled, and each contact can be enrolled once.'}
              action={statusTab ? <Button variant="outline" size="sm" onClick={() => setStatusTab('')}>Show all</Button> : <Button size="sm" onClick={() => setEnrolling(true)}><UserPlus className="h-4 w-4" /> Enroll a contact</Button>}
            />
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[820px] text-left text-sm">
                  <thead>
                    <tr className="border-b border-border bg-muted/40 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                      <th className="px-5 py-2.5">Contact</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Progress</th>
                      <th className="px-4 py-2.5">Next run</th>
                      <th className="px-4 py-2.5">Last sent</th>
                      <th className="px-4 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {enrollments.map((e) => (
                      <tr key={e.id} className="transition hover:bg-muted/25">
                        <td className="px-5 py-3">
                          <button type="button" onClick={() => setDetailId(e.id)} className="flex items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md">
                            <Avatar name={e.contact?.name} email={e.contact?.email} size="sm" />
                            <span className="min-w-0">
                              <span className="block truncate text-sm font-semibold text-foreground hover:text-primary">{e.contact?.name || '(no name)'}</span>
                              <span className="block truncate text-xs text-muted-foreground">{e.contact?.email}{e.contact?.company ? ` · ${e.contact.company}` : ''}</span>
                            </span>
                          </button>
                        </td>
                        <td className="px-4 py-3"><StatusBadge status={e.status} /></td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                          Step {Math.min(e.currentStep || 0, e.stepsTotal || 0)} of {e.stepsTotal || 0}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">
                          {e.status === 'awaiting_approval' ? <Badge variant="warning" dot>Needs approval</Badge> : e.nextRunAt ? formatDateTime(e.nextRunAt, 'MMM d · h:mm a') : '—'}
                        </td>
                        <td className="whitespace-nowrap px-4 py-3 text-xs text-muted-foreground">{e.lastSentAt ? formatDateTime(e.lastSentAt, 'MMM d · h:mm a') : '—'}</td>
                        <td className="px-4 py-3 text-right">
                          <Button variant={e.status === 'awaiting_approval' ? 'default' : 'outline'} size="sm" className="h-8 text-xs" onClick={() => setDetailId(e.id)}>
                            {e.status === 'awaiting_approval' ? <><ShieldCheck className="h-3.5 w-3.5" /> Review</> : <><Eye className="h-3.5 w-3.5" /> View</>}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {pagination && pagination.total > pagination.limit && (
                <Pagination pagination={pagination} itemLabel="enrollments" onPageChange={setPage} />
              )}
            </>
          )}
        </CardContent>
      </Card>

      <EnrollDialog sequenceId={id} open={enrolling} onOpenChange={setEnrolling} />
      {editing && <EditSequenceDialog sequence={sequence} open={editing} onOpenChange={setEditing} templates={templatesQuery.data || []} />}
      {detailId && <EnrollmentDialog enrollmentId={detailId} onClose={() => setDetailId(null)} onChanged={() => { sequenceQuery.refetch(); enrollmentsQuery.refetch(); }} />}

      <ConfirmDialog
        open={confirm === 'activate'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Activate this follow-up sequence?"
        description={sequence.draftFirst
          ? 'The worker will begin processing enrolled contacts and schedule due steps. Because review-before-send is on, every step is created as a draft and waits for your approval before it is sent.'
          : `The worker will begin processing enrolled contacts and send due steps automatically from ${sequence.account?.email || 'the sequence account'}. Steps that fall in quiet hours are deferred.`}
        confirmLabel="Activate sequence"
        icon={Play}
        loading={statusMutation.isPending}
        onConfirm={() => statusMutation.mutate('activate')}
      />
      <ConfirmDialog
        open={confirm === 'pause'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title="Pause this follow-up sequence?"
        description="No further steps will be scheduled or sent while paused. Existing enrollments and their history are kept, and you can resume at any time."
        confirmLabel="Pause sequence"
        icon={Pause}
        loading={statusMutation.isPending}
        onConfirm={() => statusMutation.mutate('pause')}
      />
      <ConfirmDialog
        open={confirm === 'delete'}
        onOpenChange={(v) => { if (!v) setConfirm(null); }}
        title={`Delete “${sequence.name}”?`}
        description={`The sequence, its ${sequence.steps?.length || 0} step${(sequence.steps?.length || 0) === 1 ? '' : 's'} and ${totalEnrollments} enrollment record${totalEnrollments === 1 ? '' : 's'} will be permanently removed. This cannot be undone.`}
        confirmLabel="Delete sequence"
        destructive
        icon={Trash2}
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
      />
    </div>
  );
}
