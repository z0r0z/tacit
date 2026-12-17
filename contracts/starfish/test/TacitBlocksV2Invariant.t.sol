// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Everything anyone may do to TacitBlocksV2 and its boxes, with bounded inputs, each refusal the rules call for asserted,
///         and books kept apart from the contract's: what came into and left the chain by token, what each asset's notes and pending
///         deposits hold, what each address is owed, the queue, the verifier set, retirement, the TAC switch, and every box's balance.
///         Blocks are written here and proven by stub verifiers, so the contract's own checks and books are what is under test.
contract V2Handler is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant U64 = type(uint64).max;
    uint256 constant FORCE_DELAY = 10 minutes;
    uint256 constant OVERDUE_SLACK = 10 minutes;
    uint256 constant WINDOW = 600;
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    /// The two top bits of each 4-byte word, which a body hash (the block program's `body_hash`) never sets.
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    /// An address no deposit is ever kept for.
    address constant NOBODY = address(0xBEEF);

    TacitBlocksV2 public chain;
    TacitV2Boxes public boxes;
    TokenV2 public tac;
    TokenV2 public dai;
    TokenV2 public wst;
    address public gov;
    address[] public actors;
    uint256[4] public caps;
    /// The time, kept here: under via_ir a read of block.timestamp after vm.warp can be stale.
    uint256 public time;

    // ── the books ──
    struct Dep {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint256 madeAt;
        uint256 forced;
        bool live;
    }

    Dep[] public deps;
    uint256[4] public inChain;
    uint256[4] public pendingIn;
    /// Donations: sent to the chain outside a deposit, so the chain answers for none of it.
    uint256[4] public extra;
    uint256[4] public owedSum;
    mapping(uint256 => mapping(address => uint256)) public owed;
    /// Base units into and out of the chain, by token (address(0) for ETH).
    mapping(address => uint256) public came;
    mapping(address => uint256) public left;
    address public oldTac;
    uint256 public queued;
    uint256 public queueDone;
    bytes32 public queueHash;
    mapping(uint256 => uint256) public queuedAt;
    /// What each queue entry escrowed (value units) and who posted it, and what the entries no block has taken hold in all.
    mapping(uint256 => uint256) public feeAt;
    mapping(uint256 => address) public postedBy;
    uint256 public escrowUnits;
    uint256 public lastLanded;
    /// The time the last block named.
    uint256 public lastTime;
    uint256 public height;
    /// Blocks that passed queue entries over unread, and the entries they passed over.
    uint256 public skips;
    uint256 public skipped;
    /// When the last of them landed, and how many ran (the contract's `lastSkipped` and `skipRun`).
    uint256 public lastSkipped;
    uint256 public skipRun;
    bytes32[] public roots;
    uint8 public dropping;
    uint256 public dropAt;
    uint8 public everDisabled;
    address public successor;

    /// A box paid: its asset, its owner's key, and the token it was paid in.
    struct Box {
        bytes32 asset;
        uint256 key;
        address token;
    }

    /// The keys of the boxes' three owners.
    uint256[3] internal ownerKeys = [uint256(0xB0C51), 0xB0C52, 0xB0C53];
    Box[] internal boxList;
    mapping(address => mapping(address => uint256)) public boxHeld;
    /// The signatures the boxes contract has taken, by owner and digest.
    mapping(address => mapping(bytes32 => bool)) internal taken;
    uint256 public counter;

    constructor(TacitBlocksV2 chain_, TacitV2Boxes boxes_, TokenV2 tac_, TokenV2 dai_, TokenV2 wst_, address gov_, uint256[4] memory caps_, uint256 t) {
        (chain, boxes, tac, dai, wst, gov, caps, time) = (chain_, boxes_, tac_, dai_, wst_, gov_, caps_, t);
        lastLanded = t;
        for (uint256 i = 1; i <= 5; ++i) {
            actors.push(address(uint160(0xAC70 + i)));
        }
    }

    // ── what the handler reads ──

    function boxCount() external view returns (uint256) {
        return boxList.length;
    }

    function boxAt(uint256 i) external view returns (bytes32 asset, address owner, address token_) {
        Box memory b = boxList[i];
        return (b.asset, vm.addr(b.key), b.token);
    }

    function depCount() external view returns (uint256) {
        return deps.length;
    }

    function actorCount() external view returns (uint256) {
        return actors.length;
    }

    function token(uint256 a) public view returns (address) {
        return a == 0 ? address(0) : a == 1 ? chain.tokenOf(bytes32(uint256(2))) : a == 2 ? address(dai) : address(wst);
    }

    function balanceOf(address t, address who) public view returns (uint256) {
        return t == address(0) ? who.balance : TokenV2(t).balanceOf(who);
    }

    /// Where nothing paid out could be passed on: the chain and the tokens it holds (TAC before and after a switch, DAI, wstETH).
    function deadEnds() public view returns (address[6] memory) {
        return [address(chain), address(tac), chain.tacToken(), address(dai), address(wst), chain.SWITCHED_TAC()];
    }

    function _deadEnd(address to) internal view returns (bool) {
        return to == address(chain) || to == address(tac) || to == chain.tacToken() || to == address(dai) || to == address(wst) || to == chain.SWITCHED_TAC();
    }

    /// The run of blocks that passed entries over which the queue's first entry continues: it fell overdue within 30 days of the
    /// last of them landing.
    function runNow() public view returns (uint256) {
        return queueDone < queued && queuedAt[queueDone] + FORCE_DELAY < lastSkipped + 30 days ? skipRun : 0;
    }

    /// How long the chain must be stuck before a block may pass entries over: a week, doubled for each block of the run.
    function skipWaitNow() public view returns (uint256) {
        return 7 days << runNow();
    }

    /// Whether the chain is stuck by the books: retired, no landing for a day past the skip wait, and the oldest entry left in the
    /// queue overdue (FORCE_DELAY old) for all of it.
    function stuckNow() public view returns (bool) {
        uint256 wait = skipWaitNow() + 1 days;
        return successor != address(0) && time >= lastLanded + wait && queueDone < queued && time >= queuedAt[queueDone] + FORCE_DELAY + wait;
    }

    function _virtual(uint256 a) internal pure returns (uint256) {
        return a == 0 || a == 3 ? 1e5 : 1e8;
    }

    function _most(uint256 a, uint256 amount) internal view returns (uint256) {
        (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
        return amount * (uint256(s) + _virtual(a)) / (uint256(p) + _virtual(a));
    }

    function _stale(Dep memory d) internal view returns (bool) {
        (uint64 p, uint64 s) = chain.pools(d.asset);
        uint256 a = uint256(d.asset) - 1;
        return d.amount * (uint256(s) + _virtual(a)) < d.shares * (uint256(p) + _virtual(a));
    }

    /// The most value units of asset `a` the chain holds for notes.
    /// What `shares` of asset `a` cost at the pool counts the chain holds now (what the pool takes a deposit in for; the rest paid goes
    /// back to the refund address).
    function costNow(uint256 a, uint256 shares) public view returns (uint256) {
        (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
        return (shares * (uint256(p) + _virtual(a)) + uint256(s) + _virtual(a) - 1) / (uint256(s) + _virtual(a));
    }

    function capUnits(uint256 a) public view returns (uint256) {
        return caps[a] / UNIT > U64 ? U64 : caps[a] / UNIT;
    }

    /// Whether a deposit of `amount` units fits: what the chain answers for within u64 value units, what it holds for notes within
    /// the cap (what is pending counts nothing against it).
    function _fits(uint256 a, uint256 amount) internal view returns (bool) {
        return inChain[a] + pendingIn[a] + amount <= U64 && inChain[a] + amount <= capUnits(a);
    }

    /// The most units a deposit of asset `a` may be now.
    function _room(uint256 a) internal view returns (uint256) {
        uint256 answered = inChain[a] + pendingIn[a];
        uint256 byU64 = answered >= U64 ? 0 : U64 - answered;
        uint256 byCap = inChain[a] >= capUnits(a) ? 0 : capUnits(a) - inChain[a];
        return byU64 < byCap ? byU64 : byCap;
    }

    /// The live deposit kept for `d`'s record and `refund`, if any.
    function _kept(Dep memory d, address refund) internal view returns (bool, uint256) {
        for (uint256 k; k < deps.length; ++k) {
            Dep storage e = deps[k];
            if (e.live && e.refund == refund && e.asset == d.asset && e.shares == d.shares && e.body == d.body && e.amount == d.amount) return (true, k);
        }
        return (false, 0);
    }

    /// `who` gets `base` of asset `a`'s token, when it can be minted (not the switched TAC, which nothing mints).
    function _fund(uint256 a, address who, uint256 base) internal returns (bool) {
        address t = token(a);
        if (t == address(0)) {
            vm.deal(who, who.balance + base);
            return true;
        }
        if (a == 1 && oldTac != address(0)) return TokenV2(t).balanceOf(who) >= base;
        TokenV2(t).mint(who, base);
        return true;
    }

    // ── deposits ──

    /// A deposit of a fresh record or a copy of one made before, for the depositor, another or (refused) a dead end.
    function deposit(uint256 who, uint256 assetN, uint256 amount, uint256 slack, uint256 refundKind, uint256 copy) external {
        address actor = actors[who % actors.length];
        address refund = refundKind % 3 == 0 ? actors[(who % actors.length + 1) % actors.length] : actor;
        if (refundKind % 11 == 10) refund = deadEnds()[(refundKind / 11) % 6];
        bytes32 body = keccak256(abi.encode("deposit", counter++)) & ~BODY_TOP_BITS;
        if (successor != address(0) || _deadEnd(refund)) {
            vm.prank(actor);
            if (successor != address(0)) vm.expectRevert(TacitBlocksV2.Retired_.selector);
            else vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.deposit(bytes32(assetN % 4 + 1), 1, 1, body, refund);
            return;
        }
        Dep memory d;
        if (copy % 4 == 0 && deps.length > 0) {
            // a record made before, for this refund address: its own deposit unless one is kept for that address already
            Dep memory e = deps[(copy / 4) % deps.length];
            d = Dep(e.asset, e.shares, e.amount, e.body, refund, time, 0, true);
        } else {
            uint256 a = assetN % 4;
            uint256 room = _room(a);
            if (room == 0) return;
            amount = amount % 8 == 0 ? room : bound(amount, 1, room < 1e15 ? room : 1e15);
            uint256 most = _most(a, amount);
            if (most == 0) return;
            d = Dep(bytes32(a + 1), most - bound(slack, 0, most / 4), amount, body, refund, time, 0, true);
        }
        uint256 ai = uint256(d.asset) - 1;
        (bool kept,) = _kept(d, refund);
        bytes4 why = kept ? TacitBlocksV2.DepositPending.selector : (d.amount > type(uint64).max || d.shares > type(uint64).max) ? TacitBlocksV2.BadValue.selector : _stale(d) ? TacitBlocksV2.BadValue.selector : !_fits(ai, d.amount) ? TacitBlocksV2.OverCap.selector : bytes4(0);
        if (why != 0) {
            vm.prank(actor);
            vm.expectRevert(why);
            chain.deposit(d.asset, d.shares, d.amount, d.body, refund);
            return;
        }
        uint256 base = d.amount * UNIT;
        if (!_fund(ai, actor, base)) return;
        address t = token(ai);
        vm.startPrank(actor);
        if (t != address(0)) TokenV2(t).approve(address(chain), base);
        chain.deposit{value: t == address(0) ? base : 0}(d.asset, d.shares, d.amount, d.body, refund);
        vm.stopPrank();
        deps.push(d);
        pendingIn[ai] += d.amount;
        came[t] += base;
    }

    /// A reclaim of a record made here, for its refund address or, now and then, another (for which none may be kept).
    /// A caller the fuzzer may pick: one of the actors, or a stranger that no CREATE2 box can sit at. A counterfactual box is funded but
    /// undeployed, so nobody can send a transaction from it; pranking as one bumps its nonce and a later box creation hits CreateCollision.
    function _caller(address c) internal view returns (address) {
        for (uint256 i; i < actors.length; ++i) {
            if (actors[i] == c) return c;
        }
        return address(uint160(uint256(keccak256(abi.encode("stranger", c)))));
    }

    function reclaim(uint256 i, uint256 jump, address caller, uint256 other) external {
        caller = _caller(caller);
        if (deps.length == 0) return;
        _warp(jump % 3 == 0 ? bound(jump, 0, 8 days) : 0);
        Dep memory e = deps[i % deps.length];
        address refund = other % 4 == 0 ? actors[(other / 4) % actors.length] : e.refund;
        (bool kept, uint256 k) = _kept(e, refund);
        if (!kept) {
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.reclaim(e.asset, e.shares, e.amount, e.body, refund);
            return;
        }
        Dep storage d = deps[k];
        uint256 a = uint256(d.asset) - 1;
        // as the contract: stale, RECLAIM_AFTER old, or past the cap with what the chain holds, counting the shares' cost, not the funded amount (the caps never change here)
        bool due = _stale(d) || time >= d.madeAt + 7 days || chain.inChain(d.asset) + costNow(a, d.shares) > capUnits(a);
        if (!due || d.forced > queueDone) {
            vm.expectRevert(!due ? TacitBlocksV2.TooSoon.selector : TacitBlocksV2.DepositQueued.selector);
            chain.reclaim(d.asset, d.shares, d.amount, d.body, refund);
            return;
        }
        address t = token(a);
        uint256 before = balanceOf(t, refund);
        vm.prank(caller);
        chain.reclaim(d.asset, d.shares, d.amount, d.body, refund);
        assertEq(balanceOf(t, refund) - before, d.amount * UNIT, "a reclaim pays the refund address");
        d.live = false;
        pendingIn[a] -= d.amount;
        left[t] += d.amount * UNIT;
    }

    // ── the queue ──

    function force(uint256 kind, uint256 i, uint256 who, uint256 len) external {
        address sender = actors[who % actors.length];
        bytes memory p;
        if (kind % 3 != 0 && deps.length > 0) {
            // a record made here, posted by its refund address or by someone else, who finds a deposit only where one is kept for them
            Dep memory e = deps[i % deps.length];
            p = abi.encodePacked(bytes32(0), e.asset, uint8(1 | (kind & 2)), uint64(e.shares), uint64(e.amount), e.body, bytes32(len));
            if (kind % 3 == 1) sender = e.refund;
            (bool kept, uint256 k) = _kept(e, sender);
            if (!kept) {
                vm.prank(sender);
                vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
                chain.force(p);
                return;
            }
            Dep storage d = deps[k];
            if (d.forced > queueDone) {
                vm.prank(sender);
                vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
                chain.force(p);
                return;
            }
            d.forced = queued + 1;
        } else {
            bytes32 anchor = roots.length == 0 || i % 2 == 0 ? bytes32(0) : roots[i % roots.length];
            uint8 flags = uint8(kind & 2);
            bytes32 asset = flags != 0 || i % 3 == 0 ? bytes32(1 + i % 4) : keccak256(abi.encode(i));
            p = abi.encodePacked(anchor, asset, flags, new bytes(len % 300));
        }
        // the escrow: the least the chain asks, now and then more (whole value units)
        uint256 fee = chain.FORCE_FEE() + (len % 3) * UNIT;
        vm.deal(sender, sender.balance + fee);
        vm.prank(sender);
        chain.force{value: fee}(p);
        came[address(0)] += fee;
        escrowUnits += fee / UNIT;
        feeAt[queued] = fee / UNIT;
        postedBy[queued] = sender;
        queueHash = sha256(abi.encodePacked("tacit-v2-queue", queueHash, sha256(p)));
        queuedAt[queued] = time;
        queued += 1;
    }

    // ── landing ──

    struct LandArgs {
        uint256 back;
        uint256 reach;
        uint256 takes;
        uint256 exits;
        uint256 seed;
        uint256 sharesSeed;
        uint256 spoil;
    }

    /// What a block publishes, and the words it lands with (`skip`: how many queue entries it passed over unread).
    struct Blk {
        uint256 t;
        address feeTo;
        uint256 done;
        bytes deposits;
        bytes exits;
        address[] refunds;
        uint256[4] pool;
        uint256[4] shares;
        uint256 skip;
    }

    /// Whether, by the books, a block naming time `t` finds the chain stuck, so that it may pass queue entries over unread: nothing
    /// landed for the skip wait, and the first entry no block has reached overdue for all of it.
    function _stuckBy(uint256 t) internal view returns (bool) {
        uint256 wait = skipWaitNow();
        return queueDone < queued && t >= lastLanded + wait && t >= queuedAt[queueDone] + FORCE_DELAY + wait;
    }

    /// A block: a time within TIME_WINDOW before now and no earlier than the last block's; when the chain is stuck by that time, now
    /// and then passing over some of the queue's next entries overdue by then, unread; as far through the queue as leaves nothing
    /// overdue (judged at its time, or OVERDUE_SLACK behind the clock where that is later) or MAX_FORCED read; some pending deposits
    /// taken in, each while its pool stays within its cap (the rest passed over), with their refund addresses; some exits, to anyone
    /// or a dead end. Now and then a spoiled copy of it goes first, refused with the error the rules name.
    function land(LandArgs memory x) external {
        Blk memory b;
        uint256 lo = time - 1 hours > lastTime ? time - 1 hours : lastTime;
        b.t = time - bound(x.back, 0, time - lo);
        b.feeTo = actors[x.seed % actors.length];
        uint256 judged = time > b.t + OVERDUE_SLACK ? time - OVERDUE_SLACK : b.t;
        if (_stuckBy(b.t) && x.seed % 4 != 0) {
            uint256 overdue;
            while (queueDone + overdue < queued && queuedAt[queueDone + overdue] + FORCE_DELAY <= b.t) ++overdue;
            b.skip = bound(x.seed >> 8, 1, overdue);
        }
        b.done = queueDone + bound(x.reach, b.skip, queued - queueDone);
        if (b.done < queued && judged >= queuedAt[b.done] + FORCE_DELAY && b.done - queueDone - b.skip < 16) b.done = queued;
        // in the leader's window, while an entry is backlogged, only a block past it
        if (time < lastLanded + WINDOW && queueDone < queued && time >= queuedAt[queueDone] + FORCE_DELAY + WINDOW && b.done == queueDone) b.done = queued;
        b.pool = inChain;
        uint256[] memory taken = new uint256[](40);
        uint256[] memory costBefore = new uint256[](40);
        uint256 nTaken;
        uint256 over = type(uint256).max;
        for (uint256 k; k < deps.length && k < 40 && x.takes % 5 != 0; ++k) {
            uint256 j = (x.seed % deps.length + k) % deps.length;
            Dep storage d = deps[j];
            if (!d.live || (x.takes >> k) & 1 == 0) continue;
            uint256 a = uint256(d.asset) - 1;
            // (a deposit the rate has passed is not one a block takes in: the program checks `covers`)
            if (costNow(a, d.shares) > d.amount) continue;
            if (b.pool[a] + costNow(a, d.shares) > capUnits(a)) {
                if (over == type(uint256).max) over = j;
                continue;
            }
            costBefore[nTaken] = costNow(a, d.shares);
            b.pool[a] += costBefore[nTaken];
            taken[nTaken++] = j;
        }
        b.refunds = new address[](nTaken);
        for (uint256 k; k < nTaken; ++k) {
            Dep storage d = deps[taken[k]];
            b.deposits = bytes.concat(b.deposits, abi.encode(d.asset, d.shares, d.body, d.amount));
            b.refunds[k] = d.refund;
        }
        for (uint256 k; k < x.exits % 6; ++k) {
            uint256 r = uint256(keccak256(abi.encode(x.seed, k)));
            uint256 a = r % 4;
            uint256 out = (r >> 8) % (b.pool[a] + 1);
            if (out == 0) continue;
            uint256 kind = (r >> 80) % 23;
            address to = kind < 6 ? deadEnds()[kind] : actors[(r >> 100) % actors.length];
            b.pool[a] -= out;
            b.exits = bytes.concat(b.exits, abi.encode(bytes32(a + 1), out, uint256(uint160(to))));
        }
        for (uint256 a; a < 4; ++a) {
            (, uint64 s) = chain.pools(bytes32(a + 1));
            b.shares[a] = (x.sharesSeed >> (16 * a)) % 3 == 0 ? bound(x.sharesSeed >> (64 * a), 0, b.pool[a]) : s;
        }
        _spoiled(b, x.spoil, judged, over);
        chain.land(_words(b), new bytes[](2), _lists(b));
        // the books
        for (uint256 k; k < nTaken; ++k) {
            Dep storage d = deps[taken[k]];
            d.live = false;
            pendingIn[uint256(d.asset) - 1] -= d.amount;
            // what was paid above the shares' cost (at the counts before the block) is sent to the refund address
            uint256 ai = uint256(d.asset) - 1;
            uint256 back = d.amount - costBefore[k];
            left[token(ai)] += back * UNIT; // sent to the refund address as the block lands
        }
        _credit(b.exits);
        // the escrow of the entries the block read (not those it passed over, which stays counted in the chain) is paid to its tips'
        // address, an account that takes ETH
        uint256 escrow;
        for (uint256 k = queueDone + b.skip; k < b.done; ++k) {
            escrow += feeAt[k];
        }
        escrowUnits -= escrow;
        left[address(0)] += escrow * UNIT;
        inChain = b.pool;
        if (b.skip != 0) {
            uint256 run = runNow() + 1;
            (skips, skipped, skipRun, lastSkipped) = (skips + 1, skipped + b.skip, run < 3 ? run : 3, time);
        }
        queueDone = b.done;
        lastLanded = time;
        lastTime = b.t;
        height += 1;
        roots.push(chain.noteRoot());
        if (dropping == 1) (dropping, dropAt) = (0, 0);
        assertEq(chain.queueDone(), b.done);
        assertEq(chain.lastTime(), b.t);
    }

    /// Every exit in `exits` is paid to its address as the block lands, or credited to a dead end for good.
    function _credit(bytes memory exits) internal {
        for (uint256 k; k < exits.length / 96; ++k) {
            (bytes32 asset, uint256 out, uint256 to) = abi.decode(_slice(exits, 96 * k, 96), (bytes32, uint256, uint256));
            uint256 a = uint256(asset) - 1;
            if (_deadEnd(address(uint160(to)))) {
                owed[a][address(uint160(to))] += out * UNIT;
                owedSum[a] += out * UNIT;
            } else {
                // paid as the block lands: the receivers are accounts that take it, so nothing is credited
                left[token(a)] += out * UNIT;
            }
        }
    }

    function _slice(bytes memory b, uint256 at, uint256 n) internal pure returns (bytes memory out) {
        out = new bytes(n);
        for (uint256 i; i < n; ++i) {
            out[i] = b[at + i];
        }
    }

    /// Now and then, a copy of `b` spoiled one way, refused with the error the rules name: a time before the last block's, tips to
    /// a dead end, a refund address no deposit is kept for, a refunds list that is not one per deposit, a deposit taking its pool
    /// past the cap, an overdue entry left behind, or entries passed over unread where they may not be (before the chain is stuck,
    /// or more than the block reached).
    function _spoiled(Blk memory b, uint256 spoil, uint256 judged, uint256 over) internal {
        uint256 s = spoil % 8;
        Blk memory c = _copyBlk(b);
        bytes memory why;
        if (s == 1 && lastTime > 0) {
            c.t = lastTime - 1;
            why = abi.encodeWithSelector(TacitBlocksV2.BadTime.selector);
        } else if (s == 2) {
            c.feeTo = deadEnds()[(spoil / 8) % 6];
            why = abi.encodeWithSelector(TacitBlocksV2.BadFeeTo.selector);
        } else if (s == 3 && c.refunds.length > 0) {
            uint256 k = (spoil / 8) % c.refunds.length;
            c.refunds[k] = NOBODY;
            why = abi.encodeWithSelector(TacitBlocksV2.NoSuchDeposit.selector, k);
        } else if (s == 4) {
            address[] memory r = new address[](c.refunds.length + 1);
            for (uint256 k; k < c.refunds.length; ++k) {
                r[k] = c.refunds[k];
            }
            r[c.refunds.length] = actors[0];
            c.refunds = r;
            why = abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(4));
        } else if (s == 5 && over != type(uint256).max) {
            Dep storage d = deps[over];
            c.deposits = bytes.concat(c.deposits, abi.encode(d.asset, d.shares, d.body, d.amount));
            address[] memory r = new address[](c.refunds.length + 1);
            for (uint256 k; k < c.refunds.length; ++k) {
                r[k] = c.refunds[k];
            }
            r[c.refunds.length] = d.refund;
            c.refunds = r;
            why = abi.encodeWithSelector(TacitBlocksV2.OverCap.selector);
        } else if (s == 6 && time >= lastSkipped + 1 days && queueDone < queued && judged >= queuedAt[queueDone] + FORCE_DELAY) {
            (c.done, c.skip) = (queueDone, 0);
            why = abi.encodeWithSelector(TacitBlocksV2.QueueOverdue.selector);
        } else if (s == 7 && c.done > queueDone) {
            c.skip = _stuckBy(c.t) ? c.done - queueDone + 1 : 1 + (spoil / 8) % (c.done - queueDone);
            why = abi.encodeWithSelector(TacitBlocksV2.BadSkip.selector);
        }
        if (why.length == 0) return;
        bytes memory words = _words(c);
        TacitBlocksV2.Lists memory l = _lists(c);
        vm.expectRevert(why);
        chain.land(words, new bytes[](2), l);
    }

    function _copyBlk(Blk memory b) internal pure returns (Blk memory c) {
        c = Blk(b.t, b.feeTo, b.done, b.deposits, b.exits, new address[](b.refunds.length), b.pool, b.shares, b.skip);
        for (uint256 k; k < b.refunds.length; ++k) {
            c.refunds[k] = b.refunds[k];
        }
    }

    function _words(Blk memory b) internal view returns (bytes memory) {
        bytes32[18] memory w;
        w[0] = chain.state();
        w[1] = keccak256(abi.encode(w[0], height, "next"));
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode(w[2], height, "root"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, b.deposits.length / 128, b.deposits);
        w[8] = _lh(5, b.exits.length / 96, b.exits);
        w[9] = SPEND_VK;
        w[10] = bytes32(b.done);
        w[11] = chain.queueHash(b.done);
        w[12] = bytes32((b.skip << 224) | (uint256(uint160(b.feeTo)) << 64) | b.t);
        w[13] = bytes32((b.pool[0] << 192) | (b.shares[0] << 128) | (b.pool[1] << 64) | b.shares[1]);
        w[14] = bytes32((b.pool[2] << 192) | (b.shares[2] << 128) | (b.pool[3] << 64) | b.shares[3]);
        w[15] = _lh(6, 0, "");
        w[16] = _lh(7, 0, "");
        w[17] = chain.capsAt(b.t);
        return abi.encode(w);
    }

    function _lists(Blk memory b) internal pure returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
        l.refunds = b.refunds;
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    // ── payouts ──

    /// A withdrawal to an actor, or (refused) to a dead end, which keeps whatever exits credit it.
    function withdraw(uint256 who, uint256 assetN, address caller, uint256 toKind) external {
        caller = _caller(caller);
        uint256 a = assetN % 4;
        address to = toKind % 6 == 0 ? deadEnds()[(toKind / 6) % 6] : actors[who % actors.length];
        if (_deadEnd(to)) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.withdraw(bytes32(a + 1), to);
            return;
        }
        address t = token(a);
        uint256 before = balanceOf(t, to);
        uint256 due = owed[a][to];
        vm.prank(caller);
        chain.withdraw(bytes32(a + 1), to);
        assertEq(balanceOf(t, to) - before, due, "withdraw pays what is owed");
        owed[a][to] = 0;
        owedSum[a] -= due;
        left[t] += due;
    }

    function donate(uint256 assetN, uint256 amount) external {
        uint256 a = assetN % 4;
        amount = bound(amount, 1, 1e22);
        address t = token(a);
        if (t == address(0)) vm.deal(address(chain), address(chain).balance + amount);
        else if (a == 1 && oldTac != address(0)) return;
        else TokenV2(t).mint(address(chain), amount);
        came[t] += amount;
        extra[a] += amount;
    }

    function warp(uint256 dt) external {
        _warp(bound(dt, 1, 3 days));
    }

    /// A week or more with nothing landed, after which the chain may be stuck and a block pass queue entries over.
    function stall(uint256 dt) external {
        _warp(bound(dt, 7 days, 8 days));
    }

    function _warp(uint256 dt) internal {
        time += dt;
        vm.warp(time);
    }

    // ── governance ──

    function scheduleDrop(uint8 i) external {
        i = uint8(bound(i, 0, 2));
        uint8 disabled = chain.disabled();
        uint256 enabled = (disabled & 1 == 0 ? 1 : 0) + (disabled & 2 == 0 ? 1 : 0);
        vm.prank(gov);
        if (i >= 2 || disabled & (1 << i) != 0) vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
        else if (enabled < 2) vm.expectRevert(TacitBlocksV2.BadVerifierSet.selector);
        chain.scheduleDrop(i);
        if (i < 2 && disabled & (1 << i) == 0 && enabled >= 2) (dropping, dropAt) = (i + 1, time + 7 days);
    }

    function cancelDrop() external {
        vm.prank(gov);
        chain.cancelDrop();
        (dropping, dropAt) = (0, 0);
    }

    function drop(address caller) external {
        caller = _caller(caller);
        uint8 disabled = chain.disabled();
        uint256 enabled = (disabled & 1 == 0 ? 1 : 0) + (disabled & 2 == 0 ? 1 : 0);
        bool expired = dropping != 0 && time > dropAt + 30 days; // DROP_GRACE: a drop not made by then lapses
        bool ok = dropping != 0 && time >= dropAt && !expired && enabled >= 2 && !(dropping == 1 && !stuckNow());
        vm.prank(caller);
        if (dropping == 0 || time < dropAt) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        else if (expired) vm.expectRevert(TacitBlocksV2.DropExpired.selector);
        else if (enabled < 2) vm.expectRevert(TacitBlocksV2.BadVerifierSet.selector);
        else if (!ok) vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        if (ok) {
            everDisabled |= uint8(1 << (dropping - 1));
            (dropping, dropAt) = (0, 0);
        }
    }

    /// Rare, so that most runs keep taking deposits.
    function retire(uint256 seed) external {
        if (seed % 16 != 0) return;
        vm.prank(gov);
        if (successor != address(0)) vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.retire(address(this)); // a contract that is no dead end (a token the chain holds is refused)
        if (successor == address(0)) successor = address(this);
    }

    /// Rare, so that most runs keep TAC that can be minted. The new TAC is what the chain owes in TAC by its books, whatever its old
    /// TAC balance (donations stay in the old TAC).
    function switchTac(uint256 seed) external {
        if (seed % 16 != 0) return;
        // notes and credits only: the switch waits while any TAC deposit is pending
        uint256 supply = inChain[1] * UNIT + owedSum[1];
        vm.prank(gov);
        if (oldTac != address(0)) {
            vm.expectRevert(TacitBlocksV2.Switched.selector);
            chain.switchTac();
            return;
        }
        if (pendingIn[1] != 0) {
            vm.expectRevert(TacitBlocksV2.PendingTac.selector);
            chain.switchTac();
            return;
        }
        chain.switchTac();
        oldTac = address(tac);
        address next = chain.tacToken();
        assertTrue(next != address(tac));
        assertEq(TokenV2(next).balanceOf(address(chain)), supply, "the new TAC is what the chain owes in TAC");
        came[next] = supply;
        extra[1] = 0;
    }

    // ── boxes ──

    /// One of three owners' box of an asset, paid with a plain transfer of any amount.
    function boxPay(uint256 assetN, uint256 keyN, uint256 paid) external {
        uint256 a = assetN % 4;
        uint256 key = ownerKeys[keyN % 3];
        address box = boxes.boxOf(bytes32(a + 1), vm.addr(key));
        paid = bound(paid, 1, 1e20);
        address t = token(a);
        if (a == 1 && oldTac != address(0)) t = oldTac; // nothing mints the switched TAC: this box is paid in the old one
        if (t == address(0)) vm.deal(box, box.balance + paid);
        else TokenV2(t).mint(box, paid);
        boxHeld[box][t] += paid;
        boxList.push(Box(bytes32(a + 1), key, t));
    }

    function _signed(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    /// A box completed by an actor with its owner's signature: a deposit of what the box holds or more, at the chain's rate or (refused)
    /// above it, with a tip to the actor or to another or (refused) to a dead end, refunded to an actor or (refused) a dead end, the
    /// signature good until now or later or (refused) a second ago. The same call again is refused.
    function boxComplete(uint256 i, uint256 amountN, uint256 slack, uint256 tipN, uint256 who, uint256 untilN) external {
        if (boxList.length == 0) return;
        Box memory b = boxList[i % boxList.length];
        uint256 a = uint256(b.asset) - 1;
        address owner = vm.addr(b.key);
        address box = boxes.boxOf(b.asset, owner);
        address t = token(a);
        uint256 held = balanceOf(t, box);
        uint256 amount = amountN % 2 == 0 ? bound(amountN, 1, 1e9) : bound(amountN, 1, held / UNIT + 1);
        uint256 most = _most(a, amount);
        uint256 shares = slack % 7 == 6 ? most + 1 : most - bound(slack, 0, most / 100);
        if (shares == 0) return;
        uint256 tip = tipN % 3 == 0 ? 0 : bound(tipN, 1, 1e18);
        address caller = actors[who % actors.length];
        address refund = who % 11 == 10 ? deadEnds()[(who / 11) % 6] : actors[(who / 5) % actors.length];
        uint256 tk = tipN % 13;
        address tipTo = tk == 12 ? (tipN % 2 == 0 ? address(boxes) : deadEnds()[(tipN / 13) % 6]) : tk < 6 ? address(0) : actors[tk % actors.length];
        uint64 until = uint64(untilN % 9 == 8 ? time - 1 : time + bound(untilN, 0, 30 days));
        bytes32 body = keccak256(abi.encode("box", counter++)) & ~BODY_TOP_BITS;
        bytes memory sig = _signed(b.key, boxes.completeDigest(vm.addr(b.key), b.asset, shares, amount, body, refund, tip, tipTo, until));
        if (_deadEnd(refund) || tipTo == address(boxes) || _deadEnd(tipTo)) {
            vm.prank(caller);
            vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            boxes.complete(b.asset, owner, shares, amount, body, refund, tip, tipTo, until, sig);
            return;
        }
        if (time > until) {
            vm.prank(caller);
            vm.expectRevert(TacitV2Boxes.Expired.selector);
            boxes.complete(b.asset, owner, shares, amount, body, refund, tip, tipTo, until, sig);
            return;
        }
        uint256 base = amount * UNIT;
        Dep memory d = Dep(b.asset, shares, amount, body, refund, time, 0, true);
        (bool kept,) = _kept(d, refund);
        bool ok = held >= base + tip && successor == address(0) && !kept && !_stale(d) && _fits(a, amount);
        address paidTip = tipTo == address(0) ? caller : tipTo;
        uint256 tipBefore = balanceOf(t, paidTip);
        vm.prank(caller);
        try boxes.complete(b.asset, owner, shares, amount, body, refund, tip, tipTo, until, sig) {
            assertTrue(ok, "a box completed that should not have");
        } catch {
            assertFalse(ok, "a box that should complete did not");
            return;
        }
        assertEq(balanceOf(t, box), held - base - tip, "a completion takes the deposit and the tip, no more");
        assertEq(balanceOf(t, paidTip) - tipBefore, tip, "the tip goes where the owner signed");
        boxHeld[box][t] -= base + tip;
        came[t] += base;
        deps.push(d);
        pendingIn[a] += amount;
        vm.prank(caller);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        boxes.complete(b.asset, owner, shares, amount, body, refund, tip, tipTo, until, sig);
    }

    /// A box's whole balance of a token goes where its owner's signed reclaim says, by any actor's call, whatever the chain's state; a
    /// reclaim to a dead end, past its time, taken before, or signed by another key is refused.
    function boxReclaim(uint256 i, bool otherToken, uint256 toN, uint256 how) external {
        if (boxList.length == 0) return;
        Box memory b = boxList[i % boxList.length];
        address owner = vm.addr(b.key);
        address box = boxes.boxOf(b.asset, owner);
        address t = otherToken ? address(dai) : b.token;
        address to = toN % 9 == 8 ? (toN % 2 == 0 ? address(boxes) : deadEnds()[(toN / 9) % 6]) : actors[toN % actors.length];
        // 0 and 3: good; 1: past its time; 2: another key
        uint256 k = how % 4;
        uint64 until = uint64(k == 1 ? time - 1 : time + (how / 4) % 3 * 1 days);
        bytes32 digest = boxes.reclaimDigest(vm.addr(b.key), b.asset, t, to, until);
        bytes memory sig = _signed(k == 2 ? uint256(0xBAD5) : b.key, digest);
        bytes4 refused = to == address(boxes) || _deadEnd(to)
            ? TacitV2Boxes.DeadEnd.selector
            : k == 1 ? TacitV2Boxes.Expired.selector : taken[owner][digest] ? TacitV2Boxes.Used.selector : k == 2 ? TacitV2Boxes.WrongSigner.selector : bytes4(0);
        address caller = actors[(how / 16) % actors.length];
        if (refused != bytes4(0)) {
            vm.prank(caller);
            vm.expectRevert(refused);
            boxes.reclaim(b.asset, owner, t, to, until, sig);
            return;
        }
        uint256 held = balanceOf(t, box);
        uint256 before = balanceOf(t, to);
        if (held == 0) {
            vm.prank(caller);
            vm.expectRevert(TacitV2Boxes.Empty.selector);
            boxes.reclaim(b.asset, owner, t, to, until, sig);
            return;
        }
        vm.prank(caller);
        boxes.reclaim(b.asset, owner, t, to, until, sig);
        taken[owner][digest] = true;
        assertEq(balanceOf(t, to) - before, held, "a box pays its whole balance where its owner says");
        assertEq(balanceOf(t, box), 0);
        assertEq(held, boxHeld[box][t], "a box held what was paid to it");
        boxHeld[box][t] = 0;
    }
}

