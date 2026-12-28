import assert from 'node:assert/strict';
import test from 'node:test';
import { complete, search } from './src/models.js';

const model = { is_system: true, provider: 'openai_compatible', model_id: 'primary',
  apiKey: 'test-only', base_url: 'https://model.test/v1', capabilities: ['streaming'] };
const messages = [{ role: 'user', content: 'Hello' }];

test('built-in chat falls back on quota or provider failures before the first delta', async t => {
  const calls = [];
  const AI = { run: async (id, input) => {
    calls.push({id, input});
    if (!input.stream) return { response: 'OK' };
    return new Response('data: {"response":"OK"}\n\ndata: [DONE]\n\n').body;
  } };
  const ctx = { env: { AI } };
  const req = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const output = [];
  assert.equal(await complete(ctx, model, 'system', messages, chunk => output.push(chunk)), 'OK');
  assert.deepEqual(output, ['OK']);
  assert.equal(calls[0].id, '@cf/meta/llama-3.3-70b-instruct-fp8-fast');
  assert.equal(JSON.stringify(calls).includes(model.apiKey), false);
  req.mock.mockImplementation(async () => new Response(null, { status: 403 }));
  assert.equal(await complete(ctx, model, 'system', messages), 'OK');
  assert.equal(calls.length, 2);
  await assert.rejects(complete(ctx, { ...model, is_system: false }, 'system', messages), { code: 'provider_auth_error' });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(complete(ctx, model, 'system', messages, null, controller.signal));
  req.mock.mockImplementation(async () => new Response('data: {"response":"start"}\n\ndata: {"error":"failed"}\n\n', {
    headers: { 'Content-Type': 'text/event-stream' },
  }));
  await assert.rejects(complete(ctx, model, 'system', messages, chunk => output.push(chunk)), { code: 'provider_error' });
  assert.deepEqual(output, ['OK','start']);
  assert.equal(calls.length, 2);
});

test('search errors stay separate from model authentication failures', async t => {
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }));
  await assert.rejects(search({ TAVILY_API_KEY: 'test-only' }, 'Example'), { code: 'web_search_failed' });
  const [url, request] = mock.mock.calls[0].arguments;
  assert.equal(url, 'https://api.tavily.com/search');
  assert.equal(request.headers.Authorization, 'Bearer test-only');
  assert.equal(request.body.includes('test-only'), false);
});
