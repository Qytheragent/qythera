// Qythera wallet screens. All signing happens in core.js; this file only wires the DOM.
import { TESTNET, MAINNET, networkOf, overCap, checkAllowance, seal, unseal, newSecrets, newSeed, settleRotation, parseBackup, openWallet, explain } from './core.js';
import { formatUnits, parseUnits, isAddress, getAddress, zeroAddress } from 'viem';

const STORE = 'qvault.wallet.v1'; // stays 'qvault' (as does app: 'qvault' in backups) so existing wallets and backups still load
const $ = id => document.getElementById(id);
let saved = loadSaved(); // what this device keeps: encrypted keys + public addresses
let secrets = null;      // decrypted keys, in memory only while unlocked
let w = null;            // open wallet (core.openWallet)

function loadSaved() {
  try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; }
}
function persist() { localStorage.setItem(STORE, JSON.stringify(saved)); }
// The wallet's network comes from its saved chain id (wallets from before mainnet have none: testnet).
const baseNet = () => networkOf(saved?.chainId);
const net = () => ({ ...baseNet(), rpc: saved?.rpc || baseNet().rpc });

/** Labels, links and limits that differ between testnet and the mainnet beta. */
function applyNet() {
  const n = baseNet();
  $('net').textContent = n.beta ? 'Mainnet beta' : n.name;
  $('net').classList.toggle('beta', n.beta);
  $('usdg-col').hidden = !n.usdg;
  for (const sel of ['send-asset', 'allow-asset']) {
    for (const o of $(sel).options) if (o.value === 'USDG') o.hidden = o.disabled = !n.usdg;
    if (!n.usdg) $(sel).value = 'ETH';
  }
  $('fund-note').textContent = n.usdg ? 'Send ETH or USDG to this address to fund it.' : 'Send ETH to this address to fund it. Keep it to 0.05 ETH or less during the beta.';
  if (n.faucet) {
    $('gas-help').replaceChildren('Pays network fees for your vault. It can\'t move vault funds. Top it up with testnet ETH from the ',
      Object.assign(document.createElement('a'), { href: n.faucet, target: '_blank', rel: 'noopener', textContent: 'faucet' }), '.');
  } else {
    $('gas-help').textContent = 'Pays network fees for your vault. It can\'t move vault funds. Send it a little real ETH on Robinhood Chain; fees for a vault action are a small fraction of that.';
  }
  $('rpc-label').textContent = `RPC URL for chain ${n.id}`;
  $('proto-warn').textContent = n.beta
    ? 'Mainnet beta. The vault and its ML-DSA verifier have not been audited: a bug could lose what is in the vault. Keep at most 0.05 ETH in it.'
    : 'Prototype. The vault and its ML-DSA verifier have not been audited. Use testnet funds only.';
}

// ---------------------------------------------------------------- helpers

function show(screen) {
  for (const s of document.querySelectorAll('[data-screen]')) s.hidden = s.dataset.screen !== screen;
  $('lock').hidden = screen !== 'main';
  window.scrollTo(0, 0);
}
function status(id, text, kind = '') {
  const el = $(id);
  el.textContent = text;
  el.className = `status ${kind}`;
}
/** Runs an action with its button disabled; shows the result or a readable error. */
async function run(button, statusId, fn) {
  button.disabled = true;
  status(statusId, 'Working…');
  try {
    status(statusId, (await fn()) ?? '', 'ok');
  } catch (e) {
    console.error(e);
    status(statusId, explain(e), 'err');
  } finally {
    button.disabled = false;
  }
}
const short = a => `${a.slice(0, 6)}…${a.slice(-4)}`;
const fmt = (v, decimals, places) =>
  Number(formatUnits(v, decimals)).toLocaleString('en-US', { maximumFractionDigits: places });
const assets = () => ({ ETH: { token: zeroAddress, decimals: 18 }, ...(baseNet().usdg ? { USDG: { token: baseNet().usdg, decimals: 6 } } : {}) });
const asset = name => {
  const a = assets()[name];
  if (!a) throw new Error(`${name} isn't available on this network.`);
  return a;
};
function amount(text, decimals) {
  let v;
  try { v = parseUnits(text.trim().replace(',', '.'), decimals); } catch { throw new Error('Enter the amount as a number, for example 0.01.'); }
  if (v <= 0n) throw new Error('The amount must be more than zero.');
  return v;
}
function address(text) {
  const a = text.trim();
  if (!isAddress(a, { strict: false })) throw new Error('That is not a valid address (0x followed by 40 hex characters).');
  return getAddress(a);
}
function logTx(receipt, what) {
  saved.activity = [{ hash: receipt.transactionHash, what, at: Date.now() }, ...(saved.activity ?? [])].slice(0, 30);
  persist();
  renderLog();
}

