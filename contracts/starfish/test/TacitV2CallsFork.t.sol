// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, stdStorage, StdStorage} from "forge-std/Test.sol";
import {TacitV2Calls, ICallsCore, Intent, Call} from "../src/TacitV2Calls.sol";

interface IUniV2Router {
    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);
    function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        returns (uint256[] memory amounts);
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory amounts);
}

interface ILiveCore {
    function ASSETS() external view returns (uint256);
    function tokenOf(bytes32 asset) external view returns (address);
    function owed(bytes32 asset, address to) external view returns (uint256);
    function totalOwed(bytes32 asset) external view returns (uint256);
}

interface IErc20 {
    function balanceOf(address who) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

/// The router against the LIVE V2 core on mainnet (a fork: nothing is sent) and a real Uniswap V2 swap. An exit is credited to the escrow
/// by writing the live core's own `owed` and `totalOwed` (and funding it), as a landing that could not push would have; the keeper's run
/// pulls it with the live core's `withdraw`. Run with `--fork-url`; skipped without a fork.
contract TacitV2CallsForkTest is Test {
    using stdStorage for StdStorage;

    address constant CORE = 0x0000000000000C9e1D42cBD694a1DD3715e22D83;
    IUniV2Router constant UNI = IUniV2Router(0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D);
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant DAI_TOKEN = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant DAI = bytes32(uint256(3));

    TacitV2Calls router;
    /// Addresses of keys fixed here, checked on the fork to hold no code and no ether: `makeAddr("user")` is a real mainnet account with an
    /// EIP-7702 delegation that sweeps what it receives, which made an earlier version of this test read a zero balance.
    address user = vm.addr(0xC0FFEE01);
    address refundTo = vm.addr(0xC0FFEE02);
    address keeper = vm.addr(0xC0FFEE03);

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        address[3] memory who = [user, refundTo, keeper];
        for (uint256 k; k < 3; ++k) {
            require(who[k].code.length == 0 && who[k].balance == 0, "the test's own account holds code or ether on this chain");
            require(IErc20(DAI_TOKEN).balanceOf(who[k]) == 0, "the test's own account holds DAI on this chain");
        }
        router = new TacitV2Calls(ICallsCore(CORE), address(0), address(0));
    }

    /// What the live core would hold had a landing credited `amount` of `asset` to `who`.
    function _creditOnTheLiveCore(bytes32 asset, address who, uint256 amount) internal {
        stdstore.target(CORE).sig("owed(bytes32,address)").with_key(asset).with_key(who).checked_write(amount);
        stdstore.target(CORE).sig("totalOwed(bytes32)").with_key(asset).checked_write(ILiveCore(CORE).totalOwed(asset) + amount);
        address token = ILiveCore(CORE).tokenOf(asset);
        if (token == address(0)) vm.deal(CORE, CORE.balance + amount);
        else deal(token, CORE, IErc20(token).balanceOf(CORE) + amount);
    }

    function test_theRouterReadsTheLiveCore() public view {
        assertEq(router.CORE().ASSETS(), 4);
        assertEq(ILiveCore(CORE).tokenOf(ETH), address(0));
        assertEq(ILiveCore(CORE).tokenOf(DAI), DAI_TOKEN);
    }

