import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { enqueue } from '../../config/queues.js';
import { QUEUE_NAMES } from '@automail/shared';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { createNotification } from '../../utils/notify.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { applyLabel, createDraft, sendEmail } from '../emails/email.service.js';
import * as aiService from '../ai/ai.service.js';
import { renderTemplateContent } from '../templates/templates.service.js';

const MAX_CONTEXT_BODY = 6000;

// ─── Context normalization ───────────────────────────────────────────────────

function lower(v) {
  return String(v || '').trim().toLowerCase();
}

function clip(v, max = 500) {
  return String(v ?? '').slice(0, max);
}

/** Load a user-owned message with thread/labels/attachments for workflow context. */
export async function loadMessageContext(userId, messageId) {
  const message = await prisma.emailMessage.findFirst({
    where: { id: messageId, connectedAccount: { userId } },
    include: {
      thread: { select: { id: true, providerThreadId: true, subject: true, messageCount: true } },
      attachments: { select: { id: true, filename: true, mimeType: true, size: true } },
      labelLinks: { include: { label: { select: { id: true, name: true } } } },
      connectedAccount: { select: { id: true, email: true, userId: true } },
    },
  });
  if (!message) return null;
  return message;
}

/**
 * Build the normalized execution context used by conditions, actions and the test panel.
 * Only fields from the user's own records are accepted; external client input cannot inject tools.
 */
export async function normalizeContext(userId, raw = {}) {
  const ctx = {
    messageId: raw.messageId || null,
    threadId: raw.threadId || null,
    accountId: raw.accountId || null,
    scheduledEmailId: raw.scheduledEmailId || null,
    trigger: raw.trigger || null,
    senderEmail: lower(raw.senderEmail || raw.from),
    senderName: raw.senderName || '',
    subject: clip(raw.subject, 500),
    body: clip(raw.body || raw.bodyText || '', MAX_CONTEXT_BODY),
    snippet: clip(raw.snippet, 400),
    labels: Array.isArray(raw.labels) ? raw.labels.map((l) => clip(l, 80)).slice(0, 30) : [],
    hasAttachment: Boolean(raw.hasAttachment),
    to: Array.isArray(raw.to) ? raw.to.map((e) => lower(e)).slice(0, 20) : [],
    contactId: raw.contactId || null,
    contactEmail: lower(raw.contactEmail || raw.email),
    contactName: raw.contactName || raw.name || '',
    contactCompany: raw.contactCompany || raw.company || '',
    contactPhone: raw.contactPhone || raw.phone || '',
    contactTags: Array.isArray(raw.contactTags || raw.tags) ? (raw.contactTags || raw.tags).map((t) => clip(t, 40)).slice(0, 20) : [],
    noReply: Boolean(raw.noReply),
  };

  let message = null;
  if (ctx.messageId) {
    message = await loadMessageContext(userId, ctx.messageId);
    if (!message) throw badRequest('The referenced message was not found in your mailbox', 'MESSAGE_NOT_FOUND');
    ctx.accountId = message.connectedAccountId;
    ctx.threadId = message.threadId;
    ctx.senderEmail = ctx.senderEmail || lower(message.senderEmail);
    ctx.senderName = ctx.senderName || message.senderName || '';
    ctx.subject = ctx.subject || message.subject || '';
    ctx.body = ctx.body || clip(message.bodyText || message.snippet || '', MAX_CONTEXT_BODY);
    ctx.snippet = ctx.snippet || message.snippet || '';
    ctx.labels = ctx.labels.length ? ctx.labels : (message.labelLinks || []).map((l) => l.label.name);
    ctx.hasAttachment = ctx.hasAttachment || (message.attachments?.length > 0);
    ctx.message = {
      id: message.id,
      senderEmail: message.senderEmail,
      senderName: message.senderName,
      subject: message.subject,
      direction: message.direction,
      receivedAt: message.receivedAt,
      recipients: message.recipients,
    };
  }

  // Resolve linked contact (contact_created trigger passes contactId; messages match sender email).
  if (ctx.noReply && ctx.to.length && !ctx.contactEmail) ctx.contactEmail = ctx.to[0];
  let contact = null;
  if (ctx.contactId) {
    contact = await prisma.contact.findFirst({ where: { id: ctx.contactId, userId } });
  } else if (!raw.skipContactLookup) {
    const email = ctx.contactEmail || ctx.senderEmail;
    if (email) contact = await prisma.contact.findFirst({ where: { userId, email } });
  }
  if (contact) {
    ctx.contactId = contact.id;
    ctx.contactEmail = contact.email;
    ctx.contactName = contact.name || '';
    ctx.contactCompany = contact.company || '';
    ctx.contactPhone = contact.phone || '';
    ctx.contactTags = contact.tags || [];
  }
  ctx.contact = {
    id: ctx.contactId,
    email: ctx.contactEmail || ctx.senderEmail,
    name: ctx.contactName || ctx.senderName || '',
    company: ctx.contactCompany,
    phone: ctx.contactPhone,
    tags: ctx.contactTags,
    consentStatus: contact?.consentStatus || null,
    suppressionStatus: contact?.suppressionStatus || null,
    archived: contact?.archived || false,
  };
  ctx.senderDomain = (ctx.senderEmail.split('@')[1] || '').toLowerCase();
  return ctx;
}

