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
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    uint256 constant UNIT = 1e10;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address carol = address(0xCA401);

    BlockVerifierStub v0;
    BlockVerifierStub v1;
    TurnsStub turns;
    TokenV2 tac;
    TacitBlocksV2 chain;

    function setUp() public {
        vm.warp(1_800_000_000);
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        turns = new TurnsStub();
        tac = new TokenV2();
        chain = _deploy(type(uint256).max, type(uint256).max);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
    }

    function _deploy(uint256 ethCap, uint256 tacCap) internal returns (TacitBlocksV2) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), EMPTY_ROOT, ethCap, tacCap);
    }

    // ── block building ──

    struct Blk {
        bytes deposits;
        bytes exits;
        uint256 pool;
        uint256 shares;
        uint256 ethFees;
        address feeTo;
        uint256 time; // 0: the current block's
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    function _words(Blk memory b) internal view returns (bytes memory) {
        bytes32[14] memory w;
        w[0] = chain.state();
        w[1] = keccak256(abi.encode(w[0], "next"));
        w[2] = chain.noteRoot();
        w[3] = keccak256(abi.encode(w[2], "next"));
        w[4] = _lh(1, 0, "");
        w[5] = _lh(2, 0, "");
        w[6] = _lh(3, 0, "");
        w[7] = _lh(4, b.deposits.length / 128, b.deposits);
        w[8] = _lh(5, b.exits.length / 96, b.exits);
        w[9] = SPEND_VK;
        w[10] = bytes32(uint256(chain.queued()));
        w[11] = chain.queueHash(chain.queued());
        w[12] = bytes32((uint256(uint160(b.feeTo)) << 64) | (b.time == 0 ? block.timestamp : b.time));
        w[13] = bytes32((b.ethFees << 128) | (b.pool << 64) | b.shares);
        return abi.encode(w);
    }

    function _lists(Blk memory b) internal pure returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
    }

    function _proofs() internal pure returns (bytes[] memory proofs) {
        proofs = new bytes[](2);
        proofs[0] = hex"01";
        proofs[1] = hex"02";
    }

    function _land(Blk memory b) internal {
        chain.land(_words(b), _proofs(), _lists(b));
    }

    function _dep(bytes32 asset, uint256 sh, uint256 amt, bytes32 body) internal pure returns (bytes memory) {
        return abi.encode(asset, sh, body, amt);
    }

    function _depositEth(uint256 amt, bytes32 body) internal {
        vm.prank(alice);
        chain.deposit{value: amt * UNIT}(ETH, 0, amt, body, alice);
    }

    function _depositTac(uint256 sh, uint256 amt, bytes32 body) internal {
        vm.startPrank(alice);
        tac.approve(address(chain), amt * UNIT);
        chain.deposit(TAC, sh, amt, body, alice);
        vm.stopPrank();
    }

    /// One block taking in 5 ETH (5e8 units of 1e10 wei) and 1,000 TAC (1e11 units, buying as many shares).
    function _seed() internal {
        _depositEth(5e8, bytes32(uint256(1)));
        _depositTac(1e11, 1e11, bytes32(uint256(2)));
        Blk memory b;
        b.deposits = bytes.concat(_dep(ETH, 0, 5e8, bytes32(uint256(1))), _dep(TAC, 1e11, 1e11, bytes32(uint256(2))));
        b.pool = 1e11;
        b.shares = 1e11;
        _land(b);
    }

    // ── tests ──

    function test_genesis() public view {
        assertEq(chain.noteRoot(), EMPTY_ROOT);
        assertTrue(chain.state() != bytes32(0));
        assertEq(chain.VERIFIER_COUNT(), 2);
        assertEq(chain.ETH_ASSET(), ETH);
        assertEq(chain.TAC_ASSET(), TAC);
        assertEq(chain.TAC(), address(tac));
    }

    function test_landTakesInEthAndTac() public {
        _seed();
        assertEq(chain.height(), 1);
        assertEq(chain.inChain(ETH), 5e8);
        assertEq(chain.inChain(TAC), 1e11);
        assertEq(chain.pool(), 1e11);
        assertEq(address(chain).balance, 5 ether);
        assertEq(tac.balanceOf(address(chain)), 1e11 * UNIT);
    }

    function test_everyVerifierMustAccept() public {
        Blk memory b;
        bytes memory words = _words(b);
        v1.set(false);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, 1));
        chain.land(words, _proofs(), _lists(b));
        v1.set(true);
        v0.set(false);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, 0));
        chain.land(words, _proofs(), _lists(b));
        v0.set(true);
        bytes[] memory one = new bytes[](1);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadProof.selector, 1));
        chain.land(words, one, _lists(b));
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.height(), 1);
    }

    function test_droppingTheSecondVerifierTakesNoticeThenLeavesTheFirst() public {
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.scheduleDrop(1);
        vm.prank(gov);
        chain.scheduleDrop(1);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.drop();
        vm.warp(block.timestamp + 7 days);
        chain.drop(); // anyone may make it once due
        assertEq(chain.disabled(), 2);
        // the dropped verifier no longer decides; the last one cannot go
        v1.set(false);
        Blk memory b;
        _land(b);
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.BadVerifierSet.selector);
        chain.scheduleDrop(0);
    }

    function test_theFirstVerifierDropsOnlyWhenTheChainIsStuck() public {
        // explicit times: under via_ir a second read of block.timestamp after vm.warp can be stale
        uint256 t = block.timestamp;
        vm.prank(gov);
        chain.scheduleDrop(0);
        vm.warp(t + 7 days - 1);
        Blk memory b;
        _land(b); // the chain works: a block lands, and the scheduled drop of the first verifier lapses
        vm.warp(t + 7 days);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.drop();
        // months later a week's stall does not bring it back (an outside review: a drop once armed fired after any stall)
        vm.warp(t + 90 days);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.drop();
        // stuck, scheduled afresh: it takes effect after its notice
        vm.prank(gov);
        chain.scheduleDrop(0);
        vm.warp(t + 97 days);
        chain.drop();
        assertEq(chain.disabled(), 1);
        // a cancelled drop never happens
        TacitBlocksV2 other = _deploy(type(uint256).max, type(uint256).max);
        vm.startPrank(gov);
        other.scheduleDrop(1);
        other.cancelDrop();
        vm.stopPrank();
        vm.warp(t + 130 days);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        other.drop();
    }

    function test_tacSwitchMovesTheChainToAFullyBackedNewTac() public {
        uint256 t = block.timestamp;
        _seed(); // 1,000 TAC in notes
        _depositTac(1e8, 1e8, bytes32(uint256(5))); // 1 TAC still pending
        uint256 held = tac.balanceOf(address(chain));
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.switchTac();
        vm.prank(gov);
        chain.switchTac();
        TokenV2 next = TokenV2(chain.tacToken());
        assertTrue(address(next) != address(tac));
        assertEq(next.balanceOf(address(chain)), held, "the new TAC is backed by every old TAC held");
        // an exit pays the new TAC; the old TAC stays locked
        Blk memory b;
        b.exits = abi.encode(TAC, uint256(5e10), uint256(uint160(bob)));
        b.pool = 5e10;
        b.shares = 5e10;
        _land(b);
        chain.withdraw(TAC, bob);
        assertEq(next.balanceOf(bob), 5e10 * UNIT);
        assertEq(tac.balanceOf(address(chain)), held, "the old TAC never leaves");
        // a deposit pending at the switch comes back in the new TAC
        vm.warp(t + 7 days);
        chain.reclaim(TAC, 1e8, 1e8, bytes32(uint256(5)));
        assertEq(next.balanceOf(alice), 1e8 * UNIT);
        // deposits now take the new TAC
        vm.startPrank(bob);
        next.approve(address(chain), 1e8 * UNIT);
        chain.deposit(TAC, 1e8, 1e8, bytes32(uint256(6)), bob);
        vm.stopPrank();
        assertEq(next.balanceOf(bob), 5e10 * UNIT - 1e8 * UNIT);
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.Switched.selector);
        chain.switchTac();
    }

    function test_exitsCreditAndWithdrawPays() public {
        _seed();
        Blk memory b;
        b.exits = bytes.concat(abi.encode(ETH, uint256(1e8), uint256(uint160(bob))), abi.encode(TAC, uint256(5e10), uint256(uint160(bob))));
        b.pool = 1e11 - 5e10;
        b.shares = 5e10;
        _land(b);
        assertEq(chain.owed(ETH, bob), 1 ether);
        assertEq(chain.owed(TAC, bob), 5e10 * UNIT);
        chain.withdraw(ETH, bob);
        chain.withdraw(TAC, bob);
        assertEq(bob.balance, 1 ether);
        assertEq(tac.balanceOf(bob), 5e10 * UNIT);
        assertEq(chain.owed(ETH, bob), 0);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(3))));
        chain.withdraw(bytes32(uint256(3)), bob);
    }

    function test_exitBeyondAnAssetsEscrowRefused() public {
        _seed();
        Blk memory b;
        b.exits = abi.encode(ETH, uint256(5e8 + 1), uint256(uint160(bob)));
        b.pool = 1e11;
        b.shares = 1e11;
        bytes memory words = _words(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    function test_ethFeesAreOwedToWhoeverLands() public {
        _seed();
        Blk memory b;
        b.pool = 1e11;
        b.shares = 1e11;
        b.ethFees = 3e5;
        bytes memory words = _words(b);
        vm.prank(bob);
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.owed(ETH, bob), 3e5 * UNIT, "the lander's fee");
        assertEq(chain.inChain(ETH), 5e8 - 3e5, "out of the ETH behind the notes");
        assertEq(chain.pool(), 1e11, "the holders' pool does not move for it");
        chain.withdraw(ETH, bob);
        assertEq(bob.balance, 3e5 * UNIT);
    }

    function test_ethFeesBeyondTheEscrowRefused() public {
        _seed();
        Blk memory b;
        b.pool = 1e11;
        b.shares = 1e11;
        b.ethFees = 5e8 + 1;
        bytes memory words = _words(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), _lists(b));
        b.ethFees = 1 << 64; // past the fee's eight bytes
        words = _words(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    function test_tacPoolMustMatch() public {
        _seed();
        Blk memory b;
        b.pool = 1e11 + 1;
        b.shares = 1e11;
        bytes memory words = _words(b);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    function test_reclaimPaysTheRefundAddress() public {
        address escrow = address(0xE5C);
        vm.deal(escrow, 1 ether);
        vm.prank(escrow); // an exit escrow deposits for alice
        chain.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(9)), alice);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(9)));
        vm.warp(block.timestamp + 7 days);
        uint256 before = alice.balance;
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(9)));
        assertEq(alice.balance - before, 1 ether);
    }

    function test_onlyTacBuysSharesAndOnlyEthAndTacComeIn() public {
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: 1 ether}(ETH, 5, 1e8, bytes32(uint256(1)), alice);
        vm.startPrank(alice);
        tac.approve(address(chain), 1e18);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit(TAC, 0, 1e8, bytes32(uint256(1)), alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(3))));
        chain.deposit(bytes32(uint256(3)), 0, 1e8, bytes32(uint256(1)), alice);
        vm.stopPrank();
    }

    function test_capsRefuseDepositsOver() public {
        chain = _deploy(1 ether, 100e18);
        _depositEth(1e8, bytes32(uint256(1))); // 1 ETH: up to the cap
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit{value: UNIT}(ETH, 0, 1, bytes32(uint256(2)), alice);
        _depositTac(1e10, 1e10, bytes32(uint256(3))); // 100 TAC
        vm.startPrank(alice);
        tac.approve(address(chain), UNIT);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(TAC, 1, 1, bytes32(uint256(4)), alice);
        vm.stopPrank();
    }

    function test_retireStopsDepositsOnly() public {
        _seed();
        address succ = address(new BlockVerifierStub()); // any contract stands in for a successor
        vm.prank(gov);
        chain.retire(succ);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(3)), alice);
        Blk memory b; // exits still land
        b.exits = abi.encode(ETH, uint256(1e8), uint256(uint160(bob)));
        b.pool = 1e11;
        b.shares = 1e11;
        _land(b);
        assertEq(chain.owed(ETH, bob), 1 ether);
    }

    function test_forcedDepositOnlyByItsRefundAddress() public {
        _depositEth(1e8, bytes32(uint256(7)));
        bytes memory payload = abi.encodePacked(bytes32(0), ETH, uint8(1), uint64(0), uint64(1e8), bytes32(uint256(7)), hex"c0ffee");
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
        chain.force(payload);
        vm.prank(alice);
        chain.force(payload);
        assertEq(chain.queued(), 1);
        (,, uint56 forced) = chain.pending(keccak256(abi.encode(ETH, uint256(0), bytes32(uint256(7)), uint256(1e8))));
        assertEq(forced, 1);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector); // cannot reclaim while its entry is ahead
        vm.warp(block.timestamp + 8 days);
        chain.reclaim(ETH, 0, 1e8, bytes32(uint256(7)));
    }

    function test_notOnTopRefused() public {
        Blk memory b;
        bytes32[14] memory w = abi.decode(_words(b), (bytes32[14]));
        w[0] = bytes32(uint256(0xdead));
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        w = abi.decode(_words(b), (bytes32[14]));
        w[9] = bytes32(uint256(0xbad));
        vm.expectRevert(TacitBlocksV2.WrongRelation.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
    }

    function test_leaderOnlyWithinTheWindow() public {
        turns.setLead(bob);
        Blk memory b;
        bytes memory words = _words(b);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.prank(bob);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(block.timestamp + 601);
        _land(b); // after the window anyone lands
        assertEq(chain.height(), 2);
    }

    // ── fixes from an outside review ──

    function test_whatTheChainAnswersForStaysWithinU64() public {
        // uncapped: a deposit taking an asset's accounted value past u64 value units is refused (it would overflow the block
        // program's pool), one up to it is taken
        tac.mint(alice, type(uint256).max / 2);
        vm.startPrank(alice);
        tac.approve(address(chain), type(uint256).max);
        vm.expectRevert(TacitBlocksV2.BadValue.selector); // past u64 in one deposit: no record could carry it
        chain.deposit(TAC, 1, uint256(type(uint64).max) + 1, bytes32(uint256(1)), alice);
        chain.deposit(TAC, 1, type(uint64).max, bytes32(uint256(2)), alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(TAC, 1, 1, bytes32(uint256(3)), alice);
        vm.stopPrank();
        assertEq(chain.pendingIn(TAC), type(uint64).max);
    }

    function test_aTacDepositStaleWhenMadeIsRefused() public {
        _seed(); // rate one unit a share
        Blk memory b;
        b.pool = 1e11 + 1e9; // a block whose fees raised the rate (pool above the shares)
        b.shares = 1e11;
        tac.mint(address(chain), 1e9 * UNIT); // the TAC behind the raised pool, as fees in a real chain
        vm.store(address(chain), keccak256(abi.encode(TAC, uint256(_inChainSlot()))), bytes32(uint256(1e11 + 1e9)));
        _land(b);
        vm.startPrank(alice);
        tac.approve(address(chain), type(uint256).max);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit(TAC, 1e9, 1e9, bytes32(uint256(5)), alice); // a share is worth more than a unit now
        chain.deposit(TAC, 1e9, 1e9 + 1e7, bytes32(uint256(6)), alice);
        vm.stopPrank();
    }

    function test_theCapCountsWhatTheChainAnswersForNotDonations() public {
        TacitBlocksV2 capped = _deploy(1 ether, type(uint256).max);
        vm.deal(address(capped), 1 ether); // sent to the contract outside a deposit: it holds the cap no longer
        vm.prank(alice);
        capped.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(1)), alice);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        capped.deposit{value: 0.01 ether}(ETH, 0, 1e6, bytes32(uint256(2)), alice);
    }

    function test_anEntryPostedWhileABlockIsProvenDoesNotMakeItLate() public {
        uint256 t0 = block.timestamp;
        Blk memory b; // built at t0, with the queue empty
        b.time = t0;
        bytes memory words = _words(b);
        vm.warp(t0 + 1);
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        vm.warp(t0 + 20 minutes); // proving took longer than FORCE_DELAY
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.height(), 1);
        // a block whose own time is FORCE_DELAY after the entry must reach it
        Blk memory c;
        c.time = t0 + 20 minutes;
        bytes memory late = _wordsUpTo(c, 0);
        vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
        chain.land(late, _proofs(), _lists(c));
    }

    function test_feesGoToWhomTheBlockNames() public {
        _seed();
        Blk memory b;
        b.pool = 1e11;
        b.shares = 1e11;
        b.ethFees = 3e5;
        b.feeTo = carol;
        bytes memory words = _words(b);
        vm.prank(bob); // whoever sends it
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.owed(ETH, carol), 3e5 * UNIT, "the block's named recipient");
        assertEq(chain.owed(ETH, bob), 0, "a copy of the landing takes nothing");
    }

    function test_aBlockThatCannotLandCostsNoVerification() public {
        Blk memory b;
        bytes memory words = _words(b);
        _seed(); // the state moved: the block is no longer on top
        v0.set(false);
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector); // not BadProof: the verifiers were never asked
        chain.land(words, _proofs(), _lists(b));
    }

    function test_forceRefusesUnknownFlags() public {
        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(4), hex"00"));
    }

    /// `_words(b)` for a block that reaches only `done` entries of the queue.
    function _wordsUpTo(Blk memory b, uint256 done) internal view returns (bytes memory) {
        bytes32[14] memory w = abi.decode(_words(b), (bytes32[14]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        return abi.encode(w);
    }

    function _inChainSlot() internal pure returns (uint256) {
        return 8; // `inChain`'s storage slot, from `forge inspect TacitBlocksV2 storage-layout`
    }
}
