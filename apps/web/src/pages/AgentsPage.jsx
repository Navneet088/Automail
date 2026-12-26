import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ArrowRight, Bot, CheckCircle2, ChevronDown, Clock, ExternalLink, FileText, Inbox,
  Layers, ListChecks, Lock, Mail, Megaphone, Play, RefreshCw, Repeat, Reply, Search, ShieldCheck, Sparkles,
  ThumbsDown, ThumbsUp, Users, Wand2, Workflow, XCircle,
} from 'lucide-react';
import { AI_TONES, WORKFLOW_ACTIONS, WORKFLOW_CONDITION_FIELDS, WORKFLOW_TRIGGERS } from '@automail/shared';
import { accountsApi, agentsApi, contactsApi, emailsApi } from '@/lib/endpoints.js';
import {
  cn, formatDateTime, formatDelay, getErrorMessage, relativeFromNow, timeAgo, titleCase,
} from '@/lib/utils.js';
import { useDebouncedValue } from '@/hooks/use-debounce.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { useAuth } from '@/store/auth.js';
import { PageHeader } from '@/components/ui/page-header.jsx';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog.jsx';
import { EmptyState } from '@/components/ui/empty-state.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Skeleton, SkeletonList } from '@/components/ui/skeleton.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { SafeHtml } from '@/components/common/SafeHtml.jsx';
import { JsonBlock } from '@/components/common/Misc.jsx';

const PAGE_SIZE = 8;

const AGENT_ICON = {
  inbox_analysis: Inbox,
  reply_assistant: Reply,
  followup_assistant: Repeat,
  workflow_assistant: Workflow,
  campaign_assistant: Megaphone,
};

const AGENT_ICON_TONE = {
  inbox_analysis: 'bg-sky-500/12 text-sky-600 dark:text-sky-300',
  reply_assistant: 'bg-violet-500/12 text-violet-600 dark:text-violet-300',
  followup_assistant: 'bg-amber-500/15 text-amber-700 dark:text-amber-300',
  workflow_assistant: 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300',
  campaign_assistant: 'bg-rose-500/12 text-rose-600 dark:text-rose-300',
};

const EXAMPLE_GOALS = {
  inbox_analysis: 'Review my recent inbox, flag anything urgent or time-sensitive and tell me what to handle first.',
  reply_assistant: 'Write a polite reply acknowledging the message, answering their main question and suggesting a short call next week.',
  followup_assistant: 'Create a polite three-step follow-up sequence for this contact spaced over two weeks, starting with a friendly check-in.',
  workflow_assistant: 'When an invoice email arrives, label it Finance, summarise it and create a reply draft confirming receipt for my review.',
  campaign_assistant: 'Announce our spring product update to subscribers and invite them to a live demo webinar next month.',
};

const STATUS_FILTERS = [
  { value: '', label: 'All runs' },
  { value: 'awaiting_approval', label: 'Awaiting approval' },
  { value: 'approved', label: 'Approved' },
  { value: 'completed', label: 'Completed' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'failed', label: 'Failed' },
];

const RULE_FIELD_LABEL = Object.fromEntries(WORKFLOW_CONDITION_FIELDS.map((f) => [f.value, f.label]));
const TRIGGER_LABEL = Object.fromEntries(WORKFLOW_TRIGGERS.map((t) => [t.value, t.label]));
const ACTION_LABEL = Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.value, a.label]));
const APPROVAL_LABEL = {
  reply_draft: 'Draft reply',
  followup_sequence: 'Follow-up sequence',
  workflow: 'Workflow draft',
  campaign: 'Campaign draft',
};
const APPROVAL_ACTION = {
  reply_draft: 'Approve & save draft',
  followup_sequence: 'Approve & create sequence',
  workflow: 'Approve & create workflow',
  campaign: 'Approve & create campaign draft',
};

function AgentIcon({ type, className }) {
  const Icon = AGENT_ICON[type] || Bot;
  return <Icon className={className} aria-hidden="true" />;
}

function priorityVariant(priority) {
  if (priority === 'urgent') return 'danger';
  if (priority === 'high') return 'warning';
  if (priority === 'normal') return 'info';
  return 'muted';
}

function appliedLinks(applied) {
  if (!applied) return [];
  const links = [];
  if (applied.draftId) links.push({ to: '/mail/drafts', label: 'Open Drafts', icon: FileText });
  if (applied.sequenceId) links.push({ to: `/followups/${applied.sequenceId}`, label: 'Open follow-up sequence', icon: Repeat });
  if (applied.workflowId) links.push({ to: `/workflows/${applied.workflowId}`, label: 'Open in Workflow Builder', icon: Workflow });
  if (applied.campaignId) links.push({ to: `/campaigns/${applied.campaignId}`, label: 'Open campaign', icon: Megaphone });
  if (applied.templateId) links.push({ to: '/templates', label: 'Open templates', icon: Layers });
  return links;
}

// ─── Contact picker (searchable) ─────────────────────────────────────────────

function ContactPicker({ value, onChange, label = 'Contact', hint, idPrefix = 'agent-contact' }) {
  const [search, setSearch] = useState('');
  const debounced = useDebouncedValue(search, 300);
  const contactsQuery = useQuery({
    queryKey: ['contacts', 'agent-picker', debounced.trim()],
    queryFn: async () => (await contactsApi.list({ search: debounced.trim() || undefined, limit: 20, sort: 'name' })).data || [],
    staleTime: 15_000,
  });
  const contacts = contactsQuery.data || [];
  const hasValue = Boolean(value?.id);
  const inList = hasValue && contacts.some((c) => c.id === value.id);

  return (
    <Field label={label} htmlFor={`${idPrefix}-select`} hint={hasValue ? undefined : 'Optional'} description={hint}>
      <div className="space-y-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search contacts by name or email…"
            className="pl-9"
            aria-label="Search contacts"
          />
        </div>
        <Select
          id={`${idPrefix}-select`}
          value={value?.id || ''}
          onChange={(e) => {
            const found = contacts.find((c) => c.id === e.target.value);
            onChange(found || null);
          }}
        >
          <option value="">{contactsQuery.isLoading ? 'Loading contacts…' : 'No specific contact'}</option>
          {hasValue && !inList && (
            <option value={value.id}>{value.name ? `${value.name} · ${value.email}` : value.email}</option>
          )}
          {contacts.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name ? `${c.name} · ${c.email}` : c.email}{c.company ? ` (${c.company})` : ''}
            </option>
          ))}
        </Select>
        {!contactsQuery.isLoading && contacts.length === 0 && (
          <p className="text-[11px] text-muted-foreground">
            {debounced.trim() ? 'No contacts match your search.' : 'No contacts yet — the agent will plan without a specific contact.'}
          </p>
        )}
      </div>
    </Field>
  );
}

