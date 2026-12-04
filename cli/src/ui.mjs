// Terminal input/output: readline prompt, colours, approvals and Ctrl+C.
import readline from 'node:readline';

export function colors(stream = process.stdout, env = process.env) {
  const on = Boolean(stream.isTTY) && !env.NO_COLOR;
  const w = code => s => on ? `\x1b[${code}m${s}\x1b[0m` : String(s);
  return { dim: w('2'), red: w('31'), green: w('32'), yellow: w('33'), cyan: w('36'), bold: w('1') };
}

const MAX_SHOWN = 80; // lines of a diff shown before asking
// Model-written text shown for approval: control characters (\r, ESC...) could redraw the line and hide what runs.
export const visible = s => String(s).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ch => ch === '\r' ? '\\r' : `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);

export function createTerminal({ input = process.stdin, output = process.stdout } = {}) {
  const c = colors(output);
  const rl = readline.createInterface({ input, output, terminal: Boolean(input.isTTY) });
  let closed = false, pending = null, turn = null;
  const write = s => output.write(s);
  // Lines are queued so piped input (several lines at once) is never dropped.
  const queue = [];
  rl.on('line', l => { if (pending) pending(l); else queue.push(l); });
  rl.on('close', () => { closed = true; pending?.(null); });
  rl.on('SIGINT', () => {
    if (turn) { turn.abort(); pending?.(null); write(c.yellow('\n[cancelled]\n')); return; }
    if (rl.line) { rl.write(null, { ctrl: true, name: 'u' }); return; } // clear typed text
    write('\n'); rl.close();
  });

  /** @returns {Promise<string|null>} null when input ends or Ctrl+C cancels. `fresh`: on a terminal, ignore lines typed earlier. */
  const ask = (q, fresh = false) => {
    if (queue.length && !(fresh && input.isTTY)) { write(q + queue[0].replace(/^(\s*\/key\s+\S+\s+)\S+/, '$1****') + '\n'); return Promise.resolve(queue.shift()); }
    if (closed) return Promise.resolve(null);
    rl.setPrompt(q);
    rl.prompt();
    return new Promise(res => { pending = v => { pending = null; res(v); }; });
  };

  return {
    c,
    print: s => write(s + '\n'),
    prompt: () => ask(c.cyan('› ')),
    /** Runs fn with an AbortSignal that Ctrl+C triggers. */
    async withTurn(fn) {
      turn = new AbortController();
      try { return await fn(turn.signal); } finally { turn = null; }
    },
    /** @returns {Promise<'y'|'n'|'a'>} */
    async approve(kind, detail) {
      if (kind === 'write') {
        const lines = detail.split('\n');
        for (const l of lines.slice(0, MAX_SHOWN).map(visible)) write((l.startsWith('+') && !l.startsWith('+++') ? c.green(l) : l.startsWith('-') && !l.startsWith('---') ? c.red(l) : c.dim(l)) + '\n');
        if (lines.length > MAX_SHOWN) write(c.dim(`… ${lines.length - MAX_SHOWN} more lines\n`));
      } else write(`${c.yellow('$')} ${visible(detail)}\n`);
      for (;;) {
        const a = await ask(kind === 'write' ? 'Apply this change? [y]es / [n]o / [a]lways (auto mode) ' : 'Run this command? [y]es / [n]o ', true);
        if (a === null) return 'n';
        const k = a.trim().toLowerCase()[0];
        if (k === 'y' || k === 'n' || (k === 'a' && kind === 'write')) return k;
      }
    },
    /** Callbacks for runTurn. */
    turnUi: {
      text: t => write(t),
      toolStart: (name, input) => write(`\n${c.dim('●')} ${name} ${c.dim(visible(input?.path ?? input?.command ?? input?.pattern ?? ''))}\n`),
      toolEnd: (name, r) => write(r.isError ? c.red(`  ✗ ${r.output.split('\n').filter(Boolean).at(-1)?.slice(0, 200) ?? 'failed'}\n`) : c.dim('  ✓ done\n')),
      notice: m => write(c.yellow(`\n${m}\n`)),
    },
    close: () => rl.close(),
  };
}
