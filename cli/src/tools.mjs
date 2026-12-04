// The six tools the model can call. Every path goes through resolveInRoot; runTool never throws.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { resolveInRoot } from './paths.mjs';
import { configDir } from './config.mjs';

export const MAX_OUTPUT = 30_000;
const COMMAND_TIMEOUT_MS = 120_000;
const SKIP = new Set(['node_modules', '.git']);
const MAX_HITS = 200;

const obj = (props, required) => ({ type: 'object', properties: props, required, additionalProperties: false });
const str = description => ({ type: 'string', description });

/** @type {Array<{name: string, description: string, schema: object}>} */
export const TOOLS = [
  { name: 'list_files', description: 'List files and folders, two levels deep, in the project folder or a folder inside it. Skips node_modules and .git.',
    schema: obj({ path: str('Folder relative to the project folder. Default: the project folder.') }, []) },
  { name: 'read_file', description: 'Read a text file in the project folder.',
    schema: obj({ path: str('File path relative to the project folder.') }, ['path']) },
  { name: 'search', description: 'Search file contents for a regular expression. Returns file:line: text for up to 200 matches. Skips node_modules and .git.',
    schema: obj({ pattern: str('JavaScript regular expression.'), path: str('File or folder to search. Default: the project folder.') }, ['pattern']) },
  { name: 'write_file', description: 'Create or overwrite a file with the given content. Creates missing folders. The user is asked first unless auto mode is on.',
    schema: obj({ path: str('File path relative to the project folder.'), content: str('The full new content of the file.') }, ['path', 'content']) },
  { name: 'edit_file', description: 'Replace one exact piece of text in a file. `old` must match exactly once; include surrounding lines to make it unique. The user is asked first unless auto mode is on.',
    schema: obj({ path: str('File path relative to the project folder.'), old: str('The exact text to replace.'), new: str('The replacement text.') }, ['path', 'old', 'new']) },
  { name: 'run_command', description: 'Run a shell command in the project folder (PowerShell on Windows, sh elsewhere). The user is always asked first. Stops after 120 seconds.',
    schema: obj({ command: str('The command line to run.') }, ['command']) },
];
const BY_NAME = new Map(TOOLS.map(t => [t.name, t]));

/** @returns {string | null} an error message, or null when the input is valid */
export function validateInput(name, input) {
  const tool = BY_NAME.get(name);
  if (!tool) return `unknown tool: ${name}`;
  if (input && typeof input === 'object' && '__invalid' in input) return `the tool input was not valid JSON (it may have been cut off): ${String(input.__invalid).slice(0, 200)}`;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'the tool input must be a JSON object';
  const { properties, required } = /** @type {any} */ (tool.schema);
  for (const k of required) if (!(k in input)) return `missing required field: ${k}`;
  for (const [k, v] of Object.entries(input)) {
    if (!(k in properties)) return `unknown field: ${k}`;
    if (typeof v !== 'string') return `field ${k} must be a string`;
  }
  if (name === 'edit_file' && input.old === '') return 'field old must not be empty';
  return null;
}

const cut = s => s.length > MAX_OUTPUT ? `${s.slice(0, MAX_OUTPUT)}\n[output cut at ${MAX_OUTPUT} characters; ${s.length} in total]` : s;
const ok = output => ({ output: cut(output), isError: false });
const fail = output => ({ output: cut(output), isError: true });
const rel = (realRoot, p) => path.relative(realRoot, p).split(path.sep).join('/') || '.';
const lines = (prefix, text) => text.split('\n').map(l => prefix + l).join('\n');
const diff = (p, before, after) => `--- ${p}\n+++ ${p}\n${before === null ? '' : lines('-', before) + '\n'}${lines('+', after)}`;

/**
 * @param {string} name
 * @param {any} input
 * @param {{ root: string, auto: boolean, approve: (kind: 'write'|'command', detail: string) => Promise<boolean>, signal: AbortSignal }} ctx
 * @returns {Promise<{output: string, isError: boolean}>}
 */
export async function runTool(name, input, ctx) {
  const bad = validateInput(name, input);
  if (bad) return fail(bad);
  try {
    ctx = { ...ctx, priv: await privateDir(ctx) };
    return await HANDLERS[name](input, ctx);
  } catch (e) {
    return fail(e?.code === 'ENOENT' ? `not found: ${input.path ?? ''}` : String(e?.message ?? e));
  }
}

// Qythera's own settings folder holds the saved keys: the agent never lists, reads or writes it, even when it is inside the project folder.
async function privateDir(ctx) {
  let dir = ctx.privateDir;
  if (dir === undefined) try { dir = configDir(); } catch { return null; }
  return dir ? fs.realpath(dir).catch(() => path.resolve(dir)) : null;
}
const isPrivate = (priv, file) => {
  if (!priv) return false;
  const win = process.platform === 'win32';
  const r = path.relative(win ? priv.toLowerCase() : priv, win ? file.toLowerCase() : file);
  return r === '' || !(r === '..' || r.startsWith('..' + path.sep) || path.isAbsolute(r));
};
async function inRoot({ root, priv }, p) {
  const file = await resolveInRoot(root, p);
  if (isPrivate(priv, file)) throw new Error(`${p} is in Qythera's settings folder, which holds your keys; the agent can't open it`);
  return file;
}

