#!/usr/bin/env node
// qythera: the terminal agent. `qythera wallet` opens the installed wallet page.
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { parseArgs, handleSlash, walletPath, formatError, VERSION, USAGE } from './commands.mjs';
import { configDir, loadConfig, saveConfig, getKey } from './config.mjs';
import { PROVIDERS, createProvider, isShared, SITE } from './providers/index.mjs';
import { runTurn, SYSTEM_PROMPT } from './agent.mjs';
import { openSession } from './session.mjs';
import { createTerminal } from './ui.mjs';

const args = parseArgs(process.argv.slice(2));

if (args.mode === 'version') console.log(VERSION);
else if (args.mode === 'help') console.log(USAGE);
else if (args.mode === 'wallet') openWallet();
else process.exitCode = await chat(args.mode === 'once' ? args.prompt : null, args.mode === 'slash' ? args.line : null);

function openWallet() {
  const file = walletPath();
  if (!fs.existsSync(file)) {
    console.log(`The wallet isn't installed. Install it with:\n  ${process.platform === 'win32' ? `irm ${SITE}/install.ps1 | iex` : `curl -fsSL ${SITE}/install.sh | sh`}`);
    process.exitCode = 1;
    return;
  }
  const [cmd, argv] = process.platform === 'win32' ? ['explorer.exe', [file]] : process.platform === 'darwin' ? ['open', [file]] : ['xdg-open', [file]];
  spawn(cmd, argv, { detached: true, stdio: 'ignore' }).on('error', () => console.log(`Open this file in your browser: ${file}`)).unref();
  console.log(`Opening ${file}`);
}

async function chat(oncePrompt, slashLine) {
  const dir = configDir();
  const cfg = await loadConfig(dir);
  const term = createTerminal();
  const { c } = term;
  const state = { cfg, configDir: dir, env: process.env, messages: [], print: term.print };
  if (slashLine) {
    try {
      await handleSlash(slashLine, state);
      return 0;
    } catch (e) {
      term.print(c.red(formatError(e, { provider: cfg.provider, model: cfg.model })));
      return 1;
    } finally { term.close(); }
  }
  // No model chosen yet: the first provider with a key of the user's own, else NVIDIA on the shared key (not saved).
  if (!cfg.provider) {
    const ready = Object.values(PROVIDERS).find(p => p.needsKey && p.defaultModel && getKey(p.id, cfg)) ?? PROVIDERS.nvidia;
    cfg.provider = ready.id; cfg.model = ready.defaultModel;
  }
  const session = openSession(dir);
  const log = entry => session.append(entry).catch(() => {}); // a full disk must not stop the chat
  log({ started: new Date().toISOString(), version: VERSION, cwd: process.cwd(), provider: cfg.provider, model: cfg.model });

  if (!oncePrompt) {
    term.print(`${c.bold('Qythera')} ${VERSION} ${c.dim(`in ${process.cwd()}`)}`);
    term.print(c.dim(`Model ${cfg.provider}:${cfg.model}. /help for commands, Ctrl+C to cancel or quit.`));
    if (isShared(cfg.provider, cfg)) firstRun(term);
  }

  const toolCtx = { root: process.cwd(), auto: Boolean(cfg.auto), approve: null };
  toolCtx.approve = async (kind, detail) => {
    const a = await term.approve(kind, detail);
    if (a === 'a') { cfg.auto = toolCtx.auto = true; await saveConfig(dir, cfg); term.print(c.dim('Auto mode on (/auto off to undo).')); }
    return a !== 'n';
  };

  let code = 0;
  const run = async prompt => {
    if (!cfg.provider || !cfg.model) { term.print(c.yellow('No model chosen. Use /model <provider> first; /providers lists them.')); return 1; }
    const sel = { provider: cfg.provider, model: cfg.model };
    const from = state.messages.length;
    state.messages.push({ role: 'user', content: [{ type: 'text', text: prompt }] });
    toolCtx.auto = Boolean(cfg.auto);
    try {
      await term.withTurn(signal => runTurn({
        getProvider: s => createProvider(s.provider, cfg), sel, fallback: cfg.fallback,
        system: SYSTEM_PROMPT, messages: state.messages, toolCtx, ui: term.turnUi, signal,
      }));
      term.print('');
      return 0;
    } catch (e) {
      term.print(c.red(`\n${formatError(e, sel)}`));
      return 1;
    } finally {
      for (const m of state.messages.slice(from)) await log(m);
    }
  };

  if (oncePrompt) {
    code = await run(oncePrompt);
    term.close();
    return code;
  }
  for (;;) {
    const line = await term.prompt();
    if (line === null) break;
    const text = line.trim();
    if (!text) continue;
    try {
      const r = await handleSlash(text, state);
      if (r.exit) break;
      if (r.handled) continue;
    } catch (e) {
      term.print(c.red(formatError(e, { provider: cfg.provider, model: cfg.model })));
      continue;
    }
    await run(text);
  }
  term.close();
  return code;
}

function firstRun(term) {
  term.print(`\nThis runs on Qythera's shared key: free, a few requests a day, default models only (nvidia, anthropic).`);
  term.print(`For no limit, add your own key (it stays on this computer):`);
  for (const p of Object.values(PROVIDERS)) {
    const how = p.id === 'ollama' ? 'no key: install Ollama, then /model ollama'
      : p.id === 'custom' ? 'your own server: /providers custom <url>'
      : `/key ${p.id} <key>  then  /model ${p.id}`;
    term.print(`  ${p.id.padEnd(11)} ${how}`);
  }
  term.print(term.c.dim('Type /help for all commands.\n'));
}
