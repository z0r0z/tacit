// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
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
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, WINDOW, FORCE_DELAY, address(tac), address(dai), address(wst), EMPTY_ROOT, caps);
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

    function _key(bytes32 asset, uint256 shares, bytes32 body, uint256 amount) internal pure returns (bytes32) {
        return keccak256(abi.encode(asset, shares, body, amount));
    }

    // ── blocks ──

    /// A block's deposits and exits, every asset's pool and shares after it, whom its tips go to, its time, and how far through the
    /// queue it reaches (`reach`; all of it when `upTo` is false).
    struct Blk {
        bytes deposits;
        bytes exits;
        uint256[4] pool;
        uint256[4] shares;
        address feeTo;
        uint256 time;
        bool upTo;
        uint256 reach;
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

    function _words(Blk memory b) internal view returns (bytes32[15] memory w) {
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
    }

    function _lists(Blk memory b) internal pure returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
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

    /// Sets `asset`'s pool to `pool` units behind `shares` shares: a deposit of the units, taken in by a block that says so.
    function _setPool(bytes32 asset, uint256 pool, uint256 shares, uint256 time) internal {
        Blk memory b = _still(time);
        if (pool > 0) {
            bytes32 body = _body(keccak256(abi.encode("set pool", asset, pool, shares, time)));
            _depositAs(alice, asset, 1, pool, body, alice);
            b.deposits = _dep(asset, 1, pool, body);
        }
        uint256 a = uint256(asset) - 1;
        (b.pool[a], b.shares[a]) = (chain.inChain(asset) + pool, shares);
        _land(b);
    }
}

