// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {FlagVerifier, MockPraxisToken, MockPraxisLocks} from "./PoolV2Mocks.sol";

/// PraxisPool's booking rules as in praxis/sol/src/PraxisPool.sol (book :313-323, deposit :328-352), so a booking can
/// lapse and be taken again. `MockPraxisPool` cannot: its `book` refuses any lock ever booked, which is the invariant
/// PraxisAdapter was written against ("a booking never lapses and cannot be changed").
contract LapsingPraxisPool {
    uint256 public constant UNIT_SCALE = 1e10;
    uint256 public constant PAY_WITHIN = 144;
    uint256 public constant CLAIM_GRACE = 432;
    MockPraxisLocks public immutable locks;
    MockPraxisToken public immutable token;
    uint64 public immutable size;
    uint256 public tip = 1000; // the relay's tip height
    mapping(bytes32 => address) public bookedBy;
    mapping(bytes32 => uint256) public bookedAt;

    constructor(uint64 size_) {
        size = size_;
        locks = new MockPraxisLocks();
        token = new MockPraxisToken();
    }

    function list(bytes32 k) external {
        locks.reserve(k);
    }

    function mine(uint256 blocks) external {
        tip += blocks;
    }

    function book(bytes32 k) external {
        (,, address reserver,,) = locks.locks(k);
        require(reserver == address(this), "NotListed");
        if (bookedBy[k] != address(0)) {
            (,,, bytes32 paid,) = locks.locks(k);
            require(paid == 0 && tip > bookedAt[k] + PAY_WITHIN + CLAIM_GRACE, "Taken");
        }
        bookedBy[k] = msg.sender;
        bookedAt[k] = tip;
    }

    /// `height` is the block the payment was mined in (the real one proves it against the relay).
    function deposit(
        bytes32 k,
        bytes calldata,
        bytes calldata,
        uint256 height,
        bytes calldata,
        bytes32[] calldata,
        uint256,
        uint256
    ) external {
        address to = bookedBy[k];
        require(to != address(0), "NotBooked");
        uint256 at = bookedAt[k];
        require(height > at && height <= at + PAY_WITHIN, "NotInWindow");
        locks.claim(k, size);
        token.mint(to, uint256(size) * UNIT_SCALE);
    }

    function redeem(bytes32, bytes32) external pure {}
}

/// A lapsed booking: PraxisAdapter kept an intent open for a lock whose booking lapsed, and `_claimedPending`
/// asked only whether the lock was claimed, not whether the adapter's own booking was the one that claimed it. A booker
/// who took the lapsed lock again and deposited into it could settle the old intent and be paid out of the txBTC the
/// adapter held for another intent. The adapter now keeps the `bookedAt` of each booking and refuses an intent whose
/// booking PraxisPool no longer holds.
contract PraxisAdapterLapseTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint64 constant SIZE = 10_000;
    uint256 constant AMOUNT = uint256(SIZE) * UNIT;
    uint256 constant INNER_VICTIM = 0x1234;
    uint256 constant INNER_MALLORY = 0x6666;
    bytes32 constant K_ATTACK = keccak256("lock attacked");
    bytes32 constant K_VICTIM = keccak256("lock victim");

    LapsingPraxisPool praxis;
    MockPraxisToken txbtc;
    ShieldedPoolV2 pool;
    PraxisAdapter adapter;
    address victim = makeAddr("victim");
    address mallory = makeAddr("mallory");

    function setUp() public {
        praxis = new LapsingPraxisPool(SIZE);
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

    function _depositCall(bytes32 k) internal view returns (bytes memory) {
        // a payment mined 10 blocks after the booking
        return abi.encodeCall(
            LapsingPraxisPool.deposit, (k, "", "", praxis.bookedAt(k) + 10, "", new bytes32[](0), 0, 0)
        );
    }

    function _memo() internal pure returns (bytes memory memo) {
        memo = new bytes(1152);
        memo[0] = 0x01;
    }

    /// Mallory books a lock through the adapter, lets it lapse, takes it again directly and deposits into it herself;
    /// the victim's txBTC then waits in the adapter for their settle. Returns the state at that point.
    function _attackSetup() internal {
        vm.prank(mallory);
        adapter.book(K_ATTACK, INNER_MALLORY, mallory, "");
        praxis.mine(577); // tip passes bookedAt + PAY_WITHIN + CLAIM_GRACE

        vm.prank(victim);
        adapter.book(K_VICTIM, INNER_VICTIM, victim, _memo());

        vm.startPrank(mallory);
        praxis.book(K_ATTACK);
        (bool ok,) = address(praxis).call(_depositCall(K_ATTACK));
        assertTrue(ok, "mallory's own deposit");
        vm.stopPrank();
        assertEq(txbtc.balanceOf(mallory), AMOUNT, "she holds the txBTC her own payment minted");

        // once the victim's payment matured anyone may show it to PraxisPool; the txBTC mints to the adapter
        vm.prank(mallory);
        (ok,) = address(praxis).call(_depositCall(K_VICTIM));
        assertTrue(ok, "the victim's deposit, shown by anyone");
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT, "the victim's txBTC sits in the adapter");
    }

    function test_aLapsedIntentCannotSettleOutOfAnotherIntentsTxBtc() public {
        _attackSetup();
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.Lapsed.selector);
        adapter.settle(K_ATTACK, "");
        assertEq(txbtc.balanceOf(address(adapter)), AMOUNT, "the victim's txBTC is untouched");

        // and the victim still gets their note
        vm.prank(victim);
        adapter.settle(K_VICTIM, _memo());
        assertEq(txbtc.balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), SIZE);
    }

    function test_aLapsedIntentCannotWithdraw() public {
        _attackSetup();
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.Lapsed.selector);
        adapter.withdraw(K_ATTACK);
        vm.prank(victim);
        adapter.withdraw(K_VICTIM);
        assertEq(txbtc.balanceOf(victim), AMOUNT);
    }

    function test_aLapsedIntentCannotDepositThroughTheAdapter() public {
        _attackSetup();
        bytes memory call_ = _depositCall(K_ATTACK); // read before the prank: it takes the next external call
        vm.prank(mallory);
        vm.expectRevert(PraxisAdapter.Lapsed.selector);
        adapter.deposit(call_, "");
    }

    function test_theAdapterCanTakeALapsedLockAgain() public {
        vm.prank(mallory);
        adapter.book(K_ATTACK, INNER_MALLORY, mallory, "");
        praxis.mine(577);
        vm.prank(victim);
        adapter.book(K_ATTACK, INNER_VICTIM, victim, _memo()); // the new booking replaces the intent
        (uint256 inner,, address refund,) = adapter.intentOf(K_ATTACK);
        assertEq(inner, INNER_VICTIM);
        assertEq(refund, victim);
        assertEq(adapter.bookedAtOf(K_ATTACK), praxis.bookedAt(K_ATTACK));
        vm.prank(victim);
        assertTrue(adapter.deposit(_depositCall(K_ATTACK), _memo()));
        assertEq(pool.held(TXBTC), SIZE);
    }
}
