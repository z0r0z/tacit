// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2StableZap, ICurve3Pool, IUniswapV3PoolMinimal} from "../src/TacitV2StableZap.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockPermit2, Signatures, IBalance} from "./TacitV2PeripheryMocks.sol";
import {MockUsdc, MockUsdt, MockUsds, MockCurve3Pool, MockUniswapV3Pool} from "./TacitV2StableZapMocks.sol";

contract TacitV2StableZapTest is Signatures {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant ALICE_PK = 0xA11CE;

    address alice;
    address refund = address(0x8EF0);
    address mallory = address(0xBAD);

    PermitToken tac;
    MockDai dai;
    MockWstEth wst;
    MockUsdc usdc;
    MockUsdt usdt;
    MockUsds usds;
    MockCurve3Pool pool;
    MockUniswapV3Pool v3pool;
    TacitBlocksV2 chain;
    TacitV2StableZap zap;
    uint256 bodies;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(PERMIT2, address(new MockPermit2()).code);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        usdc = new MockUsdc();
        usdt = new MockUsdt();
        usds = new MockUsds();
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, address(0x60F), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        pool = new MockCurve3Pool(address(dai), address(usdc), address(usdt));
        dai.mint(address(pool), 1e30); // the pool's own liquidity, to pay swaps out of
        v3pool = new MockUniswapV3Pool(address(dai), address(usds)); // token0 = DAI, token1 = USDS, as the real pool has it
        dai.mint(address(v3pool), 1e30);
        zap = new TacitV2StableZap(
            chain, ICurve3Pool(address(pool)), IUniswapV3PoolMinimal(address(v3pool)), PERMIT2, address(usdc), address(usdt),
            address(usds)
        );
        alice = vm.addr(ALICE_PK);
        usdc.mint(alice, 1e18);
        usdt.mint(alice, 1e18);
        usds.mint(alice, 1_000_000e18);
        vm.prank(alice);
        usdt.approve(PERMIT2, type(uint256).max); // USDT's standing Permit2 approval: the one most wallets already carry
        vm.prank(alice);
        usds.approve(PERMIT2, type(uint256).max); // USDS's own standing Permit2 approval, the same pattern
    }

    function _d(uint256 amount) internal returns (TacitV2StableZap.Deposit memory) {
        return TacitV2StableZap.Deposit(DAI, amount, amount, bytes32(++bodies), refund);
    }

    function _pending(TacitV2StableZap.Deposit memory d) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
    }

    /// What every call leaves: the zap holds neither token, and allows neither the pool nor the chain anything.
    function _clean(address token) internal view {
        assertEq(IBalance(token).balanceOf(address(zap)), 0, "the zap holds nothing");
        assertEq(IBalance(address(dai)).balanceOf(address(zap)), 0, "nor any DAI");
        assertEq(IBalance(token).allowance(address(zap), address(pool)), 0, "and allows the pool nothing");
        assertEq(IBalance(address(dai)).allowance(address(zap), address(chain)), 0, "nor the chain any DAI");
    }

    /// What every USDS/V3 call leaves: the zap holds neither token. Uniswap's `swap` is paid through the callback, not an
    /// allowance, so there is no pool allowance to check here.
    function _cleanV3() internal view {
        assertEq(usds.balanceOf(address(zap)), 0, "the zap holds no USDS");
        assertEq(dai.balanceOf(address(zap)), 0, "nor any DAI");
    }

    function test_constructorChecksThePoolsCoins() public {
        MockCurve3Pool bad = new MockCurve3Pool(address(dai), address(usdt), address(usdc)); // 1 and 2 swapped
        vm.expectRevert(TacitV2StableZap.BadTarget.selector);
        new TacitV2StableZap(
            chain, ICurve3Pool(address(bad)), IUniswapV3PoolMinimal(address(v3pool)), PERMIT2, address(usdc), address(usdt),
            address(usds)
        );
    }

    function test_constructorChecksTheV3PoolsTokens() public {
        MockUniswapV3Pool bad = new MockUniswapV3Pool(address(usdc), address(usds)); // DAI isn't either side
        vm.expectRevert(TacitV2StableZap.BadTarget.selector);
        new TacitV2StableZap(
            chain, ICurve3Pool(address(pool)), IUniswapV3PoolMinimal(address(bad)), PERMIT2, address(usdc), address(usdt),
            address(usds)
        );
    }

    function test_quoteMatchesThePoolsOwnGetDy() public view {
        assertEq(zap.quote(address(usdc), 1000e6), pool.get_dy(1, 0, 1000e6));
        assertEq(zap.quote(address(usdt), 1000e6), pool.get_dy(2, 0, 1000e6));
    }

    function test_usdcWithPermitDepositsExactDai() public {
        uint256 amountIn = 1000e6; // 1000 USDC
        uint256 dy = pool.get_dy(1, 0, amountIn); // 999 DAI at the mock's 9990bps rate
        uint256 amount = dy / UNIT; // the deposit this buys, in value units, with nothing left over
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        uint256 before = usdc.balanceOf(alice);
        vm.prank(alice);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
        assertEq(_pending(d), refund, "the wallet's deposit, reclaimable by its refund address");
        assertEq(dai.balanceOf(address(chain)), amount * UNIT, "exactly what the deposit asked for");
        assertEq(before - usdc.balanceOf(alice), amountIn, "exactly what the permit allowed");
        assertEq(usdc.allowance(alice, address(zap)), 0, "the permit allowed exactly that");
        _clean(address(usdc));
    }

    function test_usdtViaPermit2DepositsExactDai() public {
        uint256 amountIn = 500e6; // 500 USDT
        uint256 dy = pool.get_dy(2, 0, amountIn);
        uint256 amount = dy / UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usdt), amountIn, address(zap), 7, dl);
        // Permit2 checks the signature against the zap's own caller as the signing owner, so no one else can spend it
        vm.prank(mallory);
        vm.expectRevert(MockPermit2.InvalidSigner.selector);
        zap.depositStableWithPermit2(d, address(usdt), amountIn, dy, 7, dl, sig);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, address(usdt), amountIn, dy, 7, dl, sig);
        assertEq(_pending(d), refund);
        assertEq(dai.balanceOf(address(chain)), amount * UNIT);
        _clean(address(usdt));
        // the signature is spent
        TacitV2StableZap.Deposit memory e = _d(amount);
        vm.prank(alice);
        vm.expectRevert(MockPermit2.InvalidNonce.selector);
        zap.depositStableWithPermit2(e, address(usdt), amountIn, dy, 7, dl, sig);
    }

    function test_usdcCanAlsoGoThroughPermit2() public {
        vm.prank(alice);
        usdc.approve(PERMIT2, type(uint256).max);
        uint256 amountIn = 200e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 amount = dy / UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usdc), amountIn, address(zap), 1, dl);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, address(usdc), amountIn, dy, 1, dl, sig);
        assertEq(_pending(d), refund);
        _clean(address(usdc));
    }

    function test_excessAboveTheDepositIsRefunded() public {
        uint256 amountIn = 1000e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 amount = (dy / UNIT) - 10; // the deposit asks for less than the swap will return
        uint256 base = amount * UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        uint256 before = dai.balanceOf(refund);
        vm.prank(alice);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
        assertEq(dai.balanceOf(address(chain)), base, "the chain got only what the deposit named");
        assertEq(dai.balanceOf(refund) - before, dy - base, "the rest went to the refund address");
        _clean(address(usdc));
    }

    function test_swapShortOfTheDepositReverts() public {
        uint256 amountIn = 1000e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 amount = (dy / UNIT) + 1; // the deposit asks for one value unit more than the swap will return
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap.ShortDai.selector);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
        // nothing moved: the permit was never consumed, and alice still has every one of her tokens
        assertEq(usdc.balanceOf(alice), 1e18);
        _clean(address(usdc));
    }

    function test_aWorsePriceThanTheCallersFloorRevertsBeforeAnythingIsPulled() public {
        uint256 amountIn = 1000e6;
        uint256 quotedDy = pool.get_dy(1, 0, amountIn); // alice quotes now, signs a permit for this price
        uint256 amount = quotedDy / UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        uint256 usdcBefore = usdc.balanceOf(alice);
        uint256 allowanceBefore = usdc.allowance(alice, address(zap));
        pool.setRateBps(9000); // the price moves against her before the transaction lands (a sandwich, or just the market)
        vm.prank(alice);
        vm.expectRevert(MockCurve3Pool.SlippageTooHigh.selector);
        zap.depositUsdcWithPermit(d, amountIn, quotedDy, dl, v, r, s);
        // the whole transaction reverted: even the permit (signed, not yet submitted) never took effect
        assertEq(usdc.balanceOf(alice), usdcBefore);
        assertEq(usdc.allowance(alice, address(zap)), allowanceBefore);
    }

    function test_onlyDaiIsDeposited() public {
        TacitV2StableZap.Deposit memory d = TacitV2StableZap.Deposit(TAC, 1e8, 1e8, bytes32(++bodies), refund);
        uint256 amountIn = 1000e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap.BadAsset.selector, TAC));
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
    }

    function test_onlyUsdcUsdtOrUsdsAreAcceptedByPermit2() public {
        vm.prank(alice);
        tac.approve(PERMIT2, type(uint256).max);
        tac.mint(alice, 1e30);
        TacitV2StableZap.Deposit memory d = _d(1e8);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(tac), 1000e18, address(zap), 1, dl);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap.BadToken.selector, address(tac)));
        zap.depositStableWithPermit2(d, address(tac), 1000e18, 0, 1, dl, sig);
    }

    function test_badRefundReverts() public {
        TacitV2StableZap.Deposit memory d = TacitV2StableZap.Deposit(DAI, 1e8, 1e8, bytes32(++bodies), address(zap));
        uint256 amountIn = 1000e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), ALICE_PK, address(zap), amountIn, dl);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap.BadRefund.selector);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
    }

    function test_withoutAPermitOrAllowanceNothingMoves() public {
        TacitV2StableZap.Deposit memory d = _d(1e8);
        uint256 amountIn = 1000e6;
        uint256 dy = pool.get_dy(1, 0, amountIn);
        uint256 dl = block.timestamp + 1 hours;
        // a permit signed by someone else: it passes over and stops at the allowance, as mallory
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(usdc), 0xB0B, address(zap), amountIn, dl);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap.NotAllowed.selector);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, v, r, s);
        // an allowance given beforehand is enough, with no permit at all
        vm.prank(alice);
        usdc.approve(address(zap), amountIn);
        vm.prank(alice);
        zap.depositUsdcWithPermit(d, amountIn, dy, dl, 0, bytes32(0), bytes32(0));
        assertEq(_pending(d), refund);
        _clean(address(usdc));
    }

    function test_usdsViaPermit2DepositsExactDai() public {
        uint256 amountIn = 1000e18; // 1000 USDS; both USDS and DAI are 18 decimals, unlike the Curve leg's 6-decimal tokens
        uint256 dy = amountIn * v3pool.rateBps() / 10_000;
        uint256 amount = dy / UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usds), amountIn, address(zap), 11, dl);
        uint256 before = usds.balanceOf(alice);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, address(usds), amountIn, dy, 11, dl, sig);
        assertEq(_pending(d), refund, "the wallet's deposit, reclaimable by its refund address");
        assertEq(dai.balanceOf(address(chain)), amount * UNIT, "exactly what the deposit asked for");
        assertEq(before - usds.balanceOf(alice), amountIn, "exactly what the signature allowed");
        _cleanV3();
    }

    function test_excessAboveTheDepositIsRefundedForUsdsToo() public {
        uint256 amountIn = 1000e18;
        uint256 dy = amountIn * v3pool.rateBps() / 10_000;
        uint256 amount = (dy / UNIT) - 10; // the deposit asks for less than the swap will return
        uint256 base = amount * UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usds), amountIn, address(zap), 12, dl);
        uint256 before = dai.balanceOf(refund);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, address(usds), amountIn, dy, 12, dl, sig);
        assertEq(dai.balanceOf(address(chain)), base, "the chain got only what the deposit named");
        assertEq(dai.balanceOf(refund) - before, dy - base, "the rest went to the refund address");
        _cleanV3();
    }

    function test_aWorsePriceThanTheCallersFloorRevertsForUsdsToo() public {
        uint256 amountIn = 1000e18;
        uint256 quotedDy = amountIn * v3pool.rateBps() / 10_000; // alice quotes now, signs a permit for this price
        uint256 amount = quotedDy / UNIT;
        TacitV2StableZap.Deposit memory d = _d(amount);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usds), amountIn, address(zap), 13, dl);
        uint256 usdsBefore = usds.balanceOf(alice);
        v3pool.setRateBps(9000); // the price moves against her before the transaction lands
        // Uniswap has no minDy of its own: this zap's own post-swap check catches it, same as Curve's internal revert does
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap.ShortDai.selector);
        zap.depositStableWithPermit2(d, address(usds), amountIn, quotedDy, 13, dl, sig);
        // the whole transaction reverted: even the Permit2 pull never took effect
        assertEq(usds.balanceOf(alice), usdsBefore);
    }

    function test_directCallToTheV3CallbackReverts() public {
        // an attacker who never went through a real swap, trying to make the zap pay out tokens it holds for other deposits
        vm.prank(mallory);
        vm.expectRevert(TacitV2StableZap.NotPool.selector);
        zap.uniswapV3SwapCallback(1000e18, 0, "");
    }
}
