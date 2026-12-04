// End-to-end check on a local anvil fork of Robinhood Chain testnet. Nothing is broadcast to a real network.
//   1. deploy QVault with a throwaway ML-DSA test seed
//   2. owner signs setSession(agent, USDG, 0.02 USDG/day) and anyone relays it through execute
//   3. fund the vault with USDG from an impersonated testnet holder
//   4. agent buys GET /quote (0.01 USDG) twice over x402; the third buy must fail with OverDailyLimit
// Run: node e2e.mjs   (needs Foundry's anvil + forge, and `npm install` in ../signer)
import { spawn, execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {
  createTestClient, createWalletClient, defineChain, encodeFunctionData, erc20Abi, http, parseAbi, publicActions,
} from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { payingFetch } from './payingFetch.mjs';
import { startDemoServer } from './demoServer.mjs';

const FORK_RPC = 'https://rpc.testnet.chain.robinhood.com/rpc';
const RPC = 'http://127.0.0.1:8545';
const USDG = '0x7E955252E15c84f5768B83c41a71F9eba181802F';
const USDG_HOLDER = '0x54b83d1e6Ee818FFB96D260Fc3E4dfc3Aaf03f79';
const NETWORK = 'eip155:46630';
const PRICE = 10_000n; // 0.01 USDG
const OWNER_SEED = '0x' + '11'.repeat(32); // test-only seed, never use for real funds
// relayer/deployer is anvil's dev key 0; the rest are fresh keys, because anvil's public dev
// addresses already hold USDG on the real testnet and would hide whether the vault paid
const KEYS = ['0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', ...[1, 2, 3].map(generatePrivateKey)];

const root = join(import.meta.dirname, '..');
const bin = name => join(homedir(), '.foundry', 'bin', name);
const chain = defineChain({ id: 46630, name: 'rh-testnet-fork', nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 }, rpcUrls: { default: { http: [RPC] } } });
const wallet = key => createWalletClient({ account: privateKeyToAccount(key), chain, transport: http(RPC) }).extend(publicActions);
const [relayer, agent, seller, facil] = KEYS.map(wallet);
const testClient = createTestClient({ mode: 'anvil', chain, transport: http(RPC) });
const usdg = addr => relayer.readContract({ address: USDG, abi: erc20Abi, functionName: 'balanceOf', args: [addr] });
const node = (...args) => execFileSync(process.execPath, [join(root, 'signer', 'sign.mjs'), ...args], { encoding: 'utf8' }).trim();

const anvil = spawn(bin('anvil'), ['--fork-url', FORK_RPC, '--port', '8545', '--silent'], { stdio: 'inherit' });
let server;
try {
  await waitForRpc();

  // 1. deploy
  const ownerPk = node('pk', OWNER_SEED);
  const out = execFileSync(bin('forge'), ['script', 'script/DeployQVault.s.sol', '--broadcast', '--rpc-url', RPC, '--private-key', KEYS[0]], {
    cwd: root, encoding: 'utf8', env: { ...process.env, OWNER_PK: ownerPk, FOUNDRY_BROADCAST: join(tmpdir(), 'qvault-e2e-broadcast') }, maxBuffer: 1 << 26,
  });
  const vault = out.match(/QVault:\s+(0x[0-9a-fA-F]{40})/)[1];
  console.log('vault', vault);

  // 2. owner turns on the agent's allowance, signed with ML-DSA, relayed by an unrelated EOA
  const day = 2n * PRICE;
  await ownerExecute(vault, encodeFunctionData({
    abi: parseAbi(['function setSession(address key, address token, uint256 limit, uint64 expiry)']),
    functionName: 'setSession', args: [agent.account.address, USDG, day, 2n ** 64n - 1n],
  }));

  // 3. fund the vault; the agent and facilitator get ETH for gas only
  for (const w of [agent, facil]) await testClient.setBalance({ address: w.account.address, value: 10n ** 17n });
  await testClient.impersonateAccount({ address: USDG_HOLDER });
  await testClient.setBalance({ address: USDG_HOLDER, value: 10n ** 18n });
  const fund = await relayer.writeContract({ account: USDG_HOLDER, address: USDG, abi: erc20Abi, functionName: 'transfer', args: [vault, 1_000_000n] });
  await relayer.waitForTransactionReceipt({ hash: fund });
  await testClient.stopImpersonatingAccount({ address: USDG_HOLDER });

  // 4. paid API + agent
  server = await startDemoServer({ port: 4021, network: NETWORK, asset: USDG, payTo: seller.account.address, amount: PRICE, facilitatorWallet: facil });
  const pay = payingFetch({ wallet: agent, vault, asset: USDG, network: NETWORK, maxPerPayment: PRICE, payTo: [seller.account.address] });
  const settleOf = res => new x402HTTPClient(new x402Client()).getPaymentSettleResponse(h => res.headers.get(h));

  assert.equal(await usdg(agent.account.address), 0n, 'agent pocket must start empty for this test');
  const unpaid = await fetch('http://127.0.0.1:4021/quote');
  assert.equal(unpaid.status, 402, 'route must ask for payment');

  for (let i = 1; i <= 2; i++) {
    const res = await pay('http://127.0.0.1:4021/quote');
    assert.equal(res.status, 200, `paid request ${i}: ${res.status} ${await res.clone().text()}`);
    const settle = settleOf(res);
    assert.ok(settle.success && settle.transaction, 'settlement tx');
    console.log(`paid #${i}`, await res.json(), 'settle tx', settle.transaction);
  }
  assert.equal(await usdg(seller.account.address), 2n * PRICE, 'seller got 0.02 USDG');
  assert.equal(await usdg(vault), 1_000_000n - 2n * PRICE, 'vault paid exactly 0.02 USDG');
  assert.equal(await usdg(agent.account.address), 0n, 'agent pocket holds nothing extra');

  await assert.rejects(pay('http://127.0.0.1:4021/quote'), /OverDailyLimit/, 'third payment must hit the daily cap');
  console.log('third payment refused by the vault: OverDailyLimit');

  // a seller the agent does not know is refused before any money moves
  const stranger = payingFetch({ wallet: agent, vault, asset: USDG, network: NETWORK, maxPerPayment: PRICE, payTo: [relayer.account.address] });
  await assert.rejects(stranger('http://127.0.0.1:4021/quote'), /unknown receiver/);
  console.log('E2E OK');
} finally {
  server?.close();
  anvil.kill();
}

async function ownerExecute(vault, data) {
  const abi = parseAbi([
    'function nonce() view returns (uint256)',
    'function executeDigest(address,uint256,bytes,uint256,uint256,uint256) view returns (bytes32)',
    'function execute(address,uint256,bytes,uint256,uint256,bytes) returns (bytes)',
  ]);
  const gasLimit = 200_000n;
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 1800);
  const n = await relayer.readContract({ address: vault, abi, functionName: 'nonce' });
  const digest = await relayer.readContract({ address: vault, abi, functionName: 'executeDigest', args: [vault, 0n, data, gasLimit, n, deadline] });
  const sig = node('sign', OWNER_SEED, digest);
  const hash = await relayer.writeContract({ address: vault, abi, functionName: 'execute', args: [vault, 0n, data, gasLimit, deadline, sig], gas: 8_000_000n });
  assert.equal((await relayer.waitForTransactionReceipt({ hash })).status, 'success', 'owner execute');
}

async function waitForRpc() {
  for (let i = 0; i < 60; i++) {
    try { await relayer.getChainId(); return; } catch { await new Promise(r => setTimeout(r, 500)); }
  }
  throw new Error('anvil did not start');
}
