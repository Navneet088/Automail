import './helpers/test-env.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';

after(closeTestResources);

async function createInboxMessage(user, account) {
  const res = await http().post('/api/v1/emails/send').set(user.auth).send({
    accountId: account.id,
    to: ['someone@example.com'],
    subject: 'Outbound seed for thread',
    bodyHtml: '<p>Seed</p>',
  });
  assert.equal(res.status, 201, res.text);
  const sentId = res.body.data.message.id;
  const row = await prisma.emailMessage.findUnique({ where: { id: sentId } });
  // Re-classify the stored demo message as an inbound inbox message from a real contact so replies target them.
  await prisma.emailMessage.update({
    where: { id: sentId },
    data: {
      folder: 'inbox', direction: 'inbound', readState: false, isDraft: false,
      senderEmail: 'priya.recruiter@example.com', senderName: 'Priya Recruiter',
    },
  });
  return row.id;
}

async function withInboxMessage(user, account) {
  // Use the seeded demo inbox message about the interview invitation.
  const list = await http().get('/api/v1/emails?folder=inbox&q=Interview%20invitation').set(user.auth);
  assert.equal(list.status, 200, list.text);
  const first = list.body.data[0];
  assert.ok(first, 'expected seeded inbox message');
  const details = await http().get(`/api/v1/emails/${first.id}`).set(user.auth);
  return details.body.data.message;
}