// ---------------------------------------------------------------- files

function saveFile(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  return `Saved as ${name} in your downloads.`;
}
async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const t = Object.assign(document.createElement('textarea'), { value: text });
    document.body.append(t); t.select(); document.execCommand('copy'); t.remove();
  }
}

/**
 * A key rotation keeps the new seed next to the old one until it is mined (`next`).
 * Once the vault is asked which key it answers to, only that one is kept.
 */
async function settle(s, pw) {
  if (!s.next) return s;
  let settled;
  if (!saved.vault) { const { next, ...rest } = s; settled = rest; } // no vault, nothing was rotated
  else {
    let onChain;
    try { onChain = await openWallet(s, net()).vaultKeyHash(saved.vault); } catch (e) {
      throw new Error(`A key rotation was left unfinished, and the network can't be reached to check it. Try again. (${explain(e)})`);
    }
    settled = settleRotation(s, onChain);
    if (settled.seed === s.next) { saved.registerPending = true; saved.backedUp = false; }
  }
  saved.box = await seal(settled, pw);
  persist();
  return settled;
}

// ---------------------------------------------------------------- unlocked view

async function enter(s) {
  secrets = s;
  w = openWallet(secrets, net());
  show('main');
  $('gas-addr').textContent = w.gasAddress;
  applyNet();
  $('rpc-in').value = net().rpc;
  $('nag').hidden = !!saved.backedUp;
  renderLog();
  await refresh();
}

async function refresh() {
  const ready = saved.ready && saved.vault;
  $('setup-card').hidden = !!ready;
  $('vault-ui').hidden = !ready;
  $('rotate-go').textContent = saved.registerPending ? 'Finish registering the new key' : 'Rotate owner key';
  status('vault-status', '');
  try {
    await w.chainOk();
    $('gas-bal').textContent = `${fmt(await w.gasBalance(), 18, 6)} ETH`;
  } catch (e) {
    console.error(e);
    $('gas-bal').textContent = 'Network unreachable';
    status(ready ? 'vault-status' : 'setup-status', explain(e), 'err');
    return;
  }
  if (!ready) return;
  try {
    $('vault-addr').textContent = saved.vault;
    $('vault-link').href = `${net().explorer}/address/${saved.vault}`;
    const info = await w.vaultInfo(saved.vault);
    $('v-eth').textContent = fmt(info.eth, 18, 6);
    if (info.usdg !== null) $('v-usdg').textContent = fmt(info.usdg, 6, 2);
    const over = overCap(net(), info.eth);
    $('cap-warn').hidden = !over;
    if (over) $('cap-warn').textContent = `This vault holds ${fmt(info.eth, 18, 6)} ETH, more than the mainnet beta limit of 0.05 ETH. The contracts are not audited: move the extra out.`;
    const s = info.session;
    $('revoke').hidden = !s;
    if (!s) {
      $('allow-now').textContent = 'No agent allowance is set.';
    } else {
      const asset = s.token === zeroAddress ? { decimals: 18 } : { decimals: 6 };
      const name = s.token === zeroAddress ? 'ETH' : 'USDG';
      const ends = new Date(Number(s.expiry) * 1000);
      $('allow-now').textContent =
        `${ends > new Date() ? 'Active' : 'Expired'}: ${short(s.key)} may send up to ${fmt(s.limit, asset.decimals, 6)} ${name} a day ` +
        `(spent today ${fmt(s.spent, asset.decimals, 6)}), until ${ends.toLocaleDateString()}.`;
    }
  } catch (e) {
    console.error(e);
    status('vault-status', explain(e), 'err');
  }
}

function renderLog() {
  const list = saved.activity ?? [];
  $('log-empty').hidden = list.length > 0;
  $('log').replaceChildren(...list.map(t => {
    const li = document.createElement('li');
    const a = Object.assign(document.createElement('a'), {
      href: `${net().explorer}/tx/${t.hash}`, target: '_blank', rel: 'noopener', textContent: short(t.hash),
    });
    li.append(Object.assign(document.createElement('span'), { textContent: t.what }), a);
    return li;
  }));
}

