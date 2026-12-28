// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitV2LiveRoute, TacitV2LiveRouteExecutor, ILiveRouteCalls} from "../src/TacitV2LiveRoute.sol";
import {TacitV2Calls, TacitV2CallBox, Intent, Call} from "../src/TacitV2Calls.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

interface ILiveErc20 {
    function balanceOf(address who) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

interface ILiveRouter02 {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
    function unwrapWETH9(uint256 amountMinimum, address recipient) external payable;
    function multicall(bytes[] calldata data) external payable returns (bytes[] memory results);
}

/// A route that misbehaves on request.
contract LiveRouteStranger {
    receive() external payable {}

    /// Takes `take` of the coin in and pays `pay` of `out` (from its own balance) to the caller.
    function trade(address tokenIn, uint256 take, address out, uint256 pay) external payable {
        if (tokenIn != address(0)) SafeTransferLib.safeTransferFrom(tokenIn, msg.sender, address(this), take);
        else if (msg.value > take) SafeTransferLib.safeTransferETH(msg.sender, msg.value - take);
        if (out == address(0)) SafeTransferLib.safeTransferETH(msg.sender, pay);
        else SafeTransferLib.safeTransfer(out, msg.sender, pay);
    }

    /// Calls back into the helper with `data` and passes on its failure.
    function reenter(address helper, bytes calldata data) external payable {
        (bool ok, bytes memory ret) = helper.call(data);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
    }
}

/// TacitV2LiveRoute against the LIVE exit router (TacitV2Calls) and Uniswap on a mainnet fork: nothing is sent. The escrow is funded
/// directly, which is what a landed exit does; the route is handed over at run time. Run with `--fork-url`; skipped without a fork.
contract TacitV2LiveRouteForkTest is Test {
    TacitV2Calls constant CALLS = TacitV2Calls(0x000000000001D6c63B3B5A3013AB50215C407aFB);
    address constant SWAP_ROUTER02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant WBTC = 0x2260FAC5E5542a773Aa44fBCfeDf7C193bc2C599;
    bytes32 constant A_ETH = bytes32(uint256(1));
    bytes32 constant A_DAI = bytes32(uint256(3));
    bytes32 constant A_WST = bytes32(uint256(4));

    TacitV2LiveRoute helper;
    LiveRouteStranger stranger;
    address relay = vm.addr(0xC0FFEE21);
    address other = vm.addr(0xC0FFEE22);
    address wallet = vm.addr(0xC0FFEE23);
    address back = vm.addr(0xC0FFEE24);
    uint256 nonce;

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        require(
            relay.balance == 0 && wallet.balance == 0 && back.balance == 0 && relay.code.length == 0,
            "the test's accounts are in use on this chain"
        );
        helper = new TacitV2LiveRoute(ILiveRouteCalls(address(CALLS)));
        stranger = new LiveRouteStranger();
        vm.deal(address(helper), 0); // the test's deploy address may hold ether on mainnet
    }

    function _bal(address token, address who) internal view returns (uint256) {
        return token == address(0) ? who.balance : ILiveErc20(token).balanceOf(who);
    }

    function _fund(address token, address who, uint256 amount) internal {
        if (token == address(0)) vm.deal(who, amount);
        else deal(token, who, amount);
    }

    function _tokenIn(bytes32 asset) internal pure returns (address) {
        return asset == A_DAI ? DAI : asset == A_WST ? WSTETH : address(0);
    }

