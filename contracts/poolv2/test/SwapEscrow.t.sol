// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {SwapEscrow} from "../src/SwapEscrow.sol";
import {FlagVerifier, MockToken} from "./PoolV2Mocks.sol";

contract SwapEscrowHarness is SwapEscrow {
    constructor(ShieldedPoolV2 p) SwapEscrow(p) {}

    function mulGAddr(uint256 t) external pure returns (address) {
        return _mulGAddr(t);
    }
}

/// SwapEscrow with the pool's stub verifier (proofs: ShieldedPoolV2.t.sol). The adaptor point's address is vm.addr(t),
/// the address of t·G.
contract SwapEscrowTest is Test {
    uint256 constant ETH = 1;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint256 constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 constant SECRET = 0x5ec7e7a5ec7e7a5ec7e7a5ec7e7a5ec7e7a5ec7e7a5ec7e7a5ec7e7a5ec7e7;
    uint64 constant UNITS = 1e8; // 1 ETH

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    ShieldedPoolV2 pool;
    SwapEscrowHarness escrow;
    address alice = makeAddr("alice"); // sells ETH, refund side
    address bob = makeAddr("bob"); // knows t, claim side
    address stranger = makeAddr("stranger");

    function setUp() public {
        hasher = new Poseidon2Hasher();
        verifier = new FlagVerifier();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, 10e8, 10e8, 7 days, 1000e8); // 10 ETH, +10 a week
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(new MockToken()), UNIT, 0.1e8, 0.1e8, 7 days, 10e8);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
        escrow = new SwapEscrowHarness(pool);
        vm.deal(alice, 100 ether);
        vm.prank(alice);
        pool.shield{value: 2 ether}(ETH, 2e8, 42, "");
    }

    function _claimMemo() internal pure returns (bytes memory m) {
        m = new bytes(1152);
        m[0] = 0xc1;
    }

    function _terms() internal view returns (SwapEscrow.Terms memory s) {
        s.asset = ETH;
        s.units = UNITS;
        s.adaptor = vm.addr(SECRET);
        s.deadline = uint64(block.timestamp + 1 hours);
        s.claimInner = 101;
        s.claimMemoHash = keccak256(_claimMemo());
        s.claimFallback = bob;
        s.refundInner = 102;
        s.refundMemoHash = keccak256("");
        s.refundFallback = alice;
    }

    function _tx(uint256 nf, SwapEscrow.Terms memory s) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.root = pool.root();
        t.asset = s.asset;
        t.nf = [nf, uint256(0)];
        t.recipient = address(escrow);
        t.caller = address(escrow);
        t.exit = s.units;
        t.exitData = abi.encode(uint8(4), s);
    }

    function _lock(uint256 nf) internal returns (SwapEscrow.Terms memory s, bytes32 id) {
        s = _terms();
        ShieldedPoolV2.Transaction memory t = _tx(nf, s);
        vm.prank(alice);
        id = escrow.lock(t);
    }

    // ─────────── lock ───────────

    function test_lock() public {
        SwapEscrow.Terms memory s = _terms();
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        bytes32 id = escrow.lockIdOf(11, s);
        vm.expectEmit(address(escrow));
        emit SwapEscrow.Locked(id, 11, s);
        assertEq(escrow.lock(t), id);
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Locked));
        assertEq(address(escrow).balance, 1 ether);
        assertEq(pool.held(ETH), 1e8);
    }

    function test_lockRefusals() public {
        SwapEscrow.Terms memory s;
        ShieldedPoolV2.Transaction memory t;

        t = _tx(11, _terms());
        t.recipient = alice;
        vm.expectRevert(SwapEscrow.NotForThisEscrow.selector);
        escrow.lock(t);
        t = _tx(11, _terms());
        t.caller = address(0);
        vm.expectRevert(SwapEscrow.NotForThisEscrow.selector);
        escrow.lock(t);
        t = _tx(11, _terms());
        t.exitData = abi.encode(uint8(3), _terms());
        vm.expectRevert(SwapEscrow.BadKind.selector);
        escrow.lock(t);
        t = _tx(11, _terms());
        t.exitData = bytes.concat(t.exitData, hex"00");
        vm.expectRevert(SwapEscrow.BadKind.selector);
        escrow.lock(t);

        s = _terms();
        t = _tx(11, s);
        t.exit = UNITS - 1; // the terms must state the exit
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.asset = TXBTC;
        t = _tx(11, s);
        t.asset = ETH;
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.adaptor = address(0);
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.deadline = uint64(block.timestamp);
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.claimFallback = address(0);
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.refundFallback = address(0);
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);

        t = _tx(11, _terms());
        vm.expectRevert(ShieldedPoolV2.NotCaller.selector);
        pool.transact(t);
        vm.prank(alice);
        (bool ok,) = address(escrow).call{value: 1}("");
        assertFalse(ok);
        assertFalse(pool.spent(11));
    }

    // ─────────── claim ───────────

    function test_claimRevealsTAndPaysTheClaimNote() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lock(11);
        vm.expectEmit(address(escrow));
        emit SwapEscrow.Claimed(id, SECRET);
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Shielded(ETH, address(escrow), hasher.h3(3, ETH, UNITS, 101), 2, UNITS, 101, _claimMemo());
        // anyone holding t may send it: the funds go to the bound claim note
        vm.prank(stranger);
        escrow.claim(11, s, SECRET, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        assertEq(address(escrow).balance, 0);
        assertEq(pool.held(ETH), 2e8);

        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claim(11, s, SECRET, _claimMemo());
        vm.warp(s.deadline + 1);
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.refund(11, s, "");
    }

    function test_claimRefusals() public {
        (SwapEscrow.Terms memory s,) = _lock(11);
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claim(11, s, SECRET + 1, _claimMemo());
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claim(11, s, 0, _claimMemo());
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claim(11, s, N, _claimMemo()); // not a scalar below n
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claim(11, s, type(uint256).max, _claimMemo());
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claim(12, s, SECRET, _claimMemo()); // another nullifier: no such lock
        SwapEscrow.Terms memory other = _terms();
        other.claimInner = 999; // terms that were never locked
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claim(11, other, SECRET, _claimMemo());

        vm.warp(s.deadline); // the deadline itself still claims
        escrow.claim(11, s, SECRET, _claimMemo());
    }

    /// ETH -> BTC, the user locking first (dapp/pool-v2/exits.js): the locker (alice) holds t, the claim side is the provider
    /// (bob). Nothing here assumes who holds t: a long deadline is taken, the refund still waits for it, and t in the locker's
    /// own hands only pays the provider's bound note.
    function test_ethFirstLockerHoldingTOnlyPaysTheProvider() public {
        SwapEscrow.Terms memory s = _terms();
        s.deadline = uint64(block.timestamp + 102_600); // ETH_FIRST_MIN_SECS
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        vm.prank(alice);
        bytes32 id = escrow.lock(t);
        vm.warp(s.deadline);
        vm.prank(alice);
        vm.expectRevert(SwapEscrow.TooSoon.selector);
        escrow.refund(11, s, "");
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Shielded(ETH, address(escrow), hasher.h3(3, ETH, UNITS, 101), 2, UNITS, 101, _claimMemo());
        vm.prank(alice);
        escrow.claim(11, s, SECRET, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        vm.warp(s.deadline + 1);
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.refund(11, s, "");
    }

    function test_claimAfterTheDeadlineIsRefused() public {
        (SwapEscrow.Terms memory s,) = _lock(11);
        vm.warp(s.deadline + 1);
        vm.expectRevert(SwapEscrow.TooLate.selector);
        escrow.claim(11, s, SECRET, _claimMemo());
    }

    /// Once t checks, a claim never reverts: a full cap or a wrong memo leaves the funds owed to the claim side.
    function test_fullCapNeverRevertsAClaim() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lock(11);
        vm.prank(alice);
        pool.shield{value: 9 ether}(ETH, 9e8, 43, ""); // the cap (10 ETH) is full again
        assertEq(pool.room(ETH), 0);

        vm.expectEmit(address(escrow));
        emit SwapEscrow.Owed(id, true);
        escrow.claim(11, s, SECRET, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.ClaimOwed));
        assertEq(address(escrow).balance, 1 ether);

        vm.expectRevert(ShieldedPoolV2.OverCap.selector);
        escrow.settle(11, s, _claimMemo());
        vm.prank(alice);
        vm.expectRevert(SwapEscrow.NotFallback.selector);
        escrow.withdraw(11, s);

        vm.warp(block.timestamp + 7 days);
        vm.expectRevert(SwapEscrow.BadMemo.selector);
        escrow.settle(11, s, "");
        escrow.settle(11, s, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        assertEq(pool.held(ETH), 11e8);
    }

    function test_wrongMemoLeavesTheClaimOwedAndTheFallbackMayTakeIt() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lock(11);
        escrow.claim(11, s, SECRET, "");
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.ClaimOwed));
        vm.prank(bob);
        escrow.withdraw(11, s);
        assertEq(bob.balance, 1 ether);
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        vm.prank(bob);
        vm.expectRevert(SwapEscrow.NotOwed.selector);
        escrow.withdraw(11, s);
    }

    // ─────────── refund ───────────

    function test_refundAfterTheDeadline() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lock(11);
        vm.expectRevert(SwapEscrow.TooSoon.selector);
        escrow.refund(11, s, "");
        vm.warp(s.deadline);
        vm.expectRevert(SwapEscrow.TooSoon.selector);
        escrow.refund(11, s, "");
        vm.warp(s.deadline + 1);
        vm.prank(stranger);
        escrow.refund(11, s, "");
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        assertEq(pool.held(ETH), 2e8);
        assertEq(address(escrow).balance, 0);
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claim(11, s, SECRET, _claimMemo());
    }

    function test_refundOwedGoesToItsFallback() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lock(11);
        vm.warp(s.deadline + 1);
        escrow.refund(11, s, hex"01"); // a memo that does not match: owed
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.RefundOwed));
        vm.prank(bob);
        vm.expectRevert(SwapEscrow.NotFallback.selector);
        escrow.withdraw(11, s);
        uint256 before = alice.balance;
        vm.prank(alice);
        escrow.withdraw(11, s);
        assertEq(alice.balance, before + 1 ether);
    }

    // ─────────── the point check ───────────

    function testFuzz_mulGAddrIsTheAddressOfTG(uint256 t) public view {
        t = bound(t, 1, N - 1);
        assertEq(escrow.mulGAddr(t), vm.addr(t));
    }

    function test_gas() public {
        SwapEscrow.Terms memory s = _terms();
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        uint256 g = gasleft();
        escrow.lock(t);
        emit log_named_uint("lock (stub verifier, no outputs)", g - gasleft());
        bytes memory memo = _claimMemo();
        g = gasleft();
        escrow.claim(11, s, SECRET, memo);
        emit log_named_uint("claim (point check + shield)", g - gasleft());
    }
}
