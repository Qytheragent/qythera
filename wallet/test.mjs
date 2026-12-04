// Runs the wallet logic (src/core.js) end to end on a local anvil fork of Robinhood Chain testnet.
// Nothing is broadcast to a real network. Run: node build.mjs && node test.mjs  (needs Foundry's anvil)
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createTestClient, publicActions, http, parseEther, parseUnits, erc20Abi, encodeFunctionData, zeroAddress, defineChain } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { TESTNET, seal, unseal, newSecrets, newSeed, settleRotation, parseBackup, openWallet, explain } from './src/core.js';
import { QVAULT } from './src/contracts.js';

const RPC = 'http://127.0.0.1:8547';
const USDG_HOLDER = '0x54b83d1e6Ee818FFB96D260Fc3E4dfc3Aaf03f79';
const net = { ...TESTNET, rpc: RPC };
const anvil = spawn(join(homedir(), '.foundry', 'bin', 'anvil'), ['--fork-url', TESTNET.rpc, '--port', '8547', '--silent'], { stdio: 'inherit' });
const chain = defineChain({ id: 46630, name: 'fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const tc = createTestClient({ mode: 'anvil', chain, transport: http(RPC) }).extend(publicActions);

try {
  for (let i = 0; ; i++) { try { await tc.getChainId(); break; } catch { if (i > 240) throw new Error('anvil did not start'); await new Promise(r => setTimeout(r, 500)); } }

  // keys at rest
  const s = newSecrets();
  const box = await seal(s, 'correct horse battery');
  assert.deepEqual(await unseal(box, 'correct horse battery'), s);
  await assert.rejects(unseal(box, 'wrong password!!'), /Wrong password/);
  assert.throws(() => parseBackup('{"app":"other"}'), /not a Qythera backup/);
  assert.equal(parseBackup(JSON.stringify({ app: 'qvault', box })).box.ct, box.ct);
  console.log('seal/unseal ok');

  const w = openWallet(s, net);
  await w.chainOk();
  await tc.setBalance({ address: w.gasAddress, value: parseEther('1') });

  // setup, resuming after a "crash" between steps
  const state = {};
  let saves = 0;
  const steps = [];
  await w.setup(state, async () => { saves++; }, t => t && steps.push(t));
  assert.ok(state.factory && state.verifier && state.vault, 'setup deployed everything');
  console.log('setup ok:', steps.length, 'steps,', saves, 'saves, vault', state.vault);
  await w.setup(state, async () => {}, () => {}); // idempotent: nothing left to do

  // a second wallet reuses the verifier
  const s2 = newSecrets();
  const w2 = openWallet(s2, net);
  await tc.setBalance({ address: w2.gasAddress, value: parseEther('1') });
  const state2 = { verifier: state.verifier };
  await w2.setup(state2, async () => {}, () => {});
  assert.equal(state2.factory.toLowerCase(), state.factory.toLowerCase());
  await assert.rejects(w2.setup({ ...state2, vault: state.vault }, async () => {}, () => {}), /different key/);
  console.log('second vault reuses verifier ok');

  // fund the vault
  await tc.setBalance({ address: state.vault, value: parseEther('0.01') });
  await tc.impersonateAccount({ address: USDG_HOLDER });
  await tc.setBalance({ address: USDG_HOLDER, value: parseEther('1') });
  await tc.sendUnsignedTransaction({ from: USDG_HOLDER, to: TESTNET.usdg, data: encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [state.vault, 50_000n] }) });

  // send ETH and USDG, signed with ML-DSA-65 (digest built locally must match the contract's)
  const to = privateKeyToAccount(generatePrivateKey()).address;
  const r1 = await w.sendEth(state.vault, to, parseEther('0.001'));
  assert.equal(await tc.getBalance({ address: to }), parseEther('0.001'));
  console.log('sendEth ok, gas', r1.gasUsed);
  await w.sendUsdg(state.vault, to, 20_000n);
  assert.equal(await tc.readContract({ address: TESTNET.usdg, abi: erc20Abi, functionName: 'balanceOf', args: [to] }), 20_000n);
  console.log('sendUsdg ok');

  // the other wallet's key can't move this vault
  await assert.rejects(w2.sendEth(state.vault, to, 1n), e => /rejected the signature/.test(explain(e)));
  console.log('foreign key rejected ok');

  // agent allowance: set, spend within cap, over cap refused, revoke
  const agentKey = generatePrivateKey();
  const agent = privateKeyToAccount(agentKey);
  await tc.setBalance({ address: agent.address, value: parseEther('1') });
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 86_400 * 7);
  await w.setAllowance(state.vault, { agent: agent.address, token: TESTNET.usdg, limit: 10_000n, expiry });
  let info = await w.vaultInfo(state.vault);
  assert.equal(info.session.key, agent.address);
  assert.equal(info.session.limit, 10_000n);
  const spend = async amount => (await tc.waitForTransactionReceipt({ hash: await tc.sendUnsignedTransaction({
    from: agent.address, to: state.vault, gas: 200_000n, data: encodeFunctionData({ abi: QVAULT.abi, functionName: 'spend', args: [to, amount] }),
  }) })).status;
  assert.equal(await spend(6_000n), 'success');
  assert.equal(await spend(6_000n), 'reverted', 'second spend must exceed the daily limit');
  info = await w.vaultInfo(state.vault);
  assert.equal(info.session.spent, 6_000n);
  await w.revokeAllowance(state.vault);
  info = await w.vaultInfo(state.vault);
  assert.equal(info.session, null);
  console.log('allowance set/cap/revoke ok');

  // key rotation: same address, old key refused, new key works and is registered again
  const next = newSeed();
  const pending = { ...s, next }; // what the wallet stores before it sends the rotation
  assert.deepEqual(settleRotation(pending, await w.vaultKeyHash(state.vault)), s, 'not rotated yet: keep the old seed');
  const rr = await w.rotateKey(state.vault, next);
  const onChain = await w.vaultKeyHash(state.vault);
  const s3 = settleRotation(pending, onChain);
  assert.deepEqual(s3, { ...s, seed: next }, 'rotated: keep the new seed, drop the old');
  assert.throws(() => settleRotation({ ...s2, next: newSeed() }, onChain), /neither/);
  await assert.rejects(w.sendEth(state.vault, to, 1n), e => /rejected the signature/.test(explain(e)));
  const w3 = openWallet(s3, net);
  await w3.setup(state, async () => {}, () => {}); // registers the new key
  const r3 = await w3.sendEth(state.vault, to, 1n);
  assert.ok(r3.gasUsed < 5_000_000n, 'a registered key keeps actions cheap');
  console.log('rotation ok, gas', rr.gasUsed, '- next send', r3.gasUsed);

  console.log('WALLET TEST OK');
} finally {
  anvil.kill();
}
