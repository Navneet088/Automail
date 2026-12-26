import { z } from 'zod';
import {
  AI_CATEGORIES,
  AI_TONES,
  ALLOWED_ATTACHMENT_MIME_TYPES,
  CONTACT_CONSENT,
  CONTACT_SUPPRESSION,
  EMAIL_FOLDERS,
  MERGE_FIELDS,
  REPLY_CATEGORIES,
  REPLY_DRAFT_STATUSES,
  REPLY_LOG_STATUSES,
} from '@automail/shared';

const email = z.string().trim().toLowerCase().email('Enter a valid email address');
const id = z.string().trim().min(1, 'ID is required');
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a hex color like #6366f1');

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const idParamSchema = z.object({ id });

// ─── Auth ────────────────────────────────────────────────────────────────────

const strongPassword = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password is too long')
  .regex(/[A-Za-z]/, 'Password must include a letter')
  .regex(/[0-9]/, 'Password must include a number');

export const registerSchema = z.object({
  name: z.string().trim().min(2, 'Name must be at least 2 characters').max(80),
  email,
  password: strongPassword,
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(128),
});

export const forgotPasswordSchema = z.object({ email });

export const resetPasswordSchema = z.object({
  token: z.string().min(10, 'Reset token is required'),
  password: strongPassword,
});

export const verifyEmailSchema = z.object({ token: z.string().min(10, 'Verification token is required') });

export const resendVerificationSchema = z.object({ email });

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required'),
  newPassword: strongPassword,
});

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
    avatarUrl: z.union([z.string().url(), z.literal(''), z.null()]).optional(),
    preferences: z.record(z.any()).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'At least one field is required');

// ─── Gmail / accounts ────────────────────────────────────────────────────────

export const demoConnectSchema = z.object({
  email: z.union([email, z.literal('')]).optional(),
  name: z.string().trim().max(80).optional(),
});

// ─── Emails ──────────────────────────────────────────────────────────────────

const attachmentSchema = z.object({
  filename: z.string().trim().min(1).max(255),
  mimeType: z.enum(ALLOWED_ATTACHMENT_MIME_TYPES),
  contentBase64: z.string().min(1, 'Attachment content is empty'),
  size: z.coerce.number().int().min(0).optional(),
});

const emailBodyFields = {
  to: z.array(email).min(1, 'At least one recipient is required').max(50),
  cc: z.array(email).max(50).optional().default([]),
  bcc: z.array(email).max(50).optional().default([]),
  subject: z.string().trim().min(1, 'Subject is required').max(500),
  bodyHtml: z.string().min(1, 'Email body is required').max(250000),
  bodyText: z.string().max(250000).optional(),
};

export const sendEmailSchema = z
  .object({
    accountId: id.optional(),
    draftId: id.optional(),
    replyToMessageId: id.optional(),
    idempotencyKey: z.string().trim().min(8).max(128).optional(),
    to: z.array(email).max(50).optional(),
    cc: z.array(email).max(50).optional(),
    bcc: z.array(email).max(50).optional(),
    subject: z.string().trim().max(500).optional(),
    bodyHtml: z.string().max(250000).optional(),
    bodyText: z.string().max(250000).optional(),
    attachments: z.array(attachmentSchema).max(10).optional().default([]),
  })
  .superRefine((value, ctx) => {
    if (value.draftId) return;
    if (!value.accountId) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['accountId'], message: 'Choose a connected Gmail account' });
    if (!value.to || value.to.length === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['to'], message: 'At least one recipient is required' });
    if (!value.subject) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['subject'], message: 'Subject is required' });
    if (!value.bodyHtml) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['bodyHtml'], message: 'Email body is required' });
  });

export const createDraftSchema = z.object({
  accountId: id,
  to: z.array(email).max(50).optional().default([]),
  cc: z.array(email).max(50).optional().default([]),
  bcc: z.array(email).max(50).optional().default([]),
  subject: z.string().trim().max(500).optional().default(''),
  bodyHtml: z.string().max(250000).optional().default(''),
  bodyText: z.string().max(250000).optional(),
  replyToMessageId: id.optional(),
  attachments: z.array(attachmentSchema).max(10).optional().default([]),
});

