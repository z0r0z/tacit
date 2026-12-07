// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes, TacitV2Box} from "../src/TacitV2Boxes.sol";
import {BlockVerifierStub, TurnsStub, TokenV2, TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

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
        (refund,,) = chain.pending(chain.depositKey(asset, shares, amount, bytes32(uint256(0xb0d1)), alice));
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

/// Boxes on a chain that moves: when a box can no longer complete it goes back at once, its refund address may take it back at any
/// time, its deadline is bounded, and no box names a refund address that could not pass a refund on.
contract TacitV2BoxesOnAChainTest is TacitBlocksV2Base {
    TacitV2Boxes boxes;

    function _intent(bytes32 asset, uint256 amount, uint256 deadlineIn) internal view returns (TacitV2Boxes.Intent memory) {
        return TacitV2Boxes.Intent(asset, amount, amount, bytes32(uint256(0xb0d1)), carol, uint64(block.timestamp + deadlineIn));
    }

    /// Ordinary exits leave their 10 bps in each pool: every rate rises above one.
    function _raiseRates() internal {
        Blk memory b = _still();
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), 1e8 - 1e5, bob));
            b.pool[a] -= 1e8 - 1e5;
            b.shares[a] -= 1e8;
        }
        _land(b);
    }

    /// A box that can no longer complete goes back at once, by anyone's call: its deposit stale at the chain's rate (no block lowers
    /// it), a token the chain does not take for its asset (paid by mistake, or TAC from before a switch), or a retired chain. A box
    /// that can still complete waits for its deadline.
    function test_aBoxThatCanNoLongerCompleteGoesBackAtOnce() public {
        _seed();
        boxes = new TacitV2Boxes(chain);
        TacitV2Boxes.Intent memory stale = _intent(DAI, 1e8, 20 days);
        dai.mint(boxes.boxOf(stale), 1e8 * UNIT);
        tac.mint(boxes.boxOf(stale), 5e18); // paid by mistake
        vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(stale, address(dai));
        boxes.reclaim(stale, address(tac));
        assertEq(tac.balanceOf(carol), 5e18, "a token the box never deposits goes back at once");
        _raiseRates();
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        boxes.complete(stale);
        boxes.reclaim(stale, address(dai));
        assertEq(dai.balanceOf(carol), 1e8 * UNIT, "a stale box goes back at once");

        // TAC from before a switch (priced with room at the raised rate, so not stale)
        TacitV2Boxes.Intent memory old = _intent(TAC, 1e9, 20 days);
        old.shares = 9.9e8;
        tac.mint(boxes.boxOf(old), 1e9 * UNIT);
        vm.prank(gov);
        chain.switchTac();
        boxes.reclaim(old, address(tac));
        assertEq(tac.balanceOf(carol), 5e18 + 1e9 * UNIT);

        // a retired chain takes no box in
        TacitV2Boxes.Intent memory eth = _intent(ETH, 3e7, 20 days);
        eth.shares = 2.9e7;
        vm.deal(boxes.boxOf(eth), 0.3 ether);
        vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(eth, address(0));
        vm.prank(gov);
        chain.retire(address(v1));
        boxes.reclaim(eth, address(0));
        assertEq(carol.balance, 0.3 ether);
    }

    /// The refund address takes its box back whenever it asks, a box that could complete included.
    function test_theRefundAddressTakesItsBoxBackAtAnyTime() public {
        boxes = new TacitV2Boxes(chain);
        TacitV2Boxes.Intent memory i = _intent(DAI, 1e8, 20 days);
        dai.mint(boxes.boxOf(i), 1e8 * UNIT);
        vm.prank(bob);
        vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(i, address(dai));
        vm.prank(carol);
        boxes.reclaim(i, address(dai));
        assertEq(dai.balanceOf(carol), 1e8 * UNIT);
    }

    /// A box's deadline lies at most MAX_WAIT ahead: one further is no box's (no address, no completion), and what is paid to its
    /// address goes back at once.
    function test_aBoxsDeadlineIsBounded() public {
        uint256 t = T0;
        boxes = new TacitV2Boxes(chain);
        TacitV2Boxes.Intent memory far = _intent(DAI, 1e8, 30 days + 1);
        vm.expectRevert(TacitV2Boxes.BadIntent.selector);
        boxes.boxOf(far);
        address at = vm.computeCreate2Address(keccak256(abi.encode(far)), keccak256(type(TacitV2Box).creationCode), address(boxes));
        dai.mint(at, 1e8 * UNIT);
        vm.expectRevert(TacitV2Boxes.BadIntent.selector);
        boxes.complete(far);
        boxes.reclaim(far, address(dai));
        assertEq(dai.balanceOf(carol), 1e8 * UNIT);
        TacitV2Boxes.Intent memory most = _intent(DAI, 1e8, 30 days);
        dai.mint(boxes.boxOf(most), 1e8 * UNIT);
        vm.warp(t + 29 days);
        boxes.complete(most);
        assertEq(chain.pendingIn(DAI), 1e8);
    }

    /// No box names a refund address that could not pass a refund on: none, the boxes contract, the chain, or a token the chain
    /// holds (TAC before and after a switch, DAI, wstETH).
    function test_aBoxNeverNamesADeadEndForItsRefund() public {
        boxes = new TacitV2Boxes(chain);
        address[6] memory dead = [address(0), address(boxes), address(chain), address(tac), address(dai), address(wst)];
        for (uint256 k; k < dead.length; ++k) {
            TacitV2Boxes.Intent memory i = _intent(ETH, 3e7, 1 days);
            i.refund = dead[k];
            vm.expectRevert(TacitV2Boxes.BadIntent.selector);
            boxes.boxOf(i);
            vm.expectRevert(TacitV2Boxes.BadIntent.selector);
            boxes.complete(i);
        }
        vm.prank(gov);
        chain.switchTac();
        TacitV2Boxes.Intent memory j = _intent(ETH, 3e7, 1 days);
        j.refund = chain.tacToken();
        vm.expectRevert(TacitV2Boxes.BadIntent.selector);
        boxes.boxOf(j);
    }
}