const HANDLERS = {
  async list_files({ path: p = '.' }, ctx) {
    const { root, priv } = ctx;
    const realRoot = await fs.realpath(root);
    const dir = await inRoot(ctx, p);
    const out = [];
    for await (const { full, isDir } of walk(dir, 2, priv)) out.push(rel(realRoot, full) + (isDir ? '/' : ''));
    return ok(out.join('\n') || '(empty folder)');
  },

  async read_file({ path: p }, ctx) {
    return ok(await fs.readFile(await inRoot(ctx, p), 'utf8'));
  },

  async search({ pattern, path: p = '.' }, ctx) {
    const { root, priv } = ctx;
    let re;
    try { re = new RegExp(pattern); } catch (e) { return fail(`invalid regular expression: ${e.message}`); }
    const realRoot = await fs.realpath(root);
    const start = await inRoot(ctx, p);
    const files = (await fs.stat(start)).isFile() ? [start] : [];
    if (!files.length) for await (const { full, isDir } of walk(start, Infinity, priv)) if (!isDir) files.push(full);
    const hits = [];
    for (const file of files) {
      const st = await fs.stat(file);
      if (st.size > 2_000_000) continue; // shortcut: big files are skipped, not streamed; stream them if people need to search logs
      const text = await fs.readFile(file, 'utf8');
      if (text.includes('\0')) continue; // binary
      const ls = text.split(/\r?\n/);
      for (let i = 0; i < ls.length && hits.length < MAX_HITS; i++) if (re.test(ls[i])) hits.push(`${rel(realRoot, file)}:${i + 1}: ${ls[i]}`);
      if (hits.length >= MAX_HITS) { hits.push(`[stopped at ${MAX_HITS} matches]`); break; }
    }
    return ok(hits.join('\n') || 'no matches');
  },

  async write_file({ path: p, content }, ctx) {
    const { auto, approve } = ctx;
    const file = await inRoot(ctx, p);
    const before = await fs.readFile(file, 'utf8').catch(e => { if (e.code === 'ENOENT') return null; throw e; });
    if (!auto && !(await approve('write', diff(p, before, content)))) return fail('the user declined this change; the file was not written');
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return ok(`${before === null ? 'created' : 'wrote'} ${p}`);
  },

  async edit_file({ path: p, old, new: replacement }, ctx) {
    const { auto, approve } = ctx;
    const file = await inRoot(ctx, p);
    const raw = await fs.readFile(file, 'utf8');
    const crlf = raw.includes('\r\n');
    const text = crlf ? raw.replace(/\r\n/g, '\n') : raw;
    const o = old.replace(/\r\n/g, '\n'), n = replacement.replace(/\r\n/g, '\n');
    const at = text.indexOf(o);
    if (at < 0) return fail(`text not found in ${p}`);
    let count = 0;
    for (let i = at; i >= 0; i = text.indexOf(o, i + o.length)) count++;
    if (count > 1) return fail(`${count} matches in ${p}; include more surrounding text so it matches once`);
    if (!auto && !(await approve('write', diff(p, o, n)))) return fail('the user declined this change; the file was not edited');
    const out = text.slice(0, at) + n + text.slice(at + o.length);
    await fs.writeFile(file, crlf ? out.replace(/\n/g, '\r\n') : out);
    return ok(`edited ${p}`);
  },

  async run_command({ command }, { root, approve, signal }) {
    if (signal?.aborted) return fail('cancelled');
    if (!(await approve('command', command))) return fail('the user declined to run this command');
    const realRoot = await fs.realpath(root);
    return new Promise(resolve => {
      const win = process.platform === 'win32';
      const child = win
        ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${command}`], { cwd: realRoot, windowsHide: true })
        : spawn(command, { cwd: realRoot, shell: true, detached: true }); // own process group, so the whole tree can be killed
      let out = '', settled = false;
      const add = d => { if (out.length < MAX_OUTPUT * 2) out += d; };
      child.stdout.setEncoding('utf8').on('data', add);
      child.stderr.setEncoding('utf8').on('data', add);
      const body = () => out.replace(/\s+$/, '');
      const done = r => {
        if (settled) return;
        settled = true;
        clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(r);
      };
      // Kill the shell and everything it started: a child (npm, a dev server) holds the output pipe open otherwise.
      const stop = reason => {
        try {
          if (win) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
          else process.kill(-child.pid, 'SIGKILL');
        } catch { child.kill('SIGKILL'); }
        child.stdout.destroy(); child.stderr.destroy();
        done(fail(`${body()}\n${reason}`.trim()));
      };
      const timer = setTimeout(() => stop(`stopped after ${COMMAND_TIMEOUT_MS / 1000} s`), COMMAND_TIMEOUT_MS);
      const onAbort = () => stop('cancelled');
      signal?.addEventListener('abort', onAbort, { once: true });
      child.on('error', e => done(fail(`could not start the command: ${e.message}`)));
      child.on('close', code => done((code === 0 ? ok : fail)(`${body()}\nexit code ${code}`.trim())));
    });
  },
};

/** Yields entries under `dir` up to `depth` levels, skipping SKIP folders and the private folder, never following links. */
async function* walk(dir, depth, priv) {
  if (depth < 1) return;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (SKIP.has(e.name) || isPrivate(priv, full)) continue;
    const isDir = e.isDirectory();
    if (!isDir && !e.isFile()) continue; // symlinks, sockets: not followed
    yield { full, isDir };
    if (isDir) yield* walk(full, depth - 1, priv);
  }
}
