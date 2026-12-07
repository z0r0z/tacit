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

contract TacitSeatsV2Test is Test {
    SeatToken tac;
    TacitSeatsV2 seats;
    address house = address(0xA11CE);
    address stranger = address(0xBAD);
    uint256 constant SLOT = 50;
    uint256 constant EPOCH = SLOT * 16;

    function setUp() public {
        tac = new SeatToken();
        seats = new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 10);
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

    function test_badTerms() public {
        vm.expectRevert(TacitSeatsV2.BadTerms.selector);
        new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, address(0), 10);
        vm.expectRevert(TacitSeatsV2.BadTerms.selector);
        new TacitSeatsV2(IERC20Seats(address(tac)), 1000e18, SLOT, house, 0);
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
