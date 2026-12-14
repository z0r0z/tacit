// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";
import {Poseidon2BLS} from "./Poseidon2BLS.sol";

/// The claims behind a PraxisPool (praxis/sol/src/PraxisLocks.sol); `deposit` is nonzero once a lock is claimed.
interface IPraxisLocks {
    function locks(bytes32 outputKey)
        external
        view
        returns (address holder, uint64 sats, address reserver, bytes32 deposit, bytes32 redeemKey);
}

/// What the adapter uses of a PraxisPool (praxis/sol/src/PraxisPool.sol). The curator version live on Sepolia and the
/// open-listing version (branch praxis-open-list) both have it.
interface IPraxisPool {
    function UNIT_SCALE() external view returns (uint256);
    function size() external view returns (uint64);
    function token() external view returns (address);
    function locks() external view returns (IPraxisLocks);
    function book(bytes32 outputKey) external;
    function bookedBy(bytes32 outputKey) external view returns (address);
    function bookedAt(bytes32 outputKey) external view returns (uint256);
    function deposit(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata proof,
        uint256 index,
        uint256 vout
    ) external;
    function redeem(bytes32 outputKey, bytes32 redeemKey) external;
}

/// @title PraxisAdapter
/// @notice txBTC in and out of ShieldedPoolV2 without a public balance in between. No owner. Design: confidential pool
///         v2, section 8.2.
///
///         In: `book` books a PraxisPool lock for this adapter and records the note it is for (inner, a memo hash and
///         a refund address). The Bitcoin payment's SPV deposit then mints `size` sats of txBTC here, and the adapter
///         shields exactly that into a note h3(LEAF; asset, size, inner). `deposit` sends the SPV deposit and shields
///         in one transaction; `settle` shields after a deposit sent straight to PraxisPool or one whose shield did not
///         go through. A failed shield (a wrong memo, too little gas) never undoes the mint: the payment
///         had to be shown within PraxisPool's header window, and missing it mints nothing at all. The intent waits for
///         `settle` (anyone, once the shield can go through) or for `withdraw` (the refund address takes the txBTC publicly).
///
///         Out: `redeem` submits a pool transaction whose proof names this adapter as recipient and caller, the txBTC
///         asset, exit = size and exitData = abi.encode(PRAXIS_REDEEM, outputKey, redeemKey). The pool pays the exit
///         here and the adapter burns it at once in PraxisPool.redeem, which records redeemKey on that lock. The proof
///         binds exitData, so no submitter can change the lock or the key. If PraxisPool refuses, the whole transaction
///         reverts and the note stays unspent.
///
///         Rules for depositors, as for PraxisPool itself:
///         - Anyone may book any listed lock through this adapter, for their own note. Pay a lock only once a finalized
///           block shows `intentOf(outputKey)` with your inner and refund address.
///         - A booking lapses as PraxisPool's does (`PAY_WITHIN + CLAIM_GRACE` blocks without a deposit), and anyone may
///           then book the lock again. The adapter keeps the `bookedAt` of the booking an intent was made for and refuses
///           the intent once PraxisPool shows another booking, so a lapsed intent can neither claim nor settle.
///         - The memo is published in `Booked`; whoever sends the deposit or `settle` reads it from there.
///
///         The adapter holds txBTC only for intents that are claimed and not yet settled or withdrawn; tokens sent here
///         any other way stay here.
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
    IPraxisLocks public immutable locks;
    address public immutable token;
    uint256 public immutable asset;
    /// sats per lock = note units per lock (the pool's txBTC unit is PraxisPool's UNIT_SCALE)
    uint64 public immutable size;
    /// token base units per lock: size * UNIT_SCALE
    uint256 public immutable amount;

    struct Intent {
        uint256 inner;
        bytes32 memoHash;
        address refund; // zero = no intent
        bool done; // shielded or withdrawn
    }

    mapping(bytes32 outputKey => Intent) public intentOf;
    /// PraxisPool's `bookedAt` for the booking the intent was made for.
    mapping(bytes32 outputKey => uint256) public bookedAtOf;

    bool transient _busy;

    event Booked(bytes32 indexed outputKey, address indexed refund, uint256 inner, bytes memo);
    event Settled(bytes32 indexed outputKey, uint256 index);
    event Pending(bytes32 indexed outputKey);
    event Withdrawn(bytes32 indexed outputKey, address indexed refund);
    event Redeemed(bytes32 indexed outputKey, bytes32 redeemKey, uint256 nf0);

    error BadConfig();
    error Busy();
    error Zero();
    error NotField();
    error BadMemo();
    error Lapsed();
    error NoIntent();
    error NotClaimed();
    error Done();
    error NotRefund();
    error NotForThisAdapter();
    error WrongAsset();
    error WrongExit();
    error BadKind();
    error ShortArrival();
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
        uint256 scale = praxis_.UNIT_SCALE();
        // reverts UnknownAsset if the pool has no such asset
        if (
            t == address(0) || pool_.tokenOf(asset_) != t || pool_.unitOf(asset_) != scale || s == 0
                || pool_.MEMO_BYTES() != MEMO_BYTES
        ) {
            revert BadConfig();
        }
        pool = pool_;
        praxis = praxis_;
        locks = praxis_.locks();
        token = t;
        asset = asset_;
        size = s;
        amount = uint256(s) * scale;
    }

    // ─────────────────────────── in ───────────────────────────

    /// @notice Books a listed PraxisPool lock for this adapter, for a note to `inner`. Reverts if the lock is not
    ///         listed or already booked. `memo` is empty or the pool's MEMO_BYTES; only its hash is kept.
    function book(bytes32 outputKey, uint256 inner, address refund, bytes calldata memo) external oneAtATime {
        if (refund == address(0)) revert Zero();
        if (inner >= Poseidon2BLS.R) revert NotField();
        if (memo.length != 0 && memo.length != MEMO_BYTES) revert BadMemo();
        praxis.book(outputKey);
        // praxis.book reverted unless the lock was free, so no intent for it exists yet
        intentOf[outputKey] = Intent(inner, keccak256(memo), refund, false);
        bookedAtOf[outputKey] = praxis.bookedAt(outputKey);
        emit Booked(outputKey, refund, inner, memo);
    }

    /// @notice Sends PraxisPool's SPV deposit for a lock booked here and shields the minted txBTC. `depositCall` is
    ///         the complete calldata of PraxisPool.deposit (selector and arguments, as for a direct call); only that
    ///         function can be called. Reverts only if the deposit does; a shield that fails leaves the intent
    ///         pending. Returns whether the note was made.
    function deposit(bytes calldata depositCall, bytes calldata memo) external oneAtATime returns (bool shielded) {
        if (depositCall.length < 36 || bytes4(depositCall[:4]) != IPraxisPool.deposit.selector) revert BadCall();
        bytes32 outputKey = bytes32(depositCall[4:36]);
        if (intentOf[outputKey].refund == address(0)) revert NoIntent();
        _ownBooking(outputKey);
        (bool ok, bytes memory ret) = address(praxis).call(depositCall);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        return _tryShield(outputKey, memo);
    }

    function _tryShield(bytes32 outputKey, bytes calldata memo) internal returns (bool) {
        Intent storage i = intentOf[outputKey];
        if (keccak256(memo) != i.memoHash) {
            emit Pending(outputKey);
            return false;
        }
        if (gasleft() < SHIELD_GAS) revert LowGas();
        token.safeApprove(address(pool), amount);
        try pool.shield(asset, size, i.inner, memo) returns (uint256 leafIndex) {
            i.done = true;
            emit Settled(outputKey, leafIndex);
            return true;
        } catch {
            token.safeApprove(address(pool), 0);
            emit Pending(outputKey);
            return false;
        }
    }

    /// @notice Shields a claimed lock's txBTC into its intent's note. Anyone may call it; it reverts while the shield
    ///         fails (a wrong memo), and the intent stays pending.
    function settle(bytes32 outputKey, bytes calldata memo) external oneAtATime returns (uint256 leafIndex) {
        Intent storage i = _claimedPending(outputKey);
        if (keccak256(memo) != i.memoHash) revert BadMemo();
        i.done = true;
        token.safeApprove(address(pool), amount);
        leafIndex = pool.shield(asset, size, i.inner, memo);
        emit Settled(outputKey, leafIndex);
    }

    /// @notice The refund address takes a claimed, unsettled lock's txBTC as a public balance instead of a note.
    function withdraw(bytes32 outputKey) external oneAtATime {
        Intent storage i = _claimedPending(outputKey);
        if (msg.sender != i.refund) revert NotRefund();
        i.done = true;
        token.safeTransfer(i.refund, amount);
        emit Withdrawn(outputKey, i.refund);
    }

    /// The booking PraxisPool holds for the lock is still the one this intent was made for. After a lapse another account
    /// can book the lock again and claim it, and a claim then says nothing about txBTC minted here.
    function _ownBooking(bytes32 outputKey) internal view {
        if (praxis.bookedBy(outputKey) != address(this) || praxis.bookedAt(outputKey) != bookedAtOf[outputKey]) {
            revert Lapsed();
        }
    }

    /// Minted here, not yet shielded or withdrawn. A lock booked by this adapter is claimed only through
    /// PraxisPool.deposit, which mints `amount` here in the same transaction, so claimed means minted.
    function _claimedPending(bytes32 outputKey) internal view returns (Intent storage i) {
        i = intentOf[outputKey];
        if (i.refund == address(0)) revert NoIntent();
        if (i.done) revert Done();
        _ownBooking(outputKey);
        (,,, bytes32 claimedBy,) = locks.locks(outputKey);
        if (claimedBy == 0) revert NotClaimed();
    }

    // ─────────────────────────── out ───────────────────────────

    /// @notice Spends a note for one lock's worth of txBTC and burns it in PraxisPool.redeem(outputKey, redeemKey).
    ///         The relayer's fee, if any, is paid by the pool in txBTC.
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
        // burns `amount` from this adapter; reverts (and with it the spend) unless PraxisPool holds that lock's claim
        praxis.redeem(outputKey, redeemKey);
        emit Redeemed(outputKey, redeemKey, t.nf[0]);
    }
}
