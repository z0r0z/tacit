// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

/// @title SwapShieldRouter
/// @notice Periphery for ShieldedPoolV2 (no owner, holds nothing between transactions): spends a note, swaps the
///         exit on a public venue and shields the output, all in one transaction. Every bound is in exitData, which
///         the proof binds through extHash, so the submitter cannot change any of them:
///
///           exitData = abi.encode(uint8(SWAP_SHIELD), Swap(venue, venueCall, assetOut, minOut, deadline, innerOut, memoOut))
///
///         The transaction must name this router as both recipient and caller (only it may submit, so nobody can
///         pay the router without running it). Steps: transact pays exit to the router; the router calls venue
///         with venueCall (ETH as value, a token by an exact approval it clears after); all of the input must be
///         spent and at least minOut (base units of assetOut) must come back; the router shields the output, rounded
///         down to whole units, to innerOut; the remainder below one unit goes to the relayer (or the submitter; ETH is forced, so
///         the payee's code can neither refuse it nor run).
///         Any failure, a full cap included, reverts the whole transaction, so no note is spent.
///         The swap is public: a sandwich can push it down to minOut, no further.
contract SwapShieldRouter {
    using SafeTransferLib for address;

    uint8 public constant SWAP_SHIELD = 1;

    struct Swap {
        address venue;
        bytes venueCall;
        uint256 assetOut;
        uint256 minOut; // base units of assetOut, before rounding to whole units
        uint256 deadline; // unix seconds, inclusive
        uint256 innerOut;
        bytes memoOut; // empty or the pool's MEMO_BYTES
    }

    ShieldedPoolV2 public immutable pool;
    bool transient _running;

    event Swapped(uint256 indexed assetIn, uint256 indexed assetOut, uint256 amountIn, uint256 amountOut, uint256 index);

    error Busy();
    error NotForThisRouter();
    error BadKind();
    error Expired();
    error SameAsset();
    error BadVenue();
    error ZeroExit();
    error VenueFailed(bytes reason);
    error InputLeft();
    error BelowMinOut();
    error NotRunning();

    constructor(ShieldedPoolV2 pool_) {
        pool = pool_;
    }

    /// ETH comes only from the pool's payout or the venue, while a run is under way.
    receive() external payable {
        if (!_running) revert NotRunning();
    }

    function run(ShieldedPoolV2.Transaction calldata t) external returns (uint256 index, uint64 unitsOut) {
        if (_running) revert Busy();
        _running = true;
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisRouter();
        (uint8 kind, Swap memory s) = abi.decode(t.exitData, (uint8, Swap));
        if (kind != SWAP_SHIELD) revert BadKind();
        if (block.timestamp > s.deadline) revert Expired();
        if (s.assetOut == t.asset) revert SameAsset();
        if (t.exit == 0) revert ZeroExit();
        if (s.venue == address(pool) || s.venue.code.length == 0 || pool.assetOfToken(s.venue) != 0) revert BadVenue();

        address tokenOut = pool.tokenOf(s.assetOut);
        uint256 outBefore = _balance(tokenOut);
        uint256 amountIn = _exitAndSwap(t, s);

        uint256 got = _balance(tokenOut) - outBefore;
        if (got < s.minOut) revert BelowMinOut();
        uint256 amountOut;
        (index, unitsOut, amountOut) = _shield(s, tokenOut, got);
        if (got != amountOut) _payDust(tokenOut, t.relayer != address(0) ? t.relayer : msg.sender, got - amountOut);
        emit Swapped(t.asset, s.assetOut, amountIn, amountOut, index);
        _running = false;
    }

    /// Spends the note (the pool pays the exit here), then swaps all of it on the venue.
    function _exitAndSwap(ShieldedPoolV2.Transaction calldata t, Swap memory s) internal returns (uint256 amountIn) {
        address tokenIn = pool.tokenOf(t.asset);
        uint256 inBefore = _balance(tokenIn);
        pool.transact(t);
        amountIn = uint256(t.exit) * pool.unitOf(t.asset);
        _swap(s, tokenIn, amountIn);
        if (_balance(tokenIn) != inBefore) revert InputLeft();
    }

    function _payDust(address token, address to, uint256 amount) internal {
        // ETH is forced, so a relayer or submitter whose code refuses ETH cannot make the whole transaction revert.
        if (token == address(0)) to.forceSafeTransferETH(amount);
        else token.safeTransfer(to, amount);
    }

    function _swap(Swap memory s, address tokenIn, uint256 amountIn) internal {
        bool ok;
        bytes memory ret;
        if (tokenIn == address(0)) {
            (ok, ret) = s.venue.call{value: amountIn}(s.venueCall);
        } else {
            tokenIn.safeApprove(s.venue, amountIn);
            (ok, ret) = s.venue.call(s.venueCall);
            tokenIn.safeApprove(s.venue, 0);
        }
        if (!ok) revert VenueFailed(ret);
    }

    /// Shields `got` rounded down to whole units of assetOut; returns the leaf index, the units and their amount.
    function _shield(Swap memory s, address tokenOut, uint256 got)
        internal
        returns (uint256 index, uint64 unitsOut, uint256 amountOut)
    {
        uint256 unitOut = pool.unitOf(s.assetOut);
        uint256 units = got / unitOut;
        if (units == 0 || units > type(uint64).max) revert BelowMinOut();
        unitsOut = uint64(units);
        amountOut = units * unitOut;
        if (tokenOut == address(0)) {
            index = pool.shield{value: amountOut}(s.assetOut, unitsOut, s.innerOut, s.memoOut);
        } else {
            tokenOut.safeApprove(address(pool), amountOut);
            index = pool.shield(s.assetOut, unitsOut, s.innerOut, s.memoOut);
        }
    }

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : token.balanceOf(address(this));
    }
}
