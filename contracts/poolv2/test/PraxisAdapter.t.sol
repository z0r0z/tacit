// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {FlagVerifier, MockToken, MockPraxisPool, MockPraxisToken, MockPraxisLocks} from "./PoolV2Mocks.sol";

/// The shape of the booking PraxisPool that is live on Sepolia: the views the adapter's constructor reads, and no `paymentOf`.
contract BookingPraxisPool {
    uint256 public constant UNIT_SCALE = 1e10;
    address public immutable token;
    uint64 public immutable size;

    constructor(address token_, uint64 size_) {
        token = token_;
        size = size_;
    }
}

/// PraxisAdapter against a PraxisPool stand-in (the pay-first deposit / redeem rules, no Bitcoin: `MockPraxisPool`) and
/// the pool with a stub verifier. A payment names the adapter and the hash of an intent in its OP_RETURN; the stand-in
/// takes the account and reference from `rawTx` as PraxisPool reads them from the transaction.
contract PraxisAdapterTest is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint64 constant SIZE = 10_000;
    uint256 constant AMOUNT = uint256(SIZE) * UNIT;
    uint256 constant INNER = 0x1234;

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockPraxisPool praxis;
    MockPraxisToken txbtc;
    MockPraxisLocks locks;
    ShieldedPoolV2 pool;
    PraxisAdapter adapter;
    address alice = makeAddr("alice");
    address keeper = makeAddr("keeper");
    address relayer = makeAddr("relayer");
    bytes32 constant K1 = keccak256("lock 1");
    bytes32 constant K2 = keccak256("lock 2");
    bytes32 constant K3 = keccak256("lock 3");
    bytes32 constant K4 = keccak256("lock 4");
    bytes32 constant REDEEM_KEY = 0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798;

    function _cfg(address token) internal pure returns (ShieldedPoolV2.AssetConfig[] memory cfg) {
        cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT);
    }

    function setUp() public {
        hasher = HasherStack.make();
        verifier = new FlagVerifier();
        praxis = new MockPraxisPool(SIZE);
        txbtc = praxis.token();
        locks = praxis.locks();
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), _cfg(address(txbtc)));
        adapter = new PraxisAdapter(pool, IPraxisPool(address(praxis)), TXBTC);
        praxis.list(K1);
        praxis.list(K2);
        praxis.list(K3);
        praxis.list(K4);
    }

    function _memo(uint8 fill) internal pure returns (bytes memory m) {
        m = new bytes(1152);
        m[0] = bytes1(fill);
    }

    /// the reference alice's payment carries for her intent (INNER, memo `fill`, refund alice)
    function _ref(uint8 fill) internal view returns (bytes32) {
        return adapter.intentRef(INNER, _memo(fill), alice);
    }

    /// the `rawTx` of a payment: the account and reference it names, and a salt that makes it its own payment
    function _raw(address to, bytes32 ref, uint256 salt) internal pure returns (bytes memory) {
        return abi.encode(to, ref, salt);
    }

    function _depositCall(bytes32 k, uint256 sats, address to, bytes32 ref, uint256 salt) internal pure returns (bytes memory) {
        return abi.encodeCall(
            MockPraxisPool.deposit, (k, "", "", sats, _raw(to, ref, salt), new bytes32[](0), 0, 0)
        );
    }

    /// a payment of `sats` to `k` naming the adapter and alice's intent with memo `fill`
    function _alicePays(bytes32 k, uint256 sats, uint8 fill, uint256 salt) internal view returns (bytes memory) {
        return _depositCall(k, sats, address(adapter), _ref(fill), salt);
    }

    function _id(bytes memory raw) internal pure returns (bytes32) {
        return keccak256(abi.encode(keccak256(raw), uint256(0)));
    }

    function _idOf(address to, bytes32 ref, uint256 salt) internal pure returns (bytes32) {
        return _id(_raw(to, ref, salt));
    }

    /// shows alice's payment through the adapter (shield included)
    function _payAndDeposit(bytes32 k, uint256 salt) internal returns (bytes32 id) {
        id = _idOf(address(adapter), _ref(1), salt);
        vm.prank(keeper);
        assertTrue(adapter.deposit(_alicePays(k, SIZE, 1, salt), INNER, alice, _memo(1)));
    }

    /// shows alice's payment straight at PraxisPool: the adapter is only the account it mints to
    function _payDirect(bytes32 k, uint256 sats, uint8 fill, uint256 salt) internal returns (bytes32 id) {
        id = _idOf(address(adapter), _ref(fill), salt);
        vm.prank(keeper);
        bytes32 got = praxis.deposit(k, "", "", sats, _raw(address(adapter), _ref(fill), salt), new bytes32[](0), 0, 0);
        assertEq(got, id);
    }

    function _redeemTx(bytes32 k, uint256 nf, uint64 fee) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.root = pool.root();
        t.asset = TXBTC;
        t.nf = [nf, uint256(0)];
        t.recipient = address(adapter);
        t.caller = address(adapter);
        t.exit = SIZE;
        t.relayer = fee == 0 ? address(0) : relayer;
        t.fee = fee;
        t.exitData = abi.encode(uint8(2), k, REDEEM_KEY);
    }

    // ─────────── constructor and the interface it was written against ───────────

    function test_constructorChecksTokenAndUnit() public {
        // a pool whose txBTC is another token
        MockToken other = new MockToken();
        ShieldedPoolV2 p2 =
            new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), _cfg(address(other)));
        vm.expectRevert(PraxisAdapter.BadConfig.selector);
        new PraxisAdapter(p2, IPraxisPool(address(praxis)), TXBTC);
        // the right token under another unit
        ShieldedPoolV2.AssetConfig[] memory c = _cfg(address(txbtc));
        c[1].unit = 1e8;
        ShieldedPoolV2 p3 = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), c);
        vm.expectRevert(PraxisAdapter.BadConfig.selector);
        new PraxisAdapter(p3, IPraxisPool(address(praxis)), TXBTC);
        // ETH is not PraxisPool's token
        vm.expectRevert(PraxisAdapter.BadConfig.selector);
        new PraxisAdapter(pool, IPraxisPool(address(praxis)), ETH);
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        new PraxisAdapter(pool, IPraxisPool(address(praxis)), 7);
        // a booking PraxisPool (it has no payment records) is refused
        BookingPraxisPool old = new BookingPraxisPool(address(txbtc), SIZE);
        vm.expectRevert(PraxisAdapter.BadConfig.selector);
        new PraxisAdapter(pool, IPraxisPool(address(old)), TXBTC);

        assertEq(adapter.size(), SIZE);
        assertEq(adapter.amount(), AMOUNT);
        assertEq(adapter.token(), address(txbtc));
    }

    /// The selectors of the real pay-first PraxisPool (praxis/sol/src/PraxisPool.sol), written out: the adapter's
    /// interface and the stand-in must not drift from them.
    function test_theInterfaceIsTheRealPoolsSelectors() public pure {
        assertEq(IPraxisPool.deposit.selector, bytes4(0x197e9c95), "deposit(bytes32,bytes,bytes,uint256,bytes,bytes32[],uint256,uint256)");
        assertEq(IPraxisPool.paymentOf.selector, bytes4(0xf25a0a89), "paymentOf(bytes32)");
        assertEq(IPraxisPool.redeem.selector, bytes4(0xb31597ad), "redeem(bytes32,bytes32)");
        assertEq(IPraxisPool.size.selector, bytes4(0x949d225d), "size()");
        assertEq(IPraxisPool.UNIT_SCALE.selector, bytes4(0xb158e39a), "UNIT_SCALE()");
        assertEq(IPraxisPool.token.selector, bytes4(0xfc0c546a), "token()");
        assertEq(MockPraxisPool.deposit.selector, IPraxisPool.deposit.selector);
    }

    // ─────────── the reference ───────────

    function test_theReferenceIsTheHashOfTheIntent() public view {
        bytes memory memo = _memo(9);
        assertEq(adapter.intentRef(INNER, memo, alice), keccak256(abi.encode(INNER, keccak256(memo), alice)));
        // every part of the intent is in it
        assertTrue(adapter.intentRef(INNER, memo, alice) != adapter.intentRef(INNER + 1, memo, alice));
        assertTrue(adapter.intentRef(INNER, memo, alice) != adapter.intentRef(INNER, _memo(8), alice));
        assertTrue(adapter.intentRef(INNER, memo, alice) != adapter.intentRef(INNER, memo, keeper));
        assertTrue(adapter.intentRef(INNER, "", alice) != adapter.intentRef(INNER, memo, alice));
    }

    // ─────────── deposit and settle ───────────

    function test_depositMintsAndShieldsInOneTransaction() public {
        bytes32 id = _idOf(address(adapter), _ref(1), 1);
        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Settled(id, 0);
        vm.prank(keeper);
        assertTrue(adapter.deposit(_alicePays(K1, SIZE, 1, 1), INNER, alice, _memo(1)));
        assertTrue(adapter.done(id));
        assertEq(pool.held(TXBTC), SIZE);
        assertEq(txbtc.balanceOf(address(pool)), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(txbtc.allowance(address(adapter), address(pool)), 0);
        assertEq(pool.nextIndex(), 2);
        // the leaf is the intent's note
        assertEq(pool.root(), _rootOfOne(hasher.h3(3, TXBTC, SIZE, INNER)));
    }

    /// PraxisPool takes exactly one lockful per payment (a larger or smaller one is refused, and mints nothing), so nothing but `size` is ever shielded.
    function test_aPaymentOfAnotherSizeIsRefused() public {
        bytes memory big = _alicePays(K1, SIZE + 2_500, 1, 1);
        bytes memory small = _alicePays(K1, SIZE - 1, 1, 1);
        bytes memory raw = _raw(address(adapter), _ref(1), 1);
        bytes memory memo = _memo(1);
        vm.prank(keeper);
        vm.expectRevert(bytes("WrongAmount"));
        adapter.deposit(big, INNER, alice, memo);
        vm.expectRevert(bytes("WrongAmount"));
        adapter.deposit(small, INNER, alice, memo);
        vm.expectRevert(bytes("WrongAmount"));
        praxis.deposit(K1, "", "", SIZE + 700, raw, new bytes32[](0), 0, 0);
        assertEq(txbtc.totalSupply(), 0);
        assertEq(praxis.mintedOn(K1), 0);
        // the lock is still open to its one payment of `size`
        _payAndDeposit(K1, 1);
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_depositWithTooLittleGasRevertsInsteadOfLeavingItPending() public {
        bytes memory call_ = _alicePays(K1, SIZE, 1, 1);
        bytes memory memo = _memo(1);
        // a stingy caller (an estimate that stopped at the mint, a third party): the whole call reverts, nothing is minted
        vm.prank(keeper);
        (bool ok, bytes memory ret) =
            address(adapter).call{gas: 700_000}(abi.encodeCall(adapter.deposit, (call_, INNER, alice, memo)));
        assertFalse(ok);
        assertEq(bytes4(ret), PraxisAdapter.LowGas.selector);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(txbtc.totalSupply(), 0);
        // with the gas it shields in the same call
        vm.prank(keeper);
        (ok, ret) = address(adapter).call{gas: 2_500_000}(abi.encodeCall(adapter.deposit, (call_, INNER, alice, memo)));
        assertTrue(ok);
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_aRefusedShieldLeavesThePaymentPending() public {
        // inner is not a field element: the pool refuses the note, the payment stays minted here and pending
        bytes32 ref = adapter.intentRef(R, _memo(1), alice);
        bytes32 id = _idOf(address(adapter), ref, 1);
        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Pending(id);
        vm.prank(keeper);
        assertFalse(adapter.deposit(_depositCall(K1, SIZE, address(adapter), ref, 1), R, alice, _memo(1)));
        assertFalse(adapter.done(id));
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        assertEq(txbtc.allowance(address(adapter), address(pool)), 0);
        vm.expectRevert(ShieldedPoolV2.NotField.selector);
        adapter.settle(id, R, alice, _memo(1));
        // the refund address takes it
        vm.prank(alice);
        adapter.withdraw(id, R, keccak256(_memo(1)), alice);
        assertEq(txbtc.balanceOf(alice), AMOUNT);
    }

    function test_depositRefusesAPaymentThatNamesSomeoneElse() public {
        // a payment minting to alice: the adapter cannot shield it, and the call shows nothing
        bytes memory call_ = _depositCall(K1, SIZE, alice, _ref(1), 1);
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.deposit(call_, INNER, alice, _memo(1));
        assertEq(txbtc.totalSupply(), 0);
        // it is still there to be shown directly
        praxis.deposit(K1, "", "", SIZE, _raw(alice, _ref(1), 1), new bytes32[](0), 0, 0);
        assertEq(txbtc.balanceOf(alice), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
    }

    function test_depositRefusesAnIntentThePaymentDoesNotName() public {
        bytes memory call_ = _alicePays(K1, SIZE, 1, 1);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.deposit(call_, INNER + 1, alice, _memo(1)); // another note
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.deposit(call_, INNER, keeper, _memo(1)); // another refund address
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.deposit(call_, INNER, alice, _memo(2)); // another memo
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.deposit(call_, INNER, alice, ""); // no memo
        assertEq(txbtc.totalSupply(), 0, "nothing was shown, so nothing minted");
        // the right one goes through
        assertTrue(adapter.deposit(call_, INNER, alice, _memo(1)));
    }

    function test_depositSentStraightToPraxisThenSettle() public {
        bytes32 id = _payDirect(K1, SIZE, 1, 1);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        vm.prank(keeper);
        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Settled(id, 0);
        adapter.settle(id, INNER, alice, _memo(1));
        assertTrue(adapter.done(id));
        assertEq(pool.held(TXBTC), SIZE);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(pool.root(), _rootOfOne(hasher.h3(3, TXBTC, SIZE, INNER)));
    }

    function test_aPaymentSettlesOnlyWithItsOwnIntent() public {
        bytes32 id = _payDirect(K1, SIZE, 1, 1);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(id, INNER, alice, _memo(2)); // a wrong memo stays pending
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(id, INNER + 1, alice, _memo(1)); // another note
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(id, INNER, keeper, _memo(1)); // another refund address
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        adapter.settle(id, INNER, alice, _memo(1));
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_aPaymentSettlesOnce() public {
        bytes32 id = _payDirect(K1, SIZE, 1, 1);
        adapter.settle(id, INNER, alice, _memo(1));
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.settle(id, INNER, alice, _memo(1));
        // and not after a deposit either
        bytes32 id2 = _payAndDeposit(K2, 2);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.settle(id2, INNER, alice, _memo(1));
        assertEq(pool.held(TXBTC), 2 * SIZE);
    }

    function test_aPaymentNamingSomeoneElseOrNobodyIsNotSettled() public {
        praxis.deposit(K1, "", "", SIZE, _raw(alice, _ref(1), 1), new bytes32[](0), 0, 0);
        bytes32 hers = _idOf(alice, _ref(1), 1);
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.settle(hers, INNER, alice, _memo(1));
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.settle(keccak256("no such payment"), INNER, alice, _memo(1));
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.withdraw(hers, INNER, keccak256(_memo(1)), alice);
    }

    function test_paymentsToTwoLocksSettleIndependently() public {
        bytes32 a = _payDirect(K1, SIZE, 1, 1);
        bytes32 b = _payDirect(K2, SIZE, 1, 2);
        assertTrue(a != b);
        assertEq(txbtc.balanceOf(address(adapter)), 2 * AMOUNT);
        adapter.settle(b, INNER, alice, _memo(1));
        assertEq(pool.held(TXBTC), SIZE);
        assertFalse(adapter.done(a));
        adapter.settle(a, INNER, alice, _memo(1));
        assertEq(pool.held(TXBTC), 2 * SIZE);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
    }

    /// A lock takes one payment: a second one on it (a second payer, or a second payment) is refused and mints nothing.
    function test_aSecondPaymentToOneLockIsRefused() public {
        _payDirect(K1, SIZE, 1, 1);
        bytes memory raw = _raw(address(adapter), _ref(1), 2);
        vm.expectRevert(bytes("AlreadyPaid"));
        praxis.deposit(K1, "", "", SIZE, raw, new bytes32[](0), 0, 0);
        assertEq(praxis.mintedOn(K1), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
    }

    function test_depositRefusalsBubbleAndMintNothing() public {
        bytes memory small = _alicePays(K1, SIZE - 1, 1, 1);
        vm.expectRevert(bytes("WrongAmount"));
        adapter.deposit(small, INNER, alice, _memo(1));
        assertEq(txbtc.totalSupply(), 0);

        vm.expectRevert(PraxisAdapter.BadCall.selector);
        adapter.deposit(abi.encodeCall(MockPraxisPool.redeem, (K1, REDEEM_KEY)), INNER, alice, _memo(1));
        vm.expectRevert(PraxisAdapter.BadCall.selector);
        adapter.deposit(hex"00", INNER, alice, _memo(1));
        bytes memory unlisted = _alicePays(keccak256("unlisted"), SIZE, 1, 1);
        vm.expectRevert(bytes("NotListed"));
        adapter.deposit(unlisted, INNER, alice, _memo(1));

        bytes memory once = _alicePays(K1, SIZE, 1, 1);
        adapter.deposit(once, INNER, alice, _memo(1));
        vm.expectRevert(bytes("AlreadyShown")); // the same payment cannot be shown twice
        adapter.deposit(once, INNER, alice, _memo(1));
    }

    function test_withdrawGuards() public {
        bytes32 id = _payDirect(K1, SIZE, 1, 1);
        bytes32 memoHash = keccak256(_memo(1));
        vm.prank(keeper);
        vm.expectRevert(PraxisAdapter.NotRefund.selector);
        adapter.withdraw(id, INNER, memoHash, alice);
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.withdraw(id, INNER + 1, memoHash, alice);
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.withdraw(id, INNER, keccak256(_memo(2)), alice);
        // a refund address that is not the intent's: the hash differs
        vm.prank(keeper);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.withdraw(id, INNER, memoHash, keeper);

        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Withdrawn(id, alice);
        vm.prank(alice);
        adapter.withdraw(id, INNER, memoHash, alice);
        assertEq(txbtc.balanceOf(alice), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);

        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.settle(id, INNER, alice, _memo(1));
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.withdraw(id, INNER, memoHash, alice);

        // and a settled one cannot be withdrawn
        bytes32 id2 = _payAndDeposit(K2, 2);
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.withdraw(id2, INNER, memoHash, alice);
    }

    // ─────────── redeem ───────────

    function test_redeemSpendsANoteAndBurnsIt() public {
        _payAndDeposit(K1, 1);
        _payAndDeposit(K2, 2);
        uint256 supply = txbtc.totalSupply();
        ShieldedPoolV2.Transaction memory t = _redeemTx(K1, 77, 500);

        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Redeemed(K1, REDEEM_KEY, 77);
        vm.prank(keeper);
        adapter.redeem(t);

        (address holder,,,, bytes32 key) = locks.locks(K1);
        assertEq(key, REDEEM_KEY);
        assertEq(holder, address(0));
        assertEq(txbtc.totalSupply(), supply - AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(txbtc.balanceOf(relayer), 500 * UNIT);
        assertEq(pool.held(TXBTC), 2 * SIZE - SIZE - 500);
        assertTrue(pool.spent(77));

        vm.expectRevert(ShieldedPoolV2.Spent.selector);
        adapter.redeem(t);
    }

    function test_redeemLeavesPendingTokensAlone() public {
        _payAndDeposit(K1, 1);
        _payAndDeposit(K2, 2);
        // a payment shown straight at PraxisPool: pending here
        bytes32 id = _payDirect(K3, SIZE, 1, 3);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);

        // the redeem burns only what the pool paid
        adapter.redeem(_redeemTx(K1, 77, 0));
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        assertEq(pool.held(TXBTC), SIZE);

        // the pending one settles
        adapter.settle(id, INNER, alice, _memo(1));
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), 2 * SIZE);
    }

    /// PraxisPool takes one payment of exactly `size` per lock, so what it burns on a redeem is one lockful. If a pool ever broke that
    /// rule (`forceMint` stands in for one), PraxisPool would burn everything the lock minted: the adapter's own balance check then
    /// refuses the whole redeem, and the note stays unspent.
    function test_aLockWithMoreMintedThanOneLockRefusesToRedeem() public {
        _payAndDeposit(K1, 1);
        _payAndDeposit(K2, 2);
        // txBTC held here for another payment, which a burn of more than one lockful would eat into
        _payDirect(K3, SIZE, 1, 3);
        praxis.forceMint(K1, address(adapter), AMOUNT);
        assertEq(praxis.mintedOn(K1), 2 * AMOUNT);
        ShieldedPoolV2.Transaction memory t = _redeemTx(K1, 77, 0);
        vm.expectRevert(PraxisAdapter.WrongBurn.selector);
        adapter.redeem(t);
        assertFalse(pool.spent(77));
        assertEq(txbtc.balanceOf(address(adapter)), 2 * AMOUNT, "the pending payments' txBTC is untouched");
    }

    /// A lock nobody paid cannot be redeemed (PraxisPool: NotPaid), whatever the adapter holds.
    function test_aLockNobodyPaidCannotBeRedeemed() public {
        _payAndDeposit(K1, 1);
        _payDirect(K3, SIZE, 1, 3);
        ShieldedPoolV2.Transaction memory t = _redeemTx(K4, 77, 0);
        vm.expectRevert(bytes("NotPaid"));
        adapter.redeem(t);
        assertFalse(pool.spent(77));
    }

    function test_redeemRefusals() public {
        _payAndDeposit(K1, 1);
        _payAndDeposit(K2, 2);
        ShieldedPoolV2.Transaction memory t;

        t = _redeemTx(K1, 77, 0);
        t.recipient = alice;
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.redeem(t);
        t = _redeemTx(K1, 77, 0);
        t.caller = address(0);
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.redeem(t);
        t = _redeemTx(K1, 77, 0);
        t.asset = ETH;
        vm.expectRevert(PraxisAdapter.WrongAsset.selector);
        adapter.redeem(t);
        t = _redeemTx(K1, 77, 0);
        t.exit = SIZE + 1;
        vm.expectRevert(PraxisAdapter.WrongExit.selector);
        adapter.redeem(t);
        t = _redeemTx(K1, 77, 0);
        t.exitData = abi.encode(uint8(1), K1, REDEEM_KEY);
        vm.expectRevert(PraxisAdapter.BadKind.selector);
        adapter.redeem(t);
        t = _redeemTx(K1, 77, 0);
        t.exitData = bytes.concat(t.exitData, hex"00");
        vm.expectRevert(PraxisAdapter.BadKind.selector);
        adapter.redeem(t);

        // only the adapter may submit a transaction that names it as caller
        t = _redeemTx(K1, 77, 0);
        vm.expectRevert(ShieldedPoolV2.NotCaller.selector);
        pool.transact(t);

        // PraxisPool refuses (a lock it never listed): the whole spend reverts, the note stays unspent
        t = _redeemTx(keccak256("unlisted"), 77, 0);
        vm.expectRevert(bytes("NotListed"));
        adapter.redeem(t);
        assertFalse(pool.spent(77));
        // a redeem key of zero: PraxisLocks refuses
        t = _redeemTx(K1, 77, 0);
        t.exitData = abi.encode(uint8(2), K1, bytes32(0));
        vm.expectRevert(bytes("Zero"));
        adapter.redeem(t);
        assertFalse(pool.spent(77));
        // a lock already redeemed
        adapter.redeem(_redeemTx(K1, 78, 0));
        t = _redeemTx(K1, 79, 0);
        vm.expectRevert(bytes("NotPaid"));
        adapter.redeem(t);
        assertFalse(pool.spent(79));
    }

    function test_gas() public {
        uint256 g = gasleft();
        bytes32 first = _payAndDeposit(K2, 1); // the first insert, out of the way
        assertTrue(adapter.done(first));
        bytes32 id = _payDirect(K1, SIZE, 1, 2);
        bytes memory memo = _memo(1);
        vm.prank(keeper);
        g = gasleft();
        adapter.settle(id, INNER, alice, memo);
        emit log_named_uint("settle (approve + shield txBTC + intent)", g - gasleft());
    }

    // ─────────── helpers ───────────

    /// The root of a tree holding (leaf, 0) at index 0.
    function _rootOfOne(uint256 leaf) internal view returns (uint256 node) {
        node = hasher.h2(0, leaf, 0);
        uint256 z = hasher.h2(0, 0, 0);
        for (uint256 l = 1; l < 32; ++l) {
            node = hasher.h2(0, node, z);
            z = hasher.h2(0, z, z);
        }
    }
}
