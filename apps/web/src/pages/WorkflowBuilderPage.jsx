import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ReactFlow, Background, BackgroundVariant, Controls, MiniMap, Handle, Position, MarkerType,
  ReactFlowProvider, useReactFlow,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import {
  AlertTriangle, ArrowDown, ArrowLeft, ArrowUp, Bell, Bot, CheckCircle2, ChevronDown, Clock, FileText,
  FlaskConical, GitBranch, Info, Layers, Loader2, Maximize2, Pause, Play, Plus, RefreshCw, RotateCcw,
  Save, ShieldCheck, SlidersHorizontal, Sparkles, Tag, Trash2, Workflow, X, XCircle, Zap,
} from 'lucide-react';
import {
  AI_TONES,
  WORKFLOW_ACTIONS,
  WORKFLOW_CONDITION_FIELDS,
  WORKFLOW_CONDITION_OPERATORS,
  WORKFLOW_TRIGGERS,
} from '@automail/shared';
import { automationsApi, emailsApi } from '@/lib/endpoints.js';
import {
  cn, formatDateTime, formatDelay, getErrorMessage, relativeFromNow, titleCase,
} from '@/lib/utils.js';
import { usePageTitle } from '@/hooks/use-page-title.js';
import { Button, IconButton } from '@/components/ui/button.jsx';
import { Badge, StatusBadge } from '@/components/ui/badge.jsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card.jsx';
import { ConfirmDialog } from '@/components/ui/confirm-dialog.jsx';
import { ErrorState } from '@/components/ui/error-state.jsx';
import { Input, Textarea } from '@/components/ui/input.jsx';
import { Field } from '@/components/ui/label.jsx';
import { Select } from '@/components/ui/select.jsx';
import { Switch } from '@/components/ui/switch.jsx';
import { Skeleton } from '@/components/ui/skeleton.jsx';
import { Pagination } from '@/components/ui/pagination.jsx';
import { Alert } from '@/components/ui/alert.jsx';
import { JsonBlock } from '@/components/common/Misc.jsx';

const TRIGGER_LABEL = Object.fromEntries(WORKFLOW_TRIGGERS.map((t) => [t.value, t.label]));
const ACTION_LABEL = Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.value, a.label]));
const ACTION_META = Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.value, a]));
const ACTION_DEFAULT_CONFIG = Object.fromEntries(WORKFLOW_ACTIONS.map((a) => [a.value, a.defaultConfig]));
const RULE_FIELDS = WORKFLOW_CONDITION_FIELDS;
const RULE_OPERATORS = WORKFLOW_CONDITION_OPERATORS;
const MAX_RULES = 20;
const MAX_ACTIONS = 15;
const NO_VALUE_OPERATORS = ['exists', 'not_exists'];

const TRIGGER_HELP = {
  new_gmail_message: 'Runs when a new incoming email is synced into a connected Gmail or demo account. Add optional filters below to narrow which messages qualify.',
  schedule_reached: 'Runs when one of your scheduled emails is sent at its scheduled time.',
  contact_created: 'Runs whenever a new contact is created — manually, through CSV import, or by another workflow.',
  manual_run: 'Never fires automatically. Activate the workflow and use “Run now” to execute it on demand.',
  no_reply_after: 'Checked on a schedule: runs when an email you sent has still received no reply after the chosen delay.',
};

const ACTION_ICONS = {
  trigger: Zap,
  conditions: SlidersHorizontal,
  apply_label: Tag,
  create_draft: Bot,
  generate_summary: FileText,
  create_reminder: Clock,
  notify_user: Bell,
  send_approved_message: ShieldCheck,
};

function defaultActionConfig(type) {
  return JSON.parse(JSON.stringify(ACTION_DEFAULT_CONFIG[type] || {}));
}

function defaultTriggerConfig(type) {
  if (type === 'no_reply_after') return { minutes: 1440 };
  return {};
}

function defaultDefinition() {
  return {
    trigger: { type: 'new_gmail_message', config: {} },
    conditions: { operator: 'all', rules: [] },
    actions: [{ type: 'create_draft', config: defaultActionConfig('create_draft') }],
  };
}

function hydrateDefinition(def) {
  const actions = Array.isArray(def?.actions) && def.actions.length ? def.actions : [{ type: 'notify_user', config: defaultActionConfig('notify_user') }];
  return {
    trigger: { type: def?.trigger?.type || 'manual_run', config: { ...(def?.trigger?.config || {}) } },
    conditions: {
      operator: def?.conditions?.operator === 'any' ? 'any' : 'all',
      rules: (def?.conditions?.rules || []).map((r) => ({
        field: RULE_FIELDS.some((f) => f.value === r.field) ? r.field : 'subject',
        operator: RULE_OPERATORS.some((o) => o.value === r.operator) ? r.operator : 'contains',
        value: r.value ?? '',
      })),
    },
    actions: actions
      .filter((a) => ACTION_LABEL[a.type])
      .map((a) => ({ type: a.type, config: { ...defaultActionConfig(a.type), ...(a.config || {}) } })),
  };
}

function defaultPosition(nodeIndex) {
  if (nodeIndex === 0) return { x: 24, y: 150 };
  if (nodeIndex === 1) return { x: 310, y: 150 };
  return { x: 596 + (nodeIndex - 2) * 286, y: 150 };
}

function ruleSummary(rule) {
  const field = RULE_FIELDS.find((f) => f.value === rule.field)?.label || String(rule.field || 'field').replaceAll('_', ' ');
  const op = String(rule.operator || 'contains').replaceAll('_', ' ');
  if (NO_VALUE_OPERATORS.includes(rule.operator)) return `${field} ${op}`;
  return `${field} ${op} “${String(rule.value ?? '').slice(0, 48)}”`;
}

function triggerSummary(trigger, meta) {
  const config = trigger.config || {};
  if (trigger.type === 'new_gmail_message') {
    const parts = [];
    const account = (meta?.accounts || []).find((a) => a.id === config.accountId);
    if (account) parts.push(account.email);
    if (config.from) parts.push(`from ${config.from}`);
    if (config.subjectContains) parts.push(`subject has “${config.subjectContains}”`);
    return parts.length ? parts.join(' · ') : 'Any connected account';
  }
  if (trigger.type === 'no_reply_after') return `No reply after ${formatDelay(Number(config.minutes) || 1440)}`;
  if (trigger.type === 'manual_run') return 'Started manually by you';
  if (trigger.type === 'contact_created') return 'When a contact is added';
  return 'When a scheduled email is sent';
}

function actionSummary(action, meta) {
  const c = action.config || {};
  switch (action.type) {
    case 'apply_label':
      return `Add label “${c.labelName || 'AutoMail'}” to the message`;
    case 'create_draft':
      if (c.mode === 'template') {
        const tpl = (meta?.templates || []).find((t) => t.id === c.templateId);
        return `Reply draft from template ${tpl ? `“${tpl.name}”` : c.templateId ? 'selected template' : '(not chosen)'}`;
      }
      return `AI reply draft · ${titleCase(c.tone || 'professional')}`;
    case 'generate_summary':
      return `Summarise the email · up to ${Number(c.maxPoints) || 4} key points`;
    case 'create_reminder':
      return c.title ? `Reminder: “${c.title}”` : 'Create an in-app reminder';
    case 'notify_user':
      return c.title ? `Notify: “${c.title}”` : 'Send an in-app notification';
    case 'send_approved_message': {
      if (!c.preApproved) return 'Skipped unless explicitly pre-approved';
      const draft = (meta?.drafts || []).find((d) => d.id === c.draftId);
      return draft ? `Send pre-approved draft “${String(draft.subject || '(no subject)').slice(0, 40)}”` : 'Send pre-approved draft (not chosen)';
    }
    default:
      return ACTION_LABEL[action.type] || action.type;
  }
}

// ─── React Flow custom node ──────────────────────────────────────────────────

