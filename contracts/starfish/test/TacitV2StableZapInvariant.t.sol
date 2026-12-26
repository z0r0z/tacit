// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2StableZap, ICurve3Pool, IUniswapV3PoolMinimal} from "../src/TacitV2StableZap.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockPermit2, Signatures, IBalance} from "./TacitV2PeripheryMocks.sol";
import {MockUsdc, MockUsdt, MockUsds, MockCurve3Pool, MockUniswapV3Pool} from "./TacitV2StableZapMocks.sol";

/// Fuzz and invariant tests of the DEPLOYED `TacitV2StableZap` (USDC, USDT, USDS), added with the re-audit of it: the zap holds no token and
/// allows no pool or chain anything after any call, however the call went (landed or reverted), whatever the sizes and prices.
abstract contract StableZapFixture is Signatures {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant DAI_ASSET = bytes32(uint256(3));
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant ALICE_PK = 0xA11CE;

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

    function _deploy() internal {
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
        dai.mint(address(pool), 1e32);
        v3pool = new MockUniswapV3Pool(address(dai), address(usds));
        dai.mint(address(v3pool), 1e32);
        zap = new TacitV2StableZap(
            chain, ICurve3Pool(address(pool)), IUniswapV3PoolMinimal(address(v3pool)), PERMIT2, address(usdc), address(usdt),
            address(usds)
        );
        address alice = vm.addr(ALICE_PK);
        usdc.mint(alice, 1e24);
        usdt.mint(alice, 1e24);
        usds.mint(alice, 1e34);
        vm.startPrank(alice);
        usdc.approve(PERMIT2, type(uint256).max);
        usdt.approve(PERMIT2, type(uint256).max);
        usds.approve(PERMIT2, type(uint256).max);
        vm.stopPrank();
    }

    function _assertClean() internal view {
        assertEq(usdc.balanceOf(address(zap)), 0, "no USDC");
        assertEq(usdt.balanceOf(address(zap)), 0, "no USDT");
        assertEq(usds.balanceOf(address(zap)), 0, "no USDS");
        assertEq(dai.balanceOf(address(zap)), 0, "no DAI");
        assertEq(usdc.allowance(address(zap), address(pool)), 0, "no USDC allowance");
        assertEq(usdt.allowance(address(zap), address(pool)), 0, "no USDT allowance");
        assertEq(dai.allowance(address(zap), address(chain)), 0, "no DAI allowance to the chain");
    }
}

contract StableZapHandler is Signatures {
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant PK = 0xA11CE;
    bytes32 constant DAI_ASSET = bytes32(uint256(3));
    TacitV2StableZap public zap;
    MockUsdc public usdc;
    MockUsdt public usdt;
    MockUsds public usds;
    MockCurve3Pool public pool;
    MockUniswapV3Pool public v3pool;
    uint256 public nonce;
    uint256 public body;
    uint256 public landed;
    uint256 public reverted;

    constructor(TacitV2StableZap z, MockUsdc c, MockUsdt t, MockUsds s, MockCurve3Pool p, MockUniswapV3Pool v) {
        zap = z;
        usdc = c;
        usdt = t;
        usds = s;
        pool = p;
        v3pool = v;
    }

    /// `route`: 0 USDC by its own permit, 1 USDC by Permit2, 2 USDT, 3 USDS. `floorMode`: 0 an exact floor, 1 a floor above any price.
    function deposit(uint96 inRaw, uint16 rate, uint8 route, uint8 floorMode, int8 shift) external {
        route %= 4;
        uint256 amountIn = route == 3 ? bound(uint256(inRaw), 1e12, 900_000e18) : bound(uint256(inRaw), 1e3, 900_000e6);
        pool.setRateBps(bound(rate, 8000, 10_000));
        v3pool.setRateBps(bound(rate, 8000, 10_000));
        address token = route == 3 ? address(usds) : route == 2 ? address(usdt) : address(usdc);
        uint256 dy = route == 3 ? amountIn * v3pool.rateBps() / 10_000 : zap.quote(token, amountIn);
        uint256 minDy = floorMode % 2 == 1 ? dy * 2 : dy;
        uint256 amount = dy / 1e10;
        int256 s = int256(shift) % 4;
        amount = s >= 0 ? amount + uint256(s) : (amount > uint256(-s) ? amount - uint256(-s) : 0);
        if (amount == 0) return;
        TacitV2StableZap.Deposit memory d = TacitV2StableZap.Deposit(DAI_ASSET, amount, amount, bytes32(++body), address(0x8EF0));
        uint256 dl = block.timestamp + 1 hours;
        address me = vm.addr(PK);
        if (route == 0) {
            (uint8 v, bytes32 r, bytes32 sg) = _permit2612(address(usdc), PK, address(zap), amountIn, dl);
            vm.prank(me);
            try zap.depositUsdcWithPermit(d, amountIn, minDy, dl, v, r, sg) {
                ++landed;
            } catch {
                ++reverted;
            }
        } else {
            uint256 n = ++nonce;
            bytes memory sig = _permit2Sig(PERMIT2, PK, token, amountIn, address(zap), n, dl);
            vm.prank(me);
            try zap.depositStableWithPermit2(d, token, amountIn, minDy, n, dl, sig) {
                ++landed;
            } catch {
                ++reverted;
            }
        }
    }
}

