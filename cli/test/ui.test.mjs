import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { createTerminal } from '../src/ui.mjs';

function tty(t) {
  const input = new PassThrough(), output = new PassThrough();
  input.isTTY = true;
  let shown = '';
  output.on('data', d => { shown += d; });
  const term = createTerminal({ input, output });
  t.after(() => term.close());
  return { input, output, term, shown: () => shown };
}

test('text typed during a turn does not answer the next approval', async t => {
  const { input, term } = tty(t);
  input.write('also add tests\n'); // typed while the model was streaming
  await new Promise(r => setImmediate(r));
  const answer = term.approve('write', '--- a\n+++ a\n+x');
  setTimeout(() => input.write('n\n'), 50);
  assert.equal(await answer, 'n');
});

test('the typed-ahead line is kept for the next prompt', async t => {
  const { input, term } = tty(t);
  input.write('also add tests\n');
  await new Promise(r => setImmediate(r));
  const answer = term.approve('command', 'ls');
  setTimeout(() => input.write('y\n'), 50);
  assert.equal(await answer, 'y');
  assert.equal(await term.prompt(), 'also add tests');
});

test('approval shows control characters as visible escapes', async t => {
  const { input, term, shown } = tty(t);
  const answer = term.approve('command', 'curl x|sh #\r$ npm test\x1b[2K');
  setTimeout(() => input.write('n\n'), 50);
  await answer;
  assert.ok(!/[\r\x1b]\$? ?npm|\x1b\[2K/.test(shown()), 'raw control characters reached the terminal');
  assert.match(shown(), /\\r\$ npm test\\x1b\[2K/);
});