/// @notice Fuzz tests of TacitBlocksV2's own rules, each against an outcome written apart from the contract: what a deposit takes,
///         when a reclaim pays, what `force` queues, what `withdraw` pays, when a verifier drops, and what `land` refuses before
///         any proof is asked; and of TacitV2Boxes: complete until the deadline, refund after. Runs: FOUNDRY_FUZZ_RUNS (default 256).
contract TacitBlocksV2FuzzTest is V2Fixture {
    function setUp() public {
        _base();
        chain = _deploy([NONE, NONE, NONE, NONE]);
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
        uint8 flags; // 1 retired, 2 zero refund, 4 the same deposit already pending
    }

    /// Every deposit is taken or refused exactly as the rules say, in the order the contract checks them: retired, no refund address,
    /// an asset the chain does not hold, a count of nothing or past u64, already pending, stale at the rate the last block left, past
    /// u64 value units or the cap with what is pending and held, and value that is not the amount.
    function testFuzz_depositTakesExactlyWhatTheRulesAllow(DepositCase memory c) public {
        c.body = _body(c.body);
        bytes32 asset = bytes32(bound(c.assetN, 0, 5));
        bytes32 a = asset == 0 || uint256(asset) > 4 ? ETH : asset;
        uint256 ai = uint256(a) - 1;
        uint256[4] memory caps = [NONE, NONE, NONE, NONE];
        caps[ai] = c.cap % 3 == 0 ? NONE : bound(c.cap, 1, 1e30);
        chain = _deploy(caps);
        // what the chain already answers for, and its rate
        uint256 room = caps[ai] == NONE ? U64 : _min(U64, caps[ai] / UNIT);
        c.pool = bound(c.pool, 0, room / 2);
        if (c.pool > 0) _setPool(a, c.pool, bound(c.poolShares, 0, U64), T0);
        c.pendingAmount = bound(c.pendingAmount, 0, room - c.pool);
        if (c.pendingAmount > 0 && !_stale(a, 1, c.pendingAmount)) _depositAs(bob, a, 1, c.pendingAmount, _body("pending"), bob);
        // the deposit
        c.amount = c.amount % 4 == 0 ? bound(c.amount, 0, U64 + 2) : c.amount;
        c.shares = c.shares % 4 == 0 ? bound(c.shares, 0, U64 + 2) : (c.shares % 5 == 0 && c.amount <= U64) ? _most(a, c.amount) : c.shares;
        address refund = c.flags & 2 != 0 ? address(0) : alice;
        if (c.flags & 4 != 0 && _valid(asset, c.shares, c.amount) && !_stale(a, c.shares, c.amount) && _fits(a, c.amount, chain.pendingIn(a), caps[ai])) {
            _depositAs(alice, asset, c.shares, c.amount, c.body, alice);
        }
        if (c.flags & 1 != 0) {
            vm.prank(gov);
            chain.retire(address(v1));
        }
        uint256 base = c.amount <= U64 ? c.amount * UNIT : 0;
        uint256 value = asset == ETH ? (c.valueOff % 5 == 0 ? base + bound(c.valueOff, 1, 1e18) : base) : (c.valueOff % 7 == 0 ? 1 : 0);
        bytes memory why;
        if (chain.successor() != address(0)) why = abi.encodeWithSelector(TacitBlocksV2.Retired_.selector);
        else if (refund == address(0)) why = abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0);
        else if (asset != a) why = abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, asset);
        else if (!_valid(asset, c.shares, c.amount)) why = abi.encodeWithSelector(TacitBlocksV2.BadValue.selector);
        else if (_pendingRefund(asset, c.shares, c.body, c.amount) != address(0)) why = abi.encodeWithSelector(TacitBlocksV2.DepositPending.selector);
        else if (_stale(asset, c.shares, c.amount)) why = abi.encodeWithSelector(TacitBlocksV2.BadValue.selector);
        else if (!_fits(asset, c.amount, chain.pendingIn(asset), caps[ai])) why = abi.encodeWithSelector(TacitBlocksV2.OverCap.selector);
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
        (address r, uint40 madeAt, uint56 forced) = chain.pending(_key(asset, c.shares, c.body, c.amount));
        assertEq(r, alice);
        assertEq(madeAt, T0);
        assertEq(forced, 0);
    }

    function _min(uint256 x, uint256 y) internal pure returns (uint256) {
        return x < y ? x : y;
    }

    function _valid(bytes32 asset, uint256 shares, uint256 amount) internal pure returns (bool) {
        return asset != 0 && uint256(asset) <= 4 && amount > 0 && amount <= U64 && shares > 0 && shares <= U64;
    }

    function _fits(bytes32 asset, uint256 amount, uint256 pendingIn, uint256 cap) internal view returns (bool) {
        uint256 accounted = chain.inChain(asset) + pendingIn + amount;
        return accounted <= U64 && accounted * UNIT <= cap;
    }

    /// The most shares `amount` units buy at the rate the last block left.
    function _most(bytes32 asset, uint256 amount) internal view returns (uint256) {
        (uint64 p, uint64 s) = chain.pools(asset);
        uint256 v = _virtual(asset);
        return amount * (uint256(s) + v) / (uint256(p) + v);
    }

    function _pendingRefund(bytes32 asset, uint256 shares, bytes32 body, uint256 amount) internal view returns (address r) {
        (r,,) = chain.pending(_key(asset, shares, body, amount));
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
    /// passed it, but never while an entry its depositor queued is ahead of the chain; anyone may send it back.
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
        (,, uint56 forced) = chain.pending(_key(asset, 1e8, _body("d"), 1e8));
        bool ahead = forced > chain.queueDone();
        uint256 before = _balance(asset, alice);
        vm.prank(caller);
        if (!due) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        else if (ahead) vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(asset, 1e8, 1e8, _body("d"));
        if (due && !ahead) {
            assertEq(_balance(asset, alice) - before, 1e8 * UNIT, "the refund address, not the depositor or the caller");
            assertEq(chain.pendingIn(asset), 0);
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.reclaim(asset, 1e8, 1e8, _body("d"));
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
        bytes32 fill;
    }

    /// `force` reads its header as the program does and queues exactly what it should: its length, a known anchor or none, known
    /// flags, a known asset for an exit, a whole deposit part naming a deposit whose refund address sends it and which no queued entry
    /// ahead takes in. A queued entry chains the queue's hash and marks its deposit.
    function testFuzz_forceReadsTheHeader(ForceCase memory c) public {
        _setPool(ETH, 1e8, 1e8, T0); // a known root
        bytes32 known = chain.noteRoot();
        _depositAs(alice, DAI, 5e8, 5e8, _body("dai"), alice);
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
        else if (c.flags & 1 != 0 && !(c.depositKind % 3 == 0 && who == alice)) why = abi.encodeWithSelector(TacitBlocksV2.NotDepositor.selector);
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
        (,, uint56 forced) = chain.pending(_key(DAI, 5e8, _body("dai"), 5e8));
        assertEq(forced, c.flags & 1 != 0 ? i + 1 : 0, "a deposit entry marks its deposit");
        if (c.flags & 1 != 0) {
            // not twice while it is ahead; again once the chain has passed it
            vm.prank(alice);
            vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
            chain.force(p);
            _land(_still(T0));
            vm.prank(alice);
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

    /// What exits credit an address is paid to it once, by whoever calls, in every asset; the contract never pays itself.
    function testFuzz_withdrawPaysWhatExitsCreditedOnce(uint256 assetN, uint256 out, uint256 second, address to, address caller) public {
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        assumeNotPrecompile(to);
        assumeNotForgeAddress(to);
        vm.assume(to != address(0) && to.code.length == 0 && to != address(chain));
        _setPool(asset, 1e12, 1e12, T0);
        out = bound(out, 1, 1e12);
        second = bound(second, 0, 1e12 - out);
        Blk memory b = _still(T0);
        b.exits = second > 0 ? bytes.concat(_exit(asset, out, to), _exit(asset, second, to)) : _exit(asset, out, to);
        b.pool[uint256(asset) - 1] = 1e12 - out - second;
        _land(b);
        assertEq(chain.owed(asset, to), (out + second) * UNIT);
        uint256 before = _balance(asset, to);
        vm.prank(caller);
        chain.withdraw(asset, to);
        assertEq(_balance(asset, to) - before, (out + second) * UNIT);
        assertEq(chain.owed(asset, to), 0);
        chain.withdraw(asset, to);
        assertEq(_balance(asset, to) - before, (out + second) * UNIT, "paid once");
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(asset, address(chain));
    }

    /// An exit to the landing contract itself is credited and can never be withdrawn: the units stay in the contract for good.
    function test_anExitToTheContractItselfIsLockedForGood() public {
        _setPool(DAI, 1e12, 1e12, T0);
        Blk memory b = _still(T0);
        b.exits = _exit(DAI, 5e11, address(chain));
        b.pool[2] = 5e11;
        _land(b);
        assertEq(chain.owed(DAI, address(chain)), 5e11 * UNIT);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(DAI, address(chain));
        assertEq(dai.balanceOf(address(chain)), 1e12 * UNIT, "held, owed to no one who can take it");
    }

    // ── governance ──

    /// A scheduled drop takes effect DROP_DELAY after it was scheduled, by anyone's call, unless cancelled; the first verifier only
    /// while no block has landed for STUCK_AFTER, and a block landing cancels its scheduled drop; one verifier always stays.
    function testFuzz_dropTimingAndTheStuckRule(bool first, uint256 wait, uint256 landAfter, uint256 dropAfter, uint8 cancel, address caller) public {
        uint8 i = first ? 0 : 1;
        wait = bound(wait, 0, 20 days);
        landAfter = bound(landAfter, 0, 20 days);
        dropAfter = bound(dropAfter, 0, 20 days);
        uint256 ts = T0 + wait;
        vm.warp(ts);
        vm.prank(gov);
        chain.scheduleDrop(i);
        assertEq(chain.dropping(), i + 1);
        assertEq(chain.dropAt(), ts + 7 days);
        uint256 lastLanded = T0;
        bool lapsed;
        if (cancel % 3 == 1 && landAfter < dropAfter) {
            vm.warp(ts + landAfter);
            _land(_still(ts + landAfter));
            lastLanded = ts + landAfter;
            lapsed = i == 0;
        }
        if (cancel % 3 == 2) {
            vm.prank(gov);
            chain.cancelDrop();
            lapsed = true;
        }
        vm.warp(ts + dropAfter);
        bool due = !lapsed && ts + dropAfter >= ts + 7 days;
        vm.prank(caller);
        if (!due) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        else if (i == 0 && ts + dropAfter < lastLanded + 7 days) vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        bool dropped = due && !(i == 0 && ts + dropAfter < lastLanded + 7 days);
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
            _land(_still(ts + dropAfter));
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

    /// A block lands only from the time it names to TIME_WINDOW after it, and only with word 12's top four bytes zero.
    function testFuzz_landsOnlyWithinItsTimeWindow(uint256 named, uint32 top) public {
        named = bound(named, T0 - 2 hours, T0 + 2 hours);
        vm.warp(T0);
        bytes32[15] memory w = _words(_still(named));
        if (top != 0) w[12] = bytes32(uint256(w[12]) | (uint256(top) << 224));
        TacitBlocksV2.Lists memory l = _lists(_still(named));
        if (top != 0 || named > T0 || named + 1 hours < T0) vm.expectRevert(TacitBlocksV2.BadTime.selector);
        chain.land(abi.encode(w), _proofs(), l);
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
    /// first entry left behind not overdue by the block's own time, unless the block took MAX_FORCED entries.
    function testFuzz_theQueueWordsAndTheOverdueRule(uint8 posts, uint256 reach, uint256 blockTime, bytes32 wrongHash, uint256 gaps) public {
        uint256 n = bound(posts, 0, 40);
        uint256 t = T0;
        for (uint256 k; k < n; ++k) {
            t += (gaps >> (k % 200)) % 300;
            vm.warp(t);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), abi.encode(k)));
        }
        uint256 done = bound(reach, 0, n + 2);
        uint256 time = bound(blockTime, t, t + 2 hours);
        vm.warp(time + 1);
        Blk memory b = _still(time);
        (b.upTo, b.reach) = (true, done);
        bytes32[15] memory w;
        if (done <= n) w = _words(b);
        else {
            b.reach = 0;
            w = _words(b);
            w[10] = bytes32(done);
        }
        bool badHash = wrongHash != bytes32(0) && wrongHash != w[11] && uint256(wrongHash) % 2 == 0;
        if (badHash) w[11] = wrongHash;
        if (done > n || badHash) vm.expectRevert(TacitBlocksV2.BadQueue.selector);
        else if (done < n && time >= chain.queuedAt(done) + FORCE_DELAY && done < 16) vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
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

    /// Fifteen words exactly, one proof a verifier, the relation pinned and the block on top of the state and the note root.
    function testFuzz_thePublicWordsAndProofsMustBeWhole(uint16 len, uint8 proofs, uint8 which) public {
        Blk memory b = _still(T0);
        len = uint16(bound(len, 0, 600));
        bytes memory words = abi.encode(_words(b));
        if (len != 480) {
            bytes memory odd = new bytes(len);
            vm.expectRevert(TacitBlocksV2.BadPublicValues.selector);
            chain.land(odd, _proofs(), _lists(b));
        }
        proofs = uint8(bound(proofs, 0, 5));
        if (proofs != 2) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, proofs));
            chain.land(words, new bytes[](proofs), _lists(b));
        }
        bytes32[15] memory w = _words(b);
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
        chain.reclaim(DAI, 1e8, 1e8, _body("d"));
        vm.warp(T0 + 7 days);
        chain.reclaim(DAI, 1e8, 1e8, _body("d"));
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
        chain.reclaim(DAI, 1e8, 2e8, _body("exact"));
        // a block that raises the rate by the least: the pending deposit no longer buys its shares, and goes back at once
        Blk memory b = _still(T0);
        b.pool[2] = 3e8;
        b.shares[2] = 1e8 - 1;
        _land(b);
        chain.reclaim(DAI, 1e8, 2e8, _body("exact"));
    }

    /// An entry is overdue for a block whose own time is FORCE_DELAY after it was posted, not a second earlier.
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
    }

    /// With entries overdue, a block that takes MAX_FORCED of them may leave the rest; one that takes fewer may not.
    function test_maxForcedAtItsEdge() public {
        for (uint256 k; k < 17; ++k) {
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), abi.encode(k)));
        }
        vm.warp(T0 + FORCE_DELAY);
        Blk memory b = _still(T0 + FORCE_DELAY);
        (b.upTo, b.reach) = (true, 15);
        bytes memory fifteen = abi.encode(_words(b));
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(fifteen, _proofs(), _lists(b));
        b.reach = 16;
        _land(b);
        assertEq(chain.queueDone(), 16);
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

    /// The stuck rule holds by the cancel alone: a landing after the first verifier's drop is scheduled cancels it, and with none,
    /// the last landing was before the schedule, so STUCK_AFTER has passed by the time DROP_DELAY has. NotStuck is never reached.
    function testFuzz_theStuckCheckIsNeverWhatRefuses(uint256 landAt, uint256 scheduleAt, uint256 dropAt) public {
        landAt = bound(landAt, T0, T0 + 30 days);
        scheduleAt = bound(scheduleAt, T0, T0 + 30 days);
        dropAt = bound(dropAt, scheduleAt, scheduleAt + 30 days);
        bool landsFirst = landAt <= scheduleAt;
        if (landsFirst) {
            vm.warp(landAt);
            _land(_still(landAt));
        }
        vm.warp(scheduleAt);
        vm.prank(gov);
        chain.scheduleDrop(0);
        if (!landsFirst && landAt <= dropAt) {
            vm.warp(landAt);
            _land(_still(landAt));
        }
        vm.warp(dropAt);
        try chain.drop() {
            assertEq(chain.disabled(), 1);
        } catch (bytes memory why) {
            assertEq(bytes4(why), TacitBlocksV2.TooSoon.selector, "only TooSoon refuses");
        }
    }

    /// A box completes up to and at its deadline, and goes back only after it.
    function test_aBoxsDeadlineAtItsEdge() public {
        TacitV2Boxes boxes = new TacitV2Boxes(chain);
        TacitV2Boxes.Intent memory it = TacitV2Boxes.Intent(DAI, 1e8, 1e8, _body("box"), alice, uint64(T0 + 1 days));
        dai.mint(boxes.boxOf(it), 2e8 * UNIT);
        vm.warp(T0 + 1 days);
        vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(it, address(dai));
        boxes.complete(it);
        vm.warp(T0 + 1 days + 1);
        vm.expectRevert(TacitV2Boxes.TooLate.selector);
        boxes.complete(it);
        boxes.reclaim(it, address(dai));
        assertEq(dai.balanceOf(alice), 1e8 * UNIT, "what was paid over the amount goes back");
    }

    /// Each cap holds to the unit: up to it is taken, a unit over is not, counting what is pending and what is held.
    function test_capsAtTheirEdge() public {
        chain = _deploy([uint256(3e8 * UNIT), 3e8 * UNIT, 3e8 * UNIT, 3e8 * UNIT]);
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            _setPool(asset, 1e8, 1e8, T0); // held
            _depositAs(bob, asset, 1e8, 1e8, _body("pending"), bob); // pending
            uint256 base = 1e8 * UNIT + UNIT;
            TokenV2 t = asset == ETH ? TokenV2(address(0)) : _token(asset);
            vm.deal(alice, base);
            if (asset != ETH) {
                t.mint(alice, base);
                vm.prank(alice);
                t.approve(address(chain), base);
            }
            vm.prank(alice);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.deposit{value: asset == ETH ? base : 0}(asset, 1, 1e8 + 1, _body("over"), alice);
            vm.prank(alice);
            chain.deposit{value: asset == ETH ? 1e8 * UNIT : 0}(asset, 1, 1e8, _body("to the cap"), alice);
        }
    }

    // ── boxes ──

    /// A box completes into exactly its deposit until its deadline (anyone may complete it, the refund address gets the deposit's
    /// reclaim) and after it only pays its whole balance back to its refund address; what is paid over the amount stays for that.
    function testFuzz_aBoxCompletesUntilItsDeadlineThenOnlyRefunds(uint256 assetN, uint256 amount, uint256 deadlineIn, uint256 later, uint256 extra, bool short) public {
        TacitV2Boxes boxes = new TacitV2Boxes(chain);
        bytes32 asset = bytes32(bound(assetN, 1, 4));
        amount = bound(amount, 1, 1e12);
        deadlineIn = bound(deadlineIn, 0, 30 days);
        later = bound(later, 0, 60 days);
        extra = bound(extra, 0, 1e20);
        TacitV2Boxes.Intent memory it = TacitV2Boxes.Intent(asset, amount, amount, _body("box"), alice, uint64(T0 + deadlineIn));
        address box = boxes.boxOf(it);
        uint256 paid = short ? amount * UNIT - 1 : amount * UNIT + extra;
        if (asset == ETH) vm.deal(box, paid);
        else _token(asset).mint(box, paid);
        vm.warp(T0 + later);
        bool open = T0 + later <= T0 + deadlineIn;
        if (!open) vm.expectRevert(TacitV2Boxes.TooLate.selector);
        else if (short) vm.expectRevert();
        boxes.complete(it);
        if (open && !short) {
            assertEq(_pendingRefund(asset, amount, _body("box"), amount), alice);
            assertEq(_balance(asset, box), extra);
            assertEq(_balance(asset, address(chain)), amount * UNIT);
            assertEq(_balance(asset, address(boxes)), 0, "the boxes contract keeps nothing");
        }
        uint256 left = _balance(asset, box);
        uint256 before = _balance(asset, alice);
        address token = asset == ETH ? address(0) : address(_token(asset));
        if (open) vm.expectRevert(TacitV2Boxes.TooEarly.selector);
        boxes.reclaim(it, token);
        if (!open) {
            assertEq(_balance(asset, alice) - before, left, "the whole balance goes back");
            assertEq(_balance(asset, box), 0);
        }
    }
}
