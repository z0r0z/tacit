// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @notice USDC's own EIP-2612 permit (USDT has none).
interface IERC2612 {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

interface IERC20Allowance {
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @notice Permit2's signature transfers: a one-time signed pull, with no standing allowance in Permit2 itself. The one path
///         USDT and USDS can use here, since this zap takes no permit from either directly.
interface ISignatureTransfer {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    function permitTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata transferDetails,
        address owner,
        bytes calldata signature
    ) external;
}

/// @notice Curve's 3pool, as deployed (checked once, in the constructor, against the chain's own DAI): coin 0 is DAI, 1 is
///         USDC, 2 is USDT. `coins` is its public array (a `uint256` index); `exchange` and `get_dy` take `int128`, the pool's
///         own long-standing ABI.
interface ICurve3Pool {
    function coins(uint256 i) external view returns (address);
    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external;
    function get_dy(int128 i, int128 j, uint256 dx) external view returns (uint256);
}

/// @notice The one Uniswap V3 pool this zap swaps USDS through (checked once, in the constructor, that its two tokens are
///         the chain's DAI and the USDS given it). `swap` pays the pool by calling back `uniswapV3SwapCallback` on whoever
///         called `swap` in the first place, never on `recipient`: only this zap's own call, from inside its own
///         `nonReentrant` deposit, ever makes that caller this zap, so the callback needs no proof beyond `msg.sender` being
///         the pool itself.
interface IUniswapV3PoolMinimal {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

/// @title TacitV2StableZap
/// @notice Deposits DAI into TacitBlocksV2 from USDC, USDT or USDS, swapped through Curve's 3pool (USDC, USDT) or a single
///         Uniswap V3 pool (USDS) in the same transaction: the wallet's prepared deposit (as TacitV2Zap takes it,
///         `deposit(asset, shares, amount, body, refund)`'s arguments, the body naming the spend that takes it in) plus one
///         signed pull of what the swap spends, by USDC's own EIP-2612 permit or a Permit2 signature transfer (any of the
///         three; the one path USDT and USDS have, since neither has a permit this zap relies on).
///
///         The swap's floor (`minDy`) is the caller's own, quoted off Curve beforehand with whatever margin it chooses
///         (`quote` reads the same `get_dy` the pool would use; USDS has no cheap on-chain quote here, so the dapp prices it
///         off Uniswap's own quoter instead): a worse price reverts the swap, and with it the whole transaction, before
///         anything is pulled, so a sandwich past that floor costs nothing. Exactly the deposit's DAI (`d.amount * UNIT`) is
///         deposited; any DAI the swap returns above that goes to the deposit's refund address, and the swap's own revert (or,
///         for Uniswap, this zap's own check of what it received) comes first if it returns less. The zap holds nothing
///         between calls, allows the pool and the chain exactly what each call spends, chooses nothing (the deposit is the
///         wallet's, its refund address included), and has no owner and no admin function.
contract TacitV2StableZap {
    /// @notice A deposit as the wallet prepares it: `deposit(asset, shares, amount, body, refund)` on the chain, `amount` in
    ///         value units (1e-8 of DAI). `asset` must be the chain's DAI asset; this zap deposits nothing else.
    struct Deposit {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
    }

    /// @notice The chain every deposit goes to.
    TacitBlocksV2 public immutable CHAIN;
    /// @notice Curve's 3pool.
    ICurve3Pool public immutable POOL;
    /// @notice The one Uniswap V3 pool USDS swaps through.
    IUniswapV3PoolMinimal public immutable USDS_POOL;
    /// @notice Permit2, for USDT and USDS (and, if the caller prefers it over a permit, USDC).
    ISignatureTransfer public immutable PERMIT2;
    /// @notice DAI, as the chain holds it; USDC, USDT and USDS, as given the constructor (none of the three is on the chain).
    address public immutable DAI;
    address public immutable USDC;
    address public immutable USDT;
    address public immutable USDS;
    /// @notice Whether `USDS_POOL.token0()` is USDS (if not, `token1()` is, since the constructor checked one or the other).
    bool internal immutable USDS_IS_TOKEN0;
    bytes32 internal immutable DAI_ASSET;
    /// @notice One DAI value unit in base units (the chain's).
    uint256 public immutable UNIT;

    int128 internal constant I_DAI = 0;
    int128 internal constant I_USDC = 1;
    int128 internal constant I_USDT = 2;

    /// @dev TickMath's MIN_SQRT_RATIO + 1 and MAX_SQRT_RATIO - 1: Uniswap V3's own widest valid price bounds, used here only
    ///      to leave the swap's price unbounded in-call, since this zap enforces its own floor on the DAI it receives instead.
    uint160 internal constant MIN_SQRT_RATIO_PLUS_ONE = 4295128740;
    uint160 internal constant MAX_SQRT_RATIO_MINUS_ONE = 1461446703485210103287273052203988822378723970341;

    bool private transient locked;

    error BadTarget();
    error BadAsset(bytes32 asset);
    error BadToken(address token);
    error NotAllowed();
    error ShortDai();
    error BadRefund();
    error Reentered();
    error NotPool();
    error UseUniswapQuoter();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    /// @param chain The TacitBlocksV2 deposits go to; DAI and the unit are read from it once.
    /// @param pool Curve's 3pool; checked here that its coin 0 is the chain's DAI.
    /// @param usdsPool The one Uniswap V3 pool USDS swaps through; checked here that its two tokens are the chain's DAI and
    ///        `usds`, in either order.
    /// @param permit2 Permit2's address (the same on every chain).
    /// @param usdc USDC's address. @param usdt USDT's address. @param usds USDS's address. None of the three is read from
    ///        the chain (it holds only DAI of the four).
    constructor(
        TacitBlocksV2 chain,
        ICurve3Pool pool,
        IUniswapV3PoolMinimal usdsPool,
        address permit2,
        address usdc,
        address usdt,
        address usds
    ) {
        if (
            address(chain).code.length == 0 || address(pool).code.length == 0 || address(usdsPool).code.length == 0
                || permit2.code.length == 0 || usdc.code.length == 0 || usdt.code.length == 0 || usds.code.length == 0
        ) revert BadTarget();
        CHAIN = chain;
        POOL = pool;
        USDS_POOL = usdsPool;
        PERMIT2 = ISignatureTransfer(permit2);
        DAI = chain.DAI();
        USDC = usdc;
        USDT = usdt;
        USDS = usds;
        if (pool.coins(0) != DAI || pool.coins(1) != usdc || pool.coins(2) != usdt) revert BadTarget();
        address t0 = usdsPool.token0();
        address t1 = usdsPool.token1();
        if (t0 == usds && t1 == DAI) USDS_IS_TOKEN0 = true;
        else if (t0 == DAI && t1 == usds) USDS_IS_TOKEN0 = false;
        else revert BadTarget();
        DAI_ASSET = chain.DAI_ASSET();
        UNIT = chain.UNIT();
    }

    /// @notice Curve's current quote for swapping `amountIn` of `token` (USDC or USDT, in its own decimals) for DAI: what
    ///         `minDy` would be with no margin at all. The dapp subtracts its own slippage tolerance from this before signing.
    ///         USDS has no such view here; price it off Uniswap's own quoter instead.
    function quote(address token, uint256 amountIn) external view returns (uint256 dy) {
        if (token == USDS) revert UseUniswapQuoter();
        return POOL.get_dy(_indexOf(token), I_DAI, amountIn);
    }

    /// @notice Deposits `d` (DAI) from `amountIn` of USDC, pulled with USDC's own EIP-2612 permit of exactly that to this zap.
    ///         A permit that fails (one already submitted, or none signed) is passed over, and the swap goes through if the
    ///         caller's allowance here covers `amountIn` regardless.
    function depositUsdcWithPermit(
        Deposit calldata d,
        uint256 amountIn,
        uint256 minDy,
        uint256 deadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        try IERC2612(USDC).permit(msg.sender, address(this), amountIn, deadline, v, r, s) {} catch {}
        if (IERC20Allowance(USDC).allowance(msg.sender, address(this)) < amountIn) revert NotAllowed();
        SafeTransferLib.safeTransferFrom(USDC, msg.sender, address(this), amountIn);
        _swapCurveAndDeposit(USDC, I_USDC, amountIn, minDy, d);
    }

    /// @notice Deposits `d` (DAI) from `amountIn` of `token` (USDC, USDT or USDS), taken with a Permit2 `PermitTransferFrom`
    ///         the caller signed for this zap as spender (Permit2 needs the token's own approval once, the standard, standing
    ///         one any wallet already has for Permit2 generally). The signature is spent by this one call: it names this zap,
    ///         and the zap pulls for its caller alone. The one path open to USDT and USDS, neither of which this zap takes a
    ///         permit from directly. USDC swaps through Curve, USDT through Curve, USDS through the one Uniswap V3 pool.
    function depositStableWithPermit2(
        Deposit calldata d,
        address token,
        uint256 amountIn,
        uint256 minDy,
        uint256 nonce,
        uint256 deadline,
        bytes calldata signature
    ) external nonReentrant {
        if (token != USDC && token != USDT && token != USDS) revert BadToken(token);
        PERMIT2.permitTransferFrom(
            ISignatureTransfer.PermitTransferFrom(ISignatureTransfer.TokenPermissions(token, amountIn), nonce, deadline),
            ISignatureTransfer.SignatureTransferDetails(address(this), amountIn),
            msg.sender,
            signature
        );
        if (token == USDS) {
            _swapV3AndDeposit(amountIn, minDy, d);
        } else {
            _swapCurveAndDeposit(token, _indexOf(token), amountIn, minDy, d);
        }
    }

    /// @notice Uniswap V3's swap callback: pays the pool whichever of USDS (in) is owed, straight out of what this zap already
    ///         holds. The pool sends the DAI (out) to this zap, as `swap`'s `recipient`, before calling back here, so by the
    ///         time this runs the deposit's DAI has already arrived. Only the pool itself can reach this: it calls back
    ///         whoever called `swap`, never `recipient`, and the only call to `USDS_POOL.swap` this zap ever makes is its own,
    ///         from inside `_swapV3AndDeposit`'s own `nonReentrant` deposit — so an outside `swap` naming this zap as
    ///         `recipient` gets called back on its own caller, not on this zap, and never reaches here.
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata) external {
        if (msg.sender != address(USDS_POOL)) revert NotPool();
        if (amount0Delta > 0) SafeTransferLib.safeTransfer(USDS_IS_TOKEN0 ? USDS : DAI, msg.sender, uint256(amount0Delta));
        if (amount1Delta > 0) SafeTransferLib.safeTransfer(USDS_IS_TOKEN0 ? DAI : USDS, msg.sender, uint256(amount1Delta));
    }

