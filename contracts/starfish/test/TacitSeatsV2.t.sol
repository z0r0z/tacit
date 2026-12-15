// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitSeatsV2, IERC20Seats} from "../src/TacitSeatsV2.sol";

contract SeatToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external virtual returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// A token that tells a recipient it has been paid (a hook, as ERC-777 has): the recipient may call back into whatever paid it.
contract HookingSeatToken is SeatToken {
    bool public armed;
    bytes public lastAnswer;

    function arm() external {
        armed = true;
    }

    function transfer(address to, uint256 a) external override returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        if (armed && to.code.length != 0) {
            (, bytes memory ret) = to.call(abi.encodeWithSignature("tokensReceived()"));
            lastAnswer = ret;
        }
        return true;
    }
}

/// A seat holder that claims again when its stake arrives.
contract ReclaimingHolder {
    TacitSeatsV2 public seats;

    constructor(TacitSeatsV2 s) {
        seats = s;
    }

    function approveAll(SeatToken t) external {
        t.approve(address(seats), type(uint256).max);
    }

    function join() external {
        seats.join();
    }

    function leave(uint256 i) external {
        seats.leave(i);
    }

    function claim() external {
        seats.claim();
    }

    function tokensReceived() external {
        seats.claim();
    }
}

/// A chain's `tacToken()`, which a switch changes once.
contract SeatChain {
    address public tacToken;

    constructor(address t) {
        tacToken = t;
    }

    function switchTo(address t) external {
        tacToken = t;
    }
}

