# Qythera

Qythera is a smart account whose **only owner is one ML-DSA-65 key** (FIPS 204, post-quantum), with signatures verified on-chain. Target: Robinhood Chain (Arbitrum Nitro).

Status: **prototype, not audited.** It has passed a rehearsal on a testnet fork, but it has not been deployed yet. The steps are in [DEPLOY.md](DEPLOY.md).

## How it works
- **`execute(to, value, data, gasLimit, deadline, signature)`**: runs one call signed by the ML-DSA-65 key. Anyone may submit the transaction. The relayer only pays gas and cannot authorize anything. What gets signed is an EIP-712 digest (`executeDigest`) that contains `chainid`, the vault address, `nonce`, `gasLimit`, and `deadline`. So the signature cannot be replayed, cannot be used after its deadline, and the relayer cannot cut the gas for the call.
- **`rotateKey(pk)`** and **`setSession(...)`**: can only be called through `execute` on the vault itself. Key rotation does not change the vault address.
- **`spend(to, amount)`**: session key for an agent. This is a plain ECDSA address that may send at most `dailyLimit` of one asset (ETH or ERC-20) per UTC day, until `sessionExpiry`. It can be revoked at any time with `setSession(0, …)`.
- No other ECDSA key has any power over the vault.

## Gas (forge, execution only)
| Action | Gas | Cost on Robinhood Chain* |
|---|---|---|
| `execute`, key not yet registered | 9.30M | ~$0.30 |
| `execute`, key already registered in the factory | 3.78M | ~$0.12 |
| agent `spend` (no PQ signature) | 67k | ~$0.002 |

\* 0.02013 gwei, ETH $1,606, measured 2026-12-04. Registering a key with `MLDSAKeyFactory` (`registerA` + `registerT`) is done once per key, by anyone, for about 14M gas.

## Running the tests
Requires Foundry and Node.

```
cd signer && npm install && cd ..
forge test -vv
```

The tests call `signer/sign.mjs` through `ffi` to create signatures with `@noble/post-quantum`, the same library the browser will use.

## Folder contents
- `src/QVault.sol`: the contract. The contract, the EIP-712 name, and the wallet storage key keep the name `QVault`/`qvault`. If they are renamed, existing signatures, wallets, and backups stop matching.
- `test/QVault.t.sol`: 20 tests (replay, bad signature, other vault, deadline, relayer cutting gas, wrong verifier, rotation, daily limit, expiry, revocation, gas).
- `signer/sign.mjs`: ML-DSA-65 signer.
- `cli/`: terminal coding agent (`qythera`). It reads and writes files in the project folder and runs commands with permission, using the user's own key for Anthropic, Gemini, NVIDIA, OpenAI, OpenRouter, Ollama, or an OpenAI-compatible server. Without a key, Anthropic/NVIDIA run through the owner's shared key on the server (`web/shared-ai.mjs`, `/api/ai/<provider>`): 20 requests per IP and 200 in total per day, default model only. The owner's keys are in `/etc/qvault/shared-keys.env` on the VPS (see `deploy/README.md`) and are never downloaded. `cd cli && npm install && npm test`; run it with `node src/main.mjs`. `node build.mjs` builds 5 executables (`release/qythera-agent-*`) with Bun.
- `wallet/`: the owner's wallet app (a single HTML file), used in the Windows, macOS, and Linux packages. See [wallet/README.md](wallet/README.md).
- `web/`: landing page. Run `node web/serve.mjs` and open http://localhost:8417 (URLs without `.html`: `/`, `/wallet`, `/docs`, `/try`, `/benchmark`, `/terms`, `/privacy`, `/refunds`, `/tokenomics` ($QYTH draft, not launched yet), `/release/<file>`; any other path gets a 404 page).
  The one-line installers (`web/install.sh`, `web/install.ps1`) are served by the same server and download from that server's address:
  - macOS/Linux: `curl -fsSL http://localhost:8417/install.sh | sh` → the `qythera` agent in `~/.local/bin` and `~/Qythera/Qythera.html` (`qythera wallet` opens it; plus an application menu entry on Linux). macOS has not been tested on a real Mac.
  - Windows: `irm http://localhost:8417/install.ps1 | iex` → `%LOCALAPPDATA%\Qythera\bin\qythera.exe` (added to the user PATH), `%LOCALAPPDATA%\Qythera\Qythera.html`, and a wallet shortcut in the Start menu.
  - Both check SHA-256 against `release/SHA256SUMS` and install nothing if it does not match. This checksum only protects against corrupted files, not against a compromised server.
- `deploy/`: hosting on a VPS, live at https://qythera.xyz. See [deploy/README.md](deploy/README.md).
- `release/`: files ready to download: `qythera-windows.zip`, `qythera-macos.dmg`, and `qythera-linux.tar.gz` (same format as the Vythea releases), plus the agent executables `qythera-agent-{windows-x64.exe,linux-x64,linux-arm64,macos-arm64,macos-x64}` and `SHA256SUMS` (8 files). Regenerate `SHA256SUMS` every time a file changes.
- `agent/`: AI agent that pays x402 APIs using the `spend` allowance from the vault, plus an E2E test on a testnet fork. See [agent/README.md](agent/README.md).
- `lib/mldsa`: verifier from `skalenetwork/mldsa-solidity` (MIT, **not audited**). Its commit is in `lib/mldsa/SOURCE`.

## Deliberate limitations
- Losing the ML-DSA key means losing the funds. There is no guardian or on-chain recovery. The recovery kit must be stored off-chain.
- The verifier is set as `immutable`. If the verifier turns out to have a bug, funds must be moved to a new vault.
- The chain itself (sequencer, bridge, Ethereum L1) is still ECDSA. Qythera only protects the account layer.
- The agent session key is still ECDSA. If the key leaks, at most `dailyLimit` per day can be drained. Because the daily limit follows the UTC calendar, 2x the limit can go out within a few minutes around midnight.
- If the agent also acts as the relayer, it can hold back a revocation or key rotation transaction. The owner needs another funded account to send that transaction themselves.
- No ERC-1271, NFT receive hooks (ERC-721/1155), or batching yet.

## Roadmap
- [x] QVault contract + 20 tests, deploy rehearsal on a testnet fork
- [x] x402 payments by the agent from the vault allowance (USDG, EIP-3009). E2E passes on a testnet fork (`agent/`)
- [ ] Deploy to Robinhood Chain testnet
- [x] Owner wallet app (on-device ML-DSA signer, deploy, send, agent allowance) for Windows, macOS, and Linux. Tested on a fork and in Chrome/Edge on Windows, but not yet in Safari, Firefox, or on real Linux
- [x] Terminal agent (`cli/`) with 7 providers and per-change/per-command permission. Tested on Windows 10 and Ubuntu 20.04; macOS not yet tested on a real Mac
- [ ] Model payments from the vault allowance (x402), next phase
- [ ] Desktop app for the agent
- [ ] Audit of the verifier and contract before mainnet

## Security review
Reviewed internally (not an audit). There were four findings, and all of them are fixed and have tests:
- signatures with no time limit (there is now a `deadline`)
- the relayer could cut the call's gas (`gasLimit` is now part of the signature)
- `setSession` reset that day's spending
- the verifier address was not checked
