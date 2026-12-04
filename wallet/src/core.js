// Qythera wallet logic, no DOM: key storage, vault setup, signed actions, agent allowance.
// Runs in the browser bundle and in Node (wallet/test.mjs).
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { scryptAsync } from '@noble/hashes/scrypt.js';
import { gcm } from '@noble/ciphers/aes.js';
import { randomBytes } from '@noble/hashes/utils.js';
import {
  createPublicClient, createWalletClient, defineChain, http, encodeFunctionData, hashTypedData, keccak256,
  bytesToHex, hexToBytes, erc20Abi, getAddress, isAddress, zeroAddress, BaseError, ContractFunctionRevertedError,
} from 'viem';
import { privateKeyToAccount, generatePrivateKey } from 'viem/accounts';
import { QVAULT, VERIFIER, FACTORY } from './contracts.js';

export const TESTNET = {
  id: 46630,
  name: 'Robinhood Chain Testnet',
  rpc: 'https://rpc.testnet.chain.robinhood.com/rpc',
  explorer: 'https://explorer.testnet.chain.robinhood.com',
  faucet: 'https://faucet.testnet.chain.robinhood.com',
  usdg: '0x7E955252E15c84f5768B83c41a71F9eba181802F',
  beta: false,
  capWei: null,
};
// Values from https://docs.robinhood.com/chain/connecting/ (checked 2026-12-04).
// Beta: the contracts are unaudited, so the wallet keeps each vault to a small amount of ETH and offers no tokens.
export const MAINNET = {
  id: 4663,
  name: 'Robinhood Chain',
  rpc: 'https://rpc.mainnet.chain.robinhood.com',
  explorer: 'https://robinhoodchain.blockscout.com',
  faucet: null,
  usdg: null, // shown again once its address is confirmed from an official source
  beta: true,
  capWei: 50_000_000_000_000_000n, // 0.05 ETH
};
const NETWORKS = { [TESTNET.id]: TESTNET, [MAINNET.id]: MAINNET };

/** The network a saved wallet or backup belongs to. Wallets from before mainnet have no chainId: testnet. */
export function networkOf(chainId) {
  const net = NETWORKS[chainId ?? TESTNET.id];
  if (!net) throw new Error(`This wallet is for chain ${chainId}, which Qythera doesn't support.`);
  return net;
}

/** True when a vault holds more ETH than the network's beta limit. */
export const overCap = (net, wei) => net.capWei !== null && wei > net.capWei;

/** On mainnet beta an agent allowance is ETH only and at most the vault limit a day. */
export function checkAllowance(net, token, limit) {
  if (!net.beta) return;
  if (token !== zeroAddress) throw new Error('During the mainnet beta an agent allowance can be in ETH only.');
  if (limit > net.capWei) throw new Error('During the mainnet beta an agent allowance can be at most 0.05 ETH a day.');
}

const ML_DSA_65 = 1;
const A_STORED = 2; // MLDSAKeyFactory.AStatus.Stored
const enc = new TextEncoder();
const dec = new TextDecoder();

// ---------------------------------------------------------------- keys at rest

const KDF = { N: 2 ** 16, r: 8, p: 1 };

/** Encrypts the secrets with the password (scrypt + AES-256-GCM). */
export async function seal(secrets, password) {
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const key = await scryptAsync(enc.encode(password), salt, { ...KDF, dkLen: 32 });
  const ct = gcm(key, nonce).encrypt(enc.encode(JSON.stringify(secrets)));
  return { kdf: 'scrypt', ...KDF, salt: bytesToHex(salt), nonce: bytesToHex(nonce), ct: bytesToHex(ct) };
}

export async function unseal(box, password) {
  const key = await scryptAsync(enc.encode(password), hexToBytes(box.salt), { N: box.N, r: box.r, p: box.p, dkLen: 32 });
  let plain;
  try {
    plain = gcm(key, hexToBytes(box.nonce)).decrypt(hexToBytes(box.ct));
  } catch {
    throw new Error('Wrong password for this wallet.');
  }
  return JSON.parse(dec.decode(plain));
}

/** seed: ML-DSA-65 owner seed (controls the vault). gasKey: ECDSA key that only pays fees. */
export function newSecrets() {
  return { seed: newSeed(), gasKey: generatePrivateKey() };
}
export const newSeed = () => bytesToHex(randomBytes(32));
const publicKeyOf = seed => bytesToHex(ml_dsa65.keygen(hexToBytes(seed)).publicKey);
export const keyHashOf = seed => keccak256(publicKeyOf(seed));