// ─── Condition evaluation ────────────────────────────────────────────────────

export function fieldValue(ctx, field) {
  switch (field) {
    case 'sender':
      return ctx.senderEmail || '';
    case 'sender_domain':
      return ctx.senderDomain || (ctx.senderEmail || '').split('@')[1] || '';
    case 'subject':
      return ctx.subject || '';
    case 'body':
      return ctx.body || '';
    case 'label':
      return (ctx.labels || []).join(', ');
    case 'has_attachment':
      return Boolean(ctx.hasAttachment);
    case 'contact_tag':
      return ctx.contactTags || ctx.contact?.tags || [];
    case 'contact_email':
      return ctx.contactEmail || ctx.contact?.email || '';
    case 'contact_company':
      return ctx.contactCompany || ctx.contact?.company || '';
    case 'name':
      return ctx.contactName || ctx.contact?.name || ctx.senderName || '';
    default:
      return '';
  }
}

export function evaluateRule(rule, ctx) {
  const actual = fieldValue(ctx, rule.field);
  const expectedRaw = rule.value ?? '';
  const operator = rule.operator;
  const isArray = Array.isArray(actual);
  const list = isArray ? actual.map((v) => String(v).toLowerCase()) : null;
  const text = isArray ? list.join(' ') : String(actual ?? '').toLowerCase();
  const expected = String(expectedRaw ?? '').trim().toLowerCase();
  let matched = false;

  switch (operator) {
    case 'exists':
      matched = isArray ? list.length > 0 : typeof actual === 'boolean' ? actual : text.trim().length > 0;
      break;
    case 'not_exists':
      matched = isArray ? list.length === 0 : typeof actual === 'boolean' ? !actual : text.trim().length === 0;
      break;
    case 'contains':
      matched = isArray ? list.some((v) => v.includes(expected)) : text.includes(expected);
      break;
    case 'not_contains':
      matched = isArray ? !list.some((v) => v.includes(expected)) : !text.includes(expected);
      break;
    case 'equals': {
      if (typeof actual === 'boolean') matched = String(actual) === expected;
      else if (isArray) matched = list.some((v) => v === expected);
      else matched = text.trim() === expected;
      break;
    }
    case 'ends_with':
      matched = text.endsWith(expected);
      break;
    case 'starts_with':
      matched = text.startsWith(expected);
      break;
    case 'greater_than': {
      const a = Number(isArray ? NaN : actual);
      const b = Number(expected);
      matched = Number.isFinite(a) && Number.isFinite(b) && a > b;
      break;
    }
    default:
      matched = false;
  }
  const displayActual = isArray ? actual.join(', ') : typeof actual === 'boolean' ? String(actual) : String(actual ?? '');
  return { field: rule.field, operator, value: rule.value ?? '', actual: clip(displayActual, 200), matched };
}

export function evaluateConditions(conditions, ctx) {
  const rules = conditions?.rules || [];
  const operator = conditions?.operator === 'any' ? 'any' : 'all';
  if (!rules.length) return { matched: true, operator, empty: true, rules: [] };
  const results = rules.map((rule) => evaluateRule(rule, ctx));
  const matched = operator === 'all' ? results.every((r) => r.matched) : results.some((r) => r.matched);
  return { matched, operator, empty: false, rules: results };
}

export function matchesTriggerConfig(trigger, ctx) {
  const config = trigger?.config || {};
  switch (trigger?.type) {
    case 'new_gmail_message':
      if (config.accountId && config.accountId !== ctx.accountId) return false;
      if (config.from && !lower(ctx.senderEmail).includes(lower(config.from))) return false;
      if (config.subjectContains && !lower(ctx.subject).includes(lower(config.subjectContains))) return false;
      return true;
    default:
      return true;
  }
}

// ─── Definition helpers ──────────────────────────────────────────────────────

const ALLOWED_TRIGGERS = ['new_gmail_message', 'schedule_reached', 'contact_created', 'manual_run', 'no_reply_after'];
const ALLOWED_ACTIONS = ['apply_label', 'create_draft', 'generate_summary', 'create_reminder', 'notify_user', 'send_approved_message'];
const ALLOWED_RULE_FIELDS = ['sender', 'sender_domain', 'subject', 'body', 'label', 'has_attachment', 'contact_tag', 'contact_email', 'contact_company', 'name'];
const ALLOWED_OPERATORS = ['contains', 'not_contains', 'equals', 'ends_with', 'starts_with', 'exists', 'not_exists', 'greater_than'];

/** Fill defaults and clamp config values before persisting a definition. */
export function normalizeDefinition(definition) {
  const trigger = {
    type: ALLOWED_TRIGGERS.includes(definition.trigger.type) ? definition.trigger.type : 'manual_run',
    config: sanitizeTriggerConfig(definition.trigger.type, definition.trigger.config || {}),
  };
  const conditions = {
    operator: definition.conditions?.operator === 'any' ? 'any' : 'all',
    rules: (definition.conditions?.rules || []).map((r) => ({
      field: ALLOWED_RULE_FIELDS.includes(r.field) ? r.field : 'subject',
      operator: ALLOWED_OPERATORS.includes(r.operator) ? r.operator : 'contains',
      value: typeof r.value === 'boolean' ? r.value : clip(r.value ?? '', 300),
    })),
  };
  const actions = definition.actions.map((a) => ({
    type: ALLOWED_ACTIONS.includes(a.type) ? a.type : 'notify_user',
    config: sanitizeActionConfig(a.type, a.config || {}),
  }));
  const out = { trigger, conditions, actions };
  if (definition.layout && typeof definition.layout === 'object') out.layout = definition.layout;
  return out;
}

