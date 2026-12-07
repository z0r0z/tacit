// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

contract TacitV2BoxesTest is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address alice = address(0xA11CE);
    address anyone = address(0xA2);

    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    TacitBlocksV2 chain;
    TacitV2Boxes boxes;

    function setUp() public {
        vm.warp(1_800_000_000);
        address[] memory set = new address[](1);
        set[0] = address(new BlockVerifierStub());
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
        chain = new TacitBlocksV2(set, address(0x60F), bytes32(uint256(0x5bd)), new TurnsStub(), 600, 10 minutes, address(tac), address(dai), address(wst), bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE]);
        boxes = new TacitV2Boxes(chain);
    }

    function _intent(bytes32 asset, uint256 shares, uint256 amount) internal view returns (TacitV2Boxes.Intent memory) {
        return TacitV2Boxes.Intent(asset, shares, amount, bytes32(uint256(0xb0d1)), alice, uint64(block.timestamp + 7 days));
    }

    function _pendingRefund(bytes32 asset, uint256 shares, uint256 amount) internal view returns (address refund) {
        (refund,,) = chain.pending(keccak256(abi.encode(asset, shares, bytes32(uint256(0xb0d1)), amount)));
    }

    function test_anExitPaysTheBoxAndAnyoneCompletesIt() public {
        TacitV2Boxes.Intent memory i = _intent(TAC, 5e9, 5e9);
        address box = boxes.boxOf(i);
        assertEq(box.code.length, 0, "payable before it exists");
        tac.mint(box, 5e9 * UNIT); // what the live chain's withdraw sends the box
        vm.prank(anyone);
        boxes.complete(i);
        assertEq(_pendingRefund(TAC, 5e9, 5e9), alice, "the deposit the owner prepared, refundable to the owner");
        assertEq(tac.balanceOf(address(chain)), 5e9 * UNIT);
        assertEq(tac.balanceOf(box), 0);
    }

    function test_ethBoxesComplete() public {
        TacitV2Boxes.Intent memory i = _intent(ETH, 3e7, 3e7);
        vm.deal(boxes.boxOf(i), 0.3 ether); // a pool or Tornado withdrawal to the box
        boxes.complete(i);
        assertEq(_pendingRefund(ETH, 3e7, 3e7), alice);
        assertEq(address(chain).balance, 0.3 ether);
    }

    function test_daiAndWstethBoxesCompleteInTheirOwnToken() public {
        TokenV2[2] memory tokens = [dai, wst];
        bytes32[2] memory assets = [DAI, WST];
        for (uint256 k; k < 2; ++k) {
            TacitV2Boxes.Intent memory i = _intent(assets[k], 4e9, 4e9);
            address box = boxes.boxOf(i);
            tokens[k].mint(box, 4e9 * UNIT);
            tac.mint(box, 4e9 * UNIT); // paid in the wrong token too: it stays in the box
            vm.prank(anyone);
            boxes.complete(i);
            assertEq(_pendingRefund(assets[k], 4e9, 4e9), alice);
            assertEq(tokens[k].balanceOf(address(chain)), 4e9 * UNIT);
            assertEq(tokens[k].balanceOf(box), 0);
            assertEq(tac.balanceOf(box), 4e9 * UNIT);
        }
        assertEq(tac.balanceOf(address(chain)), 0);
        // an asset the chain does not hold has no box to complete
        TacitV2Boxes.Intent memory odd = _intent(bytes32(uint256(5)), 1, 1);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        boxes.complete(odd);
    }

    function test_otherTermsAreAnotherBox() public view {
        TacitV2Boxes.Intent memory i = _intent(TAC, 5e9, 5e9);
        address box = boxes.boxOf(i);
        i.amount = 5e9 + 1;
        assertTrue(boxes.boxOf(i) != box);
        i = _intent(TAC, 5e9, 5e9);
        i.refund = anyone;
        assertTrue(boxes.boxOf(i) != box);
        i = _intent(TAC, 5e9, 5e9);
        i.body = bytes32(uint256(1));
        assertTrue(boxes.boxOf(i) != box);
        assertTrue(boxes.boxOf(_intent(DAI, 5e9, 5e9)) != box);
    }

    function test_afterTheDeadlineABoxOnlyGoesBack() public {
        TacitV2Boxes.Intent memory i = _intent(TAC, 5e9, 5e9);
        tac.mint(boxes.boxOf(i), 5e9 * UNIT);
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2Boxes.TooLate.selector); // no one can push it into the chain ahead of the refund
        boxes.complete(i);
        boxes.reclaim(i, address(tac));
        assertEq(tac.balanceOf(alice), 5e9 * UNIT);
    }

    function test_anUnderpaidBoxDoesNotCompleteAndGoesBackAfterTheDeadline() public {
        TacitV2Boxes.Intent memory i = _intent(DAI, 5e9, 5e9);
        address box = boxes.boxOf(i);
        dai.mint(box, 5e9 * UNIT - 1);
        vm.expectRevert();
        boxes.complete(i);
        vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(i, address(dai));
        vm.warp(i.deadline + 1);
        boxes.reclaim(i, address(dai));
        assertEq(dai.balanceOf(alice), 5e9 * UNIT - 1);
    }
}
