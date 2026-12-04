// node --test web/admin.test.mjs   (a test password only; the real one lives as a hash in /etc/qvault/admin.env)
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handleAdmin, hashPassword } from './admin.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qadmin-'));
const usageFile = path.join(dir, 'usage.json');
const tokenFile = path.join(dir, 'token.json');
const CA = '0x' + '1f'.repeat(20), EOA = '0x' + '2e'.repeat(20);
// Robinhood Chain stand-in: only CA has contract code.
const getCode = async a => (a.toLowerCase() === CA ? '0x6080' : '0x');
fs.writeFileSync(usageFile, JSON.stringify({ day: new Date().toISOString().slice(0, 10), total: 7, byIp: { '1.1.1.1': 5, '2.2.2.2': 2 } }));
fs.mkdirSync(path.join(dir, 'release'));
fs.writeFileSync(path.join(dir, 'release/SHA256SUMS'), `${'ab'.repeat(32)}  qythera-windows.zip\n`);
fs.writeFileSync(path.join(dir, 'release/qythera-windows.zip'), 'zip');

let env, site, base;
const listen = s => new Promise(r => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
before(async () => {
  env = { ADMIN_PASSWORD_HASH: await hashPassword('correct horse 1'), ADMIN_SESSION_SECRET: 'x'.repeat(64), QYTHERA_SHARED_NVIDIA_KEY: 'k' };
  site = http.createServer((req, res) => handleAdmin(req, res, new URL(req.url, 'http://x').pathname, { env, usageFile, tokenFile, root: dir, getCode }));
  base = await listen(site);
});
after(() => site.close());

const login = (password, headers = {}) => fetch(base + '/admin/login', {
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'x-forwarded-for': '7.7.7.7', ...headers },
  body: new URLSearchParams({ password }),
});

test('without a session, /admin is the login form, never cached or indexed', async () => {
  const r = await fetch(base + '/admin');
  assert.equal(r.status, 200);
  assert.match(await r.text(), /type="password"/);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex');
  // With the site's no-referrer, browsers post the form with "Origin: null" and the login is refused.
  assert.equal(r.headers.get('referrer-policy'), 'same-origin');
});

test('a wrong password gets 401 and no cookie', async () => {
  const r = await login('wrong', { 'x-forwarded-for': '8.8.8.8' });
  assert.equal(r.status, 401);
  assert.equal(r.headers.get('set-cookie'), null);
});

test('the right password sets a locked-down cookie that opens the dashboard with real numbers', async () => {
  const r = await login('correct horse 1');
  assert.equal(r.status, 303);
  const cookie = r.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly/); assert.match(cookie, /Secure/); assert.match(cookie, /SameSite=Strict/); assert.match(cookie, /Path=\/admin/);
  const page = await (await fetch(base + '/admin', { headers: { cookie: cookie.split(';')[0] } })).text();
  assert.match(page, /7 of 200/);          // today's shared-key requests
  assert.match(page, /qythera-windows\.zip/);
  assert.match(page, /nvidia/);
  assert.doesNotMatch(page, /1\.1\.1\.1/); // visitor addresses stay off the page
});

test('a forged or tampered cookie is just the login form', async () => {
  const r = await fetch(base + '/admin', { headers: { cookie: `qa=${Date.now() + 1e6}.forged` } });
  assert.match(await r.text(), /type="password"/);
});

test('a login posted from another site is refused', async () => {
  assert.equal((await login('correct horse 1', { origin: 'https://evil.example' })).status, 403);
});

test('five failures from one address lock it out for a while, even with the right password', async () => {
  const h = { 'x-forwarded-for': '6.6.6.6' };
  for (let i = 0; i < 5; i++) assert.equal((await login('nope', h)).status, 401);
  assert.equal((await login('correct horse 1', h)).status, 429);
});

test('without a configured hash the admin is off', async () => {
  const s = http.createServer((req, res) => handleAdmin(req, res, '/admin', { env: {}, usageFile, root: dir }));
  const u = await listen(s);
  assert.equal((await fetch(u + '/admin')).status, 503);
  s.close();
});

const session = async () => (await login('correct horse 1', { 'x-forwarded-for': '5.5.5.5' })).headers.get('set-cookie').split(';')[0];
const setCa = (fields, cookie) => fetch(base + '/admin/ca', {
  method: 'POST', redirect: 'manual',
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, ...(cookie ? { cookie } : {}) },
  body: new URLSearchParams(fields),
});

test('the contract address can only be set when signed in', async () => {
  const r = await setCa({ ca: CA });
  assert.equal(r.status, 401);
  assert.equal(fs.existsSync(tokenFile), false);
});

test('a malformed address or one with no contract on chain is refused', async () => {
  const cookie = await session();
  let r = await setCa({ ca: '0x123' }, cookie);
  assert.equal(r.status, 400); assert.match(await r.text(), /0x and 40/);
  r = await setCa({ ca: EOA }, cookie);
  assert.equal(r.status, 400); assert.match(await r.text(), /no contract/);
  assert.equal(fs.existsSync(tokenFile), false);
});

test('a real contract address is published, shown on the dashboard, and can be removed', async () => {
  const cookie = await session();
  const r = await setCa({ ca: ` ${CA} ` }, cookie);
  assert.equal(r.status, 303);
  assert.equal(JSON.parse(fs.readFileSync(tokenFile, 'utf8')).ca, CA);
  assert.match(await (await fetch(base + '/admin', { headers: { cookie } })).text(), new RegExp(CA));
  assert.equal((await setCa({ remove: '1' }, cookie)).status, 303);
  assert.equal(fs.existsSync(tokenFile), false);
});
