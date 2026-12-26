import { z } from 'zod';
import Groq from 'groq-sdk';
import { prisma } from '../../config/prisma.js';
import { env, groqConfigured } from '../../config/env.js';
import { logger } from '../../config/logger.js';
import { AppError, badRequest, notFound } from '../../utils/errors.js';
import { sanitizeEmailHtml, stripHtml, textToHtml } from '../../utils/html.js';
import { buildPagination, skipTake } from '../../utils/pagination.js';
import { writeAudit } from '../../utils/audit.js';
import { AI_CATEGORIES } from '@automail/shared';
import {
  composePrompt, rewritePrompt, summarizePrompt, replyPrompt, classifyPrompt,
  translatePrompt, subjectsPrompt, wrapUntrusted,
} from '@automail/prompts';
import * as demoAi from './demo-ai.js';
import { createDraft } from '../emails/email.service.js';

let groqClient = null;
function getGroq() {
  if (!groqConfigured()) return null;
  if (!groqClient) {
    groqClient = new Groq({
      apiKey: env.groqApiKey,
      ...(env.groqBaseUrl ? { baseURL: env.groqBaseUrl } : {}),
    });
  }
  return groqClient;
}

export function getAiStatus() {
  if (groqConfigured()) return { configured: true, mode: 'groq', provider: 'groq', model: env.groqModel };
  const demo = env.aiDemoFallback;
  return {
    configured: demo,
    mode: demo ? 'demo' : 'unconfigured',
    provider: demo ? 'demo' : null,
    model: demo ? 'demo-local' : null,
    demoFallback: demo,
  };
}

// ─── Validation schemas for AI output ────────────────────────────────────────

const htmlAndText = {
  bodyText: z.string().min(1).max(50000),
  bodyHtml: z.string().max(120000).optional(),
};

const composeOutputSchema = z.object({
  subject: z.string().min(1).max(300),
  ...htmlAndText,
  summary: z.string().max(500).optional().default(''),
  suggestedFollowUp: z.string().max(300).nullable().optional().default(null),
});

const rewriteOutputSchema = z.object({
  rewrittenText: z.string().min(1).max(20000),
  changes: z.array(z.string().max(300)).max(12).optional().default([]),
  alternativeVersion: z.string().max(20000).nullable().optional().default(null),
});

const summarizeOutputSchema = z.object({
  summary: z.string().min(1).max(4000),
  keyPoints: z.array(z.string().max(600)).max(10).optional().default([]),
  actionItems: z.array(z.object({
    task: z.string().min(1).max(500),
    dueDate: z.string().max(100).nullable().optional().default(null),
    owner: z.string().max(100).nullable().optional().default(null),
  })).max(10).optional().default([]),
  sentiment: z.enum(['positive', 'neutral', 'negative', 'mixed']).optional().default('neutral'),
});

const replyOutputSchema = z.object({
  subject: z.string().max(400).optional().default(''),
  ...htmlAndText,
  reasoning: z.string().max(1000).optional().default(''),
});

const classifyOutputSchema = z.object({
  category: z.enum(AI_CATEGORIES),
  priority: z.enum(['urgent', 'high', 'normal', 'low']),
  priorityReason: z.string().max(500),
  summary: z.string().max(1000),
  actions: z.array(z.object({
    task: z.string().min(1).max(500),
    dueDate: z.string().max(100).nullable().optional().default(null),
  })).max(10).optional().default([]),
  labels: z.array(z.string().max(40)).max(8).optional().default([]),
  confidence: z.number().min(0).max(1).optional().default(0.7),
});

const translateOutputSchema = z.object({
  translatedText: z.string().min(1).max(20000),
  sourceLanguage: z.string().max(60).optional().default('auto-detected'),
  targetLanguage: z.string().max(60),
  notes: z.string().max(500).nullable().optional().default(null),
});

const subjectsOutputSchema = z.object({
  subjects: z.array(z.string().min(1).max(160)).min(1).max(10),
});

// ─── Generic structured AI call with validation + one repair attempt ─────────

function parseJsonLoose(content) {
  let text = String(content || '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  try {
    return JSON.parse(text);
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1));
    throw new Error('AI response was not valid JSON');
  }
}

/**
 * Call Groq for a JSON response validated by Zod. In local development without a
 * Groq key, an explicitly labelled deterministic demo fallback can be used.
 */
