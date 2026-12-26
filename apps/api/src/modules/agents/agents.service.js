import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { z } from 'zod';
import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest, conflict, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { sanitizeEmailHtml, stripHtml, textToHtml, escapeHtml } from '../../utils/html.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { AGENT_TYPES, AI_CATEGORIES, AI_TONES, MERGE_FIELDS } from '@automail/shared';
import {
  inboxInsightPrompt, replyPrompt, followupAssistantPrompt, workflowAssistantPrompt,
  campaignAssistantPrompt,
} from '@automail/prompts';
import { callAiJson } from '../ai/ai.service.js';
import { createDraft } from '../emails/email.service.js';
import { createTemplate } from '../templates/templates.service.js';
import { createWorkflow } from '../automations/automation.service.js';
import { createSequence } from '../followups/followups.service.js';
import { createCampaign } from '../campaigns/campaigns.service.js';
import { findContactsByFilters } from '../contacts/contacts.service.js';
import { getOwnedAccount } from '../gmail/accounts.service.js';

// ─── Constants & small helpers ───────────────────────────────────────────────

const TRIGGER_TYPES = ['new_gmail_message', 'schedule_reached', 'contact_created', 'manual_run', 'no_reply_after'];
const RULE_FIELDS = ['sender', 'sender_domain', 'subject', 'body', 'label', 'has_attachment', 'contact_tag', 'contact_email', 'contact_company', 'name'];
const RULE_OPERATORS = ['contains', 'not_contains', 'equals', 'ends_with', 'starts_with', 'exists', 'not_exists', 'greater_than'];
const ACTION_TYPES = ['apply_label', 'create_draft', 'generate_summary', 'create_reminder', 'notify_user', 'send_approved_message'];
const AGENT_TYPE_VALUES = AGENT_TYPES.map((t) => t.value);
const ALLOWED_MERGE = new Set(MERGE_FIELDS);
const MERGE_TOKEN = /\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g;

function clip(value, max = 300) {
  return String(value ?? '').slice(0, max);
}

function clampInt(value, min, max, fallback) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function nowIso() {
  return new Date().toISOString();
}

/** Remove merge tokens that are not on the allow-list so templates always validate. */
function cleanMergeTokens(text) {
  return String(text ?? '').replace(MERGE_TOKEN, (full, key) => (ALLOWED_MERGE.has(key) ? `{{${key}}}` : ''));
}

/** Sanitize AI-produced HTML, strip unknown merge tokens, and guarantee both HTML and text. */
function normalizeRich({ subject, bodyText, bodyHtml }, { fallbackSubject = '', fallbackText = '' } = {}) {
  const cleanHtml = sanitizeEmailHtml(cleanMergeTokens(bodyHtml || ''));
  let text = cleanMergeTokens(bodyText || '').trim();
  if (!text) text = stripHtml(cleanHtml);
  if (!text) text = fallbackText;
  const html = cleanHtml || textToHtml(text);
  let cleanSubject = cleanMergeTokens(subject || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  if (!cleanSubject) cleanSubject = fallbackSubject;
  return { subject: cleanSubject, bodyText: text, bodyHtml: html };
}

function cleanPlain(text) {
  return cleanMergeTokens(text || '').replace(/<\/?untrusted_[a-z_]+>/gi, '').trim();
}

/** Serialize conversations for the prompt (content is wrapped as untrusted by the prompt builder). */
function formatThreadMessage(m) {
  const recipients = m.recipients || {};
  const date = new Date(m.receivedAt).toUTCString();
  const body = String(m.bodyText || m.snippet || '').slice(0, 2200);
  return [
    `From: ${m.senderName ? `${m.senderName} ` : ''}<${m.senderEmail}>`,
    `To: ${(recipients.to || []).join(', ')}`,
    `Date: ${date}`,
    `Subject: ${m.subject}`,
    '',
    body,
  ].join('\n');
}

function firstNameOf(name, email) {
  const raw = String(name || '').trim();
  if (raw) return raw.split(/\s+/)[0];
  const local = String(email || '').split('@')[0] || '';
  if (!local) return '';
  const cleaned = local.replace(/[._-]+/g, ' ').trim().split(/\s+/)[0] || '';
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : '';
}

// ─── Zod schemas for AI output ───────────────────────────────────────────────

const inboxInsightSchema = z.object({
  headline: z.string().min(1).max(300),
  overview: z.string().min(1).max(3000),
  priorities: z.array(z.object({
    messageId: z.string().max(80),
    subject: z.string().max(300).optional().default(''),
    from: z.string().max(200).optional().default(''),
    priority: z.enum(['urgent', 'high', 'normal', 'low']),
    category: z.enum(AI_CATEGORIES),
    reason: z.string().max(500).optional().default(''),
  })).max(12).optional().default([]),
  suggestedActions: z.array(z.object({
    title: z.string().min(1).max(200),
    detail: z.string().max(600).optional().default(''),
  })).max(10).optional().default([]),
  replyNeededCount: z.coerce.number().int().min(0).max(1000).optional(),
});

const replyAiSchema = z.object({
  subject: z.string().max(500).optional().default(''),
  bodyText: z.string().min(1).max(50000),
  bodyHtml: z.string().max(120000).optional().default(''),
  reasoning: z.string().max(1000).optional().default(''),
});

const followupAiSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(400).optional().default(''),
  suggestedDraftFirst: z.boolean().optional().default(true),
  steps: z.array(z.object({
    stepOrder: z.coerce.number().int().min(1).max(10).optional(),
    delayMinutes: z.coerce.number().int().min(0).max(525600),
    purpose: z.string().max(300).optional().default(''),
    subject: z.string().max(300),
    bodyText: z.string().max(50000),
    bodyHtml: z.string().max(120000).optional().default(''),
  })).min(1).max(8),
});

const workflowAiSchema = z.object({
  name: z.string().min(1).max(120),
  description: z.string().max(500).optional().default(''),
  definition: z.object({
    trigger: z.object({
      type: z.string().max(40),
      config: z.record(z.any()).optional().default({}),
    }),
    conditions: z.object({
      operator: z.string().max(10).optional().default('all'),
      rules: z.array(z.object({
        field: z.string().max(40),
        operator: z.string().max(40),
        value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().default(''),
      })).max(20).optional().default([]),
    }).optional().default({ operator: 'all', rules: [] }),
    actions: z.array(z.object({
      type: z.string().max(40),
      config: z.record(z.any()).optional().default({}),
    })).min(1).max(8),
  }),
});

const campaignAiSchema = z.object({
  name: z.string().min(1).max(120),
  subject: z.string().max(300),
  bodyText: z.string().max(50000),
  bodyHtml: z.string().max(120000).optional().default(''),
  summary: z.string().max(600).optional().default(''),
});

// ─── Heuristic fallbacks (used only when GROQ_API_KEY is absent + demo fallback enabled) ──

const RE_PROMO = /\b(unsubscribe|newsletter|webinar|promo|promotion|discount|coupon|voucher|%\s?off|sale\b|offer ends|limited time|weekly brief|course)\b/i;
const RE_URGENT = /\b(urgent|asap|immediately|final notice|overdue|action required|expires today|last chance|past due)\b/i;
const RE_HIGH = /\b(interview|invitation|invite|renewal|proposal|invoice|application|placement|confirm|deadline|respond|reply|feedback|collaborat|contract|offer|drive|roster|schedule|call|meeting)\b/i;
const RE_REQUEST = /\b(please|could you|would you|can you|let me know|confirm|share|send over|review|reply)\b/i;
const RE_FINANCE = /\b(invoice|payment|billing|due|receipt|refund|subscription|retainer)\b/i;
const RE_APPLICATION = /\b(interview|internship|application|placement|hiring|recruit|job|role|career|resume)\b/i;
const RE_WORK = /\b(project|meeting|client|proposal|contract|renewal|deadline|deliverable|feedback|collaborat|retainer|scope|portfolio)\b/i;
const RE_PERSONAL = /\b(birthday|family|dinner|weekend|vacation|holiday)\b/i;

function classifyCategory(text) {
  if (RE_PROMO.test(text) && !/\b(invoice|receipt|payment due)\b/i.test(text)) return 'promotion';
  if (RE_FINANCE.test(text)) return 'finance';
  if (RE_APPLICATION.test(text)) return 'application';
  if (RE_WORK.test(text)) return 'work';
  if (RE_PERSONAL.test(text)) return 'personal';
  return 'other';
}

function scoreMessage(m) {
  const text = `${m.subject || ''}\n${m.snippet || ''}`;
  const category = classifyCategory(text);
  const urgentMatch = text.match(RE_URGENT);
  let score = 0;
  if (m.unread) score += 1;
  if (m.starred) score += 2;
  if (m.important) score += 2;
  if (m.hasAttachment) score += 1;
  if (urgentMatch) score += 6;
  if (RE_HIGH.test(text)) score += 2;
  if (category === 'finance') score += 2;
  if (category === 'application' && (RE_HIGH.test(text) || RE_REQUEST.test(text))) score += 2;
  if (category === 'work' && RE_REQUEST.test(text)) score += 2;
  if (category === 'promotion') score -= 3;
  if (!m.unread && !m.starred && !m.important) score -= 1;
  let priority = 'low';
  if (urgentMatch || score >= 11) priority = 'urgent';
  else if (score >= 5) priority = 'high';
  else if (score >= 1) priority = 'normal';
  return { category, priority, score, urgentMatch };
}