function sanitizeTriggerConfig(type, config) {
  switch (type) {
    case 'new_gmail_message':
      return {
        ...(config.accountId ? { accountId: clip(config.accountId, 60).trim() } : {}),
        ...(config.from ? { from: clip(config.from, 120).trim() } : {}),
        ...(config.subjectContains ? { subjectContains: clip(config.subjectContains, 200).trim() } : {}),
      };
    case 'no_reply_after': {
      const minutes = Number(config.minutes);
      return { minutes: Number.isFinite(minutes) ? Math.min(43200, Math.max(1, Math.round(minutes))) : 1440 };
    }
    default:
      return {};
  }
}

function sanitizeActionConfig(type, config) {
  switch (type) {
    case 'apply_label':
      return { labelName: clip(config.labelName || 'AutoMail', 80).trim() || 'AutoMail' };
    case 'create_draft':
      return {
        mode: config.mode === 'template' ? 'template' : 'ai',
        tone: clip(config.tone || 'professional', 30),
        instruction: clip(config.instruction || 'Write a concise, helpful reply.', 1000),
        ...(config.templateId ? { templateId: clip(config.templateId, 60) } : {}),
      };
    case 'generate_summary': {
      const maxPoints = Number(config.maxPoints);
      return { maxPoints: Number.isFinite(maxPoints) ? Math.min(10, Math.max(1, Math.round(maxPoints))) : 4 };
    }
    case 'create_reminder':
      return {
        title: clip(config.title || 'Follow up on this email', 140),
        message: clip(config.message || 'Review and respond when ready.', 500),
      };
    case 'notify_user':
      return {
        title: clip(config.title || 'Workflow triggered', 140),
        message: clip(config.message || 'A workflow matched this event.', 500),
      };
    case 'send_approved_message':
      return { draftId: clip(config.draftId || '', 60), preApproved: config.preApproved === true };
    default:
      return {};
  }
}

export function mapWorkflow(w, extra = {}) {
  return {
    id: w.id,
    name: w.name,
    description: w.description,
    definition: w.definitionJson,
    status: w.status,
    version: w.version,
    lastRunAt: w.lastRunAt,
    maxRunsPerDay: w.maxRunsPerDay,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
    ...extra,
  };
}

// ─── CRUD ────────────────────────────────────────────────────────────────────

export async function listWorkflows(userId) {
  const rows = await prisma.automationWorkflow.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
  });
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  const stats = rows.length
    ? await prisma.automationExecution.groupBy({
        by: ['workflowId', 'status'],
        where: { workflowId: { in: rows.map((r) => r.id) }, startedAt: { gte: since } },
        _count: { _all: true },
      })
    : [];
  const map = new Map();
  for (const s of stats) {
    if (!map.has(s.workflowId)) map.set(s.workflowId, { success: 0, failed: 0, skipped: 0, running: 0 });
    map.get(s.workflowId)[s.status] = s._count._all;
  }
  return rows.map((w) =>
    mapWorkflow(w, {
      stats: map.get(w.id) || { success: 0, failed: 0, skipped: 0, running: 0 },
    }),
  );
}

export async function getWorkflow(userId, workflowId) {
  const w = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!w) throw notFound('Workflow');
  return mapWorkflow(w);
}

