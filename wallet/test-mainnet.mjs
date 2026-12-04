// Rehearses the mainnet beta on a local anvil fork of Robinhood Chain mainnet (4663): the same wallet code,
// the real chain's state and gas price. Nothing is broadcast. Run: node test-mainnet.mjs  (needs Foundry's anvil)
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createTestClient, publicActions, http, parseEther, formatEther, encodeFunctionData, zeroAddress, defineChain } from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { MAINNET, newSecrets, newSeed, settleRotation, openWallet, explain, overCap, checkAllowance } from './src/core.js';
import { QVAULT } from './src/contracts.js';

const RPC = 'http://127.0.0.1:8548';
const net = { ...MAINNET, rpc: RPC };
const anvil = spawn(join(homedir(), '.foundry', 'bin', 'anvil'), ['--fork-url', MAINNET.rpc, '--port', '8548', '--silent'], { stdio: 'inherit' });
const chain = defineChain({ id: MAINNET.id, name: 'fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const tc = createTestClient({ mode: 'anvil', chain, transport: http(RPC) }).extend(publicActions);

try {
  for (let i = 0; ; i++) { try { await tc.getChainId(); break; } catch { if (i > 240) throw new Error('anvil did not start'); await new Promise(r => setTimeout(r, 500)); } }
  const gasPrice = await tc.getGasPrice();
  const s = newSecrets();
  const w = openWallet(s, net);
  await w.chainOk();
  await tc.setBalance({ address: w.gasAddress, value: parseEther('1') });
  const before = await tc.getBalance({ address: w.gasAddress });

  const state = {};
  await w.setup(state, async () => {}, () => {});
  const setupCost = before - await tc.getBalance({ address: w.gasAddress });
  console.log(`setup ok on mainnet fork: vault ${state.vault}, cost ${formatEther(setupCost)} ETH at ${gasPrice} wei/gas`);

  await tc.setBalance({ address: state.vault, value: parseEther('0.02') });
  const info = await w.vaultInfo(state.vault);
  assert.equal(info.usdg, null, 'no USDG on mainnet beta');
  assert.equal(overCap(net, info.eth), false);

  const to = privateKeyToAccount(generatePrivateKey()).address;
  const g0 = await tc.getBalance({ address: w.gasAddress });
  const r1 = await w.sendEth(state.vault, to, parseEther('0.001'));
  assert.equal(await tc.getBalance({ address: to }), parseEther('0.001'));
  console.log(`sendEth ok, gas ${r1.gasUsed}, cost ${formatEther(g0 - await tc.getBalance({ address: w.gasAddress }))} ETH`);

  // ETH allowance under the beta limit; the agent can spend within it
  const agent = privateKeyToAccount(generatePrivateKey());
  await tc.setBalance({ address: agent.address, value: parseEther('1') });
  assert.throws(() => checkAllowance(net, zeroAddress, parseEther('0.1')), /0\.05 ETH/);
  checkAllowance(net, zeroAddress, parseEther('0.005'));
  await w.setAllowance(state.vault, { agent: agent.address, token: zeroAddress, limit: parseEther('0.005'), expiry: BigInt(Math.floor(Date.now() / 1000) + 86_400) });
  const spend = async amount => (await tc.waitForTransactionReceipt({ hash: await tc.sendUnsignedTransaction({
    from: agent.address, to: state.vault, gas: 200_000n, data: encodeFunctionData({ abi: QVAULT.abi, functionName: 'spend', args: [to, amount] }),
  }) })).status;
  assert.equal(await spend(parseEther('0.004')), 'success');
  assert.equal(await spend(parseEther('0.004')), 'reverted');
  await w.revokeAllowance(state.vault);
  console.log('ETH allowance ok');

  // rotation keeps the address; the old key is refused
  const next = newSeed();
  await w.rotateKey(state.vault, next);
  const s2 = settleRotation({ ...s, next }, await w.vaultKeyHash(state.vault));
  await assert.rejects(w.sendEth(state.vault, to, 1n), e => /rejected the signature/.test(explain(e)));
  const w2 = openWallet(s2, net);
  await w2.setup(state, async () => {}, () => {});
  await w2.sendEth(state.vault, to, 1n);
  console.log('rotation ok');

  // vault above the beta limit is flagged
  await tc.setBalance({ address: state.vault, value: parseEther('0.06') });
  assert.equal(overCap(net, (await w2.vaultInfo(state.vault)).eth), true);
  console.log('MAINNET FORK TEST OK');
} finally {
  anvil.kill();
}
