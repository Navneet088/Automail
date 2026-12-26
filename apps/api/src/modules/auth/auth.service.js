import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma.js';
import { env } from '../../config/env.js';
import { AppError, badRequest, conflict, forbidden, notFound, unauthorized } from '../../utils/errors.js';
import { randomToken, sha256 } from '../../utils/crypto.js';
import { signAccessToken } from '../../utils/jwt.js';
import { sendTransactionalEmail } from '../../utils/mailer.js';
import { writeAudit } from '../../utils/audit.js';

const BCRYPT_ROUNDS = 12;
const VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
const RESET_TTL_MS = 60 * 60 * 1000;

export function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    status: user.status,
    emailVerified: Boolean(user.emailVerifiedAt),
    emailVerifiedAt: user.emailVerifiedAt,
    avatarUrl: user.avatarUrl,
    timezone: user.timezone,
    preferences: user.preferences,
    lastLoginAt: user.lastLoginAt,
    createdAt: user.createdAt,
  };
}

function refreshExpiry() {
  return new Date(Date.now() + env.refreshTokenTtlDays * 24 * 60 * 60 * 1000);
}

async function issueSession(user, req) {
  const refreshToken = randomToken(48);
  const expiresAt = refreshExpiry();
  const session = await prisma.session.create({
    data: {
      userId: user.id,
      refreshTokenHash: sha256(refreshToken),
      expiresAt,
      userAgent: (req.headers['user-agent'] || '').slice(0, 300) || null,
      ipAddress: req.ip || null,
    },
  });
  const accessToken = signAccessToken({ userId: user.id, role: user.role, sessionId: session.id });
  return { accessToken, refreshToken, expiresAt, session };
}

async function issueVerificationToken(user) {
  await prisma.verificationToken.updateMany({
    where: { userId: user.id, type: 'email_verification', usedAt: null },
    data: { usedAt: new Date() },
  });
  const raw = randomToken(32);
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      type: 'email_verification',
      tokenHash: sha256(raw),
      expiresAt: new Date(Date.now() + VERIFICATION_TTL_MS),
    },
  });
  const url = `${env.webUrl}/verify-email?token=${raw}`;
  const result = await sendTransactionalEmail({
    to: user.email,
    subject: `Verify your ${env.appName} email`,
    text: `Welcome to ${env.appName}! Verify your email by opening this link (valid for 24 hours): ${url}`,
    html: `<p>Welcome to ${env.appName}!</p><p>Verify your email by clicking the link below. It is valid for 24 hours.</p><p><a href="${url}">Verify my email</a></p>`,
  });
  return {
    delivered: result.delivered,
    ...(env.isProduction ? {} : { devToken: raw, devUrl: url }),
  };
}

export async function register({ name, email, password }, req) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) throw conflict('An account with this email already exists', 'EMAIL_IN_USE');
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  const user = await prisma.user.create({
    data: { name, email, passwordHash },
  });
  const verification = await issueVerificationToken(user);
  const tokens = await issueSession(user, req);
  await writeAudit({
    userId: user.id,
    action: 'auth.register',
    resourceType: 'user',
    resourceId: user.id,
    ipAddress: req.ip,
  });
  return { user: publicUser(user), ...tokens, verification };
}

export async function login({ email, password }, req) {
  const user = await prisma.user.findUnique({ where: { email } });
  const dummyHash = '$2b$12$C6UzMDM.H6dfI/f/IKcEe.9rY/3Y5f5r5G5r5G5r5G5r5G5r5G5r5'; // constant-time-ish fallback
  const ok = user ? await bcrypt.compare(password, user.passwordHash) : await bcrypt.compare(password, dummyHash).catch(() => false);
  if (!user || !ok) throw unauthorized('Invalid email or password', 'INVALID_CREDENTIALS');
  if (user.status !== 'active') throw forbidden('This account has been disabled. Contact support.', 'ACCOUNT_DISABLED');
  const updated = await prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
  const tokens = await issueSession(user, req);
  await writeAudit({
    userId: user.id,
    action: 'auth.login',
    resourceType: 'session',
    resourceId: tokens.session.id,
    ipAddress: req.ip,
  });
  return { user: publicUser(updated), ...tokens };
}

export async function refresh(refreshToken, req) {
  if (!refreshToken) throw unauthorized('No refresh session was provided', 'NO_SESSION');
  const hash = sha256(refreshToken);
  const session = await prisma.session.findUnique({
    where: { refreshTokenHash: hash },
    include: { user: true },
  });
  if (!session || session.revokedAt || session.expiresAt < new Date()) {
    throw unauthorized('Your session has expired. Please sign in again.', 'SESSION_EXPIRED');
  }
  if (session.user.status !== 'active') throw forbidden('This account has been disabled', 'ACCOUNT_DISABLED');

  // Rotate the refresh token on every use.
  const newRefreshToken = randomToken(48);
  const expiresAt = refreshExpiry();
  await prisma.session.update({
    where: { id: session.id },
    data: {
      refreshTokenHash: sha256(newRefreshToken),
      expiresAt,
      lastUsedAt: new Date(),
      userAgent: (req.headers['user-agent'] || '').slice(0, 300) || session.userAgent,
      ipAddress: req.ip || session.ipAddress,
    },
  });
  const accessToken = signAccessToken({ userId: session.user.id, role: session.user.role, sessionId: session.id });
  return { user: publicUser(session.user), accessToken, refreshToken: newRefreshToken, expiresAt, sessionId: session.id };
}

