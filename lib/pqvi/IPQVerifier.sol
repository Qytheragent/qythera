// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "./IERC165.sol";

/// @title IPQVerifier — one interface for stateless post-quantum signature verifiers
/// @notice A contract that verifies signatures of one or more stateless post-quantum
///         schemes (ML-DSA, SLH-DSA, FN-DSA) answers through this interface, so a caller
///         can switch scheme or implementation without changing its own code. Which
///         scheme and parameter set a call means is the `algorithm` id, from the
///         registry in `PQAlgorithms`.
///
///         Stateful hash-based schemes (XMSS, XMSS^MT, LMS/HSS) deliberately do not fit:
///         each of their signatures consumes a one-time key the CALLER must record as
///         spent, so a bare yes/no would invite reuse. They keep their own interfaces.
///
///         Semantics every implementation must follow:
///         - The signature is over `message` as the scheme's *pure* external interface
///           with an EMPTY context string (FIPS 204 / FIPS 205 "pure" signing, not the
///           pre-hash variants). Callers should sign a 32-byte digest (e.g. EIP-712).
///         - `verify` never reverts on malformed input: wrong lengths, an unknown or
///           unsupported `algorithm`, or a signature that does not decode all return
///           `false`. A revert means an implementation bug, not a rejection.
///         - ERC-165: an implementation answers true for `type(IPQVerifier).interfaceId`
///           (0x97b4ac55: `verify` ^ `supportsAlgorithm`) and for ERC-165 itself (0x01ffc9a7).
///         - `verify` is a pure function of its arguments and the implementation's
///           immutable configuration. It has no side effects.
interface IPQVerifier is IERC165 {
    /// @notice Whether `signature` is a valid signature of `message` under `publicKey`,
    ///         for the scheme and parameter set `algorithm`.
    function verify(uint256 algorithm, bytes calldata publicKey, bytes calldata message, bytes calldata signature)
        external
        view
        returns (bool);

    /// @notice Whether this implementation verifies `algorithm`. For an id it does not
    ///         support, `verify` must return false.
    function supportsAlgorithm(uint256 algorithm) external view returns (bool);
}
