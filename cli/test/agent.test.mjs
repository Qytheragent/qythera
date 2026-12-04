import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runTurn, SYSTEM_PROMPT } from '../src/agent.mjs';
import { openSession } from '../src/session.mjs';
import { classifyError } from '../src/providers/index.mjs';
import { user } from './fakeserver.mjs';

let root, approveCalls, notices, texts, toolCtx, ui, calls;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qagent-'));
  await fs.writeFile(path.join(root, 'a.txt'), 'file body');
  approveCalls = 0; notices = []; texts = []; calls = [];
  toolCtx = { root, auto: false, approve: async () => { approveCalls++; return true; } };
  ui = { text: t => texts.push(t), toolStart() {}, toolEnd() {}, notice: m => notices.push(m) };
});

/** A fake provider: each call to stream() plays the next script (an array of events, or an error to throw first). */
function fake(id, scripts) {
  return {
    id,
    async *stream(req) {
      calls.push({ provider: id, ...req, messages: structuredClone(req.messages) });
      const s = scripts.shift();
      if (s instanceof Error || (s && !Array.isArray(s))) throw s;
      for (const e of s) {
        if (typeof e === 'function') await e(req);
        else yield e;
      }
    },
    async listModels() { return []; },
  };
}
const providers = map => sel => map[sel.provider];
const sel = { provider: 'a', model: 'm1' };
const done = (stop, raw) => ({ type: 'done', stop, ...(raw && { raw }) });

test('system prompt names the project folder and the tools', () => {
  assert.match(SYSTEM_PROMPT, /project folder/);
  assert.match(SYSTEM_PROMPT, /run_command/);
});

test('tool loop: tool call, result, final answer', async () => {
  const a = fake('a', [
    [{ type: 'tool_call', id: 't1', name: 'read_file', input: { path: 'a.txt' } }, done('tool', [{ native: 1 }])],
    [{ type: 'text', text: 'done' }, done('end')],
  ]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('read it')], toolCtx, ui });
  assert.deepEqual(r.messages.map(m => m.role), ['user', 'assistant', 'user', 'assistant']);
  assert.deepEqual(r.messages[1].raw, { provider: 'a', model: 'm1', data: [{ native: 1 }] });
  assert.deepEqual(r.messages[2].content, [{ type: 'tool_result', id: 't1', output: 'file body', isError: false }]);
  assert.deepEqual(r.messages[3].content, [{ type: 'text', text: 'done' }]);
  assert.equal(r.usedFallback, false);
  assert.equal(calls[1].tools.length, 6);
  assert.deepEqual(texts, ['done']);
});

test('invalid tool input returns an error result and runs nothing', async () => {
  const a = fake('a', [
    [{ type: 'tool_call', id: 't1', name: 'run_command', input: { __invalid: '{"comm' } }, done('length')],
    [{ type: 'text', text: 'sorry' }, done('end')],
  ]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx, ui });
  assert.equal(r.messages[2].content[0].isError, true);
  assert.equal(approveCalls, 0);
});

test('fallback on overloaded, before any event', async () => {
  const a = fake('a', [Object.assign(new Error('overloaded'), { status: 529 })]);
  const b = fake('b', [[{ type: 'text', text: 'hi' }, done('end')]]);
  const r = await runTurn({ getProvider: providers({ a, b }), sel, fallback: { provider: 'b', model: 'm2' }, system: 's', messages: [user('x')], toolCtx, ui });
  assert.equal(r.usedFallback, true);
  assert.match(notices[0], /fallback/i);
  assert.equal(calls[1].model, 'm2');
  assert.equal(r.messages.at(-1).content[0].text, 'hi');
});