export async function logout(sessionId, userId, req) {
  await prisma.session.updateMany({
    where: { id: sessionId, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  await writeAudit({ userId, action: 'auth.logout', resourceType: 'session', resourceId: sessionId, ipAddress: req.ip });
  return { loggedOut: true };
}

export async function forgotPassword({ email }, req) {
  const user = await prisma.user.findUnique({ where: { email } });
  const generic = { message: 'If an account exists for that email, a reset link has been sent.' };
  if (!user || user.status !== 'active') return generic;

  await prisma.verificationToken.updateMany({
    where: { userId: user.id, type: 'password_reset', usedAt: null },
    data: { usedAt: new Date() },
  });
  const raw = randomToken(32);
  await prisma.verificationToken.create({
    data: {
      userId: user.id,
      type: 'password_reset',
      tokenHash: sha256(raw),
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    },
  });
  const url = `${env.webUrl}/reset-password?token=${raw}`;
  const result = await sendTransactionalEmail({
    to: user.email,
    subject: `Reset your ${env.appName} password`,
    text: `Reset your password using this link (valid for 1 hour): ${url}\nIf you did not request this, you can ignore this email.`,
  });
  await writeAudit({ userId: user.id, action: 'auth.password_reset_requested', resourceType: 'user', resourceId: user.id, ipAddress: req.ip });
  return {
    ...generic,
    delivered: result.delivered,
    ...(env.isProduction ? {} : { devToken: raw, devUrl: url }),
  };
}

export async function resetPassword({ token, password }, req) {
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!record || record.type !== 'password_reset' || record.usedAt || record.expiresAt < new Date()) {
    throw badRequest('This reset link is invalid or has expired. Please request a new one.', 'INVALID_RESET_TOKEN');
  }
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { passwordHash } }),
    prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
    prisma.session.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt: new Date() },
    }),
  ]);
  await writeAudit({
    userId: record.userId,
    action: 'auth.password_reset',
    resourceType: 'user',
    resourceId: record.userId,
    ipAddress: req.ip,
  });
  return { reset: true };
}

export async function verifyEmail({ token }, req) {
  const record = await prisma.verificationToken.findUnique({
    where: { tokenHash: sha256(token) },
    include: { user: true },
  });
  if (!record || record.type !== 'email_verification' || record.usedAt || record.expiresAt < new Date()) {
    throw badRequest('This verification link is invalid or has expired. Request a new one.', 'INVALID_VERIFICATION_TOKEN');
  }
  const verifiedAt = record.user.emailVerifiedAt || new Date();
  await prisma.$transaction([
    prisma.user.update({ where: { id: record.userId }, data: { emailVerifiedAt: verifiedAt } }),
    prisma.verificationToken.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
  ]);
  await writeAudit({
    userId: record.userId,
    action: 'auth.email_verified',
    resourceType: 'user',
    resourceId: record.userId,
    ipAddress: req.ip,
  });
  return { verified: true, email: record.user.email };
}

export async function resendVerification({ email }) {
  const user = await prisma.user.findUnique({ where: { email } });
  const generic = { message: 'If that account still needs verification, a new link has been sent.' };
  if (!user || user.emailVerifiedAt || user.status !== 'active') return generic;
  const verification = await issueVerificationToken(user);
  return { ...generic, ...verification };
}

export async function changePassword(userId, sessionId, { currentPassword, newPassword }, req) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  const valid = await bcrypt.compare(currentPassword, user.passwordHash);
  if (!valid) throw badRequest('Your current password is incorrect', 'INVALID_CURRENT_PASSWORD');
  const passwordHash = await bcrypt.hash(newPassword, BCRYPT_ROUNDS);
  await prisma.$transaction([
    prisma.user.update({ where: { id: userId }, data: { passwordHash } }),
    prisma.session.updateMany({
      where: { userId, revokedAt: null, id: { not: sessionId } },
      data: { revokedAt: new Date() },
    }),
  ]);
  await writeAudit({ userId, action: 'auth.password_changed', resourceType: 'user', resourceId: userId, ipAddress: req.ip });
  return { changed: true };
}

export async function listSessions(userId, currentSessionId) {
  const sessions = await prisma.session.findMany({
    where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { lastUsedAt: 'desc' },
  });
  return sessions.map((s) => ({
    id: s.id,
    current: s.id === currentSessionId,
    userAgent: s.userAgent,
    ipAddress: s.ipAddress,
    createdAt: s.createdAt,
    lastUsedAt: s.lastUsedAt,
    expiresAt: s.expiresAt,
  }));
}

export async function revokeSession(userId, currentSessionId, targetId, req) {
  const session = await prisma.session.findFirst({ where: { id: targetId, userId } });
  if (!session) throw notFound('Session');
  await prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
  await writeAudit({ userId, action: 'auth.session_revoked', resourceType: 'session', resourceId: targetId, ipAddress: req.ip });
  return { revoked: true, current: targetId === currentSessionId };
}

export { AppError };