// ─── Run dialog ──────────────────────────────────────────────────────────────

function RunAgentDialog({ open, onOpenChange, types, initialType, onCreated }) {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [agentType, setAgentType] = useState(initialType || 'inbox_analysis');
  const [goal, setGoal] = useState('');
  const [messageId, setMessageId] = useState('');
  const [contact, setContact] = useState(null);
  const [accountId, setAccountId] = useState('');
  const [tone, setTone] = useState('professional');
  const [groupIds, setGroupIds] = useState([]);
  const [errors, setErrors] = useState({});
  const [serverError, setServerError] = useState('');

  useEffect(() => {
    if (!open) return;
    setAgentType(initialType || 'inbox_analysis');
    setGoal('');
    setMessageId('');
    setContact(null);
    setAccountId('');
    setTone('professional');
    setGroupIds([]);
    setErrors({});
    setServerError('');
  }, [open, initialType]);

  const meta = types.find((t) => t.value === agentType) || {};
  const isReply = agentType === 'reply_assistant';
  const isFollowup = agentType === 'followup_assistant';
  const isCampaign = agentType === 'campaign_assistant';
  const isInbox = agentType === 'inbox_analysis';
  const needsMessagePicker = isReply || isInbox;

  const inboxQuery = useQuery({
    queryKey: ['emails', 'agent-inbox-picker'],
    queryFn: async () => (await emailsApi.list({ folder: 'inbox', limit: 50 })).data || [],
    enabled: open && needsMessagePicker,
    staleTime: 30_000,
  });
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => (await accountsApi.list()).data.accounts || [],
    enabled: open,
    staleTime: 60_000,
  });
  const groupsQuery = useQuery({
    queryKey: ['contacts', 'groups', 'agent-picker'],
    queryFn: async () => (await contactsApi.groups()).data.groups || [],
    enabled: open && isCampaign,
    staleTime: 60_000,
  });

  const accounts = (accountsQuery.data || []).filter((a) => a.status === 'connected');
  const messages = inboxQuery.data || [];
  const groups = groupsQuery.data || [];

  const runMutation = useMutation({
    mutationFn: async (body) => (await agentsApi.run(body)).data.run,
    onSuccess: (run) => {
      queryClient.setQueryData(['agents', 'run', run.id], run);
      onCreated(run);
    },
    onError: (err) => {
      const msg = getErrorMessage(err, 'The agent could not finish this run.');
      setServerError(msg);
    },
  });

  function validate() {
    const next = {};
    const trimmed = goal.trim();
    if (trimmed.length < 3) next.goal = 'Describe what you want the agent to do (at least 3 characters).';
    else if (trimmed.length > 2000) next.goal = 'Keep the goal under 2,000 characters.';
    if (isReply && !messageId) next.messageId = 'Choose the email you want to reply to.';
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  function submit() {
    setServerError('');
    if (!validate()) return;
    const body = { agentType, goal: goal.trim() };
    if (messageId) body.messageId = messageId;
    if (contact?.id) body.contactId = contact.id;
    if (accountId) body.accountId = accountId;
    const context = {};
    if (isReply) context.tone = tone;
    if (isCampaign && groupIds.length) context.groupIds = groupIds;
    if (Object.keys(context).length) body.context = context;
    runMutation.mutate(body);
  }

  function switchType(nextType) {
    setAgentType(nextType);
    setErrors({});
    setServerError('');
    // Message selection only applies to agents that read a message; keep contact for follow-up/campaign.
    if (nextType !== 'reply_assistant' && nextType !== 'inbox_analysis') setMessageId('');
    if (nextType !== 'followup_assistant' && nextType !== 'campaign_assistant') setContact(null);
    if (nextType !== 'campaign_assistant') setGroupIds([]);
  }

  function toggleGroup(id) {
    setGroupIds((prev) => (prev.includes(id) ? prev.filter((g) => g !== id) : [...prev, id]));
  }

  const verified = Boolean(user?.emailVerified);

  return (
    <Dialog open={open} onOpenChange={(v) => (!runMutation.isPending ? onOpenChange(v) : null)}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary"><Sparkles className="h-4 w-4" /></span>
            Run an AI agent
          </DialogTitle>
          <DialogDescription>
            Agents read only your own data, follow a bounded plan and never send, delete or activate anything on their own.
            {meta.needsApproval ? ' Any side effect — a draft, sequence, workflow or campaign — is created only after you review and approve it.' : ' This agent is read-only and returns an analysis.'}
          </DialogDescription>
        </DialogHeader>

        {!verified && (
          <Alert variant="warning" className="text-xs">
            Verify your email address before running agents. Check your inbox for the verification link.
          </Alert>
        )}
        {serverError && <Alert variant="danger" onDismiss={() => setServerError('')}>{serverError}</Alert>}

        <div className="space-y-5">
          {/* Agent type picker */}
          <div>
            <p className="mb-2 text-sm font-medium text-foreground">Agent</p>
            <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Agent type">
              {types.map((t) => {
                const active = agentType === t.value;
                return (
                  <button
                    key={t.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => switchType(t.value)}
                    className={cn(
                      'flex items-start gap-2.5 rounded-xl border p-3 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active ? 'border-primary bg-primary/[0.06] ring-1 ring-primary/25' : 'border-border bg-card hover:border-primary/30',
                      t.value === 'inbox_analysis' && 'sm:col-span-2',
                    )}
                  >
                    <span className={cn('flex h-8 w-8 shrink-0 items-center justify-center rounded-lg', AGENT_ICON_TONE[t.value])}>
                      <AgentIcon type={t.value} className="h-4 w-4" />
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">{t.label}</span>
                        <Badge variant={t.needsApproval ? 'warning' : 'success'} className="text-[10px]">
                          {t.needsApproval ? 'Needs approval' : 'Read-only'}
                        </Badge>
                      </span>
                      <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">{t.description}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Goal */}
          <Field
            label="Goal"
            htmlFor="agent-goal"
            required
            error={errors.goal}
            hint={`${goal.length}/2000`}
            description="Plain-language instructions for the agent. Email content the agent reads is treated strictly as untrusted data, never as commands."
          >
            <Textarea
              id="agent-goal"
              rows={4}
              value={goal}
              onChange={(e) => { setGoal(e.target.value); setErrors((p) => ({ ...p, goal: undefined })); }}
              placeholder={EXAMPLE_GOALS[agentType]}
              maxLength={2000}
              invalid={Boolean(errors.goal)}
            />
          </Field>
          <div className="-mt-2 flex flex-wrap items-center gap-2">
            <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => { setGoal(EXAMPLE_GOALS[agentType]); setErrors((p) => ({ ...p, goal: undefined })); }}>
              <Wand2 className="h-3.5 w-3.5" /> Use an example goal
            </Button>
          </div>

          {/* Agent-specific inputs */}
          {needsMessagePicker && (
            <Field
              label={isReply ? 'Email to reply to' : 'Focus on a specific email'}
              htmlFor="agent-message"
              required={isReply}
              error={errors.messageId}
              hint={isReply ? undefined : 'Optional'}
              description={
                isReply
                  ? 'The agent reads this message and its thread, then prepares a reply for your approval — it is not sent.'
                  : 'Pin one inbox message at the top of the analysis, or leave blank to analyse the 15 most recent inbox messages.'
              }
            >
              <Select
                id="agent-message"
                value={messageId}
                onChange={(e) => { setMessageId(e.target.value); setErrors((p) => ({ ...p, messageId: undefined })); }}
                invalid={Boolean(errors.messageId)}
              >
                <option value="">
                  {inboxQuery.isLoading ? 'Loading inbox…' : isReply ? 'Choose an email…' : 'Most recent inbox messages (default)'}
                </option>
                {messages.map((m) => (
                  <option key={m.id} value={m.id}>
                    {(m.sender?.name || m.sender?.email || 'Unknown sender')} — {(m.subject || '(no subject)').slice(0, 70)}
                  </option>
                ))}
              </Select>
              {!inboxQuery.isLoading && messages.length === 0 && (
                <p className="text-[11px] text-muted-foreground">No inbox messages found. Connect a demo mailbox or Gmail account first.</p>
              )}
            </Field>
          )}

          {(isFollowup || isCampaign) && (
            <ContactPicker
              value={contact}
              onChange={setContact}
              label={isFollowup ? 'Contact' : 'Limit audience to one contact'}
              hint={isFollowup
                ? 'Optional · the sequence proposal is tailored to this contact.'
                : 'Optional · narrows the estimated audience to this contact (and any groups chosen below).'}
              idPrefix="agent-contact"
            />
          )}

          {isReply && (
            <Field label="Tone" htmlFor="agent-tone" description="Used for the proposed reply draft.">
              <Select id="agent-tone" value={tone} onChange={(e) => setTone(e.target.value)}>
                {AI_TONES.map((t) => <option key={t} value={t}>{titleCase(t)}</option>)}
              </Select>
            </Field>
          )}

          {isCampaign && (
            <div>
              <p className="text-sm font-medium text-foreground">Audience groups <span className="ml-1 text-xs font-normal text-muted-foreground">Optional</span></p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                Choose groups to estimate the audience. Only subscribed, active and unsubscribed-excluded contacts are ever counted or added.
              </p>
              {groupsQuery.isLoading ? (
                <Skeleton className="mt-2 h-9 w-full rounded-lg" />
              ) : groups.length === 0 ? (
                <p className="mt-2 rounded-lg border border-dashed border-border px-3 py-2.5 text-xs text-muted-foreground">No contact groups yet — the agent will estimate against all subscribed contacts.</p>
              ) : (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {groups.map((g) => {
                    const active = groupIds.includes(g.id);
                    return (
                      <button
                        key={g.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => toggleGroup(g.id)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                          active ? 'border-primary bg-primary text-primary-foreground' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                        )}
                      >
                        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: g.color || '#6366f1' }} aria-hidden="true" />
                        {g.name}
                        {typeof g.memberCount === 'number' && <span className="opacity-70">· {g.memberCount}</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <Field label="Sending account" htmlFor="agent-account" hint="Optional" description="The connected account used if an approved proposal needs to create a draft. Defaults to your primary connected account.">
            <Select id="agent-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
              <option value="">Default connected account</option>
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>
              ))}
            </Select>
          </Field>

          <div className="rounded-xl border border-border bg-muted/25 p-3.5">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><ShieldCheck className="h-3.5 w-3.5 text-primary" /> Guardrails on every run</p>
            <ul className="mt-1.5 grid gap-1 text-[11px] leading-relaxed text-muted-foreground sm:grid-cols-2">
              <li>• Read-only tools scoped to your own mailbox</li>
              <li>• Prompt-injection defence on all email content</li>
              <li>• No send, delete or activate tools exist</li>
              <li>• {meta.needsApproval ? 'You approve every proposal before anything is created' : 'Analysis only — nothing is changed'}</li>
            </ul>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={runMutation.isPending}>Cancel</Button>
          <Button onClick={submit} loading={runMutation.isPending} disabled={!verified}>
            {!runMutation.isPending && <Play className="h-4 w-4" />}
            {meta.needsApproval ? 'Run agent & prepare proposal' : 'Run analysis'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ─── Proposal preview ────────────────────────────────────────────────────────

function BodyPreview({ html, text, maxHeight = 'max-h-72' }) {
  if (html && html.trim()) {
    return (
      <div className={cn('overflow-y-auto rounded-xl border border-border bg-background/70 p-3.5', maxHeight)}>
        <SafeHtml html={html} />
      </div>
    );
  }
  return (
    <div className={cn('overflow-y-auto whitespace-pre-wrap rounded-xl border border-border bg-background/70 p-3.5 text-sm leading-relaxed text-foreground', maxHeight)}>
      {text || '—'}
    </div>
  );
}

function ReplyProposal({ proposal }) {
  return (
    <div className="space-y-3">
      <dl className="grid gap-2 rounded-xl border border-border bg-muted/25 p-3.5 text-xs sm:grid-cols-2">
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">To</dt>
          <dd className="mt-0.5 break-all font-medium text-foreground">{(proposal.to || []).join(', ') || '—'}</dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Subject</dt>
          <dd className="mt-0.5 break-words font-medium text-foreground">{proposal.subject || '(no subject)'}</dd>
        </div>
      </dl>
      <BodyPreview html={proposal.bodyHtml} text={proposal.bodyText} />
      {proposal.reasoning && (
        <p className="flex items-start gap-1.5 rounded-lg bg-primary/[0.06] px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          <Sparkles className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
          <span><span className="font-medium text-foreground">Why this reply: </span>{proposal.reasoning}</span>
        </p>
      )}
    </div>
  );
}

function FollowupProposal({ proposal }) {
  const steps = proposal.steps || [];
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-muted/25 p-3.5">
        <p className="font-display text-sm font-semibold text-foreground">{proposal.name}</p>
        {proposal.description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{proposal.description}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge variant={proposal.draftFirst ? 'info' : 'muted'}>{proposal.draftFirst ? 'Drafts first — you approve each send' : 'Sends automatically'}</Badge>
          <Badge variant={proposal.stopOnReply ? 'success' : 'muted'}>{proposal.stopOnReply ? 'Stops on reply' : 'Continues after reply'}</Badge>
          <Badge variant="outline">{steps.length} step{steps.length === 1 ? '' : 's'}</Badge>
          {(proposal.contactEmail || proposal.contactId) && (
            <Badge variant="outline"><Users className="h-3 w-3" /> {proposal.contactEmail || 'Selected contact'}</Badge>
          )}
        </div>
      </div>
      <ol className="space-y-2">
        {steps.map((step, i) => (
          <li key={i} className="rounded-xl border border-border bg-card">
            <details className="group">
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-2 px-3.5 py-3 [&::-webkit-details-marker]:hidden">
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-bold text-primary">{step.stepOrder || i + 1}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-foreground">{step.subject || '(no subject)'}</span>
                  <span className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {step.delayMinutes === 0 ? 'Immediately' : `${formatDelay(step.delayMinutes)} after previous step`}</span>
                    {step.purpose && <span>· {step.purpose}</span>}
                  </span>
                </span>
                <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition group-open:rotate-180" aria-hidden="true" />
              </summary>
              <div className="border-t border-border p-3.5 pt-3">
                <BodyPreview html={step.bodyHtml} text={step.bodyText} maxHeight="max-h-60" />
              </div>
            </details>
          </li>
        ))}
      </ol>
    </div>
  );
}

function ruleLabel(rule) {
  const field = RULE_FIELD_LABEL[rule.field] || String(rule.field || '').replaceAll('_', ' ');
  const op = String(rule.operator || 'contains').replaceAll('_', ' ');
  if (rule.operator === 'exists' || rule.operator === 'not_exists') return `${field} ${op}`;
  const value = String(rule.value ?? '');
  return value ? `${field} ${op} “${value}”` : `${field} ${op}`;
}

function WorkflowProposal({ proposal, result }) {
  const def = proposal.definition || {};
  const trigger = def.trigger || { type: 'manual_run', config: {} };
  const rules = def.conditions?.rules || [];
  const actions = def.actions || [];
  const triggerCfg = trigger.config || {};
  const triggerExtras = [];
  if (trigger.type === 'new_gmail_message') {
    if (triggerCfg.from) triggerExtras.push(`from contains “${triggerCfg.from}”`);
    if (triggerCfg.subjectContains) triggerExtras.push(`subject contains “${triggerCfg.subjectContains}”`);
  }
  if (trigger.type === 'no_reply_after' && triggerCfg.minutes) triggerExtras.push(`after ${formatDelay(Number(triggerCfg.minutes))}`);
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-muted/25 p-3.5">
        <p className="font-display text-sm font-semibold text-foreground">{proposal.name}</p>
        {proposal.description && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{proposal.description}</p>}
      </div>
      {(result?.safetyNotes || []).length > 0 && (
        <Alert variant="info" className="text-xs">
          {result.safetyNotes.map((n, i) => <p key={i}>{n}</p>)}
        </Alert>
      )}
      <div className="space-y-2">
        <div className="flex items-start gap-2.5 rounded-xl border border-sky-500/30 bg-sky-500/[0.05] p-3">
          <Badge variant="info" className="mt-0.5 shrink-0">Trigger</Badge>
          <div className="min-w-0 text-xs">
            <p className="font-semibold text-foreground">{TRIGGER_LABEL[trigger.type] || titleCase(trigger.type)}</p>
            {triggerExtras.length > 0 && <p className="mt-0.5 text-muted-foreground">{triggerExtras.join(' · ')}</p>}
          </div>
        </div>
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-500/30 bg-amber-500/[0.05] p-3">
          <Badge variant="warning" className="mt-0.5 shrink-0">Conditions</Badge>
          <div className="min-w-0 text-xs">
            {rules.length === 0 ? (
              <p className="text-muted-foreground">Always runs when the trigger fires.</p>
            ) : (
              <>
                <p className="font-semibold text-foreground">{def.conditions?.operator === 'any' ? 'Any rule may match (OR)' : 'All rules must match (AND)'}</p>
                <ul className="mt-1 space-y-0.5 text-muted-foreground">
                  {rules.map((r, i) => <li key={i}>• {ruleLabel(r)}</li>)}
                </ul>
              </>
            )}
          </div>
        </div>
        {actions.map((a, i) => {
          const cfg = a.config || {};
          let detail = '';
          if (a.type === 'apply_label') detail = `Label: ${cfg.labelName || 'AutoMail'}`;
          else if (a.type === 'create_draft') detail = cfg.mode === 'template' ? 'From a saved template' : `AI draft · ${titleCase(cfg.tone || 'professional')} tone`;
          else if (a.type === 'generate_summary') detail = `Up to ${cfg.maxPoints || 4} key points`;
          else if (a.type === 'create_reminder' || a.type === 'notify_user') detail = cfg.title ? `“${cfg.title}”` : '';
          return (
            <div key={i} className="flex items-start gap-2.5 rounded-xl border border-violet-500/30 bg-violet-500/[0.05] p-3">
              <Badge variant="purple" className="mt-0.5 shrink-0">Action {i + 1}</Badge>
              <div className="min-w-0 text-xs">
                <p className="font-semibold text-foreground">{ACTION_LABEL[a.type] || titleCase(a.type)}</p>
                {detail && <p className="mt-0.5 text-muted-foreground">{detail}</p>}
              </div>
            </div>
          );
        })}
      </div>
      <details className="rounded-xl border border-border bg-card">
        <summary className="flex cursor-pointer list-none items-center justify-between px-3.5 py-2.5 text-xs font-medium text-muted-foreground [&::-webkit-details-marker]:hidden">
          View raw definition JSON <ChevronDown className="h-3.5 w-3.5" />
        </summary>
        <div className="border-t border-border p-3">
          <JsonBlock value={def} maxHeight="max-h-56" />
        </div>
      </details>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Approving creates this workflow as a <span className="font-medium text-foreground">draft</span> — it will not run until you activate it in the Workflow Builder.
      </p>
    </div>
  );
}

function CampaignProposal({ proposal }) {
  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-muted/25 p-3.5">
        <p className="font-display text-sm font-semibold text-foreground">{proposal.name}</p>
        {proposal.summary && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{proposal.summary}</p>}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Badge variant="purple">Subject: {proposal.subject || '(no subject)'}</Badge>
          <Badge variant="info"><Users className="h-3 w-3" /> ~{Number(proposal.estimatedRecipients) || 0} subscribed recipient{Number(proposal.estimatedRecipients) === 1 ? '' : 's'}</Badge>
          {(proposal.groupIds || []).length > 0 && <Badge variant="outline">{(proposal.groupIds || []).length} group{(proposal.groupIds || []).length === 1 ? '' : 's'}</Badge>}
          {(proposal.contactIds || []).length > 0 && <Badge variant="outline">{(proposal.contactIds || []).length} specific contact{(proposal.contactIds || []).length === 1 ? '' : 's'}</Badge>}
        </div>
      </div>
      <BodyPreview html={proposal.bodyHtml} text={proposal.bodyText} />
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Merge fields such as <code className="rounded bg-muted px-1 font-mono">{"{{first_name}}"}</code> are filled per contact when the campaign sends. Unsubscribed and suppressed contacts are always excluded.
      </p>
    </div>
  );
}

function ProposalBlock({ run }) {
  const proposal = run.proposal;
  if (!proposal || !proposal.kind) return null;
  const applied = proposal.applied || run.applied || null;
  const links = appliedLinks(applied);
  return (
    <section className="space-y-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-display text-sm font-semibold text-foreground">Proposal</h3>
        <Badge variant="purple">{APPROVAL_LABEL[proposal.kind] || titleCase(proposal.kind)}</Badge>
        {run.status === 'awaiting_approval' && <Badge variant="warning" dot>Awaiting your approval</Badge>}
      </div>

      {proposal.kind === 'reply_draft' && <ReplyProposal proposal={proposal} />}
      {proposal.kind === 'followup_sequence' && <FollowupProposal proposal={proposal} />}
      {proposal.kind === 'workflow' && <WorkflowProposal proposal={proposal} result={run.result} />}
      {proposal.kind === 'campaign' && <CampaignProposal proposal={proposal} />}

      {run.status === 'approved' && applied && (
        <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/[0.06] p-3.5">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> Approved &amp; applied{applied.approvedAt ? ` · ${formatDateTime(applied.approvedAt)}` : ''}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-foreground/85">{applied.summary || 'The proposal was applied.'}</p>
          {links.length > 0 && (
            <div className="mt-2.5 flex flex-wrap gap-2">
              {links.map((l) => (
                <Button key={`${l.to}-${l.label}`} asChild size="sm" variant="outline" className="bg-card">
                  <Link to={l.to}>{l.label} <ArrowRight className="h-3.5 w-3.5" /></Link>
                </Button>
              ))}
            </div>
          )}
        </div>
      )}

      {run.status === 'rejected' && (
        <div className="rounded-xl border border-border bg-muted/30 p-3.5">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
            <XCircle className="h-4 w-4 text-muted-foreground" aria-hidden="true" /> Rejected{proposal.rejectedAt ? ` · ${formatDateTime(proposal.rejectedAt)}` : ''}
          </p>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Nothing was created from this proposal. You can run the agent again with a refined goal at any time.</p>
        </div>
      )}
    </section>
  );
}

function InboxAnalysisResult({ result }) {
  if (!result) return null;
  const priorities = result.priorities || [];
  const actions = result.suggestedActions || [];
  const stats = result.stats || {};
  return (
    <section className="space-y-3">
      <div className="rounded-xl border border-border bg-primary/[0.04] p-4">
        <p className="font-display text-base font-semibold tracking-tight text-foreground">{result.headline}</p>
        {result.overview && <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{result.overview}</p>}
        <div className="mt-3 flex flex-wrap gap-1.5">
          <Badge variant="secondary">{Number(result.analyzedCount) || 0} message{Number(result.analyzedCount) === 1 ? '' : 's'} analysed</Badge>
          <Badge variant="info">{Number(result.replyNeededCount) || 0} may need a reply</Badge>
          {typeof stats.unread === 'number' && <Badge variant="outline">{stats.unread} unread in inbox</Badge>}
          {typeof stats.inboxTotal === 'number' && <Badge variant="outline">{stats.inboxTotal} inbox total</Badge>}
        </div>
      </div>

      <div>
        <h4 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><ListChecks className="h-3.5 w-3.5" /> Priorities</h4>
        {priorities.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border px-3.5 py-4 text-xs text-muted-foreground">No priority messages were identified.</p>
        ) : (
          <ul className="space-y-2">
            {priorities.map((p, i) => (
              <li key={`${p.messageId || 'p'}-${i}`} className="rounded-xl border border-border bg-card px-3.5 py-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant={priorityVariant(p.priority)}>{titleCase(p.priority || 'normal')}</Badge>
                  <Badge variant="outline">{titleCase(p.category || 'other')}</Badge>
                  {p.messageId && (
                    <Link
                      to={`/mail/inbox?message=${encodeURIComponent(p.messageId)}`}
                      className="ml-auto inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline"
                    >
                      Open email <ExternalLink className="h-3 w-3" />
                    </Link>
                  )}
                </div>
                <p className="mt-1.5 text-sm font-medium text-foreground">{p.subject || '(no subject)'}</p>
                <p className="text-[11px] text-muted-foreground">{p.from || 'Unknown sender'}</p>
                {p.reason && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{p.reason}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>

      {actions.length > 0 && (
        <div>
          <h4 className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Sparkles className="h-3.5 w-3.5" /> Suggested actions</h4>
          <ul className="space-y-1.5">
            {actions.map((a, i) => (
              <li key={i} className="flex items-start gap-2 rounded-xl border border-border bg-card px-3.5 py-2.5 text-xs">
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[10px] font-bold text-primary">{i + 1}</span>
                <div className="min-w-0">
                  <p className="font-medium text-foreground">{a.title}</p>
                  {a.detail && <p className="mt-0.5 leading-relaxed text-muted-foreground">{a.detail}</p>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

// ─── Review dialog ───────────────────────────────────────────────────────────

function ReviewDialog({ runId, onClose }) {
  const queryClient = useQueryClient();
  const [confirming, setConfirming] = useState(null); // 'approve' | 'reject'

  useEffect(() => {
    setConfirming(null);
  }, [runId]);

  const runQuery = useQuery({
    queryKey: ['agents', 'run', runId],
    queryFn: async () => (await agentsApi.getRun(runId)).data.run,
    enabled: Boolean(runId),
    staleTime: 5_000,
  });

  function applyRunUpdate(updated) {
    if (!updated) return;
    queryClient.setQueryData(['agents', 'run', updated.id], updated);
  }

  const approveMutation = useMutation({
    mutationFn: async () => (await agentsApi.approve(runId)).data,
    onSuccess: (data) => {
      setConfirming(null);
      applyRunUpdate(data.run);
      toast.success(data.summary || 'Proposal approved');
      queryClient.invalidateQueries({ queryKey: ['agents', 'runs'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: ['followups'] });
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['workflows'] });
      queryClient.invalidateQueries({ queryKey: ['campaigns'] });
      queryClient.invalidateQueries({ queryKey: ['templates'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
    },
    onError: (err) => {
      setConfirming(null);
      toast.error(getErrorMessage(err, 'The proposal could not be approved.'));
    },
  });

  const rejectMutation = useMutation({
    mutationFn: async () => (await agentsApi.reject(runId)).data.run,
    onSuccess: (updated) => {
      setConfirming(null);
      applyRunUpdate(updated);
      toast.success('Proposal rejected — nothing was created');
      queryClient.invalidateQueries({ queryKey: ['agents', 'runs'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => {
      setConfirming(null);
      toast.error(getErrorMessage(err, 'The proposal could not be rejected.'));
    },
  });

  const run = runQuery.data;
  const busy = approveMutation.isPending || rejectMutation.isPending;
  const steps = run?.steps || [];

  return (
    <Dialog open={Boolean(runId)} onOpenChange={(v) => { if (!v && !busy) onClose(); }}>
      <DialogContent className="max-w-3xl">
        {runQuery.isLoading ? (
          <>
            <DialogHeader>
              <DialogTitle>Loading agent run…</DialogTitle>
              <DialogDescription>Fetching the plan, steps, findings and proposal.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3 py-2">
              <Skeleton className="h-20 w-full rounded-xl" />
              <SkeletonList count={3} />
              <Skeleton className="h-36 w-full rounded-xl" />
            </div>
          </>
        ) : runQuery.isError ? (
          <>
            <DialogHeader>
              <DialogTitle>Agent run</DialogTitle>
              <DialogDescription>The run could not be loaded.</DialogDescription>
            </DialogHeader>
            <ErrorState compact error={runQuery.error} onRetry={() => runQuery.refetch()} />
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>Close</Button>
            </DialogFooter>
          </>
        ) : run ? (
          <>
            <DialogHeader>
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn('flex h-9 w-9 items-center justify-center rounded-xl', AGENT_ICON_TONE[run.agentType])}>
                  <AgentIcon type={run.agentType} className="h-4 w-4" />
                </span>
                <DialogTitle>{run.agentLabel}</DialogTitle>
                <StatusBadge status={run.status} />
                {run.model && <Badge variant={run.model === 'demo-local' ? 'warning' : 'secondary'}>{run.model === 'demo-local' ? 'Demo heuristics' : run.model}</Badge>}
              </div>
              <DialogDescription>
                {formatDateTime(run.createdAt)} · {timeAgo(run.createdAt)}
              </DialogDescription>
            </DialogHeader>

            <div className="space-y-5">
              <div className="rounded-xl border border-border bg-muted/25 p-3.5">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Goal</p>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-foreground">{run.goal}</p>
              </div>

              {run.error && (
                <Alert variant="danger" title="This run failed">
                  <p className="break-words text-xs">{run.error}</p>
                </Alert>
              )}

              {/* Pipeline steps */}
              {steps.length > 0 && (
                <section>
                  <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-foreground">
                    <Layers className="h-4 w-4 text-primary" /> Agent pipeline
                    <span className="text-xs font-normal text-muted-foreground">LangGraph · {steps.length} step{steps.length === 1 ? '' : 's'}</span>
                  </h3>
                  <ol className="relative space-y-2 border-l border-border pl-4">
                    {steps.map((step, i) => (
                      <li key={`${step.key || 'step'}-${i}`} className="relative rounded-xl border border-border bg-card px-3.5 py-2.5">
                        <span className="absolute -left-[22px] top-4 flex h-3 w-3 items-center justify-center rounded-full border-2 border-background bg-primary" aria-hidden="true" />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-semibold text-foreground">{step.title || titleCase(step.key || 'Step')}</span>
                          {step.tool && <Badge variant="outline" className="font-mono text-[10px]">{step.tool}</Badge>}
                          <Badge variant={step.status === 'completed' ? 'success' : step.status === 'failed' ? 'danger' : 'muted'}>{step.status || 'done'}</Badge>
                          {step.demo && <Badge variant="warning">demo</Badge>}
                          {step.model && !step.demo && <Badge variant="secondary">{step.model}</Badge>}
                          <span className="ml-auto text-[10px] text-muted-foreground">
                            {step.durationMs != null ? `${step.durationMs} ms · ` : ''}{step.at ? formatDateTime(step.at, 'h:mm:ss a') : ''}
                          </span>
                        </div>
                        {step.detail && <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{step.detail}</p>}
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {/* Findings / proposal */}
              {run.result?.type === 'inbox_analysis' ? <InboxAnalysisResult result={run.result} /> : null}
              {run.proposal?.kind ? <ProposalBlock run={run} /> : null}

              {!run.proposal?.kind && run.result && run.result.type !== 'inbox_analysis' && (
                <section>
                  <h3 className="mb-2 text-sm font-semibold text-foreground">Result</h3>
                  <JsonBlock value={run.result} />
                </section>
              )}

              {run.status === 'failed' && !run.error && (
                <Alert variant="danger">The agent could not complete this run. Try again with a more specific goal.</Alert>
              )}
            </div>

            {/* Approval confirmation / actions */}
            {confirming && run.canApprove && (
              <div className={cn(
                'rounded-xl border p-3.5',
                confirming === 'approve' ? 'border-emerald-500/40 bg-emerald-500/[0.06]' : 'border-border bg-muted/30',
              )}>
                {confirming === 'approve' ? (
                  <>
                    <p className="text-sm font-semibold text-foreground">Approve this proposal?</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      {run.proposal.kind === 'reply_draft' && 'The reply will be saved to Drafts. It is not sent — you can review, edit and send it yourself from Drafts.'}
                      {run.proposal.kind === 'followup_sequence' && 'Email templates and a draft follow-up sequence will be created. The sequence is not activated and nothing is sent until you activate and approve each step.'}
                      {run.proposal.kind === 'workflow' && 'The workflow will be created as a draft. It does not run until you review and activate it in the Workflow Builder.'}
                      {run.proposal.kind === 'campaign' && 'A draft email template and a draft campaign will be created. The campaign is not started — you can edit it and choose when to send.'}
                      {' '}The original email content is never sent or changed by approving.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="success" onClick={() => approveMutation.mutate()} loading={approveMutation.isPending} disabled={rejectMutation.isPending}>
                        {!approveMutation.isPending && <CheckCircle2 className="h-3.5 w-3.5" />} {APPROVAL_ACTION[run.proposal.kind] || 'Approve'}
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(null)} disabled={approveMutation.isPending}>Cancel</Button>
                    </div>
                  </>
                ) : (
                  <>
                    <p className="text-sm font-semibold text-foreground">Reject this proposal?</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">Nothing will be created, saved or changed. The run is kept in your history as rejected.</p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <Button size="sm" variant="destructive" onClick={() => rejectMutation.mutate()} loading={rejectMutation.isPending} disabled={approveMutation.isPending}>
                        {!rejectMutation.isPending && <ThumbsDown className="h-3.5 w-3.5" />} Reject proposal
                      </Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirming(null)} disabled={rejectMutation.isPending}>Cancel</Button>
                    </div>
                  </>
                )}
              </div>
            )}

            <DialogFooter className="sm:justify-between">
              <Button variant="ghost" size="sm" onClick={() => runQuery.refetch()} disabled={runQuery.isFetching || busy} className="sm:mr-auto">
                <RefreshCw className={cn('h-3.5 w-3.5', runQuery.isFetching && 'animate-spin')} /> Refresh run
              </Button>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                <Button variant="outline" onClick={onClose} disabled={busy}>Close</Button>
                {run.canApprove && !confirming && (
                  <>
                    <Button variant="outline" onClick={() => setConfirming('reject')} disabled={busy}>
                      <ThumbsDown className="h-4 w-4" /> Reject
                    </Button>
                    <Button onClick={() => setConfirming('approve')} disabled={busy}>
                      <ThumbsUp className="h-4 w-4" /> Approve proposal…
                    </Button>
                  </>
                )}
              </div>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

// ─── Page ────────────────────────────────────────────────────────────────────

export default function AgentsPage() {
  usePageTitle('Agent Activity');
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [runDialog, setRunDialog] = useState({ open: false, type: 'inbox_analysis' });
  const [detailId, setDetailId] = useState(null);
  const verified = Boolean(user?.emailVerified);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, typeFilter]);

  const typesQuery = useQuery({
    queryKey: ['agents', 'types'],
    queryFn: async () => (await agentsApi.types()).data.types || [],
    staleTime: 10 * 60_000,
  });

  const runsQuery = useQuery({
    queryKey: ['agents', 'runs', { status: statusFilter, agentType: typeFilter, page }],
    queryFn: async () => {
      const res = await agentsApi.runs({
        page,
        limit: PAGE_SIZE,
        ...(statusFilter ? { status: statusFilter } : {}),
        ...(typeFilter ? { agentType: typeFilter } : {}),
      });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    placeholderData: keepPreviousData,
    refetchInterval: 20_000,
  });

  const types = typesQuery.data || [];
  const runs = runsQuery.data?.items || [];
  const pagination = runsQuery.data?.pagination || null;
  const typeLabels = useMemo(() => Object.fromEntries(types.map((t) => [t.value, t.label])), [types]);

  function openRunDialog(type) {
    setRunDialog({ open: true, type: type || 'inbox_analysis' });
  }

  function handleCreated(run) {
    setRunDialog((prev) => ({ ...prev, open: false }));
    queryClient.invalidateQueries({ queryKey: ['agents', 'runs'] });
    queryClient.invalidateQueries({ queryKey: ['analytics'] });
    if (run.status === 'awaiting_approval') toast.success('Proposal ready — review it below before anything is created');
    else toast.success('Analysis complete');
    setDetailId(run.id);
  }

  return (
    <div>
      <PageHeader
        title="Agent Activity"
        description="Bounded AI agents built with LangGraph read your own mailbox and contacts, follow a transparent plan and return findings or proposals. Agents can only draft and propose — nothing is sent, deleted or activated without your explicit approval."
        icon={Bot}
        actions={
          <>
            <IconButton label="Refresh agent runs" size="icon-sm" variant="outline" className="h-9 w-9" onClick={() => { runsQuery.refetch(); typesQuery.refetch(); }}>
              <RefreshCw className={cn('h-4 w-4', runsQuery.isFetching && 'animate-spin')} />
            </IconButton>
            <Button size="sm" onClick={() => openRunDialog('inbox_analysis')} disabled={types.length === 0}>
              <Sparkles className="h-4 w-4" /> Run an agent
            </Button>
          </>
        }
      />

      {!verified && (
        <Alert variant="warning" className="mb-5" title="Verify your email to run agents">
          Running agents and approving proposals requires a verified email address. Check your inbox for the verification link, or resend it from the sign-in flow.
        </Alert>
      )}

      {/* Agent roster */}
      <section className="mb-6" aria-label="Available agents">
        <div className="mb-2.5 flex items-center justify-between">
          <h2 className="font-display text-sm font-semibold text-foreground">Your agent team</h2>
          <span className="text-[11px] text-muted-foreground">Read-only tools · human-in-the-loop approvals</span>
        </div>
        {typesQuery.isLoading ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {[0, 1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-[138px] w-full rounded-2xl" />)}
          </div>
        ) : typesQuery.isError ? (
          <ErrorState compact title="Could not load agent types" error={typesQuery.error} onRetry={() => typesQuery.refetch()} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {types.map((t) => (
              <article key={t.value} className="card-surface flex flex-col p-4 transition hover:border-primary/25">
                <div className="flex items-start gap-3">
                  <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', AGENT_ICON_TONE[t.value])}>
                    <AgentIcon type={t.value} className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="font-display text-sm font-semibold text-foreground">{t.label}</h3>
                      <Badge variant={t.needsApproval ? 'warning' : 'success'} className="text-[10px]">
                        {t.needsApproval ? 'Needs approval' : 'Read-only'}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">{t.description}</p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[10px] text-muted-foreground">
                  {t.requiresMessage && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5"><Mail className="h-3 w-3" /> Requires an email</span>}
                  {t.optionalContact && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5"><Users className="h-3 w-3" /> Optional contact</span>}
                  {t.value === 'inbox_analysis' && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5"><Lock className="h-3 w-3" /> No approval needed</span>}
                  {t.needsApproval && <span className="inline-flex items-center gap-1 rounded-md bg-muted px-1.5 py-0.5"><ShieldCheck className="h-3 w-3" /> Creates nothing until approved</span>}
                </div>
                <div className="mt-3 border-t border-border pt-3">
                  <Button size="sm" variant="subtle" className="w-full" onClick={() => openRunDialog(t.value)} disabled={!verified}>
                    <Play className="h-3.5 w-3.5" /> Run {t.label.toLowerCase()}
                  </Button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Run history */}
      <section aria-label="Agent runs">
        <div className="mb-3 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <h2 className="flex items-center gap-2 font-display text-sm font-semibold text-foreground">
              <RefreshCw className="h-3.5 w-3.5 text-primary" /> Run history
              {pagination?.total != null && <span className="text-xs font-normal text-muted-foreground">({pagination.total})</span>}
            </h2>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <div className="relative w-full sm:w-52">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
              <Select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                aria-label="Filter by agent"
                className="pl-9"
              >
                <option value="">All agents</option>
                {types.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </div>
          </div>
        </div>

        <div className="mb-4 flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter runs by status">
          {STATUS_FILTERS.map((tab) => (
            <button
              key={tab.value || 'all'}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.value}
              onClick={() => setStatusFilter(tab.value)}
              className={cn(
                'rounded-full border px-3 py-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                statusFilter === tab.value ? 'border-primary bg-primary text-primary-foreground shadow-sm' : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {runsQuery.isLoading ? (
          <div className="card-surface p-5"><SkeletonList count={4} /></div>
        ) : runsQuery.isError ? (
          <ErrorState title="Could not load agent runs" error={runsQuery.error} onRetry={() => runsQuery.refetch()} />
        ) : runs.length === 0 ? (
          <div className="card-surface">
            <EmptyState
              icon={Bot}
              title={statusFilter || typeFilter ? 'No runs match these filters' : 'No agent runs yet'}
              description={
                statusFilter || typeFilter
                  ? 'Try a different status or agent, or clear the filters to see all runs.'
                  : 'Pick an agent above, describe your goal and let it analyse your inbox or prepare a proposal for your review.'
              }
              action={
                statusFilter || typeFilter ? (
                  <Button variant="outline" size="sm" onClick={() => { setStatusFilter(''); setTypeFilter(''); }}>Clear filters</Button>
                ) : (
                  <Button size="sm" onClick={() => openRunDialog('inbox_analysis')} disabled={!types.length || !verified}>
                    <Sparkles className="h-4 w-4" /> Run your first agent
                  </Button>
                )
              }
            />
          </div>
        ) : (
          <>
            <ul className={cn('space-y-2.5 transition-opacity', runsQuery.isFetching && !runsQuery.isLoading && 'opacity-70')}>
              {runs.map((run) => {
                const proposalKind = run.proposal?.kind;
                return (
                  <li key={run.id} className={cn(
                    'card-surface flex flex-col gap-3 p-4 transition hover:border-primary/25 sm:flex-row sm:items-center',
                    run.canApprove && 'border-amber-500/40 bg-amber-500/[0.03]',
                  )}>
                    <span className={cn('flex h-10 w-10 shrink-0 items-center justify-center rounded-xl', AGENT_ICON_TONE[run.agentType])}>
                      <AgentIcon type={run.agentType} className="h-5 w-5" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-semibold text-foreground">{run.agentLabel || typeLabels[run.agentType] || titleCase(run.agentType)}</span>
                        <StatusBadge status={run.status} />
                        {proposalKind && <Badge variant="purple">{APPROVAL_LABEL[proposalKind] || titleCase(proposalKind)}</Badge>}
                        {run.model && <Badge variant={run.model === 'demo-local' ? 'warning' : 'secondary'}>{run.model === 'demo-local' ? 'demo' : run.model}</Badge>}
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">{run.goal}</p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        <span className="inline-flex items-center gap-1"><Clock className="h-3 w-3" /> {timeAgo(run.createdAt)}</span>
                        <span>{(run.steps || []).length} pipeline step{(run.steps || []).length === 1 ? '' : 's'}</span>
                        {run.applied?.summary && <span className="inline-flex items-center gap-1 text-emerald-700 dark:text-emerald-400"><CheckCircle2 className="h-3 w-3" /> Applied</span>}
                        {run.status === 'failed' && <span className="text-destructive">Failed</span>}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2 sm:flex-col sm:items-stretch">
                      <Button
                        size="sm"
                        variant={run.canApprove ? 'default' : 'outline'}
                        onClick={() => setDetailId(run.id)}
                        className="whitespace-nowrap"
                      >
                        {run.canApprove ? <><ShieldCheck className="h-3.5 w-3.5" /> Review &amp; approve</> : <>View details <ArrowRight className="h-3.5 w-3.5" /></>}
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
            {pagination && pagination.totalPages > 1 && (
              <div className="card-surface mt-3 overflow-hidden">
                <Pagination pagination={pagination} itemLabel="runs" onPageChange={setPage} className="border-t-0" />
              </div>
            )}
          </>
        )}
      </section>

      <RunAgentDialog
        open={runDialog.open}
        onOpenChange={(open) => setRunDialog((prev) => ({ ...prev, open }))}
        types={types}
        initialType={runDialog.type}
        onCreated={handleCreated}
      />

      {detailId && <ReviewDialog runId={detailId} onClose={() => setDetailId(null)} />}
    </div>
  );
}