export async function getAutomationMeta(userId) {
  const [accounts, labels, drafts, templates] = await Promise.all([
    prisma.connectedAccount.findMany({ where: { userId, status: 'connected' }, select: { id: true, email: true, displayName: true, isDemo: true } }),
    prisma.emailLabel.findMany({
      where: { connectedAccount: { userId }, type: 'user' },
      select: { id: true, name: true, color: true, connectedAccountId: true },
      orderBy: { name: 'asc' },
    }),
    prisma.emailMessage.findMany({
      where: { connectedAccount: { userId }, isDraft: true, folder: 'drafts' },
      select: { id: true, subject: true, connectedAccountId: true, recipients: true },
      orderBy: { receivedAt: 'desc' },
      take: 50,
    }),
    prisma.emailTemplate.findMany({
      where: { userId, isArchived: false },
      select: { id: true, name: true, subject: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  return { accounts, labels, drafts, templates };
}

export async function createWorkflow(userId, input, req = null) {
  const definition = normalizeDefinition(input.definition);
  await validateWorkflowReferences(userId, definition);
  const workflow = await prisma.automationWorkflow.create({
    data: {
      userId,
      name: input.name,
      description: input.description || null,
      definitionJson: definition,
      status: 'draft',
      version: 1,
      maxRunsPerDay: input.maxRunsPerDay ?? 100,
    },
  });
  await writeAudit({
    userId,
    action: 'automation.created',
    resourceType: 'automation_workflow',
    resourceId: workflow.id,
    metadata: { name: workflow.name, trigger: definition.trigger.type, actions: definition.actions.map((a) => a.type) },
    ipAddress: req?.ip || null,
  });
  return mapWorkflow(workflow);
}

async function validateWorkflowReferences(userId, definition) {
  for (const action of definition.actions) {
    if (action.type === 'create_draft' && action.config.mode === 'template') {
      if (!action.config.templateId) throw badRequest('Choose a template for the "Create reply draft" action', 'TEMPLATE_REQUIRED');
      const template = await prisma.emailTemplate.findFirst({ where: { id: action.config.templateId, userId } });
      if (!template) throw badRequest('A selected draft template was not found', 'INVALID_TEMPLATE');
    }
    if (action.type === 'send_approved_message' && action.config.preApproved) {
      if (!action.config.draftId) throw badRequest('Choose a draft for the "Send pre-approved draft" action', 'DRAFT_REQUIRED');
      const draft = await prisma.emailMessage.findFirst({ where: { id: action.config.draftId, connectedAccount: { userId }, isDraft: true } });
      if (!draft) throw badRequest('The selected draft was not found or has already been sent', 'INVALID_DRAFT');
    }
  }
}

export async function updateWorkflow(userId, workflowId, input, req = null) {
  const existing = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!existing) throw notFound('Workflow');
  const data = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.maxRunsPerDay !== undefined) data.maxRunsPerDay = input.maxRunsPerDay;
  let definitionChanged = false;
  if (input.definition !== undefined) {
    const definition = normalizeDefinition(input.definition);
    await validateWorkflowReferences(userId, definition);
    data.definitionJson = definition;
    data.version = existing.version + 1;
    definitionChanged = true;
  }
  if (input.status !== undefined) {
    if (input.status === 'active') {
      const definition = data.definitionJson || existing.definitionJson;
      await assertCanActivate(userId, definition);
    }
    data.status = input.status;
  }
  const updated = await prisma.automationWorkflow.update({ where: { id: workflowId }, data });
  await writeAudit({
    userId,
    action: 'automation.updated',
    resourceType: 'automation_workflow',
    resourceId: workflowId,
    metadata: { fields: Object.keys(input), definitionChanged, version: updated.version, status: updated.status },
    ipAddress: req?.ip || null,
  });
  return mapWorkflow(updated);
}

export async function deleteWorkflow(userId, workflowId, req = null) {
  const existing = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!existing) throw notFound('Workflow');
  await prisma.automationWorkflow.delete({ where: { id: workflowId } });
  await writeAudit({
    userId,
    action: 'automation.deleted',
    resourceType: 'automation_workflow',
    resourceId: workflowId,
    metadata: { name: existing.name },
    ipAddress: req?.ip || null,
  });
  return { id: workflowId, deleted: true };
}

/** Shared activation rules for PATCH status and the activate endpoint. */
async function assertCanActivate(userId, definition) {
  if (!definition?.actions?.length) throw badRequest('Add at least one action before activating the workflow', 'WORKFLOW_NO_ACTIONS');
  if (definition.trigger?.type !== 'new_gmail_message') return;
  const accountId = definition.trigger.config?.accountId;
  if (accountId) {
    const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId } });
    if (!account) throw badRequest('The selected Gmail account was not found', 'INVALID_ACCOUNT');
  }
  const anyAccount = await prisma.connectedAccount.findFirst({ where: { userId, status: 'connected' } });
  if (!anyAccount) throw badRequest('Connect a Gmail account before activating message workflows', 'NO_CONNECTED_ACCOUNT');
}

export async function setWorkflowStatus(userId, workflowId, status, req = null) {
  const existing = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!existing) throw notFound('Workflow');
  if (existing.status === status) return mapWorkflow(existing);
  if (status === 'active') await assertCanActivate(userId, existing.definitionJson);
  const updated = await prisma.automationWorkflow.update({ where: { id: workflowId }, data: { status } });
  await writeAudit({
    userId,
    action: status === 'active' ? 'automation.activated' : 'automation.paused',
    resourceType: 'automation_workflow',
    resourceId: workflowId,
    ipAddress: req?.ip || null,
  });
  return mapWorkflow(updated);
}

export async function duplicateWorkflow(userId, workflowId, req = null) {
  const source = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!source) throw notFound('Workflow');
  let name = `${source.name} (copy)`.slice(0, 114);
  let n = 2;
  while (await prisma.automationWorkflow.findFirst({ where: { userId, name } })) {
    name = `${source.name} (copy ${n})`.slice(0, 114);
    n += 1;
  }
  const created = await prisma.automationWorkflow.create({
    data: {
      userId,
      name,
      description: source.description,
      definitionJson: source.definitionJson,
      status: 'draft',
      version: 1,
      maxRunsPerDay: source.maxRunsPerDay,
    },
  });
  await writeAudit({
    userId,
    action: 'automation.duplicated',
    resourceType: 'automation_workflow',
    resourceId: created.id,
    metadata: { sourceId: source.id },
    ipAddress: req?.ip || null,
  });
  return mapWorkflow(created);
}

// ─── Execution engine ────────────────────────────────────────────────────────

function publicContext(ctx) {
  const { message, ...rest } = ctx;
  return { ...rest, contact: undefined };
}

