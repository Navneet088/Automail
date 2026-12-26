import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { prisma, createUser, connectDemo, closeTestResources } from './helpers/api.js';
import { applyRetentionPolicy, retentionCutoff } from '../src/modules/retention/retention.service.js';

after(closeTestResources);

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date('2026-12-25T12:00:00.000Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * DAY);

const CONFIG = { retentionMessageDays: 365, retentionAiDays: 90, retentionAuditDays: 365 };

async function createMessage(account, userId, tag, { receivedAt, bodyText = 'Confidential body', bodyHtml = '<p>Confidential body</p>', snippet = 'Confidential body' }) {
  const thread = await prisma.emailThread.create({
    data: {
      connectedAccountId: account.id,
      providerThreadId: `retention-thread-${tag}-${userId}`,
      subject: `Retention thread ${tag}`,
      snippet: 'Confidential body',
      latestMessageAt: receivedAt,
    },
  });
  return prisma.emailMessage.create({
    data: {
      threadId: thread.id,
      connectedAccountId: account.id,
      providerMessageId: `retention-msg-${tag}-${userId}`,
      senderEmail: 'sender@example.com',
      recipients: { to: ['owner@example.com'] },
      subject: `Retention subject ${tag}`,
      snippet,
      bodyText,
      bodyHtml,
      receivedAt,
    },
  });
}

describe('Age-based retention', () => {
  test('retentionCutoff returns null for disabled windows and exact timestamps otherwise', () => {
    assert.equal(retentionCutoff(0, NOW), null);
    assert.equal(retentionCutoff(-5, NOW), null);
    assert.equal(retentionCutoff(undefined, NOW), null);
    assert.equal(retentionCutoff('abc', NOW), null);
    assert.equal(retentionCutoff(30, NOW).toISOString(), '2026-11-25T12:00:00.000Z');
  });

  test('old message bodies, AI records and audit events are cleared while recent data survives', async () => {
    const user = await createUser({ name: 'Retention Owner' });
    const account = await connectDemo(user);

    const oldMessage = await createMessage(account, user.id, 'old', { receivedAt: daysAgo(400) });
    const recentMessage = await createMessage(account, user.id, 'recent', { receivedAt: daysAgo(30) });

    const oldGeneration = await prisma.aiGeneration.create({
      data: { userId: user.id, task: 'compose', model: 'test-model', createdAt: daysAgo(100), output: { subject: 'Old' } },
    });
    const recentGeneration = await prisma.aiGeneration.create({
      data: { userId: user.id, task: 'compose', model: 'test-model', createdAt: daysAgo(10), output: { subject: 'Recent' } },
    });
    const oldRun = await prisma.agentRun.create({
      data: { userId: user.id, agentType: 'inbox_analysis', goal: 'Old run', createdAt: daysAgo(100) },
    });
    const recentRun = await prisma.agentRun.create({
      data: { userId: user.id, agentType: 'inbox_analysis', goal: 'Recent run', createdAt: daysAgo(10) },
    });
    const oldAudit = await prisma.auditLog.create({
      data: { userId: user.id, action: 'retention.test.old', resourceType: 'test', resourceId: user.id, createdAt: daysAgo(400) },
    });
    const recentAudit = await prisma.auditLog.create({
      data: { userId: user.id, action: 'retention.test.recent', resourceType: 'test', resourceId: user.id, createdAt: daysAgo(10) },
    });

    const result = await applyRetentionPolicy({ db: prisma, now: NOW, config: CONFIG });
    assert.ok(result.messagesRedacted >= 1, 'at least the seeded old message body was cleared');
    assert.ok(result.threadsRedacted >= 1, 'at least the seeded old thread snippet was cleared');
    assert.ok(result.aiGenerationsDeleted >= 1);
    assert.ok(result.agentRunsDeleted >= 1);
    assert.ok(result.auditLogsDeleted >= 1);

    // Message metadata stays searchable; only the content fields are removed.
    const redacted = await prisma.emailMessage.findUnique({ where: { id: oldMessage.id } });
    assert.equal(redacted.bodyText, '');
    assert.equal(redacted.bodyHtml, null);
    assert.equal(redacted.snippet, null);
    assert.equal(redacted.subject, 'Retention subject old');
    assert.equal(redacted.senderEmail, 'sender@example.com');
    assert.equal((await prisma.emailThread.findUnique({ where: { id: oldMessage.threadId } })).snippet, null);

    const keptMessage = await prisma.emailMessage.findUnique({ where: { id: recentMessage.id } });
    assert.equal(keptMessage.bodyText, 'Confidential body');
    assert.equal(keptMessage.bodyHtml, '<p>Confidential body</p>');
    assert.equal(keptMessage.snippet, 'Confidential body');
    assert.equal((await prisma.emailThread.findUnique({ where: { id: keptMessage.threadId } })).snippet, 'Confidential body');

    assert.equal(await prisma.aiGeneration.findUnique({ where: { id: oldGeneration.id } }), null);
    assert.ok(await prisma.aiGeneration.findUnique({ where: { id: recentGeneration.id } }));
    assert.equal(await prisma.agentRun.findUnique({ where: { id: oldRun.id } }), null);
    assert.ok(await prisma.agentRun.findUnique({ where: { id: recentRun.id } }));
    assert.equal(await prisma.auditLog.findUnique({ where: { id: oldAudit.id } }), null);
    assert.ok(await prisma.auditLog.findUnique({ where: { id: recentAudit.id } }));

    // A second pass is a no-op for the rows already handled.
    const second = await applyRetentionPolicy({ db: prisma, now: NOW, config: CONFIG });
    assert.equal(second.messagesRedacted, 0);
    assert.equal(second.threadsRedacted, 0);
    assert.equal(second.aiGenerationsDeleted, 0);
    assert.equal(second.agentRunsDeleted, 0);
    assert.equal(second.auditLogsDeleted, 0);
  });

  test('zero or negative windows disable the matching retention rule', async () => {
    const user = await createUser({ name: 'Retention Disabled' });
    const account = await connectDemo(user);
    const oldMessage = await createMessage(account, user.id, 'disabled', { receivedAt: daysAgo(900) });
    const oldGeneration = await prisma.aiGeneration.create({
      data: { userId: user.id, task: 'summarize', model: 'test-model', createdAt: daysAgo(900) },
    });
    const oldAudit = await prisma.auditLog.create({
      data: { userId: user.id, action: 'retention.test.keep', resourceType: 'test', resourceId: user.id, createdAt: daysAgo(900) },
    });

    const result = await applyRetentionPolicy({
      db: prisma,
      now: NOW,
      config: { retentionMessageDays: 0, retentionAiDays: -1, retentionAuditDays: 0 },
    });
    assert.deepEqual(result, {
      messagesRedacted: 0, threadsRedacted: 0, aiGenerationsDeleted: 0, agentRunsDeleted: 0, auditLogsDeleted: 0,
    });

    const message = await prisma.emailMessage.findUnique({ where: { id: oldMessage.id } });
    assert.equal(message.bodyText, 'Confidential body');
    assert.equal((await prisma.emailThread.findUnique({ where: { id: oldMessage.threadId } })).snippet, 'Confidential body');
    assert.ok(await prisma.aiGeneration.findUnique({ where: { id: oldGeneration.id } }));
    assert.ok(await prisma.auditLog.findUnique({ where: { id: oldAudit.id } }));
  });
});
