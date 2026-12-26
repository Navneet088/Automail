import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { writeAudit } from '../../utils/audit.js';
import { decrypt } from '../../utils/crypto.js';
import { revokeGoogleToken } from '../../providers/gmail/oauth.js';
import { publicUser } from '../auth/auth.service.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';

export async function updateProfile(userId, input) {
  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing) throw notFound('User');
  const data = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.timezone !== undefined) data.timezone = input.timezone;
  if (input.avatarUrl !== undefined) data.avatarUrl = input.avatarUrl || null;
  if (input.preferences !== undefined) {
    const current = existing.preferences && typeof existing.preferences === 'object' ? existing.preferences : {};
    data.preferences = { ...current, ...input.preferences };
  }
  const updated = await prisma.user.update({ where: { id: userId }, data });
  return publicUser(updated);
}

export async function exportUserData(userId) {
  const user = await prisma.user.findUnique({ where: { id: userId } });
  if (!user) throw notFound('User');
  const [
    accounts, emailLabels, emailThreads, emailMessages, contacts, groups, templates, campaigns, scheduledEmails, followupSequences,
    workflows, executions, aiGenerations, notifications, auditLogs, usageRecords, agentRuns, faqs, emailLogs, replyDrafts,
  ] = await Promise.all([
    prisma.connectedAccount.findMany({ where: { userId }, select: { id: true, provider: true, email: true, displayName: true, status: true, scopes: true, lastSyncedAt: true, isDemo: true, createdAt: true } }),
    prisma.emailLabel.findMany({ where: { connectedAccount: { userId } }, orderBy: { name: 'asc' } }),
    prisma.emailThread.findMany({ where: { connectedAccount: { userId } }, orderBy: { latestMessageAt: 'desc' } }),
    prisma.emailMessage.findMany({ where: { connectedAccount: { userId } }, orderBy: { receivedAt: 'desc' }, include: { attachments: true } }),
    prisma.contact.findMany({ where: { userId }, include: { groups: { include: { group: { select: { name: true } } } } } }),
    prisma.contactGroup.findMany({ where: { userId }, include: { members: { select: { contactId: true } } } }),
    prisma.emailTemplate.findMany({ where: { userId } }),
    prisma.campaign.findMany({ where: { userId }, include: { recipients: { include: { contact: { select: { email: true, name: true } } } } } }),
    prisma.scheduledEmail.findMany({ where: { userId } }),
    prisma.followupSequence.findMany({ where: { userId }, include: { steps: true, enrollments: { include: { events: true } } } }),
    prisma.automationWorkflow.findMany({ where: { userId } }),
    prisma.automationExecution.findMany({ where: { userId }, orderBy: { startedAt: 'desc' }, take: 1000 }),
    prisma.aiGeneration.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 1000 }),
    prisma.notification.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 500 }),
    prisma.auditLog.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 2000 }),
    prisma.usageRecord.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 2000 }),
    prisma.agentRun.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 500 }),
    prisma.faq.findMany({ where: { userId }, orderBy: { updatedAt: 'desc' } }),
    prisma.emailLog.findMany({ where: { userId }, orderBy: { receivedAt: 'desc' }, take: 2000 }),
    prisma.replyDraft.findMany({ where: { userId }, orderBy: { createdAt: 'desc' }, take: 2000 }),
  ]);

  return {
    exportedAt: new Date().toISOString(),
    format: 'automail-export-v1',
    profile: publicUser(user),
    connectedAccounts: accounts,
    emailLabels,
    emailThreads,
    emailMessages,
    contacts: contacts.map((c) => ({ ...c, groups: c.groups.map((g) => g.group.name) })),
    contactGroups: groups,
    templates,
    campaigns,
    scheduledEmails,
    followupSequences,
    workflows,
    automationExecutions: executions,
    aiGenerations,
    notifications,
    auditLogs,
    usageRecords,
    agentRuns,
    faqs,
    emailLogs,
    replyDrafts,
  };
}

/**
 * Permanently delete a user account after password confirmation.
 * Provider tokens are revoked first; database records are removed by cascades.
 */
export async function deleteAccount(userId, { password }, req) {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: { connectedAccounts: true },
  });
  if (!user) throw notFound('User');
  if (user.role === 'admin') {
    const adminCount = await prisma.user.count({ where: { role: 'admin', status: 'active' } });
    if (adminCount <= 1) {
      throw forbidden('The last active administrator cannot delete their own account.', 'LAST_ADMIN');
    }
  }
  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) throw badRequest('Password is incorrect', 'INVALID_PASSWORD');

  for (const account of user.connectedAccounts) {
    if (account.status !== 'connected' || account.isDemo) continue;
    try {
      const refreshToken = decrypt(account.encryptedRefreshToken);
      await revokeGoogleToken(refreshToken);
    } catch {
      // Continue deletion even if provider revocation fails; local data is erased.
    }
  }

  const email = user.email;
  await writeAudit({
    userId: null,
    action: 'account.deleted',
    resourceType: 'user',
    resourceId: userId,
    metadata: { email, accountsRevoked: user.connectedAccounts.length },
    ipAddress: req.ip,
  });
  await prisma.user.delete({ where: { id: userId } });
  return { deleted: true };
}

export async function adminListUsers(query) {
  const { page, limit, search, status, role } = query;
  const where = {
    ...(status ? { status } : {}),
    ...(role ? { role } : {}),
    ...(search ? { OR: [{ email: { contains: search, mode: 'insensitive' } }, { name: { contains: search, mode: 'insensitive' } }] } : {}),
  };
  const [total, users] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      ...skipTake(page, limit),
      include: { _count: { select: { connectedAccounts: true, contacts: true, workflows: true } } },
    }),
  ]);
  return {
    items: users.map((u) => ({ ...publicUser(u), counts: u._count })),
    pagination: buildPagination(page, limit, total),
  };
}

export async function adminUpdateUser(actorId, targetId, input) {
  const target = await prisma.user.findUnique({ where: { id: targetId } });
  if (!target) throw notFound('User');
  if (actorId === targetId && (input.status === 'disabled' || input.role === 'user')) {
    throw badRequest('You cannot disable or demote your own administrator account', 'SELF_LOCKOUT');
  }
  if (input.role === 'user' && target.role === 'admin') {
    const admins = await prisma.user.count({ where: { role: 'admin', status: 'active' } });
    if (admins <= 1) throw conflict('At least one active administrator is required', 'LAST_ADMIN');
  }
  const data = {};
  if (input.status) data.status = input.status;
  if (input.role) data.role = input.role;
  const updated = await prisma.user.update({ where: { id: targetId }, data });
  if (input.status === 'disabled') {
    await prisma.session.updateMany({ where: { userId: targetId, revokedAt: null }, data: { revokedAt: new Date() } });
  }
  await writeAudit({
    userId: actorId,
    action: 'admin.user_updated',
    resourceType: 'user',
    resourceId: targetId,
    metadata: data,
  });
  return publicUser(updated);
}

export async function adminStats() {
  const [users, activeUsers, accounts, messages, workflows, executions, campaigns] = await Promise.all([
    prisma.user.count(),
    prisma.user.count({ where: { status: 'active' } }),
    prisma.connectedAccount.count({ where: { status: 'connected' } }),
    prisma.emailMessage.count(),
    prisma.automationWorkflow.count(),
    prisma.automationExecution.count(),
    prisma.campaign.count(),
  ]);
  return { users, activeUsers, connectedAccounts: accounts, messages, workflows, executions, campaigns };
}
