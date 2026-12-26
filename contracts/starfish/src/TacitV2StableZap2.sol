// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";
import {ICurve3Pool, ISignatureTransfer, IERC20Allowance} from "./TacitV2StableZap.sol";

/// @notice A Curve stable-ng pool of two coins, as this zap uses it. `exchange` (the four-argument form, which pays its caller)
///         returns the amount it paid; this zap never reads that and measures its own balance instead, so the interface leaves it out.
interface ICurveNg {
    function coins(uint256 i) external view returns (address);
    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external;
    function get_dy(int128 i, int128 j, uint256 dx) external view returns (uint256);
}

/// @title TacitV2StableZap2
/// @notice Deposits DAI into TacitBlocksV2 from USDe or BOLD, swapped in the same transaction: USDe through one Curve pool
///         (USDe/DAI), BOLD through two (BOLD/USDC, then the 3pool's USDC/DAI). Same shape as TacitV2StableZap (which it leaves
///         alone, so the audited one stays as deployed): the wallet's prepared deposit (`deposit(asset, shares, amount, body,
///         refund)`'s arguments) plus one Permit2 signature transfer of exactly what the swap spends.
///
///         The floor (`minDy`) is the caller's own and applies to the DAI at the END of the route: for BOLD, only the final DAI
///         counts, so a bad price at either hop reverts the whole transaction, with the Permit2 pull. Exactly the deposit's DAI
///         (`d.amount * UNIT`) is deposited; any DAI above that goes to the deposit's refund address, and less than that reverts.
///         The zap holds nothing between calls, leaves no allowance standing (each approval is spent by its swap, and cleared
///         if anything is left), chooses nothing (the deposit, its refund address included, is the wallet's), and has no owner and
///         no admin function. The pools are fixed at construction, each checked against the coins it is meant to swap.
///
///         Decimals: USDe and BOLD are 18-decimal, like DAI, so `amountIn` and `minDy` are in the same base units as DAI wei
///         and `d.amount` is the chain's own value unit (`UNIT`, 1e10 wei): the only rounding is the sub-unit remainder of the
///         swap's DAI, which is refunded, never kept. The BOLD route's USDC leg is 6-decimal and lives only inside one call.
contract TacitV2StableZap2 {
    /// @notice A deposit as the wallet prepares it (see TacitV2StableZap.Deposit): `asset` must be the chain's DAI asset.
    struct Deposit {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
    }

    /// @notice The chain every deposit goes to.
    TacitBlocksV2 public immutable CHAIN;
    /// @notice Curve USDe/DAI (coin 0 USDe, coin 1 DAI).
    ICurveNg public immutable USDE_POOL;
    /// @notice Curve BOLD/USDC (coin 0 BOLD, coin 1 USDC).
    ICurveNg public immutable BOLD_POOL;
    /// @notice Curve's 3pool (coin 0 DAI, coin 1 USDC), the BOLD route's second hop.
    ICurve3Pool public immutable POOL3;
    ISignatureTransfer public immutable PERMIT2;
    address public immutable DAI;
    address public immutable USDE;
    address public immutable BOLD;
    address public immutable USDC;
    bytes32 internal immutable DAI_ASSET;
    /// @notice One DAI value unit in base units (the chain's).
    uint256 public immutable UNIT;

    bool private transient locked;

    error BadTarget();
    error BadAsset(bytes32 asset);
    error BadToken(address token);
    error ShortDai();
    error BadRefund();
    error Reentered();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    /// @param chain The TacitBlocksV2 deposits go to; DAI and the unit are read from it once.
    /// @param usdePool Curve USDe/DAI; checked: coin 0 is `usde`, coin 1 is the chain's DAI.
    /// @param boldPool Curve BOLD/USDC; checked: coin 0 is `bold`, coin 1 is `usdc`.
    /// @param pool3 Curve's 3pool; checked: coin 0 is the chain's DAI, coin 1 is `usdc`.
    constructor(
        TacitBlocksV2 chain,
        ICurveNg usdePool,
        ICurveNg boldPool,
        ICurve3Pool pool3,
        address permit2,
        address usde,
        address bold,
        address usdc
    ) {
        if (
            address(chain).code.length == 0 || address(usdePool).code.length == 0 || address(boldPool).code.length == 0
                || address(pool3).code.length == 0 || permit2.code.length == 0 || usde.code.length == 0 || bold.code.length == 0
                || usdc.code.length == 0
        ) revert BadTarget();
        CHAIN = chain;
        USDE_POOL = usdePool;
        BOLD_POOL = boldPool;
        POOL3 = pool3;
        PERMIT2 = ISignatureTransfer(permit2);
        address dai = chain.DAI();
        DAI = dai;
        USDE = usde;
        BOLD = bold;
        USDC = usdc;
        if (usdePool.coins(0) != usde || usdePool.coins(1) != dai) revert BadTarget();
        if (boldPool.coins(0) != bold || boldPool.coins(1) != usdc) revert BadTarget();
        if (pool3.coins(0) != dai || pool3.coins(1) != usdc) revert BadTarget();
        DAI_ASSET = chain.DAI_ASSET();
        UNIT = chain.UNIT();
    }

    /// @notice What `amountIn` of `token` (USDe or BOLD, 18 decimals) swaps for in DAI right now: what `minDy` would be with no
    ///         margin. For BOLD it chains the two pools' own views, the second on what the first returns.
    function quote(address token, uint256 amountIn) external view returns (uint256 dy) {
        if (token == USDE) return USDE_POOL.get_dy(0, 1, amountIn);
        if (token == BOLD) return POOL3.get_dy(1, 0, BOLD_POOL.get_dy(0, 1, amountIn));
        revert BadToken(token);
    }

    /// @notice Deposits `d` (DAI) from `amountIn` of `token` (USDe or BOLD), taken with a Permit2 `PermitTransferFrom` the caller
    ///         signed for this zap as spender (the token's own standing approval to Permit2 is all it needs). The signature
    ///         names this zap, the token and the amount, and the zap pulls for its caller alone. A price worse than `minDy` of
    ///         final DAI, or less DAI than the deposit names, reverts the whole transaction.
    function depositStableWithPermit2(
        Deposit calldata d,
        address token,
        uint256 amountIn,
        uint256 minDy,
        uint256 nonce,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant {
        if (token != USDE && token != BOLD) revert BadToken(token);
        if (d.asset != DAI_ASSET) revert BadAsset(d.asset);
        if (d.refund == address(this)) revert BadRefund();
        PERMIT2.permitTransferFrom(
            ISignatureTransfer.PermitTransferFrom(ISignatureTransfer.TokenPermissions(token, amountIn), nonce, deadline),
            ISignatureTransfer.SignatureTransferDetails(address(this), amountIn),
            msg.sender,
            signature
        );
        uint256 before = SafeTransferLib.balanceOf(DAI, address(this));
        if (token == USDE) {
            _swap(USDE, USDE_POOL, 0, 1, amountIn, minDy);
        } else {
            // BOLD -> USDC, then USDC -> DAI with the caller's floor: only the final DAI is bounded, and the 3pool itself
            // reverts short of it. The USDC leg is measured, never assumed: this zap holds none between calls.
            uint256 usdcBefore = SafeTransferLib.balanceOf(USDC, address(this));
            _swap(BOLD, BOLD_POOL, 0, 1, amountIn, 0);
            uint256 usdc = SafeTransferLib.balanceOf(USDC, address(this)) - usdcBefore;
            SafeTransferLib.safeApprove(USDC, address(POOL3), usdc);
            POOL3.exchange(1, 0, usdc, minDy);
            if (IERC20Allowance(USDC).allowance(address(this), address(POOL3)) != 0) SafeTransferLib.safeApprove(USDC, address(POOL3), 0);
        }
        uint256 got = SafeTransferLib.balanceOf(DAI, address(this)) - before;
        if (got < minDy) revert ShortDai();
        _finishDeposit(got, d);
    }

    /// @dev `amountIn` of `token`, already held here, through one Curve ng pool (`exchange` pays this zap, the caller). The
    ///      approval is spent by the pool's own pull and cleared here if some is somehow left.
    function _swap(address token, ICurveNg pool, int128 i, int128 j, uint256 amountIn, uint256 minDy) internal {
        SafeTransferLib.safeApprove(token, address(pool), amountIn);
        pool.exchange(i, j, amountIn, minDy);
        if (IERC20Allowance(token).allowance(address(this), address(pool)) != 0) SafeTransferLib.safeApprove(token, address(pool), 0);
    }

    /// @dev `got` DAI, already held here: exactly `d`'s DAI (`d.amount * UNIT`) deposited to the chain, anything above that
    ///      refunded to `d.refund`. Reverts short of the deposit's own requirement regardless of `minDy`.
    function _finishDeposit(uint256 got, Deposit calldata d) internal {
        uint256 base = d.amount * UNIT;
        if (got < base) revert ShortDai();
        SafeTransferLib.safeApprove(DAI, address(CHAIN), base);
        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);
        if (IERC20Allowance(DAI).allowance(address(this), address(CHAIN)) != 0) SafeTransferLib.safeApprove(DAI, address(CHAIN), 0);
        if (got > base) SafeTransferLib.safeTransfer(DAI, d.refund, got - base);
    }
}