/**
 * After a key rotation that may have been cut short, `secrets.next` holds the new seed.
 * Keeps whichever seed the vault now answers to and drops the other.
 */
export function settleRotation(secrets, onChainKeyHash) {
  const { next, ...rest } = secrets;
  if (!next) return secrets;
  if (onChainKeyHash === keyHashOf(next)) return { ...rest, seed: next };
  if (onChainKeyHash === keyHashOf(secrets.seed)) return rest;
  throw new Error('The vault answers to neither the old nor the new owner key.');
}

/** Checks a backup file before it replaces anything. */
export function parseBackup(text) {
  let b;
  try { b = JSON.parse(text); } catch { throw new Error('This file is not a Qythera backup.'); }
  const box = b?.box;
  if (b?.app !== 'qvault' || !box?.salt || !box?.nonce || !box?.ct || !box?.N) throw new Error('This file is not a Qythera backup.');
  for (const k of ['vault', 'verifier', 'factory']) if (b[k] && !isAddress(b[k])) throw new Error(`Backup has an invalid ${k} address.`);
  return b;
}

// ---------------------------------------------------------------- errors

/** Turns RPC/contract failures into one readable sentence. */
export function explain(e) {
  if (e instanceof BaseError) {
    const revert = e.walk(x => x instanceof ContractFunctionRevertedError);
    const name = revert?.data?.errorName;
    const known = {
      BadSignature: 'The vault rejected the signature.',
      Expired: 'The signed action expired before it was mined. Try again.',
      OverDailyLimit: 'That is over the agent’s daily limit.',
      CallFailed: 'The vault ran the action, but the receiving contract rejected it.',
      NotEnoughGas: 'Not enough gas was sent with the action.',
      BadVerifier: 'That address is not an ML-DSA-65 verifier.',
      BadKey: 'The vault refused the new key: it is not a 1,952-byte ML-DSA-65 public key.',
    };
    if (name) return known[name] ?? `The contract refused: ${name}.`;
    const msg = e.shortMessage || e.message;
    if (/insufficient funds|exceeds the balance/i.test(msg)) return 'The gas account has too little ETH to pay the fee. Top it up from the faucet.';
    return msg;
  }
  return e?.message ?? String(e);
}

// ---------------------------------------------------------------- wallet

/**
 * @param {{seed: string, gasKey: string}} secrets
 * @param {typeof TESTNET} net
 */
