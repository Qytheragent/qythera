// Anthropic Messages API through the official SDK: adaptive thinking, effort high, eager tool input
// streaming with strict parsing, server-side refusal fallback, assistant content replayed unchanged.
import Anthropic from '@anthropic-ai/sdk';

const MAX_TOKENS = 64_000;
const STOP = { end_turn: 'end', stop_sequence: 'end', pause_turn: 'end', tool_use: 'tool', max_tokens: 'length', model_context_window_exceeded: 'length', refusal: 'refusal' };

/** Neutral messages → Messages API params. Same-provider assistant turns are sent back exactly as received. */
export function toAnthropic(messages) {
  return messages.map(m => {
    if (m.role === 'assistant') {
      if (m.raw?.provider === 'anthropic') return { role: 'assistant', content: m.raw.data };
      return { role: 'assistant', content: m.content.flatMap(p =>
        p.type === 'text' ? (p.text ? [{ type: 'text', text: p.text }] : [])
        : p.type === 'tool_call' ? [{ type: 'tool_use', id: p.id, name: p.name, input: '__invalid' in p.input ? {} : p.input }]
        : []) };
    }
    // Tool results first, all in this one user message, then any text.
    const results = m.content.filter(p => p.type === 'tool_result').map(p => ({ type: 'tool_result', tool_use_id: p.id, content: p.output, is_error: p.isError }));
    const texts = m.content.filter(p => p.type === 'text' && p.text).map(p => ({ type: 'text', text: p.text }));
    return { role: 'user', content: [...results, ...texts] };
  });
}

/** @param {{ apiKey: string, baseURL?: string }} opts */
export function anthropicProvider({ apiKey, baseURL }) {
  const client = new Anthropic({ apiKey, ...(baseURL && { baseURL }) });
  return {
    id: 'anthropic',
    async *stream({ model, system, messages, tools, signal }) {
      const params = {
        model, max_tokens: MAX_TOKENS, system, messages: toAnthropic(messages), stream: true,
        thinking: { type: 'adaptive' },
        output_config: { effort: 'high' }, // Opus 5.5 defaults to medium
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      };
      if (tools?.length) params.tools = tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema, eager_input_streaming: true }));
      // Raw events, not the SDK's accumulating stream: tool input is parsed strictly here, because the
      // SDK's tolerant partial-JSON parser can hand back a silently truncated object.
      const stream = await client.beta.messages.create(params, { signal });
      const blocks = [];
      const json = [];
      let stopReason = null;
      for await (const ev of stream) {
        if (ev.type === 'content_block_start') {
          blocks[ev.index] = structuredClone(ev.content_block);
          if (ev.content_block.type === 'tool_use') json[ev.index] = '';
        } else if (ev.type === 'content_block_delta') {
          const b = blocks[ev.index], d = ev.delta;
          if (d.type === 'text_delta') { b.text += d.text; yield { type: 'text', text: d.text }; }
          else if (d.type === 'thinking_delta') b.thinking += d.thinking;
          else if (d.type === 'signature_delta') b.signature = (b.signature ?? '') + d.signature;
          else if (d.type === 'input_json_delta') json[ev.index] += d.partial_json;
        } else if (ev.type === 'message_delta') {
          stopReason = ev.delta?.stop_reason ?? stopReason;
        }
      }
      const stop = STOP[stopReason] ?? 'end';
      const lastIndex = blocks.length - 1;
      for (const [i, b] of blocks.entries()) {
        if (b?.type !== 'tool_use') continue;
        let input;
        try { input = json[i].trim() ? JSON.parse(json[i]) : {}; } catch { input = { __invalid: json[i] }; }
        if (input === null || typeof input !== 'object' || Array.isArray(input)) input = { __invalid: json[i] };
        if (stop === 'length' && i === lastIndex) input = { __invalid: json[i] }; // cut off mid-input
        // Replayed content needs an object; an invalid input is answered with an error result anyway.
        b.input = '__invalid' in input ? {} : input;
        yield { type: 'tool_call', id: b.id, name: b.name, input };
      }
      yield { type: 'done', stop, raw: blocks.filter(Boolean) };
    },
    async listModels() {
      const ids = [];
      for await (const m of client.models.list()) ids.push(m.id);
      return ids;
    },
  };
}