function interpolate(text, ctx) {
  const vars = {
    subject: ctx.subject || '',
    sender: ctx.senderName || ctx.senderEmail || '',
    sender_email: ctx.senderEmail || '',
    name: ctx.contactName || ctx.senderName || 'there',
    email: ctx.contactEmail || ctx.senderEmail || '',
    company: ctx.contactCompany || 'your company',
    preview: String(ctx.body || '').replace(/\s+/g, ' ').slice(0, 160),
  };
  return String(text ?? '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (full, key) => (key.toLowerCase() in vars ? vars[key] : full));
}

async function runAction({ action, workflow, ctx, executionId, userId, testMode, actionIndex }) {
  const config = action.config || {};
  if (testMode) {
    const previews = {
      apply_label: `Would apply label "${config.labelName}" to the triggering message`,
      create_draft: config.mode === 'template' ? 'Would create a reply draft from the selected template' : 'Would generate a draft with AI for your review',
      generate_summary: 'Would summarize the triggering email',
      create_reminder: `Would create a reminder: "${interpolate(config.title, ctx)}"`,
      notify_user: `Would notify you: "${interpolate(config.title, ctx)}"`,
      send_approved_message: config.preApproved
        ? 'Would send the pre-approved draft'
        : 'Would skip: draft is not explicitly pre-approved',
    };
    return { type: action.type, status: 'simulated', detail: previews[action.type] || 'Simulated action' };
  }

  switch (action.type) {
    case 'apply_label': {
      if (!ctx.messageId) return { type: action.type, status: 'skipped', detail: 'No message is attached to this event' };
      const label = await applyLabel(userId, ctx.messageId, config.labelName);
      return { type: action.type, status: 'success', detail: `Applied label "${label.name}"`, data: { label, messageId: ctx.messageId } };
    }
    case 'create_draft': {
      if (config.mode === 'template') {
        const template = await prisma.emailTemplate.findFirst({ where: { id: config.templateId, userId } });
        if (!template) return { type: action.type, status: 'failed', detail: 'The selected template no longer exists' };
        if (!ctx.messageId) return { type: action.type, status: 'skipped', detail: 'Draft templates need a triggering message' };
        const message = await prisma.emailMessage.findFirst({ where: { id: ctx.messageId, connectedAccount: { userId } } });
        if (!message) return { type: action.type, status: 'failed', detail: 'Triggering message was not found' };
        const rendered = renderTemplateContent(template, ctx.contact, {});
        const to = message.direction === 'outbound' ? message.recipients?.to || [] : [message.senderEmail];
        const draft = await createDraft(userId, {
          accountId: message.connectedAccountId,
          to,
          subject: rendered.subject,
          bodyHtml: rendered.bodyHtml,
          bodyText: rendered.bodyText,
          replyToMessageId: message.id,
        });
        return { type: action.type, status: 'success', detail: 'Reply draft created for your review', data: { draftId: draft.id, subject: draft.subject, draft } };
      }
      // AI draft mode
      const instruction = clip(config.instruction || 'Write a concise, helpful reply.', 1000);
      const tone = clip(config.tone || 'professional', 30);
      let draft;
      if (ctx.messageId) {
        const reply = await aiService.aiReply(userId, { messageId: ctx.messageId, tone, instruction, saveAsDraft: false });
        const message = await prisma.emailMessage.findFirst({ where: { id: ctx.messageId, connectedAccount: { userId } } });
        const to = message.direction === 'outbound' ? message.recipients?.to || [] : [message.senderEmail];
        draft = await createDraft(userId, {
          accountId: message.connectedAccountId,
          to,
          subject: reply.result.subject,
          bodyHtml: reply.result.bodyHtml,
          bodyText: reply.result.bodyText,
          replyToMessageId: message.id,
        });
      } else {
        const account = config.accountId
          ? await prisma.connectedAccount.findFirst({ where: { id: config.accountId, userId, status: 'connected' } })
          : await prisma.connectedAccount.findFirst({ where: { userId, status: 'connected' }, orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }] });
        if (!account) return { type: action.type, status: 'failed', detail: 'Connect a Gmail account to save the draft' };
        const composed = await aiService.aiCompose(userId, {
          prompt: instruction,
          tone,
          recipientName: ctx.contactName || undefined,
          recipientContext: [ctx.contactCompany, ctx.subject && `Subject: ${ctx.subject}`].filter(Boolean).join(' · ') || undefined,
          saveAsDraft: false,
          accountId: account.id,
        });
        const to = ctx.contactEmail || ctx.senderEmail ? [ctx.contactEmail || ctx.senderEmail] : [];
        draft = await createDraft(userId, {
          accountId: account.id,
          to,
          subject: composed.result.subject,
          bodyHtml: composed.result.bodyHtml,
          bodyText: composed.result.bodyText,
        });
      }
      return {
        type: action.type,
        status: 'success',
        detail: 'AI draft created for your review — nothing was sent',
        data: { draftId: draft.id, subject: draft.subject, model: ctx.messageId ? undefined : 'auto' },
      };
    }
    case 'generate_summary': {
      const maxPoints = config.maxPoints || 4;
      let result;
      if (ctx.messageId) result = await aiService.aiSummarize(userId, { messageId: ctx.messageId, maxPoints });
      else if (ctx.threadId) result = await aiService.aiSummarize(userId, { threadId: ctx.threadId, maxPoints });
      else if (ctx.body) result = await aiService.aiSummarize(userId, { text: ctx.body, maxPoints });
      else return { type: action.type, status: 'skipped', detail: 'No message or text available to summarize' };
      return {
        type: action.type,
        status: 'success',
        detail: result.result.summary,
        data: { summary: result.result.summary, keyPoints: result.result.keyPoints, actionItems: result.result.actionItems, sentiment: result.result.sentiment, model: result.model },
      };
    }
    case 'create_reminder':
    case 'notify_user': {
      const title = interpolate(config.title || (action.type === 'create_reminder' ? 'Follow up on this email' : 'Workflow triggered'), ctx);
      const message = interpolate(config.message || (action.type === 'create_reminder' ? 'Review and respond when ready.' : 'A workflow matched this event.'), ctx);
      await createNotification({
        userId,
        type: action.type === 'create_reminder' ? 'automation_reminder' : 'automation',
        title,
        message,
        link: '/automations',
        payload: { workflowId: workflow.id, workflowName: workflow.name, executionId },
      });
      return { type: action.type, status: 'success', detail: `${title} — ${message}`, data: { title, message } };
    }
    case 'send_approved_message': {
      if (config.preApproved !== true) {
        return { type: action.type, status: 'skipped', detail: 'Skipped: draft is not explicitly pre-approved' };
      }
      if (!config.draftId) return { type: action.type, status: 'skipped', detail: 'No draft selected' };
      const draft = await prisma.emailMessage.findFirst({
        where: { id: config.draftId, connectedAccount: { userId } },
        include: { thread: true },
      });
      if (!draft) return { type: action.type, status: 'failed', detail: 'Pre-approved draft was not found' };
      if (!draft.isDraft) return { type: action.type, status: 'skipped', detail: 'Draft was already sent' };
      const result = await sendEmail(userId, {
        draftId: draft.id,
        idempotencyKey: `automation:${workflow.id}:draft:${draft.id}`,
      });
      return { type: action.type, status: 'success', detail: `Pre-approved draft sent to ${(draft.recipients?.to || []).join(', ')}`, data: { providerMessageId: result.providerMessageId } };
    }
    default:
      return { type: action.type, status: 'skipped', detail: `Unsupported action type "${action.type}"` };
  }
}

