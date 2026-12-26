import { google } from 'googleapis';
import { AppError } from '../../utils/errors.js';
import { decrypt } from '../../utils/crypto.js';
import { sanitizeEmailHtml, stripHtml, textToHtml } from '../../utils/html.js';
import { buildRawMime, parseAddressHeader, parseSingleAddress } from './mime.js';
import { createAuthorizedClient, revokeGoogleToken } from './oauth.js';
import { env } from '../../config/env.js';

function providerErrorFrom(err) {
  if (err instanceof AppError) return err;
  const providerStatus = err?.response?.status || err?.status || err?.code;
  const apiMessage = err?.response?.data?.error?.message || err?.message || 'Gmail API error';
  if (String(apiMessage).toLowerCase().includes('invalid_grant') || providerStatus === 401) {
    const e = new AppError(409, 'GMAIL_REAUTH_REQUIRED', 'Your Gmail connection needs to be re-authorized. Reconnect the account in Settings.');
    e.retryable = false;
    e.providerStatus = providerStatus;
    return e;
  }
  if (providerStatus === 404) {
    const e = new AppError(404, 'GMAIL_NOT_FOUND', 'The requested Gmail item was not found.');
    e.retryable = false;
    e.providerStatus = 404;
    return e;
  }
  const e = new AppError(502, 'GMAIL_PROVIDER_ERROR', 'Gmail could not complete the request. Please try again.', {
    providerStatus: typeof providerStatus === 'number' ? providerStatus : undefined,
  });
  e.retryable = !providerStatus || providerStatus === 429 || providerStatus >= 500;
  e.providerStatus = providerStatus;
  e.providerMessage = String(apiMessage).slice(0, 300);
  return e;
}

async function withGmail(account, fn) {
  let gmail;
  try {
    gmail = gmailFor(account);
  } catch (err) {
    throw providerErrorFrom(err);
  }
  try {
    return await fn(gmail);
  } catch (err) {
    throw providerErrorFrom(err);
  }
}

function gmailFor(account) {
  const refreshToken = decrypt(account.encryptedRefreshToken);
  if (!refreshToken) {
    const e = new AppError(409, 'GMAIL_REAUTH_REQUIRED', 'This Gmail account has no stored credentials. Reconnect it in Settings.');
    e.retryable = false;
    throw e;
  }
  const auth = createAuthorizedClient(refreshToken);
  return google.gmail({ version: 'v1', auth });
}

function decodeBase64Url(data) {
  if (!data) return '';
  return Buffer.from(data, 'base64url').toString('utf8');
}

function headerMap(payload) {
  const map = {};
  for (const h of payload?.headers || []) {
    if (h?.name) map[String(h.name).toLowerCase()] = h.value || '';
  }
  return map;
}

// Only the headers the reply agent needs to recognise newsletters and auto-replies are stored.
export const REPLY_AGENT_HEADER_KEYS = [
  'list-unsubscribe',
  'list-id',
  'precedence',
  'auto-submitted',
  'x-autoreply',
  'x-autorespond',
  'x-autoresponder',
  'x-mailchimp-campaign',
  'x-campaign-id',
  'x-sfmc-campaign-id',
  'x-ses-campaign-id',
];

export function extractReplyAgentHeaders(headers = {}) {
  const out = {};
  for (const key of REPLY_AGENT_HEADER_KEYS) {
    const value = headers[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      out[key] = String(value).trim().slice(0, 500);
    }
  }
  return Object.keys(out).length ? out : null;
}

function collectBodies(part, acc) {
  if (!part) return;
  const mime = String(part.mimeType || '').toLowerCase();
  const isAttachment = Boolean(part.filename && part.body?.attachmentId);
  if (isAttachment) {
    acc.attachments.push({
      providerAttachmentId: part.body.attachmentId,
      filename: part.filename,
      mimeType: mime || 'application/octet-stream',
      size: Number(part.body.size) || 0,
      contentId: headerMap(part)['content-id'] || null,
    });
  } else if (part.body?.data) {
    if (mime === 'text/plain') acc.text.push(decodeBase64Url(part.body.data));
    else if (mime === 'text/html') acc.html.push(decodeBase64Url(part.body.data));
  }
  for (const child of part.parts || []) collectBodies(child, acc);
}

