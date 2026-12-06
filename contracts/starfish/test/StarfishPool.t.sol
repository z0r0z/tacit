// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {StarfishPool, IStarfishVerifier} from "../src/StarfishPool.sol";
import {StarfishBoxes, StarfishBox} from "../src/StarfishBoxes.sol";
import {StarfishPoolFactory} from "../src/StarfishPoolFactory.sol";

/// Stands in for the hash-based verifier: accepts or refuses, and keeps the last proof it saw.
contract MockVerifier is IStarfishVerifier {
    bool public accept = true;
    bytes public lastProof;

    function set(bool a) external {
        accept = a;
    }

    function verify(bytes calldata proof, bytes32[11] calldata) external view returns (bool) {
        proof;
        return accept;
    }
}

contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public skim; // fee-on-transfer, in basis points

    function setSkim(uint256 bps) external {
        skim = bps;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        _move(msg.sender, to, a);
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        _move(f, to, a);
        return true;
    }

    function _move(address f, address to, uint256 a) internal {
        balanceOf[f] -= a;
        balanceOf[to] += a - (a * skim) / 10_000;
    }
}

/// Stands in for a confidential-pool exit recipe's escrow: it receives the exited funds and calls the pool's deposit.
contract ExitEscrow {
    function depositInto(StarfishPool pool, bytes32[11] calldata pi, int256 ext, bytes calldata m0, bytes calldata m1) external payable {
        pool.transact{value: msg.value}(hex"01", pi, address(0), ext, address(0), 0, m0, m1);
    }
}

abstract contract Base is Test {
    address gov = address(0x60F);

    function _vs(address v) internal pure returns (address[] memory a) {
        a = new address[](1);
        a[0] = v;
    }
}

