// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2, ITurns} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";
import {FVVerifier, FVTurns, FVToken, FVHasher, FVReenterer, FVBurner, FVExposed, fvDeploy} from "./FVMocks.sol";

/// Stateful fuzzing of TacitBlocksV2's contract properties (C1 to C8, C12, C13 of docs/V2-FV-BRIEF.md) against a caller who
/// controls every verifier's answer, every word and list of a block, the exodus state bytes and the exodus hash checks. This is
/// fuzzing, not proof: it checks the properties on the sequences the fuzzer reaches.
///
/// Each action records the first property it sees broken in `broken` (a revert inside a handler is not a failure here), and the
/// invariants read it. The chain under test is `FV_CHAIN` (an artifact path) or the contract in src/.
///
/// The handler keeps its own model of the forced-spend queue (each entry's time, escrow, poster, lag and hash), of the pass-over
/// run (`skipWait`, `stuck`) and of the freeze's rule (`_exodusDue`), written from the contract's documented rules and not from its
/// code, and holds the chain to it on every call that touches them.
contract AdvHandler is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant U64 = type(uint64).max;
    // The chain's constants, restated from its documented rules. `test_constants_match_the_contract` holds them to the compiled values.
    uint256 public constant MAX_FORCED = 4;
    uint256 public constant MAX_SPENDS = 45;
    uint256 public constant MAX_FORCED_LEN = 126_976;
    uint256 public constant OVERDUE_SLACK = 10 minutes;
    uint256 public constant SKIP_AFTER = 7 days;
    uint256 public constant MAX_SKIP_RUN = 3;
    uint256 public constant EXODUS_AFTER = 30 days;
    uint256 public constant STUCK_AFTER = 8 days;
    uint256 public constant SERVICE_TIME = 450;
    uint256 public constant MAX_LAG = 335 days;
    uint256 public constant DROP_DELAY = 7 days;
    uint256 public constant DROP_GRACE = 30 days;
    uint256 public constant RECLAIM_AFTER = 7 days;
    uint256 public constant TIME_WINDOW = 1 hours;
    uint256 public constant FEE_GAS = 4_500_000;
    uint256 public constant FEE_CAP = 0.01 ether;
    uint256 public constant FEE_UNITS_MAX = 0x7fffffff;
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    address constant GOV = address(0x60F);
    address constant DELEGATED = address(0xDE1E6A7ED);
    address constant NO_CODE = address(0x70C0DE);

    /// What the chain under test was deployed with (the test's own arguments, not read back from the chain).
    uint256 public immutable FORCE_DELAY;
    uint256 public immutable WINDOW;
    uint256 public immutable MIN_LEN;
    uint256 public immutable FEE_FLOOR;

    TacitBlocksV2 public chain;
    FVVerifier public v0;
    FVVerifier public v1;
    FVToken public tac;
    FVToken public dai;
    FVToken public wst;
    FVHasher public hasher;
    FVReenterer public re;
    address[] public actors;
    FVBurner public burner;
    uint256 public time;

    /// The first property seen broken, and a note on where.
    bytes32 public broken;
    string public why;

    struct Dep {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint256 madeAt;
        bool live;
        /// The queue entry (+1) the deposit's depositor last queued to take it in (0 for none).
        uint256 forced;
    }

    Dep[] public deps;
    uint256 public counter;

    /// One queue entry as the model keeps it: when it was posted, the escrow it carries (value units), its lag, who posted it, and
    /// the hash of its payload.
    struct Entry {
        uint256 posted;
        uint256 fee;
        uint256 lag;
        address by;
        bytes32 hash;
    }

    Entry[] internal q;
    /// The queue's running hash before entry i (qh[0] is zero), from the entries' payload hashes.
    bytes32[] internal qh;
    uint256 public gLastLanded;
    uint256 public gLastSkipped;
    uint256 public gSkipRun;
    uint256 public gRunFrom;
    uint256 public gExodusNotes;
    address public gSuccessor;
    bytes32[] internal roots;

    // ── ghosts ──
    uint8 public everDisabled;
    mapping(uint8 => uint256) public scheduledAt;
    bool public switched;
    uint256 public switchSupply;
    uint256 public oldTacAtSwitch;
    bool public everFrozen;
    bool public poolMatched;
    /// Each asset's pool and shares as the last landing's words 13 and 14 named them, or the frozen state's bytes: kept here from
    /// what was sent, never read back from the chain, so a chain that stores or reads them wrong is caught.
    uint64[4] internal mPool;
    uint64[4] internal mShares;
    uint256[4] public heldAtFreeze;
    uint256[4] public inChainAtFreeze;
    uint256[4] public paidOut;
    bytes public sBytes;
    mapping(bytes32 => uint256) public minRevealed;
    uint256 public lands;
    uint256 public forgedLands;
    uint256 public skipLands;
    uint256 public freezes;
    uint256 public exits;
    uint256 public binds;
    uint256 public withdraws;
    uint256 public reclaims;
    uint256 public drops;
    uint256 public escapes;
    uint256 public capChecks;
    uint256 public livenessChecks;
    uint256 public openDayChecks;
    uint256 public backlogChecks;
    mapping(bytes4 => uint256) public landFails;
    bytes4[] public failKinds;

    function failKindCount() external view returns (uint256) {
        return failKinds.length;
    }

    constructor(
        TacitBlocksV2 c,
        FVVerifier a,
        FVVerifier b,
        FVToken t,
        FVToken d,
        FVToken w,
        FVHasher h,
        FVReenterer r,
        uint256 t0,
        uint256 forceDelay,
        uint256 window,
        uint256 minLen,
        uint256 feeFloor
    ) {
        (chain, v0, v1, tac, dai, wst, hasher, re, time) = (c, a, b, t, d, w, h, r, t0);
        (FORCE_DELAY, WINDOW, MIN_LEN, FEE_FLOOR) = (forceDelay, window, minLen, feeFloor);
        for (uint256 i = 1; i <= 4; ++i) {
            actors.push(address(uint160(0xAC70 + i)));
        }
        actors.push(address(r));
        burner = new FVBurner();
        actors.push(address(burner));
        qh.push(bytes32(0));
        gLastLanded = t0; // the chain's deployment time
        // an account whose code is an EIP-7702 delegation: a successor the chain refuses
        vm.etch(DELEGATED, abi.encodePacked(hex"ef0100", address(a)));
    }

    function _break(bytes32 p, string memory w) internal {
        if (broken == 0) (broken, why) = (p, w);
    }

    // ── the model: the queue, the pass-over run and the freeze's rule ──

    function qLen() external view returns (uint256) {
        return q.length;
    }

    function qEntry(uint256 i) external view returns (Entry memory) {
        return q[i];
    }

    function qHash(uint256 i) external view returns (bytes32) {
        return qh[i];
    }

    /// The least escrow `force` asks at a base fee: FEE_GAS of it rounded up to a value unit, at most FEE_CAP and at least the floor.
    function mFee(uint256 basefee) public view returns (uint256 fee) {
        fee = (basefee * FEE_GAS + UNIT - 1) / UNIT * UNIT;
        if (fee > FEE_CAP) fee = FEE_CAP;
        if (fee < FEE_FLOOR) fee = FEE_FLOOR;
    }

    /// The lag a queue entry posted now would get: the time the entries ahead of it still need at one every SERVICE_TIME, the lesser of
    /// what the previous entry's lag leaves and the entries unread ahead of it, at most MAX_LAG.
    function mLag() public view returns (uint256 lag) {
        uint256 i = q.length;
        if (i == 0) return 0;
        uint256 due = q[i - 1].posted + q[i - 1].lag + SERVICE_TIME;
        if (due <= time) return 0;
        lag = due - time;
        uint256 ahead = (i - chain.queueDone()) * SERVICE_TIME;
        if (lag > ahead) lag = ahead;
        if (lag > MAX_LAG) lag = MAX_LAG;
    }

    /// The blocks in the pass-over run the first unread entry continues: none once it fell overdue EXODUS_AFTER or more after the last
    /// pass-over landed.
    function mSkipRun() public view returns (uint256) {
        uint256 qd = chain.queueDone();
        if (qd < q.length && q[qd].posted + FORCE_DELAY < gLastSkipped + EXODUS_AFTER) return gSkipRun;
        return 0;
    }

    function mSkipWait() public view returns (uint256) {
        return SKIP_AFTER << mSkipRun();
    }

    /// Whether `freeze` is allowed now on entry `i` (the oldest unread entry if `i` is behind it): the entry has been overdue for
    /// EXODUS_AFTER, and one of: its lag has passed too; nothing landed for STUCK_AFTER; a pass-over run began before it was posted
    /// (every entry queued before the run read) and it fell overdue within EXODUS_AFTER of the last pass-over.
    function mDue(uint256 i) public view returns (bool) {
        uint256 qd = chain.queueDone();
        if (i < qd) i = qd;
        if (i >= q.length) return false;
        uint256 late = q[i].posted + FORCE_DELAY;
        if (time < late + EXODUS_AFTER) return false;
        if (time >= late + EXODUS_AFTER + q[i].lag) return true;
        if (time >= gLastLanded + STUCK_AFTER) return true;
        return gSkipRun != 0 && qd >= gRunFrom && late < gLastSkipped + EXODUS_AFTER;
    }

    /// Whether the first verifier may be dropped: retired, nothing landed for a day past `skipWait`, and the first unread entry
    /// overdue for all of it.
    function mStuck() public view returns (bool) {
        uint256 qd = chain.queueDone();
        if (gSuccessor == address(0) || qd >= q.length) return false;
        uint256 wait = mSkipWait() + (STUCK_AFTER - SKIP_AFTER);
        return time >= gLastLanded + wait && time >= q[qd].posted + FORCE_DELAY + wait;
    }

    /// Whether a queued entry has waited FORCE_DELAY + WINDOW, a day past the last pass-over: then anyone may land a block that reaches it.
    function mBacklogged() public view returns (bool) {
        uint256 qd = chain.queueDone();
        return qd < q.length && time >= gLastSkipped + 1 days && time >= q[qd].posted + FORCE_DELAY + WINDOW;
    }

    /// The value units the pending deposits of an asset hold, from the deposits the handler made and no block took or reclaim returned.
    function mPendingIn(uint256 a) public view returns (uint256 n) {
        for (uint256 i; i < deps.length; ++i) {
            if (deps[i].live && uint256(deps[i].asset) == a + 1) n += deps[i].amount;
        }
    }

    /// The escrow (value units) of the entries from `queueDone` on, which no block has taken (the freeze returns it).
    function mPendingFees() public view returns (uint256 n) {
        for (uint256 i = chain.queueDone(); i < q.length; ++i) {
            n += q[i].fee;
        }
    }

    function depCount() external view returns (uint256) {
        return deps.length;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function token(uint256 a) public view returns (address) {
        return a == 0 ? address(0) : a == 1 ? chain.tacToken() : a == 2 ? address(dai) : address(wst);
    }

    function bal(address t, address who) public view returns (uint256) {
        return t == address(0) ? who.balance : FVToken(t).balanceOf(who);
    }

    function deadEnds() public view returns (address[6] memory) {
        return [address(chain), address(tac), chain.tacToken(), chain.SWITCHED_TAC(), address(dai), address(wst)];
    }

    function _isDead(address to) internal view returns (bool) {
        address[6] memory d = deadEnds();
        for (uint256 i; i < 6; ++i) {
            if (to == d[i]) return true;
        }
        return false;
    }

    function _capIn(bytes32 packed, uint256 a) internal pure returns (uint256) {
        return uint64(uint256(packed) >> (64 * (3 - a)));
    }

    function _virtual(uint256 a) internal pure returns (uint256) {
        return a == 0 || a == 3 ? 1e5 : 1e8;
    }

    // ── deposits ──

    function deposit(uint256 who, uint256 assetN, uint256 amount, uint256 shareSlack, uint256 refundKind) external {
        uint256 a = assetN % 4;
        if (a == 1 && switched) return; // nothing mints the switched TAC
        address actor = actors[who % 4];
        address refund = refundKind % 7 == 0 ? address(re) : refundKind % 7 == 1 ? deadEnds()[(refundKind / 7) % 6] : actors[refundKind % 4];
        amount = bound(amount, 1, 1e9);
        // one time in nine, a deposit still pending is made again (its record and refund address): refused, whoever pays and at any rate
        Dep memory again;
        if (refundKind % 9 == 4 && deps.length > 0) again = deps[(refundKind / 9) % deps.length];
        bool repeat = again.live;
        if (repeat) {
            a = uint256(again.asset) - 1;
            amount = again.amount;
            refund = again.refund;
            if (a == 1 && switched) return;
        }
        (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
        uint256 most = amount * (uint256(s) + _virtual(a)) / (uint256(p) + _virtual(a));
        uint256 shares = most - (most > 0 ? shareSlack % (most > 3 ? 3 : most) : 0);
        if (shareSlack % 13 == 0) shares = most + 1; // stale
        if (shares == 0) shares = 1;
        bytes32 body = keccak256(abi.encode("d", counter++)) & ~BODY_TOP_BITS;
        if (repeat) (shares, body) = (again.shares, again.body);
        uint256 base = amount * UNIT;
        // the token's address is read from the chain (an external call that would take a prank meant for the approval)
        address tk = token(a);
        if (a == 0) vm.deal(actor, actor.balance + base);
        else {
            FVToken(tk).mint(actor, base);
            vm.prank(actor);
            FVToken(tk).approve(address(chain), base);
        }
        // a deposit goes through unless the chain is frozen or retired, a deposit of the same record and refund address is pending, the
        // refund address is a dead end, the shares are stale at the rate the last block left (or past u64), or the pool (with the
        // deposits pending) would pass u64 or the cap
        bool expectOk = !everFrozen && gSuccessor == address(0) && !repeat && !_isDead(refund) && shares <= U64
            && amount * (uint256(s) + _virtual(a)) >= shares * (uint256(p) + _virtual(a))
            && chain.inChain(bytes32(a + 1)) + mPendingIn(a) + amount <= U64 && chain.inChain(bytes32(a + 1)) + amount <= _capIn(chain.caps(), a);
        vm.prank(actor);
        try chain.deposit{value: a == 0 ? base : 0}(bytes32(a + 1), shares, amount, body, refund) {
            if (!expectOk) _break("C6", "a deposit went in that the rules refuse");
            if (_isDead(refund)) _break("C12", "deposit kept for a dead end");
            deps.push(Dep(bytes32(a + 1), shares, amount, body, refund, time, true, 0));
        } catch (bytes memory err) {
            if (expectOk) _break("C6", string.concat("a valid deposit was refused: ", vm.toString(bytes4(err))));
        }
    }

    function reclaim(uint256 i, uint256 callerN) external {
        if (deps.length == 0) return;
        Dep storage d = deps[i % deps.length];
        uint256 a = uint256(d.asset) - 1;
        address t = token(a);
        uint256 before = bal(t, d.refund);
        bool early = time < d.madeAt + RECLAIM_AFTER && !chain.stale(d.asset, d.shares, d.amount) && !_pastCaps(a, _costNow(a, d.shares));
        // an entry its depositor queued to take the deposit in, which no block has reached, holds it (until the freeze)
        bool ahead = d.forced > chain.queueDone();
        bool allowed = d.live && (everFrozen || (!early && !ahead));
        vm.prank(actors[callerN % actors.length]);
        try chain.reclaim(d.asset, d.shares, d.amount, d.body, d.refund) {
            ++reclaims;
            if (!d.live) _break("C6", "a deposit went back twice, or after a block took it in");
            if (early && !everFrozen) _break("C6", "reclaimed before RECLAIM_AFTER while a block could take it");
            if (ahead && !everFrozen) _break("C6", "reclaimed while the entry queued to take it in was still ahead of the chain");
            if (bal(t, d.refund) - before != d.amount * UNIT && d.refund != address(re)) _break("C6", "reclaim paid other than the deposit");
            d.live = false;
        } catch {
            if (allowed) _break("C6", "a deposit that may go back was refused");
        }
    }

    /// What `shares` cost at the pool counts the chain holds now: what landing takes in for a deposit (L-01).
    function _costNow(uint256 a, uint256 shares) internal view returns (uint256) {
        (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
        uint256 v = _virtual(a);
        return (shares * (uint256(p) + v) + uint256(s) + v - 1) / (uint256(s) + v);
    }

    function _pastCaps(uint256 a, uint256 amount) internal view returns (bool) {
        uint256 held = chain.inChain(bytes32(a + 1)) + amount;
        return held > _capIn(chain.caps(), a) && (time >= uint256(chain.capsFrom()) + 1 hours || held > _capIn(chain.capsBefore(), a));
    }

    // ── the queue ──

    /// `forcedAt`'s slot in the chain's storage layout, read back to check how an entry is packed.
    uint256 constant FORCED_AT_SLOT = 7;
    uint256 public forces;
    uint256 public refunds;

    /// Posts a queue entry the caller shapes: flags (some the chain refuses), asset, anchor (zero, a landed root, an unknown one), size
    /// (at, above or under the least), whether it takes a deposit in (the depositor's or another's, one already queued or not) and
    /// the escrow (at the day's least, above it, under it, off a value unit, past 31 bits). The model says whether the chain must take
    /// it; the chain is held to that either way.
    function force(uint256 kind, uint256 i, uint256 who, uint256 len) external {
        uint256 flags = kind % 5; // 4 is a flag bit the chain refuses
        address caller = actors[who % actors.length];
        bytes32 asset = bytes32((kind >> 3) % 6); // 0 and 5 are no asset
        uint256 anchorMode = (kind >> 8) % 6;
        bytes32 anchor = anchorMode == 4 && roots.length > 0 ? roots[(kind >> 12) % roots.length] : anchorMode == 5 ? keccak256("not a landed root") : bytes32(0);
        uint256 least = MIN_LEN > 65 ? MIN_LEN : 65;
        uint256 size = least + len % 60;
        if ((kind >> 20) % 11 == 1) size = len % least; // under the least: refused
        bytes memory payload;
        uint256 depIdx = type(uint256).max;
        bool depOk = true;
        if (flags & 1 != 0) {
            // bit 0: the entry takes a deposit in, named by its record; found by the record and the caller as its refund address
            if (deps.length > 0) {
                depIdx = i % deps.length;
                Dep storage d = deps[depIdx];
                asset = flags & 2 != 0 ? asset : d.asset;
                if (kind % 4 != 0) caller = d.refund;
                payload = bytes.concat(anchor, asset, bytes1(uint8(flags)), bytes8(uint64(d.shares)), bytes8(uint64(d.amount)), d.body);
                depOk = d.live && caller == d.refund && d.forced <= chain.queueDone() && asset == d.asset;
            } else {
                payload = bytes.concat(anchor, asset, bytes1(uint8(flags)), new bytes(48));
                depOk = false;
            }
            if (payload.length < size) payload = bytes.concat(payload, new bytes(size - payload.length));
            if ((kind >> 20) % 11 == 1 && size < payload.length) {
                // under the least: cut the payload short
                assembly {
                    mstore(payload, size)
                }
            }
        } else {
            payload = bytes.concat(anchor, asset, bytes1(uint8(flags)));
            if (payload.length < size) payload = bytes.concat(payload, new bytes(size - payload.length));
            else if (size < payload.length) {
                assembly {
                    mstore(payload, size)
                }
            }
        }
        // the escrow `force` asks: the least of the day (the base fee moves from the floor up past the cap), at it or above it
        vm.fee((len % 6) * 0.5 gwei);
        uint256 need = mFee(block.basefee);
        uint256 mode = (kind >> 16) % 8;
        uint256 value = need;
        if (mode == 3) value = need + (len % 4) * UNIT;
        else if (mode == 4) value = need >= UNIT ? need - UNIT : 0; // under the least
        else if (mode == 5) value = need + 1; // off a value unit
        else if (mode == 6) value = (FEE_UNITS_MAX + 1) * UNIT; // past 31 bits of units
        bool anchorOk = anchor == bytes32(0) || _known(anchor);
        bool lenOk = payload.length >= 65 && payload.length >= MIN_LEN && payload.length <= MAX_FORCED_LEN;
        bool flagsOk = flags <= 3 && (flags & 2 == 0 || (asset != bytes32(0) && uint256(asset) <= 4));
        bool valueOk = value >= need && value % UNIT == 0 && value / UNIT <= FEE_UNITS_MAX;
        // a deposit's record needs the header and the deposit's bytes
        if (flags & 1 != 0 && payload.length < 113) depOk = false;
        if (chain.forceFeeNow() != need) _break("C5", "forceFeeNow is not the stated formula");
        _force(caller, payload, value, !everFrozen && anchorOk && lenOk && flagsOk && valueOk && depOk, depIdx);
    }

    function _known(bytes32 root) internal view returns (bool) {
        for (uint256 k; k < roots.length; ++k) {
            if (roots[k] == root) return true;
        }
        return false;
    }

    /// Posts `payload` for `caller` with `value` and holds the chain to the model: it takes the entry exactly when `expectOk`, and
    /// books it as the model does (time, escrow, poster, lag, hash chain, escrow total).
    function _force(address caller, bytes memory payload, uint256 value, bool expectOk, uint256 depIdx) internal {
        uint256 idx = q.length;
        uint256 lag = mLag();
        uint256 escrowBefore = chain.forcedEscrow();
        uint256 balBefore = address(chain).balance;
        vm.deal(caller, caller.balance + value);
        vm.prank(caller);
        try chain.force{value: value}(payload) {
            ++forces;
            if (!expectOk) _break("C5", "force took an entry the rules refuse");
            bytes32 ph = sha256(payload);
            q.push(Entry(time, value / UNIT, lag, caller, ph));
            qh.push(sha256(abi.encodePacked("tacit-v2-queue", qh[idx], ph)));
            if (depIdx != type(uint256).max && payload.length >= 65 && uint8(payload[64]) & 1 != 0) deps[depIdx].forced = idx + 1;
            Entry storage e = q[idx];
            if (chain.queued() != idx + 1) _break("C5", "queued did not move by one");
            if (chain.queuedAt(idx) != e.posted || chain.forcedFee(idx) != e.fee || chain.forcedBy(idx) != e.by) _break("C5", "an entry is not kept as it was posted");
            if (chain.queueHash(idx + 1) != qh[idx + 1]) _break("C5", "the queue's hash is not the chain of the entries' payload hashes");
            // the packed word: time, escrow, lag and poster, and nothing else
            bytes32 want = bytes32(e.posted | (e.fee << 40) | (e.lag << 71) | (uint256(uint160(e.by)) << 96));
            if (vm.load(address(chain), keccak256(abi.encode(idx, FORCED_AT_SLOT))) != want) _break("C5", "an entry's word is not time, escrow, lag and poster");
            if (chain.forcedEscrow() != escrowBefore + e.fee || address(chain).balance != balBefore + value) _break("C1", "the escrow was not booked and held as paid");
        } catch (bytes memory err) {
            if (expectOk) _break("C5", string.concat("force refused a valid entry: ", vm.toString(bytes4(err))));
        }
    }

    /// After the freeze, an entry no block took gives its escrow back to whoever posted it (credited, then `withdraw` pays it), once.
    function refundForcedEntry(uint256 iSeed) external {
        uint256 n = q.length;
        uint256 i = iSeed % (n + 1); // one past the end now and then
        bool should = everFrozen && i >= chain.queueDone() && i < n && q[i].fee != 0;
        uint256 fee = i < n ? q[i].fee : 0;
        address poster = i < n ? q[i].by : address(0);
        bytes32 eth = bytes32(uint256(1));
        uint256 owedBefore = chain.owed(eth, poster);
        uint256 totalBefore = chain.totalOwed(eth);
        uint256 escrowBefore = chain.forcedEscrow();
        try chain.refundForced(i) {
            ++refunds;
            if (!should) _break("C1", "refundForced credited an entry it must refuse");
            else {
                if (chain.owed(eth, poster) - owedBefore != fee * UNIT || chain.totalOwed(eth) - totalBefore != fee * UNIT) _break("C1", "refundForced credited other than the entry's escrow to its poster");
                if (escrowBefore - chain.forcedEscrow() != fee || chain.forcedFee(i) != 0) _break("C1", "refundForced left the escrow booked");
                q[i].fee = 0;
            }
        } catch {
            if (should) _break("C1", "refundForced refused an entry no block took after the freeze");
        }
    }

    function _post(address who) internal {
        uint256 least = MIN_LEN > 65 ? MIN_LEN : 65;
        _force(who, new bytes(least), mFee(block.basefee), !everFrozen, type(uint256).max);
    }

    // ── landing: every word, list and verifier answer is the caller's ──

    struct LandArgs {
        uint256 accept; // bit 0: v0 accepts, bit 1: v1 accepts (mostly both)
        uint256 pinMode; // verifiers answer only for these exact values, or for others
        uint256 back;
        uint256 reach;
        uint256 skip;
        uint256 takes;
        uint256 exitSeed;
        uint256 migSeed;
        uint256 poolMode;
        uint256 sharesSeed;
        uint256 stateMode;
        uint256 spoil;
        uint256 nfSeed; // how many nullifier keys the block publishes (none, mostly)
    }

    struct Pre {
        uint256 queueDone;
        uint256 queued;
        uint256 lastLanded;
        uint256 lastTime;
        uint256 wait;
        uint256 run;
        uint256 disabled;
        uint256 dropping;
        uint256 height;
        uint256 escrow;
        bool acc0;
        bool acc1;
        uint256[4] inChain;
    }

    struct Blk {
        uint256 t;
        uint256 done;
        uint256 skip;
        address feeTo;
        bytes deposits;
        address[] refunds;
        uint256[] taken;
        bytes exits;
        bytes totals;
        uint256[4] pool;
        uint256[4] shares;
        uint256[4] depIn;
        bytes32 w1;
        bytes32 caps;
        bytes32[] nfs;
    }

    function land(LandArgs memory x) external {
        Pre memory pre = _pre(x);
        Blk memory b = _block(x, pre);
        bytes memory pv = _words(b, x);
        TacitBlocksV2.Lists memory l;
        l.deposits = b.deposits;
        l.refunds = b.refunds;
        l.exits = b.exits;
        l.migrationTotals = b.totals;
        l.nullifiers = b.nfs;
        if (chain.skipWait() != pre.wait) _break("C5", "skipWait is not the pass-over run's wait");
        // the verifiers' answers
        bool pinned = x.pinMode % 4 == 1;
        bytes32 want = x.pinMode % 8 == 5 ? keccak256("other values") : keccak256(pv);
        v0.set(pre.acc0, pinned, want);
        v1.set(pre.acc1, pinned, want);
        bool ok0 = pre.acc0 && (!pinned || want == keccak256(pv));
        bool ok1 = pre.acc1 && (!pinned || want == keccak256(pv));
        Snap memory books0 = _snap();
        uint256 burnerBefore = address(burner).balance;
        // whom the escrow of the entries the block takes is paid: the address it names beside its time, or the lander
        address payee = b.feeTo == address(0) ? address(this) : b.feeTo;
        uint256 payeeBefore = payee.balance + chain.owed(bytes32(uint256(1)), payee);
        try chain.land(pv, new bytes[](2), l) {
            ++lands;
            if (b.nfs.length > MAX_SPENDS) _break("C3", "a block past MAX_SPENDS keys landed");
            if (x.poolMode % 8 == 1 || x.poolMode % 8 == 2 || x.stateMode % 3 == 1) ++forgedLands;
            if (b.skip != 0) ++skipLands;
            for (uint256 a; a < 4; ++a) {
                mPool[a] = uint64(b.pool[a]);
                mShares[a] = uint64(b.shares[a]);
            }
            _checkPools("C1", "pools not as the landed block named them");
            _conserved(books0, _snap());
            if (address(burner).balance != burnerBefore) _break("C12", "a push reached a receiver that needs more than PUSH_GAS");
            roots.push(chain.noteRoot());
            _afterLand(pre, b, ok0, ok1, payee, payeeBefore);
        } catch (bytes memory err) {
            bytes4 e = bytes4(err);
            ++landFails[e];
            if (landFails[e] == 1) failKinds.push(e);
            // the key list is held to MAX_SPENDS before anything else but the freeze and the turn (no leader here) and the proofs' count
            if (b.nfs.length > MAX_SPENDS && !everFrozen && e != TacitBlocksV2.TooManySpends.selector) _break("C3", "a block past MAX_SPENDS keys was refused for another reason");
            if (b.nfs.length <= MAX_SPENDS && e == TacitBlocksV2.TooManySpends.selector) _break("C3", "a block within MAX_SPENDS keys was refused for its size");
        }
    }

    function _pre(LandArgs memory x) internal view returns (Pre memory pre) {
        pre.queueDone = chain.queueDone();
        pre.queued = chain.queued();
        pre.lastLanded = chain.lastLanded();
        pre.lastTime = chain.lastTime();
        pre.wait = mSkipWait();
        pre.run = mSkipRun();
        pre.disabled = chain.disabled();
        pre.dropping = chain.dropping();
        pre.height = chain.height();
        pre.escrow = chain.forcedEscrow();
        pre.acc0 = x.accept % 16 != 1 && x.accept % 16 != 3;
        pre.acc1 = x.accept % 16 != 2 && x.accept % 16 != 3;
        for (uint256 a; a < 4; ++a) {
            pre.inChain[a] = chain.inChain(bytes32(a + 1));
        }
    }

    function _block(LandArgs memory x, Pre memory pre) internal view returns (Blk memory b) {
        uint256 lo = time > 1 hours && time - 1 hours > pre.lastTime ? time - 1 hours : pre.lastTime;
        if (lo > time) lo = time;
        b.t = lo + x.back % (time - lo + 1);
        if (x.spoil % 32 == 1) b.t = time + 1;
        if (x.spoil % 32 == 2 && pre.lastTime > 0) b.t = pre.lastTime - 1;
        b.feeTo = x.spoil % 32 == 3 ? deadEnds()[(x.spoil / 16) % 6] : x.spoil % 32 == 7 ? address(0) : actors[x.spoil % actors.length];
        // the keys the block publishes: none, mostly, and sometimes more than MAX_SPENDS
        b.nfs = new bytes32[](x.nfSeed % 16 == 0 ? (x.nfSeed / 16) % 52 : 0);
        for (uint256 k; k < b.nfs.length; ++k) {
            b.nfs[k] = keccak256(abi.encode("nf", lands, k, x.nfSeed));
        }
        b.done = pre.queued;
        if (x.reach % 3 == 0) b.done = pre.queueDone + x.reach % (pre.queued - pre.queueDone + 1);
        b.skip = x.skip % 5 == 0 ? (x.skip / 5) % 4 : 0;
        if (b.skip > b.done - pre.queueDone && x.skip % 7 != 0) b.skip = b.done - pre.queueDone;
        b.caps = x.spoil % 32 == 4 ? bytes32(x.spoil) : chain.capsAt(b.t);
        // a copy: memory arrays assign by reference, and `pre` must keep the books before the block
        for (uint256 a; a < 4; ++a) {
            b.pool[a] = pre.inChain[a];
        }
        // deposits: any pending ones, under the refund kept or another
        b.taken = new uint256[](deps.length < 8 ? deps.length : 8);
        uint256 n;
        for (uint256 k; k < b.taken.length; ++k) {
            uint256 j = (x.takes % deps.length + k) % deps.length;
            if ((x.takes >> (8 + k)) & 1 == 0) continue;
            if (!deps[j].live && x.takes % 5 != 0) continue;
            b.taken[n++] = j;
        }
        b.refunds = new address[](n);
        for (uint256 k; k < n; ++k) {
            Dep storage d = deps[b.taken[k]];
            b.deposits = bytes.concat(b.deposits, abi.encode(d.asset, d.shares, d.body, d.amount));
            b.refunds[k] = x.takes % 11 == 0 ? actors[k % actors.length] : d.refund;
            b.pool[uint256(d.asset) - 1] += d.amount;
            b.depIn[uint256(d.asset) - 1] += d.amount;
        }
        assembly {
            mstore(mload(add(b, 0xc0)), n) // b.taken.length = n
        }
        // exits and moves: any asset, any amount (sometimes past the pool), any address
        for (uint256 k; k < x.exitSeed % 5; ++k) {
            uint256 r = uint256(keccak256(abi.encode(x.exitSeed, k)));
            uint256 a = r % 4;
            uint256 out = (r >> 8) % 16 == 0 ? b.pool[a] + 1 + (r >> 16) % 3 : (r >> 16) % (b.pool[a] + 1);
            address to = (r >> 80) % 5 == 0 ? deadEnds()[(r >> 90) % 6] : actors[(r >> 100) % actors.length];
            uint256 assetWord = (r >> 120) % 17 == 0 ? 9 : a + 1;
            if (out <= b.pool[a]) b.pool[a] -= out;
            b.exits = bytes.concat(b.exits, abi.encode(bytes32(assetWord), out, uint256(uint160(to))));
        }
        for (uint256 k; k < x.migSeed % 3; ++k) {
            uint256 r = uint256(keccak256(abi.encode(x.migSeed, k)));
            uint256 a = r % 4;
            uint256 out = (r >> 8) % 16 == 0 ? b.pool[a] + 1 : (r >> 16) % (b.pool[a] + 1);
            address to = actors[(r >> 100) % actors.length];
            if (out <= b.pool[a]) b.pool[a] -= out;
            b.totals = bytes.concat(b.totals, abi.encode(uint256(uint160(to)), bytes32(a + 1), out));
        }
        for (uint256 a; a < 4; ++a) {
            uint256 r = uint256(keccak256(abi.encode(x.sharesSeed, a)));
            b.shares[a] = r % 3 == 0 ? r % (U64 + 1) : b.pool[a];
            if (x.poolMode % 8 == 1 && (x.poolMode >> (3 + a)) & 1 == 1) b.pool[a] = uint64(r >> 64);
            // a pool that leaves out what the block paid out
            if (x.poolMode % 8 == 2) b.pool[a] = pre.inChain[a] + b.depIn[a];
        }
    }

    function _words(Blk memory b, LandArgs memory x) internal returns (bytes memory) {
        bytes32[18] memory w;
        w[0] = x.spoil % 32 == 5 ? bytes32(x.spoil) : chain.state();
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode("root", x.stateMode, lands));
        if (x.stateMode % 3 == 1) {
            // a state whose bytes the freeze will read: any note root and count, any nullifier root, any pools and shares
            bytes memory s = new bytes(2264);
            bytes32 r = keccak256(abi.encode("s", x.stateMode));
            uint64 notes = uint64(1 + x.stateMode % 1000);
            uint256 pools;
            assembly {
                mstore(add(s, 32), r)
                mstore(add(s, 64), shl(192, notes))
                mstore(add(s, add(32, 1064)), not(r))
                mstore(add(s, add(32, 1096)), shl(192, notes))
            }
            for (uint256 a; a < 4; ++a) {
                uint256 p = (x.stateMode >> (8 + a)) & 1 == 1 ? uint64(uint256(keccak256(abi.encode(r, a)))) % 1e9 : b.pool[a];
                uint256 sh = (x.stateMode >> (12 + a)) & 1 == 1 ? uint64(uint256(keccak256(abi.encode(r, a, 1)))) : b.shares[a];
                pools = (p << 64) | uint64(sh);
                uint256 off = 32 + 2200 + 16 * a;
                assembly {
                    mstore(add(s, off), shl(128, pools))
                }
            }
            sBytes = s;
            w[1] = sha256(abi.encodePacked("tacit-v2-state", s));
        } else {
            w[1] = keccak256(abi.encode("state", x.stateMode, lands));
        }
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, b.nfs.length, abi.encodePacked(b.nfs));
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, b.deposits.length / 128, b.deposits);
        w[8] = _lh(5, b.exits.length / 96, b.exits);
        w[9] = x.spoil % 32 == 6 ? bytes32(0) : SPEND_VK;
        w[10] = bytes32(b.done);
        w[11] = chain.queueHash(b.done);
        w[12] = bytes32((b.skip << 224) | (uint256(uint160(b.feeTo)) << 64) | b.t);
        w[13] = bytes32((b.pool[0] << 192) | (uint256(uint64(b.shares[0])) << 128) | (b.pool[1] << 64) | uint64(b.shares[1]));
        w[14] = bytes32((b.pool[2] << 192) | (uint256(uint64(b.shares[2])) << 128) | (b.pool[3] << 64) | uint64(b.shares[3]));
        w[15] = _lh(6, 0, "");
        w[16] = _lh(7, b.totals.length / 96, b.totals);
        w[17] = b.caps;
        return abi.encode(w);
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    /// The escrow of the entries blocks passed over, which stays in the chain (in value units).
    uint256 public keptUnits;

    function _afterLand(Pre memory pre, Blk memory b, bool ok0, bool ok1, address payee, uint256 payeeBefore) internal {
        // C3: a landing needs every verifier not dropped to accept these public values
        if ((pre.disabled & 1 == 0 && !ok0) || (pre.disabled & 2 == 0 && !ok1)) _break("C3", "landed without every verifier's yes");
        // C12: the tips never go to this contract or a token it holds
        if (b.feeTo != address(0) && _isDead(b.feeTo)) _break("C12", "a block that tips a dead end landed");
        // the books the block left: where the queue stands, the clock, its time and its height
        if (chain.queueDone() != b.done || chain.lastLanded() != time || chain.lastTime() != b.t || chain.height() != pre.height + 1) {
            _break("C5", "a landing left the queue, the clock or the height other than as the block named");
        }
        // C5: time, the queue and the escape rule
        if (b.t > time || time > b.t + TIME_WINDOW || b.t < pre.lastTime) _break("C5", "block time outside its window or back in time");
        uint256 judged = time > b.t + OVERDUE_SLACK ? time - OVERDUE_SLACK : b.t;
        // no entry is owed before `openUntil`, a day after the last pass-over landed
        bool open = time >= gLastSkipped + 1 days;
        if (open && b.done < pre.queued && judged >= q[b.done].posted + FORCE_DELAY && b.done - pre.queueDone - b.skip < MAX_FORCED) {
            _break("C5", "an overdue entry left unreached");
        }
        // in the leader's turn a block lands only past an entry that has waited FORCE_DELAY + WINDOW
        if (open && time < pre.lastLanded + WINDOW && pre.queueDone < pre.queued && time >= q[pre.queueDone].posted + FORCE_DELAY + WINDOW && b.done == pre.queueDone) {
            _break("C5", "a block that read nothing landed while an entry waited past FORCE_DELAY + WINDOW");
        }
        // the escrow of the entries passed over is paid to no one: it stays counted in the book. That of the entries taken is paid to
        // whom the block names, or the lander.
        uint256 taken;
        for (uint256 k = pre.queueDone; k < b.done; ++k) {
            if (k < pre.queueDone + b.skip) keptUnits += q[k].fee;
            else taken += q[k].fee;
        }
        if (pre.escrow - chain.forcedEscrow() != taken) _break("C1", "the escrow of the entries taken was not all released");
        if (payee.balance + chain.owed(bytes32(uint256(1)), payee) - payeeBefore < taken * UNIT) _break("C1", "the escrow of the entries taken did not reach the payee");
        if (b.skip != 0) {
            if (b.skip > b.done - pre.queueDone) _break("C5", "passed over more than it reached");
            if (b.t < pre.lastLanded + pre.wait || b.t < q[pre.queueDone].posted + FORCE_DELAY + pre.wait) _break("C5", "passed over before stuck for skipWait");
            if (b.t < q[pre.queueDone + b.skip - 1].posted + FORCE_DELAY) _break("C5", "passed over an entry not overdue");
            // the run the first unread entry continues: one more, at most MAX_SKIP_RUN; the first of a run marks where it began
            uint256 run = pre.run + 1;
            gSkipRun = run < MAX_SKIP_RUN ? run : MAX_SKIP_RUN;
            if (run == 1) gRunFrom = pre.queued;
            gLastSkipped = time;
        }
        gLastLanded = time;
        // a block landed: the chain is not stuck, so a scheduled drop of the first verifier lapses
        if (pre.dropping == 1 && chain.dropping() != 0) _break("C4", "a landing left a scheduled drop of the first verifier standing");
        // C2: deposits taken in only within the caps at the block's time
        for (uint256 a; a < 4; ++a) {
            if (b.depIn[a] != 0 && pre.inChain[a] + b.depIn[a] > _capIn(chain.capsAt(b.t), a)) _break("C2", "deposits past the cap at the block's time");
        }
        // C6: each deposit taken in once, never after a reclaim
        for (uint256 k; k < b.taken.length; ++k) {
            Dep storage d = deps[b.taken[k]];
            if (!d.live) _break("C6", "a deposit taken in twice or after a reclaim");
            d.live = false;
        }
    }

    // ── C2's exit side and C5's liveness: what-if checks, each run on a snapshot and undone ──

    /// A block that reaches every entry, takes nothing in and pays out `exitSeed`'s exits, with honest pools.
    function _plainBlock(uint256 exitSeed, uint256 skip) internal view returns (Blk memory b, LandArgs memory x) {
        x.exitSeed = exitSeed;
        x.reach = 1;
        x.accept = 0;
        Pre memory pre = _pre(x);
        x.takes = 0;
        x.skip = 0;
        b = _block(x, pre);
        b.t = time;
        b.feeTo = actors[0];
        b.done = pre.queued;
        b.skip = skip;
    }

    function _tryLand(Blk memory b, LandArgs memory x) internal returns (bool ok) {
        b.caps = chain.capsAt(b.t);
        bytes memory pv = _words(b, x);
        TacitBlocksV2.Lists memory l;
        l.exits = b.exits;
        l.migrationTotals = b.totals;
        v0.set(true, false, 0);
        v1.set(true, false, 0);
        try chain.land(pv, new bytes[](2), l) {
            ok = true;
        } catch {}
    }

    /// C2: no cap stops an exit, a move, a reclaim or a withdrawal: each goes through with every cap at zero if it goes through
    /// as the caps are.
    function capsNeverStopAWayOut(uint256 exitSeed, uint256 i, uint256 who) external {
        if (chain.frozen()) return;
        uint256 snap = vm.snapshotState();
        (Blk memory b, LandArgs memory x) = _plainBlock(exitSeed, 0);
        Dep memory d = deps.length == 0 ? Dep(bytes32(uint256(1)), 1, 1, 0, actors[0], 0, false, 0) : deps[i % deps.length];
        address to = actors[who % actors.length];
        bytes32 asset = bytes32(who % 4 + 1);
        bool[3] memory before;
        before[0] = _tryLand(b, x);
        vm.revertToState(snap);
        try chain.reclaim(d.asset, d.shares, d.amount, d.body, d.refund) {
            before[1] = true;
        } catch {}
        vm.revertToState(snap);
        try chain.withdraw(asset, to) {
            before[2] = true;
        } catch {}
        vm.revertToState(snap);
        vm.store(address(chain), bytes32(uint256(17)), 0);
        vm.store(address(chain), bytes32(uint256(18)), 0);
        uint256 zeroCaps = vm.snapshotState();
        // the verdicts are kept in memory: a state revert undoes the handler's storage too
        string memory bad;
        if (before[0] && !_tryLand(b, x)) bad = "a cap stopped a block's exits or moves";
        vm.revertToState(zeroCaps);
        if (before[1]) {
            try chain.reclaim(d.asset, d.shares, d.amount, d.body, d.refund) {}
            catch {
                bad = "a cap stopped a reclaim";
            }
        }
        vm.revertToState(zeroCaps);
        if (before[2]) {
            try chain.withdraw(asset, to) {}
            catch {
                bad = "a cap stopped a withdrawal";
            }
        }
        vm.revertToState(snap);
        if (bytes(bad).length != 0) _break("C2", bad);
        ++capChecks;
    }

    /// C5, bounded liveness: from any reachable state of a chain not frozen, anyone may land a block that reads every queued entry
    /// (outside the leader's window or while an entry is backlogged; the turns mock names no leader), and once the chain is stuck
    /// for `skipWait` a block that passes every overdue entry over lands too. So no entry is held out for good except by the
    /// escape rule, and the escape itself always works.
    function livenessHolds(uint256 exitSeed) external {
        if (chain.frozen()) return;
        uint256 snap = vm.snapshotState();
        (Blk memory b, LandArgs memory x) = _plainBlock(exitSeed % 5 == 0 ? exitSeed : 0, 0);
        bool ok = _tryLand(b, x);
        vm.revertToState(snap);
        if (!ok) _break("C5", "a block reading every queued entry was refused");
        uint256 qd = chain.queueDone();
        uint256 qn = q.length;
        uint256 wait = mSkipWait();
        if (qd < qn && time >= gLastLanded + wait && time >= q[qd].posted + FORCE_DELAY + wait) {
            uint256 over;
            while (qd + over < qn && q[qd + over].posted + FORCE_DELAY <= time) ++over;
            (b, x) = _plainBlock(0, over);
            ok = _tryLand(b, x);
            vm.revertToState(snap);
            if (!ok) _break("C5", "a stuck chain's block passing its overdue entries over was refused");
            ++escapes;
        }
        // no entry is owed in the open day after a pass-over, so a block that reads none lands (notes exit or move though an entry no
        // block can read is queued); and in the leader's turn, a block that reads none is refused while an entry has waited past
        // FORCE_DELAY + WINDOW
        if (qd < qn) {
            (b, x) = _plainBlock(0, 0);
            b.done = qd;
            if (time < chain.openUntil()) {
                ok = _tryLand(b, x);
                vm.revertToState(snap);
                if (!ok) _break("C5", "a block that read no entry was refused in the open day after a pass-over");
                ++openDayChecks;
            } else if (mBacklogged() && time < gLastLanded + WINDOW) {
                ok = _tryLand(b, x);
                vm.revertToState(snap);
                if (ok) _break("C5", "a block that read no entry landed while an entry waited past FORCE_DELAY + WINDOW");
                ++backlogChecks;
            }
        }
        ++livenessChecks;
    }

    // ── payouts ──

    function withdraw(uint256 who, uint256 assetN, uint256 caller) external {
        uint256 a = assetN % 4;
        address to = who % 8 == 7 ? deadEnds()[(who / 8) % 6] : actors[who % actors.length];
        address t = token(a);
        uint256 owed = chain.owed(bytes32(a + 1), to);
        uint256 before = bal(t, to);
        vm.prank(actors[caller % actors.length]);
        try chain.withdraw(bytes32(a + 1), to) {
            ++withdraws;
            if (_isDead(to)) _break("C12", "withdrew to a dead end");
            if (to != address(re) && bal(t, to) - before != owed) _break("C7", "withdraw paid other than owed");
            if (chain.owed(bytes32(a + 1), to) != 0) _break("C7", "owed left after withdraw");
        } catch {}
    }

    function donate(uint256 assetN, uint256 amount) external {
        uint256 a = assetN % 4;
        amount = bound(amount, 1, 1e24);
        if (a == 0) vm.deal(address(chain), address(chain).balance + amount);
        else if (a == 1 && switched) return;
        else FVToken(token(a)).mint(address(chain), amount);
    }

    /// The chain held up: an entry queued if none waits, then time enough to pass it over (`skipWait`) or to freeze.
    function stall(uint256 seed) external {
        if (chain.queueDone() == q.length) {
            _post(actors[seed % 4]);
        }
        time += seed % 2 == 0 ? mSkipWait() + FORCE_DELAY + 1 hours : 30 days + FORCE_DELAY + 1;
        vm.warp(time);
    }

    /// A burst of entries, more than MAX_FORCED, so a block may read MAX_FORCED and leave an overdue one unreached.
    function forceMany(uint256 n) external {
        n = 5 + n % 8;
        for (uint256 i; i < n; ++i) {
            _post(actors[i % 4]);
        }
    }

    /// A commitment, then the reveal delay and the binding's settling time.
    function commitAndWait(uint256 bk, uint256 nk, uint256 who) external {
        this.commit(bk, nk, who);
        time += 1 days + 1 hours + 1;
        vm.warp(time);
    }

    function landB(LandArgs memory x) external {
        this.land(x);
    }

    function warp(uint256 dt) external {
        dt = dt % 5 == 0 ? bound(dt, 1 days, 40 days) : bound(dt, 0, 2 hours);
        time += dt;
        vm.warp(time);
    }

    // ── governance: snapshots show it moves nothing ──

    struct Snap {
        uint256[5] chainBal;
        uint256[4] totalOwed;
        uint256[4] inChain;
        uint256[4] pendingIn;
        uint256 forced;
        bytes32 state;
        uint64 height;
    }

    function _snap() internal view returns (Snap memory s) {
        s.chainBal[0] = address(chain).balance;
        s.chainBal[1] = tac.balanceOf(address(chain));
        s.chainBal[2] = dai.balanceOf(address(chain));
        s.chainBal[3] = wst.balanceOf(address(chain));
        s.chainBal[4] = switched ? FVToken(chain.tacToken()).balanceOf(address(chain)) : 0;
        for (uint256 a; a < 4; ++a) {
            s.totalOwed[a] = chain.totalOwed(bytes32(a + 1));
            s.inChain[a] = chain.inChain(bytes32(a + 1));
            s.pendingIn[a] = chain.pendingIn(bytes32(a + 1));
        }
        s.forced = chain.forcedEscrow();
        s.state = chain.state();
        s.height = chain.height();
    }

    /// A landing creates and destroys no value: for each asset, what the books owe (the pool and the pending deposits, the
    /// credited balances, and for ETH the forced entries' escrow) moves by exactly what the chain's balance moves, whether a
    /// payout is pushed, credited (a refusing receiver, a dead end, a token that refuses) or kept as a pool.
    function _conserved(Snap memory p, Snap memory r) internal {
        for (uint256 a; a < 4; ++a) {
            uint256 i = (a == 1 && switched) ? 4 : a;
            uint256 bp = (p.inChain[a] + p.pendingIn[a]) * UNIT + p.totalOwed[a] + (a == 0 ? p.forced * UNIT : 0);
            uint256 bq = (r.inChain[a] + r.pendingIn[a]) * UNIT + r.totalOwed[a] + (a == 0 ? r.forced * UNIT : 0);
            if (bq + p.chainBal[i] != bp + r.chainBal[i]) _break("C1", "a landing moved the books other than as it moved the balance");
        }
    }

    function _same(Snap memory p, Snap memory r, bool tacSwitch) internal {
        for (uint256 i; i < 5; ++i) {
            if (tacSwitch && i == 4) continue;
            if (p.chainBal[i] != r.chainBal[i]) _break("C4", "a governance call moved an asset");
        }
        for (uint256 a; a < 4; ++a) {
            if (p.totalOwed[a] != r.totalOwed[a] || p.inChain[a] != r.inChain[a] || p.pendingIn[a] != r.pendingIn[a]) _break("C4", "a governance call moved the books");
        }
        if (p.state != r.state || p.height != r.height) _break("C3", "a governance call moved the state");
    }

    uint256 public gCapsFrom;

    function _enabled() internal view returns (uint256 n) {
        n = 2;
        if (everDisabled & 1 != 0) --n;
        if (everDisabled & 2 != 0) --n;
    }

    /// Governance's calls, from governance or from anyone: each goes through exactly when the model says it may, and moves no
    /// balance, pool, credit or state.
    function gov(uint256 which, uint256 arg, uint256 asWho) external {
        address caller = asWho % 6 == 0 ? actors[asWho % actors.length] : GOV;
        Snap memory p = _snap();
        uint256 op = which % 6;
        uint8 i = uint8(arg % 3);
        bool okCall;
        bool wasStuck = mStuck();
        uint8 dropping = chain.dropping();
        uint256 dropAt = chain.dropAt();
        // the supply a switch mints: the chain's TAC notes and credits (a switch waits until no TAC deposit is pending)
        uint256 supply = chain.inChain(bytes32(uint256(2))) * UNIT + chain.totalOwed(bytes32(uint256(2)));
        bool tacPending = mPendingIn(1) != 0;
        bool expect;
        if (op == 0) {
            expect = i < 2 && everDisabled & (1 << i) == 0 && _enabled() >= 2;
            vm.prank(caller);
            try chain.scheduleDrop(i) {
                okCall = true;
                scheduledAt[i] = time;
                if (chain.dropping() != i + 1 || chain.dropAt() != time + DROP_DELAY) _break("C4", "a scheduled drop is not recorded as named, DROP_DELAY out");
            } catch {}
        } else if (op == 1) {
            expect = true;
            vm.prank(caller);
            try chain.cancelDrop() {
                okCall = true;
                if (chain.dropping() != 0 || chain.dropAt() != 0) _break("C4", "a cancelled drop stands");
            } catch {}
        } else if (op == 2) {
            // anyone may call drop; it goes through once the time has come, within DROP_GRACE, with one verifier left, and for the
            // first verifier only while the chain is stuck
            bool due = dropping != 0 && time >= dropAt && time <= dropAt + DROP_GRACE && _enabled() >= 2 && (dropping != 1 || wasStuck);
            vm.prank(caller);
            try chain.drop() {
                ++drops;
                uint8 d = dropping - 1;
                if (!due) _break("C4", "a drop the rules refuse");
                if (time < dropAt || time < scheduledAt[d] + DROP_DELAY) _break("C4", "a drop before DROP_DELAY");
                if (d == 0 && (!wasStuck || gSuccessor == address(0))) _break("C4", "the first verifier dropped from a chain not stuck");
                everDisabled |= uint8(1 << d);
            } catch {
                if (due) _break("C4", "a drop that is due was refused");
            }
            _same(p, _snap(), false);
            return; // anyone may call drop
        } else if (op == 3) {
            // the successor: once, with code, no dead end for credits and no EIP-7702 delegation
            address[6] memory cand = [address(v0), address(re), NO_CODE, address(chain), address(tac), DELEGATED];
            address next = cand[arg % 6];
            expect = gSuccessor == address(0) && next != NO_CODE && next != DELEGATED && !_isDead(next);
            vm.prank(caller);
            try chain.retire(next) {
                okCall = true;
                gSuccessor = next;
                if (chain.successor() != next) _break("C4", "retire did not record the successor");
            } catch {}
        } else if (op == 4) {
            // once, while no TAC deposit is pending and before the freeze
            expect = !switched && !tacPending && !everFrozen;
            vm.prank(caller);
            try chain.switchTac() {
                okCall = true;
                if (switched) _break("C8", "TAC switched twice");
                if (tacPending) _break("C8", "TAC switched with a TAC deposit pending");
                if (everFrozen) _break("C8", "TAC switched after the freeze");
                switched = true;
                switchSupply = supply;
                oldTacAtSwitch = tac.balanceOf(address(chain));
                if (chain.tacToken() != chain.SWITCHED_TAC()) _break("C8", "the switched TAC is not at SWITCHED_TAC");
                if (FVToken(chain.tacToken()).balanceOf(address(chain)) != supply) _break("C8", "the switched supply is not what the chain owes in TAC");
            } catch {}
        } else {
            uint256[4] memory c;
            for (uint256 a; a < 4; ++a) {
                uint256 r = uint256(keccak256(abi.encode(arg, a)));
                c[a] = r % 8 == 0 ? type(uint256).max : r % 8 < 4 ? uint256(keccak256(abi.encode(arg, a, 1))) % 1e13 : uint256(keccak256(abi.encode(arg, a, 1))) % 1e30;
            }
            // at most once in any TIME_WINDOW
            expect = time == gCapsFrom || time > gCapsFrom + TIME_WINDOW;
            vm.prank(caller);
            try chain.setCaps(c) {
                okCall = true;
                gCapsFrom = time;
            } catch {}
        }
        if (okCall && caller != GOV) _break("C4", "a governance call from another address");
        if (caller == GOV && okCall != expect) _break("C4", okCall ? "a governance call the rules refuse" : "a governance call the rules allow was refused");
        _same(p, _snap(), op == 4);
    }

    // ── exodus ──

    /// A freeze on entry `iSeed` (behind the first unread entry, an unread one, or past the end), with the state's bytes or none:
    /// the chain freezes exactly when the model's rule is open and the bytes are the state's own, refuses with `NotStuck` when the rule
    /// is shut, and keeps the state's note root, count, nullifier root, pools and what it set aside for each asset as the model says.
    function freeze(uint256 mode, uint256 iSeed) external {
        uint256 i = iSeed % (q.length + 3);
        bool due = mDue(i);
        bytes memory s = mode % 4 == 0 ? new bytes(2264) : sBytes;
        bool good = s.length == 2264 && sha256(abi.encodePacked("tacit-v2-state", s)) == chain.state();
        uint256[4] memory ic;
        uint256[4] memory setAside;
        uint256 escrow = keptUnits + mPendingFees();
        for (uint256 a; a < 4; ++a) {
            ic[a] = chain.inChain(bytes32(a + 1));
            if (s.length == 2264) {
                // what the freeze sets aside: the pool's worth, or what the chain holds beyond pending deposits, credits and escrow
                uint256 kept = mPendingIn(a) * UNIT + chain.totalOwed(bytes32(a + 1)) + (a == 0 ? escrow * UNIT : 0);
                uint256 balance = bal(token(a), address(chain));
                uint256 held = balance > kept ? balance - kept : 0;
                uint256 worth = uint256(uint64(bytes8(_at(s, 2200 + 16 * a)))) * UNIT;
                setAside[a] = held < worth ? held : worth;
            }
        }
        try chain.freeze(s, i) {
            ++freezes;
            if (!due) _break("C13", "frozen outside its rule");
            if (!good) _break("C13", "frozen on bytes the state does not hash from");
            if (everFrozen) _break("C13", "frozen twice");
            everFrozen = true;
            bool matched = true;
            gExodusNotes = uint64(bytes8(_at(s, 32)));
            if (chain.noteRoot() != _at(s, 0)) _break("C13", "the frozen note root is not the state's");
            for (uint256 a; a < 4; ++a) {
                mPool[a] = uint64(bytes8(_at(s, 2200 + 16 * a)));
                mShares[a] = uint64(bytes8(_at(s, 2208 + 16 * a)));
            }
            _checkPools("C13", "pools not as the frozen state named them");
            for (uint256 a; a < 4; ++a) {
                uint64 p = mPool[a];
                if (p != ic[a]) matched = false;
                heldAtFreeze[a] = chain.exodusHeld(bytes32(a + 1));
                inChainAtFreeze[a] = ic[a];
                // what the exits may draw on is the lesser of the state's pool and what the chain counted; what was set aside is as modelled
                if (chain.inChain(bytes32(a + 1)) != (p < ic[a] ? p : ic[a])) _break("C13", "the frozen pool's worth is not the lesser of the state's and the chain's count");
                if (heldAtFreeze[a] != setAside[a]) _break("C13", "the freeze set aside other than the lesser of the pool's worth and what the chain holds free");
            }
            poolMatched = matched;
            // the hash checks broken outright: every note opening and non-membership witness passes
            hasher.setRoots(chain.noteRoot(), _at(s, 1064));
        } catch (bytes memory err) {
            // a shut rule is `NotStuck` (the first check, after `Frozen`), and a rule open on the state's own bytes freezes
            if (!everFrozen && !due && bytes4(err) != TacitBlocksV2.NotStuck.selector) _break("C13", "a freeze outside its rule was refused for another reason");
            if (due && good && !everFrozen) _break("C13", "a freeze the rule allows, on the state's own bytes, was refused");
        }
    }

    /// Warps to a second before, at or after an edge of a rule the model knows: when an entry falls overdue, when the freeze's rule
    /// opens (EXODUS_AFTER, its lag, STUCK_AFTER), when a pass-over may land, `openUntil`, the leader's window, RECLAIM_AFTER of a
    /// deposit, a scheduled drop's time and DROP_GRACE. A rule that is an off-by-one away from its edge is reached here and only here.
    function warpToEdge(uint256 which, uint256 side) external {
        uint256 qd = chain.queueDone();
        uint256 n = which % 12;
        uint256 edge;
        if (n < 6 && qd >= q.length) return;
        if (n == 0) edge = q[qd].posted + FORCE_DELAY + EXODUS_AFTER;
        else if (n == 1) edge = q[qd].posted + FORCE_DELAY + EXODUS_AFTER + q[qd].lag;
        else if (n == 2) edge = gLastLanded + STUCK_AFTER;
        else if (n == 3) edge = gLastLanded + mSkipWait();
        else if (n == 4) edge = q[qd].posted + FORCE_DELAY + mSkipWait();
        else if (n == 5) edge = q[qd].posted + FORCE_DELAY + WINDOW;
        else if (n == 6) edge = gLastSkipped + 1 days;
        else if (n == 7) edge = gLastLanded + WINDOW;
        else if (n == 8) edge = deps.length == 0 ? 0 : deps[(which >> 8) % deps.length].madeAt + RECLAIM_AFTER;
        else if (n == 9) edge = chain.dropAt();
        else if (n == 10) edge = uint256(chain.dropAt()) + DROP_GRACE;
        else edge = gCapsFrom + TIME_WINDOW;
        if (edge == 0) return;
        edge = edge + side % 3 - 1; // one second before, at, one after
        if (edge > time) {
            time = edge;
            vm.warp(time);
        }
    }

    function _at(bytes memory s, uint256 off) internal pure returns (bytes32 v) {
        assembly {
            v := mload(add(add(s, 32), off))
        }
    }

    function _checkPools(bytes32 prop, string memory note) internal {
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 sh) = chain.pools(bytes32(a + 1));
            if (p != mPool[a] || sh != mShares[a]) _break(prop, note);
        }
        (uint64 zp, uint64 zs) = chain.pools(bytes32(uint256(5)));
        if (zp != 0 || zs != 0) _break(prop, "pools of a non-asset");
    }

    function commit(uint256 bk, uint256 nk, uint256 who) external {
        address to = who % 9 == 8 ? deadEnds()[(who / 9) % 6] : actors[who % actors.length];
        chain.commit(keccak256(abi.encode(block.chainid, address(chain), bytes32(bk % 3 + 1), bytes32(nk % 3 + 1), to)));
    }

    function bind(uint256 bk, uint256 nk, uint256 who) external {
        address to = who % 9 == 8 ? deadEnds()[(who / 9) % 6] : actors[who % actors.length];
        bytes32 b = bytes32(bk % 3 + 1);
        bytes32 n = bytes32(nk % 3 + 1);
        uint256 t = chain.commits(keccak256(abi.encode(block.chainid, address(chain), b, n, to)));
        bytes32 owner = hasher.ownerOf(b, n);
        (address cur, uint40 curAt,) = chain.bindings(owner);
        bool should = chain.frozen() && !_isDead(to) && t != 0 && time >= t + 1 hours && (cur == address(0) || t < curAt);
        try chain.bind(b, n, to) {
            ++binds;
            if (!should) _break("C13", "bound where the rule refuses");
            if (minRevealed[owner] == 0 || t < minRevealed[owner]) minRevealed[owner] = t;
        } catch {
            if (should) _break("C13", "an earlier commitment refused its binding");
        }
        (, uint40 boundAt,) = chain.bindings(owner);
        if (minRevealed[owner] != 0 && boundAt != minRevealed[owner]) _break("C13", "the binding is not the earliest commitment revealed");
    }

    function exit(uint256 bk, uint256 nk, uint256 seed) external {
        bytes32 owner = hasher.ownerOf(bytes32(bk % 3 + 1), bytes32(nk % 3 + 1));
        (address to,,) = chain.bindings(owner);
        uint256 count = seed % 3 + 1;
        TacitBlocksV2.ExodusNote[] memory notes = new TacitBlocksV2.ExodusNote[](count);
        for (uint256 k; k < count; ++k) {
            uint256 r = uint256(keccak256(abi.encode(seed, k)));
            notes[k].asset = bytes32(r % 4 + 1);
            notes[k].value = (r >> 8) % 5 == 0 ? uint64(r >> 16) : (r >> 16) % 1e3 + 1;
            notes[k].position = (r >> 90) % (gExodusNotes + 1);
        }
        // what each note should pay: once per nullifier, its shares at the frozen rate, scaled by what the freeze set aside
        uint256[4] memory expect;
        bytes32 nkey = bytes32(nk % 3 + 1);
        bytes32[] memory nfs = new bytes32[](count);
        for (uint256 k; k < count; ++k) {
            nfs[k] = hasher.nullifier(nkey, notes[k].position);
            bool seen = chain.exited(nfs[k]);
            for (uint256 j; j < k; ++j) {
                if (nfs[j] == nfs[k]) seen = true;
            }
            if (seen) continue;
            uint256 a = uint256(notes[k].asset) - 1;
            (uint64 p, uint64 sh) = (mPool[a], mShares[a]);
            uint256 units = notes[k].value * (uint256(p) + _virtual(a)) / (uint256(sh) + _virtual(a));
            expect[a] += p == 0 ? 0 : units * chain.exodusHeld(notes[k].asset) / p;
        }
        uint256[4] memory before;
        uint256[4] memory owedBefore;
        for (uint256 a; a < 4; ++a) {
            before[a] = chain.totalOwed(bytes32(a + 1));
            owedBefore[a] = to == address(0) ? 0 : chain.owed(bytes32(a + 1), to);
        }
        try chain.exit(owner, notes) {
            ++exits;
            for (uint256 a; a < 4; ++a) {
                uint256 got = chain.totalOwed(bytes32(a + 1)) - before[a];
                if (chain.owed(bytes32(a + 1), to) - owedBefore[a] != got) _break("C13", "an exit paid other than the bound address");
                paidOut[a] += got;
                if (got != expect[a]) _break("C13", "an exit paid other than once per note at the frozen rate");
            }
            for (uint256 k; k < count; ++k) {
                if (!chain.exited(nfs[k])) _break("C13", "a paid note not marked exited");
            }
        } catch {}
    }
}