    /// @dev `token` (USDC or USDT) to Curve's coin index; anything else reverts.
    function _indexOf(address token) internal view returns (int128) {
        if (token == USDC) return I_USDC;
        if (token == USDT) return I_USDT;
        revert BadToken(token);
    }

    /// @dev `amountIn` of `token`, already held here, swapped through Curve for at least `minDy` of DAI (the pool itself
    ///      reverts short of that, before any of this zap's own allowances are touched). `token`'s allowance to the pool is
    ///      spent to zero by `exchange` (Curve's own pull); cleared here only if some is somehow left standing.
    function _swapCurveAndDeposit(address token, int128 idx, uint256 amountIn, uint256 minDy, Deposit calldata d) internal {
        if (d.asset != DAI_ASSET) revert BadAsset(d.asset);
        if (d.refund == address(this)) revert BadRefund();
        uint256 before = SafeTransferLib.balanceOf(DAI, address(this));
        SafeTransferLib.safeApprove(token, address(POOL), amountIn);
        POOL.exchange(idx, I_DAI, amountIn, minDy);
        if (IERC20Allowance(token).allowance(address(this), address(POOL)) != 0) SafeTransferLib.safeApprove(token, address(POOL), 0);
        uint256 got = SafeTransferLib.balanceOf(DAI, address(this)) - before;
        _finishDeposit(got, d);
    }