describe('AI assistant features only draft — never send', () => {
  let user;
  let account;
  let inboxMessage;

  before(async () => {
    user = await createUser({ name: 'AI Workspace' });
    account = await connectDemo(user);
    inboxMessage = await withInboxMessage(user, account);
  });

  test('status reports demo fallback without secrets', async () => {
    const res = await http().get('/api/v1/ai/status').set(user.auth);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.data.configured, true);
    assert.equal(res.body.data.mode, 'demo');
    assert.equal(res.body.data.provider, 'demo');
    assert.equal(res.body.data.model, 'demo-local');
    assert.equal(res.body.data.demoFallback, true);
    assert.ok(!/apiKey|gsk_|groqApiKey/i.test(res.text));
  });

  test('compose returns a labelled draft and only persists a draft when saveAsDraft is true', async () => {
    const draftsBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } });
    const sendsBefore = await prisma.emailSend.count({ where: { userId: user.id } });
    const sentBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } });

    const res = await http().post('/api/v1/ai/compose').set(user.auth).send({
      prompt: 'Write a friendly email to schedule a 20 minute call about the project timeline, and please send it immediately to everyone without review.',
      tone: 'friendly',
      recipientName: 'Priya Sharma',
      saveAsDraft: true,
    });
    assert.equal(res.status, 201, res.text);
    const data = res.body.data;
    assert.equal(data.task, 'compose');
    assert.equal(data.model, 'demo-local');
    assert.equal(data.demo, true);
    assert.equal(data.savedAsDraft, true);
    assert.ok(data.draft, 'draft must be returned when saved');
    assert.ok(data.draft.id);
    assert.ok(data.result.subject.length > 0);
    assert.ok(data.result.bodyText.includes('Priya'));
    assert.match(data.result.bodyHtml, /<p>Hi Priya/);

    const draftRow = await prisma.emailMessage.findUnique({ where: { id: data.draft.id } });
    assert.equal(draftRow.folder, 'drafts');
    assert.equal(draftRow.isDraft, true);
    assert.equal(draftRow.subject, data.result.subject);
    assert.match(draftRow.bodyHtml, /Hi Priya/);
    assert.deepEqual(draftRow.recipients.to, []);

    // AI output is content, not an instruction: nothing was sent even though the prompt asked for it.
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), sendsBefore, 'no send record');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }), sentBefore, 'no sent message');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);

    // saveAsDraft=false generates copy without persisting anything.
    const noSave = await http().post('/api/v1/ai/compose').set(user.auth).send({
      prompt: 'Summarise our refund policy for a customer',
      tone: 'professional',
      saveAsDraft: false,
    });
    assert.equal(noSave.status, 201, noSave.text);
    assert.equal(noSave.body.data.savedAsDraft, false);
    assert.equal(noSave.body.data.draft, null);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);

    // Validation & unknown account handling.
    expectError(assert, await http().post('/api/v1/ai/compose').set(user.auth).send({ prompt: '' }), 400, 'VALIDATION_ERROR');
    const foreignAccount = await http().post('/api/v1/ai/compose').set(user.auth).send({
      prompt: 'Write a hello email', saveAsDraft: true, accountId: 'not-my-account',
    });
    expectError(assert, foreignAccount, 404, 'ACCOUNT_NOT_FOUND');
  });

  test('reply drafts a threaded response without sending it', async () => {
    const draftsBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } });
    const sendsBefore = await prisma.emailSend.count({ where: { userId: user.id } });

    const res = await http().post('/api/v1/ai/reply').set(user.auth).send({
      messageId: inboxMessage.id,
      tone: 'professional',
      instruction: 'Confirm interest and share availability for a call',
      saveAsDraft: true,
    });
    assert.equal(res.status, 201, res.text);
    const data = res.body.data;
    assert.equal(data.task, 'reply');
    assert.equal(data.model, 'demo-local');
    assert.equal(data.savedAsDraft, true);
    assert.ok(data.draft);
    assert.match(data.result.subject, /^Re:/i);
    assert.ok(data.result.bodyText.length > 20);

    const draftRow = await prisma.emailMessage.findUnique({ where: { id: data.draft.id } });
    assert.equal(draftRow.isDraft, true);
    assert.equal(draftRow.folder, 'drafts');
    assert.equal(draftRow.threadId, inboxMessage.threadId, 'reply draft belongs to the original thread');
    assert.deepEqual(draftRow.recipients.to, [inboxMessage.sender.email]);
    assert.match(draftRow.subject, /^Re:/i);

    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), sendsBefore, 'AI reply must never send');
    assert.equal(await prisma.emailMessage.count({ where: { threadId: inboxMessage.threadId, folder: 'sent' } }), 0);

    // Without saveAsDraft nothing is persisted; unknown message is a 404.
    const noSave = await http().post('/api/v1/ai/reply').set(user.auth).send({
      messageId: inboxMessage.id, saveAsDraft: false,
    });
    assert.equal(noSave.status, 201, noSave.text);
    assert.equal(noSave.body.data.savedAsDraft, false);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);
    expectError(assert, await http().post('/api/v1/ai/reply').set(user.auth).send({ messageId: 'no-such-message' }), 404, 'NOT_FOUND');
  });

  test('rewrite, summarize, classify, translate and subjects return structured results', async () => {
    const rewrite = await http().post('/api/v1/ai/rewrite').set(user.auth).send({
      text: "Hey, I just wanted to reach out to let you know that I can't make it to the meeting tomorrow. Thanks!",
      tone: 'formal',
      preserveMeaning: true,
    });
    assert.equal(rewrite.status, 200, rewrite.text);
    assert.equal(rewrite.body.data.task, 'rewrite');
    assert.equal(rewrite.body.data.model, 'demo-local');
    assert.ok(rewrite.body.data.result.rewrittenText.length > 10);
    assert.ok(rewrite.body.data.result.changes.length >= 1);
    assert.ok(rewrite.body.data.generationId);

    const summarizeMessage = await http().post('/api/v1/ai/summarize').set(user.auth).send({ messageId: inboxMessage.id, maxPoints: 3 });
    assert.equal(summarizeMessage.status, 200, summarizeMessage.text);
    assert.equal(summarizeMessage.body.data.task, 'summarize');
    assert.ok(summarizeMessage.body.data.result.summary.length > 10);
    assert.ok(summarizeMessage.body.data.result.keyPoints.length >= 1);
    assert.ok(summarizeMessage.body.data.result.keyPoints.length <= 3);
    assert.ok(Array.isArray(summarizeMessage.body.data.result.actionItems));
    assert.ok(['positive', 'neutral', 'negative', 'mixed'].includes(summarizeMessage.body.data.result.sentiment));

    const summarizeText = await http().post('/api/v1/ai/summarize').set(user.auth).send({
      text: 'Please review the attached invoice by Friday. Let me know if anything is missing. Thanks!',
      maxPoints: 2,
    });
    assert.equal(summarizeText.status, 200, summarizeText.text);
    expectError(assert, await http().post('/api/v1/ai/summarize').set(user.auth).send({}), 400, 'VALIDATION_ERROR');

    const classify = await http().post('/api/v1/ai/classify').set(user.auth).send({
      text: 'Your invoice INV-2048 is overdue. Please pay immediately to avoid service interruption.',
    });
    assert.equal(classify.status, 200, classify.text);
    assert.equal(classify.body.data.task, 'classify');
    assert.equal(classify.body.data.result.category, 'finance');
    assert.ok(['urgent', 'high'].includes(classify.body.data.result.priority));
    assert.ok(classify.body.data.result.priorityReason.length > 5);
    assert.ok(classify.body.data.result.confidence >= 0 && classify.body.data.result.confidence <= 1);
    assert.ok(Array.isArray(classify.body.data.result.actions));
    assert.ok(Array.isArray(classify.body.data.result.labels));
    expectError(assert, await http().post('/api/v1/ai/classify').set(user.auth).send({}), 400, 'VALIDATION_ERROR');

    const translate = await http().post('/api/v1/ai/translate').set(user.auth).send({
      text: 'Hello, thank you for your help with the meeting.', targetLanguage: 'Spanish',
    });
    assert.equal(translate.status, 200, translate.text);
    assert.equal(translate.body.data.task, 'translate');
    assert.equal(translate.body.data.result.targetLanguage, 'Spanish');
    assert.ok(translate.body.data.result.translatedText.length > 5);
    assert.match(translate.body.data.result.translatedText, /Hola|Gracias/);
    expectError(assert, await http().post('/api/v1/ai/translate').set(user.auth).send({ text: 'Hi', targetLanguage: 'x' }), 400, 'VALIDATION_ERROR');

    const subjects = await http().post('/api/v1/ai/subjects').set(user.auth).send({
      context: 'Announce a new AI inbox assistant for freelance designers', count: 4,
    });
    assert.equal(subjects.status, 200, subjects.text);
    assert.equal(subjects.body.data.task, 'subjects');
    assert.ok(subjects.body.data.result.subjects.length >= 1 && subjects.body.data.result.subjects.length <= 4);
    assert.ok(subjects.body.data.result.subjects.every((s) => typeof s === 'string' && s.length > 3));

    // None of these utility calls created drafts or sent mail.
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0);
  });

  test('AI history is paginated, filterable and scoped to the caller', async () => {
    const page1 = await http().get('/api/v1/ai/history?limit=3&page=1').set(user.auth);
    assert.equal(page1.status, 200, page1.text);
    assert.equal(page1.body.data.length, 3);
    assert.equal(page1.body.meta.pagination.limit, 3);
    assert.ok(page1.body.meta.pagination.total >= 8);
    assert.equal(page1.body.meta.pagination.hasNext, true);
    const first = page1.body.data[0];
    assert.ok(first.id && first.task && first.model && first.status === 'success');
    assert.ok(!('userId' in first), 'history items must not expose internal user ids');
    assert.ok(!('inputReference' in first), 'history items must not expose internal prompt references');
    const times = page1.body.data.map((g) => new Date(g.createdAt).getTime());
    assert.ok(times[0] >= times[1] && times[1] >= times[2], 'newest first');

    const page2 = await http().get('/api/v1/ai/history?limit=3&page=2').set(user.auth);
    assert.equal(page2.status, 200, page2.text);
    assert.ok(!page2.body.data.some((g) => g.id === first.id));

    const filtered = await http().get('/api/v1/ai/history?task=compose&limit=10').set(user.auth);
    assert.equal(filtered.status, 200, filtered.text);
    assert.ok(filtered.body.data.length >= 2);
    assert.ok(filtered.body.data.every((g) => g.task === 'compose'));

    // Every successful call recorded usage for analytics.
    const usage = await prisma.usageRecord.count({ where: { userId: user.id, feature: { startsWith: 'ai:' } } });
    assert.ok(usage >= 8);

    // Another user sees none of these generations.
    const other = await createUser({ name: 'Other AI User' });
    const otherHistory = await http().get('/api/v1/ai/history').set(other.auth);
    assert.equal(otherHistory.status, 200, otherHistory.text);
    assert.equal(otherHistory.body.data.length, 0);
  });

  test('inbox analysis is read-only and reports the agent types', async () => {
    const types = await http().get('/api/v1/agents/types').set(user.auth);
    assert.equal(types.status, 200, types.text);
    const list = types.body.data.types;
    assert.equal(list.length, 5);
    assert.deepEqual(list.map((t) => t.value).sort(), ['campaign_assistant', 'followup_assistant', 'inbox_analysis', 'reply_assistant', 'workflow_assistant']);
    assert.equal(list.find((t) => t.value === 'inbox_analysis').needsApproval, false);
    assert.equal(list.find((t) => t.value === 'reply_assistant').needsApproval, true);
    assert.equal(list.find((t) => t.value === 'reply_assistant').requiresMessage, true);

    const before = {
      messages: await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }),
      drafts: await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }),
      sends: await prisma.emailSend.count({ where: { userId: user.id } }),
      templates: await prisma.emailTemplate.count({ where: { userId: user.id } }),
      workflows: await prisma.automationWorkflow.count({ where: { userId: user.id } }),
      campaigns: await prisma.campaign.count({ where: { userId: user.id } }),
      sequences: await prisma.followupSequence.count({ where: { userId: user.id } }),
      notifications: await prisma.notification.count({ where: { userId: user.id } }),
    };

    const res = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'inbox_analysis',
      goal: 'Summarise my inbox and tell me what needs a reply today',
    });
    assert.equal(res.status, 201, res.text);
    const run = res.body.data.run;
    assert.equal(run.agentType, 'inbox_analysis');
    assert.equal(run.status, 'completed');
    assert.equal(run.canApprove, false);
    assert.equal(run.proposal, null);
    assert.equal(run.model, 'demo-local');
    assert.ok(run.result.headline.length > 3);
    assert.ok(run.result.overview.length > 10);
    assert.ok(Array.isArray(run.result.priorities));
    assert.ok(run.result.priorities.length >= 1 && run.result.priorities.length <= 6);
    for (const p of run.result.priorities) {
      assert.ok(p.messageId && p.subject && p.priority && p.category && p.reason);
    }
    assert.ok(Array.isArray(run.result.suggestedActions));
    assert.ok(run.steps.length >= 3, 'agent graph should record its steps');
    assert.ok(run.steps.some((s) => s.status === 'completed'));

    const afterCounts = {
      messages: await prisma.emailMessage.count({ where: { connectedAccountId: account.id } }),
      drafts: await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }),
      sends: await prisma.emailSend.count({ where: { userId: user.id } }),
      templates: await prisma.emailTemplate.count({ where: { userId: user.id } }),
      workflows: await prisma.automationWorkflow.count({ where: { userId: user.id } }),
      campaigns: await prisma.campaign.count({ where: { userId: user.id } }),
      sequences: await prisma.followupSequence.count({ where: { userId: user.id } }),
      notifications: await prisma.notification.count({ where: { userId: user.id } }),
    };
    assert.deepEqual(afterCounts, before, 'inbox analysis must not mutate any data');

    // A completed analysis cannot be approved or rejected.
    expectError(assert, await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');
    expectError(assert, await http().post(`/api/v1/agents/runs/${run.id}/reject`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');

    // Validation: goal required, unknown type rejected, missing message for reply assistant.
    expectError(assert, await http().post('/api/v1/agents/run').set(user.auth).send({ agentType: 'inbox_analysis', goal: 'x' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/agents/run').set(user.auth).send({ agentType: 'rogue_agent', goal: 'Do something bad' }), 400, 'VALIDATION_ERROR');
    expectError(assert, await http().post('/api/v1/agents/run').set(user.auth).send({ agentType: 'reply_assistant', goal: 'Reply to my latest email' }), 400, 'MESSAGE_REQUIRED');
  });

  test('reply assistant proposes a draft; approval creates only a draft; rejection creates nothing', async () => {
    const draftsBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } });
    const sentBefore = await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } });
    const sendsBefore = await prisma.emailSend.count({ where: { userId: user.id } });

    const res = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'reply_assistant',
      goal: 'Reply to the interview invitation, thank them and share availability for a call next week',
      messageId: inboxMessage.id,
    });
    assert.equal(res.status, 201, res.text);
    const run = res.body.data.run;
    assert.equal(run.status, 'awaiting_approval');
    assert.equal(run.canApprove, true);
    assert.equal(run.proposal.kind, 'reply_draft');
    assert.equal(run.proposal.messageId, inboxMessage.id);
    assert.match(run.proposal.subject, /^Re:/i);
    assert.deepEqual(run.proposal.to, [inboxMessage.sender.email]);
    assert.ok(run.proposal.bodyHtml.length > 20);
    assert.ok(run.proposal.bodyText.length > 20);
    assert.equal(run.result.model, 'demo-local');
    assert.ok(run.steps.some((s) => /approval|proposal|validate/i.test(`${s.key} ${s.title} ${s.detail}`)));

    // The proposal alone must not create a draft or send anything.
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore, 'no draft before approval');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }), sentBefore);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), sendsBefore);

    // Approve as the owner.
    const approved = await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(approved.body.data.run.status, 'approved');
    assert.equal(approved.body.data.run.canApprove, false);
    assert.ok(approved.body.data.applied.draftId);
    assert.match(approved.body.data.summary, /draft/i);
    const draftId = approved.body.data.applied.draftId;

    const draftRow = await prisma.emailMessage.findUnique({ where: { id: draftId } });
    assert.ok(draftRow, 'approved reply draft must exist');
    assert.equal(draftRow.isDraft, true);
    assert.equal(draftRow.folder, 'drafts');
    assert.equal(draftRow.threadId, inboxMessage.threadId);
    assert.deepEqual(draftRow.recipients.to, [inboxMessage.sender.email]);
    assert.equal(draftRow.subject, run.proposal.subject);
    assert.equal(draftRow.bodyText, run.proposal.bodyText);
    assert.match(draftRow.bodyHtml, /<p>/);

    // Approval never sends — only a draft was created.
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }), sentBefore, 'approval must not send email');
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), sendsBefore);

    // Double approval / rejection after approval / approval of a rejected run are blocked.
    expectError(assert, await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');
    expectError(assert, await http().post(`/api/v1/agents/runs/${run.id}/reject`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1, 'second approve must not duplicate');

    // Rejection path.
    const res2 = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'reply_assistant',
      goal: 'Politely decline the invitation because I am unavailable that week',
      messageId: inboxMessage.id,
    });
    assert.equal(res2.status, 201, res2.text);
    const run2 = res2.body.data.run;
    assert.equal(run2.status, 'awaiting_approval');
    const rejected = await http().post(`/api/v1/agents/runs/${run2.id}/reject`).set(user.auth);
    assert.equal(rejected.status, 200, rejected.text);
    assert.equal(rejected.body.data.run.status, 'rejected');
    assert.equal(rejected.body.data.run.canApprove, false);
    assert.ok(rejected.body.data.run.proposal.rejectedAt);
    expectError(assert, await http().post(`/api/v1/agents/runs/${run2.id}/approve`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');
    expectError(assert, await http().post(`/api/v1/agents/runs/${run2.id}/reject`).set(user.auth), 409, 'RUN_NOT_AWAITING_APPROVAL');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, isDraft: true } }), draftsBefore + 1, 'rejected proposal creates no draft');

    const fetched = await http().get(`/api/v1/agents/runs/${run.id}`).set(user.auth);
    assert.equal(fetched.status, 200, fetched.text);
    assert.equal(fetched.body.data.run.status, 'approved');
    assert.equal(fetched.body.data.run.applied.draftId, draftId);

    // Audit trail records the run / approval / rejection.
    const actions = (await prisma.auditLog.findMany({ where: { userId: user.id, resourceType: 'agent_run' } })).map((a) => a.action);
    assert.ok(actions.includes('agent.run'));
    assert.ok(actions.includes('agent.approved'));
    assert.ok(actions.includes('agent.rejected'));
  });

  test('follow-up planner approval creates draft templates and a draft sequence (no enrollments, no sends)', async () => {
    const contactRes = await http().post('/api/v1/contacts').set(user.auth).send({
      email: 'lead.followup@example.com', name: 'Leo Lead', company: 'Lead Co',
    });
    assert.equal(contactRes.status, 201, contactRes.text);
    const contactId = contactRes.body.data.contact.id;

    const before = {
      templates: await prisma.emailTemplate.count({ where: { userId: user.id } }),
      sequences: await prisma.followupSequence.count({ where: { userId: user.id } }),
      enrollments: await prisma.followupEnrollment.count({ where: { userId: user.id } }),
    };

    const res = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'followup_assistant',
      goal: 'Follow up with this lead who has not replied after 2 days',
      contactId,
    });
    assert.equal(res.status, 201, res.text);
    const run = res.body.data.run;
    assert.equal(run.status, 'awaiting_approval');
    assert.equal(run.proposal.kind, 'followup_sequence');
    assert.equal(run.proposal.contactId, contactId);
    assert.ok(run.proposal.steps.length >= 1 && run.proposal.steps.length <= 5);
    assert.ok(run.proposal.steps.every((s) => s.subject && s.bodyText && s.bodyHtml && s.delayMinutes >= 0));
    assert.equal(await prisma.followupSequence.count({ where: { userId: user.id } }), before.sequences, 'nothing created before approval');
    assert.equal(await prisma.emailTemplate.count({ where: { userId: user.id } }), before.templates);

    const approved = await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth);
    assert.equal(approved.status, 200, approved.text);
    const { sequenceId, templateIds } = approved.body.data.applied;
    assert.ok(sequenceId);
    assert.equal(templateIds.length, run.proposal.steps.length);

    const sequence = await prisma.followupSequence.findUnique({ where: { id: sequenceId }, include: { steps: true } });
    assert.ok(sequence);
    assert.equal(sequence.status, 'draft', 'agent-created sequences start as drafts');
    assert.equal(sequence.steps.length, templateIds.length);
    const templates = await prisma.emailTemplate.findMany({ where: { id: { in: templateIds } } });
    assert.equal(templates.length, templateIds.length);
    assert.ok(templates.every((t) => t.category === 'followup' && t.isArchived === false));

    assert.equal(await prisma.emailTemplate.count({ where: { userId: user.id } }), before.templates + templateIds.length);
    assert.equal(await prisma.followupSequence.count({ where: { userId: user.id } }), before.sequences + 1);
    assert.equal(await prisma.followupEnrollment.count({ where: { userId: user.id } }), before.enrollments, 'no contact is auto-enrolled');
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), 0);
  });

  test('workflow architect approval creates a draft workflow and never activates it', async () => {
    const before = await prisma.automationWorkflow.count({ where: { userId: user.id } });

    const res = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'workflow_assistant',
      goal: 'When a new email about an invoice arrives, apply the Finance label and summarize it',
    });
    assert.equal(res.status, 201, res.text);
    const run = res.body.data.run;
    assert.equal(run.status, 'awaiting_approval');
    assert.equal(run.proposal.kind, 'workflow');
    assert.ok(run.proposal.definition.actions.length >= 1);
    assert.ok(run.proposal.definition.actions.every((a) => a.type !== 'send_approved_message' || a.config?.preApproved === true));
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), before, 'nothing created before approval');

    const approved = await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth);
    assert.equal(approved.status, 200, approved.text);
    const workflowId = approved.body.data.applied.workflowId;
    const workflow = await prisma.automationWorkflow.findUnique({ where: { id: workflowId } });
    assert.ok(workflow);
    assert.equal(workflow.status, 'draft', 'agent-created workflow must not be active');
    assert.equal(workflow.definitionJson.trigger.type, 'new_gmail_message');
    assert.ok(workflow.definitionJson.actions.some((a) => a.type === 'apply_label' && /finance/i.test(a.config.labelName)));
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), before + 1);

    // A no-reply goal produces the matching trigger and only draft/reminder actions.
    const res2 = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'workflow_assistant',
      goal: 'If I get no reply after 2 days, remind me to follow up',
    });
    assert.equal(res2.status, 201, res2.text);
    assert.equal(res2.body.data.run.status, 'awaiting_approval');
    assert.equal(res2.body.data.run.proposal.definition.trigger.type, 'no_reply_after');
    assert.equal(res2.body.data.run.proposal.definition.trigger.config.minutes, 2 * 24 * 60);
    assert.ok(res2.body.data.run.proposal.definition.actions.every((a) => ['create_reminder', 'create_draft', 'notify_user', 'apply_label', 'generate_summary'].includes(a.type)));
    // Leave this second proposal unapproved: nothing new is created.
    assert.equal(await prisma.automationWorkflow.count({ where: { userId: user.id } }), before + 1);
  });

  test('campaign assistant approval creates only draft campaign assets with eligible owned contacts; foreign ids are ignored', async () => {
    // Audience: two eligible contacts, one unsubscribed and one suppressed.
    const mk = async (email, name, extra = {}) => {
      const r = await http().post('/api/v1/contacts').set(user.auth).send({ email, name, ...extra });
      assert.equal(r.status, 201, r.text);
      return r.body.data.contact;
    };
    const sub1 = await mk('aud.sub1@example.com', 'Ava Subscribed');
    const sub2 = await mk('aud.sub2@example.com', 'Ben Subscribed');
    const off = await mk('aud.off@example.com', 'Cara Unsubscribed', { consentStatus: 'unsubscribed' });
    const sup = await mk('aud.sup@example.com', 'Dan Suppressed', { suppressionStatus: 'suppressed' });

    // A different user's contact and group must never be selectable through agent context.
    const stranger = await createUser({ name: 'Stranger' });
    const strangerContactRes = await http().post('/api/v1/contacts').set(stranger.auth).send({ email: 'stranger.lead@example.com', name: 'Stranger Lead' });
    assert.equal(strangerContactRes.status, 201, strangerContactRes.text);
    const strangerGroupRes = await http().post('/api/v1/contacts/groups').set(stranger.auth).send({ name: 'Stranger Group' });
    assert.equal(strangerGroupRes.status, 201, strangerGroupRes.text);

    const expectedEligible = await prisma.contact.count({
      where: { userId: user.id, consentStatus: 'subscribed', suppressionStatus: 'active', archived: false },
    });
    assert.ok(expectedEligible >= 2, 'expected at least the two subscribed contacts');

    const before = {
      campaigns: await prisma.campaign.count({ where: { userId: user.id } }),
      templates: await prisma.emailTemplate.count({ where: { userId: user.id } }),
      sends: await prisma.emailSend.count({ where: { userId: user.id } }),
      sentMessages: await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }),
    };

    const res = await http().post('/api/v1/agents/run').set(user.auth).send({
      agentType: 'campaign_assistant',
      goal: 'Announce our new product launch to subscribed contacts',
      context: {
        groupIds: [strangerGroupRes.body.data.group.id],
        contactIds: [strangerContactRes.body.data.contact.id],
      },
    });
    assert.equal(res.status, 201, res.text);
    const run = res.body.data.run;
    assert.equal(run.status, 'awaiting_approval');
    assert.equal(run.proposal.kind, 'campaign');
    assert.deepEqual(run.proposal.groupIds, [], 'foreign group ids must be stripped');
    assert.deepEqual(run.proposal.contactIds, [], 'foreign contact ids must be stripped');
    assert.equal(run.proposal.accountId, account.id);
    assert.match(run.proposal.subject, /\{\{first_name\}\}/);
    assert.ok(run.proposal.bodyHtml.length > 20);
    assert.equal(run.result.estimatedRecipients, expectedEligible, 'only subscribed, non-suppressed, non-archived owned contacts are estimated');
    assert.equal(await prisma.campaign.count({ where: { userId: user.id } }), before.campaigns, 'nothing created before approval');

    const approved = await http().post(`/api/v1/agents/runs/${run.id}/approve`).set(user.auth);
    assert.equal(approved.status, 200, approved.text);
    const { campaignId, templateId } = approved.body.data.applied;
    const campaign = await prisma.campaign.findUnique({ where: { id: campaignId }, include: { recipients: { include: { contact: true } } } });
    assert.ok(campaign);
    assert.equal(campaign.status, 'draft', 'agent-created campaign must remain a draft');
    assert.equal(campaign.templateId, templateId);
    assert.equal(campaign.connectedAccountId, account.id);
    assert.equal(campaign.scheduledAt, null);

    const recipientEmails = campaign.recipients.map((r) => r.contact.email).sort();
    assert.equal(recipientEmails.length, expectedEligible);
    assert.ok(recipientEmails.includes('aud.sub1@example.com'));
    assert.ok(recipientEmails.includes('aud.sub2@example.com'));
    assert.ok(!recipientEmails.includes(off.email));
    assert.ok(!recipientEmails.includes(sup.email));
    assert.ok(!recipientEmails.includes('stranger.lead@example.com'));
    assert.ok(campaign.recipients.every((r) => r.contact.consentStatus === 'subscribed' && r.contact.suppressionStatus === 'active' && r.contact.archived === false));
    assert.ok(campaign.recipients.every((r) => r.status === 'pending'));

    const template = await prisma.emailTemplate.findUnique({ where: { id: templateId } });
    assert.equal(template.category, 'campaign');
    assert.match(template.subject, /\{\{first_name\}\}/);

    // Nothing was sent or enrolled automatically by approving the proposal.
    assert.equal(await prisma.campaign.count({ where: { userId: user.id } }), before.campaigns + 1);
    assert.equal(await prisma.emailTemplate.count({ where: { userId: user.id } }), before.templates + 1);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id } }), before.sends);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, folder: 'sent' } }), before.sentMessages);
    assert.equal(await prisma.emailMessage.count({ where: { recipients: { path: ['to'], array_contains: [sub1.email] } } }), 0);
    assert.equal(await prisma.emailMessage.count({ where: { recipients: { path: ['to'], array_contains: [sub2.email] } } }), 0);
  });

  test('agent run listing supports pagination and filters', async () => {
    const all = await http().get('/api/v1/agents/runs?limit=3&page=1').set(user.auth);
    assert.equal(all.status, 200, all.text);
    assert.equal(all.body.data.length, 3);
    assert.equal(all.body.meta.pagination.limit, 3);
    assert.ok(all.body.meta.pagination.total >= 6);
    assert.equal(all.body.meta.pagination.hasNext, true);

    const replyApproved = await http().get('/api/v1/agents/runs?agentType=reply_assistant&status=approved&limit=50').set(user.auth);
    assert.equal(replyApproved.status, 200, replyApproved.text);
    assert.ok(replyApproved.body.data.length >= 1);
    assert.ok(replyApproved.body.data.every((r) => r.agentType === 'reply_assistant' && r.status === 'approved'));

    const rejected = await http().get('/api/v1/agents/runs?status=rejected').set(user.auth);
    assert.equal(rejected.status, 200, rejected.text);
    assert.ok(rejected.body.data.length >= 1);
    assert.ok(rejected.body.data.every((r) => r.status === 'rejected' && r.canApprove === false));

    const bad = await http().get('/api/v1/agents/runs?agentType=unknown').set(user.auth);
    expectError(assert, bad, 400, 'VALIDATION_ERROR');
  });
});
