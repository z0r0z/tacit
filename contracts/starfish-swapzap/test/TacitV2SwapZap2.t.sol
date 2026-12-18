// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import "../src/TacitV2SwapZap2.sol";

// Against the live TacitBlocksV2, zRouter and venues: run with --fork-url. No forge-std, so nothing to install.
interface Vm {
    function deal(address, uint256) external;
    function prank(address) external;
    function warp(uint256) external;
    function etch(address, bytes calldata) external;
    function expectRevert() external;
    function mockCall(address, bytes calldata, bytes calldata) external;
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
    function store(address, bytes32, bytes32) external;
    function load(address, bytes32) external view returns (bytes32);
}

interface IC {
    function pools(bytes32) external view returns (uint64, uint64);
    function capOf(bytes32) external view returns (uint64);
    function reclaim(bytes32, uint256, uint256, bytes32, address) external;
    function pendingIn(bytes32) external view returns (uint256);
}

interface IDaiJoin {
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
}

/// Stands in for zRouter (etched over it) to do what an honest router never does.
contract MockRouter {
    // slots set by the test: 0 mode, 1 token, 2 amount to pay out, 3 wei to keep in the router, 4 zap
    uint256 mode;
    address token;
    uint256 pay;
    uint256 keep;
    address zap;

    fallback() external payable {
        if (msg.sig == IZRouterSweep.sweep.selector) {
            (,, uint256 amt, address to) = abi.decode(msg.data[4:], (address, uint256, uint256, address));
            (bool s,) = to.call{value: amt}("");
            require(s);
            return;
        }
        if (mode == 1) {
            TacitV2SwapZap2.Deposit memory d;
            d.refund = address(this);
            TacitV2SwapZap2(payable(zap)).depositWithEth(d, type(uint256).max, "");
        }
        IToken(token).transfer(msg.sender, pay);
        (bool paid,) = address(0xdead).call{value: 1 ether / 10}("");
        require(paid);
        if (msg.value > keep + 1 ether / 10) {
            (bool s,) = msg.sender.call{value: msg.value - keep - 1 ether / 10}("");
            require(s);
        }
    }

    receive() external payable {}
}

contract Reenterer {
    TacitV2SwapZap2 zap;
    bool public tried;
    bytes public inner;

    constructor(TacitV2SwapZap2 z) {
        zap = z;
    }

    function go(TacitV2SwapZap2.Deposit calldata d, bytes calldata route) external payable {
        zap.depositWithEth{value: msg.value}(d, type(uint256).max, route);
    }

    receive() external payable {
        if (msg.sender == address(zap) && !tried) {
            tried = true;
            TacitV2SwapZap2.Deposit memory d;
            try zap.depositWithEth(d, type(uint256).max, "") {}
            catch (bytes memory e) {
                inner = e;
            }
        }
    }
}

contract NoReceive {
    function go(TacitV2SwapZap2 z, TacitV2SwapZap2.Deposit calldata d, bytes calldata route) external payable {
        z.depositWithEth{value: msg.value}(d, type(uint256).max, route);
    }
}

