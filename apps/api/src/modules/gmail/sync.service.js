import { prisma } from '../../config/prisma.js';
import { logger } from '../../config/logger.js';
import { env, queuesAvailable } from '../../config/env.js';
import { AppError, conflict, notFound } from '../../utils/errors.js';
import { getEmailProvider } from '../../providers/email-provider.js';
import { QUEUE_NAMES } from '@automail/shared';
import { enqueue } from '../../config/queues.js';

// Bounded first pass for queue-less deployments (Vercel): newest inbox mail first, plus a few
// recent other messages and spam, capped so connect/sync finishes inside the 60 s function limit.
export const INLINE_INITIAL_SYNC_OPTIONS = Object.freeze({
  maxMessages: 50,
  maxSpamMessages: 10,
  inboxFirst: true,
  timeBudgetMs: 15_000,
});

/** Upsert labels returned by a provider into EmailLabel records. */
export async function storeProviderLabels(accountId, labels = []) {
  for (const label of labels) {
    if (!label?.providerLabelId) continue;
    await prisma.emailLabel.upsert({
      where: { connectedAccountId_providerLabelId: { connectedAccountId: accountId, providerLabelId: label.providerLabelId } },
      create: {
        connectedAccountId: accountId,
        providerLabelId: label.providerLabelId,
        name: label.name || label.providerLabelId,
        type: label.type || 'user',
        color: label.color || null,
      },
      update: { name: label.name || label.providerLabelId, type: label.type || 'user', color: label.color || null },
    });
  }
}

/**
 * Store a provider-normalized message, its thread, attachment metadata and label links.
 * Idempotent on (connectedAccountId, providerMessageId).
 */
export async function storeNormalizedMessage(account, m) {
  const thread = await prisma.emailThread.upsert({
    where: { connectedAccountId_providerThreadId: { connectedAccountId: account.id, providerThreadId: m.providerThreadId } },
    create: {
      connectedAccountId: account.id,
      providerThreadId: m.providerThreadId,
      subject: m.subject || '(no subject)',
      snippet: m.snippet || null,
      latestMessageAt: m.receivedAt || new Date(),
      messageCount: 0,
    },
    update: {},
  });

  const existing = await prisma.emailMessage.findUnique({
    where: { connectedAccountId_providerMessageId: { connectedAccountId: account.id, providerMessageId: m.providerMessageId } },
  });

  const messageData = {
    threadId: thread.id,
    connectedAccountId: account.id,
    providerMessageId: m.providerMessageId,
    senderName: m.senderName || null,
    senderEmail: m.senderEmail || 'unknown@unknown',
    recipients: m.recipients || { to: [], cc: [], bcc: [] },
    subject: m.subject || '(no subject)',
    snippet: m.snippet || (m.bodyText || '').slice(0, 180),
    bodyText: m.bodyText || '',
    bodyHtml: m.bodyHtml || null,
    receivedAt: m.receivedAt || new Date(),
    direction: m.direction || 'inbound',
    readState: Boolean(m.readState),
    isStarred: Boolean(m.isStarred),
    isArchived: Boolean(m.isArchived),
    isTrashed: Boolean(m.isTrashed),
    isDraft: Boolean(m.isDraft),
    folder: m.folder || 'inbox',
    providerLabelIds: m.providerLabelIds || [],
    ...(m.providerDraftId !== undefined ? { providerDraftId: m.providerDraftId } : {}),
    ...(m.headers !== undefined ? { headers: m.headers } : {}),
  };

  let message;
  if (existing) {
    message = await prisma.emailMessage.update({ where: { id: existing.id }, data: messageData });
    await prisma.emailAttachment.deleteMany({ where: { messageId: message.id } });
  } else {
    message = await prisma.emailMessage.create({ data: messageData });
  }

  if (m.attachments?.length) {
    await prisma.emailAttachment.createMany({
      data: m.attachments.map((a) => ({
        messageId: message.id,
        providerAttachmentId: a.providerAttachmentId || null,
        filename: a.filename || 'attachment',
        mimeType: a.mimeType || 'application/octet-stream',
        size: Number(a.size) || 0,
        contentId: a.contentId || null,
      })),
    });
  }

  // Rebuild label links for labels that exist locally.
  const labels = await prisma.emailLabel.findMany({
    where: { connectedAccountId: account.id, providerLabelId: { in: m.providerLabelIds || [] } },
    select: { id: true },
  });
  await prisma.messageLabelLink.deleteMany({ where: { messageId: message.id } });
  if (labels.length) {
    await prisma.messageLabelLink.createMany({
      data: labels.map((l) => ({ messageId: message.id, labelId: l.id })),
      skipDuplicates: true,
    });
  }

  // Refresh thread aggregate.
  const agg = await prisma.emailMessage.aggregate({
    where: { threadId: thread.id },
    _count: { _all: true },
    _max: { receivedAt: true },
  });
  const newest = await prisma.emailMessage.findFirst({
    where: { threadId: thread.id },
    orderBy: { receivedAt: 'desc' },
    select: { subject: true, snippet: true },
  });
  await prisma.emailThread.update({
    where: { id: thread.id },
    data: {
      messageCount: agg._count._all,
      latestMessageAt: agg._max.receivedAt || thread.latestMessageAt,
      ...(newest?.subject ? { subject: newest.subject } : {}),
      ...(newest?.snippet ? { snippet: newest.snippet } : {}),
    },
  });

  return { message, thread, created: !existing };
}

