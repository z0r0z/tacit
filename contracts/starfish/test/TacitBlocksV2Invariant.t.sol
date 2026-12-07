// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Everything anyone may do to TacitBlocksV2 and its boxes, with bounded inputs, each refusal the rules call for asserted,
///         and books kept apart from the contract's: what came into and left the chain by token, what each asset's notes and pending
///         deposits hold, what each address is owed, the queue, the verifier set, retirement, the TAC switch, and every box's balance.
///         Blocks are written here and proven by stub verifiers, so the contract's own checks and books are what is under test.
contract V2Handler is Test {
    uint256 constant UNIT = 1e10;
    uint256 constant U64 = type(uint64).max;
    uint256 constant FORCE_DELAY = 10 minutes;
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    /// The two top bits of each 4-byte word, which a body hash (the block program's `body_hash`) never sets.
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;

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
    uint256 public lastLanded;
    uint256 public height;
    bytes32[] public roots;
    uint8 public dropping;
    uint256 public dropAt;
    uint8 public everDisabled;
    address public successor;

    struct Box {
        TacitV2Boxes.Intent intent;
        address token;
    }

    Box[] internal boxList;
    mapping(address => mapping(address => uint256)) public boxHeld;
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

    function boxAt(uint256 i) external view returns (TacitV2Boxes.Intent memory, address) {
        return (boxList[i].intent, boxList[i].token);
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

    function _room(uint256 a) internal view returns (uint256) {
        uint256 held = inChain[a] + pendingIn[a];
        uint256 top = caps[a] == type(uint256).max ? U64 : (caps[a] / UNIT < U64 ? caps[a] / UNIT : U64);
        return held >= top ? 0 : top - held;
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

    function deposit(uint256 who, uint256 assetN, uint256 amount, uint256 slack, bool otherRefund) external {
        uint256 a = assetN % 4;
        address actor = actors[who % actors.length];
        address refund = otherRefund ? actors[(who % actors.length + 1) % actors.length] : actor;
        bytes32 asset = bytes32(a + 1);
        bytes32 body = keccak256(abi.encode("deposit", counter++)) & ~BODY_TOP_BITS;
        if (successor != address(0)) {
            vm.prank(actor);
            vm.expectRevert(TacitBlocksV2.Retired_.selector);
            chain.deposit(asset, 1, 1, body, refund);
            return;
        }
        uint256 room = _room(a);
        if (room == 0) return;
        amount = amount % 8 == 0 ? room : bound(amount, 1, room < 1e15 ? room : 1e15);
        uint256 most = _most(a, amount);
        if (most == 0) return;
        uint256 shares = most - bound(slack, 0, most / 4);
        uint256 base = amount * UNIT;
        if (!_fund(a, actor, base)) return;
        address t = token(a);
        vm.startPrank(actor);
        if (t != address(0)) TokenV2(t).approve(address(chain), base);
        chain.deposit{value: t == address(0) ? base : 0}(asset, shares, amount, body, refund);
        vm.stopPrank();
        deps.push(Dep(asset, shares, amount, body, refund, time, 0, true));
        pendingIn[a] += amount;
        came[t] += base;
    }

    function reclaim(uint256 i, uint256 jump, address caller) external {
        if (deps.length == 0) return;
        _warp(jump % 3 == 0 ? bound(jump, 0, 8 days) : 0);
        Dep storage d = deps[i % deps.length];
        if (!d.live) {
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.reclaim(d.asset, d.shares, d.amount, d.body);
            return;
        }
        uint256 a = uint256(d.asset) - 1;
        bool due = _stale(d) || time >= d.madeAt + 7 days;
        if (!due || d.forced > queueDone) {
            vm.expectRevert(!due ? TacitBlocksV2.TooSoon.selector : TacitBlocksV2.DepositQueued.selector);
            chain.reclaim(d.asset, d.shares, d.amount, d.body);
            return;
        }
        address t = token(a);
        uint256 before = balanceOf(t, d.refund);
        vm.prank(caller);
        chain.reclaim(d.asset, d.shares, d.amount, d.body);
        assertEq(balanceOf(t, d.refund) - before, d.amount * UNIT, "a reclaim pays the refund address");
        d.live = false;
        pendingIn[a] -= d.amount;
        left[t] += d.amount * UNIT;
    }

    // ── the queue ──

    function force(uint256 kind, uint256 i, uint256 who, uint256 len) external {
        address sender = actors[who % actors.length];
        bytes memory p;
        uint256 depIndex = type(uint256).max;
        if (kind % 3 != 0 && deps.length > 0) {
            depIndex = i % deps.length;
            Dep storage d = deps[depIndex];
            p = abi.encodePacked(bytes32(0), d.asset, uint8(1 | (kind & 2)), uint64(d.shares), uint64(d.amount), d.body, bytes32(len));
            if (kind % 3 == 2 || !d.live) {
                // someone not its refund address, or a deposit no longer pending
                if (d.live && sender == d.refund) sender = actors[(who % actors.length + 1) % actors.length];
                vm.prank(sender);
                vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
                chain.force(p);
                return;
            }
            sender = d.refund;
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
        vm.prank(sender);
        chain.force(p);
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
    }

    function land(LandArgs memory x) external {
        uint256 t = time - bound(x.back, 0, time - lastLanded < 1 hours ? time - lastLanded : 1 hours);
        // how far through the queue: anywhere that leaves nothing overdue, else all of it
        uint256 done = queueDone + bound(x.reach, 0, queued - queueDone);
        if (done < queued && t >= queuedAt[done] + FORCE_DELAY && done - queueDone < 16) done = queued;
        bytes memory depositsList;
        uint256[4] memory after_ = inChain;
        for (uint256 k; k < deps.length && k < 40 && x.takes % 5 != 0; ++k) {
            Dep storage d = deps[(x.seed % deps.length + k) % deps.length];
            if (!d.live || (x.takes >> k) & 1 == 0) continue;
            d.live = false;
            uint256 a = uint256(d.asset) - 1;
            pendingIn[a] -= d.amount;
            after_[a] += d.amount;
            depositsList = bytes.concat(depositsList, abi.encode(d.asset, d.shares, d.body, d.amount));
        }
        bytes memory exitsList;
        for (uint256 k; k < x.exits % 6; ++k) {
            uint256 r = uint256(keccak256(abi.encode(x.seed, k)));
            uint256 a = r % 4;
            uint256 out = (r >> 8) % (after_[a] + 1);
            if (out == 0) continue;
            address to = (r >> 80) % 23 == 0 ? address(chain) : actors[(r >> 100) % actors.length];
            after_[a] -= out;
            owed[a][to] += out * UNIT;
            owedSum[a] += out * UNIT;
            exitsList = bytes.concat(exitsList, abi.encode(bytes32(a + 1), out, uint256(uint160(to))));
        }
        bytes32[15] memory w;
        w[0] = chain.state();
        w[1] = keccak256(abi.encode(w[0], height, "next"));
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode(w[2], height, "root"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, depositsList.length / 128, depositsList);
        w[8] = _lh(5, exitsList.length / 96, exitsList);
        w[9] = SPEND_VK;
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32((uint256(uint160(actors[x.seed % actors.length])) << 64) | t);
        uint256[4] memory sh;
        for (uint256 a; a < 4; ++a) {
            (, uint64 s) = chain.pools(bytes32(a + 1));
            sh[a] = (x.sharesSeed >> (16 * a)) % 3 == 0 ? bound(x.sharesSeed >> (64 * a), 0, after_[a]) : s;
        }
        w[13] = bytes32((after_[0] << 192) | (sh[0] << 128) | (after_[1] << 64) | sh[1]);
        w[14] = bytes32((after_[2] << 192) | (sh[2] << 128) | (after_[3] << 64) | sh[3]);
        TacitBlocksV2.Lists memory l;
        l.deposits = depositsList;
        l.exits = exitsList;
        chain.land(abi.encode(w), new bytes[](2), l);
        inChain = after_;
        queueDone = done;
        lastLanded = time;
        height += 1;
        roots.push(w[3]);
        if (dropping == 1) (dropping, dropAt) = (0, 0);
        assertEq(chain.queueDone(), done);
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    // ── payouts ──

    function withdraw(uint256 who, uint256 assetN, address caller, bool self) external {
        uint256 a = assetN % 4;
        address to = self ? address(chain) : actors[who % actors.length];
        if (to == address(chain)) {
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
        uint8 disabled = chain.disabled();
        uint256 enabled = (disabled & 1 == 0 ? 1 : 0) + (disabled & 2 == 0 ? 1 : 0);
        bool ok = dropping != 0 && time >= dropAt && enabled >= 2 && !(dropping == 1 && time < lastLanded + 7 days);
        vm.prank(caller);
        if (dropping == 0 || time < dropAt) vm.expectRevert(TacitBlocksV2.TooSoon.selector);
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
        chain.retire(address(dai));
        if (successor == address(0)) successor = address(dai);
    }

    /// Rare, so that most runs keep TAC that can be minted.
    function switchTac(uint256 seed) external {
        if (seed % 16 != 0) return;
        uint256 supply = tac.balanceOf(address(chain));
        vm.prank(gov);
        if (oldTac != address(0)) {
            vm.expectRevert(TacitBlocksV2.Switched.selector);
            chain.switchTac();
            return;
        }
        chain.switchTac();
        oldTac = address(tac);
        address next = chain.tacToken();
        assertTrue(next != address(tac));
        assertEq(TokenV2(next).balanceOf(address(chain)), supply, "the new TAC is all the old TAC held");
        came[next] = supply;
    }

    // ── boxes ──

    function boxPay(uint256 assetN, uint256 amount, uint256 deadlineIn, uint256 who, uint256 over) external {
        uint256 a = assetN % 4;
        amount = bound(amount, 1, 1e13);
        uint256 shares = _most(a, amount);
        if (shares == 0) return;
        TacitV2Boxes.Intent memory it = TacitV2Boxes.Intent(bytes32(a + 1), shares, amount, keccak256(abi.encode("box", counter++)) & ~BODY_TOP_BITS, actors[who % actors.length], uint64(time + bound(deadlineIn, 0, 10 days)));
        address box = boxes.boxOf(it);
        uint256 paid = over % 4 == 0 ? amount * UNIT - 1 : amount * UNIT + (over % 3 == 0 ? bound(over, 0, 1e18) : 0);
        address t = token(a);
        if (a == 1 && oldTac != address(0)) t = oldTac; // nothing mints the switched TAC: this box is paid in the old one
        if (t == address(0)) vm.deal(box, box.balance + paid);
        else TokenV2(t).mint(box, paid);
        boxHeld[box][t] += paid;
        boxList.push(Box(it, t));
    }

    function boxComplete(uint256 i, address caller) external {
        if (boxList.length == 0) return;
        Box memory b = boxList[i % boxList.length];
        TacitV2Boxes.Intent memory it = b.intent;
        address box = boxes.boxOf(it);
        uint256 a = uint256(it.asset) - 1;
        uint256 base = it.amount * UNIT;
        Dep memory d = Dep(it.asset, it.shares, it.amount, it.body, it.refund, time, 0, true);
        (address pendingRefund,,) = chain.pending(keccak256(abi.encode(it.asset, it.shares, it.body, it.amount)));
        bool ok = time <= it.deadline && b.token == token(a) && balanceOf(b.token, box) >= base && successor == address(0) && pendingRefund == address(0)
            && !_stale(d) && it.amount <= _room(a);
        vm.prank(caller);
        try boxes.complete(it) {
            assertTrue(ok, "a box completed that should not have");
        } catch {
            assertFalse(ok, "a box that should complete did not");
            return;
        }
        boxHeld[box][b.token] -= base;
        came[b.token] += base;
        deps.push(d);
        pendingIn[a] += it.amount;
    }

    function boxReclaim(uint256 i, bool otherToken) external {
        if (boxList.length == 0) return;
        Box memory b = boxList[i % boxList.length];
        address box = boxes.boxOf(b.intent);
        address t = otherToken ? address(dai) : b.token;
        if (time <= b.intent.deadline) {
            vm.expectRevert(TacitV2Boxes.TooEarly.selector);
            boxes.reclaim(b.intent, t);
            return;
        }
        uint256 held = balanceOf(t, box);
        uint256 before = balanceOf(t, b.intent.refund);
        boxes.reclaim(b.intent, t);
        assertEq(balanceOf(t, b.intent.refund) - before, held, "a box pays its whole balance back");
        assertEq(held, boxHeld[box][t], "a box held what was paid to it");
        boxHeld[box][t] = 0;
    }
}

/// @notice The invariants of TacitBlocksV2 and its boxes over random sequences of everything anyone may do (`V2Handler`): no ETH or
///         token leaves the chain except by withdraw or reclaim, and each balance is exactly the books (`inChain + pendingIn` and
///         what is owed, plus what was sent outside a deposit); `owed` moves only by landing exits and by withdraw; the pools are
///         what the chain holds, within u64 and the caps; the queue is the books'; no verifier is ever added and none comes back;
///         retirement and the TAC switch happen once; every box holds what was paid to it less what left by complete or refund.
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
        chain = new TacitBlocksV2(set, address(0x60F), bytes32(uint256(0x5bd)), new TurnsStub(), 600, 10 minutes, address(tac), address(dai), address(wst), bytes32(uint256(0xe0)), caps);
        boxes = new TacitV2Boxes(chain);
        handler = new V2Handler(chain, boxes, tac, dai, wst, address(0x60F), caps, 1_800_000_000);
        targetContract(address(handler));
        bytes4[] memory s = new bytes4[](15);
        (s[0], s[1], s[2], s[3], s[4]) = (V2Handler.deposit.selector, V2Handler.reclaim.selector, V2Handler.force.selector, V2Handler.land.selector, V2Handler.withdraw.selector);
        (s[5], s[6], s[7], s[8], s[9]) = (V2Handler.donate.selector, V2Handler.warp.selector, V2Handler.scheduleDrop.selector, V2Handler.cancelDrop.selector, V2Handler.drop.selector);
        (s[10], s[11], s[12], s[13], s[14]) = (V2Handler.retire.selector, V2Handler.switchTac.selector, V2Handler.boxPay.selector, V2Handler.boxComplete.selector, V2Handler.boxReclaim.selector);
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
            uint256 owes = (chain.inChain(asset) + chain.pendingIn(asset)) * UNIT + handler.owedSum(a);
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
            assertEq(chain.owed(asset, address(chain)), handler.owed(a, address(chain)), "owed to the chain itself, for good");
        }
        // the old TAC, once switched, never leaves
        address old = handler.oldTac();
        if (old != address(0)) assertEq(TokenV2(old).balanceOf(address(chain)), handler.came(old) - handler.left(old), "the old TAC stays");
        assertLe((chain.inChain(bytes32(uint256(1))) + chain.pendingIn(bytes32(uint256(1)))) * UNIT, 50 ether, "the ETH cap");
        assertLe((chain.inChain(bytes32(uint256(3))) + chain.pendingIn(bytes32(uint256(3)))) * UNIT, 1e30, "the DAI cap");
        // the queue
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
            (TacitV2Boxes.Intent memory it, address t) = handler.boxAt(i);
            address box = boxes.boxOf(it);
            assertEq(handler.balanceOf(t, box), handler.boxHeld(box, t), "a box's balance");
        }
        assertEq(address(boxes).balance, 0, "the boxes contract keeps no ETH");
    }
}