contract TacitSeatsV2Test is Test {
    SeatToken tac;
    TacitSeatsV2 seats;
    address house = address(0xA11CE);
    address stranger = address(0xBAD);
    uint256 constant SLOT = 50;
    uint256 constant EPOCH = SLOT * 16;

    function setUp() public {
        tac = new SeatToken();
        seats = new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 10, address(0));
        vm.roll(EPOCH * 100);
        tac.mint(stranger, 10_000e18);
        vm.prank(stranger);
        tac.approve(address(seats), type(uint256).max);
    }

    function _nextEpoch(uint256 at) internal {
        vm.roll((block.number / EPOCH + 1) * EPOCH + at);
    }

    function test_houseLeadsAnEmptyDraw() public {
        assertEq(seats.turn(), house);
        _nextEpoch(1);
        vm.prevrandao(bytes32(uint256(7)));
        assertEq(seats.turn(), house);
    }

    function test_oneStrangerNeverLeadsEverySlot() public {
        vm.prank(stranger);
        seats.join();
        _nextEpoch(1);
        vm.prevrandao(bytes32(uint256(42)));
        seats.turn();
        assertEq(seats.draw(), 11);
        uint256 theirs;
        uint256 start = block.number;
        for (uint256 k; k < 16; k++) {
            address l = seats.leaderAt(start + k * SLOT);
            assertTrue(l == house || l == stranger);
            if (l == stranger) theirs++;
        }
        assertLt(theirs, 16);
    }

    function test_strangerShareOverManyEpochsIsAboutOneInEleven() public {
        vm.prank(stranger);
        seats.join();
        uint256 theirs;
        uint256 total;
        for (uint256 r; r < 40; r++) {
            _nextEpoch(1);
            vm.prevrandao(keccak256(abi.encode(r)));
            seats.turn();
            uint256 start = block.number;
            for (uint256 k; k < 16; k++) {
                if (seats.leaderAt(start + k * SLOT) == stranger) theirs++;
                total++;
            }
        }
        // expected 640/11 = 58
        assertGt(theirs, 30);
        assertLt(theirs, 95);
    }

    function test_aMissedSeedLeavesTheHouseLeading() public {
        vm.prank(stranger);
        seats.join();
        _nextEpoch(5); // past the seed window, nobody kept it
        assertEq(seats.turn(), house);
        assertEq(seats.seedOf(block.number / EPOCH), bytes32(0));
    }

    function test_retireIsHouseOnlyOnceAndFromTheNextEpoch() public {
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(stranger);
        seats.retire();
        vm.prank(house);
        seats.retire();
        assertEq(seats.turn(), house);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.retire();
        _nextEpoch(1);
        assertEq(seats.turn(), address(0)); // nothing to draw: anyone may land
        vm.prank(stranger);
        seats.join();
        _nextEpoch(1);
        vm.prevrandao(bytes32(uint256(3)));
        assertEq(seats.turn(), stranger);
        _nextEpoch(5);
        assertEq(seats.turn(), address(0)); // missed seed after retiring: anyone
    }

    function test_joinLeaveClaim() public {
        vm.startPrank(stranger);
        uint256 i = seats.join();
        assertEq(seats.seatsOf(stranger), 1);
        seats.leave(i);
        vm.expectRevert(TacitSeatsV2.TooSoon.selector);
        seats.claim();
        vm.warp(block.timestamp + 7 days);
        seats.claim();
        vm.stopPrank();
        assertEq(tac.balanceOf(stranger), 10_000e18);
    }

    /// A claim deletes both of the caller's records before it pays either stake, so a token that calls the holder back as it pays the
    /// first finds nothing left to claim: the second stake is paid once, not once for the call back and once for the claim that went on.
    function test_aClaimIsPaidOnceWhateverTheTokenDoesAsItPays() public {
        HookingSeatToken old = new HookingSeatToken();
        SeatToken fresh = new SeatToken();
        SeatChain chain = new SeatChain(address(old));
        TacitSeatsV2 s = new TacitSeatsV2(IERC20Seats(address(old)), 1000e18, SLOT, house, 10, address(chain));
        ReclaimingHolder h = new ReclaimingHolder(s);
        old.mint(address(h), 1000e18);
        fresh.mint(address(h), 1000e18);
        // another holder's stake in the new token sits in the seats contract: what a double payment would take
        fresh.mint(stranger, 1000e18);
        h.approveAll(old);
        h.join(); // a TAC seat
        chain.switchTo(address(fresh));
        h.approveAll(fresh);
        h.join(); // a seat of the new token
        vm.startPrank(stranger);
        fresh.approve(address(s), type(uint256).max);
        s.join();
        vm.stopPrank();
        h.leave(1);
        h.leave(0);
        assertEq(fresh.balanceOf(address(s)), 2000e18);
        old.arm();
        vm.warp(block.timestamp + 7 days);
        h.claim();
        assertEq(old.balanceOf(address(h)), 1000e18, "the TAC stake back");
        assertEq(fresh.balanceOf(address(h)), 1000e18, "the new token's stake once, not twice");
        assertEq(fresh.balanceOf(address(s)), 1000e18, "the other holder's stake untouched");
        assertEq(bytes4(old.lastAnswer()), TacitSeatsV2.Nothing.selector, "the call back found nothing to claim");
        (uint192 a,) = s.leaving(address(h));
        (uint192 b,) = s.leavingSwitched(address(h));
        assertEq(uint256(a) + uint256(b), 0);
    }

    /// A seat joined after the chain switched its TAC locks the new token; one joined before stays in the TAC it locked, and each
    /// comes back in its own token.
    function test_stakeFollowsTheChainsTac() public {
        SeatToken fresh = new SeatToken();
        SeatChain chain = new SeatChain(address(tac));
        TacitSeatsV2 s = new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 10, address(chain));
        assertEq(s.stakeToken(), address(tac));
        tac.mint(stranger, 0);
        fresh.mint(stranger, 10_000e18);
        vm.startPrank(stranger);
        tac.approve(address(s), type(uint256).max);
        fresh.approve(address(s), type(uint256).max);
        s.join(); // before the switch: TAC
        assertEq(tac.balanceOf(address(s)), 1000e18);
        assertEq(s.tacSeatsOf(stranger), 1);
        vm.stopPrank();
        chain.switchTo(address(fresh));
        assertEq(s.stakeToken(), address(fresh));
        vm.startPrank(stranger);
        s.join(); // after: the new token, not TAC
        assertEq(fresh.balanceOf(address(s)), 1000e18);
        assertEq(tac.balanceOf(address(s)), 1000e18, "no more TAC locked");
        assertEq(s.seatsOf(stranger), 2);
        assertEq(s.tacSeatsOf(stranger), 1);
        // leaving: the TAC seat first, back in TAC
        s.leave(0);
        s.leave(0);
        assertEq(s.tacSeatsOf(stranger), 0);
        (uint192 a,) = s.leaving(stranger);
        (uint192 b,) = s.leavingSwitched(stranger);
        assertEq(uint256(a), 1000e18);
        assertEq(uint256(b), 1000e18);
        vm.expectRevert(TacitSeatsV2.TooSoon.selector);
        s.claim();
        vm.warp(block.timestamp + 7 days);
        s.claim();
        vm.stopPrank();
        assertEq(tac.balanceOf(stranger), 10_000e18);
        assertEq(fresh.balanceOf(stranger), 10_000e18);
        assertEq(tac.balanceOf(address(s)) + fresh.balanceOf(address(s)), 0);
    }

    /// A chain that is not deployed yet (or none) leaves TAC the stake.
    function test_noChainCodeMeansTac() public {
        TacitSeatsV2 s = new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 10, address(0xC0DE));
        assertEq(s.stakeToken(), address(tac));
    }

    function test_badTerms() public {
        vm.expectRevert(TacitSeatsV2.BadTerms.selector);
        new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, address(0), 10, address(0));
        vm.expectRevert(TacitSeatsV2.BadTerms.selector);
        new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 0, address(0));
    }

    // ──────────────────── the house changes hands in two steps ────────────────────

    address newHouse = address(0xB0B);

    /// The house proposes and the proposed accepts.
    function _handOver() internal {
        vm.prank(house);
        seats.proposeHouse(newHouse);
        vm.prank(newHouse);
        seats.acceptHouse();
    }

    function test_theHouseHandsOverInTwoSteps() public {
        assertEq(seats.house(), house);
        assertEq(seats.proposedHouse(), address(0));
        vm.expectEmit(true, true, false, false, address(seats));
        emit TacitSeatsV2.HouseProposed(house, newHouse);
        vm.prank(house);
        seats.proposeHouse(newHouse);
        assertEq(seats.proposedHouse(), newHouse);
        assertEq(seats.house(), house, "a proposal changes nothing");
        assertEq(seats.turn(), house);
        vm.expectEmit(true, true, false, false, address(seats));
        emit TacitSeatsV2.HouseChanged(house, newHouse);
        vm.prank(newHouse);
        seats.acceptHouse();
        assertEq(seats.house(), newHouse);
        assertEq(seats.proposedHouse(), address(0), "the proposal is spent");
        assertEq(seats.turn(), newHouse, "it leads at once");
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.acceptHouse(); // a spent proposal cannot be accepted again
    }

    function test_onlyTheHouseProposesAndNeverTheZeroAddress() public {
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(stranger);
        seats.proposeHouse(newHouse);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.proposeHouse(newHouse);
        vm.expectRevert(TacitSeatsV2.BadTerms.selector);
        vm.prank(house);
        seats.proposeHouse(address(0));
        assertEq(seats.proposedHouse(), address(0));
        assertEq(seats.house(), house);
    }

    function test_onlyTheProposedAccepts() public {
        // with nothing proposed no one accepts: not the house, not the one it will name, not the zero address
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.acceptHouse();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.acceptHouse();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(address(0));
        seats.acceptHouse();
        vm.prank(house);
        seats.proposeHouse(newHouse);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(stranger);
        seats.acceptHouse();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house); // the proposer is not the proposed
        seats.acceptHouse();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(address(0));
        seats.acceptHouse();
        assertEq(seats.house(), house);
        assertEq(seats.proposedHouse(), newHouse);
    }

    function test_theHouseCancelsOrReplacesAProposal() public {
        vm.expectRevert(TacitSeatsV2.Nothing.selector);
        vm.prank(house);
        seats.cancelHouseProposal(); // nothing to cancel
        vm.prank(house);
        seats.proposeHouse(newHouse);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(stranger);
        seats.cancelHouseProposal();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse); // the proposed cannot withdraw it either
        seats.cancelHouseProposal();
        vm.expectEmit(true, true, false, false, address(seats));
        emit TacitSeatsV2.HouseProposed(house, address(0));
        vm.prank(house);
        seats.cancelHouseProposal();
        assertEq(seats.proposedHouse(), address(0));
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.acceptHouse(); // withdrawn: nothing to accept
        // a proposal replaced can no longer be accepted by the first
        vm.startPrank(house);
        seats.proposeHouse(newHouse);
        seats.proposeHouse(stranger);
        vm.stopPrank();
        assertEq(seats.proposedHouse(), stranger);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.acceptHouse();
        vm.prank(stranger);
        seats.acceptHouse();
        assertEq(seats.house(), stranger);
        assertEq(seats.proposedHouse(), address(0));
    }

    /// Until the proposed accepts the house is the house in everything: it leads, announces and retires.
    function test_theHouseKeepsItsRightsWhileAProposalIsOpen() public {
        vm.prank(house);
        seats.proposeHouse(newHouse);
        assertEq(seats.turn(), house);
        vm.prank(house);
        seats.announce("http://house");
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.announce("http://early"); // the proposed has no rights yet
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.retire();
        vm.prank(house);
        seats.retire();
        // a proposal survives a retirement, and its acceptance changes only who holds the role
        vm.prank(newHouse);
        seats.acceptHouse();
        assertEq(seats.house(), newHouse);
    }

    function test_afterTheHandoverTheOldHouseHasNoRights() public {
        _handOver();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.retire();
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.announce("http://old");
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.proposeHouse(house);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.cancelHouseProposal();
        // the new house announces and retires
        vm.expectEmit(true, false, false, true, address(seats));
        emit TacitSeatsV2.Endpoint(newHouse, "http://new");
        vm.prank(newHouse);
        seats.announce("http://new");
        vm.prank(newHouse);
        seats.retire();
        _nextEpoch(1);
        assertEq(seats.turn(), address(0)); // retired: no leader, anyone lands
    }

    /// The new house hands over again, and can hand back.
    function test_theHouseCanChangeHandsAgain() public {
        _handOver();
        vm.startPrank(newHouse);
        seats.proposeHouse(house);
        vm.stopPrank();
        vm.prank(house);
        seats.acceptHouse();
        assertEq(seats.house(), house);
        assertEq(seats.turn(), house);
    }

    /// The draw, the seeds, the epochs and the seats do not know who the house is: after a handover each slot has the same leader, the house's
    /// slots excepted, which are the new house's, past slots of the epoch included.
    function test_theDrawAndTheSeedAreUnchangedByAHandover() public {
        vm.prank(stranger);
        seats.join();
        _nextEpoch(1);
        vm.prevrandao(bytes32(uint256(42)));
        seats.turn();
        uint256 e = seats.epoch();
        bytes32 seed = seats.seedOf(e);
        uint256 draw = seats.draw();
        uint256 count = seats.seats();
        uint256 start = e * EPOCH;
        address[16] memory led;
        uint256 houseSlots;
        for (uint256 k; k < 16; k++) {
            led[k] = seats.leaderAt(start + k * SLOT);
            if (led[k] == house) houseSlots++;
        }
        assertGt(houseSlots, 0, "the house leads some slot");
        _handOver();
        assertEq(seats.epoch(), e);
        assertEq(seats.seedOf(e), seed, "the seed");
        assertEq(seats.draw(), draw, "the draw");
        assertEq(seats.seats(), count, "the seats");
        assertEq(seats.HOUSE_SEATS(), 10);
        for (uint256 k; k < 16; k++) {
            assertEq(seats.leaderAt(start + k * SLOT), led[k] == house ? newHouse : led[k], "each slot's leader");
        }
        // the next epoch draws the same way
        _nextEpoch(1);
        vm.prevrandao(bytes32(uint256(43)));
        address l = seats.turn();
        assertTrue(l == newHouse || l == stranger);
        assertEq(seats.draw(), draw);
        for (uint256 k; k < 16; k++) {
            address m = seats.leaderAt(seats.epoch() * EPOCH + k * SLOT);
            assertTrue(m == newHouse || m == stranger, "no slot is led by the old house");
        }
    }

    /// The standing seats and a retirement belong to the role: they pass with it.
    function test_theRetirementPassesWithTheRole() public {
        vm.prank(house);
        seats.retire();
        uint64 gone = seats.houseGoneFrom();
        assertGt(gone, 0);
        _handOver();
        assertEq(seats.houseGoneFrom(), gone);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(newHouse);
        seats.retire(); // retired once, for good
        _nextEpoch(1);
        assertEq(seats.turn(), address(0));
        assertEq(seats.draw(), 0);
        // the new house still announces
        vm.prank(newHouse);
        seats.announce("http://new");
    }

    /// A missed seed leaves the house leading, the new one.
    function test_aMissedSeedLeavesTheNewHouseLeading() public {
        vm.prank(stranger);
        seats.join();
        _handOver();
        _nextEpoch(5);
        assertEq(seats.turn(), newHouse);
    }

    function testFuzz_onlyTheHouseProposesAndOnlyTheProposedAccepts(address who, address next) public {
        vm.assume(who != house && next != address(0) && next != house && who != next);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(who);
        seats.proposeHouse(next);
        vm.prank(house);
        seats.proposeHouse(next);
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(who);
        seats.acceptHouse();
        assertEq(seats.house(), house);
        vm.prank(next);
        seats.acceptHouse();
        assertEq(seats.house(), next);
        assertEq(seats.proposedHouse(), address(0));
        vm.expectRevert(TacitSeatsV2.NotYours.selector);
        vm.prank(house);
        seats.proposeHouse(who); // the old house is out (unless it is the new one, which the assume rules out)
    }

    function test_turnGasWhenTheHouseLeads() public {
        uint256 g = gasleft();
        seats.turn();
        uint256 used = g - gasleft();
        emit log_named_uint("turn() gas, the house leading, empty draw", used);
        // The bound says this turn is a handful of storage reads: no seed write (that alone is a 22,100 SSTORE) and no loop over seats.
        // The figure is a gasleft delta inside one test, so it depends on the EIP-2929 schedule the test runs under: forge 1.5.1 without
        // `--isolate` keeps what `setUp` touched warm (13,784), forge 1.10.1 (and 1.5.1 with `--isolate`) charge the account and each slot
        // cold, as a real transaction does (34,836 to 34,848; the alpha's Seats measures 34,685 the same way). 40,000 is the cold figure plus
        // headroom, so the bound holds under either and still fails on a seed write or a loop.
        assertLt(used, 40_000);
    }

    function testFuzz_turnNeverReverts(uint256 b, bytes32 r, uint8 joins) public {
        joins = uint8(bound(joins, 0, 5));
        for (uint256 k; k < joins; k++) {
            vm.prank(stranger);
            seats.join();
        }
        vm.roll(bound(b, block.number, block.number + EPOCH * 50));
        vm.prevrandao(r);
        address l = seats.turn();
        assertTrue(l == house || l == stranger);
    }
}
