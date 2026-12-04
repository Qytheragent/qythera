// /admin: the site owner's view of the server. One password, kept only as a scrypt hash in ADMIN_PASSWORD_HASH
// (on the VPS: /etc/qvault/admin.env, root-only). Sessions are a signed expiry in an HttpOnly cookie.
// Make a hash:  ADMIN_PW='...' node web/admin.mjs hash   (prints the two lines for admin.env)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { SHARED, LIMITS } from './shared-ai.mjs';

const scrypt = promisify(crypto.scrypt);
const N = 2 ** 15, R = 8, P = 1, maxmem = 64 * 1024 * 1024;
const SESSION_MS = 12 * 3600_000, MAX_FAILS = 5, LOCK_MS = 15 * 60_000;
// Same as MAINNET in wallet/src/core.js (that file isn't deployed with the site).
export const RPC = 'https://rpc.mainnet.chain.robinhood.com', EXPLORER = 'https://robinhoodchain.blockscout.com';
const isAddress = a => /^0x[0-9a-fA-F]{40}$/.test(a);
async function rpcGetCode(addr) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getCode', params: [addr, 'latest'] }) });
  const j = await r.json();
  if (typeof j.result !== 'string') throw new Error('bad rpc reply');
  return j.result;
}
/** The published QYTH contract address, or '' (serve.mjs reads the same file for every page). */
export function readCa(tokenFile) {
  try { const { ca } = JSON.parse(fs.readFileSync(tokenFile, 'utf8')); return isAddress(ca) ? ca : ''; } catch { return ''; }
}
const fails = new Map(); // ip -> { n, until }; shortcut: in memory, resets on restart, fine for one server