function dayStart() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * Execute a workflow with a normalized context. Applies trigger/condition checks,
 * daily run limits, audit logging and action-level isolation. Runs are recorded
 * as AutomationExecution rows whether they succeed, fail, or are skipped.
 */
export async function executeWorkflow(workflowId, { trigger, rawContext = {}, testMode = false, ignoreTriggerConfig = false, userId = null } = {}) {
  const workflow = await prisma.automationWorkflow.findUnique({ where: { id: workflowId } });
  if (!workflow) throw notFound('Workflow');
  if (userId && workflow.userId !== userId) throw notFound('Workflow');
  const definition = workflow.definitionJson;
  if (!testMode && workflow.status !== 'active') return { status: 'inactive', workflowId: workflow.id };

  const normalized = await normalizeContext(workflow.userId, { ...rawContext, trigger });

  if (!testMode && !ignoreTriggerConfig && !matchesTriggerConfig(definition.trigger, normalized)) {
    return { status: 'trigger_mismatch', workflowId: workflow.id };
  }

  // Daily run limit (counted across all real runs today).
  if (!testMode) {
    const runsToday = await prisma.automationExecution.count({
      where: { workflowId: workflow.id, testMode: false, startedAt: { gte: dayStart() }, status: { in: ['running', 'success', 'failed'] } },
    });
    if (runsToday >= workflow.maxRunsPerDay) {
      const skipped = await prisma.automationExecution.create({
        data: {
          workflowId: workflow.id,
          userId: workflow.userId,
          trigger: trigger || definition.trigger.type,
          status: 'skipped',
          input: publicContext(normalized),
          actions: [{ type: 'limit', status: 'skipped', detail: `Daily run limit reached (${workflow.maxRunsPerDay})` }],
          error: 'Daily run limit reached',
          testMode: false,
          finishedAt: new Date(),
        },
      });
      return { status: 'skipped', executionId: skipped.id, execution: { ...skipped, workflow: { name: workflow.name } }, conditions: null, reason: 'daily_limit' };
    }
  }

  const conditionResult = evaluateConditions(definition.conditions, normalized);
  const inputSnapshot = publicContext(normalized);

  const execution = await prisma.automationExecution.create({
    data: {
      workflowId: workflow.id,
      userId: workflow.userId,
      trigger: trigger || definition.trigger.type,
      status: 'running',
      input: inputSnapshot,
      actions: [],
      testMode,
      startedAt: new Date(),
    },
  });

  if (!testMode && !conditionResult.matched) {
    const updated = await prisma.automationExecution.update({
      where: { id: execution.id },
      data: {
        status: 'skipped',
        actions: [{ type: 'conditions', status: 'not_matched', detail: 'Conditions were not met', rules: conditionResult.rules }],
        finishedAt: new Date(),
      },
    });
    return { status: 'skipped', executionId: updated.id, execution: { ...updated, workflow: { name: workflow.name } }, conditions: conditionResult };
  }

  const actionResults = [];
  let firstError = null;
  for (let i = 0; i < definition.actions.length; i += 1) {
    const action = definition.actions[i];
    try {
      const result = await runAction({
        action, workflow, ctx: normalized, executionId: execution.id, userId: workflow.userId, testMode, actionIndex: i,
      });
      actionResults.push(result);
    } catch (err) {
      const message = err instanceof AppError ? err.message : String(err?.message || 'Action failed').slice(0, 300);
      actionResults.push({ type: action.type, status: 'failed', detail: message });
      if (!firstError) firstError = message;
      logger.warn({ workflowId: workflow.id, executionId: execution.id, action: action.type, err: message }, 'workflow action failed');
    }
  }

  const anyFailed = actionResults.some((r) => r.status === 'failed');
  const status = anyFailed ? 'failed' : 'success';
  const updated = await prisma.automationExecution.update({
    where: { id: execution.id },
    data: {
      status,
      actions: actionResults,
      error: firstError,
      finishedAt: new Date(),
    },
  });
  if (!testMode) {
    await prisma.automationWorkflow.update({ where: { id: workflow.id }, data: { lastRunAt: new Date() } }).catch(() => {});
  }
  await writeAudit({
    userId: workflow.userId,
    action: testMode ? 'automation.tested' : 'automation.executed',
    resourceType: 'automation_execution',
    resourceId: execution.id,
    metadata: { workflowId: workflow.id, trigger: trigger || definition.trigger.type, status, testMode, actions: actionResults.map((r) => ({ type: r.type, status: r.status })) },
  });
  return {
    status,
    executionId: updated.id,
    execution: { ...updated, workflow: { name: workflow.name } },
    conditions: conditionResult,
    testMode,
  };
}