export const updateDraftSchema = z.object({
  to: z.array(email).max(50).optional(),
  cc: z.array(email).max(50).optional(),
  bcc: z.array(email).max(50).optional(),
  subject: z.string().trim().max(500).optional(),
  bodyHtml: z.string().max(250000).optional(),
  bodyText: z.string().max(250000).optional(),
});

export const listEmailsQuerySchema = paginationSchema.extend({
  accountId: id.optional(),
  folder: z.enum(EMAIL_FOLDERS).optional().default('inbox'),
  q: z.string().trim().max(200).optional(),
  labelId: id.optional(),
  unread: z.enum(['true', 'false']).optional(),
  starred: z.enum(['true', 'false']).optional(),
  threadId: id.optional(),
});

export const updateReadSchema = z.object({ read: z.boolean() });

export const updateEmailSchema = z
  .object({
    read: z.boolean().optional(),
    starred: z.boolean().optional(),
    archived: z.boolean().optional(),
    trashed: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'No changes provided');

// ─── AI ──────────────────────────────────────────────────────────────────────

const tone = z.enum(AI_TONES);

export const aiComposeSchema = z.object({
  prompt: z.string().trim().min(2, 'Describe the email you want to write').max(4000),
  tone: tone.optional().default('professional'),
  recipientName: z.string().trim().max(120).optional(),
  recipientContext: z.string().trim().max(1000).optional(),
  subjectHint: z.string().trim().max(200).optional(),
  length: z.enum(['short', 'medium', 'long']).optional().default('medium'),
  accountId: id.optional(),
  saveAsDraft: z.boolean().optional().default(true),
});

export const aiRewriteSchema = z.object({
  text: z.string().trim().min(1, 'Text is required').max(12000),
  tone: tone.optional().default('professional'),
  instruction: z.string().trim().max(500).optional(),
  preserveMeaning: z.boolean().optional().default(true),
});

export const aiSummarizeSchema = z.object({
  messageId: id.optional(),
  threadId: id.optional(),
  text: z.string().trim().max(24000).optional(),
  maxPoints: z.coerce.number().int().min(1).max(10).optional().default(4),
}).refine((v) => v.messageId || v.threadId || v.text, 'Provide a messageId, threadId, or text');

export const aiReplySchema = z.object({
  messageId: id,
  tone: tone.optional().default('professional'),
  instruction: z.string().trim().max(1000).optional(),
  saveAsDraft: z.boolean().optional().default(true),
  accountId: id.optional(),
});

export const aiClassifySchema = z
  .object({
    messageId: id.optional(),
    text: z.string().trim().max(12000).optional(),
  })
  .refine((v) => v.messageId || v.text, 'Provide a messageId or text');

export const aiTranslateSchema = z
  .object({
    text: z.string().trim().max(12000).optional(),
    messageId: id.optional(),
    targetLanguage: z.string().trim().min(2).max(40),
  })
  .refine((v) => v.text || v.messageId, 'Provide text or a messageId');

export const aiSubjectsSchema = z.object({
  context: z.string().trim().min(2).max(4000),
  count: z.coerce.number().int().min(1).max(8).optional().default(5),
});

export const aiHistoryQuerySchema = paginationSchema.extend({
  task: z.string().trim().max(40).optional(),
});

// ─── Contacts & groups ───────────────────────────────────────────────────────

const customFieldsSchema = z.record(z.union([z.string(), z.number(), z.boolean(), z.null()]));

export const createContactSchema = z.object({
  email,
  name: z.string().trim().max(120).optional().default(''),
  company: z.string().trim().max(120).optional(),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(2000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional().default([]),
  customFields: customFieldsSchema.optional().default({}),
  source: z.string().trim().max(40).optional().default('manual'),
  consentStatus: z.enum(CONTACT_CONSENT).optional().default('subscribed'),
  suppressionStatus: z.enum(CONTACT_SUPPRESSION).optional().default('active'),
  groupIds: z.array(id).max(50).optional().default([]),
});

export const updateContactSchema = z.object({
  email: email.optional(),
  name: z.string().trim().max(120).optional(),
  company: z.union([z.string().trim().max(120), z.null()]).optional(),
  phone: z.union([z.string().trim().max(40), z.null()]).optional(),
  notes: z.union([z.string().trim().max(2000), z.null()]).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  customFields: customFieldsSchema.optional(),
  consentStatus: z.enum(CONTACT_CONSENT).optional(),
  suppressionStatus: z.enum(CONTACT_SUPPRESSION).optional(),
  archived: z.boolean().optional(),
  groupIds: z.array(id).max(50).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const listContactsQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(120).optional(),
  groupId: id.optional(),
  tag: z.string().trim().max(40).optional(),
  consentStatus: z.enum(CONTACT_CONSENT).optional(),
  suppressionStatus: z.enum(CONTACT_SUPPRESSION).optional(),
  includeArchived: z.enum(['true', 'false']).optional(),
  sort: z.enum(['recent', 'name', 'email']).optional().default('recent'),
});

export const importContactsSchema = z.object({
  csv: z.string().min(1, 'CSV content is required').max(2_000_000),
  preview: z.boolean().optional().default(false),
  groupId: id.optional(),
});

export const mergeContactsSchema = z.object({
  primaryId: id,
  duplicateIds: z.array(id).min(1).max(20),
});

export const createGroupSchema = z.object({
  name: z.string().trim().min(1).max(60),
  description: z.string().trim().max(300).optional(),
  color: hexColor.optional().default('#6366f1'),
});

export const updateGroupSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  description: z.union([z.string().trim().max(300), z.null()]).optional(),
  color: hexColor.optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const groupMembersSchema = z.object({
  contactIds: z.array(id).min(1).max(500),
});

// ─── Templates ───────────────────────────────────────────────────────────────

export const createTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  category: z.string().trim().max(40).optional().default('general'),
  subject: z.string().trim().min(1).max(300),
  bodyHtml: z.string().min(1).max(100000),
  bodyText: z.string().max(100000).optional(),
});