function priorityReason(m, category, priority, urgentMatch) {
  if (urgentMatch) return `Time-sensitive wording ("${urgentMatch[0]}") needs quick attention.`;
  if (priority === 'high') {
    if (category === 'application') return m.hasAttachment ? 'Application or interview update with an attachment — likely needs a reply.' : 'Interview or placement update that likely needs a reply.';
    if (category === 'finance') return m.hasAttachment ? 'Invoice or payment email with an attachment and a due date.' : 'Invoice or payment email that needs review.';
    if (category === 'work') return 'Client or project request that needs a decision or reply.';
    return 'Unread message flagged as important.';
  }
  if (priority === 'normal') {
    if (category === 'application') return 'Application-related update; no immediate deadline detected.';
    if (category === 'work') return 'Project or client update — reply if relevant.';
    return 'Informational message; reply when convenient.';
  }
  if (category === 'promotion') return 'Promotional or newsletter content with no action needed.';
  return 'Low urgency; safe to read later.';
}

function inboxHeuristic(ctx) {
  const messages = ctx.messages || [];
  const stats = ctx.stats || { unread: 0, inboxTotal: 0 };
  if (!messages.length) {
    return {
      headline: 'Nothing to analyze yet',
      overview: 'There are no inbox messages to review right now. Sync your Gmail account or check again when new mail arrives.',
      priorities: [],
      suggestedActions: [{ title: 'Relax — your inbox is clear', detail: 'No messages were found in the inbox folder.' }],
      replyNeededCount: 0,
    };
  }
  const scored = messages
    .map((m) => ({ m, ...scoreMessage(m) }))
    .sort((a, b) => b.score - a.score || new Date(b.m.receivedAt) - new Date(a.m.receivedAt));
  const top = scored.slice(0, 6);
  const priorities = top.map(({ m, category, priority, urgentMatch }) => ({
    messageId: m.id,
    subject: m.subject || '(no subject)',
    from: m.senderName || m.senderEmail || 'Unknown sender',
    priority,
    category,
    reason: priorityReason(m, category, priority, urgentMatch),
  }));
  const highCount = priorities.filter((p) => p.priority === 'high' || p.priority === 'urgent').length;
  const urgentCount = priorities.filter((p) => p.priority === 'urgent').length;
  const lowPromo = scored.filter((s) => s.category === 'promotion' && s.priority === 'low').length;
  const headline = highCount
    ? `${stats.unread} unread · ${highCount} high-priority ${highCount === 1 ? 'message' : 'messages'}${urgentCount ? ` (${urgentCount} urgent)` : ''}`
    : `Inbox under control · ${stats.unread} unread of ${stats.inboxTotal}`;
  const topSubjects = priorities.slice(0, 3).map((p) => `"${p.subject}" from ${p.from}`).join('; ');
  const overview = `You have ${stats.unread} unread of ${stats.inboxTotal} inbox messages. ${highCount ? `Start with ${topSubjects}.` : 'Nothing looks urgent right now.'}`;

  const actions = [];
  for (const p of priorities.filter((x) => x.priority === 'urgent' || x.priority === 'high').slice(0, 3)) {
    const m = messages.find((x) => x.id === p.messageId);
    let title;
    if (p.category === 'application' && /interview|invitation|invite/i.test(m?.subject || '')) title = `Reply to ${p.from} with your availability`;
    else if (p.category === 'finance') title = `Review ${m?.hasAttachment ? 'the attached invoice' : 'this payment email'} from ${p.from}`;
    else if (/renewal|proposal/i.test(m?.subject || '')) title = `Prepare a response to ${p.from}'s renewal request`;
    else title = `Reply to ${p.from} — ${m?.subject || 'your message'}`;
    actions.push({ title: clip(title, 160), detail: p.reason });
  }
  if (lowPromo > 0) {
    actions.push({
      title: `Archive ${lowPromo} low-priority promotional ${lowPromo === 1 ? 'email' : 'emails'}`,
      detail: 'Newsletters and offers can wait — clearing them keeps your inbox focused.',
    });
  }
  if (messages.some((m) => m.hasAttachment && (m.important || m.starred))) {
    actions.push({ title: 'Open attachments on starred or important emails', detail: 'Important messages with attachments usually contain role details, invoices or briefs.' });
  }
  if (!actions.length) {
    actions.push({ title: 'Catch up on unread mail', detail: 'No urgent items detected — reply to messages in order of arrival when you have a moment.' });
  }
  return { headline, overview, priorities, suggestedActions: actions.slice(0, 5), replyNeededCount: highCount };
}

const REPLY_THEME_LINES = {
  interview: [
    "Thank you for the invitation and for sharing the details about the role. I'm very interested and would be glad to join a first-round conversation.",
    "I'm available for a 45-minute call on [day, time window] or [alternative day, time window]. If another slot works better for your team, I'm happy to adjust — I can also share my updated portfolio ahead of the call.",
    'Looking forward to speaking with you.',
  ],
  invoice: [
    "Thanks for sending this over. I've received the invoice and will review the details with our accounts team.",
    "If you need any reference or documentation from my side to process it smoothly, just let me know. I'll confirm as soon as the payment has been arranged.",
  ],
  renewal: [
    "Thanks for reaching out about continuing our work together — I'd be glad to keep the momentum going into the next quarter.",
    "The expanded scope sounds workable. I'll put together a revised proposal and share it before our call.",
    "The proposed time works for me; if anything changes on your side, feel free to suggest another slot.",
  ],
  collaboration: [
    'Thanks so much for the thoughtful feedback — really glad the case studies resonated, and I appreciate the suggestion about making outcomes more prominent.',
    "I'd love to chat about a freelance collaboration. I'm free [day, time window] or [alternative day, time window] — let me know what suits you.",
  ],
  application: [
    'Thank you for the update on my application — I appreciate you taking the time to keep me posted.',
    "I'm still very interested in the opportunity and happy to share any additional materials, such as updated portfolio or GitHub links, if that would be helpful for the review.",
  ],
  general: [
    "Thank you for your email — I've read through your note and wanted to get back to you promptly.",
    "I'd be glad to help with this. I'll follow up shortly with the details you need; in the meantime, let me know if there's anything else I should keep in mind.",
  ],
  reschedule: [
    'Thank you for thinking of me and for the kind invitation.',
    "Unfortunately I won't be able to make the suggested timing. I'd still love to connect — would [alternative day, time window] or [another option] work instead?",
    'Apologies for any inconvenience, and thank you for understanding.',
  ],
};

function detectReplyTheme(text) {
  const t = String(text || '').toLowerCase();
  if (/\b(interview|invitation|invite|hiring|first-round)\b/.test(t)) return 'interview';
  if (/\b(invoice|payment|billing|receipt|amount due)\b/.test(t)) return 'invoice';
  if (/\b(renewal|contract|retainer)\b/.test(t)) return 'renewal';
  if (/\b(feedback|collaborat|freelance|portfolio)\b/.test(t)) return 'collaboration';
  if (/\b(internship|application|placement|resume)\b/.test(t)) return 'application';
  return 'general';
}

