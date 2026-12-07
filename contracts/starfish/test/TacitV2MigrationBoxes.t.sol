// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2MigrationBoxes, TacitV2MigrationBox, ILiveTacitChain} from "../src/TacitV2MigrationBoxes.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockLiveChain, EthPayout} from "./TacitV2PeripheryMocks.sol";

contract TacitV2MigrationBoxesTest is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address keeper = address(0x4EE9);
    address carol = address(0xCA401);

    PermitToken tac;
    MockDai dai;
    MockWstEth wst;
    TacitBlocksV2 chain;
    MockLiveChain live;
    TacitV2MigrationBoxes boxes;
    EthPayout v1;

    function setUp() public {
        vm.warp(1_800_000_000);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, gov, bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE]
        );
        live = new MockLiveChain(address(tac));
        boxes = new TacitV2MigrationBoxes(chain, ILiveTacitChain(address(live)));
        v1 = new EthPayout();
        vm.deal(address(this), 1_000_000 ether);
    }

    function _intent(bytes32 asset, uint256 amount, uint256 tip, address tipTo) internal view returns (TacitV2MigrationBoxes.Intent memory) {
        return TacitV2MigrationBoxes.Intent(asset, amount, amount, bytes32(uint256(0xb0d1)), alice, uint64(block.timestamp + 3 days), tip, tipTo);
    }

    function _pendingRefund(TacitV2MigrationBoxes.Intent memory i) internal view returns (address refund) {
        (refund,,) = chain.pending(chain.depositKey(i.asset, i.shares, i.amount, i.body, i.refund));
    }

    function test_aTethWithdrawalPaysTheBoxAndAnyoneCompletesIt() public {
        // 0.3 ETH into v2 and 0.001 ETH for whoever completes it: the confidential pool pays tETH out as ETH
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0.001 ether, address(0));
        address box = boxes.boxOf(i);
        assertEq(box.code.length, 0, "payable before it exists");
        v1.pay{value: 0.301 ether}(box);
        vm.prank(keeper);
        boxes.complete(i);
        assertEq(_pendingRefund(i), alice, "the deposit the owner prepared, reclaimable by the owner");
        assertEq(address(chain).balance, 0.3 ether);
        assertEq(keeper.balance, 0.001 ether, "the tip the intent fixed, to whoever completed it");
        assertEq(box.balance, 0);
        assertEq(address(boxes).balance, 0);
    }

    function test_theTipGoesWhereTheIntentNamesIt() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0.001 ether, carol);
        v1.pay{value: 0.301 ether}(boxes.boxOf(i));
        vm.prank(keeper);
        boxes.complete(i);
        assertEq(carol.balance, 0.001 ether);
        assertEq(keeper.balance, 0);
    }

    function test_aLiveChainExitPaysATacBoxCompletedInOneCall() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(TAC, 5e9, 2e18, address(0));
        address box = boxes.boxOf(i);
        live.credit(box, 5e9 * UNIT + 2e18); // an exit to the box, landed: credited, not yet sent
        vm.prank(keeper);
        boxes.complete(i);
        assertEq(live.owed(box), 0, "the credit was sent on");
        assertEq(_pendingRefund(i), alice);
        assertEq(tac.balanceOf(address(chain)), 5e9 * UNIT);
        assertEq(tac.balanceOf(keeper), 2e18);
        assertEq(tac.balanceOf(box), 0);
    }

    function test_daiAndWstethBoxesCompleteInTheirOwnToken() public {
        dai.mint(boxes.boxOf(_intent(DAI, 4e9, 1e18, address(0))), 4e9 * UNIT + 1e18);
        wst.mint(boxes.boxOf(_intent(WST, 4e9, 1e15, address(0))), 4e9 * UNIT + 1e15);
        vm.startPrank(keeper);
        boxes.complete(_intent(DAI, 4e9, 1e18, address(0)));
        boxes.complete(_intent(WST, 4e9, 1e15, address(0)));
        vm.stopPrank();
        assertEq(dai.balanceOf(address(chain)), 4e9 * UNIT);
        assertEq(wst.balanceOf(address(chain)), 4e9 * UNIT);
        assertEq(dai.balanceOf(keeper), 1e18);
        assertEq(wst.balanceOf(keeper), 1e15);
    }

    function test_otherTermsAreAnotherBox() public view {
        address box = boxes.boxOf(_intent(ETH, 3e7, 1e15, address(0)));
        assertTrue(boxes.boxOf(_intent(ETH, 3e7, 1e15 + 1, address(0))) != box, "the tip");
        assertTrue(boxes.boxOf(_intent(ETH, 3e7, 1e15, keeper)) != box, "who gets it");
        assertTrue(boxes.boxOf(_intent(ETH, 3e7 + 1, 1e15, address(0))) != box, "the amount");
        assertTrue(boxes.boxOf(_intent(TAC, 3e7, 1e15, address(0))) != box, "the asset");
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 1e15, address(0));
        i.refund = carol;
        assertTrue(boxes.boxOf(i) != box, "the refund");
        i = _intent(ETH, 3e7, 1e15, address(0));
        i.deadline += 1;
        assertTrue(boxes.boxOf(i) != box, "the deadline");
        i = _intent(ETH, 3e7, 1e15, address(0));
        i.body = bytes32(uint256(1));
        assertTrue(boxes.boxOf(i) != box, "the body");
    }

    function test_anUnderpaidBoxWaitsThenGoesBack() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0.001 ether, address(0));
        address box = boxes.boxOf(i);
        v1.pay{value: 0.301 ether - 1}(box);
        vm.expectRevert(); // the box cannot release the deposit and the tip
        boxes.complete(i);
        vm.expectRevert(TacitV2MigrationBoxes.TooEarly.selector);
        boxes.reclaim(i, address(0));
        vm.warp(i.deadline + 1);
        boxes.reclaim(i, address(0));
        assertEq(alice.balance, 0.301 ether - 1);
        assertEq(box.balance, 0);
    }

    function test_afterTheDeadlineABoxOnlyGoesBack() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(TAC, 5e9, 2e18, address(0));
        address box = boxes.boxOf(i);
        live.credit(box, 5e9 * UNIT + 2e18);
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2MigrationBoxes.TooLate.selector); // no one can push it into the chain ahead of the refund
        boxes.complete(i);
        // the refund sends on the live chain's credit too
        boxes.reclaim(i, address(tac));
        assertEq(tac.balanceOf(alice), 5e9 * UNIT + 2e18);
        assertEq(live.owed(box), 0);
    }

    function test_aRetiredChainGivesBoxesBackAtOnce() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0, address(0));
        v1.pay{value: 0.3 ether}(boxes.boxOf(i));
        vm.prank(gov);
        chain.retire(address(boxes));
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        boxes.complete(i);
        boxes.reclaim(i, address(0)); // before the deadline: the chain takes no deposit again
        assertEq(alice.balance, 0.3 ether);
    }

    function test_whatABoxHoldsAboveTheDepositStaysForItsRefund() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0.001 ether, address(0));
        address box = boxes.boxOf(i);
        v1.pay{value: 0.5 ether}(box);
        boxes.complete(i);
        assertEq(box.balance, 0.199 ether);
        // a payment after the box exists arrives as well
        v1.pay{value: 0.2 ether}(box);
        // the deposit was made once: paid again, the box does not make it again
        vm.expectRevert(TacitBlocksV2.DepositPending.selector);
        boxes.complete(i);
        vm.warp(i.deadline + 1);
        boxes.reclaim(i, address(0));
        assertEq(alice.balance, 0.399 ether);
    }

    function test_aDepositTheChainRefusesLeavesTheBoxAsItWas() public {
        // more shares than the amount buys at the rate
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0, address(0));
        i.shares = 3e7 + 1;
        address box = boxes.boxOf(i);
        v1.pay{value: 0.3 ether}(box);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        boxes.complete(i);
        assertEq(box.balance, 0.3 ether);
        assertEq(box.code.length, 0);
    }

    /// No box names a refund or tip address that could not pass on what it gets: none for the refund, this contract, the chain, the
    /// live chain, or a token either chain holds (TAC before and after a switch, DAI, wstETH).
    function test_aBoxNeverNamesADeadEndForItsRefundOrTip() public {
        address[7] memory dead =
            [address(0), address(boxes), address(chain), address(live), address(tac), address(dai), address(wst)];
        for (uint256 k; k < dead.length; ++k) {
            TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0, address(0));
            i.refund = dead[k];
            vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
            boxes.boxOf(i);
            vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
            boxes.complete(i);
            if (dead[k] == address(0)) continue; // no tip address means whoever completes the box
            i = _intent(ETH, 3e7, 0.001 ether, dead[k]);
            vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
            boxes.boxOf(i);
            vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
            boxes.complete(i);
        }
        vm.prank(gov);
        chain.switchTac();
        TacitV2MigrationBoxes.Intent memory j = _intent(ETH, 3e7, 0, address(0));
        j.refund = chain.tacToken();
        vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
        boxes.boxOf(j);
        // and with no refund address there is nothing to give back to
        j = _intent(ETH, 3e7, 0, address(0));
        j.refund = address(0);
        vm.warp(j.deadline + 1);
        vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
        boxes.reclaim(j, address(0));
    }

    function test_theRefundAddressTakesItsBoxBackAtAnyTime() public {
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, 3e7, 0.001 ether, address(0));
        v1.pay{value: 0.301 ether}(boxes.boxOf(i));
        vm.prank(keeper);
        vm.expectRevert(TacitV2MigrationBoxes.TooEarly.selector);
        boxes.reclaim(i, address(0));
        vm.prank(alice);
        boxes.reclaim(i, address(0));
        assertEq(alice.balance, 0.301 ether);
    }

    /// A box's deadline lies at most MAX_WAIT ahead: one further is no box's (no address, no completion), and what is paid to its
    /// address goes back at once.
    function test_aBoxsDeadlineIsBounded() public {
        uint256 t = block.timestamp;
        TacitV2MigrationBoxes.Intent memory far = _intent(ETH, 3e7, 0, address(0));
        far.deadline = uint64(t + 30 days + 1);
        vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
        boxes.boxOf(far);
        address at = vm.computeCreate2Address(
            keccak256(abi.encode(far)), keccak256(type(TacitV2MigrationBox).creationCode), address(boxes)
        );
        v1.pay{value: 0.3 ether}(at);
        vm.expectRevert(TacitV2MigrationBoxes.BadIntent.selector);
        boxes.complete(far);
        vm.prank(keeper);
        boxes.reclaim(far, address(0));
        assertEq(alice.balance, 0.3 ether);
        TacitV2MigrationBoxes.Intent memory most = _intent(ETH, 3e7, 0, address(0));
        most.deadline = uint64(t + 30 days);
        v1.pay{value: 0.3 ether}(boxes.boxOf(most));
        vm.warp(t + 29 days);
        vm.prank(keeper);
        boxes.complete(most);
        assertEq(chain.pendingIn(ETH), 3e7);
    }

    /// A box that can no longer complete goes back at once, by anyone's call: a stale deposit (no block lowers a rate), a token the
    /// box never deposits (paid by mistake), and the live chain's TAC once v2 has switched TAC.
    function test_aBoxThatCanNoLongerCompleteGoesBackAtOnce() public {
        TacitV2MigrationBoxes.Intent memory stale = _intent(ETH, 3e7, 0, address(0));
        stale.shares = 3e7 + 1; // more shares than the amount buys at the genesis rate
        address box = boxes.boxOf(stale);
        v1.pay{value: 0.3 ether}(box);
        dai.mint(box, 5e18); // paid by mistake
        vm.startPrank(keeper);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        boxes.complete(stale);
        boxes.reclaim(stale, address(0));
        boxes.reclaim(stale, address(dai));
        vm.stopPrank();
        assertEq(alice.balance, 0.3 ether, "a stale box goes back at once");
        assertEq(dai.balanceOf(alice), 5e18, "a token the box never deposits goes back at once");

        TacitV2MigrationBoxes.Intent memory old = _intent(TAC, 1e9, 0, address(0));
        address oldBox = boxes.boxOf(old);
        live.credit(oldBox, 1e9 * UNIT);
        vm.prank(keeper);
        vm.expectRevert(TacitV2MigrationBoxes.TooEarly.selector);
        boxes.reclaim(old, address(tac));
        vm.prank(gov);
        chain.switchTac();
        vm.prank(keeper);
        boxes.reclaim(old, address(tac));
        assertEq(tac.balanceOf(alice), 1e9 * UNIT, "TAC from before a switch goes back at once, the live chain's credit first");
    }

    function testFuzz_completeMovesExactlyTheDepositAndTheTip(uint64 amount, uint96 tip, uint96 extra) public {
        amount = uint64(bound(amount, 1, 1e12));
        tip = uint96(bound(tip, 0, 10 ether));
        extra = uint96(bound(extra, 0, 10 ether));
        TacitV2MigrationBoxes.Intent memory i = _intent(ETH, amount, tip, address(0));
        address box = boxes.boxOf(i);
        v1.pay{value: uint256(amount) * UNIT + tip + extra}(box);
        vm.prank(keeper);
        boxes.complete(i);
        assertEq(address(chain).balance, uint256(amount) * UNIT);
        assertEq(keeper.balance, tip);
        assertEq(box.balance, extra);
        assertEq(address(boxes).balance, 0);
    }
}