contract StarfishPoolTest is Base {
    bytes32 constant EMPTY = bytes32(uint256(0xe0));
    MockVerifier verifier;
    StarfishPool eth;
    MockToken tac;
    StarfishPool tacPool;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address relayer = address(0x5E1A);

    function setUp() public {
        verifier = new MockVerifier();
        eth = new StarfishPool(_vs(address(verifier)), gov, address(0), EMPTY);
        tac = new MockToken();
        tacPool = new StarfishPool(_vs(address(verifier)), gov, address(tac), EMPTY);
        vm.deal(alice, 100 ether);
    }

    // ── helpers ──

    function _ext(StarfishPool p, address recipient, int256 ext, address rel, uint256 fee, bytes memory m0, bytes memory m1)
        internal
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(block.chainid, address(p), recipient, ext, rel, fee, keccak256(m0), keccak256(m1)));
    }

    /// Public inputs for a transact on `p`: spending nf0/nf1 (0 = none) against the head, inserting leaves l0/l1 (0 = none).
    function _pi(StarfishPool p, bytes32 nf0, bytes32 nf1, bytes32 l0, bytes32 l1, address recipient, int256 ext, address rel, uint256 fee)
        internal
        view
        returns (bytes32[11] memory pi)
    {
        (bytes32 r, uint256 n) = p.head();
        pi[0] = r;
        pi[1] = r;
        pi[2] = keccak256(abi.encode(r, l0, l1)); // any new root: the relation, not the pool, proves it
        pi[3] = bytes32(n);
        pi[4] = bytes32(uint256(ext - int256(fee)));
        pi[5] = _ext(p, recipient, ext, rel, fee, "", "");
        pi[6] = p.ASSET_ID();
        pi[7] = nf0;
        pi[8] = nf1;
        pi[9] = l0;
        pi[10] = l1;
    }

    function _deposit(address from, uint256 amt, bytes32 l0) internal {
        bytes32[11] memory pi = _pi(eth, 0, 0, l0, 0, address(0), int256(amt), address(0), 0);
        vm.prank(from);
        eth.transact{value: amt}(hex"01", pi, address(0), int256(amt), address(0), 0, "", "");
    }

    // ── ETH pool ──

    function test_depositInsertsAndHoldsEth() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        assertEq(address(eth).balance, 1 ether);
        assertEq(eth.nextIndex(), 2);
        assertTrue(eth.root() != EMPTY);
        assertTrue(eth.everKnownRoot(EMPTY));
    }

    function test_withdrawPaysRecipientAndRelayer() public {
        _deposit(alice, 2 ether, bytes32(uint256(1)));
        int256 ext = -1 ether;
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, bytes32(uint256(2)), 0, bob, ext, relayer, 0.01 ether);
        eth.transact(hex"01", pi, bob, ext, relayer, 0.01 ether, "", "");
        assertEq(bob.balance, 1 ether);
        assertEq(relayer.balance, 0.01 ether);
        assertEq(address(eth).balance, 0.99 ether);
        assertTrue(eth.nullified(bytes32(uint256(7))));
    }

    function test_transferMovesNothingOut() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), bytes32(uint256(8)), bytes32(uint256(2)), bytes32(uint256(3)), address(0), 0, address(0), 0);
        eth.transact(hex"01", pi, address(0), 0, address(0), 0, "", "");
        assertEq(address(eth).balance, 1 ether);
        assertEq(eth.nextIndex(), 4);
    }

    function test_doubleSpendRefused() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, 0, 0, bob, -0.5 ether, address(0), 0);
        eth.transact(hex"01", pi, bob, -0.5 ether, address(0), 0, "", "");
        vm.expectRevert(StarfishPool.AlreadyNullified.selector);
        eth.transact(hex"01", pi, bob, -0.5 ether, address(0), 0, "", "");
    }

    function test_sameNullifierTwiceInOneTxRefused() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), bytes32(uint256(7)), 0, 0, bob, -0.5 ether, address(0), 0);
        vm.expectRevert(StarfishPool.AlreadyNullified.selector);
        eth.transact(hex"01", pi, bob, -0.5 ether, address(0), 0, "", "");
    }

    function test_staleHeadRefusedForInsert() public {
        bytes32[11] memory pi = _pi(eth, 0, 0, bytes32(uint256(1)), 0, address(0), 1 ether, address(0), 0);
        _deposit(alice, 1 ether, bytes32(uint256(9))); // the head moves
        vm.prank(alice);
        vm.expectRevert(StarfishPool.StaleRoot.selector);
        eth.transact{value: 1 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
    }

    function test_unknownMembershipRootRefused() public {
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, 0, 0, bob, -1, address(0), 0);
        pi[0] = bytes32(uint256(123));
        vm.expectRevert(StarfishPool.UnknownMembershipRoot.selector);
        eth.transact(hex"01", pi, bob, -1, address(0), 0, "", "");
    }

    function test_extDataBindsRecipient() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, 0, 0, bob, -1 ether, address(0), 0);
        vm.expectRevert(StarfishPool.BadProof.selector);
        eth.transact(hex"01", pi, address(0xBAD), -1 ether, address(0), 0, "", ""); // a copied proof sent elsewhere
    }

    function test_publicAmountBindsExtAndFee() public {
        _deposit(alice, 1 ether, bytes32(uint256(1)));
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, 0, 0, bob, -1 ether, relayer, 0.1 ether);
        pi[4] = bytes32(uint256(int256(-1 ether))); // claims no fee was taken
        vm.expectRevert(StarfishPool.BadProof.selector);
        eth.transact(hex"01", pi, bob, -1 ether, relayer, 0.1 ether, "", "");
    }

    function test_wrongAssetRefused() public {
        bytes32[11] memory pi = _pi(eth, 0, 0, bytes32(uint256(1)), 0, address(0), 1 ether, address(0), 0);
        pi[6] = tacPool.ASSET_ID(); // a proof for the TAC pool
        vm.prank(alice);
        vm.expectRevert(StarfishPool.WrongAsset.selector);
        eth.transact{value: 1 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
    }

    function test_verifierRefusalRefused() public {
        verifier.set(false);
        bytes32[11] memory pi = _pi(eth, 0, 0, bytes32(uint256(1)), 0, address(0), 1 ether, address(0), 0);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.BadProof.selector);
        eth.transact{value: 1 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
    }

    function test_ethValueMustMatch() public {
        bytes32[11] memory pi = _pi(eth, 0, 0, bytes32(uint256(1)), 0, address(0), 1 ether, address(0), 0);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.EthValueMismatch.selector);
        eth.transact{value: 0.5 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
    }

    function test_valueRangeEnforced() public {
        int256 big = int256(1 << 120);
        bytes32[11] memory pi = _pi(eth, bytes32(uint256(7)), 0, 0, 0, bob, -big, address(0), 0);
        vm.expectRevert(StarfishPool.ValueOutOfRange.selector);
        eth.transact(hex"01", pi, bob, -big, address(0), 0, "", "");
    }

    function test_constructorRefusesZeroRootAndCodelessVerifier() public {
        vm.expectRevert(StarfishPool.ZeroRoot.selector);
        new StarfishPool(_vs(address(verifier)), gov, address(0), bytes32(0));
        vm.expectRevert(StarfishPool.NotAContract.selector);
        new StarfishPool(_vs(address(0x1234)), gov, address(0), EMPTY);
    }

    // ── ERC-20 pool (TAC) ──

    function test_tokenDepositAndWithdraw() public {
        tac.mint(alice, 100e18);
        vm.prank(alice);
        tac.approve(address(tacPool), 10e18);
        bytes32[11] memory pi = _pi(tacPool, 0, 0, bytes32(uint256(1)), 0, address(0), 10e18, address(0), 0);
        vm.prank(alice);
        tacPool.transact(hex"01", pi, address(0), 10e18, address(0), 0, "", "");
        assertEq(tac.balanceOf(address(tacPool)), 10e18);

        bytes32[11] memory pw = _pi(tacPool, bytes32(uint256(7)), 0, 0, 0, bob, -4e18, relayer, 1e18);
        tacPool.transact(hex"01", pw, bob, -4e18, relayer, 1e18, "", "");
        assertEq(tac.balanceOf(bob), 4e18);
        assertEq(tac.balanceOf(relayer), 1e18);
        assertEq(tac.balanceOf(address(tacPool)), 5e18);
    }

    function test_tokenPoolRefusesEth() public {
        bytes32[11] memory pi = _pi(tacPool, 0, 0, bytes32(uint256(1)), 0, address(0), 1e18, address(0), 0);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.EthNotAccepted.selector);
        tacPool.transact{value: 1}(hex"01", pi, address(0), 1e18, address(0), 0, "", "");
    }

    function test_feeOnTransferTokenRefused() public {
        tac.setSkim(100);
        tac.mint(alice, 10e18);
        vm.prank(alice);
        tac.approve(address(tacPool), 10e18);
        bytes32[11] memory pi = _pi(tacPool, 0, 0, bytes32(uint256(1)), 0, address(0), 10e18, address(0), 0);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.FeeOnTransferAsset.selector);
        tacPool.transact(hex"01", pi, address(0), 10e18, address(0), 0, "", "");
    }

    // ── ways in ──

    /// A confidential-pool exit recipe's escrow deposits straight into the pool in the same transaction.
    function test_exitEscrowDepositsDirectly() public {
        ExitEscrow escrow = new ExitEscrow();
        bytes32[11] memory pi = _pi(eth, 0, 0, bytes32(uint256(1)), 0, address(0), 3 ether, address(0), 0);
        vm.deal(address(escrow), 0);
        escrow.depositInto{value: 3 ether}(eth, pi, 3 ether, "", "");
        assertEq(address(eth).balance, 3 ether);
    }
}

