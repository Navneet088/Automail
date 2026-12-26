import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, expectError, closeTestResources } from './helpers/api.js';

after(closeTestResources);

const SECRET = 'test-webhook-secret';

function pubsubBody({ emailAddress = 'owner@gmail.com', historyId = '123456', messageId, extra = {} } = {}) {
  const data = Buffer.from(JSON.stringify({ emailAddress, historyId, ...extra })).toString('base64');
  return { message: { data, ...(messageId ? { messageId } : {}) }, subscription: 'projects/demo/subscriptions/automail' };
}

function unique(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

describe('Gmail Pub/Sub webhook verification and idempotency', () => {
  test('rejects missing or invalid shared secret / OIDC credentials', async () => {
    const body = pubsubBody({ emailAddress: 'unauth@gmail.com', messageId: unique('m') });
    const noSecret = await http().post('/api/v1/webhooks/gmail').send(body);
    expectError(assert, noSecret, 401, 'WEBHOOK_UNAUTHORIZED');

    const wrongSecret = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', 'wrong-secret').send(body);
    expectError(assert, wrongSecret, 401, 'WEBHOOK_UNAUTHORIZED');

    const forgedBearer = await http().post('/api/v1/webhooks/gmail').set('Authorization', 'Bearer forged-token').send(body);
    expectError(assert, forgedBearer, 401, 'WEBHOOK_UNAUTHORIZED');

    const stored = await prisma.webhookEvent.count({ where: { payload: { path: ['emailAddress'], equals: 'unauth@gmail.com' } } });
    assert.equal(stored, 0, 'unauthenticated webhook calls must not be recorded');
  });

  test('validates the Pub/Sub envelope and payload encoding', async () => {
    const headers = { 'X-AutoMail-Webhook-Secret': SECRET };

    const empty = await http().post('/api/v1/webhooks/gmail').set(headers).send({});
    expectError(assert, empty, 400, 'INVALID_WEBHOOK_PAYLOAD');

    const badBase64 = await http().post('/api/v1/webhooks/gmail').set(headers).send({ message: { data: '%%%not-base64%%%' } });
    expectError(assert, badBase64, 400, 'INVALID_WEBHOOK_PAYLOAD');

    const noAddress = await http().post('/api/v1/webhooks/gmail').set(headers).send(pubsubBody({ emailAddress: '', messageId: unique('m') }));
    expectError(assert, noAddress, 400, 'INVALID_WEBHOOK_PAYLOAD');
  });

  test('accepts a verified notification once and ignores duplicates by messageId', async () => {
    const messageId = unique('gmail-msg');
    const body = pubsubBody({ emailAddress: 'dedupe@gmail.com', historyId: '777', messageId });

    const first = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.success, true);
    assert.equal(first.body.data.accepted, true);
    assert.equal(first.body.data.accounts, 0);

    // A duplicate Pub/Sub delivery must not create a second event or enqueue anything.
    const duplicate = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(duplicate.status, 200, duplicate.text);
    assert.equal(duplicate.body.data.duplicate, true);

    const events = await prisma.webhookEvent.findMany({ where: { eventKey: messageId } });
    assert.equal(events.length, 1);
    assert.ok(events[0].processedAt, 'processed event is marked processed');

    // A different delivery for the same history is still distinct, but does not overwrite the first.
    const nextBody = pubsubBody({ emailAddress: 'dedupe@gmail.com', historyId: '777', messageId: unique('gmail-msg') });
    const next = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(nextBody);
    assert.equal(next.status, 200, next.text);
    assert.equal(next.body.data.duplicate, undefined);
    assert.equal(next.body.data.accepted, true);
  });

  test('derives a dedupe key from emailAddress + historyId when messageId is absent', async () => {
    const emailAddress = `nomsg-${Date.now()}@gmail.com`;
    const body = pubsubBody({ emailAddress, historyId: '424242' });
    const first = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(first.status, 200, first.text);
    assert.equal(first.body.data.accepted, true);
    const duplicate = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(duplicate.status, 200, duplicate.text);
    assert.equal(duplicate.body.data.duplicate, true);
    assert.equal(await prisma.webhookEvent.count({ where: { eventKey: `${emailAddress}:424242` } }), 1);
  });

  test('a notification is only a sync signal: it queues syncs for connected real accounts and never creates messages', async () => {
    const user = await createUser({ name: 'Webhook Owner' });
    const email = `real.owner.${Date.now()}@gmail.com`;
    const connected = await prisma.connectedAccount.create({
      data: {
        userId: user.id,
        provider: 'gmail',
        providerAccountId: `google-${Date.now()}`,
        email,
        displayName: 'Real Owner',
        encryptedRefreshToken: 'encrypted-placeholder',
        status: 'connected',
        isDemo: false,
      },
    });
    // A disconnected account with the same address must be ignored.
    await prisma.connectedAccount.create({
      data: {
        userId: user.id,
        provider: 'gmail',
        providerAccountId: `google-old-${Date.now()}`,
        email,
        status: 'disconnected',
        isDemo: false,
      },
    });

    const messagesBefore = await prisma.emailMessage.count();
    const body = pubsubBody({
      emailAddress: email,
      historyId: '999',
      messageId: unique('real'),
      // Untrusted extra fields must never be treated as mail content.
      extra: { subject: 'Injected subject', from: 'attacker@evil.test', body: 'Injected body' },
    });
    const res = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.data.accepted, true);
    assert.equal(res.body.data.accounts, 1, 'only the connected real account should be synced');
    assert.equal(await prisma.emailMessage.count(), messagesBefore, 'webhook payloads must not create stored messages');
    assert.equal(await prisma.emailMessage.count({ where: { subject: 'Injected subject' } }), 0);

    const duplicate = await http().post('/api/v1/webhooks/gmail').set('X-AutoMail-Webhook-Secret', SECRET).send(body);
    assert.equal(duplicate.body.data.duplicate, true);
    const still = await prisma.emailMessage.count();
    assert.equal(still, messagesBefore);
    const account = await prisma.connectedAccount.findUnique({ where: { id: connected.id } });
    assert.ok(account);
  });
});
