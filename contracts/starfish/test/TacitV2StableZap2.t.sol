// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {ICurve3Pool} from "../src/TacitV2StableZap.sol";
import {TacitV2StableZap2, ICurveNg} from "../src/TacitV2StableZap2.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockPermit2, Signatures, IBalance} from "./TacitV2PeripheryMocks.sol";
import {MockUsdc, MockUsdt, MockCurve3Pool} from "./TacitV2StableZapMocks.sol";
import {MockStable18, MockCurveNg} from "./TacitV2StableZap2Mocks.sol";

/// Unit tests of `TacitV2StableZap2` against mock pools (the mainnet fork suite checks the real ones). Every call, whether it
/// succeeds or reverts, must leave the zap holding no token and allowing no pool or chain anything.
contract TacitV2StableZap2Test is Signatures {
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
    MockStable18 usde;
    MockStable18 bold;
    MockCurveNg usdePool;
    MockCurveNg boldPool;
    MockCurve3Pool pool3;
    TacitBlocksV2 chain;
    TacitV2StableZap2 zap;
    uint256 bodies;
    uint256 nonces;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(PERMIT2, address(new MockPermit2()).code);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        usdc = new MockUsdc();
        usdt = new MockUsdt();
        usde = new MockStable18("Ethena USDe", "USDe");
        bold = new MockStable18("BOLD Stablecoin", "BOLD");
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, address(0x60F), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        usdePool = new MockCurveNg(address(usde), address(dai), 18, 18);
        boldPool = new MockCurveNg(address(bold), address(usdc), 18, 6);
        pool3 = new MockCurve3Pool(address(dai), address(usdc), address(usdt));
        dai.mint(address(usdePool), 1e30);
        usdc.mint(address(boldPool), 1e18);
        dai.mint(address(pool3), 1e30);
        zap = new TacitV2StableZap2(
            chain, ICurveNg(address(usdePool)), ICurveNg(address(boldPool)), ICurve3Pool(address(pool3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        alice = vm.addr(ALICE_PK);
        usde.mint(alice, 1_000_000e18);
        bold.mint(alice, 1_000_000e18);
        vm.prank(alice);
        usde.approve(PERMIT2, type(uint256).max);
        vm.prank(alice);
        bold.approve(PERMIT2, type(uint256).max);
    }

    function _d(uint256 amount) internal returns (TacitV2StableZap2.Deposit memory) {
        return TacitV2StableZap2.Deposit(DAI, amount, amount, bytes32(++bodies), refund);
    }

    function _pending(TacitV2StableZap2.Deposit memory d) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
    }

    /// What every call leaves: the zap holds none of the four tokens and allows no pool or the chain anything.
    function _clean() internal view {
        assertEq(usde.balanceOf(address(zap)), 0, "no USDe");
        assertEq(bold.balanceOf(address(zap)), 0, "no BOLD");
        assertEq(usdc.balanceOf(address(zap)), 0, "no USDC");
        assertEq(dai.balanceOf(address(zap)), 0, "no DAI");
        assertEq(usde.allowance(address(zap), address(usdePool)), 0, "no USDe allowance");
        assertEq(bold.allowance(address(zap), address(boldPool)), 0, "no BOLD allowance");
        assertEq(usdc.allowance(address(zap), address(pool3)), 0, "no USDC allowance");
        assertEq(dai.allowance(address(zap), address(chain)), 0, "no DAI allowance to the chain");
    }

    function _pull(address token, uint256 amountIn, uint256 minDy, TacitV2StableZap2.Deposit memory d, uint256 nonce)
        internal
        returns (bytes memory sig, uint256 dl)
    {
        dl = block.timestamp + 1 hours;
        sig = _permit2Sig(PERMIT2, ALICE_PK, token, amountIn, address(zap), nonce, dl);
        minDy;
        d;
    }

    function _go(address token, uint256 amountIn, uint256 minDy, TacitV2StableZap2.Deposit memory d) internal {
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(token, amountIn, minDy, d, n);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, token, amountIn, minDy, n, dl, sig);
    }

    // ───────────── construction ─────────────

    function test_constructorChecksEachPoolsCoins() public {
        MockCurveNg badUsde = new MockCurveNg(address(dai), address(usde), 18, 18); // swapped
        vm.expectRevert(TacitV2StableZap2.BadTarget.selector);
        new TacitV2StableZap2(
            chain, ICurveNg(address(badUsde)), ICurveNg(address(boldPool)), ICurve3Pool(address(pool3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        MockCurveNg badBold = new MockCurveNg(address(bold), address(dai), 18, 18); // the second coin is not USDC
        vm.expectRevert(TacitV2StableZap2.BadTarget.selector);
        new TacitV2StableZap2(
            chain, ICurveNg(address(usdePool)), ICurveNg(address(badBold)), ICurve3Pool(address(pool3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        MockCurve3Pool bad3 = new MockCurve3Pool(address(dai), address(usdt), address(usdc)); // USDC is not coin 1
        vm.expectRevert(TacitV2StableZap2.BadTarget.selector);
        new TacitV2StableZap2(
            chain, ICurveNg(address(usdePool)), ICurveNg(address(boldPool)), ICurve3Pool(address(bad3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        vm.expectRevert(TacitV2StableZap2.BadTarget.selector); // a target with no code
        new TacitV2StableZap2(
            chain, ICurveNg(address(usdePool)), ICurveNg(address(boldPool)), ICurve3Pool(address(pool3)), address(0x1234),
            address(usde), address(bold), address(usdc)
        );
    }

    function test_quoteChainsBothHopsForBold() public view {
        assertEq(zap.quote(address(usde), 1000e18), usdePool.get_dy(0, 1, 1000e18));
        assertEq(zap.quote(address(bold), 1000e18), pool3.get_dy(1, 0, boldPool.get_dy(0, 1, 1000e18)));
    }

    function test_quoteRejectsAnyOtherToken() public {
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap2.BadToken.selector, address(usdc)));
        zap.quote(address(usdc), 1e6);
    }

    // ───────────── the deposits ─────────────

    function test_usdeDepositsExactDai() public {
        uint256 amountIn = 1000e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        uint256 amount = dy / UNIT;
        TacitV2StableZap2.Deposit memory d = _d(amount);
        uint256 before = usde.balanceOf(alice);
        _go(address(usde), amountIn, dy, d);
        assertEq(_pending(d), refund, "the wallet's deposit, reclaimable by its refund address");
        assertEq(dai.balanceOf(address(chain)), amount * UNIT, "exactly what the deposit asked for");
        assertEq(before - usde.balanceOf(alice), amountIn, "exactly what the signature allowed");
        _clean();
    }

    function test_boldDepositsExactDaiThroughTwoHops() public {
        uint256 amountIn = 1000e18;
        uint256 dy = zap.quote(address(bold), amountIn);
        uint256 amount = dy / UNIT;
        TacitV2StableZap2.Deposit memory d = _d(amount);
        uint256 before = bold.balanceOf(alice);
        _go(address(bold), amountIn, dy, d);
        assertEq(_pending(d), refund);
        assertEq(dai.balanceOf(address(chain)), amount * UNIT);
        assertEq(before - bold.balanceOf(alice), amountIn);
        _clean();
    }

    function test_excessAboveTheDepositIsRefundedForBoth() public {
        uint256 amountIn = 1000e18;
        uint256 dyE = usdePool.get_dy(0, 1, amountIn);
        uint256 amountE = (dyE / UNIT) - 10;
        TacitV2StableZap2.Deposit memory e = _d(amountE);
        uint256 r0 = dai.balanceOf(refund);
        _go(address(usde), amountIn, dyE, e);
        assertEq(dai.balanceOf(address(chain)), amountE * UNIT);
        assertEq(dai.balanceOf(refund) - r0, dyE - amountE * UNIT, "the rest of the USDe swap went to the refund address");
        uint256 dyB = zap.quote(address(bold), amountIn);
        uint256 amountB = (dyB / UNIT) - 10;
        TacitV2StableZap2.Deposit memory b = _d(amountB);
        uint256 r1 = dai.balanceOf(refund);
        uint256 c1 = dai.balanceOf(address(chain));
        _go(address(bold), amountIn, dyB, b);
        assertEq(dai.balanceOf(address(chain)) - c1, amountB * UNIT);
        assertEq(dai.balanceOf(refund) - r1, dyB - amountB * UNIT, "and the rest of the BOLD route's");
        _clean();
    }

    function test_swapShortOfTheDepositReverts() public {
        uint256 amountIn = 1000e18;
        uint256 dy = zap.quote(address(bold), amountIn);
        TacitV2StableZap2.Deposit memory d = _d((dy / UNIT) + 1); // one value unit more than the route returns
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(bold), amountIn, dy, d, n);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap2.ShortDai.selector);
        zap.depositStableWithPermit2(d, address(bold), amountIn, dy, n, dl, sig);
        assertEq(bold.balanceOf(alice), 1_000_000e18, "nothing was taken");
        _clean();
    }

    // ───────────── price and floor ─────────────

    function test_aWorsePriceThanTheFloorRevertsForUsde() public {
        uint256 amountIn = 1000e18;
        uint256 quoted = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(quoted / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, quoted, d, n);
        usdePool.setRateBps(9000); // the price moves against her before the transaction lands
        vm.prank(alice);
        vm.expectRevert(MockCurveNg.SlippageTooHigh.selector);
        zap.depositStableWithPermit2(d, address(usde), amountIn, quoted, n, dl, sig);
        assertEq(usde.balanceOf(alice), 1_000_000e18, "the whole transaction reverted, the pull with it");
        _clean();
    }

    function test_aWorsePriceAtEitherHopOfBoldRevertsOnTheFinalFloor() public {
        uint256 amountIn = 1000e18;
        uint256 quoted = zap.quote(address(bold), amountIn);
        TacitV2StableZap2.Deposit memory d = _d(quoted / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(bold), amountIn, quoted, d, n);
        boldPool.setRateBps(9000); // the FIRST hop is worse: its own floor is zero, the final DAI catches it
        vm.prank(alice);
        vm.expectRevert(MockCurve3Pool.SlippageTooHigh.selector);
        zap.depositStableWithPermit2(d, address(bold), amountIn, quoted, n, dl, sig);
        boldPool.setRateBps(9990);
        pool3.setRateBps(9000); // the SECOND hop is worse
        vm.prank(alice);
        vm.expectRevert(MockCurve3Pool.SlippageTooHigh.selector);
        zap.depositStableWithPermit2(d, address(bold), amountIn, quoted, n, dl, sig);
        assertEq(bold.balanceOf(alice), 1_000_000e18);
        _clean();
    }

    function test_aHostilePoolThatIgnoresItsFloorIsCaughtByTheZapsOwnCheck() public {
        uint256 amountIn = 1000e18;
        uint256 quoted = usdePool.get_dy(0, 1, amountIn);
        usdePool.setHostile(true, 500); // pays 5% less than it quoted and never reverts
        TacitV2StableZap2.Deposit memory d = _d(quoted / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, quoted, d, n);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap2.ShortDai.selector);
        zap.depositStableWithPermit2(d, address(usde), amountIn, quoted, n, dl, sig);
        _clean();
    }

    function test_aSizeBeyondThePoolsDepthRevertsAndMovesNothing() public {
        MockCurveNg thin = new MockCurveNg(address(usde), address(dai), 18, 18);
        dai.mint(address(thin), 100e18); // holds 100 DAI
        TacitV2StableZap2 z = new TacitV2StableZap2(
            chain, ICurveNg(address(thin)), ICurveNg(address(boldPool)), ICurve3Pool(address(pool3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        uint256 amountIn = 1000e18;
        TacitV2StableZap2.Deposit memory d = _d(99e8);
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, address(usde), amountIn, address(z), 77, dl);
        vm.prank(alice);
        vm.expectRevert();
        z.depositStableWithPermit2(d, address(usde), amountIn, 0, 77, dl, sig);
        assertEq(usde.balanceOf(alice), 1_000_000e18);
        assertEq(usde.balanceOf(address(z)), 0);
    }

    // ───────────── what a call may carry ─────────────

    function test_onlyDaiIsDeposited() public {
        TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(TAC, 1e8, 1e8, bytes32(++bodies), refund);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), 1000e18, 0, d, n);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap2.BadAsset.selector, TAC));
        zap.depositStableWithPermit2(d, address(usde), 1000e18, 0, n, dl, sig);
    }

    function test_onlyUsdeOrBoldAreAccepted() public {
        usdc.mint(alice, 1000e6);
        vm.prank(alice);
        usdc.approve(PERMIT2, type(uint256).max);
        TacitV2StableZap2.Deposit memory d = _d(1e8);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usdc), 1000e6, 0, d, n);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap2.BadToken.selector, address(usdc)));
        zap.depositStableWithPermit2(d, address(usdc), 1000e6, 0, n, dl, sig);
    }

    function test_badRefundReverts() public {
        TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(DAI, 1e8, 1e8, bytes32(++bodies), address(zap));
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), 1000e18, 0, d, n);
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap2.BadRefund.selector);
        zap.depositStableWithPermit2(d, address(usde), 1000e18, 0, n, dl, sig);
    }

    function test_zeroAmountReverts() public {
        TacitV2StableZap2.Deposit memory d = _d(1e8);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), 0, 0, d, n);
        vm.prank(alice);
        vm.expectRevert(); // a zero swap is refused by the pool (or the chain's own zero checks), never a silent deposit
        zap.depositStableWithPermit2(d, address(usde), 0, 0, n, dl, sig);
        _clean();
    }

    // ───────────── Permit2 misuse ─────────────

    function test_aSignatureCannotBeSpentByAnotherCaller() public {
        uint256 amountIn = 500e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(dy / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, dy, d, n);
        vm.prank(mallory);
        vm.expectRevert(MockPermit2.InvalidSigner.selector);
        zap.depositStableWithPermit2(d, address(usde), amountIn, dy, n, dl, sig);
    }

    function test_aSignatureIsSpentOnce() public {
        uint256 amountIn = 500e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(dy / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, dy, d, n);
        vm.prank(alice);
        zap.depositStableWithPermit2(d, address(usde), amountIn, dy, n, dl, sig);
        TacitV2StableZap2.Deposit memory e = _d(dy / UNIT);
        vm.prank(alice);
        vm.expectRevert(MockPermit2.InvalidNonce.selector);
        zap.depositStableWithPermit2(e, address(usde), amountIn, dy, n, dl, sig);
    }

    function test_aSignatureForOneAmountOrTokenDoesNotCoverAnother() public {
        uint256 amountIn = 500e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(dy / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, dy, d, n);
        vm.prank(alice);
        vm.expectRevert(MockPermit2.InvalidSigner.selector); // a larger pull than was signed
        zap.depositStableWithPermit2(d, address(usde), amountIn + 1, dy, n, dl, sig);
        vm.prank(alice);
        vm.expectRevert(MockPermit2.InvalidSigner.selector); // the other coin
        zap.depositStableWithPermit2(d, address(bold), amountIn, dy, n, dl, sig);
    }

    function test_anExpiredSignatureIsRefused() public {
        uint256 amountIn = 500e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(dy / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, dy, d, n);
        vm.warp(dl + 1);
        vm.prank(alice);
        vm.expectRevert(MockPermit2.SignatureExpired.selector);
        zap.depositStableWithPermit2(d, address(usde), amountIn, dy, n, dl, sig);
    }

    // ───────────── reentrancy ─────────────

    function test_aPoolThatReentersTheZapIsRefused() public {
        uint256 amountIn = 500e18;
        uint256 dy = usdePool.get_dy(0, 1, amountIn);
        TacitV2StableZap2.Deposit memory d = _d(dy / UNIT);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(address(usde), amountIn, dy, d, n);
        usdePool.setHook(address(zap), abi.encodeCall(TacitV2StableZap2.depositStableWithPermit2, (d, address(usde), amountIn, dy, n + 1, dl, sig)));
        vm.prank(alice);
        vm.expectRevert(TacitV2StableZap2.Reentered.selector);
        zap.depositStableWithPermit2(d, address(usde), amountIn, dy, n, dl, sig);
        _clean();
    }

    // ───────────── decimals and rounding (fuzz) ─────────────

    /// Any size, any price a pool might quote, any deposit relative to the swap: either the call lands exactly (the chain gets
    /// `amount * UNIT`, the refund address gets every wei above it, Alice paid exactly `amountIn`) or it reverts, and in both
    /// cases the zap holds nothing and allows nothing.
    function testFuzz_depositEitherLandsExactlyOrRevertsCleanly(uint96 inRaw, uint16 rate1, uint16 rate2, int16 shift, bool isBold) public {
        uint256 amountIn = bound(uint256(inRaw), 1e12, 900_000e18);
        usdePool.setRateBps(bound(rate1, 9000, 10_000));
        boldPool.setRateBps(bound(rate1, 9000, 10_000));
        pool3.setRateBps(bound(rate2, 9000, 10_000));
        address token = isBold ? address(bold) : address(usde);
        uint256 dy = zap.quote(token, amountIn);
        uint256 adj = uint256(uint16(shift)) % 5;
        uint256 amount = shift >= 0 ? dy / UNIT + adj : (dy / UNIT > adj ? dy / UNIT - adj : 0);
        if (amount == 0) return;
        TacitV2StableZap2.Deposit memory d = _d(amount);
        uint256 n = ++nonces;
        (bytes memory sig, uint256 dl) = _pull(token, amountIn, dy, d, n);
        uint256 aliceBefore = IBalance(token).balanceOf(alice);
        uint256 chainBefore = dai.balanceOf(address(chain));
        uint256 refundBefore = dai.balanceOf(refund);
        vm.prank(alice);
        try zap.depositStableWithPermit2(d, token, amountIn, dy, n, dl, sig) {
            assertEq(aliceBefore - IBalance(token).balanceOf(alice), amountIn, "paid exactly amountIn");
            assertEq(dai.balanceOf(address(chain)) - chainBefore, amount * UNIT, "the chain got exactly the deposit");
            assertEq(dai.balanceOf(refund) - refundBefore, dy - amount * UNIT, "every wei above it was refunded");
            assertEq(_pending(d), refund);
        } catch {
            assertEq(IBalance(token).balanceOf(alice), aliceBefore, "a revert moved nothing");
        }
        _clean();
    }
}

