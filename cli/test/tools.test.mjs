import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TOOLS, runTool, validateInput, MAX_OUTPUT } from '../src/tools.mjs';

let root, ctx, approveCalls, approveAnswer;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qtools-'));
  approveCalls = [];
  approveAnswer = true;
  ctx = { root, auto: false, signal: new AbortController().signal, approve: async (kind, detail) => { approveCalls.push({ kind, detail }); return approveAnswer; } };
});
const f = name => path.join(root, name);

test('six tools with strict schemas', () => {
  assert.deepEqual(TOOLS.map(t => t.name), ['list_files', 'read_file', 'search', 'write_file', 'edit_file', 'run_command']);
  for (const t of TOOLS) assert.equal(t.schema.additionalProperties, false);
});

test('read a file inside the root', async () => {
  await fs.writeFile(f('a.txt'), 'hi');
  assert.deepEqual(await runTool('read_file', { path: 'a.txt' }, ctx), { output: 'hi', isError: false });
});

test('reading outside the root is an error result, not a throw', async () => {
  const r = await runTool('read_file', { path: '../x' }, ctx);
  assert.equal(r.isError, true);
  assert.match(r.output, /outside the project folder/);
});

test('missing required field runs nothing', async () => {
  const r = await runTool('write_file', { path: 'a.txt' }, ctx);
  assert.equal(r.isError, true);
  assert.match(r.output, /content/);
  assert.equal(approveCalls.length, 0);
});

test('invalid JSON from the model runs nothing', async () => {
  const r = await runTool('run_command', { __invalid: '{"comm' }, ctx);
  assert.equal(r.isError, true);
  assert.match(r.output, /not valid JSON/);
  assert.equal(approveCalls.length, 0);
});

test('unknown field is refused', () => {
  assert.match(validateInput('read_file', { path: 'a', extra: 1 }), /extra/);
  assert.equal(validateInput('read_file', { path: 'a' }), null);
});

test('write asks first; declined leaves no file', async () => {
  approveAnswer = false;
  const r = await runTool('write_file', { path: 'b.txt', content: 'x' }, ctx);
  assert.equal(r.isError, true);
  await assert.rejects(fs.stat(f('b.txt')));
  assert.equal(approveCalls[0].kind, 'write');
  assert.match(approveCalls[0].detail, /\+x/);
});

test('auto mode writes without asking, creating folders', async () => {
  const r = await runTool('write_file', { path: 'd/e/c.txt', content: 'x' }, { ...ctx, auto: true });
  assert.equal(r.isError, false);
  assert.equal(await fs.readFile(f('d/e/c.txt'), 'utf8'), 'x');
  assert.equal(approveCalls.length, 0);
});

test('commands always ask, even in auto mode', async () => {
  await runTool('run_command', { command: 'echo hi' }, { ...ctx, auto: true });
  assert.equal(approveCalls[0].kind, 'command');
  assert.equal(approveCalls[0].detail, 'echo hi');
});

test('edit matches across CRLF and keeps CRLF', async () => {
  await fs.writeFile(f('f'), 'a\r\nb\r\n');
  const r = await runTool('edit_file', { path: 'f', old: 'a\nb', new: 'z' }, { ...ctx, auto: true });
  assert.equal(r.isError, false);
  assert.equal(await fs.readFile(f('f'), 'utf8'), 'z\r\n');
});

test('ambiguous edit is refused', async () => {
  await fs.writeFile(f('f'), 'x x');
  const r = await runTool('edit_file', { path: 'f', old: 'x', new: 'y' }, { ...ctx, auto: true });
  assert.equal(r.isError, true);
  assert.match(r.output, /2 matches/);
});

test('edit text not found is an error', async () => {
  await fs.writeFile(f('f'), 'abc');
  assert.match((await runTool('edit_file', { path: 'f', old: 'zzz', new: 'y' }, { ...ctx, auto: true })).output, /not found/);
});

test('huge output is cut with a note', async () => {
  await fs.writeFile(f('big'), 'a'.repeat(50_000));
  const r = await runTool('read_file', { path: 'big' }, ctx);
  assert.ok(r.output.length < MAX_OUTPUT + 200);
  assert.match(r.output, /cut at 30000 characters/);
});

test('command runs in the root and reports the exit code', async () => {
  const r = await runTool('run_command', { command: 'pwd' }, ctx);
  assert.equal(r.isError, false);
  assert.match(r.output, new RegExp(path.basename(root)));
  assert.match(r.output, /exit code 0/);
});

test('declined command does not run', async () => {
  approveAnswer = false;
  const r = await runTool('run_command', { command: 'echo nope > made.txt' }, ctx);
  assert.equal(r.isError, true);
  await assert.rejects(fs.stat(f('made.txt')));
});

test('list and search skip node_modules', async () => {
  await fs.mkdir(f('node_modules/x'), { recursive: true });
  await fs.writeFile(f('node_modules/x/i.js'), 'needle');
  await fs.mkdir(f('src'));
  await fs.writeFile(f('src/m.js'), 'one\nneedle here\n');
  const list = await runTool('list_files', {}, ctx);
  assert.match(list.output, /src\/m\.js/);
  assert.doesNotMatch(list.output, /node_modules\/x/);
  const s = await runTool('search', { pattern: 'needle' }, ctx);
  assert.match(s.output, /src\/m\.js:2: needle here/);
  assert.doesNotMatch(s.output, /node_modules/);
});

test('cancel returns quickly even when the command started a child process', async () => {
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 1500);
  const r = await runTool('run_command', { command: `node -e "setTimeout(()=>{},15000)"` }, { ...ctx, signal: ac.signal });
  assert.equal(r.isError, true);
  assert.match(r.output, /cancelled/);
  assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
});

test("the agent can't see or change Qythera's own settings folder (saved keys)", async () => {
  const priv = f('.qythera');
  await fs.mkdir(priv);
  await fs.writeFile(path.join(priv, 'config.json'), '{"keys":{"openai":"sk-secret"}}');
  const c = { ...ctx, privateDir: priv };
  assert.equal((await runTool('read_file', { path: '.qythera/config.json' }, c)).isError, true);
  assert.equal((await runTool('read_file', { path: '.QYTHERA/../.qythera/config.json' }, c)).isError, true);
  assert.doesNotMatch((await runTool('search', { pattern: 'sk-' }, c)).output, /sk-secret/);
  assert.doesNotMatch((await runTool('list_files', {}, c)).output, /qythera/);
  assert.equal((await runTool('write_file', { path: '.qythera/config.json', content: '{"auto":true}' }, { ...c, auto: true })).isError, true);
  assert.match(await fs.readFile(path.join(priv, 'config.json'), 'utf8'), /sk-secret/);
});
