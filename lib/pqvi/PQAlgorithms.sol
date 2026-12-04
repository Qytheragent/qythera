// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title PQAlgorithms — the algorithm ids `IPQVerifier` understands
/// @notice An id is `family << 8 | variant`. Ids are permanent: one is never reused or
///         renumbered, and a new scheme or parameter set gets a new id. Zero is never a
///         valid id, so an uninitialised value cannot select an algorithm by accident.
///
///         family 0x01  ML-DSA   FIPS 204
///         family 0x02  SLH-DSA  FIPS 205 (variants 0x01–0x06 SHA2, 0x11–0x16 SHAKE)
///         family 0x03  FN-DSA   FIPS 206 (Falcon)
library PQAlgorithms {
    // ── ML-DSA (FIPS 204) ────────────────────────────────────────────────────
    uint256 internal constant ML_DSA_44 = 0x0101;
    uint256 internal constant ML_DSA_65 = 0x0102;
    uint256 internal constant ML_DSA_87 = 0x0103;

    // ── SLH-DSA (FIPS 205), SHA2 instantiations ──────────────────────────────
    uint256 internal constant SLH_DSA_SHA2_128S = 0x0201;
    uint256 internal constant SLH_DSA_SHA2_128F = 0x0202;
    uint256 internal constant SLH_DSA_SHA2_192S = 0x0203;
    uint256 internal constant SLH_DSA_SHA2_192F = 0x0204;
    uint256 internal constant SLH_DSA_SHA2_256S = 0x0205;
    uint256 internal constant SLH_DSA_SHA2_256F = 0x0206;

    // ── SLH-DSA (FIPS 205), SHAKE instantiations ─────────────────────────────
    uint256 internal constant SLH_DSA_SHAKE_128S = 0x0211;
    uint256 internal constant SLH_DSA_SHAKE_128F = 0x0212;
    uint256 internal constant SLH_DSA_SHAKE_192S = 0x0213;
    uint256 internal constant SLH_DSA_SHAKE_192F = 0x0214;
    uint256 internal constant SLH_DSA_SHAKE_256S = 0x0215;
    uint256 internal constant SLH_DSA_SHAKE_256F = 0x0216;

    // ── FN-DSA (FIPS 206, Falcon) ────────────────────────────────────────────
    uint256 internal constant FN_DSA_512 = 0x0301;
    uint256 internal constant FN_DSA_1024 = 0x0302;

    /// @notice Whether `algorithm` is an id this registry defines.
    function isDefined(uint256 algorithm) internal pure returns (bool) {
        uint256 family = algorithm >> 8;
        uint256 variant = algorithm & 0xff;
        if (family == 0x01) return variant >= 0x01 && variant <= 0x03;
        if (family == 0x02) return (variant >= 0x01 && variant <= 0x06) || (variant >= 0x11 && variant <= 0x16);
        if (family == 0x03) return variant == 0x01 || variant == 0x02;
        return false;
    }
}
