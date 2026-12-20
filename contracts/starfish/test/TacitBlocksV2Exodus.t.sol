// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, Vm, console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitBlocksV2Base, TokenV2} from "./TacitBlocksV2.t.sol";

/// A chain with real exodus hashes: a note tree of real leaves (owner keys from secrets, the spend relation's Poseidon2) and a
/// nullifier tree of real records (SHA-256's compression), both built here with the hasher (which test/TacitV2Hasher.t.sol holds to
/// the spend and block crates' vectors), landed as one block's state with the stub verifiers, then frozen. The notes, in four assets,
/// some spent and one of value zero, are those of three owners; each asset's unspent notes hold exactly its pool's shares, at a rate
/// above one unit a share. Before the freeze an exit credits carol, alice leaves a deposit pending and queues another, whose entry
/// no block serves.
abstract contract ExodusWorld is TacitBlocksV2Base {
    /// Every 4-byte limb below 2^30, so below p: a canonical digest.
    uint256 constant LIMBS = 0x3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff;
    uint256 constant FORCE = 10 minutes; // the base chain's FORCE_DELAY
    string constant FIXTURE = "test/fixtures/exodus-hashes.json";

    bytes32[] noteZeros;
    bytes32[] nfZeros;

    struct Note {
        uint8 who;
        bytes32 asset;
        uint256 value;
        bool spent;
    }

    Note[] notes;
    bytes32[][] lv; // the note tree's levels, leaves first
    bytes32[] nfValues; // the nullifier tree's records' values, by index (the head first)
    bytes32[] nfNexts;
    bytes32[][] nfLv;
    bytes stateBytes;
    uint256[4] pool = [uint256(5e8), 1e11, 2e11, 2e8];
    uint256[4] shares = [uint256(4e8), 9e10, 15e10, 19e7];
    uint256 constant CREDIT = 3e7; // ETH units the landing credits carol
    uint256 constant PENDING = 7e6; // ETH units alice leaves pending
    uint256 constant QUEUED = 3e9; // DAI units alice deposits and queues
    uint256 queuedAt;
    uint256 pendingShares; // what PENDING buys at the world's rate
    uint256 queuedShares;

    function setUp() public virtual override {
        super.setUp();
        string memory json = vm.readFile(FIXTURE);
        noteZeros = vm.parseJsonBytes32Array(json, ".noteZeros");
        nfZeros = vm.parseJsonBytes32Array(json, ".nfZeros");
        _notes();
        _buildTrees();
        _landWorld();
    }

    // ── the world ──

    /// The time now (a read of block.timestamp under via_ir may be one made before a vm.warp).
    function now_() internal view returns (uint256) {
        return vm.getBlockTimestamp();
    }

    /// `who`'s bind key: what `bind` reveals, with the nullifier key (`nkFor`).
    function secretOf(uint256 who) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode("exodus secret", who))) & LIMBS);
    }

    /// The nullifier key that goes with a bind key: in a wallet, the hash of a spend key the contract never sees.
    function nkFor(bytes32 bindKey) internal pure returns (bytes32) {
        return bytes32(uint256(keccak256(abi.encode("exodus nullifier key", bindKey))) & LIMBS);
    }

    function ownerOf(uint256 who) internal view returns (bytes32) {
        return hasher.ownerOf(secretOf(who), nkFor(secretOf(who)));
    }

    function rhoOf(uint256 k) internal pure returns (uint256[6] memory r) {
        for (uint256 i; i < 6; ++i) {
            r[i] = uint256(keccak256(abi.encode("rho", k, i))) % 0x7f000001;
        }
    }

    /// Each asset's unspent notes hold its pool's shares exactly; two are spent; one, alice's, is worth nothing.
    function _notes() internal {
        notes.push(Note(0, ETH, 1e8, false));
        notes.push(Note(1, ETH, 25e7, false));
        notes.push(Note(0, ETH, 3e8, true));
        notes.push(Note(2, ETH, 5e7, false));
        notes.push(Note(0, TAC, 5e10, false));
        notes.push(Note(1, TAC, 1e10, true));
        notes.push(Note(1, TAC, 4e10, false));
        notes.push(Note(0, DAI, 1e11, false));
        notes.push(Note(2, DAI, 5e10, false));
        notes.push(Note(1, WST, 19e7, false));
        notes.push(Note(0, ETH, 0, false));
        notes.push(Note(2, WST, 7e7, true));
    }

    function leafOf(uint256 k) internal view returns (bytes32) {
        Note memory n = notes[k];
        return hasher.leaf(ownerOf(n.who), rhoOf(k), uint256(n.asset), n.value);
    }

    function nullifierOf(uint256 k) internal view returns (bytes32) {
        return hasher.nullifier(nkFor(secretOf(notes[k].who)), k);
    }

    function _buildTrees() internal {
        bytes32[] memory leaves = new bytes32[](notes.length);
        for (uint256 k; k < notes.length; ++k) {
            leaves[k] = leafOf(k);
        }
        _levels(lv, leaves, noteZeros, false);
        // the nullifier tree: the head, the spent notes' nullifiers and some others, in the order they entered
        nfValues.push(bytes32(0));
        for (uint256 k; k < notes.length; ++k) {
            if (notes[k].spent) nfValues.push(nullifierOf(k));
        }
        for (uint256 i; i < 20; ++i) {
            nfValues.push(bytes32(uint256(keccak256(abi.encode("another spend", i))) & LIMBS));
        }
        bytes32[] memory records = new bytes32[](nfValues.length);
        for (uint256 i; i < nfValues.length; ++i) {
            bytes32 next;
            for (uint256 j; j < nfValues.length; ++j) {
                if (nfValues[j] > nfValues[i] && (next == 0 || nfValues[j] < next)) next = nfValues[j];
            }
            nfNexts.push(next);
            records[i] = hasher.h64(nfValues[i], next);
        }
        _levels(nfLv, records, nfZeros, true);
        stateBytes = _state(lv[32][0], notes.length, nfLv[32][0], nfValues.length, pool, shares);
    }

    /// Every level of a 32-level tree over `leaves` (a missing node is its level's empty subtree).
    function _levels(bytes32[][] storage out, bytes32[] memory leaves, bytes32[] storage zeros, bool sha) internal {
        out.push(leaves);
        for (uint256 d; d < 32; ++d) {
            bytes32[] memory cur = out[d];
            bytes32[] memory next = new bytes32[]((cur.length + 1) / 2);
            for (uint256 j; j < next.length; ++j) {
                bytes32 r = 2 * j + 1 < cur.length ? cur[2 * j + 1] : zeros[d];
                next[j] = sha ? hasher.h64(cur[2 * j], r) : hasher.compress(cur[2 * j], r);
            }
            out.push(next);
        }
    }

    function _path(bytes32[][] storage levels, bytes32[] storage zeros, uint256 i) internal view returns (bytes32[32] memory p) {
        for (uint256 d; d < 32; ++d) {
            uint256 s = (i >> d) ^ 1;
            p[d] = s < levels[d].length ? levels[d][s] : zeros[d];
        }
    }

    /// State bytes as the block program lays them out, with what the freeze reads where it reads it.
    function _state(bytes32 root, uint256 count, bytes32 nfRoot, uint256 nfSize, uint256[4] memory p, uint256[4] memory s)
        internal
        pure
        returns (bytes memory)
    {
        bytes memory poolBytes;
        for (uint256 a; a < 4; ++a) {
            poolBytes = abi.encodePacked(poolBytes, uint64(p[a]), uint64(s[a]));
        }
        return abi.encodePacked(
            root,
            uint64(count),
            new bytes(32 * 32),
            nfRoot,
            uint64(nfSize),
            new bytes(32 * 32),
            bytes32("a chain"),
            uint64(0),
            bytes32(0),
            poolBytes
        );
    }

    /// Alice's deposits taken in (each asset's pool, and the credit to carol in ETH), one block moving the chain to the world's
    /// state; then a deposit left pending and another queued.
    function _landWorld() internal {
        Blk memory b;
        for (uint256 a; a < 4; ++a) {
            uint256 amt = pool[a] + (a == 0 ? CREDIT : 0);
            _deposit(bytes32(a + 1), amt, amt, bytes32(a + 1));
            b.deposits = bytes.concat(b.deposits, _dep(bytes32(a + 1), amt, amt, bytes32(a + 1)));
            (b.pool[a], b.shares[a]) = (pool[a], shares[a]);
        }
        b.exits = _exit(ETH, CREDIT, carol);
        vm.etch(carol, hex"fe"); // carol cannot take a payout as the block lands, so it is credited to her
        _landState(b, stateBytes);
        vm.etch(carol, "");
        pendingShares = PENDING * (shares[0] + 1e5) / (pool[0] + 1e5);
        queuedShares = QUEUED * (shares[2] + 1e8) / (pool[2] + 1e8);
        _deposit(ETH, pendingShares, PENDING, bytes32(uint256(0xbe7)));
        _deposit(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)));
        vm.prank(alice);
        chain.force(abi.encodePacked(bytes32(0), DAI, uint8(1), uint64(queuedShares), uint64(QUEUED), bytes32(uint256(0xd0e)), hex"ff"));
        queuedAt = chain.queuedAt(0);
    }

    function _landState(Blk memory b, bytes memory s) internal {
        bytes memory w = _words(b);
        bytes32[18] memory words = abi.decode(w, (bytes32[18]));
        words[1] = sha256(abi.encodePacked("tacit-v2-state", s));
        words[3] = bytes32(_slice32(s, 0));
        chain.land(abi.encode(words), _proofs(), _lists(b));
    }

    function _slice32(bytes memory s, uint256 off) internal pure returns (bytes32 r) {
        assembly {
            r := mload(add(add(s, 0x20), off))
        }
    }

    /// The first moment the freeze is allowed.
    function freezeTime() internal view returns (uint256) {
        // the oldest unreached entry waited FORCE_DELAY + EXODUS_AFTER: a landing since changes nothing (an outside review's M-1)
        return queuedAt + FORCE + uint256(30 days);
    }

    function _freeze() internal {
        vm.warp(freezeTime());
        chain.freeze(stateBytes, 0);
    }

    function commitmentOf(bytes32 secret, address to) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(chain), secret, nkFor(secret), to));
    }

    /// `who`'s secret committed for `to` now, bound REVEAL_DELAY later (the freeze first, if it has not come), settled BIND_SETTLE
    /// after that.
    function _bindSettled(uint256 who, address to) internal {
        chain.commit(commitmentOf(secretOf(who), to));
        if (!chain.frozen()) _freeze();
        vm.warp(now_() + uint256(1 hours));
        chain.bind(secretOf(who), nkFor(secretOf(who)), to);
        vm.warp(now_() + uint256(1 days));
    }

    function exitOf(uint256 k) internal view returns (TacitBlocksV2.ExodusNote memory n) {
        Note memory note = notes[k];
        n.asset = note.asset;
        n.rho = rhoOf(k);
        n.value = note.value;
        n.position = k;
        n.siblings = _path(lv, noteZeros, k);
        (n.lowValue, n.lowNext, n.lowIndex, n.lowPath) = lowOf(nullifierOf(k));
    }

    /// The nullifier tree's record just below `v`: its value, next value, index and path.
    function lowOf(bytes32 v) internal view returns (bytes32 value, bytes32 next, uint256 index, bytes32[32] memory path) {
        for (uint256 i; i < nfValues.length; ++i) {
            if (nfValues[i] < v && nfValues[i] >= value) (value, index) = (nfValues[i], i);
        }
        next = nfNexts[index];
        path = _path(nfLv, nfZeros, index);
    }

    function one(TacitBlocksV2.ExodusNote memory n) internal pure returns (TacitBlocksV2.ExodusNote[] memory a) {
        a = new TacitBlocksV2.ExodusNote[](1);
        a[0] = n;
    }

    /// What note k pays, by the frozen pool's rate and the share of its worth the freeze set aside.
    function payoutOf(uint256 k) internal view returns (uint256 units, uint256 amount) {
        Note memory n = notes[k];
        (uint64 p, uint64 s) = chain.pools(n.asset);
        uint256 v = n.asset == ETH || n.asset == WST ? 1e5 : 1e8;
        units = n.value * (uint256(p) + v) / (uint256(s) + v);
        amount = units * chain.exodusHeld(n.asset) / p;
    }

    function balanceOf(bytes32 asset, address who) internal view returns (uint256) {
        return asset == ETH ? who.balance : _token(asset).balanceOf(who);
    }
}