export async function callAiJson({ prompt, schema, fallback = null, temperature = 0.35, maxTokens = 1600 }) {
  const startedAt = Date.now();
  const client = getGroq();
  if (!client) {
    if (env.aiDemoFallback && fallback) {
      const data = schema.parse(fallback());
      return {
        data,
        model: 'demo-local',
        promptTokens: null,
        completionTokens: null,
        latencyMs: Date.now() - startedAt,
        demo: true,
      };
    }
    throw new AppError(503, 'AI_NOT_CONFIGURED', 'AI features are not configured. Add GROQ_API_KEY to the server environment to enable them.');
  }

  const model = env.groqModel;
  // Reasoning models (gpt-oss) spend part of the completion budget on hidden reasoning tokens
  // before emitting JSON, so keep reasoning short and allow a larger budget on retry.
  const isReasoningModel = /gpt-oss/i.test(model);
  const baseMessages = [
    { role: 'system', content: prompt.system },
    { role: 'user', content: prompt.user },
  ];
  let messages = baseMessages;
  let tokenBudget = maxTokens;
  let lastError = null;
  let totalPrompt = 0;
  let totalCompletion = 0;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    let completion;
    try {
      completion = await client.chat.completions.create({
        model,
        messages,
        temperature,
        max_tokens: tokenBudget,
        ...(isReasoningModel ? { reasoning_effort: 'low' } : {}),
        response_format: { type: 'json_object' },
      });
    } catch (err) {
      const status = err?.status || err?.code;
      const providerCode = err?.error?.code || err?.code || '';
      const providerMessage = String(err?.error?.message || err?.message || '');
      const jsonValidationFailure = status === 400
        && (providerCode === 'json_validate_failed' || /json_validate_failed|Failed to (validate|generate) JSON/i.test(providerMessage));
      if (jsonValidationFailure) {
        // Groq rejects JSON-mode responses that were cut off before a complete JSON document
        // (typically because reasoning tokens consumed max_tokens). Retry once with a bigger
        // budget and a stricter instruction instead of failing the whole request.
        lastError = new Error('AI provider returned incomplete JSON');
        if (attempt === 0) {
          logger.warn({ status, providerCode, attempt, maxTokens: tokenBudget, task: prompt.system.slice(0, 40) }, 'Groq returned incomplete JSON; retrying with a larger token budget');
          tokenBudget = Math.min(Math.max(tokenBudget * 2, 1600), 4096);
          messages = [
            { role: 'system', content: prompt.system },
            { role: 'user', content: `${prompt.user}\n\nIMPORTANT: Reply with one compact, valid JSON object that matches the required shape exactly. Do not include markdown fences or any text outside the JSON.` },
          ];
          continue;
        }
        break;
      }
      logger.warn({ status, task: prompt.system.slice(0, 40), err: err?.message }, 'Groq request failed');
      if (status === 401 || status === 403) {
        throw new AppError(502, 'AI_PROVIDER_AUTH_ERROR', 'The configured Groq API key was rejected. Check GROQ_API_KEY on the server.');
      }
      if (status === 429) {
        throw new AppError(429, 'AI_RATE_LIMITED', 'The AI provider is rate limiting requests. Please wait a moment and try again.');
      }
      const e = new AppError(502, 'AI_PROVIDER_ERROR', 'The AI provider could not complete this request. Please try again.');
      e.retryable = !status || status >= 500 || status === 429;
      throw e;
    }

    totalPrompt += completion.usage?.prompt_tokens || 0;
    totalCompletion += completion.usage?.completion_tokens || 0;
    const content = completion.choices?.[0]?.message?.content || '';
    try {
      const parsed = parseJsonLoose(content);
      const data = schema.parse(parsed);
      return {
        data,
        model,
        promptTokens: totalPrompt,
        completionTokens: totalCompletion,
        latencyMs: Date.now() - startedAt,
        demo: false,
      };
    } catch (err) {
      lastError = err;
      if (attempt === 0) {
        tokenBudget = Math.min(Math.max(tokenBudget * 2, 1600), 4096);
        messages = [
          ...baseMessages,
          { role: 'assistant', content: String(content).slice(0, 4000) },
          { role: 'user', content: `Your previous output failed validation: ${String(err.message).slice(0, 600)}. Return corrected JSON only, matching the required shape exactly.` },
        ];
      }
    }
  }
  logger.warn({ err: lastError?.message }, 'AI output failed schema validation after repair attempt');
  throw new AppError(502, 'AI_INVALID_OUTPUT', 'The AI returned an unexpected response. Please try again.');
}

