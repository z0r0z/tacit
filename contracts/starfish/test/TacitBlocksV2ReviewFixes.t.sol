// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// The runbook's TAC switch (docs/V2-DEPLOY-RUNBOOK.md, "TAC switch") and the deposit/cap rule it names, run on the contract as the
/// outside fix review's FR-1 and FR-9 ask: the TAC cap does not bound what `switchTac` mints (credits count against no cap), so the
/// runbook closes deposits first and pays every TAC credit in old TAC before it switches.
contract TacitBlocksV2ReviewFixesTest is TacitBlocksV2Base {
    /// An exit credit (5 TAC to bob) and a refund credit (a deposit funding 4 TAC for 1 TAC's shares at rate 1: 3 TAC back to alice).
    function _credits() internal {
        _seed(); // 1,000 TAC of notes, pool 1e11 units, shares 1e11
        bytes32 body = bytes32(uint256(77));
        _deposit(TAC, 1e8, 4e8, body);
        Blk memory b = _still();
        b.deposits = _dep(TAC, 1e8, 4e8, body);
        b.exits = _exit(TAC, 5e8, bob);
        (b.pool[1], b.shares[1]) = (1e11 + 1e8 - 5e8, 1e11 + 1e8 - 5e8);
        tac.setRefuses(bob, true); // TAC cannot be paid to bob, nor the refund to alice, as the block lands: credited
        tac.setRefuses(alice, true);
        _land(b);
        tac.setRefuses(bob, false);
        tac.setRefuses(alice, false);
        assertEq(chain.owed(TAC, bob), 5e8 * UNIT, "an exit's credit");
        assertEq(chain.owed(TAC, alice), 3e8 * UNIT, "a deposit's refund credit");
        assertEq(chain.totalOwed(TAC), 8e8 * UNIT);
        assertEq(chain.inChain(TAC), 1e11 + 1e8 - 5e8);
    }

    /// Without the credits paid first, the switch mints new TAC for them (the cap does not enter into it); with the runbook's steps the
    /// credits are paid in OLD TAC, whoever sends `withdraw`, and the switch mints the notes alone.
    function test_theRunbookPaysTacCreditsInOldTacBeforeTheSwitch() public {
        _credits();
        uint256 notes = chain.inChain(TAC) * UNIT;
        uint256 snap = vm.snapshotState();

        // what the old run book left open: the switch mints for the credits too, and withdraw then pays the NEW TAC
        vm.prank(gov);
        chain.switchTac(type(SwitchedTac).creationCode);
        assertEq(SwitchedTac(chain.tacToken()).totalSupply(), notes + 8e8 * UNIT, "credits are switched into new TAC");
        vm.revertToState(snap);

        // 1. the TAC cap to zero (the other caps as they were): no TAC deposit from here
        vm.prank(gov);
        chain.setCaps([NONE, uint256(0), NONE, NONE]);
        vm.prank(alice);
        tac.approve(address(chain), 1e8 * UNIT);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(TAC, 1e8, 1e8, bytes32(uint256(78)), alice);
        // 2. TIME_WINDOW past the change: a block's time is at most TIME_WINDOW old, so every landing is held to the zero cap
        uint256 capsFrom = chain.capsFrom();
        vm.warp(capsFrom + chain.TIME_WINDOW());
        // 3-4. nothing is pending (nothing was left pending here)
        assertEq(chain.pendingIn(TAC), 0);
        // 5. withdraw for every credited address, sent by a stranger: pays the OLD TAC
        uint256 oldBefore = tac.balanceOf(address(chain));
        vm.prank(carol);
        chain.withdraw(TAC, bob);
        vm.prank(carol);
        chain.withdraw(TAC, alice);
        assertEq(tac.balanceOf(bob), 5e8 * UNIT, "bob is paid in old TAC");
        assertEq(tac.balanceOf(address(chain)), oldBefore - 8e8 * UNIT);
        assertEq(chain.totalOwed(TAC), 0, "no credit is left to switch");
        // 6. the switch mints the notes alone
        vm.prank(gov);
        chain.switchTac(type(SwitchedTac).creationCode);
        assertEq(SwitchedTac(chain.tacToken()).totalSupply(), notes, "only the notes are switched");
        assertEq(chain.owed(TAC, bob), 0);
    }

    /// After step 2 no landing can take a TAC deposit in: a block timed before the cap change may land only until TIME_WINDOW after it (one
    /// second before that edge it still takes the deposit in, under the old cap), and a block timed at or after the change is held to the
    /// zero cap.
    function test_noLandingTakesATacDepositInOnceTheCapIsZeroAndTheWindowHasPassed() public {
        _seed();
        vm.warp(T0 + 100);
        bytes32 body = bytes32(uint256(79));
        _deposit(TAC, 1e8, 1e8, body); // pending before the change
        vm.prank(gov);
        chain.setCaps([NONE, uint256(0), NONE, NONE]);
        uint256 capsFrom = chain.capsFrom();
        Blk memory b = _still();
        b.deposits = _dep(TAC, 1e8, 1e8, body);
        (b.pool[1], b.shares[1]) = (1e11 + 1e8, 1e11 + 1e8);
        // a block timed a second before the change, proven under the old caps
        b.time = capsFrom - 1;
        uint256 snap = vm.snapshotState();
        vm.warp(capsFrom + chain.TIME_WINDOW() - 1);
        _land(b); // one second before the edge: it lands and takes the TAC deposit in
        assertEq(chain.inChain(TAC), 1e11 + 1e8);
        vm.revertToState(snap);
        vm.warp(capsFrom + chain.TIME_WINDOW()); // the edge of step 2
        bytes memory oldWords = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        bytes[] memory proofs = _proofs();
        vm.expectRevert(TacitBlocksV2.BadTime.selector);
        chain.land(oldWords, proofs, l);
        // a block timed after the change names the zero cap, and a deposit taken in under it is past the cap
        b.time = capsFrom;
        bytes memory newWords = _words(b);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.land(newWords, proofs, l);
    }

    /// FR-9: `deposit` tests the amount the depositor funds against the cap, where a landing counts only the shares' cost, so near a cap a
    /// deposit whose cost fits is refused. The run book says so to users.
    function test_aDepositIsTestedByItsFundedAmountNotItsCost() public {
        _seed(); // 2,000 DAI of notes (2e11 units), rate 1
        vm.prank(gov);
        chain.setCaps([NONE, NONE, 3_500e18, NONE]); // room 1.5e11
        vm.startPrank(alice);
        dai.approve(address(chain), type(uint256).max);
        // funds 2e11 for 1e11 shares: its cost (1e11) fits the room, its funded amount does not
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(DAI, 1e11, 2e11, bytes32(uint256(80)), alice);
        // funding 1.5e11 for the same shares is taken
        chain.deposit(DAI, 1e11, 15e10, bytes32(uint256(81)), alice);
        vm.stopPrank();
        assertEq(chain.pendingIn(DAI), 15e10);
    }
}
