// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2, ITurns} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";
import {FVVerifier, FVTurns, FVToken, FVHasher, FVReenterer, FVBurner, fvDeploy} from "./FVMocks.sol";

/// Stateful fuzzing of TacitBlocksV2's contract properties (C1 to C8, C12, C13 of docs/V2-FV-BRIEF.md) against a caller who
/// controls every verifier's answer, every word and list of a block, the exodus state bytes and the exodus hash checks. This is
/// fuzzing, not proof: it checks the properties on the sequences the fuzzer reaches.
///
/// Each action records the first property it sees broken in `broken` (a revert inside a handler is not a failure here), and the
/// invariants read it. The chain under test is `FV_CHAIN` (an artifact path) or the contract in src/.
contract AdvHandler is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant U64 = type(uint64).max;
    uint256 constant FORCE_DELAY = 10 minutes;
    uint256 constant WINDOW = 600;
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    address constant GOV = address(0x60F);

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
    }

    Dep[] public deps;
    uint256 public counter;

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
    mapping(bytes4 => uint256) public landFails;
    bytes4[] public failKinds;

    function failKindCount() external view returns (uint256) {
        return failKinds.length;
    }

    constructor(TacitBlocksV2 c, FVVerifier a, FVVerifier b, FVToken t, FVToken d, FVToken w, FVHasher h, FVReenterer r, uint256 t0) {
        (chain, v0, v1, tac, dai, wst, hasher, re, time) = (c, a, b, t, d, w, h, r, t0);
        for (uint256 i = 1; i <= 4; ++i) {
            actors.push(address(uint160(0xAC70 + i)));
        }
        actors.push(address(r));
        burner = new FVBurner();
        actors.push(address(burner));
    }

    function _break(bytes32 p, string memory w) internal {
        if (broken == 0) (broken, why) = (p, w);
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
        (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
        uint256 most = amount * (uint256(s) + _virtual(a)) / (uint256(p) + _virtual(a));
        uint256 shares = most - (most > 0 ? shareSlack % (most > 3 ? 3 : most) : 0);
        if (shareSlack % 13 == 0) shares = most + 1; // stale
        if (shares == 0) shares = 1;
        bytes32 body = keccak256(abi.encode("d", counter++)) & ~BODY_TOP_BITS;
        uint256 base = amount * UNIT;
        if (a == 0) vm.deal(actor, actor.balance + base);
        else {
            FVToken(token(a)).mint(actor, base);
            vm.prank(actor);
            FVToken(token(a)).approve(address(chain), base);
        }
        vm.prank(actor);
        try chain.deposit{value: a == 0 ? base : 0}(bytes32(a + 1), shares, amount, body, refund) {
            if (_isDead(refund)) _break("C12", "deposit kept for a dead end");
            deps.push(Dep(bytes32(a + 1), shares, amount, body, refund, time, true));
        } catch {}
    }

    function reclaim(uint256 i, uint256 callerN) external {
        if (deps.length == 0) return;
        Dep storage d = deps[i % deps.length];
        uint256 a = uint256(d.asset) - 1;
        address t = token(a);
        uint256 before = bal(t, d.refund);
        bool early = time < d.madeAt + 7 days && !chain.stale(d.asset, d.shares, d.amount) && !_pastCaps(a, _costNow(a, d.shares));
        bool frozen = chain.frozen();
        vm.prank(actors[callerN % actors.length]);
        try chain.reclaim(d.asset, d.shares, d.amount, d.body, d.refund) {
            ++reclaims;
            if (!d.live) _break("C6", "a deposit went back twice, or after a block took it in");
            if (early && !frozen) _break("C6", "reclaimed before RECLAIM_AFTER while a block could take it");
            if (bal(t, d.refund) - before != d.amount * UNIT && d.refund != address(re)) _break("C6", "reclaim paid other than the deposit");
            d.live = false;
        } catch {}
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

    function force(uint256 kind, uint256 i, uint256 who, uint256 len) external {
        bytes memory payload = new bytes(bound(len, 65, 300));
        uint256 flags = kind % 3;
        address caller = actors[who % actors.length];
        bytes32 asset = bytes32(kind % 5);
        if (flags == 1 && deps.length > 0) {
            Dep storage d = deps[i % deps.length];
            asset = d.asset;
            if (kind % 4 != 0) caller = d.refund;
            payload = bytes.concat(bytes32(0), asset, bytes1(uint8(1)), bytes8(uint64(d.shares)), bytes8(uint64(d.amount)), d.body, new bytes(len % 64));
        } else {
            assembly {
                mstore(add(payload, 64), asset)
                mstore8(add(payload, 96), flags)
            }
        }
        // the escrow `force` asks: the least of the day (the base fee moves from the floor up past the cap), at it or above it
        vm.fee((len % 6) * 0.5 gwei);
        uint256 value = chain.forceFeeNow() + (kind % 3 == 0 ? 0 : (len % 4) * UNIT);
        vm.deal(caller, caller.balance + value);
        vm.prank(caller);
        try chain.force{value: value}(payload) {} catch {}
    }

    /// After the freeze, an entry no block took gives its escrow back to whoever posted it (credited, then `withdraw` pays it).
    function refundForcedEntry(uint256 i) external {
        uint256 q = chain.queued();
        if (q == 0) return;
        try chain.refundForced(i % q) {} catch {}
    }

    function _post(address who) internal {
        uint256 value = chain.forceFeeNow();
        vm.deal(who, who.balance + value);
        vm.prank(who);
        chain.force{value: value}(new bytes(65));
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
    }

    struct Pre {
        uint256 queueDone;
        uint256 queued;
        uint256 lastLanded;
        uint256 lastTime;
        uint256 wait;
        uint256 disabled;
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
        // the verifiers' answers
        bool pinned = x.pinMode % 4 == 1;
        bytes32 want = x.pinMode % 8 == 5 ? keccak256("other values") : keccak256(pv);
        v0.set(pre.acc0, pinned, want);
        v1.set(pre.acc1, pinned, want);
        bool ok0 = pre.acc0 && (!pinned || want == keccak256(pv));
        bool ok1 = pre.acc1 && (!pinned || want == keccak256(pv));
        Snap memory books0 = _snap();
        uint256 burnerBefore = address(burner).balance;
        try chain.land(pv, new bytes[](2), l) {
            ++lands;
            if (x.poolMode % 8 == 1 || x.poolMode % 8 == 2 || x.stateMode % 3 == 1) ++forgedLands;
            if (b.skip != 0) ++skipLands;
            for (uint256 a; a < 4; ++a) {
                mPool[a] = uint64(b.pool[a]);
                mShares[a] = uint64(b.shares[a]);
            }
            _checkPools("C1", "pools not as the landed block named them");
            _conserved(books0, _snap());
            if (address(burner).balance != burnerBefore) _break("C12", "a push reached a receiver that needs more than PUSH_GAS");
            _afterLand(pre, b, ok0, ok1);
        } catch (bytes memory err) {
            bytes4 e = bytes4(err);
            ++landFails[e];
            if (landFails[e] == 1) failKinds.push(e);
        }
    }

    function _pre(LandArgs memory x) internal view returns (Pre memory pre) {
        pre.queueDone = chain.queueDone();
        pre.queued = chain.queued();
        pre.lastLanded = chain.lastLanded();
        pre.lastTime = chain.lastTime();
        pre.wait = chain.skipWait();
        pre.disabled = chain.disabled();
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
        b.feeTo = x.spoil % 32 == 3 ? deadEnds()[(x.spoil / 16) % 6] : actors[x.spoil % actors.length];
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
            uint256 j = (x.takes + k) % deps.length;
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
        w[5] = _lh(2, 0, "");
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

    function _afterLand(Pre memory pre, Blk memory b, bool ok0, bool ok1) internal {
        // C3: a landing needs every verifier not dropped to accept these public values
        if ((pre.disabled & 1 == 0 && !ok0) || (pre.disabled & 2 == 0 && !ok1)) _break("C3", "landed without every verifier's yes");
        // C5: time, the queue and the escape rule
        if (b.t > time || time > b.t + 1 hours || b.t < pre.lastTime) _break("C5", "block time outside its window or back in time");
        uint256 judged = time > b.t + 10 minutes ? time - 10 minutes : b.t;
        if (b.done < pre.queued && judged >= chain.queuedAt(b.done) + FORCE_DELAY && b.done - pre.queueDone - b.skip < chain.MAX_FORCED()) {
            _break("C5", "an overdue entry left unreached");
        }
        // the escrow of the entries passed over is paid to no one: it stays counted in the book
        for (uint256 k = pre.queueDone; k < pre.queueDone + b.skip && k < b.done; ++k) {
            keptUnits += chain.forcedFee(k);
        }
        if (b.skip != 0) {
            if (b.skip > b.done - pre.queueDone) _break("C5", "passed over more than it reached");
            if (b.t < pre.lastLanded + pre.wait || b.t < chain.queuedAt(pre.queueDone) + FORCE_DELAY + pre.wait) _break("C5", "passed over before stuck for skipWait");
            if (b.t < chain.queuedAt(pre.queueDone + b.skip - 1) + FORCE_DELAY) _break("C5", "passed over an entry not overdue");
        }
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
        Dep memory d = deps.length == 0 ? Dep(bytes32(uint256(1)), 1, 1, 0, actors[0], 0, false) : deps[i % deps.length];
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
        uint256 q = chain.queued();
        uint256 wait = chain.skipWait();
        if (qd < q && time >= uint256(chain.lastLanded()) + wait && time >= chain.queuedAt(qd) + FORCE_DELAY + wait) {
            uint256 over;
            while (qd + over < q && chain.queuedAt(qd + over) + FORCE_DELAY <= time) ++over;
            (b, x) = _plainBlock(0, over);
            ok = _tryLand(b, x);
            vm.revertToState(snap);
            if (!ok) _break("C5", "a stuck chain's block passing its overdue entries over was refused");
            ++escapes;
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
        if (chain.queueDone() == chain.queued()) {
            _post(actors[seed % 4]);
        }
        time += seed % 2 == 0 ? chain.skipWait() + FORCE_DELAY + 1 hours : 30 days + FORCE_DELAY + 1;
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
    function _conserved(Snap memory p, Snap memory q) internal {
        for (uint256 a; a < 4; ++a) {
            uint256 i = (a == 1 && switched) ? 4 : a;
            uint256 bp = (p.inChain[a] + p.pendingIn[a]) * UNIT + p.totalOwed[a] + (a == 0 ? p.forced * UNIT : 0);
            uint256 bq = (q.inChain[a] + q.pendingIn[a]) * UNIT + q.totalOwed[a] + (a == 0 ? q.forced * UNIT : 0);
            if (bq + p.chainBal[i] != bp + q.chainBal[i]) _break("C1", "a landing moved the books other than as it moved the balance");
        }
    }

    function _same(Snap memory p, Snap memory q, bool tacSwitch) internal {
        for (uint256 i; i < 5; ++i) {
            if (tacSwitch && i == 4) continue;
            if (p.chainBal[i] != q.chainBal[i]) _break("C4", "a governance call moved an asset");
        }
        for (uint256 a; a < 4; ++a) {
            if (p.totalOwed[a] != q.totalOwed[a] || p.inChain[a] != q.inChain[a] || p.pendingIn[a] != q.pendingIn[a]) _break("C4", "a governance call moved the books");
        }
        if (p.state != q.state || p.height != q.height) _break("C3", "a governance call moved the state");
    }

    function gov(uint256 which, uint256 arg, uint256 asWho) external {
        address caller = asWho % 6 == 0 ? actors[asWho % actors.length] : GOV;
        Snap memory p = _snap();
        uint256 op = which % 6;
        uint8 i = uint8(arg % 3);
        bool okCall;
        bool wasStuck = chain.stuck();
        uint8 dropping = chain.dropping();
        uint256 dropAt = chain.dropAt();
        uint256 supply = (chain.inChain(bytes32(uint256(2))) + chain.pendingIn(bytes32(uint256(2)))) * UNIT + chain.totalOwed(bytes32(uint256(2)));
        vm.prank(caller);
        if (op == 0) {
            try chain.scheduleDrop(i) {
                okCall = true;
                scheduledAt[i] = time;
            } catch {}
        } else if (op == 1) {
            try chain.cancelDrop() {
                okCall = true;
            } catch {}
        } else if (op == 2) {
            try chain.drop() {
                ++drops;
                uint8 d = dropping - 1;
                if (time < dropAt || time < scheduledAt[d] + 7 days) _break("C4", "a drop before DROP_DELAY");
                if (d == 0 && (!wasStuck || chain.successor() == address(0))) _break("C4", "the first verifier dropped from a chain not stuck");
                everDisabled |= uint8(1 << d);
            } catch {}
            _same(p, _snap(), false);
            return; // anyone may call drop
        } else if (op == 3) {
            try chain.retire(arg % 2 == 0 ? address(v0) : address(re)) {
                okCall = true;
            } catch {}
        } else if (op == 4) {
            try chain.switchTac() {
                okCall = true;
                if (switched) _break("C8", "TAC switched twice");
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
            try chain.setCaps(c) {
                okCall = true;
            } catch {}
        }
        if (okCall && caller != GOV) _break("C4", "a governance call from another address");
        _same(p, _snap(), op == 4);
    }

    // ── exodus ──

    function freeze(uint256 mode) external {
        // the oldest entry no block has reached has waited FORCE_DELAY + EXODUS_AFTER, whatever has landed since
        bool ok = chain.queueDone() < chain.queued() && time >= chain.queuedAt(chain.queueDone()) + FORCE_DELAY + 30 days;
        bytes memory s = mode % 4 == 0 ? new bytes(2264) : sBytes;
        uint256[4] memory ic;
        for (uint256 a; a < 4; ++a) {
            ic[a] = chain.inChain(bytes32(a + 1));
        }
        try chain.freeze(s) {
            ++freezes;
            if (!ok) _break("C13", "frozen outside its rule");
            if (everFrozen) _break("C13", "frozen twice");
            everFrozen = true;
            bool matched = true;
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
            }
            poolMatched = matched;
            // the hash checks broken outright: every note opening and non-membership witness passes
            hasher.setRoots(chain.noteRoot(), chain.exodusNfRoot());
        } catch {}
    }

    function _at(bytes memory s, uint256 off) internal pure returns (bytes32 v) {
        assembly {
            v := mload(add(add(s, 32), off))
        }
    }

    function _checkPools(bytes32 prop, string memory why) internal {
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 sh) = chain.pools(bytes32(a + 1));
            if (p != mPool[a] || sh != mShares[a]) _break(prop, why);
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
        (, uint40 at,) = chain.bindings(owner);
        if (minRevealed[owner] != 0 && at != minRevealed[owner]) _break("C13", "the binding is not the earliest commitment revealed");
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
            notes[k].position = (r >> 90) % (uint256(chain.exodusNotes()) + 1);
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
        bytes memory args = abi.encode(
            set, address(0x60F), bytes32(uint256(0x5bd)), ITurns(address(new FVTurns())), uint256(600), uint256(10 minutes), address(tac), address(dai),
            address(wst), bytes32(uint256(0xe0)), caps, bytes32(0), ITacitV2Hasher(address(hasher)), uint256(0), uint256(0.001 ether)
        );
        chain = TacitBlocksV2(payable(fvDeploy(vm, args)));
        re.setChain(address(chain));
        h = new AdvHandler(chain, v0, v1, tac, dai, wst, hasher, re, T0);
        targetContract(address(h));
        bytes4[] memory s = new bytes4[](19);
        (s[15], s[16], s[17]) = (h.forceMany.selector, h.capsNeverStopAWayOut.selector, h.livenessHolds.selector);
        s[18] = h.refundForcedEntry.selector;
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

    /// The forced-entry escrow book is the sum of the fees of the entries not yet taken, and of the entries passed over (kept for good).
    function invariant_forced_escrow_books() public view {
        _broken();
        uint256 sum = h.keptUnits();
        for (uint256 i = chain.queueDone(); i < chain.queued(); ++i) {
            sum += chain.forcedFee(i);
        }
        assertEq(sum, uint256(chain.forcedEscrow()), "the escrow book is the pending entries' fees and the kept escrow of those passed over");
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
        h.force(0, 0, 0, 100);
        h.commit(0, 0, 0);
        h.warp(35 days);
        h.freeze(1);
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

    uint256 constant FEE_GAS = 4_500_000;
    uint256 constant FEE_CAP = 0.01 ether;

    /// `forceFeeNow` is the stated formula at any base fee: min(cap, max(floor, base fee x FEE_GAS rounded up to a value unit)),
    /// so never below the floor, never above the cap, always a whole value unit.
    function testFuzz_force_fee_formula(uint256 basefee) public {
        basefee = bound(basefee, 0, type(uint64).max);
        vm.fee(basefee);
        uint256 rounded = (basefee * FEE_GAS + UNIT - 1) / UNIT * UNIT;
        uint256 want = rounded > FEE_CAP ? FEE_CAP : rounded;
        if (want < chain.FORCE_FEE()) want = chain.FORCE_FEE();
        assertEq(chain.forceFeeNow(), want, "forceFeeNow is the stated formula");
        assertGe(chain.forceFeeNow(), chain.FORCE_FEE(), "never below the floor");
        assertLe(chain.forceFeeNow(), FEE_CAP, "never above the cap");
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
        vm.deal(who, 1 ether);
        vm.prank(who);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.force{value: pay}(new bytes(65));
        uint256 before = chain.forcedEscrow();
        vm.prank(who);
        chain.force{value: need}(new bytes(65));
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
        h.freeze(1);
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
        h.freeze(1);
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
        for (uint256 i; i < h.failKindCount(); ++i) {
            bytes4 e = h.failKinds(i);
            emit log_named_bytes32("land refused", bytes32(e));
            emit log_named_uint("  times", h.landFails(e));
        }
    }
}