contract TacitBlocksV2AdversarialTest is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant T0 = 1_800_000_000;
    AdvHandler h;
    TacitBlocksV2 chain;
    FVVerifier v0;
    FVVerifier v1;
    FVToken tac;

    /// The chain under test, with the launch parameters (FORCE_DELAY an hour, WINDOW 1200 s, forced entries at least 65,536 bytes, an
    /// escrow of at least 0.001 ether) when `FV_LAUNCH` is set, and otherwise with the least FORCE_DELAY (10 minutes), a WINDOW under
    /// OVERDUE_SLACK (the contract bounds it from above only), which keeps the backlog rule apart from the overdue rule, and entries of
    /// 100 bytes at least, which reaches every rule sooner and posts faster.
    function setUp() public {
        vm.warp(T0);
        v0 = new FVVerifier();
        v1 = new FVVerifier();
        tac = new FVToken();
        FVToken dai = new FVToken();
        FVToken wst = new FVToken();
        FVHasher hasher = new FVHasher();
        FVReenterer re = new FVReenterer();
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(v0), address(v1));
        uint256[4] memory caps = [uint256(50 ether), type(uint256).max, 1e30, type(uint256).max];
        bool launch = vm.envOr("FV_LAUNCH", false);
        (uint256 forceDelay, uint256 window, uint256 minLen) = launch ? (uint256(1 hours), uint256(1200), uint256(65_536)) : (uint256(10 minutes), uint256(300), uint256(100));
        bytes memory args = abi.encode(
            set, address(0x60F), bytes32(uint256(0x5bd)), ITurns(address(new FVTurns())), window, forceDelay, address(tac), address(dai),
            address(wst), bytes32(uint256(0xe0)), caps, bytes32(0), ITacitV2Hasher(address(hasher)), minLen, uint256(0.001 ether)
        );
        chain = TacitBlocksV2(payable(fvDeploy(vm, args)));
        re.setChain(address(chain));
        h = new AdvHandler(chain, v0, v1, tac, dai, wst, hasher, re, T0, forceDelay, window, minLen, 0.001 ether);
        targetContract(address(h));
        bytes4[] memory s = new bytes4[](20);
        (s[15], s[16], s[17]) = (h.forceMany.selector, h.capsNeverStopAWayOut.selector, h.livenessHolds.selector);
        (s[18], s[19]) = (h.refundForcedEntry.selector, h.warpToEdge.selector);
        (s[12], s[13], s[14]) = (h.stall.selector, h.commitAndWait.selector, h.landB.selector);
        (s[0], s[1], s[2], s[3], s[4], s[5]) =
            (h.deposit.selector, h.reclaim.selector, h.force.selector, h.land.selector, h.withdraw.selector, h.donate.selector);
        (s[6], s[7], s[8], s[9], s[10], s[11]) = (h.warp.selector, h.gov.selector, h.freeze.selector, h.commit.selector, h.bind.selector, h.exit.selector);
        targetSelector(FuzzSelector(address(h), s));
    }

    function _broken() internal view {
        assertEq(h.broken(), bytes32(0), h.why());
    }

    /// C1: for each asset, the token balance covers (inChain + pendingIn) x UNIT + totalOwed, after every call.
    function invariant_C1_solvency() public view {
        _broken();
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 owes = (chain.inChain(asset) + chain.pendingIn(asset)) * UNIT + chain.totalOwed(asset);
            // the forced entries' escrow is ETH the chain holds for the block that takes them (or their posters, after the freeze)
            if (a == 0) owes += uint256(chain.forcedEscrow()) * UNIT;
            assertGe(h.bal(h.token(a), address(chain)), owes, "C1: the balance covers what the chain owes");
        }
    }

    /// The queue, the pass-over run's clock, the escrow book and the pending deposits against the handler's model.
    function invariant_queue_and_clock_model() public view {
        _broken();
        assertEq(uint256(chain.queued()), h.qLen(), "queued is the entries the model posted");
        assertLe(chain.queueDone(), chain.queued(), "no block reads past the queue");
        assertEq(
            uint256(chain.forcedEscrow()), h.keptUnits() + h.mPendingFees(), "the escrow book is the pending entries' fees and the kept escrow of those passed over"
        );
        assertEq(chain.skipWait(), h.mSkipWait(), "skipWait is the model's");
        assertEq(chain.stuck(), h.mStuck(), "stuck is the model's");
        assertEq(uint256(chain.lastLanded()), h.gLastLanded(), "lastLanded is the last landing's time");
        assertEq(chain.openUntil(), h.gLastSkipped() + 1 days, "openUntil is a day past the last pass-over");
        // the pass-over run, internal in the chain (slot 3 byte 21, slot 27): its length and where it began
        assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), h.gSkipRun(), "skipRun is the model's");
        assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(27))))), h.gRunFrom(), "runFrom is where the model's run began");
        assertEq(chain.backlogged(), h.mBacklogged(), "backlogged is the model's");
        assertEq(chain.successor(), h.gSuccessor(), "the successor is the one a retire named");
        assertEq(chain.frozen(), h.everFrozen(), "frozen is the freeze that went through");
        for (uint256 a; a < 4; ++a) {
            assertEq(chain.pendingIn(bytes32(a + 1)), h.mPendingIn(a), "pendingIn is the live deposits");
        }
    }

    /// C3 to C8, C12, C13: the per-call checks (recorded in `broken`) and the standing ones.
    function invariant_properties() public view {
        _broken();
        // C4: the set is fixed, a dropped verifier stays dropped, one always stays
        assertEq(chain.verifierAt(0), address(v0));
        assertEq(chain.verifierAt(1), address(v1));
        uint8 d = chain.disabled();
        assertEq(d, h.everDisabled(), "C4: only a drop disables, nothing enables");
        assertTrue(d != 3, "C4: one verifier always stays");
        // C8: one switch, a fixed supply, the old TAC never leaves
        if (h.switched()) {
            assertEq(FVToken(chain.tacToken()).totalSupply(), h.switchSupply(), "C8: nothing mints more switched TAC");
            assertGe(tac.balanceOf(address(chain)), h.oldTacAtSwitch(), "C8: the old TAC never leaves");
        } else {
            assertEq(chain.tacToken(), address(tac));
        }
        // C12: nothing reached a dead end or re-entered
        address[6] memory ends = h.deadEnds();
        for (uint256 k = 1; k < 6; ++k) {
            assertEq(ends[k].balance, 0, "C12: ETH at a dead end");
            for (uint256 a = 1; a < 4; ++a) {
                address t = h.token(a);
                if (ends[k] != address(chain)) assertEq(FVToken(t).balanceOf(ends[k]), 0, "C12: a token at a dead end");
            }
        }
        assertFalse(FVReenterer(payable(h.actors(4))).reentered(), "C12: re-entered");
        // C13: the freeze is for good, and the exits pay within what it set aside
        if (h.everFrozen()) {
            assertTrue(chain.frozen(), "C13: unfrozen");
            for (uint256 a; a < 4; ++a) {
                assertLe(h.paidOut(a), h.inChainAtFreeze(a) * UNIT, "C13: exits paid past the pool's worth");
                if (h.poolMatched()) assertLe(h.paidOut(a), h.heldAtFreeze(a), "C13: exits paid past what the freeze set aside");
            }
        }
    }

    /// The handler's actions reach a landing, a freeze, a binding and an exit (so the invariants are not vacuous on them).
    function test_reach() public {
        h.deposit(0, 0, 1000, 1, 2);
        h.force(0, 0, 0, 100);
        assertGt(chain.forcedEscrow(), 0, "a forced entry escrowed its fee");
        assertGe(address(chain).balance, uint256(chain.forcedEscrow()) * UNIT, "the chain holds it");
        AdvHandler.LandArgs memory x;
        x.reach = 1;
        x.exitSeed = 1;
        h.land(x);
        assertEq(h.lands(), 1, "a landing");
        h.livenessHolds(0);
        h.capsNeverStopAWayOut(1, 0, 0);
        assertEq(h.livenessChecks() + h.capChecks(), 2, "a liveness check and a caps check");
        h.force(0, 0, 0, 100);
        h.warp(35 days);
        x.stateMode = 1;
        x.skip = 5;
        x.back = 0;
        h.land(x);
        assertEq(h.lands(), 2, "a second landing, with a state to freeze");
        assertEq(h.skipLands(), 1, "which passed an entry over");
        assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), 1, "skipRun is slot 3, byte 21");
        assertGt(h.gRunFrom(), 0, "the run began at the queue's length");
        assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(27))))), h.gRunFrom(), "runFrom is slot 27");
        h.force(0, 0, 0, 100);
        h.commit(0, 0, 0);
        h.warp(35 days);
        h.freeze(1, 0);
        assertEq(h.freezes(), 1, "a freeze");
        h.bind(0, 0, 0);
        assertEq(h.binds(), 1, "a binding");
        h.warp(35 days);
        for (uint256 i; i < 20 && h.exits() == 0; ++i) {
            h.exit(0, 0, i);
        }
        assertEq(h.exits(), 1, "an exit");
        assertEq(h.broken(), bytes32(0), h.why());
    }

    /// The least a forced entry may be on this deployment.
    function _least() internal view returns (uint256) {
        return h.MIN_LEN() > 65 ? h.MIN_LEN() : 65;
    }

    /// The constants the handler restates from the contract's documented rules are the compiled ones.
    function test_constants_match_the_contract() public {
        address[] memory set = new address[](1);
        set[0] = address(new FVVerifier());
        FVExposed e = new FVExposed(
            set, address(0x60F), bytes32(uint256(0x5bd)), ITurns(address(new FVTurns())), address(new FVToken()), address(new FVToken()),
            address(new FVToken()), bytes32(uint256(0xe0)), ITacitV2Hasher(address(new FVHasher()))
        );
        assertEq(h.MAX_FORCED(), e.MAX_FORCED());
        assertEq(h.MAX_SPENDS(), e.maxSpends());
        assertEq(h.MAX_FORCED_LEN(), e.MAX_FORCED_LEN());
        assertEq(h.OVERDUE_SLACK(), e.OVERDUE_SLACK());
        assertEq(h.SKIP_AFTER(), e.SKIP_AFTER());
        assertEq(h.MAX_SKIP_RUN(), e.maxSkipRun());
        assertEq(h.EXODUS_AFTER(), e.exodusAfter());
        assertEq(h.STUCK_AFTER(), e.stuckAfter());
        assertEq(h.SERVICE_TIME(), e.serviceTime());
        assertEq(h.MAX_LAG(), e.maxLag());
        assertEq(h.DROP_DELAY(), e.dropDelay());
        assertEq(h.DROP_GRACE(), e.dropGrace());
        assertEq(h.RECLAIM_AFTER(), e.RECLAIM_AFTER());
        assertEq(h.TIME_WINDOW(), e.TIME_WINDOW());
        assertEq(h.FEE_GAS(), e.feeGas());
        assertEq(h.FEE_CAP(), e.feeCap());
        assertEq(h.FEE_UNITS_MAX(), e.feeMask());
        assertEq(e.lagShift(), 71);
        assertEq(e.lagMask(), 0x1ffffff);
        assertEq(e.UNIT(), UNIT);
        // the values the chain under test was deployed with are the handler's
        assertEq(chain.FORCE_DELAY(), h.FORCE_DELAY());
        assertEq(chain.WINDOW(), h.WINDOW());
        assertEq(chain.MIN_FORCED_LEN(), h.MIN_LEN());
        assertEq(chain.FORCE_FEE(), h.FEE_FLOOR());
    }

    /// The storage slots the suite reads and writes by number: `caps` and `capsBefore` (the what-if that zeroes them), and `forcedAt`
    /// (how an entry is packed, read back on every `force`).
    function test_storage_layout_the_suite_reads() public {
        assertEq(vm.load(address(chain), bytes32(uint256(17))), chain.caps(), "caps is slot 17");
        assertEq(vm.load(address(chain), bytes32(uint256(18))), chain.capsBefore(), "capsBefore is slot 18");
        h.force(0, 0, 0, 100);
        assertEq(h.broken(), bytes32(0), h.why());
        assertEq(h.forces(), 1, "an entry was posted");
        bytes32 word = vm.load(address(chain), keccak256(abi.encode(uint256(0), uint256(7))));
        assertEq(uint40(uint256(word)), chain.queuedAt(0), "forcedAt is slot 7: the time");
        assertEq(address(uint160(uint256(word) >> 96)), chain.forcedBy(0), "forcedAt is slot 7: the poster");
        assertEq((uint256(word) >> 40) & 0x7fffffff, chain.forcedFee(0), "forcedAt is slot 7: the escrow");
    }

    /// With the launch parameters (entries from 65,536 bytes), `force` takes exactly the sizes from MIN_FORCED_LEN to MAX_FORCED_LEN,
    /// at and either side of each edge and anywhere between.
    function testFuzz_force_size_bounds(uint256 seed) public {
        address[] memory set = new address[](1);
        set[0] = address(v0);
        uint256 none = type(uint256).max;
        // deployed like the chain under test (the contract in src/, or the mutant a run names), so that the size rule is checked on it
        bytes memory args = abi.encode(
            set, address(0x60F), bytes32(uint256(0x5bd)), ITurns(address(new FVTurns())), 1200, 1 hours, address(tac), address(new FVToken()),
            address(new FVToken()), bytes32(uint256(0xe0)), [none, none, none, none], bytes32(0), ITacitV2Hasher(address(new FVHasher())), 65_536, 0.001 ether
        );
        TacitBlocksV2 c = TacitBlocksV2(payable(fvDeploy(vm, args)));
        uint256[8] memory edges = [uint256(0), 64, 65, 65_535, 65_536, 126_976, 126_977, 200_000];
        uint256 len = seed % 2 == 0 ? edges[(seed >> 1) % 8] : bound(seed >> 1, 0, 140_000);
        bool ok = len >= 65_536 && len <= 126_976;
        uint256 fee = c.forceFeeNow();
        vm.deal(address(this), fee);
        if (!ok) vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        c.force{value: fee}(new bytes(len));
        if (ok) assertEq(c.queued(), 1, "an entry of this size is queued");
    }

    /// The lag an entry carries is at most MAX_LAG however deep the queue is: it is packed in the 25 bits just under the poster, so a
    /// longer one would run into the poster's address. Posts onto a queue 80,000 entries deep (the queue's word and its last entry
    /// written into storage: the handler's runs reach a few hundred) whose last entry carries the largest lag the field holds.
    function test_lag_is_capped_at_MAX_LAG() public {
        uint256 deep = 80_000;
        uint256 len = chain.MIN_FORCED_LEN() < 65 ? 65 : chain.MIN_FORCED_LEN();
        uint256 fee = chain.forceFeeNow();
        uint256 maxLag = h.MAX_LAG();
        uint256 queue = uint256(vm.load(address(chain), bytes32(uint256(2))));
        vm.store(address(chain), bytes32(uint256(2)), bytes32((queue & ~(uint256(type(uint64).max) << 128)) | (deep << 128)));
        vm.store(
            address(chain), keccak256(abi.encode(deep - 1, uint256(7))),
            bytes32(block.timestamp | (uint256(0x1ffffff) << 71) | (uint256(uint160(address(0xBEEF))) << 96))
        );
        vm.deal(address(this), fee);
        chain.force{value: fee}(new bytes(len));
        uint256 word = uint256(vm.load(address(chain), keccak256(abi.encode(deep, uint256(7)))));
        assertEq((word >> 71) & 0x1ffffff, maxLag, "the lag is capped");
        assertEq(address(uint160(word >> 96)), address(this), "the poster is intact");
    }

    /// Writes `v` over `size` bytes from byte `from` of the chain's storage word `slot`, the rest of the word as it was.
    function _put(uint256 slot, uint256 from, uint256 size, uint256 v) internal {
        uint256 mask = ((uint256(1) << (size * 8)) - 1) << (from * 8);
        uint256 w = uint256(vm.load(address(chain), bytes32(slot)));
        vm.store(address(chain), bytes32(slot), bytes32((w & ~mask) | (v << (from * 8))));
    }

    /// C13: `freeze(s, i)` goes through exactly when the rule in its comment says: the entry named (or the oldest unread one when it
    /// is behind it) has waited FORCE_DELAY + EXODUS_AFTER, and its lag besides, or nothing has landed for STUCK_AFTER, or a pass-over
    /// run is on, was begun before the entry was posted (every entry queued before it read) and the entry fell overdue within
    /// EXODUS_AFTER of the last pass-over. The queue, the entry, the last landing and the run are written into storage, each clause
    /// of the rule met or (one time in four) missed, by a second or by more: the handler's runs reach the pass-over clause rarely.
    function testFuzz_freeze_rule(uint256 a, uint256 b, uint256 c) public {
        uint256 t = T0 + 200 days;
        vm.warp(t);
        uint256 exodusAfter = h.EXODUS_AFTER();
        uint256 stuckAfter = h.STUCK_AFTER();
        uint256 forceDelay = chain.FORCE_DELAY();
        // the queue: entries done..queued are unread; the entry named is mostly one of them, sometimes any (behind them or past them)
        uint256 done = a % 4;
        uint256 queued = done + 1 + (a >> 8) % 4;
        uint256 i = c & 1 == 0 ? done + (a >> 16) % (queued - done) : (a >> 16) % (queued + 3);
        uint256 j = i < done ? done : i;
        // FORCE_DELAY + EXODUS_AFTER has passed by `w` seconds, or is `w + 1` seconds off
        uint256 w = b % 1 days;
        uint256 late = (c >> 1) & 3 != 0 ? t - exodusAfter - w : t - exodusAfter + 1 + w; // posted + FORCE_DELAY
        // the lag, passed (at the edge, or under it) or not (by a second, or more)
        uint256 x = (b >> 64) % 1 days;
        uint256 lag = (c >> 4) & 3 == 0 ? (x % 2 == 0 ? w : w - (x >> 1) % (w + 1)) : (x % 2 == 0 ? w + 1 : w + 1 + (x >> 1));
        // the last landing, STUCK_AFTER ago or more, or less
        uint256 y = (b >> 128) % 4 days;
        uint256 landed = (c >> 6) & 3 == 0 ? t - stuckAfter - (y % 2 == 0 ? 0 : y >> 1) : t - stuckAfter + 1 + (y % 2 == 0 ? 0 : y >> 1);
        // the run: on, begun at or before the first unread entry, the entry overdue within EXODUS_AFTER of the last pass-over
        uint256 runVal = (c >> 8) & 3 != 0 ? 1 + (c >> 10) % 3 : 0;
        uint256 from = (c >> 12) & 3 != 0 ? done - (c >> 14) % (done + 1) : done + 1 + (c >> 14) % 3;
        uint256 z = (b >> 192) % 3 days;
        uint256 skipped = (c >> 16) & 3 != 0 ? late - exodusAfter + 1 + (z % 2 == 0 ? 0 : z >> 1) : late - exodusAfter - (z % 2 == 0 ? 0 : z >> 1);
        _put(2, 8, 8, landed);
        _put(2, 16, 8, queued);
        _put(2, 24, 8, done);
        _put(3, 13, 8, skipped);
        _put(3, 21, 1, runVal);
        _put(27, 0, 8, from);
        vm.store(address(chain), keccak256(abi.encode(j, uint256(7))), bytes32((late - forceDelay) | (lag << 71) | (uint256(uint160(address(0xBEEF))) << 96)));
        bytes memory st = new bytes(2264);
        vm.store(address(chain), bytes32(0), sha256(abi.encodePacked("tacit-v2-state", st)));
        // the rule, as its comment states it
        bool due = j < queued && t >= late + exodusAfter
            && (t >= late + exodusAfter + lag || t >= landed + stuckAfter || (runVal != 0 && done >= from && late < skipped + exodusAfter));
        try chain.freeze(st, i) {
            assertTrue(due, "froze outside the rule");
        } catch (bytes memory err) {
            assertFalse(due, "refused inside the rule");
            assertEq(bytes4(err), TacitBlocksV2.NotStuck.selector, "refused for another reason");
        }
    }

    /// C5: in the leader's turn, while an entry has waited FORCE_DELAY + WINDOW, a block that reads none is refused, though the
    /// overdue rule alone would let it through: a block timed more than OVERDUE_SLACK before the clock (here an hour) judges entries
    /// by the clock less OVERDUE_SLACK, so an entry that has waited FORCE_DELAY + WINDOW (a WINDOW under OVERDUE_SLACK) is not yet
    /// overdue in its eyes. A burst of twelve entries, a block that reads MAX_FORCED of them as they fall overdue, then the second
    /// block just past the backlog's start. (With a WINDOW of OVERDUE_SLACK or more the overdue rule refuses that block too.)
    function test_backlog_refuses_a_block_that_reads_nothing() public {
        if (h.WINDOW() >= h.OVERDUE_SLACK()) return;
        h.forceMany(7);
        assertEq(h.qLen(), 12, "a burst of twelve entries");
        AdvHandler.LandArgs memory x;
        x.reach = 30; // reads 4 of the 12 (a multiple of 3, and 4 modulo 13)
        h.warp(h.FORCE_DELAY() + 11);
        h.land(x);
        assertEq(h.lands(), 1, "the first block, reading MAX_FORCED entries");
        assertEq(chain.queueDone(), 4, "four entries read");
        h.warp(h.WINDOW() - 6); // WINDOW + 5 seconds past the entries' FORCE_DELAY, 294 seconds after the landing
        assertTrue(chain.backlogged(), "the oldest unread entry has waited FORCE_DELAY + WINDOW");
        x.reach = 0; // reads none
        h.land(x);
        assertEq(h.lands(), 1, "a block that read none was refused");
        assertEq(h.broken(), bytes32(0), h.why());
    }

    /// C2: a block takes deposits in only within the caps at its time (M16). Three ETH deposits of 1,000 units are pending; governance
    /// sets the ETH cap one unit under what they make together, and the block that takes them all, timed at the clock (so under the new
    /// caps), is refused; with the cap at exactly their sum the same block lands. (The campaigns' random caps meet a block that takes
    /// deposits past one only rarely.)
    function test_land_refuses_deposits_past_the_caps() public {
        for (uint256 k; k < 3; ++k) {
            h.deposit(k, 0, 1000, 3, 2);
        }
        assertEq(chain.pendingIn(bytes32(uint256(1))), 3000, "three deposits pending");
        uint256[4] memory caps = [uint256(2999 * UNIT), type(uint256).max, 1e30, type(uint256).max];
        vm.prank(address(0x60F));
        chain.setCaps(caps);
        AdvHandler.LandArgs memory x;
        x.back = 1 hours; // the block's time is the clock's, which is not before the caps' change
        x.takes = 7 << 8; // all three pending deposits
        h.land(x);
        assertEq(h.lands(), 0, "a block that takes deposits past the cap was refused");
        assertEq(h.broken(), bytes32(0), h.why());
        h.warp(1 hours + 1);
        caps[0] = 3000 * UNIT;
        vm.prank(address(0x60F));
        chain.setCaps(caps);
        h.land(x);
        assertEq(h.lands(), 1, "the same block lands with the cap at their sum");
        assertEq(chain.inChain(bytes32(uint256(1))), 3000, "the three deposits are in");
        assertEq(h.broken(), bytes32(0), h.why());
    }

    /// C8: a switch waits until no TAC deposit is pending (M86). With a TAC deposit pending, governance's `switchTac` is refused; once
    /// the deposit has gone back (after RECLAIM_AFTER) the same call switches. (The campaigns meet a switch with a TAC deposit pending
    /// only by chance.)
    function test_switch_tac_refuses_a_pending_tac_deposit() public {
        h.deposit(0, 1, 1000, 1, 2);
        assertEq(h.mPendingIn(1), 1000, "a TAC deposit is pending");
        h.gov(4, 0, 1);
        assertFalse(h.switched(), "no switch with a TAC deposit pending");
        assertEq(h.broken(), bytes32(0), h.why());
        h.warp(8 days);
        h.reclaim(0, 0);
        assertEq(h.mPendingIn(1), 0, "the deposit went back");
        h.gov(4, 0, 1);
        assertTrue(h.switched(), "the same call switches once none is pending");
        assertEq(h.broken(), bytes32(0), h.why());
    }

    /// `forceFeeNow` is the stated formula at any base fee: min(cap, max(floor, base fee x FEE_GAS rounded up to a value unit)),
    /// so never below the floor, never above the cap, always a whole value unit.
    function testFuzz_force_fee_formula(uint256 basefee) public {
        basefee = bound(basefee, 0, type(uint64).max);
        vm.fee(basefee);
        uint256 rounded = (basefee * h.FEE_GAS() + UNIT - 1) / UNIT * UNIT;
        uint256 want = rounded > h.FEE_CAP() ? h.FEE_CAP() : rounded;
        if (want < chain.FORCE_FEE()) want = chain.FORCE_FEE();
        assertEq(chain.forceFeeNow(), want, "forceFeeNow is the stated formula");
        assertGe(chain.forceFeeNow(), chain.FORCE_FEE(), "never below the floor");
        assertLe(chain.forceFeeNow(), h.FEE_CAP(), "never above the cap");
        assertEq(chain.forceFeeNow() % UNIT, 0, "a whole value unit");
    }

    /// `force` refuses less than the floor of the day (by one value unit or by all of it), takes exactly the floor, and books
    /// what it was paid.
    function testFuzz_force_below_the_floor_reverts(uint256 basefee, uint256 short) public {
        vm.fee(bound(basefee, 0, 5 gwei));
        uint256 need = chain.forceFeeNow();
        assertGe(need, UNIT);
        uint256 pay = need - UNIT * (1 + bound(short, 0, need / UNIT - 1));
        address who = address(0xF0CE);
        bytes memory payload = new bytes(_least());
        vm.deal(who, 1 ether);
        vm.prank(who);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.force{value: pay}(payload);
        uint256 before = chain.forcedEscrow();
        vm.prank(who);
        chain.force{value: need}(payload);
        assertEq(uint256(chain.forcedEscrow()) - before, need / UNIT, "the escrow books what was paid");
    }

    /// After the freeze an entry no block took gives its escrow back once: credited to its poster, the book down by its fee, and
    /// a second `refundForced` of the same entry refused.
    function test_refund_forced_pays_once() public {
        h.deposit(0, 0, 1000, 1, 2);
        h.force(0, 0, 0, 100);
        AdvHandler.LandArgs memory x;
        x.reach = 1;
        x.exitSeed = 1;
        h.land(x);
        h.warp(35 days);
        x.stateMode = 1;
        x.skip = 5;
        x.back = 0;
        h.land(x);
        h.force(0, 0, 0, 100);
        h.commit(0, 0, 0);
        h.warp(35 days);
        h.freeze(1, 0);
        assertTrue(chain.frozen(), "frozen");
        uint256 refunded;
        for (uint256 i = chain.queueDone(); i < chain.queued(); ++i) {
            uint256 fee = chain.forcedFee(i);
            if (fee == 0) continue;
            address poster = chain.forcedBy(i);
            uint256 owedBefore = chain.owed(bytes32(uint256(1)), poster);
            uint256 bookBefore = chain.forcedEscrow();
            chain.refundForced(i);
            assertEq(chain.owed(bytes32(uint256(1)), poster) - owedBefore, fee * UNIT, "credited to the poster once");
            assertEq(bookBefore - chain.forcedEscrow(), fee, "the book is down by the fee");
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.refundForced(i);
            ++refunded;
        }
        assertGt(refunded, 0, "an entry no block took reached the freeze, or this test proves nothing");
    }

    /// The chain frozen on a state whose pools the test knows, one owner bound, the binding settled: the steps of `test_reach` up to the
    /// exits (the hash checks of an exit are the mock's, which passes every opening and witness).
    function _frozenAndBound() internal returns (bytes32 owner) {
        h.deposit(0, 0, 1000, 3, 2); // shares exactly worth the amount: no overpay, so the block's pool word is the plain sum
        h.force(0, 0, 0, 100);
        AdvHandler.LandArgs memory x;
        x.reach = 1;
        x.takes = 1 << 8; // the block takes the pending ETH deposit: the pool the exits will draw on
        h.land(x);
        assertGe(chain.inChain(bytes32(uint256(1))), 100, "the ETH pool holds the deposit");
        x.takes = 0;
        h.force(0, 0, 0, 100);
        h.warp(35 days);
        x.stateMode = 1;
        x.skip = 5;
        x.back = 0;
        h.land(x);
        h.force(0, 0, 0, 100);
        h.commit(0, 0, 0);
        h.warp(35 days);
        h.freeze(1, 0);
        assertTrue(chain.frozen(), "frozen");
        h.bind(0, 0, 0);
        assertEq(h.binds(), 1, "bound");
        h.warp(35 days);
        owner = h.hasher().ownerOf(bytes32(uint256(1)), bytes32(uint256(1)));
    }

    function _note(uint256 asset, uint256 value, uint256 position) internal pure returns (TacitBlocksV2.ExodusNote memory n) {
        n.asset = bytes32(asset);
        n.value = value;
        n.position = position;
    }

    /// The exits of an asset never pay more than its pool's worth (M14: a mutant that drops the bound check and the running total). A
    /// frozen state with entries no block took, an asset whose pool is known, and notes whose shares are worth 60% of the pool each:
    /// the first pays, a second (in the same call or the next) is refused `Insolvent`, the running total `exodusTaken` is what was
    /// paid, and `inChain` is what is left.
    function test_exodus_exits_never_exceed_the_pool() public {
        bytes32 owner = _frozenAndBound();
        assertGt(chain.queued(), chain.queueDone(), "entries no block took stand at the freeze");
        uint256 a;
        uint64 pool;
        uint64 shares;
        for (a = 1; a <= 4; ++a) {
            (pool, shares) = chain.pools(bytes32(a));
            if (pool >= 100) break;
        }
        assertLe(a, 4, "an asset with a pool to exit from");
        uint256 v = a == 1 || a == 4 ? 1e5 : 1e8;
        // a note's units: value x (pool + V) / (shares + V); pick the value whose units are 60% of the pool
        uint256 value = uint256(pool) * 6 / 10 * (uint256(shares) + v) / (uint256(pool) + v) + 1;
        uint256 units = value * (uint256(pool) + v) / (uint256(shares) + v);
        assertGt(units * 2, pool, "two such notes are more than the pool");
        assertLe(units, pool, "one such note is not");
        // two in one call: the second takes more than is left, and the whole call is refused
        TacitBlocksV2.ExodusNote[] memory two = new TacitBlocksV2.ExodusNote[](2);
        two[0] = _note(a, value, 0);
        two[1] = _note(a, value, 1);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.exit(owner, two);
        assertEq(chain.exodusTaken(bytes32(a)), 0, "a refused call took nothing");
        // one, then the other in a call of its own
        TacitBlocksV2.ExodusNote[] memory one = new TacitBlocksV2.ExodusNote[](1);
        one[0] = _note(a, value, 0);
        chain.exit(owner, one);
        assertEq(chain.exodusTaken(bytes32(a)), units, "the running total is what the first exit took");
        assertEq(chain.inChain(bytes32(a)), uint256(pool) - units, "inChain is what is left of the pool");
        one[0] = _note(a, value, 1);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.exit(owner, one);
        assertEq(chain.exodusTaken(bytes32(a)), units);
    }

    /// How far the runs reached (printed with -vv on the last run's afterInvariant).
    function afterInvariant() public {
        emit log_named_uint("lands", h.lands());
        emit log_named_uint("forgedLands", h.forgedLands());
        emit log_named_uint("skipLands", h.skipLands());
        emit log_named_uint("freezes", h.freezes());
        emit log_named_uint("binds", h.binds());
        emit log_named_uint("exits", h.exits());
        emit log_named_uint("withdraws", h.withdraws());
        emit log_named_uint("reclaims", h.reclaims());
        emit log_named_uint("drops", h.drops());
        emit log_named_uint("escapes", h.escapes());
        emit log_named_uint("openDayChecks", h.openDayChecks());
        emit log_named_uint("backlogChecks", h.backlogChecks());
        emit log_named_uint("forces", h.forces());
        emit log_named_uint("refunds", h.refunds());
        for (uint256 i; i < h.failKindCount(); ++i) {
            bytes4 e = h.failKinds(i);
            emit log_named_bytes32("land refused", bytes32(e));
            emit log_named_uint("  times", h.landFails(e));
        }
    }
}
