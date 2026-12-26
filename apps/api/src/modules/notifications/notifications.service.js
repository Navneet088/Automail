import { prisma } from '../../config/prisma.js';
import { notFound } from '../../utils/errors.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';

export function mapNotification(n) {
  return {
    id: n.id,
    type: n.type,
    title: n.title,
    message: n.message,
    link: n.link,
    payload: n.payload || null,
    read: Boolean(n.readAt),
    readAt: n.readAt,
    createdAt: n.createdAt,
  };
}

export async function listNotifications(userId, query = {}) {
  const page = Number(query.page) || 1;
  const limit = Math.min(100, Number(query.limit) || 20);
  const unreadOnly = query.unread === 'true';
  const where = { userId, ...(unreadOnly ? { readAt: null } : {}) };
  const [total, rows, unreadCount] = await Promise.all([
    prisma.notification.count({ where }),
    prisma.notification.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(page, limit) }),
    prisma.notification.count({ where: { userId, readAt: null } }),
  ]);
  return {
    items: rows.map(mapNotification),
    pagination: buildPagination(page, limit, total),
    unreadCount,
  };
}

export async function getUnreadCount(userId) {
  return prisma.notification.count({ where: { userId, readAt: null } });
}

export async function markNotificationRead(userId, notificationId) {
  const existing = await prisma.notification.findFirst({ where: { id: notificationId, userId } });
  if (!existing) throw notFound('Notification');
  const updated = existing.readAt
    ? existing
    : await prisma.notification.update({ where: { id: existing.id }, data: { readAt: new Date() } });
  return { notification: mapNotification(updated), unreadCount: await getUnreadCount(userId) };
}

export async function markAllNotificationsRead(userId) {
  const result = await prisma.notification.updateMany({
    where: { userId, readAt: null },
    data: { readAt: new Date() },
  });
  return { updated: result.count, unreadCount: 0 };
}

export async function deleteNotification(userId, notificationId) {
  const existing = await prisma.notification.findFirst({ where: { id: notificationId, userId } });
  if (!existing) throw notFound('Notification');
  await prisma.notification.delete({ where: { id: existing.id } });
  return { id: notificationId, deleted: true, unreadCount: await getUnreadCount(userId) };
}
