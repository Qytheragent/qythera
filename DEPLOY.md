# Deploy QVault to Robinhood Chain Testnet (46630)

The commands below are for PowerShell and are run from the `qvault` folder. Every step that involves a secret key **is one you run yourself**.

## Already checked without deploying
- A deploy simulation on a testnet fork succeeded. Estimated total cost **~0.0018 testnet ETH** (91 million gas, including key registration).
- A rehearsal on the fork (deploy, fund, then one ML-DSA-signed transfer) succeeded with **3.79M gas** for the transfer.
- The verifier was run on a real testnet node through `eth_call` with a state override. The real signature returned `true`; the same signature with 1 bit changed returned `false`.

## 0. Setup
```powershell
$forge = "$env:USERPROFILE\.foundry\bin\forge.exe"; $cast = "$env:USERPROFILE\.foundry\bin\cast.exe"
$rpc = "https://rpc.testnet.chain.robinhood.com/rpc"
cd signer; npm install; cd ..
```

## 1. Deployer wallet (testnet only)
Use a **new wallet that is only for testnet**, not your main wallet. Get testnet ETH from the official faucet at https://faucet.testnet.chain.robinhood.com, or from the Alchemy faucet. 0.01 ETH is enough.

Store its private key in an encrypted Foundry keystore. This command asks for the private key and a password, and you type them yourself:
```powershell
& $cast wallet import qvault-deployer --interactive
```

## 2. ML-DSA-65 owner key
This seed is **the vault owner's secret**. Anyone who holds this seed can take control of the vault.
```powershell
node signer/sign.mjs new | Set-Content owner.seed -Encoding ascii
$env:OWNER_SEED = (Get-Content owner.seed)
$env:OWNER_PK = node signer/sign.mjs pk $env:OWNER_SEED
```
`owner.seed` is already in `.gitignore`. For testnet, keeping it in a file is enough. For mainnet later, the seed must be stored as an encrypted recovery kit.

## 3. Deploy
```powershell
& $forge script script/DeployQVault.s.sol --rpc-url $rpc --account qvault-deployer --broadcast
```
Note the `MLDSAVerifier` and `QVault` addresses from the output. If you later want to create a second vault, first set `$env:VERIFIER = "<verifier address>"` so the verifier is reused instead of deployed again.

## 4. Fund the vault, then send an ML-DSA-signed transaction
```powershell
$env:VAULT = "<QVault address>"
& $cast send $env:VAULT --value 0.002ether --account qvault-deployer --rpc-url $rpc
$env:TO = "<recipient address>"; $env:VALUE = "1000000000000000"
& $forge script script/ExecuteQVault.s.sol --rpc-url $rpc --account qvault-deployer --broadcast
```
The deployer account here only pays gas. The authorization comes from the ML-DSA signature from `OWNER_SEED`. Check the result at https://explorer.testnet.chain.robinhood.com.

## Cost notes
On testnet, `eth_estimateGas` for one verify can be around 23.8M. This is because testnet charges an L1 data fee per byte of calldata, and an ML-DSA-65 signature is 3.3 KB. The execution itself is about 3.8M (key already registered). On mainnet, the L1 fee per byte was 0 wei when checked. If that number goes up, the large signature size will become the biggest part of the cost.

## Mainnet beta (chain 4663)
The contract is **not audited**. The wallet limits this beta to 0.05 ETH per vault (a warning in the UI, and the agent allowance is at most 0.05 ETH/day, ETH only). That limit is only in the wallet; the contract itself accepts any amount.

Until there is a shared verifier, every mainnet wallet deploys its own key factory and verifier when it creates a vault (about 22.5M gas). So that users can reuse one verifier, deploy it once with a **mainnet-only** deployer wallet that holds only as much ETH as needed:
```powershell
$rpc = "https://rpc.mainnet.chain.robinhood.com"
& $forge script script/DeployQVault.s.sol --rpc-url $rpc --account qvault-mainnet --broadcast
```
Check the `MLDSAVerifier` address at https://robinhoodchain.blockscout.com, then verify its source there. Only after that may the address be written in the docs and made the wallet default. Never write an address that has not been checked in the explorer.