contract TacitV2SwapZap2Test {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address constant CH = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant ZR = 0x000000000000FB114709235f1ccBFfb925F600e4;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant WST = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address constant POOL = 0x0155358241411dB868BA714aE7c83A27087e3D6E;
    address constant TACT = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant AMM = 0x00000000E36C7EC997CC59DCda9E03673B448119;
    bytes32 constant BODY = bytes32(uint256(0x1234));
    address user = address(uint160(uint256(keccak256("starfish swapzap test user"))));
    TacitV2SwapZap2 zap;

    function setUp() public {
        zap = new TacitV2SwapZap2(IStarfishChain(CH), ZR, IPrecisionPool(POOL), ITacitAmm(AMM));
        vm.deal(user, 1000 ether);
    }

    // ---- routes, as zQuoter builds them
    function v2(address t, uint256 out, bool sushi) internal view returns (bytes memory) {
        return abi.encodeWithSignature("swapV2(address,bool,address,address,uint256,uint256,uint256)", address(zap), true, address(0), t, out, 0, sushi ? type(uint256).max : block.timestamp + 600);
    }
    function v3(address t, uint256 out, uint24 fee) internal view returns (bytes memory) {
        return abi.encodeWithSignature("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)", address(zap), true, fee, address(0), t, out, 0, block.timestamp + 600);
    }
    function v4(address t, uint256 out, uint24 fee, int24 sp) internal view returns (bytes memory) {
        return abi.encodeWithSignature("swapV4(address,bool,uint24,int24,address,address,uint256,uint256,uint256)", address(zap), true, fee, sp, address(0), t, out, 0, block.timestamp + 600);
    }
    function vz(address t, uint256 out, uint256 fee, uint256 limit) internal view returns (bytes memory) {
        return abi.encodeWithSignature("swapVZ(address,bool,uint256,address,address,uint256,uint256,uint256,uint256,uint256)", address(zap), true, fee, address(0), t, 0, 0, out, limit, block.timestamp + 600);
    }
    function lido(uint256 out) internal view returns (bytes memory) {
        return abi.encodeWithSignature("ethToExactWSTETH(address,uint256)", address(zap), out);
    }

    function dep(uint256 id, uint256 units) internal view returns (TacitV2SwapZap2.Deposit memory) {
        (uint64 p, uint64 s) = IC(CH).pools(bytes32(id));
        uint256 shares = p == 0 ? units : units * s / p * 99 / 100;
        if (shares == 0) shares = 1;
        return TacitV2SwapZap2.Deposit(bytes32(id), shares, units, BODY, user);
    }

    struct Snap {
        uint256 userEth; uint256 userTok; uint256 chainTok; uint256 pending; uint256 zapEth; uint256 zapTok; uint256 rEth; uint256 rTok; uint256 rWeth;
    }
    function snap(uint256 id, address t) internal view returns (Snap memory s) {
        s.userEth = user.balance; s.userTok = IToken(t).balanceOf(user);
        s.chainTok = IToken(t).balanceOf(CH); s.pending = IC(CH).pendingIn(bytes32(id));
        s.zapEth = address(zap).balance; s.zapTok = IToken(t).balanceOf(address(zap));
        s.rEth = ZR.balance; s.rTok = IToken(t).balanceOf(ZR);
        s.rWeth = IToken(0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2).balanceOf(ZR);
    }

    function check(Snap memory a, uint256 id, address t, uint256 units, uint256 value) internal view {
        Snap memory b = snap(id, t);
        require(b.chainTok - a.chainTok == units * 1e10, "chain got exactly the deposit");
        require(b.pending - a.pending == units, "pending");
        require(a.userEth - b.userEth <= value, "spent at most msg.value");
        require(b.zapEth == a.zapEth && b.zapTok == a.zapTok, "nothing left in the zap");
        require(b.rEth <= a.rEth && b.rTok <= a.rTok && b.rWeth <= a.rWeth, "nothing left in the router");
        require(IToken(t).allowance(address(zap), CH) == 0, "no allowance to the chain");
        require(IToken(t).allowance(address(zap), ZR) == 0, "no allowance to the router");
    }

    function ok(uint256 id, address t, uint256 units, uint256 value, bytes memory route) internal returns (uint256 spent) {
        TacitV2SwapZap2.Deposit memory d = dep(id, units);
        Snap memory a = snap(id, t);
        vm.prank(user);
        zap.depositWithEth{value: value}(d, block.timestamp + 600, route);
        check(a, id, t, units, value);
        return a.userEth - user.balance;
    }

    // ---- each venue zQuoter's exact-output path can pick
    function test_daiUniV2() public { require(ok(3, DAI, 500e8, 2 ether, v2(DAI, 500e18, false)) < 1 ether); }
    function test_daiSushi() public { require(ok(3, DAI, 100e8, 2 ether, v2(DAI, 100e18, true)) < 1 ether); }
    function test_daiV3_500() public { require(ok(3, DAI, 500e8, 2 ether, v3(DAI, 500e18, 500)) < 1 ether); }
    function test_daiV3_3000() public { require(ok(3, DAI, 500e8, 2 ether, v3(DAI, 500e18, 3000)) < 1 ether); }
    function test_daiV4() public { ok(3, DAI, 5e8, 1 ether, v4(DAI, 5e18, 3000, 60)); }
    function test_wstV3() public { require(ok(4, WST, 0.1e8, 1 ether, v3(WST, 0.1e18, 100)) < 0.2 ether); }
    function test_wstV4() public { require(ok(4, WST, 0.1e8, 1 ether, v4(WST, 0.1e18, 100, 1)) < 0.2 ether); }
    function test_wstLido() public { require(ok(4, WST, 0.1e8, 1 ether, lido(0.1e18)) < 0.2 ether); }

    function test_zammWithoutAPoolRevertsWhole() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 5e8);
        bytes memory r = vz(DAI, 5e18, 12345, 0.5 ether);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert();
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
        require(user.balance == b);
    }

    /// Any venue, size and ETH bound: either the exact deposit lands with nothing left behind, or nothing moves at all.
    function testFuzz_venues(uint8 which, uint256 size, uint256 value) public {
        uint256 kind = which % 9;
        bool wst = kind >= 6;
        uint256 units = wst ? 100_000 + size % 0.3e8 : 1e8 + size % 2000e8;
        uint256 out = units * 1e10;
        value = wst ? value % (out * 3) : value % (out * 3 / 1000);
        address t = wst ? WST : DAI;
        uint256 id = wst ? 4 : 3;
        bytes memory route = kind == 0 ? v2(t, out, false) : kind == 1 ? v2(t, out, true) : kind == 2 ? v3(t, out, 500)
            : kind == 3 ? v3(t, out, 3000) : kind == 4 ? v4(t, out, 500, 10) : kind == 5 ? vz(t, out, 30, value)
            : kind == 6 ? v3(t, out, 100) : kind == 7 ? v4(t, out, 100, 1) : lido(out);
        TacitV2SwapZap2.Deposit memory d = dep(id, units);
        Snap memory a = snap(id, t);
        vm.prank(user);
        try zap.depositWithEth{value: value}(d, block.timestamp + 600, route) {
            check(a, id, t, units, value);
        } catch {
            Snap memory b = snap(id, t);
            require(keccak256(abi.encode(a)) == keccak256(abi.encode(b)), "a revert moved something");
        }
    }

    // ---- what a route may not be
    function refuse(bytes memory route, bytes4 err) internal {
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        vm.prank(user);
        vm.expectRevert(err);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, route);
    }
    function test_refusesMulticall() public {
        bytes[] memory c = new bytes[](1);
        c[0] = v3(DAI, 500e18, 500);
        refuse(abi.encodeWithSignature("multicall(bytes[])", c), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesSweep() public {
        refuse(abi.encodeWithSignature("sweep(address,uint256,uint256,address)", address(zap), 0, 0, address(0xbad)), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesSnwap() public {
        refuse(abi.encodeWithSignature("snwap(address,uint256,address,address,uint256,address,bytes)", address(zap), 0, address(zap), DAI, 0, address(0xbad), ""), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesExecute() public {
        refuse(abi.encodeWithSignature("execute(address,uint256,bytes)", address(zap), 0, ""), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesCurve() public {
        address[11] memory r; uint256[4][5] memory p; address[5] memory b;
        refuse(abi.encodeWithSignature("swapCurve(address,bool,address[11],uint256[4][5],address[5],uint256,uint256,uint256)", address(zap), true, r, p, b, 1, 1, 1), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesOtherRecipient() public {
        refuse(abi.encodeWithSignature("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)", address(0xbad), true, 500, address(0), DAI, 500e18, 0, block.timestamp), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesExactIn() public {
        refuse(abi.encodeWithSignature("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)", address(zap), false, 500, address(0), DAI, 1 ether, 0, block.timestamp), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesTokenIn() public {
        refuse(abi.encodeWithSignature("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)", address(zap), true, 500, WST, DAI, 500e18, 0, block.timestamp), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesOtherTokenOut() public {
        refuse(v3(WST, 1e17, 100), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesLidoForDai() public {
        refuse(lido(500e18), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesZammIds() public {
        refuse(abi.encodeWithSignature("swapVZ(address,bool,uint256,address,address,uint256,uint256,uint256,uint256,uint256)", address(zap), true, 30, address(0), DAI, 0, 7, 1, 1, block.timestamp), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesZammHook() public {
        uint256 hook = (1 << 255) | uint160(address(0xBADBAD));
        refuse(vz(DAI, 500e18, hook, 1 ether), TacitV2SwapZap2.BadRoute.selector);
        refuse(vz(DAI, 500e18, uint160(address(0xBADBAD)), 1 ether), TacitV2SwapZap2.BadRoute.selector);
        refuse(vz(DAI, 500e18, 10_001, 1 ether), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_refusesShortAndPadded() public {
        refuse(hex"deadbeef", TacitV2SwapZap2.BadRoute.selector);
        refuse(bytes.concat(v3(DAI, 500e18, 500), bytes32(0)), TacitV2SwapZap2.BadRoute.selector);
    }

    function test_refusesEthAndUnknownAssets() public {
        uint256[3] memory ids = [uint256(0), 1, 5];
        for (uint256 i; i < 3; i++) {
            TacitV2SwapZap2.Deposit memory d = TacitV2SwapZap2.Deposit(bytes32(ids[i]), 1, 1e8, BODY, user);
            vm.prank(user);
            vm.expectRevert(abi.encodeWithSelector(TacitV2SwapZap2.BadAsset.selector, bytes32(ids[i])));
            zap.depositWithEth(d, block.timestamp, "");
        }
    }

    // ---- TAC, from the pinned pool
    function tac(uint256 units) internal returns (uint256 spent, uint256 cost) {
        cost = zap.tacCost(units * 1e10, 0);
        uint256 had = IToken(TACT).balanceOf(user);
        spent = ok(2, TACT, units, cost * 101 / 100, "");
        uint256 excess = IToken(TACT).balanceOf(user) - had;
        require(spent >= cost - cost / 10000 && spent <= cost + cost / 1000, "spends about the least that buys it");
        require(excess <= units * 1e10 / 1000, "buys almost nothing above the deposit");
    }
    function test_tac100() public { tac(100e8); }
    function test_tac5000() public { tac(5000e8); }
    function test_tacSmall() public { tac(2e8); }
    function test_tacExactValue() public {
        uint256 cost = zap.tacCost(500e18, 0);
        ok(2, TACT, 500e8, cost, "");
    }
    function test_tacTooLittleEth() public {
        uint256 cost = zap.tacCost(500e18, 0);
        TacitV2SwapZap2.Deposit memory d = dep(2, 500e8);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Short.selector);
        zap.depositWithEth{value: cost - 1}(d, block.timestamp, "");
        require(user.balance == b);
    }
    function test_tacTakesNoRoute() public {
        TacitV2SwapZap2.Deposit memory d = dep(2, 100e8);
        bytes memory r = v3(TACT, 100e18, 3000);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.BadRoute.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
    }
    function split(uint256 units, uint256 bps) internal {
        uint256 cost = zap.tacCost(units * 1e10, bps);
        uint256 had = IToken(TACT).balanceOf(user);
        uint256 spent = ok(2, TACT, units, cost * 101 / 100, abi.encode(bps));
        require(spent <= cost + cost / 500, "spends about the least that buys it");
        require(IToken(TACT).balanceOf(user) - had <= units * 1e10 / 500, "buys almost nothing above the deposit");
    }
    function test_tacSplit5000() public { split(5000e8, 5000); }
    function test_tacSplit1000() public { split(1000e8, 5000); }
    function test_tacAmmOnly() public { split(100e8, 10_000); }
    function test_tacSplitIsCheaperAt5000() public view {
        require(zap.tacCost(5000e18, 5000) < zap.tacCost(5000e18, 0));
    }
    function test_tacRefusesBadShares() public {
        uint256[3] memory bad = [uint256(0), 10_001, type(uint256).max];
        for (uint256 i; i < 3; i++) {
            TacitV2SwapZap2.Deposit memory d = dep(2, 100e8);
            vm.prank(user);
            vm.expectRevert(TacitV2SwapZap2.BadRoute.selector);
            zap.depositWithEth{value: 1 ether}(d, block.timestamp, abi.encode(bad[i]));
        }
    }
    function test_tacSplitTooLittleEth() public {
        uint256 cost = zap.tacCost(500e18, 5000);
        TacitV2SwapZap2.Deposit memory d = dep(2, 500e8);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Short.selector);
        zap.depositWithEth{value: cost * 99 / 100}(d, block.timestamp, abi.encode(uint256(5000)));
        require(user.balance == b);
    }
    function test_tacAmmDownStillBuysFromThePool() public {
        uint256 cost = zap.tacCost(100e18, 0);
        vm.mockCall(AMM, abi.encodeWithSelector(ITacitAmm.quoteSwap.selector), "");
        ok(2, TACT, 100e8, cost * 101 / 100, "");
    }
    function test_daiNeedsARoute() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 100e8);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.BadRoute.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, "");
    }
    function test_routeCannotBuyTacForDai() public {
        refuse(v3(TACT, 500e18, 3000), TacitV2SwapZap2.BadRoute.selector);
    }
    function test_tacRefusedAfterTheChainSwitchesToken() public {
        TacitV2SwapZap2.Deposit memory d = dep(2, 100e8);
        vm.mockCall(CH, abi.encodeWithSignature("tacToken()"), abi.encode(address(0xBEEF)));
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TacitV2SwapZap2.BadAsset.selector, bytes32(uint256(2))));
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, "");
    }
    function test_tacMoreThanThePoolHolds() public {
        TacitV2SwapZap2.Deposit memory d = dep(2, 200_000e8);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Short.selector);
        zap.depositWithEth{value: 500 ether}(d, block.timestamp, "");
    }
    function test_tacZeroAmount() public {
        TacitV2SwapZap2.Deposit memory d = TacitV2SwapZap2.Deposit(bytes32(uint256(2)), 1, 0, BODY, user);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Short.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, "");
    }
    function test_tacStrayBalancesStay() public {
        uint256 cost;
        vm.deal(address(0xF00D), 1 ether);
        vm.prank(address(0xF00D));
        IPrecisionPool(POOL).swapExactIn{value: 0.02 ether}(address(0), 0.02 ether, 7e18, address(0xF00D));
        vm.prank(address(0xF00D));
        IToken(TACT).transfer(address(zap), 7e18);
        cost = zap.tacCost(100e18, 0);
        vm.deal(address(zap), 3 ether);
        ok(2, TACT, 100e8, cost * 2, "");
        require(IToken(TACT).balanceOf(address(zap)) == 7e18 && address(zap).balance == 3 ether);
    }
    /// A front-runner moves the price: either it still fits under msg.value or nothing moves.
    function testFuzz_tacFrontRun(uint256 units, uint256 push, uint256 bps) public {
        units = 1e8 + units % 8000e8;
        bps = bps % 7500;
        bytes memory route = bps == 0 ? bytes("") : abi.encode(bps);
        uint256 value = zap.tacCost(units * 1e10, bps) * 101 / 100;
        push = push % 2 ether;
        if (push != 0) {
            vm.deal(address(0xF00D), push);
            vm.prank(address(0xF00D));
            try IPrecisionPool(POOL).swapExactIn{value: push}(address(0), push, 0, address(0xF00D)) {} catch {}
        }
        TacitV2SwapZap2.Deposit memory d = dep(2, units);
        Snap memory a = snap(2, TACT);
        vm.prank(user);
        try zap.depositWithEth{value: value}(d, block.timestamp + 600, route) {
            check(a, 2, TACT, units, value);
        } catch {
            require(user.balance == a.userEth && IToken(TACT).balanceOf(CH) == a.chainTok, "nothing moved");
        }
    }
    function test_refundMustBeCaller() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        d.refund = address(0xBAD);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.BadRefund.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, v3(DAI, 500e18, 500));
    }
    function test_deadline() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Expired.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp - 1, v3(DAI, 500e18, 500));
    }

    // ---- whole-transaction reverts
    function test_tooLittleEth() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        bytes memory r = v3(DAI, 500e18, 500);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert();
        zap.depositWithEth{value: 0.05 ether}(d, block.timestamp, r);
        require(user.balance == b);
    }
    function test_capFull() public {
        uint256 units = uint256(IC(CH).capOf(bytes32(uint256(3)))) + 1e8;
        vm.deal(user, 100_000 ether);
        TacitV2SwapZap2.Deposit memory d = dep(3, units);
        bytes memory r = v2(DAI, units * 1e10, false);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert(bytes4(keccak256("OverCap()")));
        zap.depositWithEth{value: 90_000 ether}(d, block.timestamp, r);
        require(user.balance == b);
    }
    function test_rateMoved() public {
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        d.shares = d.shares * 2;
        bytes memory r = v3(DAI, 500e18, 500);
        uint256 b = user.balance;
        vm.prank(user);
        vm.expectRevert(bytes4(keccak256("BadValue()")));
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
        require(user.balance == b);
    }

    function test_reclaimPaysTheCallerInTheToken() public {
        ok(3, DAI, 500e8, 1 ether, v3(DAI, 500e18, 500));
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        vm.expectRevert();
        IC(CH).reclaim(d.asset, d.shares, d.amount, d.body, user);
        vm.warp(block.timestamp + 7 days);
        uint256 b = IToken(DAI).balanceOf(user);
        IC(CH).reclaim(d.asset, d.shares, d.amount, d.body, user);
        require(IToken(DAI).balanceOf(user) - b == 500e18);
    }

    // ---- stranded funds
    function give(address t, address to, uint256 amount) internal {
        address holder = address(0xD0);
        vm.deal(holder, 100 ether);
        TacitV2SwapZap2.Deposit memory d;
        bytes memory r = abi.encodeWithSignature("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)", holder, true, 500, address(0), t, amount, 0, block.timestamp);
        vm.prank(holder);
        (bool s,) = ZR.call{value: 50 ether}(r);
        require(s);
        vm.prank(holder);
        IToken(t).transfer(to, amount);
        d;
    }
    function test_strayBalancesInTheZapStay() public {
        give(DAI, address(zap), 7e18);
        vm.deal(address(zap), 3 ether);
        ok(3, DAI, 500e8, 1 ether, v3(DAI, 500e18, 500));
        require(address(zap).balance == 3 ether && IToken(DAI).balanceOf(address(zap)) == 7e18);
    }
    function mock(uint256 mode, uint256 pay, uint256 keep) internal {
        give(DAI, ZR, pay);
        vm.etch(ZR, type(MockRouter).runtimeCode);
        vm.store(ZR, bytes32(uint256(0)), bytes32(mode));
        vm.store(ZR, bytes32(uint256(1)), bytes32(uint256(uint160(DAI))));
        vm.store(ZR, bytes32(uint256(2)), bytes32(pay));
        vm.store(ZR, bytes32(uint256(3)), bytes32(keep));
        vm.store(ZR, bytes32(uint256(4)), bytes32(uint256(uint160(address(zap)))));
    }
    function test_ethLeftInTheRouterIsReturned() public {
        mock(0, 500e18, 0.3 ether);
        vm.deal(ZR, 0);
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        bytes memory r = v3(DAI, 500e18, 500);
        uint256 b = user.balance;
        vm.prank(user);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
        require(ZR.balance == 0, "nothing stays in the router");
        require(b - user.balance == 0.1 ether, "the rest came back");
    }
    function test_underDeliveryReverts() public {
        give(DAI, address(zap), 100e18); // a stray balance does not make up the difference
        mock(0, 450e18, 0);
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        bytes memory r = v3(DAI, 500e18, 500);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Short.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
    }
    function test_overDeliveryGoesToTheCaller() public {
        mock(0, 512e18, 0);
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        bytes memory r = v3(DAI, 500e18, 500);
        uint256 b = IToken(DAI).balanceOf(user);
        vm.prank(user);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
        require(IToken(DAI).balanceOf(user) - b == 12e18 && IToken(DAI).balanceOf(address(zap)) == 0);
    }

    // ---- reentrancy
    function test_reentryFromTheRouter() public {
        mock(1, 500e18, 0);
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        bytes memory r = v3(DAI, 500e18, 500);
        vm.prank(user);
        vm.expectRevert(TacitV2SwapZap2.Reentered.selector);
        zap.depositWithEth{value: 1 ether}(d, block.timestamp, r);
    }
    function test_reentryFromTheEthReturn() public {
        Reenterer c = new Reenterer(zap);
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        d.refund = address(c);
        c.go{value: 1 ether}(d, v3(DAI, 500e18, 500));
        require(c.tried() && bytes4(c.inner()) == TacitV2SwapZap2.Reentered.selector);
    }
    function test_callerThatCannotTakeEthReverts() public {
        NoReceive c = new NoReceive();
        TacitV2SwapZap2.Deposit memory d = dep(3, 500e8);
        d.refund = address(c);
        bytes memory r = v3(DAI, 500e18, 500);
        vm.expectRevert(TacitV2SwapZap2.EthReturnFailed.selector);
        c.go{value: 1 ether}(zap, d, r);
    }

    receive() external payable {}
}
