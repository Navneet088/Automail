import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { runReconciler } from '../src/processors.js';

const NOW = new Date('2026-12-25T12:00:00.000Z');
const noopSteps = {
  reconcileScheduledEmails: async () => ({ processed: 0 }),
  reconcileCampaigns: async () => ({ processed: 0 }),
  processDueFollowups: async () => ({ processed: 0 }),
  reconcileNoReplyWorkflows: async () => ({ processed: 0 }),
  reconcileReplyAgent: async () => ({ processed: 0 }),
  renewExpiringWatches: async () => ({ renewed: 0 }),
};

function fakePrisma(overrides = {}) {
  const deleteMany = (counts) => async () => ({ count: counts });
  return {
    session: { deleteMany: deleteMany(2) },
    verificationToken: { deleteMany: deleteMany(3) },
    oAuthState: { deleteMany: deleteMany(4) },
    webhookEvent: { deleteMany: deleteMany(5) },
    emailMessage: { updateMany: async () => ({ count: 6 }) },
    emailThread: { updateMany: async () => ({ count: 10 }) },
    aiGeneration: { deleteMany: deleteMany(7) },
    agentRun: { deleteMany: deleteMany(8) },
    auditLog: { deleteMany: deleteMany(9) },
    ...overrides,
  };
}

describe('runReconciler', () => {
  test('runs every reconciler step and applies retention during housekeeping', async () => {
    const calls = [];
    const tracked = (name, value) => async () => {
      calls.push(name);
      return value;
    };
    const webhookFilters = [];
    const db = fakePrisma({
      webhookEvent: {
        deleteMany: async (args) => {
          webhookFilters.push(args);
          return { count: 5 };
        },
      },
    });

    const result = await runReconciler({
      prisma: db,
      reconcileScheduledEmails: tracked('scheduled', { processed: 1 }),
      reconcileCampaigns: tracked('campaigns', { processed: 2 }),
      processDueFollowups: tracked('followups', { processed: 3 }),
      reconcileNoReplyWorkflows: tracked('noReply', { processed: 4 }),
      reconcileReplyAgent: tracked('replyAgent', { processed: 5, pending: 0 }),
      renewExpiringWatches: tracked('watches', { renewed: 1 }),
      now: NOW,
    });

    assert.deepEqual(calls.sort(), ['campaigns', 'followups', 'noReply', 'replyAgent', 'scheduled', 'watches']);
    assert.deepEqual(result.scheduledEmails, { processed: 1 });
    assert.deepEqual(result.campaigns, { processed: 2 });
    assert.deepEqual(result.followups, { processed: 3 });
    assert.deepEqual(result.noReplyWorkflows, { processed: 4 });
    assert.deepEqual(result.replyAgent, { processed: 5, pending: 0 });
    assert.deepEqual(result.gmailWatches, { renewed: 1 });
    assert.deepEqual(result.housekeeping, {
      sessions: 2,
      tokens: 3,
      oauthStates: 4,
      webhookEvents: 5,
      retention: {
        messagesRedacted: 6,
        threadsRedacted: 10,
        aiGenerationsDeleted: 7,
        agentRunsDeleted: 8,
        auditLogsDeleted: 9,
      },
    });
    assert.equal(typeof result.durationMs, 'number');
    assert.equal(webhookFilters[0].where.receivedAt.lt.toISOString(), '2026-12-18T12:00:00.000Z');
  });

  test('a failing step or retention rule is reported without aborting the rest of the pass', async () => {
    const ran = [];
    const db = fakePrisma({
      session: { deleteMany: async () => { throw new Error('sessions table locked'); } },
    });

    const result = await runReconciler({
      prisma: db,
      reconcileScheduledEmails: async () => { ran.push('scheduled'); throw new Error('queue timeout'); },
      reconcileCampaigns: async () => { ran.push('campaigns'); return { processed: 0 }; },
      processDueFollowups: async () => { ran.push('followups'); return { processed: 0 }; },
      reconcileNoReplyWorkflows: async () => { ran.push('noReply'); return { processed: 0 }; },
      reconcileReplyAgent: async () => { ran.push('replyAgent'); return { processed: 0 }; },
      renewExpiringWatches: async () => { ran.push('watches'); return { renewed: 0 }; },
      applyRetention: async () => { throw new Error('retention offline'); },
      now: NOW,
    });

    assert.deepEqual(ran, ['scheduled', 'campaigns', 'followups', 'noReply', 'replyAgent', 'watches']);
    assert.equal(result.scheduledEmails.error, 'queue timeout');
    assert.deepEqual(result.campaigns, { processed: 0 });
    assert.equal(result.housekeeping.error, 'sessions table locked');
    assert.deepEqual(result.housekeeping.retention, { error: 'retention offline' });
    assert.equal(typeof result.durationMs, 'number');
  });
});