/** Find active workflows matching a trigger and enqueue execution jobs. */
export async function emitTrigger(userId, triggerType, context = {}) {
  try {
    const workflows = await prisma.automationWorkflow.findMany({
      where: {
        userId,
        status: 'active',
        definitionJson: { path: ['trigger', 'type'], equals: triggerType },
      },
      select: { id: true, definitionJson: true },
    });
    const queued = [];
    let matched = 0;
    for (const wf of workflows) {
      // Cheap pre-filter for message triggers so we don't enqueue unrelated workflows.
      const config = wf.definitionJson?.trigger?.config || {};
      if (triggerType === 'new_gmail_message') {
        if (config.accountId && config.accountId !== context.accountId) continue;
        if (config.from && !lower(context.senderEmail).includes(lower(config.from))) continue;
        if (config.subjectContains && !lower(context.subject).includes(lower(config.subjectContains))) continue;
      }
      matched += 1;
      const job = await enqueue(
        QUEUE_NAMES.AUTOMATION,
        'execute-workflow',
        { workflowId: wf.id, trigger: triggerType, rawContext: context, testMode: false },
        { jobId: `automation-${wf.id}-${Date.now()}-${Math.floor(Math.random() * 10000)}`, attempts: 2, backoff: { type: 'exponential', delay: 5000 } },
      );
      if (job) queued.push(wf.id);
    }
    return { matched, queued: queued.length };
  } catch (err) {
    logger.warn({ err: err.message, triggerType }, 'emitTrigger failed');
    return { matched: 0, queued: 0, error: err.message };
  }
}

/** Hook called by the Gmail sync worker for newly arrived inbound messages. */
export async function onInboundMessages(account, newInbound = []) {
  if (!newInbound.length) return;
  // 1) Stop follow-up sequences when the contact replies.
  try {
    const { stopEnrollmentsOnReply } = await import('../followups/followups.service.js');
    await stopEnrollmentsOnReply(account, newInbound.map((item) => item.message));
  } catch (err) {
    logger.warn({ err: err.message }, 'follow-up reply detection failed');
  }
  // 2) Trigger automation workflows.
  for (const item of newInbound) {
    const m = item.message;
    await emitTrigger(account.userId, 'new_gmail_message', {
      messageId: m.id,
      threadId: m.threadId,
      accountId: account.id,
      senderEmail: m.senderEmail,
      senderName: m.senderName || '',
      subject: m.subject,
      body: m.bodyText || m.snippet || '',
      snippet: m.snippet || '',
      hasAttachment: Boolean(m.attachments?.length),
      labels: (m.labelLinks || []).map((l) => l.label?.name).filter(Boolean),
    });
  }
}

/** Called by the manual run endpoint. */
export async function runWorkflowManually(userId, workflowId, sampleContext = {}, req = null) {
  const workflow = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!workflow) throw notFound('Workflow');
  if (workflow.status !== 'active') throw conflict('Activate the workflow before running it manually.', 'WORKFLOW_NOT_ACTIVE');
  const runContext = { ...sampleContext };
  if (runContext.messageId) {
    const message = await prisma.emailMessage.findFirst({ where: { id: runContext.messageId, connectedAccount: { userId } } });
    if (!message) throw badRequest('The sample message was not found in your mailbox', 'MESSAGE_NOT_FOUND');
  }
  const result = await executeWorkflow(workflowId, {
    trigger: 'manual_run',
    rawContext: runContext,
    testMode: false,
    ignoreTriggerConfig: true,
    userId,
  });
  await writeAudit({
    userId,
    action: 'automation.manual_run',
    resourceType: 'automation_workflow',
    resourceId: workflowId,
    metadata: { executionId: result.executionId, status: result.status },
    ipAddress: req?.ip || null,
  });
  return result;
}

