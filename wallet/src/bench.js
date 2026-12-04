// Benchmark: times ML-DSA-65 and ECDSA (secp256k1) in this browser with the same
// libraries the wallet uses. Each operation runs once to warm up, then RUNS times; the median is shown.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { randomBytes } from '@noble/hashes/utils.js';

const RUNS = 7;
const $ = id => document.getElementById(id);
const median = xs => [...xs].sort((a, b) => a - b)[xs.length >> 1];
const ms = t => `${t < 10 ? t.toFixed(2) : t.toFixed(1)} ms`;
const tick = () => new Promise(r => setTimeout(r));

$('threads').textContent = navigator.hardwareConcurrency ? `${navigator.hardwareConcurrency} CPU threads` : 'unknown CPU';

$('run').onclick = async () => {
  $('run').disabled = true;
  $('bench-note').hidden = true;
  for (const td of document.querySelectorAll('#bench td[data-op]')) td.textContent = '–';
  const digest = randomBytes(32); // the wallet signs a 32-byte EIP-712 digest
  const ml = ml_dsa65.keygen(randomBytes(32)), mlSig = ml_dsa65.sign(digest, ml.secretKey);
  const ecSk = secp256k1.utils.randomSecretKey(), ecPk = secp256k1.getPublicKey(ecSk), ecSig = secp256k1.sign(digest, ecSk);
  const ops = {
    'ml-keygen': () => ml_dsa65.keygen(randomBytes(32)),
    'ml-sign': () => ml_dsa65.sign(digest, ml.secretKey),
    'ml-verify': () => ml_dsa65.verify(mlSig, digest, ml.publicKey),
    'ec-keygen': () => secp256k1.getPublicKey(secp256k1.utils.randomSecretKey()),
    'ec-sign': () => secp256k1.sign(digest, ecSk),
    'ec-verify': () => secp256k1.verify(ecSig, digest, ecPk),
  };
  try {
    for (const [op, fn] of Object.entries(ops)) {
      const cell = document.querySelector(`#bench td[data-op="${op}"]`);
      cell.textContent = 'running…';
      await tick(); // let the page paint between operations
      fn();
      const times = [];
      for (let i = 0; i < RUNS; i++) { const t = performance.now(); fn(); times.push(performance.now() - t); }
      cell.textContent = ms(median(times));
    }
    $('bench-note').textContent = `Median of ${RUNS} runs after one warm-up, on this device (${$('threads').textContent}). Run it again and the numbers move a little.`;
  } catch (e) {
    $('bench-note').textContent = `The benchmark stopped: ${e.message}`;
  }
  $('bench-note').hidden = false;
  $('run').textContent = 'Run again';
  $('run').disabled = false;
};
