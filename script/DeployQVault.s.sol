// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ML_DSA_65} from "mldsa/IMLDSAVerifier.sol";
import {MLDSAKeyFactory} from "mldsa/MLDSAKeyFactory.sol";
import {MLDSAVerifier} from "mldsa/MLDSAVerifier.sol";
import {QVault} from "../src/QVault.sol";

/// Deploys the ML-DSA factory + verifier (or reuses them), a QVault owned by OWNER_PK,
/// and registers the key with the factory so `execute` takes the ~3.8M-gas fast path.
///   OWNER_PK  (required) ML-DSA-65 public key, 0x + 1952 bytes: `node signer/sign.mjs pk <seed>`
///   VERIFIER  (optional) reuse an already deployed MLDSAVerifier
contract DeployQVault is Script {
    function run() external returns (QVault vault) {
        bytes memory pk = vm.envBytes("OWNER_PK");
        address existing = vm.envOr("VERIFIER", address(0));

        vm.startBroadcast();
        MLDSAVerifier verifier;
        MLDSAKeyFactory factory;
        if (existing == address(0)) {
            factory = new MLDSAKeyFactory();
            verifier = new MLDSAVerifier(address(factory));
        } else {
            verifier = MLDSAVerifier(existing);
            factory = MLDSAKeyFactory(verifier.FACTORY());
        }
        vault = new QVault(verifier, pk);
        factory.registerA(ML_DSA_65, pk);
        factory.registerT(ML_DSA_65, pk);
        vm.stopBroadcast();

        console.log("MLDSAKeyFactory:", address(factory));
        console.log("MLDSAVerifier:  ", address(verifier));
        console.log("QVault:         ", address(vault));
    }
}
