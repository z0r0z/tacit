// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2, ITurns, IBlockVerifier} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";
import {TacitV2Boxes, TacitV2Box, ILiveTacitChain} from "../../src/TacitV2Boxes.sol";
import {TacitV2Zap} from "../../src/TacitV2Zap.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../../src/ZirenBlockVerifier.sol";
import {FVVerifier, FVTurns, FVToken, FVHasher, FVSP1, FVSP1Gateway, FVSP1ZeroHash, fvDeployAs} from "./FVMocks.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../../src/SP1BlockVerifier.sol";
import {PermitToken, MockWstEth, MockDai, MockPermit2, MockLiveChain, Signatures} from "../../test/TacitV2PeripheryMocks.sol";

/// Stateful fuzzing (not proof) of C9 (deposit boxes), C10 (the zap) and C11's Ziren leg, against callers who front-run, replay,
/// malleate and forge signatures. Each action records the first property it sees broken in `broken`; the invariants read it.
/// FV_BOXES_JSON, FV_ZAP_JSON and FV_ZIREN_JSON name mutant artifacts to test instead of src/.

abstract contract Broken {
    bytes32 public broken;
    string public why;

    function _break(bytes32 p, string memory w) internal {
        if (broken == 0) (broken, why) = (p, w);
    }
}

function _chainFor(address tac, address dai, address wst) returns (TacitBlocksV2) {
    FVVerifier v = new FVVerifier();
    v.set(true, false, 0);
    address[] memory set = new address[](1);
    set[0] = address(v);
    uint256 none = type(uint256).max;
    return new TacitBlocksV2(
        set, address(0x60F), bytes32(uint256(0x5bd)), ITurns(address(new FVTurns())), 600, 10 minutes, tac, dai, wst, bytes32(uint256(0xe0)),
        [none, none, none, none], bytes32(0), ITacitV2Hasher(address(new FVHasher())), 0, 0);
}

// ──────────────────── C9: deposit boxes ────────────────────

