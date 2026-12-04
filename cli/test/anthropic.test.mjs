import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeServer, namedSse, collect, text, toolCalls, user } from './fakeserver.mjs';
import { anthropicProvider } from '../src/providers/anthropic.mjs';
import { createProvider, classifyError } from '../src/providers/index.mjs';
import { TOOLS } from '../src/tools.mjs';

let srv, p;
before(async () => {
  srv = await startFakeServer();
  p = anthropicProvider({ apiKey: 'k', baseURL: srv.url });
});
after(() => srv.close());

const start = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 0 } } };
const end = stop => [{ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } }, { type: 'message_stop' }];
const block = (index, content_block, deltas) => [
  { type: 'content_block_start', index, content_block },
  ...deltas.map(delta => ({ type: 'content_block_delta', index, delta })),
  { type: 'content_block_stop', index },
];
const thinking = block(0, { type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: 'hmm' }, { type: 'signature_delta', signature: 'SIG' }]);
const okText = block(1, { type: 'text', text: '' }, [{ type: 'text_delta', text: 'o' }, { type: 'text_delta', text: 'k' }]);
const readTool = (index, parts) => block(index, { type: 'tool_use', id: 'tu1', name: 'read_file', input: {} }, parts.map(partial_json => ({ type: 'input_json_delta', partial_json })));
const turn = (...events) => namedSse([start, ...events.flat()]);
const args = msgs => ({ model: 'claude-opus-5-5', system: 'sys', messages: msgs, tools: TOOLS });

let firstEvents;
test('request shape', async () => {
  srv.reply(turn(thinking, okText, readTool(2, ['{"pa', 'th":"a.txt"}']), end('tool_use')));
  firstEvents = await collect(p.stream(args([user('hi')])));
  const b = srv.last.body;
  assert.equal(srv.last.url.split('?')[0], '/v1/messages');
  assert.equal(b.model, 'claude-opus-5-5');
  assert.equal(b.stream, true);
  assert.deepEqual(b.thinking, { type: 'adaptive' });
  assert.equal(b.output_config.effort, 'high');
  assert.equal(b.fallbacks, 'default');
  assert.match(srv.last.headers['anthropic-beta'], /server-side-fallback-2026-07-01/);
  assert.equal(b.system, 'sys');
  assert.ok(b.tools.every(t => t.eager_input_streaming === true));
  assert.deepEqual(b.tools[1].input_schema, TOOLS[1].schema);
  assert.equal(b.tool_choice?.type ?? 'auto', 'auto');
  assert.equal(srv.last.headers.authorization, 'Bearer k'); // SDK 1.x sends the API key as a bearer token
});

test('text and tool_use become events; thinking is not shown', async () => {
  const ev = firstEvents;
  assert.equal(text(ev), 'ok');
  assert.deepEqual(toolCalls(ev), [{ type: 'tool_call', id: 'tu1', name: 'read_file', input: { path: 'a.txt' } }]);
  assert.equal(ev.at(-1).stop, 'tool');
  assert.ok(!ev.some(e => JSON.stringify(e).includes('hmm') && e.type !== 'done'));
  assert.deepEqual(ev.at(-1).raw.map(b => b.type), ['thinking', 'text', 'tool_use']);
  assert.equal(ev.at(-1).raw[0].signature, 'SIG');
});

test('same-provider raw content is replayed unchanged; all tool results in one user message', async () => {
  const raw = firstEvents.at(-1).raw;
  srv.reply(turn(okText, end('end_turn')));
  await collect(p.stream(args([
    user('hi'),
    { role: 'assistant', content: [{ type: 'text', text: 'ok' }, { type: 'tool_call', id: 'tu1', name: 'read_file', input: { path: 'a.txt' } }], raw: { provider: 'anthropic', model: 'claude-opus-5-5', data: raw } },
    { role: 'user', content: [{ type: 'tool_result', id: 'tu1', output: 'data', isError: false }, { type: 'tool_result', id: 'tu2', output: 'nope', isError: true }] },
  ])));
  const m = srv.last.body.messages;
  assert.deepEqual(m[1], { role: 'assistant', content: raw });
  assert.deepEqual(m[2], { role: 'user', content: [
    { type: 'tool_result', tool_use_id: 'tu1', content: 'data', is_error: false },
    { type: 'tool_result', tool_use_id: 'tu2', content: 'nope', is_error: true },
  ] });
});

test('raw from another provider is ignored; neutral parts are used', async () => {
  srv.reply(turn(okText, end('end_turn')));
  await collect(p.stream(args([
    user('hi'),
    { role: 'assistant', content: [{ type: 'tool_call', id: 'c1', name: 'read_file', input: { path: 'a' } }], raw: { provider: 'gemini', model: 'g', data: [{ x: 1 }] } },
    { role: 'user', content: [{ type: 'tool_result', id: 'c1', output: 'd', isError: false }] },
  ])));
  assert.deepEqual(srv.last.body.messages[1], { role: 'assistant', content: [{ type: 'tool_use', id: 'c1', name: 'read_file', input: { path: 'a' } }] });
});

test('refusal', async () => {
  srv.reply(turn(end('refusal')));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(ev.at(-1).stop, 'refusal');
});

test('tool input cut off at max_tokens becomes __invalid', async () => {
  srv.reply(turn(readTool(0, ['{"path":"a.t']), end('max_tokens')));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(toolCalls(ev)[0].input.__invalid, '{"path":"a.t');
  assert.equal(ev.at(-1).stop, 'length');
});

test('tool input that is not valid JSON becomes __invalid', async () => {
  srv.reply(turn(readTool(0, ['{"path": a.txt}']), end('tool_use')));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(toolCalls(ev)[0].input.__invalid, '{"path": a.txt}');
});

test('API errors surface typed for classifyError', async () => {
  srv.reply({ status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
  await assert.rejects(collect(p.stream(args([user('hi')]))), e => classifyError(e) === 'auth');
});

test('listModels', async () => {
  srv.reply({ data: [{ id: 'claude-opus-5-5', type: 'model' }, { id: 'claude-sonnet-5-5', type: 'model' }], has_more: false, first_id: 'a', last_id: 'b' });
  assert.deepEqual(await p.listModels(), ['claude-opus-5-5', 'claude-sonnet-5-5']);
});

test('createProvider builds the anthropic adapter', () => {
  assert.equal(createProvider('anthropic', { keys: { anthropic: 'k' } }, {}).id, 'anthropic');
});
