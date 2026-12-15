// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {FlagVerifier, MockPraxisPool, MockPraxisToken} from "./PoolV2Mocks.sol";

/// Who can be paid out of the txBTC the adapter holds. The old booking design had a hole here (a lapsed booking taken
/// again could settle the old intent out of another intent's txBTC); with payments that name the adapter and the hash
/// of an intent, the same questions are: can a payment be settled with any intent but its own, can one payment pay
/// twice, can a payment that names someone else's address make the adapter shield, and can anyone but the refund address
/// take txBTC out publicly.
contract PraxisAdapterPaymentsTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint64 constant SIZE = 10_000;
    uint256 constant AMOUNT = uint256(SIZE) * UNIT;
    uint256 constant INNER_VICTIM = 0x1234;
    uint256 constant INNER_MALLORY = 0x6666;
    bytes32 constant K_ATTACK = keccak256("lock attacked");
    bytes32 constant K_VICTIM = keccak256("lock victim");

    MockPraxisPool praxis;
    MockPraxisToken txbtc;
    ShieldedPoolV2 pool;
    PraxisAdapter adapter;
    address victim = makeAddr("victim");
    address mallory = makeAddr("mallory");

    function setUp() public {
        praxis = new MockPraxisPool(SIZE);
        txbtc = praxis.token();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        pool = new ShieldedPoolV2(
            IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), cfg
        );
        adapter = new PraxisAdapter(pool, IPraxisPool(address(praxis)), TXBTC);
        praxis.list(K_ATTACK);
        praxis.list(K_VICTIM);
    }

    function _memo() internal pure returns (bytes memory memo) {
        memo = new bytes(1152);
        memo[0] = 0x01;
    }

    function _raw(address to, bytes32 ref, uint256 salt) internal pure returns (bytes memory) {
        return abi.encode(to, ref, salt);
    }

    function _id(address to, bytes32 ref, uint256 salt) internal pure returns (bytes32) {
        return keccak256(abi.encode(keccak256(_raw(to, ref, salt)), uint256(0)));
    }

    /// anyone shows a payment at PraxisPool; it mints to the account the payment names
    function _show(bytes32 k, address to, bytes32 ref, uint256 salt) internal returns (bytes32 id) {
        id = praxis.deposit(k, "", "", SIZE, _raw(to, ref, salt), new bytes32[](0), 0, 0);
        assertEq(id, _id(to, ref, salt));
    }

    /// Mallory's payment names the adapter and her own intent (INNER_MALLORY, no memo); the victim's names the adapter
    /// and the victim's (INNER_VICTIM, a memo). Both are shown by anyone, and both wait in the adapter.
    function _both() internal returns (bytes32 hers, bytes32 his, bytes32 herRef, bytes32 hisRef) {
        herRef = adapter.intentRef(INNER_MALLORY, "", mallory);
        hisRef = adapter.intentRef(INNER_VICTIM, _memo(), victim);
        hers = _show(K_ATTACK, address(adapter), herRef, 1);
        his = _show(K_VICTIM, address(adapter), hisRef, 2);
        assertEq(txbtc.balanceOf(address(adapter)), 2 * AMOUNT, "both payments wait in the adapter");
    }

    function test_aPaymentCannotBeSettledWithAnotherIntent() public {
        (bytes32 hers, bytes32 his,,) = _both();
        // Mallory points the victim's payment at her own note
        vm.startPrank(mallory);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(his, INNER_MALLORY, mallory, "");
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(his, INNER_MALLORY, victim, _memo()); // her note, his refund address and memo
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(his, INNER_VICTIM, mallory, _memo()); // his note, her refund address
        vm.stopPrank();
        assertEq(txbtc.balanceOf(address(adapter)), 2 * AMOUNT, "the victim's txBTC is untouched");

        // each payment pays its own intent, whoever sends the settle
        vm.prank(mallory);
        adapter.settle(hers, INNER_MALLORY, mallory, "");
        vm.prank(mallory);
        adapter.settle(his, INNER_VICTIM, victim, _memo()); // settled for the victim by anyone: the note is the victim's
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), 2 * SIZE);
    }

    function test_aPaymentCannotSettleTwiceOutOfAnotherPaymentsTxBtc() public {
        (bytes32 hers, bytes32 his,,) = _both();
        vm.prank(mallory);
        adapter.settle(hers, INNER_MALLORY, mallory, "");
        // the adapter still holds the victim's txBTC; her payment is done and takes no more of it
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.settle(hers, INNER_MALLORY, mallory, "");
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.Done.selector);
        adapter.withdraw(hers, INNER_MALLORY, keccak256(""), mallory);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT, "the victim's txBTC is untouched");
        adapter.settle(his, INNER_VICTIM, victim, _memo());
        assertEq(txbtc.balanceOf(address(adapter)), 0);
    }

    function test_noOneButTheRefundAddressWithdraws() public {
        (, bytes32 his,,) = _both();
        bytes32 memoHash = keccak256(_memo());
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.NotRefund.selector);
        adapter.withdraw(his, INNER_VICTIM, memoHash, victim);
        // naming herself as the refund address does not match the payment's reference
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.withdraw(his, INNER_VICTIM, memoHash, mallory);
        vm.prank(victim);
        adapter.withdraw(his, INNER_VICTIM, memoHash, victim);
        assertEq(txbtc.balanceOf(victim), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT, "hers is still pending");
    }

    function test_aPaymentThatNamesSomeoneElseIsNotShielded() public {
        // Mallory pays naming herself as the account, with a reference that is the victim's intent: the txBTC is hers
        bytes32 hisRef = adapter.intentRef(INNER_VICTIM, _memo(), victim);
        bytes32 id = _show(K_ATTACK, mallory, hisRef, 7);
        assertEq(txbtc.balanceOf(mallory), AMOUNT);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.settle(id, INNER_VICTIM, victim, _memo());
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        vm.prank(victim);
        adapter.withdraw(id, INNER_VICTIM, keccak256(_memo()), victim);
        // and through the adapter's deposit nothing is shown at all
        bytes memory call_ = abi.encodeCall(
            MockPraxisPool.deposit, (K_VICTIM, "", "", SIZE, _raw(mallory, hisRef, 8), new bytes32[](0), 0, 0)
        );
        vm.expectRevert(PraxisAdapter.NotForThisAdapter.selector);
        adapter.deposit(call_, INNER_VICTIM, victim, _memo());
        assertEq(txbtc.totalSupply(), AMOUNT);
        assertEq(pool.held(TXBTC), 0);
    }

    /// A reference seen on Bitcoin can be copied into another payment, which then pays the intent's owner, never the copier.
    function test_copyingAReferenceOnlyPaysItsOwner() public {
        bytes32 hisRef = adapter.intentRef(INNER_VICTIM, _memo(), victim);
        bytes32 his = _show(K_VICTIM, address(adapter), hisRef, 2);
        bytes32 copy = _show(K_ATTACK, address(adapter), hisRef, 3); // Mallory pays a lock, naming the victim's intent
        assertTrue(his != copy);
        vm.startPrank(mallory);
        vm.expectRevert(PraxisAdapter.BadIntent.selector);
        adapter.settle(copy, INNER_MALLORY, mallory, "");
        vm.expectRevert(PraxisAdapter.NotRefund.selector);
        adapter.withdraw(copy, INNER_VICTIM, keccak256(_memo()), victim);
        vm.stopPrank();
        // both settle into the victim's note, one payment each
        adapter.settle(copy, INNER_VICTIM, victim, _memo());
        adapter.settle(his, INNER_VICTIM, victim, _memo());
        assertEq(pool.held(TXBTC), 2 * SIZE);
        assertEq(txbtc.balanceOf(mallory), 0);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
    }

    function test_aLockTakesOnePaymentAndTheAdapterSettlesIt() public {
        // PraxisPool takes one payment of exactly `size` per lock: the first is shielded for its own intent, a second is refused
        bytes32 hers = adapter.intentRef(INNER_VICTIM, _memo(), victim);
        bytes32 a = _show(K_ATTACK, address(adapter), adapter.intentRef(INNER_MALLORY, "", mallory), 1);
        vm.expectRevert(bytes("AlreadyPaid"));
        praxis.deposit(K_ATTACK, "", "", SIZE, abi.encode(address(adapter), hers, uint256(2)), new bytes32[](0), 0, 0);
        adapter.settle(a, INNER_MALLORY, mallory, "");
        assertEq(pool.held(TXBTC), SIZE);
        // the other lock is its own
        bytes32 b = _show(K_VICTIM, address(adapter), hers, 3);
        adapter.settle(b, INNER_VICTIM, victim, _memo());
        assertEq(pool.held(TXBTC), 2 * SIZE);
        assertEq(txbtc.balanceOf(address(adapter)), 0);
    }
}
