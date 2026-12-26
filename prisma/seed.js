/**
 * AutoMail database seed.
 *
 * Creates (idempotently):
 *  - a verified demo user with a connected demo Gmail mailbox, sample threads, labels,
 *    templates, contacts, groups, workflows, a follow-up sequence, a draft campaign and
 *    a pending scheduled email (created via the real service layer);
 *  - an optional admin user for the admin endpoints.
 *
 * Run with: npm run db:seed
 */
import bcrypt from 'bcryptjs';
import { prisma } from '@automail/api/config/prisma.js';
import { assertRuntimeConfig, env } from '@automail/api/config/env.js';
import { connectDemoAccount } from '@automail/api/modules/gmail/accounts.service.js';
import { seedUserWorkspace } from '@automail/api/modules/onboarding/onboarding.service.js';
import { seedStarterFaqs } from '@automail/api/modules/faqs/faqs.service.js';
import { closeQueues } from '@automail/api/config/queues.js';
import { redis } from '@automail/api/config/redis.js';

const DEMO_EMAIL = process.env.SEED_DEMO_EMAIL || 'demo@automail.local';
const DEMO_PASSWORD = process.env.SEED_DEMO_PASSWORD || 'AutoMailDemo#2026';
const ADMIN_EMAIL = process.env.SEED_ADMIN_EMAIL || 'admin@automail.local';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD || 'AutoMailAdmin#2026';

async function upsertUser({ name, email, password, role = 'user', timezone = 'Asia/Kolkata' }) {
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    const updated = await prisma.user.update({
      where: { id: existing.id },
      data: {
        name,
        role,
        status: 'active',
        emailVerifiedAt: existing.emailVerifiedAt || new Date(),
        timezone: existing.timezone || timezone,
      },
    });
    return { user: updated, created: false };
  }
  const passwordHash = await bcrypt.hash(password, 12);
  const user = await prisma.user.create({
    data: {
      name,
      email,
      passwordHash,
      role,
      status: 'active',
      emailVerifiedAt: new Date(),
      timezone,
      preferences: { theme: 'system', onboardingDismissed: false },
    },
  });
  return { user, created: true };
}

async function seedDemoUser() {
  const { user, created } = await upsertUser({
    name: 'Aarav Mehta',
    email: DEMO_EMAIL,
    password: DEMO_PASSWORD,
    timezone: 'Asia/Kolkata',
  });

  let connected = false;
  let connectedNow = false;
  const existingAccount = await prisma.connectedAccount.findFirst({
    where: { userId: user.id, provider: 'gmail', isDemo: true, status: 'connected' },
  });
  if (existingAccount) {
    connected = true;
    // Make sure the starter workspace exists even if a previous seed was interrupted.
    await seedUserWorkspace(user.id, { accountId: existingAccount.id });
    // Workspaces seeded before the FAQ feature keep their audit marker, so backfill the
    // starter FAQs explicitly. seedStarterFaqs is idempotent and only inserts when empty.
    await seedStarterFaqs(user.id);
  } else if (env.demoMode) {
    await connectDemoAccount(user.id, { email: DEMO_EMAIL, name: user.name });
    // Fresh demo mailboxes already get starter FAQs from onboarding; this is a no-op then.
    await seedStarterFaqs(user.id);
    connected = true;
    connectedNow = true;
  } else {
    console.warn('Demo mode is disabled (DEMO_MODE / production). Skipping demo mailbox connection.');
  }

  const counts = {
    messages: await prisma.emailMessage.count({ where: { connectedAccount: { userId: user.id } } }),
    threads: await prisma.emailThread.count({ where: { connectedAccount: { userId: user.id } } }),
    contacts: await prisma.contact.count({ where: { userId: user.id } }),
    groups: await prisma.contactGroup.count({ where: { userId: user.id } }),
    templates: await prisma.emailTemplate.count({ where: { userId: user.id } }),
    workflows: await prisma.automationWorkflow.count({ where: { userId: user.id } }),
    sequences: await prisma.followupSequence.count({ where: { userId: user.id } }),
    campaigns: await prisma.campaign.count({ where: { userId: user.id } }),
    scheduled: await prisma.scheduledEmail.count({ where: { userId: user.id } }),
    notifications: await prisma.notification.count({ where: { userId: user.id } }),
  };

  return { user, created, connected, connectedNow, counts };
}

async function seedAdminUser() {
  const { user, created } = await upsertUser({
    name: 'AutoMail Admin',
    email: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    role: 'admin',
    timezone: 'UTC',
  });
  return { user, created };
}

async function main() {
  assertRuntimeConfig();
  console.log(`\nSeeding AutoMail database (${env.nodeEnv})…`);

  const demo = await seedDemoUser();
  const admin = await seedAdminUser();

  console.log(`\nDemo user ${demo.created ? 'created' : 'already present'}:`);
  console.log(`  Email:    ${DEMO_EMAIL}`);
  console.log(`  Password: ${DEMO_PASSWORD}`);
  console.log(`  Mailbox:  ${demo.connected ? (demo.connectedNow ? 'demo Gmail connected + seeded' : 'demo Gmail already connected') : 'not connected (demo mode disabled)'}`);
  console.log(`  Data:     ${JSON.stringify(demo.counts)}`);
  console.log(`\nAdmin user ${admin.created ? 'created' : 'already present'}:`);
  console.log(`  Email:    ${ADMIN_EMAIL}`);
  console.log(`  Password: ${ADMIN_PASSWORD}`);
  console.log('\nSeed complete. Start the stack with `npm run dev` and open http://localhost:5173.\n');
}

main()
  .catch((err) => {
    console.error('Seed failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await Promise.allSettled([
      closeQueues(),
      prisma.$disconnect(),
      redis.quit().catch(() => {}),
    ]);
    process.exit(process.exitCode || 0);
  });