export function openWallet(secrets, net = TESTNET) {
  const keys = ml_dsa65.keygen(hexToBytes(secrets.seed));
  const publicKey = bytesToHex(keys.publicKey);
  const keyHash = keyHashOf(secrets.seed);
  const chain = defineChain({
    id: net.id, name: net.name,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [net.rpc] } },
  });
  const pub = createPublicClient({ chain, transport: http(net.rpc) });
  const gas = privateKeyToAccount(secrets.gasKey);
  const wal = createWalletClient({ account: gas, chain, transport: http(net.rpc) });

  async function mined(hash) {
    const r = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
    if (r.status !== 'success') throw new Error(`Transaction ${hash} failed on-chain.`);
    return r;
  }
  async function deploy(art, args) {
    const r = await mined(await wal.deployContract({ abi: art.abi, bytecode: art.bytecode, args }));
    return getAddress(r.contractAddress);
  }
  const read = (address, abi, functionName, args = []) => pub.readContract({ address, abi, functionName, args });

  return {
    net, publicKey, keyHash, gasAddress: gas.address,

    async chainOk() {
      const id = await pub.getChainId();
      if (id !== net.id) throw new Error(`The RPC is on chain ${id}, expected ${net.id}.`);
    },

    gasBalance: () => pub.getBalance({ address: gas.address }),

    /**
     * Deploys what is missing, in order, and reports each step. `state` is updated in place
     * and passed to `save` after every transaction so a failed run can resume.
     */
    async setup(state, save, step = () => {}) {
      if (!state.verifier) {
        if (!state.factory) {
          step('Deploying the key factory (once per network)');
          state.factory = await deploy(FACTORY);
          await save(state);
        }
        step('Deploying the ML-DSA-65 verifier (once per network)');
        state.verifier = await deploy(VERIFIER, [state.factory]);
        await save(state);
      }
      if (!state.factory) state.factory = await read(state.verifier, VERIFIER.abi, 'FACTORY');
      if (!state.vault) {
        step('Creating your vault');
        state.vault = await deploy(QVAULT, [state.verifier, publicKey]);
        await save(state);
      }
      if (!(await read(state.factory, FACTORY.abi, 'isRegistered', [ML_DSA_65, keyHash]))) {
        if ((await read(state.factory, FACTORY.abi, 'aStatus', [ML_DSA_65, keyHash])) !== A_STORED) {
          step('Registering your key, part 1 of 2 (makes every later action cheaper)');
          await mined(await wal.writeContract({ address: state.factory, abi: FACTORY.abi, functionName: 'registerA', args: [ML_DSA_65, publicKey] }));
        }
        step('Registering your key, part 2 of 2');
        await mined(await wal.writeContract({ address: state.factory, abi: FACTORY.abi, functionName: 'registerT', args: [ML_DSA_65, publicKey] }));
      }
      const onChainKey = await read(state.vault, QVAULT.abi, 'keyHash');
      if (onChainKey !== keyHash) throw new Error('This vault belongs to a different key.');
      step(null);
      return state;
    },

    async vaultInfo(vault) {
      if (!(await pub.getCode({ address: vault }))) throw new Error('There is no vault at this address on this network. Check the RPC setting.');
      const [eth, usdg, nonce, session] = await Promise.all([
        pub.getBalance({ address: vault }),
        net.usdg ? read(net.usdg, erc20Abi, 'balanceOf', [vault]) : null,
        read(vault, QVAULT.abi, 'nonce'),
        Promise.all(['sessionKey', 'sessionToken', 'dailyLimit', 'sessionExpiry', 'spentDay', 'spentToday'].map(f => read(vault, QVAULT.abi, f))),
      ]);
      const [key, token, limit, expiry, spentDay, spentToday] = session;
      const today = BigInt(Math.floor(Date.now() / 86_400_000));
      return {
        eth, usdg, nonce,
        session: key === zeroAddress ? null : { key, token, limit, expiry, spent: spentDay === today ? spentToday : 0n },
      };
    },

    /** Signs one action with the ML-DSA-65 key and sends it from the gas account. */
    async execute(vault, { to, value = 0n, data = '0x', gasLimit = 150_000n }) {
      to = getAddress(to);
      const nonce = await read(vault, QVAULT.abi, 'nonce');
      const deadline = BigInt(Math.floor(Date.now() / 1000) + 30 * 60);
      // The digest is built here, not taken from the RPC, so a dishonest node can't get a different action signed.
      const digest = hashTypedData({
        domain: { name: 'QVault', version: '1', chainId: net.id, verifyingContract: vault }, // stays 'QVault': the contract's EIP-712 name
        types: { Execute: [
          { name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }, { name: 'dataHash', type: 'bytes32' },
          { name: 'gasLimit', type: 'uint256' }, { name: 'nonce', type: 'uint256' }, { name: 'deadline', type: 'uint256' },
        ] },
        primaryType: 'Execute',
        message: { to, value, dataHash: keccak256(data), gasLimit, nonce, deadline },
      });
      const signature = bytesToHex(ml_dsa65.sign(hexToBytes(digest), keys.secretKey));
      const hash = await wal.writeContract({ address: vault, abi: QVAULT.abi, functionName: 'execute', args: [to, value, data, gasLimit, deadline, signature] });
      return mined(hash);
    },

    sendEth(vault, to, amount) {
      return this.execute(vault, { to, value: amount, gasLimit: 100_000n });
    },
    sendUsdg(vault, to, amount) {
      const data = encodeFunctionData({ abi: erc20Abi, functionName: 'transfer', args: [getAddress(to), amount] });
      return this.execute(vault, { to: net.usdg, data, gasLimit: 100_000n });
    },
    setAllowance(vault, { agent, token, limit, expiry }) {
      const data = encodeFunctionData({ abi: QVAULT.abi, functionName: 'setSession', args: [getAddress(agent), token, limit, expiry] });
      return this.execute(vault, { to: vault, data });
    },
    revokeAllowance(vault) {
      const data = encodeFunctionData({ abi: QVAULT.abi, functionName: 'setSession', args: [zeroAddress, zeroAddress, 0n, 0n] });
      return this.execute(vault, { to: vault, data });
    },

    vaultKeyHash: vault => read(vault, QVAULT.abi, 'keyHash'),

    /** Signs, with the current key, the switch to `nextSeed`'s key. The vault address stays the same. */
    rotateKey(vault, nextSeed) {
      const data = encodeFunctionData({ abi: QVAULT.abi, functionName: 'rotateKey', args: [publicKeyOf(nextSeed)] });
      // Storing the 1,952-byte key as contract code takes ~0.5M gas inside the call.
      return this.execute(vault, { to: vault, data, gasLimit: 1_000_000n });
    },
  };
}