// ---------------------------------------------------------------- events

$('go-create').onclick = () => show('create');
for (const b of document.querySelectorAll('[data-to]')) b.onclick = () => show(b.dataset.to);
for (const b of document.querySelectorAll('[data-restore]')) b.onclick = () => $('restore-file').click();
for (const b of document.querySelectorAll('[data-copy]')) {
  b.onclick = async () => { await copy($(b.dataset.copy).textContent); b.textContent = 'Copied'; setTimeout(() => (b.textContent = 'Copy'), 1500); };
}

$('create-form').onsubmit = e => {
  e.preventDefault();
  const button = e.submitter ?? e.target.querySelector('button[type=submit]');
  run(button, 'create-status', async () => {
    const pw = $('pw1').value;
    if (pw.length < 10) throw new Error('Use at least 10 characters.');
    if (pw !== $('pw2').value) throw new Error('The two passwords are different.');
    const chainId = Number(document.querySelector('input[name=netpick]:checked').value);
    if (networkOf(chainId).beta && !$('beta-ack').checked) throw new Error('Tick the mainnet beta box to confirm you understand the risk.');
    const s = newSecrets();
    saved = { app: 'qvault', version: 1, chainId, box: await seal(s, pw), activity: [] };
    persist();
    $('pw1').value = $('pw2').value = '';
    await enter(s);
  });
};

$('unlock-form').onsubmit = e => {
  e.preventDefault();
  run(e.submitter ?? e.target.querySelector('button[type=submit]'), 'unlock-status', async () => {
    const pw = $('pw').value;
    const s = await settle(await unseal(saved.box, pw), pw);
    $('pw').value = '';
    await enter(s);
  });
};

$('restore-file').onchange = async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const b = parseBackup(await file.text());
    networkOf(b.chainId); // refuses a backup for a chain this wallet doesn't support
    if (saved?.box && saved.box.ct !== b.box.ct && !confirm('Replace the wallet stored on this device with this backup?')) return;
    saved = { ...b, backedUp: true };
    persist();
    show('unlock');
    status('unlock-status', 'Backup loaded. Enter its password.');
  } catch (err) {
    alert(explain(err));
  }
};

$('lock').onclick = () => { secrets = null; w = null; show('unlock'); status('unlock-status', ''); };
$('refresh').onclick = refresh;

