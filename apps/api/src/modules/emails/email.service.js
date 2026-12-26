import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest, conflict, forbidden, notFound, providerError } from '../../utils/errors.js';
import { sanitizeEmailHtml, stripHtml, textToHtml } from '../../utils/html.js';
import { randomToken } from '../../utils/crypto.js';
import { writeAudit } from '../../utils/audit.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { getEmailProvider } from '../../providers/email-provider.js';
import { getOwnedAccount } from '../gmail/accounts.service.js';
import { storeNormalizedMessage } from '../gmail/sync.service.js';
import { ALLOWED_ATTACHMENT_MIME_TYPES } from '@automail/shared';

// ─── Mapping helpers ─────────────────────────────────────────────────────────

export function mapLabel(label) {
  return { id: label.id, name: label.name, providerLabelId: label.providerLabelId, type: label.type, color: label.color };
}

export function mapAttachment(a) {
  return {
    id: a.id,
    filename: a.filename,
    mimeType: a.mimeType,
    size: a.size,
    contentId: a.contentId,
    downloadable: Boolean(a.providerAttachmentId),
  };
}

export function mapMessage(m, { includeBody = true } = {}) {
  return {
    id: m.id,
    threadId: m.threadId,
    accountId: m.connectedAccountId,
    providerMessageId: m.providerMessageId,
    sender: { name: m.senderName, email: m.senderEmail },
    recipients: m.recipients || { to: [], cc: [], bcc: [] },
    subject: m.subject,
    snippet: m.snippet,
    ...(includeBody ? { bodyText: m.bodyText, bodyHtml: m.bodyHtml } : {}),
    receivedAt: m.receivedAt,
    direction: m.direction,
    read: m.readState,
    starred: m.isStarred,
    archived: m.isArchived,
    trashed: m.isTrashed,
    draft: m.isDraft,
    folder: m.folder,
    providerLabelIds: m.providerLabelIds || [],
    labels: (m.labelLinks || []).map((l) => mapLabel(l.label)),
    attachments: (m.attachments || []).map(mapAttachment),
    draftId: m.providerDraftId || null,
    thread: m.thread
      ? { id: m.thread.id, subject: m.thread.subject, messageCount: m.thread.messageCount, latestMessageAt: m.thread.latestMessageAt }
      : undefined,
  };
}

const messageInclude = {
  attachments: { orderBy: { createdAt: 'asc' } },
  labelLinks: { include: { label: true } },
  thread: { select: { id: true, subject: true, messageCount: true, latestMessageAt: true, providerThreadId: true } },
};

async function findOwnedMessage(userId, messageId, includeExtra = {}) {
  const message = await prisma.emailMessage.findFirst({
    where: { id: messageId, connectedAccount: { userId } },
    include: { ...messageInclude, ...includeExtra },
  });
  if (!message) throw notFound('Email');
  return message;
}

// ─── Attachment validation ───────────────────────────────────────────────────

