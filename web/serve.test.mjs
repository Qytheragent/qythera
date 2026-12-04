// node --test web/serve.test.mjs — starts the real site server on a spare port.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = 18000 + Math.floor(Math.random() * 1000);
const base = `http://127.0.0.1:${port}`;
let server, state;

before(async () => {
  state = mkdtempSync(join(tmpdir(), 'qythera-serve-'));
  server = spawn(process.execPath, [fileURLToPath(new URL('./serve.mjs', import.meta.url)), String(port)], { env: { ...process.env, STATE_DIRECTORY: state }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => { server.stdout.once('data', ok); server.once('exit', fail); });
});
after(() => server.kill());

// The wallet keeps encrypted keys in the page: no other site may frame it (clickjacking).
for (const path of ['/', '/wallet', '/try', '/nope']) {
  test(`${path} can't be framed and isn't sniffed`, async () => {
    const r = await fetch(base + path);
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('content-security-policy'), "frame-ancestors 'none'");
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  });
}

// The token address set in /admin (state/token.json) shows in every page's navbar and on /tokenomics.
test('pages show the published contract address, and "Not launched" until there is one', async () => {
  const ca = '0x' + 'aB'.repeat(20);
  let page = await (await fetch(base + '/tokenomics')).text();
  assert.doesNotMatch(page, /class="has-ca"|__CA/);
  writeFileSync(join(state, 'token.json'), JSON.stringify({ ca }));
  for (const path of ['/tokenomics', '/', '/docs', '/nope']) {
    page = await (await fetch(base + path)).text();
    assert.match(page, /<html lang="en" class="has-ca"/, path);
    assert.match(page, new RegExp(`data-copy="${ca}"`), path);
    assert.doesNotMatch(page, /__CA/, path);
  }
  writeFileSync(join(state, 'token.json'), JSON.stringify({ ca: 'javascript:alert(1)' }));
  assert.doesNotMatch(await (await fetch(base + '/')).text(), /class="has-ca"|javascript:/);
  rmSync(join(state, 'token.json'));
});

// Menu labels people type as URLs: "Playground" and "Guide".
test('/playground and /guide lead to their pages', async () => {
  for (const [from, to] of [['/playground', '/try'], ['/guide', '/docs']]) {
    const r = await fetch(base + from, { redirect: 'manual' });
    assert.equal(r.status, 301); assert.equal(r.headers.get('location'), to);
  }
});
