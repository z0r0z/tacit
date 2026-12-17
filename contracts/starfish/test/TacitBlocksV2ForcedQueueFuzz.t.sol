// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {V2Fixture} from "./TacitBlocksV2Fuzz.t.sol";

/// @notice Edge cases of the forced queue on its own: the hash chain over many entries posted at different times, and the
///         backlog clock, which only the oldest unserved entry drives.
contract TacitBlocksV2ForcedQueueFuzzTest is V2Fixture {
    event Forced(uint256 indexed index, address indexed by, bytes payload);

    function setUp() public {
        _base();
        chain = _deploy([NONE, NONE, NONE, NONE]);
    }

    /// A plain entry (no anchor, no deposit, no exit) of `len` bytes, filled from `seed`.
    function _entry(uint256 len, bytes32 seed) internal pure returns (bytes memory p) {
        p = new bytes(len);
        for (uint256 j = 65; j < len; j++) {
            p[j] = seed[j % 32];
        }
    }

    /// Up to 8 entries, each posted by a different sender after a fuzzed gap, chain exactly the domain-separated sha256 fold
    /// the block program recomputes: one per entry, in posting order, each stamped with the time it was posted and logged
    /// once with its own index and poster. Nothing else moves the queue.
    function testFuzz_theQueueHashFoldsEveryEntryInOrder(uint8 n, uint256[8] memory lens, uint32[8] memory gaps, bytes32 seed)
        public
    {
        n = uint8(bound(n, 1, 8));
        uint256 max = chain.MAX_FORCED_LEN();
        bytes32 head = chain.queueHash(0);
        uint256 t = T0;
        for (uint256 i = 0; i < n; i++) {
            t += bound(gaps[i], 0, 1 days);
            vm.warp(t);
            uint256 len = bound(lens[i], 65, i == 0 ? max : 4096);
            bytes memory p = _entry(len, keccak256(abi.encode(seed, i)));
            address who = address(uint160(0x1000 + i));
            vm.expectEmit(true, true, false, true, address(chain));
            emit Forced(i, who, p);
            vm.prank(who);
            chain.force(p);
            head = sha256(abi.encodePacked("tacit-v2-queue", head, sha256(p)));
            assertEq(chain.queueHash(i + 1), head, "the fold over every entry so far");
            assertEq(chain.queuedAt(i), t, "stamped with its own posting time");
            assertEq(chain.queued(), i + 1);
        }
        assertEq(chain.queueDone(), 0, "posting serves nothing");
        assertEq(chain.queueHash(n + 1), bytes32(0), "nothing past the last entry");
    }

    /// The fold binds order: the same two entries posted the other way round leave a different head.
    function testFuzz_swappingTwoEntriesChangesTheHead(bytes32 a, bytes32 b) public {
        vm.assume(a != b);
        bytes memory pa = _entry(97, a);
        bytes memory pb = _entry(97, b);
        vm.assume(keccak256(pa) != keccak256(pb));
        uint256 snap = vm.snapshotState();
        chain.force(pa);
        chain.force(pb);
        bytes32 ab = chain.queueHash(2);
        vm.revertToState(snap);
        chain.force(pb);
        chain.force(pa);
        assertTrue(chain.queueHash(2) != ab, "order is part of the commitment");
    }

    /// The backlog clock is the oldest unserved entry's: it turns exactly at FORCE_DELAY + WINDOW after that entry was posted,
    /// and entries posted after it neither start it again nor bring it forward.
    function testFuzz_backlogFollowsTheOldestEntryOnly(uint32 later, uint8 more, uint32 probe) public {
        uint256 posted = T0; // a constant, not block.timestamp: via_ir may re-read TIMESTAMP after a warp
        chain.force(_entry(65, bytes32(0)));
        uint256 due = posted + FORCE_DELAY + WINDOW;
        more = uint8(bound(more, 0, 5));
        uint256 t = posted;
        for (uint256 i = 0; i < more; i++) {
            t += bound(later, 1, 2 hours) / (i + 1);
            vm.warp(t);
            chain.force(_entry(65 + i, bytes32(i + 1)));
        }
        uint256 at = bound(probe, t, posted + 3 days);
        vm.warp(at);
        assertEq(chain.backlogged(), at >= due, "only the oldest entry's age counts");
        if (due > t) {
            vm.warp(due - 1);
            assertFalse(chain.backlogged(), "not one second early");
        }
        vm.warp(due > t ? due : t);
        assertTrue(chain.backlogged(), "exactly at FORCE_DELAY + WINDOW");
    }
}
