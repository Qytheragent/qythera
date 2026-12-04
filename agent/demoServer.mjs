// A paid API for testing: GET /quote costs `amount` USDG, paid over x402 `exact` (EIP-3009).
// Verification and settlement run in-process through a local facilitator that pays the gas.
import express from 'express';
import { paymentMiddleware, x402ResourceServer } from '@x402/express';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { x402Facilitator } from '@x402/core/facilitator';
import { registerExactEvmScheme } from '@x402/evm/exact/facilitator';
import { toFacilitatorEvmSigner } from '@x402/evm';

/**
 * @param {object} o
 * @param {number} o.port
 * @param {string} o.network            CAIP-2 id, e.g. 'eip155:46630'
 * @param {`0x${string}`} o.asset       USDG address
 * @param {`0x${string}`} o.payTo       receiver of the payments
 * @param {bigint} o.amount             price in base units (USDG has 6 decimals)
 * @param {object} o.facilitatorWallet  viem wallet + publicActions that submits settlements
 */
export function startDemoServer(o) {
  const facilitator = registerExactEvmScheme(new x402Facilitator(), {
    signer: toFacilitatorEvmSigner({ ...o.facilitatorWallet, address: o.facilitatorWallet.account.address }),
    networks: o.network,
  });
  const resourceServer = new x402ResourceServer(facilitator).register(o.network, new ExactEvmScheme());

  const app = express();
  app.use(paymentMiddleware({
    'GET /quote': {
      accepts: {
        scheme: 'exact',
        network: o.network,
        payTo: o.payTo,
        // USDG's EIP-712 domain: name "Global Dollar", version "1" (checked against DOMAIN_SEPARATOR)
        price: { amount: String(o.amount), asset: o.asset, extra: { name: 'Global Dollar', version: '1' } },
      },
      description: 'One paid quote',
      mimeType: 'application/json',
    },
  }, resourceServer));
  app.get('/quote', (_req, res) => res.json({ paid: true, servedAt: new Date().toISOString() }));

  return new Promise(resolve => {
    const server = app.listen(o.port, '127.0.0.1', () => resolve(server));
  });
}
