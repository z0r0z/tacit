// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TokenV2} from "./TacitBlocksV2.t.sol";
import {ExodusWorld} from "./TacitBlocksV2Exodus.t.sol";

/// Drives a frozen chain in any order: exits of unspent notes one or several at a time by anyone, tries at spent notes and at
/// notes already out, reclaims of pending deposits, withdrawals of credits, gifts to the chain and the clock. It keeps what each
/// exit should pay by the frozen rate and the share the freeze set aside.
contract ExodusHandler is Test {
    uint256 constant UNIT = 1e10;
    TacitBlocksV2 immutable chain;
    TokenV2[4] tokens; // none for ETH

    struct Known {
        bytes32 owner;
        uint8 who;
        bool spent;
        bytes32 asset;
        uint256 value;
        uint256 pay; // what it pays, by the frozen rate and the share set aside
    }

    struct Deposit {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
    }

    TacitBlocksV2.ExodusNote[] notes;
    Known[] known;
    mapping(uint256 => bool) public out;
    Deposit[] deposits;
    mapping(uint256 => bool) public reclaimed;
    address[4] payees;

    uint256[4] public paid;
    bool public spentPaid;
    bool public paidTwice;
    bool public payWrong;
    bool public reclaimWrong;
    bool public withdrawWrong;
    uint256 public exitsMade;

    constructor(TacitBlocksV2 chain_, TokenV2[4] memory tokens_, address[4] memory payees_) {
        chain = chain_;
        tokens = tokens_;
        payees = payees_;
    }

    function addNote(TacitBlocksV2.ExodusNote memory n, Known memory k) external {
        notes.push(n);
        known.push(k);
    }

    function addDeposit(Deposit memory d) external {
        deposits.push(d);
    }

    function _balance(bytes32 asset, address who) internal view returns (uint256) {
        uint256 a = uint256(asset) - 1;
        return a == 0 ? who.balance : tokens[a].balanceOf(who);
    }

    /// What the unspent notes not yet out will pay of `asset`.
    function remaining(bytes32 asset) public view returns (uint256 r) {
        for (uint256 k; k < known.length; ++k) {
            if (!out[k] && !known[k].spent && known[k].value != 0 && known[k].asset == asset) r += known[k].pay;
        }
    }

    // ── actions ──

    /// One to three unspent notes of one owner, sent by anyone.
    function exitSome(uint256 seed, uint8 count, address sender) external {
        uint8 who = uint8(seed % 3);
        uint256 want = 1 + count % 3;
        uint256[] memory pick = new uint256[](want);
        uint256 n;
        for (uint256 j; j < known.length && n < want; ++j) {
            uint256 k = (seed / 3 + j) % known.length;
            if (known[k].who == who && !known[k].spent && known[k].value != 0 && !out[k]) pick[n++] = k;
        }
        if (n == 0) return;
        TacitBlocksV2.ExodusNote[] memory batch = new TacitBlocksV2.ExodusNote[](n);
        uint256[4] memory before;
        for (uint256 a; a < 4; ++a) {
            before[a] = chain.owed(bytes32(a + 1), payees[who]);
        }
        uint256[4] memory expect;
        for (uint256 i; i < n; ++i) {
            batch[i] = notes[pick[i]];
            expect[uint256(known[pick[i]].asset) - 1] += known[pick[i]].pay;
        }
        vm.prank(sender);
        chain.exit(known[pick[0]].owner, batch);
        for (uint256 i; i < n; ++i) {
            out[pick[i]] = true;
        }
        for (uint256 a; a < 4; ++a) {
            if (chain.owed(bytes32(a + 1), payees[who]) - before[a] != expect[a]) payWrong = true;
            paid[a] += expect[a];
        }
        exitsMade += n;
    }

    function exitSpent(uint256 seed) external {
        for (uint256 j; j < known.length; ++j) {
            uint256 k = (seed % known.length + j) % known.length;
            if (!known[k].spent) continue;
            try chain.exit(known[k].owner, _one(notes[k])) {
                spentPaid = true;
            } catch {}
            return;
        }
    }

    function exitAgain(uint256 seed) external {
        for (uint256 j; j < known.length; ++j) {
            uint256 k = (seed % known.length + j) % known.length;
            if (!out[k]) continue;
            try chain.exit(known[k].owner, _one(notes[k])) {
                paidTwice = true;
            } catch {}
            return;
        }
    }

    function reclaim(uint256 seed) external {
        uint256 i = seed % deposits.length;
        if (reclaimed[i]) return;
        Deposit memory d = deposits[i];
        uint256 before = _balance(d.asset, d.refund);
        chain.reclaim(d.asset, d.shares, d.amount, d.body, d.refund);
        reclaimed[i] = true;
        if (_balance(d.asset, d.refund) - before != d.amount * UNIT) reclaimWrong = true;
    }

    function withdraw(uint256 seed) external {
        bytes32 asset = bytes32(seed % 4 + 1);
        address to = payees[(seed / 4) % 4];
        uint256 o = chain.owed(asset, to);
        uint256 before = _balance(asset, to);
        chain.withdraw(asset, to);
        if (_balance(asset, to) - before != o) withdrawWrong = true;
    }

    function give(uint256 seed, uint256 amount) external {
        uint256 a = seed % 4;
        amount = bound(amount, 1, 1e20);
        if (a == 0) vm.deal(address(chain), address(chain).balance + amount);
        else tokens[a].mint(address(chain), amount);
    }

    function wait(uint256 dt) external {
        vm.warp(vm.getBlockTimestamp() + bound(dt, 1, 30 days));
    }

    function _one(TacitBlocksV2.ExodusNote memory n) internal pure returns (TacitBlocksV2.ExodusNote[] memory a) {
        a = new TacitBlocksV2.ExodusNote[](1);
        a[0] = n;
    }
}