export const updateTemplateSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.union([z.string().trim().max(300), z.null()]).optional(),
  category: z.string().trim().max(40).optional(),
  subject: z.string().trim().min(1).max(300).optional(),
  bodyHtml: z.string().min(1).max(100000).optional(),
  bodyText: z.string().max(100000).optional(),
  isArchived: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const renderTemplateSchema = z.object({
  contactId: id.optional(),
  variables: z.record(z.any()).optional(),
});

export const MERGE_FIELD_LIST = MERGE_FIELDS;

// ─── Campaigns ───────────────────────────────────────────────────────────────

export const createCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  templateId: id.optional(),
  accountId: id.optional(),
  contactIds: z.array(id).max(5000).optional().default([]),
  groupIds: z.array(id).max(100).optional().default([]),
  sendIntervalSeconds: z.coerce.number().int().min(3).max(3600).optional().default(5),
  scheduledAt: z.string().datetime().optional(),
});

export const updateCampaignSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.union([z.string().trim().max(500), z.null()]).optional(),
  templateId: z.union([id, z.null()]).optional(),
  accountId: z.union([id, z.null()]).optional(),
  sendIntervalSeconds: z.coerce.number().int().min(3).max(3600).optional(),
  scheduledAt: z.union([z.string().datetime(), z.null()]).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const campaignRecipientsSchema = z.object({
  contactIds: z.array(id).max(5000).optional().default([]),
  groupIds: z.array(id).max(100).optional().default([]),
});

export const campaignListQuerySchema = paginationSchema.extend({
  status: z.string().trim().max(30).optional(),
});

// ─── Scheduler ───────────────────────────────────────────────────────────────

export const createScheduledSchema = z.object({
  accountId: id,
  to: z.array(email).min(1).max(50),
  cc: z.array(email).max(50).optional().default([]),
  bcc: z.array(email).max(50).optional().default([]),
  subject: z.string().trim().min(1).max(500),
  bodyHtml: z.string().min(1).max(250000),
  bodyText: z.string().max(250000).optional(),
  replyToMessageId: id.optional(),
  scheduledAt: z.string().min(10, 'Choose a date and time'),
  timezone: z.string().trim().min(1).max(64).default('UTC'),
  idempotencyKey: z.string().trim().min(8).max(128).optional(),
});