function replyHeuristic({ reply, goal }) {
  const theme = detectReplyTheme(`${reply.subject} ${reply.lastBody}`);
  const g = String(goal || '').toLowerCase();
  const reschedule = /\b(decline|unable|can'?t|cannot|not available|reschedul|another (time|day|slot)|different time)\b/.test(g);
  const lines = reschedule ? REPLY_THEME_LINES.reschedule : REPLY_THEME_LINES[theme];
  const firstName = firstNameOf(reply.recipientName, reply.recipientEmail);
  const signOff = theme === 'collaboration' ? 'Best,\n[Your name]' : 'Best regards,\n[Your name]';
  const bodyText = `${firstName ? `Hi ${firstName},` : 'Hello,'}\n\n${lines.join('\n\n')}\n\n${signOff}`;
  const base = String(reply.subject || '').replace(/^\s*((re|fwd?):\s*)+/i, '').trim();
  const subject = `Re: ${base || '(no subject)'}`.slice(0, 400);
  return {
    subject,
    bodyText,
    bodyHtml: textToHtml(bodyText),
    reasoning: `Local demo heuristic (${reschedule ? 'reschedule' : theme} tone). Review the suggested timing and any commitments before approving.`,
  };
}

function followupHeuristic({ goal, contact }) {
  const g = String(goal || '').trim().replace(/\s+/g, ' ');
  const who = contact?.name ? contact.name.split(/\s+/)[0] : '';
  const steps = [
    {
      delayMinutes: 2880,
      purpose: 'Gentle nudge referencing the previous note',
      subject: 'Following up on my previous note',
      bodyText: 'Hi {{first_name}},\n\nI wanted to gently follow up on my previous email. I know things get busy — if now isn\'t the right time, just let me know and I\'ll circle back later.\n\nBest regards,\n[Your name]',
    },
    {
      delayMinutes: 5760,
      purpose: 'Add value with a helpful offer instead of asking again',
      subject: 'One more thought for you',
      bodyText: 'Hi {{first_name}},\n\nI thought I\'d share one more angle that might be useful: I\'m happy to send over a short summary or a couple of relevant examples for what you\'re working on. Would that be helpful?\n\nBest regards,\n[Your name]',
    },
    {
      delayMinutes: 10080,
      purpose: 'Polite closing note that leaves the door open',
      subject: 'Should I close the loop?',
      bodyText: 'Hi {{first_name}},\n\nI don\'t want to clutter your inbox, so this is my last note for now. If the timing is better later, just reply to this email and I\'ll pick the conversation back up.\n\nWarm regards,\n[Your name]',
    },
  ].map((s, i) => ({
    stepOrder: i + 1,
    delayMinutes: s.delayMinutes,
    purpose: s.purpose,
    subject: s.subject,
    bodyText: s.bodyText,
    bodyHtml: textToHtml(s.bodyText),
  }));
  return {
    name: contact?.name ? `Follow-up with ${contact.name}`.slice(0, 100) : (g ? `Follow-up: ${g.slice(0, 70)}` : 'Polite follow-up sequence'),
    description: `Three-step, low-pressure follow-up sequence${g ? ` for: "${g.slice(0, 120)}"` : ''}${who ? ` (contact: ${who})` : ''}. Draft-first so you can review each message before it is sent.`,
    suggestedDraftFirst: true,
    steps,
  };
}

function workflowHeuristic({ goal, ctx }) {
  const g = String(goal || '').trim().replace(/\s+/g, ' ');
  const lower = g.toLowerCase();
  const nameFrom = (prefix) => `${prefix}: ${g.slice(0, 70)}${g.length > 70 ? '…' : ''}`.slice(0, 120).trim();
  const description = `Generated from your goal: "${g.slice(0, 240)}". Review the trigger, conditions and actions, then activate when you are ready.`;

  // 1) No-reply / follow-up after a delay
  if (/(no reply|no response|not replied|hasn'?t replied|hasn'?t responded|didn'?t reply|didn'?t respond|unanswered|if i don'?t (get|hear)|without a reply)/.test(lower)) {
    let minutes = 2880;
    const dayMatch = lower.match(/(\d+)\s*day/);
    const hourMatch = lower.match(/(\d+)\s*hour/);
    const weekMatch = lower.match(/(\d+)\s*week/);
    if (dayMatch) minutes = clampInt(Number(dayMatch[1]) * 24 * 60, 1, 43200, 2880);
    else if (hourMatch) minutes = clampInt(Number(hourMatch[1]) * 60, 1, 43200, 1440);
    else if (weekMatch) minutes = clampInt(Number(weekMatch[1]) * 7 * 24 * 60, 1, 43200, 10080);
    return {
      name: nameFrom('No-reply follow-up'),
      description,
      definition: {
        trigger: { type: 'no_reply_after', config: { minutes } },
        conditions: { operator: 'all', rules: [] },
        actions: [
          { type: 'create_reminder', config: { title: 'No reply yet — follow up', message: '{{subject}} has not received a reply. Send a short, friendly follow-up.' } },
          { type: 'create_draft', config: { mode: 'ai', tone: 'friendly', instruction: 'Write a brief, low-pressure follow-up to my previous email. Reference the topic naturally and suggest a simple next step without pressure.' } },
        ],
      },
    };
  }

  // 2) New contact welcome
  if (/(new contact|contact (is )?added|contact created|new lead|new subscriber|welcome (new )?(contact|lead|subscriber)|onboard)/.test(lower)) {
    return {
      name: nameFrom('Welcome new contact'),
      description,
      definition: {
        trigger: { type: 'contact_created', config: {} },
        conditions: { operator: 'all', rules: [] },
        actions: [
          { type: 'notify_user', config: { title: 'New contact added', message: '{{name}} ({{email}}) was added to your contacts.' } },
          { type: 'create_draft', config: { mode: 'ai', tone: 'friendly', instruction: 'Write a short, warm welcome email to this new contact. Keep it under 120 words and suggest a simple next step.' } },
        ],
      },
    };
  }

  // 3) Finance / invoices
  if (/(invoice|payment|billing|receipt|overdue|finance|paid)/.test(lower)) {
    return {
      name: nameFrom('Invoice triage'),
      description,
      definition: {
        trigger: { type: 'new_gmail_message', config: {} },
        conditions: {
          operator: 'any',
          rules: [
            { field: 'subject', operator: 'contains', value: 'invoice' },
            { field: 'body', operator: 'contains', value: 'invoice' },
            { field: 'subject', operator: 'contains', value: 'payment' },
          ],
        },
        actions: [
          { type: 'apply_label', config: { labelName: 'Finance' } },
          { type: 'generate_summary', config: { maxPoints: 4 } },
          { type: 'create_reminder', config: { title: 'Review invoice email from {{sender}}', message: '{{subject}} — {{preview}}' } },
        ],
      },
    };
  }

  // 4) Recruiting / placement
  if (/(interview|recruit|hiring|candidate|job application|placement|internship|resume|job offer)/.test(lower)) {
    return {
      name: nameFrom('Placement email assistant'),
      description,
      definition: {
        trigger: { type: 'new_gmail_message', config: {} },
        conditions: {
          operator: 'any',
          rules: [
            { field: 'subject', operator: 'contains', value: 'interview' },
            { field: 'subject', operator: 'contains', value: 'application' },
            { field: 'subject', operator: 'contains', value: 'invitation' },
          ],
        },
        actions: [
          { type: 'apply_label', config: { labelName: 'Placement' } },
          { type: 'generate_summary', config: { maxPoints: 4 } },
          { type: 'create_draft', config: { mode: 'ai', tone: 'professional', instruction: 'Draft a polite reply: thank the sender, express interest, and propose two concrete time windows for a conversation. Ask for any missing details.' } },
          { type: 'notify_user', config: { title: 'Placement reply draft ready', message: 'A draft reply to {{sender}} is waiting in Drafts.' } },
        ],
      },
    };
  }

  // 5) Clients / projects
  if (/(client|customer|renewal|proposal|contract|collaborat|project)/.test(lower)) {
    return {
      name: nameFrom('Client mail assistant'),
      description,
      definition: {
        trigger: { type: 'new_gmail_message', config: {} },
        conditions: {
          operator: 'any',
          rules: [
            { field: 'subject', operator: 'contains', value: 'proposal' },
            { field: 'subject', operator: 'contains', value: 'renewal' },
            { field: 'subject', operator: 'contains', value: 'feedback' },
            { field: 'subject', operator: 'contains', value: 'project' },
          ],
        },
        actions: [
          { type: 'apply_label', config: { labelName: 'Clients' } },
          { type: 'generate_summary', config: { maxPoints: 5 } },
          { type: 'create_reminder', config: { title: 'Respond to {{sender}}', message: '{{subject}} — {{preview}}' } },
        ],
      },
    };
  }

  // 6) Default: triage everything with a summary + notification
  return {
    name: nameFrom('Smart inbox triage'),
    description,
    definition: {
      trigger: { type: 'new_gmail_message', config: {} },
      conditions: { operator: 'all', rules: [] },
      actions: [
        { type: 'generate_summary', config: { maxPoints: 4 } },
        { type: 'notify_user', config: { title: 'New email: {{subject}}', message: 'From {{sender}} — {{preview}}' } },
      ],
    },
  };
}

function campaignHeuristicTextAndSubject(lower) {
  if (/(launch|new feature|release|announc|introduc)/.test(lower)) {
    return {
      subject: '{{first_name}}, meet what we just launched',
      intro: 'We have been quietly building something new, and today we get to share it with you.',
      bullets: ['What it is and why we built it', 'The feature you will use most', 'How to get started in under five minutes'],
    };
  }
  if (/(offer|discount|sale|deal|promo|% off|save )/.test(lower)) {
    return {
      subject: '{{first_name}}, a special offer just for you',
      intro: 'We are running a limited-time offer for our community, and we wanted you to hear about it first.',
      bullets: ['What is included in the offer', 'Who it is best suited for', 'How to claim it before the deadline'],
    };
  }
  if (/(event|webinar|workshop|meetup|summit|conference|session)/.test(lower)) {
    return {
      subject: "{{first_name}}, you're invited — save your seat",
      intro: 'We are hosting an upcoming session and would love for you to join us.',
      bullets: ['What we will cover in the session', 'Who will be speaking', 'How to reserve your spot'],
    };
  }
  if (/(newsletter|monthly|roundup|digest|update)/.test(lower)) {
    return {
      subject: '{{first_name}}, here is what we shipped this month',
      intro: 'Here is a quick roundup of what we have been working on and what is coming next.',
      bullets: ['Product update: the newest improvements', 'From the blog: one practical guide', 'Community highlight: a story worth your time'],
    };
  }
  return {
    subject: '{{first_name}}, a quick update from us',
    intro: 'We wanted to share a short update and a few things we think you will find useful.',
    bullets: ['A quick recap of what is new', 'One useful tip for you', 'What is coming next'],
  };
}

function campaignHeuristic({ goal, ctx }) {
  const g = String(goal || '').trim().replace(/\s+/g, ' ');
  const lower = g.toLowerCase();
  const { subject, intro, bullets } = campaignHeuristicTextAndSubject(lower);
  const details = g
    ? `${intro} ${/[.!?]$/.test(g) ? g : `${g}.`}`
    : intro;
  const bodyText = [
    'Hi {{first_name}},',
    details,
    bullets.map((b) => `• ${b}`).join('\n'),
    'Thanks for being part of our community — reply anytime with questions or feedback.',
    'Best,\n[Your name]',
  ].join('\n\n');
  const bodyHtml = sanitizeEmailHtml(
    `<p>Hi {{first_name}},</p>` +
      `<p>${escapeHtml(intro)} ${escapeHtml(/[.!?]$/.test(g) ? g : `${g}.`)}</p>` +
      `<ul>${bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join('')}</ul>` +
      `<p>Thanks for being part of our community — reply anytime with questions or feedback.</p>` +
      `<p>Best,<br/>[Your name]</p>`,
  );
  return {
    name: `Campaign: ${g.slice(0, 90) || 'Quick update'}`.slice(0, 110),
    subject,
    bodyText,
    bodyHtml,
    summary: 'Local demo copy drafted from your brief. Personalise the details and review the audience before sending.',
  };
}

// ─── Context gathering (read-only, always scoped to the user) ────────────────

async function loadOwnedMessage(userId, messageId) {
  return prisma.emailMessage.findFirst({
    where: { id: messageId, connectedAccount: { userId } },
    include: {
      connectedAccount: { select: { id: true, email: true, displayName: true, status: true, isDemo: true } },
      thread: { select: { id: true, subject: true } },
    },
  });
}

async function baseContext(userId) {
  const [accounts, templates] = await Promise.all([
    prisma.connectedAccount.findMany({
      where: { userId, status: 'connected' },
      select: { id: true, email: true, displayName: true, isDemo: true },
      orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }],
      take: 5,
    }),
    prisma.emailTemplate.findMany({
      where: { userId, isArchived: false },
      select: { id: true, name: true, subject: true, category: true },
      orderBy: { updatedAt: 'desc' },
      take: 25,
    }),
  ]);
  return { accounts, templates, defaultAccountId: accounts[0]?.id || null };
}

