// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {TacitV2Calls, TacitV2CallBox, ICallsCore, Intent, Call} from "../src/TacitV2Calls.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";
import {CallsDex, CallsToken} from "./TacitV2Calls.t.sol";

/// The router against the real core and the real deposit boxes: an exit that lands funds the escrow inside the landing, a keeper runs the
/// intent, the output goes to the owner's own deposit box and the owner's signature puts it back into the pool.
contract TacitV2CallsCoreTest is TacitBlocksV2Base {
    TacitV2Calls router;
    TacitV2Boxes boxes;
    CallsDex dex;
    uint256 constant OWNER_PK = 0xA11CE5;
    /// The bits a deposit body keeps clear (the chain refuses a body with any set).
    uint256 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    address owner;
    address keeper = address(0xBEE);

    function setUp() public override {
        super.setUp();
        router = new TacitV2Calls(ICallsCore(address(chain)), address(0), address(0));
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        dex = new CallsDex();
        vm.deal(address(dex), 1_000 ether);
        owner = vm.addr(OWNER_PK);
    }

    /// Exit `units` of ETH, swap half an ether of it for DAI at two to one, the DAI to the owner's DAI box and what is left of the ETH
    /// to the owner's ETH box.
    function _swapIntent(uint256 units, uint256 nonce) internal view returns (Intent memory i) {
        i.asset = ETH;
        i.amount = units * UNIT;
        i.bounty = 0.01 ether;
        i.calls = new Call[](1);
        i.calls[0] = Call({
            target: address(dex),
            value: 0.5 ether,
            token: address(0),
            amount: 0,
            push: false,
            data: abi.encodeCall(CallsDex.buyWithEth, (CallsToken(address(dai))))
        });
        i.outTokens = new address[](1);
        i.outTokens[0] = address(dai);
        i.minOuts = new uint256[](1);
        i.minOuts[0] = 1e18;
        i.to = boxes.boxOf(DAI, owner);
        i.refund = boxes.boxOf(ETH, owner);
        i.deadline = uint64(T0 + 1 days);
        i.nonce = nonce;
    }

    /// A block with one exit of `units` of `asset` to `to`, its pool and shares moved by it (the exit fee stays in the pool).
    function _exitBlock(bytes32 asset, uint256 units, address to) internal view returns (Blk memory b) {
        b = _still();
        b.exits = _exit(asset, units, to);
        uint256 a = uint256(asset) - 1;
        b.pool[a] -= units;
        b.shares[a] -= units + units / 1_000;
    }

    /// The whole loop: exit, landing pays the escrow, the keeper's `execute` swaps, the owner completes the DAI box into a deposit and
    /// a block takes it in.
    function test_exitSwapAndRedepositThroughTheOwnersBoxes() public {
        _seed();
        Intent memory i = _swapIntent(1e8, 1);
        address escrow = router.escrowOf(i);
        _land(_exitBlock(ETH, 1e8, escrow));
        assertEq(escrow.balance, 1 ether, "the landing paid the escrow");
        assertEq(chain.owed(ETH, escrow), 0, "pushed, not credited");

        vm.prank(keeper);
        router.execute(i);
        address daiBox = boxes.boxOf(DAI, owner);
        address ethBox = boxes.boxOf(ETH, owner);
        assertEq(dai.balanceOf(daiBox), 1e18, "the swap's output is in the owner's DAI box");
        assertEq(ethBox.balance, 1 ether - 0.01 ether - 0.5 ether, "the rest of the ETH is in the owner's ETH box");
        assertEq(keeper.balance, 0.01 ether, "the keeper's bounty");
        assertEq(escrow.balance, 0);

        // the owner signs the completion of the DAI box into a deposit of the whole output; anyone sends it
        bytes32 body = bytes32(uint256(keccak256("redeposit")) & ~BODY_TOP_BITS);
        uint64 until = uint64(T0 + 1 days);
        bytes32 digest = boxes.completeDigest(owner, DAI, 1e8, 1e8, body, owner, 0, address(0), until);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        vm.prank(keeper);
        boxes.complete(DAI, owner, 1e8, 1e8, body, owner, 0, address(0), until, abi.encodePacked(r, s, v));
        assertEq(dai.balanceOf(daiBox), 0);
        assertEq(dai.balanceOf(address(chain)), 2e11 * UNIT + 1e18, "the deposit is in the chain");
        Blk memory b = _still();
        b.deposits = _dep(DAI, 1e8, 1e8, body);
        b.refunds = new address[](1);
        b.refunds[0] = owner; // the refund address the owner signed
        b.pool[2] += 1e8;
        b.shares[2] += 1e8;
        (uint64 poolBefore,) = chain.pools(DAI);
        _land(b);
        (uint64 poolAfter,) = chain.pools(DAI);
        assertEq(poolAfter - poolBefore, 1e8, "the swap's output is back in the pool");
    }

    /// An exit the token refused is credited to the escrow by the landing; `execute` pulls it from the real core.
    function test_aCreditedExitIsPulledByTheRun() public {
        _seed();
        Intent memory i;
        i.asset = DAI;
        i.amount = 1e10 * UNIT; // 100 DAI
        i.to = owner;
        i.refund = owner;
        i.deadline = uint64(T0 + 1 days);
        i.nonce = 2;
        address escrow = router.escrowOf(i);
        dai.setRefuses(escrow, true);
        _land(_exitBlock(DAI, 1e10, escrow));
        assertEq(chain.owed(DAI, escrow), 1e10 * UNIT, "credited: the token refused the push");
        assertEq(dai.balanceOf(escrow), 0);
        dai.setRefuses(escrow, false);
        vm.prank(keeper);
        router.execute(i);
        assertEq(chain.owed(DAI, escrow), 0);
        assertEq(dai.balanceOf(owner), 1e10 * UNIT, "pulled and forwarded to the refund address");
    }

    /// Nobody runs the intent: after the deadline anyone sends the funds to the refund address, here the owner's own ETH box.
    function test_anUnrunExitIsRefundedToTheOwnersBoxAfterTheDeadline() public {
        _seed();
        Intent memory i = _swapIntent(1e8, 3);
        address escrow = router.escrowOf(i);
        _land(_exitBlock(ETH, 1e8, escrow));
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        vm.warp(T0 + 1 days + 1);
        router.refund(i, address(0));
        assertEq(boxes.boxOf(ETH, owner).balance, 1 ether);
        // the owner can move it out with the box's own signed reclaim, as any payment to the box
        uint64 until = uint64(T0 + 3 days);
        bytes32 digest = boxes.reclaimDigest(owner, ETH, address(0), owner, until);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(OWNER_PK, digest);
        vm.prank(keeper);
        boxes.reclaim(ETH, owner, address(0), owner, until, abi.encodePacked(r, s, v));
        assertEq(owner.balance, 1 ether);
    }

    /// A landing that pays an exit to an escrow is a landing like any other: the keeper's run is a later transaction, and a run that
    /// fails does not touch the chain.
    function test_aFailingRunLeavesTheChainAndTheFundsAlone() public {
        _seed();
        Intent memory i = _swapIntent(1e8, 4);
        i.minOuts[0] = 2e18; // the swap gives 1e18
        address escrow = router.escrowOf(i);
        _land(_exitBlock(ETH, 1e8, escrow));
        uint256 chainBalance = address(chain).balance;
        vm.prank(keeper);
        vm.expectRevert(TacitV2CallBox.ShortOutput.selector);
        router.execute(i);
        assertEq(escrow.balance, 1 ether);
        assertEq(address(chain).balance, chainBalance);
    }

    /// The core is not a target: no intent can call back into the chain from an escrow.
    function test_theChainIsNotATarget() public {
        _seed();
        Intent memory i;
        i.asset = ETH;
        i.amount = 1e8 * UNIT;
        i.to = owner;
        i.refund = owner;
        i.deadline = uint64(T0 + 1 days);
        i.nonce = 5;
        i.calls = new Call[](1);
        i.calls[0] = Call(address(chain), 0, address(0), 0, false, abi.encodeWithSignature("withdraw(bytes32,address)", ETH, owner));
        _land(_exitBlock(ETH, 1e8, router.escrowOf(i)));
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(i);
    }

    /// The router refuses an intent that names the chain as its refund (the chain would take the funds as a deposit it could not credit).
    function test_theChainIsNotAReceiver() public {
        Intent memory i;
        i.asset = ETH;
        i.amount = 1e8 * UNIT;
        i.refund = address(chain);
        i.deadline = uint64(T0 + 1 days);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
    }

    function test_gas_aFullRunAgainstTheRealCore() public {
        _seed();
        Intent memory i = _swapIntent(1e8, 6);
        address escrow = router.escrowOf(i);
        _land(_exitBlock(ETH, 1e8, escrow));
        uint256 g = gasleft();
        vm.prank(keeper);
        router.execute(i);
        emit log_named_uint("execute: pushed ETH exit, 1 swap, DAI to the owner's box, ETH change, bounty, box created", g - gasleft());
        // a credited token exit: the pull from the real core
        Intent memory t;
        t.asset = DAI;
        t.amount = 1e10 * UNIT;
        t.bounty = 1e18;
        t.to = owner;
        t.refund = boxes.boxOf(DAI, owner);
        t.deadline = uint64(T0 + 1 days);
        t.nonce = 7;
        address te = router.escrowOf(t);
        dai.setRefuses(te, true);
        _land(_exitBlock(DAI, 1e10, te));
        dai.setRefuses(te, false);
        g = gasleft();
        vm.prank(keeper);
        router.execute(t);
        emit log_named_uint("execute: credited DAI exit, core withdraw, no calls, bounty, box created", g - gasleft());
    }
}