contract TacitV2StableZapInvariantTest is StableZapFixture {
    StableZapHandler handler;

    function setUp() public {
        _deploy();
        handler = new StableZapHandler(zap, usdc, usdt, usds, pool, v3pool);
        targetContract(address(handler));
    }

    /// the random run really exercised both outcomes, so "nothing left behind" is not vacuous
    function afterInvariant() public view {
        assertGt(handler.landed(), 0, "some deposits landed");
        assertGt(handler.reverted(), 0, "and some reverted");
    }

    function invariant_theZapHoldsNothingAndAllowsNothing() public view {
        _assertClean();
    }
}

/// Fuzz: any size and price, any deposit relative to the swap: lands exactly (the chain gets `amount * UNIT`, the refund address every wei above it,
/// the payer paid exactly `amountIn`) or reverts moving nothing, and either way leaves the zap clean.
contract TacitV2StableZapFuzzTest is StableZapFixture {
    address refund = address(0x8EF0);
    uint256 bodies;
    uint256 nonces;

    function setUp() public {
        _deploy();
    }

    function testFuzz_permit2DepositEitherLandsExactlyOrRevertsCleanly(uint96 inRaw, uint16 rate, uint8 route, int8 shift) public {
        route %= 3; // 0 USDC, 1 USDT, 2 USDS (all by Permit2)
        uint256 amountIn = route == 2 ? bound(uint256(inRaw), 1e12, 900_000e18) : bound(uint256(inRaw), 1e3, 900_000e6);
        pool.setRateBps(bound(rate, 8000, 10_000));
        v3pool.setRateBps(bound(rate, 8000, 10_000));
        address token = route == 2 ? address(usds) : route == 1 ? address(usdt) : address(usdc);
        uint256 dy = route == 2 ? amountIn * v3pool.rateBps() / 10_000 : zap.quote(token, amountIn);
        int256 s = int256(shift) % 4;
        uint256 amount = dy / UNIT;
        amount = s >= 0 ? amount + uint256(s) : (amount > uint256(-s) ? amount - uint256(-s) : 0);
        if (amount == 0) return;
        TacitV2StableZap.Deposit memory d = TacitV2StableZap.Deposit(DAI_ASSET, amount, amount, bytes32(++bodies), refund);
        uint256 n = ++nonces;
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, token, amountIn, address(zap), n, dl);
        address alice = vm.addr(ALICE_PK);
        uint256 aliceBefore = IBalance(token).balanceOf(alice);
        uint256 chainBefore = dai.balanceOf(address(chain));
        uint256 refundBefore = dai.balanceOf(refund);
        vm.prank(alice);
        try zap.depositStableWithPermit2(d, token, amountIn, dy, n, dl, sig) {
            assertEq(aliceBefore - IBalance(token).balanceOf(alice), amountIn, "paid exactly amountIn");
            assertEq(dai.balanceOf(address(chain)) - chainBefore, amount * UNIT, "the chain got exactly the deposit");
            assertEq(dai.balanceOf(refund) - refundBefore, dy - amount * UNIT, "every wei above it was refunded");
        } catch {
            assertEq(IBalance(token).balanceOf(alice), aliceBefore, "a revert moved nothing");
        }
        _assertClean();
    }
}