async function gatherInboxContext(userId, inputs) {
  const base = await baseContext(userId);
  const where = { connectedAccount: { userId }, folder: 'inbox', isTrashed: false };
  const include = {
    labelLinks: { include: { label: { select: { name: true } } } },
    attachments: { select: { id: true }, take: 1 },
  };
  const [rows, unread, inboxTotal] = await Promise.all([
    prisma.emailMessage.findMany({ where, orderBy: { receivedAt: 'desc' }, take: 15, include }),
    prisma.emailMessage.count({ where: { ...where, readState: false } }),
    prisma.emailMessage.count({ where }),
  ]);
  let list = rows;
  if (inputs.messageId) {
    const pinned = await prisma.emailMessage.findFirst({
      where: { id: inputs.messageId, connectedAccount: { userId }, isTrashed: false },
      include,
    });
    if (pinned) list = [pinned, ...rows.filter((r) => r.id !== pinned.id)].slice(0, 15);
  }
  const messages = list.map((m) => ({
    id: m.id,
    from: m.senderName ? `${m.senderName} <${m.senderEmail}>` : m.senderEmail,
    senderEmail: m.senderEmail,
    senderName: m.senderName || '',
    subject: m.subject || '',
    snippet: clip(m.snippet || m.bodyText || '', 280),
    receivedAt: m.receivedAt,
    unread: !m.readState,
    starred: m.isStarred,
    important: (m.labelLinks || []).some((l) => l.label?.name === 'IMPORTANT'),
    hasAttachment: (m.attachments || []).length > 0,
    labels: (m.labelLinks || []).map((l) => l.label?.name).filter((n) => n && !['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT', 'SENT', 'DRAFT', 'TRASH'].includes(n)),
  }));
  return {
    ...base,
    messages,
    stats: { unread, inboxTotal },
    summary: `Read ${messages.length} recent inbox message${messages.length === 1 ? '' : 's'} (${unread} unread of ${inboxTotal})`,
  };
}

async function gatherReplyContext(userId, inputs) {
  if (!inputs.messageId) throw badRequest('Choose the email you want to reply to.', 'MESSAGE_REQUIRED');
  const message = await loadOwnedMessage(userId, inputs.messageId);
  if (!message) throw notFound('Email');
  const base = await baseContext(userId);

  const to = message.direction === 'inbound'
    ? message.senderEmail
    : (Array.isArray(message.recipients?.to) ? message.recipients.to[0] : null);
  if (!to) throw badRequest('Could not determine who to reply to for this message.', 'NO_RECIPIENT');

  const recent = await prisma.emailMessage.findMany({
    where: { threadId: message.threadId, isTrashed: false },
    orderBy: { receivedAt: 'desc' },
    take: 8,
    select: { senderName: true, senderEmail: true, recipients: true, subject: true, receivedAt: true, bodyText: true, snippet: true },
  });
  const thread = recent.reverse();
  const threadText = thread.map(formatThreadMessage).join('\n\n---\n\n').slice(0, 12000);

  const contact = await prisma.contact.findFirst({ where: { userId, email: { equals: to, mode: 'insensitive' } } });
  const recipientName = contact?.name || (message.direction === 'inbound' ? message.senderName || '' : '');
  const baseSubject = String(message.subject || '').replace(/^\s*((re|fwd?):\s*)+/i, '').trim();
  const defaultSubject = (`Re: ${baseSubject || '(no subject)'}`).slice(0, 400);
  const tone = AI_TONES.includes(inputs.context?.tone) ? inputs.context.tone : 'professional';

  return {
    ...base,
    reply: {
      messageId: message.id,
      threadId: message.threadId,
      accountId: message.connectedAccountId,
      accountEmail: message.connectedAccount?.email || '',
      to,
      recipientName,
      recipientEmail: to,
      contactId: contact?.id || null,
      defaultSubject,
      tone,
      threadText,
      threadCount: thread.length,
      subject: message.subject || '',
      lastBody: clip(message.bodyText || message.snippet || '', 3500),
      direction: message.direction,
    },
    summary: `Read the "${clip(message.subject || '(no subject)', 80)}" thread (${thread.length} message${thread.length === 1 ? '' : 's'}) and recipient ${to}`,
  };
}

async function gatherFollowupContext(userId, inputs) {
  const base = await baseContext(userId);
  let contact = null;
  if (inputs.contactId) {
    contact = await prisma.contact.findFirst({ where: { id: inputs.contactId, userId } });
    if (!contact) throw notFound('Contact');
  }
  const selectedAccountId = inputs.accountId || base.defaultAccountId;
  if (inputs.accountId) await getOwnedAccount(userId, inputs.accountId, { requireConnected: true });
  return {
    ...base,
    accountId: selectedAccountId,
    contact: contact
      ? { id: contact.id, name: contact.name, email: contact.email, company: contact.company || '', tags: contact.tags || [], consentStatus: contact.consentStatus }
      : null,
    summary: contact
      ? `Read contact ${contact.name || contact.email}${contact.company ? ` (${contact.company})` : ''} and ${base.templates.length} available template${base.templates.length === 1 ? '' : 's'}`
      : `Loaded account and template context (${base.templates.length} templates); no specific contact selected`,
  };
}

async function gatherWorkflowContext(userId, inputs) {
  const base = await baseContext(userId);
  const [labels, groups, workflows] = await Promise.all([
    prisma.emailLabel.findMany({
      where: { connectedAccount: { userId }, type: 'user' },
      select: { name: true },
      distinct: ['name'],
      orderBy: { name: 'asc' },
      take: 40,
    }),
    prisma.contactGroup.findMany({ where: { userId }, select: { id: true, name: true }, take: 20 }),
    prisma.automationWorkflow.findMany({ where: { userId }, select: { name: true }, take: 30 }),
  ]);
  let allowedAccountIds = base.accounts.map((a) => a.id);
  if (inputs.accountId) {
    await getOwnedAccount(userId, inputs.accountId, { requireConnected: true });
    allowedAccountIds = [...new Set([...allowedAccountIds, inputs.accountId])];
  }
  return {
    ...base,
    allowedAccountIds,
    labels: labels.map((l) => l.name),
    templateIds: base.templates.map((t) => t.id),
    groupIds: groups.map((g) => g.id),
    existingWorkflowNames: workflows.map((w) => w.name),
    summary: `Read ${base.accounts.length} connected account${base.accounts.length === 1 ? '' : 's'}, ${labels.length} label${labels.length === 1 ? '' : 's'} and ${base.templates.length} template${base.templates.length === 1 ? '' : 's'}`,
  };
}

async function gatherCampaignContext(userId, inputs) {
  const base = await baseContext(userId);
  if (inputs.accountId) await getOwnedAccount(userId, inputs.accountId, { requireConnected: true });
  const [groups, subscribedCount, totalCount, user] = await Promise.all([
    prisma.contactGroup.findMany({
      where: { userId },
      select: { id: true, name: true, _count: { select: { members: true } } },
      orderBy: { name: 'asc' },
      take: 30,
    }),
    prisma.contact.count({ where: { userId, consentStatus: 'subscribed', suppressionStatus: 'active', archived: false } }),
    prisma.contact.count({ where: { userId, archived: false } }),
    prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
  ]);

  const ownedGroupIds = new Set(groups.map((g) => g.id));
  const requestedGroupIds = Array.isArray(inputs.context?.groupIds) ? inputs.context.groupIds.filter((g) => typeof g === 'string') : [];
  const groupIds = [...new Set(requestedGroupIds.filter((id) => ownedGroupIds.has(id)))].slice(0, 50);

  const requestedContactIds = Array.isArray(inputs.context?.contactIds) ? inputs.context.contactIds.filter((c) => typeof c === 'string') : [];
  let contactIds = [];
  if (requestedContactIds.length) {
    const owned = await prisma.contact.findMany({ where: { userId, id: { in: requestedContactIds.slice(0, 1000) } }, select: { id: true } });
    contactIds = owned.map((c) => c.id);
  }

  let estimatedRecipients = subscribedCount;
  if (groupIds.length || contactIds.length) {
    const matches = await findContactsByFilters(userId, { contactIds, groupIds, includeArchived: false });
    estimatedRecipients = matches.filter((c) => c.consentStatus === 'subscribed' && c.suppressionStatus === 'active').length;
  }
  const accountId = inputs.accountId || base.defaultAccountId;
  const selectedGroups = groups.filter((g) => groupIds.includes(g.id)).map((g) => ({ id: g.id, name: g.name, members: g._count.members }));

  return {
    ...base,
    accountId,
    senderName: user?.name || '',
    groups: groups.map((g) => ({ id: g.id, name: g.name, members: g._count.members })),
    selectedGroups,
    plan: { groupIds, contactIds, estimatedRecipients, subscribedCount, totalCount },
    summary: `Read audience context: ${subscribedCount} subscribed contact${subscribedCount === 1 ? '' : 's'} of ${totalCount} (${estimatedRecipients} estimated recipient${estimatedRecipients === 1 ? '' : 's'} for this campaign)`,
  };
}