    /// The intent a wallet would make: the exit's `amount` less the bounty goes through `swap`, at least `floor` of `out` to `wallet`.
    function _intent(bytes32 asset, address out, uint256 amount, uint256 bounty, uint256 floor, address runner)
        internal
        returns (Intent memory i)
    {
        address tokenIn = _tokenIn(asset);
        uint256 dx = amount - bounty;
        bytes memory data = abi.encodeCall(TacitV2LiveRoute.swap, (runner));
        i.asset = asset;
        i.amount = amount;
        i.bounty = bounty;
        i.calls = new Call[](1);
        i.calls[0] = tokenIn == address(0)
            ? Call({target: address(helper), value: dx, token: address(0), amount: 0, push: false, data: data})
            : Call({target: address(helper), value: 0, token: tokenIn, amount: dx, push: false, data: data});
        i.outTokens = new address[](1);
        i.outTokens[0] = out;
        i.minOuts = new uint256[](1);
        i.minOuts[0] = floor;
        i.to = wallet;
        i.refund = back;
        i.deadline = uint64(block.timestamp + 6 hours);
        i.nonce = ++nonce;
    }

    /// Where the route of this intent's run is made from: who it is quoted for.
    function _taker(Intent memory i) internal view returns (address) {
        return helper.executorOf(CALLS.escrowOf(i));
    }

    function _landed(Intent memory i) internal returns (address escrow) {
        escrow = CALLS.escrowOf(i);
        _fund(_tokenIn(i.asset), escrow, i.amount);
    }

    /// A Uniswap route chosen now, paying the executor.
    function _uni(address tokenIn, address out, uint256 dx, address to) internal pure returns (bytes memory) {
        bytes memory path = tokenIn == address(0)
            ? abi.encodePacked(WETH, uint24(500), out)
            : tokenIn == DAI && out == USDC
                ? abi.encodePacked(DAI, uint24(100), USDC)
                : out != address(0)
                    ? abi.encodePacked(tokenIn, uint24(100), WETH, uint24(500), out)
                    : tokenIn == WSTETH
                        ? abi.encodePacked(WSTETH, uint24(100), WETH)
                        : abi.encodePacked(DAI, uint24(100), USDC, uint24(500), WETH);
        if (out != address(0)) {
            return abi.encodeCall(ILiveRouter02.exactInput, (ILiveRouter02.ExactInputParams(path, to, dx, 0)));
        }
        bytes[] memory steps = new bytes[](2);
        steps[0] = abi.encodeCall(ILiveRouter02.exactInput, (ILiveRouter02.ExactInputParams(path, address(2), dx, 0)));
        steps[1] = abi.encodeCall(ILiveRouter02.unwrapWETH9, (0, to));
        return abi.encodeCall(ILiveRouter02.multicall, (steps));
    }

    function _nothingLeft(address tokenIn, address out) internal view {
        assertEq(address(helper).balance, 0, "the helper keeps no ether");
        if (tokenIn != address(0)) {
            assertEq(_bal(tokenIn, address(helper)), 0, "the helper keeps none of the coin in");
            assertEq(ILiveErc20(tokenIn).allowance(address(helper), SWAP_ROUTER02), 0, "the helper approves no one");
        }
        if (out != address(0)) assertEq(_bal(out, address(helper)), 0, "the helper keeps none of the coin out");
    }