async function recordGeneration({ userId, task, result, inputReference, output, status = 'success', error = null }) {
  try {
    const generation = await prisma.aiGeneration.create({
      data: {
        userId,
        task,
        model: result?.model || env.groqModel,
        inputReference,
        output: output ?? undefined,
        status,
        latencyMs: result?.latencyMs ?? null,
        promptTokens: result?.promptTokens ?? null,
        completionTokens: result?.completionTokens ?? null,
        error,
      },
    });
    if (status === 'success') {
      await prisma.usageRecord.create({
        data: {
          userId,
          feature: `ai:${task}`,
          units: result?.completionTokens || 1,
          metadata: { model: result?.model, generationId: generation.id },
        },
      });
    }
    return generation;
  } catch (err) {
    logger.warn({ err: err.message, task }, 'failed to record AI generation');
    return null;
  }
}

function cleanRichOutput(output) {
  const bodyText = (output.bodyText && output.bodyText.trim()) || stripHtml(output.bodyHtml || '');
  const bodyHtml = sanitizeEmailHtml(output.bodyHtml || textToHtml(bodyText));
  return { ...output, bodyText, bodyHtml: bodyHtml || textToHtml(bodyText) };
}

// ─── Email context helpers (ownership enforced) ──────────────────────────────

function formatMessageForAi(m) {
  const recipients = m.recipients || {};
  const date = new Date(m.receivedAt).toUTCString();
  const body = String(m.bodyText || m.snippet || '').slice(0, 5000);
  return [
    `From: ${m.senderName ? `${m.senderName} ` : ''}<${m.senderEmail}>`,
    `To: ${(recipients.to || []).join(', ')}`,
    `Date: ${date}`,
    `Subject: ${m.subject}`,
    '',
    body,
  ].join('\n');
}

async function getOwnedMessageForAi(userId, messageId) {
  const message = await prisma.emailMessage.findFirst({
    where: { id: messageId, connectedAccount: { userId } },
    include: { attachments: { select: { filename: true } } },
  });
  if (!message) throw notFound('Email');
  return message;
}

async function buildThreadContext(userId, threadId) {
  const thread = await prisma.emailThread.findFirst({
    where: { id: threadId, connectedAccount: { userId } },
    include: { messages: { orderBy: { receivedAt: 'asc' } } },
  });
  if (!thread) throw notFound('Thread');
  const content = thread.messages.slice(-12).map(formatMessageForAi).join('\n\n---\n\n');
  return { title: thread.subject, content: content.slice(0, 14000), count: thread.messages.length };
}

async function resolveTextOrMessage(userId, { messageId, threadId, text }, maxLen = 12000) {
  if (text) return { text: text.slice(0, maxLen), reference: { source: 'text' } };
  if (messageId) {
    const m = await getOwnedMessageForAi(userId, messageId);
    return { text: formatMessageForAi(m).slice(0, maxLen), reference: { source: 'message', messageId }, message: m };
  }
  if (threadId) {
    const t = await buildThreadContext(userId, threadId);
    return { text: t.content.slice(0, maxLen), reference: { source: 'thread', threadId } };
  }
  throw badRequest('Provide a message, thread, or text', 'MISSING_CONTENT');
}

// ─── AI features ─────────────────────────────────────────────────────────────

export async function aiCompose(userId, input) {
  const prompt = composePrompt(input);
  const reference = { task: 'compose', tone: input.tone, saveAsDraft: input.saveAsDraft };
  let result;
  try {
    result = await callAiJson({
      prompt,
      schema: composeOutputSchema,
      fallback: () => demoAi.demoCompose(input),
    });
  } catch (err) {
    await recordGeneration({ userId, task: 'compose', result: { model: env.groqModel }, inputReference: reference, status: 'failed', error: err.message });
    throw err;
  }
  const cleaned = cleanRichOutput(result.data);
  const output = { ...cleaned, summary: cleaned.summary || '' };
  const generation = await recordGeneration({ userId, task: 'compose', result, inputReference: reference, output });

  let draft = null;
  let savedAsDraft = false;
  let draftError = null;
  let draftAccountId = null;
  if (input.saveAsDraft) {
    try {
      const account = input.accountId
        ? await prisma.connectedAccount.findFirst({ where: { id: input.accountId, userId, status: 'connected' } })
        : await prisma.connectedAccount.findFirst({ where: { userId, status: 'connected' }, orderBy: [{ isDemo: 'desc' }, { createdAt: 'asc' }] });
      if (input.accountId && !account) throw new AppError(404, 'ACCOUNT_NOT_FOUND', 'The selected Gmail account was not found or is disconnected.');
      if (account) {
        draftAccountId = account.id;
        draft = await createDraft(userId, {
          accountId: account.id,
          to: [],
          subject: output.subject,
          bodyHtml: output.bodyHtml,
          bodyText: output.bodyText,
        });
        savedAsDraft = true;
      }
    } catch (err) {
      if (err instanceof AppError && err.code === 'ACCOUNT_NOT_FOUND') throw err;
      draftError = err instanceof AppError ? err.message : 'The draft could not be saved to Gmail.';
      logger.warn({ err: draftError }, 'AI compose draft save failed');
    }
  }
  await writeAudit({
    userId,
    action: 'ai.compose',
    resourceType: 'ai_generation',
    resourceId: generation?.id,
    metadata: { model: result.model, savedAsDraft, draftId: draft?.id || null, demo: result.demo },
  });
  return {
    task: 'compose',
    model: result.model,
    demo: result.demo,
    result: output,
    savedAsDraft,
    draft,
    draftAccountId,
    draftError,
    generationId: generation?.id,
    latencyMs: result.latencyMs,
  };
}

