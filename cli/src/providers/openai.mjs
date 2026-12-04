// One adapter for every OpenAI-compatible server: NVIDIA, OpenAI, OpenRouter, Ollama, Custom.
import OpenAI from 'openai';

/** Neutral messages → Chat Completions messages. */
export function toChat(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    const texts = m.content.filter(p => p.type === 'text').map(p => p.text).join('');
    if (m.role === 'assistant') {
      const calls = m.content.filter(p => p.type === 'tool_call')
        .map(p => ({ id: p.id, type: 'function', function: { name: p.name, arguments: JSON.stringify(p.input) } }));
      out.push({ role: 'assistant', content: texts || null, ...(calls.length && { tool_calls: calls }) });
      continue;
    }
    for (const p of m.content) if (p.type === 'tool_result') out.push({ role: 'tool', tool_call_id: p.id, content: p.output });
    if (texts) out.push({ role: 'user', content: texts });
  }
  return out;
}

const STOP = { stop: 'end', tool_calls: 'tool', function_call: 'tool', length: 'length', content_filter: 'refusal' };

/** @param {{ id: string, baseURL: string, apiKey?: string }} opts */
export function openaiProvider({ id, baseURL, apiKey }) {
  // Keyless servers (Ollama, local) ignore the header; the SDK requires some value.
  const client = new OpenAI({ apiKey: apiKey || 'no-key', baseURL });
  return {
    id,
    async *stream({ model, system, messages, tools, signal }) {
      const body = { model, messages: toChat(system, messages), stream: true };
      if (tools?.length) body.tools = tools.map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
      const stream = await client.chat.completions.create(body, { signal });
      const calls = [];
      let finish = null;
      for await (const chunk of stream) {
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.delta?.content) yield { type: 'text', text: choice.delta.content };
        for (const tc of choice.delta?.tool_calls ?? []) {
          const c = (calls[tc.index ?? 0] ??= { id: '', name: '', args: '' });
          if (tc.id) c.id = tc.id;
          if (tc.function?.name) c.name += tc.function.name;
          if (tc.function?.arguments) c.args += tc.function.arguments;
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
      for (const [i, c] of calls.entries()) {
        if (!c) continue;
        let input;
        try { input = c.args.trim() ? JSON.parse(c.args) : {}; } catch { input = { __invalid: c.args }; }
        if (input === null || typeof input !== 'object' || Array.isArray(input)) input = { __invalid: c.args };
        yield { type: 'tool_call', id: c.id || `call_${i}`, name: c.name, input };
      }
      // Some servers say "stop" even when they sent tool calls.
      yield { type: 'done', stop: calls.length && finish !== 'length' ? 'tool' : (STOP[finish] ?? 'end') };
    },
    async listModels() {
      const ids = [];
      for await (const m of client.models.list()) ids.push(m.id);
      return ids;
    },
  };
}