export const updateScheduledSchema = z.object({
  to: z.array(email).min(1).max(50).optional(),
  cc: z.array(email).max(50).optional(),
  bcc: z.array(email).max(50).optional(),
  subject: z.string().trim().min(1).max(500).optional(),
  bodyHtml: z.string().min(1).max(250000).optional(),
  bodyText: z.string().max(250000).optional(),
  scheduledAt: z.string().min(10).optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const listScheduledQuerySchema = paginationSchema.extend({
  status: z.enum(['pending', 'queued', 'sending', 'sent', 'cancelled', 'failed']).optional(),
  accountId: id.optional(),
});

// ─── Follow-ups ──────────────────────────────────────────────────────────────

const followupStepSchema = z.object({
  templateId: id,
  delayMinutes: z.coerce.number().int().min(0).max(525600),
  subjectOverride: z.string().trim().max(300).optional(),
});

export const createFollowupSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).optional(),
  accountId: id.optional(),
  stopOnReply: z.boolean().optional().default(true),
  draftFirst: z.boolean().optional().default(true),
  quietHoursStart: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  quietHoursEnd: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional().default('UTC'),
  steps: z.array(followupStepSchema).min(1).max(10),
});

export const updateFollowupSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.union([z.string().trim().max(400), z.null()]).optional(),
  accountId: z.union([id, z.null()]).optional(),
  stopOnReply: z.boolean().optional(),
  draftFirst: z.boolean().optional(),
  quietHoursStart: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  quietHoursEnd: z.coerce.number().int().min(0).max(1439).nullable().optional(),
  timezone: z.string().trim().min(1).max(64).optional(),
  steps: z.array(followupStepSchema).min(1).max(10).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const enrollFollowupSchema = z.object({
  contactId: id,
  accountId: id.optional(),
});

export const approveFollowupSchema = z.object({
  subject: z.string().trim().min(1).max(500).optional(),
  bodyHtml: z.string().min(1).max(250000).optional(),
});

// ─── Automations ─────────────────────────────────────────────────────────────

const triggerTypes = ['new_gmail_message', 'schedule_reached', 'contact_created', 'manual_run', 'no_reply_after'];
const conditionFields = [
  'sender', 'sender_domain', 'subject', 'body', 'label', 'has_attachment',
  'contact_tag', 'contact_email', 'contact_company', 'name',
];
const conditionOperators = ['contains', 'not_contains', 'equals', 'ends_with', 'starts_with', 'exists', 'not_exists', 'greater_than'];
const actionTypes = ['apply_label', 'create_draft', 'generate_summary', 'create_reminder', 'notify_user', 'send_approved_message'];

export const conditionRuleSchema = z.object({
  field: z.enum(conditionFields),
  operator: z.enum(conditionOperators),
  value: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional().default(''),
});

export const workflowDefinitionSchema = z.object({
  trigger: z.object({
    type: z.enum(triggerTypes),
    config: z.record(z.any()).optional().default({}),
  }),
  conditions: z.object({
    operator: z.enum(['all', 'any']).optional().default('all'),
    rules: z.array(conditionRuleSchema).max(20).optional().default([]),
  }).optional().default({ operator: 'all', rules: [] }),
  actions: z.array(z.object({
    type: z.enum(actionTypes),
    config: z.record(z.any()).optional().default({}),
  })).min(1, 'Add at least one action').max(15),
  layout: z.record(z.any()).optional(),
});

export const createWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).optional(),
  definition: workflowDefinitionSchema,
  maxRunsPerDay: z.coerce.number().int().min(1).max(10000).optional().default(100),
});

export const updateWorkflowSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.union([z.string().trim().max(500), z.null()]).optional(),
  definition: workflowDefinitionSchema.optional(),
  status: z.enum(['draft', 'active', 'paused']).optional(),
  maxRunsPerDay: z.coerce.number().int().min(1).max(10000).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const testWorkflowSchema = z.object({
  sampleContext: z.record(z.any()).optional().default({}),
});

// ─── Agents ──────────────────────────────────────────────────────────────────

export const runAgentSchema = z.object({
  agentType: z.enum(['inbox_analysis', 'reply_assistant', 'followup_assistant', 'workflow_assistant', 'campaign_assistant']),
  goal: z.string().trim().min(3).max(2000),
  messageId: id.optional(),
  contactId: id.optional(),
  accountId: id.optional(),
  context: z.record(z.any()).optional(),
});