/// The exodus's books under any order of what may happen after the freeze, on a chain that held less ETH than its pool's worth
/// (so every ETH exit is scaled): what is still owed of each asset (the pending deposits, the credits and what the unspent notes
/// will pay) is always held, the exits of an asset never pay more than the freeze set aside, every exit pays exactly what it
/// should, a spent note or a note already out never pays, and a reclaim or a withdrawal always pays in full.
/// forge-config: default.invariant.runs = 64
/// forge-config: default.invariant.depth = 40
/// forge-config: default.invariant.fail-on-revert = true
contract TacitBlocksV2ExodusInvariant is ExodusWorld {
    ExodusHandler handler;
    address payable aliceOut = payable(address(0xA0));
    address payable bobOut = payable(address(0xB0));
    address payable carolOut = payable(address(0xC0));

    function setUp() public override {
        super.setUp();
        // two more pending deposits, at the world's rate
        uint256 tacShares = 4e9 * (shares[1] + 1e8) / (pool[1] + 1e8);
        uint256 wstShares = 5e6 * (shares[3] + 1e5) / (pool[3] + 1e5);
        _deposit(TAC, tacShares, 4e9, bytes32(uint256(0x7ac)));
        _deposit(WST, wstShares, 5e6, bytes32(uint256(0x757)));
        // the chain lost some ETH: the freeze fixes every ETH exit's share
        vm.deal(address(chain), address(chain).balance - 77e6 * UNIT - 1);
        chain.commit(commitmentOf(secretOf(0), aliceOut));
        chain.commit(commitmentOf(secretOf(1), bobOut));
        chain.commit(commitmentOf(secretOf(2), carolOut));
        _freeze();
        assertLt(chain.exodusHeld(ETH), pool[0] * UNIT, "a shortfall");
        chain.bind(secretOf(0), nkFor(secretOf(0)), aliceOut);
        chain.bind(secretOf(1), nkFor(secretOf(1)), bobOut);
        chain.bind(secretOf(2), nkFor(secretOf(2)), carolOut);
        vm.warp(now_() + chain.BIND_SETTLE());

        handler = new ExodusHandler(
            chain, [TokenV2(address(0)), tac, dai, wst], [address(aliceOut), address(bobOut), address(carolOut), carol]
        );
        for (uint256 k; k < notes.length; ++k) {
            Note memory n = notes[k];
            (, uint256 pay) = payoutOf(k);
            handler.addNote(exitOf(k), ExodusHandler.Known(ownerOf(n.who), n.who, n.spent, n.asset, n.value, pay));
        }
        handler.addDeposit(ExodusHandler.Deposit(ETH, pendingShares, PENDING, bytes32(uint256(0xbe7)), alice));
        handler.addDeposit(ExodusHandler.Deposit(DAI, queuedShares, QUEUED, bytes32(uint256(0xd0e)), alice));
        handler.addDeposit(ExodusHandler.Deposit(TAC, tacShares, 4e9, bytes32(uint256(0x7ac)), alice));
        handler.addDeposit(ExodusHandler.Deposit(WST, wstShares, 5e6, bytes32(uint256(0x757)), alice));
        targetContract(address(handler));
        bytes4[] memory actions = new bytes4[](7);
        actions[0] = ExodusHandler.exitSome.selector;
        actions[1] = ExodusHandler.exitSpent.selector;
        actions[2] = ExodusHandler.exitAgain.selector;
        actions[3] = ExodusHandler.reclaim.selector;
        actions[4] = ExodusHandler.withdraw.selector;
        actions[5] = ExodusHandler.give.selector;
        actions[6] = ExodusHandler.wait.selector;
        targetSelector(StdInvariant.FuzzSelector(address(handler), actions));
    }

    function _held(bytes32 asset) internal view returns (uint256) {
        return asset == ETH ? address(chain).balance : _token(asset).balanceOf(address(chain));
    }

    function invariant_everythingOwedIsHeld() public view {
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            assertGe(
                _held(asset),
                chain.pendingIn(asset) * UNIT + chain.totalOwed(asset) + handler.remaining(asset),
                "pending deposits, credits and the notes still in"
            );
        }
    }

    function invariant_exitsStayWithinWhatWasSetAside() public view {
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            assertLe(handler.paid(a) + handler.remaining(asset), chain.exodusHeld(asset), "what the freeze set aside");
        }
    }

    function invariant_everyPayoutIsExact() public view {
        assertFalse(handler.spentPaid(), "a spent note paid");
        assertFalse(handler.paidTwice(), "a note paid twice");
        assertFalse(handler.payWrong(), "an exit paid other than its share");
        assertFalse(handler.reclaimWrong(), "a reclaim paid short");
        assertFalse(handler.withdrawWrong(), "a withdrawal paid short");
    }
}
