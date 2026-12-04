// x402 client for an AI agent whose money comes from a QVault allowance.
// The agent's session key is an ordinary EOA ("pocket wallet"). Before each payment it pulls
// only the shortfall from the vault with QVault.spend, which the vault caps per day on-chain,
// then pays with the standard x402 `exact` scheme (EIP-3009) from the pocket wallet.
import { x402Client, x402HTTPClient } from '@x402/core/client';
import { ExactEvmScheme } from '@x402/evm/exact/client';
import { erc20Abi, parseAbi } from 'viem';

export const qvaultAbi = parseAbi([
  'function spend(address to, uint256 amount)',
  'error NotSession()',
  'error SessionExpired()',
  'error OverDailyLimit()',
  'error TransferFailed()',
]);

/**
 * @param {object} o
 * @param {import('viem').WalletClient & import('viem').PublicActions} o.wallet  agent session key (viem wallet + publicActions)
 * @param {`0x${string}`} o.vault   QVault address
 * @param {`0x${string}`} o.asset   USDG address: the only asset this agent pays with
 * @param {string} o.network        CAIP-2 id, e.g. 'eip155:46630'
 * @param {bigint} o.maxPerPayment  largest single payment, in the asset's base units
 * @param {string[]} [o.payTo]      optional allow-list of receivers
 * @returns {(url: string, init?: RequestInit) => Promise<Response>}
 */
export function payingFetch(o) {
  const client = new x402Client()
    .register(o.network, new ExactEvmScheme(o.wallet.account))
    // USDG is not one of the SDK's default assets; the same cap is checked below before any top-up
    .setSpendControls({ allowedAssets: [{ network: o.network, asset: o.asset, maxAmountPerPayment: String(o.maxPerPayment) }] });
  const http = new x402HTTPClient(client);
  const allowed = o.payTo?.map(a => a.toLowerCase());

  return async (url, init = {}) => {
    const first = await fetch(url, init);
    if (first.status !== 402) return first;

    const required = http.getPaymentRequiredResponse(h => first.headers.get(h), await first.json().catch(() => undefined));
    const req = required.accepts.find(
      a => a.scheme === 'exact' && a.network === o.network && a.asset.toLowerCase() === o.asset.toLowerCase(),
    );
    if (!req) throw new Error(`402 from ${url} offers no ${o.network} payment in ${o.asset}`);
    if (allowed && !allowed.includes(req.payTo.toLowerCase())) throw new Error(`refusing to pay unknown receiver ${req.payTo}`);
    const amount = BigInt(req.amount);
    if (amount > o.maxPerPayment) throw new Error(`price ${amount} is above maxPerPayment ${o.maxPerPayment}`);

    await topUp(o, amount);
    const payload = await http.createPaymentPayload({ ...required, accepts: [req] });
    const headers = new Headers(init.headers);
    for (const [k, v] of Object.entries(http.encodePaymentSignatureHeader(payload))) headers.set(k, v);
    return fetch(url, { ...init, headers });
  };
}

/** Moves only the shortfall from the vault to the pocket wallet; returns the tx hash or null. */
async function topUp({ wallet, vault, asset }, amount) {
  const me = wallet.account.address;
  const balance = await wallet.readContract({ address: asset, abi: erc20Abi, functionName: 'balanceOf', args: [me] });
  if (balance >= amount) return null;
  // simulate first so a capped or expired allowance fails with the vault's own error name
  const { request } = await wallet.simulateContract({
    account: wallet.account, address: vault, abi: qvaultAbi, functionName: 'spend', args: [me, amount - balance],
  });
  const hash = await wallet.writeContract(request);
  const receipt = await wallet.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`vault top-up reverted: ${hash}`);
  return hash;
}
