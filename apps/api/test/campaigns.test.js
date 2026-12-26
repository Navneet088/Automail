import './helpers/test-env.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';
import { processCampaignBatch, recipientIneligibility } from '../src/modules/campaigns/campaigns.service.js';

after(closeTestResources);

const uniqueSuffix = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function makeContact(user, overrides = {}) {
  const suffix = uniqueSuffix();
  const res = await http().post('/api/v1/contacts').set(user.auth).send({
    email: `campaign.${suffix}@example.com`,
    name: `Campaign Contact ${suffix}`,
    ...overrides,
  });
  if (res.status !== 201) throw new Error(`contact create failed: ${res.status} ${res.text}`);
  return res.body.data.contact;
}

function extractRecipientId(campaign, contactId) {
  const recipient = campaign.recipients.find((r) => r.contactId === contactId);
  assert.ok(recipient, `recipient for contact ${contactId} missing`);
  return recipient.id;
}

describe('Campaigns: consent/suppression enforcement, idempotent batches, unsubscribe and lifecycle', () => {
  let user;
  let account;
  let template;
  let good;
  let unsub;
  let suppressed;
  let pending;
  let bounced;
  let toArchive;

  before(async () => {
    user = await createUser({ name: 'Campaign Owner' });
    account = await connectDemo(user);

    const tpl = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Campaign Greeting',
      category: 'newsletter',
      subject: 'Hello {{first_name}}, a note from {{company}}',
      bodyHtml: '<p>Hi {{first_name}},</p><p>Thanks for being part of {{company}}. Read more at <a href="https://example.com/news">our blog</a>.</p><p><a href="{{unsubscribe_link}}">Unsubscribe</a></p>',
      bodyText: 'Hi {{first_name}}, thanks for being part of {{company}}. Unsubscribe: {{unsubscribe_link}}',
    });
    assert.equal(tpl.status, 201, tpl.text);
    template = tpl.body.data.template;

    good = await makeContact(user, { name: 'Alice Good', company: 'Good Co', consentStatus: 'subscribed', suppressionStatus: 'active' });
    unsub = await makeContact(user, { name: 'Uma Unsub', consentStatus: 'unsubscribed', suppressionStatus: 'active' });
    suppressed = await makeContact(user, { name: 'Sam Suppressed', consentStatus: 'subscribed', suppressionStatus: 'suppressed' });
    pending = await makeContact(user, { name: 'Pat Pending', consentStatus: 'pending', suppressionStatus: 'active' });
    bounced = await makeContact(user, { name: 'Bob Bounced', consentStatus: 'subscribed', suppressionStatus: 'bounced' });
    toArchive = await makeContact(user, { name: 'Ari Archived', consentStatus: 'subscribed', suppressionStatus: 'active' });
  });

  test('eligibility helper reflects consent, suppression and archive state', () => {
    assert.equal(recipientIneligibility({ archived: false, consentStatus: 'subscribed', suppressionStatus: 'active' }), null);
    assert.match(recipientIneligibility({ archived: true, consentStatus: 'subscribed', suppressionStatus: 'active' }), /archived/i);
    assert.match(recipientIneligibility({ archived: false, consentStatus: 'subscribed', suppressionStatus: 'suppressed' }), /suppression/i);
    assert.match(recipientIneligibility({ archived: false, consentStatus: 'subscribed', suppressionStatus: 'bounced' }), /bounced/i);
    assert.match(recipientIneligibility({ archived: false, consentStatus: 'unsubscribed', suppressionStatus: 'active' }), /unsubscribed/i);
    assert.match(recipientIneligibility({ archived: false, consentStatus: 'pending', suppressionStatus: 'active' }), /consent/i);
    assert.match(recipientIneligibility(null), /archived/i);
  });

  test('validates readiness (template, account, recipients, schedule) before starting', async () => {
    const noTemplate = await http().post('/api/v1/campaigns').set(user.auth).send({ name: 'No template', contactIds: [good.id] });
    assert.equal(noTemplate.status, 201, noTemplate.text);
    expectError(assert, await http().post(`/api/v1/campaigns/${noTemplate.body.data.campaign.id}/start`).set(user.auth), 400, 'CAMPAIGN_NO_TEMPLATE');

    const noAccount = await http().post('/api/v1/campaigns').set(user.auth).send({ name: 'No account', templateId: template.id, contactIds: [good.id] });
    assert.equal(noAccount.status, 201, noAccount.text);
    expectError(assert, await http().post(`/api/v1/campaigns/${noAccount.body.data.campaign.id}/start`).set(user.auth), 400, 'CAMPAIGN_NO_ACCOUNT');

    const noRecipients = await http().post('/api/v1/campaigns').set(user.auth).send({ name: 'No recipients', templateId: template.id, accountId: account.id });
    assert.equal(noRecipients.status, 201, noRecipients.text);
    const noRecipientsId = noRecipients.body.data.campaign.id;
    expectError(assert, await http().post(`/api/v1/campaigns/${noRecipientsId}/start`).set(user.auth), 400, 'CAMPAIGN_NO_RECIPIENTS');

    // Past schedule times are rejected at create and update.
    const pastIso = new Date(Date.now() - 3600_000).toISOString();
    const pastCreate = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Past schedule', templateId: template.id, accountId: account.id, contactIds: [good.id], scheduledAt: pastIso,
    });
    expectError(assert, pastCreate, 400, 'SCHEDULE_IN_PAST');
    expectError(assert, await http().patch(`/api/v1/campaigns/${noRecipientsId}`).set(user.auth).send({ scheduledAt: pastIso }), 400, 'SCHEDULE_IN_PAST');

    // Archived template cannot be used for a campaign.
    const archivedTpl = await http().post('/api/v1/templates').set(user.auth).send({
      name: 'Archived campaign template', subject: 'Old', bodyHtml: '<p>Old body</p>',
    });
    assert.equal(archivedTpl.status, 201, archivedTpl.text);
    const archivedTplId = archivedTpl.body.data.template.id;
    assert.equal((await http().delete(`/api/v1/templates/${archivedTplId}`).set(user.auth)).status, 200);
    expectError(assert, await http().post('/api/v1/campaigns').set(user.auth).send({ name: 'Uses archived', templateId: archivedTplId }), 400, 'TEMPLATE_ARCHIVED');
  });

  test('batch sends only to eligible contacts, skips every ineligible state, and is idempotent', async () => {
    // Archive one contact after creating it (still selectable by explicit id at creation time? archived contacts are filtered out of findContactsByFilters).
    // To exercise the archived reason at send-time, add the contact while active and archive it before the batch runs.
    const created = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Eligibility matrix', templateId: template.id, accountId: account.id, sendIntervalSeconds: 3,
      contactIds: [good.id, unsub.id, suppressed.id, pending.id, bounced.id],
    });
    assert.equal(created.status, 201, created.text);
    const campaign = created.body.data.campaign;
    assert.equal(campaign.status, 'draft');
    assert.equal(campaign.recipientCount, 5);
    assert.equal(campaign.statusCounts.pending, 5);

    // Explicitly select the to-be-archived contact (initially active), then archive it before launch.
    const added = await http().post(`/api/v1/campaigns/${campaign.id}/recipients`).set(user.auth).send({ contactIds: [toArchive.id] });
    assert.equal(added.status, 201, added.text);
    assert.equal(added.body.data.added, 1);
    // Re-adding the same contacts is ignored, not duplicated.
    const again = await http().post(`/api/v1/campaigns/${campaign.id}/recipients`).set(user.auth).send({ contactIds: [good.id, toArchive.id] });
    assert.equal(again.status, 201, again.text);
    assert.equal(again.body.data.added, 0);
    assert.equal(again.body.data.duplicatesIgnored, 2);
    const archived = await http().delete(`/api/v1/contacts/${toArchive.id}`).set(user.auth);
    assert.equal(archived.status, 200, archived.text);

    const start = await http().post(`/api/v1/campaigns/${campaign.id}/start`).set(user.auth);
    assert.equal(start.status, 202, start.text);
    assert.equal(start.body.data.campaign.status, 'running');
    assert.equal(start.body.data.queued, true);

    const result = await processCampaignBatch(campaign.id, { batchSize: 50 });
    assert.equal(result.status, 'running');
    assert.equal(result.processed, 6);
    assert.equal(result.sent, 1);
    assert.equal(result.skipped, 5);
    assert.equal(result.failed, 0);
    assert.equal(result.finished, true);

    const detail = await http().get(`/api/v1/campaigns/${campaign.id}`).set(user.auth);
    assert.equal(detail.status, 200, detail.text);
    const mapped = detail.body.data.campaign;
    assert.equal(mapped.status, 'completed');
    assert.ok(mapped.completedAt);
    const statusFor = (contactId) => mapped.recipients.find((r) => r.contactId === contactId);

    assert.equal(statusFor(good.id).status, 'sent');
    assert.ok(statusFor(good.id).providerMessageId);
    assert.equal(statusFor(unsub.id).status, 'skipped');
    assert.equal(statusFor(unsub.id).error, 'Contact unsubscribed from campaigns');
    assert.equal(statusFor(suppressed.id).status, 'skipped');
    assert.equal(statusFor(suppressed.id).error, 'Contact is on the suppression list');
    assert.equal(statusFor(pending.id).status, 'skipped');
    assert.equal(statusFor(pending.id).error, 'Contact has not given marketing consent');
    assert.equal(statusFor(bounced.id).status, 'skipped');
    assert.equal(statusFor(bounced.id).error, 'Contact previously bounced');
    assert.equal(statusFor(toArchive.id).status, 'skipped');
    assert.equal(statusFor(toArchive.id).error, 'Contact is archived');
    assert.equal(mapped.statusCounts.sent, 1);
    assert.equal(mapped.statusCounts.skipped, 5);

    // Exactly one email left the building.
    const sentRows = await prisma.emailMessage.findMany({ where: { connectedAccountId: account.id, subject: 'Hello Alice, a note from Good Co' } });
    assert.equal(sentRows.length, 1);
    assert.equal(sentRows[0].folder, 'sent');
    assert.deepEqual(sentRows[0].recipients.to, [good.email]);
    assert.ok(!/{{/.test(sentRows[0].bodyHtml), 'all merge fields must be rendered');
    assert.match(sentRows[0].bodyHtml, /Hi Alice/);
    assert.match(sentRows[0].bodyHtml, /Good Co/);
    assert.match(sentRows[0].bodyHtml, /\/api\/v1\/unsubscribe\//);
    assert.match(sentRows[0].bodyText, /Unsubscribe: http:\/\/localhost:4000\/api\/v1\/unsubscribe\//);

    const goodRecipient = statusFor(good.id);
    const sendRows = await prisma.emailSend.findMany({ where: { userId: user.id, idempotencyKey: `campaign:${campaign.id}:${goodRecipient.id}` } });
    assert.equal(sendRows.length, 1);

    // For each ineligible contact there is no EmailSend record at all.
    for (const c of [unsub, suppressed, pending, bounced, toArchive]) {
      const rid = statusFor(c.id).id;
      assert.equal(await prisma.emailSend.count({ where: { userId: user.id, idempotencyKey: `campaign:${campaign.id}:${rid}` } }), 0);
    }

    // A duplicate worker job for a finished campaign is a no-op.
    const replay = await processCampaignBatch(campaign.id, { batchSize: 50 });
    assert.equal(replay.status, 'completed');
    assert.equal(replay.processed ?? 0, 0);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, subject: 'Hello Alice, a note from Good Co' } }), 1);

    // Completion creates a notification and audit record.
    const notif = await prisma.notification.findFirst({ where: { userId: user.id, type: 'campaign_completed', 'payload': { path: ['campaignId'], equals: campaign.id } } });
    assert.ok(notif, 'campaign_completed notification expected');
    const audits = await prisma.auditLog.findMany({ where: { userId: user.id, resourceId: campaign.id } });
    assert.ok(audits.some((a) => a.action === 'campaign.completed'));
    assert.ok(audits.some((a) => a.action === 'campaign.started'));

    // Starting a completed campaign is rejected.
    expectError(assert, await http().post(`/api/v1/campaigns/${campaign.id}/start`).set(user.auth), 409, 'CAMPAIGN_COMPLETED');
    // Report CSV includes every recipient with final status.
    const report = await http().get(`/api/v1/campaigns/${campaign.id}/report.csv`).set(user.auth);
    assert.equal(report.status, 200, report.text);
    assert.match(report.headers['content-type'], /text\/csv/);
    assert.match(report.text, /recipient_id,email,name,company,status,provider_message_id,error,processed_at,sent_at/);
    assert.match(report.text, new RegExp(good.email.replace('.', '\\.')));
    assert.ok(report.text.includes('Contact is on the suppression list'));
    assert.equal(report.text.trim().split(/\r?\n/).length, 7, 'header + 6 recipients');
  });

  test('contact changes between launch and batch are enforced', async () => {
    const a = await makeContact(user, { name: 'Rita WillUnsub' });
    const b = await makeContact(user, { name: 'Paul WillSuppress' });
    const c = await makeContact(user, { name: 'Nora WillArchive' });
    const d = await makeContact(user, { name: 'Gina Stays' });

    const created = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Mid-flight changes', templateId: template.id, accountId: account.id, contactIds: [a.id, b.id, c.id, d.id], sendIntervalSeconds: 3,
    });
    assert.equal(created.status, 201, created.text);
    const campaignId = created.body.data.campaign.id;
    const start = await http().post(`/api/v1/campaigns/${campaignId}/start`).set(user.auth);
    assert.equal(start.status, 202, start.text);

    assert.equal((await http().patch(`/api/v1/contacts/${a.id}`).set(user.auth).send({ consentStatus: 'unsubscribed' })).status, 200);
    assert.equal((await http().patch(`/api/v1/contacts/${b.id}`).set(user.auth).send({ suppressionStatus: 'suppressed' })).status, 200);
    assert.equal((await http().delete(`/api/v1/contacts/${c.id}`).set(user.auth)).status, 200);

    const result = await processCampaignBatch(campaignId, { batchSize: 20 });
    assert.equal(result.processed, 4);
    assert.equal(result.sent, 1);
    assert.equal(result.skipped, 3);
    assert.equal(result.finished, true);

    const rows = await prisma.campaignRecipient.findMany({ where: { campaignId }, include: { contact: true } });
    const byContact = Object.fromEntries(rows.map((r) => [r.contactId, r]));
    assert.equal(byContact[a.id].status, 'skipped');
    assert.match(byContact[a.id].error, /unsubscribed/i);
    assert.equal(byContact[b.id].status, 'skipped');
    assert.match(byContact[b.id].error, /suppression/i);
    assert.equal(byContact[c.id].status, 'skipped');
    assert.match(byContact[c.id].error, /archived/i);
    assert.equal(byContact[d.id].status, 'sent');

    const messages = await prisma.emailMessage.findMany({ where: { connectedAccountId: account.id, recipients: { path: ['to'], array_contains: [d.email] } } });
    assert.equal(messages.length, 1);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, recipients: { path: ['to'], array_contains: [a.email] } } }), 0);

    // Report CSV lists the sent contact and skips.
    const report = await http().get(`/api/v1/campaigns/${campaignId}/report.csv`).set(user.auth);
    assert.equal(report.status, 200, report.text);
    assert.ok(report.text.includes(d.email));
  });

  test('unsubscribe links are single-recipient, update consent and suppress future sends', async () => {
    const first = await makeContact(user, { name: 'Una First' });
    const second = await makeContact(user, { name: 'Toby Second' });

    const created = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Unsubscribe flow', templateId: template.id, accountId: account.id, contactIds: [first.id, second.id], sendIntervalSeconds: 3,
    });
    assert.equal(created.status, 201, created.text);
    const campaignId = created.body.data.campaign.id;
    const recipients = await prisma.campaignRecipient.findMany({ where: { campaignId }, include: { contact: true } });
    const firstRec = recipients.find((r) => r.contactId === first.id);
    const secondRec = recipients.find((r) => r.contactId === second.id);
    assert.ok(firstRec.unsubscribeToken && secondRec.unsubscribeToken);
    assert.notEqual(firstRec.unsubscribeToken, secondRec.unsubscribeToken);

    // Unknown tokens are rejected by both the HTML and JSON endpoints.
    const badHtml = await http().get('/api/v1/unsubscribe/not-a-real-token');
    assert.equal(badHtml.status, 404);
    assert.match(badHtml.headers['content-type'], /text\/html/);
    expectError(assert, await http().post('/api/v1/unsubscribe/not-a-real-token'), 404, 'NOT_FOUND');

    // Unsubscribing before the batch must prevent the send and skip any pending rows for that contact.
    const early = await http().post(`/api/v1/unsubscribe/${firstRec.unsubscribeToken}`);
    assert.equal(early.status, 200, early.text);
    assert.equal(early.body.data.email, first.email);
    assert.equal(early.body.data.alreadyUnsubscribed, false);
    const firstContact = await prisma.contact.findUnique({ where: { id: first.id } });
    assert.equal(firstContact.consentStatus, 'unsubscribed');

    const start = await http().post(`/api/v1/campaigns/${campaignId}/start`).set(user.auth);
    assert.equal(start.status, 202, start.text);
    const result = await processCampaignBatch(campaignId, { batchSize: 20 });
    assert.equal(result.processed, 1, 'the unsubscribed recipient must not be processed');
    assert.equal(result.sent, 1);
    assert.equal(result.finished, true);

    const rows = await prisma.campaignRecipient.findMany({ where: { campaignId } });
    const rowFirst = rows.find((r) => r.contactId === first.id);
    const rowSecond = rows.find((r) => r.contactId === second.id);
    assert.equal(rowFirst.status, 'unsubscribed');
    assert.equal(rowSecond.status, 'sent');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, subject: 'Hello Una, a note from ' } }), 0);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, recipients: { path: ['to'], array_contains: [second.email] } } }), 1);

    // The recipient who received the campaign clicks the same link: HTML page + status transition.
    const html = await http().get(`/api/v1/unsubscribe/${secondRec.unsubscribeToken}`);
    assert.equal(html.status, 200, html.text);
    assert.match(html.headers['content-type'], /text\/html/);
    assert.match(html.text, /You have been unsubscribed/);
    assert.ok(!html.text.includes(secondRec.unsubscribeToken), 'the page must not echo or leak tokens');

    const secondContact = await prisma.contact.findUnique({ where: { id: second.id } });
    assert.equal(secondContact.consentStatus, 'unsubscribed');
    const secondAfter = await prisma.campaignRecipient.findUnique({ where: { id: secondRec.id } });
    assert.equal(secondAfter.status, 'unsubscribed');

    // A second visit is harmless and reports alreadyUnsubscribed via the JSON endpoint.
    const repeat = await http().post(`/api/v1/unsubscribe/${secondRec.unsubscribeToken}`);
    assert.equal(repeat.status, 200, repeat.text);
    assert.equal(repeat.body.data.alreadyUnsubscribed, true);

    // The contact is excluded from any future campaign even if re-selected later.
    const later = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'After unsubscribe', templateId: template.id, accountId: account.id, contactIds: [first.id, second.id], sendIntervalSeconds: 3,
    });
    assert.equal(later.status, 201, later.text);
    const laterId = later.body.data.campaign.id;
    const laterStart = await http().post(`/api/v1/campaigns/${laterId}/start`).set(user.auth);
    assert.equal(laterStart.status, 202, laterStart.text);
    const laterResult = await processCampaignBatch(laterId, { batchSize: 20 });
    assert.equal(laterResult.sent, 0);
    assert.equal(laterResult.skipped, 2);
    assert.equal(laterResult.finished, true);
  });

  test('running campaigns can be paused, resumed, cancelled and guarded against destructive edits', async () => {
    const one = await makeContact(user, { name: 'Pause One' });
    const two = await makeContact(user, { name: 'Pause Two' });
    const created = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Lifecycle campaign', templateId: template.id, accountId: account.id, contactIds: [one.id, two.id], sendIntervalSeconds: 3,
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.campaign.id;
    const recipients = await prisma.campaignRecipient.findMany({ where: { campaignId: id } });

    // Remove one recipient while still a draft.
    const removed = await http().delete(`/api/v1/campaigns/${id}/recipients/${recipients[0].id}`).set(user.auth);
    assert.equal(removed.status, 200, removed.text);
    assert.equal(removed.body.data.removed, true);
    // Re-add so the campaign has two recipients again.
    const readd = await http().post(`/api/v1/campaigns/${id}/recipients`).set(user.auth).send({ contactIds: [one.id, two.id] });
    assert.equal(readd.status, 201, readd.text);
    assert.equal(readd.body.data.added, 1);

    const start = await http().post(`/api/v1/campaigns/${id}/start`).set(user.auth);
    assert.equal(start.status, 202, start.text);

    // Running guards.
    expectError(assert, await http().post(`/api/v1/campaigns/${id}/start`).set(user.auth), 409, 'CAMPAIGN_ALREADY_RUNNING');
    expectError(assert, await http().delete(`/api/v1/campaigns/${id}`).set(user.auth), 409, 'CAMPAIGN_RUNNING');
    expectError(assert, await http().patch(`/api/v1/campaigns/${id}`).set(user.auth).send({ name: 'Nope' }), 409, 'CAMPAIGN_NOT_EDITABLE');
    expectError(assert, await http().post(`/api/v1/campaigns/${id}/recipients`).set(user.auth).send({ contactIds: [good.id] }), 409, 'CAMPAIGN_NOT_EDITABLE');
    const activeRecipients = await prisma.campaignRecipient.findMany({ where: { campaignId: id } });
    expectError(assert, await http().delete(`/api/v1/campaigns/${id}/recipients/${activeRecipients[0].id}`).set(user.auth), 409, 'CAMPAIGN_RUNNING');
    expectError(assert, await http().post(`/api/v1/campaigns/${id}/retry-failed`).set(user.auth), 409, 'CAMPAIGN_NOT_RETRYABLE');

    // Pause: no batches are processed while paused.
    const paused = await http().post(`/api/v1/campaigns/${id}/pause`).set(user.auth);
    assert.equal(paused.status, 200, paused.text);
    assert.equal(paused.body.data.campaign.status, 'paused');
    const whilePaused = await processCampaignBatch(id, { batchSize: 20 });
    assert.equal(whilePaused.status, 'paused');
    assert.equal(whilePaused.processed ?? 0, 0);
    expectError(assert, await http().post(`/api/v1/campaigns/${id}/pause`).set(user.auth), 409, 'CAMPAIGN_NOT_PAUSABLE');

    // Resume and let the batch finish.
    const resumed = await http().post(`/api/v1/campaigns/${id}/start`).set(user.auth);
    assert.equal(resumed.status, 202, resumed.text);
    assert.equal(resumed.body.data.campaign.status, 'running');
    const done = await processCampaignBatch(id, { batchSize: 20 });
    assert.equal(done.sent, 2);
    assert.equal(done.finished, true);
    // Completed campaigns cannot be cancelled.
    expectError(assert, await http().post(`/api/v1/campaigns/${id}/cancel`).set(user.auth), 409, 'CAMPAIGN_NOT_CANCELLABLE');

    // Cancellation flow on a fresh campaign.
    const c2 = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'To cancel', templateId: template.id, accountId: account.id, contactIds: [good.id], sendIntervalSeconds: 3,
    });
    const c2Id = c2.body.data.campaign.id;
    assert.equal((await http().post(`/api/v1/campaigns/${c2Id}/start`).set(user.auth)).status, 202);
    const cancelled = await http().post(`/api/v1/campaigns/${c2Id}/cancel`).set(user.auth);
    assert.equal(cancelled.status, 200, cancelled.text);
    assert.equal(cancelled.body.data.campaign.status, 'cancelled');
    const afterCancel = await processCampaignBatch(c2Id, { batchSize: 20 });
    assert.equal(afterCancel.status, 'cancelled');
    assert.equal(afterCancel.processed ?? 0, 0);
    expectError(assert, await http().post(`/api/v1/campaigns/${c2Id}/start`).set(user.auth), 409, 'CAMPAIGN_CANCELLED');
    expectError(assert, await http().post(`/api/v1/campaigns/${c2Id}/cancel`).set(user.auth), 409, 'CAMPAIGN_NOT_CANCELLABLE');
    expectError(assert, await http().patch(`/api/v1/campaigns/${c2Id}`).set(user.auth).send({ name: 'Edit cancelled' }), 409, 'CAMPAIGN_NOT_EDITABLE');

    // Cancelled campaign still has no sent email for that contact under this campaign id.
    const sendRows = await prisma.emailSend.findMany({ where: { userId: user.id, idempotencyKey: { startsWith: `campaign:${c2Id}:` } } });
    assert.equal(sendRows.length, 0);

    // Deleting a draft campaign removes it.
    const draft = await http().post('/api/v1/campaigns').set(user.auth).send({ name: 'Delete me' });
    const draftId = draft.body.data.campaign.id;
    const deleted = await http().delete(`/api/v1/campaigns/${draftId}`).set(user.auth);
    assert.equal(deleted.status, 200, deleted.text);
    assert.equal(deleted.body.data.deleted, true);
    expectError(assert, await http().get(`/api/v1/campaigns/${draftId}`).set(user.auth), 404, 'NOT_FOUND');
  });

  test('scheduled campaigns stay idle until their scheduled time arrives', async () => {
    const person = await makeContact(user, { name: 'Sched Person' });
    const futureIso = new Date(Date.now() + 24 * 3600_000).toISOString();
    const created = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Future campaign', templateId: template.id, accountId: account.id, contactIds: [person.id], scheduledAt: futureIso, sendIntervalSeconds: 3,
    });
    assert.equal(created.status, 201, created.text);
    const id = created.body.data.campaign.id;
    assert.equal(created.body.data.campaign.status, 'scheduled');

    const start = await http().post(`/api/v1/campaigns/${id}/start`).set(user.auth);
    assert.equal(start.status, 202, start.text);
    assert.equal(start.body.data.campaign.status, 'scheduled');
    assert.equal(start.body.data.queued, false);

    const early = await processCampaignBatch(id, { batchSize: 20 });
    assert.equal(early.status, 'scheduled');
    assert.equal(early.processed ?? 0, 0);
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, recipients: { path: ['to'], array_contains: [person.email] } } }), 0);

    // Once the schedule is due, the batch flips the campaign to running and sends.
    await prisma.campaign.update({ where: { id }, data: { scheduledAt: new Date(Date.now() - 60_000) } });
    const due = await processCampaignBatch(id, { batchSize: 20 });
    assert.equal(due.sent, 1);
    assert.equal(due.finished, true);
    const row = await prisma.campaign.findUnique({ where: { id } });
    assert.equal(row.status, 'completed');
    assert.equal(await prisma.emailMessage.count({ where: { connectedAccountId: account.id, recipients: { path: ['to'], array_contains: [person.email] } } }), 1);
  });

  test('campaign listing paginates and filters by status', async () => {
    const page1 = await http().get('/api/v1/campaigns?page=1&limit=2').set(user.auth);
    assert.equal(page1.status, 200, page1.text);
    assert.equal(page1.body.data.length, 2);
    assert.ok(page1.body.meta.pagination.total >= 6);
    assert.equal(page1.body.meta.pagination.limit, 2);
    assert.equal(page1.body.meta.pagination.hasNext, true);
    const page2 = await http().get('/api/v1/campaigns?page=2&limit=2').set(user.auth);
    assert.equal(page2.status, 200, page2.text);
    const ids = new Set(page1.body.data.map((c) => c.id));
    assert.ok(page2.body.data.every((c) => !ids.has(c.id)));

    const completed = await http().get('/api/v1/campaigns?status=completed&limit=50').set(user.auth);
    assert.equal(completed.status, 200, completed.text);
    assert.ok(completed.body.data.length >= 2);
    assert.ok(completed.body.data.every((c) => c.status === 'completed'));
  });
});
