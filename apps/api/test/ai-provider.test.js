// Groq provider resilience: reasoning models (gpt-oss) spend hidden tokens before emitting
// JSON, so a too-small token budget makes Groq reject the completion with
// `json_validate_failed`. callAiJson must keep reasoning short, retry once with a bigger
// token budget, and surface actionable error codes.
import './helpers/test-env.js';
import test, { after, before, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { z } from 'zod';
import { env } from '../src/config/env.js';
import { prisma } from '../src/config/prisma.js';

const requests = [];
let scripted = [];

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (chunk) => { raw += chunk; });
  req.on('end', () => {
    let body = null;
    try { body = JSON.parse(raw); } catch { body = null; }
    requests.push({ method: req.method, url: req.url, authorization: req.headers.authorization, body });
    const next = scripted.shift();
    if (!next) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'No scripted Groq response' } }));
      return;
    }
    res.writeHead(next.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(next.body));
  });
});

function chatCompletion(content) {
  return {
    id: 'chatcmpl-test',
    object: 'chat.completion',
    created: 1700000000,
    model: env.groqModel,
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
  };
}

function providerError(code, message, type = 'invalid_request_error') {
  return { error: { message, type, code } };
}

const outputSchema = z.object({
  categories: z.array(z.enum(['query', 'complaint', 'urgent', 'meeting', 'spam'])).min(1),
  language: z.string(),
  summary: z.string(),
  needsReply: z.boolean(),
});
const prompt = {
  system: 'You classify inbound emails and reply with JSON.',
  user: 'From: customer@example.com\nSubject: My order arrived damaged',
};
const validPayload = {
  categories: ['complaint'],
  language: 'en',
  summary: 'Damaged order',
  needsReply: true,
};

let callAiJson;
let AppError;

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  env.groqApiKey = 'test-groq-key';
  env.groqModel = 'openai/gpt-oss-120b';
  env.groqBaseUrl = `http://127.0.0.1:${port}`;
  ({ callAiJson } = await import('../src/modules/ai/ai.service.js'));
  ({ AppError } = await import('../src/utils/errors.js'));
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await prisma.$disconnect().catch(() => {});
});

describe('Groq structured output resilience', () => {
  test('reasoning models get reasoning_effort=low and a retry with a larger token budget when JSON is cut off', async () => {
    requests.length = 0;
    scripted = [
      {
        status: 400,
        body: providerError('json_validate_failed', "Failed to generate JSON. Please adjust your prompt. See 'failed_generation' for more details."),
      },
      { status: 200, body: chatCompletion(JSON.stringify(validPayload)) },
    ];

    const result = await callAiJson({ prompt, schema: outputSchema, temperature: 0.1, maxTokens: 900 });

    assert.equal(result.demo, false);
    assert.equal(result.model, 'openai/gpt-oss-120b');
    assert.equal(result.data.categories[0], 'complaint');
    assert.equal(result.completionTokens, 20);
    assert.equal(requests.length, 2);

    const [first, second] = requests;
    assert.match(first.url, /\/chat\/completions$/);
    assert.equal(first.authorization, 'Bearer test-groq-key');
    assert.equal(first.body.model, 'openai/gpt-oss-120b');
    assert.equal(first.body.reasoning_effort, 'low');
    assert.equal(first.body.max_tokens, 900);
    assert.equal(first.body.response_format.type, 'json_object');

    assert.equal(second.body.reasoning_effort, 'low');
    assert.equal(second.body.max_tokens, 1800, 'retry should double the token budget (900 -> 1800)');
    assert.equal(second.body.messages.length, 2);
    assert.match(second.body.messages[1].content, /compact, valid JSON/);
  });

  test('repairs a schema-invalid completion once with a larger budget', async () => {
    requests.length = 0;
    scripted = [
      { status: 200, body: chatCompletion(JSON.stringify({ categories: [], language: 'en' })) },
      { status: 200, body: chatCompletion(JSON.stringify(validPayload)) },
    ];

    const result = await callAiJson({ prompt, schema: outputSchema, maxTokens: 500 });

    assert.equal(result.data.summary, 'Damaged order');
    assert.equal(requests.length, 2);
    assert.equal(requests[0].body.max_tokens, 500);
    assert.equal(requests[1].body.max_tokens, 1600, 'retry budget must be at least 1600 tokens');
    assert.equal(requests[1].body.messages.length, 4);
    assert.match(requests[1].body.messages[3].content, /failed validation/);
  });

  test('surfaces AI_INVALID_OUTPUT when both attempts return unusable JSON', async () => {
    requests.length = 0;
    scripted = [
      { status: 400, body: providerError('json_validate_failed', 'Failed to validate JSON. Please adjust your prompt.') },
      { status: 400, body: providerError('json_validate_failed', 'max completion tokens reached before generating a valid document') },
    ];

    await assert.rejects(
      () => callAiJson({ prompt, schema: outputSchema, maxTokens: 900 }),
      (err) => err instanceof AppError && err.code === 'AI_INVALID_OUTPUT' && err.status === 502,
    );
    assert.equal(requests.length, 2);
  });

  test('maps auth, rate-limit and provider failures to actionable AppErrors', async () => {
    scripted = [{ status: 401, body: providerError('invalid_api_key', 'Invalid API Key', 'authentication_error') }];
    await assert.rejects(
      () => callAiJson({ prompt, schema: outputSchema }),
      (err) => err instanceof AppError && err.code === 'AI_PROVIDER_AUTH_ERROR' && err.status === 502,
    );

    // The Groq SDK retries 429/5xx twice on its own, so script all three attempts.
    const rateLimited = { status: 429, body: providerError('rate_limit_exceeded', 'Rate limit reached', 'rate_limit_error') };
    scripted = [rateLimited, rateLimited, rateLimited];
    await assert.rejects(
      () => callAiJson({ prompt, schema: outputSchema }),
      (err) => err instanceof AppError && err.code === 'AI_RATE_LIMITED' && err.status === 429,
    );

    const unavailable = { status: 503, body: providerError('service_unavailable', 'Service temporarily unavailable', 'server_error') };
    scripted = [unavailable, unavailable, unavailable];
    await assert.rejects(
      () => callAiJson({ prompt, schema: outputSchema }),
      (err) => err instanceof AppError && err.code === 'AI_PROVIDER_ERROR' && err.retryable === true,
    );
  });

  test('non-reasoning models are sent without reasoning_effort', async () => {
    requests.length = 0;
    const previous = env.groqModel;
    env.groqModel = 'llama-3.3-70b-versatile';
    try {
      scripted = [{ status: 200, body: chatCompletion(JSON.stringify(validPayload)) }];
      const result = await callAiJson({ prompt, schema: outputSchema, maxTokens: 600 });
      assert.equal(result.model, 'llama-3.3-70b-versatile');
      assert.equal(requests.length, 1);
      assert.equal(requests[0].body.model, 'llama-3.3-70b-versatile');
      assert.equal(requests[0].body.max_tokens, 600);
      assert.equal('reasoning_effort' in requests[0].body, false);
    } finally {
      env.groqModel = previous;
    }
  });
});
