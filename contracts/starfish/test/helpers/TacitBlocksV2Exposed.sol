// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, ITurns} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";

/// Test only: `TacitBlocksV2` with the internal constants that tests assert on readable.
contract TacitBlocksV2Exposed is TacitBlocksV2 {
    constructor(
        address[] memory set,
        address gov,
        bytes32 vk,
        ITurns turns,
        address tac,
        address dai,
        address wst,
        bytes32 emptyRoot,
        ITacitV2Hasher hasher
    )
        TacitBlocksV2(set, gov, vk, turns, 600, 10 minutes, tac, dai, wst, emptyRoot, [uint256(0), 0, 0, 0], bytes32(0), hasher, 0, 0)
    {}

    function stuckAfter() external pure returns (uint256) {
        return STUCK_AFTER;
    }

    function maxSpends() external pure returns (uint256) {
        return MAX_SPENDS;
    }
}
