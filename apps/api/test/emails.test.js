import './helpers/test-env.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import { http, prisma, createUser, connectDemo, expectError, closeTestResources } from './helpers/api.js';
import { validateAttachments } from '../src/modules/emails/email.service.js';
import { env } from '../src/config/env.js';

after(closeTestResources);

const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');

describe('Emails: mailbox reads, sending, drafts, organization and attachments', () => {
  let user;
  let account;

  before(async () => {
    user = await createUser({ name: 'Mailbox User' });
    account = await connectDemo(user, { email: 'mailbox@demo.local' });
  });

  test('lists folders with server-side pagination, unread counts and search', async () => {
    const page1 = await http().get('/api/v1/emails?folder=inbox&limit=2&page=1').set(user.auth);
    assert.equal(page1.status, 200, page1.text);
    assert.equal(page1.body.data.length, 2);
    const pag = page1.body.meta.pagination;
    assert.ok(pag.total >= 5, 'demo inbox has multiple messages');
    assert.equal(pag.limit, 2);
    assert.equal(pag.totalPages >= 3, true);
    assert.ok(page1.body.meta.unreadCount > 0);
    assert.ok(page1.body.data.every((m) => m.folder === 'inbox'));
    assert.ok(!('bodyHtml' in page1.body.data[0]), 'list payload omits full bodies');

    const page2 = await http().get('/api/v1/emails?folder=inbox&limit=2&page=2').set(user.auth);
    assert.equal(page2.status, 200, page2.text);
    assert.equal(page2.body.data.length, 2);
    const ids1 = new Set(page1.body.data.map((m) => m.id));
    assert.ok(page2.body.data.every((m) => !ids1.has(m.id)), 'pages must not repeat items');

    const search = await http().get('/api/v1/emails?folder=inbox&q=invoice').set(user.auth);
    assert.equal(search.status, 200, search.text);
    assert.ok(search.body.data.length >= 1);
    assert.ok(search.body.data.every((m) => /invoice/i.test(`${m.subject} ${m.snippet} ${m.sender.email} ${m.sender.name}`)));

    const unreadOnly = await http().get('/api/v1/emails?folder=inbox&unread=true').set(user.auth);
    assert.equal(unreadOnly.status, 200, unreadOnly.text);
    assert.ok(unreadOnly.body.data.length > 0);
    assert.ok(unreadOnly.body.data.every((m) => m.read === false));

    const badFolder = await http().get('/api/v1/emails?folder=nowhere').set(user.auth);
    expectError(assert, badFolder, 400, 'VALIDATION_ERROR');
  });

  test('message details include sanitized thread content and attachments are downloadable', async () => {
    const list = await http().get('/api/v1/emails?folder=inbox&q=Interview%20invitation').set(user.auth);
    assert.equal(list.status, 200, list.text);
    const summary = list.body.data[0];
    assert.ok(summary);

    const details = await http().get(`/api/v1/emails/${summary.id}`).set(user.auth);
    assert.equal(details.status, 200, details.text);
    const message = details.body.data.message;
    assert.equal(message.id, summary.id);
    assert.ok(message.bodyHtml.includes('<p>'));
    assert.ok(Array.isArray(details.body.data.threadMessages));
    assert.ok(message.attachments.length >= 1);
    const attachment = message.attachments[0];
    assert.equal(attachment.filename, 'Role_Overview_Frontend_Engineer.pdf');
    assert.equal(attachment.downloadable, true);

    const download = await http().get(`/api/v1/emails/${summary.id}/attachments/${attachment.id}`).set(user.auth);
    assert.equal(download.status, 200, download.text);
    assert.match(download.headers['content-type'], /application\/pdf/);
    assert.match(download.headers['content-disposition'], /attachment; filename="Role_Overview_Frontend_Engineer.pdf"/);
    const downloadBody = Buffer.isBuffer(download.body) ? download.body.toString('utf8') : (download.text || '');
    assert.match(downloadBody, /local demo attachment/i);
  });

  test('sending creates a sanitized Sent message and never double-sends with the same idempotency key', async () => {
    const key = `send-idem-${Date.now()}`;
    const payload = {
      accountId: account.id,
      to: ['Recipient@Example.com'],
      cc: ['copy@example.com'],
      subject: 'Quarterly project update',
      bodyHtml: '<p onclick="steal()">Hello <strong>team</strong><script>alert(1)</script> <a href="javascript:alert(2)">bad</a> <a href="https://example.com">good</a></p>',
      idempotencyKey: key,
    };

    const sent = await http().post('/api/v1/emails/send').set(user.auth).send(payload);
    assert.equal(sent.status, 201, sent.text);
    assert.equal(sent.body.data.status, 'sent');
    assert.equal(sent.body.data.idempotent, false);
    assert.ok(sent.body.data.providerMessageId);
    const message = sent.body.data.message;
    assert.equal(message.folder, 'sent');
    assert.equal(message.direction, 'outbound');
    assert.match(message.bodyHtml, /<strong>team<\/strong>/);
    assert.ok(!/script/i.test(message.bodyHtml), 'scripts must be stripped');
    assert.ok(!/onclick/i.test(message.bodyHtml), 'event handlers must be stripped');
    assert.ok(!/javascript:/i.test(message.bodyHtml), 'javascript: URLs must be stripped');
    assert.match(message.bodyHtml, /href="https:\/\/example\.com"/);
    assert.equal(message.recipients.to[0], 'recipient@example.com');
    assert.deepEqual(message.recipients.cc, ['copy@example.com']);

    // Retry with the same idempotency key returns the original send.
    const retry = await http().post('/api/v1/emails/send').set(user.auth).send({ ...payload, subject: 'Changed subject on retry' });
    assert.equal(retry.status, 201, retry.text);
    assert.equal(retry.body.data.idempotent, true);
    assert.equal(retry.body.data.providerMessageId, sent.body.data.providerMessageId);
    assert.equal(retry.body.data.message.id, message.id);

    const copies = await prisma.emailMessage.findMany({ where: { providerMessageId: sent.body.data.providerMessageId } });
    assert.equal(copies.length, 1);
    assert.equal(await prisma.emailSend.count({ where: { userId: user.id, idempotencyKey: key } }), 1);

    const sentFolder = await http().get('/api/v1/emails?folder=sent&q=Quarterly%20project%20update').set(user.auth);
    assert.equal(sentFolder.status, 200, sentFolder.text);
    assert.ok(sentFolder.body.data.some((m) => m.id === message.id));
  });

  test('replies stay in the original thread', async () => {
    const list = await http().get('/api/v1/emails?folder=inbox&q=portfolio').set(user.auth);
    const original = list.body.data[0];
    assert.ok(original, 'expected the portfolio feedback email in the demo inbox');
    const before = await prisma.emailMessage.count({ where: { threadId: original.threadId } });

    const reply = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id,
      replyToMessageId: original.id,
      to: [original.sender.email],
      subject: 'Re: Quick feedback on your portfolio',
      bodyHtml: '<p>Thanks again — Tuesday works for me.</p>',
    });
    assert.equal(reply.status, 201, reply.text);
    assert.equal(reply.body.data.message.threadId, original.threadId);
    assert.equal(reply.body.data.message.folder, 'sent');
    assert.equal(await prisma.emailMessage.count({ where: { threadId: original.threadId } }), before + 1);
  });

  test('validates send input: empty body, missing recipient and unknown account', async () => {
    const emptyBody = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['x@example.com'], subject: 'Empty', bodyHtml: '<p>  </p>',
    });
    expectError(assert, emptyBody, 400, 'EMPTY_BODY');

    const noRecipient = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, subject: 'Nobody', bodyHtml: '<p>Hi</p>',
    });
    expectError(assert, noRecipient, 400, 'VALIDATION_ERROR');

    const badEmail = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['not-an-email'], subject: 'Bad address', bodyHtml: '<p>Hi</p>',
    });
    expectError(assert, badEmail, 400, 'VALIDATION_ERROR');

    const badAccount = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: 'missing-account', to: ['x@example.com'], subject: 'No account', bodyHtml: '<p>Hi</p>',
    });
    expectError(assert, badAccount, 404, 'NOT_FOUND');
  });

  test('draft lifecycle: create, update, reject invalid edits, send exactly once', async () => {
    const created = await http().post('/api/v1/emails/drafts').set(user.auth).send({
      accountId: account.id,
      to: ['draft.recipient@example.com'],
      subject: 'Draft subject',
      bodyHtml: '<p>First draft body</p>',
    });
    assert.equal(created.status, 201, created.text);
    const draft = created.body.data;
    assert.equal(draft.draft, true);
    assert.equal(draft.folder, 'drafts');
    assert.ok(draft.draftId);

    const draftsFolder = await http().get('/api/v1/emails?folder=drafts&q=Draft%20subject').set(user.auth);
    assert.equal(draftsFolder.status, 200, draftsFolder.text);
    assert.ok(draftsFolder.body.data.some((m) => m.id === draft.id));

    const updated = await http().put(`/api/v1/emails/drafts/${draft.id}`).set(user.auth).send({
      subject: 'Draft subject (revised)',
      bodyHtml: '<p>Revised draft body with <b>more</b> detail.</p>',
      to: ['draft.recipient@example.com', 'second.recipient@example.com'],
    });
    assert.equal(updated.status, 200, updated.text);
    assert.equal(updated.body.data.subject, 'Draft subject (revised)');
    assert.equal(updated.body.data.recipients.to.length, 2);
    assert.match(updated.body.data.bodyHtml, /Revised draft body/);

    // Updating a non-draft message is rejected.
    const inbox = await http().get('/api/v1/emails?folder=inbox&limit=1').set(user.auth);
    const notDraft = await http().put(`/api/v1/emails/drafts/${inbox.body.data[0].id}`).set(user.auth).send({ subject: 'Nope' });
    expectError(assert, notDraft, 400, 'NOT_A_DRAFT');

    // Sending a non-draft as a draft is rejected.
    const sendNotDraft = await http().post('/api/v1/emails/send').set(user.auth).send({ draftId: inbox.body.data[0].id });
    expectError(assert, sendNotDraft, 400, 'NOT_A_DRAFT');

    // Send the draft with an idempotency key; retry must not duplicate it.
    const sendKey = `draft-send-${Date.now()}`;
    const sent = await http().post('/api/v1/emails/send').set(user.auth).send({ draftId: draft.id, idempotencyKey: sendKey });
    assert.equal(sent.status, 201, sent.text);
    assert.equal(sent.body.data.status, 'sent');
    assert.equal(sent.body.data.message.id, draft.id);
    assert.equal(sent.body.data.message.folder, 'sent');
    assert.equal(sent.body.data.message.draft, false);

    const resend = await http().post('/api/v1/emails/send').set(user.auth).send({ draftId: draft.id, idempotencyKey: sendKey });
    assert.equal(resend.status, 201, resend.text);
    assert.equal(resend.body.data.idempotent, true);
    assert.equal(resend.body.data.providerMessageId, sent.body.data.providerMessageId);

    // The draft has left the drafts folder.
    const afterDrafts = await http().get('/api/v1/emails?folder=drafts&q=revised').set(user.auth);
    assert.ok(afterDrafts.body.data.every((m) => m.id !== draft.id));
    // Sending the already-sent draft again via draftId fails because it is no longer a draft.
    const sendAgain = await http().post('/api/v1/emails/send').set(user.auth).send({ draftId: draft.id });
    expectError(assert, sendAgain, 400, 'NOT_A_DRAFT');
  });

  test('read, star, archive, restore and trash transitions are persisted', async () => {
    const list = await http().get('/api/v1/emails?folder=inbox&unread=true&limit=1').set(user.auth);
    const target = list.body.data[0];
    assert.ok(target, 'needs an unread inbox message');
    const unreadBefore = (await http().get('/api/v1/emails?folder=inbox&limit=1').set(user.auth)).body.meta.unreadCount;

    const read = await http().patch(`/api/v1/emails/${target.id}/read`).set(user.auth).send({ read: true });
    assert.equal(read.status, 200, read.text);
    assert.equal(read.body.data.read, true);
    const afterRead = await http().get('/api/v1/emails?folder=inbox&limit=1').set(user.auth);
    assert.equal(afterRead.body.meta.unreadCount, unreadBefore - 1);

    const starred = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({ starred: true });
    assert.equal(starred.status, 200, starred.text);
    assert.equal(starred.body.data.starred, true);

    const archived = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({ archived: true });
    assert.equal(archived.status, 200, archived.text);
    assert.equal(archived.body.data.archived, true);
    assert.equal(archived.body.data.folder, 'archive');
    const inboxAfterArchive = await http().get('/api/v1/emails?folder=inbox&limit=100').set(user.auth);
    assert.ok(inboxAfterArchive.body.data.every((m) => m.id !== target.id), 'archived message leaves inbox');
    const archiveList = await http().get('/api/v1/emails?folder=archive&limit=100').set(user.auth);
    assert.ok(archiveList.body.data.some((m) => m.id === target.id), 'archived message appears in archive');

    const restored = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({ archived: false });
    assert.equal(restored.status, 200, restored.text);
    assert.equal(restored.body.data.folder, 'inbox');
    assert.equal(restored.body.data.archived, false);

    const trashed = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({ trashed: true });
    assert.equal(trashed.status, 200, trashed.text);
    assert.equal(trashed.body.data.trashed, true);
    assert.equal(trashed.body.data.folder, 'trash');
    const trashList = await http().get('/api/v1/emails?folder=trash&limit=100').set(user.auth);
    assert.ok(trashList.body.data.some((m) => m.id === target.id));

    const untrashed = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({ trashed: false });
    assert.equal(untrashed.status, 200, untrashed.text);
    assert.equal(untrashed.body.data.folder, 'inbox');
    assert.equal(untrashed.body.data.trashed, false);

    // Read -> unread works as well.
    const unread = await http().patch(`/api/v1/emails/${target.id}/read`).set(user.auth).send({ read: false });
    assert.equal(unread.status, 200, unread.text);
    assert.equal(unread.body.data.read, false);

    const emptyPatch = await http().patch(`/api/v1/emails/${target.id}`).set(user.auth).send({});
    expectError(assert, emptyPatch, 400, 'VALIDATION_ERROR');
  });

  test('attachments: valid files are accepted; disallowed types, bad base64, size mismatches and oversized payloads are rejected', async () => {
    // Valid attachment through the HTTP API.
    const valid = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id,
      to: ['files@example.com'],
      subject: 'With attachment',
      bodyHtml: '<p>See attached.</p>',
      attachments: [{ filename: 'notes.txt', mimeType: 'text/plain', contentBase64: b64('Hello attachment') }],
    });
    assert.equal(valid.status, 201, valid.text);
    assert.equal(valid.body.data.message.attachments.length, 1);
    assert.equal(valid.body.data.message.attachments[0].filename, 'notes.txt');
    assert.equal(valid.body.data.message.attachments[0].mimeType, 'text/plain');
    assert.equal(valid.body.data.message.attachments[0].size, Buffer.byteLength('Hello attachment'));
    assert.equal(valid.body.data.message.attachments[0].downloadable, true);

    // Disallowed MIME type (executable) is rejected at validation.
    const exe = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['files@example.com'], subject: 'Bad attachment', bodyHtml: '<p>Bad</p>',
      attachments: [{ filename: 'malware.exe', mimeType: 'application/x-msdownload', contentBase64: b64('MZ') }],
    });
    expectError(assert, exe, 400, 'VALIDATION_ERROR');

    // Script/HTML attachment type is not on the allow-list either.
    const html = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['files@example.com'], subject: 'Bad attachment', bodyHtml: '<p>Bad</p>',
      attachments: [{ filename: 'evil.html', mimeType: 'text/html', contentBase64: b64('<script>alert(1)</script>') }],
    });
    expectError(assert, html, 400, 'VALIDATION_ERROR');

    // Invalid base64 content.
    const badBase64 = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['files@example.com'], subject: 'Bad attachment', bodyHtml: '<p>Bad</p>',
      attachments: [{ filename: 'broken.txt', mimeType: 'text/plain', contentBase64: '!!!!not-base64!!!!' }],
    });
    expectError(assert, badBase64, 400, 'INVALID_ATTACHMENT');

    // Declared size does not match decoded content.
    const mismatch = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['files@example.com'], subject: 'Bad attachment', bodyHtml: '<p>Bad</p>',
      attachments: [{ filename: 'wrong-size.txt', mimeType: 'text/plain', contentBase64: b64('short'), size: 9999 }],
    });
    expectError(assert, mismatch, 400, 'INVALID_ATTACHMENT');

    // Oversized (limit is 1 MB in the test environment) — validated in the service layer as well.
    const limitBytes = env.maxAttachmentMb * 1024 * 1024;
    assert.equal(limitBytes, 1024 * 1024);
    const big = Buffer.alloc(limitBytes + 64, 65).toString('base64');
    assert.throws(
      () => validateAttachments([{ filename: 'big.txt', mimeType: 'text/plain', contentBase64: big }]),
      (err) => err.code === 'ATTACHMENT_TOO_LARGE' && err.status === 400,
    );
    // Multiple attachments whose combined size exceeds the limit are also rejected.
    const half = Buffer.alloc(Math.ceil(limitBytes * 0.6), 66).toString('base64');
    assert.throws(
      () => validateAttachments([
        { filename: 'part1.txt', mimeType: 'text/plain', contentBase64: half },
        { filename: 'part2.txt', mimeType: 'text/plain', contentBase64: half },
      ]),
      (err) => err.code === 'ATTACHMENT_TOO_LARGE',
    );
    // Too many attachments is rejected by schema validation (max 10).
    const tooMany = await http().post('/api/v1/emails/send').set(user.auth).send({
      accountId: account.id, to: ['files@example.com'], subject: 'Too many', bodyHtml: '<p>Many</p>',
      attachments: Array.from({ length: 11 }, (_, i) => ({ filename: `f${i}.txt`, mimeType: 'text/plain', contentBase64: b64('x') })),
    });
    expectError(assert, tooMany, 400, 'VALIDATION_ERROR');

    // None of the rejected sends produced a stored message.
    assert.equal(await prisma.emailMessage.count({ where: { subject: { in: ['Bad attachment', 'Too many'] } } }), 0);
  });
});