export async function aiRewrite(userId, input) {
  const prompt = rewritePrompt(input);
  let result;
  try {
    result = await callAiJson({ prompt, schema: rewriteOutputSchema, fallback: () => demoAi.demoRewrite(input) });
  } catch (err) {
    await recordGeneration({ userId, task: 'rewrite', result: { model: env.groqModel }, inputReference: { tone: input.tone }, status: 'failed', error: err.message });
    throw err;
  }
  const output = { ...result.data, changes: result.data.changes.slice(0, 8) };
  const generation = await recordGeneration({ userId, task: 'rewrite', result, inputReference: { tone: input.tone }, output });
  await writeAudit({ userId, action: 'ai.rewrite', resourceType: 'ai_generation', resourceId: generation?.id, metadata: { model: result.model } });
  return { task: 'rewrite', model: result.model, demo: result.demo, result: output, generationId: generation?.id, latencyMs: result.latencyMs };
}

export async function aiSummarize(userId, input) {
  const resolved = await resolveTextOrMessage(userId, input);
  const prompt = summarizePrompt({ text: resolved.text, maxPoints: input.maxPoints });
  let result;
  try {
    result = await callAiJson({
      prompt,
      schema: summarizeOutputSchema,
      fallback: () => demoAi.demoSummarize({ text: resolved.text, maxPoints: input.maxPoints }),
    });
  } catch (err) {
    await recordGeneration({ userId, task: 'summarize', result: { model: env.groqModel }, inputReference: resolved.reference, status: 'failed', error: err.message });
    throw err;
  }
  const generation = await recordGeneration({ userId, task: 'summarize', result, inputReference: resolved.reference, output: result.data });
  await writeAudit({ userId, action: 'ai.summarize', resourceType: 'ai_generation', resourceId: generation?.id, metadata: { model: result.model, ...resolved.reference } });
  return { task: 'summarize', model: result.model, demo: result.demo, result: result.data, generationId: generation?.id, latencyMs: result.latencyMs };
}