test('no fallback on auth error; history still ends with an assistant turn', async () => {
  const a = fake('a', [Object.assign(new Error('bad key'), { status: 401 })]);
  const b = fake('b', []);
  const msgs = [user('x')];
  await assert.rejects(runTurn({ getProvider: providers({ a, b }), sel, fallback: { provider: 'b', model: 'm2' }, system: 's', messages: msgs, toolCtx, ui }), e => classifyError(e) === 'auth');
  assert.equal(calls.length, 1);
  assert.equal(msgs.at(-1).role, 'assistant');
});

test('model without tools: retried once without tools, with a notice', async () => {
  const a = fake('a', [Object.assign(new Error('this model does not support tools'), { status: 400 }), [{ type: 'text', text: 'chat only' }, done('end')]]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx, ui });
  assert.equal(calls[1].tools.length, 0);
  assert.match(notices[0], /can.t use tools/);
  assert.equal(r.messages.at(-1).content[0].text, 'chat only');
});

test('abort mid-stream keeps history valid', async () => {
  const ctrl = new AbortController();
  const a = fake('a', [[{ type: 'text', text: 'part' }, () => { ctrl.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }]]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx: { ...toolCtx, signal: ctrl.signal }, ui, signal: ctrl.signal });
  assert.equal(r.messages.at(-1).role, 'assistant');
  assert.equal(r.messages.at(-1).content[0].text, 'part');
  assert.equal(r.messages.at(-1).raw, undefined);
});

test('abort before any output still ends with an assistant turn', async () => {
  const ctrl = new AbortController();
  const a = fake('a', [[() => { ctrl.abort(); throw Object.assign(new Error('aborted'), { name: 'AbortError' }); }]]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx, ui, signal: ctrl.signal });
  assert.equal(r.messages.at(-1).role, 'assistant');
  assert.ok(r.messages.at(-1).content[0].text.length > 0);
});

test('refusal: tool calls are not run but every call gets a result', async () => {
  const a = fake('a', [[{ type: 'tool_call', id: 't1', name: 'run_command', input: { command: 'echo' } }, done('refusal')]]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx, ui });
  assert.equal(approveCalls, 0);
  assert.equal(r.messages[2].content[0].id, 't1');
  assert.equal(r.messages[2].content[0].isError, true);
  assert.equal(r.messages.at(-1).role, 'assistant');
  assert.match(notices.join('\n'), /refused/i);
  assert.doesNotMatch(notices.join('\n'), /Stopped after/);
  assert.equal(r.messages.at(-1).content[0].text, '[refused]');
});

test('append-only: earlier messages are never changed', async () => {
  const msgs = [user('one'), { role: 'assistant', content: [{ type: 'text', text: 'two' }] }, user('three')];
  const before = structuredClone(msgs);
  const a = fake('a', [[{ type: 'text', text: 'four' }, done('end')]]);
  await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: msgs, toolCtx, ui });
  assert.deepEqual(msgs.slice(0, before.length), before);
  assert.equal(msgs.length, 4);
});

test('session log never contains keys', async () => {
  const s = openSession(root);
  await s.append({ config: { provider: 'a', keys: { a: 'SECRET1' }, custom: { baseURL: 'u', key: 'SECRET2' } } });
  await s.append({ role: 'user', content: [{ type: 'text', text: 'hi' }] });
  const body = await fs.readFile(s.file, 'utf8');
  assert.doesNotMatch(body, /SECRET/);
  assert.equal(body.trim().split('\n').length, 2);
  assert.match(body, /"provider":"a"/);
  assert.equal(path.dirname(s.file), path.join(root, 'sessions'));
});

test('empty reply: no empty assistant message, history stays valid', async () => {
  const a = fake('a', [[done('end', [])]]);
  const r = await runTurn({ getProvider: providers({ a }), sel, system: 's', messages: [user('x')], toolCtx, ui });
  assert.ok(r.messages.every(m => m.content.length > 0), JSON.stringify(r.messages));
  assert.equal(r.messages.at(-1).role, 'assistant');
  assert.match(r.messages.at(-1).content[0].text, /empty reply/);
  assert.ok(notices.some(n => /empty reply/.test(n)));
});
