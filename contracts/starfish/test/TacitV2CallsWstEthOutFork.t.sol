// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, stdStorage, StdStorage} from "forge-std/Test.sol";
import {Intent, Call} from "../src/TacitV2Calls.sol";

interface ILiveRouter {
    function CORE() external view returns (address);
    function escrowOf(Intent calldata intent) external view returns (address);
    function execute(Intent calldata intent) external;
    function refund(Intent calldata intent, address token) external;
    function ran(address escrow) external view returns (bool);
}

interface IBetaCore {
    function tokenOf(bytes32 asset) external view returns (address);
    function owed(bytes32 asset, address to) external view returns (uint256);
    function totalOwed(bytes32 asset) external view returns (uint256);
}

interface IErc20 {
    function balanceOf(address who) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
    function unwrapWETH9(uint256 amountMinimum, address recipient) external payable;
    function multicall(bytes[] calldata data) external payable returns (bytes[] memory results);
}

interface IQuoterV2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

/// Withdraw wstETH as ETH, against the LIVE beta core and the LIVE exit router (TacitV2Calls) on a mainnet fork: nothing is sent.
/// The intent's one call is SwapRouter02's multicall: swap the exit's wstETH for WETH on Uniswap's wstETH/WETH 0.01% pool, kept by the
/// router (recipient ADDRESS_THIS), then unwrap all of it to plain ETH paid to the user, with the floor checked on the unwrap. This is
/// the same call list the wallet builds (`stableExitPlan` kind 'eth'). The exit is credited to the escrow by writing the beta core's own
/// `owed` and `totalOwed` (and funding it with wstETH), as a landing that could not push would have; the run pulls it with the core's
/// `withdraw`. Run with `--fork-url`; skipped without a fork.
contract TacitV2CallsWstEthOutForkTest is Test {
    using stdStorage for StdStorage;

    ILiveRouter constant ROUTER = ILiveRouter(0x000000000001D6c63B3B5A3013AB50215C407aFB);
    address constant CORE = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant SWAP_ROUTER02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    IQuoterV2 constant QUOTER2 = IQuoterV2(0x61fFE014bA17989E743c5F6cB21bF9697530B21e);
    address constant ADDRESS_THIS = address(2);
    uint24 constant FEE = 100;
    bytes32 constant WST = bytes32(uint256(4));

    address user = vm.addr(0xC0FFEE11);
    address keeper = vm.addr(0xC0FFEE13);

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        require(user.code.length == 0 && user.balance == 0, "the test's user holds code or ether on this chain");
        require(keeper.code.length == 0 && keeper.balance == 0, "the test's keeper holds code or ether on this chain");
        require(ROUTER.CORE() == CORE, "the live router is not the beta core's");
        require(IBetaCore(CORE).tokenOf(WST) == WSTETH, "asset 4 is not wstETH");
    }

    function _credit(address who, uint256 amount) internal {
        stdstore.target(CORE).sig("owed(bytes32,address)").with_key(WST).with_key(who).checked_write(amount);
        stdstore.target(CORE).sig("totalOwed(bytes32)").with_key(WST).checked_write(IBetaCore(CORE).totalOwed(WST) + amount);
        deal(WSTETH, CORE, IErc20(WSTETH).balanceOf(CORE) + amount);
    }

    function _quote(uint256 dx) internal returns (uint256 out) {
        (out,,,) = QUOTER2.quoteExactInputSingle(
            IQuoterV2.QuoteExactInputSingleParams({tokenIn: WSTETH, tokenOut: WETH, amountIn: dx, fee: FEE, sqrtPriceLimitX96: 0})
        );
    }

    /// The intent the wallet makes: `dx` swapped (what the exit pays above it is refunded as wstETH), floor = quote less 0.5%.
    function _intent(uint256 amount, uint256 dx, uint256 floor, uint256 nonce) internal view returns (Intent memory i) {
        bytes[] memory steps = new bytes[](2);
        steps[0] = abi.encodeCall(
            ISwapRouter02.exactInputSingle,
            (ISwapRouter02.ExactInputSingleParams({
                    tokenIn: WSTETH,
                    tokenOut: WETH,
                    fee: FEE,
                    recipient: ADDRESS_THIS,
                    amountIn: dx,
                    amountOutMinimum: floor,
                    sqrtPriceLimitX96: 0
                }))
        );
        steps[1] = abi.encodeCall(ISwapRouter02.unwrapWETH9, (floor, user));
        i.asset = WST;
        i.amount = amount;
        i.calls = new Call[](1);
        i.calls[0] = Call({
            target: SWAP_ROUTER02, value: 0, token: WSTETH, amount: dx, push: false, data: abi.encodeCall(ISwapRouter02.multicall, (steps))
        });
        i.to = user;
        i.refund = user;
        i.deadline = uint64(block.timestamp + 6 hours);
        i.nonce = nonce;
    }

    function _run(uint256 amount, uint256 dx) internal returns (uint256 got, uint256 quoted) {
        quoted = _quote(dx);
        uint256 floor = (quoted * 9950) / 10000;
        Intent memory i = _intent(amount, dx, floor, uint256(keccak256(abi.encode(amount, dx))));
        address escrow = ROUTER.escrowOf(i);
        _credit(escrow, amount);
        uint256 ethBefore = user.balance;
        vm.prank(keeper);
        ROUTER.execute(i);
        got = user.balance - ethBefore;
        assertGe(got, floor, "ETH at least the floor");
        assertEq(got, quoted, "ETH exactly what the quoter said (nothing else moved the pool)");
        assertEq(IErc20(WSTETH).balanceOf(user), amount - dx, "the wstETH above the swap's input refunded");
        assertEq(IErc20(WSTETH).balanceOf(escrow), 0, "no wstETH left in the escrow");
        assertEq(escrow.balance, 0, "no ETH left in the escrow");
        assertEq(IErc20(WETH).balanceOf(escrow), 0, "no WETH left in the escrow");
        assertEq(IErc20(WETH).balanceOf(SWAP_ROUTER02), 0, "no WETH left in SwapRouter02");
        assertEq(IErc20(WSTETH).allowance(escrow, SWAP_ROUTER02), 0, "no allowance left");
        assertEq(IBetaCore(CORE).owed(WST, escrow), 0, "the credit pulled from the beta core");
        assertTrue(ROUTER.ran(escrow));
    }

    function test_wstEthExitPaysPlainEth_small() public {
        (uint256 got,) = _run(0.05 ether, 0.05 ether);
        emit log_named_decimal_uint("ETH for 0.05 wstETH", got, 18);
    }

    function test_wstEthExitPaysPlainEth_ten() public {
        (uint256 got,) = _run(10 ether, 10 ether);
        emit log_named_decimal_uint("ETH for 10 wstETH", got, 18);
    }

    function test_wstEthExitPaysPlainEth_withRefundOfTheRest() public {
        (uint256 got,) = _run(1 ether + 12345, 1 ether);
        emit log_named_decimal_uint("ETH for 1 wstETH (12345 wei refunded)", got, 18);
    }

    /// A floor above what the pool pays fails the run whole; the escrow keeps the wstETH and the user gets it back after the deadline.
    function test_aFloorTooHighRevertsAndIsRefundedAfterTheDeadline() public {
        uint256 dx = 1 ether;
        uint256 quoted = _quote(dx);
        Intent memory i = _intent(dx, dx, quoted + 1, 7);
        address escrow = ROUTER.escrowOf(i);
        _credit(escrow, dx);
        vm.prank(keeper);
        vm.expectRevert();
        ROUTER.execute(i);
        assertFalse(ROUTER.ran(escrow));
        vm.warp(i.deadline + 1);
        ROUTER.refund(i, WSTETH);
        assertEq(IErc20(WSTETH).balanceOf(user), dx, "the whole exit back as wstETH");
    }
}
