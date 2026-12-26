import { prisma } from '../../config/prisma.js';
import { sanitizeEmailHtml, stripHtml } from '../../utils/html.js';

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

const LABELS = [
  { providerLabelId: 'INBOX', name: 'INBOX', type: 'system', color: '#3b82f6' },
  { providerLabelId: 'SENT', name: 'SENT', type: 'system', color: '#10b981' },
  { providerLabelId: 'DRAFT', name: 'DRAFT', type: 'system', color: '#f59e0b' },
  { providerLabelId: 'TRASH', name: 'TRASH', type: 'system', color: '#ef4444' },
  { providerLabelId: 'SPAM', name: 'SPAM', type: 'system', color: '#f43f5e' },
  { providerLabelId: 'UNREAD', name: 'UNREAD', type: 'system', color: '#6366f1' },
  { providerLabelId: 'STARRED', name: 'STARRED', type: 'system', color: '#f59e0b' },
  { providerLabelId: 'IMPORTANT', name: 'IMPORTANT', type: 'system', color: '#f97316' },
  { providerLabelId: 'Label_placement', name: 'Placement', type: 'user', color: '#6366f1' },
  { providerLabelId: 'Label_clients', name: 'Clients', type: 'user', color: '#0ea5e9' },
  { providerLabelId: 'Label_finance', name: 'Finance', type: 'user', color: '#10b981' },
  { providerLabelId: 'Label_follow_up', name: 'Follow-up', type: 'user', color: '#f59e0b' },
];

function p(html) {
  return sanitizeEmailHtml(html);
}

