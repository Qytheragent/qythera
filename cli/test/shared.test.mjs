// Without a key of their own, nvidia and anthropic use the site's shared key (web/shared-ai.mjs).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeServer, sse, namedSse, collect, text, user } from './fakeserver.mjs';
import { PROVIDERS, createProvider, isShared } from '../src/providers/index.mjs';
import { formatError } from '../src/commands.mjs';
import { SHARED } from '../../web/shared-ai.mjs';

let srv, env;
before(async () => { srv = await startFakeServer(); env = { QYTHERA_SHARED: srv.url }; });
after(() => srv.close());
const req = { system: 's', messages: [user('hi')], tools: [] };

test('the shared models are the agent defaults', () => {
  for (const id of Object.keys(SHARED)) assert.equal(SHARED[id].model, PROVIDERS[id].defaultModel, id);
  assert.deepEqual(Object.keys(SHARED).sort(), ['anthropic', 'nvidia']);
});

test('isShared: only nvidia and anthropic, and only without a key', () => {
  assert.equal(isShared('gemini', {}, {}), false);
  assert.equal(isShared('nvidia', {}, {}), true);
  assert.equal(isShared('nvidia', { keys: { nvidia: 'k' } }, {}), false);
  assert.equal(isShared('anthropic', {}, { ANTHROPIC_API_KEY: 'k' }), false);
  assert.equal(isShared('openai', {}, {}), false);
  assert.equal(isShared('ollama', {}, {}), false);
});

test('nvidia without a key goes to the shared address with the default model', async () => {
  srv.reply(sse([{ choices: [{ delta: { content: 'hi' }, finish_reason: 'stop' }] }]));
  const ev = await collect(createProvider('nvidia', {}, env).stream({ model: PROVIDERS.nvidia.defaultModel, ...req }));
  assert.equal(text(ev), 'hi');
  assert.equal(srv.last.url, '/api/ai/nvidia/v1/chat/completions');
  assert.equal(srv.last.body.model, PROVIDERS.nvidia.defaultModel);
});

test('anthropic without a key goes to the shared address', async () => {
  srv.reply(namedSse([
    { type: 'message_start', message: { id: 'm', role: 'assistant', content: [], model: 'x', usage: { input_tokens: 1, output_tokens: 0 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'yo' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ]));
  const ev = await collect(createProvider('anthropic', {}, env).stream({ model: PROVIDERS.anthropic.defaultModel, ...req }));
  assert.equal(text(ev), 'yo');
  assert.match(srv.last.url, /^\/api\/ai\/anthropic\/v1\/messages/);
});

test('shared: listing models needs no network and gives the one model', async () => {
  const n = srv.requests.length;
  assert.deepEqual(await createProvider('anthropic', {}, env).listModels(), [PROVIDERS.anthropic.defaultModel]);
  assert.equal(srv.requests.length, n);
});

test('shared: another model is refused before any request, with what to do', async () => {
  const n = srv.requests.length;
  await assert.rejects(collect(createProvider('nvidia', {}, env).stream({ model: 'other/model', ...req })), /only runs .*\/key nvidia/);
  assert.equal(srv.requests.length, n);
});

test("the shared server's own message is shown as the error (limit reached)", async () => {
  const message = "You've used your 20 free requests for today (UTC). Add your own key with /key nvidia <key>, or try again tomorrow.";
  srv.reply({ status: 429, headers: { 'x-should-retry': 'false' }, json: { type: 'error', error: { type: 'qythera_shared', message } } });
  const err = await collect(createProvider('nvidia', {}, env).stream({ model: PROVIDERS.nvidia.defaultModel, ...req })).catch(e => e);
  assert.equal(formatError(err, { provider: 'nvidia' }), message);
  srv.reply({ status: 429, headers: { 'x-should-retry': 'false' }, json: { type: 'error', error: { type: 'qythera_shared', message } } });
  const err2 = await collect(createProvider('anthropic', {}, env).stream({ model: PROVIDERS.anthropic.defaultModel, ...req })).catch(e => e);
  assert.equal(formatError(err2, { provider: 'anthropic' }), message);
});

test('a provider with no shared key still asks for a key', () => {
  assert.throws(() => createProvider('gemini', {}, env), /No key for Google Gemini/);
  assert.throws(() => createProvider('openai', {}, env), /No key for OpenAI/);
});
