// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {ICurve3Pool} from "../src/TacitV2StableZap.sol";
import {TacitV2StableZap2, ICurveNg} from "../src/TacitV2StableZap2.sol";

interface IERC20Min {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
}

interface IPermit2Domain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// FORK (skipped when no node answers): real deposits of USDe and BOLD through the live Curve pools into the live Starfish beta
/// core, signed the way a wallet signs them (Permit2). The mechanics, the floors and the refunds are exercised at several
/// sizes; Curve's own pricing is read and logged, not asserted (the mock suite pins the arithmetic).
contract TacitV2StableZap2ForkTest is Test {
    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant USDE_POOL = 0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d;
    address constant BOLD_POOL = 0xEFc6516323FbD28e80B85A497B65A86243a54B3E;
    address constant CURVE_3POOL = 0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant USDE = 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3;
    address constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    // Not a well-known test key: those have code (a 7702 delegation) on some chains.
    uint256 constant USER_PK = uint256(keccak256("tacit-v2-stable-zap2 fork user"));

    TacitBlocksV2 chain_;
    TacitV2StableZap2 zap;
    IERC20Min dai;
    address user;
    address refund;
    bytes32 daiAsset;
    uint256 bodies;
    uint256 nonces;

    function _fork() internal returns (bool) {
        string[2] memory rpcs = ["https://node.tacit.finance/eth", "https://ethereum-rpc.publicnode.com"];
        for (uint256 i; i < rpcs.length; ++i) {
            try vm.createSelectFork(rpcs[i]) {
                return true;
            } catch {}
        }
        return false;
    }

    function _setUp() internal returns (bool) {
        if (!_fork()) return false;
        chain_ = TacitBlocksV2(payable(CHAIN_ADDR));
        dai = IERC20Min(chain_.DAI());
        daiAsset = chain_.DAI_ASSET();
        zap = new TacitV2StableZap2(
            chain_, ICurveNg(USDE_POOL), ICurveNg(BOLD_POOL), ICurve3Pool(CURVE_3POOL), PERMIT2, USDE, BOLD, USDC
        );
        user = vm.addr(USER_PK);
        refund = address(0x8EF0);
        vm.startPrank(user);
        IERC20Min(USDE).approve(PERMIT2, type(uint256).max);
        IERC20Min(BOLD).approve(PERMIT2, type(uint256).max);
        vm.stopPrank();
        return true;
    }

    function _shareCountFor(uint256 amount) internal view returns (uint256) {
        (uint64 pool_, uint64 shares) = chain_.pools(daiAsset);
        return (amount * (uint256(shares) + 1e8)) / (uint256(pool_) + 1e8);
    }

    function _body() internal returns (bytes32) {
        uint256 topBits = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
        return bytes32(uint256(keccak256(abi.encode("stable-zap2-fork-test", block.timestamp, ++bodies))) & ~topBits);
    }

    function _sig(address token, uint256 amountIn, uint256 nonce, uint256 deadline, address spender)
        internal
        view
        returns (bytes memory)
    {
        bytes32 permitted = keccak256(abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), token, amountIn));
        bytes32 data = keccak256(
            abi.encode(
                keccak256(
                    "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
                ),
                permitted, spender, nonce, deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(USER_PK, keccak256(abi.encodePacked("\x19\x01", IPermit2Domain(PERMIT2).DOMAIN_SEPARATOR(), data)));
        return abi.encodePacked(r, s, v);
    }

    function _clean(address token) internal view {
        assertEq(IERC20Min(token).balanceOf(address(zap)), 0, "the zap holds no input token");
        assertEq(IERC20Min(USDC).balanceOf(address(zap)), 0, "nor USDC");
        assertEq(dai.balanceOf(address(zap)), 0, "nor any DAI");
        assertEq(dai.allowance(address(zap), CHAIN_ADDR), 0, "nor allows the chain any DAI");
        assertEq(IERC20Min(token).allowance(address(zap), token == USDE ? USDE_POOL : BOLD_POOL), 0, "nor the pool any input token");
        assertEq(IERC20Min(USDC).allowance(address(zap), CURVE_3POOL), 0, "nor the 3pool any USDC");
    }

    /// One real deposit of `amountIn` of `token`, floored `marginBps` under the live quote; `deposit` is the DAI the deposit
    /// names (value units), `0` for "the floor, less one unit". → (quote, DAI refunded).
    function _run(address token, uint256 amountIn, uint256 marginBps, uint256 depositUnits) internal returns (uint256 dy, uint256 refunded) {
        deal(token, user, amountIn);
        dy = zap.quote(token, amountIn);
        uint256 minDy = dy * (10_000 - marginBps) / 10_000;
        uint256 amount = depositUnits != 0 ? depositUnits : (minDy / chain_.UNIT()) - 1;
        uint256 shareCount = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 n = uint256(keccak256(abi.encode("n", ++nonces))) >> 8;
        uint256 dl = block.timestamp + 1800;
        bytes memory sig = _sig(token, amountIn, n, dl, address(zap));
        uint256 chainBefore = dai.balanceOf(CHAIN_ADDR);
        uint256 refundBefore = dai.balanceOf(refund);
        vm.prank(user);
        zap.depositStableWithPermit2(
            TacitV2StableZap2.Deposit(daiAsset, shareCount, amount, body, refund), token, amountIn, minDy, n, dl, sig
        );
        (address r,,) = chain_.pending(chain_.depositKey(daiAsset, shareCount, amount, body, refund));
        assertEq(r, refund, "landed as a pending deposit, reclaimable by refund");
        assertEq(dai.balanceOf(CHAIN_ADDR) - chainBefore, amount * chain_.UNIT(), "exactly the deposit's own DAI");
        assertEq(IERC20Min(token).balanceOf(user), 0, "every wei of the signature was spent");
        refunded = dai.balanceOf(refund) - refundBefore;
        assertGe(refunded + amount * chain_.UNIT(), minDy, "the route paid at least the floor");
        _clean(token);
    }

    function _log(string memory tag, uint256 amountIn, uint256 dy, uint256 refunded) internal pure {
        console2.log(tag);
        console2.log("  in (1e18):", amountIn / 1e18);
        console2.log("  quoted DAI (1e18):", dy / 1e18);
        console2.log("  rate in bps of par:", dy * 10_000 / amountIn);
        console2.log("  refunded DAI wei (the margin):", refunded);
    }

    function test_fork_usdeAtSeveralSizes() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        uint256[4] memory sizes = [uint256(20e18), 500e18, 5_000e18, 12_000e18];
        for (uint256 i; i < sizes.length; ++i) {
            (uint256 dy, uint256 refunded) = _run(USDE, sizes[i], 50, 0);
            _log("usde", sizes[i], dy, refunded);
        }
    }

    function test_fork_boldAtSeveralSizes() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        uint256[4] memory sizes = [uint256(20e18), 500e18, 5_000e18, 12_000e18];
        for (uint256 i; i < sizes.length; ++i) {
            (uint256 dy, uint256 refunded) = _run(BOLD, sizes[i], 50, 0);
            _log("bold", sizes[i], dy, refunded);
        }
    }

    function test_fork_surplusAboveTheDepositIsRefunded() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        uint256 amountIn = 1_000e18;
        deal(USDE, user, amountIn);
        uint256 dy = zap.quote(USDE, amountIn);
        uint256 amount = (dy / chain_.UNIT()) - 50_000_000; // 0.5 DAI under what the swap returns
        (, uint256 refunded) = _run(USDE, amountIn, 50, amount);
        assertGe(refunded, 0.4e18, "the DAI above the deposit came back");
        deal(BOLD, user, amountIn);
        uint256 dyB = zap.quote(BOLD, amountIn);
        (, uint256 refundedB) = _run(BOLD, amountIn, 50, (dyB / chain_.UNIT()) - 50_000_000);
        assertGe(refundedB, 0.4e18, "and for BOLD's two hops");
    }

    function test_fork_aFloorAboveTheLiveQuoteReverts() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        for (uint256 k; k < 2; ++k) {
            address token = k == 0 ? USDE : BOLD;
            uint256 amountIn = 1_000e18;
            deal(token, user, amountIn);
            uint256 dy = zap.quote(token, amountIn);
            uint256 minDy = dy * 10_001 / 10_000; // one basis point above anything the pools will pay
            uint256 amount = (dy / chain_.UNIT()) - 1;
            uint256 n = 1000 + k;
            uint256 dl = block.timestamp + 1800;
            bytes memory sig = _sig(token, amountIn, n, dl, address(zap));
            TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(daiAsset, _shareCountFor(amount), amount, _body(), refund);
            vm.prank(user);
            vm.expectRevert();
            zap.depositStableWithPermit2(d, token, amountIn, minDy, n, dl, sig);
            assertEq(IERC20Min(token).balanceOf(user), amountIn, "the pull reverted with the swap");
            _clean(token);
        }
    }

    function test_fork_aSizeBeyondThePoolsDepthFailsTheCallersFloor() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        // the USDe/DAI pool holds about 60k DAI: 200k USDe cannot be paid out at anything near par. Curve does not revert on a
        // size past its depth, it pays what it has: only the caller's floor stops it, so a floor near par reverts the lot.
        uint256 amountIn = 200_000e18;
        deal(USDE, user, amountIn);
        uint256 dl = block.timestamp + 1800;
        bytes memory sig = _sig(USDE, amountIn, 2000, dl, address(zap));
        TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(daiAsset, 1, 1e8, _body(), refund);
        vm.prank(user);
        vm.expectRevert();
        zap.depositStableWithPermit2(d, USDE, amountIn, amountIn * 99 / 100, 2000, dl, sig);
        assertEq(IERC20Min(USDE).balanceOf(user), amountIn, "nothing was taken");
        _clean(USDE);
        // the quote itself shows it (what the wallet reads before it signs): far below par
        uint256 dy = zap.quote(USDE, amountIn);
        assertLt(dy, amountIn * 40 / 100, "the pool can pay out well under half");
        console2.log("usde 200k: quoted DAI (1e18):", dy / 1e18);
        // and with NO floor (a caller who asks for none) the swap pays what the pool has and the rest of the DAI goes to refund
        bytes memory sig2 = _sig(USDE, amountIn, 2001, dl, address(zap));
        uint256 r0 = dai.balanceOf(refund);
        vm.prank(user);
        zap.depositStableWithPermit2(d, USDE, amountIn, 0, 2001, dl, sig2);
        assertGt(dai.balanceOf(refund) - r0, 30_000e18, "no floor: the swap paid what it had, all of it above the 1 DAI deposit refunded");
        _clean(USDE);
    }

    function test_fork_aSignatureIsBoundToItsSpenderAndCaller() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        uint256 amountIn = 100e18;
        deal(USDE, user, amountIn);
        uint256 dy = zap.quote(USDE, amountIn);
        uint256 amount = (dy / chain_.UNIT()) - 1;
        uint256 dl = block.timestamp + 1800;
        // signed for some other spender: Permit2 refuses it for this zap
        bytes memory other = _sig(USDE, amountIn, 3000, dl, address(0xDEAD));
        TacitV2StableZap2.Deposit memory d = TacitV2StableZap2.Deposit(daiAsset, _shareCountFor(amount), amount, _body(), refund);
        vm.prank(user);
        vm.expectRevert();
        zap.depositStableWithPermit2(d, USDE, amountIn, dy * 99 / 100, 3000, dl, other);
        // signed for this zap, sent by another account: refused (the owner is the caller)
        bytes memory mine = _sig(USDE, amountIn, 3001, dl, address(zap));
        vm.prank(address(0xBAD));
        vm.expectRevert();
        zap.depositStableWithPermit2(d, USDE, amountIn, dy * 99 / 100, 3001, dl, mine);
        assertEq(IERC20Min(USDE).balanceOf(user), amountIn);
    }

    function test_fork_wrongAssetAndTokenAndZeroAreRefused() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        uint256 dl = block.timestamp + 1800;
        bytes memory sig = _sig(USDE, 1e18, 4000, dl, address(zap));
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap2.BadAsset.selector, bytes32(uint256(2))));
        zap.depositStableWithPermit2(TacitV2StableZap2.Deposit(bytes32(uint256(2)), 1e8, 1e8, _body(), refund), USDE, 1e18, 0, 4000, dl, sig);
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(TacitV2StableZap2.BadToken.selector, USDC));
        zap.depositStableWithPermit2(TacitV2StableZap2.Deposit(daiAsset, 1e8, 1e8, _body(), refund), USDC, 1e6, 0, 4001, dl, sig);
        bytes memory zero = _sig(USDE, 0, 4002, dl, address(zap));
        vm.prank(user);
        vm.expectRevert();
        zap.depositStableWithPermit2(TacitV2StableZap2.Deposit(daiAsset, 1e8, 1e8, _body(), refund), USDE, 0, 0, 4002, dl, zero);
    }
}