/// A handler for the invariant run: random successful and failing deposits, random prices and floors, each wrapped in try/catch.
contract Zap2Handler is Signatures {
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant PK = 0xA11CE;
    bytes32 constant DAI_ASSET = bytes32(uint256(3));
    TacitV2StableZap2 public zap;
    MockStable18 public usde;
    MockStable18 public bold;
    MockCurveNg public usdePool;
    MockCurveNg public boldPool;
    MockCurve3Pool public pool3;
    uint256 public nonce;
    uint256 public body;
    uint256 public landed;
    uint256 public reverted;

    constructor(
        TacitV2StableZap2 z, MockStable18 e, MockStable18 b, MockCurveNg up, MockCurveNg bp, MockCurve3Pool p3
    ) {
        zap = z;
        usde = e;
        bold = b;
        usdePool = up;
        boldPool = bp;
        pool3 = p3;
    }

    function deposit(uint96 inRaw, uint16 rate1, uint16 rate2, uint8 flavour, bool isBold) external {
        uint256 amountIn = bound(uint256(inRaw), 1e12, 900_000e18);
        usdePool.setRateBps(bound(rate1, 8000, 10_000));
        boldPool.setRateBps(bound(rate1, 8000, 10_000));
        pool3.setRateBps(bound(rate2, 8000, 10_000));
        // flavour: 0 an honest pool, 1 a hostile one that ignores its floor, 2 a floor above any possible price
        usdePool.setHostile(flavour % 3 == 1, 700);
        address token = isBold ? address(bold) : address(usde);
        uint256 dy = zap.quote(token, amountIn);
        uint256 minDy = flavour % 3 == 2 ? dy * 2 : dy;
        uint256 amount = dy / 1e10;
        if (amount == 0) return;
        TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(DAI_ASSET, amount, amount, bytes32(++body), address(0x8EF0));
        uint256 n = ++nonce;
        uint256 dl = block.timestamp + 1 hours;
        bytes memory sig = _permit2Sig(PERMIT2, PK, token, amountIn, address(zap), n, dl);
        vm.prank(vm.addr(PK));
        try zap.depositStableWithPermit2(d, token, amountIn, minDy, n, dl, sig) {
            ++landed;
        } catch {
            ++reverted;
        }
    }
}

