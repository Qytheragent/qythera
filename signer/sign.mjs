// ML-DSA-65 signer for the forge tests (called through vm.ffi) and for manual use.
//   node signer/sign.mjs new                            -> 0x<random 32-byte seed>  (the secret: keep it)
//   node signer/sign.mjs pk   <seed32hex>               -> 0x<public key>
//   node signer/sign.mjs sign <seed32hex> <digest32hex> -> 0x<signature>
// The same calls a browser wallet would make with @noble/post-quantum.
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { randomBytes } from 'node:crypto';

const [cmd, seedHex, digestHex] = process.argv.slice(2);
if (cmd === 'new') {
  process.stdout.write('0x' + randomBytes(32).toString('hex'));
  process.exit(0);
}
const bytes = (h, n) => {
  const b = Buffer.from((h ?? '').replace(/^0x/, ''), 'hex');
  if (b.length !== n) throw new Error(`expected ${n} bytes, got ${b.length}`);
  return new Uint8Array(b);
};
const keys = ml_dsa65.keygen(bytes(seedHex, 32));
const out =
  cmd === 'pk' ? keys.publicKey :
  cmd === 'sign' ? ml_dsa65.sign(bytes(digestHex, 32), keys.secretKey) :
  null;
if (!out) throw new Error('usage: sign.mjs pk|sign <seed> [digest]');
process.stdout.write('0x' + Buffer.from(out).toString('hex'));
