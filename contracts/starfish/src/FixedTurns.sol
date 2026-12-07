// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ITurns} from "./TacitBlocksV2.sol";

/// @title FixedTurns
/// @notice One leader for every turn, fixed at deployment. TacitBlocksV2 still lets anyone land once its window has passed since
///         the last landing or once a queued spend is overdue, so this leader can delay blocks but never stop them.
contract FixedTurns is ITurns {
    address public immutable LEADER;

    constructor(address leader) {
        require(leader != address(0));
        LEADER = leader;
    }

    function turn() external view returns (address) {
        return LEADER;
    }
}
