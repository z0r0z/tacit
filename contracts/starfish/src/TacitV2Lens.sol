// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @title TacitV2Lens
/// @notice `check`, outside the core for EIP-170's sake: whether `lander` could land a block with these words now, up to its proofs
///         and lists, reverting with the error `land` would give. It restates what `TacitBlocksV2.land` and `_admit` check before any
///         proof, from the core's public getters alone. Advisory: nothing in the core reads it, and no landing depends on it. It holds
///         nothing and has no owner. `ZirenStreamGate` is deployed with this contract as its `BLOCKS`.
contract TacitV2Lens {
    TacitBlocksV2 public immutable CORE;

    constructor(TacitBlocksV2 core) {
        CORE = core;
    }

    function check(address lander, bytes calldata publicValues) external view {
        TacitBlocksV2 c = CORE;
        if (c.frozen()) revert TacitBlocksV2.Frozen();
        bool backlog;
        if (block.timestamp < uint256(c.lastLanded()) + c.WINDOW()) {
            backlog = c.backlogged();
            if (!backlog) {
                // `turn()` by a staticcall with a fixed allowance: no answer (the call writes, or fails) checks nothing
                address turns = address(c.TURNS());
                address lead;
                assembly ("memory-safe") {
                    mstore(0, 0x8b29990300000000000000000000000000000000000000000000000000000000)
                    let ok := staticcall(40000, turns, 0, 4, 0, 32)
                    if and(ok, eq(returndatasize(), 32)) { lead := and(mload(0), 0xffffffffffffffffffffffffffffffffffffffff) }
                }
                if (lead != address(0) && lander != lead) revert TacitBlocksV2.NotYourTurn();
            }
        }
        if (publicValues.length != 32 * 18) revert TacitBlocksV2.BadPublicValues();
        bytes32[18] memory w = abi.decode(publicValues, (bytes32[18]));
        if (w[0] != c.state() || w[2] != c.noteRoot()) revert TacitBlocksV2.NotOnTop();
        uint256 t = uint64(uint256(w[12]));
        if (block.timestamp < t || block.timestamp > t + c.TIME_WINDOW() || t < c.lastTime()) revert TacitBlocksV2.BadTime();
        address feeTo = address(uint160(uint256(w[12]) >> 64));
        if (feeTo != address(0) && _deadEnd(c, feeTo)) revert TacitBlocksV2.BadFeeTo();
        if (w[9] != c.SPEND_VK()) revert TacitBlocksV2.WrongRelation();
        uint256 done = uint256(w[10]);
        uint256 first = c.queueDone();
        uint256 queued = c.queued();
        if (done < first || done > queued || w[11] != c.queueHash(done)) revert TacitBlocksV2.BadQueue();
        uint256 skip = uint256(w[12]) >> 224;
        uint256 delay = c.FORCE_DELAY();
        if (skip != 0) {
            uint256 wait = c.skipWait();
            if (
                skip > done - first || t < uint256(c.lastLanded()) + wait || t < c.queuedAt(first) + delay + wait
                    || t < c.queuedAt(first + skip - 1) + delay
            ) revert TacitBlocksV2.BadSkip();
        }
        if (w[17] != c.capsAt(t)) revert TacitBlocksV2.WrongCaps();
        uint256 slack = c.OVERDUE_SLACK();
        uint256 judged = block.timestamp > t + slack ? block.timestamp - slack : t;
        if (block.timestamp >= c.openUntil() && done < queued && judged >= c.queuedAt(done) + delay && done - first - skip < c.MAX_FORCED()) {
            revert TacitBlocksV2.QueueOverdue();
        }
        if (backlog && done == first) revert TacitBlocksV2.QueueOverdue();
    }

    function _deadEnd(TacitBlocksV2 c, address to) internal view returns (bool) {
        return to == address(c) || to == c.TAC() || to == c.tacToken() || to == c.SWITCHED_TAC() || to == c.DAI() || to == c.WSTETH();
    }
}