async function gatherContext(agentType, userId, inputs) {
  switch (agentType) {
    case 'inbox_analysis': return gatherInboxContext(userId, inputs);
    case 'reply_assistant': return gatherReplyContext(userId, inputs);
    case 'followup_assistant': return gatherFollowupContext(userId, inputs);
    case 'workflow_assistant': return gatherWorkflowContext(userId, inputs);
    case 'campaign_assistant': return gatherCampaignContext(userId, inputs);
    default: throw badRequest('Unsupported agent type', 'INVALID_AGENT_TYPE');
  }
}

// ─── AI generation per agent type ────────────────────────────────────────────

function generationStep(result, detail, startedAt) {
  const demo = result?.demo === true || result?.model === 'demo-local';
  return {
    key: 'generate',
    title: 'Generate with AI',
    tool: 'llm',
    status: 'completed',
    detail,
    model: result?.model || null,
    demo,
    durationMs: Date.now() - startedAt,
    at: nowIso(),
  };
}

async function generateInbox(state) {
  const started = Date.now();
  const ctx = state.context;
  const result = await callAiJson({
    prompt: inboxInsightPrompt({ messages: ctx.messages }),
    schema: inboxInsightSchema,
    fallback: () => inboxHeuristic(ctx),
    maxTokens: 1800,
  });
  return {
    output: { raw: result.data, model: result.model, demo: result.demo },
    model: result.model,
    step: generationStep(result, `${result.demo ? 'Demo heuristic' : `Model ${result.model}`} analysed ${ctx.messages.length} message${ctx.messages.length === 1 ? '' : 's'}`, started),
  };
}

async function generateReply(state) {
  const started = Date.now();
  const { reply } = state.context;
  const result = await callAiJson({
    prompt: replyPrompt({ context: reply.threadText, tone: reply.tone, instruction: state.goal }),
    schema: replyAiSchema,
    fallback: () => replyHeuristic({ reply, goal: state.goal }),
    maxTokens: 1400,
  });
  const demo = result.demo === true || result.model === 'demo-local';
  return {
    output: { raw: result.data, model: result.model, demo },
    model: result.model,
    step: generationStep(result, `${demo ? 'Demo heuristic' : `Model ${result.model}`} drafted a reply (${reply.tone} tone) for ${reply.to}`, started),
  };
}

async function generateFollowup(state) {
  const started = Date.now();
  const ctx = state.context;
  const result = await callAiJson({
    prompt: followupAssistantPrompt({
      goal: state.goal,
      context: {
        contact: ctx.contact,
        availableTemplates: ctx.templates.map((t) => ({ name: t.name, category: t.category })),
      },
    }),
    schema: followupAiSchema,
    fallback: () => followupHeuristic({ goal: state.goal, contact: ctx.contact }),
    maxTokens: 2400,
  });
  const demo = result.demo === true || result.model === 'demo-local';
  return {
    output: { raw: result.data, model: result.model, demo },
    model: result.model,
    step: generationStep(result, `${demo ? 'Demo heuristic' : `Model ${result.model}`} proposed ${result.data.steps.length} follow-up step${result.data.steps.length === 1 ? '' : 's'}`, started),
  };
}

async function generateWorkflow(state) {
  const started = Date.now();
  const ctx = state.context;
  const result = await callAiJson({
    prompt: workflowAssistantPrompt({
      goal: state.goal,
      context: {
        accounts: ctx.accounts.map((a) => ({ id: a.id, email: a.email })),
        labels: ctx.labels,
        templates: ctx.templates.map((t) => t.name),
        existingWorkflows: ctx.existingWorkflowNames,
      },
    }),
    schema: workflowAiSchema,
    fallback: () => workflowHeuristic({ goal: state.goal, ctx }),
    maxTokens: 1600,
  });
  const demo = result.demo === true || result.model === 'demo-local';
  return {
    output: { raw: result.data, model: result.model, demo },
    model: result.model,
    step: generationStep(result, `${demo ? 'Demo heuristic' : `Model ${result.model}`} designed a workflow definition (${result.data.definition.actions.length} action${result.data.definition.actions.length === 1 ? '' : 's'})`, started),
  };
}

async function generateCampaign(state) {
  const started = Date.now();
  const ctx = state.context;
  const result = await callAiJson({
    prompt: campaignAssistantPrompt({
      goal: state.goal,
      context: {
        senderName: ctx.senderName,
        subscribedContacts: ctx.plan.subscribedCount,
        groups: ctx.selectedGroups.length ? ctx.selectedGroups : ctx.groups,
        suggestedTemplateNames: ctx.templates.slice(0, 8).map((t) => t.name),
      },
    }),
    schema: campaignAiSchema,
    fallback: () => campaignHeuristic({ goal: state.goal, ctx }),
    maxTokens: 1800,
  });
  const demo = result.demo === true || result.model === 'demo-local';
  return {
    output: { raw: result.data, model: result.model, demo },
    model: result.model,
    step: generationStep(result, `${demo ? 'Demo heuristic' : `Model ${result.model}`} drafted "${clip(result.data.subject, 70)}"`, started),
  };
}

// ─── Proposal builders (validate & normalise AI output into safe proposals) ──

function buildInboxProposal(state) {
  const ctx = state.context;
  const raw = state.output.raw;
  const byId = new Map(ctx.messages.map((m) => [m.id, m]));
  const seen = new Set();
  let priorities = (raw.priorities || [])
    .filter((p) => byId.has(p.messageId))
    .filter((p) => (seen.has(p.messageId) ? false : (seen.add(p.messageId), true)))
    .slice(0, 6)
    .map((p) => {
      const m = byId.get(p.messageId);
      return {
        messageId: p.messageId,
        subject: m.subject || p.subject || '(no subject)',
        from: m.senderName || m.senderEmail || p.from || 'Unknown sender',
        priority: p.priority,
        category: p.category,
        reason: clip(cleanPlain(p.reason), 300),
      };
    });
  if (!priorities.length && ctx.messages.length) priorities = inboxHeuristic(ctx).priorities;
  const highCount = priorities.filter((p) => p.priority === 'urgent' || p.priority === 'high').length;
  const replyNeededCount = clampInt(raw.replyNeededCount ?? highCount, 0, Math.max(ctx.messages.length, 1), highCount);
  const suggestedActions = (raw.suggestedActions || []).slice(0, 6).map((a) => ({ title: clip(cleanPlain(a.title), 180), detail: clip(cleanPlain(a.detail || ''), 400) }));
  const result = {
    type: 'inbox_analysis',
    headline: clip(cleanPlain(raw.headline), 200),
    overview: clip(cleanPlain(raw.overview), 1500),
    priorities,
    suggestedActions: suggestedActions.length ? suggestedActions : inboxHeuristic(ctx).suggestedActions,
    replyNeededCount,
    stats: ctx.stats,
    analyzedCount: ctx.messages.length,
    model: state.model,
  };
  return {
    proposal: null,
    result,
    needsApproval: false,
    detail: `Validated ${priorities.length} priorit${priorities.length === 1 ? 'y' : 'ies'} and ${result.suggestedActions.length} suggested action${result.suggestedActions.length === 1 ? '' : 's'} (read-only — no changes made)`,
  };
}

function buildReplyProposal(state) {
  const { reply } = state.context;
  const raw = state.output.raw;
  const rich = normalizeRich(
    { subject: raw.subject || reply.defaultSubject, bodyText: raw.bodyText, bodyHtml: raw.bodyHtml },
    { fallbackSubject: reply.defaultSubject, fallbackText: 'Thank you for your email. I will follow up shortly.' },
  );
  // Keep the thread's default "Re: ..." subject when the model left it blank or dropped the prefix.
  const subject = rich.subject && !/^re:/i.test(rich.subject) ? `Re: ${rich.subject}`.slice(0, 400) : rich.subject;
  const reasoning = clip(cleanPlain(raw.reasoning), 600);
  const proposal = {
    kind: 'reply_draft',
    messageId: reply.messageId,
    threadId: reply.threadId,
    accountId: reply.accountId,
    to: [reply.to],
    subject,
    bodyText: rich.bodyText,
    bodyHtml: rich.bodyHtml,
    reasoning,
  };
  const result = {
    type: 'reply_assistant',
    recipient: { name: reply.recipientName || '', email: reply.to },
    inReplyTo: { id: reply.messageId, subject: reply.subject, direction: reply.direction },
    subject,
    bodyText: rich.bodyText,
    bodyHtml: rich.bodyHtml,
    reasoning,
    model: state.model,
  };
  return {
    proposal,
    result,
    needsApproval: true,
    detail: `Reply draft validated (${rich.bodyText.length} chars). It will be saved to Gmail Drafts only after you approve.`,
  };
}

