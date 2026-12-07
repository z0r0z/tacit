// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @notice One verification stage of the zk shrink verifier (statement/prologue, masked GKR, zerocheck, reduction, jagged eval,
///         hiding WHIR), run by `ZkStreamBase` through STATICCALL, segment by segment, across `begin` and `step` transactions.
///
///         `ctx` is everything the verification carries between stages and transactions: the Fiat-Shamir transcript state and the
///         claims and points a later stage reads. Its layout belongs to the stages (the transcript agent fixes the prefix; see
///         `ZkCtx`); the framework never reads it, only hashes it into the record that links one transaction to the next.
///         `data` is exactly the packet bytes the plan gives this segment (field units already checked canonical, < p; a field is
///         4 bytes big-endian standard form, a hash 32 raw bytes, in proof-file order, see `e2e/zk/zkpacket.py`).
///
///         A stage reverts on any check that fails. The stage that runs last returns `ZkCtx.ACCEPT` (one word) as its final ctx.
interface IZkStage {
    function run(bytes32 digest, uint256 segment, bytes calldata ctx, bytes calldata data) external view returns (bytes memory next);
}

library ZkCtx {
    /// @notice The single word the final stage returns when the whole proof verified.
    bytes32 internal constant ACCEPT = keccak256("ziren-zk-shrink-accept-v1");
}
