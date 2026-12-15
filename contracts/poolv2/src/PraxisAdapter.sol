// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

/// What the adapter uses of a PraxisPool (praxis/sol/src/PraxisPool.sol, the pay-first version: no booking, a Bitcoin
/// payment names the account that is minted to).
interface IPraxisPool {
    function UNIT_SCALE() external view returns (uint256);
    function size() external view returns (uint64);
    function token() external view returns (address);
    /// what a shown payment named: the account minted to, its satoshis, and its 32-byte reference
    function paymentOf(bytes32 paymentId) external view returns (address to, uint64 sats, bytes32 ref);
    /// shows a payment to a lock and mints `sats * UNIT_SCALE` to the account it names; returns the payment's id
    function deposit(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata proof,
        uint256 index,
        uint256 vout
    ) external returns (bytes32 paymentId);
    function redeem(bytes32 outputKey, bytes32 redeemKey) external;
}

/// @title PraxisAdapter
/// @notice txBTC in and out of ShieldedPoolV2 without a public balance in between. No owner, no booking. Design:
///         confidential pool v2, section 8.2; PraxisPool's pay-first flow (praxis/DESIGN-open-listing.md, section 6).
///
///         In: nothing is registered before paying. The payer's Bitcoin payment carries one OP_RETURN naming this
///         adapter as the account to mint to, and, as its 32-byte reference, `intentRef(inner, memo, refund)`: the hash of
///         the note the txBTC is to become (`inner`), the memo it carries and the address that may take the txBTC back.
///         Whoever shows the payment to PraxisPool (anyone) mints `sats * UNIT_SCALE` txBTC here, and PraxisPool records
///         which account and reference the payment named (`paymentOf`). `settle` then shields exactly `sats` into a
///         note h3(LEAF; asset, sats, inner) for whoever knows the intent that hashes to the reference; `deposit` shows
///         the payment and shields in one transaction. The reference is a hash, so nobody can settle a payment with
///         another note, another memo or another refund address, and a payment is settled or withdrawn once.
///         A failed shield (too little gas, a pool refusal) never undoes the mint: the intent stays pending until
///         `settle` or `withdraw` (the refund address takes the txBTC publicly).
///
///         Out: `redeem` submits a pool transaction whose proof names this adapter as recipient and caller, the txBTC
///         asset, exit = size and exitData = abi.encode(PRAXIS_REDEEM, outputKey, redeemKey). The pool pays the exit
///         here and the adapter burns it at once in PraxisPool.redeem, which records redeemKey on that lock. A lock takes
///         one payment of exactly `size`, so what PraxisPool burns (`mintedOn` of the lock) is one lock's worth or, for a
///         lock nobody paid, nothing (the redeem then reverts and the note stays unspent). The adapter also requires its
///         balance to be what it was before the spend, so a pool that ever burned more than the exit would revert the
///         whole transaction instead of burning txBTC held for other payments. The proof binds exitData, so no
///         submitter can change the lock or the key.
///
///         Rules for depositors:
///         - The payment must name THIS adapter as `to` and `intentRef(...)` as its reference. A payment that names
///           anyone else mints to that account and the adapter refuses to settle it; a payment whose reference matches no
///           intent that anyone knows leaves its txBTC here for good (as does txBTC sent here any other way): check the
///           reference before paying (`praxis pay-script <adapter> <ref>` makes the OP_RETURN).
///         - Only the payer knows the intent (inner, memo, refund): nothing about it is published until `settle`,
///           `deposit` or `withdraw` is sent. Whoever sends it, the note is the payer's. Keep the intent: with a lost
///           memo or inner the txBTC cannot be settled, and `withdraw` needs the intent too.
///         - PraxisPool takes exactly `size` satoshis per lock, once: another amount, or a second payment to a lock, is
///           refused there and mints nothing. A payment's txBTC is shielded in full (the `sats` the pool recorded).
///
///         The adapter holds txBTC only for payments that are shown and not yet settled or withdrawn.
contract PraxisAdapter {
    using SafeTransferLib for address;

    /// exitData kind (section 8.6 of the harmonization doc; SwapShieldRouter is kind 1)
    uint8 public constant PRAXIS_REDEEM = 2;
    uint256 internal constant MEMO_BYTES = 1152;
    /// Gas that must be left when the shield is tried (measured at about 500k for the shield and its approval; a margin on top, as the
    /// insert gets dearer with the tree's index). `deposit` swallows a failed shield, and so also one that ran out of gas: a call sent
    /// with too little (an estimate, a third party) would mint the txBTC and leave it public in the adapter until `settle`. Under this
    /// floor `deposit` reverts instead, so the mint and the shield go together or not at all.
    uint256 internal constant SHIELD_GAS = 800_000;

    ShieldedPoolV2 public immutable pool;
    IPraxisPool public immutable praxis;
    address public immutable token;
    uint256 public immutable asset;
    /// sats per lock = note units per lock (the pool's txBTC unit is PraxisPool's UNIT_SCALE)
    uint64 public immutable size;
    /// token base units per lock: size * UNIT_SCALE
    uint256 public immutable amount;
    uint256 internal immutable scale;

    /// payments shielded or withdrawn
    mapping(bytes32 paymentId => bool) public done;

    bool transient _busy;

    event Settled(bytes32 indexed paymentId, uint256 index);
    event Pending(bytes32 indexed paymentId);
    event Withdrawn(bytes32 indexed paymentId, address indexed refund);
    event Redeemed(bytes32 indexed outputKey, bytes32 redeemKey, uint256 nf0);

    error BadConfig();
    error Busy();
    error Done();
    error NotRefund();
    error NotForThisAdapter();
    error BadIntent();
    error WrongAsset();
    error WrongExit();
    error BadKind();
    error ShortArrival();
    error WrongBurn();
    error BadCall();
    error LowGas();

    modifier oneAtATime() {
        if (_busy) revert Busy();
        _busy = true;
        _;
        _busy = false;
    }

    constructor(ShieldedPoolV2 pool_, IPraxisPool praxis_, uint256 asset_) {
        address t = praxis_.token();
        uint64 s = praxis_.size();
        uint256 scale_ = praxis_.UNIT_SCALE();
        // reverts UnknownAsset if the pool has no such asset
        if (
            t == address(0) || pool_.tokenOf(asset_) != t || pool_.unitOf(asset_) != scale_ || s == 0
                || pool_.MEMO_BYTES() != MEMO_BYTES
        ) {
            revert BadConfig();
        }
        // the pay-first PraxisPool keeps a record of every payment: a booking pool (the one live on Sepolia) has none, and
        // an adapter for it would never settle anything
        try praxis_.paymentOf(bytes32(0)) returns (address, uint64, bytes32) {}
        catch {
            revert BadConfig();
        }
        pool = pool_;
        praxis = praxis_;
        token = t;
        asset = asset_;
        size = s;
        scale = scale_;
        amount = uint256(s) * scale_;
    }

    // ─────────────────────────── in ───────────────────────────

    /// @notice The 32-byte reference a payment carries for this intent: `keccak256(abi.encode(inner, keccak256(memo), refund))`.
    ///         `memo` is empty or the pool's MEMO_BYTES. Put it in the payment's OP_RETURN with this adapter as the account.
    function intentRef(uint256 inner, bytes calldata memo, address refund) public pure returns (bytes32) {
        return keccak256(abi.encode(inner, keccak256(memo), refund));
    }

    /// @notice Shows a payment to PraxisPool (`depositCall` is the complete calldata of PraxisPool.deposit, selector and
    ///         arguments, as for a direct call; only that function can be called) and shields what it minted. The
    ///         payment must name this adapter and `intentRef(inner, memo, refund)`, or the whole call reverts and nothing
    ///         is shown. Reverts if PraxisPool does; a shield that fails leaves the payment pending. Returns whether the
    ///         note was made.
    function deposit(bytes calldata depositCall, uint256 inner, address refund, bytes calldata memo)
        external
        oneAtATime
        returns (bool shielded)
    {
        bytes32 paymentId = _show(depositCall);
        return _claimAndShield(paymentId, inner, refund, memo);
    }

    /// PraxisPool.deposit with the caller's calldata; its refusals bubble. Returns the payment's id.
    function _show(bytes calldata depositCall) internal returns (bytes32) {
        if (depositCall.length < 36 || bytes4(depositCall[:4]) != IPraxisPool.deposit.selector) revert BadCall();
        (bool ok, bytes memory ret) = address(praxis).call(depositCall);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        if (ret.length != 32) revert BadCall();
        return abi.decode(ret, (bytes32));
    }

    function _claimAndShield(bytes32 paymentId, uint256 inner, address refund, bytes calldata memo)
        internal
        returns (bool)
    {
        uint64 sats = _claim(paymentId, inner, refund, memo);
        return _tryShield(paymentId, sats, inner, memo);
    }

    function _tryShield(bytes32 paymentId, uint64 sats, uint256 inner, bytes calldata memo) internal returns (bool) {
        if (gasleft() < SHIELD_GAS) revert LowGas();
        token.safeApprove(address(pool), uint256(sats) * scale);
        try pool.shield(asset, sats, inner, memo) returns (uint256 leafIndex) {
            emit Settled(paymentId, leafIndex);
            return true;
        } catch {
            token.safeApprove(address(pool), 0);
            done[paymentId] = false;
            emit Pending(paymentId);
            return false;
        }
    }

    /// @notice Shields a shown payment's txBTC into the note of its intent. Anyone who knows the intent may call it; it
    ///         reverts while the shield fails (a refused memo or note) and the payment stays pending.
    function settle(bytes32 paymentId, uint256 inner, address refund, bytes calldata memo)
        external
        oneAtATime
        returns (uint256 leafIndex)
    {
        uint64 sats = _claim(paymentId, inner, refund, memo);
        token.safeApprove(address(pool), uint256(sats) * scale);
        leafIndex = pool.shield(asset, sats, inner, memo);
        emit Settled(paymentId, leafIndex);
    }

    /// @notice The refund address takes a shown, unsettled payment's txBTC as a public balance instead of a note. The
    ///         intent is given by the hash of its memo, not the memo.
    function withdraw(bytes32 paymentId, uint256 inner, bytes32 memoHash, address refund) external oneAtATime {
        if (msg.sender != refund) revert NotRefund();
        uint64 sats = _claimHashed(paymentId, keccak256(abi.encode(inner, memoHash, refund)));
        token.safeTransfer(refund, uint256(sats) * scale);
        emit Withdrawn(paymentId, refund);
    }

    function _claim(bytes32 paymentId, uint256 inner, address refund, bytes calldata memo) internal returns (uint64) {
        return _claimHashed(paymentId, intentRef(inner, memo, refund));
    }

    /// The payment is on record, names this adapter, carries exactly this reference, and was not settled or withdrawn:
    /// marks it done and returns its satoshis. (A failed shield in `deposit` undoes the mark: the payment stays pending.)
    function _claimHashed(bytes32 paymentId, bytes32 ref) internal returns (uint64 sats) {
        address to;
        bytes32 named;
        (to, sats, named) = praxis.paymentOf(paymentId);
        if (to != address(this)) revert NotForThisAdapter();
        if (named != ref) revert BadIntent();
        if (done[paymentId]) revert Done();
        done[paymentId] = true;
    }

    // ─────────────────────────── out ───────────────────────────

    /// @notice Spends a note for one lock's worth of txBTC and burns it in PraxisPool.redeem(outputKey, redeemKey).
    ///         The relayer's fee, if any, is paid by the pool in txBTC. Reverts, with the spend, unless the lock was paid
    ///         (PraxisPool's one payment of `size`) and the burn takes exactly what the spend paid here.
    function redeem(ShieldedPoolV2.Transaction calldata t) external oneAtATime {
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisAdapter();
        if (t.asset != asset) revert WrongAsset();
        if (t.exit != size) revert WrongExit();
        if (t.exitData.length != 96) revert BadKind();
        (uint8 kind, bytes32 outputKey, bytes32 redeemKey) = abi.decode(t.exitData, (uint8, bytes32, bytes32));
        if (kind != PRAXIS_REDEEM) revert BadKind();

        uint256 before = token.balanceOf(address(this));
        pool.transact(t);
        if (token.balanceOf(address(this)) - before != amount) revert ShortArrival();
        // burns what the lock minted (one lock's worth) from this adapter; reverts (and with it the spend) if the lock
        // was never paid or was redeemed before
        praxis.redeem(outputKey, redeemKey);
        // defence in depth: a burn of more than the exit would have taken txBTC held for other payments
        if (token.balanceOf(address(this)) != before) revert WrongBurn();
        emit Redeemed(outputKey, redeemKey, t.nf[0]);
    }
}
