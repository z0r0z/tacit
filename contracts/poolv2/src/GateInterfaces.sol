// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// The Bitcoin header relay as the gate reads it.
interface IGateRelay {
    function tip() external view returns (bytes32);
    function blockParent(bytes32 blockHash) external view returns (bytes32);
    function blockHeight(bytes32 blockHash) external view returns (uint256);
}

// How far below the settled anchor a batch tip may sit (about two weeks of Bitcoin blocks); also the most one recovery walk takes.
uint256 constant GATE_REFLECTION_MAX_LAG = 2016;

// A canonical block a lagging reflection may anchor a batch tip to instead of the matured relay anchor, the settled anchor it
// was walked from, and the walk in progress toward the next one. The gate keeps it; `IGateAncestry` only computes on it.
struct Ancestry {
    bytes32 checkpoint;
    bytes32 anchor;
    bytes32 cursor;
    bytes32 cursorAnchor;
}

/// The lagging-lane recovery walk, apart from the gate so the gate fits one transaction on a chain that prices code by the byte.
/// Both functions are views over the relay and the arguments: the gate passes its own state in and keeps what comes back, so
/// nobody calling this contract can change any gate's state, and a different implementation could only break the gate it was
/// deployed with, never another.
interface IGateAncestry {
    /// True iff `tip` may anchor a batch while the gate holds `checkpoint` (reached from `anchor`): within the lag of `settled`,
    /// or within the lag below `checkpoint` with `anchor` itself within the lag of, and an ancestor of, `settled`.
    function anchored(IGateRelay relay, bytes32 tip, bytes32 settled, bytes32 checkpoint, bytes32 anchor)
        external
        view
        returns (bool);

    /// The recovery state after one more walk of at most `maxSteps` parents from `settled` toward the block
    /// `GATE_REFLECTION_MAX_LAG` above `lastReflected`.
    function advance(IGateRelay relay, bytes32 lastReflected, bytes32 settled, Ancestry calldata a, uint256 maxSteps)
        external
        view
        returns (Ancestry memory);
}
