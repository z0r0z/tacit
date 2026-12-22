// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title IZirenStream
/// @notice The streaming Ziren shrink entry's external surface, the ONE place in this tree that fixes its call signatures. The
///         generator builds the entry with `--two-step --dfs-merkle --merge-first-step` (`programs/ziren-entry.sh`, `ENTRY_FLAGS`):
///         `begin` runs every kernel on the wire and also takes the first WHIR step's chunk, so a statement settles in `begin` plus
///         the steps from index 1 (the build's `native.json` `two_step.abi` reads `begin-steps-v5-merged-dfs`). `ZirenStreamGate`
///         calls the entry through this interface and the deploy script's entry check reads its selectors from it, so a change of
///         the entry's shape is a change here and in `ENTRY_FLAGS`, and the leader's `ZIREN_BEGIN_SIGNATURE`
///         (`starfish-leader/ziren.mjs`) follows.
interface IZirenStream {
    /// @param wire the packet with every WHIR-only value blank, sent with the entry's transport (the entry's own first argument)
    /// @param digest SHA-256 of the block's public values
    /// @param chunk the first WHIR step's chunk (fields, hash dictionary commands and the depth-first payload of its rounds)
    /// @return next the state the first remaining step (index 1) is given
    function begin(bytes calldata wire, bytes32 digest, bytes calldata chunk) external returns (bytes memory next);
    /// @dev Steps are numbered by the entry: with the merged `begin` the first one sent is index 1.
    function step(uint256 index, bytes calldata state, bytes calldata chunk) external returns (bytes memory next);
    function verify(bytes calldata proofPacket, bytes32 digest) external view returns (bool);
}
