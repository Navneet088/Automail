import { prisma } from '../config/prisma.js';
import { logger } from '../config/logger.js';

/** Record a security or consequential action. Never throws into callers. */
export async function writeAudit({ userId = null, action, resourceType, resourceId = null, metadata = {}, ipAddress = null }) {
  try {
    await prisma.auditLog.create({
      data: {
        userId,
        action,
        resourceType,
        resourceId: resourceId ? String(resourceId) : null,
        metadata,
        ipAddress,
      },
    });
  } catch (err) {
    logger.warn({ err: err.message, action }, 'failed to write audit log');
  }
}
