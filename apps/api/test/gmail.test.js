import './helpers/test-env.js';
import test, { after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';
import { encrypt } from '../src/utils/crypto.js';
import { createPkcePair } from '../src/providers/gmail/oauth.js';
import { GmailProvider } from '../src/providers/gmail/gmail.provider.js';
import { env } from '../src/config/env.js';
import { enqueue } from '../src/config/queues.js';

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
    assert.equal(res.body.data.queueMode, 'queue');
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

  test('inline queue mode skips BullMQ and syncs the account inside the request', async () => {
    const user = await createUser();
    // A bare demo-provider account keeps this test fast (no demo mailbox seeding) while still
    // exercising the real sync service + route end to end.
    const account = await prisma.connectedAccount.create({
      data: {
        userId: user.id,
        provider: 'gmail',
        providerAccountId: `demo:${user.id}:inline-sync`,
        email: 'inline-sync@test.local',
        encryptedRefreshToken: encrypt(`demo-refresh-${user.id}`),
        scopes: ['demo:mailbox'],
        status: 'connected',
        isDemo: true,
      },
    });
    const previousMode = env.queueMode;
    env.queueMode = 'inline';
    try {
      const status = await http().get('/api/v1/gmail/status');
      assert.equal(status.body.data.queueMode, 'inline');

      const startedAt = Date.now();
      const job = await enqueue('gmail-sync', 'sync-account', { accountId: account.id });
      assert.equal(job, null, 'inline mode must not enqueue BullMQ jobs');
      assert.ok(Date.now() - startedAt < 1000, 'inline enqueue returns immediately without touching Redis');

      const res = await http().post(`/api/v1/accounts/${account.id}/sync`).set(user.auth);
      assert.equal(res.status, 200, res.text);
      assert.equal(res.body.data.status, 'synced');
      assert.equal(res.body.data.queued, false);
      assert.equal(res.body.data.mode, 'initial');
      assert.ok(res.body.data.lastSyncedAt, 'sync response reports lastSyncedAt');

      const stored = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
      assert.ok(stored.lastSyncedAt, 'account lastSyncedAt is updated');
      assert.ok(stored.syncCursor, 'account cursor is stored for later history sync');

      // A second inline sync uses incremental history mode rather than repeating the initial pass.
      const second = await http().post(`/api/v1/accounts/${account.id}/sync`).set(user.auth);
      assert.equal(second.status, 200, second.text);
      assert.equal(second.body.data.status, 'synced');
      assert.equal(second.body.data.mode, 'history');
    } finally {
      env.queueMode = previousMode;
    }
  });

  test('Gmail initial sync honours the bounded inline window (inbox first, spam cap)', async () => {
    const { google } = await import('googleapis');
    const provider = new GmailProvider();
    const calls = { list: [], get: [] };
    const makeMsg = (id) => ({
      id,
      threadId: `thread-${id}`,
      labelIds: ['INBOX'],
      internalDate: '1700000000000',
      snippet: `snippet ${id}`,
      payload: {
        mimeType: 'text/plain',
        headers: [
          { name: 'From', value: `Sender ${id} <sender-${id}@example.com>` },
          { name: 'To', value: 'me@example.com' },
          { name: 'Subject', value: `Subject ${id}` },
        ],
        body: { data: Buffer.from(`Body ${id}`).toString('base64url') },
      },
    });
    const fakeGmail = {
      users: {
        getProfile: async () => ({ data: { emailAddress: 'me@example.com', historyId: '4242' } }),
        labels: {
          list: async () => ({
            data: {
              labels: [
                { id: 'INBOX', name: 'INBOX', type: 'system' },
                { id: 'Label_1', name: 'Clients', type: 'user' },
              ],
            },
          }),
        },
        messages: {
          list: async (params) => {
            calls.list.push(params);
            if (params.q === 'in:inbox') {
              return { data: { messages: Array.from({ length: 12 }, (_, i) => ({ id: `in${i}` })) } };
            }
            if (params.q === 'in:spam') {
              return { data: { messages: Array.from({ length: 5 }, (_, i) => ({ id: `sp${i}` })) } };
            }
            return { data: { messages: Array.from({ length: 10 }, (_, i) => ({ id: `other${i}` })) } };
          },
          get: async ({ id }) => {
            calls.get.push(id);
            return { data: makeMsg(id) };
          },
        },
      },
    };
    const originalGmail = google.gmail;
    const previousClientId = env.googleClientId;
    const previousClientSecret = env.googleClientSecret;
    google.gmail = () => fakeGmail;
    env.googleClientId = 'test-client-id';
    env.googleClientSecret = 'test-client-secret';
    try {
      const account = { id: 'acct-test', email: 'me@example.com', encryptedRefreshToken: encrypt('fake-refresh-token') };
      const result = await provider.syncInitial(account, {
        maxMessages: 10,
        maxSpamMessages: 2,
        inboxFirst: true,
        timeBudgetMs: 5000,
      });
      assert.equal(result.cursor, '4242');
      assert.equal(result.skipped, 0);
      assert.equal(result.labels.length, 2);

      const inboxList = calls.list.find((c) => c.q === 'in:inbox');
      assert.ok(inboxList, 'inbox is listed first for inline sync');
      assert.equal(inboxList.maxResults, 8, '80% of the message budget is reserved for newest inbox mail');
      const otherList = calls.list.find((c) => c.q === '-in:spam -in:chat -in:inbox');
      assert.equal(otherList.maxResults, 2, 'remaining budget goes to recent non-inbox mail');
      const spamList = calls.list.find((c) => c.q === 'in:spam');
      assert.equal(spamList.maxResults, 2, 'spam is capped separately');

      assert.equal(calls.get.length, 12, '10 regular + 2 spam messages are fetched');
      assert.equal(result.messages.length, 12);
      assert.ok(calls.get.includes('in0') && calls.get.includes('sp0'), 'inbox and spam messages are included');
      assert.ok(!calls.get.includes('in8'), 'inbox messages beyond the cap are not fetched');
      assert.ok(!calls.get.includes('other2'), 'regular messages beyond the cap are not fetched');
    } finally {
      google.gmail = originalGmail;
      env.googleClientId = previousClientId;
      env.googleClientSecret = previousClientSecret;
    }
  });
});
