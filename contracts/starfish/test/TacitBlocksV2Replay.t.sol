// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Lands the block program's random runs on the contract: test/fixtures/tacit-blocks-v2-random.dat holds them as
///         `contracts/starfish/block` (its test `random_fixture`, the engine in `src/tests/engine.rs`) made, checked and published
///         them under a stand-in relation, every block proof a stub. Each run gets a fresh contract where the program bound its
///         spends, with the run's first caps; before each block the caps governance set, deposits, queue entries, reclaims and
///         withdrawals the run made go to
///         the contract as they did there (and those it says the contract refuses must be refused with the error it names), then
///         the block lands with the refund address of each deposit it takes in. A block that passes queue entries over unread (after
///         a stall the run made) comes with its words naming the moment before it could, which must be refused first, at the
///         record's time (`BadSkip`). After every block the contract's state, note root,
///         every asset's pool, `inChain` (within its cap), `pendingIn`, queue and height must be the program's, every credit what
///         the published exits make it and `totalOwed` their sum, and every asset's balance exactly what the chain answers for:
///         `inChain + pendingIn` plus what is owed and not withdrawn. Set TACIT_V2_REPLAY to another file under test/fixtures (the
///         Rust test's TACIT_V2_REPLAY_OUT) to land a larger set, with `--gas-limit 9223372036854775807` (each run costs about
///         12M gas, and the default limit is 2^30).
contract TacitBlocksV2ReplayTest is Test {
    string constant FIXTURE = "test/fixtures/tacit-blocks-v2-random.dat";
    uint256 constant UNIT = 1e10;
    uint256 constant MEMO_LEN = 1152;
    address gov = address(0x60F);
    address anyone = address(0x1A2D);

    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    TurnsStub turns;
    address[] verifiers;
    address[] people;
    bytes32 relation;
    bytes32 emptyRoot;

    /// The run being replayed.
    TacitBlocksV2 chain;
    /// What exits have credited each person in each asset (base units), less what they withdrew.
    uint256[4][] ghost;
    /// The run's caps, in value units, as governance last set them, and the most each has been.
    uint64[4] caps;
    uint64[4] ceiling;
    uint256 landed;
    /// Over all runs: blocks that passed queue entries over unread, the entries they passed over, and their words named too early,
    /// refused.
    uint256 skipping;
    uint256 passedOver;
    uint256 early;
    uint256 moved;
    uint256 recaps;

    function setUp() public {
        vm.chainId(31337);
        verifiers.push(address(new BlockVerifierStub()));
        verifiers.push(address(new BlockVerifierStub()));
        turns = new TurnsStub();
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
    }

    function test_landsTheProgramsRandomRuns() public {
        string memory path = vm.envOr("TACIT_V2_REPLAY", string(FIXTURE));
        bytes memory f = vm.readFileBinary(path);
        uint256 pos;
        assertEq(_uint(f, pos, 4), uint32(bytes4("TV2R")), "a replay fixture");
        assertEq(_uint(f, 4, 1), 4, "its version");
        uint256 n = _uint(f, 5, 1);
        pos = 6;
        for (uint256 i; i < n; ++i) {
            people.push(address(uint160(_uint(f, pos, 20))));
            pos += 20;
        }
        relation = bytes32(_uint(f, pos, 32));
        emptyRoot = bytes32(_uint(f, pos + 32, 32));
        pos += 64;
        uint256 runs = _uint(f, pos, 4);
        pos += 4;
        uint256 blocks;
        for (uint256 r; r < runs; ++r) {
            uint256 len = _uint(f, pos, 4);
            // each run in its own call, so its memory starts afresh, and its copy here is let go after it
            uint256 free;
            assembly {
                free := mload(0x40)
            }
            blocks += this.replayRun(_copy(f, pos + 4, len));
            assembly {
                mstore(0x40, free)
            }
            pos += 4 + len;
        }
        assertEq(pos, f.length, "nothing after the runs");
        assertGt(runs, 0);
        emit log_named_uint("runs", runs);
        emit log_named_uint("blocks landed", blocks);
        emit log_named_uint("blocks passing entries over", skipping);
        emit log_named_uint("entries passed over", passedOver);
        emit log_named_uint("words too early, refused", early);
        emit log_named_uint("successor totals credited", moved);
        emit log_named_uint("caps set anew", recaps);
        if (keccak256(bytes(path)) == keccak256(bytes(FIXTURE))) {
            assertGt(skipping, 0, "the fixture's runs pass entries over");
            assertGt(early, 0, "and land words too early for that, refused");
            assertGt(moved, 0, "and move notes to successors");
            assertGt(recaps, 0, "and set the caps anew");
        }
    }

    /// One run: a fresh contract at the run's lander, then every block. Returns how many blocks landed.
    function replayRun(bytes memory b) external returns (uint256) {
        require(msg.sender == address(this));
        uint256 seed = _uint(b, 0, 8);
        vm.warp(_uint(b, 8, 8));
        address lander = address(uint160(_uint(b, 16, 20)));
        for (uint256 a; a < 4; ++a) {
            caps[a] = uint64(_uint(b, 68 + 8 * a, 8));
        }
        ceiling = caps;
        _deploy(lander);
        assertEq(chain.state(), bytes32(_uint(b, 36, 32)), "genesis");
        assertEq(chain.caps(), _packed(), "the caps");
        delete ghost;
        for (uint256 i; i < people.length; ++i) {
            ghost.push();
        }
        landed = 0;
        uint256 count = _uint(b, 100, 4);
        uint256 pos = 104;
        for (uint256 k; k < count; ++k) {
            pos = _block(b, pos, string.concat("seed ", vm.toString(seed), ", record ", vm.toString(k), ": "));
        }
        assertEq(pos, b.length, "nothing after the run's blocks");
        // the run ends with every deposit back and every credit withdrawn: what the contract holds is the pools
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            assertEq(chain.pendingIn(asset), 0, "no deposit left");
            assertEq(chain.totalOwed(asset), 0, "no credit left");
            assertEq(_balance(a, address(chain)), chain.inChain(asset) * UNIT, "the pools alone are held");
        }
        return landed;
    }

    /// The run's caps in base units (none for a cap of u64's most).
    function _base() internal view returns (uint256[4] memory base) {
        for (uint256 a; a < 4; ++a) {
            base[a] = caps[a] == type(uint64).max ? type(uint256).max : uint256(caps[a]) * UNIT;
        }
    }

    /// The run's caps as the contract packs them (word 17).
    function _packed() internal view returns (bytes32) {
        return bytes32((uint256(caps[0]) << 192) | (uint256(caps[1]) << 128) | (uint256(caps[2]) << 64) | uint256(caps[3]));
    }

    /// The run's contract at its lander, with its caps.
    function _deploy(address lander) internal {
        uint256[4] memory base = _base();
        deployCodeTo(
            "TacitBlocksV2.sol:TacitBlocksV2",
            abi.encode(verifiers, gov, relation, address(turns), uint256(600), uint256(10 minutes), address(tac), address(dai), address(wst), emptyRoot, base, bytes32(0), address(new TacitV2Hasher()), uint256(0), uint256(0)),
            lander
        );
        chain = TacitBlocksV2(lander);
    }

    /// One record: the operations before a block, the block (when one lands), and what the program says after it.
    function _block(bytes memory b, uint256 pos, string memory where) internal returns (uint256) {
        vm.warp(_uint(b, pos, 8));
        uint256 landAt = _uint(b, pos + 8, 8);
        uint256 ops = _uint(b, pos + 16, 4);
        pos += 20;
        for (uint256 i; i < ops; ++i) {
            pos = _op(b, pos, where);
        }
        if (_uint(b, pos, 1) == 1) {
            pos = _land(b, pos + 1, landAt);
        } else {
            pos += 1;
        }
        // what the program says after it
        assertEq(chain.state(), bytes32(_uint(b, pos, 32)), string.concat(where, "state"));
        assertEq(chain.noteRoot(), bytes32(_uint(b, pos + 32, 32)), string.concat(where, "note root"));
        pos += 64;
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            (uint64 p, uint64 s) = chain.pools(asset);
            assertEq(p, _uint(b, pos + 16 * a, 8), string.concat(where, "pool"));
            assertEq(s, _uint(b, pos + 16 * a + 8, 8), string.concat(where, "shares"));
            assertEq(chain.inChain(asset), p, string.concat(where, "what the chain holds for the notes is the pool"));
            assertLe(p, ceiling[a], string.concat(where, "the pool within the most its cap has been"));
            assertEq(chain.pendingIn(asset), _uint(b, pos + 64 + 8 * a, 8), string.concat(where, "pending deposits"));
        }
        pos += 96;
        assertEq(chain.queued(), _uint(b, pos, 8), string.concat(where, "queued"));
        assertEq(chain.queueDone(), _uint(b, pos + 8, 8), string.concat(where, "queue done"));
        assertEq(chain.height(), _uint(b, pos + 16, 8), string.concat(where, "height"));
        _books(where);
        return pos + 24;
    }

    /// Every credit is what the published exits made it less what was withdrawn, and every asset's balance is exactly what the
    /// chain answers for.
    function _books(string memory where) internal view {
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 owed;
            for (uint256 w; w < people.length; ++w) {
                assertEq(chain.owed(asset, people[w]), ghost[w][a], string.concat(where, "a credit"));
                owed += ghost[w][a];
            }
            assertEq(chain.totalOwed(asset), owed, string.concat(where, "the credits' sum"));
            assertEq(_balance(a, address(chain)), (chain.inChain(asset) + chain.pendingIn(asset)) * UNIT + owed, string.concat(where, "the balance is what the chain answers for"));
        }
    }

    function _op(bytes memory b, uint256 pos, string memory where) internal returns (uint256) {
        uint256 kind = _uint(b, pos, 1);
        if (kind == 1) {
            _make(people[_uint(b, pos + 1, 1)], _copy(b, pos + 2, 128));
            return pos + 130;
        }
        if (kind == 2) {
            address who = people[_uint(b, pos + 1, 1)];
            uint256 expect = _uint(b, pos + 2, 1);
            uint256 len = _uint(b, pos + 4, 4);
            bytes memory p = _copy(b, pos + 8, len);
            if (_uint(b, pos + 3, 1) == 1) p = _expand(p);
            uint256 before = chain.queued();
            vm.prank(who);
            if (expect == 0) {
                chain.force(p);
                assertEq(chain.queued(), before + 1, string.concat(where, "queued"));
            } else {
                vm.expectRevert(expect == 1 ? TacitBlocksV2.NotDepositor.selector : TacitBlocksV2.DepositQueued.selector);
                chain.force(p);
            }
            return pos + 8 + len;
        }
        if (kind == 3) {
            uint256 expect = _uint(b, pos + 1, 1);
            address refund = people[_uint(b, pos + 2, 1)];
            bytes memory r = _copy(b, pos + 3, 128);
            (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(r, (bytes32, uint256, bytes32, uint256));
            (address kept,,) = chain.pending(_key(r, refund));
            assertEq(kept, refund, string.concat(where, "a reclaim of a pending deposit"));
            if (expect == 0) {
                uint256 a = uint256(asset) - 1;
                uint256 before = _balance(a, refund);
                vm.prank(anyone); // anyone may send a deposit back
                chain.reclaim(asset, shares, amount, body, refund);
                assertEq(_balance(a, refund) - before, amount * UNIT, string.concat(where, "a reclaim pays its refund address"));
                (kept,,) = chain.pending(_key(r, refund));
                assertEq(kept, address(0));
            } else {
                vm.expectRevert(expect == 1 ? TacitBlocksV2.TooSoon.selector : TacitBlocksV2.DepositQueued.selector);
                chain.reclaim(asset, shares, amount, body, refund);
            }
            return pos + 131;
        }
        if (kind == 5) {
            // governance sets the caps
            for (uint256 a; a < 4; ++a) {
                caps[a] = uint64(_uint(b, pos + 1 + 8 * a, 8));
                if (caps[a] > ceiling[a]) ceiling[a] = caps[a];
            }
            vm.prank(gov);
            chain.setCaps(_base());
            assertEq(chain.caps(), _packed(), string.concat(where, "the caps set"));
            recaps += 1;
            return pos + 33;
        }
        require(kind == 4, "fixture: an operation of no kind");
        uint256 a = _uint(b, pos + 1, 1) - 1;
        uint256 w = _uint(b, pos + 2, 1);
        uint256 owed = chain.owed(bytes32(a + 1), people[w]);
        assertEq(owed, ghost[w][a], string.concat(where, "what a withdrawal pays"));
        uint256 had = _balance(a, people[w]);
        vm.prank(anyone); // anyone may pay a credit out
        chain.withdraw(bytes32(a + 1), people[w]);
        assertEq(_balance(a, people[w]) - had, owed, string.concat(where, "withdrawn"));
        assertEq(chain.owed(bytes32(a + 1), people[w]), 0);
        ghost[w][a] = 0;
        return pos + 3;
    }

    /// A pending deposit's key: its record and its refund address.
    function _key(bytes memory r, address refund) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(r, uint256(uint160(refund))));
    }

    /// A deposit, made by its refund address.
    function _make(address who, bytes memory r) internal {
        (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(r, (bytes32, uint256, bytes32, uint256));
        uint256 base = amount * UNIT;
        vm.startPrank(who);
        if (asset == bytes32(uint256(1))) {
            vm.deal(who, who.balance + base);
            chain.deposit{value: base}(asset, shares, amount, body, who);
        } else {
            TokenV2 t = _token(uint256(asset) - 1);
            t.mint(who, base);
            t.approve(address(chain), base);
            chain.deposit(asset, shares, amount, body, who);
        }
        vm.stopPrank();
        (address refund,,) = chain.pending(_key(r, who));
        assertEq(refund, who);
    }

    function _land(bytes memory b, uint256 pos, uint256 landAt) internal returns (uint256) {
        bytes memory words = _copy(b, pos, 576);
        pos += 576;
        TacitBlocksV2.Lists memory l;
        uint256 n = _uint(b, pos, 4);
        l.leaves = _copy(b, pos + 4, 32 * n);
        l.memos = new bytes(MEMO_LEN * n);
        for (uint256 i; i < n; ++i) {
            bytes memory m = _memo(bytes32(_uint(b, pos + 4 + 32 * i, 32)));
            bytes memory all = l.memos;
            assembly {
                mcopy(add(add(all, 32), mul(i, MEMO_LEN)), add(m, 32), MEMO_LEN)
            }
        }
        pos += 4 + 32 * n;
        (l.nullifiers, pos) = _words(b, pos);
        (l.anchors, pos) = _words(b, pos);
        n = _uint(b, pos, 4);
        l.deposits = _copy(b, pos + 4, 128 * n);
        pos += 4 + 128 * n;
        n = _uint(b, pos, 4);
        l.exits = _copy(b, pos + 4, 96 * n);
        pos += 4 + 96 * n;
        uint256 m = _uint(b, pos, 4);
        l.migrations = _copy(b, pos + 4, 52 * m);
        pos += 4 + 52 * m;
        m = _uint(b, pos, 4);
        l.migrationTotals = _copy(b, pos + 4, 96 * m);
        pos += 4 + 96 * m;
        // the refund address of the pending deposit taken in for each deposit, in their order
        uint256 k = _uint(b, pos, 4);
        l.refunds = new address[](k);
        for (uint256 i; i < k; ++i) {
            l.refunds[i] = people[_uint(b, pos + 4 + i, 1)];
        }
        pos += 4 + k;
        uint256 skip = _uint(words, 12 * 32, 4);
        if (skip != 0) (skipping, passedOver) = (skipping + 1, passedOver + skip);
        // the same block naming the moment before it could pass those entries over: refused, where the run's clock is
        if (_uint(b, pos, 1) == 1) {
            bytes memory tooEarly = _copy(b, pos + 1, 576);
            assertEq(_uint(tooEarly, 12 * 32, 4), skip, "fixture: early words of a block that passes entries over");
            vm.prank(anyone);
            vm.expectRevert(TacitBlocksV2.BadSkip.selector);
            chain.land(tooEarly, new bytes[](2), l);
            early += 1;
            pos += 577;
        } else {
            pos += 1;
        }
        vm.warp(landAt);
        uint64[4] memory poolBefore;
        uint64[4] memory sharesBefore;
        for (uint256 a; a < 4; ++a) (poolBefore[a], sharesBefore[a]) = chain.pools(bytes32(a + 1));
        // this replay keeps the books of credits, so every person refuses payment as the block lands (the pushed path is tested apart)
        for (uint256 w; w < people.length; ++w) {
            if (people[w].code.length == 0) vm.etch(people[w], hex"fe");
            tac.setRefuses(people[w], true);
            dai.setRefuses(people[w], true);
            wst.setRefuses(people[w], true);
        }
        vm.prank(anyone);
        chain.land(words, new bytes[](2), l);
        for (uint256 w; w < people.length; ++w) {
            tac.setRefuses(people[w], false);
            dai.setRefuses(people[w], false);
            wst.setRefuses(people[w], false);
        }
        landed += 1;
        // a deposit paid at least its shares' cost at the rate before the block: the pool took that, and the rest is credited back to
        // the refund address the landing named for it
        for (uint256 i; i < l.deposits.length / 128; ++i) {
            uint256 a = _uint(l.deposits, 128 * i, 32) - 1;
            uint256 v = a == 0 || a == 3 ? 1e5 : 1e8;
            uint256 shares = _uint(l.deposits, 128 * i + 32, 32);
            uint256 paid = _uint(l.deposits, 128 * i + 96, 32);
            uint256 cost = (shares * (uint256(poolBefore[a]) + v) + uint256(sharesBefore[a]) + v - 1) / (uint256(sharesBefore[a]) + v);
            uint256 w;
            while (w < people.length && people[w] != l.refunds[i]) ++w;
            require(w < people.length && cost <= paid, "fixture: a deposit's refund address outside the table, or one under its cost");
            ghost[w][a] += (paid - cost) * UNIT;
        }
        // every exit, tips among them, credits its address
        for (uint256 i; i < n; ++i) {
            uint256 a = _uint(l.exits, 96 * i, 32) - 1;
            uint256 amount = _uint(l.exits, 96 * i + 32, 32);
            address to = address(uint160(_uint(l.exits, 96 * i + 64, 32)));
            uint256 w;
            while (w < people.length && people[w] != to) ++w;
            require(w < people.length, "fixture: an exit to someone outside the table");
            ghost[w][a] += amount * UNIT;
        }
        // every successor's total credits it as an exit would and is kept for the block, beside the hash of its moves
        uint256 h = chain.height();
        assertEq(chain.migrationsOf(h), l.migrations.length == 0 ? bytes32(0) : bytes32(_uint(words, 15 * 32, 32)), "fixture: the moves' hash kept");
        for (uint256 i; i < m; ++i) {
            address to = address(uint160(_uint(l.migrationTotals, 96 * i, 32)));
            uint256 a = _uint(l.migrationTotals, 96 * i + 32, 32) - 1;
            uint256 amount = _uint(l.migrationTotals, 96 * i + 64, 32);
            assertEq(chain.migrated(h, to, bytes32(a + 1)), amount, "fixture: a successor's total kept");
            uint256 w;
            while (w < people.length && people[w] != to) ++w;
            require(w < people.length, "fixture: a move to someone outside the table");
            ghost[w][a] += amount * UNIT;
            moved += 1;
        }
        return pos;
    }

    // ── reading the fixture ──

    function _uint(bytes memory b, uint256 pos, uint256 n) internal pure returns (uint256 v) {
        require(n <= 32 && pos + n <= b.length, "fixture: past the end");
        assembly {
            v := shr(sub(256, mul(8, n)), mload(add(add(b, 32), pos)))
        }
    }

    function _copy(bytes memory b, uint256 pos, uint256 n) internal pure returns (bytes memory out) {
        require(pos + n <= b.length, "fixture: past the end");
        out = new bytes(n);
        assembly {
            mcopy(add(out, 32), add(add(b, 32), pos), n)
        }
    }

    function _words(bytes memory b, uint256 pos) internal pure returns (bytes32[] memory w, uint256 next) {
        uint256 n = _uint(b, pos, 4);
        w = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            w[i] = bytes32(_uint(b, pos + 4 + 32 * i, 32));
        }
        next = pos + 4 + 32 * n;
    }

    /// The memo the program's tests write for an output: its leaf over and over, or zeros for an empty slot.
    function _memo(bytes32 leaf) internal pure returns (bytes memory m) {
        m = new bytes(MEMO_LEN);
        if (leaf == bytes32(0)) return m;
        for (uint256 i; i < MEMO_LEN / 32; ++i) {
            assembly {
                mstore(add(add(m, 32), mul(32, i)), leaf)
            }
        }
    }

    /// A posted spend the fixture wrote without its two memos, whole again: they go after the proof, the memos of the outputs its
    /// public values name.
    function _expand(bytes memory e) internal pure returns (bytes memory) {
        uint256 h = 65 + (_uint(e, 64, 1) & 1 != 0 ? 48 : 0);
        uint256 m = h + 324 + _uint(e, h + 320, 4);
        return bytes.concat(_copy(e, 0, m), _memo(bytes32(_uint(e, h + 160, 32))), _memo(bytes32(_uint(e, h + 192, 32))), _copy(e, m, e.length - m));
    }

    function _token(uint256 a) internal view returns (TokenV2) {
        return a == 1 ? tac : a == 2 ? dai : wst;
    }

    function _balance(uint256 a, address who) internal view returns (uint256) {
        return a == 0 ? who.balance : _token(a).balanceOf(who);
    }
}
