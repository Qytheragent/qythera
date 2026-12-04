import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveInRoot } from '../src/paths.mjs';

let root, realRoot, outside;
before(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'qroot-'));
  realRoot = await fs.realpath(root);
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'qout-'));
});

test('relative path inside the root', async () => {
  assert.equal(await resolveInRoot(root, 'a/b.txt'), path.join(realRoot, 'a', 'b.txt'));
});
test('dotdot is refused', async () => {
  await assert.rejects(resolveInRoot(root, '../x'), /outside the project folder/);
});
test('absolute path outside is refused', async () => {
  await assert.rejects(resolveInRoot(root, path.join(outside, 'x')), /outside the project folder/);
});
test('absolute path inside is allowed', async () => {
  assert.equal(await resolveInRoot(root, path.join(root, 'c.txt')), path.join(realRoot, 'c.txt'));
});
test('symlink or junction pointing outside is refused', async () => {
  await fs.symlink(outside, path.join(root, 'ln'), 'junction');
  await assert.rejects(resolveInRoot(root, 'ln/x'), /outside the project folder/);
});
test('new file in new folders resolves inside', async () => {
  assert.equal(await resolveInRoot(root, 'n/m/f.js'), path.join(realRoot, 'n', 'm', 'f.js'));
});
test('the root itself is allowed', async () => {
  assert.equal(await resolveInRoot(root, '.'), realRoot);
});
test('windows: other drive refused, root case ignored', { skip: process.platform !== 'win32' }, async () => {
  await assert.rejects(resolveInRoot(root, 'Z:\\x'), /outside the project folder/);
  assert.equal(await resolveInRoot(root.toUpperCase(), 'a'), path.join(realRoot, 'a'));
});
