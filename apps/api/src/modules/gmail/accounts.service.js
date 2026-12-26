import { prisma } from '../../config/prisma.js';
import { env, gmailOAuthConfigured, queuesAvailable } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { encrypt, decrypt, sha256 } from '../../utils/crypto.js';
import { writeAudit } from '../../utils/audit.js';
import { buildAuthorizationUrl, exchangeCode, fetchGoogleUser } from '../../providers/gmail/oauth.js';
import { getEmailProvider } from '../../providers/email-provider.js';
import { enqueueAccountSync, syncAccount } from './sync.service.js';
import { seedDemoMailbox } from './demo.seed.js';

export function sanitizeAccount(account, extra = {}) {
  return {
    id: account.id,
    provider: account.provider,
    email: account.email,
    displayName: account.displayName,
    avatarUrl: account.avatarUrl,
    scopes: account.scopes,
    status: account.status,
    lastSyncedAt: account.lastSyncedAt,
    lastSyncError: account.lastSyncError,
    watchExpiration: account.watchExpiration,
    isDemo: account.isDemo,
    createdAt: account.createdAt,
    ...extra,
  };
}

/** Fetch an account owned by the current user, optionally requiring a live connection. */
export async function getOwnedAccount(userId, accountId, { requireConnected = true } = {}) {
  const account = await prisma.connectedAccount.findFirst({ where: { id: accountId, userId } });
  if (!account) throw notFound('Connected account');
  if (requireConnected && account.status !== 'connected') {
    if (account.status === 'error') {
      throw new AppError(409, 'GMAIL_REAUTH_REQUIRED', 'This Gmail account needs to be reconnected in Settings before it can be used.');
    }
    throw new AppError(409, 'ACCOUNT_DISCONNECTED', 'This Gmail account is disconnected. Reconnect it in Settings.');
  }
  return account;
}

export async function getDefaultAccount(userId, preferredAccountId = null) {
  if (preferredAccountId) return getOwnedAccount(userId, preferredAccountId, { requireConnected: true });
  const account = await prisma.connectedAccount.findFirst({
    where: { userId, status: 'connected' },
    orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }],
  });
  if (!account) {
    throw new AppError(400, 'NO_CONNECTED_ACCOUNT', 'Connect a Gmail account first in Settings → Connected accounts.', {
      action: 'connect_gmail',
    });
  }
  return account;
}

export async function listAccounts(userId) {
  const accounts = await prisma.connectedAccount.findMany({
    where: { userId },
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
  });
  const ids = accounts.map((a) => a.id);
  const [unreadGroups, totals] = await Promise.all([
    ids.length
      ? prisma.emailMessage.groupBy({
          by: ['connectedAccountId'],
          where: { connectedAccountId: { in: ids }, folder: 'inbox', readState: false },
          _count: { _all: true },
        })
      : [],
    ids.length
      ? prisma.emailMessage.groupBy({
          by: ['connectedAccountId'],
          where: { connectedAccountId: { in: ids } },
          _count: { _all: true },
        })
      : [],
  ]);
  const unreadMap = new Map(unreadGroups.map((g) => [g.connectedAccountId, g._count._all]));
  const totalMap = new Map(totals.map((g) => [g.connectedAccountId, g._count._all]));
  return accounts.map((a) =>
    sanitizeAccount(a, { unreadCount: unreadMap.get(a.id) || 0, messageCount: totalMap.get(a.id) || 0 }),
  );
}

export async function startGmailConnect(userId) {
  if (!gmailOAuthConfigured()) {
    throw new AppError(
      400,
      'GMAIL_NOT_CONFIGURED',
      'Gmail OAuth is not configured on this server. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable real Gmail connections.',
    );
  }
  const { url, state, codeVerifier } = buildAuthorizationUrl(userId);
  await prisma.oAuthState.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  await prisma.oAuthState.create({
    data: {
      state,
      userId,
      codeVerifier: encrypt(codeVerifier),
      expiresAt: new Date(Date.now() + 10 * 60 * 1000),
    },
  });
  return { url, state, expiresInSeconds: 600 };
}