// ─── Analytics / notifications ───────────────────────────────────────────────

export const analyticsQuerySchema = z.object({
  days: z.coerce.number().int().min(7).max(90).optional().default(30),
});

export const auditQuerySchema = paginationSchema.extend({
  action: z.string().trim().max(80).optional(),
  resourceType: z.string().trim().max(60).optional(),
  search: z.string().trim().max(120).optional(),
});

export const notificationsQuerySchema = paginationSchema.extend({
  unread: z.enum(['true', 'false']).optional(),
});

// ─── Account lifecycle / admin ───────────────────────────────────────────────

export const deleteAccountSchema = z.object({
  password: z.string().min(1, 'Enter your password to confirm'),
  confirmation: z.literal('DELETE', { errorMap: () => ({ message: 'Type DELETE to confirm account deletion' }) }),
});

export const adminListUsersQuerySchema = paginationSchema.extend({
  search: z.string().trim().max(120).optional(),
  status: z.enum(['active', 'disabled']).optional(),
  role: z.enum(['user', 'admin']).optional(),
});

export const adminUpdateUserSchema = z.object({
  status: z.enum(['active', 'disabled']).optional(),
  role: z.enum(['user', 'admin']).optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

// ─── FAQs ────────────────────────────────────────────────────────────────────

const faqCategory = z.union([z.string().trim().max(40), z.literal(''), z.null()]).optional();

export const createFaqSchema = z.object({
  question: z.string().trim().min(3, 'Question must be at least 3 characters').max(300),
  answer: z.string().trim().min(1, 'Answer is required').max(5000),
  category: faqCategory,
  isActive: z.boolean().optional().default(true),
});

export const updateFaqSchema = z.object({
  question: z.string().trim().min(3, 'Question must be at least 3 characters').max(300).optional(),
  answer: z.string().trim().min(1, 'Answer is required').max(5000).optional(),
  category: faqCategory,
  isActive: z.boolean().optional(),
}).refine((v) => Object.keys(v).length > 0, 'No changes provided');

export const faqListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(120).optional(),
  includeInactive: z.enum(['true', 'false']).optional(),
});

// ─── AI reply agent (Module 12) ──────────────────────────────────────────────

const replyLogStatuses = z.enum(REPLY_LOG_STATUSES);
const replyDraftStatuses = z.enum(REPLY_DRAFT_STATUSES);
const replyCategories = z.enum(REPLY_CATEGORIES);

export const replyAgentLogsQuerySchema = paginationSchema.extend({
  status: replyLogStatuses.optional(),
  category: replyCategories.optional(),
  q: z.string().trim().max(120).optional(),
  needsReply: z.enum(['true', 'false']).optional(),
  alert: z.enum(['true', 'false']).optional(),
});

export const replyAgentLogExportQuerySchema = z.object({
  status: replyLogStatuses.optional(),
  category: replyCategories.optional(),
  q: z.string().trim().max(120).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD').optional(),
});

export const replyAgentApprovalsQuerySchema = paginationSchema.extend({
  status: z.enum(['pending', 'sent', 'rejected', 'manual_required', 'all']).optional().default('pending'),
  q: z.string().trim().max(120).optional(),
});

export const replyAgentAlertsQuerySchema = paginationSchema.extend({
  status: z.enum(['open', 'all']).optional().default('open'),
});

export const replyAgentSettingsSchema = z.object({
  paused: z.boolean(),
});

export const replyAgentProcessSchema = z.object({
  limit: z.coerce.number().int().min(1).max(25).optional().default(10),
});

export const replyAgentScanSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).optional().default(25),
});

export const updateReplyDraftSchema = z.object({
  subject: z.string().trim().min(1, 'Subject is required').max(300).optional(),
  body: z.string().trim().min(1, 'Draft body is required').max(8000).optional(),
}).refine((v) => v.subject !== undefined || v.body !== undefined, 'Provide a subject or body to update');

export const approveReplyDraftSchema = z.object({
  subject: z.string().trim().min(1, 'Subject is required').max(300).optional(),
  body: z.string().trim().min(1, 'Draft body is required').max(8000).optional(),
});

export { replyDraftStatuses };
