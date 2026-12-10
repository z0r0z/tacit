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

    function transfer(address to, uint256 a) external returns (bool) {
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