async function deleteProviderMessages(accountId, providerMessageIds = []) {
  if (!providerMessageIds.length) return 0;
  const affected = await prisma.emailMessage.findMany({
    where: { connectedAccountId: accountId, providerMessageId: { in: providerMessageIds } },
    select: { id: true, threadId: true },
  });
  if (!affected.length) return 0;
  await prisma.emailMessage.deleteMany({ where: { id: { in: affected.map((m) => m.id) } } });
  const threadIds = [...new Set(affected.map((m) => m.threadId))];
  for (const threadId of threadIds) {
    const remaining = await prisma.emailMessage.findMany({
      where: { threadId },
      orderBy: { receivedAt: 'desc' },
      select: { subject: true, snippet: true, receivedAt: true },
    });
    if (!remaining.length) {
      await prisma.emailThread.delete({ where: { id: threadId } }).catch(() => {});
    } else {
      await prisma.emailThread.update({
        where: { id: threadId },
        data: {
          messageCount: remaining.length,
          latestMessageAt: remaining[0].receivedAt,
          subject: remaining[0].subject,
          snippet: remaining[0].snippet,
        },
      });
    }
  }
  return affected.length;
}

// Dynamically imported so sync.service can be imported by email.service without a static
// circular dependency on the reply agent (which imports sendEmail from email.service).
async function registerReplyCandidates(account, candidates, options) {
  if (!candidates.length) return { registered: 0 };
  try {
    const { registerReplyLogsForMessages } = await import('../reply-agent/reply-agent.service.js');
    const result = await registerReplyLogsForMessages(account, candidates, options);
    return { registered: result.registered };
  } catch (err) {
    logger.warn({ accountId: account.id, err: err.message }, 'reply agent log registration failed');
    return { registered: 0, error: true };
  }
}

async function safeWatch(account) {
  if (account.isDemo || !env.googlePubsubTopic) return;
  try {
    const provider = getEmailProvider(account);
    const result = await provider.watch(account);
    if (result) {
      await prisma.connectedAccount.update({
        where: { id: account.id },
        data: {
          watchExpiration: result.expiration,
          watchResourceId: result.resourceId,
          ...(result.historyId ? { syncCursor: result.historyId } : {}),
        },
      });
    }
  } catch (err) {
    logger.warn({ accountId: account.id, err: err.message }, 'Gmail watch registration failed');
  }
}

/** Re-register Gmail Pub/Sub watches that expire soon. Called by the worker. */
export async function renewExpiringWatches() {
  if (!env.googlePubsubTopic) return { renewed: 0 };
  const soon = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const accounts = await prisma.connectedAccount.findMany({
    where: { status: 'connected', isDemo: false, OR: [{ watchExpiration: null }, { watchExpiration: { lt: soon } }] },
    take: 50,
  });
  let renewed = 0;
  for (const account of accounts) {
    try {
      const provider = getEmailProvider(account);
      const result = await provider.watch(account);
      if (result) {
        await prisma.connectedAccount.update({
          where: { id: account.id },
          data: { watchExpiration: result.expiration, watchResourceId: result.resourceId },
        });
        renewed += 1;
      }
    } catch (err) {
      logger.warn({ accountId: account.id, err: err.message }, 'Gmail watch renewal failed');
      await prisma.connectedAccount.update({
        where: { id: account.id },
        data: { lastSyncError: 'Gmail push notification renewal failed' },
      });
    }
  }
  return { renewed };
}

/**
 * Synchronize a connected account: initial full window or incremental history sync.
 * Handles expired cursors by safely resyncing.
 */
