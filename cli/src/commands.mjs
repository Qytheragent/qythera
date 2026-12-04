// Command-line arguments, slash commands, and one-line error messages.
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { saveConfig, getKey } from './config.mjs';
import { PROVIDERS, MissingKeyError, createProvider, classifyError, sharedMessage, isShared } from './providers/index.mjs';

export const VERSION = pkg.version;

export const HELP = `Commands:
  /model                    show the model in use
  /model <provider>         list that provider's models (live) and use its default
  /model <provider:model>   use a model, e.g. /model anthropic:claude-opus-5-5
  /providers                list providers and which have a key
  /providers custom <url>   set the address of your OpenAI-compatible server
  /fallback <provider:model>  model to use when the main one is overloaded, rate limited or out of credit
  /fallback off             no fallback model
  /key <provider> <key>     save a key on this computer (an environment variable still wins)
  /auto on|off              on: file changes run without asking (commands always ask)
  /clear                    start a new conversation
  /help                     this list
  /exit                     quit (or Ctrl+C at an empty prompt)`;

export const USAGE = `Qythera ${VERSION}: a coding agent for your terminal. Runs on your own model key, or on Qythera's shared key (NVIDIA, Anthropic; limited per day).

  qythera                 start in the current folder
  qythera <prompt>        run one prompt, then exit
  qythera wallet          open the Qythera wallet
  qythera --version       print the version

${HELP}`;

/** @returns {{mode:'chat'|'once'|'wallet'|'version'|'help', prompt?:string}} */
export function parseArgs(argv) {
  if (!argv.length) return { mode: 'chat' };
  if (argv.length === 1 && argv[0] === 'wallet') return { mode: 'wallet' };
  if (argv.length === 1 && ['--version', '-v'].includes(argv[0])) return { mode: 'version' };
  if (argv.length === 1 && ['-h', '--help'].includes(argv[0])) return { mode: 'help' };
  // `qythera /key openai sk-...` from the shell: a slash command, never a prompt (it would send the key to the model).
  if (argv[0].startsWith('/')) return { mode: 'slash', line: argv.join(' ') };
  return { mode: 'once', prompt: argv.join(' ') };
}

export function walletPath(platform = process.platform, env = process.env) {
  return platform === 'win32' ? path.win32.join(env.LOCALAPPDATA, 'Qythera', 'Qythera.html') : path.posix.join(env.HOME, 'Qythera', 'Qythera.html');
}

const parseSel = s => {
  const i = s.indexOf(':');
  return i > 0 ? { provider: s.slice(0, i), model: s.slice(i + 1) } : null;
};
const unknown = id => `Unknown provider: ${id}. Choose one of: ${Object.keys(PROVIDERS).join(', ')}.`;

/**
 * @param {string} line
 * @param {{ cfg: import('./config.mjs').Config, configDir: string, env: Record<string,string|undefined>, messages: any[], print: (s:string) => void }} state
 * @returns {Promise<{handled: boolean, exit?: boolean}>}
 */
