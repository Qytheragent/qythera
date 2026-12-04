// node --test core.test.mjs — network table and the mainnet beta limits (no network needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEther } from 'viem';
import { TESTNET, MAINNET, networkOf, overCap, checkAllowance } from './src/core.js';

test('mainnet is Robinhood Chain 4663, from docs.robinhood.com/chain/connecting', () => {
  assert.equal(MAINNET.id, 4663);
  assert.equal(MAINNET.rpc, 'https://rpc.mainnet.chain.robinhood.com');
  assert.equal(MAINNET.explorer, 'https://robinhoodchain.blockscout.com');
  assert.equal(MAINNET.faucet, null);
  assert.equal(MAINNET.usdg, null); // no USDG on mainnet until its address is confirmed from an official source
  assert.equal(MAINNET.beta, true);
  assert.equal(MAINNET.capWei, parseEther('0.05'));
  assert.equal(TESTNET.beta, false);
  assert.equal(TESTNET.capWei, null);
});

test('a wallet saved without a chain id is a testnet wallet', () => {
  assert.equal(networkOf(undefined), TESTNET);
  assert.equal(networkOf(46630), TESTNET);
  assert.equal(networkOf(4663), MAINNET);
  assert.throws(() => networkOf(1), /chain 1/);
});

test('the beta limit applies on mainnet only', () => {
  assert.equal(overCap(MAINNET, parseEther('0.05')), false);
  assert.equal(overCap(MAINNET, parseEther('0.05') + 1n), true);
  assert.equal(overCap(TESTNET, parseEther('1000')), false);
});

test('a mainnet agent allowance stays in ETH and under the limit', () => {
  const zero = '0x0000000000000000000000000000000000000000';
  assert.doesNotThrow(() => checkAllowance(MAINNET, zero, parseEther('0.05')));
  assert.throws(() => checkAllowance(MAINNET, zero, parseEther('0.06')), /0\.05 ETH/);
  assert.throws(() => checkAllowance(MAINNET, '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168', 1n), /ETH only/);
  assert.doesNotThrow(() => checkAllowance(TESTNET, TESTNET.usdg, 10n ** 12n));
});
