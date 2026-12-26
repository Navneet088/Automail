import { prisma } from '../../config/prisma.js';
import { notFound } from '../../utils/errors.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';

const FAQ_SELECT = {
  id: true,
  question: true,
  answer: true,
  category: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
};

export function mapFaq(faq) {
  return {
    id: faq.id,
    question: faq.question,
    answer: faq.answer,
    category: faq.category || null,
    isActive: faq.isActive,
    createdAt: faq.createdAt,
    updatedAt: faq.updatedAt,
  };
}

function cleanCategory(value) {
  if (value === undefined) return undefined;
  const trimmed = typeof value === 'string' ? value.trim() : '';
  return trimmed ? trimmed.slice(0, 40) : null;
}

async function findOwnedFaq(userId, faqId) {
  const faq = await prisma.faq.findFirst({ where: { id: faqId, userId } });
  if (!faq) throw notFound('FAQ');
  return faq;
}

export async function listFaqs(userId, query = {}) {
  const { page = 1, limit = 20, q, includeInactive } = query;
  const where = {
    userId,
    ...(includeInactive === 'true' ? {} : { isActive: true }),
    ...(q
      ? {
          OR: [
            { question: { contains: q, mode: 'insensitive' } },
            { answer: { contains: q, mode: 'insensitive' } },
            { category: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
  const [total, rows, activeCount, allCount] = await Promise.all([
    prisma.faq.count({ where }),
    prisma.faq.findMany({ where, orderBy: { updatedAt: 'desc' }, ...skipTake(page, limit), select: FAQ_SELECT }),
    prisma.faq.count({ where: { userId, isActive: true } }),
    prisma.faq.count({ where: { userId } }),
  ]);
  return {
    items: rows.map(mapFaq),
    pagination: buildPagination(page, limit, total),
    counts: { active: activeCount, total: allCount },
  };
}

export async function createFaq(userId, input) {
  const faq = await prisma.faq.create({
    data: {
      userId,
      question: input.question,
      answer: input.answer,
      category: cleanCategory(input.category) ?? null,
      isActive: input.isActive !== undefined ? input.isActive : true,
    },
    select: FAQ_SELECT,
  });
  return mapFaq(faq);
}

export async function updateFaq(userId, faqId, input) {
  const existing = await findOwnedFaq(userId, faqId);
  const data = {};
  if (input.question !== undefined) data.question = input.question;
  if (input.answer !== undefined) data.answer = input.answer;
  if (input.category !== undefined) data.category = cleanCategory(input.category) ?? null;
  if (input.isActive !== undefined) data.isActive = input.isActive;
  const updated = await prisma.faq.update({ where: { id: existing.id }, data, select: FAQ_SELECT });
  return mapFaq(updated);
}

export async function deleteFaq(userId, faqId) {
  const existing = await findOwnedFaq(userId, faqId);
  await prisma.faq.delete({ where: { id: existing.id } });
  return { id: faqId, deleted: true };
}

/** Active FAQs used by the reply agent, newest edits first. */
export async function listActiveFaqs(userId, take = 100) {
  const rows = await prisma.faq.findMany({
    where: { userId, isActive: true },
    orderBy: { updatedAt: 'desc' },
    take,
    select: { id: true, question: true, answer: true, category: true },
  });
  return rows.map((f) => ({ id: f.id, question: f.question, answer: f.answer, category: f.category || null }));
}

/** Starter FAQ set seeded once into a workspace so FAQ-grounded replies work out of the box. */
export const STARTER_FAQS = [
  {
    question: 'What are your customer support hours?',
    answer: 'Our support team is available Monday to Friday, 9:00 AM to 6:00 PM IST. Emails sent outside these hours are answered on the next business day.',
    category: 'Support',
  },
  {
    question: 'How can I reset my account password?',
    answer: 'Open the sign-in page, choose "Forgot password", and enter the email address linked to your account. We will send a secure reset link that stays valid for 30 minutes.',
    category: 'Account',
  },
  {
    question: 'How long does delivery take?',
    answer: 'Orders are dispatched within 2 business days. Standard delivery takes 3 to 5 business days after dispatch, and you will receive a tracking link by email.',
    category: 'Orders',
  },
  {
    question: 'What is your refund policy?',
    answer: 'If an item arrives damaged or incorrect, tell us within 7 days of delivery with a photo of the item and packaging. Once verified, we arrange a replacement or a refund to the original payment method.',
    category: 'Billing',
  },
  {
    question: 'Can I reschedule a meeting or appointment?',
    answer: 'Yes. Reply with at least two alternative dates and times that suit you, and we will confirm the new slot by email.',
    category: 'Meetings',
  },
];

/** Insert the starter FAQs for a user once. Idempotent: skips when the user already has FAQs. */
export async function seedStarterFaqs(userId) {
  const existing = await prisma.faq.count({ where: { userId } });
  if (existing > 0) return { seeded: false, count: existing };
  await prisma.faq.createMany({
    data: STARTER_FAQS.map((faq) => ({ userId, question: faq.question, answer: faq.answer, category: faq.category, isActive: true })),
  });
  return { seeded: true, count: STARTER_FAQS.length };
}
