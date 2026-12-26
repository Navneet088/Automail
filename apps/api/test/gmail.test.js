import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';
import { encrypt } from '../src/utils/crypto.js';
import { createPkcePair } from '../src/providers/gmail/oauth.js';

after(closeTestResources);

function redirectParams(res) {
  assert.equal(res.status, 302, `expected redirect, got ${res.status}: ${res.text}`);
  const location = res.headers.location;
  assert.ok(location, 'redirect must include a Location header');
  return { location, url: new URL(location), params: new URL(location).searchParams };
}

describe('Gmail OAuth state handling and account lifecycle', () => {
  test('status endpoint reports configuration without leaking secrets', async () => {
    const res = await http().get('/api/v1/gmail/status');
    assert.equal(res.status, 200, res.text);
    assert.equal(res.body.data.oauthConfigured, false);
    assert.equal(res.body.data.demoMode, true);
    assert.equal(res.body.data.pubsubConfigured, false);
    assert.ok(!/client_secret|clientSecret|refresh/i.test(res.text), 'status must not expose OAuth credentials');
  });

  test('PKCE S256 challenge is BASE64URL(SHA256(verifier)), not a hex digest', () => {
    const { codeVerifier, codeChallenge } = createPkcePair();
    assert.match(codeVerifier, /^[A-Za-z0-9_-]{43,128}$/, 'code_verifier must be 43-128 unreserved characters');
    const expected = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    assert.equal(codeChallenge, expected);
    assert.match(codeChallenge, /^[A-Za-z0-9_-]{43}$/, 'S256 challenge must be 43 base64url chars');
    assert.notEqual(codeChallenge, crypto.createHash('sha256').update(codeVerifier).digest('hex'));
    assert.notEqual(createPkcePair().codeVerifier, codeVerifier, 'each attempt gets a fresh verifier');
  });

  test('connect without OAuth configuration fails cleanly and creates no state', async () => {
    const user = await createUser();
    const before = await prisma.oAuthState.count({ where: { userId: user.id } });
    const res = await http().get('/api/v1/gmail/connect').set(user.auth);
    expectError(assert, res, 400, 'GMAIL_NOT_CONFIGURED');
    const after = await prisma.oAuthState.count({ where: { userId: user.id } });
    assert.equal(after, before);
  });

  test('callback rejects denied consent, missing params, forged state and expired state without leaking tokens', async () => {
    const user = await createUser();
    const accountCountBefore = await prisma.connectedAccount.count({ where: { userId: user.id } });

    // User denied consent at Google.
    const denied = redirectParams(await http().get('/api/v1/gmail/callback?error=access_denied'));
    assert.equal(denied.url.origin + denied.url.pathname, 'http://localhost:5173/settings/accounts');
    assert.equal(denied.params.get('error'), 'GMAIL_OAUTH_DENIED');
    assert.equal(denied.params.get('access_token'), null);
    assert.equal(denied.params.get('refresh_token'), null);

    // Missing code/state.
    const missing = redirectParams(await http().get('/api/v1/gmail/callback?code=abc'));
    assert.equal(missing.params.get('error'), 'GMAIL_OAUTH_INVALID');

    // Forged / unknown state.
    const forged = redirectParams(await http().get('/api/v1/gmail/callback?code=abc&state=forged-state-value'));
    assert.equal(forged.params.get('error'), 'GMAIL_OAUTH_STATE_INVALID');

    // Expired state.
    const expiredState = `expired-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await prisma.oAuthState.create({
      data: {
        state: expiredState,
        userId: user.id,
        codeVerifier: encrypt('verifier-value'),
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const expired = redirectParams(await http().get(`/api/v1/gmail/callback?code=abc&state=${expiredState}`));
    assert.equal(expired.params.get('error'), 'GMAIL_OAUTH_STATE_INVALID');

    // No connected account or token material was created by any failed callback.
    assert.equal(await prisma.connectedAccount.count({ where: { userId: user.id } }), accountCountBefore);
    const rows = await prisma.connectedAccount.findMany({ where: { userId: user.id } });
    assert.ok(rows.every((r) => !r.encryptedRefreshToken));
  });

  test('OAuth state is single-use even when the subsequent code exchange fails', async () => {
    const user = await createUser();
    const state = `one-time-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await prisma.oAuthState.create({
      data: {
        state,
        userId: user.id,
        codeVerifier: encrypt('verifier-value'),
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
      },
    });

    const first = redirectParams(await http().get(`/api/v1/gmail/callback?code=fake-code&state=${state}`));
    // OAuth is not configured in the test environment, so the exchange cannot succeed.
    assert.equal(first.params.get('error'), 'GMAIL_NOT_CONFIGURED');
    assert.equal(first.params.get('access_token'), null);
    assert.equal(first.params.get('refresh_token'), null);

    const record = await prisma.oAuthState.findUnique({ where: { state } });
    assert.ok(record.usedAt, 'state must be marked used before exchanging the code');
    assert.ok(!record.codeVerifier.includes('verifier-value'), 'PKCE verifier must be stored encrypted');

    // Replaying the same state is rejected (used states are treated as invalid).
    const replay = redirectParams(await http().get(`/api/v1/gmail/callback?code=fake-code&state=${state}`));
    assert.equal(replay.params.get('error'), 'GMAIL_OAUTH_STATE_INVALID');
    assert.equal(await prisma.connectedAccount.count({ where: { userId: user.id } }), 0);
  });

  test('demo connection seeds a mailbox, rejects duplicates and never returns tokens', async () => {
    const user = await createUser({ name: 'Demo Owner' });
    const connect = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    assert.equal(connect.status, 201, connect.text);
    const account = connect.body.data.account;
    assert.equal(account.email, user.email);
    assert.equal(account.isDemo, true);
    assert.equal(account.status, 'connected');
    assert.ok(!/encryptedRefreshToken|refreshToken|accessToken/i.test(JSON.stringify(connect.body.data.account)));

    const stored = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
    assert.ok(stored.encryptedRefreshToken, 'demo refresh token is stored encrypted at rest');
    assert.ok(!stored.encryptedRefreshToken.includes('demo-refresh-'), 'token must not be stored in plaintext');

    const duplicate = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    expectError(assert, duplicate, 409, 'DEMO_ALREADY_CONNECTED');

    const list = await http().get('/api/v1/accounts').set(user.auth);
    assert.equal(list.status, 200, list.text);
    assert.equal(list.body.data.accounts.length, 1);
    assert.ok(list.body.data.accounts[0].unreadCount > 0, 'seeded demo mailbox has unread messages');
    assert.ok(!/encryptedRefreshToken|encryptedAccessToken/.test(list.text));

    const labels = await http().get(`/api/v1/accounts/${account.id}/labels`).set(user.auth);
    assert.equal(labels.status, 200, labels.text);
    assert.ok(labels.body.data.labels.some((l) => l.providerLabelId === 'INBOX'));
  });

  test('disconnect wipes credentials, cancels schedules, pauses campaigns and enrollments, and blocks future sends', async () => {
    const user = await createUser({ name: 'Disconnect User' });
    const account = await connectDemo(user);

    const templates = (await http().get('/api/v1/templates').set(user.auth)).body.data.templates;
    const contacts = (await http().get('/api/v1/contacts?limit=50').set(user.auth)).body.data;
    assert.ok(templates.length && contacts.length, 'workspace should be seeded');
    const template = templates.find((t) => !t.isArchived) || templates[0];
    const contact = contacts.find((c) => !c.archived && c.consentStatus === 'subscribed' && c.suppressionStatus === 'active') || contacts[0];

    // A pending scheduled email on this account.
    const sched = await http().post('/api/v1/scheduler').set(user.auth).send({
      accountId: account.id, to: ['future@example.com'], subject: 'Pending before disconnect', bodyHtml: '<p>Hello</p>',
      scheduledAt: '2099-03-04T10:00', timezone: 'UTC',
    });
    assert.equal(sched.status, 201, sched.text);
    const scheduledId = sched.body.data.scheduled.id;

    // A running campaign on this account.
    const campaignRes = await http().post('/api/v1/campaigns').set(user.auth).send({
      name: 'Running before disconnect', templateId: template.id, accountId: account.id, contactIds: [contact.id], sendIntervalSeconds: 10,
    });
    assert.equal(campaignRes.status, 201, campaignRes.text);
    const campaignId = campaignRes.body.data.campaign.id;
    const started = await http().post(`/api/v1/campaigns/${campaignId}/start`).set(user.auth);
    assert.equal(started.status, 202, started.text);
    assert.equal(started.body.data.campaign.status, 'running');

    // Seeded active enrollment on this account.
    const enrollmentsBefore = (await http().get('/api/v1/followups/enrollments?status=active').set(user.auth)).body.data;
    assert.ok(enrollmentsBefore.length > 0, 'demo workspace has an active follow-up enrollment');
    const enrollmentId = enrollmentsBefore[0].id;

    const disconnect = await http().delete(`/api/v1/accounts/${account.id}`).set(user.auth);
    assert.equal(disconnect.status, 200, disconnect.text);
    assert.equal(disconnect.body.data.disconnected, true);
    assert.equal(disconnect.body.data.alreadyDisconnected, false);

    const stored = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
    assert.equal(stored.status, 'disconnected');
    assert.equal(stored.encryptedRefreshToken, null);
    assert.equal(stored.encryptedAccessToken, null);
    assert.equal(stored.syncCursor, null);
    assert.equal(stored.watchExpiration, null);
    assert.equal(stored.watchResourceId, null);

    const schedRow = await prisma.scheduledEmail.findUnique({ where: { id: scheduledId } });
    assert.equal(schedRow.status, 'cancelled');
    assert.ok(schedRow.cancelledAt);
    assert.equal(schedRow.error, 'Gmail account disconnected');

    const campaignRow = await prisma.campaign.findUnique({ where: { id: campaignId } });
    assert.equal(campaignRow.status, 'paused');

    const enrollmentRow = await prisma.followupEnrollment.findUnique({ where: { id: enrollmentId } });
    assert.equal(enrollmentRow.status, 'paused');
    assert.equal(enrollmentRow.stopReason, 'account_disconnected');
    assert.equal(enrollmentRow.nextRunAt, null);

    // Every outbound/sync path using the disconnected account is blocked.
    const sendBlocked = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['blocked@example.com'], subject: 'Should fail', bodyHtml: '<p>Nope</p>',
    });
    expectError(assert, sendBlocked, 409, 'ACCOUNT_DISCONNECTED');

    const scheduleBlocked = await http().post('/api/v1/scheduler').set(user.auth).send({
      accountId: account.id, to: ['blocked@example.com'], subject: 'Should fail', bodyHtml: '<p>Nope</p>',
      scheduledAt: '2099-03-04T10:00', timezone: 'UTC',
    });
    expectError(assert, scheduleBlocked, 409, 'ACCOUNT_DISCONNECTED');

    const draftBlocked = await http().post('/api/v1/emails/drafts').set(user.auth).send({
      accountId: account.id, to: ['blocked@example.com'], subject: 'Should fail', bodyHtml: '<p>Nope</p>',
    });
    expectError(assert, draftBlocked, 409, 'ACCOUNT_DISCONNECTED');

    const syncBlocked = await http().post(`/api/v1/accounts/${account.id}/sync`).set(user.auth);
    expectError(assert, syncBlocked, 409, 'ACCOUNT_NOT_CONNECTED');

    const accounts = await http().get('/api/v1/accounts').set(user.auth);
    assert.equal(accounts.body.data.accounts[0].status, 'disconnected');

    // Re-cancelling / disconnecting again is idempotent.
    const again = await http().delete(`/api/v1/accounts/${account.id}`).set(user.auth);
    assert.equal(again.status, 200, again.text);
    assert.equal(again.body.data.alreadyDisconnected, true);

    // Reconnecting the demo mailbox restores access for new sends.
    const reconnect = await http().post('/api/v1/accounts/demo').set(user.auth).send({});
    assert.equal(reconnect.status, 201, reconnect.text);
    assert.equal(reconnect.body.data.account.id, account.id);
    assert.equal(reconnect.body.data.account.status, 'connected');
    const sendOk = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['reconnected@example.com'], subject: 'Back online', bodyHtml: '<p>Hello again</p>',
    });
    assert.equal(sendOk.status, 201, sendOk.text);
    assert.equal(sendOk.body.data.status, 'sent');
  });

  test('sync request queues a job for a connected demo account', async () => {
    const user = await createUser();
    const account = await connectDemo(user);
    const res = await http().post(`/api/v1/accounts/${account.id}/sync`).set(user.auth);
    assert.equal(res.status, 202, res.text);
    assert.equal(res.body.data.status, 'queued');
    assert.equal(res.body.data.queued, true);
  });
});
