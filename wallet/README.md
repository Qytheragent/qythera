# Qythera wallet

Wallet app for the vault owner. It is a single HTML file, the same on every platform:
- **Windows:** `release/qythera-windows.zip`. Extract it, then open `Qythera.html` in a browser.
- **macOS:** `release/qythera-macos.dmg`. Open it, drag `Qythera.html` to Documents, then open it in Chrome.
- **Linux:** `release/qythera-linux.tar.gz`. Extract it (`tar xzf`), then open `Qythera.html` in Chrome or Chromium.

Features:
- Creates the ML-DSA-65 key (vault owner) and an ECDSA gas key. The gas key only pays fees and cannot move vault funds.
- Stores the keys on the device, encrypted with a password (scrypt N=2^16 + AES-256-GCM), plus backup/restore through a file.
- Deploys a vault. If there is no verifier on that network yet, the factory and verifier are deployed too, then the key is registered so that each action needs only ~3.8M gas. The process can resume if it is interrupted partway.
- Sends ETH or USDG from the vault. The EIP-712 digest is computed on the device, not taken from the RPC, so a dishonest node cannot make you sign a different action.
- Sets or revokes the agent's daily allowance.
- Rotates the owner key. The address, balance, and allowance stay the same. The new key is stored encrypted before the transaction is sent, and if the process is interrupted, the wallet asks the vault which key is active when it is opened again. After that, the new key is registered so that the cost of an action stays at ~3.8M gas.

Only for **Robinhood Chain Testnet** (46630), because the contract is not audited.

## Build
```
npm install
node build.mjs     # requires `forge build` in .. ; outputs dist/Qythera.html, dist/try.html (/try playground) and dist/bench.html (/benchmark)
node test.mjs      # tests wallet logic on a local testnet fork (anvil)
```

## What has been tested
- `test.mjs` on the fork: key encryption, full deploy, a second vault reusing the verifier, sending ETH and USDG, a signature from another key rejected, allowance set, rejected when over the limit, then revoked.
- UI in the browser (fork): create wallet, deploy, send, allowance, revoke, lock and unlock, wrong password, delete from device, restore from backup.
- Key rotation (`test.mjs` and UI on the fork): rotation 4.23M gas, old key rejected, send after the new key is registered 3.77M gas. A rotation that fails partway (empty gas account) goes back to the old key when the wallet is opened again.
- File opened directly from disk (`file://`) in Chrome and Edge: connects to the real testnet RPC and stays saved after a reload.

**Not tested yet:** Safari on macOS, Firefox, and real Linux. On Linux the app is the exact same HTML file as the Windows version, so only the browser is unproven.