/// The boxes' owners sign `Complete` and `Reclaim` messages (each names the box's epoch); anyone sends them. The handler keeps a bank
/// of signed messages, some sent at once, some later by anyone, after other completions or reclaims of the same box (which end
/// them), a revoke, or their time, and holds the contract to a model of the rules: a message goes through only when its signer is the
/// owner (low s, v 27 or 28), its epoch is the box's now, it is unexpired, its digest is not taken, and (a completion) its deposit
/// was not completed from the owner's box before, whatever tip, tip address, time or refund its signature named.
contract BoxHandler is Test, Broken {
    uint256 constant UNIT = 1e10;
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    TacitBlocksV2 public chain;
    TacitV2Boxes public boxes;
    MockLiveChain public live;
    address[4] public tokens; // ETH (0), TAC, DAI, wstETH
    uint256[3] public ownerKeys = [uint256(0xB1), 0xB2, 0xB3];
    uint256 constant ATTACKER = 0xBAD1;
    address[4] public actors = [address(0xAC1), address(0xAC2), address(0xAC3), address(0xBAD)];
    /// What each box should hold of each token: box index (asset * 3 + owner) by token index.
    uint256[4][12] public held;
    bytes public lastCall;
    uint256 public time;
    uint256 public completes;
    uint256 public reclaims;
    uint256 public collected;
    uint256 public revokes;
    uint256 public stale;
    uint256 public bankedSends;
    /// How many completions and reclaims each box (by asset index, owner index) has made: the epoch its next message must name.
    uint256[3][4] public epochOf;
    /// What the contract's `used` must say: the digests taken and the deposits completed, by owner address (a revoke marks a digest
    /// under the caller's own address).
    mapping(address => mapping(bytes32 => bool)) public usedM;

    struct Msg {
        bool isComplete;
        uint256 asset; // 0-3
        uint256 o; // 0-2
        bytes32 digest;
        bytes32 did;
        uint256 epoch;
        uint64 validUntil;
        bool good; // the signature is the owner's, low s, v 27 or 28, 65 bytes
        bytes data;
        uint256 amount;
        uint256 tip;
        address tipTo;
        address refund;
        bytes32 body;
        uint256 t;
        address to;
    }

    Msg[] internal bank;

    constructor(TacitBlocksV2 c, TacitV2Boxes b, MockLiveChain l, uint256 t) {
        (chain, boxes, live, time) = (c, b, l, t);
        tokens = [address(0), c.TAC(), c.DAI(), c.WSTETH()];
    }

    function owner(uint256 i) public view returns (address) {
        return vm.addr(ownerKeys[i % 3]);
    }

    function boxAt(uint256 asset, uint256 o) public view returns (address) {
        return boxes.boxOf(bytes32(asset % 4 + 1), owner(o));
    }

    function bal(uint256 t, address who) public view returns (uint256) {
        return t == 0 ? who.balance : FVToken(tokens[t]).balanceOf(who);
    }

    function bankLength() external view returns (uint256) {
        return bank.length;
    }

    function pay(uint256 asset, uint256 o, uint256 t, uint256 amount) external {
        asset %= 4;
        o %= 3;
        t = t % 4 == 0 ? asset : t % 4; // mostly the box's own token
        amount = bound(amount, 1, 1e24);
        address box = boxAt(asset, o);
        if (t == 0) vm.deal(box, box.balance + amount);
        else PermitToken(tokens[t]).mint(box, amount);
        held[asset * 3 + o][t] += amount;
    }

    /// A credit on the live chain to a TAC box, which a completion or reclaim of that box collects first.
    function liveCredit(uint256 o, uint256 amount) external {
        amount = bound(amount, 1, 1e24);
        live.credit(boxAt(1, o), amount);
    }

    function liveBroke(bool b) external {
        live.setBroke(b);
    }

    function warp(uint256 dt) external {
        time += bound(dt, 0, 3 days);
        vm.warp(time);
    }

    struct Sig {
        uint256 signer; // 0-2: an owner, 3: the attacker
        uint256 mode; // 0 good, 1 high s, 2 v as 0/1, 3 short
    }

    function _sign(Sig memory s, bytes32 digest) internal pure returns (bytes memory) {
        uint256 pk = s.signer % 4 == 3 ? ATTACKER : [uint256(0xB1), 0xB2, 0xB3][s.signer % 4];
        (uint8 v, bytes32 r, bytes32 ss) = vm.sign(pk, digest);
        uint256 m = s.mode % 8;
        if (m == 1) (v, ss) = (v == 27 ? 28 : 27, bytes32(N - uint256(ss)));
        if (m == 2) v -= 27;
        if (m == 3) return abi.encodePacked(r, ss);
        return abi.encodePacked(r, ss, v);
    }

    function _good(Sig memory s, uint256 o) internal pure returns (bool) {
        uint256 m = s.mode % 8;
        return s.signer % 4 == o && (m == 0 || m > 3);
    }

    struct C {
        uint256 asset;
        uint256 o;
        uint256 amount;
        uint256 tip;
        uint256 tipKind;
        uint256 refundKind;
        uint256 validDelta;
        uint256 caller;
        uint256 bodySeed;
        Sig sig;
    }

    function _deadEnd(address a) internal view returns (bool) {
        return a == address(boxes) || a == address(chain) || a == tokens[1] || a == tokens[2] || a == tokens[3] || a == chain.tacToken() || a == chain.SWITCHED_TAC();
    }

    function _complete(C memory c) internal view returns (Msg memory m) {
        c.asset %= 4;
        c.o %= 3;
        m.isComplete = true;
        m.asset = c.asset;
        m.o = c.o;
        uint256 have = held[c.asset * 3 + c.o][c.asset];
        uint256 amount = bound(c.amount, 1, 1e9);
        if (c.amount % 4 != 0 && have / UNIT > 0) amount = bound(c.amount, 1, have / UNIT < 1e9 ? have / UNIT : 1e9);
        m.amount = amount;
        m.tip = c.tip % 3 == 0 ? 0 : bound(c.tip, 0, 1e18);
        m.tipTo = c.tipKind % 8 == 7 ? address(chain) : c.tipKind % 3 == 0 ? address(0) : actors[c.tipKind % 3];
        m.refund = c.refundKind % 8 == 7 ? address(boxes) : actors[c.refundKind % 3];
        m.validUntil = uint64(c.validDelta % 9 == 0 ? time - 1 : time + c.validDelta % 1 days);
        // a few bodies, so the same deposit is signed again with another tip, tip address, refund, amount or time
        m.body = keccak256(abi.encode("box", c.bodySeed % 3)) & ~bytes32(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000);
        m.epoch = epochOf[c.asset][c.o];
        m.digest = boxes.completeDigest(owner(c.o), bytes32(c.asset + 1), amount, amount, m.body, m.refund, m.tip, m.tipTo, m.validUntil);
        m.did = boxes.depositId(bytes32(c.asset + 1), m.body);
        bytes memory sig = _sign(c.sig, m.digest);
        m.good = _good(c.sig, c.o);
        m.data = abi.encodeCall(
            TacitV2Boxes.complete, (bytes32(c.asset + 1), owner(c.o), amount, amount, m.body, m.refund, m.tip, m.tipTo, m.validUntil, sig)
        );
    }

    struct R {
        uint256 asset;
        uint256 o;
        uint256 t;
        uint256 toKind;
        uint256 validDelta;
        uint256 caller;
        Sig sig;
    }

    function _reclaim(R memory c) internal view returns (Msg memory m) {
        c.asset %= 4;
        c.o %= 3;
        c.t %= 4;
        m.asset = c.asset;
        m.o = c.o;
        m.t = c.t;
        m.to = c.toKind % 8 == 7 ? address(boxes) : actors[c.toKind % 3];
        m.validUntil = uint64(c.validDelta % 9 == 0 ? time - 1 : time + c.validDelta % 1 days);
        m.epoch = epochOf[c.asset][c.o];
        m.digest = boxes.reclaimDigest(owner(c.o), bytes32(c.asset + 1), tokens[c.t], m.to, m.validUntil);
        bytes memory sig = _sign(c.sig, m.digest);
        m.good = _good(c.sig, c.o);
        m.data = abi.encodeCall(TacitV2Boxes.reclaim, (bytes32(c.asset + 1), owner(c.o), tokens[c.t], m.to, m.validUntil, sig));
    }

    function complete(C memory c) external {
        _send(_complete(c), actors[c.caller % 4]);
    }

    function reclaim(R memory c) external {
        _send(_reclaim(c), actors[c.caller % 4]);
    }

    /// An owner signs a completion or a reclaim and it waits: sent later, or never.
    function signComplete(C memory c) external {
        _bank(_complete(c));
    }

    function signReclaim(R memory c) external {
        _bank(_reclaim(c));
    }

    function _bank(Msg memory m) internal {
        if (bank.length < 48) bank.push(m);
        else bank[uint256(keccak256(abi.encode(m.digest))) % 48] = m;
    }

    /// Anyone sends a message from the bank: it goes through only if the model says every rule holds.
    function sendBanked(uint256 k, uint256 caller) external {
        if (bank.length == 0) return;
        ++bankedSends;
        _send(bank[k % bank.length], actors[caller % 4]);
    }

    /// A box's owner (or anyone, for a digest of their own) withdraws a signature: it marks the digest taken under the caller's address.
    function revokeBanked(uint256 k, uint256 who) external {
        if (bank.length == 0) return;
        Msg storage m = bank[k % bank.length];
        address caller = who % 4 == 3 ? actors[0] : owner(who % 3);
        vm.prank(caller);
        boxes.revoke(m.digest);
        ++revokes;
        usedM[caller][m.digest] = true;
        if (!boxes.used(caller, m.digest)) _break("C9", "a revoked digest is not marked taken");
    }

    /// A box's owner withdraws a banked signature and anyone sends it at once: refused, though it is the owner's, unexpired and at the
    /// box's epoch (a revoke is the one thing that ends it before the box moves).
    function revokeAndSend(uint256 k, uint256 caller) external {
        if (bank.length == 0) return;
        Msg memory m = bank[k % bank.length];
        address who = owner(m.o);
        vm.prank(who);
        boxes.revoke(m.digest);
        ++revokes;
        usedM[who][m.digest] = true;
        if (!boxes.used(who, m.digest)) _break("C9", "a revoked digest is not marked taken");
        _send(m, actors[caller % 4]);
    }

    /// Whether the rules let the message through now (everything but the box holding the amount and the chain taking the deposit).
    function _allowed(Msg memory m) internal view returns (bool) {
        address o = owner(m.o);
        return m.good && m.epoch == epochOf[m.asset][m.o] && time <= m.validUntil && !usedM[o][m.digest] && (!m.isComplete || !usedM[o][m.did]);
    }

    function _send(Msg memory m, address caller) internal {
        bool allowed = _allowed(m);
        uint256 asset = m.asset;
        address box = boxAt(asset, m.o);
        address to = m.isComplete ? (m.tipTo == address(0) ? caller : m.tipTo) : m.to;
        uint256 tok = m.isComplete ? asset : m.t;
        uint256 toBefore = bal(tok, to);
        uint256 credit = tok == 1 && !live.broke() ? live.owed(box) : 0;
        vm.prank(caller);
        (bool ok,) = address(boxes).call(m.data);
        if (!ok) return;
        if (!allowed) {
            if (!m.good) _break("C9", "went through without the owner's low-s signature");
            else if (m.epoch != epochOf[asset][m.o]) _break("C9", "a message signed before a completion or reclaim of the box went through");
            else if (time > m.validUntil) _break("C9", "went through after the signature expired");
            else if (usedM[owner(m.o)][m.digest]) _break("C9", "a signature taken or revoked went through");
            else _break("C9", "a deposit completed twice from one owner's box");
        }
        lastCall = m.data;
        usedM[owner(m.o)][m.digest] = true;
        ++epochOf[asset][m.o];
        if (boxes.epoch(owner(m.o), bytes32(asset + 1)) != epochOf[asset][m.o]) _break("C9", "the box's epoch is not its completions and reclaims");
        if (!boxes.used(owner(m.o), m.digest)) _break("C9", "a signature taken is not marked taken");
        if (m.isComplete) {
            ++completes;
            usedM[owner(m.o)][m.did] = true;
            if (!boxes.used(owner(m.o), m.did)) _break("C9", "a completed deposit is not marked completed");
            // the id is of this asset's deposit of this spend: no other asset's deposit of the same spend has it
            for (uint256 k = 1; k < 4; ++k) {
                if (boxes.depositId(bytes32((asset + k) % 4 + 1), m.body) == m.did) _break("C9", "two assets' deposits of one spend share a deposit id");
            }
            if (_deadEnd(m.refund) || _deadEnd(m.tipTo)) _break("C9", "a completion paid or refunded a dead end");
            (address r,,) = chain.pending(chain.depositKey(bytes32(asset + 1), m.amount, m.amount, m.body, m.refund));
            if (r != m.refund) _break("C9", "the completion made a deposit other than the one signed");
            if (bal(asset, to) - toBefore != m.tip && to != box) _break("C9", "the tip paid other than signed");
            held[asset * 3 + m.o][asset] = held[asset * 3 + m.o][asset] + credit - m.amount * UNIT - m.tip;
        } else {
            ++reclaims;
            if (_deadEnd(m.to)) _break("C9", "a reclaim paid a dead end");
            uint256 want = held[asset * 3 + m.o][m.t] + credit;
            if (want == 0) _break("C9", "a reclaim of an empty box went through");
            if (bal(m.t, to) - toBefore != want) _break("C9", "the reclaim paid other than the whole box to the signed address");
            held[asset * 3 + m.o][m.t] = 0;
        }
        collected += credit;
        if (tok == 1 && !live.broke() && live.owed(box) != 0) _break("C9", "the TAC box left its live credit uncollected");
    }

    /// The last call that went through, sent again by anyone: always refused.
    function replay(uint256 caller) external {
        if (lastCall.length == 0) return;
        vm.prank(actors[caller % 4]);
        (bool ok,) = address(boxes).call(lastCall);
        if (ok) _break("C9", "a signed call went through twice");
    }

    /// A box releases only to the boxes contract that made it: an attacker calling it directly moves nothing.
    function releaseDirect(uint256 asset, uint256 o, uint256 t, uint256 who) external {
        address box = boxAt(asset, o);
        if (box.code.length == 0) return;
        t %= 4;
        uint256 before = bal(t, box);
        vm.prank(actors[who % 4]);
        (bool ok,) = box.call(abi.encodeCall(TacitV2Box.release, (tokens[t], actors[who % 4], 1)));
        if (ok || bal(t, box) != before) _break("C9", "a box released to a caller that is not the boxes contract");
    }
}

