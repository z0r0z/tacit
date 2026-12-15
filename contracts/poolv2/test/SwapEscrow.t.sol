// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {SwapEscrow} from "../src/SwapEscrow.sol";
import {FlagVerifier, MockToken} from "./PoolV2Mocks.sol";

contract SwapEscrowHarness is SwapEscrow {
    constructor(ShieldedPoolV2 p, address admin_) SwapEscrow(p, admin_) {}

    function mulGAddr(uint256 t) external pure returns (address) {
        return _mulGAddr(t);
    }
}

/// SwapEscrow with the pool's stub verifier (proofs: ShieldedPoolV2.t.sol). The adaptor point's address is vm.addr(t),
/// the address of t·G.
contract SwapEscrowTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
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
    address ops = makeAddr("ops");
    address ops2 = makeAddr("ops2");

    function setUp() public {
        hasher = HasherStack.make();
        verifier = new FlagVerifier();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(new MockToken()), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
        escrow = new SwapEscrowHarness(pool, ops);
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
        s.claimInner = pool.R(); // not a field element: no claim note could ever be made
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _terms();
        s.refundInner = pool.R();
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

    /// A lock of zero units could never settle (the pool refuses a zero-unit shield), so it would sit owed forever.
    function test_aZeroUnitLockIsRefused() public {
        SwapEscrow.Terms memory s = _terms();
        s.units = 0;
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        assertEq(t.exit, 0);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        assertFalse(pool.spent(11));
    }

    // ─────────── the degenerate secret ───────────

    /// t = −Gx⁻¹ mod N: with z = 1 the ecrecover input s = t·Gx + 1 is 0, which ecrecover refuses.
    uint256 constant T_STAR = 0xe227784c150eacd9f56a174602ce09f3f9990a79e366aac8ff1986e5f1712043;

    function test_theDegenerateSecretCanBeClaimed() public {
        assertEq(addmod(mulmod(T_STAR, 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798, N), 1, N), 0); // it is the degenerate one
        assertEq(escrow.mulGAddr(T_STAR), vm.addr(T_STAR));
        SwapEscrow.Terms memory s = _terms();
        s.adaptor = vm.addr(T_STAR);
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        vm.prank(alice);
        bytes32 id = escrow.lock(t);
        escrow.claim(11, s, T_STAR, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
    }

    function testFuzz_mulGAddrIsTheCurvePoint(uint256 t) public view {
        t = bound(t, 1, N - 1);
        assertEq(escrow.mulGAddr(t), vm.addr(t));
    }

    // ─────────── the token allowlist (the ops admin) ───────────

    /// Gives alice txBTC in the pool, and the lock terms for it.
    function _txbtcTerms() internal returns (SwapEscrow.Terms memory s) {
        MockToken tok = MockToken(pool.tokenOf(TXBTC));
        tok.mint(alice, 1e30);
        vm.startPrank(alice);
        tok.approve(address(pool), type(uint256).max);
        pool.shield(TXBTC, 2e8, 43, "");
        vm.stopPrank();
        s = _terms();
        s.asset = TXBTC;
    }

    function test_adminStartsAsConstructedAndNativeEthNeedsNoEntry() public {
        assertEq(escrow.admin(), ops);
        assertEq(escrow.pendingAdmin(), address(0));
        // ETH locks with nothing allowed
        _lock(11);
        vm.expectRevert(SwapEscrow.BadAdmin.selector);
        new SwapEscrowHarness(pool, address(0));
    }

    function test_aTokenLocksOnlyOnceTheAdminAllowsIt() public {
        SwapEscrow.Terms memory s = _txbtcTerms();
        address tok = pool.tokenOf(TXBTC);
        ShieldedPoolV2.Transaction memory t = _tx(12, s);
        vm.expectRevert(SwapEscrow.TokenNotAllowed.selector);
        escrow.lock(t);
        assertFalse(pool.spent(12)); // nothing was spent

        vm.expectEmit(address(escrow));
        emit SwapEscrow.TokenAllowed(tok, true);
        vm.prank(ops);
        escrow.setTokenAllowed(tok, true);
        assertTrue(escrow.tokenAllowed(tok));
        bytes32 id = escrow.lock(t);
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Locked));
        assertEq(MockToken(tok).balanceOf(address(escrow)), 1e8 * 1e10);

        // and it pays out like any lock
        escrow.claim(12, s, SECRET, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        assertEq(MockToken(tok).balanceOf(address(escrow)), 0);
    }

    /// Removing a token stops NEW locks only: an open lock still claims, refunds and withdraws.
    function test_removingATokenNeverTouchesAnOpenLock() public {
        SwapEscrow.Terms memory s = _txbtcTerms();
        address tok = pool.tokenOf(TXBTC);
        vm.prank(ops);
        escrow.setTokenAllowed(tok, true);
        bytes32 idA = escrow.lock(_tx(12, s));
        SwapEscrow.Terms memory s2 = _terms(); // a fresh struct: `= s` would alias s in memory
        s2.asset = TXBTC;
        s2.adaptor = vm.addr(SECRET + 1);
        s2.claimInner = 201;
        bytes32 idB = escrow.lock(_tx(13, s2));

        vm.prank(ops);
        escrow.setTokenAllowed(tok, false);
        // new locks are refused
        ShieldedPoolV2.Transaction memory refused = _tx(14, s);
        vm.expectRevert(SwapEscrow.TokenNotAllowed.selector);
        escrow.lock(refused);
        // the open ones still settle: a claim, and a refund after the deadline
        escrow.claim(12, s, SECRET, _claimMemo());
        assertEq(uint8(escrow.stateOf(idA)), uint8(SwapEscrow.State.Done));
        vm.warp(s2.deadline + 1);
        escrow.refund(13, s2, "");
        assertEq(uint8(escrow.stateOf(idB)), uint8(SwapEscrow.State.Done));
        assertEq(MockToken(tok).balanceOf(address(escrow)), 0);
    }

    function test_onlyTheAdminSetsTokens() public {
        address tok = pool.tokenOf(TXBTC);
        vm.prank(stranger);
        vm.expectRevert(SwapEscrow.NotAdmin.selector);
        escrow.setTokenAllowed(tok, true);
        vm.prank(alice);
        vm.expectRevert(SwapEscrow.NotAdmin.selector);
        escrow.proposeAdmin(alice);
        vm.prank(ops);
        vm.expectRevert(SwapEscrow.BadToken.selector); // native ETH is always allowed: no entry
        escrow.setTokenAllowed(address(0), false);
        assertFalse(escrow.tokenAllowed(tok));
    }

    function test_adminHandOverIsTwoStepAndTheOldAdminLosesThePower() public {
        address tok = pool.tokenOf(TXBTC);
        vm.prank(ops);
        escrow.proposeAdmin(ops2);
        assertEq(escrow.pendingAdmin(), ops2);
        assertEq(escrow.admin(), ops); // not yet
        vm.prank(stranger);
        vm.expectRevert(SwapEscrow.NotPendingAdmin.selector);
        escrow.acceptAdmin();
        vm.prank(ops);
        escrow.setTokenAllowed(tok, true); // the old admin still acts until the new one accepts

        vm.expectEmit(address(escrow));
        emit SwapEscrow.AdminChanged(ops2);
        vm.prank(ops2);
        escrow.acceptAdmin();
        assertEq(escrow.admin(), ops2);
        assertEq(escrow.pendingAdmin(), address(0));
        vm.prank(ops);
        vm.expectRevert(SwapEscrow.NotAdmin.selector);
        escrow.setTokenAllowed(tok, false);
        vm.prank(ops2);
        escrow.setTokenAllowed(tok, false);
        // the accepted proposal is spent
        vm.prank(ops2);
        vm.expectRevert(SwapEscrow.NotPendingAdmin.selector);
        escrow.acceptAdmin();
    }

    function test_aProposalCanBeCancelled() public {
        vm.startPrank(ops);
        escrow.proposeAdmin(ops2);
        escrow.proposeAdmin(address(0));
        vm.stopPrank();
        vm.prank(ops2);
        vm.expectRevert(SwapEscrow.NotPendingAdmin.selector);
        escrow.acceptAdmin();
        assertEq(escrow.admin(), ops);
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

    // ─────────── hash locks ───────────

    bytes32 constant PREIMAGE = keccak256("a 32-byte preimage the claimer learns off-chain");

    function _hashTerms() internal view returns (SwapEscrow.Terms memory s) {
        s = _terms();
        s.adaptor = address(0);
        s.hashlock = sha256(abi.encodePacked(PREIMAGE));
    }

    function _lockHash(uint256 nf) internal returns (SwapEscrow.Terms memory s, bytes32 id) {
        s = _hashTerms();
        vm.prank(alice);
        id = escrow.lock(_tx(nf, s));
    }

    function test_hashLockClaimRevealsThePreimageAndPaysTheClaimNote() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lockHash(11);
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Locked));
        vm.expectEmit(address(escrow));
        emit SwapEscrow.ClaimedHash(id, PREIMAGE);
        vm.prank(stranger); // anyone holding p may send it: the funds go to the bound claim note
        escrow.claimHash(11, s, PREIMAGE, _claimMemo());
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        assertEq(address(escrow).balance, 0);
        assertEq(pool.held(ETH), 2e8);
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claimHash(11, s, PREIMAGE, _claimMemo());
    }

    function test_hashLockRefusals() public {
        (SwapEscrow.Terms memory s,) = _lockHash(11);
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claimHash(11, s, bytes32(uint256(PREIMAGE) + 1), _claimMemo());
        vm.expectRevert(SwapEscrow.WrongSecret.selector);
        escrow.claimHash(11, s, bytes32(0), _claimMemo());
        // a hash lock has no point: the point claim path is closed, whatever t is
        vm.expectRevert(SwapEscrow.WrongLockType.selector);
        escrow.claim(11, s, SECRET, _claimMemo());
        vm.warp(s.deadline + 1);
        vm.expectRevert(SwapEscrow.TooLate.selector);
        escrow.claimHash(11, s, PREIMAGE, _claimMemo());
    }

    function test_anAdaptorLockHasNoPreimageClaim() public {
        (SwapEscrow.Terms memory s,) = _lock(11);
        vm.expectRevert(SwapEscrow.WrongLockType.selector);
        escrow.claimHash(11, s, PREIMAGE, _claimMemo());
        // not even the sha256 of the address-shaped key
        vm.expectRevert(SwapEscrow.WrongLockType.selector);
        escrow.claimHash(11, s, bytes32(uint256(uint160(s.adaptor))), _claimMemo());
    }

    function test_aLockNeedsExactlyOneSecretKind() public {
        SwapEscrow.Terms memory s = _hashTerms();
        s.adaptor = vm.addr(SECRET); // both set
        ShieldedPoolV2.Transaction memory t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
        s = _hashTerms();
        s.hashlock = bytes32(0); // neither set
        t = _tx(11, s);
        vm.expectRevert(SwapEscrow.BadTerms.selector);
        escrow.lock(t);
    }

    function test_hashLockRefundAfterTheDeadline() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lockHash(11);
        vm.expectRevert(SwapEscrow.TooSoon.selector);
        escrow.refund(11, s, "");
        vm.warp(s.deadline + 1);
        escrow.refund(11, s, "");
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.Done));
        vm.expectRevert(SwapEscrow.NotLocked.selector);
        escrow.claimHash(11, s, PREIMAGE, _claimMemo());
    }

    function test_hashLockWrongMemoLeavesTheClaimOwed() public {
        (SwapEscrow.Terms memory s, bytes32 id) = _lockHash(11);
        escrow.claimHash(11, s, PREIMAGE, "");
        assertEq(uint8(escrow.stateOf(id)), uint8(SwapEscrow.State.ClaimOwed));
        vm.prank(bob);
        escrow.withdraw(11, s);
        assertEq(bob.balance, 1 ether);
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
