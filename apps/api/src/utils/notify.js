import { prisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';

export async function createNotification({ userId, type = 'system', title, message, link = null, payload = null }) {
  try {
    return await prisma.notification.create({
      data: { userId, type, title, message, link, payload },
    });
  } catch (err) {
    logger.warn({ err: err.message, type }, 'failed to create notification');
    return null;
  }
}
