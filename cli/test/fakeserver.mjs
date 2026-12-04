// A tiny local HTTP server for adapter tests: replays queued replies and records every request.
import http from 'node:http';

/** SSE body from a list of JSON events (OpenAI style, ends with [DONE]). */
export const sse = (events, { done = true } = {}) => ({ sse: events.map(e => `data: ${JSON.stringify(e)}\n\n`).join('') + (done ? 'data: [DONE]\n\n' : '') });
/** SSE body with named events (Anthropic style). */
export const namedSse = events => ({ sse: events.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('') });

export async function startFakeServer() {
  const queue = [];
  const requests = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', d => { raw += d; });
    req.on('end', () => {
      let body = raw;
      try { body = raw ? JSON.parse(raw) : undefined; } catch {}
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      const r = queue.shift() ?? { status: 500, json: { error: { message: 'fakeserver: no reply queued' } } };
      if (r.sse !== undefined) {
        res.writeHead(r.status ?? 200, { 'content-type': 'text/event-stream' });
        res.end(r.sse);
      } else {
        res.writeHead(r.status ?? 200, { 'content-type': 'application/json', ...r.headers });
        res.end(JSON.stringify(r.json ?? r));
      }
    });
  });
  await new Promise(ok => server.listen(0, '127.0.0.1', ok));
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  return {
    url: `http://127.0.0.1:${port}`,
    /** Queue a reply: sse(...)/namedSse(...), a JSON body, or {status, json}. */
    reply(r) { queue.push(r); },
    get last() { return requests.at(-1); },
    requests,
    close: () => new Promise(ok => { server.closeAllConnections?.(); server.close(ok); }),
  };
}

export async function collect(iterable) {
  const out = [];
  for await (const e of iterable) out.push(e);
  return out;
}
export const text = events => events.filter(e => e.type === 'text').map(e => e.text).join('');
export const toolCalls = events => events.filter(e => e.type === 'tool_call');
export const user = t => ({ role: 'user', content: [{ type: 'text', text: t }] });
