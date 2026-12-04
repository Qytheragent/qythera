// Google Gemini through the official @google/genai SDK. Same-provider model turns are replayed
// with their original parts, so thought signatures go back exactly as received.
import { GoogleGenAI } from '@google/genai';

const REFUSAL = new Set(['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY']);
const GENERATED = /^g\d+$/; // ids made up here, not by the API: never sent back

/** Neutral messages → Gemini contents. */
export function toGemini(messages) {
  const names = new Map();
  for (const m of messages) for (const p of m.content) if (p.type === 'tool_call') names.set(p.id, p.name);
  return messages.map(m => {
    if (m.role === 'assistant') {
      if (m.raw?.provider === 'gemini') return { role: 'model', parts: m.raw.data };
      return { role: 'model', parts: m.content.flatMap(p =>
        p.type === 'text' ? (p.text ? [{ text: p.text }] : [])
        : p.type === 'tool_call' ? [{ functionCall: { ...(!GENERATED.test(p.id) && { id: p.id }), name: p.name, args: '__invalid' in p.input ? {} : p.input } }]
        : []) };
    }
    return { role: 'user', parts: m.content.flatMap(p =>
      p.type === 'text' ? (p.text ? [{ text: p.text }] : [])
      : p.type === 'tool_result' ? [{ functionResponse: { ...(!GENERATED.test(p.id) && { id: p.id }), name: names.get(p.id) ?? 'unknown', response: p.isError ? { error: p.output } : { output: p.output } } }]
      : []) };
  });
}

/** @param {{ apiKey: string, baseURL?: string }} opts */
export function geminiProvider({ apiKey, baseURL }) {
  const ai = new GoogleGenAI({ apiKey, ...(baseURL && { httpOptions: { baseUrl: baseURL } }) });
  return {
    id: 'gemini',
    async *stream({ model, system, messages, tools, signal }) {
      const config = { systemInstruction: system, abortSignal: signal };
      if (tools?.length) config.tools = [{ functionDeclarations: tools.map(t => ({ name: t.name, description: t.description, parametersJsonSchema: t.schema })) }];
      const stream = await ai.models.generateContentStream({ model, contents: toGemini(messages), config });
      const parts = [];
      const calls = [];
      let finish = null, blocked = false;
      for await (const chunk of stream) {
        if (chunk.promptFeedback?.blockReason) blocked = true;
        const cand = chunk.candidates?.[0];
        if (cand?.finishReason) finish = cand.finishReason;
        for (const part of cand?.content?.parts ?? []) {
          parts.push(part);
          if (part.functionCall) calls.push(part.functionCall);
          else if (typeof part.text === 'string' && part.text && !part.thought) yield { type: 'text', text: part.text };
        }
      }
      for (const [i, fc] of calls.entries()) {
        const input = fc.args && typeof fc.args === 'object' && !Array.isArray(fc.args) ? fc.args : {};
        yield { type: 'tool_call', id: fc.id || `g${i + 1}`, name: fc.name, input };
      }
      const stop = blocked || REFUSAL.has(finish) ? 'refusal' : finish === 'MAX_TOKENS' ? 'length' : calls.length ? 'tool' : 'end';
      yield { type: 'done', stop, raw: parts };
    },
    async listModels() {
      const ids = [];
      for await (const m of await ai.models.list()) {
        const actions = m.supportedActions ?? m.supportedGenerationMethods ?? [];
        if (actions.includes('generateContent')) ids.push(m.name.replace(/^models\//, ''));
      }
      return ids;
    },
  };
}