function buildThreads(account, now) {
  const me = { name: account.displayName || 'You', email: account.email };
  return [
    {
      key: 'northstar',
      subject: 'Interview invitation — Frontend Engineer at Northstar Labs',
      labels: ['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT', 'Label_placement'],
      messages: [
        {
          from: { name: 'Priya Sharma', email: 'priya.sharma@northstarlabs.io' },
          to: [account.email],
          at: new Date(now - 1.2 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT', 'Label_placement'],
          html: p(`<p>Hi there,</p><p>I came across your portfolio and were really impressed by your recent work on collaborative dashboards. We're hiring a <strong>Frontend Engineer</strong> at Northstar Labs and I'd love to invite you to a first-round conversation.</p><p>Would you be available for a 45-minute video call sometime this week? We're flexible on timing and can work around your schedule.</p><p>I've attached a short role overview. Let me know what works best for you.</p><p>Warm regards,<br/>Priya Sharma<br/>Talent Partner, Northstar Labs</p>`),
          attachments: [{ filename: 'Role_Overview_Frontend_Engineer.pdf', mimeType: 'application/pdf', size: 184320, providerAttachmentId: 'demo-att-role-overview' }],
        },
      ],
    },
    {
      key: 'checkout-outage',
      subject: 'Urgent: checkout is down and orders are failing',
      labels: ['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT', 'Label_clients'],
      messages: [
        {
          from: { name: 'Neha Kapoor', email: 'neha@brightside.co' },
          to: [account.email],
          at: new Date(now - 2.4 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'UNREAD', 'STARRED', 'IMPORTANT', 'Label_clients'],
          html: p(`<p>Hi,</p><p>Our <strong>checkout is down</strong> and customers cannot complete payments right now. This needs a fix today — could you reply as soon as possible with what you need from us?</p><p>Thanks,<br/>Neha Kapoor<br/>Brightside</p>`),
        },
      ],
    },
    {
      key: 'damaged-lamp',
      subject: 'Complaint: damaged lamp in order #4821 — refund requested',
      labels: ['INBOX', 'UNREAD', 'IMPORTANT', 'Label_clients'],
      messages: [
        {
          from: { name: 'Rohit Verma', email: 'rohit.verma@clientmail.com' },
          to: [account.email],
          at: new Date(now - 5.5 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'UNREAD', 'IMPORTANT', 'Label_clients'],
          html: p(`<p>Hello,</p><p>My order #4821 arrived yesterday and the desk lamp inside was damaged. The glass shade is cracked and the box was crushed on one side.</p><p>I want a replacement or a refund for this order. I have been a customer for two years and this is really disappointing.</p><p>Regards,<br/>Rohit Verma</p>`),
        },
      ],
    },
    {
      key: 'college-drive',
      subject: 'Placement drive — final year coordination',
      labels: ['INBOX', 'IMPORTANT', 'Label_placement'],
      messages: [
        {
          from: { name: 'Dr. Meera Nair', email: 'meera.nair@college.edu' },
          to: [account.email, 'placement-coordinators@college.edu'],
          at: new Date(now - 4 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'IMPORTANT', 'Label_placement'],
          html: p(`<p>Dear Coordinators,</p><p>The final-year placement drive begins on <strong>12 January</strong>. Please share the updated student eligibility sheet and confirm the volunteer roster for each panel by Friday.</p><p>We will host a short briefing call on Thursday at 4:00 PM in Seminar Hall B.</p><p>Best,<br/>Meera Nair<br/>Training &amp; Placement Officer</p>`),
        },
      ],
    },
    {
      key: 'brightside-invoice',
      subject: 'Invoice #INV-2048 for design retainer',
      labels: ['INBOX', 'UNREAD', 'Label_finance'],
      messages: [
        {
          from: { name: 'Brightside Accounts', email: 'billing@brightside.co' },
          to: [account.email],
          at: new Date(now - 7 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'UNREAD', 'Label_finance'],
          html: p(`<p>Hello,</p><p>Please find attached invoice <strong>#INV-2048</strong> for the December design retainer. The total due is <strong>$2,400.00</strong>, payable within 14 days.</p><p>Thank you for partnering with Brightside.</p><p>Kind regards,<br/>Billing Team</p>`),
          attachments: [{ filename: 'Invoice_INV-2048.pdf', mimeType: 'application/pdf', size: 94208, providerAttachmentId: 'demo-att-invoice-2048' }],
        },
      ],
    },
    {
      key: 'portfolio-feedback',
      subject: 'Quick feedback on your portfolio',
      labels: ['INBOX', 'Label_clients'],
      messages: [
        {
          from: { name: 'Arjun Mehta', email: 'arjun@designloop.studio' },
          to: [account.email],
          at: new Date(now - 2 * DAY),
          folder: 'inbox', labels: ['INBOX', 'Label_clients'],
          html: p(`<p>Hey!</p><p>I spent some time with your portfolio this morning. The case studies are strong — especially the accessibility redesign. One suggestion: make the outcomes more prominent near the top of each project.</p><p>Would you be open to a quick chat next week about a freelance collaboration?</p><p>Cheers,<br/>Arjun</p>`),
        },
        {
          from: me,
          to: ['arjun@designloop.studio'],
          at: new Date(now - 22 * HOUR),
          folder: 'sent', labels: ['SENT', 'Label_clients'],
          html: p(`<p>Hi Arjun,</p><p>Thanks so much for taking the time to review it — really glad the accessibility case study resonated. I'll add measurable outcomes to the top of each project this week.</p><p>I'd love to chat next week. Does Tuesday afternoon work for you?</p><p>Best,<br/>${me.name}</p>`),
        },
      ],
    },
    {
      key: 'brightside-renewal',
      subject: 'Contract renewal — Q1 2027',
      labels: ['INBOX', 'IMPORTANT', 'Label_clients'],
      messages: [
        {
          from: { name: 'Elena Fischer', email: 'elena@brightside.co' },
          to: [account.email],
          at: new Date(now - 1 * DAY - 2 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'IMPORTANT', 'Label_clients'],
          html: p(`<p>Hi,</p><p>Our current retainer wraps up at the end of the quarter. We'd love to continue working together through Q1 2027 with a slightly expanded scope (two additional landing pages per month).</p><p>Could you send over a revised proposal and confirm your availability for a renewal call on <strong>Monday at 3 PM CET</strong>?</p><p>Looking forward to it,<br/>Elena</p>`),
        },
      ],
    },
    {
      key: 'finharbor-followup',
      subject: 'Follow-up on internship application',
      labels: ['INBOX', 'Label_placement'],
      messages: [
        {
          from: { name: 'FinHarbor Talent', email: 'talent@finharbor.com' },
          to: [account.email],
          at: new Date(now - 2 * DAY - 3 * HOUR),
          folder: 'inbox', labels: ['INBOX', 'Label_placement'],
          html: p(`<p>Hello,</p><p>Thank you for applying to the Product Engineering internship at FinHarbor. Our team is currently reviewing applications and will reach out about next steps within the next two weeks.</p><p>In the meantime, feel free to reply with any updated portfolio or GitHub links.</p><p>Best regards,<br/>FinHarbor Talent Team</p>`),
        },
      ],
    },
    {
      key: 'product-weekly',
      subject: 'Your weekly brief: Product & craft',
      labels: ['INBOX'],
      messages: [
        {
          from: { name: 'Product Weekly', email: 'hello@productweekly.co' },
          to: [account.email],
          at: new Date(now - 2 * DAY - 5 * HOUR),
          folder: 'inbox', labels: ['INBOX'],
          headers: { 'list-unsubscribe': '<mailto:unsubscribe@productweekly.co>', 'list-id': 'Product Weekly <weekly.productweekly.co>' },
          html: p(`<p>This week: designing calmer notification systems, a field guide to writing better release notes, and three teardowns of onboarding flows we loved.</p><p><a href="https://example.com/issue">Read the full issue →</a></p>`),
        },
      ],
    },
    {
      key: 'learnhub-promo',
      subject: '20% off your next course — ends Sunday',
      labels: ['INBOX', 'UNREAD'],
      messages: [
        {
          from: { name: 'LearnHub', email: 'offers@learnhub.io' },
          to: [account.email],
          at: new Date(now - 3 * DAY),
          folder: 'inbox', labels: ['INBOX', 'UNREAD'],
          html: p(`<p>Level up this month with 20% off any course. Use code <strong>GROW20</strong> at checkout. Offer ends Sunday at midnight.</p>`),
        },
      ],
    },
    {
      key: 'sent-application',
      subject: 'Application for Frontend Engineer role',
      labels: ['SENT'],
      messages: [
        {
          from: me,
          to: ['careers@finharbor.com'],
          at: new Date(now - 3 * DAY - 4 * HOUR),
          folder: 'sent', labels: ['SENT'],
          html: p(`<p>Dear Hiring Team,</p><p>I'm writing to express my interest in the Frontend Engineer role at FinHarbor. I've attached my resume and a short portfolio overview.</p><p>I would welcome the opportunity to discuss how I can contribute to your product team.</p><p>Kind regards,<br/>${me.name}</p>`),
        },
      ],
    },
    {
      key: 'designweek-draft',
      subject: 'Re: Panel discussion invite',
      labels: ['DRAFT'],
      draft: true,
      messages: [
        {
          from: me,
          to: ['events@designweek.in'],
          at: new Date(now - 3 * HOUR),
          folder: 'drafts', labels: ['DRAFT'], draft: true,
          html: p(`<p>Hi Design Week team,</p><p>Thank you for the invitation to join the panel on accessible interfaces. I'd be glad to participate — could you share the session timing and format?</p>`),
        },
      ],
    },
    {
      key: 'archived-newsletter',
      subject: 'Community meetup recap & slides',
      labels: [],
      messages: [
        {
          from: { name: 'Design Systems Guild', email: 'community@dsguild.org' },
          to: [account.email],
          at: new Date(now - 9 * DAY),
          folder: 'archive', labels: [],
          html: p(`<p>Thanks to everyone who joined last week's meetup! The recording and slides are now available in the community library.</p>`),
        },
      ],
    },
    {
      key: 'trash-scam',
      subject: 'You have won a $500 voucher!!!',
      labels: ['TRASH'],
      messages: [
        {
          from: { name: 'Rewards Center', email: 'promo@rewards-center.example' },
          to: [account.email],
          at: new Date(now - 5 * DAY),
          folder: 'trash', labels: ['TRASH'], trashed: true,
          html: p(`<p>Congratulations! Claim your voucher now by submitting your account details.</p>`),
        },
      ],
    },
    {
      key: 'spam-lottery',
      subject: 'Congratulations! You have won a ₹50,000 prize',
      labels: ['SPAM'],
      messages: [
        {
          from: { name: 'Lucky Prize Team', email: 'winner@lucky-prize.example' },
          to: [account.email],
          at: new Date(now - 9 * HOUR),
          folder: 'spam', labels: ['SPAM'],
          html: p(`<p>Congratulations! You have won a ₹50,000 prize in our lucky draw. Claim your prize now by sharing your bank details.</p>`),
        },
      ],
    },
  ];
}

/** Seed a realistic local demo mailbox for a newly connected demo Gmail account. */
export async function seedDemoMailbox(account) {
  const existing = await prisma.emailMessage.count({ where: { connectedAccountId: account.id } });
  if (existing > 0) return { seeded: false };

  const now = Date.now();
  for (const label of LABELS) {
    await prisma.emailLabel.upsert({
      where: { connectedAccountId_providerLabelId: { connectedAccountId: account.id, providerLabelId: label.providerLabelId } },
      create: { connectedAccountId: account.id, ...label },
      update: { name: label.name, type: label.type, color: label.color },
    });
  }
  const labelRows = await prisma.emailLabel.findMany({ where: { connectedAccountId: account.id } });
  const labelByProviderId = new Map(labelRows.map((l) => [l.providerLabelId, l.id]));

  const threads = buildThreads(account, now);
  let messageCount = 0;
  const seededInbound = [];
  for (const spec of threads) {
    const latest = spec.messages.reduce((max, m) => Math.max(max, m.at.getTime()), 0);
    const thread = await prisma.emailThread.create({
      data: {
        connectedAccountId: account.id,
        providerThreadId: `demo-thread-${spec.key}`,
        subject: spec.subject,
        latestMessageAt: new Date(latest),
        messageCount: spec.messages.length,
      },
    });
    let lastSnippet = '';
    for (let i = 0; i < spec.messages.length; i += 1) {
      const m = spec.messages[i];
      const plain = stripHtml(m.html);
      const snippet = plain.slice(0, 180);
      lastSnippet = snippet;
      const folder = m.folder;
      const providerMessageId = `demo-seed-${spec.key}-${i + 1}`;
      const msg = await prisma.emailMessage.create({
        data: {
          threadId: thread.id,
          connectedAccountId: account.id,
          providerMessageId,
          providerDraftId: m.draft ? `demo-draft-${spec.key}-${i + 1}` : null,
          senderName: m.from.name,
          senderEmail: m.from.email,
          recipients: { to: m.to, cc: [], bcc: [] },
          subject: spec.subject,
          snippet,
          bodyText: plain,
          bodyHtml: m.html,
          receivedAt: m.at,
          direction: folder === 'sent' || folder === 'drafts' ? 'outbound' : 'inbound',
          readState: !(m.labels || []).includes('UNREAD') && folder !== 'inbox' ? true : !(m.labels || []).includes('UNREAD'),
          isStarred: (m.labels || []).includes('STARRED'),
          isArchived: folder === 'archive',
          isTrashed: folder === 'trash',
          isDraft: Boolean(m.draft),
          folder,
          providerLabelIds: m.labels || [],
          ...(m.headers ? { headers: m.headers } : {}),
          attachments: {
            create: (m.attachments || []).map((a) => ({
              providerAttachmentId: a.providerAttachmentId,
              filename: a.filename,
              mimeType: a.mimeType,
              size: a.size,
            })),
          },
        },
      });
      for (const pid of m.labels || []) {
        const labelId = labelByProviderId.get(pid);
        if (labelId) {
          await prisma.messageLabelLink.create({ data: { messageId: msg.id, labelId } });
        }
      }
      messageCount += 1;
      if (msg.direction === 'inbound' && (folder === 'inbox' || folder === 'spam')) seededInbound.push(msg);
    }
    await prisma.emailThread.update({ where: { id: thread.id }, data: { snippet: lastSnippet, messageCount: spec.messages.length } });
  }

  await prisma.connectedAccount.update({
    where: { id: account.id },
    data: {
      syncCursor: String(Date.now()),
      lastSyncedAt: new Date(),
      status: 'connected',
      lastSyncError: null,
    },
  });

  // Register the seeded inbound mail with the AI reply agent (idempotent, best-effort so a
  // failure here never blocks the demo mailbox from connecting).
  let replyLogs = 0;
  try {
    const { registerReplyLogsForMessages } = await import('../reply-agent/reply-agent.service.js');
    const result = await registerReplyLogsForMessages(account, seededInbound, {});
    replyLogs = result.registered;
  } catch {
    // Reconciler / manual scan registers anything missed here later.
  }

  return { seeded: true, threads: threads.length, messages: messageCount, replyLogs };
}