export function mapGmailMessage(raw, accountEmail = '') {
  const payload = raw.payload || {};
  const headers = headerMap(payload);
  const labels = raw.labelIds || [];
  const bodies = { text: [], html: [], attachments: [] };
  collectBodies(payload, bodies);

  const htmlRaw = bodies.html.join('\n').trim();
  const textRaw = bodies.text.join('\n').trim();
  const bodyHtml = sanitizeEmailHtml(htmlRaw || textToHtml(textRaw));
  const bodyText = (textRaw || stripHtml(htmlRaw) || raw.snippet || '').trim();

  const from = parseSingleAddress(headers.from || '');
  const to = parseAddressHeader(headers.to || '').map((a) => a.email);
  const cc = parseAddressHeader(headers.cc || '').map((a) => a.email);
  const bcc = parseAddressHeader(headers.bcc || '').map((a) => a.email);

  const isDraft = labels.includes('DRAFT');
  const isTrashed = labels.includes('TRASH');
  const isSent = labels.includes('SENT');
  const inInbox = labels.includes('INBOX');
  const isSpam = labels.includes('SPAM');

  let folder = 'archive';
  if (isTrashed) folder = 'trash';
  else if (isDraft) folder = 'drafts';
  else if (isSent) folder = 'sent';
  else if (isSpam) folder = 'spam';
  else if (inInbox) folder = 'inbox';

  const direction = isSent || isDraft ? 'outbound' : 'inbound';
  const receivedMs = Number(raw.internalDate) || Date.now();

  return {
    providerMessageId: raw.id,
    providerThreadId: raw.threadId,
    subject: headers.subject || '(no subject)',
    snippet: raw.snippet || bodyText.slice(0, 180),
    bodyText,
    bodyHtml,
    senderName: from.name || null,
    senderEmail: from.email || (direction === 'outbound' ? accountEmail : 'unknown@unknown'),
    recipients: { to, cc, bcc },
    receivedAt: new Date(receivedMs),
    direction,
    readState: !labels.includes('UNREAD'),
    isStarred: labels.includes('STARRED'),
    isArchived: folder === 'archive',
    isTrashed,
    isDraft,
    folder,
    providerLabelIds: labels,
    headers: extractReplyAgentHeaders(headers),
    attachments: bodies.attachments,
    inReplyTo: headers['in-reply-to'] || null,
    references: headers.references || null,
    messageIdHeader: headers['message-id'] || null,
  };
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let index = 0;
  async function run() {
    while (index < items.length) {
      const current = index++;
      results[current] = await worker(items[current], current);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, run));
  return results;
}

export class GmailProvider {
  name = 'gmail';

