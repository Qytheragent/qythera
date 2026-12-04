import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, handleSlash, walletPath, formatError, VERSION } from '../src/commands.mjs';
import { loadConfig } from '../src/config.mjs';
import { MissingKeyError } from '../src/providers/index.mjs';

let state, out;
beforeEach(async () => {
  out = [];
  state = { cfg: {}, configDir: await fs.mkdtemp(path.join(os.tmpdir(), 'qcmd-')), env: {}, messages: [], print: s => out.push(s) };
});
const screen = () => out.join('\n');

test('parseArgs', () => {
  assert.deepEqual(parseArgs([]), { mode: 'chat' });
  assert.deepEqual(parseArgs(['wallet']), { mode: 'wallet' });
  assert.deepEqual(parseArgs(['--version']), { mode: 'version' });
  assert.deepEqual(parseArgs(['-v']), { mode: 'version' });
  assert.deepEqual(parseArgs(['-h']), { mode: 'help' });
  assert.deepEqual(parseArgs(['--help']), { mode: 'help' });
  assert.deepEqual(parseArgs(['fix', 'the', 'tests']), { mode: 'once', prompt: 'fix the tests' });
  assert.deepEqual(parseArgs(['/key', 'openai', 'sk-x']), { mode: 'slash', line: '/key openai sk-x' }); // never sent to a model
});

test('VERSION comes from package.json', async () => {
  const pkg = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(VERSION, pkg.version);
});

test('walletPath per OS', () => {
  assert.equal(walletPath('win32', { LOCALAPPDATA: 'C:\\L' }), 'C:\\L\\Qythera\\Qythera.html');
  assert.equal(walletPath('linux', { HOME: '/h' }), '/h/Qythera/Qythera.html');
  assert.equal(walletPath('darwin', { HOME: '/Users/a' }), '/Users/a/Qythera/Qythera.html');
});

test('plain text is not a command', async () => {
  assert.deepEqual(await handleSlash('hello', state), { handled: false });
});

test('/auto on saves', async () => {
  await handleSlash('/auto on', state);
  assert.equal(state.cfg.auto, true);
  assert.equal((await loadConfig(state.configDir)).auto, true);
  await handleSlash('/auto off', state);
  assert.equal(state.cfg.auto, false);
});

test('/key saves the key and never prints it', async () => {
  await handleSlash('/key openai sk-secret-x', state);
  assert.equal((await loadConfig(state.configDir)).keys.openai, 'sk-secret-x');
  assert.doesNotMatch(screen(), /sk-secret-x/);
  assert.match(screen(), /OpenAI/);
});

test('/key for an unknown provider is refused', async () => {
  await handleSlash('/key nope k', state);
  assert.equal(state.cfg.keys, undefined);
  assert.match(screen(), /Unknown provider/);
});

test('/fallback sets and clears the fallback model', async () => {
  await handleSlash('/fallback anthropic:claude-sonnet-5-5', state);
  assert.deepEqual(state.cfg.fallback, { provider: 'anthropic', model: 'claude-sonnet-5-5' });
  await handleSlash('/fallback off', state);
  assert.equal(state.cfg.fallback, undefined);
});

test('/model provider:model sets the model', async () => {
  await handleSlash('/model openrouter:some/model', state);
  assert.equal(state.cfg.provider, 'openrouter');
  assert.equal(state.cfg.model, 'some/model');
  assert.equal((await loadConfig(state.configDir)).model, 'some/model');
});

test('/providers lists all seven and which have a key', async () => {
  state.env = { NVIDIA_API_KEY: 'x' };
  await handleSlash('/providers', state);
  for (const id of ['anthropic', 'gemini', 'nvidia', 'openai', 'openrouter', 'ollama', 'custom']) assert.match(screen(), new RegExp(`\\b${id}\\b`));
  assert.match(screen(), /nvidia.*key set/);
});

test('/providers says which providers run on the shared key without a key of your own', async () => {
  state.env = { NVIDIA_API_KEY: 'x' };
  await handleSlash('/providers', state);
  assert.match(screen(), /gemini.*no key/);
  assert.match(screen(), /anthropic.*shared key/);
  assert.doesNotMatch(screen(), /nvidia.*shared key/);
  assert.match(screen(), /openai.*no key/);
});

test('/providers custom <url> saves the server address', async () => {
  await handleSlash('/providers custom http://127.0.0.1:1234/v1', state);
  assert.equal(state.cfg.custom.baseURL, 'http://127.0.0.1:1234/v1');
});

test('/clear starts a new conversation', async () => {
  state.messages.push({ role: 'user', content: [] });
  await handleSlash('/clear', state);
  assert.equal(state.messages.length, 0);
});

test('/exit exits, unknown commands point to /help', async () => {
  assert.deepEqual(await handleSlash('/exit', state), { handled: true, exit: true });
  await handleSlash('/foo', state);
  assert.match(screen(), /\/help/);
});

test('/help lists the commands', async () => {
  await handleSlash('/help', state);
  for (const c of ['/model', '/providers', '/fallback', '/key', '/auto', '/clear', '/exit']) assert.ok(screen().includes(c), c);
});

test('errors are one line that says what to do', () => {
  const auth = formatError({ status: 401, message: 'x' }, { provider: 'openai', model: 'm' });
  assert.equal(auth, 'Key for OpenAI was refused. Set it with /key openai <key>.');
  assert.equal(formatError(new TypeError('fetch failed'), { provider: 'ollama', model: 'm' }), "Ollama isn't running at http://localhost:11434. Start it with: ollama serve");
  assert.match(formatError(new MissingKeyError('gemini'), { provider: 'gemini' }), /\/key gemini/);
  const other = formatError(Object.assign(new Error('line one\n    at stack'), { status: 400 }), { provider: 'openai', model: 'm' });
  assert.ok(!other.includes('\n'));
  assert.doesNotMatch(other, /at stack/);
});