export async function aiReply(userId, input) {
  const message = await getOwnedMessageForAi(userId, input.messageId);
  const content = formatMessageForAi(message);
  const prompt = replyPrompt({ context: content, tone: input.tone, instruction: input.instruction });
  let result;
  try {
    result = await callAiJson({
      prompt,
      schema: replyOutputSchema,
      fallback: () => demoAi.demoReply({ context: content, tone: input.tone, instruction: input.instruction }),
    });
  } catch (err) {
    await recordGeneration({ userId, task: 'reply', result: { model: env.groqModel }, inputReference: { messageId: message.id }, status: 'failed', error: err.message });
    throw err;
  }
  const cleaned = cleanRichOutput(result.data);
  const subject = cleaned.subject || (/^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`);
  const output = { ...cleaned, subject };
  const generation = await recordGeneration({ userId, task: 'reply', result, inputReference: { messageId: message.id }, output });

  let draft = null;
  let savedAsDraft = false;
  let draftError = null;
  if (input.saveAsDraft) {
    const recipients = message.direction === 'outbound'
      ? (Array.isArray(message.recipients?.to) ? message.recipients.to : [])
      : [message.senderEmail];
    try {
      draft = await createDraft(userId, {
        accountId: message.connectedAccountId,
        to: recipients,
        subject,
        bodyHtml: output.bodyHtml,
        bodyText: output.bodyText,
        replyToMessageId: message.id,
      });
      savedAsDraft = true;
    } catch (err) {
      draftError = err instanceof AppError ? err.message : 'The reply draft could not be saved to Gmail.';
      logger.warn({ err: draftError }, 'AI reply draft save failed');
    }
  }
  await writeAudit({
    userId,
    action: 'ai.reply',
    resourceType: 'ai_generation',
    resourceId: generation?.id,
    metadata: { model: result.model, messageId: message.id, savedAsDraft, draftId: draft?.id || null },
  });
  return {
    task: 'reply', model: result.model, demo: result.demo, result: output,
    savedAsDraft, draft, draftError, generationId: generation?.id, latencyMs: result.latencyMs,
  };
}

export async function aiClassify(userId, input) {
  const resolved = await resolveTextOrMessage(userId, input, 8000);
  const prompt = classifyPrompt({ text: resolved.text });
  let result;
  try {
    result = await callAiJson({ prompt, schema: classifyOutputSchema, fallback: () => demoAi.demoClassify({ text: resolved.text }) });
  } catch (err) {
    await recordGeneration({ userId, task: 'classify', result: { model: env.groqModel }, inputReference: resolved.reference, status: 'failed', error: err.message });
    throw err;
  }
  const generation = await recordGeneration({ userId, task: 'classify', result, inputReference: resolved.reference, output: result.data });
  await writeAudit({ userId, action: 'ai.classify', resourceType: 'ai_generation', resourceId: generation?.id, metadata: { model: result.model } });
  return { task: 'classify', model: result.model, demo: result.demo, result: result.data, generationId: generation?.id, latencyMs: result.latencyMs };
}

export async function aiTranslate(userId, input) {
  const resolved = await resolveTextOrMessage(userId, { messageId: input.messageId, text: input.text }, 8000);
  const prompt = translatePrompt({ text: resolved.text, targetLanguage: input.targetLanguage });
  let result;
  try {
    result = await callAiJson({
      prompt,
      schema: translateOutputSchema,
      fallback: () => demoAi.demoTranslate({ text: resolved.text, targetLanguage: input.targetLanguage }),
    });
  } catch (err) {
    await recordGeneration({ userId, task: 'translate', result: { model: env.groqModel }, inputReference: resolved.reference, status: 'failed', error: err.message });
    throw err;
  }
  const generation = await recordGeneration({ userId, task: 'translate', result, inputReference: resolved.reference, output: result.data });
  await writeAudit({ userId, action: 'ai.translate', resourceType: 'ai_generation', resourceId: generation?.id, metadata: { model: result.model } });
  return { task: 'translate', model: result.model, demo: result.demo, result: result.data, generationId: generation?.id, latencyMs: result.latencyMs };
}

export async function aiSubjects(userId, input) {
  const prompt = subjectsPrompt(input);
  let result;
  try {
    result = await callAiJson({ prompt, schema: subjectsOutputSchema, fallback: () => demoAi.demoSubjects(input) });
  } catch (err) {
    await recordGeneration({ userId, task: 'subjects', result: { model: env.groqModel }, inputReference: { count: input.count }, status: 'failed', error: err.message });
    throw err;
  }
  const output = { subjects: result.data.subjects.slice(0, input.count) };
  const generation = await recordGeneration({ userId, task: 'subjects', result, inputReference: { count: input.count }, output });
  await writeAudit({ userId, action: 'ai.subjects', resourceType: 'ai_generation', resourceId: generation?.id, metadata: { model: result.model } });
  return { task: 'subjects', model: result.model, demo: result.demo, result: output, generationId: generation?.id, latencyMs: result.latencyMs };
}

export async function listAiHistory(userId, query) {
  const { page, limit, task } = query;
  const where = { userId, ...(task ? { task } : {}) };
  const [total, items] = await Promise.all([
    prisma.aiGeneration.count({ where }),
    prisma.aiGeneration.findMany({ where, orderBy: { createdAt: 'desc' }, ...skipTake(page, limit) }),
  ]);
  return {
    items: items.map((g) => ({
      id: g.id, task: g.task, model: g.model, status: g.status, output: g.output,
      latencyMs: g.latencyMs, promptTokens: g.promptTokens, completionTokens: g.completionTokens,
      error: g.error, createdAt: g.createdAt,
    })),
    pagination: buildPagination(page, limit, total),
  };
}

// Exposed for other AI-backed modules (e.g. the reply agent) so usage and audit metadata
// stay in one place.
export { recordGeneration as recordAiGeneration, wrapUntrusted };