/// @notice The invariants of TacitBlocksV2 and its boxes over random sequences of everything anyone may do (`V2Handler`): no ETH or
///         token leaves the chain except by withdraw or reclaim, and each balance is exactly the books (`inChain + pendingIn` and
///         what is owed, plus what was sent outside a deposit); `owed` moves only by landing exits and by withdraw, and `totalOwed`
///         is its sum; the pools are what the chain holds, within its cap (what is pending aside) and what it answers for within u64;
///         the queue, the last block's time and whether the chain is stuck are the books'; no verifier is ever added and none comes
///         back; retirement and the TAC switch happen once; every box holds what was paid to it less what left by a completion (its
///         deposit and tip) or a reclaim.
///         Runs: FOUNDRY_INVARIANT_RUNS and FOUNDRY_INVARIANT_DEPTH (defaults in foundry.toml: 256 runs of 50 calls).
contract TacitBlocksV2InvariantTest is Test {
    uint256 constant UNIT = 1e10;
    V2Handler handler;
    TacitBlocksV2 chain;
    TacitV2Boxes boxes;
    BlockVerifierStub v0;
    BlockVerifierStub v1;

    function setUp() public {
        vm.warp(1_800_000_000);
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        TokenV2 tac = new TokenV2();
        TokenV2 dai = new TokenV2();
        TokenV2 wst = new TokenV2();
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        uint256 none = type(uint256).max;
        // ETH and DAI capped (ETH low, so the cap is met), TAC and wstETH not
        uint256[4] memory caps = [uint256(50 ether), none, 1e30, none];
        chain = new TacitBlocksV2(set, address(0x60F), bytes32(uint256(0x5bd)), new TurnsStub(), 600, 10 minutes, address(tac), address(dai), address(wst), bytes32(uint256(0xe0)), caps, bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 100 * 1e10);
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        handler = new V2Handler(chain, boxes, tac, dai, wst, address(0x60F), caps, 1_800_000_000);
        targetContract(address(handler));
        bytes4[] memory s = new bytes4[](16);
        (s[0], s[1], s[2], s[3], s[4]) = (V2Handler.deposit.selector, V2Handler.reclaim.selector, V2Handler.force.selector, V2Handler.land.selector, V2Handler.withdraw.selector);
        (s[5], s[6], s[7], s[8], s[9]) = (V2Handler.donate.selector, V2Handler.warp.selector, V2Handler.scheduleDrop.selector, V2Handler.cancelDrop.selector, V2Handler.drop.selector);
        (s[10], s[11], s[12], s[13], s[14]) = (V2Handler.retire.selector, V2Handler.switchTac.selector, V2Handler.boxPay.selector, V2Handler.boxComplete.selector, V2Handler.boxReclaim.selector);
        s[15] = V2Handler.stall.selector;
        targetSelector(FuzzSelector(address(handler), s));
    }

    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_theBooksHold() public view {
        uint256 n = handler.actorCount();
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            address t = handler.token(a);
            uint256 bal = handler.balanceOf(t, address(chain));
            // nothing leaves except by withdraw and reclaim, and nothing comes in unseen
            assertEq(bal, handler.came(t) - handler.left(t), "the balance is what came in less what left");
            // the balance is exactly what the chain answers for, plus what was sent outside a deposit
            // (the ETH the queue's entries escrowed is the chain's to pay out, as the books count it)
            uint256 owes = (chain.inChain(asset) + chain.pendingIn(asset)) * UNIT + handler.owedSum(a) + (a == 0 ? handler.escrowUnits() * UNIT : 0);
            assertEq(bal, owes + handler.extra(a), "the balance is the books");
            assertGe(bal, owes, "the balance covers what the chain answers for");
            assertEq(chain.inChain(asset), handler.inChain(a), "inChain");
            assertEq(chain.pendingIn(asset), handler.pendingIn(a), "pendingIn");
            (uint64 p,) = chain.pools(asset);
            assertEq(p, chain.inChain(asset), "the pool is what the chain holds for the notes");
            assertLe(chain.inChain(asset) + chain.pendingIn(asset), type(uint64).max, "within u64 value units");
            // owed moves only by landing exits and by withdraw
            for (uint256 w; w < n; ++w) {
                address who = handler.actors(w);
                assertEq(chain.owed(asset, who), handler.owed(a, who), "owed");
            }
            address[6] memory ends = handler.deadEnds();
            for (uint256 k; k < 6; ++k) {
                assertEq(chain.owed(asset, ends[k]), handler.owed(a, ends[k]), "owed to a dead end, for good");
            }
            assertEq(chain.totalOwed(asset), handler.owedSum(a), "totalOwed is what is owed");
            assertLe(chain.inChain(asset), handler.capUnits(a), "within the cap");
        }
        // the old TAC, once switched, never leaves
        address old = handler.oldTac();
        if (old != address(0)) assertEq(TokenV2(old).balanceOf(address(chain)), handler.came(old) - handler.left(old), "the old TAC stays");
        assertLe(chain.inChain(bytes32(uint256(1))) * UNIT, 50 ether, "the ETH cap");
        assertLe(chain.inChain(bytes32(uint256(3))) * UNIT, 1e30, "the DAI cap");
        assertEq(chain.lastTime(), handler.lastTime(), "the last block's time");
        assertEq(chain.stuck(), handler.stuckNow(), "stuck");
        assertEq(chain.skipWait(), handler.skipWaitNow(), "the skip wait");
        assertEq(uint8(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 168), handler.skipRun(), "the skip run");
        assertEq(uint64(uint256(vm.load(address(chain), bytes32(uint256(3)))) >> 104), handler.lastSkipped(), "the last skip");
        // the queue, and the escrow each entry no block has taken holds
        assertEq(chain.forcedEscrow(), handler.escrowUnits(), "the escrow");
        for (uint256 i = chain.queueDone(); i < chain.queued(); ++i) {
            assertEq(chain.forcedFee(i), handler.feeAt(i), "an entry's escrow");
            assertEq(chain.forcedBy(i), handler.postedBy(i), "who posted it");
        }
        assertEq(chain.queued(), handler.queued(), "queued");
        assertEq(chain.queueDone(), handler.queueDone(), "queue done");
        assertEq(chain.queueHash(chain.queued()), handler.queueHash(), "the queue's hash");
        assertLe(chain.queueDone(), chain.queued());
        assertEq(chain.height(), handler.height(), "height");
        // the verifier set: fixed, never added to, a dropped one never back, one always left
        assertEq(chain.VERIFIER_COUNT(), 2);
        assertEq(chain.verifierAt(0), address(v0));
        assertEq(chain.verifierAt(1), address(v1));
        uint8 disabled = chain.disabled();
        assertEq(disabled, handler.everDisabled(), "only drops disable, and nothing enables");
        assertTrue(disabled != 3, "one verifier always stays");
        assertEq(chain.dropping(), handler.dropping(), "the scheduled drop");
        // once only
        assertEq(chain.successor(), handler.successor());
        assertEq(chain.tacToken() == chain.TAC(), old == address(0), "the TAC switch");
        // every box
        for (uint256 i; i < handler.boxCount(); ++i) {
            (bytes32 asset, address owner, address t) = handler.boxAt(i);
            address box = boxes.boxOf(asset, owner);
            assertEq(handler.balanceOf(t, box), handler.boxHeld(box, t), "a box's balance");
        }
        assertEq(address(boxes).balance, 0, "the boxes contract keeps no ETH");
    }
}
