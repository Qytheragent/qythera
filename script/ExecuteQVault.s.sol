// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {QVault} from "../src/QVault.sol";

/// Signs one `execute` with the ML-DSA-65 owner seed (via signer/sign.mjs) and sends it.
/// The broadcasting account only pays gas; the ML-DSA signature is what authorises.
///   VAULT, TO (required); VALUE in wei, DATA hex, GAS_LIMIT (optional)
///   OWNER_SEED (required) the 32-byte seed from `node signer/sign.mjs new`
contract ExecuteQVault is Script {
    function run() external {
        QVault vault = QVault(payable(vm.envAddress("VAULT")));
        address to = vm.envAddress("TO");
        uint256 value = vm.envOr("VALUE", uint256(0));
        bytes memory data = vm.envOr("DATA", new bytes(0));
        uint256 gasLimit = vm.envOr("GAS_LIMIT", uint256(100_000));
        uint256 deadline = block.timestamp + 30 minutes;

        bytes32 digest = vault.executeDigest(to, value, data, gasLimit, vault.nonce(), deadline);
        string[] memory cmd = new string[](5);
        (cmd[0], cmd[1], cmd[2], cmd[3], cmd[4]) =
            ("node", "signer/sign.mjs", "sign", vm.envString("OWNER_SEED"), vm.toString(digest));
        bytes memory sig = vm.ffi(cmd);

        vm.startBroadcast();
        vault.execute(to, value, data, gasLimit, deadline, sig);
        vm.stopBroadcast();
        console.log("executed; vault nonce is now", vault.nonce());
    }
}
