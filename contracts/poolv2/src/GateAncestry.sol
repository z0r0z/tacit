// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IGateRelay, IGateAncestry, Ancestry, GATE_REFLECTION_MAX_LAG} from "./GateInterfaces.sol";

/// @title GateAncestry
/// @notice The recovery walk of `BridgeGate` for a lane more than GATE_REFLECTION_MAX_LAG blocks behind (ported from v1's
///         `advanceAncestry`). Stateless and immutable: every function is a view over the relay and what the gate passes in.
///         The checkpoint is the canonical block at height(lastReflected) + GATE_REFLECTION_MAX_LAG, the deepest one a batch
///         starting there can still reach; each walk takes at most that many parents from the settled anchor toward it, keeping
///         its progress in the cursor, and promotes the block it reaches to the checkpoint only on arrival, so the usable
///         checkpoint only ever changes to the best one for the lane's position. Canonicality is unchanged: every step is a
///         parent walk from the settled anchor, and a checkpoint or cursor counts only while its anchor is still the settled
///         anchor or an ancestor of it.
contract GateAncestry is IGateAncestry {
    error UnanchoredReflection();

    function anchored(IGateRelay relay, bytes32 tip, bytes32 settled, bytes32 checkpoint, bytes32 anchor)
        external
        view
        returns (bool)
    {
        // Heights pick the one walk that can succeed, so a recovering attest never pays for a bounded walk that was always
        // going to miss.
        uint256 hSettled = relay.blockHeight(settled);
        uint256 hTip = relay.blockHeight(tip);
        if (hTip == 0) return false;
        if (_within(hTip, hSettled)) return _isAncestorWithin(relay, tip, settled);
        return _within(hTip, relay.blockHeight(checkpoint)) && _within(relay.blockHeight(anchor), hSettled)
            && _isAncestorWithin(relay, anchor, settled) && _isAncestorWithin(relay, tip, checkpoint);
    }

    function advance(IGateRelay relay, bytes32 lastReflected, bytes32 settled, Ancestry calldata a, uint256 maxSteps)
        external
        view
        returns (Ancestry memory out)
    {
        uint256 lastHeight = relay.blockHeight(lastReflected);
        if (lastHeight == 0) revert UnanchoredReflection();
        uint256 target = lastHeight + GATE_REFLECTION_MAX_LAG;
        uint256 settledHeight = relay.blockHeight(settled);
        (bytes32 walk, bytes32 anchor) = (a.cursor, a.cursorAnchor);
        if (
            walk == 0 || relay.blockHeight(walk) < target || !_within(relay.blockHeight(anchor), settledHeight)
                || !_isAncestorWithin(relay, anchor, settled)
        ) (walk, anchor) = (settled, settled);
        uint256 height = relay.blockHeight(walk);
        uint256 steps = height > target ? height - target : 0;
        if (steps > maxSteps) steps = maxSteps;
        for (uint256 i; i < steps; ++i) {
            walk = relay.blockParent(walk);
            if (walk == 0) revert UnanchoredReflection();
        }
        out = a;
        if (height - steps <= target) {
            (out.checkpoint, out.anchor) = (walk, anchor);
            (out.cursor, out.cursorAnchor) = (bytes32(0), bytes32(0));
        } else {
            (out.cursor, out.cursorAnchor) = (walk, anchor);
        }
    }

    /// True iff `low` sits at most GATE_REFLECTION_MAX_LAG blocks below `high` (or at it).
    function _within(uint256 low, uint256 high) internal pure returns (bool) {
        return low <= high && high - low <= GATE_REFLECTION_MAX_LAG;
    }

    /// True iff `h` is `anchor` or within GATE_REFLECTION_MAX_LAG parents of it, walking the relay's canonical chain only.
    function _isAncestorWithin(IGateRelay relay, bytes32 h, bytes32 anchor) internal view returns (bool) {
        if (h == 0) return false;
        if (h == anchor) return true;
        bytes32 walk = anchor;
        for (uint256 i; i < GATE_REFLECTION_MAX_LAG; ++i) {
            walk = relay.blockParent(walk);
            if (walk == 0) return false;
            if (walk == h) return true;
        }
        return false;
    }
}
