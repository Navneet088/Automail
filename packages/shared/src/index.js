// Shared constants used by API, worker, and web.

export const APP_NAME_FALLBACK = 'AutoMail';

export const QUEUE_NAMES = {
  GMAIL_SYNC: 'gmail-sync',
  EMAIL_SEND: 'email-send',
  SCHEDULED_EMAIL: 'scheduled-email',
  AI_PROCESSING: 'ai-processing',
  AI_REPLY: 'ai-reply',
  FOLLOWUP: 'followup',
  CAMPAIGN: 'campaign',
  AUTOMATION: 'automation',
  NOTIFICATIONS: 'notifications',
  MAINTENANCE: 'maintenance',
};

export const EMAIL_FOLDERS = ['inbox', 'sent', 'drafts', 'archive', 'trash', 'spam'];

export const ACCOUNT_STATUSES = ['connected', 'error', 'disconnected'];

export const CONTACT_CONSENT = ['subscribed', 'pending', 'unsubscribed'];
export const CONTACT_SUPPRESSION = ['active', 'suppressed', 'bounced'];

export const MERGE_FIELDS = [
  'name',
  'first_name',
  'last_name',
  'email',
  'company',
  'phone',
  'unsubscribe_link',
];

export const WORKFLOW_TRIGGERS = [
  { value: 'new_gmail_message', label: 'New Gmail message' },
  { value: 'schedule_reached', label: 'Schedule reached' },
  { value: 'contact_created', label: 'Contact created' },
  { value: 'manual_run', label: 'Manual run' },
  { value: 'no_reply_after', label: 'No reply after a period' },
];

export const WORKFLOW_CONDITION_FIELDS = [
  { value: 'sender', label: 'Sender email' },
  { value: 'sender_domain', label: 'Sender domain' },
  { value: 'subject', label: 'Subject' },
  { value: 'body', label: 'Body' },
  { value: 'label', label: 'Label' },
  { value: 'has_attachment', label: 'Has attachment' },
  { value: 'contact_tag', label: 'Contact tag' },
  { value: 'contact_email', label: 'Contact email' },
  { value: 'contact_company', label: 'Contact company' },
  { value: 'name', label: 'Contact name' },
];

export const WORKFLOW_CONDITION_OPERATORS = [
  { value: 'contains', label: 'contains' },
  { value: 'not_contains', label: 'does not contain' },
  { value: 'equals', label: 'equals' },
  { value: 'ends_with', label: 'ends with' },
  { value: 'starts_with', label: 'starts with' },
  { value: 'exists', label: 'exists' },
  { value: 'not_exists', label: 'does not exist' },
  { value: 'greater_than', label: 'is greater than' },
];

export const WORKFLOW_ACTIONS = [
  {
    value: 'apply_label',
    label: 'Apply Gmail label',
    description: 'Add an existing label to the triggering message.',
    defaultConfig: { labelName: 'AutoMail' },
  },
  {
    value: 'create_draft',
    label: 'Create reply draft',
    description: 'Draft a reply with AI (or a fixed template). Never sends automatically.',
    defaultConfig: { mode: 'ai', instruction: 'Write a concise, helpful reply.', tone: 'professional' },
  },
  {
    value: 'generate_summary',
    label: 'Generate AI summary',
    description: 'Summarize the triggering message and store it with the execution.',
    defaultConfig: { maxPoints: 4 },
  },
  {
    value: 'create_reminder',
    label: 'Create reminder',
    description: 'Create an in-app notification / reminder.',
    defaultConfig: { title: 'Follow up on this email', message: 'Review and respond when ready.' },
  },
  {
    value: 'notify_user',
    label: 'Notify user',
    description: 'Send an in-app notification.',
    defaultConfig: { title: 'Workflow triggered', message: 'A workflow matched this event.' },
  },
  {
    value: 'send_approved_message',
    label: 'Send pre-approved draft',
    description: 'Send a specific draft owned by you. Requires explicit pre-approval flag.',
    defaultConfig: { draftId: '', preApproved: false },
  },
];

export const AI_TONES = [
  'professional',
  'friendly',
  'concise',
  'formal',
  'warm',
  'persuasive',
  'apologetic',
  'confident',
];

export const AI_CATEGORIES = ['work', 'application', 'finance', 'personal', 'promotion', 'other'];

// ─── AI reply agent (Module 12) ──────────────────────────────────────────────

/** Categories the reply agent may assign to an inbound email. */
export const REPLY_CATEGORIES = ['query', 'meeting', 'complaint', 'urgent', 'spam'];

/** When several categories apply, the first match in this order wins. */
export const REPLY_CATEGORY_PRIORITY = ['spam', 'urgent', 'complaint', 'meeting', 'query'];

/** Categories that raise an immediate alert before any draft is written. */
export const REPLY_ALERT_CATEGORIES = ['complaint', 'urgent'];

/** Hard limit for AI-written reply drafts (enforced in code, retried once, then manual). */
export const REPLY_DRAFT_MAX_WORDS = 120;

export const REPLY_LOG_STATUSES = ['pending', 'processing', 'processed', 'skipped', 'failed'];
export const REPLY_DRAFT_STATUSES = ['pending_approval', 'approved', 'sent', 'rejected', 'manual_required'];
export const REPLY_SKIP_REASONS = ['no_reply', 'newsletter', 'auto_reply', 'spam'];
export const REPLY_LANGUAGES = ['en', 'hi', 'hi-Latn'];

export const REPLY_LANGUAGE_LABELS = {
  en: 'English',
  hi: 'Hindi (Devanagari script)',
  'hi-Latn': 'Hinglish (Hindi written in Latin script)',
};

export const AGENT_TYPES = [
  {
    value: 'inbox_analysis',
    label: 'Inbox analyst',
    description: 'Summarizes recent messages, classifies them and surfaces priorities.',
    icon: 'inbox',
  },
  {
    value: 'reply_assistant',
    label: 'Reply assistant',
    description: 'Prepares a contextual reply as a draft for your approval.',
    icon: 'reply',
  },
  {
    value: 'followup_assistant',
    label: 'Follow-up planner',
    description: 'Proposes a follow-up sequence and reminders for a contact.',
    icon: 'repeat',
  },
  {
    value: 'workflow_assistant',
    label: 'Workflow architect',
    description: 'Turns a plain-language goal into a validated workflow definition.',
    icon: 'workflow',
  },
  {
    value: 'campaign_assistant',
    label: 'Campaign copywriter',
    description: 'Drafts and validates campaign copy with merge fields.',
    icon: 'megaphone',
  },
];

export const ALLOWED_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'text/plain',
  'text/csv',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/zip',
];

export const SCHEDULED_JOB_ATTEMPTS = 3;
export const CAMPAIGN_BATCH_SIZE = 5;