export async function retryExecution(userId, workflowId, executionId, req = null) {
  const workflow = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId } });
  if (!workflow) throw notFound('Workflow');
  const original = await prisma.automationExecution.findFirst({ where: { id: executionId, workflowId, userId } });
  if (!original) throw notFound('Execution');
  if (original.status === 'running') throw conflict('This execution is still running.', 'EXECUTION_RUNNING');
  if (!original.testMode && workflow.status !== 'active') throw conflict('Activate the workflow before retrying executions.', 'WORKFLOW_NOT_ACTIVE');
  const result = await executeWorkflow(workflowId, {
    trigger: original.trigger,
    rawContext: original.input || {},
    testMode: original.testMode,
    ignoreTriggerConfig: true,
    userId,
  });
  await writeAudit({
    userId,
    action: 'automation.execution_retried',
    resourceType: 'automation_execution',
    resourceId: result.executionId || executionId,
    metadata: { originalExecutionId: executionId, workflowId, status: result.status },
    ipAddress: req?.ip || null,
  });
  return result;
}

export function mapExecution(e) {
  return {
    id: e.id,
    workflowId: e.workflowId,
    workflowName: e.workflow?.name,
    trigger: e.trigger,
    status: e.status,
    input: e.input,
    actions: e.actions || [],
    error: e.error,
    testMode: e.testMode,
    startedAt: e.startedAt,
    finishedAt: e.finishedAt,
    durationMs: e.finishedAt ? new Date(e.finishedAt).getTime() - new Date(e.startedAt).getTime() : null,
  };
}

export async function listExecutions(userId, workflowId, query = {}) {
  const page = Number(query.page) || 1;
  const limit = Math.min(100, Number(query.limit) || 20);
  const workflow = await prisma.automationWorkflow.findFirst({ where: { id: workflowId, userId }, select: { id: true } });
  if (!workflow) throw notFound('Workflow');
  const where = { workflowId, userId };
  const [total, rows] = await Promise.all([
    prisma.automationExecution.count({ where }),
    prisma.automationExecution.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      ...skipTake(page, limit),
      include: { workflow: { select: { name: true } } },
    }),
  ]);
  return { items: rows.map(mapExecution), pagination: buildPagination(page, limit, total) };
}

/** Global execution log for the Activity History page. */
export async function listAllExecutions(userId, query = {}) {
  const page = Number(query.page) || 1;
  const limit = Math.min(100, Number(query.limit) || 20);
  const where = { userId, ...(query.status ? { status: query.status } : {}) };
  const [total, rows] = await Promise.all([
    prisma.automationExecution.count({ where }),
    prisma.automationExecution.findMany({
      where,
      orderBy: { startedAt: 'desc' },
      ...skipTake(page, limit),
      include: { workflow: { select: { name: true } } },
    }),
  ]);
  return { items: rows.map(mapExecution), pagination: buildPagination(page, limit, total) };
}

/**
 * Periodic reconciler for "no reply after" workflows.
 * Finds sent messages older than the configured wait period with no inbound reply in the
 * same thread and no prior execution for that message, then runs the workflow.
 */
export async function reconcileNoReplyWorkflows({ now = new Date() } = {}) {
  const workflows = await prisma.automationWorkflow.findMany({
    where: { status: 'active', definitionJson: { path: ['trigger', 'type'], equals: 'no_reply_after' } },
    take: 50,
  });
  let triggered = 0;
  for (const workflow of workflows) {
    const minutes = Math.max(1, Number(workflow.definitionJson?.trigger?.config?.minutes) || 1440);
    const cutoff = new Date(now.getTime() - minutes * 60_000);
    const earliest = new Date(now.getTime() - 14 * 24 * 60 * 60_000);
    const recentExecutions = await prisma.automationExecution.findMany({
      where: { workflowId: workflow.id, startedAt: { gte: earliest }, status: { in: ['running', 'success', 'failed', 'skipped'] } },
      select: { input: true },
      orderBy: { startedAt: 'desc' },
      take: 1000,
    });
    const handled = new Set(recentExecutions.map((e) => e.input?.messageId).filter(Boolean));
    const sent = await prisma.emailMessage.findMany({
      where: {
        connectedAccount: { userId: workflow.userId, status: 'connected' },
        folder: 'sent',
        receivedAt: { gte: earliest, lte: cutoff },
      },
      orderBy: { receivedAt: 'desc' },
      take: 50,
    });
    for (const message of sent) {
      if (handled.has(message.id)) continue;
      const reply = await prisma.emailMessage.findFirst({
        where: {
          threadId: message.threadId,
          direction: 'inbound',
          receivedAt: { gt: message.receivedAt },
          isTrashed: false,
        },
        select: { id: true },
      });
      if (reply) continue;
      const recipients = Array.isArray(message.recipients?.to) ? message.recipients.to : [];
      const job = await enqueue(
        QUEUE_NAMES.AUTOMATION,
        'execute-workflow',
        {
          workflowId: workflow.id,
          trigger: 'no_reply_after',
          rawContext: {
            messageId: message.id,
            threadId: message.threadId,
            accountId: message.connectedAccountId,
            senderEmail: message.senderEmail,
            senderName: message.senderName || '',
            subject: message.subject,
            body: message.bodyText || message.snippet || '',
            labels: ['no_reply_after'],
            to: recipients,
            noReply: true,
          },
          testMode: false,
        },
        { jobId: `automation-noreply-${workflow.id}-${message.id}`, attempts: 2 },
      );
      if (job) triggered += 1;
    }
  }
  return { workflowsChecked: workflows.length, triggered };
}

export { AppError };