export async function syncAccount(accountId, { mode = 'auto', inline = false } = {}) {
  const account = await prisma.connectedAccount.findUnique({ where: { id: accountId } });
  if (!account) throw notFound('Connected account');
  if (account.status === 'disconnected') {
    throw conflict('This Gmail account is disconnected. Reconnect it to sync.', 'ACCOUNT_DISCONNECTED');
  }
  const provider = getEmailProvider(account);
  const effectiveMode = mode === 'auto' ? (account.syncCursor ? 'history' : 'initial') : mode;

  try {
    if (effectiveMode === 'initial') {
      const result = await provider.syncInitial(account, inline ? INLINE_INITIAL_SYNC_OPTIONS : {});
      await storeProviderLabels(account.id, result.labels || []);
      let stored = 0;
      const replyCandidates = [];
      for (const m of result.messages || []) {
        const saved = await storeNormalizedMessage(account, m);
        if (saved.created) stored += 1;
        if (saved.message.direction === 'inbound' && ['inbox', 'spam'].includes(saved.message.folder)) {
          replyCandidates.push(saved.message);
        }
      }
      const updated = await prisma.connectedAccount.update({
        where: { id: account.id },
        data: {
          syncCursor: result.cursor || account.syncCursor,
          lastSyncedAt: new Date(),
          lastSyncError: null,
          status: 'connected',
        },
      });
      await safeWatch(updated);
      // The AI reply agent watches recent inbound mail (incl. spam) — capped so an initial
      // backfill can never flood the approvals queue.
      const replyLogs = await registerReplyCandidates(account, replyCandidates, { maxAgeDays: 7, limit: 25 });
      if (result.skipped) {
        logger.warn({ accountId: account.id, skipped: result.skipped }, 'initial sync reached its time budget; older messages were skipped');
      }
      return {
        mode: 'initial',
        processed: result.messages?.length || 0,
        created: stored,
        deleted: 0,
        fullResync: false,
        replyLogs,
        skipped: result.skipped || 0,
      };
    }

    const result = await provider.syncChanges(account, account.syncCursor);
    if (result.fullResyncRequired) {
      const full = await syncAccount(accountId, { mode: 'initial', inline });
      return { ...full, fullResync: true };
    }

    const newInbound = [];
    const replyCandidates = [];
    let processed = 0;
    for (const m of result.changedMessages || []) {
      const saved = await storeNormalizedMessage(account, m);
      if (saved.created && m.direction === 'inbound' && ['inbox', 'spam'].includes(saved.message.folder)) {
        replyCandidates.push(saved.message);
        if (saved.message.folder === 'inbox') newInbound.push({ message: saved.message, thread: saved.thread });
      }
      processed += 1;
    }
    const deleted = await deleteProviderMessages(account.id, result.deletedProviderMessageIds || []);
    await prisma.connectedAccount.update({
      where: { id: account.id },
      data: {
        syncCursor: result.cursor || account.syncCursor,
        lastSyncedAt: new Date(),
        lastSyncError: null,
        status: 'connected',
      },
    });

    if (newInbound.length) {
      try {
        const { onInboundMessages } = await import('../automations/automation.service.js');
        await onInboundMessages(account, newInbound);
      } catch (err) {
        logger.warn({ err: err.message }, 'inbound automation dispatch failed');
      }
    }

    const replyLogs = await registerReplyCandidates(account, replyCandidates, {});
    return { mode: 'history', processed, created: newInbound.length, deleted, fullResync: false, replyLogs };
  } catch (err) {
    const isReauth = err?.code === 'GMAIL_REAUTH_REQUIRED';
    await prisma.connectedAccount.update({
      where: { id: account.id },
      data: {
        lastSyncError: String(err?.message || 'Sync failed').slice(0, 300),
        ...(isReauth ? { status: 'error' } : {}),
      },
    }).catch(() => {});
    throw err;
  }
}

export async function enqueueAccountSync(account, { mode = 'auto', historyId = null } = {}) {
  const job = await enqueue(
    QUEUE_NAMES.GMAIL_SYNC,
    'sync-account',
    { accountId: account.id, userId: account.userId, mode, historyId },
    { jobId: mode === 'history' && historyId ? `gmail-history-${account.id}-${historyId}` : undefined },
  );
  return job;
}

export async function requestAccountSync(userId, accountId) {
  const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId } });
  if (!account) throw notFound('Connected account');
  if (account.status !== 'connected') {
    throw new AppError(409, 'ACCOUNT_NOT_CONNECTED', 'Reconnect this Gmail account before syncing.');
  }
  if (queuesAvailable()) {
    const job = await enqueueAccountSync(account, { mode: 'auto' });
    if (job) return { id: account.id, status: 'queued', queued: true };
    logger.warn({ accountId: account.id }, 'sync queue unavailable; running Gmail sync inline instead');
  }
  const startedAt = Date.now();
  const result = await syncAccount(account.id, { mode: 'auto', inline: true });
  const updated = await prisma.connectedAccount.findUnique({
    where: { id: account.id },
    select: { lastSyncedAt: true },
  });
  return {
    id: account.id,
    status: 'synced',
    queued: false,
    mode: result.mode,
    processed: result.processed,
    created: result.created,
    deleted: result.deleted,
    durationMs: Date.now() - startedAt,
    lastSyncedAt: updated?.lastSyncedAt || null,
  };
}