    /// An ETH exit swaps half an ether for DAI on Uniswap V2, paid straight to the user (a call cannot name its own escrow, so it names
    /// the receiver), the change goes to the refund address, the bounty to the keeper.
    function test_anEthExitSwapsForDaiOnUniswap() public {
        address[] memory path = new address[](2);
        path[0] = WETH;
        path[1] = DAI_TOKEN;
        uint256 quote = UNI.getAmountsOut(0.5 ether, path)[1];
        assertGt(quote, 0);
        Intent memory i;
        i.asset = ETH;
        i.amount = 1 ether;
        i.bounty = 0.01 ether;
        i.calls = new Call[](1);
        i.calls[0] = Call({
            target: address(UNI),
            value: 0.5 ether,
            token: address(0),
            amount: 0,
            push: false,
            data: abi.encodeCall(IUniV2Router.swapExactETHForTokens, ((quote * 99) / 100, path, user, block.timestamp + 1 hours))
        });
        i.to = user;
        i.refund = refundTo;
        i.deadline = uint64(block.timestamp + 1 days);
        i.nonce = 1;
        address escrow = router.escrowOf(i);
        _creditOnTheLiveCore(ETH, escrow, 1 ether);
        assertEq(ILiveCore(CORE).owed(ETH, escrow), 1 ether);
        uint256 daiBefore = IErc20(DAI_TOKEN).balanceOf(user);
        uint256 coreBefore = CORE.balance;
        vm.prank(keeper);
        router.execute(i);
        assertEq(ILiveCore(CORE).owed(ETH, escrow), 0, "pulled from the live core");
        assertEq(coreBefore - CORE.balance, 1 ether, "the live core paid it out");
        assertGe(IErc20(DAI_TOKEN).balanceOf(user) - daiBefore, (quote * 99) / 100, "the user's DAI, from a real swap");
        assertEq(keeper.balance, 0.01 ether);
        assertEq(refundTo.balance, 1 ether - 0.01 ether - 0.5 ether);
        assertEq(escrow.balance, 0);
        emit log_named_uint("DAI out for 0.5 ETH", IErc20(DAI_TOKEN).balanceOf(user) - daiBefore);
    }

    /// A DAI exit: the escrow approves Uniswap's router for part of it, which swaps it for ETH to the user; the allowance is back to zero
    /// and the rest of the DAI goes to the refund address, the bounty to the keeper.
    function test_aDaiExitSwapsForEthOnUniswap() public {
        address[] memory path = new address[](2);
        path[0] = DAI_TOKEN;
        path[1] = WETH;
        uint256 quote = UNI.getAmountsOut(2_000e18, path)[1];
        assertGt(quote, 0);
        Intent memory i;
        i.asset = DAI;
        i.amount = 10_000e18;
        i.bounty = 50e18;
        i.calls = new Call[](1);
        i.calls[0] = Call({
            target: address(UNI),
            value: 0,
            token: DAI_TOKEN,
            amount: 2_000e18,
            push: false,
            data: abi.encodeCall(IUniV2Router.swapExactTokensForETH, (2_000e18, (quote * 99) / 100, path, user, block.timestamp + 1 hours))
        });
        i.to = user;
        i.refund = refundTo;
        i.deadline = uint64(block.timestamp + 1 days);
        i.nonce = 2;
        address escrow = router.escrowOf(i);
        _creditOnTheLiveCore(DAI, escrow, 10_000e18);
        uint256 ethBefore = user.balance;
        vm.prank(keeper);
        router.execute(i);
        assertGe(user.balance - ethBefore, (quote * 99) / 100, "the user's ETH, from a real swap");
        assertEq(IErc20(DAI_TOKEN).balanceOf(keeper), 50e18, "the bounty in DAI");
        assertEq(IErc20(DAI_TOKEN).balanceOf(refundTo), 10_000e18 - 50e18 - 2_000e18, "what the swap left");
        assertEq(IErc20(DAI_TOKEN).allowance(escrow, address(UNI)), 0, "no allowance left");
        assertEq(IErc20(DAI_TOKEN).balanceOf(escrow), 0);
        emit log_named_uint("ETH out for 2000 DAI", user.balance - ethBefore);
    }

    /// Nobody runs it: after the deadline the refund pulls the credit from the live core and sends it on.
    function test_anUnrunCreditedExitIsRefundedAfterTheDeadline() public {
        Intent memory i;
        i.asset = ETH;
        i.amount = 1 ether;
        i.refund = refundTo;
        i.deadline = uint64(block.timestamp + 1 days);
        i.nonce = 3;
        address escrow = router.escrowOf(i);
        _creditOnTheLiveCore(ETH, escrow, 1 ether);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        vm.warp(i.deadline + 1);
        router.refund(i, address(0));
        assertEq(refundTo.balance, 1 ether);
        assertEq(ILiveCore(CORE).owed(ETH, escrow), 0);
    }
}
