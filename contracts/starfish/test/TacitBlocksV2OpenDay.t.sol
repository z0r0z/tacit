// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// The open day: for 24 hours after a block that passed entries over, no queued entry is owed (`openUntil`).
/// Times are literals from T0: under via_ir a read of block.timestamp may be made again after a vm.warp.
contract TacitBlocksV2OpenDayTest is TacitBlocksV2Base {
    uint256 constant FD = 10 minutes; // the base chain's FORCE_DELAY
    uint256 constant WIN = 600; // the base chain's WINDOW
    uint256 constant FIRST = T0 + FD + 7 days; // the first pass-over of an entry posted at T0

    function _postAt(uint256 at) internal {
        vm.warp(at);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), uint256(chain.queued())));
    }

    function _wordsAt(Blk memory b, uint256 at, uint256 done, uint256 skip) internal view returns (bytes memory) {
        b.time = at;
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32(at | (skip << 224));
        return abi.encode(w);
    }

    /// A block mined at `at`, naming that time, reaching `done` and passing over the first `skip`: refused with `why`, or landed
    /// where `why` is zero. The lens is asked first and must say the same.
    function _try(uint256 at, uint256 done, uint256 skip, bytes4 why) internal {
        vm.warp(at);
        Blk memory b = _still();
        bytes memory words = _wordsAt(b, at, done, skip);
        bytes4 said;
        try lens.check(address(this), words) {} catch (bytes memory e) {
            said = bytes4(e);
        }
        assertEq(said, why, "the lens");
        if (why != bytes4(0)) vm.expectRevert(why);
        chain.land(words, _proofs(), _lists(b));
    }

    function _ok(uint256 at, uint256 done, uint256 skip) internal {
        _try(at, done, skip, bytes4(0));
    }

    function _owed(uint256 at, uint256 done) internal {
        _try(at, done, 0, TacitBlocksV2.QueueOverdue.selector);
    }

    function _early(uint256 at, uint256 done) internal {
        _try(at, done, 1, TacitBlocksV2.BadSkip.selector);
    }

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

    function _opensExactlyAt(uint256 i, uint256 at) internal {
        assertFalse(_freezableOn(i, at - 1), "open a second early");
        assertTrue(_freezableOn(i, at), "shut at its second");
    }

    /// Entry 0 posted at T0 and passed over at FIRST, with entry 1 posted 5 minutes before: not overdue then, so left queued.
    function _onePassed() internal {
        _postAt(T0);
        _postAt(FIRST - 5 minutes);
        _ok(FIRST, 1, 1);
        assertEq(chain.queueDone(), 1);
        assertEq(chain.openUntil(), FIRST + 1 days);
    }

    // ── what the day allows ──

    function test_withoutTheDayTheQueuedEntryWouldBeOwed() public {
        // the same queue with no pass-over behind it
        _postAt(T0);
        _owed(T0 + FD, 0);
    }

    function test_anOrdinaryBlockLandsWithTheBadEntryStillQueued() public {
        _onePassed();
        _ok(FIRST + 6 minutes, 1, 0); // entry 1 is overdue by now, and is not reached
        _ok(FIRST + 23 hours, 1, 0);
        assertEq(chain.queueDone(), 1);
        assertEq(chain.queued(), 2);
    }

    function test_notesExitAndMoveInsideTheDay() public {
        _seed();
        _postAt(T0);
        _postAt(FIRST - 5 minutes);
        _ok(FIRST, 1, 1);
        vm.warp(FIRST + 12 hours);
        address next = address(0x5ECC);
        Blk memory b = _still();
        b.exits = _exit(ETH, 1e8, bob);
        b.moves = _move(next, ETH, bytes32(uint256(7)), 5e7);
        b.totals = _total(next, ETH, 5e7);
        b.pool[0] -= 15e7;
        uint256 h = chain.height();
        chain.land(_wordsAt(b, FIRST + 12 hours, 1, 0), _proofs(), _lists(b));
        assertEq(bob.balance, 1e8 * UNIT, "the exit is paid");
        assertEq(chain.migrated(h + 1, next, ETH), 5e7, "the move is recorded");
        assertEq(chain.queueDone(), 1);
    }

    function test_nothingIsBackloggedInsideTheDay() public {
        _onePassed();
        vm.warp(FIRST + 2 hours);
        assertFalse(chain.backlogged());
        vm.warp(FIRST + 1 days - 1);
        assertFalse(chain.backlogged());
        vm.warp(FIRST + 1 days);
        assertTrue(chain.backlogged());
    }

    /// With nothing backlogged, the turn's leader keeps its WINDOW inside the day, and loses it to a backlog the second it ends.
    function test_theLeadersWindowHoldsInsideTheDay() public {
        _onePassed();
        _ok(FIRST + 1 days - 100, 1, 0);
        vm.mockCall(address(turns), abi.encodeWithSelector(bytes4(0x8b299903)), abi.encode(carol));
        vm.warp(FIRST + 1 days - 1);
        Blk memory b = _still();
        bytes memory words = _wordsAt(b, FIRST + 1 days - 1, 1, 0);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(FIRST + 1 days);
        words = _wordsAt(b, FIRST + 1 days, 2, 0);
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.queueDone(), 2);
    }

    // ── its end ──

    function test_theObligationReturnsAtTheDaysLastSecond() public {
        _onePassed();
        _ok(FIRST + 1 days - 1, 1, 0);
        _owed(FIRST + 1 days, 1);
        _owed(FIRST + 25 hours, 1);
        _ok(FIRST + 25 hours, 2, 0);
    }

    /// The day is the clock's: a block that names a time inside it and is mined after it owes its entries.
    function test_aBlockNamingATimeInsideTheDayOwesOnceMinedAfterIt() public {
        _onePassed();
        vm.warp(FIRST + 1 days);
        Blk memory b = _still();
        bytes memory words = _wordsAt(b, FIRST + 1 days - 30 minutes, 1, 0);
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    // ── it cannot be chained ──

    function test_onlyAPassOverMovesTheDay() public {
        _onePassed();
        _ok(FIRST + 1 hours, 1, 0);
        _ok(FIRST + 23 hours, 1, 0);
        assertEq(chain.openUntil(), FIRST + 1 days);
    }

    function test_anotherDayNeedsAWholeStall() public {
        _onePassed();
        uint256 last = FIRST + 1 days - 1;
        _ok(last, 1, 0);
        // from the day's end to the run's next pass-over, 14 days after the last landing: no block that stops short of the entry,
        // and none that passes it over
        uint256 next = last + 14 days;
        _owed(FIRST + 1 days, 1);
        _early(FIRST + 1 days, 2);
        _owed(FIRST + 8 days, 1);
        _early(FIRST + 8 days, 2);
        _owed(next - 1, 1);
        _early(next - 1, 2);
        assertEq(chain.openUntil(), FIRST + 1 days);
        _ok(next, 2, 1);
        assertEq(chain.openUntil(), next + 1 days);
    }

    function testFuzz_aPassOverIsNeverInsideAnOpenDay(uint32 landAfter, uint32 tryAfter) public {
        _postAt(T0);
        _postAt(FIRST - 5 minutes);
        _ok(FIRST, 1, 1);
        _ok(FIRST + bound(landAfter, 0, 1 days - 1), 1, 0);
        _early(FIRST + bound(tryAfter, 1 days, 14 days + 5 minutes - 1), 2);
    }

    // ── against the freeze ──

    /// Path A: each next entry posted 5 minutes before the pass-over of the one before, and a block landed in the last second of
    /// every open day, the worst for the next pass-over. Three are still passed over before the freeze; the fourth freezes.
    function test_pathAStillGetsItsThreePassOvers() public {
        _onePassed(); // U1 passed, U2 queued
        _ok(FIRST + 1 days - 1, 1, 0);
        uint256 second = FIRST + 1 days - 1 + 14 days;
        assertFalse(_freezableOn(1, second), "the freeze is shut at the second pass-over");
        _postAt(second - 5 minutes); // U3
        _early(second - 1, 2);
        _ok(second, 2, 1);
        _ok(second + 1 days - 1, 2, 0);
        uint256 third = second + 1 days - 1 + 28 days;
        uint256 opens = second - 5 minutes + FD + 30 days;
        assertEq(opens - third, 1 days + 5 minutes + 1, "a day to spare, of the two there were");
        assertFalse(_freezableOn(2, third), "the freeze is shut at the third pass-over");
        _postAt(third - 5 minutes); // U4
        _early(third - 1, 3);
        _ok(third, 3, 1);
        _ok(third + 1 days - 1, 3, 0);
        uint256 freezeAt = third - 5 minutes + FD + 30 days;
        _owed(third + 1 days, 3);
        _early(freezeAt, 4);
        _opensExactlyAt(3, freezeAt);
        assertLt(freezeAt, third + 1 days - 1 + 56 days);
    }

    /// The same without any landing in the open days, for the comparison: two days to spare at the third.
    function test_pathAWithNoLandingInTheDaysIsAsBefore() public {
        _onePassed();
        uint256 second = FIRST + 14 days + 5 minutes;
        _postAt(second - 5 minutes);
        _ok(second, 2, 1);
        uint256 third = second + 28 days + 5 minutes;
        assertEq(second - 5 minutes + FD + 30 days - third, 2 days);
        _postAt(third - 5 minutes);
        _ok(third, 3, 1);
    }

    /// A censor holding one user out, which reposts 5 minutes before each pass-over, and using every open day to the last second:
    /// the user's freeze comes later by the two open days it used before its first and second reposts were passed over, and the
    /// third open day adds nothing.
    function test_aCensorsExtraHoldIsBounded() public {
        _onePassed();
        _ok(FIRST + 1 days - 1, 1, 0);
        uint256 second = FIRST + 1 days - 1 + 14 days;
        _postAt(second - 5 minutes);
        _ok(second, 2, 1);
        _ok(second + 1 days - 1, 2, 0);
        uint256 third = second + 1 days - 1 + 28 days;
        _postAt(third - 5 minutes);
        _ok(third, 3, 1);
        _ok(third + 1 days - 1, 3, 0);
        uint256 withDays = third - 5 minutes + FD + 30 days;
        // with no landing in any open day, each pass-over comes at its wait, the second and third 5 minutes on for their entries' own
        uint256 without = FIRST + 14 days + 28 days + 10 minutes - 5 minutes + FD + 30 days;
        assertEq(withDays - without, 2 days - 2 - 10 minutes);
        assertLt(withDays - without, 2 days);
        _opensExactlyAt(3, withDays);
    }

    /// An entry with no lag keeps its deadline whatever lands in an open day.
    function test_landingsInTheDayDoNotMoveALoneEntrysDeadline() public {
        _postAt(T0);
        _postAt(T0 + 1 days);
        uint256 at = T0 + 1 days + FD + 7 days;
        _ok(at, 2, 2);
        _postAt(at + 1 hours);
        _ok(at + 1 days - 1, 2, 0);
        _opensExactlyAt(2, at + 1 hours + FD + 30 days);
    }

    // ── a known limit, older than the day: a pass-over that does not sweep ──

    /// The third unreadable entry posted `lead` before the second pass-over, behind four entries a block can read, and a lander
    /// that passes over one entry only and reads the four, leaving it queued and already overdue. Its freeze counts from its
    /// posting while its pass-over counts from the landing, so a long enough lead puts the freeze first.
    function _notSwept(uint256 lead, bool landInTheDay) internal returns (bool freezeFirst) {
        _onePassed();
        uint256 second = FIRST + 14 days + 5 minutes;
        for (uint256 k; k < 5; ++k) {
            _postAt(second - lead);
        }
        _ok(second, 6, 1);
        assertEq(chain.queued(), 7);
        uint256 last = second;
        if (landInTheDay) {
            last = second + 1 days - 1;
            _ok(last, 6, 0);
        }
        return _freezableOn(6, last + 28 days - 1);
    }

    function test_notSweptADayAndAHalfAheadNeedsALandingInTheDay() public {
        uint256 snap = vm.snapshotState();
        assertFalse(_notSwept(36 hours, false));
        vm.revertToState(snap);
        assertTrue(_notSwept(36 hours, true));
    }

    function test_notSweptMoreThanTwoDaysAheadFreezesFirstWithNoDayUsed() public {
        assertTrue(_notSwept(60 hours, false));
    }
}