contract BoxesAdversarialTest is Test {
    BoxHandler h;
    TacitV2Boxes boxes;

    function setUp() public {
        vm.warp(1_800_000_000);
        PermitToken tac = new PermitToken("TAC", "TAC");
        PermitToken dai = new PermitToken("DAI", "DAI");
        PermitToken wst = new PermitToken("wstETH", "wstETH");
        TacitBlocksV2 chain = _chainFor(address(tac), address(dai), address(wst));
        MockLiveChain live = new MockLiveChain(address(tac));
        boxes = TacitV2Boxes(payable(fvDeployAs(vm, "FV_BOXES_JSON", type(TacitV2Boxes).creationCode, abi.encode(chain, live))));
        h = new BoxHandler(chain, boxes, live, 1_800_000_000);
        targetContract(address(h));
    }

    /// C9: only the owner's signature moves a box, each signature once and only at the box's epoch, a deposit completed once, payouts
    /// as signed; boxes hold what was paid less what signed calls took; the boxes contract holds nothing; a box's address depends on
    /// (asset, owner) alone.
    function invariant_C9_boxes() public view {
        assertEq(h.broken(), bytes32(0), h.why());
        bytes32 codeHash = keccak256(type(TacitV2Box).creationCode);
        for (uint256 a; a < 4; ++a) {
            for (uint256 o; o < 3; ++o) {
                address box = h.boxAt(a, o);
                bytes32 salt = keccak256(abi.encode(bytes32(a + 1), h.owner(o)));
                assertEq(box, address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(boxes), salt, codeHash))))), "C9: box address");
                assertEq(boxes.epoch(h.owner(o), bytes32(a + 1)), h.epochOf(a, o), "C9: a box's epoch is its completions and reclaims");
                for (uint256 t; t < 4; ++t) {
                    assertEq(h.bal(t, box), h.held(a * 3 + o, t), "C9: a box holds what was paid less what signed calls took");
                }
            }
        }
        for (uint256 t; t < 4; ++t) {
            assertEq(h.bal(t, address(boxes)), 0, "C9: the boxes contract holds nothing");
        }
    }

    function test_boxReach() public {
        h.pay(0, 0, 0, 5e18);
        BoxHandler.C memory c;
        c.amount = 1; // amount 1 unit
        c.validDelta = 1;
        BoxHandler.C memory c2; // a second deposit from the same box, signed before the first goes through
        c2.amount = 1;
        c2.validDelta = 1;
        c2.bodySeed = 1;
        h.signComplete(c2);
        h.complete(c);
        assertEq(h.completes(), 1, "a completion");
        assertEq(boxes.epoch(h.owner(0), bytes32(uint256(1))), 1, "the completion moved the box's epoch");
        h.sendBanked(0, 0);
        assertEq(h.completes(), 1, "a message signed before the box's epoch moved is refused");
        h.liveCredit(0, 7e18);
        BoxHandler.R memory r;
        r.asset = 1;
        r.t = 1;
        r.validDelta = 1;
        h.reclaim(r);
        assertEq(h.reclaims(), 1, "a reclaim");
        assertEq(h.collected(), 7e18, "the TAC box collected its live credit");
        h.replay(0);
        // a fresh signature at the box's new epoch for the second deposit goes through; the first deposit's body is spent for the owner
        h.complete(c2);
        assertEq(h.completes(), 2, "the second deposit, signed afresh");
        c2.amount = 2;
        c2.tip = 4;
        h.complete(c2); // the same deposit (asset, body) again, with another amount and a tip: completed once
        assertEq(h.completes(), 2, "a deposit completes from an owner's box once");
        h.releaseDirect(0, 0, 0, 3);
        assertEq(h.broken(), bytes32(0), h.why());
    }
}

