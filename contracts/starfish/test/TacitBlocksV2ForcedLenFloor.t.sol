// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {V2Fixture} from "./TacitBlocksV2Fuzz.t.sol";

/// @notice MIN_FORCED_LEN, the size floor a deployment sets so no forced entry is cheap to post: for any floor in range, the
///         queue takes exactly the lengths from max(floor, header) to MAX_FORCED_LEN, and a floor above MAX_FORCED_LEN never deploys.
contract TacitBlocksV2ForcedLenFloorTest is V2Fixture {
    function setUp() public {
        _base();
    }

    function _deployWithFloor(uint256 floor) internal returns (TacitBlocksV2) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        uint256[4] memory caps = [NONE, NONE, NONE, NONE];
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, WINDOW, FORCE_DELAY, address(tac), address(dai), address(wst), EMPTY_ROOT, caps, bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), floor);
    }

    function testFuzz_theFloorIsExact(uint256 floor) public {
        uint256 max = 126_976;
        floor = bound(floor, 0, max);
        chain = _deployWithFloor(floor);
        assertEq(chain.MIN_FORCED_LEN(), floor);
        assertEq(chain.MAX_FORCED_LEN(), max);
        uint256 lo = floor < 65 ? 65 : floor;

        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        chain.force(new bytes(lo - 1));
        chain.force(new bytes(lo));
        assertEq(chain.queued(), 1, "the least length the floor allows is taken");

        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        chain.force(new bytes(max + 1));
        chain.force(new bytes(max));
        assertEq(chain.queued(), 2, "and so is MAX_FORCED_LEN");
    }

    function test_aFloorAboveTheMaxNeverDeploys() public {
        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        _deployWithFloor(126_977);
    }
}