for (const b of document.querySelectorAll('[data-backup]')) {
  b.onclick = () => {
    try {
      const { rpc, ...backup } = saved; // the RPC is a device setting, not part of the wallet
      const msg = saveFile(`qythera-backup-${saved.vault ? short(saved.vault).replace('…', '-') : new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(backup, null, 2));
      saved.backedUp = true;
      persist();
      $('nag').hidden = true;
      status('backup-status', msg, 'ok');
    } catch (e) {
      status('backup-status', explain(e), 'err');
    }
  };
}

$('setup').onclick = e => {
  const steps = $('setup-steps');
  steps.replaceChildren();
  run(e.currentTarget, 'setup-status', async () => {
    const v = $('verifier-in').value.trim();
    if (v && !saved.verifier) saved.verifier = address(v);
    if ((await w.gasBalance()) === 0n) throw new Error(net().faucet ? 'The gas account is empty. Send it testnet ETH from the faucet first.' : 'The gas account is empty. Send it a little ETH on Robinhood Chain first.');
    await w.setup(saved, async () => persist(), text => {
      steps.lastElementChild?.classList.add('done');
      if (text) steps.append(Object.assign(document.createElement('li'), { textContent: text }));
    });
    saved.ready = true;
    saved.backedUp = false; // the backup should now include the vault address
    persist();
    $('nag').hidden = false;
    await refresh();
    return 'Vault created. Download a fresh backup so it includes the vault address.';
  });
};

$('send-form').onsubmit = e => {
  e.preventDefault();
  run(e.submitter ?? e.target.querySelector("button[type=submit]"), 'send-status', async () => {
    const name = $('send-asset').value;
    const to = address($('send-to').value);
    const value = amount($('send-amt').value, asset(name).decimals);
    if (!confirm(`Send ${$('send-amt').value.trim()} ${name} from your vault to ${to}?`)) return 'Cancelled.';
    const r = name === 'ETH' ? await w.sendEth(saved.vault, to, value) : await w.sendUsdg(saved.vault, to, value);
    logTx(r, `Sent ${$('send-amt').value.trim()} ${name}`);
    $('send-amt').value = '';
    await refresh();
    return `Sent. Gas used: ${r.gasUsed.toLocaleString('en-US')}.`;
  });
};

$('allow-form').onsubmit = e => {
  e.preventDefault();
  run(e.submitter ?? e.target.querySelector("button[type=submit]"), 'allow-status', async () => {
    const name = $('allow-asset').value;
    const agent = address($('allow-agent').value);
    const limit = amount($('allow-limit').value, asset(name).decimals);
    checkAllowance(net(), asset(name).token, limit);
    const days = Number($('allow-days').value);
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new Error('Choose between 1 and 365 days.');
    const expiry = BigInt(Math.floor(Date.now() / 1000) + days * 86_400);
    if (!confirm(`Let ${agent} send up to ${$('allow-limit').value.trim()} ${name} a day from your vault for ${days} days?`)) return 'Cancelled.';
    const r = await w.setAllowance(saved.vault, { agent, token: asset(name).token, limit, expiry });
    logTx(r, `Allowance ${$('allow-limit').value.trim()} ${name}/day`);
    await refresh();
    return 'Allowance set.';
  });
};

$('revoke').onclick = e => {
  if (!confirm('Revoke the agent allowance? The agent will not be able to send anything from the vault.')) return;
  run(e.currentTarget, 'allow-status', async () => {
    logTx(await w.revokeAllowance(saved.vault), 'Allowance revoked');
    await refresh();
    return 'Allowance revoked.';
  });
};

$('rotate-form').onsubmit = e => {
  e.preventDefault();
  const steps = $('rotate-steps');
  steps.replaceChildren();
  const step = text => {
    steps.lastElementChild?.classList.add('done');
    if (text) steps.append(Object.assign(document.createElement('li'), { textContent: text }));
  };
  run(e.submitter ?? $('rotate-go'), 'rotate-status', async () => {
    const pw = $('rotate-pw').value;
    // Wrong password stops here; a rotation left unfinished earlier is settled before a new one starts.
    secrets = await settle(await unseal(saved.box, pw), pw);
    w = openWallet(secrets, net());
    if (!saved.registerPending) {
      if (!confirm('Replace your owner key? Backup files you saved before will no longer control the vault.')) return 'Cancelled.';
      const next = newSeed();
      saved.box = await seal({ ...secrets, next }, pw); // kept before sending, so a closed tab can't lose the new key
      persist();
      step('Signing the switch to a new key with your current key');
      logTx(await w.rotateKey(saved.vault, next), 'Owner key rotated');
      secrets = await settle({ ...secrets, next }, pw);
      w = openWallet(secrets, net());
      $('nag').hidden = false;
    }
    // Registering the new key keeps later actions at ~3.8M gas instead of ~9.3M.
    await w.setup(saved, async () => persist(), step);
    delete saved.registerPending;
    persist();
    $('rotate-pw').value = '';
    await refresh();
    return 'Owner key rotated. Download a new backup now: older backups no longer control the vault.';
  });
};

$('rpc-save').onclick = e => run(e.currentTarget, 'rpc-status', async () => {
  const url = $('rpc-in').value.trim();
  if (!/^https?:\/\//.test(url)) throw new Error('Enter an http(s) URL.');
  saved.rpc = url === baseNet().rpc ? undefined : url;
  persist();
  w = openWallet(secrets, net());
  await refresh();
  return 'RPC saved.';
});

$('forget').onclick = () => {
  if (!confirm('Remove this wallet from this device? You will need the backup file and its password to use it again.')) return;
  localStorage.removeItem(STORE);
  saved = null; secrets = null; w = null;
  show('welcome');
};

// The mainnet beta box appears, and is required, only when mainnet is picked.
for (const r of document.querySelectorAll('input[name=netpick]')) {
  r.onchange = () => {
    const beta = networkOf(Number(document.querySelector('input[name=netpick]:checked').value)).beta;
    $('beta-ack-row').hidden = !beta;
    $('beta-ack').required = beta;
  };
}
if (saved?.box) applyNet();
show(saved?.box ? 'unlock' : 'welcome');
