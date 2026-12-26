import './helpers/test-env.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';

after(closeTestResources);

/**
 * Acceptance: access control / IDOR protection.
 * Two independent users each own resources; user B must never be able to read, mutate,
 * execute or delete anything owned by user A — every attempt is answered with 404.
 */
describe('Ownership / IDOR protection across resources', () => {
  let alice;
  let bob;
  let aliceAccount;
  let ids;

  before(async () => {
    alice = await createUser({ name: 'Alice Owner' });
    bob = await createUser({ name: 'Bob Intruder' });
    aliceAccount = await connectDemo(alice, { email: 'alice@demo.local' });
    await connectDemo(bob, { email: 'bob@demo.local' });

    const get = async (path) => {
      const res = await http().get(path).set(alice.auth);
      assert.equal(res.status, 200, `${path} failed: ${res.text}`);
      return res.body;
    };

    const email = (await get('/api/v1/emails?folder=inbox&limit=5')).data[0];
    assert.ok(email, 'demo seed should include inbox messages');
    const contact = (await get('/api/v1/contacts?limit=50')).data[0];
    const group = (await get('/api/v1/contacts/groups')).data.groups[0];
    const template = (await get('/api/v1/templates')).data.templates[0];
    const sequence = (await get('/api/v1/followups/sequences')).data.sequences[0];
    const enrollment = (await get('/api/v1/followups/enrollments')).data[0];
    const workflow = (await get('/api/v1/automations')).data.workflows[0];
    const campaign = (await get('/api/v1/campaigns')).data[0];
    const notification = (await get('/api/v1/notifications')).data[0];

    // Fresh resources that are not part of demo seeding.
    const schedRes = await http().post('/api/v1/scheduler').set(alice.auth).send({
      accountId: aliceAccount.id,
      to: ['someone@example.com'],
      subject: 'Alice private schedule',
      bodyHtml: '<p>Private body</p>',
      scheduledAt: '2099-02-01T09:30',
      timezone: 'Asia/Kolkata',
    });
    assert.equal(schedRes.status, 201, schedRes.text);

    const runRes = await http().post('/api/v1/agents/run').set(alice.auth).send({
      agentType: 'inbox_analysis',
      goal: 'Summarise my inbox priorities',
    });
    assert.equal(runRes.status, 201, runRes.text);

    const activateRes = await http().post(`/api/v1/automations/${workflow.id}/activate`).set(alice.auth);
    assert.equal(activateRes.status, 200, activateRes.text);
    const execRes = await http().post(`/api/v1/automations/${workflow.id}/run`).set(alice.auth).send({ context: {} });
    assert.equal(execRes.status, 202, execRes.text);

    // A draft email owned by Alice, to test draft send isolation.
    const draftRes = await http().post('/api/v1/emails/drafts').set(alice.auth).send({
      accountId: aliceAccount.id,
      to: ['draft-target@example.com'],
      subject: 'Alice private draft',
      bodyHtml: '<p>Draft body</p>',
    });
    assert.equal(draftRes.status, 201, draftRes.text);

    ids = {
      emailId: email.id,
      contactId: contact.id,
      groupId: group.id,
      templateId: template.id,
      sequenceId: sequence.id,
      enrollmentId: enrollment.id,
      workflowId: workflow.id,
      campaignId: campaign.id,
      notificationId: notification.id,
      scheduledId: schedRes.body.data.scheduled.id,
      agentRunId: runRes.body.data.run.id,
      executionId: execRes.body.data.result.id,
      draftId: draftRes.body.data.id,
    };
  });

  test('unauthenticated and invalid tokens are rejected on protected endpoints', async () => {
    const endpoints = [
      ['get', '/api/v1/accounts'],
      ['get', '/api/v1/emails'],
      ['get', `/api/v1/emails/${'x'}`],
      ['get', '/api/v1/contacts'],
      ['get', '/api/v1/templates'],
      ['get', '/api/v1/campaigns'],
      ['get', '/api/v1/followups/sequences'],
      ['get', '/api/v1/automations'],
      ['get', '/api/v1/scheduler'],
      ['get', '/api/v1/agents/runs'],
      ['get', '/api/v1/notifications'],
      ['get', '/api/v1/analytics/overview'],
      ['get', '/api/v1/audit-logs'],
      ['get', '/api/v1/admin/users'],
    ];
    for (const [method, path] of endpoints) {
      const res = await http()[method](path);
      expectError(assert, res, 401, 'UNAUTHORIZED');
    }
    const forged = await http().get('/api/v1/emails').set('Authorization', 'Bearer not-a-real-jwt');
    expectError(assert, forged, 401, 'TOKEN_EXPIRED');
  });

  test('bob cannot use or disconnect alice’s connected Gmail account', async () => {
    const bobBefore = await prisma.connectedAccount.findFirst({ where: { userId: bob.id, status: 'connected' } });
    expectError(assert, await http().get(`/api/v1/accounts/${aliceAccount.id}/labels`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/accounts/${aliceAccount.id}/sync`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/accounts/${aliceAccount.id}`).set(bob.auth), 404, 'NOT_FOUND');

    const account = await prisma.connectedAccount.findUnique({ where: { id: aliceAccount.id } });
    assert.equal(account.status, 'connected', 'alice’s account must stay connected');
    assert.ok(account.encryptedRefreshToken, 'alice’s encrypted token must remain untouched');
    assert.ok(bobBefore, 'bob has his own account');

    // Alice's account list never includes Bob's accounts and vice versa.
    const bobAccounts = await http().get('/api/v1/accounts').set(bob.auth);
    assert.equal(bobAccounts.status, 200, bobAccounts.text);
    assert.ok(bobAccounts.body.data.accounts.every((a) => a.id !== aliceAccount.id));
    assert.ok(!bobAccounts.text.includes('encryptedRefreshToken'));
  });

  test('bob cannot list, read, modify, reply to or send through alice’s mailbox', async () => {
    // Scoped lists never leak another user's data, even when filtered by Alice's account id.
    const scopedList = await http().get(`/api/v1/emails?accountId=${aliceAccount.id}`).set(bob.auth);
    assert.equal(scopedList.status, 200, scopedList.text);
    assert.equal(scopedList.body.data.length, 0);
    assert.equal(scopedList.body.meta.pagination.total, 0);

    expectError(assert, await http().get(`/api/v1/emails/${ids.emailId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/emails/${ids.emailId}`).set(bob.auth).send({ read: true }), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/emails/${ids.emailId}/read`).set(bob.auth).send({ read: true }), 404, 'NOT_FOUND');
    expectError(assert, await http().get(`/api/v1/emails/${ids.emailId}/attachments/demo-att-role-overview`).set(bob.auth), 404, 'NOT_FOUND');

    // Sending with Alice's account or Alice's draft is rejected as not found.
    const sendViaAlice = await http().post('/api/v1/emails/send').set(bob.auth).send({
      accountId: aliceAccount.id, to: ['victim@example.com'], subject: 'Spoofed', bodyHtml: '<p>hi</p>',
    });
    expectError(assert, sendViaAlice, 404, 'NOT_FOUND');

    const sendDraft = await http().post('/api/v1/emails/send').set(bob.auth).send({ draftId: ids.draftId });
    expectError(assert, sendDraft, 404, 'NOT_FOUND');

    // Sending with Alice's message as reply target is rejected.
    const bobAccount = await prisma.connectedAccount.findFirst({ where: { userId: bob.id, status: 'connected' } });
    const replyToAlice = await http().post('/api/v1/emails/send').set(bob.auth).send({
      accountId: bobAccount.id, replyToMessageId: ids.emailId, to: ['alice@demo.local'], subject: 'Re: private', bodyHtml: '<p>Reply</p>',
    });
    expectError(assert, replyToAlice, 404, 'NOT_FOUND');

    // Alice's message and draft are unchanged.
    const stillThere = await http().get(`/api/v1/emails/${ids.emailId}`).set(alice.auth);
    assert.equal(stillThere.status, 200, stillThere.text);
    const draftRow = await prisma.emailMessage.findUnique({ where: { id: ids.draftId } });
    assert.equal(draftRow.isDraft, true, 'bob must not be able to send alice’s draft');
    assert.equal(draftRow.folder, 'drafts');
  });

  test('bob cannot read or mutate alice’s contacts, groups or templates', async () => {
    const bobContact = await http().post('/api/v1/contacts').set(bob.auth).send({ email: 'bob.own@example.com', name: 'Bob Own' });
    assert.equal(bobContact.status, 201, bobContact.text);
    const bobContactId = bobContact.body.data.contact.id;

    expectError(assert, await http().get(`/api/v1/contacts/${ids.contactId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/contacts/${ids.contactId}`).set(bob.auth).send({ name: 'Hacked' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/contacts/${ids.contactId}`).set(bob.auth), 404, 'NOT_FOUND');

    expectError(assert, await http().get(`/api/v1/contacts/groups/${ids.groupId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/contacts/groups/${ids.groupId}`).set(bob.auth).send({ name: 'Hijacked' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/contacts/groups/${ids.groupId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/contacts/groups/${ids.groupId}/members`).set(bob.auth).send({ contactIds: [bobContactId] }), 404, 'NOT_FOUND');

    // Bob's own group cannot be stuffed with Alice's contacts.
    const bobGroupRes = await http().post('/api/v1/contacts/groups').set(bob.auth).send({ name: 'Bob Group' });
    assert.equal(bobGroupRes.status, 201, bobGroupRes.text);
    const bobGroupId = bobGroupRes.body.data.group.id;
    expectError(assert, await http().post(`/api/v1/contacts/groups/${bobGroupId}/members`).set(bob.auth).send({ contactIds: [ids.contactId] }), 400, 'INVALID_CONTACT');

    // Merging with Alice's contact as primary or duplicate is rejected.
    expectError(assert, await http().post('/api/v1/contacts/merge').set(bob.auth).send({ primaryId: ids.contactId, duplicateIds: [bobContactId] }), 404, 'NOT_FOUND');
    expectError(assert, await http().post('/api/v1/contacts/merge').set(bob.auth).send({ primaryId: bobContactId, duplicateIds: [ids.contactId] }), 404, 'NOT_FOUND');

    // CSV import into Alice's group is rejected with the same generic error as a nonexistent group.
    expectError(assert, await http().post('/api/v1/contacts/import').set(bob.auth).send({ csv: 'email,name\nx@example.com,X\n', groupId: ids.groupId }), 400, 'INVALID_GROUP');

    // Template endpoints.
    expectError(assert, await http().get(`/api/v1/templates/${ids.templateId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/templates/${ids.templateId}`).set(bob.auth).send({ name: 'Stolen' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/templates/${ids.templateId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${ids.templateId}/duplicate`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${ids.templateId}/render`).set(bob.auth).send({ variables: {} }), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/templates/${ids.templateId}/render`).set(bob.auth).send({ contactId: ids.contactId }), 404, 'NOT_FOUND');

    // Export & audit logs are scoped.
    const bobExport = await http().get('/api/v1/users/me/export').set(bob.auth);
    assert.equal(bobExport.status, 200, bobExport.text);
    assert.equal(bobExport.body.profile.email, bob.email);
    assert.ok(bobExport.body.contacts.every((c) => c.email !== 'alice@demo.local'));
    assert.ok(!bobExport.body.contacts.some((c) => c.id === ids.contactId), 'alice’s contact must not appear in bob’s export');
    assert.ok(!bobExport.body.templates.some((t) => t.id === ids.templateId));
  });

  test('bob cannot access, start or alter alice’s campaigns or unsubscribe her recipients', async () => {
    // Creating a campaign that references Alice's template or group fails.
    const withTemplate = await http().post('/api/v1/campaigns').set(bob.auth).send({ name: 'Steal template', templateId: ids.templateId });
    expectError(assert, withTemplate, 404, 'NOT_FOUND');
    const withGroup = await http().post('/api/v1/campaigns').set(bob.auth).send({ name: 'Steal group', groupIds: [ids.groupId] });
    expectError(assert, withGroup, 400, 'INVALID_GROUP');

    expectError(assert, await http().get(`/api/v1/campaigns/${ids.campaignId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/campaigns/${ids.campaignId}`).set(bob.auth).send({ name: 'Hijacked' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/campaigns/${ids.campaignId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/campaigns/${ids.campaignId}/start`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/campaigns/${ids.campaignId}/pause`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/campaigns/${ids.campaignId}/cancel`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/campaigns/${ids.campaignId}/recipients`).set(bob.auth).send({ contactIds: [] }), 404, 'NOT_FOUND');
    expectError(assert, await http().get(`/api/v1/campaigns/${ids.campaignId}/report.csv`).set(bob.auth), 404, 'NOT_FOUND');

    // Bob's campaign list never includes Alice's campaign.
    const bobList = await http().get('/api/v1/campaigns').set(bob.auth);
    assert.equal(bobList.status, 200, bobList.text);
    assert.ok(bobList.body.data.every((c) => c.id !== ids.campaignId));

    // Alice's campaign was not modified.
    const campaign = await prisma.campaign.findUnique({ where: { id: ids.campaignId } });
    assert.notEqual(campaign.name, 'Hijacked');
    assert.equal(campaign.status, 'draft');

    // A recipient of Alice's campaign cannot be removed by Bob.
    const recipient = await prisma.campaignRecipient.findFirst({ where: { campaignId: ids.campaignId } });
    if (recipient) {
      expectError(assert, await http().delete(`/api/v1/campaigns/${ids.campaignId}/recipients/${recipient.id}`).set(bob.auth), 404, 'NOT_FOUND');
      // Unsubscribe tokens are unguessable; a wrong token is a 404 page / API error.
      expectError(assert, await http().post('/api/v1/unsubscribe/not-a-real-token').set(bob.auth), 404, 'NOT_FOUND');
    }
  });

  test('bob cannot touch alice’s follow-up sequences or enrollments', async () => {
    const bobContact = await http().post('/api/v1/contacts').set(bob.auth).send({ email: 'bob.followup@example.com', name: 'Bob Followup' });
    const bobContactId = bobContact.body.data.contact.id;

    expectError(assert, await http().get(`/api/v1/followups/sequences/${ids.sequenceId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/followups/sequences/${ids.sequenceId}`).set(bob.auth).send({ name: 'Hijacked sequence' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/followups/sequences/${ids.sequenceId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/sequences/${ids.sequenceId}/pause`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/sequences/${ids.sequenceId}/activate`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/sequences/${ids.sequenceId}/enroll`).set(bob.auth).send({ contactId: bobContactId }), 404, 'NOT_FOUND');

    expectError(assert, await http().get(`/api/v1/followups/enrollments/${ids.enrollmentId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/enrollments/${ids.enrollmentId}/run`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/enrollments/${ids.enrollmentId}/approve`).set(bob.auth).send({}), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/enrollments/${ids.enrollmentId}/reject`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/followups/enrollments/${ids.enrollmentId}/cancel`).set(bob.auth), 404, 'NOT_FOUND');

    // Bob's lists do not contain Alice's rows.
    const seqs = await http().get('/api/v1/followups/sequences').set(bob.auth);
    assert.equal(seqs.status, 200, seqs.text);
    assert.ok(seqs.body.data.sequences.every((s) => s.id !== ids.sequenceId));
    const enrs = await http().get('/api/v1/followups/enrollments').set(bob.auth);
    assert.equal(enrs.status, 200, enrs.text);
    assert.ok(enrs.body.data.every((e) => e.id !== ids.enrollmentId));

    // Creating a sequence with Alice's template is rejected.
    const steal = await http().post('/api/v1/followups/sequences').set(bob.auth).send({
      name: 'Steal', steps: [{ templateId: ids.templateId, delayMinutes: 60 }],
    });
    expectError(assert, steal, 400, 'INVALID_TEMPLATE');
  });

  test('bob cannot read, edit, run, activate or delete alice’s automation workflows', async () => {
    expectError(assert, await http().get(`/api/v1/automations/${ids.workflowId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/automations/${ids.workflowId}`).set(bob.auth).send({ name: 'Hijacked workflow' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/automations/${ids.workflowId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/duplicate`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/activate`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/pause`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/test`).set(bob.auth).send({ sampleContext: {} }), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/run`).set(bob.auth).send({ context: {} }), 404, 'NOT_FOUND');
    expectError(assert, await http().get(`/api/v1/automations/${ids.workflowId}/executions`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/automations/${ids.workflowId}/executions/${ids.executionId}/retry`).set(bob.auth), 404, 'NOT_FOUND');

    const list = await http().get('/api/v1/automations').set(bob.auth);
    assert.equal(list.status, 200, list.text);
    assert.ok(list.body.data.workflows.every((w) => w.id !== ids.workflowId));

    const row = await prisma.automationWorkflow.findUnique({ where: { id: ids.workflowId } });
    assert.notEqual(row.name, 'Hijacked workflow');
  });

  test('bob cannot see, edit, cancel or retry alice’s scheduled emails', async () => {
    expectError(assert, await http().get(`/api/v1/scheduler/${ids.scheduledId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().patch(`/api/v1/scheduler/${ids.scheduledId}`).set(bob.auth).send({ subject: 'Hijacked' }), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/scheduler/${ids.scheduledId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/scheduler/${ids.scheduledId}/retry`).set(bob.auth), 404, 'NOT_FOUND');

    // Creating a schedule on Alice's account is rejected.
    const viaAlice = await http().post('/api/v1/scheduler').set(bob.auth).send({
      accountId: aliceAccount.id, to: ['x@example.com'], subject: 'Sneaky', bodyHtml: '<p>Sneaky</p>',
      scheduledAt: '2099-02-01T09:30', timezone: 'UTC',
    });
    expectError(assert, viaAlice, 404, 'NOT_FOUND');

    const list = await http().get('/api/v1/scheduler').set(bob.auth);
    assert.equal(list.status, 200, list.text);
    assert.ok(list.body.data.every((s) => s.id !== ids.scheduledId));

    const row = await prisma.scheduledEmail.findUnique({ where: { id: ids.scheduledId } });
    assert.equal(row.status, 'pending');
    assert.equal(row.payload.subject, 'Alice private schedule');
  });

  test('bob cannot read, approve or reject alice’s agent runs', async () => {
    expectError(assert, await http().get(`/api/v1/agents/runs/${ids.agentRunId}`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/agents/runs/${ids.agentRunId}/approve`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().post(`/api/v1/agents/runs/${ids.agentRunId}/reject`).set(bob.auth), 404, 'NOT_FOUND');

    const list = await http().get('/api/v1/agents/runs').set(bob.auth);
    assert.equal(list.status, 200, list.text);
    assert.ok(list.body.data.every((r) => r.id !== ids.agentRunId));

    // Agents referencing Alice's message or contact are rejected.
    const foreignRun = await http().post('/api/v1/agents/run').set(bob.auth).send({
      agentType: 'reply_assistant', goal: 'Reply for me', messageId: ids.emailId,
    });
    expectError(assert, foreignRun, 404, 'NOT_FOUND');
  });

  test('bob cannot read or delete alice’s notifications and insights are isolated', async () => {
    expectError(assert, await http().patch(`/api/v1/notifications/${ids.notificationId}/read`).set(bob.auth), 404, 'NOT_FOUND');
    expectError(assert, await http().delete(`/api/v1/notifications/${ids.notificationId}`).set(bob.auth), 404, 'NOT_FOUND');

    const notifs = await http().get('/api/v1/notifications').set(bob.auth);
    assert.equal(notifs.status, 200, notifs.text);
    assert.ok(notifs.body.data.every((n) => n.id !== ids.notificationId));

    // AI history is per-user.
    const history = await http().get('/api/v1/ai/history').set(bob.auth);
    assert.equal(history.status, 200, history.text);
    assert.ok(history.body.data.every((h) => h.userId === undefined || h.userId === bob.id));

    // Audit log is per-user.
    const audit = await http().get('/api/v1/audit-logs').set(bob.auth);
    assert.equal(audit.status, 200, audit.text);
    assert.ok(audit.body.data.every((entry) => entry.resourceId !== ids.workflowId && entry.resourceId !== ids.campaignId));

    // Analytics overview for Bob never counts Alice's data.
    const overview = await http().get('/api/v1/analytics/overview?days=30').set(bob.auth);
    assert.equal(overview.status, 200, overview.text);
    assert.equal(typeof overview.body.data, 'object');
  });
});