export async function handleGmailCallback({ code, state, error }) {
  if (error) throw badRequest('Google authorization was cancelled or denied.', 'GMAIL_OAUTH_DENIED');
  if (!code || !state) throw badRequest('Missing OAuth code or state.', 'GMAIL_OAUTH_INVALID');

  const record = await prisma.oAuthState.findUnique({ where: { state: String(state) } });
  if (!record || record.usedAt || record.expiresAt < new Date()) {
    throw badRequest('OAuth state is invalid or has expired. Start the connection again.', 'GMAIL_OAUTH_STATE_INVALID');
  }
  // One-time use: atomically consume the state before exchanging the code.
  const consumed = await prisma.oAuthState.updateMany({
    where: { id: record.id, usedAt: null },
    data: { usedAt: new Date() },
  });
  if (consumed.count !== 1) {
    throw badRequest('OAuth state has already been used. Start the connection again.', 'GMAIL_OAUTH_STATE_USED');
  }

  let codeVerifier;
  try {
    codeVerifier = decrypt(record.codeVerifier);
  } catch {
    throw badRequest('OAuth state could not be verified. Start the connection again.', 'GMAIL_OAUTH_STATE_INVALID');
  }

  const tokens = await exchangeCode(String(code), codeVerifier);
  const profile = await fetchGoogleUser(tokens);
  if (!profile.email) throw badRequest('Google account did not return an email address.', 'GMAIL_PROFILE_FAILED');

  const existing = await prisma.connectedAccount.findUnique({
    where: { userId_provider_providerAccountId: { userId: record.userId, provider: 'gmail', providerAccountId: profile.id } },
  });

  let encryptedRefresh = tokens.refresh_token ? encrypt(tokens.refresh_token) : existing?.encryptedRefreshToken || null;
  if (!encryptedRefresh) {
    throw badRequest('Google did not return a refresh token. Remove AutoMail from your Google account permissions and connect again.', 'GMAIL_REFRESH_TOKEN_MISSING');
  }

  const scopes = tokens.scope ? String(tokens.scope).split(/\s+/).filter(Boolean) : existing?.scopes || [];
  const account = await prisma.connectedAccount.upsert({
    where: { userId_provider_providerAccountId: { userId: record.userId, provider: 'gmail', providerAccountId: profile.id } },
    create: {
      userId: record.userId,
      provider: 'gmail',
      providerAccountId: profile.id,
      email: profile.email,
      displayName: profile.name,
      avatarUrl: profile.picture,
      encryptedRefreshToken: encryptedRefresh,
      scopes,
      status: 'connected',
      isDemo: false,
    },
    update: {
      email: profile.email,
      displayName: profile.name,
      avatarUrl: profile.picture,
      encryptedRefreshToken: encryptedRefresh,
      scopes,
      status: 'connected',
      lastSyncError: null,
      isDemo: false,
    },
  });

  await writeAudit({
    userId: record.userId,
    action: existing ? 'gmail.reconnected' : 'gmail.connected',
    resourceType: 'connected_account',
    resourceId: account.id,
    metadata: { provider: 'gmail', email: account.email },
  });

  // Populate the inbox immediately. With a worker/queue the initial job runs in the background;
  // on queue-less deployments (Vercel) run a bounded initial sync inside this request. A sync
  // failure must never turn a successful Google connection into an OAuth error.
  try {
    let queued = false;
    if (queuesAvailable()) {
      queued = Boolean(await enqueueAccountSync(account, { mode: 'initial' }));
    }
    if (!queued) {
      const sync = await syncAccount(account.id, { mode: 'initial', inline: true });
      logger.info(
        { accountId: account.id, mode: sync.mode, processed: sync.processed, created: sync.created },
        'initial Gmail sync finished during connect',
      );
    }
  } catch (err) {
    logger.warn(
      { accountId: account.id, err: String(err?.message || err).slice(0, 300) },
      'initial Gmail sync after connect failed',
    );
  }

  const fresh = await prisma.connectedAccount.findUnique({ where: { id: account.id } });
  return { account: sanitizeAccount(fresh || account), userId: record.userId };
}

