import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { sanitizeEmailHtml, stripHtml } from '../../utils/html.js';
import { writeAudit } from '../../utils/audit.js';
import { createNotification } from '../../utils/notify.js';
import { seedStarterFaqs } from '../faqs/faqs.service.js';

function htmlToText(html) {
  return stripHtml(html);
}

function h(html) {
  return sanitizeEmailHtml(html);
}

const GROUPS = [
  { name: 'Placement & Careers', description: 'Recruiters, hiring teams and campus placement contacts.', color: '#6366f1' },
  { name: 'Clients', description: 'Client-side contacts and collaborators for ongoing work.', color: '#0ea5e9' },
  { name: 'Finance', description: 'Billing, invoices and payment-related contacts.', color: '#10b981' },
  { name: 'Community', description: 'Newsletters, communities and event organisers.', color: '#f59e0b' },
];

// Aligned with the senders in the demo mailbox so automations, follow-ups and campaigns feel connected.
const CONTACTS = [
  {
    email: 'priya.sharma@northstarlabs.io', name: 'Priya Sharma', company: 'Northstar Labs', phone: '+91 98100 12001',
    tags: ['placement', 'recruiter'], consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed',
    groups: ['Placement & Careers'],
    notes: 'Talent Partner at Northstar Labs. Invited me to a first-round interview for Frontend Engineer. Attached role overview.',
  },
  {
    email: 'talent@finharbor.com', name: 'FinHarbor Talent', company: 'FinHarbor', tags: ['placement', 'application'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Placement & Careers'],
    notes: 'Acknowledged my Frontend Engineer internship application; reviewing applications for the next two weeks.',
  },
  {
    email: 'meera.nair@college.edu', name: 'Dr. Meera Nair', company: 'College (Training & Placement)', tags: ['placement', 'college'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Placement & Careers'],
    notes: 'Training & Placement Officer. Coordinating the final-year placement drive starting 12 January.',
  },
  {
    email: 'elena@brightside.co', name: 'Elena Fischer', company: 'Brightside', tags: ['client', 'renewal'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Clients'],
    notes: 'Interested in continuing the design retainer through Q1 2027 with expanded scope. Renewal call proposed for Monday 3 PM CET.',
  },
  {
    email: 'arjun@designloop.studio', name: 'Arjun Mehta', company: 'DesignLoop Studio', tags: ['client', 'design'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Clients'],
    notes: 'Gave portfolio feedback; open to a freelance collaboration chat next week.',
  },
  {
    email: 'billing@brightside.co', name: 'Brightside Accounts', company: 'Brightside', tags: ['finance', 'client'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Finance', 'Clients'],
    notes: 'Billing contact for the December design retainer (Invoice #INV-2048, $2,400.00, due within 14 days).',
  },
  {
    email: 'events@designweek.in', name: 'Design Week Team', company: 'Design Week', tags: ['events', 'speaking'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Community'],
    notes: 'Invited me to a panel on accessible interfaces. Awaiting session timing and format.',
  },
  {
    email: 'community@dsguild.org', name: 'Design Systems Guild', company: 'Design Systems Guild', tags: ['community'],
    consentStatus: 'subscribed', suppressionStatus: 'active', source: 'seed', groups: ['Community'],
    notes: 'Community organiser; shared meetup recap and slides.',
  },
  {
    email: 'hello@productweekly.co', name: 'Product Weekly', company: 'Product Weekly', tags: ['newsletter'],
    consentStatus: 'pending', suppressionStatus: 'active', source: 'seed', groups: ['Community'],
    notes: 'Weekly product & craft newsletter. Consent pending — excluded from campaigns until confirmed.',
  },
  {
    email: 'offers@learnhub.io', name: 'LearnHub', company: 'LearnHub', tags: ['promotion'],
    consentStatus: 'unsubscribed', suppressionStatus: 'active', source: 'seed', groups: ['Community'],
    notes: 'Promotional sender. Marked unsubscribed — must not receive campaigns.',
  },
  {
    email: 'promo@rewards-center.example', name: 'Rewards Center', company: 'Unknown', tags: ['spam'],
    consentStatus: 'unsubscribed', suppressionStatus: 'suppressed', source: 'seed', groups: [],
    notes: 'Suspicious voucher offer. Added to suppression list.',
  },
];

const TEMPLATES = [
  {
    name: 'Application follow-up',
    description: 'Polite follow-up after submitting an application. Great as step 1 of a placement sequence.',
    category: 'placement',
    subject: 'Following up on my application — {{company}}',
    bodyHtml: h(`<p>Hi {{first_name}},</p>
<p>I hope this email finds you well. I wanted to follow up on my application with <strong>{{company}}</strong> and reiterate my interest in the role.</p>
<p>I'd be glad to share any additional details or portfolio work that would help with your review. Please let me know if there is a convenient time to connect briefly.</p>
<p>Thank you for your time and consideration.</p>
<p>Kind regards,<br/>[Your name]</p>`),
  },
  {
    name: 'Thank you after interview',
    description: 'Short, warm thank-you note to send within 24 hours of a conversation.',
    category: 'placement',
    subject: 'Thank you for the conversation, {{first_name}}',
    bodyHtml: h(`<p>Hi {{first_name}},</p>
<p>Thank you for taking the time to speak with me about the opportunity at <strong>{{company}}</strong>. I enjoyed learning more about the team and the problems you're solving.</p>
<p>Our conversation reinforced my enthusiasm for the role — I'm excited about the chance to contribute. If any follow-up information is helpful, just let me know.</p>
<p>Best regards,<br/>[Your name]</p>`),
  },
  {
    name: 'Client project check-in',
    description: 'Regular check-in to collect feedback and surface next steps with a client.',
    category: 'clients',
    subject: 'Quick check-in on {{company}} project',
    bodyHtml: h(`<p>Hi {{first_name}},</p>
<p>I wanted to check in on how things are going with the current project. Are the recent deliverables meeting your expectations, and is there anything you'd like us to adjust?</p>
<p>If it's helpful, I can share a short summary of progress and proposed next steps before our next catch-up.</p>
<p>Looking forward to hearing your thoughts.</p>
<p>Warm regards,<br/>[Your name]</p>`),
  },
  {
    name: 'Invoice payment reminder',
    description: 'Friendly reminder for an outstanding invoice with clear next steps.',
    category: 'finance',
    subject: 'Friendly reminder: invoice for {{company}}',
    bodyHtml: h(`<p>Hi {{first_name}},</p>
<p>I hope you're doing well. This is a gentle reminder that the recent invoice for <strong>{{company}}</strong> is now due.</p>
<p>If payment has already been arranged, please disregard this note. Otherwise, let me know if you need a copy of the invoice or any supporting details.</p>
<p>Thank you,<br/>[Your name]</p>`),
  },
  {
    name: 'Monthly newsletter intro',
    description: 'Opt-in newsletter with a short update and a soft call to action. Used by the sample campaign.',
    category: 'marketing',
    subject: '{{first_name}}, here is what we shipped this month',
    bodyHtml: h(`<p>Hi {{first_name}},</p>
<p>Here's a quick look at what we've been building and learning this month — ideas we think are genuinely useful for teams like <strong>{{company}}</strong>.</p>
<ul>
<li><strong>Product update:</strong> a short summary of the newest improvements.</li>
<li><strong>From the blog:</strong> one practical guide you can apply this week.</li>
<li><strong>Community highlight:</strong> a story worth your time.</li>
</ul>
<p>Thanks for reading — reply anytime with feedback or topics you'd like to see next.</p>
<p>Best,<br/>[Your name]</p>`),
  },
];

async function seedTemplates(userId) {
  const map = new Map();
  for (const t of TEMPLATES) {
    const bodyText = htmlToText(t.bodyHtml);
    const created = await prisma.emailTemplate.create({
      data: {
        userId,
        name: t.name,
        description: t.description,
        category: t.category,
        subject: t.subject,
        bodyHtml: t.bodyHtml,
        bodyText,
      },
    });
    map.set(t.name, created);
  }
  return map;
}

async function seedGroups(userId) {
  const map = new Map();
  for (const g of GROUPS) {
    const group = await prisma.contactGroup.create({
      data: { userId, name: g.name, description: g.description, color: g.color },
    });
    map.set(g.name, group);
  }
  return map;
}

async function seedContacts(userId, groupMap) {
  const map = new Map();
  for (const c of CONTACTS) {
    const created = await prisma.contact.create({
      data: {
        userId,
        email: c.email,
        name: c.name,
        company: c.company || null,
        phone: c.phone || null,
        notes: c.notes || null,
        tags: c.tags || [],
        source: c.source || 'seed',
        consentStatus: c.consentStatus || 'subscribed',
        suppressionStatus: c.suppressionStatus || 'active',
        groups: {
          create: (c.groups || [])
            .map((name) => groupMap.get(name))
            .filter(Boolean)
            .map((g) => ({ groupId: g.id })),
        },
      },
    });
    map.set(c.email, created);
  }
  return map;
}

async function seedFollowups(userId, accountId, templates, contacts) {
  const s1 = templates.get('Application follow-up');
  const s2 = templates.get('Thank you after interview');
  const s3 = templates.get('Client project check-in');
  if (!s1 || !s2 || !s3) return null;
  const sequence = await prisma.followupSequence.create({
    data: {
      userId,
      name: 'Placement application follow-up',
      description: 'Three-step, low-pressure sequence for application and interview follow-ups. Drafts first so you can review every message.',
      status: 'active',
      accountId,
      maxSteps: 3,
      stopOnReply: true,
      draftFirst: true,
      quietHoursStart: 22 * 60,
      quietHoursEnd: 8 * 60,
      timezone: 'Asia/Kolkata',
      steps: {
        create: [
          { stepOrder: 1, delayMinutes: 2 * 24 * 60, templateId: s1.id },
          { stepOrder: 2, delayMinutes: 5 * 24 * 60, templateId: s2.id },
          { stepOrder: 3, delayMinutes: 9 * 24 * 60, templateId: s3.id },
        ],
      },
    },
  });
  // Enroll one eligible contact so the Follow-ups page has a live example (first draft is ~2 days out).
  const priya = contacts.get('priya.sharma@northstarlabs.io');
  if (priya && priya.consentStatus === 'subscribed' && priya.suppressionStatus === 'active') {
    const nextRunAt = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    await prisma.followupEnrollment.create({
      data: {
        sequenceId: sequence.id,
        userId,
        contactId: priya.id,
        accountId,
        status: 'active',
        currentStep: 0,
        nextRunAt,
        events: { create: { stepOrder: 1, status: 'planned', scheduledFor: nextRunAt } },
      },
    });
  }
  return sequence;
}

async function seedWorkflows(userId, templates) {
  const definitions = [
    {
      name: 'Label & summarize client mail',
      description: 'When a client domain emails you, apply the Clients label, generate an AI summary and drop a reminder to respond.',
      status: 'active',
      maxRunsPerDay: 100,
      definitionJson: {
        trigger: { type: 'new_gmail_message', config: {} },
        conditions: {
          operator: 'any',
          rules: [
            { field: 'sender_domain', operator: 'equals', value: 'brightside.co' },
            { field: 'sender_domain', operator: 'equals', value: 'designloop.studio' },
          ],
        },
        actions: [
          { type: 'apply_label', config: { labelName: 'Clients' } },
          { type: 'generate_summary', config: { maxPoints: 4 } },
          { type: 'create_reminder', config: { title: 'Respond to {{sender}}', message: '{{subject}} — {{preview}}' } },
        ],
      },
    },
    {
      name: 'Interview invite → draft reply',
      description: 'When a recruiter writes about an interview, prepare an AI reply draft for your review. Nothing is sent automatically.',
      status: 'active',
      maxRunsPerDay: 50,
      definitionJson: {
        trigger: { type: 'new_gmail_message', config: {} },
        conditions: {
          operator: 'any',
          rules: [
            { field: 'subject', operator: 'contains', value: 'interview' },
            { field: 'sender_domain', operator: 'ends_with', value: 'northstarlabs.io' },
          ],
        },
        actions: [
          { type: 'create_draft', config: { mode: 'ai', tone: 'professional', instruction: 'Thank them for the invitation, express enthusiasm, and propose two concrete time windows for the call this week. Ask for the role overview if not attached.' } },
          { type: 'notify_user', config: { title: 'Reply draft ready', message: 'A draft reply to {{sender}} is waiting in Drafts.' } },
        ],
      },
    },
    {
      name: 'No reply in 48 hours → remind me',
      description: 'For sent emails that have not received a reply within 48 hours, create a reminder so you can follow up. Starts paused — activate when ready.',
      status: 'paused',
      maxRunsPerDay: 50,
      definitionJson: {
        trigger: { type: 'no_reply_after', config: { minutes: 2880 } },
        conditions: { operator: 'all', rules: [] },
        actions: [
          { type: 'create_reminder', config: { title: 'No reply yet', message: '{{subject}} has had no reply for 48 hours. Consider a short follow-up.' } },
        ],
      },
    },
    {
      name: 'Welcome new contacts',
      description: 'Notify yourself whenever a new contact is added, with a ready-to-review intro draft concept.',
      status: 'draft',
      maxRunsPerDay: 100,
      definitionJson: {
        trigger: { type: 'contact_created', config: {} },
        conditions: { operator: 'all', rules: [] },
        actions: [
          { type: 'notify_user', config: { title: 'New contact added', message: '{{name}} ({{email}}) was added to your contacts.' } },
        ],
      },
    },
  ];
  const created = [];
  for (const d of definitions) {
    const wf = await prisma.automationWorkflow.create({
      data: {
        userId,
        name: d.name,
        description: d.description,
        definitionJson: d.definitionJson,
        status: d.status,
        version: 1,
        maxRunsPerDay: d.maxRunsPerDay,
      },
    });
    created.push(wf);
  }
  return created;
}

async function seedCampaign(userId, accountId, templates, contacts) {
  const tpl = templates.get('Monthly newsletter intro');
  if (!tpl) return null;
  const recipients = [...contacts.values()].filter(
    (c) =>
      c.consentStatus === 'subscribed' &&
      c.suppressionStatus === 'active' &&
      !c.archived &&
      ['Clients', 'Community', 'Finance'].some((g) => (CONTACTS.find((x) => x.email === c.email)?.groups || []).includes(g)),
  );
  const campaign = await prisma.campaign.create({
    data: {
      userId,
      name: 'Monthly product update — sample',
      description: 'Sample draft campaign. Review the copy, adjust recipients, then schedule or send from Campaigns.',
      status: 'draft',
      templateId: tpl.id,
      connectedAccountId: accountId,
      sendIntervalSeconds: 8,
      recipients: {
        create: recipients.map((c) => ({ contactId: c.id })),
      },
    },
  });
  return campaign;
}

async function seedScheduledEmail(userId, account, templates, contacts) {
  if (!account) return null;
  const priya = contacts.get('priya.sharma@northstarlabs.io');
  const to = priya ? [priya.email] : [];
  if (!to.length) return null;
  // Schedule for ~2 days ahead at 04:00 UTC (9:30 AM IST) — a sensible business-hours slot.
  const when = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  when.setUTCHours(4, 0, 0, 0);
  if (when.getTime() <= Date.now() + 60 * 60 * 1000) when.setTime(when.getTime() + 24 * 60 * 60 * 1000);
  const html = h(`<p>Hi Priya,</p>
<p>Thank you for the interview invitation for the Frontend Engineer role at Northstar Labs — I'd be glad to join a first-round conversation.</p>
<p>I'm available <strong>Tuesday between 3:00 and 5:00 PM IST</strong> or <strong>Wednesday between 11:00 AM and 1:00 PM IST</strong>. If neither works, feel free to suggest another slot and I'll do my best to adjust.</p>
<p>Looking forward to speaking with you,</p>
<p>[Your name]</p>`);
  const scheduled = await prisma.scheduledEmail.create({
    data: {
      userId,
      accountId: account.id,
      payload: {
        to,
        cc: [],
        bcc: [],
        subject: 'Re: Interview invitation — Frontend Engineer at Northstar Labs',
        bodyHtml: html,
        bodyText: htmlToText(html),
      },
      scheduledAt: when,
      timezone: 'Asia/Kolkata',
      status: 'pending',
      idempotencyKey: `onboarding:${userId}:scheduled-interview-reply`,
    },
  });
  return scheduled;
}

/**
 * Seed starter data for a user so the workspace is immediately useful in demo/local mode.
 * Idempotent: runs at most once per user (guarded by an audit record).
 * @returns {Promise<{seeded: boolean}>}
 */
export async function seedUserWorkspace(userId, { accountId = null } = {}) {
  const already = await prisma.auditLog.findFirst({
    where: { userId, action: 'onboarding.workspace_seeded' },
    select: { id: true },
  });
  if (already) return { seeded: false };

  let account = null;
  if (accountId) {
    account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId } });
  } else {
    account = await prisma.connectedAccount.findFirst({
      where: { userId, status: 'connected' },
      orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }],
    });
  }

  // If the user already created substantial content manually, don't add demo noise.
  const [existingTemplates, existingContacts] = await Promise.all([
    prisma.emailTemplate.count({ where: { userId } }),
    prisma.contact.count({ where: { userId } }),
  ]);
  if (existingTemplates > 5 || existingContacts > 5) {
    await writeAudit({
      userId,
      action: 'onboarding.workspace_seeded',
      resourceType: 'workspace',
      metadata: { skipped: true, reason: 'existing_content' },
    });
    return { seeded: false, skipped: true };
  }

  try {
    const [templates, groups] = await Promise.all([seedTemplates(userId), seedGroups(userId)]);
    const contacts = await seedContacts(userId, groups);
    let sequence = null;
    let workflows = [];
    let campaign = null;
    let scheduled = null;
    if (account) {
      sequence = await seedFollowups(userId, account.id, templates, contacts);
    }
    workflows = await seedWorkflows(userId, templates);
    if (account) {
      campaign = await seedCampaign(userId, account.id, templates, contacts);
      scheduled = await seedScheduledEmail(userId, account, templates, contacts);
    }
    const faqs = await seedStarterFaqs(userId);
    await writeAudit({
      userId,
      action: 'onboarding.workspace_seeded',
      resourceType: 'workspace',
      metadata: {
        templates: templates.size,
        groups: groups.size,
        contacts: contacts.size,
        followupSequence: sequence?.id || null,
        workflows: workflows.length,
        campaign: campaign?.id || null,
        scheduledEmail: scheduled?.id || null,
        faqs: faqs.count,
      },
    });
    await createNotification({
      userId,
      type: 'welcome',
      title: 'Your AutoMail workspace is ready',
      message: 'We added starter templates, contacts, a follow-up sequence, sample workflows and a draft campaign so you can explore right away. Everything is editable.',
      link: '/dashboard',
      payload: { onboarding: true },
    }).catch(() => {});
    return {
      seeded: true,
      counts: {
        templates: templates.size,
        groups: groups.size,
        contacts: contacts.size,
        workflows: workflows.length,
        followupSequences: sequence ? 1 : 0,
        campaigns: campaign ? 1 : 0,
        scheduledEmails: scheduled ? 1 : 0,
        faqs: faqs.count,
      },
    };
  } catch (err) {
    logger.warn({ err: err.message, userId }, 'workspace onboarding seed failed');
    throw err;
  }
}