function buildFollowupProposal(state) {
  const ctx = state.context;
  const raw = state.output.raw;
  const steps = (raw.steps || [])
    .slice(0, 5)
    .map((s, i) => {
      const rich = normalizeRich(
        { subject: s.subject, bodyText: s.bodyText, bodyHtml: s.bodyHtml },
        { fallbackSubject: `Follow-up ${i + 1}`, fallbackText: 'Hi {{first_name}},\n\nJust checking in on my previous note — let me know if now is a good time to connect.\n\nBest regards,\n[Your name]' },
      );
      return {
        stepOrder: i + 1,
        delayMinutes: clampInt(s.delayMinutes, 0, 525600, 1440),
        purpose: clip(cleanPlain(s.purpose || ''), 200),
        subject: rich.subject.slice(0, 300),
        bodyText: rich.bodyText,
        bodyHtml: rich.bodyHtml,
      };
    });
  const name = clip(cleanPlain(raw.name), 110) || 'Follow-up sequence';
  const description = clip(cleanPlain(raw.description), 400);
  const draftFirst = raw.suggestedDraftFirst !== false;
  const proposal = {
    kind: 'followup_sequence',
    name,
    description,
    draftFirst,
    stopOnReply: true,
    contactId: ctx.contact?.id || null,
    contactEmail: ctx.contact?.email || null,
    accountId: ctx.accountId || null,
    steps,
  };
  const result = {
    type: 'followup_assistant',
    name,
    description,
    draftFirst,
    stopOnReply: true,
    stepCount: steps.length,
    steps: steps.map((s) => ({ stepOrder: s.stepOrder, delayMinutes: s.delayMinutes, purpose: s.purpose, subject: s.subject, preview: clip(s.bodyText.replace(/\s+/g, ' '), 220) })),
    model: state.model,
  };
  return {
    proposal,
    result,
    needsApproval: true,
    detail: `${steps.length} step${steps.length === 1 ? '' : 's'} validated (merge fields + HTML sanitised). Templates and the sequence are created as drafts only after you approve.`,
  };
}

function normalizeAiDefinition(rawDef, ctx) {
  const triggerType = TRIGGER_TYPES.includes(rawDef.trigger?.type) ? rawDef.trigger.type : 'manual_run';
  let triggerConfig = {};
  const cfg = rawDef.trigger?.config || {};
  if (triggerType === 'new_gmail_message') {
    if (typeof cfg.accountId === 'string' && ctx.allowedAccountIds.includes(cfg.accountId)) triggerConfig.accountId = cfg.accountId;
    if (cfg.from) triggerConfig.from = clip(cleanPlain(cfg.from), 120);
    if (cfg.subjectContains) triggerConfig.subjectContains = clip(cleanPlain(cfg.subjectContains), 200);
  } else if (triggerType === 'no_reply_after') {
    triggerConfig = { minutes: clampInt(cfg.minutes, 1, 43200, 1440) };
  }

  const operator = rawDef.conditions?.operator === 'any' ? 'any' : 'all';
  const rules = (rawDef.conditions?.rules || [])
    .filter((r) => RULE_FIELDS.includes(r.field) && RULE_OPERATORS.includes(r.operator))
    .slice(0, 10)
    .map((r) => ({
      field: r.field,
      operator: r.operator,
      value: typeof r.value === 'boolean' ? r.value : clip(cleanPlain(r.value), 200),
    }));

  const actions = [];
  for (const a of rawDef.actions || []) {
    if (!ACTION_TYPES.includes(a.type)) continue;
    if (actions.length >= 5) break;
    const c = a.config || {};
    switch (a.type) {
      case 'apply_label':
        actions.push({ type: 'apply_label', config: { labelName: clip(c.labelName || 'AutoMail', 80).trim() || 'AutoMail' } });
        break;
      case 'create_draft': {
        const templateId = typeof c.templateId === 'string' && ctx.templateIds.includes(c.templateId) ? c.templateId : null;
        const useTemplate = c.mode === 'template' && Boolean(templateId);
        actions.push({
          type: 'create_draft',
          config: {
            mode: useTemplate ? 'template' : 'ai',
            tone: AI_TONES.includes(c.tone) ? c.tone : 'professional',
            instruction: clip(cleanPlain(c.instruction || 'Write a concise, helpful reply.'), 800) || 'Write a concise, helpful reply.',
            ...(useTemplate ? { templateId } : {}),
          },
        });
        break;
      }
      case 'generate_summary':
        actions.push({ type: 'generate_summary', config: { maxPoints: clampInt(c.maxPoints, 1, 10, 4) } });
        break;
      case 'create_reminder':
        actions.push({
          type: 'create_reminder',
          config: {
            title: clip(cleanPlain(c.title || 'Follow up on this email'), 140) || 'Follow up on this email',
            message: clip(cleanPlain(c.message || 'Review and respond when ready.'), 500) || 'Review and respond when ready.',
          },
        });
        break;
      case 'notify_user':
        actions.push({
          type: 'notify_user',
          config: {
            title: clip(cleanPlain(c.title || 'Workflow triggered'), 140) || 'Workflow triggered',
            message: clip(cleanPlain(c.message || 'A workflow matched this event.'), 500) || 'A workflow matched this event.',
          },
        });
        break;
      case 'send_approved_message':
        // AI agents are never allowed to propose sending. Dropped deliberately.
        break;
      default:
        break;
    }
  }
  if (!actions.length) {
    actions.push({ type: 'notify_user', config: { title: 'Workflow triggered', message: 'A matched email needs your attention: {{subject}}' } });
  }
  return { trigger: { type: triggerType, config: triggerConfig }, conditions: { operator, rules }, actions };
}

function buildWorkflowProposal(state) {
  const ctx = state.context;
  const raw = state.output.raw;
  const definition = normalizeAiDefinition(raw.definition, ctx);
  const name = clip(cleanPlain(raw.name), 110) || 'AI workflow';
  const description = clip(cleanPlain(raw.description), 500);
  const droppedSend = (raw.definition?.actions || []).some((a) => a.type === 'send_approved_message');
  const proposal = { kind: 'workflow', name, description, definition };
  const result = {
    type: 'workflow_assistant',
    name,
    description,
    definition,
    summary: `Trigger: ${definition.trigger.type} · ${definition.conditions.rules.length} condition${definition.conditions.rules.length === 1 ? '' : 's'} · ${definition.actions.length} action${definition.actions.length === 1 ? '' : 's'}`,
    safetyNotes: droppedSend ? ['A "send message" action suggested by the model was removed — agents can only draft, never send.'] : [],
    model: state.model,
  };
  return {
    proposal,
    result,
    needsApproval: true,
    detail: `Definition validated and clamped to allowed triggers, conditions and actions. A draft workflow is created only after you approve.`,
  };
}

function buildCampaignProposal(state) {
  const ctx = state.context;
  const raw = state.output.raw;
  const rich = normalizeRich(
    { subject: raw.subject, bodyText: raw.bodyText, bodyHtml: raw.bodyHtml },
    { fallbackSubject: 'A quick update from us', fallbackText: 'Hi {{first_name}},\n\nWe wanted to share a quick update with you.\n\nBest regards,\n[Your name]' },
  );
  const name = clip(cleanPlain(raw.name), 100) || 'AI campaign draft';
  const summary = clip(cleanPlain(raw.summary), 500);
  const proposal = {
    kind: 'campaign',
    name,
    subject: rich.subject,
    bodyText: rich.bodyText,
    bodyHtml: rich.bodyHtml,
    summary,
    accountId: ctx.accountId || null,
    groupIds: ctx.plan.groupIds,
    contactIds: ctx.plan.contactIds,
    estimatedRecipients: ctx.plan.estimatedRecipients,
  };
  const result = {
    type: 'campaign_assistant',
    name,
    subject: rich.subject,
    bodyText: rich.bodyText,
    bodyHtml: rich.bodyHtml,
    summary,
    estimatedRecipients: ctx.plan.estimatedRecipients,
    audience: {
      groupIds: ctx.plan.groupIds,
      groups: ctx.selectedGroups,
      contactIdsCount: ctx.plan.contactIds.length,
      usesAllSubscribed: !ctx.plan.groupIds.length && !ctx.plan.contactIds.length,
    },
    model: state.model,
  };
  return {
    proposal,
    result,
    needsApproval: true,
    detail: `Copy validated (merge fields + HTML sanitised). A draft template and draft campaign are created only after you approve.`,
  };
}

const PROPOSAL_BUILDERS = {
  inbox_analysis: buildInboxProposal,
  reply_assistant: buildReplyProposal,
  followup_assistant: buildFollowupProposal,
  workflow_assistant: buildWorkflowProposal,
  campaign_assistant: buildCampaignProposal,
};

// ─── Bounded LangGraph workflow: plan → gather → generate → propose ──────────

const AgentState = Annotation.Root({
  userId: Annotation({ reducer: (_, b) => b, default: () => null }),
  agentType: Annotation({ reducer: (_, b) => b, default: () => null }),
  goal: Annotation({ reducer: (_, b) => b, default: () => '' }),
  inputs: Annotation({ reducer: (_, b) => b, default: () => ({}) }),
  plan: Annotation({ reducer: (_, b) => b, default: () => null }),
  context: Annotation({ reducer: (_, b) => b, default: () => ({}) }),
  output: Annotation({ reducer: (_, b) => b, default: () => null }),
  proposal: Annotation({ reducer: (_, b) => b, default: () => null }),
  result: Annotation({ reducer: (_, b) => b, default: () => null }),
  needsApproval: Annotation({ reducer: (_, b) => b, default: () => false }),
  model: Annotation({ reducer: (_, b) => b, default: () => null }),
  steps: Annotation({ reducer: (x, y) => x.concat(y), default: () => [] }),
});

