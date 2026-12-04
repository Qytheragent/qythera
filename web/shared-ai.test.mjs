// node --test web/shared-ai.test.mjs
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleShared, SHARED } from './shared-ai.mjs';

const env = { QYTHERA_SHARED_NVIDIA_KEY: 'owner-nv', QYTHERA_SHARED_GEMINI_KEY: 'owner-gm', QYTHERA_SHARED_ANTHROPIC_KEY: 'owner-an' };
const limits = { perIp: 2, total: 3, maxBody: 2000, maxOutput: 100 };
let upstream, site, seen, usageFile, base;

const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
beforeEach(async () => {
  seen = [];
  upstream = http.createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c;
    seen.push({ url: req.url, headers: req.headers, body: JSON.parse(b) });
    res.writeHead(200, { 'content-type': 'text/event-stream' }).end('data: ok\n\n');
  });
  const up = await listen(upstream);
  usageFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'qshared-')), 'usage.json');
  site = http.createServer((req, res) => handleShared(req, res, req.url.split('?')[0].slice('/api/ai'.length), {
    env, usageFile, limits, upstreams: { nvidia: up, anthropic: up },
  }));
  base = await listen(site);
});
afterEach(() => { upstream.close(); site.close(); });

const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) });
const nv = (extra = {}) => post('/api/ai/nvidia/v1/chat/completions', { model: SHARED.nvidia.model, messages: [], ...extra }, { authorization: 'Bearer shared', 'x-forwarded-for': '9.9.9.9' });

test('forwards with the owner key, never the client one, and streams the reply back', async () => {
  const r = await nv();
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'data: ok\n\n');
  assert.equal(seen[0].url, '/v1/chat/completions');
  assert.equal(seen[0].headers.authorization, 'Bearer owner-nv');
});

test('anthropic: owner key in x-api-key, version and beta headers kept, query kept', async () => {
  const r = await post('/api/ai/anthropic/v1/messages?beta=true', { model: SHARED.anthropic.model, max_tokens: 64000, messages: [] },
    { authorization: 'Bearer shared', 'x-api-key': 'shared', 'anthropic-version': '2023-06-01', 'anthropic-beta': 'b1' });
  assert.equal(r.status, 200);
  assert.equal(seen[0].url, '/v1/messages?beta=true');
  assert.equal(seen[0].headers['x-api-key'], 'owner-an');
  assert.equal(seen[0].headers.authorization, undefined);
  assert.equal(seen[0].headers['anthropic-beta'], 'b1');
  assert.equal(seen[0].body.max_tokens, 100);
});

test('other models are refused and never forwarded', async () => {
  assert.equal((await nv({ model: 'some/expensive-model' })).status, 403);
  assert.equal((await post('/api/ai/anthropic/v1/models', {})).status, 403);
  assert.equal(seen.length, 0);
});

test('output is capped and max_completion_tokens is replaced', async () => {
  await nv({ max_completion_tokens: 99999 });
  assert.equal(seen[0].body.max_tokens, 100);
  assert.equal(seen[0].body.max_completion_tokens, undefined);
});

test('per-visitor limit, then the daily total, each with a message that says what to do', async () => {
  assert.equal((await nv()).status, 200);
  assert.equal((await nv()).status, 200);
  const third = await nv();
  assert.equal(third.status, 429);
  assert.match((await third.json()).error.message, /2 free requests.*\/key nvidia/);
  const other = { authorization: 'Bearer shared', 'x-forwarded-for': '8.8.8.8' };
  assert.equal((await post('/api/ai/nvidia/v1/chat/completions', { model: SHARED.nvidia.model }, other)).status, 200);
  const over = await post('/api/ai/nvidia/v1/chat/completions', { model: SHARED.nvidia.model }, other);
  assert.equal(over.status, 429);
  assert.match((await over.json()).error.message, /all 3 requests for today/);
  assert.equal(seen.length, 3);
});

test('the count survives a restart and resets on a new day', async () => {
  fs.writeFileSync(usageFile, JSON.stringify({ day: new Date().toISOString().slice(0, 10), total: 3, byIp: {} }));
  assert.equal((await nv()).status, 429);
  fs.writeFileSync(usageFile, JSON.stringify({ day: '2000-01-01', total: 3, byIp: { '9.9.9.9': 2 } }));
  assert.equal((await nv()).status, 200);
});

test('too-long conversation, bad JSON, GET and a missing owner key are refused without forwarding', async () => {
  assert.equal((await nv({ messages: ['x'.repeat(3000)] })).status, 413);
  assert.equal((await post('/api/ai/nvidia/v1/chat/completions', '{nope')).status, 400);
  assert.equal((await fetch(base + '/api/ai/nvidia/v1/chat/completions')).status, 404);
  assert.equal((await post('/api/ai/openai/v1/chat/completions', {})).status, 404);
  assert.equal(seen.length, 0);
});

test('a provider without an owner key says so', async () => {
  site.close();
  site = http.createServer((req, res) => handleShared(req, res, req.url.slice('/api/ai'.length), { env: {}, usageFile, limits }));
  base = await listen(site);
  const r = await nv();
  assert.equal(r.status, 501);
  assert.match((await r.json()).error.message, /\/key nvidia/);
});

test('refusals tell the SDKs not to retry', async () => {
  const r = await nv({ model: 'other' });
  assert.equal(r.headers.get('x-should-retry'), 'false');
});

test('gemini is not on the shared key', async () => {
  assert.deepEqual(Object.keys(SHARED).sort(), ['anthropic', 'nvidia']);
  assert.equal((await post('/api/ai/gemini/v1beta/models/gemini-4-carbon:streamGenerateContent?alt=sse', { contents: [] })).status, 404);
  assert.equal(seen.length, 0);
});
