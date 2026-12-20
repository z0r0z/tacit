// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice What the fuzz and invariant tests share: a chain with two stub verifiers, three tokens, and blocks whose public words
///         the test writes (the verifiers accept anything, so the contract's own checks and books are what is under test).
abstract contract V2Fixture is Test {
    bytes32 constant EMPTY_ROOT = bytes32(uint256(0xe0));
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    uint256 constant U64 = type(uint64).max;
    uint256 constant T0 = 1_800_000_000;
    uint256 constant WINDOW = 600;
    uint256 constant FORCE_DELAY = 10 minutes;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    /// The two top bits of each 4-byte word, which a body hash (the block program's `body_hash`) never sets.
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address carol = address(0xCA201);

    BlockVerifierStub v0;
    BlockVerifierStub v1;
    TurnsStub turns;
    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    TacitBlocksV2 chain;

    function _base() internal {
        vm.warp(T0);
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        turns = new TurnsStub();
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
    }

    function _deploy(uint256[4] memory caps) internal returns (TacitBlocksV2) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, WINDOW, FORCE_DELAY, address(tac), address(dai), address(wst), EMPTY_ROOT, caps, bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
    }

    function _token(bytes32 asset) internal view returns (TokenV2) {
        return asset == TAC ? TokenV2(chain.tokenOf(TAC)) : asset == DAI ? dai : wst;
    }

    function _balance(bytes32 asset, address who) internal view returns (uint256) {
        return asset == ETH ? who.balance : _token(asset).balanceOf(who);
    }

    /// The asset's VIRTUAL, as the contract and the program count it.
    function _virtual(bytes32 asset) internal pure returns (uint256) {
        return asset == ETH || asset == WST ? 1e5 : 1e8;
    }

    /// Whether `amount` units no longer buy `shares` at the rate the last block left.
    function _stale(bytes32 asset, uint256 shares, uint256 amount) internal view returns (bool) {
        (uint64 p, uint64 s) = chain.pools(asset);
        uint256 v = _virtual(asset);
        return amount * (uint256(s) + v) < shares * (uint256(p) + v);
    }

    /// `who` deposits `amount` units of `asset` for `shares` shares, refunds to `refund`, funded here.
    function _depositAs(address who, bytes32 asset, uint256 shares, uint256 amount, bytes32 body, address refund) internal {
        uint256 base = amount * UNIT;
        if (asset == ETH) {
            vm.deal(who, who.balance + base);
            vm.prank(who);
            chain.deposit{value: base}(asset, shares, amount, body, refund);
        } else {
            TokenV2 t = _token(asset);
            t.mint(who, base);
            vm.startPrank(who);
            t.approve(address(chain), base);
            chain.deposit(asset, shares, amount, body, refund);
            vm.stopPrank();
        }
    }

    /// `x` as a body hash can be: its words' two top bits cleared, as a spend's body hash always is.
    function _body(bytes32 x) internal pure returns (bytes32) {
        return x & ~BODY_TOP_BITS;
    }

    /// A pending deposit's key: its record and its refund address.
    function _key(bytes32 asset, uint256 shares, bytes32 body, uint256 amount, address refund) internal pure returns (bytes32) {
        return keccak256(abi.encode(asset, shares, body, amount, refund));
    }

    function _pendingRefund(bytes32 asset, uint256 shares, bytes32 body, uint256 amount, address refund) internal view returns (address r) {
        (r,,) = chain.pending(_key(asset, shares, body, amount, refund));
    }

    /// Where nothing paid out could be passed on: the chain and the tokens it holds (TAC before and after a switch, DAI, wstETH).
    function _deadEnds() internal view returns (address[5] memory) {
        return [address(chain), chain.TAC(), chain.tacToken(), address(dai), address(wst)];
    }

    /// A cap in base units as the chain counts it: whole value units, at most u64's.
    function _units(uint256 cap) internal pure returns (uint256) {
        return cap / UNIT > U64 ? U64 : cap / UNIT;
    }

    function _one(address x) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = x;
    }

    function _two(address x, address y) internal pure returns (address[] memory r) {
        r = new address[](2);
        (r[0], r[1]) = (x, y);
    }

    // ── blocks ──

    /// A block's deposits and exits, every asset's pool and shares after it, whom its tips go to, its time, how far through the
    /// queue it reaches (`reach`; all of it when `upTo` is false), and the refund address of the pending deposit the landing takes
    /// in for each deposit.
    struct Blk {
        bytes deposits;
        bytes exits;
        uint256[4] pool;
        uint256[4] shares;
        address feeTo;
        uint256 time;
        bool upTo;
        uint256 reach;
        address[] refunds;
    }

    /// A block that moves nothing: every pool as the chain holds it, at `time`.
    function _still(uint256 time) internal view returns (Blk memory b) {
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
            (b.pool[a], b.shares[a]) = (p, s);
        }
        b.time = time;
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    function _words(Blk memory b) internal view returns (bytes32[18] memory w) {
        uint256 done = b.upTo ? b.reach : chain.queued();
        w[0] = chain.state();
        w[1] = keccak256(abi.encode(w[0], "next"));
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode(w[2], "next"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, b.deposits.length / 128, b.deposits);
        w[8] = _lh(5, b.exits.length / 96, b.exits);
        w[9] = SPEND_VK;
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32((uint256(uint160(b.feeTo)) << 64) | b.time);
        w[13] = bytes32((b.pool[0] << 192) | (b.shares[0] << 128) | (b.pool[1] << 64) | b.shares[1]);
        w[14] = bytes32((b.pool[2] << 192) | (b.shares[2] << 128) | (b.pool[3] << 64) | b.shares[3]);
        w[15] = _lh(6, 0, "");
        w[16] = _lh(7, 0, "");
        w[17] = chain.capsAt(b.time);
    }

    function _lists(Blk memory b) internal pure returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
        l.refunds = b.refunds;
    }

    function _proofs() internal pure returns (bytes[] memory proofs) {
        proofs = new bytes[](2);
    }

    function _land(Blk memory b) internal {
        chain.land(abi.encode(_words(b)), _proofs(), _lists(b));
    }

    function _dep(bytes32 asset, uint256 shares, uint256 amount, bytes32 body) internal pure returns (bytes memory) {
        return abi.encode(asset, shares, body, amount);
    }

    function _exit(bytes32 asset, uint256 amount, address to) internal pure returns (bytes memory) {
        return abi.encode(asset, amount, uint256(uint160(to)));
    }

    /// Sets `asset`'s pool to about `pool` units behind `shares` shares: a deposit of the shares the units buy at the rate, taken in by
    /// a block that says so (the pool takes in what those shares cost, which is the units exactly on a chain at its start).
    function _setPool(bytes32 asset, uint256 pool, uint256 shares, uint256 time) internal {
        Blk memory b = _still(time);
        uint256 taken;
        if (pool > 0) {
            (uint64 p0, uint64 s0) = chain.pools(asset);
            uint256 v = _virtual(asset);
            uint256 dshares = pool * (uint256(s0) + v) / (uint256(p0) + v);
            if (dshares == 0) dshares = 1;
            taken = (dshares * (uint256(p0) + v) + uint256(s0) + v - 1) / (uint256(s0) + v);
            bytes32 body = _body(keccak256(abi.encode("set pool", asset, pool, shares, time)));
            _depositAs(alice, asset, dshares, pool, body, alice);
            b.deposits = _dep(asset, dshares, pool, body);
            b.refunds = _one(alice);
        }
        uint256 a = uint256(asset) - 1;
        (b.pool[a], b.shares[a]) = (chain.inChain(asset) + taken, shares);
        _land(b);
    }
}

