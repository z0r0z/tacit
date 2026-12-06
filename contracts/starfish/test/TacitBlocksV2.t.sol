// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2, IBlockVerifier, ITurns} from "../src/TacitBlocksV2.sol";

contract BlockVerifierStub is IBlockVerifier {
    bool public accept = true;

    function set(bool a) external {
        accept = a;
    }

    function verify(bytes calldata, bytes calldata) external view returns (bool) {
        return accept;
    }
}

contract TurnsStub is ITurns {
    address public lead;

    function setLead(address l) external {
        lead = l;
    }

    function turn() external view returns (address) {
        return lead;
    }
}

contract TokenV2 {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

contract TacitBlocksV2Test is Test {
    bytes32 constant EMPTY_ROOT = bytes32(uint256(0xe0));
    bytes32 constant NF_ROOT = bytes32(uint256(0xf0));
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    uint256 constant UNIT = 1e10;
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address succ;

    BlockVerifierStub v0;
    BlockVerifierStub v1;
    BlockVerifierStub v2;
    TurnsStub turns;
    TokenV2 tac;
    TacitBlocksV2 chain;
    bytes32 TAC;
    bytes32 ETH;

    function setUp() public {
        vm.warp(1_800_000_000);
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        v2 = new BlockVerifierStub();
        turns = new TurnsStub();
        tac = new TokenV2();
        address[] memory set = new address[](3);
        set[0] = address(v0);
        set[1] = address(v1);
        set[2] = address(v2);
        chain = new TacitBlocksV2(set, 2, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), EMPTY_ROOT, NF_ROOT);
        TAC = chain.TAC_ASSET();
        ETH = chain.ETH_ASSET();
        succ = address(new BlockVerifierStub()); // any contract stands in for a successor
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
    }

    // ── block building ──

    struct Blk {
        bytes deposits;
        bytes exits;
        bytes totals;
        bytes migrations;
        bytes migrationTotals;
        uint256 pool;
        uint256 shares;
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    function _words(Blk memory b) internal view returns (bytes memory) {
        bytes32[19] memory w;
        w[0] = chain.state();
        w[1] = keccak256(abi.encode(w[0], "next"));
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode(w[2], "next"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, b.deposits.length / 160, b.deposits);
        w[8] = _lh(5, b.exits.length / 96, b.exits);
        w[9] = SPEND_VK;
        w[10] = bytes32(uint256(chain.queued()));
        w[11] = chain.queueHash(chain.queued());
        w[12] = _lh(10, b.totals.length / 64, b.totals);
        w[14] = bytes32(block.timestamp);
        w[16] = _lh(8, b.migrations.length / 84, b.migrations);
        w[17] = _lh(9, b.migrationTotals.length / 96, b.migrationTotals);
        w[18] = bytes32((b.pool << 64) | b.shares);
        return abi.encode(w);
    }

    function _lists(Blk memory b) internal pure returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
        l.totals = b.totals;
        l.migrations = b.migrations;
        l.migrationTotals = b.migrationTotals;
    }

    function _two() internal pure returns (bytes[] memory proofs, uint8[] memory which) {
        proofs = new bytes[](2);
        proofs[0] = hex"01";
        proofs[1] = hex"02";
        which = new uint8[](2);
        which[0] = 0;
        which[1] = 1;
    }

    function _land(Blk memory b) internal {
        (bytes[] memory proofs, uint8[] memory which) = _two();
        chain.land(_words(b), proofs, which, _lists(b));
    }

    function _dep(bytes32 asset, uint256 sh, uint256 amt, bytes32 commit) internal pure returns (bytes memory) {
        return abi.encode(asset, sh, commit, bytes32(uint256(0xb0d)), amt);
    }

    function _depositEth(uint256 amt, bytes32 commit) internal {
        vm.prank(alice);
        chain.deposit{value: amt * UNIT}(ETH, 0, amt, commit, bytes32(uint256(0xb0d)), alice);
    }

    function _depositTac(uint256 sh, uint256 amt, bytes32 commit) internal {
        vm.startPrank(alice);
        tac.approve(address(chain), amt * UNIT);
        chain.deposit(TAC, sh, amt, commit, bytes32(uint256(0xb0d)), alice);
        vm.stopPrank();
    }

    /// One block taking in 5 ETH units of 1e10 wei... (5e8 units = 5 ETH) and 1,000 TAC (1e11 units, buying as many shares).
    function _seed() internal {
        _depositEth(5e8, bytes32(uint256(1)));
        _depositTac(1e11, 1e11, bytes32(uint256(2)));
        Blk memory b;
        b.deposits = bytes.concat(_dep(ETH, 0, 5e8, bytes32(uint256(1))), _dep(TAC, 1e11, 1e11, bytes32(uint256(2))));
        b.totals = abi.encode(ETH, uint256(5e8));
        b.pool = 1e11;
        b.shares = 1e11;
        _land(b);
    }

    // ── tests ──

    function test_genesis() public view {
        assertEq(chain.noteRoot(), EMPTY_ROOT);
        assertTrue(chain.state() != bytes32(0));
        assertEq(chain.QUORUM(), 2);
        assertEq(chain.VERIFIER_COUNT(), 3);
        (address t,, bool listed) = chain.assets(TAC);
        assertEq(t, address(tac));
        assertTrue(listed);
        (address e,, bool ethListed) = chain.assets(ETH);
        assertEq(e, address(0));
        assertTrue(ethListed);
    }

    function test_landTakesInEthAndTac() public {
        _seed();
        assertEq(chain.height(), 1);
        assertEq(chain.inChain(ETH), 5e8);
        assertEq(chain.inChain(TAC), 1e11);
        assertEq(chain.pool(), 1e11);
        assertEq(address(chain).balance, 5 ether);
        assertEq(tac.balanceOf(address(chain)), 1e11 * UNIT);
        assertTrue(chain.knownRoot(chain.noteRoot()));
    }

    function test_quorumNeedsTwoDistinctEnabledVerifiers() public {
        _depositEth(1e8, bytes32(uint256(1)));
        Blk memory b;
        b.deposits = _dep(ETH, 0, 1e8, bytes32(uint256(1)));
        b.totals = abi.encode(ETH, uint256(1e8));
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);

        bytes[] memory one = new bytes[](1);
        one[0] = hex"01";
        uint8[] memory w1 = new uint8[](1);
        vm.expectRevert(TacitBlocksV2.NoQuorum.selector);
        chain.land(words, one, w1, l);

        (bytes[] memory proofs, uint8[] memory which) = _two();
        which[1] = 0; // the same verifier twice
        vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
        chain.land(words, proofs, which, l);

        which[1] = 1;
        v1.set(false); // one of the two refuses
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, uint256(1)));
        chain.land(words, proofs, which, l);

        which[1] = 2; // a different second verifier
        chain.land(words, proofs, which, l);
        assertEq(chain.height(), 1);
    }

    function test_disabledVerifierDoesNotCount() public {
        vm.prank(gov);
        chain.disableVerifier(1);
        _depositEth(1e8, bytes32(uint256(1)));
        Blk memory b;
        b.deposits = _dep(ETH, 0, 1e8, bytes32(uint256(1)));
        b.totals = abi.encode(ETH, uint256(1e8));
        (bytes[] memory proofs, uint8[] memory which) = _two();
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
        chain.land(words, proofs, which, l);
        which[1] = 2;
        chain.land(words, proofs, which, l);
    }

    function test_governanceCannotBreakTheQuorum() public {
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.disableVerifier(0);
        vm.startPrank(gov);
        chain.disableVerifier(0);
        vm.expectRevert(TacitBlocksV2.NoQuorum.selector); // a second would leave one, under the quorum of two
        chain.disableVerifier(1);
        vm.expectRevert(TacitBlocksV2.BadVerifierIndex.selector);
        chain.disableVerifier(0);
        vm.stopPrank();
    }

    function test_exitsCreditAndWithdrawPays() public {
        _seed();
        Blk memory b;
        b.exits = bytes.concat(abi.encode(ETH, uint256(2e8), uint256(uint160(bob))), abi.encode(TAC, uint256(4e10), uint256(uint160(bob))));
        b.totals = abi.encode(ETH, uint256(3e8));
        b.pool = 1e11 - 4e10;
        b.shares = 1e11 - 4e10;
        _land(b);
        assertEq(chain.owed(ETH, bob), 2 ether);
        assertEq(chain.owed(TAC, bob), 4e10 * UNIT);
        chain.withdraw(ETH, bob);
        chain.withdraw(TAC, bob);
        assertEq(bob.balance, 2 ether);
        assertEq(tac.balanceOf(bob), 4e10 * UNIT);
        assertEq(chain.owed(ETH, bob), 0);
    }

    function test_exitBeyondAnAssetsEscrowRefused() public {
        _seed();
        Blk memory b;
        b.exits = abi.encode(ETH, uint256(6e8), uint256(uint160(bob))); // more ETH than its notes hold
        b.totals = abi.encode(ETH, uint256(0));
        b.pool = 1e11;
        b.shares = 1e11;
        (bytes[] memory proofs, uint8[] memory which) = _two();
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, proofs, which, l);
    }

    function test_totalsMustMatchAndCoverEveryMovedAsset() public {
        _depositEth(1e8, bytes32(uint256(1)));
        Blk memory b;
        b.deposits = _dep(ETH, 0, 1e8, bytes32(uint256(1)));
        (bytes[] memory proofs, uint8[] memory which) = _two();
        // missing: the block moved ETH but lists no total for it
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(10)));
        chain.land(words, proofs, which, l);
        // wrong: a total the contract does not hold
        b.totals = abi.encode(ETH, uint256(2e8));
        words = _words(b);
        l = _lists(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, proofs, which, l);
    }

    function test_tacPoolMustMatch() public {
        _depositTac(1e9, 1e9, bytes32(uint256(2)));
        Blk memory b;
        b.deposits = _dep(TAC, 1e9, 1e9, bytes32(uint256(2)));
        b.pool = 2e9; // claims more TAC than came in
        b.shares = 1e9;
        (bytes[] memory proofs, uint8[] memory which) = _two();
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, proofs, which, l);
    }

    function test_migrationOutCreditsTheSuccessor() public {
        _seed();
        Blk memory b;
        bytes32 item = bytes32(uint256(0x17e));
        b.migrations = abi.encodePacked(succ, ETH, item);
        b.migrationTotals = abi.encode(uint256(uint160(succ)), ETH, uint256(1e8));
        b.totals = abi.encode(ETH, uint256(4e8));
        b.pool = 1e11;
        b.shares = 1e11;
        _land(b);
        assertEq(chain.migrated(2, succ, ETH), 1e8);
        assertEq(chain.owed(ETH, succ), 1 ether);
        assertEq(chain.migrationsOf(2), _lh(8, 1, abi.encodePacked(succ, ETH, item)));
        chain.withdraw(ETH, succ);
        assertEq(succ.balance, 1 ether);
    }

    function test_reclaimPaysTheRefundAddress() public {
        address escrow = address(0xE5C);
        vm.deal(escrow, 1 ether);
        vm.prank(escrow); // an exit escrow deposits for alice
        chain.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(9)), bytes32(uint256(0xb0d)), alice);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(9)), bytes32(uint256(0xb0d)));
        vm.warp(block.timestamp + 7 days);
        uint256 before = alice.balance;
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(9)), bytes32(uint256(0xb0d)));
        assertEq(alice.balance - before, 1 ether);
    }

    function test_onlyTacBuysShares() public {
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: 1 ether}(ETH, 5, 1e8, bytes32(uint256(1)), 0, alice);
        vm.startPrank(alice);
        tac.approve(address(chain), 1e18);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit(TAC, 0, 1e8, bytes32(uint256(1)), 0, alice);
        vm.stopPrank();
    }

    function test_unlistedAssetRefusedUntilListed() public {
        TokenV2 usd = new TokenV2();
        bytes32 USD = chain.assetOf(address(usd));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.NotListed.selector, USD));
        chain.deposit(USD, 0, 1, bytes32(uint256(1)), 0, alice);
        vm.prank(gov);
        chain.listAsset(address(usd), 1);
        usd.mint(alice, 10);
        vm.startPrank(alice);
        usd.approve(address(chain), 10);
        chain.deposit(USD, 0, 10, bytes32(uint256(1)), 0, alice);
        vm.stopPrank();
        assertEq(usd.balanceOf(address(chain)), 10);
    }

    function test_retireStopsDepositsOnly() public {
        _seed();
        vm.prank(gov);
        chain.retire(succ);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(3)), 0, alice);
        Blk memory b; // exits still land
        b.exits = abi.encode(ETH, uint256(1e8), uint256(uint160(bob)));
        b.totals = abi.encode(ETH, uint256(4e8));
        b.pool = 1e11;
        b.shares = 1e11;
        _land(b);
        assertEq(chain.owed(ETH, bob), 1 ether);
    }

    function test_forcedDepositOnlyByItsRefundAddress() public {
        _depositEth(1e8, bytes32(uint256(7)));
        bytes memory payload = abi.encodePacked(
            bytes32(0), ETH, uint8(1), uint64(0), uint64(1e8), bytes32(uint256(7)), bytes32(uint256(0xb0d)), hex"c0ffee"
        );
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
        chain.force(payload);
        vm.prank(alice);
        chain.force(payload);
        assertEq(chain.queued(), 1);
        (,, uint56 forced) = chain.pending(keccak256(abi.encode(ETH, uint256(0), bytes32(uint256(7)), bytes32(uint256(0xb0d)), uint256(1e8))));
        assertEq(forced, 1);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector); // cannot reclaim while its entry is ahead
        vm.warp(block.timestamp + 8 days);
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(7)), bytes32(uint256(0xb0d)));
    }

    function test_notOnTopRefused() public {
        Blk memory b;
        bytes memory words = _words(b);
        bytes32[19] memory w = abi.decode(words, (bytes32[19]));
        w[0] = bytes32(uint256(0xdead));
        (bytes[] memory proofs, uint8[] memory which) = _two();
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        chain.land(abi.encode(w), proofs, which, _lists(b));
    }

    function test_leaderOnlyWithinTheWindow() public {
        turns.setLead(alice);
        Blk memory b;
        (bytes[] memory proofs, uint8[] memory which) = _two();
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, proofs, which, l);
        vm.warp(block.timestamp + 601); // the window has passed: anyone may land
        b = Blk("", "", "", "", "", 0, 0);
        words = _words(b);
        vm.prank(bob);
        chain.land(words, proofs, which, l);
        assertEq(chain.height(), 1);
    }
}
