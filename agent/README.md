# Agent pays x402 from QVault

An AI agent can pay for paid APIs ([x402](https://x402.org)) with money from QVault, without holding the vault key.

## The flow ("pocket wallet")
1. The owner signs `setSession(agent, USDG, dailyLimit, expiry)` with the ML-DSA key. The agent may now withdraw at most `dailyLimit` USDG per day from the vault.
2. The agent calls the API. The server responds with `402` + a `PAYMENT-REQUIRED` header.
3. `payingFetch` picks an `exact` offer on an allowed network and asset. An offer is rejected if its price is above `maxPerPayment` or its recipient is not on the `payTo` allow-list.
4. If the agent's pocket wallet does not have enough USDG, the agent withdraws **only the shortfall** through `vault.spend`. The vault checks the daily limit on-chain. If the limit is exceeded, the error is `OverDailyLimit` and no money moves.
5. The agent signs an EIP-3009 authorization (`transferWithAuthorization`) and retries the request with a `PAYMENT-SIGNATURE` header. The facilitator settles the payment on-chain and pays its gas.

The vault deliberately does not use ERC-1271. A daily limit cannot be enforced in a `view` function, so if the vault did the signing, the limit would be only decoration.

## Usage
```js
import { createWalletClient, http, publicActions } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import { payingFetch } from './payingFetch.mjs';

const wallet = createWalletClient({ account: privateKeyToAccount(AGENT_KEY), chain, transport: http(RPC) }).extend(publicActions);
const pay = payingFetch({
  wallet,
  vault: process.env.VAULT,                            // your QVault address (DeployQVault output)
  asset: '0x7E955252E15c84f5768B83c41a71F9eba181802F', // USDG testnet (mainnet: 0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168)
  network: 'eip155:46630',                             // mainnet: eip155:4663
  maxPerPayment: 10_000n,                              // 0.01 USDG (6 decimals)
  payTo: [process.env.PAY_TO],                         // optional: recipient allow-list
});
const res = await pay(process.env.API_URL);                        // the x402 endpoint to pay
```

## E2E test
```
cd ../signer && npm install && cd ../agent
npm install
npm run e2e
```
Requires Foundry (`anvil`, `forge`). This script runs anvil forking Robinhood Chain testnet at `127.0.0.1:8545`, so **nothing is sent to the real network**. The steps:
1. Deploy QVault with a test-only ML-DSA seed.
2. `setSession` 0.02 USDG/day. The signature is ML-DSA, sent through a relayer.
3. The vault is funded with 1 USDG from an impersonated testnet holder.
4. A demo server `GET /quote` priced at 0.01 USDG, with a local facilitator in the same process.
5. The agent pays 2x and is then rejected with `OverDailyLimit`, and an unknown recipient is rejected before any money moves.

The agent, seller, and facilitator use new random keys every time the test runs. The default anvil dev addresses already hold USDG on the real testnet, so if they were used, the top-up from the vault might not happen and the test would pass even though the vault paid nothing.

## Risks
- **The agent key is still ECDSA.** If it leaks, at most `dailyLimit` per day can be lost. Around UTC midnight this can reach 2x within a few minutes. Add to that any remaining balance in the pocket wallet, but this is usually zero because only the shortfall is withdrawn. Revoke with `setSession(0, …)`.
- `maxPerPayment` and `payTo` are checked on the agent side. If the agent itself is compromised, the only limit left is the on-chain limit (`dailyLimit`).
- The facilitator can delay settlement until the EIP-3009 authorization expires (`maxTimeoutSeconds`). The money stays in the pocket wallet and is used again for the next payment.
- `demoServer.mjs` is only an example. Its local facilitator uses a key that pays gas, so in production use a facilitator that runs separately.