const AGENT_PLANS = {
  inbox_analysis: [
    { title: 'Read recent inbox messages (read-only)', tool: 'summarize_inbox', reason: 'Ground suggestions in the user’s own mailbox' },
    { title: 'Classify and prioritise each message', tool: 'classify_message', reason: 'Surface what needs attention first' },
    { title: 'Summarise findings and suggested actions', tool: 'summarize_inbox', reason: 'Give the user a concise overview' },
  ],
  reply_assistant: [
    { title: 'Read the selected conversation (read-only)', tool: 'draft_reply', reason: 'Understand the latest message and history' },
    { title: 'Draft a reply for review', tool: 'draft_reply', reason: 'Prepare a helpful draft without sending' },
    { title: 'Package the draft for explicit approval', tool: 'draft_reply', reason: 'Nothing is created until the user approves' },
  ],
  followup_assistant: [
    { title: 'Review contact context (read-only)', tool: 'propose_followup', reason: 'Tailor cadence and tone' },
    { title: 'Propose a polite follow-up sequence', tool: 'propose_followup', reason: 'Prepare steps as proposals only' },
    { title: 'Package the proposal for approval', tool: 'propose_followup', reason: 'Templates and the sequence are created only after approval' },
  ],
  workflow_assistant: [
    { title: 'Review accounts, labels and templates (read-only)', tool: 'propose_workflow', reason: 'Use only existing, user-owned resources' },
    { title: 'Design a validated workflow definition', tool: 'propose_workflow', reason: 'Translate the goal into allowed triggers, conditions and actions' },
    { title: 'Package the workflow as a draft proposal', tool: 'propose_workflow', reason: 'Workflows are never activated automatically' },
  ],
  campaign_assistant: [
    { title: 'Review audience and brand context (read-only)', tool: 'propose_campaign', reason: 'Estimate reach from consented contacts' },
    { title: 'Draft campaign copy with merge fields', tool: 'propose_campaign', reason: 'Produce an editable subject and body' },
    { title: 'Package the campaign draft proposal', tool: 'propose_campaign', reason: 'A draft template and campaign are created only after approval' },
  ],
};

const GENERATORS = {
  inbox_analysis: generateInbox,
  reply_assistant: generateReply,
  followup_assistant: generateFollowup,
  workflow_assistant: generateWorkflow,
  campaign_assistant: generateCampaign,
};

async function planNode(state) {
  const started = Date.now();
  const steps = (AGENT_PLANS[state.agentType] || AGENT_PLANS.inbox_analysis).map((s) => ({ ...s, status: 'planned' }));
  return {
    plan: { steps, needsApproval: state.agentType !== 'inbox_analysis' },
    steps: [{
      key: 'plan',
      title: 'Plan',
      tool: 'planner',
      status: 'completed',
      detail: `${steps.length} bounded steps · read-only own data, drafts/proposals only · no send or delete tools`,
      at: nowIso(),
      durationMs: Date.now() - started,
    }],
  };
}

async function gatherNode(state) {
  const started = Date.now();
  const context = await gatherContext(state.agentType, state.userId, state.inputs);
  return {
    context,
    steps: [{
      key: 'gather',
      title: 'Read your data (read-only)',
      tool: 'read_own_data',
      status: 'completed',
      detail: context.summary,
      at: nowIso(),
      durationMs: Date.now() - started,
    }],
  };
}

async function generateNode(state) {
  const generator = GENERATORS[state.agentType];
  const out = await generator(state);
  return { output: out.output, model: out.model, steps: [out.step] };
}

async function proposeNode(state) {
  const started = Date.now();
  const builder = PROPOSAL_BUILDERS[state.agentType];
  const built = await builder(state);
  const tool = AGENT_PLANS[state.agentType]?.[0]?.tool || 'agent';
  return {
    proposal: built.proposal,
    result: built.result,
    needsApproval: built.needsApproval,
    steps: [{
      key: 'propose',
      title: built.needsApproval ? 'Validate & package proposal' : 'Validate & package findings',
      tool,
      status: 'completed',
      detail: built.detail,
      at: nowIso(),
      durationMs: Date.now() - started,
    }],
  };
}

function buildAgentGraph() {
  return new StateGraph(AgentState)
    .addNode('plan_step', planNode)
    .addNode('gather_step', gatherNode)
    .addNode('generate_step', generateNode)
    .addNode('propose_step', proposeNode)
    .addEdge(START, 'plan_step')
    .addEdge('plan_step', 'gather_step')
    .addEdge('gather_step', 'generate_step')
    .addEdge('generate_step', 'propose_step')
    .addEdge('propose_step', END)
    .compile();
}

const agentGraph = buildAgentGraph();

// ─── Persistence helpers for approved proposals ──────────────────────────────

async function uniqueName(model, userId, base, max = 112) {
  const stem = (String(base || '').trim() || 'Untitled').slice(0, max - 6);
  let candidate = stem;
  let i = 2;
  // eslint-disable-next-line no-await-in-loop
  while (await prisma[model].findFirst({ where: { userId, name: candidate }, select: { id: true } })) {
    candidate = `${stem.slice(0, max - 8)} (${i})`;
    i += 1;
    if (i > 400) {
      candidate = `${stem.slice(0, max - 16)} ${Date.now().toString(36)}`;
      break;
    }
  }
  return candidate;
}

async function getDefaultConnectedAccount(userId, preferredId = null) {
  if (preferredId) {
    const preferred = await prisma.connectedAccount.findFirst({ where: { id: preferredId, userId, status: 'connected' } });
    if (preferred) return preferred;
  }
  return prisma.connectedAccount.findFirst({
    where: { userId, status: 'connected' },
    orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }],
  });
}

async function applyReplyProposal(userId, proposal) {
  const message = await prisma.emailMessage.findFirst({
    where: { id: proposal.messageId, connectedAccount: { userId } },
    select: { id: true, connectedAccountId: true, isTrashed: true, senderEmail: true, recipients: true },
  });
  if (!message) throw conflict('The email this draft replies to no longer exists.', 'MESSAGE_GONE');
  if (message.isTrashed) throw conflict('The email this draft replies to is in Trash. Restore it or run the agent again.', 'MESSAGE_TRASHED');
  const to = Array.isArray(proposal.to) && proposal.to.length ? proposal.to : [message.senderEmail];
  const draft = await createDraft(userId, {
    accountId: message.connectedAccountId,
    to,
    subject: proposal.subject,
    bodyHtml: proposal.bodyHtml,
    bodyText: proposal.bodyText,
    replyToMessageId: message.id,
  });
  return { draftId: draft.id, draft };
}

async function applyFollowupProposal(userId, proposal) {
  if (!Array.isArray(proposal.steps) || !proposal.steps.length) {
    throw conflict('This proposal has no steps to create.', 'EMPTY_PROPOSAL');
  }
  const account = await getDefaultConnectedAccount(userId, proposal.accountId);
  const templateIds = [];
  const createdTemplates = [];
  // eslint-disable-next-line no-await-in-loop
  for (let i = 0; i < proposal.steps.length; i += 1) {
    const step = proposal.steps[i];
    // eslint-disable-next-line no-await-in-loop
    const name = await uniqueName('emailTemplate', userId, `${proposal.name} — Step ${i + 1}`, 112);
    // eslint-disable-next-line no-await-in-loop
    const template = await createTemplate(userId, {
      name,
      description: `Step ${i + 1}${step.purpose ? `: ${step.purpose}` : ''}`.slice(0, 300),
      category: 'followup',
      subject: step.subject,
      bodyHtml: step.bodyHtml,
      bodyText: step.bodyText,
    });
    templateIds.push(template.id);
    createdTemplates.push(template);
  }
  const sequenceName = await uniqueName('followupSequence', userId, proposal.name, 100);
  const sequence = await createSequence(userId, {
    name: sequenceName,
    ...(proposal.description ? { description: proposal.description } : {}),
    ...(account ? { accountId: account.id } : {}),
    stopOnReply: true,
    draftFirst: proposal.draftFirst !== false,
    quietHoursStart: null,
    quietHoursEnd: null,
    timezone: 'UTC',
    steps: proposal.steps.map((step, i) => ({
      templateId: templateIds[i],
      delayMinutes: clampInt(step.delayMinutes, 0, 525600, 1440),
    })),
  });
  return { sequenceId: sequence.id, sequence, templateIds };
}

async function applyWorkflowProposal(userId, proposal) {
  const name = await uniqueName('automationWorkflow', userId, proposal.name, 112);
  const workflow = await createWorkflow(userId, {
    name,
    ...(proposal.description ? { description: proposal.description } : {}),
    definition: proposal.definition,
  });
  return { workflowId: workflow.id, workflow };
}