/// The zap, driven at random, never ends a call holding a token or leaving an allowance behind.
contract TacitV2StableZap2InvariantTest is Signatures {
    uint256 constant NONE = type(uint256).max;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    PermitToken tac;
    MockDai dai;
    MockWstEth wst;
    MockUsdc usdc;
    MockUsdt usdt;
    MockStable18 usde;
    MockStable18 bold;
    MockCurveNg usdePool;
    MockCurveNg boldPool;
    MockCurve3Pool pool3;
    TacitBlocksV2 chain;
    TacitV2StableZap2 zap;
    Zap2Handler handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(PERMIT2, address(new MockPermit2()).code);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        usdc = new MockUsdc();
        usdt = new MockUsdt();
        usde = new MockStable18("Ethena USDe", "USDe");
        bold = new MockStable18("BOLD Stablecoin", "BOLD");
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, address(0x60F), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        usdePool = new MockCurveNg(address(usde), address(dai), 18, 18);
        boldPool = new MockCurveNg(address(bold), address(usdc), 18, 6);
        pool3 = new MockCurve3Pool(address(dai), address(usdc), address(usdt));
        dai.mint(address(usdePool), 1e32);
        usdc.mint(address(boldPool), 1e24);
        dai.mint(address(pool3), 1e32);
        zap = new TacitV2StableZap2(
            chain, ICurveNg(address(usdePool)), ICurveNg(address(boldPool)), ICurve3Pool(address(pool3)), PERMIT2, address(usde),
            address(bold), address(usdc)
        );
        address alice = vm.addr(0xA11CE);
        usde.mint(alice, 1e34);
        bold.mint(alice, 1e34);
        vm.prank(alice);
        usde.approve(PERMIT2, type(uint256).max);
        vm.prank(alice);
        bold.approve(PERMIT2, type(uint256).max);
        handler = new Zap2Handler(zap, usde, bold, usdePool, boldPool, pool3);
        targetContract(address(handler));
    }

    /// the random run really exercised both outcomes, so "nothing left behind" is not vacuous
    function afterInvariant() public view {
        assertGt(handler.landed(), 0, "some deposits landed");
        assertGt(handler.reverted(), 0, "and some reverted");
    }

    function invariant_theZapHoldsNothingAndAllowsNothing() public view {
        assertEq(usde.balanceOf(address(zap)), 0);
        assertEq(bold.balanceOf(address(zap)), 0);
        assertEq(usdc.balanceOf(address(zap)), 0);
        assertEq(dai.balanceOf(address(zap)), 0);
        assertEq(usde.allowance(address(zap), address(usdePool)), 0);
        assertEq(bold.allowance(address(zap), address(boldPool)), 0);
        assertEq(usdc.allowance(address(zap), address(pool3)), 0);
        assertEq(dai.allowance(address(zap), address(chain)), 0);
    }
}
