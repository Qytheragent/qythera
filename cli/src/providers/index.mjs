// The seven providers, one Provider interface, and error classification for the fallback model.
import { getKey } from '../config.mjs';
import { openaiProvider } from './openai.mjs';
import { anthropicProvider } from './anthropic.mjs';
import { geminiProvider } from './gemini.mjs';

/**
 * @typedef {{type:'text', text:string} | {type:'tool_call', id:string, name:string, input:object} | {type:'done', stop:'end'|'tool'|'length'|'refusal', raw?:any}} Event
 * @typedef {{type:'text', text:string} | {type:'tool_call', id:string, name:string, input:object} | {type:'tool_result', id:string, output:string, isError:boolean}} Part
 * @typedef {{role:'user', content:Part[]} | {role:'assistant', content:Part[], raw?:{provider:string, model:string, data:any}}} Message
 * @typedef {{ id:string, stream(a:{model:string, system:string, messages:Message[], tools:Array<{name:string, description:string, schema:object}>, signal?:AbortSignal}):AsyncIterable<Event>, listModels():Promise<string[]> }} Provider
 */

export const PROVIDERS = {
  anthropic: { id: 'anthropic', label: 'Anthropic', kind: 'anthropic', keyEnv: 'ANTHROPIC_API_KEY', needsKey: true, defaultModel: 'claude-opus-5-5' },
  // Stable, function calling supported: https://aistudio.google.com/docs/models/gemini-4-carbon (checked 2026-12-04)
  gemini: { id: 'gemini', label: 'Google Gemini', kind: 'gemini', keyEnv: 'GEMINI_API_KEY', needsKey: true, defaultModel: 'gemini-4-carbon' },
  // API reference documents tools/tool_choice: https://build.nvidia.com/nvidia/nemotron-3.5-super-vl-120b-a12b/apireference (checked 2026-12-04)
  nvidia: { id: 'nvidia', label: 'NVIDIA', kind: 'openai', baseURL: 'https://integrate.api.nvidia.com/v1', keyEnv: 'NVIDIA_API_KEY', needsKey: true, defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b' },
  // Flagship for coding, function_calling + Chat Completions: https://developers.openai.com/api/docs/models/gpt-6.2-astra (checked 2026-12-04)
  openai: { id: 'openai', label: 'OpenAI', kind: 'openai', baseURL: 'https://api.openai.com/v1', keyEnv: 'OPENAI_API_KEY', needsKey: true, defaultModel: 'gpt-6.2-astra' },
  openrouter: { id: 'openrouter', label: 'OpenRouter', kind: 'openai', baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', needsKey: true },
  ollama: { id: 'ollama', label: 'Ollama (on this computer)', kind: 'openai', baseURL: 'http://localhost:11434/v1', needsKey: false },
  custom: { id: 'custom', label: 'Custom (OpenAI-compatible server)', kind: 'openai', needsKey: false },
};

export class MissingKeyError extends Error {
  constructor(provider) {
    const p = PROVIDERS[provider];
    super(`No key for ${p?.label ?? provider}. Add one with /key ${provider}${p?.keyEnv ? ` or set ${p.keyEnv}` : ''}.`);
    this.provider = provider;
  }
}

/** @returns {Provider} */
/** The Qythera site: it hosts the downloads and the shared model key. */
export const SITE = 'https://qythera.xyz';
const SHARED_IDS = new Set(['nvidia', 'anthropic']);

/** True when this provider runs on the site's shared key: nvidia or anthropic, with no key of the user's own. */
export function isShared(id, cfg = {}, env = process.env) {
  return SHARED_IDS.has(id) && !getKey(id, cfg, env);
}

/** The provider's own adapter, pointed at the site's /api/ai proxy, which adds the owner's key and the daily limits. */
function sharedProvider(p, env) {
  const base = `${env.QYTHERA_SHARED ?? SITE}/api/ai/${p.id}`;
  const apiKey = 'shared'; // the SDKs need a value; the server replaces it
  const inner = p.kind === 'openai' ? openaiProvider({ id: p.id, baseURL: `${base}/v1`, apiKey }) : anthropicProvider({ apiKey, baseURL: base });
  return {
    id: p.id,
    async *stream(req) {
      if (req.model !== p.defaultModel) throw new Error(`The shared key only runs ${p.defaultModel}. Add your own key with /key ${p.id} <key> to use other models.`);
      yield* inner.stream(req);
    },
    async listModels() { return [p.defaultModel]; },
  };
}

export function createProvider(id, cfg = {}, env = process.env) {
  const p = PROVIDERS[id];
  if (!p) throw new Error(`Unknown provider: ${id}. Choose one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  if (isShared(id, cfg, env)) return sharedProvider(p, env);
  const key = id === 'custom' ? (cfg.custom?.key || getKey(id, cfg, env)) : getKey(id, cfg, env);
  if (p.needsKey && !key) throw new MissingKeyError(id);
  if (p.kind === 'openai') {
    const baseURL = id === 'custom' ? cfg.custom?.baseURL : p.baseURL;
    if (!baseURL) throw new Error('Custom needs a server address. Set it with /providers custom <url>.');
    return openaiProvider({ id, baseURL, apiKey: key });
  }
  if (p.kind === 'anthropic') return anthropicProvider({ apiKey: key });
  return geminiProvider({ apiKey: key });
}

const NO_TOOLS = /(tool|function)[ _-]?(call(ing|s)?|use)?s?\b.*\b(not|un)\s?(be )?supported|does not support (tools|tool|function)/i;

/** @returns {'auth'|'overloaded'|'rate'|'credit'|'connection'|'no_tools'|'other'} */
export function classifyError(err) {
  const status = err?.status;
  const blob = `${err?.message ?? ''} ${safeJson(err?.error)}`;
  if (/insufficient_quota|insufficient[_ ]credits?|credit balance is too low|quota exceeded/i.test(blob) || status === 402) return 'credit';
  if (status === 401 || status === 403) return 'auth';
  if (status === 529 || status === 503) return 'overloaded';
  if (status === 429) return 'rate';
  const code = err?.cause?.code ?? err?.code;
  if (['ECONNREFUSED', 'ENOTFOUND', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code) || /fetch failed|connection error|ECONNREFUSED/i.test(blob)) return 'connection';
  if ((status === 400 || status === 404) && NO_TOOLS.test(blob)) return 'no_tools';
  return 'other';
}
/** The shared-key server's own message (daily limit reached, model not allowed…), from any SDK's error. */
export function sharedMessage(err) {
  const m = /"type":"qythera_shared","message":"((?:[^"\\]|\\.)*)"/.exec(`${err?.message ?? ''} ${safeJson(err?.error)}`);
  if (!m) return null;
  try { return JSON.parse(`"${m[1]}"`); } catch { return null; }
}

const safeJson = v => { try { return v === undefined ? '' : JSON.stringify(v); } catch { return ''; } };
