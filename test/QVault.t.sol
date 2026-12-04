// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {ML_DSA_65} from "mldsa/IMLDSAVerifier.sol";
import {MLDSAKeyFactory} from "mldsa/MLDSAKeyFactory.sol";
import {MLDSAVerifier} from "mldsa/MLDSAVerifier.sol";
import {QVault} from "../src/QVault.sol";

contract MockToken {
    mapping(address => uint256) public balanceOf;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract QVaultTest is Test {
    // Test-only seeds. Never use a fixed seed for a real key.
    bytes32 constant SEED_A = keccak256("qvault test key A");
    bytes32 constant SEED_B = keccak256("qvault test key B");
    uint256 constant GAS = 1_000_000; // gas the signed call gets
    uint256 constant NO_DEADLINE = type(uint256).max;

    MLDSAKeyFactory factory;
    MLDSAVerifier verifier;
    QVault vault;
    bytes pkA;
    address bob = makeAddr("bob");
    address relayer = makeAddr("relayer");
    address agent = makeAddr("agent");

    function setUp() public {
        factory = new MLDSAKeyFactory();
        verifier = new MLDSAVerifier(address(factory));
        pkA = _pk(SEED_A);
        vault = new QVault(verifier, pkA);
        vm.deal(address(vault), 10 ether);
    }

    // ------------------------------------------------------------ helpers

    function _pk(bytes32 seed) internal returns (bytes memory) {
        string[] memory cmd = new string[](4);
        (cmd[0], cmd[1], cmd[2], cmd[3]) = ("node", "signer/sign.mjs", "pk", vm.toString(seed));
        return vm.ffi(cmd);
    }

    function _sign(bytes32 seed, bytes32 digest) internal returns (bytes memory) {
        string[] memory cmd = new string[](5);
        (cmd[0], cmd[1], cmd[2], cmd[3], cmd[4]) =
            ("node", "signer/sign.mjs", "sign", vm.toString(seed), vm.toString(digest));
        return vm.ffi(cmd);
    }

    /// Signs `to.call{value}(data)` with `seed` at the vault's current nonce and submits it as the relayer.
    function _exec(bytes32 seed, address to, uint256 value, bytes memory data) internal {
        bytes memory sig = _sign(seed, vault.executeDigest(to, value, data, GAS, vault.nonce(), NO_DEADLINE));
        vm.prank(relayer);
        vault.execute(to, value, data, GAS, NO_DEADLINE, sig);
    }

    function _setSession(uint256 limit, address token, uint64 expiry) internal {
        _exec(SEED_A, address(vault), 0, abi.encodeCall(QVault.setSession, (agent, token, limit, expiry)));
    }

    // ------------------------------------------------------------ owner path

    function test_signedTransfer_anyRelayerCanSubmit() public {
        _exec(SEED_A, bob, 1 ether, "");
        assertEq(bob.balance, 1 ether);
        assertEq(vault.nonce(), 1);
    }

    function test_rejects_replay() public {
        bytes32 d = vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE);
        bytes memory sig = _sign(SEED_A, d);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
    }

    function test_rejects_changedAmount() public {
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 9 ether, "", GAS, NO_DEADLINE, sig);
    }

    function test_rejects_flippedBit() public {
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        sig[500] ^= 0x01;
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
    }

    function test_rejects_otherKey() public {
        bytes memory sig = _sign(SEED_B, vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
    }

    function test_rejects_signatureForAnotherVault() public {
        QVault other = new QVault(verifier, pkA); // same key, different address
        bytes memory sig = _sign(SEED_A, other.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
    }

    function test_configOnlyThroughSignedExecute() public {
        vm.expectRevert(QVault.OnlySelf.selector);
        vault.setSession(agent, address(0), 1 ether, type(uint64).max);
        vm.expectRevert(QVault.OnlySelf.selector);
        vault.rotateKey(_pk(SEED_B));
    }

    function test_failedCallKeepsNonce() public {
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 100 ether, "", GAS, 0, NO_DEADLINE)); // more than the vault holds
        vm.expectRevert();
        vault.execute(bob, 100 ether, "", GAS, NO_DEADLINE, sig);
        assertEq(vault.nonce(), 0);
    }

    function test_rotateKey_keepsAddress() public {
        address before = address(vault);
        bytes memory pkB = _pk(SEED_B);
        _exec(SEED_A, address(vault), 0, abi.encodeCall(QVault.rotateKey, (pkB)));
        assertEq(vault.keyHash(), keccak256(pkB));
        assertEq(address(vault), before);

        bytes memory oldSig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, vault.nonce(), NO_DEADLINE));
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, oldSig);

        _exec(SEED_B, bob, 1 ether, "");
        assertEq(bob.balance, 1 ether);
    }

    function test_rejects_pastDeadline() public {
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 0, dl));
        vm.warp(dl + 1);
        vm.expectRevert(QVault.Expired.selector);
        vault.execute(bob, 1 ether, "", GAS, dl, sig);
    }

    function test_rejects_changedGasLimit() public {
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        vm.expectRevert(QVault.BadSignature.selector);
        vault.execute(bob, 1 ether, "", 30_000, NO_DEADLINE, sig);
    }

    function test_rejects_relayerStarvingTheCall() public {
        uint256 big = 5_000_000;
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", big, 0, NO_DEADLINE));
        vm.expectRevert(QVault.NotEnoughGas.selector);
        vault.execute{gas: 12_000_000}(bob, 1 ether, "", big, NO_DEADLINE, sig); // ~9.3M goes to verification
        assertEq(vault.nonce(), 0);
    }

    function test_rejects_badVerifier() public {
        vm.expectRevert(QVault.BadVerifier.selector);
        new QVault(MLDSAVerifier(makeAddr("eoa")), pkA);
    }

    function test_rejects_wrongKeyLength() public {
        vm.expectRevert(QVault.BadKey.selector);
        new QVault(verifier, new bytes(1312)); // ML-DSA-44 size
    }

    // ------------------------------------------------------------ agent session

    function test_session_ethCap() public {
        _setSession(1 ether, address(0), type(uint64).max);
        vm.startPrank(agent);
        vault.spend(bob, 0.6 ether);
        vault.spend(bob, 0.4 ether);
        vm.expectRevert(QVault.OverDailyLimit.selector);
        vault.spend(bob, 1);
        vm.warp(block.timestamp + 1 days); // new UTC day
        vault.spend(bob, 1 ether);
        vm.stopPrank();
        assertEq(bob.balance, 2 ether);
    }

    function test_session_updateKeepsTodaysSpending() public {
        _setSession(1 ether, address(0), type(uint64).max);
        vm.prank(agent);
        vault.spend(bob, 1 ether);
        _setSession(0.5 ether, address(0), type(uint64).max); // owner tightens the cap
        vm.prank(agent);
        vm.expectRevert(QVault.OverDailyLimit.selector);
        vault.spend(bob, 1);
    }

    function test_session_tokenCap() public {
        MockToken usdg = new MockToken();
        usdg.mint(address(vault), 1000e6);
        _setSession(5e6, address(usdg), type(uint64).max);
        vm.startPrank(agent);
        vault.spend(bob, 5e6);
        vm.expectRevert(QVault.OverDailyLimit.selector);
        vault.spend(bob, 1);
        vm.stopPrank();
        assertEq(usdg.balanceOf(bob), 5e6);
    }

    function test_session_onlyAgent_notExpired_revocable() public {
        _setSession(1 ether, address(0), uint64(block.timestamp + 1 hours));
        vm.prank(bob);
        vm.expectRevert(QVault.NotSession.selector);
        vault.spend(bob, 1);

        vm.warp(block.timestamp + 1 hours);
        vm.prank(agent);
        vm.expectRevert(QVault.SessionExpired.selector);
        vault.spend(bob, 1);

        // revoke
        _exec(SEED_A, address(vault), 0, abi.encodeCall(QVault.setSession, (address(0), address(0), 0, 0)));
        vm.prank(agent);
        vm.expectRevert(QVault.NotSession.selector);
        vault.spend(bob, 1);
    }

    function test_session_tokenWithoutCode() public {
        _setSession(1 ether, makeAddr("notAToken"), type(uint64).max);
        vm.prank(agent);
        vm.expectRevert(QVault.TransferFailed.selector);
        vault.spend(bob, 1);
    }

    // ------------------------------------------------------------ gas

    function test_gas_signedTransfer() public {
        bytes memory sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 0, NO_DEADLINE));
        uint256 g = gasleft();
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
        console.log("execute, key not registered:", g - gasleft());

        g = gasleft();
        factory.registerA(ML_DSA_65, pkA); // one-time, permissionless
        factory.registerT(ML_DSA_65, pkA);
        console.log("register key (registerA + registerT):", g - gasleft());
        sig = _sign(SEED_A, vault.executeDigest(bob, 1 ether, "", GAS, 1, NO_DEADLINE));
        g = gasleft();
        vault.execute(bob, 1 ether, "", GAS, NO_DEADLINE, sig);
        console.log("execute, key registered:", g - gasleft());

        _setSession(1 ether, address(0), type(uint64).max);
        vm.prank(agent);
        g = gasleft();
        vault.spend(bob, 0.1 ether);
        console.log("agent spend (no PQ signature):", g - gasleft());
    }
}
