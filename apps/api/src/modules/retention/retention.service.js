import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Returns the cutoff timestamp for a retention window, or null when the window is disabled. */
export function retentionCutoff(days, now = new Date()) {
  const value = Number(days);
  if (!Number.isFinite(value) || value <= 0) return null;
  return new Date(now.getTime() - value * DAY_MS);
}

/**
 * Apply age-based retention windows.
 *
 * - Message bodies and snippets older than RETENTION_MESSAGE_DAYS are cleared; headers,
 *   recipients, labels and attachment metadata stay so the mailbox remains searchable.
 *   Thread preview snippets are cleared when the whole thread is older than the window.
 * - AI generations and agent runs older than RETENTION_AI_DAYS are deleted.
 * - Audit events older than RETENTION_AUDIT_DAYS are deleted (including anonymised rows).
 *
 * A window of 0 disables that rule. All steps are idempotent.
 */
export async function applyRetentionPolicy({ db = prisma, now = new Date(), config = env } = {}) {
  const result = {
    messagesRedacted: 0,
    threadsRedacted: 0,
    aiGenerationsDeleted: 0,
    agentRunsDeleted: 0,
    auditLogsDeleted: 0,
  };

  const messageCutoff = retentionCutoff(config.retentionMessageDays, now);
  if (messageCutoff) {
    const [messages, threads] = await Promise.all([
      db.emailMessage.updateMany({
        where: {
          receivedAt: { lt: messageCutoff },
          OR: [
            { bodyText: { not: '' } },
            { bodyHtml: { not: null } },
            { snippet: { not: '' } },
          ],
        },
        data: { bodyText: '', bodyHtml: null, snippet: null },
      }),
      db.emailThread.updateMany({
        where: { latestMessageAt: { lt: messageCutoff }, snippet: { not: null } },
        data: { snippet: null },
      }),
    ]);
    result.messagesRedacted = messages.count;
    result.threadsRedacted = threads.count;
  }

  const aiCutoff = retentionCutoff(config.retentionAiDays, now);
  if (aiCutoff) {
    const [generations, runs] = await Promise.all([
      db.aiGeneration.deleteMany({ where: { createdAt: { lt: aiCutoff } } }),
      db.agentRun.deleteMany({ where: { createdAt: { lt: aiCutoff } } }),
    ]);
    result.aiGenerationsDeleted = generations.count;
    result.agentRunsDeleted = runs.count;
  }

  const auditCutoff = retentionCutoff(config.retentionAuditDays, now);
  if (auditCutoff) {
    const { count } = await db.auditLog.deleteMany({ where: { createdAt: { lt: auditCutoff } } });
    result.auditLogsDeleted = count;
  }

  return result;
}
