// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {FlagVerifier, MockToken, MockPraxisPool, MockPraxisToken, MockPraxisLocks} from "./PoolV2Mocks.sol";

/// PraxisAdapter against a PraxisPool stand-in (same book / deposit / redeem rules, no Bitcoin) and the pool with a
/// stub verifier. The real PraxisPool, relay and a real proof: PraxisAdapterFork.t.sol.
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
        // txBTC: room for two locks at deploy, one more each week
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

    function _depositCall(bytes32 k, uint256 sats) internal pure returns (bytes memory) {
        return abi.encodeCall(MockPraxisPool.deposit, (k, "", "", sats, "", new bytes32[](0), 0, 0));
    }

    function _book(bytes32 k, uint8 memoFill) internal {
        vm.prank(alice);
        adapter.book(k, INNER, alice, _memo(memoFill));
    }

    function _bookAndDeposit(bytes32 k) internal returns (bool) {
        _book(k, 1);
        vm.prank(keeper);
        return adapter.deposit(_depositCall(k, SIZE), _memo(1));
    }

    function _done(bytes32 k) internal view returns (bool done) {
        (,,, done) = adapter.intentOf(k);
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

    // ─────────── constructor ───────────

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

        assertEq(adapter.size(), SIZE);
        assertEq(adapter.amount(), AMOUNT);
        assertEq(adapter.token(), address(txbtc));
        assertEq(address(adapter.locks()), address(locks));
    }

    // ─────────── book ───────────

    function test_bookRecordsTheIntent() public {
        bytes memory memo = _memo(9);
        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Booked(K1, alice, INNER, memo);
        vm.prank(alice);
        adapter.book(K1, INNER, alice, memo);
        assertEq(praxis.bookedBy(K1), address(adapter));
        (uint256 inner, bytes32 memoHash, address refund, bool done) = adapter.intentOf(K1);
        assertEq(inner, INNER);
        assertEq(memoHash, keccak256(memo));
        assertEq(refund, alice);
        assertFalse(done);

        // an empty memo is allowed
        adapter.book(K2, INNER, alice, "");
        (, memoHash,,) = adapter.intentOf(K2);
        assertEq(memoHash, keccak256(""));
    }

    function test_bookRefusals() public {
        _book(K1, 1);
        vm.expectRevert(bytes("Taken")); // a booking never changes, through the adapter or not
        adapter.book(K1, 7, keeper, "");
        vm.expectRevert(bytes("NotListed"));
        adapter.book(keccak256("unlisted"), INNER, alice, "");
        vm.expectRevert(PraxisAdapter.Zero.selector);
        adapter.book(K2, INNER, address(0), "");
        vm.expectRevert(PraxisAdapter.NotField.selector);
        adapter.book(K2, R, alice, "");
        vm.expectRevert(PraxisAdapter.BadMemo.selector);
        adapter.book(K2, INNER, alice, new bytes(1151));
        // booked straight at PraxisPool: the adapter has no intent for it
        vm.prank(keeper);
        praxis.book(K3);
        vm.expectRevert(PraxisAdapter.NoIntent.selector);
        adapter.deposit(_depositCall(K3, SIZE), "");
    }

    // ─────────── deposit and settle ───────────

    function test_depositMintsAndShieldsInOneTransaction() public {
        _book(K1, 1);
        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Settled(K1, 0);
        vm.prank(keeper);
        assertTrue(adapter.deposit(_depositCall(K1, SIZE), _memo(1)));
        assertTrue(_done(K1));
        assertEq(pool.held(TXBTC), SIZE);
        assertEq(txbtc.balanceOf(address(pool)), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(txbtc.allowance(address(adapter), address(pool)), 0);
        assertEq(pool.nextIndex(), 2);
        // the leaf is the intent's note
        assertEq(pool.root(), _rootOfOne(hasher.h3(3, TXBTC, SIZE, INNER)));
    }

    function test_depositWithTooLittleGasRevertsInsteadOfLeavingItPending() public {
        _book(K1, 1);
        bytes memory call_ = _depositCall(K1, SIZE);
        bytes memory memo = _memo(1);
        // a stingy caller (an estimate that stopped at the mint, a third party): the whole call reverts, nothing is minted
        vm.prank(keeper);
        (bool ok, bytes memory ret) = address(adapter).call{gas: 700_000}(abi.encodeCall(adapter.deposit, (call_, memo)));
        assertFalse(ok);
        assertEq(bytes4(ret), PraxisAdapter.LowGas.selector);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertFalse(_done(K1));
        // with the gas it shields in the same call
        vm.prank(keeper);
        (ok, ret) = address(adapter).call{gas: 2_500_000}(abi.encodeCall(adapter.deposit, (call_, memo)));
        assertTrue(ok);
        assertTrue(_done(K1));
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_aWrongMemoNeedsNoGasFloor() public {
        _book(K1, 1);
        // the memo does not match: nothing is tried, so there is nothing to run out of gas in; it stays pending as before
        vm.prank(keeper);
        (bool ok, bytes memory ret) = address(adapter).call{gas: 700_000}(abi.encodeCall(adapter.deposit, (_depositCall(K1, SIZE), _memo(2))));
        assertTrue(ok);
        assertFalse(abi.decode(ret, (bool)));
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
    }

    function test_wrongMemoLeavesItPending() public {
        _book(K1, 1);
        vm.prank(keeper);
        assertFalse(adapter.deposit(_depositCall(K1, SIZE), _memo(2)));
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        vm.expectRevert(PraxisAdapter.BadMemo.selector);
        adapter.settle(K1, _memo(2));
        adapter.settle(K1, _memo(1));
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_depositSentStraightToPraxisThenSettle() public {
        _book(K1, 0);
        // anyone may send PraxisPool's deposit; it mints to the adapter, which booked the lock
        vm.prank(keeper);
        praxis.deposit(K1, "", "", SIZE, "", new bytes32[](0), 0, 0);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        vm.prank(keeper);
        adapter.settle(K1, _memo(0));
        assertTrue(_done(K1));
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_depositRefusalsBubbleAndMintNothing() public {
        _book(K1, 1);
        vm.expectRevert(bytes("TooSmall"));
        adapter.deposit(_depositCall(K1, SIZE - 1), _memo(1));
        assertEq(txbtc.totalSupply(), 0);
        (,,, bytes32 claimed,) = locks.locks(K1);
        assertEq(claimed, 0);

        vm.expectRevert(PraxisAdapter.BadCall.selector);
        adapter.deposit(abi.encodeCall(MockPraxisPool.redeem, (K1, REDEEM_KEY)), _memo(1));
        vm.expectRevert(PraxisAdapter.BadCall.selector);
        adapter.deposit(hex"00", _memo(1));
        vm.expectRevert(PraxisAdapter.NoIntent.selector);
        adapter.deposit(_depositCall(K2, SIZE), _memo(1));

        adapter.deposit(_depositCall(K1, SIZE), _memo(1));
        vm.expectRevert(bytes("AlreadyClaimed"));
        adapter.deposit(_depositCall(K1, SIZE), _memo(1));
    }

    function test_settleAndWithdrawGuards() public {
        vm.expectRevert(PraxisAdapter.NoIntent.selector);
        adapter.settle(K1, "");
        _book(K1, 1);
        vm.expectRevert(PraxisAdapter.NotClaimed.selector);
        adapter.settle(K1, _memo(1));
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.NotClaimed.selector);
        adapter.withdraw(K1);

        praxis.deposit(K1, "", "", SIZE, "", new bytes32[](0), 0, 0);
        vm.prank(keeper);
        vm.expectRevert(PraxisAdapter.NotRefund.selector);
        adapter.withdraw(K1);

        vm.expectEmit(address(adapter));
        emit PraxisAdapter.Withdrawn(K1, alice);
        vm.prank(alice);
        adapter.withdraw(K1);
        assertEq(txbtc.balanceOf(alice), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);

        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.settle(K1, _memo(1));
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.withdraw(K1);

        // and a settled one cannot be withdrawn
        assertTrue(_bookAndDeposit(K2));
        vm.prank(alice);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.withdraw(K2);
    }

    // ─────────── redeem ───────────

    function test_redeemSpendsANoteAndBurnsIt() public {
        assertTrue(_bookAndDeposit(K1));
        assertTrue(_bookAndDeposit(K2));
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
        assertTrue(_bookAndDeposit(K1));
        assertTrue(_bookAndDeposit(K2));
        _book(K3, 1);
        assertFalse(adapter.deposit(_depositCall(K3, SIZE), _memo(2))); // a wrong memo: pending
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);

        // the redeem burns only what the pool paid
        adapter.redeem(_redeemTx(K1, 77, 0));
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT);
        assertEq(pool.held(TXBTC), SIZE);

        // the pending one settles with the right memo
        adapter.settle(K3, _memo(1));
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), 2 * SIZE);
    }

    function test_redeemRefusals() public {
        assertTrue(_bookAndDeposit(K1));
        assertTrue(_bookAndDeposit(K2));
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
        vm.expectRevert(bytes("NotHolder"));
        adapter.redeem(t);
        assertFalse(pool.spent(79));
    }

    function test_gas() public {
        uint256 g = gasleft();
        _book(K1, 1);
        emit log_named_uint("book (PraxisPool.book + intent, 1,152-byte memo in the event)", g - gasleft());
        assertTrue(_bookAndDeposit(K2)); // the first insert, out of the way
        praxis.deposit(K1, "", "", SIZE, "", new bytes32[](0), 0, 0);
        bytes memory memo = _memo(1);
        vm.prank(keeper);
        g = gasleft();
        adapter.settle(K1, memo);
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