/// @notice Fuzz tests of TacitBlocksV2's own rules, each against an outcome written apart from the contract: what a deposit takes,
///         when a reclaim pays, what `force` queues, what `withdraw` pays, when a verifier drops, and what `land` refuses before
///         any proof is asked; and of TacitV2Boxes: only the owner's signature moves a box, a completion only while it is good, and
///         nothing to a dead end. Runs: FOUNDRY_FUZZ_RUNS (default 256).
contract TacitBlocksV2FuzzTest is V2Fixture {
    function setUp() public {
        _base();
        chain = _deploy([NONE, NONE, NONE, NONE]);
    }

    /// A deposit pays at least its shares' cost at the rate before the block: the pool takes in that cost (rounded up), what was paid
    /// above it is credited to the deposit's refund address in `owed`, and the chain's balance stays what it answers for.
    function test_aDepositPaysItsCostAndTheRestIsCreditedBack() public {
        bytes32 asset = ETH;
        _setPool(asset, 1000, 800, T0);
        (uint64 p0, uint64 s0) = chain.pools(asset);
        assertEq(uint256(p0), 1000);
        assertEq(uint256(s0), 800);
        uint256 v = _virtual(asset);
        uint256 shares = 100;
        uint256 cost = (shares * (uint256(p0) + v) + uint256(s0) + v - 1) / (uint256(s0) + v);
        assertEq(cost, 101, "the cost at this rate, rounded up");
        uint256 paid = 250;
        bytes32 body = _body("pays more than its cost");
        _depositAs(bob, asset, shares, paid, body, alice);
        Blk memory b = _still(T0);
        b.deposits = _dep(asset, shares, paid, body);
        b.refunds = _one(alice);
        b.pool[0] = p0 + cost;
        b.shares[0] = s0 + shares;
        uint256 before = _balance(asset, address(chain));
        uint256 aliceBefore = _balance(asset, alice);
        _land(b);
        assertEq(chain.inChain(asset), p0 + cost, "the pool takes in only the cost");
        assertEq(_balance(asset, alice) - aliceBefore, (paid - cost) * UNIT, "the rest is sent to the refund address as the block lands");
        assertEq(chain.owed(asset, alice), 0);
        assertEq(chain.totalOwed(asset), 0);
        assertEq(chain.pendingIn(asset), 0);
        assertEq(before - _balance(asset, address(chain)), (paid - cost) * UNIT, "and leaves the chain");
        // a block that took the deposit in for the whole of what was paid does not match the pool its words state
        _depositAs(bob, asset, shares, paid, _body("again"), alice);
        Blk memory c = _still(T0);
        c.deposits = _dep(asset, shares, paid, _body("again"));
        c.refunds = _one(alice);
        c.pool[0] = chain.inChain(asset) + paid;
        c.shares[0] = s0 + 2 * shares;
        bytes memory words = abi.encode(_words(c));
        TacitBlocksV2.Lists memory l = _lists(c);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), l);
    }

    // ── deposit ──

    struct DepositCase {
        uint256 assetN;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        uint256 pool;
        uint256 poolShares;
        uint256 pendingAmount;
        uint256 cap;
        uint256 valueOff;
        uint256 deadEnd;
        // 1 retired, 2 no refund address, 4 the same record already pending, 8 a dead-end refund, 16 the body as given, 32 the
        // record pending for bob, not alice
        uint8 flags;
    }

    /// Every deposit is taken or refused exactly as the rules say, in the order the contract checks them: retired, no refund address
    /// or one that is a dead end (the chain or a token it holds), an asset the chain does not hold, a count of nothing or past u64, a
    /// body hash no spend has, already pending for the same refund address (the same record pending for another is that one's own),
    /// stale at the rate the last block left, past u64 value units with what is pending and held or past the cap with what is held
    /// (pending deposits count nothing against it), and value that is not the amount.
    function testFuzz_depositTakesExactlyWhatTheRulesAllow(DepositCase memory c) public {
        if (c.flags & 16 == 0) c.body = _body(c.body);
        bytes32 asset = bytes32(bound(c.assetN, 0, 5));
        bytes32 a = asset == 0 || uint256(asset) > 4 ? ETH : asset;
        uint256 ai = uint256(a) - 1;
        uint256[4] memory caps = [NONE, NONE, NONE, NONE];
        caps[ai] = c.cap % 3 == 0 ? NONE : bound(c.cap, 1, 1e30);
        chain = _deploy(caps);
        uint256 capUnits = _units(caps[ai]);
        // what the chain already holds, and its rate
        c.pool = bound(c.pool, 0, capUnits / 2);
        if (c.pool > 0) _setPool(a, c.pool, bound(c.poolShares, 0, U64), T0);
        // what is pending: two deposits, each within the cap alone, together past it as often as not
        c.pendingAmount = bound(c.pendingAmount, 0, _min(U64 - c.pool, 2 * (capUnits - c.pool)));
        uint256 half = c.pendingAmount / 2;
        if (half > 0 && !_stale(a, 1, half)) _depositAs(bob, a, 1, half, _body("pending 1"), bob);
        if (c.pendingAmount > half && !_stale(a, 1, c.pendingAmount - half)) _depositAs(bob, a, 1, c.pendingAmount - half, _body("pending 2"), bob);
        // the deposit
        c.amount = c.amount % 4 == 0 ? bound(c.amount, 0, U64 + 2) : c.amount;
        c.shares = c.shares % 4 == 0 ? bound(c.shares, 0, U64 + 2) : (c.shares % 5 == 0 && c.amount <= U64) ? _most(a, c.amount) : c.shares;
        address refund = c.flags & 2 != 0 ? address(0) : c.flags & 8 != 0 ? _deadEnds()[c.deadEnd % 5] : alice;
        bool wellFormed = _valid(asset, c.shares, c.amount) && c.body & BODY_TOP_BITS == 0;
        address first = c.flags & 32 != 0 ? bob : alice;
        bool copied;
        if (c.flags & 4 != 0 && wellFormed && !_stale(a, c.shares, c.amount) && _fits(a, c.amount, caps[ai])) {
            _depositAs(first, asset, c.shares, c.amount, c.body, first);
            copied = true;
        }
        if (c.flags & 1 != 0) {
            vm.prank(gov);
            chain.retire(address(v1));
        }
        uint256 base = c.amount <= U64 ? c.amount * UNIT : 0;
        uint256 value = asset == ETH ? (c.valueOff % 5 == 0 ? base + bound(c.valueOff, 1, 1e18) : base) : (c.valueOff % 7 == 0 ? 1 : 0);
        bytes memory why;
        if (chain.successor() != address(0)) why = abi.encodeWithSelector(TacitBlocksV2.Retired_.selector);
        else if (refund == address(0) || c.flags & 8 != 0) why = abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0);
        else if (asset != a) why = abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, asset);
        else if (!_valid(asset, c.shares, c.amount)) why = abi.encodeWithSelector(TacitBlocksV2.BadValue.selector);
        else if (c.body & BODY_TOP_BITS != 0) why = abi.encodeWithSelector(TacitBlocksV2.BadBody.selector);
        else if (_pendingRefund(asset, c.shares, c.body, c.amount, refund) != address(0)) why = abi.encodeWithSelector(TacitBlocksV2.DepositPending.selector);
        else if (_stale(asset, c.shares, c.amount)) why = abi.encodeWithSelector(TacitBlocksV2.BadValue.selector);
        else if (!_fits(asset, c.amount, caps[ai])) why = abi.encodeWithSelector(TacitBlocksV2.OverCap.selector);
        else if (value != (asset == ETH ? base : 0)) why = abi.encodeWithSelector(TacitBlocksV2.BadValue.selector);

        uint256 pendingBefore = chain.pendingIn(a);
        uint256 heldBefore = _balance(a, address(chain));
        vm.deal(alice, value);
        if (asset != ETH && base > 0 && asset == a) {
            TokenV2 t = _token(a);
            t.mint(alice, base);
            vm.prank(alice);
            t.approve(address(chain), base);
        }
        if (why.length > 0) vm.expectRevert(why);
        vm.prank(alice);
        chain.deposit{value: value}(asset, c.shares, c.amount, c.body, refund);
        if (why.length > 0) {
            assertEq(chain.pendingIn(a), pendingBefore);
            assertEq(_balance(a, address(chain)), heldBefore, "a refused deposit moves nothing");
            return;
        }
        assertEq(chain.pendingIn(a), pendingBefore + c.amount);
        assertEq(_balance(a, address(chain)), heldBefore + base);
        (address r, uint40 madeAt, uint56 forced) = chain.pending(_key(asset, c.shares, c.body, c.amount, alice));
        assertEq(r, alice);
        assertEq(madeAt, T0);
        assertEq(forced, 0);
        // the same record pending for bob stays his
        if (copied) assertEq(_pendingRefund(asset, c.shares, c.body, c.amount, bob), bob);
    }

    function _min(uint256 x, uint256 y) internal pure returns (uint256) {
        return x < y ? x : y;
    }

    function _valid(bytes32 asset, uint256 shares, uint256 amount) internal pure returns (bool) {
        return asset != 0 && uint256(asset) <= 4 && amount > 0 && amount <= U64 && shares > 0 && shares <= U64;
    }

    /// Whether a deposit of `amount` units fits: what the chain answers for within u64 value units, and what it holds for notes within
    /// the cap (`cap` in base units), what is pending counting nothing against it.
    function _fits(bytes32 asset, uint256 amount, uint256 cap) internal view returns (bool) {
        uint256 held = chain.inChain(asset);
        return held + chain.pendingIn(asset) + amount <= U64 && held + amount <= _units(cap);
    }

    /// The most shares `amount` units buy at the rate the last block left.
    function _most(bytes32 asset, uint256 amount) internal view returns (uint256) {
        (uint64 p, uint64 s) = chain.pools(asset);
        uint256 v = _virtual(asset);
        return amount * (uint256(s) + v) / (uint256(p) + v);
    }

    /// At any rate the last block left, the most shares an amount buys is taken and one share more is refused, in every asset.
    function testFuzz_aDepositBuysAtMostItsWorth(uint256 assetN, uint256 pool, uint256 shares, uint256 amount) public {
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        pool = bound(pool, 1, U64 / 2);
        _setPool(asset, pool, bound(shares, 0, pool), T0);
        amount = bound(amount, 1, U64 - pool);
        uint256 most = _most(asset, amount);
        vm.assume(most > 0);
        vm.deal(alice, amount * UNIT * 2);
        if (asset != ETH) {
            TokenV2 t = _token(asset);
            t.mint(alice, amount * UNIT * 2);
            vm.prank(alice);
            t.approve(address(chain), amount * UNIT * 2);
        }
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: asset == ETH ? amount * UNIT : 0}(asset, most + 1, amount, _body("one more"), alice);
        vm.prank(alice);
        chain.deposit{value: asset == ETH ? amount * UNIT : 0}(asset, most, amount, _body("the most"), alice);
    }

    // ── reclaim ──

    /// A deposit goes back to its refund address once RECLAIM_AFTER has passed since it was made, or at once when the rate has
    /// passed it, but never while an entry its refund address queued is ahead of the chain; anyone may send it back, naming it by its
    /// record and its refund address (not by whoever made it).
    function testFuzz_reclaimTiming(uint256 assetN, uint256 dt, bool raise, bool queue, bool pass, address caller) public {
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        dt = bound(dt, 0, 10 days);
        _depositAs(bob, asset, 1e8, 1e8, _body("d"), alice); // made by bob, refunds to alice
        if (raise) {
            // a block that leaves a share worth more than a unit
            _setPool(asset, 2e8, 1e8, T0);
            assertTrue(_stale(asset, 1e8, 1e8));
        }
        if (queue) {
            vm.prank(alice);
            chain.force(abi.encodePacked(bytes32(0), asset, uint8(1), uint64(1e8), uint64(1e8), _body("d"), hex"00"));
            if (pass) _land(_still(T0));
        }
        vm.warp(T0 + dt);
        bool due = dt >= 7 days || (raise && _stale(asset, 1e8, 1e8));
        (,, uint56 forced) = chain.pending(_key(asset, 1e8, _body("d"), 1e8, alice));
        bool ahead = forced > chain.queueDone();
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        chain.reclaim(asset, 1e8, 1e8, _body("d"), bob);
        uint256 before = _balance(asset, alice);
        vm.prank(caller);
        if (!due) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        else if (ahead) vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(asset, 1e8, 1e8, _body("d"), alice);
        if (due && !ahead) {
            assertEq(_balance(asset, alice) - before, 1e8 * UNIT, "the refund address, not the depositor or the caller");
            assertEq(chain.pendingIn(asset), 0);
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.reclaim(asset, 1e8, 1e8, _body("d"), alice);
        }
    }

    // ── force ──

    struct ForceCase {
        uint256 len;
        uint256 anchorKind;
        bytes32 anchor;
        uint256 assetN;
        uint8 flags;
        uint256 depositKind;
        bool asDepositor;
        bool bobCopies;
        bytes32 fill;
    }

    /// `force` reads its header as the program does and queues exactly what it should: its length, a known anchor or none, known
    /// flags, a known asset for an exit, a whole deposit part naming a deposit kept for the sender as its refund address (alice's, or
    /// bob's copy of its record) which no queued entry ahead takes in. A queued entry chains the queue's hash and marks the sender's
    /// deposit only.
    function testFuzz_forceReadsTheHeader(ForceCase memory c) public {
        _setPool(ETH, 1e8, 1e8, T0); // a known root
        bytes32 known = chain.noteRoot();
        _depositAs(alice, DAI, 5e8, 5e8, _body("dai"), alice);
        if (c.bobCopies) _depositAs(bob, DAI, 5e8, 5e8, _body("dai"), bob);
        uint256 max = chain.MAX_FORCED_LEN();
        uint256 len = c.len % 8 == 0 ? (c.len % 16 == 0 ? max + (c.len >> 200) % 3 - 1 : 65 + (c.len >> 128) % 60) : bound(c.len, 0, 260);
        bytes32 anchor = c.anchorKind % 3 == 0 ? bytes32(0) : c.anchorKind % 3 == 1 ? known : c.anchor;
        bytes32 asset = c.assetN % 2 == 0 ? bytes32(bound(c.assetN, 0, 6)) : bytes32(c.assetN);
        // a deposit part naming the pending deposit, or other terms
        bytes memory dep = c.depositKind % 3 == 0 ? abi.encodePacked(uint64(5e8), uint64(5e8), _body("dai")) : abi.encodePacked(uint64(c.depositKind), uint64(5e8), _body("dai"));
        if (c.depositKind % 3 == 0) asset = DAI;
        bytes memory p = _filled(bytes.concat(anchor, asset, bytes1(c.flags), dep), len, c.fill);
        address who = c.asDepositor ? alice : bob;
        uint256 i = chain.queued();
        bytes memory why;
        if (len < 65 || len > max) why = abi.encodeWithSelector(TacitBlocksV2.BadPayload.selector);
        else if (anchor != bytes32(0) && anchor != known) why = abi.encodeWithSelector(TacitBlocksV2.UnknownAnchor.selector, anchor);
        else if (c.flags & ~uint8(3) != 0) why = abi.encodeWithSelector(TacitBlocksV2.BadPayload.selector);
        else if (c.flags & 2 != 0 && (asset == 0 || uint256(asset) > 4)) why = abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, asset);
        else if (c.flags & 1 != 0 && len < 113) why = abi.encodeWithSelector(TacitBlocksV2.BadPayload.selector);
        else if (c.flags & 1 != 0 && !(c.depositKind % 3 == 0 && (who == alice || c.bobCopies))) why = abi.encodeWithSelector(TacitBlocksV2.NotDepositor.selector);
        bytes32 before = chain.queueHash(i);
        if (why.length > 0) vm.expectRevert(why);
        vm.prank(who);
        chain.force(p);
        if (why.length > 0) {
            assertEq(chain.queued(), i);
            return;
        }
        assertEq(chain.queued(), i + 1);
        assertEq(chain.queueHash(i + 1), sha256(abi.encodePacked("tacit-v2-queue", before, sha256(p))));
        assertEq(chain.queuedAt(i), T0);
        (,, uint56 forced) = chain.pending(_key(DAI, 5e8, _body("dai"), 5e8, who));
        assertEq(forced, c.flags & 1 != 0 ? i + 1 : 0, "a deposit entry marks the sender's deposit");
        (,, uint56 other) = chain.pending(_key(DAI, 5e8, _body("dai"), 5e8, who == alice ? bob : alice));
        assertEq(other, 0, "and no other");
        if (c.flags & 1 != 0) {
            // not twice while it is ahead; again once the chain has passed it
            vm.prank(who);
            vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
            chain.force(p);
            _land(_still(T0));
            vm.prank(who);
            chain.force(p);
            assertEq(chain.queued(), i + 2);
        }
    }

    /// `head`, then `fill` over and over, cut to `n` bytes.
    function _filled(bytes memory head, uint256 n, bytes32 fill) internal pure returns (bytes memory out) {
        out = new bytes(n);
        uint256 k;
        for (; k < n && k < head.length; ++k) {
            out[k] = head[k];
        }
        for (; k + 32 <= n; k += 32) {
            assembly {
                mstore(add(add(out, 32), k), fill)
            }
        }
        for (; k < n; ++k) {
            out[k] = fill[k % 32];
        }
    }

    // ── withdraw ──

    /// What exits credit an address is paid to it once, by whoever calls, in every asset, `totalOwed` moving with it; nothing is paid
    /// to a dead end (the chain or a token it holds).
    function testFuzz_withdrawPaysWhatExitsCreditedOnce(uint256 assetN, uint256 out, uint256 second, address to, address caller) public {
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        assumeNotPrecompile(to);
        assumeNotForgeAddress(to);
        vm.assume(to != address(0) && to.code.length == 0 && to != address(chain) && to != chain.SWITCHED_TAC());
        _setPool(asset, 1e12, 1e12, T0);
        out = bound(out, 1, 1e12);
        second = bound(second, 0, 1e12 - out);
        Blk memory b = _still(T0);
        b.exits = second > 0 ? bytes.concat(_exit(asset, out, to), _exit(asset, second, to)) : _exit(asset, out, to);
        b.pool[uint256(asset) - 1] = 1e12 - out - second;
        // a receiver that refuses the payout as the block lands is credited, and pulls it with `withdraw`
        if (asset == ETH) vm.etch(to, hex"fe");
        else _token(asset).setRefuses(to, true);
        _land(b);
        if (asset != ETH) _token(asset).setRefuses(to, false);
        assertEq(chain.owed(asset, to), (out + second) * UNIT);
        assertEq(chain.totalOwed(asset), (out + second) * UNIT);
        uint256 before = _balance(asset, to);
        vm.prank(caller);
        chain.withdraw(asset, to);
        assertEq(_balance(asset, to) - before, (out + second) * UNIT);
        assertEq(chain.owed(asset, to), 0);
        assertEq(chain.totalOwed(asset), 0);
        chain.withdraw(asset, to);
        assertEq(_balance(asset, to) - before, (out + second) * UNIT, "paid once");
        address[5] memory ends = _deadEnds();
        for (uint256 k; k < 5; ++k) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.withdraw(asset, ends[k]);
        }
    }

    /// An exit is paid to its receiver as the block lands, in every asset, once, and nothing is credited: the pool, the chain's
    /// holdings and the receiver's balance move by exactly what the block paid.
    function testFuzz_exitsArePaidAsTheBlockLands(uint256 assetN, uint256 out, uint256 second, address to) public {
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        assumeNotPrecompile(to);
        assumeNotForgeAddress(to);
        vm.assume(to != address(0) && to.code.length == 0 && to != address(chain) && to != address(tac) && to != address(dai) && to != address(wst) && to != chain.SWITCHED_TAC());
        _setPool(asset, 1e12, 1e12, T0);
        out = bound(out, 1, 1e12);
        second = bound(second, 0, 1e12 - out);
        Blk memory b = _still(T0);
        b.exits = second > 0 ? bytes.concat(_exit(asset, out, to), _exit(asset, second, to)) : _exit(asset, out, to);
        b.pool[uint256(asset) - 1] = 1e12 - out - second;
        uint256 before = _balance(asset, to);
        uint256 held = _balance(asset, address(chain));
        _land(b);
        assertEq(_balance(asset, to) - before, (out + second) * UNIT, "paid as it landed");
        assertEq(held - _balance(asset, address(chain)), (out + second) * UNIT);
        assertEq(chain.owed(asset, to), 0);
        assertEq(chain.totalOwed(asset), 0);
        assertEq(chain.inChain(asset), 1e12 - out - second);
    }

    /// An exit to a dead end (the landing contract itself or a token it holds) is credited and can never be withdrawn: the units
    /// stay in the contract for good.
    function test_anExitToADeadEndIsLockedForGood() public {
        _setPool(DAI, 1e12, 1e12, T0);
        address[5] memory ends = _deadEnds();
        Blk memory b = _still(T0);
        for (uint256 k; k < 5; ++k) {
            b.exits = bytes.concat(b.exits, _exit(DAI, 1e11, ends[k]));
        }
        b.pool[2] = 5e11;
        _land(b);
        assertEq(chain.owed(DAI, address(chain)), 1e11 * UNIT);
        assertEq(chain.owed(DAI, address(tac)), 2e11 * UNIT, "TAC is both the TAC it started with and the TAC it takes");
        assertEq(chain.totalOwed(DAI), 5e11 * UNIT);
        for (uint256 k; k < 5; ++k) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.withdraw(DAI, ends[k]);
        }
        assertEq(dai.balanceOf(address(chain)), 1e12 * UNIT, "held, owed to no one who can take it");
    }

    // ── governance ──

    struct DropCase {
        bool first;
        bool retired;
        bool post;
        uint256 postAt;
        uint256 wait;
        uint256 landAt;
        uint256 dropAfter;
        uint8 cancel;
        address caller;
    }

    /// A scheduled drop takes effect DROP_DELAY after it was scheduled, by anyone's call, unless cancelled; the first verifier only
    /// while the chain is stuck (retired, no landing for STUCK_AFTER, and the oldest entry left in the queue overdue for all of it),
    /// and a block landing cancels its scheduled drop; one verifier always stays. An entry is posted, the drop scheduled (and maybe
    /// cancelled) and a block landed, each at a time of its own, in time order.
    function testFuzz_dropTimingAndTheStuckRule(DropCase memory c) public {
        uint8 i = c.first ? 0 : 1;
        uint256 ts = T0 + bound(c.wait, 0, 20 days);
        uint256 end = ts + bound(c.dropAfter, 0, 40 days);
        uint256 postAt = bound(c.postAt, T0, T0 + 40 days);
        uint256 landAt = bound(c.landAt, T0, T0 + 40 days);
        bool posts = c.post && postAt <= end;
        bool lands = c.cancel % 3 == 1 && landAt <= end;
        if (c.retired) {
            vm.prank(gov);
            chain.retire(address(v1));
        }
        // in time order; on a tie the post, then the schedule, then the landing
        (bool posted, bool scheduled, bool landed) = (false, false, false);
        for (uint256 k; k < 3; ++k) {
            (uint256 next, uint256 which) = (type(uint256).max, 0);
            if (posts && !posted && postAt < next) (next, which) = (postAt, 1);
            if (!scheduled && ts < next) (next, which) = (ts, 2);
            if (lands && !landed && landAt < next) (next, which) = (landAt, 3);
            if (which == 0) break;
            vm.warp(next);
            if (which == 1) {
                vm.prank(bob);
                chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
                posted = true;
            } else if (which == 2) {
                vm.startPrank(gov);
                chain.scheduleDrop(i);
                assertEq(chain.dropping(), i + 1);
                assertEq(chain.dropAt(), ts + 7 days);
                if (c.cancel % 3 == 2) chain.cancelDrop();
                vm.stopPrank();
                scheduled = true;
            } else {
                _land(_still(landAt)); // reaching every entry queued so far
                landed = true;
            }
        }
        bool lapsed = c.cancel % 3 == 2 || (i == 0 && lands && landAt >= ts);
        uint256 lastLanded = lands ? landAt : T0;
        bool waiting = posts && !(lands && landAt >= postAt);
        bool stuck = c.retired && end >= lastLanded + 8 days && waiting && end >= postAt + FORCE_DELAY + 8 days;
        // a drop not made within DROP_GRACE of its time lapses for good
        bool expired = !lapsed && end > ts + 7 days + 30 days;
        bool due = !lapsed && end >= ts + 7 days && !expired;
        vm.warp(end);
        assertEq(chain.stuck(), stuck, "stuck");
        vm.prank(c.caller);
        if (expired) vm.expectRevert(TacitBlocksV2.DropExpired.selector);
        else if (!due) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        else if (i == 0 && !stuck) vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        bool dropped = due && (i == 1 || stuck);
        assertEq(chain.disabled(), dropped ? 1 << i : 0);
        if (dropped) {
            // the last one cannot go, and a dropped one cannot be scheduled again
            vm.startPrank(gov);
            vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
            chain.scheduleDrop(i);
            vm.expectRevert(TacitBlocksV2.BadVerifierSet.selector);
            chain.scheduleDrop(1 - i);
            vm.stopPrank();
            // and the one that is dropped no longer decides
            (i == 0 ? v0 : v1).set(false);
            _land(_still(end));
        }
    }

    /// Only governance schedules or cancels drops, retires or switches TAC; retirement and the switch happen once; no index past
    /// the set is a verifier.
    function testFuzz_governanceIsGovernanceOnlyAndOnce(address who, uint8 i) public {
        vm.assume(who != gov);
        vm.startPrank(who);
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.scheduleDrop(i);
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.cancelDrop();
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.retire(address(v0));
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.switchTac();
        vm.stopPrank();
        vm.startPrank(gov);
        if (i >= 2) {
            vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
            chain.scheduleDrop(i);
        }
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.retire(who.code.length == 0 ? who : address(0));
        chain.retire(address(v1));
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.retire(address(v0));
        chain.switchTac();
        vm.expectRevert(TacitBlocksV2.Switched.selector);
        chain.switchTac();
        vm.stopPrank();
        assertEq(chain.successor(), address(v1));
        vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
        chain.verifierAt(2);
        assertEq(chain.VERIFIER_COUNT(), 2);
    }

    // ── land's cheap checks ──

    /// A block lands only from the time it names to TIME_WINDOW after it, and never naming a time before the last block's; its tips
    /// go to anyone or no one, but never to a dead end (the chain or a token it holds); and, with no entry queued, word 12's top four
    /// bytes (the entries it passed over) are zero.
    function testFuzz_landsOnlyWithinItsTimeWindow(uint256 named, uint32 top, uint256 prev, uint256 feeKind) public {
        named = bound(named, T0 - 2 hours, T0 + 2 hours);
        uint256 last;
        if (prev % 2 == 0) {
            last = bound(prev, T0 - 1 hours, T0);
            _land(_still(last));
        }
        vm.warp(T0);
        Blk memory b = _still(named);
        uint256 k = feeKind % 8;
        b.feeTo = k < 5 ? _deadEnds()[k] : k == 5 ? address(0) : address(uint160(feeKind >> 8));
        if (b.feeTo == address(chain) || b.feeTo == address(tac) || b.feeTo == address(dai) || b.feeTo == address(wst)) k = 0;
        bytes32[18] memory w = _words(b);
        if (top != 0) w[12] = bytes32(uint256(w[12]) | (uint256(top) << 224));
        TacitBlocksV2.Lists memory l = _lists(b);
        bool badTime = named > T0 || named + 1 hours < T0 || named < last;
        if (badTime) vm.expectRevert(TacitBlocksV2.BadTime.selector);
        else if (k < 5) vm.expectRevert(TacitBlocksV2.BadFeeTo.selector);
        else if (top != 0) vm.expectRevert(TacitBlocksV2.BadSkip.selector);
        chain.land(abi.encode(w), _proofs(), l);
        if (!badTime && k >= 5 && top == 0) assertEq(chain.lastTime(), named);
    }

    /// Within WINDOW of the last landing only the leader lands, unless the queue is backlogged; after it anyone does.
    function testFuzz_onlyTheLeaderWithinTheWindow(address lead, address sender, uint256 dt, bool post, uint256 postedAgo) public {
        vm.assume(sender != address(0));
        dt = bound(dt, 0, 2 * WINDOW);
        turns.setLead(lead);
        uint256 posted = T0;
        if (post) {
            postedAgo = bound(postedAgo, 0, dt);
            posted = T0 + dt - postedAgo;
            vm.warp(posted);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        }
        uint256 t = T0 + dt;
        vm.warp(t);
        bool backlogged = post && t >= posted + FORCE_DELAY + WINDOW;
        assertEq(chain.backlogged(), backlogged);
        Blk memory b = _still(t);
        bytes memory words = abi.encode(_words(b));
        vm.prank(sender);
        if (dt < WINDOW && !backlogged && lead != address(0) && sender != lead) vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    /// The queue words: the position must be between where the chain is and what is queued, its hash the queue's there, and the
    /// first entry left behind not overdue, judged at the block's own time or OVERDUE_SLACK behind the clock where that is later,
    /// unless the block took MAX_FORCED entries.
    function testFuzz_theQueueWordsAndTheOverdueRule(uint8 posts, uint256 reach, uint256 blockTime, bytes32 wrongHash, uint256 gaps, uint256 lag) public {
        uint256 n = bound(posts, 0, 40);
        uint256 t = T0;
        for (uint256 k; k < n; ++k) {
            t += (gaps >> (k % 200)) % 300;
            vm.warp(t);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), abi.encode(k)));
        }
        uint256 done = bound(reach, 0, n + 2);
        uint256 time = bound(blockTime, t, t + 2 hours);
        lag = bound(lag, 0, 1 hours);
        vm.warp(time + lag);
        uint256 judged = lag > 10 minutes ? time + lag - 10 minutes : time;
        Blk memory b = _still(time);
        (b.upTo, b.reach) = (true, done);
        bytes32[18] memory w;
        if (done <= n) w = _words(b);
        else {
            b.reach = 0;
            w = _words(b);
            w[10] = bytes32(done);
        }
        bool badHash = wrongHash != bytes32(0) && wrongHash != w[11] && uint256(wrongHash) % 2 == 0;
        if (badHash) w[11] = wrongHash;
        if (done > n || badHash) vm.expectRevert(TacitBlocksV2.BadQueue.selector);
        else if (done < n && judged >= chain.queuedAt(done) + FORCE_DELAY && done < chain.MAX_FORCED()) vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        // a block can never go back through the queue
        if (!(done > n || badHash) && done > 0 && chain.queueDone() == done) {
            Blk memory back = _still(time);
            (back.upTo, back.reach) = (true, done - 1);
            bytes memory words = abi.encode(_words(back));
            vm.expectRevert(TacitBlocksV2.BadQueue.selector);
            chain.land(words, _proofs(), _lists(back));
        }
    }

    struct SkipCase {
        uint8 posts;
        uint256 gaps;
        bool landMid;
        uint8 mid;
        uint256 midGap;
        uint256 midReach;
        uint256 clock;
        uint256 lag;
        uint256 reach;
        uint256 skip;
    }

    /// A block passes over the first entries it reaches exactly when the rule says, judged at its own time against the books kept
    /// here (when each entry was posted, how far the chain is, when it last landed): no more than it reached, nothing landed for
    /// SKIP_AFTER, the first entry no block had reached overdue for all of it, and the last one passed over overdue; and it still
    /// reads every overdue entry after them, or MAX_FORCED of them. Entries come up to three days apart, and a block may land among
    /// them, reaching some of them.
    function testFuzz_aBlockPassesEntriesOverOnlyOnceTheChainIsStuck(SkipCase memory c) public {
        _skipCase(c);
    }

    /// One case of the rule above: 1 if the block is refused for what it passes over, 2 for an overdue entry it leaves unread, 3 if
    /// it lands passing entries over, 0 if it lands passing none over.
    function _skipCase(SkipCase memory c) internal returns (uint256) {
        uint256 n = bound(c.posts, 1, 24);
        uint256 m = c.landMid ? bound(c.mid, 0, n) : n + 1;
        uint256[] memory posted = new uint256[](n);
        uint256 t = T0;
        (uint256 qd, uint256 landed, uint256 lastTime) = (0, T0, 0);
        for (uint256 k; k <= n; ++k) {
            if (k == m) {
                // a block among the entries: as far as leaves none overdue, its time the clock's
                t += c.midGap % 10 days;
                vm.warp(t);
                uint256 r = bound(c.midReach, 0, m);
                if (r < m && t >= posted[r] + FORCE_DELAY && r < chain.MAX_FORCED()) r = m;
                Blk memory mb = _still(t);
                (mb.upTo, mb.reach) = (true, r);
                _land(mb);
                (qd, landed, lastTime) = (r, t, t);
            }
            if (k == n) break;
            t += uint256(keccak256(abi.encode(c.gaps, k))) % 3 days;
            vm.warp(t);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), abi.encode(k)));
            posted[k] = t;
        }
        uint256 clock = bound(c.clock, t, t + 20 days);
        uint256 lag = bound(c.lag, 0, clock - lastTime < 1 hours ? clock - lastTime : 1 hours);
        uint256 time = clock - lag;
        vm.warp(clock);
        // as often as not, as far as the queue goes, passing over all it reached
        uint256 done = c.reach % 2 == 0 ? n : bound(c.reach, qd, n);
        uint256 skip = c.skip % 3 == 0 ? done - qd : bound(c.skip, 0, n - qd + 1);
        bool badSkip = skip != 0
            && (skip > done - qd || time < landed + 7 days || time < posted[qd] + FORCE_DELAY + 7 days || time < posted[qd + skip - 1] + FORCE_DELAY);
        uint256 judged = lag > 10 minutes ? clock - 10 minutes : time;
        bool backlog = clock < landed + WINDOW && qd < n && clock >= posted[qd] + FORCE_DELAY + WINDOW;
        bool overdue = !badSkip && ((done < n && judged >= posted[done] + FORCE_DELAY && done - qd - skip < chain.MAX_FORCED()) || (backlog && done == qd));
        Blk memory b = _still(time);
        (b.upTo, b.reach) = (true, done);
        bytes32[18] memory w = _words(b);
        w[12] |= bytes32(skip << 224);
        if (badSkip) vm.expectRevert(TacitBlocksV2.BadSkip.selector);
        else if (overdue) vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        if (!badSkip && !overdue) assertEq(chain.queueDone(), done);
        return badSkip ? 1 : overdue ? 2 : skip != 0 ? 3 : 0;
    }

    /// The cases above are no empty test: of 64 drawn in turn, some blocks pass entries over and land, some are refused for
    /// passing them over too soon or past where they reached, and some for leaving an overdue entry after them unread.
    function test_theSkipCasesReachEveryOutcome() public {
        uint256[4] memory seen;
        for (uint256 i; i < 64; ++i) {
            uint256 snap = vm.snapshotState();
            bytes32 r = keccak256(abi.encode("skip case", i));
            SkipCase memory c = SkipCase(
                uint8(uint256(r)), uint256(keccak256(abi.encode(r, 1))), uint256(r) & 256 != 0, uint8(uint256(r) >> 16),
                uint256(keccak256(abi.encode(r, 2))), uint256(keccak256(abi.encode(r, 3))), uint256(keccak256(abi.encode(r, 4))),
                uint256(keccak256(abi.encode(r, 5))), uint256(keccak256(abi.encode(r, 6))), uint256(keccak256(abi.encode(r, 7)))
            );
            seen[_skipCase(c)] += 1;
            vm.revertToState(snap);
            vm.warp(T0);
        }
        assertGt(seen[1], 0, "refused: passed over too soon or too many");
        assertGt(seen[2], 0, "refused: an overdue entry left after them");
        assertGt(seen[3], 0, "landed, passing entries over");
    }

    /// Eighteen words exactly, one proof a verifier, the relation pinned and the block on top of the state and the note root.
    function testFuzz_thePublicWordsAndProofsMustBeWhole(uint16 len, uint8 proofs, uint8 which) public {
        Blk memory b = _still(T0);
        len = uint16(bound(len, 0, 700));
        bytes memory words = abi.encode(_words(b));
        if (len != 576) {
            bytes memory odd = new bytes(len);
            vm.expectRevert(TacitBlocksV2.BadPublicValues.selector);
            chain.land(odd, _proofs(), _lists(b));
        }
        proofs = uint8(bound(proofs, 0, 5));
        if (proofs != 2) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, proofs));
            chain.land(words, new bytes[](proofs), _lists(b));
        }
        bytes32[18] memory w = _words(b);
        uint256 k = which % 4;
        w[k == 0 ? 0 : k == 1 ? 2 : 9] = keccak256(abi.encode(which));
        if (k == 3) {
            chain.land(abi.encode(_words(b)), _proofs(), _lists(b));
            return;
        }
        vm.expectRevert(k == 2 ? TacitBlocksV2.WrongRelation.selector : TacitBlocksV2.NotOnTop.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
    }

    /// Words 13 and 14 must hold every asset's pool as the chain holds it after the block's deposits and exits.
    function testFuzz_everyPoolMustBeWhatTheChainHolds(uint256 assetN, int64 off, uint256 out) public {
        _setPool(ETH, 1e9, 1e9, T0);
        _setPool(WST, 1e9, 1e9, T0);
        uint256 a = bound(assetN, 0, 3);
        out = bound(out, 0, 1e9);
        Blk memory b = _still(T0);
        if (a == 0 || a == 3) {
            b.exits = _exit(bytes32(a + 1), out, bob);
            b.pool[a] -= out;
        }
        b.pool[a] = uint256(int256(b.pool[a]) + int256(off)) % (U64 + 1);
        bytes memory words = abi.encode(_words(b));
        if (off != 0) vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), _lists(b));
    }


    // ── every edge, to the second and the unit ──

    /// A deposit goes back RECLAIM_AFTER after it was made, not a second before.
    function test_reclaimAtItsEdge() public {
        _depositAs(bob, DAI, 1e8, 1e8, _body("d"), alice);
        vm.warp(T0 + 7 days - 1);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e8, 1e8, _body("d"), alice);
        vm.warp(T0 + 7 days);
        chain.reclaim(DAI, 1e8, 1e8, _body("d"), alice);
        assertEq(dai.balanceOf(alice), 1e8 * UNIT);
    }

    /// At a rate of exactly two units a share, 2e8 units buy 1e8 shares and are not stale; a unit less is, both when made and when
    /// pending (it goes back at once).
    function test_staleAtItsEdge() public {
        _setPool(DAI, 3e8, 1e8, T0); // (3e8 + 1e8) / (1e8 + 1e8) = 2
        _depositAs(bob, DAI, 1e8, 2e8, _body("exact"), bob);
        dai.mint(bob, 2e8 * UNIT);
        vm.startPrank(bob);
        dai.approve(address(chain), 2e8 * UNIT);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit(DAI, 1e8, 2e8 - 1, _body("short"), bob);
        vm.stopPrank();
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e8, 2e8, _body("exact"), bob);
        // a block that raises the rate by the least: the pending deposit no longer buys its shares, and goes back at once
        Blk memory b = _still(T0);
        b.pool[2] = 3e8;
        b.shares[2] = 1e8 - 1;
        _land(b);
        chain.reclaim(DAI, 1e8, 2e8, _body("exact"), bob);
    }

    /// An entry is overdue for a block whose own time is FORCE_DELAY after it was posted, not a second earlier; and, whatever time a
    /// block names, once the clock is FORCE_DELAY + OVERDUE_SLACK past it, not a second earlier.
    function test_overdueAtItsEdge() public {
        vm.warp(T0 + 1);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"01"));
        vm.warp(T0 + 1 + FORCE_DELAY);
        Blk memory b = _still(T0 + FORCE_DELAY);
        (b.upTo, b.reach) = (true, 0);
        uint256 snap = vm.snapshotState();
        _land(b); // its time a second short: the entry may wait
        vm.revertToState(snap);
        b.time = T0 + 1 + FORCE_DELAY;
        bytes memory late = abi.encode(_words(b));
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(late, _proofs(), _lists(b));
        // a block naming a time a TIME_WINDOW old, by the clock
        vm.warp(T0 + FORCE_DELAY + 10 minutes);
        b.time = T0 + FORCE_DELAY + 10 minutes - 1 hours;
        snap = vm.snapshotState();
        _land(b);
        vm.revertToState(snap);
        vm.warp(T0 + 1 + FORCE_DELAY + 10 minutes);
        b.time = T0 + 1 + FORCE_DELAY + 10 minutes - 1 hours;
        late = abi.encode(_words(b));
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(late, _proofs(), _lists(b));
    }

    /// With entries overdue, a block that takes MAX_FORCED of them may leave the rest; one that takes fewer may not.
    function test_maxForcedAtItsEdge() public {
        for (uint256 k; k <= chain.MAX_FORCED(); ++k) {
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), abi.encode(k)));
        }
        vm.warp(T0 + FORCE_DELAY);
        Blk memory b = _still(T0 + FORCE_DELAY);
        (b.upTo, b.reach) = (true, chain.MAX_FORCED() - 1);
        bytes memory fewer = abi.encode(_words(b));
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(fewer, _proofs(), _lists(b));
        b.reach = chain.MAX_FORCED();
        _land(b);
        assertEq(chain.queueDone(), chain.MAX_FORCED());
        assertTrue(chain.backlogged() == false, "the one left was posted FORCE_DELAY ago, not FORCE_DELAY + WINDOW");
    }

    /// A block lands from the time it names to TIME_WINDOW after it, both ends included.
    function test_timeWindowAtItsEdges() public {
        Blk memory b = _still(T0);
        bytes memory words = abi.encode(_words(b));
        uint256 snap = vm.snapshotState();
        vm.warp(T0 - 1);
        vm.expectRevert(TacitBlocksV2.BadTime.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(T0 + 1 hours + 1);
        vm.expectRevert(TacitBlocksV2.BadTime.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(T0 + 1 hours);
        chain.land(words, _proofs(), _lists(b));
        vm.revertToState(snap);
        chain.land(words, _proofs(), _lists(b));
    }

    /// Within WINDOW of the last landing only the leader lands, until the first entry has waited FORCE_DELAY + WINDOW.
    function test_backloggedAtItsEdge() public {
        uint256 q = T0 + 100;
        vm.warp(q);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"02"));
        // a landing that leaves the entry (its time before the entry was due), so the leader's window starts again
        vm.warp(q + 700);
        Blk memory keep = _still(q + 500);
        (keep.upTo, keep.reach) = (true, 0);
        _land(keep);
        turns.setLead(alice);
        vm.warp(q + FORCE_DELAY + WINDOW - 1);
        Blk memory b = _still(q + FORCE_DELAY + WINDOW - 1);
        bytes memory words = abi.encode(_words(b));
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(q + FORCE_DELAY + WINDOW);
        assertTrue(chain.backlogged());
        vm.prank(bob);
        chain.land(words, _proofs(), _lists(b));
    }

    /// A drop takes effect DROP_DELAY after it was scheduled, not a second before.
    function test_dropAtItsEdge() public {
        vm.prank(gov);
        chain.scheduleDrop(1);
        vm.warp(T0 + 7 days - 1);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.drop();
        vm.warp(T0 + 7 days);
        chain.drop();
        assertEq(chain.disabled(), 2);
    }

    /// A completion is good up to and at the time its owner signed it good until, and refused a second after; the owner's reclaim
    /// then takes what the box holds.
    function test_aSignatureAtItsEdge() public {
        TacitV2Boxes boxes = _boxes();
        address owner = vm.addr(BOX_KEY);
        dai.mint(boxes.boxOf(DAI, owner), 2e8 * UNIT);
        uint64 until = uint64(T0 + 1 days);
        bytes memory early = _completeSig(boxes, BOX_KEY, DAI, 1e8, _body("early"), alice, 0, address(0), until);
        bytes memory late = _completeSig(boxes, BOX_KEY, DAI, 1e8, _body("late"), alice, 0, address(0), until);
        vm.warp(T0 + 1 days);
        boxes.complete(DAI, owner, 1e8, 1e8, _body("early"), alice, 0, address(0), until, early);
        vm.warp(T0 + 1 days + 1);
        vm.expectRevert(TacitV2Boxes.Expired.selector);
        boxes.complete(DAI, owner, 1e8, 1e8, _body("late"), alice, 0, address(0), until, late);
        bytes memory back = _reclaimSig(boxes, BOX_KEY, DAI, address(dai), alice, uint64(T0 + 1 days + 1));
        boxes.reclaim(DAI, owner, address(dai), alice, uint64(T0 + 1 days + 1), back);
        assertEq(dai.balanceOf(alice), 1e8 * UNIT, "what the completion left");
    }

    /// Each cap holds to the unit, counting what the chain holds for notes and not what is pending: a deposit up to it is taken and
    /// a unit over is not, whatever is pending; deposits pending past it together are each taken, and a landing takes them in only
    /// while the pool stays within it (the rest stay pending).
    function test_capsAtTheirEdge() public {
        chain = _deploy([uint256(3e8 * UNIT), 3e8 * UNIT, 3e8 * UNIT, 3e8 * UNIT]);
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            _setPool(asset, 1e8, 1e8, T0); // held
            _depositAs(bob, asset, 2e8, 2e8, _body("pending"), bob); // pending, up to the cap alone (2e8 shares cost 2e8 at the rate of 1)
            uint256 base = 2e8 * UNIT + UNIT;
            vm.deal(alice, base);
            if (asset != ETH) {
                TokenV2 t = _token(asset); // read before the prank, which the next call takes
                t.mint(alice, base);
                vm.prank(alice);
                t.approve(address(chain), base);
            }
            vm.prank(alice);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.deposit{value: asset == ETH ? base : 0}(asset, 1, 2e8 + 1, _body("over"), alice);
            vm.prank(alice);
            chain.deposit{value: asset == ETH ? 2e8 * UNIT : 0}(asset, 2e8, 2e8, _body("to the cap"), alice);
            assertEq(chain.pendingIn(asset), 4e8, "pending past the cap together");
            // a landing that takes both in is refused; one that takes either lands, and the other stays pending
            Blk memory b = _still(T0);
            b.deposits = bytes.concat(_dep(asset, 2e8, 2e8, _body("pending")), _dep(asset, 2e8, 2e8, _body("to the cap")));
            b.refunds = _two(bob, alice);
            b.pool[a] = 5e8;
            bytes memory words = abi.encode(_words(b));
            TacitBlocksV2.Lists memory l = _lists(b);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.land(words, _proofs(), l);
            b.deposits = _dep(asset, 2e8, 2e8, _body("to the cap"));
            b.refunds = _one(alice);
            b.pool[a] = 3e8;
            _land(b);
            assertEq(chain.inChain(asset), 3e8);
            assertEq(chain.pendingIn(asset), 2e8);
            assertEq(_pendingRefund(asset, 2e8, _body("pending"), 2e8, bob), bob);
        }
    }

    /// With no cap, what the chain answers for in an asset stays within u64 value units to the unit, what is pending counted.
    function test_u64AtItsEdge() public {
        _setPool(DAI, 1e8, 1e8, T0);
        uint256 rest = U64 - 1e8 - 5;
        _depositAs(bob, DAI, 1, rest, _body("most"), bob);
        dai.mint(alice, 6 * UNIT);
        vm.startPrank(alice);
        dai.approve(address(chain), 6 * UNIT);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(DAI, 1, 6, _body("over"), alice);
        chain.deposit(DAI, 1, 5, _body("to the top"), alice);
        vm.stopPrank();
        assertEq(chain.inChain(DAI) + chain.pendingIn(DAI), U64);
    }

    /// The landing names, for each deposit it takes in, the refund address of the pending deposit it takes: one with no deposit kept
    /// for it is refused, as is a list of refunds that is not one per deposit; and of two deposits kept for one record, the one
    /// named is taken in and the other stays pending, to go back to its own refund address.
    function test_aLandingTakesInTheDepositItNames() public {
        _depositAs(alice, DAI, 1e8, 1e8, _body("d"), alice);
        _depositAs(bob, DAI, 1e8, 1e8, _body("d"), bob); // the same record, kept for bob
        assertEq(chain.pendingIn(DAI), 2e8);
        Blk memory b = _still(T0);
        b.deposits = _dep(DAI, 1e8, 1e8, _body("d"));
        b.pool[2] = 1e8;
        b.shares[2] = 1e8;
        bytes memory words = abi.encode(_words(b));
        b.refunds = _one(address(0xC0FFEE));
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.NoSuchDeposit.selector, 0));
        chain.land(words, _proofs(), l);
        l.refunds = new address[](0);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(4)));
        chain.land(words, _proofs(), l);
        l.refunds = _two(bob, alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(4)));
        chain.land(words, _proofs(), l);
        l.refunds = _one(bob);
        chain.land(words, _proofs(), l);
        assertEq(chain.pendingIn(DAI), 1e8);
        assertEq(_pendingRefund(DAI, 1e8, _body("d"), 1e8, bob), address(0), "bob's is taken in");
        assertEq(_pendingRefund(DAI, 1e8, _body("d"), 1e8, alice), alice, "alice's stays");
        // the spend her deposit was for is taken, so no block takes hers in: it goes back to her after RECLAIM_AFTER
        vm.warp(T0 + 7 days);
        chain.reclaim(DAI, 1e8, 1e8, _body("d"), alice);
        assertEq(dai.balanceOf(alice), 1e8 * UNIT);
        assertEq(dai.balanceOf(address(chain)), 1e8 * UNIT);
    }

    /// The switched TAC's supply is what the chain owes in TAC as its books count it (notes and credits), not its
    /// old TAC balance, which holds what was sent outside a deposit too; and both TACs are dead ends from then on.
    function test_theSwitchedSupplyIsWhatTheChainOwes() public {
        _setPool(TAC, 3e8, 3e8, T0);
        Blk memory b = _still(T0);
        b.exits = _exit(TAC, 5e7, carol);
        b.pool[1] = 3e8 - 5e7;
        tac.setRefuses(carol, true); // refused as the block lands: credited
        _land(b);
        tac.setRefuses(carol, false);
        tac.mint(address(chain), 7); // sent outside a deposit
        vm.prank(gov);
        chain.switchTac();
        address next = chain.tacToken();
        assertTrue(next != address(tac));
        uint256 owes = (3e8 - 5e7) * UNIT + 5e7 * UNIT;
        assertEq(TokenV2(next).balanceOf(address(chain)), owes);
        assertEq(tac.balanceOf(address(chain)), owes + 7, "the old TAC stays");
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(TAC, next);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(TAC, address(tac));
        // the credit is paid in the new TAC
        chain.withdraw(TAC, carol);
        assertEq(TokenV2(next).balanceOf(carol), 5e7 * UNIT);
        assertEq(TokenV2(next).balanceOf(address(chain)), (3e8 - 5e7) * UNIT, "what is left is the notes'");
    }

    // ── boxes ──

    /// The key of the boxes' owner in these tests.
    uint256 constant BOX_KEY = uint256(keccak256("tacit-v2-fuzz-box-owner"));

    function _boxes() internal returns (TacitV2Boxes) {
        return new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
    }

    /// `key`'s signature of a completion into the deposit (asset, amount, amount, body, refund) with `tip` to `tipTo`.
    function _completeSig(TacitV2Boxes boxes, uint256 key, bytes32 asset, uint256 amount, bytes32 body, address refund, uint256 tip, address tipTo, uint64 until) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, boxes.completeDigest(vm.addr(key), asset, amount, amount, body, refund, tip, tipTo, until));
        return abi.encodePacked(r, s, v);
    }

    /// `key`'s signature of a reclaim of all of `token` to `to`.
    function _reclaimSig(TacitV2Boxes boxes, uint256 key, bytes32 asset, address token, address to, uint64 until) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, boxes.reclaimDigest(vm.addr(key), asset, token, to, until));
        return abi.encodePacked(r, s, v);
    }

    /// A box completes into exactly the deposit its owner signed, paying the tip it signed, while the signature is good (anyone may
    /// send it, the refund address gets the deposit's reclaim), and not after; what the box held above the deposit and the tip, or
    /// all of it when it did not complete, goes where the owner's reclaim says, at any time.
    function testFuzz_aBoxCompletesWhileItsSignatureIsGood(uint256 assetN, uint256 amount, uint256 validFor, uint256 later, uint256 extra, uint256 tip, bool short) public {
        TacitV2Boxes boxes = _boxes();
        address owner = vm.addr(BOX_KEY);
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        amount = bound(amount, 1, 1e12);
        validFor = bound(validFor, 0, 30 days);
        later = bound(later, 0, 60 days);
        extra = bound(extra, 0, 1e20);
        tip = bound(tip, 0, 1e18);
        address box = boxes.boxOf(asset, owner);
        uint256 paid = short ? amount * UNIT + tip - 1 : amount * UNIT + tip + extra;
        if (asset == ETH) vm.deal(box, paid);
        else _token(asset).mint(box, paid);
        uint64 until = uint64(T0 + validFor);
        bytes memory sig = _completeSig(boxes, BOX_KEY, asset, amount, _body("box"), alice, tip, bob, until);
        vm.warp(T0 + later);
        bool good = later <= validFor;
        if (!good) vm.expectRevert(TacitV2Boxes.Expired.selector);
        else if (short) vm.expectRevert();
        boxes.complete(asset, owner, amount, amount, _body("box"), alice, tip, bob, until, sig);
        if (good && !short) {
            assertEq(_pendingRefund(asset, amount, _body("box"), amount, alice), alice);
            assertEq(_balance(asset, box), extra);
            assertEq(_balance(asset, bob), tip, "the tip, where the owner named it");
            assertEq(_balance(asset, address(chain)), amount * UNIT);
            assertEq(_balance(asset, address(boxes)), 0, "the boxes contract keeps nothing");
        }
        uint256 left = _balance(asset, box);
        uint256 before = _balance(asset, carol);
        address token = asset == ETH ? address(0) : address(_token(asset));
        bytes memory back = _reclaimSig(boxes, BOX_KEY, asset, token, carol, uint64(T0 + later));
        if (left == 0) vm.expectRevert(TacitV2Boxes.Empty.selector);
        boxes.reclaim(asset, owner, token, carol, uint64(T0 + later), back);
        assertEq(_balance(asset, carol) - before, left, "the whole balance goes where the owner says");
        assertEq(_balance(asset, box), 0);
    }

    struct ReclaimCase {
        uint256 assetN;
        uint256 why;
        address caller;
        uint256 at;
        uint256 paid;
        uint256 signer;
    }

    /// Whatever the chain's state (the box could complete, the chain retired, terms at the old rate stale, a token the chain does not
    /// take for the box's asset, TAC from before a switch), the owner's reclaim sends the box's whole balance of the token where it
    /// says, at any time, by anyone's call; another key's signature moves nothing.
    function testFuzz_onlyTheOwnersSignatureMovesABox(ReclaimCase memory c) public {
        TacitV2Boxes boxes = _boxes();
        address owner = vm.addr(BOX_KEY);
        // 0 it can complete, 1 retired, 2 stale, 3 another token, 4 TAC from before a switch
        uint256 why = c.why % 5;
        bytes32 asset = why == 4 ? TAC : bytes32(bound(c.assetN, 1, 4));
        address box = boxes.boxOf(asset, owner);
        uint256 paid = bound(c.paid, 1, 1e20);
        if (asset == ETH) vm.deal(box, paid);
        else _token(asset).mint(box, paid);
        address token = asset == ETH ? address(0) : address(_token(asset));
        if (why == 1) {
            vm.prank(gov);
            chain.retire(address(v1));
        } else if (why == 2) {
            _setPool(asset, 2e8, 1e8, T0); // a share worth more than a unit
        } else if (why == 3) {
            token = asset == DAI ? address(wst) : address(dai);
            TokenV2(token).mint(box, paid);
        } else if (why == 4) {
            vm.prank(gov);
            chain.switchTac();
        }
        uint256 at = T0 + bound(c.at, 0, 400 days);
        vm.warp(at);
        uint256 key = c.signer % 3 == 0 ? uint256(keccak256("someone else")) : BOX_KEY;
        bytes memory sig = _reclaimSig(boxes, key, asset, token, carol, uint64(at));
        uint256 left = _bal(token, box);
        uint256 before = _bal(token, carol);
        vm.prank(c.caller);
        if (key != BOX_KEY) vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        boxes.reclaim(asset, owner, token, carol, uint64(at), sig);
        if (key == BOX_KEY) {
            assertEq(_bal(token, carol) - before, left, "the whole balance goes back");
            assertEq(_bal(token, box), 0);
        } else {
            assertEq(_bal(token, box), left, "nothing moved");
        }
    }

    function _bal(address token, address who) internal view returns (uint256) {
        return token == address(0) ? who.balance : TokenV2(token).balanceOf(who);
    }

    /// No completion names a refund or a tip address, and no reclaim an address, that could not pass on what it gets (no one for a
    /// refund or a reclaim, the boxes contract, the chain, or a token the chain holds: TAC before and after a switch, DAI, wstETH);
    /// one that can completes or reclaims, and a tip named to no one goes to whoever sends the call.
    function testFuzz_aBoxNeverPaysADeadEnd(uint256 kind, uint256 which, bool switched) public {
        TacitV2Boxes boxes = _boxes();
        if (switched) {
            vm.prank(gov);
            chain.switchTac();
        }
        address owner = vm.addr(BOX_KEY);
        address[7] memory bad = [address(0), address(boxes), address(chain), address(tac), chain.tacToken(), address(dai), address(wst)];
        uint256 k = kind % 8;
        address a = k < 7 ? bad[k] : bob;
        dai.mint(boxes.boxOf(DAI, owner), 1e8 * UNIT + 1e18);
        uint64 until = uint64(T0 + 1 days);
        uint256 w = which % 3; // 0 the refund, 1 the tip address, 2 a reclaim's address
        bool refused = w == 1 ? a != address(0) && k < 7 : k < 7;
        if (w < 2) {
            address refund = w == 0 ? a : alice;
            address tipTo = w == 1 ? a : address(0);
            bytes memory sig = _completeSig(boxes, BOX_KEY, DAI, 1e8, _body("box"), refund, 1e18, tipTo, until);
            if (refused) vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            boxes.complete(DAI, owner, 1e8, 1e8, _body("box"), refund, 1e18, tipTo, until, sig);
            if (!refused) {
                assertEq(_pendingRefund(DAI, 1e8, _body("box"), 1e8, refund), refund);
                assertEq(dai.balanceOf(tipTo == address(0) ? address(this) : tipTo), 1e18, "the tip");
            }
        } else {
            bytes memory sig = _reclaimSig(boxes, BOX_KEY, DAI, address(dai), a, until);
            if (refused) vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            boxes.reclaim(DAI, owner, address(dai), a, until, sig);
            if (!refused) assertEq(dai.balanceOf(a), 1e8 * UNIT + 1e18);
        }
    }
}