  async getProfile(account) {
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.getProfile({ userId: 'me' });
      return { email: data.emailAddress, historyId: String(data.historyId), messagesTotal: data.messagesTotal, threadsTotal: data.threadsTotal };
    });
  }

  /**
   * Initial sync window. Defaults mirror the worker backfill (newest 300 regular messages +
   * 50 spam). Queue-less serverless calls pass a smaller window (`inboxFirst`, `maxMessages`,
   * `maxSpamMessages`, `timeBudgetMs`) so the first sync fits inside the function time limit.
   */
  async syncInitial(account, options = {}) {
    const toLimit = (value, fallback) => {
      const n = Number(value);
      return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
    };
    const maxMessages = toLimit(options.maxMessages, 300);
    const maxSpamMessages = toLimit(options.maxSpamMessages, 50);
    const inboxFirst = Boolean(options.inboxFirst);
    const timeBudgetMs = toLimit(options.timeBudgetMs, 0);

    return withGmail(account, async (gmail) => {
      const profile = (await gmail.users.getProfile({ userId: 'me' })).data;
      const labelsRes = await gmail.users.labels.list({ userId: 'me' });
      const labels = (labelsRes.data.labels || []).map((l) => ({
        providerLabelId: l.id,
        name: l.name,
        type: l.type === 'system' ? 'system' : 'user',
        color: l.color?.backgroundColor || null,
      }));

      const idSet = new Set();
      const remaining = () => Math.max(0, maxMessages - idSet.size);
      const addIds = (messages, limit) => {
        for (const m of (messages || []).slice(0, Math.max(0, limit))) if (m.id) idSet.add(m.id);
      };

      if (inboxFirst && remaining() > 0) {
        // Inline first pass: fill the Inbox with its newest mail first, then recent other mail.
        const inboxCap = Math.min(remaining(), Math.max(1, Math.ceil(maxMessages * 0.8)));
        const inboxRes = await gmail.users.messages.list({
          userId: 'me',
          maxResults: Math.min(100, inboxCap),
          q: 'in:inbox',
          includeSpamTrash: true,
        });
        addIds(inboxRes.data.messages, inboxCap);
        if (remaining() > 0) {
          const otherRes = await gmail.users.messages.list({
            userId: 'me',
            maxResults: Math.min(100, remaining()),
            q: '-in:spam -in:chat -in:inbox',
            includeSpamTrash: true,
          });
          addIds(otherRes.data.messages, remaining());
        }
      } else {
        let pageToken;
        // Initial window: most recent regular-mailbox messages, newest first. Older mail stays in
        // Gmail and arrives through history sync / search-on-demand in future releases.
        for (let page = 0; page < 3 && remaining() > 0; page += 1) {
          const res = await gmail.users.messages.list({
            userId: 'me',
            maxResults: Math.min(100, remaining()),
            pageToken,
            q: '-in:spam -in:chat',
            includeSpamTrash: true,
          });
          addIds(res.data.messages, remaining());
          pageToken = res.data.nextPageToken;
          if (!pageToken) break;
        }
      }

      // The AI reply agent also watches the Spam folder, so pull the most recent spam separately.
      if (maxSpamMessages > 0) {
        const spamRes = await gmail.users.messages.list({
          userId: 'me',
          maxResults: Math.min(50, maxSpamMessages),
          q: 'in:spam',
          includeSpamTrash: true,
        });
        addIds(spamRes.data.messages, maxSpamMessages);
      }

      const ids = [...idSet];
      const deadline = timeBudgetMs > 0 ? Date.now() + timeBudgetMs : null;
      let skipped = 0;
      const fetched = await mapLimit(ids, 4, async (id) => {
        if (deadline && Date.now() > deadline) {
          skipped += 1;
          return null;
        }
        try {
          const res = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
          return mapGmailMessage(res.data, account.email);
        } catch (err) {
          const mapped = providerErrorFrom(err);
          if (mapped.providerStatus === 404) return null;
          throw mapped;
        }
      });

      return { cursor: String(profile.historyId), labels, messages: fetched.filter(Boolean), skipped };
    });
  }

  async syncChanges(account, cursor) {
    if (!cursor) return { fullResyncRequired: true, cursor: null, changedMessages: [], deletedProviderMessageIds: [] };
    return withGmail(account, async (gmail) => {
      const affectedIds = new Set();
      const deletedIds = new Set();
      let pageToken;
      let historyId = String(cursor);
      try {
        for (let page = 0; page < 10; page += 1) {
          const res = await gmail.users.history.list({
            userId: 'me',
            startHistoryId: String(cursor),
            maxResults: 100,
            pageToken,
          });
          const history = res.data.history || [];
          for (const h of history) {
            if (h.id) historyId = String(h.id);
            for (const added of h.messagesAdded || []) {
              if (added.message?.id) affectedIds.add(added.message.id);
            }
            for (const deleted of h.messagesDeleted || []) {
              if (deleted.message?.id) {
                deletedIds.add(deleted.message.id);
                affectedIds.delete(deleted.message.id);
              }
            }
            for (const m of h.messages || []) {
              if (m.id) affectedIds.add(m.id);
            }
            for (const change of [...(h.labelsAdded || []), ...(h.labelsRemoved || [])]) {
              if (change.message?.id && !deletedIds.has(change.message.id)) affectedIds.add(change.message.id);
            }
          }
          pageToken = res.data.nextPageToken;
          if (!pageToken) break;
        }
      } catch (err) {
        const mapped = providerErrorFrom(err);
        if (mapped.providerStatus === 404 || mapped.providerStatus === 400) {
          // Expired or invalid history cursor → safe full resync.
          return { fullResyncRequired: true, cursor: null, changedMessages: [], deletedProviderMessageIds: [] };
        }
        throw mapped;
      }

      const changedMessages = [];
      const toFetch = [...affectedIds].filter((id) => !deletedIds.has(id));
      await mapLimit(toFetch, 4, async (id) => {
        try {
          const res = await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
          changedMessages.push(mapGmailMessage(res.data, account.email));
        } catch (err) {
          const mapped = providerErrorFrom(err);
          if (mapped.providerStatus === 404) deletedIds.add(id);
          else throw mapped;
        }
      });

      const profile = (await gmail.users.getProfile({ userId: 'me' })).data;
      return {
        fullResyncRequired: false,
        cursor: String(profile.historyId || historyId),
        changedMessages,
        deletedProviderMessageIds: [...deletedIds],
      };
    });
  }

  async sendMessage(account, message) {
    return withGmail(account, async (gmail) => {
      const raw = await buildRawMime({ from: account.email, ...message });
      const requestBody = { raw };
      if (message.threadProviderId) requestBody.threadId = message.threadProviderId;
      const { data } = await gmail.users.messages.send({ userId: 'me', requestBody });
      return { providerMessageId: data.id, providerThreadId: data.threadId };
    });
  }

  async createDraft(account, draft) {
    return withGmail(account, async (gmail) => {
      const raw = await buildRawMime({ from: account.email, ...draft });
      const message = { raw };
      if (draft.threadProviderId) message.threadId = draft.threadProviderId;
      const { data } = await gmail.users.drafts.create({ userId: 'me', requestBody: { message } });
      return {
        providerDraftId: data.id,
        providerMessageId: data.message?.id,
        providerThreadId: data.message?.threadId || draft.threadProviderId || null,
      };
    });
  }

  async updateDraft(account, draft) {
    return withGmail(account, async (gmail) => {
      const raw = await buildRawMime({ from: account.email, ...draft });
      const message = { raw };
      if (draft.threadProviderId) message.threadId = draft.threadProviderId;
      const { data } = await gmail.users.drafts.update({
        userId: 'me',
        id: draft.providerDraftId,
        requestBody: { message },
      });
      return {
        providerDraftId: data.id,
        providerMessageId: data.message?.id,
        providerThreadId: data.message?.threadId || draft.threadProviderId || null,
      };
    });
  }

  async sendDraft(account, draft) {
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.drafts.send({
        userId: 'me',
        requestBody: { id: draft.providerDraftId },
      });
      return { providerMessageId: data.id, providerThreadId: data.threadId };
    });
  }

  async modifyLabels(account, providerMessageId, { addLabelIds = [], removeLabelIds = [] }) {
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.messages.modify({
        userId: 'me',
        id: providerMessageId,
        requestBody: { addLabelIds, removeLabelIds },
      });
      return { providerLabelIds: data.labelIds || [] };
    });
  }

  async getAttachment(account, { providerMessageId, providerAttachmentId }) {
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.messages.attachments.get({
        userId: 'me',
        messageId: providerMessageId,
        id: providerAttachmentId,
      });
      return { data: Buffer.from(data.data || '', 'base64url'), size: data.size };
    });
  }

  async ensureLabel(account, name) {
    return withGmail(account, async (gmail) => {
      const list = await gmail.users.labels.list({ userId: 'me' });
      const found = (list.data.labels || []).find((l) => l.name?.toLowerCase() === name.toLowerCase());
      if (found) {
        return { providerLabelId: found.id, name: found.name, type: found.type === 'system' ? 'system' : 'user', color: found.color?.backgroundColor || null };
      }
      const { data } = await gmail.users.labels.create({
        userId: 'me',
        requestBody: {
          name,
          labelListVisibility: 'labelShow',
          messageListVisibility: 'show',
        },
      });
      return { providerLabelId: data.id, name: data.name, type: 'user', color: data.color?.backgroundColor || null };
    });
  }

  async listLabels(account) {
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.labels.list({ userId: 'me' });
      return (data.labels || []).map((l) => ({
        providerLabelId: l.id,
        name: l.name,
        type: l.type === 'system' ? 'system' : 'user',
        color: l.color?.backgroundColor || null,
      }));
    });
  }

  async watch(account) {
    if (!env.googlePubsubTopic) return null;
    return withGmail(account, async (gmail) => {
      const { data } = await gmail.users.watch({
        userId: 'me',
        requestBody: { topicName: env.googlePubsubTopic, labelIds: ['INBOX'] },
      });
      return {
        historyId: data.historyId ? String(data.historyId) : null,
        expiration: data.expiration ? new Date(Number(data.expiration)) : null,
        resourceId: data.historyId ? `${account.id}:${data.historyId}` : null,
      };
    });
  }

  async revoke(account) {
    const refreshToken = decrypt(account.encryptedRefreshToken);
    return revokeGoogleToken(refreshToken);
  }
}

export const gmailProvider = new GmailProvider();
