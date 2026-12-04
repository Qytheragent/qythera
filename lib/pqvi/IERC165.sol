// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice ERC-165, declared here so this package has no dependencies.
interface IERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}
