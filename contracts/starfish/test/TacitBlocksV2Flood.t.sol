// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// When `freeze` opens: the service clock (an entry's lag), the no-landing door and the pass-over door.
/// Times are literals from T0: under via_ir a read of block.timestamp may be made again after a vm.warp.
contract TacitBlocksV2FloodTest is TacitBlocksV2Base {
    uint256 constant FD = 10 minutes; // the base chain's FORCE_DELAY
    uint256 constant DUE = T0 + FD + 30 days; // the old rule's deadline of an entry posted at T0
    uint256 constant S = 450; // SERVICE_TIME
    uint256 constant FORCED_AT_SLOT = 7;

    function _post(uint256 n) internal {
        for (uint256 i; i < n; ++i) {
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), uint256(chain.queued())));
        }
    }

    /// Lands a block at `at` that reaches `done` entries, passing over the first `skip` of them.
    function _read(uint256 at, uint256 done, uint256 skip) internal {
        vm.warp(at);
        Blk memory b = _still();
        b.time = at;
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32(at | (skip << 224));
        chain.land(abi.encode(w), _proofs(), _lists(b));
        assertEq(chain.queueDone(), done);
    }

    /// Whether `freeze` is allowed at `at`. The stored digest is set to the genesis bytes' so only the time rule can refuse, and
    /// everything is undone after.
    function _freezable(uint256 at) internal returns (bool ok) {
        uint256 snap = vm.snapshotState();
        vm.warp(at);
        bytes memory s = _genesisState();
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        try chain.freeze(s, 0) {
            ok = true;
        } catch (bytes memory e) {
            assertEq(bytes4(e), TacitBlocksV2.NotStuck.selector, "refused for another reason");
        }
        vm.revertToState(snap);
    }

    /// Whether `freeze` is allowed at `at` on entry `i`, undone after.
    function _freezableOn(uint256 i, uint256 at) internal returns (bool ok) {
        uint256 snap = vm.snapshotState();
        vm.warp(at);
        bytes memory s = _genesisState();
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        try chain.freeze(s, i) {
            ok = true;
        } catch (bytes memory e) {
            assertEq(bytes4(e), TacitBlocksV2.NotStuck.selector, "refused for another reason");
        }
        vm.revertToState(snap);
    }

    function _opensExactlyAt(uint256 at) internal {
        assertFalse(_freezable(at - 1), "open a second early");
        assertTrue(_freezable(at), "shut at its second");
    }

    // ── never earlier, unchanged where there is no queue ──

    function test_anIdleChainIsNeverFreezable() public {
        assertFalse(_freezable(T0 + 3650 days));
    }

    function test_aLoneEntryFreezesAsBefore() public {
        _post(1);
        _opensExactlyAt(DUE);
    }

    function testFuzz_neverEarlierThanTheOldRule(uint8 n, uint32 gap, uint8 read, uint40 wait) public {
        uint256 count = bound(n, 6, 60);
        uint256 g = bound(gap, 0, 2000);
        uint256 t = T0;
        for (uint256 i; i < count; ++i) {
            vm.warp(t);
            _post(1);
            t += g;
        }
        uint256 done = bound(read, 4, count - 1); // at least MAX_FORCED: everything is overdue when the block lands
        _read(t + FD, done, 0);
        uint256 at = t + FD + bound(wait, 0, 500 days);
        if (_freezable(at)) assertGe(at, chain.queuedAt(done) + FD + 30 days);
        // and always open once MAX_LAG has passed too
        assertTrue(_freezable(chain.queuedAt(done) + FD + 365 days));
    }

    // ── the service clock ──

    function test_aBurstMovesTheHeadsDeadlineByWhatIsAheadOfIt() public {
        _post(400);
        _read(DUE - 1 hours, 100, 0);
        assertFalse(_freezable(DUE), "the old rule's second");
        _opensExactlyAt(DUE + 100 * S);
    }

    function test_aQueueReadAtTheServiceRateIsNeverFreezable() public {
        _post(400);
        for (uint256 k; k + 4 < 400; k += 4) {
            uint256 last = DUE + k * S - 1;
            assertFalse(_freezable(last), "behind, though served at the rate");
            _read(last, k + 4, 0);
        }
    }

    function test_entriesPostedSlowerThanTheRateEarnNoLag() public {
        for (uint256 i; i < 40; ++i) {
            vm.warp(T0 + i * (S + 50));
            _post(1);
        }
        uint256 head = T0 + 39 * (S + 50) + FD + 30 days;
        _read(head - 1 hours, 39, 0);
        _opensExactlyAt(head);
    }

    function test_aBurstAlreadyReadEarnsNothingForWhoComesAfter() public {
        _post(200);
        _read(T0 + FD, 200, 0);
        vm.warp(T0 + FD + 1);
        _post(5);
        uint256 due = T0 + FD + 1 + FD + 30 days;
        _read(due - 1 hours, 204, 0);
        _opensExactlyAt(due + 4 * S);
    }

    function test_theLagIsCapped() public {
        uint256 n = 100_000;
        // n entries standing unread, the last of them already at the cap: written into storage, since posting them would not fit a test
        uint256 q = uint256(vm.load(address(chain), bytes32(uint256(2))));
        vm.store(address(chain), bytes32(uint256(2)), bytes32(q | (n << 128)));
        vm.store(address(chain), keccak256(abi.encode(n - 1, FORCED_AT_SLOT)), bytes32(T0 | (uint256(335 days) << 71)));
        assertEq(chain.queued(), n);
        assertEq(chain.queuedAt(n - 1), T0, "forcedAt is not at the slot this test writes");
        _post(1);
        // everything ahead read an hour before the last entry's latest possible deadline
        q = uint256(vm.load(address(chain), bytes32(uint256(2))));
        uint256 land_ = DUE + 335 days - 1 hours;
        q = (q & ~(uint256(type(uint64).max) << 64) & ~(uint256(type(uint64).max) << 192)) | (land_ << 64) | (n << 192);
        vm.store(address(chain), bytes32(uint256(2)), bytes32(q));
        _opensExactlyAt(DUE + 335 days);
    }

    // ── a censor, and a chain nobody serves ──

    function test_aSlowReaderOfItsOwnJunkIsBoundedByWhatItPostedAhead() public {
        _post(41); // forty of the censor's, then the victim
        for (uint256 k = 1; k <= 4; ++k) {
            _read(T0 + FD + k * 7 days + k, 4 * k, 0);
        }
        _read(DUE - 1 hours, 20, 0);
        _opensExactlyAt(DUE + 20 * S);
    }

    function test_noLandingForStuckAfterOpensIt() public {
        _post(400);
        uint256 last = DUE - 7 days;
        _read(last, 300, 0);
        assertFalse(_freezable(DUE));
        _opensExactlyAt(last + 8 days);
    }

    function test_aPassOverComesBeforeTheNoLandingDoor() public {
        _post(400);
        uint256 last = T0 + FD + 24 days;
        _read(last, 399, 0);
        assertFalse(_freezable(last + 7 days), "past the old rule's second, inside the lag, a day short of the door");
        _read(last + 7 days, 400, 1);
    }

    /// The run's clause is for what was posted after the run began: a repost, behind junk that gives it a lag, is on the old rule.
    function test_aPassOverRunPutsTheOldRuleBack() public {
        _post(400);
        uint256 skipAt = T0 + FD + 7 days;
        _read(skipAt, 300, 1);
        vm.warp(skipAt + 1);
        _post(101); // a hundred more, then the repost, entry 500
        uint256 due = skipAt + 1 + FD + 30 days;
        _read(due - 1 hours, 500, 0);
        assertFalse(_freezableOn(500, due - 1), "open a second early");
        assertTrue(_freezableOn(500, due), "the repost waits its lag");
    }

    /// A flood that was already queued when a block passed an entry over keeps its lag: the pass-over does not open the freeze.
    function test_aPassOverDoesNotOpenTheFreezeOfAFloodAlreadyQueued() public {
        _post(400);
        _read(DUE - 7 days + 1 hours, 300, 0);
        _read(DUE + 1 hours, 305, 1); // passes entry 300 over and reads four
        assertFalse(_freezable(DUE + 1 hours), "open in the second of the pass-over");
        assertFalse(_freezableOn(399, DUE + 1 hours), "open on the last entry of the flood");
        _opensExactlyAt(DUE + 305 * S);
    }

    /// Naming an entry posted after the pass-over does not take the lag from a flood queued before it: the run's clause waits until
    /// every entry queued before the run has been reached.
    function test_anEntryPostedAfterThePassOverDoesNotOpenTheFreezeOfAFloodQueuedBeforeIt() public {
        _post(2000);
        uint256 skipAt = T0 + FD + 7 days;
        _read(skipAt, 5, 1); // passes entry 0 over, alone, and reads the four a block must
        vm.warp(skipAt + 1);
        _post(1); // entry 2000
        uint256 due = skipAt + 1 + FD + 30 days;
        _read(due - 1 hours, 1400, 0);
        assertFalse(_freezable(due), "the head is inside its lag");
        assertFalse(_freezableOn(2000, due), "open in front of 600 unread entries of the flood");
        _read(due + 1 hours, 1996, 0);
        assertFalse(_freezableOn(2000, due + 2 hours), "open in front of the flood's last four entries");
        _read(due + 3 hours, 2000, 0);
        assertTrue(_freezableOn(2000, due + 3 hours), "the flood is read: the run's clause is back");
    }

    /// While entries queued before the run are still unread, a later entry is still judged on its own lag, not theirs, and the
    /// 365-day bound stands.
    function test_anEntryBehindAnUnreadPreRunTailFreezesAtItsOwnLag() public {
        _post(1500);
        uint256 skipAt = T0 + FD + 7 days;
        _read(skipAt, 1480, 1);
        vm.warp(skipAt + 1);
        _post(1); // entry 1500, behind twenty unread entries from before the run
        uint256 posted = skipAt + 1;
        uint256 lag = uint256(vm.load(address(chain), keccak256(abi.encode(uint256(1500), FORCED_AT_SLOT)))) >> 71 & 0x1ffffff;
        assertGt(lag, 0);
        assertLe(lag, 20 * S, "the lag is more than what was unread ahead");
        uint256 due = posted + FD + 30 days + lag;
        _read(due - 1 hours, 1484, 0);
        assertFalse(_freezable(due), "the head is inside its lag");
        assertFalse(_freezableOn(1500, due - 1), "open a second early");
        assertTrue(_freezableOn(1500, due), "shut at its own deadline");
        assertTrue(_freezableOn(1500, posted + FD + 365 days), "shut at the backstop");
    }

    // ── a named entry ──

    /// An old burst read down to its tail: a victim posted behind the tail has a short lag and an early deadline, while the tail,
    /// which is the head, still carries the burst's. The freeze opens at the victim's deadline, on the victim's entry.
    function test_anOldBurstsTailDoesNotShieldALaterVictim() public {
        _post(400);
        _read(T0 + FD, 392, 0);
        vm.warp(T0 + FD + 1);
        _post(1); // the victim, entry 400, behind eight unread entries
        uint256 due = T0 + FD + 1 + FD + 30 days + 8 * S;
        _read(DUE - 1 hours, 396, 0);
        assertFalse(_freezable(due), "the head is a tail entry, still inside its lag");
        assertFalse(_freezableOn(400, due - 1), "open a second early");
        assertTrue(_freezableOn(400, due), "shut at the victim's deadline");
        assertFalse(_freezableOn(401, due + 3650 days), "no such entry");
    }

    /// Naming an entry already reached is naming the head, and naming a later entry is never earlier than the head's old deadline.
    function test_aReachedEntryNamedIsTheHead() public {
        _post(400);
        _read(DUE - 1 hours, 100, 0);
        assertFalse(_freezableOn(3, DUE + 100 * S - 1));
        assertTrue(_freezableOn(3, DUE + 100 * S));
    }

    // ── the packed word ──

    function test_escrowPosterAndLagShareAWord() public {
        uint256 max = 0x7fffffff * UNIT;
        vm.deal(alice, 3 * max);
        bytes memory p = abi.encodePacked(bytes32(0), ETH, uint8(0), hex"01");
        vm.startPrank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.force{value: max + UNIT}(p);
        chain.force{value: max}(p);
        chain.force{value: 7 * UNIT}(p);
        vm.stopPrank();
        assertEq(chain.forcedFee(0), 0x7fffffff);
        assertEq(chain.forcedFee(1), 7);
        assertEq(chain.forcedBy(1), alice);
        assertEq(chain.queuedAt(1), T0);
        assertEq(uint256(vm.load(address(chain), keccak256(abi.encode(uint256(1), FORCED_AT_SLOT)))) >> 71 & 0x1ffffff, S);
        vm.warp(DUE);
        bytes memory s = _genesisState();
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        chain.freeze(s, 0);
        chain.refundForced(1);
        assertEq(chain.owed(ETH, alice), 7 * UNIT);
        assertEq(chain.forcedFee(1), 0);
        assertEq(chain.forcedBy(1), alice);
        assertEq(uint256(vm.load(address(chain), keccak256(abi.encode(uint256(1), FORCED_AT_SLOT)))) >> 71 & 0x1ffffff, S);
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        chain.refundForced(1);
    }

    // ── the lens says what `land` says ──

    function testFuzz_theLensAgreesWithLand(uint8 n, uint8 doneSeed, uint8 skipSeed, uint32 wait, uint16 back) public {
        uint256 count = bound(n, 0, 12);
        _post(count);
        uint256 at = T0 + bound(wait, 0, 60 days);
        vm.warp(at);
        uint256 done = bound(doneSeed, 0, count);
        uint256 skip = bound(skipSeed, 0, done);
        Blk memory b = _still();
        b.time = at - bound(back, 0, 2 hours > at - T0 ? at - T0 : 2 hours);
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32(b.time | (skip << 224));
        bytes memory words = abi.encode(w);
        bytes memory said;
        try lens.check(alice, words) {} catch (bytes memory e) {
            said = e;
        }
        bytes memory did;
        try chain.land(words, _proofs(), _lists(b)) {} catch (bytes memory e) {
            did = e;
        }
        assertEq(said, did);
    }
}