export async function hashPassword(pw, salt = crypto.randomBytes(16)) {
  const h = await scrypt(pw, salt, 32, { N, r: R, p: P, maxmem });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${h.toString('base64')}`;
}

async function checkPassword(pw, stored) {
  const [kind, n, r, p, salt, hash] = String(stored).split('$');
  if (kind !== 'scrypt' || !hash) return false;
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), want.length, { N: +n, r: +r, p: +p, maxmem });
  return crypto.timingSafeEqual(got, want);
}

const sign = (secret, exp) => crypto.createHmac('sha256', secret).update(`admin:${exp}`).digest('base64url');
function validSession(req, secret) {
  const m = /(?:^|;\s*)qa=(\d+)\.([\w-]+)/.exec(req.headers.cookie ?? '');
  if (!m || +m[1] < Date.now()) return false;
  const a = Buffer.from(m[2]), b = Buffer.from(sign(secret, m[1]));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title} · Qythera admin</title>
<style>:root{--paper:#F6F2EA;--card:#FBF9F4;--ink:#1B1713;--muted:#6F675D;--rule:#E2DACC;--ember:#D9542A}*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.55 "Instrument Sans",system-ui,sans-serif}
main{max-width:880px;margin:0 auto;padding:56px 24px}h1{font-size:28px;font-weight:600;letter-spacing:-.02em;margin:0 0 4px}h2{font-size:17px;margin:36px 0 12px}
.card{background:var(--card);border:1px solid var(--rule);border-radius:12px;padding:20px}.muted{color:var(--muted)}
form.login{max-width:360px;margin:12vh auto 0}label{display:block;font-weight:500;margin:20px 0 6px}
input{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--rule);border-radius:8px;background:#fff}
button{font:500 15px inherit;font-family:inherit;margin-top:14px;padding:10px 16px;border:0;border-radius:8px;background:var(--ink);color:#fff;cursor:pointer}
.row{display:flex;gap:8px;margin-top:14px}.row input{flex:1;font-family:"IBM Plex Mono",ui-monospace,monospace}.row button{margin:0}.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
button.ghost{background:none;color:var(--ink);border:1px solid var(--rule);margin:0}.err{color:#B23A15;margin:10px 0 0}
.stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}.stats b{display:block;font-size:26px;font-weight:600}
table{width:100%;border-collapse:collapse}td,th{text-align:left;padding:9px 8px;border-bottom:1px solid var(--rule);vertical-align:top}th{font-weight:500;color:var(--muted);font-size:13px}
code{font:13px "IBM Plex Mono",ui-monospace,monospace;word-break:break-all}.top{display:flex;justify-content:space-between;align-items:center;gap:12px}
:focus-visible{outline:2px solid var(--ember);outline-offset:2px}</style></head><body><main>${body}</main></body></html>`;

const loginPage = error => page('Sign in', `<form class="login card" method="post" action="/admin/login">
<h1>Qythera admin</h1><p class="muted">For the site owner.</p>
<label for="pw">Password</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
${error ? `<p class="err" role="alert">${esc(error)}</p>` : ''}<button>Sign in</button></form>`);

function dashboard({ env, usageFile, tokenFile, root }, msg = '') {
  const day = new Date().toISOString().slice(0, 10);
  let u = { total: 0, byIp: {} };
  try { const f = JSON.parse(fs.readFileSync(usageFile, 'utf8')); if (f.day === day) u = f; } catch {}
  const visitors = Object.values(u.byIp);
  const capped = visitors.filter(n => n >= LIMITS.perIp).length;
  let sums = [];
  try { sums = fs.readFileSync(path.join(root, 'release/SHA256SUMS'), 'utf8').trim().split('\n').map(l => l.split(/\s+/)); } catch {}
  const rows = sums.map(([sha, name]) => {
    let st = null; try { st = fs.statSync(path.join(root, 'release', name)); } catch {}
    return `<tr><td>${esc(name)}</td><td>${st ? (st.size / 1048576).toFixed(1) + ' MB' : 'missing'}</td><td>${st ? st.mtime.toISOString().slice(0, 16).replace('T', ' ') : ''}</td><td><code>${esc(sha)}</code></td></tr>`;
  }).join('');
  const providers = Object.entries(SHARED).map(([id, p]) => `<tr><td>${id}</td><td>${env[p.keyEnv] ? 'Set up' : 'No key'}</td><td><code>${esc(p.model)}</code></td></tr>`).join('');
  const up = process.uptime();
  return page('Dashboard', `<div class="top"><div><h1>Qythera admin</h1><p class="muted">${day} (UTC) · server up ${Math.floor(up / 3600)} h ${Math.floor(up % 3600 / 60)} min · Node ${process.version}</p></div>
<form method="post" action="/admin/logout"><button class="ghost">Sign out</button></form></div>
<h2>QYTH contract</h2><div class="card">${(ca => ca
  ? `<p>Live on every page: <code>${ca}</code> · <a href="${EXPLORER}/token/${ca}" target="_blank" rel="noopener">Blockscout</a></p>`
  : '<p class="muted">None published. The site says the token is not launched.</p>')(readCa(tokenFile))}
${msg ? `<p class="err" role="alert">${esc(msg)}</p>` : ''}
<form class="row" method="post" action="/admin/ca"><label for="ca" class="sr">Contract address</label><input id="ca" name="ca" placeholder="0x…" autocomplete="off" spellcheck="false" required><button>Publish</button></form>
<form method="post" action="/admin/ca"><input type="hidden" name="remove" value="1"><button class="ghost" style="margin-top:10px">Remove</button></form>
<p class="muted">It must be a contract on Robinhood Chain mainnet (chain 4663); that's checked on chain before it goes live. It shows in every page's navbar and in the bar on /tokenomics.</p></div>
<h2>Shared key today</h2><div class="stats">
<div class="card"><b>${u.total} of ${LIMITS.total}</b><span class="muted">requests for everyone</span></div>
<div class="card"><b>${visitors.length}</b><span class="muted">visitors used it</span></div>
<div class="card"><b>${capped}</b><span class="muted">reached their ${LIMITS.perIp} a day</span></div></div>
<h2>Shared providers</h2><div class="card"><table><tr><th>Provider</th><th>Key</th><th>Model</th></tr>${providers}</table></div>
<h2>Downloads on this server</h2><div class="card"><table><tr><th>File</th><th>Size</th><th>Built (UTC)</th><th>SHA-256</th></tr>${rows || '<tr><td colspan="4" class="muted">No SHA256SUMS found.</td></tr>'}</table></div>`);
}

/** Handles /admin, /admin/login and /admin/logout. */
export async function handleAdmin(req, res, path_, { env = process.env, usageFile, tokenFile, root, getCode = rpcGetCode }) {
  // same-origin, not the site's no-referrer: under no-referrer browsers post the login form with "Origin: null".
  const headers = { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', 'referrer-policy': 'same-origin',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; font-src https://fonts.gstatic.com; form-action 'self'; frame-ancestors 'none'" };
  const send = (status, body, extra = {}) => res.writeHead(status, { ...headers, ...extra }).end(body);
  const secret = env.ADMIN_SESSION_SECRET;
  if (!env.ADMIN_PASSWORD_HASH || !secret || secret.length < 32) return send(503, page('Off', '<h1>Admin is not set up on this server.</h1>'));

  if (req.method === 'POST') {
    const origin = req.headers.origin;
    if (origin && origin !== `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host}`) return send(403, page('Refused', '<h1>Refused.</h1>'));
    if (path_ === '/admin/logout') return send(303, '', { location: '/admin', 'set-cookie': 'qa=; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=0' });
    const readForm = async () => { let b = ''; for await (const c of req) { b += c; if (b.length > 4096) return null; } return new URLSearchParams(b); };
    if (path_ === '/admin/ca') {
      if (!validSession(req, secret)) return send(401, loginPage('Sign in first.'));
      const form = await readForm();
      const opts = { env, usageFile, tokenFile, root };
      if (!form) return send(413, dashboard(opts, 'That request was too large.'));
      if (form.get('remove')) { fs.rmSync(tokenFile, { force: true }); return send(303, '', { location: '/admin' }); }
      const ca = (form.get('ca') ?? '').trim();
      if (!isAddress(ca)) return send(400, dashboard(opts, 'A contract address is 0x and 40 hex characters.'));
      let code;
      try { code = await getCode(ca); } catch { return send(502, dashboard(opts, "Couldn't reach Robinhood Chain to check the address. Try again.")); }
      if (!code || code === '0x') return send(400, dashboard(opts, `There's no contract at ${ca} on Robinhood Chain mainnet. Check the address.`));
      fs.mkdirSync(path.dirname(tokenFile), { recursive: true });
      fs.writeFileSync(tokenFile + '.tmp', JSON.stringify({ ca, chainId: 4663, setAt: new Date().toISOString() }));
      fs.renameSync(tokenFile + '.tmp', tokenFile);
      return send(303, '', { location: '/admin' });
    }
    if (path_ !== '/admin/login') return send(404, page('Not found', '<h1>Not found.</h1>'));
    // Caddy appends the real visitor address last.
    const ip = String(req.headers['x-forwarded-for'] ?? req.socket.remoteAddress).split(',').pop().trim();
    const f = fails.get(ip);
    if (f && f.until > Date.now() && f.n >= MAX_FAILS) return send(429, loginPage('Too many wrong passwords. Try again in 15 minutes.'));
    const form = await readForm();
    if (!form) return send(413, loginPage('That request was too large.'));
    if (await checkPassword(form.get('password') ?? '', env.ADMIN_PASSWORD_HASH)) {
      fails.delete(ip);
      const exp = Date.now() + SESSION_MS;
      return send(303, '', { location: '/admin', 'set-cookie': `qa=${exp}.${sign(secret, exp)}; HttpOnly; Secure; SameSite=Strict; Path=/admin; Max-Age=${SESSION_MS / 1000}` });
    }
    fails.set(ip, { n: f && f.until > Date.now() ? f.n + 1 : 1, until: Date.now() + LOCK_MS });
    return send(401, loginPage('That password is wrong.'));
  }
  if (path_ !== '/admin') return send(303, '', { location: '/admin' });
  return send(200, validSession(req, secret) ? dashboard({ env, usageFile, tokenFile, root }) : loginPage());
}

if (process.argv[2] === 'hash') {
  if (!process.env.ADMIN_PW || process.env.ADMIN_PW.length < 10) { console.error('Set ADMIN_PW (10+ characters).'); process.exit(1); }
  console.log(`ADMIN_PASSWORD_HASH=${await hashPassword(process.env.ADMIN_PW)}\nADMIN_SESSION_SECRET=${crypto.randomBytes(32).toString('hex')}`);
}