async function applyCampaignProposal(userId, proposal) {
  const account = await getDefaultConnectedAccount(userId, proposal.accountId);
  const templateName = await uniqueName('emailTemplate', userId, proposal.name, 112);
  const template = await createTemplate(userId, {
    name: templateName,
    description: 'AI-drafted campaign copy — review before sending.',
    category: 'campaign',
    subject: proposal.subject,
    bodyHtml: proposal.bodyHtml,
    bodyText: proposal.bodyText,
  });

  let groupIds = Array.isArray(proposal.groupIds) ? proposal.groupIds : [];
  let contactIds = Array.isArray(proposal.contactIds) ? proposal.contactIds : [];
  if (groupIds.length) {
    const owned = await prisma.contactGroup.findMany({ where: { userId, id: { in: groupIds } }, select: { id: true } });
    const ownedIds = new Set(owned.map((g) => g.id));
    groupIds = groupIds.filter((id) => ownedIds.has(id));
  }
  if (contactIds.length) {
    const owned = await prisma.contact.findMany({ where: { userId, id: { in: contactIds } }, select: { id: true } });
    const ownedIds = new Set(owned.map((c) => c.id));
    contactIds = contactIds.filter((id) => ownedIds.has(id));
  }
  if (!groupIds.length && !contactIds.length) {
    // Default audience: every contact who is actively subscribed and not suppressed.
    const eligible = await prisma.contact.findMany({
      where: { userId, consentStatus: 'subscribed', suppressionStatus: 'active', archived: false },
      select: { id: true },
      take: 5000,
    });
    contactIds = eligible.map((c) => c.id);
  }
  const campaignName = await uniqueName('campaign', userId, proposal.name, 110);
  const campaign = await createCampaign(userId, {
    name: campaignName,
    description: 'AI-drafted campaign — review the copy, audience and schedule before sending.',
    templateId: template.id,
    ...(account ? { accountId: account.id } : {}),
    contactIds,
    groupIds,
    sendIntervalSeconds: 8,
  });
  return { templateId: template.id, template, campaignId: campaign.id, campaign };
}

// ─── Public service API ──────────────────────────────────────────────────────

export function listAgentTypes() {
  return AGENT_TYPES.map((t) => ({
    ...t,
    requiresMessage: t.value === 'reply_assistant',
    optionalContact: ['followup_assistant', 'campaign_assistant'].includes(t.value),
    needsApproval: t.value !== 'inbox_analysis',
  }));
}

export function mapRun(run) {
  const meta = AGENT_TYPES.find((t) => t.value === run.agentType);
  const proposal = run.proposal || null;
  return {
    id: run.id,
    agentType: run.agentType,
    agentLabel: meta?.label || run.agentType,
    goal: run.goal,
    status: run.status,
    steps: run.steps || [],
    result: run.result || null,
    proposal,
    model: run.model,
    error: run.error,
    canApprove: run.status === 'awaiting_approval' && Boolean(proposal?.kind),
    applied: proposal?.applied || null,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

/**
 * Run a bounded agent graph for the user. Agents only read the user's own data and
 * return findings + proposals; nothing is sent, deleted or activated automatically.
 */
export async function runAgent(userId, input, req = null) {
  const agentType = input.agentType;
  if (!AGENT_TYPE_VALUES.includes(agentType)) throw badRequest('Unsupported agent type', 'INVALID_AGENT_TYPE');
  if (agentType === 'reply_assistant' && !input.messageId) {
    throw badRequest('Choose the email you want to reply to.', 'MESSAGE_REQUIRED');
  }
  if (input.accountId) await getOwnedAccount(userId, input.accountId, { requireConnected: true });
  if (input.messageId) {
    const owned = await prisma.emailMessage.findFirst({ where: { id: input.messageId, connectedAccount: { userId } }, select: { id: true } });
    if (!owned) throw notFound('Email');
  }
  if (input.contactId) {
    const owned = await prisma.contact.findFirst({ where: { id: input.contactId, userId }, select: { id: true } });
    if (!owned) throw notFound('Contact');
  }

  const inputs = {
    goal: input.goal,
    messageId: input.messageId || null,
    contactId: input.contactId || null,
    accountId: input.accountId || null,
    context: input.context && typeof input.context === 'object' ? input.context : {},
  };
  const startedAt = Date.now();

  let finalState;
  try {
    finalState = await agentGraph.invoke({
      userId,
      agentType,
      goal: input.goal,
      inputs,
      plan: null,
      context: {},
      output: null,
      proposal: null,
      result: null,
      needsApproval: false,
      model: null,
      steps: [],
    });
  } catch (err) {
    const message = String(err?.message || 'Agent run failed').slice(0, 500);
    const failed = await prisma.agentRun.create({
      data: {
        userId,
        agentType,
        goal: input.goal,
        status: 'failed',
        steps: [{ key: 'error', title: 'Run failed', tool: 'agent', status: 'failed', detail: message, at: nowIso() }],
        error: message,
      },
    }).catch(() => null);
    await writeAudit({
      userId,
      action: 'agent.run_failed',
      resourceType: 'agent_run',
      resourceId: failed?.id || null,
      metadata: { agentType, error: message },
      ipAddress: req?.ip || null,
    });
    throw err;
  }

  const needsApproval = Boolean(finalState.needsApproval && finalState.proposal);
  const run = await prisma.agentRun.create({
    data: {
      userId,
      agentType,
      goal: input.goal,
      status: needsApproval ? 'awaiting_approval' : 'completed',
      steps: finalState.steps || [],
      ...(finalState.result ? { result: finalState.result } : {}),
      ...(finalState.proposal ? { proposal: finalState.proposal } : {}),
      model: finalState.model || null,
    },
  });
  await writeAudit({
    userId,
    action: 'agent.run',
    resourceType: 'agent_run',
    resourceId: run.id,
    metadata: {
      agentType,
      status: run.status,
      model: finalState.model || null,
      steps: (finalState.steps || []).length,
      durationMs: Date.now() - startedAt,
    },
    ipAddress: req?.ip || null,
  });
  return mapRun(run);
}

export async function listRuns(userId, query = {}) {
  const page = Number(query.page) || 1;
  const limit = Math.min(100, Number(query.limit) || 20);
  const where = {
    userId,
    ...(query.agentType ? { agentType: query.agentType } : {}),
    ...(query.status ? { status: query.status } : {}),
  };
  const [total, rows] = await Promise.all([
    prisma.agentRun.count({ where }),
    prisma.agentRun.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(page, limit) }),
  ]);
  return { items: rows.map(mapRun), pagination: buildPagination(page, limit, total) };
}

export async function getRun(userId, runId) {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, userId } });
  if (!run) throw notFound('Agent run');
  return mapRun(run);
}

/** Apply an approved proposal. Only ever creates drafts/proposals — never sends email. */
export async function approveRun(userId, runId, req = null) {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, userId } });
  if (!run) throw notFound('Agent run');
  if (run.status !== 'awaiting_approval') {
    throw conflict(
      run.status === 'approved' ? 'This proposal has already been approved.' : `This run is ${run.status.replaceAll('_', ' ')} and has no pending proposal to approve.`,
      'RUN_NOT_AWAITING_APPROVAL',
    );
  }
  const proposal = run.proposal && typeof run.proposal === 'object' ? run.proposal : {};
  let applied;
  let appliedSummary;
  switch (proposal.kind) {
    case 'reply_draft': {
      const result = await applyReplyProposal(userId, proposal);
      applied = { draftId: result.draftId };
      appliedSummary = `Saved as a Gmail draft (${result.draftId}). Review and send it from Drafts.`;
      break;
    }
    case 'followup_sequence': {
      const result = await applyFollowupProposal(userId, proposal);
      applied = { sequenceId: result.sequenceId, templateIds: result.templateIds };
      appliedSummary = `Created follow-up sequence "${result.sequence.name}" with ${result.templateIds.length} draft step${result.templateIds.length === 1 ? '' : 's'}. Activate it from Follow-ups when ready.`;
      break;
    }
    case 'workflow': {
      const result = await applyWorkflowProposal(userId, proposal);
      applied = { workflowId: result.workflowId };
      appliedSummary = `Created workflow "${result.workflow.name}" as a draft. Review and activate it in the Workflow Builder.`;
      break;
    }
    case 'campaign': {
      const result = await applyCampaignProposal(userId, proposal);
      applied = { campaignId: result.campaignId, templateId: result.templateId };
      appliedSummary = `Created draft template "${result.template.name}" and draft campaign "${result.campaign.name}". Review and send it from Campaigns when ready.`;
      break;
    }
    default:
      throw badRequest('This run does not have a proposal that can be applied.', 'NO_APPLICABLE_PROPOSAL');
  }

  const updated = await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: 'approved',
      proposal: {
        ...proposal,
        applied: { ...applied, summary: appliedSummary, approvedAt: nowIso() },
      },
    },
  });
  await writeAudit({
    userId,
    action: 'agent.approved',
    resourceType: 'agent_run',
    resourceId: run.id,
    metadata: { agentType: run.agentType, kind: proposal.kind, applied },
    ipAddress: req?.ip || null,
  });
  return { run: mapRun(updated), applied, summary: appliedSummary };
}

export async function rejectRun(userId, runId, req = null) {
  const run = await prisma.agentRun.findFirst({ where: { id: runId, userId } });
  if (!run) throw notFound('Agent run');
  if (run.status !== 'awaiting_approval') {
    throw conflict(`This run is ${run.status.replaceAll('_', ' ')} and has no pending proposal to reject.`, 'RUN_NOT_AWAITING_APPROVAL');
  }
  const proposal = run.proposal && typeof run.proposal === 'object' ? run.proposal : {};
  const updated = await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: 'rejected',
      proposal: { ...proposal, rejectedAt: nowIso() },
    },
  });
  await writeAudit({
    userId,
    action: 'agent.rejected',
    resourceType: 'agent_run',
    resourceId: run.id,
    metadata: { agentType: run.agentType, kind: proposal.kind || null },
    ipAddress: req?.ip || null,
  });
  return mapRun(updated);
}

export { logger, AppError };
