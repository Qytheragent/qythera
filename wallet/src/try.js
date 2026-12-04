// Playground: a real ML-DSA-65 key, signature and check, all in this page with the
// library the wallet uses. Nothing is sent anywhere.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { bytesToHex, randomBytes } from '@noble/hashes/utils.js';

const $ = id => document.getElementById(id);
const enc = new TextEncoder();
const n = x => x.toLocaleString('en-US');
const ms = t => `${t < 10 ? t.toFixed(1) : Math.round(t)} ms`;
function timed(fn) {
  const t = performance.now();
  const out = fn();
  return [out, performance.now() - t];
}

let keys = null;  // { publicKey, secretKey }
let other = null; // a second key, made only to show that it can't pass for the first
let sig = null;   // signature over the message as it was when signed
let signedText = '';

// The lattice shows the first 33 bytes of the signature, one square per bit.
const CELLS = 22 * 12;
$('lattice').innerHTML = '<i></i>'.repeat(CELLS);
const cells = [...$('lattice').children];
function drawLattice(bytes) {
  cells.forEach((c, i) => {
    const byte = bytes ? bytes[i >> 3] : 0;
    const bit = (byte >> (7 - (i & 7))) & 1;
    c.className = bit ? (byte >= 0xE6 ? 'on alt' : 'on') : '';
  });
}

function result(text, ok) {
  const li = document.createElement('li');
  li.className = ok ? 'pass' : 'fail';
  li.innerHTML = `<b>${ok ? 'Valid' : 'Rejected'}</b><span></span>`;
  li.lastChild.textContent = text;
  $('results').prepend(li);
}

function state() {
  $('sign').disabled = !keys || !$('msg').value;
  for (const id of ['check', 'tamper', 'swap']) $(id).disabled = !sig;
  $('edited').hidden = !sig || $('msg').value === signedText;
}

$('keygen').onclick = () => {
  const [k, t] = timed(() => ml_dsa65.keygen(randomBytes(32)));
  keys = k; other = null; sig = null;
  $('pk-size').textContent = `${n(k.publicKey.length)} bytes`;
  $('sk-size').textContent = `${n(k.secretKey.length)} bytes, kept in this page`;
  $('pk-hex').textContent = bytesToHex(k.publicKey);
  $('key-time').textContent = ms(t);
  $('key-out').hidden = false;
  $('sig-out').hidden = true;
  $('results').replaceChildren();
  drawLattice(null);
  state();
};

$('sign').onclick = () => {
  signedText = $('msg').value;
  const [s, t] = timed(() => ml_dsa65.sign(enc.encode(signedText), keys.secretKey));
  sig = s;
  $('sig-size').textContent = `${n(s.length)} bytes`;
  $('sig-hex').textContent = bytesToHex(s);
  $('sig-time').textContent = ms(t);
  $('sig-out').hidden = false;
  drawLattice(s);
  state();
};

$('check').onclick = () => {
  const [ok, t] = timed(() => ml_dsa65.verify(sig, enc.encode($('msg').value), keys.publicKey));
  const what = $('msg').value === signedText ? 'the message as signed' : 'the edited message';
  result(`Checked ${what} against your public key in ${ms(t)}.`, ok);
};

$('tamper').onclick = () => {
  const bad = sig.slice();
  const bit = Math.floor(Math.random() * bad.length * 8);
  bad[bit >> 3] ^= 1 << (bit & 7);
  const [ok, t] = timed(() => ml_dsa65.verify(bad, enc.encode(signedText), keys.publicKey));
  result(`Flipped bit ${n(bit)} of ${n(bad.length * 8)} in the signature, then checked it in ${ms(t)}.`, ok);
};

$('swap').onclick = () => {
  other ??= ml_dsa65.keygen(randomBytes(32));
  const [ok, t] = timed(() => ml_dsa65.verify(sig, enc.encode(signedText), other.publicKey));
  result(`Checked the signature against a different public key in ${ms(t)}.`, ok);
};

// Presets fill the message; Clear empties it and drops the signature and results.
const chips = [...$('presets').children];
const markChip = () => chips.forEach(c => c.setAttribute('aria-pressed', c.dataset.msg === $('msg').value));
for (const c of chips) c.onclick = () => { $('msg').value = c.dataset.msg; markChip(); state(); };
$('clear').onclick = () => {
  $('msg').value = ''; sig = null; signedText = '';
  $('sig-out').hidden = true; $('results').replaceChildren(); drawLattice(null);
  markChip(); state(); $('msg').focus();
};
$('msg').oninput = () => { markChip(); state(); };
markChip();
state();