// ──────────────────── C10: the zap ────────────────────

contract ZapHandler is Test, Signatures, Broken {
    uint256 constant UNIT = 1e10;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    TacitBlocksV2 public chain;
    TacitV2Zap public zap;
    address[4] public tokens; // ETH (unused), TAC, DAI, wstETH
    uint256[3] public userKeys = [uint256(0xC1), 0xC2, 0xC3];
    uint256 constant ATTACKER = 0xBAD2;
    /// What each user should hold of each token (index 1-3), and of ETH (index 0).
    uint256[4][4] public expect;
    uint256 public counter;
    uint256 public deposits;
    uint256 public frontRuns;

    constructor(TacitBlocksV2 c, TacitV2Zap z) {
        (chain, zap) = (c, z);
        tokens = [address(0), c.TAC(), c.DAI(), c.WSTETH()];
    }

    function user(uint256 i) public view returns (address) {
        return i % 4 == 3 ? vm.addr(ATTACKER) : vm.addr(userKeys[i % 4]);
    }

    function _key(uint256 i) internal view returns (uint256) {
        return i % 4 == 3 ? ATTACKER : userKeys[i % 4];
    }

    function bal(uint256 t, address who) public view returns (uint256) {
        return t == 0 ? who.balance : PermitToken(tokens[t]).balanceOf(who);
    }

    function _body() internal returns (bytes32) {
        return keccak256(abi.encode("zap", counter++)) & ~bytes32(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000);
    }

    function _mint(uint256 t, uint256 u, uint256 amount) internal {
        PermitToken(tokens[t]).mint(user(u), amount);
        expect[u % 4][t] += amount;
    }

    /// Every user's balances are what they were given less their own deposits.
    function _books() internal {
        for (uint256 u; u < 4; ++u) {
            for (uint256 t; t < 4; ++t) {
                if (bal(t, user(u)) != expect[u][t]) _break("C10", "a balance moved other than by its owner's own deposit");
            }
        }
        for (uint256 t = 1; t < 4; ++t) {
            if (bal(t, address(zap)) != 0) _break("C10", "the zap held a token after a call");
            if (PermitToken(tokens[t]).allowance(address(zap), address(chain)) != 0) _break("C10", "the zap left an allowance to the chain");
        }
        if (address(zap).balance != 0) _break("C10", "the zap held ETH after a call");
    }

    function _d(uint256 t, uint256 amount, address refund) internal returns (TacitV2Zap.Deposit memory) {
        return TacitV2Zap.Deposit(bytes32(t + 1), amount, amount, _body(), refund);
    }

    function _deposited(TacitV2Zap.Deposit memory d, uint256 u, uint256 t) internal {
        ++deposits;
        expect[u % 4][t] -= d.amount * UNIT;
        (address r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
        if (r != d.refund) _break("C10", "the zap made a deposit other than the one asked");
    }

    /// A standing approval of the zap with no deposit: a target for anyone else's call.
    function approveOnly(uint256 u, uint256 t, uint256 amount) external {
        t = t % 3 + 1;
        amount = bound(amount, 1, 1e9) * UNIT;
        _mint(t, u, amount);
        vm.prank(user(u));
        PermitToken(tokens[t]).approve(address(zap), amount);
        _books();
    }

    /// An approval and a deposit through `depositWithPermit` (whose permit then fails and is passed over).
    function approveDeposit(uint256 u, uint256 t, uint256 amount) external {
        t = t % 3 + 1;
        amount = bound(amount, 1, 1e9);
        _mint(t, u, amount * UNIT);
        vm.prank(user(u));
        PermitToken(tokens[t]).approve(address(zap), amount * UNIT);
        TacitV2Zap.Deposit memory d = _d(t, amount, user(u));
        vm.prank(user(u));
        try zap.depositWithPermit(d, 0, 0, 0, 0) {
            _deposited(d, u, t);
        } catch {}
        _books();
    }

    /// EIP-2612 (TAC, wstETH) or DAI's permit, signed by the user, sometimes front-run: someone submits the signature to the token
    /// first. The user's deposit still goes through.
    function permitDeposit(uint256 u, uint256 t, uint256 amount, bool front) external {
        u %= 3;
        t = t % 3 + 1;
        amount = bound(amount, 1, 1e9);
        _mint(t, u, amount * UNIT);
        TacitV2Zap.Deposit memory d = _d(t, amount, user(u));
        bool ok;
        if (t == 2) {
            (uint256 nonce, uint8 v, bytes32 r, bytes32 s) = _daiPermit(tokens[t], _key(u), address(zap), time() + 1 hours);
            if (front) {
                ++frontRuns;
                MockDai(tokens[t]).permit(user(u), address(zap), nonce, time() + 1 hours, true, v, r, s);
            }
            vm.prank(user(u));
            try zap.depositWithDaiPermit(d, nonce, time() + 1 hours, v, r, s) {
                ok = true;
            } catch {}
        } else {
            (uint8 v, bytes32 r, bytes32 s) = _permit2612(tokens[t], _key(u), address(zap), amount * UNIT, time() + 1 hours);
            if (front) {
                ++frontRuns;
                PermitToken(tokens[t]).permit(user(u), address(zap), amount * UNIT, time() + 1 hours, v, r, s);
            }
            vm.prank(user(u));
            try zap.depositWithPermit(d, time() + 1 hours, v, r, s) {
                ok = true;
            } catch {}
        }
        if (!ok) _break("C10", "a signed permit deposit was refused (front-run or not)");
        else _deposited(d, u, t);
        _books();
    }

    /// A Permit2 deposit, with the attacker first trying the user's signature through the zap (as its own caller) and through
    /// Permit2 directly.
    function permit2Deposit(uint256 u, uint256 t, uint256 amount, uint256 nonce, bool front) external {
        u %= 3;
        t = t % 3 + 1;
        amount = bound(amount, 1, 1e9);
        _mint(t, u, amount * UNIT);
        vm.prank(user(u));
        PermitToken(tokens[t]).approve(PERMIT2, type(uint256).max);
        TacitV2Zap.Deposit memory d = _d(t, amount, user(u));
        bytes memory sig = _permit2Sig(PERMIT2, _key(u), tokens[t], amount * UNIT, address(zap), nonce, time() + 1 hours);
        if (front) {
            ++frontRuns;
            TacitV2Zap.Deposit memory dm = TacitV2Zap.Deposit(d.asset, d.shares, d.amount, _body(), user(u));
            vm.prank(user(3));
            try zap.depositWithPermit2(dm, nonce, time() + 1 hours, sig) {
                _deposited(dm, 3, t);
            } catch {}
            vm.prank(user(3));
            try MockPermit2(PERMIT2).permitTransferFrom(
                MockPermit2.PermitTransferFrom(MockPermit2.TokenPermissions(tokens[t], amount * UNIT), nonce, time() + 1 hours),
                MockPermit2.SignatureTransferDetails(user(3), amount * UNIT),
                user(u),
                sig
            ) {
                _break("C10", "a Permit2 signature for the zap used by another spender");
            } catch {}
        }
        vm.prank(user(u));
        try zap.depositWithPermit2(d, nonce, time() + 1 hours, sig) {
            _deposited(d, u, t);
        } catch {}
        _books();
    }

    /// ETH to wstETH: the excess wstETH goes to the refund address.
    function ethDeposit(uint256 u, uint256 amount, uint256 extra, uint256 rate) external {
        u %= 4;
        amount = bound(amount, 1, 1e9);
        MockWstEth(payable(tokens[3])).setRate(bound(rate, 1e18, 2e18));
        uint256 cost = zap.wstethCost(amount) + bound(extra, 0, 1e18);
        vm.deal(user(u), user(u).balance + cost);
        uint256 rateNow = MockWstEth(payable(tokens[3])).rate();
        TacitV2Zap.Deposit memory d = _d(3, amount, user(u));
        vm.prank(user(u));
        try zap.depositEthAsWsteth{value: cost}(d) {
            ++deposits;
            uint256 got = cost * 1e18 / rateNow;
            expect[u][3] += got - amount * UNIT; // the excess comes back to the refund address
            (address r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
            if (r != d.refund) _break("C10", "the ETH zap made a deposit other than the one asked");
        } catch {
            vm.deal(user(u), user(u).balance - cost);
        }
        _books();
    }

    /// The attacker tries every entry against users' standing approvals, with its own refund address.
    function steal(uint256 victim, uint256 t, uint256 amount) external {
        t = t % 3 + 1;
        amount = bound(amount, 1, 1e9);
        TacitV2Zap.Deposit memory d = _d(t, amount, user(3));
        vm.startPrank(user(3));
        try zap.depositWithPermit(d, 0, 0, 0, 0) {
            _deposited(d, 3, t);
        } catch {}
        if (t == 2) {
            try zap.depositWithDaiPermit(d, 0, 0, 0, 0, 0) {
                _deposited(d, 3, t);
            } catch {}
        }
        try zap.depositWithPermit2(d, victim, time() + 1, new bytes(65)) {
            _deposited(d, 3, t);
        } catch {}
        vm.stopPrank();
        _books();
    }

    function time() internal pure returns (uint256) {
        return 1_800_000_000;
    }
}

contract ZapAdversarialTest is Test {
    ZapHandler h;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(PERMIT2, address(new MockPermit2()).code);
        PermitToken tac = new PermitToken("Tacit Token", "TAC");
        MockDai dai = new MockDai();
        MockWstEth wst = new MockWstEth();
        TacitBlocksV2 chain = _chainFor(address(tac), address(dai), address(wst));
        TacitV2Zap zap = TacitV2Zap(fvDeployAs(vm, "FV_ZAP_JSON", type(TacitV2Zap).creationCode, abi.encode(chain, PERMIT2)));
        h = new ZapHandler(chain, zap);
        targetContract(address(h));
    }

    /// C10: no balance moves except by its owner's own deposit, by exactly the deposit's cost (an ETH deposit's excess comes back);
    /// the zap holds nothing and leaves no allowance; a front-run permit never blocks the deposit.
    function invariant_C10_zap() public view {
        assertEq(h.broken(), bytes32(0), h.why());
    }

    function test_zapReach() public {
        h.approveDeposit(0, 0, 5);
        h.permitDeposit(1, 1, 5, true);
        h.permitDeposit(2, 0, 5, true);
        h.permit2Deposit(0, 2, 5, 7, true);
        h.ethDeposit(1, 5, 1e15, 1.2e18);
        h.approveOnly(2, 0, 5);
        h.steal(2, 0, 5);
        assertEq(h.deposits(), 5, "five deposits");
        assertEq(h.broken(), bytes32(0), h.why());
    }
}

// ──────────────────── C11: the Ziren leg ────────────────────

/// A Ziren entry whose answer the test sets: true only for (proof, digest) it was told, or reverting, or returning junk.
contract FVShrink {
    bytes32 public wantProof;
    bytes32 public wantDigest;
    uint256 public mode; // 0 answer, 1 revert, 2 short return

    function set(bytes32 p, bytes32 d, uint256 m) external {
        (wantProof, wantDigest, mode) = (p, d, m);
    }

    function verify(bytes calldata proof, bytes32 digest) external view returns (bool) {
        if (mode == 1) revert("no");
        return keccak256(proof) == wantProof && digest == wantDigest;
    }
}

contract ZirenLegTest is Test {
    function _leg(address entry) internal returns (address) {
        return fvDeployAs(vm, "FV_ZIREN_JSON", type(ZirenBlockVerifier).creationCode, abi.encode(entry));
    }

    function _tryLeg(address entry) internal returns (bool ok) {
        string memory path = vm.envOr("FV_ZIREN_JSON", string(""));
        bytes memory code = bytes(path).length == 0 ? type(ZirenBlockVerifier).creationCode : vm.parseJsonBytes(vm.readFile(path), ".bytecode.object");
        bytes memory init = bytes.concat(code, abi.encode(entry));
        address a;
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
        return a != address(0);
    }

    /// C11: the leg says yes exactly when its pinned entry says yes for (proof, sha256(publicValues)), and never reverts.
    function testFuzz_zirenAnswersOnlyForItsEntry(bytes calldata pv, bytes calldata proof, bytes32 otherProof, uint8 mode) public {
        FVShrink s = new FVShrink();
        ZirenBlockVerifier leg = ZirenBlockVerifier(_leg(address(s)));
        assertEq(address(leg.SHRINK()), address(s));
        assertEq(leg.SHRINK_CODEHASH(), address(s).codehash);
        uint256 m = mode % 4;
        bytes32 wantP = m == 3 ? otherProof : keccak256(proof);
        bytes32 wantD = m == 2 ? keccak256(pv) : sha256(pv);
        s.set(wantP, wantD, m == 1 ? 1 : 0);
        bool expected = m != 1 && wantP == keccak256(proof) && wantD == sha256(pv);
        try leg.verify(pv, proof) returns (bool got) {
            assertEq(got, expected, "C11: the Ziren leg answers its entry's answer for sha256(publicValues)");
        } catch {
            revert("C11: the Ziren leg reverted");
        }
    }

    /// C11: an entry whose reachable code holds DELEGATECALL, CALLCODE or SELFDESTRUCT is refused; one where those bytes are only
    /// push data or unreachable (after a terminator, before the next JUMPDEST) is taken. Code is generated as instructions with a
    /// reachability model of its own.
    function testFuzz_zirenEntryScan(uint256 seed, uint8 len) public {
        bytes memory code;
        bool live = true;
        bool bad;
        uint256 n = uint256(len) % 48 + 1;
        for (uint256 i; i < n; ++i) {
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint256 kind = r % 10;
            if (kind < 3) {
                // PUSHk with data that may hold the forbidden bytes
                uint256 k = (r >> 8) % 32 + 1;
                code = bytes.concat(code, bytes1(uint8(0x5f + k)));
                for (uint256 j; j < k; ++j) {
                    uint8 b = [uint8(0xf4), 0xf2, 0xff, 0x5b, 0x00, 0x60][(r >> (16 + j)) % 6];
                    code = bytes.concat(code, bytes1(b));
                }
            } else if (kind < 5) {
                code = bytes.concat(code, bytes1([uint8(0x01), 0x50, 0x52, 0x57, 0xfa, 0xf1][(r >> 8) % 6])); // ADD, POP, MSTORE, JUMPI, STATICCALL, CALL
            } else if (kind < 7) {
                code = bytes.concat(code, bytes1([uint8(0x00), 0x56, 0xf3, 0xfd, 0xfe][(r >> 8) % 5])); // terminators
                live = false;
            } else if (kind < 8) {
                code = bytes.concat(code, bytes1(0x5b));
                live = true;
            } else {
                code = bytes.concat(code, bytes1([uint8(0xf4), 0xf2, 0xff][(r >> 8) % 3]));
                if (live) bad = true;
            }
        }
        // the first byte is never 0xef here (EIP-3541 forbids deploying it anyway)
        address entry = address(uint160(uint256(keccak256(abi.encode("entry", seed, len)))));
        vm.etch(entry, code);
        assertEq(_tryLeg(entry), !bad, "C11: the entry scan refuses exactly the reachable DELEGATECALL, CALLCODE, SELFDESTRUCT");
    }
}

// ──────────────────── C11: the SP1 leg ────────────────────

contract SP1LegTest is Test {
    function _deploy(address sp1, bytes32 vkey) internal returns (address a) {
        string memory path = vm.envOr("FV_SP1_JSON", string(""));
        bytes memory code = bytes(path).length == 0 ? type(SP1BlockVerifier).creationCode : vm.parseJsonBytes(vm.readFile(path), ".bytecode.object");
        bytes memory init = bytes.concat(code, abi.encode(sp1, vkey));
        assembly {
            a := create(0, add(init, 32), mload(init))
        }
    }

    /// C11: the SP1 leg says yes exactly when its fixed-version verifier accepts the proof under the pinned program key, over
    /// exactly these public values; it never reverts.
    function testFuzz_sp1AnswersOnlyUnderItsKey(bytes32 pinned, bytes32 accepted, bytes calldata pv, bytes calldata proof, uint8 mode) public {
        vm.assume(pinned != 0);
        FVSP1 sp1 = new FVSP1();
        SP1BlockVerifier leg = SP1BlockVerifier(_deploy(address(sp1), pinned));
        assertTrue(address(leg) != address(0));
        assertEq(leg.PROGRAM_VKEY(), pinned);
        assertEq(leg.SP1_VERIFIER_HASH(), sp1.VERIFIER_HASH());
        uint256 m = mode % 4;
        bytes32 k = m == 0 ? pinned : accepted;
        bytes32 p = m == 2 ? keccak256(abi.encode(pv)) : keccak256(pv);
        sp1.set(k, p, keccak256(proof));
        bool expected = k == pinned && p == keccak256(pv);
        try leg.verify(pv, proof) returns (bool got) {
            assertEq(got, expected, "C11: the SP1 leg answers only under its pinned key, for these values");
        } catch {
            revert("C11: the SP1 leg reverted");
        }
    }

    /// C11: no leg over a gateway (no VERIFIER_HASH, so a proof could pick its version) or with no program key.
    function test_sp1RefusesGatewayAndNoKey() public {
        assertEq(_deploy(address(new FVSP1Gateway()), bytes32(uint256(1))), address(0), "C11: a gateway refused");
        assertEq(_deploy(address(new FVSP1()), bytes32(0)), address(0), "C11: no program key refused");
        assertEq(_deploy(address(new FVSP1ZeroHash()), bytes32(uint256(1))), address(0), "C11: a zero VERIFIER_HASH refused");
    }
}
