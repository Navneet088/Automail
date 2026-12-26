import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';

let transporter = null;

function getTransporter() {
  if (!env.smtpHost) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined,
    });
  }
  return transporter;
}

/**
 * Send transactional mail (verification, password reset).
 * In local development without SMTP the message is logged and devToken is returned
 * so the flow can be completed without an external mail service.
 */
export async function sendTransactionalEmail({ to, subject, text, html }) {
  const tx = getTransporter();
  if (!tx) {
    if (env.nodeEnv !== 'test') {
      logger.info({ to, subject }, 'SMTP not configured; transactional email logged only');
    }
    return { delivered: false, preview: { to, subject, text } };
  }
  try {
    const info = await tx.sendMail({ from: env.emailFrom, to, subject, text, html: html || undefined });
    return { delivered: true, messageId: info.messageId };
  } catch (err) {
    logger.error({ err: err.message, to }, 'transactional email delivery failed');
    return { delivered: false, error: 'Email delivery failed' };
  }
}
