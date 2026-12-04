// One user turn: stream the model, run the tools it asks for, repeat until it stops asking.
// History is append-only and always ends with an assistant message, even after Ctrl+C or an error.
import { TOOLS, runTool } from './tools.mjs';
import { classifyError } from './providers/index.mjs';

export const SYSTEM_PROMPT = `You are Qythera, a coding agent running in the user's terminal.
You work inside the project folder the user started you in. Use the tools to look before you change anything:
list_files, read_file and search to explore; write_file and edit_file to change files; run_command to run builds, tests and other commands.
Paths are relative to the project folder; anything outside it is refused.
The user approves each command, and each file change unless they turned on auto mode. If they decline, don't retry the same thing; ask what they want instead.
Prefer small, exact edits with edit_file over rewriting whole files.
Ask before anything risky or hard to undo (deleting files, installing packages, network calls, git pushes).
Keep answers short and plain. Say what you changed and what you did not check.`;

const FALLBACK_ON = new Set(['overloaded', 'rate', 'credit']);
const MAX_STEPS = 100; // model calls in one turn; stops a runaway loop from spending the user's credit
const isAbort = (e, signal) => signal?.aborted || e?.name === 'AbortError' || e?.constructor?.name === 'APIUserAbortError';
const label = s => `${s.provider}:${s.model}`;

/**
 * @param {{ getProvider: (sel:{provider:string, model:string}) => import('./providers/index.mjs').Provider,
 *   sel: {provider:string, model:string}, fallback?: {provider:string, model:string}, system: string,
 *   messages: import('./providers/index.mjs').Message[], toolCtx: object,
 *   ui: { text(t:string):void, toolStart(name:string, input:object):void, toolEnd(name:string, r:{output:string,isError:boolean}):void, notice(m:string):void },
 *   signal?: AbortSignal }} a
 * @returns {Promise<{ messages: import('./providers/index.mjs').Message[], usedFallback: boolean }>}
 */
export async function runTurn({ getProvider, sel, fallback, system, messages, toolCtx, ui, signal }) {
  let current = sel, usedFallback = false, tools = TOOLS, failed = true, note = 'stopped';
  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      if (signal?.aborted) break;
      const parts = [];
      let doneEv = null, gotEvent = false;
      try {
        for await (const ev of getProvider(current).stream({ model: current.model, system, messages, tools, signal })) {
          gotEvent = true;
          if (ev.type === 'text') { ui.text(ev.text); appendText(parts, ev.text); }
          else if (ev.type === 'tool_call') parts.push({ type: 'tool_call', id: ev.id, name: ev.name, input: ev.input });
          else if (ev.type === 'done') doneEv = ev;
        }
      } catch (e) {
        if (isAbort(e, signal)) {
          // Partial text is kept; tool calls that never finished are dropped, so no result is owed.
          const text = parts.filter(p => p.type === 'text');
          if (text.length) messages.push({ role: 'assistant', content: text });
          break;
        }
        if (!gotEvent) {
          const kind = classifyError(e);
          if (fallback && !usedFallback && FALLBACK_ON.has(kind)) {
            ui.notice(`${label(current)} is ${kind === 'credit' ? 'out of credit' : kind === 'rate' ? 'rate limited' : 'overloaded'}; switching to the fallback model ${label(fallback)}.`);
            current = fallback; usedFallback = true; step--;
            continue;
          }
          if (kind === 'no_tools' && tools.length) {
            ui.notice(`${label(current)} can't use tools, so it can only chat: it can't read or change files or run commands. Pick another model with /model to work on files.`);
            tools = []; step--;
            continue;
          }
        }
        throw e;
      }

      const calls = parts.filter(p => p.type === 'tool_call');
      const msg = { role: 'assistant', content: parts };
      if (doneEv?.raw !== undefined) msg.raw = { provider: current.provider, model: current.model, data: doneEv.raw };
      // An empty assistant message is rejected by the APIs on every later request, so none is kept.
      if (parts.length) messages.push(msg);
      else { ui.notice('The model sent an empty reply.'); note = 'empty reply'; }
      if (!calls.length) {
        if (doneEv?.stop === 'refusal') ui.notice('The model refused this request.');
        else if (doneEv?.stop === 'length') ui.notice('The reply hit the output limit and was cut off.');
        failed = false;
        return { messages, usedFallback };
      }

      const results = [];
      for (const c of calls) {
        let r;
        if (doneEv?.stop === 'refusal') r = { output: 'not run: the model refused this request', isError: true };
        else if (signal?.aborted) r = { output: 'cancelled by the user', isError: true };
        else {
          ui.toolStart(c.name, c.input);
          r = await runTool(c.name, c.input, { ...toolCtx, signal });
          ui.toolEnd(c.name, r);
        }
        results.push({ type: 'tool_result', id: c.id, output: r.output, isError: r.isError });
      }
      messages.push({ role: 'user', content: results });
      if (doneEv?.stop === 'refusal') { ui.notice('The model refused this request; its tool calls were not run.'); note = 'refused'; failed = false; return { messages, usedFallback }; }
    }
    if (!signal?.aborted && messages.at(-1)?.role === 'user') ui.notice(`Stopped after ${MAX_STEPS} model calls in one turn.`);
    failed = false;
    return { messages, usedFallback };
  } finally {
    // Every API needs the next user message to follow an assistant one.
    if (messages.at(-1)?.role === 'user') {
      const why = signal?.aborted ? 'cancelled by the user' : failed ? 'no reply: the request failed' : note;
      messages.push({ role: 'assistant', content: [{ type: 'text', text: `[${why}]` }] });
    }
  }
}

function appendText(parts, t) {
  const last = parts.at(-1);
  if (last?.type === 'text') last.text += t;
  else parts.push({ type: 'text', text: t });
}