    /// @dev `amountIn` of USDS, already held here, swapped through the one Uniswap V3 pool: `swap` pays this zap the DAI it
    ///      returns before calling back `uniswapV3SwapCallback`, which pays the pool the USDS it's owed out of that same
    ///      balance. Uniswap has no `minDy` parameter of its own, so a worse price than the caller's own floor is caught here,
    ///      after the swap but still inside this one call: it reverts the whole transaction, with it the Permit2 pull, same as
    ///      Curve's own revert does for USDC and USDT.
    function _swapV3AndDeposit(uint256 amountIn, uint256 minDy, Deposit calldata d) internal {
        if (d.asset != DAI_ASSET) revert BadAsset(d.asset);
        if (d.refund == address(this)) revert BadRefund();
        bool zeroForOne = USDS_IS_TOKEN0;
        uint256 before = SafeTransferLib.balanceOf(DAI, address(this));
        USDS_POOL.swap(
            address(this),
            zeroForOne,
            int256(amountIn),
            zeroForOne ? MIN_SQRT_RATIO_PLUS_ONE : MAX_SQRT_RATIO_MINUS_ONE,
            ""
        );
        uint256 got = SafeTransferLib.balanceOf(DAI, address(this)) - before;
        if (got < minDy) revert ShortDai();
        _finishDeposit(got, d);
    }

    /// @dev `got` DAI, already held here from a swap whose caller already checked `d.asset` and `d.refund`: exactly `d`'s DAI
    ///      (`d.amount * UNIT`) deposited to the chain, anything above that refunded to `d.refund`. Reverts short of the
    ///      deposit's own requirement regardless of `minDy`.
    function _finishDeposit(uint256 got, Deposit calldata d) internal {
        uint256 base = d.amount * UNIT;
        if (got < base) revert ShortDai();
        SafeTransferLib.safeApprove(DAI, address(CHAIN), base);
        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);
        if (IERC20Allowance(DAI).allowance(address(this), address(CHAIN)) != 0) SafeTransferLib.safeApprove(DAI, address(CHAIN), 0);
        if (got > base) SafeTransferLib.safeTransfer(DAI, d.refund, got - base);
    }
}
