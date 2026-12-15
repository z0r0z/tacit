// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitV2Calls, ICallsCore, Intent, Call} from "../src/TacitV2Calls.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

interface IUniRouter {
    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts);
}

interface IDai {
    function balanceOf(address who) external view returns (uint256);
}

/// The router against the NEW core (this branch's `TacitBlocksV2`, with stand-in proof legs as every core test has) on a mainnet fork,
/// with a real Uniswap V2 swap into the real DAI. An exit lands in the block and funds the escrow inside the landing; a keeper runs the
/// intent; and, when nobody does, the refund after the deadline. Run with `--fork-url`; skipped without a fork.
contract TacitV2CallsNewCoreForkTest is TacitBlocksV2Base {
    IUniRouter constant UNI = IUniRouter(0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D);
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant REAL_DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;

    TacitV2Calls router;
    /// Accounts of keys fixed here, checked empty on the fork (see `TacitV2CallsForkTest`).
    address user = vm.addr(0xC0FFEE11);
    address refundTo = vm.addr(0xC0FFEE12);
    address keeper = vm.addr(0xC0FFEE13);

    function setUp() public override {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        super.setUp();
        address[3] memory who = [user, refundTo, keeper];
        for (uint256 k; k < 3; ++k) {
            require(who[k].code.length == 0 && who[k].balance == 0, "the test's own account holds code or ether on this chain");
            require(IDai(REAL_DAI).balanceOf(who[k]) == 0, "the test's own account holds DAI on this chain");
        }
        router = new TacitV2Calls(ICallsCore(address(chain)), address(0), address(0));
    }

    function _exitBlock(bytes32 asset, uint256 units, address to) internal view returns (Blk memory b) {
        b = _still();
        b.exits = _exit(asset, units, to);
        uint256 a = uint256(asset) - 1;
        b.pool[a] -= units;
        b.shares[a] -= units + units / 1_000;
    }

    function _swapIntent(uint256 nonce, uint256 quote) internal view returns (Intent memory i) {
        address[] memory path = new address[](2);
        path[0] = WETH;
        path[1] = REAL_DAI;
        i.asset = ETH;
        i.amount = 1e8 * UNIT; // one ether
        i.bounty = 0.01 ether;
        i.calls = new Call[](1);
        i.calls[0] = Call({
            target: address(UNI),
            value: 0.5 ether,
            token: address(0),
            amount: 0,
            push: false,
            data: abi.encodeCall(IUniRouter.swapExactETHForTokens, ((quote * 99) / 100, path, user, T0 + 1 hours))
        });
        i.to = user;
        i.refund = refundTo;
        i.deadline = uint64(T0 + 1 days);
        i.nonce = nonce;
    }

    function _quote() internal view returns (uint256) {
        address[] memory path = new address[](2);
        path[0] = WETH;
        path[1] = REAL_DAI;
        return UNI.getAmountsOut(0.5 ether, path)[1];
    }

    /// The exit lands in the new core and pays the escrow inside the landing; the keeper's `execute` swaps half an ether for real DAI on
    /// Uniswap V2 (paid to the user, which a call must name), the change goes to the refund address and the bounty to the keeper.
    function test_aNewCoreExitIsRunIntoARealUniswapSwap() public {
        _seed();
        uint256 quote = _quote();
        assertGt(quote, 0);
        Intent memory i = _swapIntent(1, quote);
        address escrow = router.escrowOf(i);
        _land(_exitBlock(ETH, 1e8, escrow));
        assertEq(escrow.balance, 1 ether, "the landing pushed the exit to the escrow");
        assertEq(chain.owed(ETH, escrow), 0);
        vm.prank(keeper);
        router.execute(i);
        assertGe(IDai(REAL_DAI).balanceOf(user), (quote * 99) / 100, "the user's DAI, from a real swap");
        assertEq(keeper.balance, 0.01 ether, "the keeper's bounty");
        assertEq(refundTo.balance, 1 ether - 0.01 ether - 0.5 ether, "the change");
        assertEq(escrow.balance, 0);
        emit log_named_uint("real DAI out for 0.5 ETH (new core exit)", IDai(REAL_DAI).balanceOf(user));
        // a second run of the same intent finds the escrow empty
        vm.prank(keeper);
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(i);
    }

    /// Nobody runs it: after the deadline anyone sends the escrow's ether to the refund address; a swap that would come out short
    /// (a floor above the pool's quote) reverts whole and leaves the funds to be refunded.
    function test_aNewCoreExitNobodyRunsIsRefundedAfterTheDeadline() public {
        _seed();
        uint256 quote = _quote();
        Intent memory bad = _swapIntent(2, quote * 2); // a minimum no real swap meets
        address escrow = router.escrowOf(bad);
        _land(_exitBlock(ETH, 1e8, escrow));
        vm.prank(keeper);
        vm.expectRevert(); // Uniswap's own INSUFFICIENT_OUTPUT_AMOUNT, bubbled
        router.execute(bad);
        assertEq(escrow.balance, 1 ether, "a failed run moved nothing");
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(bad, address(0));
        vm.warp(T0 + 1 days + 1);
        vm.expectRevert(TacitV2Calls.Expired.selector);
        vm.prank(keeper);
        router.execute(bad);
        router.refund(bad, address(0));
        assertEq(refundTo.balance, 1 ether, "refunded in full");
        assertEq(escrow.balance, 0);
    }
}