contract StarfishBoxesTest is Base {
    bytes32 constant EMPTY = bytes32(uint256(0xe0));
    MockVerifier verifier;
    StarfishPool eth;
    StarfishBoxes boxes;
    MockToken tac;
    StarfishPool tacPool;
    StarfishBoxes tacBoxes;
    address refund = address(0xF00D);
    address relayer = address(0x5E1A);

    function setUp() public {
        verifier = new MockVerifier();
        eth = new StarfishPool(_vs(address(verifier)), gov, address(0), EMPTY);
        boxes = new StarfishBoxes(address(eth));
        tac = new MockToken();
        tacPool = new StarfishPool(_vs(address(verifier)), gov, address(tac), EMPTY);
        tacBoxes = new StarfishBoxes(address(tacPool));
    }

    function _intent(uint256 amt) internal view returns (StarfishBoxes.DepositIntent memory) {
        return StarfishBoxes.DepositIntent({
            amount: amt,
            outLeaf0: bytes32(uint256(0x11)),
            outLeaf1: 0,
            memo0Hash: keccak256(hex"aa"),
            memo1Hash: keccak256(""),
            refund: refund,
            deadline: uint64(block.timestamp + 1 days)
        });
    }

    function _tx(StarfishPool p, StarfishBoxes.DepositIntent memory it, uint256 fee) internal view returns (StarfishBoxes.Tx memory t) {
        (bytes32 r, uint256 n) = p.head();
        int256 ext = int256(it.amount);
        t.proof = hex"01";
        t.publicInputs[0] = r;
        t.publicInputs[1] = r;
        t.publicInputs[2] = keccak256(abi.encode(r, it.outLeaf0));
        t.publicInputs[3] = bytes32(n);
        t.publicInputs[4] = bytes32(uint256(ext - int256(fee)));
        t.publicInputs[5] = keccak256(abi.encode(block.chainid, address(p), address(0), ext, relayer, fee, keccak256(hex"aa"), keccak256("")));
        t.publicInputs[6] = p.ASSET_ID();
        t.publicInputs[9] = it.outLeaf0;
        t.publicInputs[10] = it.outLeaf1;
        t.extAmount = ext;
        t.relayer = relayer;
        t.fee = fee;
        t.memo0 = hex"aa";
        t.memo1 = "";
    }

    /// A Tornado withdrawal (or any plain payment) to the box address, then completion by anyone.
    function test_paidThenCompletedIntoPool() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        address box = boxes.boxOf(it);
        vm.deal(address(this), 1 ether);
        (bool ok,) = box.call{value: 1 ether}(""); // the box does not exist yet: a plain payment to its address
        assertTrue(ok);
        assertEq(box.code.length, 0);
        vm.prank(address(0xC0FFEE)); // any completer
        boxes.complete(it, _tx(eth, it, 0.001 ether));
        assertEq(address(eth).balance, 1 ether - 0.001 ether);
        assertEq(relayer.balance, 0.001 ether);
        assertEq(eth.nextIndex(), 2);
        assertEq(box.balance, 0);
    }

    function test_completeRefusesAnotherLeaf() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        vm.deal(boxes.boxOf(it), 1 ether);
        StarfishBoxes.Tx memory t = _tx(eth, it, 0);
        t.publicInputs[9] = bytes32(uint256(0xBAD)); // a deposit to someone else's note
        vm.expectRevert(StarfishBoxes.BadIntent.selector);
        boxes.complete(it, t);
    }

    function test_completeRefusesAnotherAmount() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        vm.deal(boxes.boxOf(it), 1 ether);
        StarfishBoxes.Tx memory t = _tx(eth, it, 0);
        t.extAmount = 0.5 ether;
        vm.expectRevert(StarfishBoxes.BadIntent.selector);
        boxes.complete(it, t);
    }

    function test_completeFailsWhenUnderpaid() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        vm.deal(boxes.boxOf(it), 0.4 ether);
        StarfishBoxes.Tx memory t = _tx(eth, it, 0);
        vm.expectRevert();
        boxes.complete(it, t);
    }

    function test_reclaimOnlyAfterDeadline() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        address box = boxes.boxOf(it);
        vm.deal(box, 1 ether);
        vm.expectRevert(StarfishBoxes.TooEarly.selector);
        boxes.reclaim(it, address(0));
        vm.warp(it.deadline + 1);
        boxes.reclaim(it, address(0));
        assertEq(refund.balance, 1 ether);
    }

    function test_latePaymentToDeployedBoxIsReclaimable() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        address box = boxes.boxOf(it);
        vm.deal(box, 1 ether);
        boxes.complete(it, _tx(eth, it, 0));
        assertTrue(box.code.length != 0);
        vm.deal(address(this), 0.2 ether);
        (bool ok,) = box.call{value: 0.2 ether}(""); // paid again after completion
        assertTrue(ok);
        vm.warp(it.deadline + 1);
        boxes.reclaim(it, address(0));
        assertEq(refund.balance, 0.2 ether);
    }

    function test_tokenBoxCompletes() public {
        StarfishBoxes.DepositIntent memory it = _intent(5e18);
        tac.mint(tacBoxes.boxOf(it), 5e18); // a TAC transfer to the box address
        tacBoxes.complete(it, _tx(tacPool, it, 0));
        assertEq(tac.balanceOf(address(tacPool)), 5e18);
        assertEq(tac.allowance(address(tacBoxes), address(tacPool)), 0);
    }

    function test_wrongTokenSentByMistakeComesBack() public {
        StarfishBoxes.DepositIntent memory it = _intent(1 ether);
        address box = boxes.boxOf(it);
        tac.mint(box, 7e18); // TAC sent to the ETH pool's box
        vm.warp(it.deadline + 1);
        boxes.reclaim(it, address(tac));
        assertEq(tac.balanceOf(refund), 7e18);
    }

    function test_factoryOpensOnePoolPerAsset() public {
        StarfishPoolFactory f = new StarfishPoolFactory(_vs(address(verifier)), gov, EMPTY);
        address want = f.poolOf(address(tac));
        (address pool, address bx) = f.create(address(tac));
        assertEq(pool, want);
        assertEq(bx, f.boxesOf(address(tac)));
        assertEq(StarfishPool(pool).ASSET(), address(tac));
        assertEq(address(StarfishBoxes(bx).POOL()), pool);
        vm.expectRevert(StarfishPoolFactory.Exists.selector);
        f.create(address(tac));
    }
}

