import crypto from 'node:crypto';
import { prisma } from '../config/prisma.js';
import { sanitizeEmailHtml, stripHtml, textToHtml } from '../utils/html.js';

function uid() {
  return crypto.randomUUID().replace(/-/g, '').slice(0, 16);
}

function demoAttachmentMeta(attachments = []) {
  return attachments.map((a) => ({
    providerAttachmentId: `demo-att-${uid()}`,
    filename: a.filename,
    mimeType: a.mimeType || 'application/octet-stream',
    size: a.content?.length || a.size || 0,
    contentId: null,
  }));
}

/**
 * Disposable local email provider used only when DEMO_MODE=true.
 * It mirrors GmailProvider's contract against PostgreSQL so every workflow can be
 * exercised locally without Google Cloud credentials.
 */
export class DemoEmailProvider {
  name = 'gmail-demo';

  async _thread(account, { threadProviderId, subject, providerThreadId }) {
    const existingId = threadProviderId || providerThreadId;
    if (existingId) {
      const existing = await prisma.emailThread.findUnique({
        where: { connectedAccountId_providerThreadId: { connectedAccountId: account.id, providerThreadId: existingId } },
      });
      if (existing) return existing;
    }
    return prisma.emailThread.create({
      data: {
        connectedAccountId: account.id,
        providerThreadId: existingId || `demo-thread-${uid()}`,
        subject: subject || '(no subject)',
        latestMessageAt: new Date(),
      },
    });
  }

  async _createMessage(account, thread, data) {
    const id = uid();
    const now = new Date();
    const providerMessageId = `demo-msg-${id}`;
    const message = await prisma.emailMessage.create({
      data: {
        threadId: thread.id,
        connectedAccountId: account.id,
        providerMessageId,
        providerDraftId: data.providerDraftId || null,
        senderName: account.displayName || account.email.split('@')[0],
        senderEmail: account.email,
        recipients: { to: data.to || [], cc: data.cc || [], bcc: data.bcc || [] },
        subject: data.subject || '(no subject)',
        snippet: (data.bodyText || '').slice(0, 180),
        bodyText: data.bodyText || stripHtml(data.bodyHtml || ''),
        bodyHtml: sanitizeEmailHtml(data.bodyHtml || textToHtml(data.bodyText || '')),
        receivedAt: now,
        direction: 'outbound',
        readState: true,
        isDraft: Boolean(data.isDraft),
        folder: data.isDraft ? 'drafts' : 'sent',
        isArchived: false,
        isTrashed: false,
        attachments: { create: demoAttachmentMeta(data.attachments) },
      },
    });
    await prisma.emailThread.update({
      where: { id: thread.id },
      data: {
        subject: data.subject || thread.subject,
        latestMessageAt: now,
        messageCount: { increment: 1 },
        snippet: message.snippet,
      },
    });
    return message;
  }

  async sendMessage(account, message) {
    const thread = await this._thread(account, {
      threadProviderId: message.threadProviderId,
      subject: message.subject,
    });
    if (message.threadProviderId && thread.subject !== message.subject && message.subject) {
      await prisma.emailThread.update({ where: { id: thread.id }, data: { subject: message.subject } });
    }
    const created = await this._createMessage(account, thread, message);
    return { providerMessageId: created.providerMessageId, providerThreadId: thread.providerThreadId };
  }

  async createDraft(account, draft) {
    const thread = await this._thread(account, {
      threadProviderId: draft.threadProviderId,
      subject: draft.subject,
    });
    const created = await this._createMessage(account, thread, {
      ...draft,
      isDraft: true,
      providerDraftId: `demo-draft-${uid()}`,
    });
    return {
      providerDraftId: created.providerDraftId,
      providerMessageId: created.providerMessageId,
      providerThreadId: thread.providerThreadId,
    };
  }

  async updateDraft(account, draft) {
    const existing = await prisma.emailMessage.findFirst({
      where: { connectedAccountId: account.id, providerDraftId: draft.providerDraftId, isDraft: true },
      include: { thread: true },
    });
    if (!existing) {
      const e = new Error('Draft not found');
      e.code = 'GMAIL_NOT_FOUND';
      e.retryable = false;
      throw e;
    }
    const bodyText = draft.bodyText || stripHtml(draft.bodyHtml || '');
    const bodyHtml = sanitizeEmailHtml(draft.bodyHtml || textToHtml(draft.bodyText || ''));
    await prisma.emailMessage.update({
      where: { id: existing.id },
      data: {
        recipients: { to: draft.to || [], cc: draft.cc || [], bcc: draft.bcc || [] },
        subject: draft.subject || '(no subject)',
        bodyText,
        bodyHtml,
        snippet: bodyText.slice(0, 180),
        attachments: draft.attachments
          ? { deleteMany: {}, create: demoAttachmentMeta(draft.attachments) }
          : undefined,
      },
    });
    await prisma.emailThread.update({
      where: { id: existing.threadId },
      data: { subject: draft.subject || existing.thread.subject, snippet: bodyText.slice(0, 180) },
    });
    return {
      providerDraftId: existing.providerDraftId,
      providerMessageId: existing.providerMessageId,
      providerThreadId: existing.thread.providerThreadId,
    };
  }

