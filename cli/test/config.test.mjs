import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { configDir, loadConfig, saveConfig, getKey } from '../src/config.mjs';

let dir;
before(async () => { dir = await fs.mkdtemp(path.join(os.tmpdir(), 'qcfg-')); });

test('config folder per OS', () => {
  assert.equal(configDir({ LOCALAPPDATA: 'C:\\L' }, 'win32'), path.win32.join('C:\\L', 'Qythera'));
  assert.equal(configDir({ HOME: '/h' }, 'linux'), '/h/.qythera');
  assert.equal(configDir({ HOME: '/Users/a' }, 'darwin'), '/Users/a/.qythera');
});

test('env var beats the saved key', () => {
  assert.equal(getKey('anthropic', { keys: { anthropic: 'file' } }, { ANTHROPIC_API_KEY: 'env' }), 'env');
});

test('saved key is used when no env var', () => {
  assert.equal(getKey('openrouter', { keys: { openrouter: 'file' } }, {}), 'file');
});

test('no key gives undefined', () => {
  assert.equal(getKey('nvidia', {}, {}), undefined);
});

test('save and load round trip, file is private', async () => {
  await saveConfig(dir, { keys: { openai: 'k' } });
  assert.deepEqual(await loadConfig(dir), { keys: { openai: 'k' } });
  if (process.platform !== 'win32') assert.equal((await fs.stat(path.join(dir, 'config.json'))).mode & 0o777, 0o600);
});

test('missing config is empty', async () => {
  assert.deepEqual(await loadConfig(path.join(dir, 'none')), {});
});
