// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IMLDSAVerifier, ML_DSA_65} from "mldsa/IMLDSAVerifier.sol";
import {MLDSAPublicKeys} from "mldsa/MLDSAPublicKeys.sol";

/// @title QVault: a smart account owned only by an ML-DSA-65 (FIPS 204) key.
/// @notice Every action is authorised by a post-quantum signature verified on-chain.
///         Anyone may submit a signed action (a relayer only pays gas, it cannot authorise).
///         No ECDSA key has power over the vault, except an optional agent session key
///         that can send at most `dailyLimit` of one asset per UTC day.
///         Key rotation keeps the vault address.
contract QVault {
    bytes32 private constant DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant EXECUTE_TYPEHASH =
        keccak256(
            "Execute(address to,uint256 value,bytes32 dataHash,uint256 gasLimit,uint256 nonce,uint256 deadline)"
        );
    uint256 private constant ML_DSA_65_PK_BYTES = 1952;

    IMLDSAVerifier public immutable VERIFIER;

    address public keyPointer; // ML-DSA-65 public key kept as contract code
    bytes32 public keyHash;
    uint256 public nonce;

    address public sessionKey;
    address public sessionToken; // address(0) = ETH
    uint256 public dailyLimit;
    uint64 public sessionExpiry;
    uint64 public spentDay;
    uint256 public spentToday;

    event Executed(uint256 indexed nonce, address indexed to, uint256 value);
    event KeyRotated(bytes32 indexed keyHash);
    event SessionSet(address indexed key, address indexed token, uint256 dailyLimit, uint64 expiry);
    event Spent(address indexed to, uint256 amount, uint256 spentToday);

    error BadSignature();
    error BadKey();
    error OnlySelf();
    error CallFailed(bytes reason);
    error NotSession();
    error SessionExpired();
    error OverDailyLimit();
    error TransferFailed();
    error Expired();
    error NotEnoughGas();
    error BadVerifier();

    modifier onlySelf() {
        if (msg.sender != address(this)) revert OnlySelf();
        _;
    }

    constructor(IMLDSAVerifier verifier, bytes memory ownerKey) {
        // The verifier can never be changed, so a wrong address would lock the funds forever.
        if (address(verifier).code.length == 0 || !verifier.supportsParamSet(ML_DSA_65)) revert BadVerifier();
        VERIFIER = verifier;
        _setKey(ownerKey);
    }

    receive() external payable {}

    // ---------------------------------------------------------------- owner (post-quantum)

    /// @notice Runs one call signed by the vault's ML-DSA-65 key. Config changes
    ///         (rotateKey, setSession) are calls to the vault itself.
    ///         The signature also fixes the gas the call gets (so a relayer cannot starve
    ///         it) and a deadline (so a signature that was never used cannot be used later).
    /// @dev A failed call reverts and leaves the nonce unused, so that signature stays
    ///      valid until its deadline; to cancel it sooner, sign another action with the same nonce.
    function execute(
        address to,
        uint256 value,
        bytes calldata data,
        uint256 gasLimit,
        uint256 deadline,
        bytes calldata signature
    ) external returns (bytes memory result) {
        if (block.timestamp > deadline) revert Expired();
        uint256 n = nonce;
        bytes32 digest = executeDigest(to, value, data, gasLimit, n, deadline);
        if (!VERIFIER.verify(ML_DSA_65, publicKey(), abi.encodePacked(digest), signature)) revert BadSignature();
        nonce = n + 1; // before the call: a re-entrant execute needs a signature for n + 1
        // EIP-150 passes at most 63/64 of what is left; demand enough that the call really gets gasLimit.
        if (gasleft() < gasLimit * 64 / 63 + 10_000) revert NotEnoughGas();
        bool ok;
        (ok, result) = to.call{value: value, gas: gasLimit}(data);
        if (!ok) revert CallFailed(result);
        emit Executed(n, to, value);
    }

    /// @notice The 32-byte EIP-712 digest the owner signs with ML-DSA-65 for `execute`.
    function executeDigest(
        address to,
        uint256 value,
        bytes calldata data,
        uint256 gasLimit,
        uint256 n,
        uint256 deadline
    ) public view returns (bytes32) {
        bytes32 domain = keccak256(
            abi.encode(DOMAIN_TYPEHASH, keccak256("QVault"), keccak256("1"), block.chainid, address(this))
        );
        bytes32 structHash =
            keccak256(abi.encode(EXECUTE_TYPEHASH, to, value, keccak256(data), gasLimit, n, deadline));
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function publicKey() public view returns (bytes memory) {
        return MLDSAPublicKeys.load(keyPointer);
    }

    /// @notice Replaces the owner key; the vault address stays the same.
    function rotateKey(bytes calldata newPublicKey) external onlySelf {
        _setKey(newPublicKey);
    }

    /// @notice Sets (or, with key = address(0), revokes) the agent session. What was already
    ///         spent today still counts unless the asset changes.
    function setSession(address key, address token, uint256 limit, uint64 expiry) external onlySelf {
        if (token != sessionToken) (spentDay, spentToday) = (uint64(block.timestamp / 1 days), 0);
        (sessionKey, sessionToken, dailyLimit, sessionExpiry) = (key, token, limit, expiry);
        emit SessionSet(key, token, limit, expiry);
    }

    // ---------------------------------------------------------------- agent (capped)

    /// @notice Lets the session key send up to `dailyLimit` of `sessionToken` per UTC day.
    function spend(address to, uint256 amount) external {
        if (msg.sender != sessionKey) revert NotSession(); // msg.sender is never 0, so a revoked session matches no one
        if (block.timestamp >= sessionExpiry) revert SessionExpired();
        uint64 today = uint64(block.timestamp / 1 days);
        if (today != spentDay) (spentDay, spentToday) = (today, 0);
        uint256 total = spentToday + amount;
        if (total > dailyLimit) revert OverDailyLimit();
        spentToday = total; // before the transfer, so re-entry still counts against the cap

        address token = sessionToken;
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            if (token.code.length == 0) revert TransferFailed();
            (bool ok, bytes memory ret) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount)); // transfer
            if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
        }
        emit Spent(to, amount, total);
    }

    // ---------------------------------------------------------------- internal

    function _setKey(bytes memory pk) private {
        if (pk.length != ML_DSA_65_PK_BYTES) revert BadKey();
        keyPointer = MLDSAPublicKeys.store(pk);
        keyHash = keccak256(pk);
        emit KeyRotated(keyHash);
    }
}
