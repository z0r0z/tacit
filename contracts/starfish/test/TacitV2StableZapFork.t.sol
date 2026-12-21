// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2StableZap, ICurve3Pool, IUniswapV3PoolMinimal} from "../src/TacitV2StableZap.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

interface IPermit2Domain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// FORK (skipped when no node answers): one real deposit of USDC, USDT and USDS each, swapped through the live Curve
/// 3pool or the live Uniswap V3 DAI/USDS pool and deposited into the live Starfish beta core, exactly as a wallet would.
/// Only the mechanics are exercised here (the swap, the V3 callback, the deposit landing as pending, the refund of any
/// excess) — not Curve's or Uniswap's pricing, which this suite does not control and a mock already lets the unit tests
/// pin precisely. Amounts are kept to about $20 each so a real run never has to compete with the live DAI cap's headroom.
contract TacitV2StableZapForkTest is Test {
    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant CURVE_3POOL = 0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7;
    address constant USDS_V3_POOL = 0xe9F1E2EF814f5686C30ce6fb7103d0F780836C67;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address constant USDS = 0xdC035D45d973E3EC169d2276DDab16f1e407384F;
    // Not a well-known test key: those have code (a 7702 delegation) on some chains.
    uint256 constant USER_PK = uint256(keccak256("tacit-v2-stable-zap fork user"));

    TacitBlocksV2 chain_;
    TacitV2StableZap zap;
    IERC20Like dai;
    address user;
    address refund;
    bytes32 daiAsset;
    uint256 bodies;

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
        dai = IERC20Like(chain_.DAI());
        daiAsset = chain_.DAI_ASSET();
        zap = new TacitV2StableZap(
            chain_, ICurve3Pool(CURVE_3POOL), IUniswapV3PoolMinimal(USDS_V3_POOL), PERMIT2, USDC, USDT, USDS
        );
        user = vm.addr(USER_PK);
        refund = address(0x8EF0);
        return true;
    }

    /// The largest `shareCount` that `amount` buys without the chain's own `stale` check rejecting the deposit, at the
    /// live pool's current rate for DAI (mirrors the block program's own `_cost`, inverted).
    function _shareCountFor(uint256 amount) internal view returns (uint256) {
        (uint64 pool_, uint64 shares) = chain_.pools(daiAsset);
        uint256 v = 1e8; // DAI's own `_virtual`
        return (amount * (uint256(shares) + v)) / (uint256(pool_) + v);
    }

    function _body() internal returns (bytes32) {
        uint256 topBits = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
        return bytes32(uint256(keccak256(abi.encode("stable-zap-fork-test", block.timestamp, ++bodies))) & ~topBits);
    }

    function _pending(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body) internal view returns (address r) {
        (r,,) = chain_.pending(chain_.depositKey(asset, shareCount, amount, body, refund));
    }

    /// `token.approve(spender, amount)` tolerant of USDT's real behavior: no bool returned, so a bool-typed interface call
    /// would revert decoding it.
    function _approveNoBool(address token, address spender, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, amount));
        require(ok, "approve failed");
    }

    /// What every call leaves: the zap holds nothing of `token` or DAI.
    function _clean(address token) internal view {
        assertEq(IERC20Like(token).balanceOf(address(zap)), 0, "the zap holds no input token");
        assertEq(dai.balanceOf(address(zap)), 0, "nor any DAI");
    }

    function test_fork_usdcWithPermitDepositsIntoTheLiveBetaCore() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        deal(USDC, user, 20e6);
        uint256 amountIn = 20e6; // $20
        uint256 dy = zap.quote(USDC, amountIn); // the live Curve pool's own quote, right now
        uint256 minDy = dy * 95 / 100; // a safety margin for the time between quoting and landing
        uint256 amount = (minDy / chain_.UNIT()) - 1; // comfortably under what the swap must return
        uint256 shareCount = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 deadline = block.timestamp + 1800;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IERC20Like(USDC).DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        user, address(zap), amountIn, IERC20Like(USDC).nonces(user), deadline
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(USER_PK, digest);
        uint256 before = dai.balanceOf(CHAIN_ADDR);
        vm.prank(user);
        zap.depositUsdcWithPermit(
            TacitV2StableZap.Deposit(daiAsset, shareCount, amount, body, refund), amountIn, minDy, deadline, v, r, s
        );
        assertEq(_pending(daiAsset, shareCount, amount, body), refund, "landed as a pending deposit, reclaimable by refund");
        assertEq(dai.balanceOf(CHAIN_ADDR) - before, amount * chain_.UNIT(), "exactly the deposit's own DAI");
        assertEq(IERC20Like(USDC).balanceOf(user), 0, "every cent of the permit was spent");
        _clean(USDC);
        console2.log("fork usdc: swapped", amountIn, "got dy", dy);
        console2.log("  deposited amount-units", amount);
    }

    function test_fork_usdtViaPermit2DepositsIntoTheLiveBetaCore() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        deal(USDT, user, 20e6);
        vm.prank(user);
        _approveNoBool(USDT, PERMIT2, type(uint256).max); // USDT's approve returns no bool; a bool-typed call reverts decoding it
        uint256 amountIn = 20e6;
        uint256 dy = zap.quote(USDT, amountIn);
        uint256 minDy = dy * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shareCount = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 nonce = uint256(keccak256("stable-zap-fork-usdt")) >> 8;
        uint256 deadline = block.timestamp + 1800;
        bytes32 permitted = keccak256(abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), USDT, amountIn));
        bytes32 data = keccak256(
            abi.encode(
                keccak256(
                    "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
                ),
                permitted, address(zap), nonce, deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(USER_PK, keccak256(abi.encodePacked("\x19\x01", IPermit2Domain(PERMIT2).DOMAIN_SEPARATOR(), data)));
        uint256 before = dai.balanceOf(CHAIN_ADDR);
        vm.prank(user);
        zap.depositStableWithPermit2(
            TacitV2StableZap.Deposit(daiAsset, shareCount, amount, body, refund), USDT, amountIn, minDy, nonce, deadline,
            abi.encodePacked(r, s, v)
        );
        assertEq(_pending(daiAsset, shareCount, amount, body), refund, "landed as a pending deposit, reclaimable by refund");
        assertEq(dai.balanceOf(CHAIN_ADDR) - before, amount * chain_.UNIT(), "exactly the deposit's own DAI");
        _clean(USDT);
        console2.log("fork usdt: swapped", amountIn, "got dy", dy);
        console2.log("  deposited amount-units", amount);
    }

    function test_fork_usdsViaPermit2DepositsIntoTheLiveBetaCore() public {
        if (!_setUp()) {
            vm.skip(true);
            return;
        }
        deal(USDS, user, 20e18);
        vm.prank(user);
        IERC20Like(USDS).approve(PERMIT2, type(uint256).max);
        uint256 amountIn = 20e18; // $20; USDS and DAI are both 18 decimals, unlike the Curve leg's 6-decimal tokens
        uint256 minDy = amountIn * 90 / 100; // no cheap on-chain quote for this leg; a wide, safe floor for a $20 trade
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shareCount = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 nonce = uint256(keccak256("stable-zap-fork-usds")) >> 8;
        uint256 deadline = block.timestamp + 1800;
        bytes32 permitted = keccak256(abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), USDS, amountIn));
        bytes32 data = keccak256(
            abi.encode(
                keccak256(
                    "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
                ),
                permitted, address(zap), nonce, deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(USER_PK, keccak256(abi.encodePacked("\x19\x01", IPermit2Domain(PERMIT2).DOMAIN_SEPARATOR(), data)));
        uint256 before = dai.balanceOf(CHAIN_ADDR);
        vm.prank(user);
        zap.depositStableWithPermit2(
            TacitV2StableZap.Deposit(daiAsset, shareCount, amount, body, refund), USDS, amountIn, minDy, nonce, deadline,
            abi.encodePacked(r, s, v)
        );
        assertEq(_pending(daiAsset, shareCount, amount, body), refund, "landed as a pending deposit, reclaimable by refund");
        assertEq(dai.balanceOf(CHAIN_ADDR) - before, amount * chain_.UNIT(), "exactly the deposit's own DAI");
        _clean(USDS);
        console2.log("fork usds: swapped", amountIn, "deposited amount-units", amount);
    }
}
