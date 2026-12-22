// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

/// @title SwapEscrow
/// @notice Periphery for ShieldedPoolV2: the Ethereum leg of an ETH or ERC-20 <-> sats swap, locked to an adaptor point
///         T = t·G (secp256k1), as in the live adaptor swaps (dapp/adaptor-swap.js, dapp/adaptor-btc-lock.js), or, per swap, to a
///         SHA-256 hash lock H = sha256(p) for a 32-byte preimage p (the classic hash-locked swap). Exactly one of the two is set.
///         The hash lock depends on no elliptic curve on this side (so it does not rest on ecrecover), but the same H is visible on
///         both chains, which links the two legs; an adaptor swap does not leak that. The wallet picks per swap.
///
///         Lock: a pool transaction names this escrow as recipient and caller and carries
///           exitData = abi.encode(uint8(ESCROW_LOCK), Terms)
///         with Terms.asset/units equal to the transaction's asset and exit. The pool pays the exit here; the lock's id is
///         keccak256(abi.encode(nf0, terms)) (a nullifier is never spent twice, so ids never repeat). Only the id's state
///         is stored; claim, refund and settle take the terms again (they are in the pool's Exited event).
///
///         Claim (anyone, up to and including `deadline`): reveal t with t·G = T (`claim`), or p with sha256(p) = H (`claimHash`).
///         The escrow emits it, which is what opens the Bitcoin leg (the key d_claimer + t of adaptor-btc-lock.js, or the
///         hash-lock script's preimage branch), and shields the funds to claimInner.
///         Refund (anyone, after `deadline`, if never claimed): shields the funds to refundInner.
///         Both pay only the destinations the terms bind, so a copier who front-runs a claim only pays its gas.
///
///         A valid claim never reverts after it checks its secret: once t is public, a reverted claim would let the locker take
///         both legs. So a shield that fails (a wrong memo, too little gas) leaves the funds owed to that
///         side: `settle` (anyone) shields them later, or that side's fallback address takes them with `withdraw`.
///
///         An adaptor lock names T by its full point: the x coordinate (256 bits) and the parity of y. A claim proves t·G = T
///         exactly (see `_isTG`), not only that t·G has the same 160-bit address as T. In a BTC -> ETH swap the initiator picks T
///         for the Bitcoin leg and the other side locks this leg to that T; with only an address in the terms, an initiator who
///         spent about 2^80 work could find t1 != t2 with the same address, lock the Bitcoin leg to t2·G, claim here by
///         revealing t1, and leave the other side holding a secret that does not open the Bitcoin leg. With the full point that
///         pair does not exist: the secret that opens this leg is the one secret that opens the Bitcoin leg.
///
///         Protocol (the escrow cannot check it), in either order; the leg locked first always has the longer timelock.
///         BTC -> ETH: the party who knows t locks the Bitcoin leg first; the other side checks it and then locks this leg
///         with a `deadline` well before that timelock ends, so that after a claim there is time to spend the Bitcoin
///         output. Never reveal t after `deadline`.
///         ETH -> BTC: the party who knows t locks this leg first, with the longer `deadline`; the other side locks the
///         Bitcoin leg with a refund mined well before it, so that a Bitcoin claim, which publishes t, leaves time to claim
///         here. The wallet's inequalities for both orders: dapp/pool-v2/exits.js.
///
///         The one privileged role in pool v2, and a deliberately small one: an `admin` (the ops wallet, transferable in two steps)
///         decides which ERC-20s NEW locks may use (`setTokenAllowed`). Native ETH needs no entry (its payout cannot be blocked). The
///         reason: a token whose issuer can blocklist or pause (or a token written to refuse payouts) can leave a claim owed with
///         `withdraw` failing too, which strands whoever was to be paid in it. The admin cannot touch a lock that exists, move or
///         freeze funds, change terms or stop claim, refund, settle or withdraw: those never read the list, so removing a token only
///         stops new locks in it.
contract SwapEscrow {
    using SafeTransferLib for address;

    uint8 public constant ESCROW_LOCK = 4;
    uint256 internal constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 internal constant MEMO_BYTES = 1152;

    struct Terms {
        uint256 asset; // pool v2 asset of the locked funds (ETH: v1's tETH id)
        uint64 units; // the exit locked
        uint256 adaptorX; // x coordinate of T = t·G (0 < x < N); zero for a hash lock
        uint8 adaptorOdd; // 1 if the y coordinate of T is odd, else 0 (always 0 for a hash lock)
        bytes32 hashlock; // sha256 of the 32-byte preimage; zero for an adaptor lock. Exactly one of adaptor, hashlock is set
        uint64 deadline; // unix seconds: claim up to it, refund after it
        uint256 claimInner;
        bytes32 claimMemoHash; // keccak256 of the claim note's memo (of empty bytes for none)
        address claimFallback; // takes the funds publicly if the claim note cannot be made
        uint256 refundInner;
        bytes32 refundMemoHash;
        address refundFallback;
    }

    enum State {
        None,
        Locked,
        ClaimOwed, // claimed, not yet shielded
        RefundOwed, // refunded, not yet shielded
        Done
    }

    ShieldedPoolV2 public immutable pool;
    mapping(bytes32 lockId => State) public stateOf;

    bool transient _busy;

    event Locked(bytes32 indexed lockId, uint256 nf0, Terms terms);
    event Claimed(bytes32 indexed lockId, uint256 t);
    event ClaimedHash(bytes32 indexed lockId, bytes32 preimage);
    event Refunded(bytes32 indexed lockId);
    event Paid(bytes32 indexed lockId, bool claim, uint256 index);
    event Owed(bytes32 indexed lockId, bool claim);
    event Withdrawn(bytes32 indexed lockId, address to);

    error Busy();
    error OnlyPool();
    error NotForThisEscrow();
    error BadKind();
    error BadTerms();
    error ShortArrival();
    error NotLocked();
    error TooLate();
    error TooSoon();
    error WrongSecret();
    error WrongLockType();
    error NotOwed();
    error BadMemo();
    error NotFallback();
    error NotAdmin();
    error NotPendingAdmin();
    error BadAdmin();
    error BadToken();
    error TokenNotAllowed();

    event TokenAllowed(address indexed token, bool allowed);
    event AdminProposed(address indexed admin, address indexed pending);
    event AdminChanged(address indexed admin);

    modifier oneAtATime() {
        if (_busy) revert Busy();
        _busy = true;
        _;
        _busy = false;
    }

    /// The ops wallet: sets the token allowlist and hands the role over. Never touches funds or an open lock.
    address public admin;
    address public pendingAdmin;
    /// ERC-20s that new locks may use (native ETH is always allowed).
    mapping(address token => bool) public tokenAllowed;

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    constructor(ShieldedPoolV2 pool_, address admin_) {
        if (admin_ == address(0)) revert BadAdmin();
        pool = pool_;
        admin = admin_;
        emit AdminChanged(admin_);
    }

    /// @notice Allows or stops new locks in an ERC-20. Open locks are unaffected either way.
    function setTokenAllowed(address token, bool ok) external onlyAdmin {
        if (token == address(0)) revert BadToken(); // native ETH is always allowed
        tokenAllowed[token] = ok;
        emit TokenAllowed(token, ok);
    }

    /// @notice First step of a hand-over (`address(0)` cancels a proposal): the new admin must call `acceptAdmin`.
    function proposeAdmin(address next) external onlyAdmin {
        pendingAdmin = next;
        emit AdminProposed(admin, next);
    }

    function acceptAdmin() external {
        if (msg.sender != pendingAdmin) revert NotPendingAdmin();
        admin = msg.sender;
        pendingAdmin = address(0);
        emit AdminChanged(msg.sender);
    }

    /// ETH comes only from the pool's payout, during `lock`: from the pool itself, and only while a lock is open.
    receive() external payable {
        if (msg.sender != address(pool)) revert OnlyPool();
        if (!_busy) revert Busy();
    }

    function lockIdOf(uint256 nf0, Terms calldata terms) public pure returns (bytes32) {
        return keccak256(abi.encode(nf0, terms));
    }

    /// @notice Spends a note into a new lock; returns its id.
    function lock(ShieldedPoolV2.Transaction calldata t) external oneAtATime returns (bytes32 lockId) {
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisEscrow();
        if (t.exitData.length != 416) revert BadKind();
        (uint8 kind, Terms memory terms) = abi.decode(t.exitData, (uint8, Terms));
        if (kind != ESCROW_LOCK) revert BadKind();
        if (
            terms.asset != t.asset || terms.units != t.exit || terms.units == 0
                || (terms.adaptorX == 0) == (terms.hashlock == bytes32(0)) || terms.deadline <= block.timestamp || terms.claimFallback == address(0)
                || terms.refundFallback == address(0) || terms.claimInner >= pool.R() || terms.refundInner >= pool.R()
        ) revert BadTerms();
        if (terms.adaptorX == 0) {
            if (terms.adaptorOdd != 0) revert BadTerms();
        } else if (terms.adaptorX >= N || terms.adaptorOdd > 1 || !_isPoint(terms.adaptorX, terms.adaptorOdd)) {
            revert BadTerms(); // a point that is not on the curve could never be claimed
        }

        address token = pool.tokenOf(t.asset);
        if (token != address(0) && !tokenAllowed[token]) revert TokenNotAllowed();
        uint256 amount = uint256(t.exit) * pool.unitOf(t.asset);
        uint256 before = _balance(token);
        pool.transact(t);
        if (_balance(token) - before != amount) revert ShortArrival();

        lockId = keccak256(abi.encode(t.nf[0], terms));
        stateOf[lockId] = State.Locked;
        emit Locked(lockId, t.nf[0], terms);
    }

    /// @notice Reveals t (t·G = T) and pays the claim side. Reverts only if the lock is not open, it is past the
    ///         deadline, or t is wrong; after that it never reverts.
    function claim(uint256 nf0, Terms calldata terms, uint256 t, bytes calldata memo) external oneAtATime {
        bytes32 lockId = lockIdOf(nf0, terms);
        if (stateOf[lockId] != State.Locked) revert NotLocked();
        if (block.timestamp > terms.deadline) revert TooLate();
        if (terms.adaptorX == 0) revert WrongLockType();
        if (t == 0 || t >= N || !_isTG(terms.adaptorX, terms.adaptorOdd, t)) revert WrongSecret();
        stateOf[lockId] = State.ClaimOwed;
        emit Claimed(lockId, t);
        _tryPay(lockId, terms, true, memo);
    }

    /// @notice The hash-lock claim: reveals p with sha256(p) = H and pays the claim side. Same rules as `claim`.
    function claimHash(uint256 nf0, Terms calldata terms, bytes32 preimage, bytes calldata memo) external oneAtATime {
        bytes32 lockId = lockIdOf(nf0, terms);
        if (stateOf[lockId] != State.Locked) revert NotLocked();
        if (block.timestamp > terms.deadline) revert TooLate();
        if (terms.hashlock == bytes32(0)) revert WrongLockType();
        if (sha256(abi.encodePacked(preimage)) != terms.hashlock) revert WrongSecret();
        stateOf[lockId] = State.ClaimOwed;
        emit ClaimedHash(lockId, preimage);
        _tryPay(lockId, terms, true, memo);
    }

    /// @notice After the deadline, an unclaimed lock pays the refund side.
    function refund(uint256 nf0, Terms calldata terms, bytes calldata memo) external oneAtATime {
        bytes32 lockId = lockIdOf(nf0, terms);
        if (stateOf[lockId] != State.Locked) revert NotLocked();
        if (block.timestamp <= terms.deadline) revert TooSoon();
        stateOf[lockId] = State.RefundOwed;
        emit Refunded(lockId);
        _tryPay(lockId, terms, false, memo);
    }

    /// @notice Shields funds still owed to a side (anyone); reverts while the shield fails (a wrong memo).
    function settle(uint256 nf0, Terms calldata terms, bytes calldata memo) external oneAtATime returns (uint256 index) {
        bytes32 lockId = lockIdOf(nf0, terms);
        State s = stateOf[lockId];
        if (s != State.ClaimOwed && s != State.RefundOwed) revert NotOwed();
        bool isClaim = s == State.ClaimOwed;
        if (keccak256(memo) != (isClaim ? terms.claimMemoHash : terms.refundMemoHash)) revert BadMemo();
        stateOf[lockId] = State.Done;
        index = _shield(terms, isClaim ? terms.claimInner : terms.refundInner, memo);
        emit Paid(lockId, isClaim, index);
    }

    /// @notice The owed side's fallback address takes the funds as a public balance instead of a note.
    function withdraw(uint256 nf0, Terms calldata terms) external oneAtATime {
        bytes32 lockId = lockIdOf(nf0, terms);
        State s = stateOf[lockId];
        if (s != State.ClaimOwed && s != State.RefundOwed) revert NotOwed();
        address to = s == State.ClaimOwed ? terms.claimFallback : terms.refundFallback;
        if (msg.sender != to) revert NotFallback();
        stateOf[lockId] = State.Done;
        address token = pool.tokenOf(terms.asset);
        uint256 amount = uint256(terms.units) * pool.unitOf(terms.asset);
        if (token == address(0)) to.forceSafeTransferETH(amount);
        else token.safeTransfer(to, amount);
        emit Withdrawn(lockId, to);
    }

    // ─────────────────────────── internals ───────────────────────────

    /// Shields to the side's note if its memo matches and the pool takes it; otherwise leaves it owed.
    function _tryPay(bytes32 lockId, Terms calldata terms, bool isClaim, bytes calldata memo) internal {
        bytes32 memoHash = isClaim ? terms.claimMemoHash : terms.refundMemoHash;
        uint256 inner = isClaim ? terms.claimInner : terms.refundInner;
        if (keccak256(memo) == memoHash && (memo.length == 0 || memo.length == MEMO_BYTES)) {
            try this.shieldFor(terms, inner, memo) returns (uint256 index) {
                stateOf[lockId] = State.Done;
                emit Paid(lockId, isClaim, index);
                return;
            } catch {}
        }
        emit Owed(lockId, isClaim);
    }

    /// Only for `_tryPay`, so that a failed shield (approval included) reverts as one call.
    function shieldFor(Terms calldata terms, uint256 inner, bytes calldata memo) external returns (uint256) {
        if (msg.sender != address(this)) revert NotForThisEscrow();
        return _shield(terms, inner, memo);
    }

    function _shield(Terms calldata terms, uint256 inner, bytes calldata memo) internal returns (uint256 index) {
        address token = pool.tokenOf(terms.asset);
        uint256 amount = uint256(terms.units) * pool.unitOf(terms.asset);
        if (token == address(0)) {
            index = pool.shield{value: amount}(terms.asset, terms.units, inner, memo);
        } else {
            token.safeApprove(address(pool), amount);
            index = pool.shield(terms.asset, terms.units, inner, memo);
        }
    }

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : token.balanceOf(address(this));
    }

    /// ecrecover(h, v, r, s) returns the address of r⁻¹(s·R − h·G), R being the curve point with x = r and y parity v − 27.
    /// With r = s = x this is R − (h/x)·G, so the address of R itself for h = 0 (R is on the curve), and, for h = x·(t + 1),
    /// the address of R − (t + 1)·G, which is −G exactly when R = t·G. For R ≠ t·G the point differs from −G and a
    /// 160-bit address match is a preimage of one fixed address, not a collision between two values an attacker picks.
    /// Every failure (a bad point, out of gas) returns address(0), which is not the address of −G, so a failed call refuses.
    address internal constant NEG_G_ADDR = 0x80C0dbf239224071c59dD8970ab9d542E3414aB2; // address of (Gx, −Gy)

    function _isPoint(uint256 x, uint256 odd) internal pure returns (bool) {
        return ecrecover(bytes32(0), uint8(27 + odd), bytes32(x), bytes32(x)) != address(0);
    }

    function _isTG(uint256 x, uint256 odd, uint256 t) internal pure returns (bool) {
        bytes32 h = bytes32(mulmod(x, t + 1, N));
        return ecrecover(h, uint8(27 + odd), bytes32(x), bytes32(x)) == NEG_G_ADDR;
    }
}
