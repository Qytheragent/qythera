import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakeServer, sse, collect, text, toolCalls, user } from './fakeserver.mjs';
import { geminiProvider } from '../src/providers/gemini.mjs';
import { createProvider } from '../src/providers/index.mjs';
import { TOOLS } from '../src/tools.mjs';

let srv, p;
before(async () => {
  srv = await startFakeServer();
  p = geminiProvider({ apiKey: 'k', baseURL: srv.url });
});
after(() => srv.close());

const chunk = (parts, finishReason) => ({ candidates: [{ content: { role: 'model', parts }, ...(finishReason && { finishReason }) }] });
const reply = (...chunks) => srv.reply(sse(chunks, { done: false }));
const args = msgs => ({ model: 'gemini-4-carbon', system: 'sys', messages: msgs, tools: TOOLS });

test('text stream and request shape', async () => {
  reply(chunk([{ text: 'He' }]), chunk([{ text: 'llo' }], 'STOP'));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(text(ev), 'Hello');
  assert.equal(ev.at(-1).stop, 'end');
  assert.match(srv.last.url, /gemini-4-carbon:streamGenerateContent/);
  assert.equal(srv.last.headers['x-goog-api-key'], 'k');
  const b = srv.last.body;
  assert.deepEqual(b.contents, [{ role: 'user', parts: [{ text: 'hi' }] }]);
  assert.deepEqual(b.systemInstruction.parts, [{ text: 'sys' }]);
  const decl = b.tools[0].functionDeclarations;
  assert.equal(decl[1].name, 'read_file');
  assert.deepEqual(decl[1].parametersJsonSchema, TOOLS[1].schema);
});

let toolEvents;
test('a functionCall part becomes a tool_call with a generated id', async () => {
  reply(chunk([{ functionCall: { name: 'read_file', args: { path: 'a.txt' } }, thoughtSignature: 'SIG' }], 'STOP'));
  toolEvents = await collect(p.stream(args([user('hi')])));
  assert.deepEqual(toolCalls(toolEvents), [{ type: 'tool_call', id: 'g1', name: 'read_file', input: { path: 'a.txt' } }]);
  assert.equal(toolEvents.at(-1).stop, 'tool');
  assert.equal(toolEvents.at(-1).raw[0].thoughtSignature, 'SIG');
});

test('the API id is kept when given', async () => {
  reply(chunk([{ functionCall: { id: 'fc9', name: 'list_files', args: {} } }], 'STOP'));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(toolCalls(ev)[0].id, 'fc9');
});

test('same-provider replay sends the original parts; tool results become functionResponse', async () => {
  const raw = toolEvents.at(-1).raw;
  reply(chunk([{ text: 'ok' }], 'STOP'));
  await collect(p.stream(args([
    user('hi'),
    { role: 'assistant', content: [{ type: 'tool_call', id: 'g1', name: 'read_file', input: { path: 'a.txt' } }], raw: { provider: 'gemini', model: 'gemini-4-carbon', data: raw } },
    { role: 'user', content: [{ type: 'tool_result', id: 'g1', output: 'data', isError: false }] },
  ])));
  const c = srv.last.body.contents;
  assert.deepEqual(c[1], { role: 'model', parts: raw });
  assert.deepEqual(c[2], { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { output: 'data' } } }] });
});

test('another provider’s history is rebuilt from neutral parts, ids from the API are echoed', async () => {
  reply(chunk([{ text: 'ok' }], 'STOP'));
  await collect(p.stream(args([
    user('hi'),
    { role: 'assistant', content: [{ type: 'text', text: 'look' }, { type: 'tool_call', id: 'fc9', name: 'read_file', input: { path: 'a' } }], raw: { provider: 'anthropic', model: 'x', data: [] } },
    { role: 'user', content: [{ type: 'tool_result', id: 'fc9', output: 'boom', isError: true }] },
  ])));
  const c = srv.last.body.contents;
  assert.deepEqual(c[1], { role: 'model', parts: [{ text: 'look' }, { functionCall: { id: 'fc9', name: 'read_file', args: { path: 'a' } } }] });
  assert.deepEqual(c[2].parts[0], { functionResponse: { id: 'fc9', name: 'read_file', response: { error: 'boom' } } });
});

test('thought parts are not shown', async () => {
  reply(chunk([{ text: 'thinking...', thought: true }, { text: 'answer' }], 'STOP'));
  const ev = await collect(p.stream(args([user('hi')])));
  assert.equal(text(ev), 'answer');
});

test('finish reasons map to stops', async () => {
  reply(chunk([{ text: 'x' }], 'MAX_TOKENS'));
  assert.equal((await collect(p.stream(args([user('hi')])))).at(-1).stop, 'length');
  reply(chunk([], 'SAFETY'));
  assert.equal((await collect(p.stream(args([user('hi')])))).at(-1).stop, 'refusal');
});

test('listModels returns names that support generateContent', async () => {
  srv.reply({ models: [
    { name: 'models/gemini-4-carbon', supportedGenerationMethods: ['generateContent', 'countTokens'] },
    { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] },
  ] });
  assert.deepEqual(await p.listModels(), ['gemini-4-carbon']);
});

test('createProvider builds the gemini adapter', () => {
  assert.equal(createProvider('gemini', { keys: { gemini: 'k' } }, {}).id, 'gemini');
});