export function validateAttachments(attachments = []) {
  const maxBytes = env.maxAttachmentMb * 1024 * 1024;
  let total = 0;
  const result = [];
  for (const a of attachments) {
    if (!ALLOWED_ATTACHMENT_MIME_TYPES.includes(a.mimeType)) {
      throw badRequest(`Attachment type "${a.mimeType}" is not allowed`, 'ATTACHMENT_TYPE_NOT_ALLOWED');
    }
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(a.contentBase64.replace(/\s/g, ''))) {
      throw badRequest(`Attachment "${a.filename}" is not valid base64`, 'INVALID_ATTACHMENT');
    }
    const buffer = Buffer.from(a.contentBase64, 'base64');
    if (!buffer.length) throw badRequest(`Attachment "${a.filename}" is empty`, 'INVALID_ATTACHMENT');
    if (a.size !== undefined && Number(a.size) !== buffer.length) {
      throw badRequest(`Attachment "${a.filename}" size does not match its content`, 'INVALID_ATTACHMENT');
    }
    total += buffer.length;
    if (total > maxBytes) {
      throw badRequest(`Attachments exceed the ${env.maxAttachmentMb} MB limit`, 'ATTACHMENT_TOO_LARGE');
    }
    result.push({ filename: a.filename.replace(/[\r\n"]/g, '_'), mimeType: a.mimeType, content: buffer, size: buffer.length });
  }
  return result;
}

function metadataOnly(attachments = []) {
  return attachments.map((a) => ({
    providerAttachmentId: null,
    filename: a.filename,
    mimeType: a.mimeType,
    size: a.size,
    contentId: null,
  }));
}

// ─── Listing / reading ───────────────────────────────────────────────────────

export async function listEmails(userId, query) {
  const { page, limit, folder, accountId, q, labelId, unread, starred, threadId } = query;
  const where = {
    connectedAccount: { userId },
    ...(accountId ? { connectedAccountId: accountId } : {}),
    ...(folder ? { folder } : {}),
    ...(threadId ? { threadId } : {}),
    ...(unread === 'true' ? { readState: false } : {}),
    ...(starred === 'true' ? { isStarred: true } : {}),
    ...(labelId ? { labelLinks: { some: { labelId } } } : {}),
    ...(q
      ? {
          OR: [
            { subject: { contains: q, mode: 'insensitive' } },
            { senderName: { contains: q, mode: 'insensitive' } },
            { senderEmail: { contains: q, mode: 'insensitive' } },
            { snippet: { contains: q, mode: 'insensitive' } },
            { bodyText: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  const [total, unreadCount, rows] = await Promise.all([
    prisma.emailMessage.count({ where }),
    prisma.emailMessage.count({
      where: { connectedAccount: { userId }, ...(accountId ? { connectedAccountId: accountId } : {}), readState: false, folder: { notIn: ['drafts', 'sent', 'trash'] } },
    }),
    prisma.emailMessage.findMany({
      where,
      include: messageInclude,
      orderBy: { receivedAt: 'desc' },
      ...skipTake(page, limit),
    }),
  ]);

  return {
    items: rows.map((m) => mapMessage(m, { includeBody: false })),
    unreadCount,
    pagination: buildPagination(page, limit, total),
  };
}

export async function getEmailDetails(userId, messageId) {
  const message = await findOwnedMessage(userId, messageId, {
    thread: {
      include: {
        messages: {
          orderBy: { receivedAt: 'asc' },
          include: { attachments: true, labelLinks: { include: { label: true } } },
        },
      },
    },
  });
  return {
    message: mapMessage(message, { includeBody: true }),
    threadMessages: message.thread.messages.map((m) => mapMessage(m, { includeBody: true })),
  };
}

// ─── Read state / organization actions ───────────────────────────────────────

export async function modifyEmail(userId, messageId, patch, req = null) {
  const message = await findOwnedMessage(userId, messageId);
  const account = await getOwnedAccount(userId, message.connectedAccountId, { requireConnected: true });
  const add = new Set();
  const remove = new Set();

  if (patch.read !== undefined) {
    if (patch.read) remove.add('UNREAD');
    else add.add('UNREAD');
  }
  if (patch.starred !== undefined) {
    if (patch.starred) add.add('STARRED');
    else remove.add('STARRED');
  }
  if (patch.archived !== undefined) {
    if (patch.archived) {
      remove.add('INBOX');
      if (message.isTrashed) remove.add('TRASH');
    } else {
      add.add('INBOX');
      remove.add('TRASH');
    }
  }
  if (patch.trashed !== undefined) {
    if (patch.trashed) {
      add.add('TRASH');
      remove.add('INBOX');
    } else {
      remove.add('TRASH');
      add.add('INBOX');
    }
  }

  const provider = getEmailProvider(account);
  try {
    await provider.modifyLabels(account, message.providerMessageId, {
      addLabelIds: [...add],
      removeLabelIds: [...remove],
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw providerError('Unable to update this message in Gmail right now.');
  }

  const data = {};
  if (patch.read !== undefined) data.readState = patch.read;
  if (patch.starred !== undefined) data.isStarred = patch.starred;
  if (patch.archived === true) {
    data.isArchived = true;
    if (message.folder === 'inbox' || message.folder === 'trash') data.folder = 'archive';
    data.isTrashed = false;
  }
  if (patch.archived === false) {
    data.isArchived = false;
    if (message.folder === 'archive' || message.folder === 'trash') data.folder = 'inbox';
    data.isTrashed = false;
  }
  if (patch.trashed === true) {
    data.isTrashed = true;
    data.isArchived = false;
    data.folder = 'trash';
  }
  if (patch.trashed === false) {
    data.isTrashed = false;
    data.isArchived = false;
    data.folder = 'inbox';
  }

  const updated = await prisma.emailMessage.update({
    where: { id: message.id },
    data,
    include: messageInclude,
  });
  await writeAudit({
    userId,
    action: 'email.updated',
    resourceType: 'email_message',
    resourceId: message.id,
    metadata: patch,
    ipAddress: req?.ip || null,
  });
  return mapMessage(updated, { includeBody: false });
}

// ─── Sending & drafts ────────────────────────────────────────────────────────

function normalizeAddressList(list) {
  return [...new Set((list || []).map((e) => String(e).toLowerCase().trim()).filter(Boolean))];
}

async function enforceDailySendLimit(account) {
  if (account.isDemo) return;
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const sentToday = await prisma.emailSend.count({
    where: { accountId: account.id, status: 'sent', createdAt: { gte: since } },
  });
  if (sentToday >= env.gmailDailySendLimit) {
    throw new AppError(429, 'GMAIL_DAILY_LIMIT', 'This Gmail account has reached the daily sending limit configured for AutoMail. Try again tomorrow.', { limit: env.gmailDailySendLimit });
  }
}

function replySubject(subject) {
  return /^re:/i.test(subject || '') ? subject : `Re: ${subject || ''}`.trim();
}

async function resolveReplyContext(userId, replyToMessageId, accountId) {
  if (!replyToMessageId) return { replyTo: null, threadProviderId: null, threadId: null };
  const replyTo = await findOwnedMessage(userId, replyToMessageId);
  if (accountId && replyTo.connectedAccountId !== accountId) {
    throw badRequest('The reply target belongs to a different Gmail account', 'ACCOUNT_MISMATCH');
  }
  return {
    replyTo,
    threadProviderId: replyTo.thread?.providerThreadId || null,
    threadId: replyTo.threadId,
  };
}

function cleanBody(input) {
  const bodyHtml = sanitizeEmailHtml(input.bodyHtml || textToHtml(input.bodyText || ''));
  const bodyText = (input.bodyText && input.bodyText.trim()) || stripHtml(bodyHtml);
  if (!bodyHtml || !stripHtml(bodyHtml).trim()) {
    throw badRequest('Email body cannot be empty', 'EMPTY_BODY');
  }
  return { bodyHtml, bodyText };
}

/**
 * Send an approved email immediately (or send an existing draft).
 * Durable idempotency via EmailSend(userId, idempotencyKey) prevents duplicate sends
 * when requests are retried or BullMQ re-delivers a job.
 */
export async function sendEmail(userId, input, req = null) {
  const idempotencyKey = input.idempotencyKey || `auto-${randomToken(12)}`;
  let sendRecord = await prisma.emailSend.findUnique({
    where: { userId_idempotencyKey: { userId, idempotencyKey } },
  });
  if (sendRecord) {
    if (sendRecord.status === 'sent') {
      const existingMessage = sendRecord.providerMessageId
        ? await prisma.emailMessage.findFirst({ where: { connectedAccountId: sendRecord.accountId, providerMessageId: sendRecord.providerMessageId }, include: messageInclude })
        : null;
      return {
        status: 'sent',
        idempotent: true,
        idempotencyKey,
        accountId: sendRecord.accountId,
        providerMessageId: sendRecord.providerMessageId,
        message: existingMessage ? mapMessage(existingMessage) : null,
      };
    }
    if (sendRecord.status === 'sending') {
      throw conflict('This email is already being sent. Please wait a moment.', 'SEND_IN_PROGRESS');
    }
    // Failed attempt: atomically claim it for retry.
    const claimed = await prisma.emailSend.updateMany({
      where: { id: sendRecord.id, status: 'failed' },
      data: { status: 'sending', error: null },
    });
    if (claimed.count !== 1) throw conflict('This email is already being sent. Please wait a moment.', 'SEND_IN_PROGRESS');
    sendRecord = await prisma.emailSend.findUnique({ where: { id: sendRecord.id } });
  }

  let account;
  let draft = null;
  try {
    if (input.draftId) {
      draft = await findOwnedMessage(userId, input.draftId);
      if (!draft.isDraft) throw badRequest('This message is not a draft', 'NOT_A_DRAFT');
      if (!draft.providerDraftId) throw conflict('This draft cannot be sent because its provider draft ID is missing.', 'DRAFT_UNSENDABLE');
      account = await getOwnedAccount(userId, draft.connectedAccountId, { requireConnected: true });
    } else {
      account = await getOwnedAccount(userId, input.accountId, { requireConnected: true });
    }

    await enforceDailySendLimit(account);

    if (!sendRecord) {
      try {
        sendRecord = await prisma.emailSend.create({
          data: {
            userId,
            accountId: account.id,
            idempotencyKey,
            status: 'sending',
          },
        });
      } catch (err) {
        if (err?.code === 'P2002') throw conflict('A send with this idempotency key is already in progress', 'SEND_IN_PROGRESS');
        throw err;
      }
    }
  } catch (err) {
    // If we never claimed a send record, nothing to update. If account lookup failed before creating, fine.
    throw err;
  }

  const provider = getEmailProvider(account);
  let result;
  try {
    if (draft) {
      result = await provider.sendDraft(account, { providerDraftId: draft.providerDraftId, threadProviderId: draft.thread?.providerThreadId });
    } else {
      const { bodyHtml, bodyText } = cleanBody(input);
      const to = normalizeAddressList(input.to);
      if (!to.length) throw badRequest('At least one recipient is required', 'RECIPIENTS_REQUIRED');
      const cc = normalizeAddressList(input.cc);
      const bcc = normalizeAddressList(input.bcc);
      const attachments = validateAttachments(input.attachments || []);
      const replyCtx = await resolveReplyContext(userId, input.replyToMessageId, account.id);
      const subject = replyCtx.replyTo ? (input.subject || replySubject(replyCtx.replyTo.subject)) : input.subject;
      if (!subject) throw badRequest('Subject is required', 'SUBJECT_REQUIRED');

      result = await provider.sendMessage(account, {
        to,
        cc,
        bcc,
        subject,
        bodyHtml,
        bodyText,
        attachments: attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, content: a.content })),
        threadProviderId: replyCtx.threadProviderId || undefined,
      });

      if (!account.isDemo) {
        await storeNormalizedMessage(account, {
          providerMessageId: result.providerMessageId,
          providerThreadId: result.providerThreadId || replyCtx.threadProviderId || `thread-${result.providerMessageId}`,
          senderName: account.displayName || account.email,
          senderEmail: account.email,
          recipients: { to, cc, bcc },
          subject,
          snippet: bodyText.slice(0, 180),
          bodyText,
          bodyHtml,
          receivedAt: new Date(),
          direction: 'outbound',
          readState: true,
          isStarred: false,
          isArchived: false,
          isTrashed: false,
          isDraft: false,
          folder: 'sent',
          providerLabelIds: ['SENT'],
          attachments: metadataOnly(attachments),
        });

        if (replyCtx.replyTo && !replyCtx.replyTo.readState) {
          await prisma.emailMessage.update({ where: { id: replyCtx.replyTo.id }, data: { readState: true } }).catch(() => {});
        }
      }
    }

    await prisma.emailSend.update({
      where: { id: sendRecord.id },
      data: { status: 'sent', providerMessageId: result.providerMessageId, error: null },
    });
    await prisma.usageRecord.create({
      data: { userId, feature: 'email_send', units: 1, metadata: { accountId: account.id, messageId: result.providerMessageId } },
    });
    await writeAudit({
      userId,
      action: draft ? 'email.draft_sent' : 'email.sent',
      resourceType: 'email_message',
      resourceId: result.providerMessageId,
      metadata: { accountId: account.id, draft: Boolean(draft), idempotencyKey },
      ipAddress: req?.ip || null,
    });

    const message = await prisma.emailMessage.findFirst({
      where: { connectedAccountId: account.id, providerMessageId: result.providerMessageId },
      include: messageInclude,
    });
    return {
      status: 'sent',
      idempotent: false,
      idempotencyKey,
      accountId: account.id,
      providerMessageId: result.providerMessageId,
      threadProviderId: result.providerThreadId,
      message: message ? mapMessage(message) : null,
    };
  } catch (err) {
    const safeMessage = err instanceof AppError ? err.message : 'Gmail could not send this email. Please try again.';
    await prisma.emailSend.update({
      where: { id: sendRecord.id },
      data: { status: 'failed', error: safeMessage.slice(0, 300) },
    }).catch(() => {});
    if (err instanceof AppError) throw err;
    const wrapped = providerError(safeMessage);
    wrapped.retryable = err?.retryable !== false;
    wrapped.providerStatus = err?.providerStatus;
    throw wrapped;
  }
}

export async function createDraft(userId, input) {
  const account = await getOwnedAccount(userId, input.accountId, { requireConnected: true });
  const { bodyHtml, bodyText } = input.bodyHtml ? cleanBody({ bodyHtml: input.bodyHtml, bodyText: input.bodyText }) : { bodyHtml: '', bodyText: input.bodyText || '' };
  const to = normalizeAddressList(input.to);
  const cc = normalizeAddressList(input.cc);
  const bcc = normalizeAddressList(input.bcc);
  const attachments = validateAttachments(input.attachments || []);
  const replyCtx = await resolveReplyContext(userId, input.replyToMessageId, account.id);
  const subject = input.subject || (replyCtx.replyTo ? replySubject(replyCtx.replyTo.subject) : '(no subject)');

  const provider = getEmailProvider(account);
  let result;
  try {
    result = await provider.createDraft(account, {
      to,
      cc,
      bcc,
      subject,
      bodyHtml: bodyHtml || '<p></p>',
      bodyText,
      attachments: attachments.map((a) => ({ filename: a.filename, mimeType: a.mimeType, content: a.content })),
      threadProviderId: replyCtx.threadProviderId || undefined,
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw providerError('Gmail could not save this draft right now.');
  }

  if (!account.isDemo) {
    await storeNormalizedMessage(account, {
      providerMessageId: result.providerMessageId,
      providerDraftId: result.providerDraftId,
      providerThreadId: result.providerThreadId || replyCtx.threadProviderId || `thread-${result.providerMessageId}`,
      senderName: account.displayName || account.email,
      senderEmail: account.email,
      recipients: { to, cc, bcc },
      subject,
      snippet: bodyText.slice(0, 180),
      bodyText,
      bodyHtml,
      receivedAt: new Date(),
      direction: 'outbound',
      readState: true,
      isStarred: false,
      isArchived: false,
      isTrashed: false,
      isDraft: true,
      folder: 'drafts',
      providerLabelIds: ['DRAFT'],
      attachments: metadataOnly(attachments),
    });
  }

  const draft = await prisma.emailMessage.findFirst({
    where: { connectedAccountId: account.id, providerMessageId: result.providerMessageId },
    include: messageInclude,
  });
  await writeAudit({ userId, action: 'email.draft_created', resourceType: 'email_message', resourceId: draft?.id, metadata: { accountId: account.id } });
  return mapMessage(draft);
}

export async function updateDraft(userId, draftId, input) {
  const draft = await findOwnedMessage(userId, draftId);
  if (!draft.isDraft) throw badRequest('This message is not a draft', 'NOT_A_DRAFT');
  const account = await getOwnedAccount(userId, draft.connectedAccountId, { requireConnected: true });
  const currentRecipients = draft.recipients || { to: [], cc: [], bcc: [] };
  const to = input.to !== undefined ? normalizeAddressList(input.to) : currentRecipients.to || [];
  const cc = input.cc !== undefined ? normalizeAddressList(input.cc) : currentRecipients.cc || [];
  const bcc = input.bcc !== undefined ? normalizeAddressList(input.bcc) : currentRecipients.bcc || [];
  const subject = input.subject !== undefined ? input.subject : draft.subject;
  const rawHtml = input.bodyHtml !== undefined ? input.bodyHtml : draft.bodyHtml;
  const cleaned = rawHtml && stripHtml(rawHtml).trim()
    ? cleanBody({ bodyHtml: rawHtml, bodyText: input.bodyText !== undefined ? input.bodyText : undefined })
    : { bodyHtml: sanitizeEmailHtml(rawHtml || '<p></p>'), bodyText: input.bodyText ?? draft.bodyText };

  const provider = getEmailProvider(account);
  try {
    await provider.updateDraft(account, {
      providerDraftId: draft.providerDraftId,
      threadProviderId: draft.thread?.providerThreadId,
      to, cc, bcc, subject, bodyHtml: cleaned.bodyHtml, bodyText: cleaned.bodyText,
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw providerError('Gmail could not update this draft right now.');
  }

  const updated = await prisma.emailMessage.update({
    where: { id: draft.id },
    data: {
      recipients: { to, cc, bcc },
      subject: subject || '(no subject)',
      bodyHtml: cleaned.bodyHtml,
      bodyText: cleaned.bodyText,
      snippet: cleaned.bodyText.slice(0, 180),
    },
    include: messageInclude,
  });
  if (updated.threadId) {
    await prisma.emailThread.update({ where: { id: updated.threadId }, data: { subject: updated.subject, snippet: updated.snippet } }).catch(() => {});
  }
  await writeAudit({ userId, action: 'email.draft_updated', resourceType: 'email_message', resourceId: draft.id });
  return mapMessage(updated);
}

// ─── Attachments ─────────────────────────────────────────────────────────────

export async function downloadAttachment(userId, messageId, attachmentId) {
  const message = await findOwnedMessage(userId, messageId);
  const attachment = message.attachments.find((a) => a.id === attachmentId);
  if (!attachment) throw notFound('Attachment');
  if (!attachment.providerAttachmentId) throw notFound('Attachment content');
  const account = await getOwnedAccount(userId, message.connectedAccountId, { requireConnected: true });
  const provider = getEmailProvider(account);
  try {
    const result = await provider.getAttachment(account, {
      providerMessageId: message.providerMessageId,
      providerAttachmentId: attachment.providerAttachmentId,
    });
    await writeAudit({ userId, action: 'email.attachment_downloaded', resourceType: 'email_attachment', resourceId: attachment.id, metadata: { messageId: message.id } });
    return { buffer: result.data, filename: attachment.filename, mimeType: attachment.mimeType };
  } catch (err) {
    if (err instanceof AppError) throw err;
    if (err?.status === 404 || err?.code === 'GMAIL_NOT_FOUND') throw notFound('Attachment');
    throw providerError('Unable to download this attachment from Gmail right now.');
  }
}

// ─── Label operations used by workflows / automation ─────────────────────────

export async function applyLabel(userId, messageId, labelName) {
  const message = await findOwnedMessage(userId, messageId);
  const account = await getOwnedAccount(userId, message.connectedAccountId, { requireConnected: true });
  const name = String(labelName || 'AutoMail').trim().slice(0, 80) || 'AutoMail';
  const provider = getEmailProvider(account);
  const labelInfo = await provider.ensureLabel(account, name);
  const label = await prisma.emailLabel.upsert({
    where: { connectedAccountId_providerLabelId: { connectedAccountId: account.id, providerLabelId: labelInfo.providerLabelId } },
    create: {
      connectedAccountId: account.id,
      providerLabelId: labelInfo.providerLabelId,
      name: labelInfo.name,
      type: labelInfo.type || 'user',
      color: labelInfo.color || '#6366f1',
    },
    update: { name: labelInfo.name },
  });
  await provider.modifyLabels(account, message.providerMessageId, { addLabelIds: [label.providerLabelId], removeLabelIds: [] });
  await prisma.messageLabelLink.upsert({
    where: { messageId_labelId: { messageId: message.id, labelId: label.id } },
    create: { messageId: message.id, labelId: label.id },
    update: {},
  });
  const labelIds = [...new Set([...(message.providerLabelIds || []), label.providerLabelId])];
  await prisma.emailMessage.update({ where: { id: message.id }, data: { providerLabelIds: labelIds } });
  return mapLabel(label);
}

export { logger, forbidden };