export async function connectDemoAccount(userId, input = {}) {
  if (!env.demoMode) {
    throw forbidden('Demo mailbox connections are disabled. Connect a real Gmail account instead.', 'DEMO_DISABLED');
  }
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  const email = String(input.email || user.email).trim().toLowerCase();
  const providerAccountId = `demo:${user.id}:${email}`;
  const existing = await prisma.connectedAccount.findUnique({
    where: { userId_provider_providerAccountId: { userId, provider: 'gmail', providerAccountId } },
  });
  if (existing && existing.status === 'connected') {
    throw conflict('This demo Gmail mailbox is already connected.', 'DEMO_ALREADY_CONNECTED');
  }
  const data = {
    email,
    displayName: input.name || user.name,
    encryptedRefreshToken: encrypt(`demo-refresh-${userId}`),
    scopes: ['demo:mailbox'],
    status: 'connected',
    lastSyncError: null,
    isDemo: true,
  };
  const account = existing
    ? await prisma.connectedAccount.update({ where: { id: existing.id }, data })
    : await prisma.connectedAccount.create({
        data: { ...data, userId, provider: 'gmail', providerAccountId },
      });

  const seed = await seedDemoMailbox(account);
  await writeAudit({
    userId,
    action: 'gmail.demo_connected',
    resourceType: 'connected_account',
    resourceId: account.id,
    metadata: { demo: true, email: account.email },
  });

  // Seed a starter workspace (templates, contacts, labels) once, best-effort.
  try {
    const { seedUserWorkspace } = await import('../onboarding/onboarding.service.js');
    await seedUserWorkspace(userId, { accountId: account.id });
  } catch (err) {
    logger.debug({ err: err.message }, 'demo workspace seeding skipped');
  }

  return { account: sanitizeAccount(await prisma.connectedAccount.findUnique({ where: { id: account.id } })), seed };
}

export async function disconnectAccount(userId, accountId, req = null) {
  const account = await getOwnedAccount(userId, accountId, { requireConnected: false });
  if (account.status === 'disconnected') {
    return { id: account.id, disconnected: true, alreadyDisconnected: true };
  }

  // Revoke at Google when supported. Even if revocation reports already-invalid,
  // credentials are wiped locally and all future access is blocked.
  try {
    const provider = getEmailProvider(account);
    await provider.revoke(account);
  } catch (err) {
    logger.warn({ accountId: account.id, err: err.message }, 'provider token revocation failed during disconnect');
  }

  const now = new Date();
  await prisma.$transaction([
    prisma.connectedAccount.update({
      where: { id: account.id },
      data: {
        encryptedRefreshToken: null,
        encryptedAccessToken: null,
        syncCursor: null,
        watchExpiration: null,
        watchResourceId: null,
        status: 'disconnected',
        lastSyncError: null,
      },
    }),
    prisma.scheduledEmail.updateMany({
      where: { accountId: account.id, status: { in: ['pending', 'queued'] } },
      data: { status: 'cancelled', cancelledAt: now, error: 'Gmail account disconnected' },
    }),
    prisma.campaign.updateMany({
      where: { connectedAccountId: account.id, status: { in: ['running', 'scheduled'] } },
      data: { status: 'paused' },
    }),
    prisma.followupEnrollment.updateMany({
      where: { accountId: account.id, status: { in: ['active', 'awaiting_approval'] } },
      data: { status: 'paused', nextRunAt: null, stopReason: 'account_disconnected' },
    }),
  ]);

  await writeAudit({
    userId,
    action: 'gmail.disconnected',
    resourceType: 'connected_account',
    resourceId: account.id,
    metadata: { email: account.email },
    ipAddress: req?.ip || null,
  });

  return { id: account.id, disconnected: true, alreadyDisconnected: false };
}

export function callbackRedirect(params) {
  const base = `${env.webUrl}/settings/accounts`;
  return `${base}?${new URLSearchParams(params).toString()}`;
}