export async function handleSlash(line, state) {
  if (!line.startsWith('/')) return { handled: false };
  const [cmd, ...args] = line.trim().split(/\s+/);
  const { cfg, print } = state;
  const save = () => saveConfig(state.configDir, cfg);

  switch (cmd) {
    case '/exit': case '/quit':
      return { handled: true, exit: true };

    case '/help':
      print(HELP);
      break;

    case '/clear':
      state.messages.length = 0;
      print('Started a new conversation.');
      break;

    case '/auto':
      if (args[0] !== 'on' && args[0] !== 'off') { print(`Auto mode is ${cfg.auto ? 'on' : 'off'}. Use /auto on or /auto off.`); break; }
      cfg.auto = args[0] === 'on';
      await save();
      print(cfg.auto ? 'Auto mode on: file changes run without asking. Commands still ask.' : 'Auto mode off: every file change asks first.');
      break;

    case '/key': {
      const [id, key] = args;
      if (!id || !key) { print('Use /key <provider> <key>, e.g. /key anthropic sk-ant-...'); break; }
      if (!PROVIDERS[id]) { print(unknown(id)); break; }
      cfg.keys = { ...cfg.keys, [id]: key };
      await save();
      const env = PROVIDERS[id].keyEnv;
      print(`Saved the key for ${PROVIDERS[id].label} on this computer.${env && state.env[env] ? ` Note: ${env} is set and is used instead.` : ''}`);
      break;
    }

    case '/providers': {
      if (args[0] === 'custom') {
        if (!args[1]) { print('Use /providers custom <url>, e.g. /providers custom http://localhost:1234/v1'); break; }
        cfg.custom = { ...cfg.custom, baseURL: args[1] };
        await save();
        print(`Custom server set to ${args[1]}. Pick a model with /model custom.`);
        break;
      }
      for (const p of Object.values(PROVIDERS)) {
        const status = !p.needsKey ? (p.id === 'custom' ? (cfg.custom?.baseURL ? `server ${cfg.custom.baseURL}` : 'no server set: /providers custom <url>') : 'no key needed')
          : getKey(p.id, cfg, state.env) ? 'key set'
          : isShared(p.id, cfg, state.env) ? `shared key (${p.defaultModel} only, limited per day); yours: /key ${p.id} <key>`
          : `no key: /key ${p.id} <key>${p.keyEnv ? ` or set ${p.keyEnv}` : ''}`;
        print(`  ${p.id.padEnd(11)} ${p.label.padEnd(34)} ${status}`);
      }
      break;
    }

    case '/fallback':
      if (args[0] === 'off') { delete cfg.fallback; await save(); print('No fallback model.'); break; }
      if (!args[0]) { print(cfg.fallback ? `Fallback: ${cfg.fallback.provider}:${cfg.fallback.model}. /fallback off to remove.` : 'No fallback model. Set one with /fallback <provider:model>.'); break; }
      {
        const sel = parseSel(args[0]);
        if (!sel) { print('Use /fallback <provider:model>, e.g. /fallback openai:gpt-6.2-astra'); break; }
        if (!PROVIDERS[sel.provider]) { print(unknown(sel.provider)); break; }
        cfg.fallback = sel;
        await save();
        print(`Fallback model: ${args[0]}.`);
      }
      break;

    case '/model': {
      if (!args[0]) { print(cfg.provider ? `Using ${cfg.provider}:${cfg.model ?? '(no model)'}.` : 'No model chosen. Use /model <provider> or /model <provider:model>; /providers lists them.'); break; }
      const sel = parseSel(args[0]);
      const id = sel ? sel.provider : args[0];
      if (!PROVIDERS[id]) { print(unknown(id)); break; }
      if (sel) {
        Object.assign(cfg, sel);
        await save();
        print(`Using ${id}:${sel.model}.`);
        break;
      }
      let models;
      try { models = await createProvider(id, cfg, state.env).listModels(); } catch (e) { print(formatError(e, { provider: id })); break; }
      if (models.length) print(`${PROVIDERS[id].label} models:\n${models.map(m => `  ${m}`).join('\n')}`);
      else print(`${PROVIDERS[id].label} returned no models.`);
      const def = PROVIDERS[id].defaultModel;
      if (def) {
        cfg.provider = id; cfg.model = def;
        await save();
        print(`Using ${id}:${def}. Pick another with /model ${id}:<model>.`);
      } else print(`Pick one with /model ${id}:<model>.`);
      break;
    }

    default:
      print(`Unknown command ${cmd}. Type /help for the list.`);
  }
  return { handled: true };
}

/** One line that says what went wrong and what to do. Never a stack trace. */
export function formatError(err, sel = {}) {
  if (err instanceof MissingKeyError) return err.message;
  const shared = sharedMessage(err);
  if (shared) return shared;
  const p = PROVIDERS[sel.provider];
  const name = p?.label ?? sel.provider ?? 'The provider';
  switch (classifyError(err)) {
    case 'auth': return `Key for ${name} was refused. Set it with /key ${sel.provider} <key>.`;
    case 'connection':
      if (sel.provider === 'ollama') return "Ollama isn't running at http://localhost:11434. Start it with: ollama serve";
      return `Can't reach ${name}. Check your internet connection${sel.provider === 'custom' ? ' and the server address (/providers custom <url>)' : ''}.`;
    case 'rate': return `${name} is rate limiting requests. Wait a moment and try again, or set a fallback with /fallback.`;
    case 'overloaded': return `${name} is overloaded right now. Try again soon, or set a fallback with /fallback.`;
    case 'credit': return `${name} says the account is out of credit or quota. Top it up, or switch with /model.`;
    case 'no_tools': return `${sel.model ?? 'This model'} can't use tools. Pick another with /model.`;
  }
  const msg = String(err?.message ?? err).split('\n')[0].slice(0, 300);
  return `${name}${err?.status ? ` (${err.status})` : ''}: ${msg}`;
}