contract TacitBlocksV2ExodusTest is ExodusWorld {
    address payable aliceOut = payable(address(0xA0));
    address payable bobOut = payable(address(0xB0));
    address payable carolOut = payable(address(0xC0));
    address copier = address(0xC0FFEE);

    // ── the freeze: when ──

    /// No queued entry, no freeze, however long nothing lands: an idle chain keeps running.
    function test_anIdleChainNeverFreezes() public {
        // a fresh chain with nothing queued
        TacitBlocksV2 idle = _deploy([NONE, NONE, NONE, NONE]);
        bytes memory genesis = _genesisBytes(address(idle));
        assertEq(sha256(abi.encodePacked("tacit-v2-state", genesis)), idle.state(), "the genesis bytes");
        vm.warp(now_() + 3650 days);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        idle.freeze(genesis, 0);
        // with the entry served, the world's chain is idle too
        Blk memory b = _still();
        vm.warp(queuedAt + FORCE + 1);
        bytes memory w = _words(b);
        bytes32[18] memory words = abi.decode(w, (bytes32[18]));
        words[1] = sha256(abi.encodePacked("tacit-v2-state", stateBytes));
        words[3] = chain.noteRoot();
        chain.land(abi.encode(words), _proofs(), _lists(b));
        assertEq(chain.queueDone(), chain.queued(), "served");
        vm.warp(now_() + 3650 days);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(stateBytes, 0);
    }

    /// The genesis state's bytes as the constructor digests them.
    function _genesisBytes(address c) internal view returns (bytes memory) {
        bytes32 id = sha256(abi.encodePacked("tacit-v2-chain", block.chainid, c));
        bytes memory recent = abi.encodePacked(new bytes(32 * 31), EMPTY_ROOT);
        return abi.encodePacked(
            EMPTY_ROOT,
            uint64(0),
            new bytes(1024),
            bytes32(0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c),
            uint64(1),
            recent,
            id,
            uint64(0),
            bytes32(0),
            new bytes(64)
        );
    }

    /// The oldest entry must have been overdue (FORCE_DELAY old) for all of EXODUS_AFTER, and no block may have landed for all of
    /// it: a second short of either is refused.
    function test_freezeWaitsForBothClocksToTheSecond() public {
        uint256 since = queuedAt + FORCE + uint256(30 days);
        uint256 landed = uint256(chain.lastLanded()) + uint256(30 days);
        assertGt(since, landed, "here the entry's clock is the later");
        vm.warp(since - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(stateBytes, 0);
        vm.warp(since);
        chain.freeze(stateBytes, 0);
        assertTrue(chain.frozen());
    }

    /// A landing does not reset the clock (an outside review's M-1): a prover with no competitor that lands a block now and then, each
    /// time reading only the junk entries ahead of the one that waits, used to keep the exodus shut as long as it liked. Now the oldest
    /// unreached entry decides: it waits FORCE_DELAY + EXODUS_AFTER at the most, whatever landed since.
    function test_aLandingDoesNotResetTheClock() public {
        for (uint256 i; i < 17; ++i) {
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), bytes1(uint8(i))));
        }
        vm.warp(queuedAt + FORCE + EXODUS_ALMOST());
        // a block that takes the 16 oldest entries, leaving the 17th, long overdue
        Blk memory b = _still();
        bytes memory w = _words(b);
        bytes32[18] memory words = abi.decode(w, (bytes32[18]));
        words[1] = sha256(abi.encodePacked("tacit-v2-state", stateBytes));
        words[3] = chain.noteRoot();
        words[10] = bytes32(uint256(16));
        words[11] = chain.queueHash(16);
        chain.land(abi.encode(words), _proofs(), _lists(b));
        assertEq(chain.queueDone(), 16);
        assertEq(chain.queued(), 18);
        // (the 17th entry is the oldest unreached one: posted with the others, so its clock is theirs)
        assertEq(chain.lastLanded(), queuedAt + FORCE + EXODUS_ALMOST());
        // entry 16 is the oldest unreached one, posted behind sixteen unread entries in the same second: its lag is theirs
        uint256 due = freezeTime() + 16 * 450;
        vm.warp(due - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(stateBytes, 0);
        vm.warp(due);
        chain.freeze(stateBytes, 0);
        assertTrue(chain.frozen());
    }

    /// Just under the exodus, 29 days on: the time of a landing that reads past the junk but not the waiting entry.
    function EXODUS_ALMOST() internal view returns (uint256) {
        return uint256(30 days) - 1 days;
    }

    /// A block that passes an entry over (the chain stuck for SKIP_AFTER) is a landing too, and moves nothing: the entry it leaves
    /// overdue counts from when it was posted.
    function test_aBlockThatPassesAnEntryOverDoesNotResetTheClock() public {
        for (uint256 i; i < 17; ++i) {
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), bytes1(uint8(i))));
        }
        uint256 before = freezeTime();
        uint256 a = uint256(chain.lastLanded()) + chain.SKIP_AFTER();
        uint256 b_ = queuedAt + FORCE + chain.SKIP_AFTER();
        uint256 t = a > b_ ? a : b_;
        vm.warp(t);
        // passes the queued deposit over unread and takes the next 16 entries, leaving the 18th overdue
        Blk memory b = _still();
        bytes32[18] memory words = abi.decode(_words(b), (bytes32[18]));
        words[1] = sha256(abi.encodePacked("tacit-v2-state", stateBytes));
        words[3] = chain.noteRoot();
        words[10] = bytes32(uint256(17));
        words[11] = chain.queueHash(17);
        words[12] |= bytes32(uint256(1) << 224);
        chain.land(abi.encode(words), _proofs(), _lists(b));
        assertEq(chain.queueDone(), 17);
        assertEq(chain.queued(), 18);
        uint256 landedAt = chain.lastLanded();
        assertEq(landedAt, t);
        assertLt(landedAt + uint256(30 days), before + uint256(30 days), "the landing is no later than the entry's clock");
        vm.warp(before - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(stateBytes, 0);
        vm.warp(before);
        chain.freeze(stateBytes, 0);
        assertTrue(chain.frozen());
    }

    /// Whoever proves blocks cannot keep the exodus shut by passing an entry over again and again (an outside review): each block
    /// of a run that passes entries over waits twice as long as the one before (7, 14, 28 days), the entry posted again at once
    /// keeps the run going however long the censor waits, and the fourth stall would wait 56 days to pass it over, so EXODUS_AFTER
    /// of it comes first and anyone freezes the chain.
    function test_aCensorPassingAnEntryOverRunsIntoTheExodus() public {
        uint256 run;
        for (uint256 wait = 7 days; wait <= 28 days; wait *= 2) {
            assertEq(chain.skipWait(), wait);
            uint256 at = _stuckFor(wait);
            vm.warp(at - 1);
            (bytes memory w, TacitBlocksV2.Lists memory l) = _passOver(at - 1);
            vm.expectRevert(TacitBlocksV2.BadSkip.selector); // a second early
            chain.land(w, _proofs(), l);
            vm.warp(at);
            (w, l) = _passOver(at);
            chain.land(w, _proofs(), l);
            assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), ++run);
            assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 104), at);
            vm.prank(bob);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), bytes1(uint8(run))));
        }
        assertEq(chain.skipWait(), 56 days);
        uint256 last = uint64(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 104);
        // a month and a second after the last pass the run still holds: its entry fell overdue within the month
        vm.warp(last + 30 days + 1);
        (bytes memory w2, TacitBlocksV2.Lists memory l2) = _passOver(last + 30 days + 1);
        vm.expectRevert(TacitBlocksV2.BadSkip.selector);
        chain.land(w2, _proofs(), l2);
        // and EXODUS_AFTER after the entry fell overdue, the chain freezes
        uint256 open = chain.queuedAt(chain.queueDone()) + FORCE + uint256(30 days);
        assertLt(open, _stuckFor(56 days), "the exodus opens first");
        vm.warp(open - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(stateBytes, 0);
        vm.warp(open);
        chain.freeze(stateBytes, 0);
        assertTrue(chain.frozen());
    }

    /// A run ends with a month in which no entry fell overdue: an entry first overdue EXODUS_AFTER after the last pass waits the
    /// first stall's week again, and one overdue a second sooner continues the run.
    function test_aMonthWithNoStallEndsTheRun() public {
        uint256 at = _stuckFor(7 days);
        vm.warp(at);
        (bytes memory w, TacitBlocksV2.Lists memory l) = _passOver(at);
        chain.land(w, _proofs(), l);
        assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), 1);
        assertEq(chain.skipWait(), 7 days, "an empty queue");
        uint256 snap = vm.snapshotState();
        vm.warp(at + uint256(30 days) - FORCE - 1);
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        assertEq(chain.skipWait(), 14 days);
        vm.revertToState(snap);
        vm.warp(at + uint256(30 days) - FORCE);
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        assertEq(chain.skipWait(), 7 days);
        uint256 next = _stuckFor(7 days);
        vm.warp(next);
        (w, l) = _passOver(next);
        chain.land(w, _proofs(), l);
        assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), 1, "a run of one again");
    }

    /// The earliest time a block may pass the queue's first entry over, the chain stuck for `wait`.
    function _stuckFor(uint256 wait) internal view returns (uint256) {
        uint256 a = uint256(chain.lastLanded()) + wait;
        uint256 b = chain.queuedAt(chain.queueDone()) + FORCE + wait;
        return a > b ? a : b;
    }

    /// A block timed `t` that passes the queue's first entry over unread and moves nothing.
    function _passOver(uint256 t) internal view returns (bytes memory, TacitBlocksV2.Lists memory) {
        Blk memory b = _still();
        b.time = t;
        bytes32[18] memory words = abi.decode(_words(b), (bytes32[18]));
        uint256 done = chain.queueDone() + 1;
        words[1] = chain.state();
        words[3] = chain.noteRoot();
        words[10] = bytes32(done);
        words[11] = chain.queueHash(done);
        words[12] |= bytes32(uint256(1) << 224);
        return (abi.encode(words), _lists(b));
    }

    /// Only the last state's own bytes freeze it, and only once.
    function test_freezeTakesTheStateBytesOnce() public {
        vm.warp(freezeTime());
        vm.expectRevert(TacitBlocksV2.BadState.selector);
        chain.freeze(bytes.concat(stateBytes, hex"00"), 0);
        bytes memory wrong = bytes.concat(stateBytes);
        wrong[1100] = 0x01; // the nullifier record count
        vm.expectRevert(TacitBlocksV2.BadState.selector);
        chain.freeze(wrong, 0);
        uint256 h = chain.height();
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.ExodusBegun(h, lv[32][0], nfLv[32][0]);
        chain.freeze(stateBytes, 0);
        assertEq(chain.noteRoot(), lv[32][0]);
        assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(19))))), notes.length);
        assertEq(vm.load(address(chain), bytes32(uint256(20))), nfLv[32][0]);
        assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(19)))) >> 64), nfValues.length);
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
            assertEq(p, pool[a]);
            assertEq(s, shares[a]);
            assertEq(chain.exodusHeld(bytes32(a + 1)), pool[a] * UNIT, "the pool's whole worth, the chain holding it");
        }
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        chain.freeze(stateBytes, 0);
    }

    // ── the freeze: what stops, what goes on ──

    function test_afterTheFreezeNothingLandsComesInOrQueues() public {
        _freeze();
        Blk memory b = _still();
        bytes memory w = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        bytes[] memory proofs = _proofs();
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        chain.land(w, proofs, l);
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        vm.prank(alice);
        chain.deposit{value: UNIT}(ETH, 1, 1, bytes32(uint256(9)), alice);
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0)));
    }

    /// Pending deposits go back at once, however fresh, the queued one too, and credits are withdrawn as ever.
    function test_afterTheFreezeReclaimsAndWithdrawsPayInFull() public {
        // before the freeze the queued deposit waits for its entry
        vm.warp(freezeTime() - 1);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)), alice);
        // a deposit made a second before the freeze
        _deposit(ETH, pendingShares, PENDING, bytes32(uint256(0xf2e5)));
        vm.warp(freezeTime());
        chain.freeze(stateBytes, 0);
        (, uint40 madeAt,) = chain.pending(chain.depositKey(ETH, pendingShares, PENDING, bytes32(uint256(0xf2e5)), alice));
        assertLt(now_(), uint256(madeAt) + chain.RECLAIM_AFTER(), "the fresh deposit is not old");
        uint256 before = alice.balance;
        chain.reclaim(ETH, pendingShares, PENDING, bytes32(uint256(0xf2e5)), alice);
        chain.reclaim(ETH, pendingShares, PENDING, bytes32(uint256(0xbe7)), alice);
        assertEq(alice.balance - before, 2 * PENDING * UNIT);
        (,, uint56 forced) = chain.pending(chain.depositKey(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)), alice));
        assertGt(forced, chain.queueDone(), "its entry is still ahead of the chain");
        before = dai.balanceOf(alice);
        chain.reclaim(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)), alice);
        assertEq(dai.balanceOf(alice) - before, QUEUED * UNIT);
        before = carol.balance;
        chain.withdraw(ETH, carol);
        assertEq(carol.balance - before, CREDIT * UNIT);
        assertEq(chain.pendingIn(ETH), 0);
        assertEq(chain.pendingIn(DAI), 0);
        assertEq(chain.totalOwed(ETH), 0);
        assertEq(address(chain).balance, pool[0] * UNIT, "the pool's worth, set aside for the notes");
    }

    /// The freeze sets aside each pool's worth, whatever was pending or credited: those stay outside it.
    function test_theFreezeSetsAsideNoPendingDepositOrCredit() public {
        _freeze();
        assertEq(address(chain).balance, (pool[0] + PENDING + CREDIT) * UNIT);
        assertEq(chain.exodusHeld(ETH), pool[0] * UNIT);
        assertEq(dai.balanceOf(address(chain)), (pool[2] + QUEUED) * UNIT);
        assertEq(chain.exodusHeld(DAI), pool[2] * UNIT);
    }

    // ── binding ──

    function test_bindingNeedsTheFreezeAndAnOldEnoughCommitment() public {
        bytes32 secret = secretOf(0);
        chain.commit(commitmentOf(secret, aliceOut));
        uint256 committed = now_();
        vm.expectRevert(TacitBlocksV2.NotFrozen.selector);
        chain.bind(secret, nkFor(secret), aliceOut);
        _freeze();
        // a commitment made just now waits REVEAL_DELAY to the second
        chain.commit(commitmentOf(secret, bobOut));
        uint256 fresh = now_();
        vm.warp(fresh + uint256(1 hours) - 1);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.bind(secret, nkFor(secret), bobOut);
        // none at all
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.bind(secret, nkFor(secret), carolOut);
        // the one made before the freeze binds
        assertLt(committed + uint256(1 hours), now_());
        bytes32 owner = ownerOf(0);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.Bound(owner, aliceOut, committed);
        chain.bind(secret, nkFor(secret), aliceOut);
        (address to, uint40 committedAt, uint40 boundAt) = chain.bindings(ownerOf(0));
        assertEq(to, aliceOut);
        assertEq(committedAt, committed);
        assertEq(boundAt, now_());
        assertEq(vm.load(address(chain), keccak256(abi.encode(ownerOf(0), uint256(24)))), nkFor(secret));
    }

    /// A commitment keeps the first time it was made.
    function test_aCommitmentKeepsItsFirstTime() public {
        bytes32 c = commitmentOf(secretOf(0), aliceOut);
        chain.commit(c);
        uint256 first = now_();
        vm.warp(first + 5 days);
        chain.commit(c);
        assertEq(chain.commits(c), first);
    }

    /// Nowhere a payout could not leave: zero, the chain, its tokens.
    function test_bindingToADeadEndIsRefused() public {
        _freeze();
        address[5] memory dead = [address(0), address(chain), address(tac), address(dai), address(wst)];
        for (uint256 i; i < dead.length; ++i) {
            chain.commit(commitmentOf(secretOf(0), dead[i]));
        }
        vm.warp(now_() + 1 hours);
        for (uint256 i; i < dead.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.bind(secretOf(0), nkFor(secretOf(0)), dead[i]);
        }
    }

    /// One who copies the secret off a reveal commits after the owner did: the copier can neither bind over the owner nor, having
    /// bound first while the owner's reveal waited, keep the binding: the owner's earlier commitment takes it back.
    function test_aCopierNeverOvertakesTheOwner() public {
        bytes32 secret = secretOf(1);
        chain.commit(commitmentOf(secret, bobOut));
        _freeze();
        vm.warp(now_() + 1 hours);
        chain.bind(secret, nkFor(secret), bobOut);
        // the copier saw the secret: a later commitment does not bind over the owner's
        vm.prank(copier);
        chain.commit(commitmentOf(secret, copier));
        vm.warp(now_() + 1 hours);
        vm.expectRevert(TacitBlocksV2.AlreadyBound.selector);
        chain.bind(secret, nkFor(secret), copier);
        // nor does the owner's own commitment again (not earlier)
        vm.expectRevert(TacitBlocksV2.AlreadyBound.selector);
        chain.bind(secret, nkFor(secret), bobOut);
    }

    function test_anEarlierCommitmentTakesTheBindingBack() public {
        bytes32 secret = secretOf(1);
        chain.commit(commitmentOf(secret, bobOut));
        uint256 ownerCommitted = now_();
        vm.warp(now_() + 10);
        chain.commit(commitmentOf(secret, copier));
        _freeze();
        vm.warp(now_() + 1 hours);
        // the copier binds first
        chain.bind(secret, nkFor(secret), copier);
        vm.warp(now_() + uint256(1 days) - 1);
        // nothing pays before the binding settles
        {
            bytes32 o_ = ownerOf(1);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(1));
            vm.expectRevert(TacitBlocksV2.NotBound.selector);
            chain.exit(o_, e_);
        }
        // the owner's earlier commitment takes it back, and its binding settles anew
        chain.bind(secret, nkFor(secret), bobOut);
        (address to, uint40 committedAt, uint40 boundAt) = chain.bindings(ownerOf(1));
        assertEq(to, bobOut);
        assertEq(committedAt, ownerCommitted);
        assertEq(boundAt, now_());
        vm.warp(now_() + uint256(1 days) - 1);
        {
            bytes32 o_ = ownerOf(1);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(1));
            vm.expectRevert(TacitBlocksV2.NotBound.selector);
            chain.exit(o_, e_);
        }
        vm.warp(now_() + 1);
        chain.exit(ownerOf(1), one(exitOf(1)));
        (uint256 units, uint256 amount) = payoutOf(1);
        assertGt(units, 0);
        assertEq(chain.owed(ETH, bobOut), amount);
        assertEq(chain.owed(ETH, copier), 0);
    }

    /// A payout does not fix a copier's binding. The owner committed before revealing its secret on another deployment its seed's
    /// notes share it with; the copier read it there and committed later, then bound first here and, a day on, sent the exit of the
    /// one note of the owner's whose opening it knew (it sent that note) to fix the binding. The owner's earlier commitment still takes
    /// the binding back: that note stays paid to the copier, and every other note pays the owner.
    function test_aPayoutDoesNotFixACopiersBinding() public {
        bytes32 secret = secretOf(1);
        chain.commit(commitmentOf(secret, bobOut));
        vm.warp(now_() + 10);
        vm.prank(copier);
        chain.commit(commitmentOf(secret, copier));
        _freeze();
        vm.warp(now_() + 1 hours);
        chain.bind(secret, nkFor(secret), copier);
        vm.warp(now_() + uint256(1 days));
        chain.exit(ownerOf(1), one(exitOf(6)));
        (, uint256 sent) = payoutOf(6);
        assertEq(chain.owed(TAC, copier), sent, "the note the copier knew paid it");
        // the owner binds with its earlier commitment, and its binding settles anew
        chain.bind(secret, nkFor(secret), bobOut);
        (address to,, uint40 boundAt) = chain.bindings(ownerOf(1));
        assertEq(to, bobOut);
        assertEq(boundAt, now_());
        // the copier cannot take it back
        vm.expectRevert(TacitBlocksV2.AlreadyBound.selector);
        chain.bind(secret, nkFor(secret), copier);
        vm.warp(now_() + uint256(1 days));
        chain.exit(ownerOf(1), one(exitOf(1)));
        (, uint256 owner1) = payoutOf(1);
        assertEq(chain.owed(ETH, bobOut), owner1, "the owner's other notes pay the owner");
        assertEq(chain.owed(ETH, copier), 0);
        bytes32 o_ = ownerOf(1);
        TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(6));
        vm.expectRevert(TacitBlocksV2.AlreadyExited.selector);
        chain.exit(o_, e_);
    }

    /// A secret that is not a canonical digest has no owner key.
    function test_aSecretNotCanonicalIsRefused() public {
        bytes32 bad = bytes32(uint256(secretOf(0)) | (uint256(0xffffffff) << 224));
        chain.commit(commitmentOf(bad, aliceOut));
        _freeze();
        vm.warp(now_() + 1 hours);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        chain.bind(bad, nkFor(bad), aliceOut);
    }

    // ── exits ──

    /// Every unspent note of every owner pays what the frozen rate says, to its owner's address, through `withdraw`; together
    /// they pay at most each pool's worth.
    function test_everyUnspentNoteExitsAndPaysItsShare() public {
        _bindSettled(0, aliceOut);
        chain.commit(commitmentOf(secretOf(1), bobOut));
        chain.commit(commitmentOf(secretOf(2), carolOut));
        vm.warp(now_() + 1 hours);
        chain.bind(secretOf(1), nkFor(secretOf(1)), bobOut);
        chain.bind(secretOf(2), nkFor(secretOf(2)), carolOut);
        vm.warp(now_() + 1 days);
        address payable[3] memory outs = [aliceOut, bobOut, carolOut];
        uint256[4] memory paid;
        for (uint256 k; k < notes.length; ++k) {
            Note memory n = notes[k];
            if (n.spent || n.value == 0) continue;
            (uint256 units, uint256 amount) = payoutOf(k);
            assertEq(amount, units * UNIT, "the chain held each pool's worth");
            uint256 owedBefore = chain.owed(n.asset, outs[n.who]);
            bytes32 owner = ownerOf(n.who);
            bytes32 nf = nullifierOf(k);
            TacitBlocksV2.ExodusNote[] memory e = one(exitOf(k));
            vm.expectEmit(address(chain));
            emit TacitBlocksV2.Exited(owner, nf, n.asset, units, amount);
            chain.exit(owner, e);
            assertEq(chain.owed(n.asset, outs[n.who]) - owedBefore, amount);
            assertTrue(chain.exited(nullifierOf(k)));
            paid[uint256(n.asset) - 1] += amount;
        }
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            assertLe(paid[a], pool[a] * UNIT, "never more than the pool's worth");
            // the notes held every share, so all but rounding and the virtual part of the pool is paid
            uint256 v = a == 0 || a == 3 ? 1e5 : 1e8;
            assertGe(paid[a], (pool[a] - (pool[a] + v) * v / (shares[a] + v) - 4) * UNIT, "all but the virtual share's part");
            for (uint256 w; w < 3; ++w) {
                uint256 o = chain.owed(asset, outs[w]);
                uint256 before = balanceOf(asset, outs[w]);
                chain.withdraw(asset, outs[w]);
                assertEq(balanceOf(asset, outs[w]) - before, o);
            }
        }
        // what stays: the pending deposits and carol's credit, whole, and the dust the rounding left
        chain.reclaim(ETH, pendingShares, PENDING, bytes32(uint256(0xbe7)), alice);
        chain.reclaim(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)), alice);
        chain.withdraw(ETH, carol);
        assertEq(chain.totalOwed(ETH), 0);
        assertEq(chain.pendingIn(ETH), 0);
    }

    function test_aSpentNoteNeverExits() public {
        _bindSettled(0, aliceOut);
        TacitBlocksV2.ExodusNote memory n = exitOf(2);
        assertTrue(notes[2].spent);
        // the record just below its nullifier points at it: not past it
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(n);
            vm.expectRevert(TacitBlocksV2.BadWitness.selector);
            chain.exit(o_, e_);
        }
        // its own record: not below it
        bytes32 nf = nullifierOf(2);
        uint256 own;
        for (uint256 i; i < nfValues.length; ++i) {
            if (nfValues[i] == nf) own = i;
        }
        assertGt(own, 0);
        n.lowValue = nf;
        n.lowNext = nfNexts[own];
        n.lowIndex = own;
        n.lowPath = _path(nfLv, nfZeros, own);
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(n);
            vm.expectRevert(TacitBlocksV2.BadWitness.selector);
            chain.exit(o_, e_);
        }
        // a record that skips it: not in the tree
        n = exitOf(2);
        n.lowNext = nfNexts[own];
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(n);
            vm.expectRevert(TacitBlocksV2.BadWitness.selector);
            chain.exit(o_, e_);
        }
        // the other two spent notes, by their owners
        _bindSettled(1, bobOut);
        {
            bytes32 o_ = ownerOf(1);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(5));
            vm.expectRevert(TacitBlocksV2.BadWitness.selector);
            chain.exit(o_, e_);
        }
        _bindSettled(2, carolOut);
        {
            bytes32 o_ = ownerOf(2);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(11));
            vm.expectRevert(TacitBlocksV2.BadWitness.selector);
            chain.exit(o_, e_);
        }
    }

    function test_aNoteExitsOnce() public {
        _bindSettled(0, aliceOut);
        chain.exit(ownerOf(0), one(exitOf(0)));
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(0));
            vm.expectRevert(TacitBlocksV2.AlreadyExited.selector);
            chain.exit(o_, e_);
        }
        // twice in one batch it pays once (the repeat is passed over), and the same batch again pays nothing, so it is refused
        TacitBlocksV2.ExodusNote[] memory twice = new TacitBlocksV2.ExodusNote[](2);
        twice[0] = exitOf(4);
        twice[1] = exitOf(4);
        vm.recordLogs();
        chain.exit(ownerOf(0), twice);
        assertEq(_exitedLogs(), 1, "one Exited for the note given twice");
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = twice;
            vm.expectRevert(TacitBlocksV2.AlreadyExited.selector);
            chain.exit(o_, e_);
        }
    }

    function _exitedLogs() internal returns (uint256 n) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == TacitBlocksV2.Exited.selector) ++n;
        }
    }

    /// A note exited ahead of a batch that holds it (anyone may send an exit, and it pays the same binding) is passed over: the rest
    /// of the batch still pays, and the owner's gas for it is not lost.
    function test_aBatchWhoseNoteExitedAheadOfItPaysTheRest() public {
        _bindSettled(0, aliceOut);
        TacitBlocksV2.ExodusNote[] memory batch = new TacitBlocksV2.ExodusNote[](3);
        batch[0] = exitOf(0);
        batch[1] = exitOf(4);
        batch[2] = exitOf(7);
        vm.prank(address(0xBAD));
        chain.exit(ownerOf(0), one(exitOf(7)));
        vm.recordLogs();
        chain.exit(ownerOf(0), batch);
        assertEq(_exitedLogs(), 2, "the two notes not exited yet");
        assertTrue(chain.exited(hasher.nullifier(nkFor(secretOf(0)), 0)) && chain.exited(hasher.nullifier(nkFor(secretOf(0)), 4)));
    }

    /// A token balance the freeze cannot read refuses the freeze (to be sent again), never fixes that asset's payout at zero.
    function test_aBalanceTheFreezeCannotReadRefusesIt() public {
        vm.warp(freezeTime());
        vm.mockCallRevert(address(dai), abi.encodeWithSignature("balanceOf(address)", address(chain)), "");
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BalanceUnread.selector, address(dai)));
        chain.freeze(stateBytes, 0);
        vm.clearMockedCalls();
        chain.freeze(stateBytes, 0);
        assertGt(chain.exodusHeld(DAI), 0, "read once the call answers");
    }

    /// The opening, the position and the path must each be the note's.
    function test_aWrongOpeningPositionOrPathIsRefused() public {
        _bindSettled(0, aliceOut);
        bytes32 owner = ownerOf(0);
        TacitBlocksV2.ExodusNote memory n = exitOf(0);
        n.value += 1;
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        n = exitOf(0);
        n.rho[2] ^= 1;
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        n = exitOf(0);
        n.asset = TAC;
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        n = exitOf(0);
        n.siblings[7] = bytes32(uint256(n.siblings[7]) ^ 1);
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        // its path at another position (the nullifier changes with it)
        n = exitOf(0);
        n.position = 1;
        (n.lowValue, n.lowNext, n.lowIndex, n.lowPath) = lowOf(hasher.nullifier(nkFor(secretOf(0)), 1));
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        // past the frozen count
        n = exitOf(0);
        n.position = notes.length;
        vm.expectRevert(TacitBlocksV2.BadNote.selector);
        chain.exit(owner, one(n));
        // a nullifier record past the frozen count
        n = exitOf(0);
        n.lowIndex = nfValues.length;
        vm.expectRevert(TacitBlocksV2.BadWitness.selector);
        chain.exit(owner, one(n));
        // the note itself
        chain.exit(owner, one(exitOf(0)));
    }

    /// An owner's binding pays its own notes only: another owner's note is not in the tree under its key.
    function test_anotherOwnersNoteIsRefused() public {
        _bindSettled(0, aliceOut);
        // bob's note under alice's binding
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(1));
            vm.expectRevert(TacitBlocksV2.BadNote.selector);
            chain.exit(o_, e_);
        }
        // under bob's key, bound to nothing
        {
            bytes32 o_ = ownerOf(1);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(1));
            vm.expectRevert(TacitBlocksV2.NotBound.selector);
            chain.exit(o_, e_);
        }
    }

    function test_nothingPaysBeforeTheFreezeOrForNothing() public {
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(0));
            vm.expectRevert(TacitBlocksV2.NotFrozen.selector);
            chain.exit(o_, e_);
        }
        _bindSettled(0, aliceOut);
        // a note worth nothing
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(exitOf(10));
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.exit(o_, e_);
        }
        // no note
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = new TacitBlocksV2.ExodusNote[](0);
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.exit(o_, e_);
        }
        TacitBlocksV2.ExodusNote memory n = exitOf(0);
        n.asset = bytes32(uint256(5));
        {
            bytes32 o_ = ownerOf(0);
            TacitBlocksV2.ExodusNote[] memory e_ = one(n);
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
            chain.exit(o_, e_);
        }
    }

    /// Anyone may send an owner's exits; they pay its binding all the same.
    function test_anyoneMaySendAnExit() public {
        _bindSettled(0, aliceOut);
        vm.prank(copier);
        chain.exit(ownerOf(0), one(exitOf(4)));
        (, uint256 amount) = payoutOf(4);
        assertEq(chain.owed(TAC, aliceOut), amount);
        assertEq(chain.owed(TAC, copier), 0);
    }

    // ── a shortfall ──

    /// Where the chain holds less than a pool's worth at the freeze, every exit of the asset pays the same share of what it would,
    /// fixed then, and together they stay within what was held; pending deposits and credits are untouched.
    function test_aShortfallScalesEveryExitAlike() public {
        uint256 loss = 1e8 * UNIT + 12345;
        vm.deal(address(chain), address(chain).balance - loss);
        deal(address(tac), address(chain), tac.balanceOf(address(chain)) - 3e10 * UNIT);
        _bindSettled(0, aliceOut);
        uint256 heldEth = pool[0] * UNIT - loss;
        assertEq(chain.exodusHeld(ETH), heldEth);
        assertEq(chain.exodusHeld(TAC), (pool[1] - 3e10) * UNIT);
        chain.commit(commitmentOf(secretOf(1), bobOut));
        chain.commit(commitmentOf(secretOf(2), carolOut));
        vm.warp(now_() + 1 hours);
        chain.bind(secretOf(1), nkFor(secretOf(1)), bobOut);
        chain.bind(secretOf(2), nkFor(secretOf(2)), carolOut);
        vm.warp(now_() + 1 days);
        uint256 paidEth;
        uint256 paidTac;
        for (uint256 k; k < notes.length; ++k) {
            Note memory n = notes[k];
            if (n.spent || n.value == 0 || (n.asset != ETH && n.asset != TAC)) continue;
            (uint256 units, uint256 amount) = payoutOf(k);
            uint256 held = chain.exodusHeld(n.asset);
            uint256 p = n.asset == ETH ? pool[0] : pool[1];
            assertEq(amount, units * held / p);
            assertLt(amount, units * UNIT);
            chain.exit(ownerOf(n.who), one(exitOf(k)));
            if (n.asset == ETH) paidEth += amount;
            else paidTac += amount;
        }
        assertLe(paidEth, heldEth);
        assertLe(paidTac, chain.exodusHeld(TAC));
        // everything owed is still there: the payouts, the pending deposit, carol's credit
        assertGe(address(chain).balance, chain.totalOwed(ETH) + chain.pendingIn(ETH) * UNIT);
        uint256 before = alice.balance;
        chain.reclaim(ETH, pendingShares, PENDING, bytes32(uint256(0xbe7)), alice);
        assertEq(alice.balance - before, PENDING * UNIT);
        before = carol.balance;
        chain.withdraw(ETH, carol);
        assertEq(carol.balance - before, CREDIT * UNIT);
        chain.withdraw(ETH, aliceOut);
        chain.withdraw(ETH, bobOut);
        chain.withdraw(ETH, carolOut);
        assertEq(chain.totalOwed(ETH), 0);
    }

    /// Governance after the freeze: a TAC switch is refused (an exodus is paid in the token the chain held when it froze, so a switch then
    /// would strand it), and retiring and verifier drops change nothing an exit does.
    function test_governanceAfterTheFreezeReachesNoExit() public {
        _bindSettled(0, aliceOut);
        chain.exit(ownerOf(0), one(exitOf(4)));
        vm.startPrank(gov);
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        chain.switchTac();
        chain.retire(address(v1)); // any contract that is no dead end
        chain.scheduleDrop(1);
        vm.stopPrank();
        vm.warp(now_() + uint256(7 days));
        chain.drop();
        assertEq(chain.tacToken(), address(tac), "the token the chain froze with");
        chain.commit(commitmentOf(secretOf(1), bobOut));
        vm.warp(now_() + 1 hours);
        chain.bind(secretOf(1), nkFor(secretOf(1)), bobOut);
        vm.warp(now_() + 1 days);
        chain.exit(ownerOf(1), one(exitOf(6)));
        (, uint256 amount) = payoutOf(6);
        chain.withdraw(TAC, bobOut);
        assertEq(TokenV2(address(tac)).balanceOf(bobOut), amount);
        (, amount) = payoutOf(4);
        chain.withdraw(TAC, aliceOut);
        assertEq(TokenV2(address(tac)).balanceOf(aliceOut), amount);
    }

    // ── gas ──

    /// What the exodus costs, for the record (forge test -vv prints it).
    function test_gas() public {
        bytes32 c = commitmentOf(secretOf(0), aliceOut);
        uint256 g = gasleft();
        chain.commit(c);
        uint256 commitGas = g - gasleft();
        vm.warp(freezeTime());
        bytes memory s = stateBytes;
        g = gasleft();
        chain.freeze(s, 0);
        uint256 freezeGas = g - gasleft();
        g = gasleft();
        chain.bind(secretOf(0), nkFor(secretOf(0)), aliceOut);
        uint256 bindGas = g - gasleft();
        vm.warp(now_() + 1 days);
        TacitBlocksV2.ExodusNote[] memory single = one(exitOf(0));
        g = gasleft();
        chain.exit(ownerOf(0), single);
        uint256 exitGas = g - gasleft();
        TacitBlocksV2.ExodusNote[] memory batch = new TacitBlocksV2.ExodusNote[](2);
        batch[0] = exitOf(4);
        batch[1] = exitOf(7);
        g = gasleft();
        chain.exit(ownerOf(0), batch);
        uint256 batchGas = g - gasleft();
        console2.log("commit gas", commitGas, "calldata bytes", abi.encodeCall(chain.commit, (c)).length);
        console2.log("freeze gas", freezeGas, "calldata bytes", abi.encodeCall(chain.freeze, (stateBytes, 0)).length);
        console2.log("bind gas", bindGas, "calldata bytes", abi.encodeCall(chain.bind, (secretOf(0), nkFor(secretOf(0)), aliceOut)).length);
        console2.log("exit (one note) gas", exitGas, "calldata bytes", abi.encodeCall(chain.exit, (ownerOf(0), single)).length);
        console2.log("exit (two notes) gas", batchGas, "calldata bytes", abi.encodeCall(chain.exit, (ownerOf(0), batch)).length);
    }
}