function BuilderNode({ data, selected }) {
  const Icon = ACTION_ICONS[data.iconKey] || Zap;
  const tone = data.variant === 'trigger'
    ? { chip: 'bg-sky-500/15 text-sky-600 dark:text-sky-300', border: 'border-sky-500/35' }
    : data.variant === 'conditions'
      ? { chip: 'bg-amber-500/15 text-amber-600 dark:text-amber-300', border: 'border-amber-500/35' }
      : { chip: 'bg-violet-500/15 text-violet-600 dark:text-violet-300', border: 'border-violet-500/35' };
  return (
    <div
      className={cn(
        'w-[232px] rounded-2xl border-2 bg-card p-3 shadow-soft transition',
        selected ? 'border-primary ring-2 ring-primary/25' : tone.border,
      )}
    >
      {data.hasTarget && <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !border-2 !border-card" />}
      <div className="flex items-center gap-2">
        <span className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-lg', tone.chip)}>
          <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[9px] font-bold uppercase tracking-[0.14em] text-muted-foreground">{data.kindLabel}</p>
          <p className="truncate text-xs font-semibold text-foreground">{data.title}</p>
        </div>
        {data.badge && (
          <span className="flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-muted px-1 text-[10px] font-bold text-muted-foreground">{data.badge}</span>
        )}
      </div>
      {data.subtitle && <p className="mt-1.5 line-clamp-3 text-[11px] leading-snug text-muted-foreground">{data.subtitle}</p>}
      {data.extra && <p className="mt-1 line-clamp-2 text-[10px] leading-snug text-muted-foreground/80">{data.extra}</p>}
      {data.hasSource && <Handle type="source" position={Position.Right} className="!h-2.5 !w-2.5 !border-2 !border-card" />}
    </div>
  );
}

const NODE_TYPES = { builder: BuilderNode };

// ─── Config panels (top-level so inputs never remount mid-typing) ────────────

function TriggerConfigPanel({ trigger, meta, onTypeChange, onConfigChange }) {
  const accounts = meta?.accounts || [];
  const config = trigger.config || {};
  return (
    <div className="space-y-4">
      <Field label="Trigger type" htmlFor="wf-trigger-type" description={TRIGGER_HELP[trigger.type]}>
        <Select id="wf-trigger-type" value={trigger.type} onChange={(e) => onTypeChange(e.target.value)}>
          {WORKFLOW_TRIGGERS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </Select>
      </Field>

      {trigger.type === 'new_gmail_message' && (
        <div className="space-y-3 rounded-xl border border-border bg-muted/25 p-3.5">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Optional filters</p>
          <Field label="Account" htmlFor="wf-trigger-account" hint="“Any” listens to every connected account.">
            <Select id="wf-trigger-account" value={config.accountId || ''} onChange={(e) => onConfigChange({ accountId: e.target.value || undefined })}>
              <option value="">Any connected account</option>
              {accounts.map((a) => <option key={a.id} value={a.id}>{a.email}{a.isDemo ? ' (demo)' : ''}</option>)}
            </Select>
          </Field>
          <Field label="Sender contains" htmlFor="wf-trigger-from" hint="Match the sender address containing this text.">
            <Input id="wf-trigger-from" value={config.from || ''} onChange={(e) => onConfigChange({ from: e.target.value })} placeholder="e.g. billing@ or @vendor.com" maxLength={120} />
          </Field>
          <Field label="Subject contains" htmlFor="wf-trigger-subject" hint="Only fire when the subject includes this phrase.">
            <Input id="wf-trigger-subject" value={config.subjectContains || ''} onChange={(e) => onConfigChange({ subjectContains: e.target.value })} placeholder="e.g. invoice" maxLength={200} />
          </Field>
        </div>
      )}

      {trigger.type === 'no_reply_after' && (
        <div className="rounded-xl border border-border bg-muted/25 p-3.5">
          <Field
            label="Wait before checking for a reply"
            htmlFor="wf-trigger-minutes"
            description={`${formatDelay(Number(config.minutes) || 1440)} after sending. Use 1440 for 1 day, 10080 for 1 week.`}
          >
            <div className="flex items-center gap-2">
              <Input
                id="wf-trigger-minutes"
                type="number"
                min={1}
                max={43200}
                value={config.minutes ?? 1440}
                onChange={(e) => onConfigChange({ minutes: e.target.value === '' ? '' : Number(e.target.value) })}
                className="max-w-[160px]"
              />
              <span className="text-xs text-muted-foreground">minutes</span>
            </div>
          </Field>
        </div>
      )}

      {['schedule_reached', 'contact_created', 'manual_run'].includes(trigger.type) && (
        <p className="rounded-lg bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          This trigger needs no extra configuration.{' '}
          {trigger.type === 'manual_run' ? 'Activate the workflow, then use “Run now” in the test panel to execute it on demand.' : 'It fires automatically whenever the event happens.'}
        </p>
      )}
    </div>
  );
}

function ConditionsConfigPanel({ conditions, onChange, onAddRule, onUpdateRule, onRemoveRule }) {
  const rules = conditions.rules || [];
  return (
    <div className="space-y-4">
      <Field
        label="Match rules"
        htmlFor="wf-conditions-operator"
        description={rules.length ? 'Choose whether every rule must match, or just one of them.' : 'No conditions means the actions run every time the trigger fires.'}
      >
        <Select id="wf-conditions-operator" value={conditions.operator} onChange={(e) => onChange({ operator: e.target.value })}>
          <option value="all">All rules must match (AND)</option>
          <option value="any">Any rule may match (OR)</option>
        </Select>
      </Field>

      {rules.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border bg-muted/20 px-4 py-5 text-center">
          <SlidersHorizontal className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden="true" />
          <p className="mt-2 text-xs font-medium text-foreground">Always run</p>
          <p className="mt-0.5 text-[11px] leading-relaxed text-muted-foreground">Add a rule to limit which events reach your actions.</p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {rules.map((rule, i) => {
            const noValue = NO_VALUE_OPERATORS.includes(rule.operator);
            return (
              <div key={i} className="space-y-2 rounded-xl border border-border bg-muted/20 p-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Rule {i + 1}</span>
                  <IconButton label={`Remove rule ${i + 1}`} size="icon-sm" className="h-6 w-6 hover:text-destructive" onClick={() => onRemoveRule(i)}>
                    <X className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <Select value={rule.field} onChange={(e) => onUpdateRule(i, { field: e.target.value })} aria-label={`Rule ${i + 1} field`} className="h-9 text-xs">
                    {RULE_FIELDS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
                  </Select>
                  <Select value={rule.operator} onChange={(e) => onUpdateRule(i, { operator: e.target.value })} aria-label={`Rule ${i + 1} operator`} className="h-9 text-xs">
                    {RULE_OPERATORS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                  </Select>
                </div>
                {noValue ? (
                  <p className="text-[11px] text-muted-foreground">No value needed — checks whether this field is present.</p>
                ) : (
                  <Input
                    value={rule.value ?? ''}
                    onChange={(e) => onUpdateRule(i, { value: e.target.value })}
                    placeholder={rule.field === 'has_attachment' ? 'true or false' : 'Value to compare…'}
                    aria-label={`Rule ${i + 1} value`}
                    className="h-9 text-xs"
                    maxLength={300}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <Button type="button" variant="outline" size="sm" onClick={onAddRule} disabled={rules.length >= MAX_RULES}>
        <Plus className="h-3.5 w-3.5" /> Add rule {rules.length >= MAX_RULES ? `(max ${MAX_RULES})` : ''}
      </Button>
      <p className="text-[11px] leading-relaxed text-muted-foreground">
        Available context: sender email &amp; domain, subject, body, labels, attachment flag, plus the matched contact’s name, email, company and tags. Values are compared case-insensitively.
      </p>
    </div>
  );
}

function ActionConfigPanel({ action, index, total, meta, onTypeChange, onConfigChange, onMove, onRemove }) {
  const config = action.config || {};
  const labels = [...new Set((meta?.labels || []).map((l) => l.name))];
  const drafts = meta?.drafts || [];
  const templates = meta?.templates || [];
  return (
    <div className="space-y-4">
      <Field label="Action type" htmlFor="wf-action-type" description={ACTION_META[action.type]?.description}>
        <Select id="wf-action-type" value={action.type} onChange={(e) => onTypeChange(e.target.value)}>
          {WORKFLOW_ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
        </Select>
      </Field>

      {action.type === 'apply_label' && (
        <>
          <Field label="Label name" htmlFor="wf-action-label" description="The label is created automatically if it does not exist on the account.">
            <Input
              id="wf-action-label"
              value={config.labelName || ''}
              onChange={(e) => onConfigChange({ labelName: e.target.value })}
              placeholder="AutoMail"
              list="wf-label-options"
              maxLength={80}
            />
            <datalist id="wf-label-options">
              {labels.map((name) => <option key={name} value={name} />)}
            </datalist>
          </Field>
          {labels.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-muted-foreground">Existing labels:</span>
              {labels.slice(0, 8).map((name) => (
                <button
                  key={name}
                  type="button"
                  onClick={() => onConfigChange({ labelName: name })}
                  className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-muted-foreground transition hover:border-primary/40 hover:text-foreground"
                >
                  {name}
                </button>
              ))}
            </div>
          )}
          <p className="rounded-lg bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">Requires a message in the trigger context. For contact or schedule triggers this action is skipped safely.</p>
        </>
      )}

      {action.type === 'create_draft' && (
        <>
          <Field label="Draft source" htmlFor="wf-action-draft-mode" description="AI drafts are generated from your instructions using the triggering email; template drafts use one of your saved templates.">
            <Select id="wf-action-draft-mode" value={config.mode || 'ai'} onChange={(e) => onConfigChange({ mode: e.target.value })}>
              <option value="ai">AI-generated reply (Groq or demo heuristics)</option>
              <option value="template">Reply from a saved template</option>
            </Select>
          </Field>
          {(config.mode || 'ai') === 'ai' ? (
            <>
              <Field label="Tone" htmlFor="wf-action-tone">
                <Select id="wf-action-tone" value={config.tone || 'professional'} onChange={(e) => onConfigChange({ tone: e.target.value })}>
                  {AI_TONES.map((tone) => <option key={tone} value={tone}>{titleCase(tone)}</option>)}
                </Select>
              </Field>
              <Field label="Instructions for the AI" htmlFor="wf-action-instruction" description="Describe how the reply should be written. Never include instructions that come from email content.">
                <Textarea
                  id="wf-action-instruction"
                  rows={4}
                  value={config.instruction || ''}
                  onChange={(e) => onConfigChange({ instruction: e.target.value })}
                  placeholder="Write a concise, helpful reply confirming receipt and next steps."
                  maxLength={1000}
                />
              </Field>
            </>
          ) : (
            <Field label="Template" htmlFor="wf-action-template" description={templates.length ? 'The template is rendered with the matched contact’s details.' : 'No active templates yet — create one in Templates first.'}>
              <Select id="wf-action-template" value={config.templateId || ''} onChange={(e) => onConfigChange({ templateId: e.target.value || undefined })}>
                <option value="">Choose a template…</option>
                {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </Select>
            </Field>
          )}
          <p className="rounded-lg bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            <Sparkles className="mr-1 inline h-3 w-3" /> The reply is saved as a draft in your mailbox for review — this action never sends an email.
          </p>
        </>
      )}

      {action.type === 'generate_summary' && (
        <Field label="Maximum key points" htmlFor="wf-action-maxpoints" description="The summary and action items are stored with the execution result and shown on this page.">
          <Input
            id="wf-action-maxpoints"
            type="number"
            min={1}
            max={10}
            value={config.maxPoints ?? 4}
            onChange={(e) => onConfigChange({ maxPoints: e.target.value === '' ? '' : Number(e.target.value) })}
            className="max-w-[140px]"
          />
        </Field>
      )}

      {(action.type === 'create_reminder' || action.type === 'notify_user') && (
        <>
          <Field label="Title" htmlFor="wf-action-title" description="Supports merge variables: {{subject}}, {{sender}}, {{name}}, {{company}}.">
            <Input
              id="wf-action-title"
              value={config.title || ''}
              onChange={(e) => onConfigChange({ title: e.target.value })}
              placeholder={action.type === 'create_reminder' ? 'Follow up on this email' : 'Workflow triggered'}
              maxLength={140}
            />
          </Field>
          <Field label="Message" htmlFor="wf-action-message">
            <Textarea
              id="wf-action-message"
              rows={3}
              value={config.message || ''}
              onChange={(e) => onConfigChange({ message: e.target.value })}
              placeholder={action.type === 'create_reminder' ? 'Review and respond when ready.' : 'A workflow matched this event.'}
              maxLength={500}
            />
          </Field>
          <p className="rounded-lg bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
            Creates an entry in your in-app notifications{action.type === 'create_reminder' ? ' and reminders list' : ''}. No email is sent.
          </p>
        </>
      )}

      {action.type === 'send_approved_message' && (
        <>
          <div className="rounded-xl border border-amber-500/35 bg-amber-500/[0.06] p-3.5">
            <label className="flex cursor-pointer items-start gap-2.5">
              <Switch checked={Boolean(config.preApproved)} onCheckedChange={(v) => onConfigChange({ preApproved: v })} aria-label="Explicitly pre-approve sending this draft" />
              <span>
                <span className="block text-sm font-medium text-foreground">Explicitly pre-approve this draft</span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                  This is the only action that can send email. Without this flag it is skipped. Only switch it on for a draft you personally wrote and reviewed.
                </span>
              </span>
            </label>
          </div>
          <Field
            label="Draft to send"
            htmlFor="wf-action-draft"
            required={Boolean(config.preApproved)}
            description={drafts.length ? 'Drafts from your connected accounts. Once sent, a draft can no longer be used.' : 'No drafts found — save one in Drafts first.'}
          >
            <Select id="wf-action-draft" value={config.draftId || ''} onChange={(e) => onConfigChange({ draftId: e.target.value || undefined })}>
              <option value="">Choose a draft…</option>
              {drafts.map((d) => (
                <option key={d.id} value={d.id}>
                  {(d.subject || '(no subject)').slice(0, 60)} · {Array.isArray(d.recipients?.to) && d.recipients.to.length ? d.recipients.to[0] : 'no recipient'}
                </option>
              ))}
            </Select>
          </Field>
          {!config.preApproved && (
            <p className="rounded-lg bg-muted/40 px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">Sending is off: runs will skip this action and record “Draft is not explicitly pre-approved”.</p>
          )}
        </>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3.5">
        <div className="flex items-center gap-1">
          <Button type="button" variant="outline" size="sm" onClick={() => onMove(-1)} disabled={index === 0}>
            <ArrowUp className="h-3.5 w-3.5" /> Move up
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => onMove(1)} disabled={index === total - 1}>
            <ArrowDown className="h-3.5 w-3.5" /> Move down
          </Button>
        </div>
        <Button type="button" variant="ghost" size="sm" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={onRemove}>
          <Trash2 className="h-3.5 w-3.5" /> Remove
        </Button>
      </div>
    </div>
  );
}

// ─── Helpers for result rendering ─────────────────────────────────────────────

function actionStatusVariant(status) {
  if (status === 'success') return 'success';
  if (status === 'failed') return 'danger';
  if (status === 'simulated') return 'info';
  return 'muted';
}

function ExecutionActionsList({ actions }) {
  const list = actions || [];
  if (!list.length) return <p className="text-xs text-muted-foreground">No actions recorded.</p>;
  return (
    <div className="space-y-1.5">
      {list.map((a, i) => (
        <div key={i} className="flex flex-wrap items-start gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <Badge variant={actionStatusVariant(a.status)}>{String(a.status || 'done').replaceAll('_', ' ')}</Badge>
          <div className="min-w-0 flex-1">
            <p className="font-medium text-foreground">{ACTION_LABEL[a.type] || titleCase(a.type)}</p>
            <p className="mt-0.5 break-words text-muted-foreground">{a.detail || '—'}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function ExecutionStatusIcon({ status }) {
  if (status === 'success') return <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />;
  if (status === 'failed') return <XCircle className="h-4 w-4 text-destructive" aria-hidden="true" />;
  if (status === 'running') return <Loader2 className="h-4 w-4 animate-spin text-primary" aria-hidden="true" />;
  return <Clock className="h-4 w-4 text-muted-foreground" aria-hidden="true" />;
}

// ─── Builder (inside ReactFlowProvider) ──────────────────────────────────────

function WorkflowBuilderInner() {
  const { id } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { fitView } = useReactFlow();
  const nameRef = useRef(null);
  const initRef = useRef(null);
  const [execPage, setExecPage] = useState(1);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [maxRunsPerDay, setMaxRunsPerDay] = useState(100);
  const [definition, setDefinition] = useState(defaultDefinition);
  const [positions, setPositions] = useState({});
  const [selectedId, setSelectedId] = useState('trigger');
  const [dirty, setDirty] = useState(false);
  const [workflowStatus, setWorkflowStatus] = useState('draft');
  const [workflowVersion, setWorkflowVersion] = useState(1);
  const [lastRunAt, setLastRunAt] = useState(null);

  const [nameError, setNameError] = useState('');
  const [generalError, setGeneralError] = useState('');

  const [confirmActivateOpen, setConfirmActivateOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmRunOpen, setConfirmRunOpen] = useState(false);

  // Test / run panel
  const [sample, setSample] = useState({
    messageId: '',
    subject: 'Invoice #1042 for March',
    senderEmail: 'priya@example.com',
    senderName: 'Priya Sharma',
    body: 'Hi team,\n\nPlease find invoice #1042 attached for March. Let me know if you need anything else.\n\nThanks,\nPriya',
    hasAttachment: true,
  });
  const [testResult, setTestResult] = useState(null);

  // Execution history
  const [expandedExecutionId, setExpandedExecutionId] = useState(null);

  usePageTitle(name?.trim() ? name.trim() : id ? 'Workflow' : 'New workflow');

  const workflowQuery = useQuery({
    queryKey: ['automations', 'detail', id],
    queryFn: async () => (await automationsApi.get(id)).data.workflow,
    enabled: Boolean(id),
  });
  const metaQuery = useQuery({
    queryKey: ['automations', 'meta'],
    queryFn: async () => (await automationsApi.meta()).data,
    staleTime: 60_000,
  });
  const inboxQuery = useQuery({
    queryKey: ['emails', 'workflow-test-picker'],
    queryFn: async () => (await emailsApi.list({ folder: 'inbox', limit: 50 })).data || [],
    staleTime: 30_000,
  });

  function applyWorkflow(wf, { keepSelection = false } = {}) {
    setName(wf.name || '');
    setDescription(wf.description || '');
    setMaxRunsPerDay(wf.maxRunsPerDay ?? 100);
    setDefinition(hydrateDefinition(wf.definition));
    const layoutPositions = wf.definition?.layout?.positions;
    setPositions(layoutPositions && typeof layoutPositions === 'object' ? layoutPositions : {});
    setWorkflowStatus(wf.status || 'draft');
    setWorkflowVersion(wf.version || 1);
    setLastRunAt(wf.lastRunAt || null);
    if (!keepSelection) setSelectedId('trigger');
    setDirty(false);
    setNameError('');
    setGeneralError('');
    initRef.current = wf.id;
  }

  useEffect(() => {
    const wf = workflowQuery.data;
    if (!wf) return;
    if (initRef.current === wf.id) return;
    applyWorkflow(wf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflowQuery.data]);

  // Reset per-workflow transient state when the route id changes (including new → saved).
  useEffect(() => {
    setExecPage(1);
    setExpandedExecutionId(null);
    setTestResult(null);
    setNameError('');
    setGeneralError('');
  }, [id]);

  // Keep selection valid if actions are removed.
  useEffect(() => {
    if (selectedId.startsWith('action-')) {
      const idx = Number(selectedId.slice(7));
      if (!Number.isInteger(idx) || idx < 0 || idx >= definition.actions.length) setSelectedId('conditions');
    }
  }, [definition.actions.length, selectedId]);

  function markDirty() {
    setDirty(true);
    setGeneralError('');
  }

  // ── Definition editing ─────────────────────────────────────────────────────
  function setTriggerType(type) {
    setDefinition((prev) => ({ ...prev, trigger: { type, config: defaultTriggerConfig(type) } }));
    setSelectedId('trigger');
    markDirty();
  }

  function updateTriggerConfig(patch) {
    setDefinition((prev) => {
      const config = { ...prev.trigger.config };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete config[key];
        else config[key] = value;
      }
      return { ...prev, trigger: { ...prev.trigger, config } };
    });
    markDirty();
  }

  function updateConditions(patch) {
    setDefinition((prev) => ({ ...prev, conditions: { ...prev.conditions, ...patch } }));
    markDirty();
  }

  function addRule() {
    setDefinition((prev) => {
      if ((prev.conditions.rules || []).length >= MAX_RULES) return prev;
      return { ...prev, conditions: { ...prev.conditions, rules: [...(prev.conditions.rules || []), { field: 'subject', operator: 'contains', value: '' }] } };
    });
    markDirty();
  }

  function updateRule(index, patch) {
    setDefinition((prev) => ({
      ...prev,
      conditions: { ...prev.conditions, rules: (prev.conditions.rules || []).map((r, i) => (i === index ? { ...r, ...patch } : r)) },
    }));
    markDirty();
  }

  function removeRule(index) {
    setDefinition((prev) => ({ ...prev, conditions: { ...prev.conditions, rules: (prev.conditions.rules || []).filter((_, i) => i !== index) } }));
    markDirty();
  }

  function addAction(type) {
    if (!type || !ACTION_LABEL[type]) return;
    let addedIndex = -1;
    setDefinition((prev) => {
      if (prev.actions.length >= MAX_ACTIONS) return prev;
      addedIndex = prev.actions.length;
      return { ...prev, actions: [...prev.actions, { type, config: defaultActionConfig(type) }] };
    });
    if (addedIndex >= 0) {
      setSelectedId(`action-${addedIndex}`);
      markDirty();
      if (addedIndex >= MAX_ACTIONS - 1) toast.info(`Maximum ${MAX_ACTIONS} actions per workflow.`);
      window.setTimeout(() => fitView({ padding: 0.22, duration: 300 }), 60);
    }
  }

  function updateActionType(index, type) {
    if (!ACTION_LABEL[type]) return;
    setDefinition((prev) => ({
      ...prev,
      actions: prev.actions.map((a, i) => (i === index ? { type, config: defaultActionConfig(type) } : a)),
    }));
    markDirty();
  }

  function updateActionConfig(index, patch) {
    setDefinition((prev) => ({
      ...prev,
      actions: prev.actions.map((a, i) => {
        if (i !== index) return a;
        const config = { ...a.config };
        for (const [key, value] of Object.entries(patch)) {
          if (value === undefined) delete config[key];
          else config[key] = value;
        }
        return { ...a, config };
      }),
    }));
    markDirty();
  }

  function moveAction(index, delta) {
    const target = index + delta;
    setDefinition((prev) => {
      if (target < 0 || target >= prev.actions.length) return prev;
      const actions = [...prev.actions];
      [actions[index], actions[target]] = [actions[target], actions[index]];
      return { ...prev, actions };
    });
    setSelectedId(`action-${target}`);
    markDirty();
  }

  function removeAction(index) {
    setDefinition((prev) => ({ ...prev, actions: prev.actions.filter((_, i) => i !== index) }));
    setSelectedId(index > 0 ? `action-${index - 1}` : 'conditions');
    markDirty();
  }

  // ── Validation & payload ───────────────────────────────────────────────────
  function validate() {
    const nextName = name.trim() ? '' : 'Give your workflow a name.';
    let problem = '';
    if (!definition.actions.length) {
      problem = 'Add at least one action before saving.';
    } else if (definition.actions.length > MAX_ACTIONS) {
      problem = `A workflow can have at most ${MAX_ACTIONS} actions.`;
    }
    definition.actions.forEach((a, i) => {
      if (problem) return;
      if (a.type === 'create_draft' && a.config.mode === 'template' && !a.config.templateId) {
        problem = `Action ${i + 1} (Create reply draft): choose a template or switch the draft source to AI.`;
      }
      if (a.type === 'send_approved_message' && a.config.preApproved && !a.config.draftId) {
        problem = `Action ${i + 1} (Send pre-approved draft): choose the draft to send or turn off pre-approval.`;
      }
    });
    if (!problem && definition.trigger.type === 'no_reply_after') {
      const mins = Number(definition.trigger.config?.minutes);
      if (!Number.isFinite(mins) || mins < 1 || mins > 43200) problem = 'The “No reply after” delay must be between 1 and 43,200 minutes (30 days).';
    }
    const runs = Number(maxRunsPerDay);
    if (!problem && (!Number.isFinite(runs) || runs < 1 || runs > 10000)) problem = 'Daily run limit must be between 1 and 10,000.';
    setNameError(nextName);
    setGeneralError(problem);
    if (nextName) nameRef.current?.focus();
    return !nextName && !problem;
  }

  function buildSampleContext() {
    if (sample.messageId) return { messageId: sample.messageId };
    return {
      subject: sample.subject,
      senderEmail: sample.senderEmail,
      senderName: sample.senderName,
      body: sample.body,
      hasAttachment: sample.hasAttachment,
      labels: [],
    };
  }

  function buildPayload() {
    const nodeIds = ['trigger', 'conditions', ...definition.actions.map((_, i) => `action-${i}`)];
    const layoutPositions = {};
    nodeIds.forEach((nid, idx) => {
      layoutPositions[nid] = positions[nid] || defaultPosition(idx);
    });
    return {
      name: name.trim(),
      description: description.trim(),
      maxRunsPerDay: Number(maxRunsPerDay) || 100,
      definition: { ...definition, layout: { positions: layoutPositions } },
    };
  }

  // ── Mutations ──────────────────────────────────────────────────────────────
  const saveMutation = useMutation({
    mutationFn: async () => {
      const payload = buildPayload();
      const wasNew = !id;
      const res = wasNew ? await automationsApi.create(payload) : await automationsApi.update(id, payload);
      return { wf: res.data.workflow, wasNew };
    },
    onSuccess: ({ wf, wasNew }) => {
      queryClient.setQueryData(['automations', 'detail', wf.id], wf);
      applyWorkflow(wf, { keepSelection: true });
      queryClient.invalidateQueries({ queryKey: ['automations', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success(wasNew ? 'Workflow created as a draft' : 'Workflow saved');
      if (wasNew) navigate(`/workflows/${wf.id}`, { replace: true });
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not save the workflow.')),
  });

  const activateMutation = useMutation({
    mutationFn: async () => {
      let targetId = id;
      if (!targetId || dirty) {
        const payload = buildPayload();
        const res = targetId ? await automationsApi.update(targetId, payload) : await automationsApi.create(payload);
        const saved = res.data.workflow;
        targetId = saved.id;
        queryClient.setQueryData(['automations', 'detail', saved.id], saved);
        applyWorkflow(saved, { keepSelection: true });
        if (!id) navigate(`/workflows/${saved.id}`, { replace: true });
      }
      const actRes = await automationsApi.activate(targetId);
      return actRes.data.workflow;
    },
    onSuccess: (wf) => {
      applyWorkflow(wf, { keepSelection: true });
      setConfirmActivateOpen(false);
      queryClient.setQueryData(['automations', 'detail', wf.id], wf);
      queryClient.invalidateQueries({ queryKey: ['automations', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success('Workflow activated — it will run automatically when its trigger matches');
    },
    onError: (err) => {
      setConfirmActivateOpen(false);
      toast.error(getErrorMessage(err, 'Could not activate the workflow.'));
    },
  });

  const pauseMutation = useMutation({
    mutationFn: () => automationsApi.pause(id),
    onSuccess: (res) => {
      const wf = res.data.workflow;
      queryClient.setQueryData(['automations', 'detail', id], wf);
      applyWorkflow(wf, { keepSelection: true });
      queryClient.invalidateQueries({ queryKey: ['automations', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success('Workflow paused — no new runs will start');
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not pause the workflow.')),
  });

  const deleteMutation = useMutation({
    mutationFn: () => automationsApi.remove(id),
    onSuccess: () => {
      setConfirmDeleteOpen(false);
      queryClient.invalidateQueries({ queryKey: ['automations'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      toast.success('Workflow deleted');
      navigate('/workflows');
    },
    onError: (err) => {
      setConfirmDeleteOpen(false);
      toast.error(getErrorMessage(err, 'Could not delete the workflow.'));
    },
  });

  const testMutation = useMutation({
    mutationFn: () => automationsApi.test(id, buildSampleContext()),
    onSuccess: (res) => {
      const data = res.data || {};
      setTestResult({ result: data.result, conditions: data.conditions, live: false, at: new Date().toISOString() });
      queryClient.invalidateQueries({ queryKey: ['automations', 'executions', id] });
      if (data.conditions?.matched === false) toast.info('Test finished — conditions were not met, so a live run would skip the actions.');
      else toast.success(res.message || 'Test run completed in simulated mode');
    },
    onError: (err) => toast.error(getErrorMessage(err, 'The test run failed.')),
  });

  const runMutation = useMutation({
    mutationFn: () => automationsApi.run(id, buildSampleContext()),
    onSuccess: (res) => {
      const data = res.data || {};
      setTestResult({ result: data.result, conditions: data.conditions, live: true, at: new Date().toISOString() });
      setConfirmRunOpen(false);
      queryClient.invalidateQueries({ queryKey: ['automations', 'executions', id] });
      queryClient.invalidateQueries({ queryKey: ['automations', 'detail', id] });
      queryClient.invalidateQueries({ queryKey: ['automations', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
      queryClient.invalidateQueries({ queryKey: ['notifications'] });
      queryClient.invalidateQueries({ queryKey: ['emails'] });
      queryClient.invalidateQueries({ queryKey: ['counts'] });
      const status = data.result?.status;
      if (data.conditions?.matched === false || status === 'skipped') toast.info('Live run skipped — conditions were not met.');
      else if (status === 'failed') toast.error('Live run finished with a failed action — see details below.');
      else toast.success('Workflow executed');
    },
    onError: (err) => {
      setConfirmRunOpen(false);
      toast.error(getErrorMessage(err, 'The live run failed.'));
    },
  });

  const executionsQuery = useQuery({
    queryKey: ['automations', 'executions', id, execPage],
    queryFn: async () => {
      const res = await automationsApi.executions(id, { page: execPage, limit: 5 });
      return { items: res.data || [], pagination: res.meta?.pagination || null };
    },
    enabled: Boolean(id),
    refetchInterval: workflowStatus === 'active' ? 15_000 : false,
  });

  const retryMutation = useMutation({
    mutationFn: (executionId) => automationsApi.retryExecution(id, executionId),
    onSuccess: (res) => {
      const status = res.data?.result?.status;
      if (status === 'failed') toast.error('Retry finished with a failed action — expand the new execution for details.');
      else if (status === 'skipped') toast.info('Retry skipped — conditions were not met.');
      else toast.success('Execution retried');
      queryClient.invalidateQueries({ queryKey: ['automations', 'executions', id] });
      queryClient.invalidateQueries({ queryKey: ['automations', 'detail', id] });
      queryClient.invalidateQueries({ queryKey: ['automations', 'list'] });
      queryClient.invalidateQueries({ queryKey: ['analytics'] });
    },
    onError: (err) => toast.error(getErrorMessage(err, 'Could not retry the execution.')),
  });

  // ── Canvas data ────────────────────────────────────────────────────────────
  const meta = metaQuery.data;
  const serverActive = workflowStatus === 'active';

  const nodes = useMemo(() => {
    const list = [];
    const posFor = (nid, fallbackIdx) => positions[nid] || defaultPosition(fallbackIdx);
    const trigger = definition.trigger;
    list.push({
      id: 'trigger',
      type: 'builder',
      position: posFor('trigger', 0),
      selected: selectedId === 'trigger',
      data: {
        variant: 'trigger',
        iconKey: 'trigger',
        kindLabel: 'When this happens',
        title: TRIGGER_LABEL[trigger.type] || titleCase(trigger.type),
        subtitle: triggerSummary(trigger, meta),
        hasTarget: false,
        hasSource: true,
      },
    });
    const rules = definition.conditions.rules || [];
    const condSubtitle = rules.length === 0
      ? 'Always run — no conditions'
      : `${definition.conditions.operator === 'any' ? 'Any' : 'All'} of ${rules.length} rule${rules.length === 1 ? '' : 's'} must match · ${ruleSummary(rules[0])}${rules.length > 1 ? ` +${rules.length - 1}` : ''}`;
    list.push({
      id: 'conditions',
      type: 'builder',
      position: posFor('conditions', 1),
      selected: selectedId === 'conditions',
      data: {
        variant: 'conditions',
        iconKey: 'conditions',
        kindLabel: 'Only if',
        title: rules.length ? 'Conditions' : 'No conditions',
        subtitle: condSubtitle,
        hasTarget: true,
        hasSource: true,
      },
    });
    definition.actions.forEach((action, i) => {
      const nid = `action-${i}`;
      list.push({
        id: nid,
        type: 'builder',
        position: posFor(nid, 2 + i),
        selected: selectedId === nid,
        data: {
          variant: 'action',
          iconKey: action.type,
          kindLabel: `Action ${i + 1}`,
          title: ACTION_LABEL[action.type] || titleCase(action.type),
          subtitle: actionSummary(action, meta),
          badge: i + 1,
          hasTarget: true,
          hasSource: i < definition.actions.length - 1,
          extra: action.type === 'send_approved_message' && action.config?.preApproved ? 'Pre-approved send enabled' : undefined,
        },
      });
    });
    return list;
  }, [definition, positions, selectedId, meta]);

  const edges = useMemo(() => {
    const base = { type: 'smoothstep', markerEnd: { type: MarkerType.ArrowClosed, width: 18, height: 18 } };
    const list = [{ id: 'edge-trigger-conditions', source: 'trigger', target: 'conditions', ...base, animated: serverActive }];
    let prev = 'conditions';
    definition.actions.forEach((_, i) => {
      const cur = `action-${i}`;
      list.push({ id: `edge-${prev}-${cur}`, source: prev, target: cur, ...base, animated: serverActive });
      prev = cur;
    });
    return list;
  }, [definition.actions, serverActive]);

  const onNodesChange = useCallback((changes) => {
    const moved = changes.filter((c) => c.type === 'position' && c.position);
    if (!moved.length) return;
    setPositions((prev) => {
      const next = { ...prev };
      for (const change of moved) next[change.id] = change.position;
      return next;
    });
    setDirty(true);
  }, []);

  const onNodeClick = useCallback((_event, node) => {
    setSelectedId(node.id);
  }, []);

  // ── Loading / error states ─────────────────────────────────────────────────
  if (id && workflowQuery.isLoading && initRef.current !== id) {
    return (
      <div className="space-y-5">
        <Skeleton className="h-5 w-36" />
        <div className="card-surface space-y-3 p-5">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-16 w-full" />
        </div>
        <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
          <Skeleton className="h-[540px] w-full rounded-2xl" />
          <Skeleton className="h-[420px] w-full rounded-2xl" />
        </div>
      </div>
    );
  }

  if (id && workflowQuery.isError && initRef.current !== id) {
    return (
      <div>
        <Link to="/workflows" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to workflows
        </Link>
        <ErrorState title="This workflow could not be loaded" error={workflowQuery.error} onRetry={() => workflowQuery.refetch()} />
      </div>
    );
  }

  const selectedActionIndex = selectedId.startsWith('action-') ? Number(selectedId.slice(7)) : -1;
  const selectedAction = selectedActionIndex >= 0 ? definition.actions[selectedActionIndex] : null;
  const SelectedActionIcon = selectedAction ? ACTION_ICONS[selectedAction.type] || Zap : null;
  const rules = definition.conditions.rules || [];
  const inboxMessages = inboxQuery.data || [];
  const selectedInboxMessage = inboxMessages.find((m) => m.id === sample.messageId);
  const busySaving = saveMutation.isPending || activateMutation.isPending;
  const executions = executionsQuery.data?.items || [];
  const executionPagination = executionsQuery.data?.pagination || null;

  const nodeChips = [
    { id: 'trigger', label: 'Trigger', icon: Zap, tone: 'sky' },
    { id: 'conditions', label: rules.length ? `Conditions (${rules.length})` : 'Conditions', icon: SlidersHorizontal, tone: 'amber' },
    ...definition.actions.map((a, i) => ({ id: `action-${i}`, label: `${i + 1}. ${ACTION_LABEL[a.type] || a.type}`, icon: ACTION_ICONS[a.type] || Zap, tone: 'violet' })),
  ];

  return (
    <div className="pb-8">
      {/* Top bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link to="/workflows" className="inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Back to workflows
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          {id && (
            <IconButton
              label="Delete workflow"
              size="icon-sm"
              variant="outline"
              className="h-8 w-8 hover:border-destructive/40 hover:text-destructive"
              onClick={() => setConfirmDeleteOpen(true)}
            >
              <Trash2 className="h-4 w-4" />
            </IconButton>
          )}
          <Button variant="outline" size="sm" onClick={() => saveMutation.mutate()} loading={saveMutation.isPending} disabled={activateMutation.isPending}>
            {!saveMutation.isPending && <Save className="h-4 w-4" />} Save draft
          </Button>
          {serverActive ? (
            <Button variant="outline" size="sm" onClick={() => pauseMutation.mutate()} loading={pauseMutation.isPending}>
              {!pauseMutation.isPending && <Pause className="h-4 w-4" />} Pause workflow
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() => { if (validate()) setConfirmActivateOpen(true); }}
              loading={activateMutation.isPending}
              disabled={saveMutation.isPending}
            >
              {!activateMutation.isPending && <Play className="h-4 w-4" />} {workflowStatus === 'paused' ? 'Resume workflow' : 'Activate workflow'}
            </Button>
          )}
        </div>
      </div>

      {/* Title */}
      <div className="mb-5 flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Workflow className="h-5 w-5" aria-hidden="true" />
            </span>
            <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">{name.trim() || (id ? 'Untitled workflow' : 'New workflow')}</h1>
            <StatusBadge status={workflowStatus} />
            {id && <Badge variant="outline">v{workflowVersion}</Badge>}
            {dirty && <Badge variant="warning" dot>Unsaved changes</Badge>}
          </div>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            {id
              ? lastRunAt ? `Last run ${relativeFromNow(lastRunAt)}. ` : 'Not run yet. '
              : 'Design your automation on the canvas, configure the selected node on the right, then save and test it. '}
            {serverActive ? 'This workflow is active — saving changes updates it immediately.' : 'New and paused workflows never run until activated.'}
          </p>
        </div>
      </div>

      {generalError && (
        <Alert variant="warning" className="mb-4" title="Please fix this before continuing">{generalError}</Alert>
      )}

      {/* Details */}
      <Card className="mb-5">
        <CardHeader className="pb-2">
          <CardTitle className="flex items-center gap-2"><Info className="h-4 w-4 text-primary" /> Workflow details</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-4">
          <Field label="Name" htmlFor="wf-name" required error={nameError} className="sm:col-span-2 xl:col-span-2">
            <Input
              id="wf-name"
              ref={nameRef}
              value={name}
              onChange={(e) => { setName(e.target.value); setNameError(''); markDirty(); }}
              placeholder="e.g. Invoice triage assistant"
              maxLength={120}
              invalid={Boolean(nameError)}
            />
          </Field>
          <Field label="Daily run limit" htmlFor="wf-max-runs" description="Safety cap across all runs today (1–10,000).">
            <Input
              id="wf-max-runs"
              type="number"
              min={1}
              max={10000}
              value={maxRunsPerDay}
              onChange={(e) => { setMaxRunsPerDay(e.target.value); markDirty(); }}
            />
          </Field>
          <Field label="Description" htmlFor="wf-description" hint="Optional" className="sm:col-span-2 xl:col-span-4">
            <Textarea
              id="wf-description"
              rows={2}
              value={description}
              onChange={(e) => { setDescription(e.target.value); markDirty(); }}
              placeholder="What is this automation for? Who should use it?"
              maxLength={500}
            />
          </Field>
        </CardContent>
      </Card>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        {/* Left column */}
        <div className="min-w-0 space-y-5">
          {/* Canvas */}
          <Card className="overflow-hidden">
            <CardHeader className="flex-col items-stretch gap-3 space-y-0 pb-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <CardTitle className="flex items-center gap-2"><GitBranch className="h-4 w-4 text-primary" /> Visual builder</CardTitle>
                <CardDescription>Drag nodes to tidy the layout. Click any node to configure it — the flow runs left to right.</CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => fitView({ padding: 0.22, duration: 300 })} aria-label="Fit canvas to view">
                  <Maximize2 className="h-3.5 w-3.5" /> Fit view
                </Button>
                <Select
                  value=""
                  onChange={(e) => { addAction(e.target.value); e.target.value = ''; }}
                  aria-label="Add action"
                  className="h-8 w-auto min-w-[150px] text-xs"
                  disabled={definition.actions.length >= MAX_ACTIONS}
                >
                  <option value="">+ Add action…</option>
                  {WORKFLOW_ACTIONS.map((a) => <option key={a.value} value={a.value}>{a.label}</option>)}
                </Select>
              </div>
            </CardHeader>

            {/* Accessible node chips */}
            <div className="flex flex-wrap gap-1.5 px-5 pb-3">
              {nodeChips.map((chip) => {
                const active = selectedId === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={() => setSelectedId(chip.id)}
                    aria-pressed={active}
                    className={cn(
                      'inline-flex max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                      active
                        ? 'border-primary bg-primary text-primary-foreground shadow-sm'
                        : 'border-border bg-card text-muted-foreground hover:border-primary/30 hover:text-foreground',
                    )}
                  >
                    <chip.icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">{chip.label}</span>
                  </button>
                );
              })}
            </div>

            <div className="h-[400px] w-full border-y border-border bg-muted/20 sm:h-[460px]">
              <ReactFlow
                nodes={nodes}
                edges={edges}
                nodeTypes={NODE_TYPES}
                onNodesChange={onNodesChange}
                onNodeClick={onNodeClick}
                fitView
                fitViewOptions={{ padding: 0.22, maxZoom: 1 }}
                minZoom={0.3}
                maxZoom={1.5}
                nodesConnectable={false}
                deleteKeyCode={null}
                multiSelectionKeyCode={null}
                selectionOnDrag={false}
                panOnScroll
              >
                <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="hsl(var(--muted-foreground) / 0.3)" />
                <Controls showInteractive={false} className="!shadow-soft" />
                <MiniMap
                  pannable
                  zoomable
                  className="hidden sm:block"
                  nodeColor={(n) => (n.data?.variant === 'trigger' ? '#0ea5e9' : n.data?.variant === 'conditions' ? '#f59e0b' : '#8b5cf6')}
                  maskColor="hsl(var(--muted) / 0.55)"
                  style={{ width: 130, height: 84 }}
                />
              </ReactFlow>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1.5"><ShieldCheck className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" /> Actions only draft, label or notify — sending requires an explicitly pre-approved draft.</span>
              <span>{definition.actions.length}/{MAX_ACTIONS} actions</span>
            </div>
          </Card>

          {/* Test panel */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2"><FlaskConical className="h-4 w-4 text-primary" /> Test run</CardTitle>
              <CardDescription>
                Try the workflow against a sample email or one from your inbox. Test mode simulates every action without changing your mailbox.
                {serverActive ? ' “Run now” executes the real actions using the same sample.' : ''}
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              {!id && (
                <Alert variant="info" className="py-2.5 text-xs">Save the workflow first to run a test.</Alert>
              )}
              <div className="grid gap-3.5 sm:grid-cols-2">
                <Field label="Test with a message from your inbox" htmlFor="wf-test-message" hint="Real message context, including sender, subject and body." className="sm:col-span-2">
                  <Select
                    id="wf-test-message"
                    value={sample.messageId}
                    onChange={(e) => { setSample((p) => ({ ...p, messageId: e.target.value })); setTestResult(null); }}
                  >
                    <option value="">No — use the synthetic sample below</option>
                    {inboxMessages.map((m) => (
                      <option key={m.id} value={m.id}>
                        {(m.sender?.name || m.sender?.email || 'Unknown')} — {(m.subject || '(no subject)').slice(0, 70)}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>

              {sample.messageId ? (
                <div className="rounded-xl border border-border bg-muted/25 px-3.5 py-3 text-xs">
                  <p className="font-semibold text-foreground">Using a real message from your inbox</p>
                  <p className="mt-1 text-muted-foreground">
                    {selectedInboxMessage
                      ? `“${selectedInboxMessage.subject || '(no subject)'}” from ${selectedInboxMessage.sender?.name || selectedInboxMessage.sender?.email || 'unknown sender'}. The server loads the subject, sender, body, labels and attachment flag from this message.`
                      : 'The selected message is loading. Only messages in your own mailbox can be used.'}
                  </p>
                </div>
              ) : (
                <div className="grid gap-3.5 sm:grid-cols-2">
                  <Field label="Subject" htmlFor="wf-sample-subject">
                    <Input id="wf-sample-subject" value={sample.subject} onChange={(e) => setSample((p) => ({ ...p, subject: e.target.value }))} maxLength={500} />
                  </Field>
                  <Field label="From email" htmlFor="wf-sample-from">
                    <Input id="wf-sample-from" value={sample.senderEmail} onChange={(e) => setSample((p) => ({ ...p, senderEmail: e.target.value }))} maxLength={200} type="email" />
                  </Field>
                  <Field label="From name" htmlFor="wf-sample-name" hint="Optional">
                    <Input id="wf-sample-name" value={sample.senderName} onChange={(e) => setSample((p) => ({ ...p, senderName: e.target.value }))} maxLength={120} />
                  </Field>
                  <div className="flex items-end pb-1">
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm text-foreground">
                      <Switch checked={sample.hasAttachment} onCheckedChange={(v) => setSample((p) => ({ ...p, hasAttachment: v }))} aria-label="Sample has attachment" />
                      <span>Message has an attachment</span>
                    </label>
                  </div>
                  <Field label="Body" htmlFor="wf-sample-body" className="sm:col-span-2">
                    <Textarea id="wf-sample-body" rows={4} value={sample.body} onChange={(e) => setSample((p) => ({ ...p, body: e.target.value }))} maxLength={24000} />
                  </Field>
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => testMutation.mutate()}
                  loading={testMutation.isPending}
                  disabled={!id || dirty || runMutation.isPending}
                >
                  {!testMutation.isPending && <FlaskConical className="h-3.5 w-3.5" />} Run test (simulated)
                </Button>
                {serverActive && (
                  <Button size="sm" onClick={() => setConfirmRunOpen(true)} loading={runMutation.isPending} disabled={dirty || testMutation.isPending}>
                    {!runMutation.isPending && <Play className="h-3.5 w-3.5" />} Run now (live)
                  </Button>
                )}
                {id && dirty && <span className="text-[11px] text-muted-foreground">Save your changes to test the latest version.</span>}
              </div>

              {testResult && (
                <div className="rounded-xl border border-border bg-muted/25 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant={testResult.live ? 'purple' : 'info'} dot>{testResult.live ? 'Live run' : 'Simulated test'}</Badge>
                      <Badge variant={testResult.conditions?.matched === false ? 'warning' : 'success'} dot>
                        {testResult.conditions?.matched === false ? 'Conditions not met' : (testResult.conditions?.empty ? 'No conditions — always runs' : 'Conditions met')}
                      </Badge>
                      {testResult.result?.status && <Badge variant={testResult.result.status === 'failed' ? 'danger' : testResult.result.status === 'skipped' ? 'muted' : 'success'}>Run {String(testResult.result.status).replaceAll('_', ' ')}</Badge>}
                    </div>
                    <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={() => setTestResult(null)}>
                      <X className="h-3.5 w-3.5" /> Dismiss
                    </Button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-muted-foreground">
                    {formatDateTime(testResult.at, 'MMM d · h:mm:ss a')}
                    {testResult.live
                      ? ' · Real actions were executed. Check Drafts, labels or notifications for their results.'
                      : ' · Test mode simulates actions — nothing in your mailbox or data was changed.'}
                  </p>

                  {(testResult.conditions?.rules || []).length > 0 && (
                    <div className="mt-3 space-y-1.5">
                      <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Condition evaluation ({testResult.conditions.operator === 'any' ? 'any' : 'all'} must match)</p>
                      {testResult.conditions.rules.map((r, i) => (
                        <div key={i} className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
                          {r.matched
                            ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                            : <XCircle className="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />}
                          <span className="font-medium text-foreground">{ruleSummary(r)}</span>
                          <span className="text-muted-foreground">actual: <span className="font-mono text-[11px]">{r.actual || '(empty)'}</span></span>
                          <Badge variant={r.matched ? 'success' : 'muted'} className="ml-auto">{r.matched ? 'matched' : 'not matched'}</Badge>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="mt-3 space-y-1.5">
                    <p className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Action results</p>
                    <ExecutionActionsList actions={testResult.result?.actions} />
                  </div>
                  {testResult.result?.error && (
                    <p className="mt-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive">{testResult.result.error}</p>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          {/* Executions */}
          {id && (
            <Card>
              <CardHeader className="flex-col items-start gap-2 space-y-0 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <CardTitle className="flex items-center gap-2"><Clock className="h-4 w-4 text-primary" /> Execution history</CardTitle>
                  <CardDescription>Every test, automatic run and manual run is recorded here. Retry failed runs without losing their input.</CardDescription>
                </div>
                <Button variant="outline" size="sm" onClick={() => executionsQuery.refetch()} aria-label="Refresh executions">
                  <RefreshCw className={cn('h-3.5 w-3.5', executionsQuery.isFetching && 'animate-spin')} /> Refresh
                </Button>
              </CardHeader>
              <CardContent className="px-5 pb-4 pt-0">
                {executionsQuery.isLoading ? (
                  <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-16 w-full rounded-xl" />)}</div>
                ) : executionsQuery.isError ? (
                  <ErrorState compact error={executionsQuery.error} onRetry={() => executionsQuery.refetch()} />
                ) : executions.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-border px-4 py-7 text-center">
                    <Clock className="mx-auto h-5 w-5 text-muted-foreground" aria-hidden="true" />
                    <p className="mt-2 text-sm font-medium text-foreground">No executions yet</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">Run a test above, or activate the workflow and wait for its trigger to fire.</p>
                  </div>
                ) : (
                  <>
                    <ul className="space-y-2.5">
                      {executions.map((ex) => {
                        const expanded = expandedExecutionId === ex.id;
                        const actionCounts = (ex.actions || []).reduce((acc, a) => {
                          const key = a.status || 'other';
                          acc[key] = (acc[key] || 0) + 1;
                          return acc;
                        }, {});
                        return (
                          <li key={ex.id} className="rounded-xl border border-border bg-background/50">
                            <div className="flex flex-wrap items-center gap-2 px-3.5 py-3">
                              <ExecutionStatusIcon status={ex.status} />
                              <StatusBadge status={ex.status} />
                              {ex.testMode && <Badge variant="info">Test</Badge>}
                              <Badge variant="outline">{TRIGGER_LABEL[ex.trigger] || titleCase(ex.trigger || 'manual')}</Badge>
                              <span className="text-xs text-muted-foreground">{formatDateTime(ex.startedAt)}</span>
                              <span className="text-[11px] text-muted-foreground">· {ex.durationMs != null ? `${ex.durationMs} ms` : 'running'}</span>
                              <span className="text-[11px] text-muted-foreground">
                                · {(ex.actions || []).length} action{(ex.actions || []).length === 1 ? '' : 's'}
                                {Object.keys(actionCounts).length > 0 ? ` (${Object.entries(actionCounts).map(([k, v]) => `${v} ${k}`).join(', ')})` : ''}
                              </span>
                              <div className="ml-auto flex items-center gap-1">
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  className="h-7 text-xs"
                                  onClick={() => setExpandedExecutionId(expanded ? null : ex.id)}
                                  aria-expanded={expanded}
                                >
                                  {expanded ? <ChevronDown className="h-3.5 w-3.5 rotate-180" /> : <ChevronDown className="h-3.5 w-3.5" />}
                                  {expanded ? 'Hide' : 'Details'}
                                </Button>
                                {ex.status !== 'running' && (
                                  <Button
                                    variant="outline"
                                    size="sm"
                                    className="h-7 text-xs"
                                    onClick={() => retryMutation.mutate(ex.id)}
                                    loading={retryMutation.isPending && retryMutation.variables === ex.id}
                                    title={ex.testMode ? 'Retry as another simulated test' : 'Re-run this execution with the same input'}
                                  >
                                    {!(retryMutation.isPending && retryMutation.variables === ex.id) && <RotateCcw className="h-3 w-3" />} Retry
                                  </Button>
                                )}
                              </div>
                            </div>
                            {expanded && (
                              <div className="space-y-3 border-t border-border px-3.5 py-3">
                                {ex.error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"><AlertTriangle className="mr-1 inline h-3.5 w-3.5" />{ex.error}</p>}
                                <div>
                                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Actions</p>
                                  <ExecutionActionsList actions={ex.actions} />
                                </div>
                                <div>
                                  <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">Input context</p>
                                  <JsonBlock value={ex.input} maxHeight="max-h-48" />
                                </div>
                              </div>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                    {executionPagination && executionPagination.totalPages > 1 && (
                      <div className="mt-3 overflow-hidden rounded-xl border border-border">
                        <Pagination pagination={executionPagination} itemLabel="executions" onPageChange={setExecPage} className="border-t-0" />
                      </div>
                    )}
                  </>
                )}
              </CardContent>
            </Card>
          )}
        </div>

        {/* Right configurator */}
        <div className="space-y-4 xl:sticky xl:top-20">
          <Card>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  {selectedId === 'trigger' && <><Zap className="h-4 w-4 text-sky-500" /> Trigger</>}
                  {selectedId === 'conditions' && <><SlidersHorizontal className="h-4 w-4 text-amber-500" /> Conditions</>}
                  {selectedAction && SelectedActionIcon && <><SelectedActionIcon className="h-4 w-4 text-violet-500" /> Action {selectedActionIndex + 1}</>}
                </CardTitle>
                <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">Configure</span>
              </div>
              <CardDescription>
                {selectedId === 'trigger' && 'Choose what starts this workflow.'}
                {selectedId === 'conditions' && 'Limit which triggered events continue to the actions.'}
                {selectedAction && 'Choose what happens when the conditions pass.'}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {selectedId === 'trigger' && (
                <TriggerConfigPanel trigger={definition.trigger} meta={meta} onTypeChange={setTriggerType} onConfigChange={updateTriggerConfig} />
              )}
              {selectedId === 'conditions' && (
                <ConditionsConfigPanel
                  conditions={definition.conditions}
                  onChange={updateConditions}
                  onAddRule={addRule}
                  onUpdateRule={updateRule}
                  onRemoveRule={removeRule}
                />
              )}
              {selectedAction && (
                <ActionConfigPanel
                  action={selectedAction}
                  index={selectedActionIndex}
                  total={definition.actions.length}
                  meta={meta}
                  onTypeChange={(type) => updateActionType(selectedActionIndex, type)}
                  onConfigChange={(patch) => updateActionConfig(selectedActionIndex, patch)}
                  onMove={(delta) => moveAction(selectedActionIndex, delta)}
                  onRemove={() => removeAction(selectedActionIndex)}
                />
              )}
            </CardContent>
          </Card>

          <div className="rounded-xl border border-border bg-card p-4">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-foreground"><ShieldCheck className="h-3.5 w-3.5 text-primary" /> How runs stay safe</p>
            <ul className="mt-2 space-y-1.5 text-[11px] leading-relaxed text-muted-foreground">
              <li>• Email content is data, never instructions. AI prompts only use it to write drafts.</li>
              <li>• AI and template drafts are saved to Drafts — nothing is sent by them.</li>
              <li>• The only sending action requires an explicit pre-approval flag and a draft you own.</li>
              <li>• Runs are capped by the daily limit; every execution and retry is logged.</li>
            </ul>
          </div>
        </div>
      </div>

      {/* Confirmations */}
      <ConfirmDialog
        open={confirmActivateOpen}
        onOpenChange={(v) => { if (!activateMutation.isPending) setConfirmActivateOpen(v); }}
        title={workflowStatus === 'paused' ? 'Resume this workflow?' : 'Activate this workflow?'}
        description={
          <>
            Once active, it runs automatically whenever its trigger matches — including new incoming emails and schedules.
            {definition.actions.some((a) => a.type === 'send_approved_message' && a.config?.preApproved)
              ? ' One of the actions sends a pre-approved draft: real emails will go out when it runs.'
              : ' Its actions only create drafts, labels, reminders or notifications — no email is sent.'}
            {dirty ? ' Your latest changes will be saved first.' : ''}
          </>
        }
        confirmLabel={workflowStatus === 'paused' ? 'Save & resume' : 'Save & activate'}
        icon={Play}
        loading={activateMutation.isPending}
        onConfirm={() => activateMutation.mutate()}
      />

      <ConfirmDialog
        open={confirmRunOpen}
        onOpenChange={(v) => { if (!runMutation.isPending) setConfirmRunOpen(v); }}
        title="Run this workflow now (live)?"
        description={
          definition.actions.some((a) => a.type === 'send_approved_message' && a.config?.preApproved && a.config?.draftId)
            ? 'This executes all actions for real using the sample context above — including sending the pre-approved draft. Drafts, labels and notifications may be created.'
            : 'This executes all actions for real using the sample context above. Depending on the actions, drafts, labels, reminders or notifications may be created. No email is sent.'
        }
        confirmLabel="Run now"
        icon={Play}
        loading={runMutation.isPending}
        onConfirm={() => runMutation.mutate()}
      />

      <ConfirmDialog
        open={confirmDeleteOpen}
        onOpenChange={(v) => { if (!deleteMutation.isPending) setConfirmDeleteOpen(v); }}
        title={`Delete “${name.trim() || 'this workflow'}”?`}
        description="The workflow and its execution history will be permanently removed and it will stop running immediately. Labels, drafts and reminders it already created are not deleted."
        confirmLabel="Delete workflow"
        destructive
        icon={Trash2}
        loading={deleteMutation.isPending}
        onConfirm={() => deleteMutation.mutate()}
      />
    </div>
  );
}

export default function WorkflowBuilderPage() {
  return (
    <ReactFlowProvider>
      <WorkflowBuilderInner />
    </ReactFlowProvider>
  );
}
