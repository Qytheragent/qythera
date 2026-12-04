// Local server with clean URLs (no .html):  node web/serve.mjs [port]
//   /         landing page        /wallet   the wallet app
//   /docs     guide        /try  playground   /benchmark  gas and speed   /release/<file>  downloads
//   /terms, /privacy, /refunds   legal pages   /tokenomics  proposed $QYTH; anything else gets web/404.html
//   /install.sh, /install.ps1     one-line installers, pointed at this server
//   /api/ai/<provider>/...        the shared model key for the qythera agent (web/shared-ai.mjs)
//   /admin                        the owner's dashboard, behind a password (web/admin.mjs)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, extname } from 'node:path';
import { setDefaultResultOrder } from 'node:dns';
import { handleShared } from './shared-ai.mjs';
import { handleAdmin, readCa } from './admin.mjs';

// The VPS's IPv6 route to Google sometimes times out (10 s, then a 502 for the shared key); IPv4 answers in ~0.2 s.
setDefaultResultOrder('ipv4first');

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.argv[2] ?? 8417);
// systemd's StateDirectory= on the VPS; a data/ folder next to the site when run by hand.
const stateDir = process.env.STATE_DIRECTORY ?? join(root, 'data');
const usageFile = join(stateDir, 'shared-usage.json');
// The QYTH contract address, set in /admin; pages show it in the navbar and on /tokenomics, or "Not launched".
const tokenFile = join(stateDir, 'token.json');
const fill = (html, req) => {
  const ca = readCa(tokenFile);
  return html.replaceAll('__BASE__', `${req.headers['x-forwarded-proto'] ?? 'http'}://${req.headers.host}`)
    .replace('<html lang="en"', ca ? '<html lang="en" class="has-ca"' : '<html lang="en"')
    .replaceAll('__CA_SHORT__', ca && `${ca.slice(0, 6)}…${ca.slice(-4)}`).replaceAll('__CA__', ca);
};
const pages = {
  '/': 'web/index.html',
  '/wallet': 'wallet/dist/Qythera.html',
  '/docs': 'web/docs.html',
  '/try': 'wallet/dist/try.html',
  '/benchmark': 'wallet/dist/bench.html',
  '/terms': 'web/terms.html',
  '/privacy': 'web/privacy.html',
  '/refunds': 'web/refunds.html',
  '/tokenomics': 'web/tokenomics.html',
  '/sky.svg': 'web/sky.svg',
  '/install.sh': 'web/install.sh',
  '/install.ps1': 'web/install.ps1',
  '/favicon.svg': 'web/favicon.svg',
  '/favicon.ico': 'web/favicon.ico',
  '/apple-touch-icon.png': 'web/apple-touch-icon.png',
  '/og.jpg': 'web/og.jpg',
};
const types = {
  '.html': 'text/html; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml',
  '.sh': 'text/plain; charset=utf-8', '.ps1': 'text/plain; charset=utf-8', '': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.zip': 'application/zip', '.gz': 'application/gzip', '.dmg': 'application/x-apple-diskimage',
};

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.replace(/(.)\/$/, '$1');
  // The wallet keeps encrypted keys in the page: no other site may frame it (clickjacking).
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "frame-ancestors 'none'");
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  if (path.startsWith('/api/ai/')) {
    handleShared(req, res, path.slice('/api/ai'.length), { usageFile }).catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.destroy(); });
    return;
  }
  if (path === '/admin' || path.startsWith('/admin/')) {
    handleAdmin(req, res, path, { usageFile, tokenFile, root }).catch(() => { if (!res.headersSent) res.writeHead(500).end(); else res.destroy(); });
    return;
  }
  // Old .html addresses move to their clean URL.
  const clean = { '/deploy': '/docs#source', '/web/docs.html': '/docs', '/web/index.html': '/', '/web/': '/', '/index.html': '/', '/wallet/dist/QVault.html': '/wallet', '/wallet/dist/Qythera.html': '/wallet', '/playground': '/try', '/guide': '/docs' }[path];
  if (clean) { res.writeHead(301, { location: clean }).end(); return; }
  // Only names, never paths, from the release folder.
  const file = pages[path] ?? (/^\/release\/[\w.-]+$/.test(path) && !path.includes('..') ? path.slice(1) : null);
  try {
    if (!file) throw 0;
    // Agent executables have no extension on macOS/Linux: serve them as downloads, not text. SHA256SUMS stays text.
    const binary = file.startsWith('release/qythera-agent-');
    const headers = { 'content-type': binary ? 'application/octet-stream' : types[extname(file)] ?? 'application/octet-stream' };
    if (file.startsWith('release/') && (extname(file) || binary)) headers['content-disposition'] = `attachment; filename="${file.slice(8)}"`;
    if (file.startsWith('release/')) {
      // Streamed from disk (the agent files are ~100 MB each), with byte ranges so downloads can resume.
      const size = (await stat(join(root, file))).size;
      headers['accept-ranges'] = 'bytes';
      let start = 0, end = size - 1, status = 200;
      const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
      if (r) {
        start = r[1] ? Number(r[1]) : size - Number(r[2]);
        end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
        if (!(r[1] || r[2]) || start < 0 || start > end) { res.writeHead(416, { 'content-range': `bytes */${size}` }).end(); return; }
        status = 206;
        headers['content-range'] = `bytes ${start}-${end}/${size}`;
      }
      headers['content-length'] = end - start + 1;
      res.writeHead(status, headers);
      if (req.method === 'HEAD') { res.end(); return; }
      createReadStream(join(root, file), { start, end }).on('error', () => res.destroy()).pipe(res);
      return;
    }
    let body = await readFile(join(root, file));
    // The installers download from wherever they were fetched; pages' share-preview tags need this absolute origin too.
    // Behind Caddy on the VPS the public scheme arrives as x-forwarded-proto; only Caddy can reach this port there.
    if (file.startsWith('web/install.') || file.endsWith('.html')) body = fill(body.toString(), req);
    res.writeHead(200, headers).end(body);
  } catch {
    const page = await readFile(join(root, 'web/404.html'), 'utf8').catch(() => 'Not found');
    res.writeHead(404, { 'content-type': page === 'Not found' ? 'text/plain; charset=utf-8' : 'text/html; charset=utf-8' })
      .end(fill(page, req));
  }
}).listen(port, '127.0.0.1', () => console.log(`Qythera on http://localhost:${port}  (/  /wallet  /docs)`));