contract StarfishGovernanceTest is Base {
    bytes32 constant EMPTY = bytes32(uint256(0xe0));
    MockVerifier va;
    MockVerifier vb;
    StarfishPool pool;
    address alice = address(0xA11CE);
    address bob = address(0xB0B);

    function setUp() public {
        va = new MockVerifier();
        vb = new MockVerifier();
        address[] memory set = new address[](2);
        set[0] = address(va);
        set[1] = address(vb);
        pool = new StarfishPool(set, gov, address(0), EMPTY);
        vm.deal(alice, 10 ether);
    }

    function _pi(bytes32 nf0, bytes32 l0, address recipient, int256 ext) internal view returns (bytes32[11] memory pi) {
        (bytes32 r, uint256 n) = pool.head();
        pi[0] = r;
        pi[1] = r;
        pi[2] = keccak256(abi.encode(r, l0));
        pi[3] = bytes32(n);
        pi[4] = bytes32(uint256(ext));
        pi[5] = keccak256(abi.encode(block.chainid, address(pool), recipient, ext, address(0), uint256(0), keccak256(""), keccak256("")));
        pi[6] = pool.ASSET_ID();
        pi[7] = nf0;
        pi[9] = l0;
    }

    function _deposit(uint256 amt, bytes32 l0) internal {
        bytes32[11] memory pi = _pi(0, l0, address(0), int256(amt));
        vm.prank(alice);
        pool.transact{value: amt}(hex"01", pi, address(0), int256(amt), address(0), 0, "", "");
    }

    function test_startsOnTheFirstVerifier() public view {
        assertEq(pool.verifier(), address(va));
        assertEq(pool.VERIFIER_COUNT(), 2);
        assertEq(pool.verifierAt(1), address(vb));
    }

    function test_onlyGovernanceSwitches() public {
        vm.expectRevert(StarfishPool.NotGovernance.selector);
        pool.setVerifier(1);
        vm.prank(gov);
        pool.setVerifier(1);
        assertEq(pool.verifier(), address(vb));
    }

    function test_switchIsBoundToTheFixedSet() public {
        vm.prank(gov);
        vm.expectRevert(StarfishPool.BadVerifierIndex.selector);
        pool.setVerifier(2); // there is no third verifier, and no way to add one
    }

    function test_liveVerifierDecides() public {
        va.set(false); // the first verifier refuses everything
        bytes32[11] memory pi = _pi(0, bytes32(uint256(1)), address(0), 1 ether);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.BadProof.selector);
        pool.transact{value: 1 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
        vm.prank(gov);
        pool.setVerifier(1);
        vm.prank(alice);
        pool.transact{value: 1 ether}(hex"01", pi, address(0), 1 ether, address(0), 0, "", "");
        assertEq(address(pool).balance, 1 ether);
    }

    function test_disabledVerifierNeverReturns() public {
        vm.startPrank(gov);
        vm.expectRevert(StarfishPool.BadVerifierIndex.selector);
        pool.disableVerifier(0); // the live one: switch away first
        pool.setVerifier(1);
        pool.disableVerifier(0);
        vm.expectRevert(StarfishPool.BadVerifierIndex.selector);
        pool.setVerifier(0);
        vm.stopPrank();
        assertEq(pool.disabled(), 1);
    }

    function test_retireStopsDepositsNotWithdrawals() public {
        _deposit(2 ether, bytes32(uint256(1)));
        address next = address(new MockVerifier()); // any contract stands in for the successor
        vm.expectRevert(StarfishPool.NotGovernance.selector);
        pool.retire(next);
        vm.prank(gov);
        pool.retire(next);
        assertEq(pool.successor(), next);

        bytes32[11] memory dep = _pi(0, bytes32(uint256(2)), address(0), 1 ether);
        vm.prank(alice);
        vm.expectRevert(StarfishPool.Retired_.selector);
        pool.transact{value: 1 ether}(hex"01", dep, address(0), 1 ether, address(0), 0, "", "");

        bytes32[11] memory wd = _pi(bytes32(uint256(7)), 0, bob, -2 ether);
        pool.transact(hex"01", wd, bob, -2 ether, address(0), 0, "", "");
        assertEq(bob.balance, 2 ether);

        vm.prank(gov);
        vm.expectRevert(StarfishPool.Retired_.selector);
        pool.retire(next); // once only
    }

    function test_noGovernanceMeansFixedForever() public {
        StarfishPool fixedPool = new StarfishPool(_vs(address(va)), address(0), address(0), EMPTY);
        vm.expectRevert(StarfishPool.NotGovernance.selector);
        fixedPool.setVerifier(0);
        vm.prank(address(0));
        vm.expectRevert(StarfishPool.NotGovernance.selector);
        fixedPool.retire(address(va));
    }

    function test_badVerifierSetsRefused() public {
        address[] memory none = new address[](0);
        vm.expectRevert(StarfishPool.BadVerifierSet.selector);
        new StarfishPool(none, gov, address(0), EMPTY);
        address[] memory five = new address[](5);
        for (uint256 i; i < 5; ++i) five[i] = address(va);
        vm.expectRevert(StarfishPool.BadVerifierSet.selector);
        new StarfishPool(five, gov, address(0), EMPTY);
    }
}
