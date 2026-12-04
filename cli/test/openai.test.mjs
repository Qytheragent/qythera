import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeServer, sse, collect, text, toolCalls, user } from './fakeserver.mjs';
import { PROVIDERS, createProvider, MissingKeyError, classifyError } from '../src/providers/index.mjs';
import { TOOLS } from '../src/tools.mjs';

let srv, p;
before(async () => {
  srv = await startFakeServer();
  p = createProvider('custom', { custom: { baseURL: srv.url, key: 'k' } }, {});
});
after(() => srv.close());

const call = (index, fields) => ({ choices: [{ delta: { tool_calls: [{ index, ...fields }] } }] });

test('registry has the seven providers with the spec base URLs', () => {
  assert.deepEqual(Object.keys(PROVIDERS).sort(), ['anthropic', 'custom', 'gemini', 'nvidia', 'ollama', 'openai', 'openrouter']);
  assert.equal(PROVIDERS.nvidia.baseURL, 'https://integrate.api.nvidia.com/v1');
  assert.equal(PROVIDERS.openai.baseURL, 'https://api.openai.com/v1');
  assert.equal(PROVIDERS.openrouter.baseURL, 'https://openrouter.ai/api/v1');
  assert.equal(PROVIDERS.ollama.baseURL, 'http://localhost:11434/v1');
  assert.equal(PROVIDERS.ollama.needsKey, false);
  assert.equal(PROVIDERS.anthropic.defaultModel, 'claude-opus-5-5');
  assert.equal(PROVIDERS.openrouter.defaultModel, undefined);
});

test('text stream, system first, bearer key', async () => {
  srv.reply(sse([{ choices: [{ delta: { content: 'He' } }] }, { choices: [{ delta: { content: 'llo' }, finish_reason: 'stop' }] }]));
  const ev = await collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: TOOLS }));
  assert.equal(text(ev), 'Hello');
  assert.equal(ev.at(-1).type, 'done');
  assert.equal(ev.at(-1).stop, 'end');
  const b = srv.last.body;
  assert.deepEqual(b.messages[0], { role: 'system', content: 's' });
  assert.deepEqual(b.messages[1], { role: 'user', content: 'hi' });
  assert.equal(b.stream, true);
  assert.equal(b.tools[0].type, 'function');
  assert.equal(b.tools[0].function.name, 'list_files');
  assert.equal(srv.last.headers.authorization, 'Bearer k');
});

test('tool call arguments split across chunks', async () => {
  srv.reply(sse([
    call(0, { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"pa' } }),
    call(0, { function: { arguments: 'th":"a.txt"}' } }),
    { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
  ]));
  const ev = await collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: TOOLS }));
  assert.deepEqual(toolCalls(ev), [{ type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'a.txt' } }]);
  assert.equal(ev.at(-1).stop, 'tool');
});

test('bad tool JSON becomes __invalid', async () => {
  srv.reply(sse([call(0, { id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }), { choices: [{ delta: {}, finish_reason: 'length' }] }]));
  const ev = await collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: TOOLS }));
  assert.equal(toolCalls(ev)[0].input.__invalid, '{"path":');
  assert.equal(ev.at(-1).stop, 'length');
});

test('empty arguments mean an empty object', async () => {
  srv.reply(sse([call(0, { id: 'c1', type: 'function', function: { name: 'list_files', arguments: '' } }), { choices: [{ delta: {}, finish_reason: 'tool_calls' }] }]));
  const ev = await collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: TOOLS }));
  assert.deepEqual(toolCalls(ev)[0].input, {});
});

test('history with tool calls and results maps to chat messages', async () => {
  srv.reply(sse([{ choices: [{ delta: { content: 'ok' }, finish_reason: 'stop' }] }]));
  await collect(p.stream({ model: 'm', system: 's', tools: TOOLS, messages: [
    user('hi'),
    { role: 'assistant', content: [{ type: 'text', text: 'looking' }, { type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'a' } }] },
    { role: 'user', content: [{ type: 'tool_result', id: 'c1', output: 'data', isError: false }] },
  ] }));
  const m = srv.last.body.messages;
  assert.deepEqual(m[2], { role: 'assistant', content: 'looking', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } }] });
  assert.deepEqual(m[3], { role: 'tool', tool_call_id: 'c1', content: 'data' });
});

test('stream without tools sends no tools field', async () => {
  srv.reply(sse([{ choices: [{ delta: { content: 'x' }, finish_reason: 'stop' }] }]));
  await collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: [] }));
  assert.equal(srv.last.body.tools, undefined);
});

test('listModels reads the live list', async () => {
  srv.reply({ object: 'list', data: [{ id: 'a', object: 'model' }, { id: 'b', object: 'model' }] });
  assert.deepEqual(await p.listModels(), ['a', 'b']);
});

test('missing key throws MissingKeyError naming the provider', () => {
  assert.throws(() => createProvider('openai', {}, {}), e => e instanceof MissingKeyError && e.provider === 'openai');
});

test('ollama and keyless custom need no key', () => {
  assert.ok(createProvider('ollama', {}, {}));
  assert.ok(createProvider('custom', { custom: { baseURL: 'http://127.0.0.1:1/v1' } }, {}));
});

test('custom without a URL is refused', () => {
  assert.throws(() => createProvider('custom', {}, {}), /server address/);
});

test('classifyError', () => {
  assert.equal(classifyError({ status: 401 }), 'auth');
  assert.equal(classifyError({ status: 403 }), 'auth');
  assert.equal(classifyError({ status: 529 }), 'overloaded');
  assert.equal(classifyError({ status: 503 }), 'overloaded');
  assert.equal(classifyError({ status: 429 }), 'rate');
  assert.equal(classifyError({ status: 429, error: { error: { code: 'insufficient_quota' } } }), 'credit');
  assert.equal(classifyError({ status: 402 }), 'credit');
  assert.equal(classifyError({ cause: { code: 'ECONNREFUSED' } }), 'connection');
  assert.equal(classifyError(new TypeError('fetch failed')), 'connection');
  assert.equal(classifyError({ status: 400, message: 'this model does not support tools' }), 'no_tools');
  assert.equal(classifyError({ status: 400, message: 'bad request' }), 'other');
});

test('a real error from the server surfaces with its status', async () => {
  srv.reply({ status: 401, json: { error: { message: 'bad key' } } });
  await assert.rejects(collect(p.stream({ model: 'm', system: 's', messages: [user('hi')], tools: [] })), e => classifyError(e) === 'auth');
});
