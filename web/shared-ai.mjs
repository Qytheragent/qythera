// The shared key: /api/ai/<provider>/... forwards a request from the qythera agent to NVIDIA or Anthropic
// with the site owner's key, which never leaves this server. Limits keep the owner's bill bounded:
// requests per visitor (IP) per day, requests for everyone per day, one model per provider, capped output and input.
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

// Same default models as the agent (cli/src/providers/index.mjs; a test keeps them in step).
export const SHARED = {
  nvidia: { upstream: 'https://integrate.api.nvidia.com', keyEnv: 'QYTHERA_SHARED_NVIDIA_KEY', model: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  anthropic: { upstream: 'https://api.anthropic.com', keyEnv: 'QYTHERA_SHARED_ANTHROPIC_KEY', model: 'claude-opus-5-5' },
};
export const LIMITS = { perIp: 20, total: 200, maxBody: 500_000, maxOutput: 8192 };

// x-should-retry: the OpenAI and Anthropic SDKs would otherwise repeat a refused request.
const send = (res, status, message) => res.writeHead(status, { 'content-type': 'application/json', 'x-should-retry': 'false' })
  .end(JSON.stringify({ type: 'error', error: { type: 'qythera_shared', message } }));

/** Reads the usage file for today (UTC), or starts a new day. */
function load(file, day) {
  try {
    const u = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (u.day === day) return u;
  } catch {}
  return { day, total: 0, byIp: {} };
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {string} rest the path after /api/ai, e.g. /anthropic/v1/messages
 * @param {{ env?: object, usageFile: string, upstreams?: Record<string,string>, limits?: typeof LIMITS, now?: () => Date }} opts
 */
export async function handleShared(req, res, rest, { env = process.env, usageFile, upstreams = {}, limits = LIMITS, now = () => new Date() }) {
  const [, id, ...tail] = rest.split('/');
  const p = SHARED[id];
  const sub = '/' + tail.join('/');
  if (!p || req.method !== 'POST') return send(res, 404, 'Not a shared-key address.');
  const key = env[p.keyEnv];
  if (!key) return send(res, 501, `The shared ${id} key isn't set up on this server. Add your own key with /key ${id} <key>.`);

  // Only the one request each agent adapter makes, for the one model.
  const route = id === 'nvidia' ? sub === '/v1/chat/completions' : sub === '/v1/messages';
  if (!route) return send(res, 403, `The shared key only runs ${p.model}. Add your own key with /key ${id} <key> to use other models.`);

  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limits.maxBody) return send(res, 413, 'This conversation is too long for the shared key. Type /clear to start a new one, or add your own key.');
    chunks.push(c);
  }
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, 'The request was not valid JSON.'); }
  if (body.model !== p.model) return send(res, 403, `The shared key only runs ${p.model}. Add your own key with /key ${id} <key> to use other models.`);
  const cap = n => Math.min(Number(n) || limits.maxOutput, limits.maxOutput);
  if (id === 'anthropic') body.max_tokens = cap(body.max_tokens);
  else { body.max_tokens = cap(body.max_tokens ?? body.max_completion_tokens); delete body.max_completion_tokens; }

  // Caddy (the only thing that can reach this server on the VPS) puts the visitor's address last.
  const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress || '?';
  const usage = load(usageFile, now().toISOString().slice(0, 10));
  if (usage.total >= limits.total) return send(res, 429, `The shared key has used all ${limits.total} requests for today (UTC). Add your own key with /key ${id} <key>, or try again tomorrow.`);
  if ((usage.byIp[ip] ?? 0) >= limits.perIp) return send(res, 429, `You've used your ${limits.perIp} free requests for today (UTC). Add your own key with /key ${id} <key>, or try again tomorrow.`);
  usage.total++;
  usage.byIp[ip] = (usage.byIp[ip] ?? 0) + 1;
  fs.mkdirSync(path.dirname(usageFile), { recursive: true });
  fs.writeFileSync(usageFile, JSON.stringify(usage));

  const headers = { 'content-type': 'application/json' };
  if (id === 'nvidia') headers.authorization = `Bearer ${key}`;
  else {
    headers['x-api-key'] = key;
    for (const h of ['anthropic-version', 'anthropic-beta']) if (req.headers[h]) headers[h] = req.headers[h];
  }
  const query = new URL(req.url, 'http://x').search;
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  let up;
  try {
    up = await fetch(`${upstreams[id] ?? p.upstream}${sub}${query}`, { method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal });
  } catch {
    return send(res, 502, `Couldn't reach ${id} from the Qythera server. Try again in a moment.`);
  }
  res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'application/json', 'cache-control': 'no-store' });
  if (!up.body) return res.end();
  Readable.fromWeb(up.body).on('error', () => res.destroy()).pipe(res);
}
