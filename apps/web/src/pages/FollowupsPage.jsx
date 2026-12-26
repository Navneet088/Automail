import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, BellOff, CheckCheck, Clock, FileText, MailOpen, Moon, Pause, Play, Plus, RefreshCw, Repeat,
  ShieldCheck, Trash2, Users, X, GripVertical, Hourglass,
} from 'lucide-react';
import { accountsApi, followupsApi, templatesApi } from '@/lib/endpoints.js';
import {
  COMMON_TIMEZONES, cn, formatDelay, formatNumber, getErrorMessage, minutesToTimeInput, timeInputToMinutes, timezoneLabel,
} from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';

const MAX_STEPS = 10;

function newStep(index, templateId = '') {
  return { key: `${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`, templateId, delayMinutes: index === 0 ? 0 : 4320, subjectOverride: '' };
}

function SequenceFormDialog({ open, onOpenChange, templates, accounts }) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    name: '', description: '', accountId: '', stopOnReply: true, draftFirst: true,
    quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', timezone: 'UTC',
  });
  const [steps, setSteps] = useState([newStep(0)]);
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (!open) return;
    setForm({
      name: '', description: '', accountId: '', stopOnReply: true, draftFirst: true,
      quietEnabled: false, quietStart: '22:00', quietEnd: '08:00', timezone: 'UTC',
    });
    setSteps([newStep(0)]);
    setErrors({});
  }, [open]);

  useEffect(() => {
    if (open && !form.accountId && accounts.length) {
      setForm((prev) => ({ ...prev, accountId: accounts[0].id }));
    }
  }, [open, accounts, form.accountId]);

  const createMutation = useMutation({
    mutationFn: (payload) => followupsApi.createSequence(payload),
    onSuccess: (res) => {
      const created = res.data?.sequence;
      toast.success('Follow-up sequence created as a draft');
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      onOpenChange(false);
      if (created?.id) navigate(`/followups/${created.id}`);
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not create the sequence.')),
  });

  function set(key, value) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function updateStep(key, patch) {
    setSteps((prev) => prev.map((s) => (s.key === key ? { ...s, ...patch } : s)));
    setErrors((prev) => ({ ...prev, steps: undefined }));
  }

  function moveStep(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function submit(e) {
    e.preventDefault();
    const next = {};
    if (!form.name.trim()) next.name = 'Sequence name is required.';
    if (steps.length === 0) next.steps = 'Add at least one follow-up step.';
    steps.forEach((s, i) => {
      if (!s.templateId) next.steps = `Choose a template for step ${i + 1}.`;
      const delay = Number(s.delayMinutes);
      if (!Number.isFinite(delay) || delay < 0 || delay > 525600) next.steps = `Step ${i + 1}: delay must be between 0 and 525,600 minutes (1 year).`;
    });
    let qStart = null;
    let qEnd = null;
    if (form.quietEnabled) {
      qStart = timeInputToMinutes(form.quietStart);
      qEnd = timeInputToMinutes(form.quietEnd);
      if (qStart === null || qEnd === null) next.quiet = 'Choose both quiet-hours times.';
      else if (qStart === qEnd) next.quiet = 'Quiet hours must start and end at different times.';
    }
    setErrors(next);
    if (Object.keys(next).length) return;

    createMutation.mutate({
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      accountId: form.accountId || undefined,
      stopOnReply: form.stopOnReply,
      draftFirst: form.draftFirst,
      quietHoursStart: qStart,
      quietHoursEnd: qEnd,
      timezone: form.timezone,
      steps: steps.map((s) => ({
        templateId: s.templateId,
        delayMinutes: Number(s.delayMinutes),
        ...(s.subjectOverride.trim() ? { subjectOverride: s.subjectOverride.trim() } : {}),
      })),
    });
  }

  return (
    <Dialog open={open} onOpenChange={(v) => (!createMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>New follow-up sequence</DialogTitle>
          <DialogDescription>
            Follow-ups send a series of templated emails after the first message, waiting a set delay before each step. Sequences start as drafts and only process enrollments once activated.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4" noValidate>
          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Sequence name" htmlFor="fu-name" required error={errors.name}>
              <Input id="fu-name" value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="Post-demo follow-up" maxLength={120} invalid={Boolean(errors.name)} autoFocus />
            </Field>
            <Field label="Send from" htmlFor="fu-account" description="Used for all steps in this sequence.">
              <Select id="fu-account" value={form.accountId} onChange={(e) => set('accountId', e.target.value)}>
                <option value="">Choose an account…</option>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>)}
              </Select>
            </Field>
            <Field label="Description" htmlFor="fu-desc" className="sm:col-span-2" hint="Optional">
              <Input id="fu-desc" value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="When should this sequence be used?" maxLength={400} />
            </Field>
          </div>

          <div className="grid gap-3 rounded-xl border border-border bg-muted/25 p-3.5 sm:grid-cols-2">
            <label className="flex cursor-pointer items-start gap-2.5">
              <Switch checked={form.stopOnReply} onCheckedChange={(v) => set('stopOnReply', v)} aria-label="Stop on reply" />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-medium text-foreground"><MailOpen className="h-3.5 w-3.5" /> Stop on reply</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">End the sequence automatically when the contact replies.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-2.5">
              <Switch checked={form.draftFirst} onCheckedChange={(v) => set('draftFirst', v)} aria-label="Draft first" />
              <span>
                <span className="flex items-center gap-1.5 text-sm font-medium text-foreground"><ShieldCheck className="h-3.5 w-3.5" /> Review each follow-up first</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">Every step is saved as a draft and waits for your approval before sending.</span>
              </span>
            </label>
          </div>

          {/* Steps */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium text-foreground">Steps <span className="text-destructive">*</span> <span className="font-normal text-muted-foreground">({steps.length}/{MAX_STEPS})</span></p>
              <Button type="button" variant="outline" size="sm" onClick={() => setSteps((prev) => [...prev, newStep(prev.length)])} disabled={steps.length >= MAX_STEPS}>
                <Plus className="h-3.5 w-3.5" /> Add step
              </Button>
            </div>
            {errors.steps && <p className="text-xs font-medium text-destructive" role="alert">{errors.steps}</p>}
            <ol className="space-y-2.5">
              {steps.map((s, index) => (
                <li key={s.key} className="rounded-xl border border-border bg-card p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-2 text-xs font-semibold text-foreground">
                      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{index + 1}</span>
                      Step {index + 1}
                      <span className="inline-flex items-center gap-1 font-normal text-muted-foreground"><Hourglass className="h-3 w-3" /> {index === 0 ? 'First touch' : `after ${formatDelay(s.delayMinutes)}`}</span>
                    </span>
                    <div className="flex items-center gap-0.5">
                      <IconButton label={`Move step ${index + 1} up`} size="icon-sm" onClick={() => moveStep(index, -1)} disabled={index === 0}>
                        <GripVertical className="h-3.5 w-3.5 rotate-90" />
                      </IconButton>
                      <IconButton label={`Remove step ${index + 1}`} size="icon-sm" className="hover:text-destructive" onClick={() => setSteps((prev) => prev.filter((x) => x.key !== s.key))} disabled={steps.length === 1}>
                        <X className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  </div>
                  <div className="mt-2.5 grid gap-2.5 sm:grid-cols-[1fr_160px]">
                    <div>
                      <label htmlFor={`fu-step-template-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Template</label>
                      <Select id={`fu-step-template-${s.key}`} value={s.templateId} onChange={(e) => updateStep(s.key, { templateId: e.target.value })} className="h-9 text-xs">
                        <option value="">Choose a template…</option>
                        {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
                      </Select>
                    </div>
                    <div>
                      <label htmlFor={`fu-step-delay-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Delay (minutes)</label>
                      <Input id={`fu-step-delay-${s.key}`} type="number" min={0} max={525600} value={s.delayMinutes} onChange={(e) => updateStep(s.key, { delayMinutes: e.target.value })} className="h-9 text-xs" disabled={index === 0} />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor={`fu-step-subject-${s.key}`} className="mb-1 block text-[11px] font-medium text-muted-foreground">Subject override (optional)</label>
                      <Input id={`fu-step-subject-${s.key}`} value={s.subjectOverride} onChange={(e) => updateStep(s.key, { subjectOverride: e.target.value })} placeholder="Leave empty to use the template subject" className="h-9 text-xs" maxLength={300} />
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            <p className="text-[11px] leading-relaxed text-muted-foreground">Delays count from the previous step (or enrollment for the first step). Use 1440 for 1 day, 4320 for 3 days, 10080 for 1 week.</p>
          </div>

          {/* Quiet hours */}
          <div className="rounded-xl border border-border bg-muted/25 p-3.5">
            <label className="flex cursor-pointer items-center gap-2.5">
              <Switch checked={form.quietEnabled} onCheckedChange={(v) => set('quietEnabled', v)} aria-label="Enable quiet hours" />
              <span className="flex items-center gap-1.5 text-sm font-medium text-foreground"><Moon className="h-3.5 w-3.5" /> Quiet hours</span>
            </label>
            {form.quietEnabled && (
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <Field label="Do not send between" htmlFor="fu-quiet-start">
                  <Input id="fu-quiet-start" type="time" value={form.quietStart} onChange={(e) => set('quietStart', e.target.value)} />
                </Field>
                <Field label="And" htmlFor="fu-quiet-end">
                  <Input id="fu-quiet-end" type="time" value={form.quietEnd} onChange={(e) => set('quietEnd', e.target.value)} />
                </Field>
                <Field label="Timezone" htmlFor="fu-timezone">
                  <Select id="fu-timezone" value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
                    {[...new Set([form.timezone, ...COMMON_TIMEZONES])].map((tz) => <option key={tz} value={tz}>{tz}</option>)}
                  </Select>
                </Field>
              </div>
            )}
            {errors.quiet && <p className="mt-2 text-xs font-medium text-destructive" role="alert">{errors.quiet}</p>}
            <p className="mt-2 text-[11px] leading-relaxed text-muted-foreground">Steps that would land inside quiet hours are deferred to the first allowed time in the sequence timezone.</p>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={createMutation.isPending}>Cancel</Button>
            <Button type="submit" loading={createMutation.isPending}>Create sequence</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function FollowupsPage() {
  usePageTitle('Follow-ups');
  const queryClient = useQueryClient();
  const [formOpen, setFormOpen] = useState(false);
  const [busyId, setBusyId] = useState(null);
  const [deleting, setDeleting] = useState(null);

  const sequencesQuery = useQuery({
    queryKey: ['followups', 'sequences'],
    queryFn: async () => (await followupsApi.sequences()).data.sequences || [],
  });
  const templatesQuery = useQuery({
    queryKey: ['templates', 'followup-picker'],
    queryFn: async () => (await templatesApi.list({})).data.templates || [],
    enabled: formOpen,
  });
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    enabled: formOpen,
  });

  const sequences = sequencesQuery.data || [];
  const templates = templatesQuery.data || [];
  const accounts = (accountsQuery.data || []).filter((a) => a.status === 'connected');

  function invalidate() {
    queryClient.invalidateQueries({ queryKey: ['followups'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
  }

  const statusMutation = useMutation({
    mutationFn: ({ id, action }) => (action === 'activate' ? followupsApi.activateSequence(id) : followupsApi.pauseSequence(id)),
    onSuccess: (_res, vars) => {
      toast.success(vars.action === 'activate' ? 'Sequence activated' : 'Sequence paused');
      setBusyId(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not change the sequence status.'));
      setBusyId(null);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id) => followupsApi.deleteSequence(id),
    onSuccess: () => {
      toast.success('Sequence deleted');
      setDeleting(null);
      invalidate();
    },
    onError: (err) => {
      toast.error(getErrorMessage(err, 'Could not delete the sequence.'));
      setDeleting(null);
    },
  });

  return (
    <div>
      <PageHeader
        title="Follow-ups"
        description="Multi-step follow-up sequences that run on a schedule with stop-on-reply, quiet hours and optional review-before-send. Every step uses a template and respects consent and suppression."
        icon={Repeat}
        actions={
          <>
            <IconButton label="Refresh sequences" size="icon-sm" variant="outline" onClick={() => sequencesQuery.refetch()} className="h-8 w-8">
              <RefreshCw className={cn('h-4 w-4', sequencesQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button size="sm" onClick={() => setFormOpen(true)}>
              <Plus className="h-4 w-4" /> New sequence
            </Button>
          </>
        }
      />

      {sequencesQuery.isLoading ? (
        <div className="space-y-4">
          {[0, 1, 2].map((i) => (
            <div key={i} className="card-surface space-y-3 p-5">
              <Skeleton className="h-6 w-56" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ))}
        </div>
      ) : sequencesQuery.isError ? (
        <ErrorState title="Could not load follow-up sequences" error={sequencesQuery.error} onRetry={() => sequencesQuery.refetch()} />
      ) : sequences.length === 0 ? (
        <div className="card-surface">
          <EmptyState
            icon={Repeat}
            title="No follow-up sequences yet"
            description="Create a sequence of 2–5 templated follow-ups with delays. Enroll contacts manually or from the contacts page, and keep review-before-send on until you trust the cadence."
            action={<Button size="sm" onClick={() => setFormOpen(true)}><Plus className="h-4 w-4" /> Create your first sequence</Button>}
          />
        </div>
      ) : (
        <div className="space-y-4">
          {sequences.map((seq) => {
            const counts = seq.enrollmentCounts || {};
            const totalEnrollments = seq.enrollmentCount ?? 0;
            const pendingApproval = counts.awaiting_approval || 0;
            return (
              <article key={seq.id} className="card-surface p-5 transition hover:border-primary/25">
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link to={`/followups/${seq.id}`} className="font-display text-lg font-bold tracking-tight text-foreground hover:text-primary">
                        {seq.name}
                      </Link>
                      <StatusBadge status={seq.status} />
                      {seq.draftFirst && <Badge variant="info"><ShieldCheck className="h-3 w-3" /> Review before send</Badge>}
                      {seq.stopOnReply && <Badge variant="muted"><BellOff className="h-3 w-3" /> Stops on reply</Badge>}
                      {pendingApproval > 0 && <Badge variant="warning" dot>{pendingApproval} awaiting approval</Badge>}
                    </div>
                    {seq.description && <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">{seq.description}</p>}
                    <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                      <span className="inline-flex items-center gap-1"><Users className="h-3 w-3" /> {formatNumber(totalEnrollments)} enrollment{totalEnrollments === 1 ? '' : 's'}</span>
                      <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {seq.account?.email || 'No sender account'}{seq.account?.isDemo ? ' (demo)' : ''}</span>
                      <span className="inline-flex items-center gap-1"><Moon className="h-3 w-3" /> {seq.quietHoursStart !== null && seq.quietHoursStart !== undefined && seq.quietHoursEnd !== null && seq.quietHoursEnd !== undefined ? `Quiet ${minutesToTimeInput(seq.quietHoursStart)}–${minutesToTimeInput(seq.quietHoursEnd)} · ${timezoneLabel(seq.timezone)}` : 'No quiet hours'}</span>
                    </div>

                    {/* Step timeline */}
                    <ol className="mt-4 flex flex-wrap items-stretch gap-2">
                      {(seq.steps || []).map((step, i) => (
                        <li key={step.id || i} className="flex min-w-[170px] max-w-[230px] flex-1 items-start gap-2 rounded-xl border border-border bg-muted/25 px-3 py-2">
                          <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">{step.stepOrder || i + 1}</span>
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold text-foreground">{step.template?.name || 'Template'}</p>
                            <p className="mt-0.5 text-[10px] text-muted-foreground">
                              {(step.stepOrder || i + 1) === 1 ? 'First touch' : `Wait ${formatDelay(step.delayMinutes)}`}
                              {step.subjectOverride ? ' · custom subject' : ''}
                            </p>
                          </div>
                        </li>
                      ))}
                    </ol>
                  </div>

                  <div className="flex shrink-0 flex-col items-stretch gap-2 lg:w-56">
                    <div className="grid grid-cols-2 gap-2 text-center">
                      {[
                        { label: 'Active', value: counts.active || 0, tone: 'text-emerald-600 dark:text-emerald-400' },
                        { label: 'Awaiting', value: pendingApproval, tone: pendingApproval ? 'text-amber-600 dark:text-amber-400' : 'text-foreground' },
                        { label: 'Completed', value: counts.completed || 0, tone: 'text-foreground' },
                        { label: 'Stopped', value: (counts.stopped || 0) + (counts.cancelled || 0), tone: 'text-muted-foreground' },
                      ].map((s) => (
                        <div key={s.label} className="rounded-lg border border-border bg-background/60 px-2 py-1.5">
                          <p className={cn('font-display text-base font-bold leading-none', s.tone)}>{formatNumber(s.value)}</p>
                          <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">{s.label}</p>
                        </div>
                      ))}
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button asChild size="sm" variant="outline" className="flex-1">
                        <Link to={`/followups/${seq.id}`}>
                          Open <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </Button>
                      {seq.status === 'active' ? (
                        <Button size="sm" variant="outline" onClick={() => { setBusyId(seq.id); statusMutation.mutate({ id: seq.id, action: 'pause' }); }} loading={busyId === seq.id && statusMutation.isPending}>
                          <Pause className="h-3.5 w-3.5" /> Pause
                        </Button>
                      ) : (
                        <Button size="sm" onClick={() => { setBusyId(seq.id); statusMutation.mutate({ id: seq.id, action: 'activate' }); }} loading={busyId === seq.id && statusMutation.isPending}>
                          <Play className="h-3.5 w-3.5" /> Activate
                        </Button>
                      )}
                      <IconButton label={`Delete ${seq.name}`} size="icon-sm" variant="outline" className="hover:border-destructive/40 hover:text-destructive" onClick={() => setDeleting(seq)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </IconButton>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="mt-5 grid gap-3 sm:grid-cols-3">
        {[
          { icon: ShieldCheck, title: 'Approval-first by default', text: 'With review-before-send on, each step becomes a draft in your mailbox and waits in Awaiting approval until you approve it.' },
          { icon: MailOpen, title: 'Replies stop the sequence', text: 'A reply from the contact is detected before each step. Sequences also stop when the contact unsubscribes, is suppressed or is archived.' },
          { icon: Moon, title: 'Quiet hours & timezones', text: 'Steps are scheduled in the sequence timezone and deferred out of quiet hours so follow-ups never land in the middle of the night.' },
        ].map((f) => (
          <div key={f.title} className="rounded-xl border border-border bg-card p-4">
            <f.icon className="h-4 w-4 text-primary" aria-hidden="true" />
            <p className="mt-2 text-sm font-semibold text-foreground">{f.title}</p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{f.text}</p>
          </div>
        ))}
      </div>

      <SequenceFormDialog open={formOpen} onOpenChange={setFormOpen} templates={templates} accounts={accounts} />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(v) => { if (!v) setDeleting(null); }}
        title={deleting ? `Delete “${deleting.name}”?` : 'Delete sequence?'}
        description={deleting ? `The sequence, its ${deleting.steps?.length || 0} step${(deleting.steps?.length || 0) === 1 ? '' : 's'} and ${deleting.enrollmentCount ?? 0} enrollment record${(deleting.enrollmentCount ?? 0) === 1 ? '' : 's'} will be permanently removed. Pause or cancel active enrollments first if they should not be forgotten.` : ''}
        confirmLabel="Delete sequence"
        destructive
        icon={Trash2}
        loading={deleteMutation.isPending}
        onConfirm={() => deleting && deleteMutation.mutate(deleting.id)}
      />
    </div>
  );
}