    function _good(bytes32 asset, address out, uint256 amount, uint256 bounty, uint256 floor) internal {
        address tokenIn = _tokenIn(asset);
        Intent memory i = _intent(asset, out, amount, bounty, floor, relay);
        address escrow = _landed(i);
        bytes memory route1 = _uni(tokenIn, out, amount - bounty, _taker(i));
        vm.prank(relay);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, route1);
        assertTrue(CALLS.ran(escrow), "ran");
        assertGe(_bal(out, wallet), floor, "at least the floor reached the wallet");
        assertEq(_bal(tokenIn, relay), bounty, "the runner has the bounty");
        assertEq(_bal(tokenIn, escrow), 0, "the escrow is empty");
        assertEq(_bal(out, escrow), 0, "the escrow is empty");
        _nothingLeft(tokenIn, out);
    }

    function test_ethToUsdc() public {
        _good(A_ETH, USDC, 1 ether, 0.001 ether, 500e6);
    }

    function test_wstethToWbtc() public {
        _good(A_WST, WBTC, 2 ether, 0.002 ether, 1e6);
    }

    function test_daiToEth() public {
        _good(A_DAI, address(0), 3000e18, 3e18, 0.5 ether);
    }

    function test_wstethToEth() public {
        _good(A_WST, address(0), 1 ether, 0.001 ether, 0.9 ether);
    }

    function test_onlyTheNamedRunnerRoutes() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0.001 ether, 500e6, relay);
        address escrow = _landed(i);
        bytes memory route = _uni(address(0), USDC, 0.999 ether, _taker(i));
        vm.prank(other);
        vm.expectRevert(TacitV2LiveRoute.NotRunner.selector);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, route);
        // nor by going round the helper
        vm.prank(other);
        vm.expectRevert(TacitV2LiveRoute.NotEscrow.selector);
        CALLS.execute(i);
        assertEq(escrow.balance, 1 ether, "nothing moved");
        assertFalse(CALLS.ran(escrow));
    }

    function test_noNamedRunnerMeansAnyone() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0, 500e6, address(0));
        _landed(i);
        bytes memory route2 = _uni(address(0), USDC, 1 ether, _taker(i));
        vm.prank(other);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, route2);
        assertGe(_bal(USDC, wallet), 500e6);
    }

    function test_nobodyElseCallsSwap() public {
        vm.deal(other, 1 ether);
        vm.prank(other);
        vm.expectRevert(TacitV2LiveRoute.NotEscrow.selector);
        helper.swap{value: 1 ether}(address(0));
    }

    function test_shortOfTheFloorNothingMoves_thenRefund() public {
        Intent memory i = _intent(A_DAI, USDC, 1000e18, 1e18, 995e6, relay);
        address escrow = _landed(i);
        deal(USDC, address(stranger), 994e6);
        vm.prank(relay);
        vm.expectRevert(TacitV2CallBox.ShortOutput.selector);
        helper.execute(
            i, address(stranger), address(stranger), abi.encodeCall(LiveRouteStranger.trade, (DAI, 999e18, USDC, 994e6))
        );
        assertEq(_bal(DAI, escrow), 1000e18, "the escrow still holds the exit");
        vm.warp(i.deadline + 1);
        CALLS.refund(i, DAI);
        assertEq(_bal(DAI, back), 1000e18, "and it returns after the deadline");
    }

    function test_coinTheRouteDidNotUseGoesToRefund() public {
        Intent memory i = _intent(A_DAI, USDC, 1000e18, 1e18, 500e6, relay);
        _landed(i);
        deal(USDC, address(stranger), 600e6);
        vm.prank(relay);
        helper.execute(
            i, address(stranger), address(stranger), abi.encodeCall(LiveRouteStranger.trade, (DAI, 600e18, USDC, 600e6))
        );
        assertEq(_bal(USDC, wallet), 600e6);
        assertEq(_bal(DAI, back), 399e18, "what was not spent returns to the owner, not to the runner");
        assertEq(_bal(DAI, relay), 1e18, "the runner has the bounty and no more");
        assertEq(_bal(DAI, address(helper)), 0);
        assertEq(ILiveErc20(DAI).allowance(address(helper), address(stranger)), 0);
    }

    function test_unusedEtherGoesToRefund() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0.001 ether, 500e6, relay);
        _landed(i);
        deal(USDC, address(stranger), 600e6);
        vm.prank(relay);
        helper.execute(
            i,
            address(stranger),
            address(stranger),
            abi.encodeCall(LiveRouteStranger.trade, (address(0), 0.5 ether, USDC, 600e6))
        );
        assertEq(back.balance, 0.499 ether);
        assertEq(relay.balance, 0.001 ether);
        assertEq(address(helper).balance, 0);
    }

    function test_routeCannotReenter() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0, 500e6, address(0));
        address escrow = _landed(i);
        bytes[2] memory inner = [
            abi.encodeCall(TacitV2LiveRoute.swap, (address(0))),
            abi.encodeCall(TacitV2LiveRoute.execute, (i, SWAP_ROUTER02, SWAP_ROUTER02, ""))
        ];
        for (uint256 k; k < 2; ++k) {
            vm.prank(relay);
            vm.expectRevert();
            helper.execute(
                i,
                address(stranger),
                address(stranger),
                abi.encodeCall(LiveRouteStranger.reenter, (address(helper), inner[k]))
            );
        }
        assertEq(escrow.balance, 1 ether);
    }

    function test_routeTargetMustHaveCode() public {
        Intent memory i = _intent(A_DAI, USDC, 1000e18, 0, 500e6, relay);
        _landed(i);
        vm.prank(relay);
        vm.expectRevert(TacitV2LiveRoute.BadRoute.selector);
        helper.execute(i, other, other, "");
    }

    /// Every other shape of intent is refused before anything moves: a runner could otherwise take a swap with no floor.
    function test_onlyTheOneShapeRuns() public {
        for (uint256 k; k < 12; ++k) {
            Intent memory i = _intent(A_DAI, USDC, 1000e18, 1e18, 500e6, relay);
            if (k == 0) {
                i.outTokens = new address[](0);
                i.minOuts = new uint256[](0);
            }
            if (k == 1) i.minOuts[0] = 0;
            if (k == 2) i.to = address(helper);
            if (k == 3) i.refund = address(helper);
            if (k == 4) i.outTokens[0] = DAI;
            if (k == 5) {
                Call[] memory two = new Call[](2);
                (two[0], two[1]) = (i.calls[0], i.calls[0]);
                i.calls = two;
            }
            if (k == 6) i.calls[0].target = SWAP_ROUTER02;
            if (k == 7) i.calls[0].data = abi.encodeWithSignature("CALLS()"); // comes to the helper, swaps nothing
            if (k == 8) i.calls[0].push = true;
            if (k == 9) i.calls[0].amount -= 1;
            if (k == 10) i.calls[0].token = USDC;
            if (k == 11) i.calls[0].value = 1;
            address escrow = _landed(i);
            vm.prank(relay);
            vm.expectRevert();
            helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, "");
            assertEq(_bal(DAI, escrow), 1000e18, "nothing moved");
        }
    }

    /// An allowance a route plants sits on that run's executor, which nothing passes through again: the next run is untouched.
    function test_plantedAllowanceReachesNothing() public {
        Intent memory first = _intent(A_WST, DAI, 1 ether, 0, 1, address(0)); // a token in: the route's call carries no ether
        _landed(first);
        address planted = _taker(first);
        deal(DAI, planted, 2); // the floor of one unit, so a route that does nothing but approve can run
        vm.prank(other);
        helper.execute(first, USDC, USDC, abi.encodeWithSignature("approve(address,uint256)", other, type(uint256).max));
        assertEq(ILiveErc20(USDC).allowance(planted, other), type(uint256).max, "planted on that executor");
        assertEq(ILiveErc20(USDC).allowance(address(helper), other), 0, "and not on the helper");

        Intent memory next = _intent(A_DAI, USDC, 1000e18, 1e18, 500e6, relay);
        _landed(next);
        assertTrue(_taker(next) != planted, "a fresh executor");
        assertEq(ILiveErc20(USDC).allowance(_taker(next), other), 0);
        bytes memory route3 = _uni(DAI, USDC, 999e18, _taker(next));
        vm.prank(relay);
        helper.execute(next, SWAP_ROUTER02, SWAP_ROUTER02, route3);
        assertGe(_bal(USDC, wallet), 500e6);
        assertEq(_bal(DAI, relay), 1e18, "the runner's bounty was never within a route's reach");
    }

    function test_nobodyElseDrivesAnExecutor() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0, 500e6, relay);
        _landed(i);
        bytes memory route4 = _uni(address(0), USDC, 1 ether, _taker(i));
        vm.prank(relay);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, route4);
        TacitV2LiveRouteExecutor e = TacitV2LiveRouteExecutor(payable(_taker(i)));
        vm.expectRevert(TacitV2LiveRouteExecutor.NotHelper.selector);
        e.run(address(0), USDC, 0, USDC, USDC, "", other);
    }

    /// Every aggregator lane the card asks, quoted at the moment of the run. Needs `--ffi`, node and the network; `LIVE_QUOTES=1`, and
    /// `--evm-version osaka`: some venues on these routes use opcodes of the current chain that the build's EVM version does not have.
    function test_liveAggregatorRoutes() public {
        if (!vm.envOr("LIVE_QUOTES", false)) {
            vm.skip(true);
            return;
        }
        string[6] memory lanes = ["0x", "paraswap", "kyber", "1inch", "okx", "enso"];
        uint256 failed;
        for (uint256 k; k < lanes.length; ++k) {
            failed += _lane(lanes[k], A_ETH, USDC, 6, 1 ether, 500e6);
            failed += _lane(lanes[k], A_DAI, address(0), 18, 3000e18, 0.5 ether);
            failed += _lane(lanes[k], A_WST, WBTC, 8, 1 ether, 1e6);
        }
        assertEq(failed, 0, "lanes whose route runs on its own but not through the helper");
    }

    function _lane(string memory lane, bytes32 asset, address out, uint256 decOut, uint256 amount, uint256 floor)
        internal
        returns (uint256)
    {
        address tokenIn = _tokenIn(asset);
        Intent memory i = _intent(asset, out, amount, amount / 1000, floor, relay);
        address escrow = _landed(i);
        string[] memory cmd = new string[](9);
        cmd[0] = "node";
        cmd[1] = "test/live-route-quote.mjs";
        cmd[2] = lane;
        cmd[3] = vm.toString(tokenIn);
        cmd[4] = vm.toString(out);
        cmd[5] = vm.toString(amount - amount / 1000);
        cmd[6] = "18";
        cmd[7] = vm.toString(decOut);
        address taker = _taker(i);
        cmd[8] = vm.toString(taker);
        (address target, address spender, bytes memory data) = abi.decode(vm.ffi(cmd), (address, address, bytes));
        uint256 had = _bal(out, wallet);
        vm.prank(relay);
        try helper.execute{gas: 8_000_000}(i, target, spender, data) {
            emit log_named_uint(
                string.concat(
                    lane, out == address(0) ? " DAI>ETH got" : out == USDC ? " ETH>USDC got" : " wstETH>WBTC got"
                ),
                _bal(out, wallet) - had
            );
            assertGe(_bal(out, wallet) - had, floor);
            assertEq(_bal(tokenIn, escrow), 0);
            assertEq(address(helper).balance, 0);
            assertEq(_bal(out, address(helper)), 0);
            assertEq(_bal(tokenIn, taker), 0);
            assertEq(_bal(out, taker), 0);
            return 0;
        } catch (bytes memory why) {
            emit log_named_bytes(string.concat(lane, " did not run"), why);
            // the same calldata with no helper logic, sent as the taker it was quoted for: if that fails too, the lane's route does
            if (tokenIn != address(0)) {
                vm.startPrank(taker);
                SafeTransferLib.safeApproveWithRetry(tokenIn, spender, amount);
                vm.stopPrank();
            }
            _fund(tokenIn, taker, amount);
            vm.prank(taker);
            (bool ok,) = target.call{gas: 8_000_000, value: tokenIn == address(0) ? amount - amount / 1000 : 0}(data);
            _fund(tokenIn, taker, 0);
            return ok ? 1 : 0;
        }
    }

    function test_runsOnce() public {
        Intent memory i = _intent(A_ETH, USDC, 1 ether, 0, 500e6, relay);
        _landed(i);
        bytes memory route5 = _uni(address(0), USDC, 1 ether, _taker(i));
        vm.prank(relay);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, route5);
        vm.deal(CALLS.escrowOf(i), 1 ether);
        bytes memory again = _uni(address(0), USDC, 1 ether, _taker(i));
        vm.prank(relay);
        vm.expectRevert(TacitV2Calls.AlreadyRan.selector);
        helper.execute(i, SWAP_ROUTER02, SWAP_ROUTER02, again);
    }
}