  async sendDraft(account, draft) {
    const existing = await prisma.emailMessage.findFirst({
      where: { connectedAccountId: account.id, providerDraftId: draft.providerDraftId, isDraft: true },
      include: { thread: true },
    });
    if (!existing) {
      const e = new Error('Draft not found');
      e.code = 'GMAIL_NOT_FOUND';
      e.retryable = false;
      throw e;
    }
    await prisma.emailMessage.update({
      where: { id: existing.id },
      data: {
        isDraft: false,
        folder: 'sent',
        providerDraftId: null,
        receivedAt: new Date(),
        readState: true,
      },
    });
    await prisma.emailThread.update({
      where: { id: existing.threadId },
      data: { latestMessageAt: new Date() },
    });
    return { providerMessageId: existing.providerMessageId, providerThreadId: existing.thread.providerThreadId };
  }

  async modifyLabels(account, providerMessageId, { addLabelIds = [], removeLabelIds = [] }) {
    const message = await prisma.emailMessage.findFirst({
      where: { connectedAccountId: account.id, providerMessageId },
      include: { thread: true },
    });
    if (!message) return { providerLabelIds: [] };
    const add = new Set(addLabelIds);
    const remove = new Set(removeLabelIds);
    const data = {};
    let folder = message.folder;
    let archived = message.isArchived;
    let trashed = message.isTrashed;

    if (add.has('TRASH')) {
      trashed = true;
      archived = false;
      folder = 'trash';
    }
    if (remove.has('TRASH') && trashed) {
      trashed = false;
      folder = remove.has('INBOX') ? 'archive' : 'inbox';
      archived = folder === 'archive';
    }
    if (add.has('INBOX')) {
      archived = false;
      trashed = false;
      if (['inbox', 'archive', 'trash'].includes(folder)) folder = 'inbox';
    }
    if (remove.has('INBOX') && ['inbox'].includes(folder)) {
      folder = 'archive';
      archived = true;
    }
    if (add.has('ARCHIVE')) {
      if (folder === 'inbox') folder = 'archive';
      archived = true;
    }
    if (add.has('UNREAD')) data.readState = false;
    if (remove.has('UNREAD')) data.readState = true;
    if (add.has('STARRED')) data.isStarred = true;
    if (remove.has('STARRED')) data.isStarred = false;
    Object.assign(data, { folder, isArchived: archived, isTrashed: trashed });

    await prisma.emailMessage.update({ where: { id: message.id }, data });

    // User label links
    for (const labelId of addLabelIds) {
      if (['INBOX', 'UNREAD', 'STARRED', 'TRASH', 'ARCHIVE', 'SENT', 'DRAFT'].includes(labelId)) continue;
      const label = await prisma.emailLabel.findFirst({ where: { connectedAccountId: account.id, providerLabelId: labelId } });
      if (label) {
        await prisma.messageLabelLink.upsert({
          where: { messageId_labelId: { messageId: message.id, labelId: label.id } },
          create: { messageId: message.id, labelId: label.id },
          update: {},
        });
      }
    }
    for (const labelId of removeLabelIds) {
      const label = await prisma.emailLabel.findFirst({ where: { connectedAccountId: account.id, providerLabelId: labelId } });
      if (label) {
        await prisma.messageLabelLink.deleteMany({ where: { messageId: message.id, labelId: label.id } });
      }
    }
    const links = await prisma.messageLabelLink.findMany({ where: { messageId: message.id }, include: { label: true } });
    return { providerLabelIds: links.map((l) => l.label.providerLabelId) };
  }

  async ensureLabel(account, name) {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'label';
    const providerLabelId = `Label_${slug}`;
    const existing = await prisma.emailLabel.findUnique({
      where: { connectedAccountId_providerLabelId: { connectedAccountId: account.id, providerLabelId } },
    });
    if (existing) return { providerLabelId: existing.providerLabelId, name: existing.name, type: existing.type, color: existing.color };
    const created = await prisma.emailLabel.create({
      data: { connectedAccountId: account.id, providerLabelId, name, type: 'user', color: '#6366f1' },
    });
    return { providerLabelId: created.providerLabelId, name: created.name, type: created.type, color: created.color };
  }

  async listLabels(account) {
    const labels = await prisma.emailLabel.findMany({ where: { connectedAccountId: account.id } });
    return labels.map((l) => ({ providerLabelId: l.providerLabelId, name: l.name, type: l.type, color: l.color }));
  }

  async syncInitial(account) {
    const [labels, messageCount] = await Promise.all([
      this.listLabels(account),
      prisma.emailMessage.count({ where: { connectedAccountId: account.id } }),
    ]);
    return { cursor: String(Date.now()), labels, messages: [] };
  }

  async syncChanges(account, cursor) {
    return {
      fullResyncRequired: false,
      cursor: String(Date.now()),
      changedMessages: [],
      deletedProviderMessageIds: [],
    };
  }

  async getProfile(account) {
    const [messagesTotal, threadsTotal] = await Promise.all([
      prisma.emailMessage.count({ where: { connectedAccountId: account.id } }),
      prisma.emailThread.count({ where: { connectedAccountId: account.id } }),
    ]);
    return { email: account.email, historyId: String(Date.now()), messagesTotal, threadsTotal };
  }

  async getAttachment(account, { providerMessageId, providerAttachmentId }) {
    const attachment = await prisma.emailAttachment.findFirst({
      where: {
        providerAttachmentId,
        message: { connectedAccountId: account.id, providerMessageId },
      },
    });
    if (!attachment) {
      const e = new Error('Attachment not found');
      e.status = 404;
      throw e;
    }
    const content = `This is a local demo attachment for "${attachment.filename}".\nIn a connected Gmail account, the original file is streamed securely from Gmail.\n`;
    return { data: Buffer.from(content, 'utf8'), size: Buffer.byteLength(content) };
  }

  async watch() {
    return null;
  }

  async revoke() {
    return { revoked: true };
  }
}

export const demoProvider = new DemoEmailProvider();
