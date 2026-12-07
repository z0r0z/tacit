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

/// A token that keeps 1% of every amount it moves.
contract FeeOnTransferToken {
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
        balanceOf[to] += a - a / 100;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a - a / 100;
        return true;
    }
}

contract TacitBlocksV2Test is Test {
    bytes32 constant EMPTY_ROOT = bytes32(uint256(0xe0));
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address bob = address(0xB0B);
    address carol = address(0xCA401);

    BlockVerifierStub v0;
    BlockVerifierStub v1;
    TurnsStub turns;
    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    TacitBlocksV2 chain;

    function setUp() public {
        vm.warp(1_800_000_000);
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        turns = new TurnsStub();
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
        chain = _deploy([NONE, NONE, NONE, NONE]);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
        dai.mint(alice, 1_000_000e18);
        wst.mint(alice, 1_000_000e18);
    }

    function _deploy(uint256[4] memory caps) internal returns (TacitBlocksV2) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, caps);
    }

    /// The token a test asset moves in (none for ETH).
    function _token(bytes32 asset) internal view returns (TokenV2) {
        return asset == TAC ? tac : asset == DAI ? dai : asset == WST ? wst : TokenV2(address(0));
    }

    // ── block building ──

    /// A block's deposits and exits, every asset's pool and shares after it (in asset order), whom its tips go to, and its time.
    struct Blk {
        bytes deposits;
        bytes exits;
        uint256[4] pool;
        uint256[4] shares;
        address feeTo;
        uint256 time; // 0: the current block's
    }

    /// A block that moves no pool: every asset's pool and shares as the chain holds them.
    function _still() internal view returns (Blk memory b) {
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
            (b.pool[a], b.shares[a]) = (p, s);
        }
    }

    function _lh(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    function _words(Blk memory b) internal view returns (bytes memory) {
        bytes32[15] memory w;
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
        w[13] = bytes32((b.pool[0] << 192) | (b.shares[0] << 128) | (b.pool[1] << 64) | b.shares[1]);
        w[14] = bytes32((b.pool[2] << 192) | (b.shares[2] << 128) | (b.pool[3] << 64) | b.shares[3]);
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

    function _exit(bytes32 asset, uint256 amt, address to) internal pure returns (bytes memory) {
        return abi.encode(asset, amt, uint256(uint160(to)));
    }

    /// Alice deposits `amt` units of `asset` for `sh` shares, refunds to her.
    function _deposit(bytes32 asset, uint256 sh, uint256 amt, bytes32 body) internal {
        vm.startPrank(alice);
        if (asset == ETH) {
            chain.deposit{value: amt * UNIT}(asset, sh, amt, body, alice);
        } else {
            _token(asset).approve(address(chain), amt * UNIT);
            chain.deposit(asset, sh, amt, body, alice);
        }
        vm.stopPrank();
    }

    /// One block taking in 5 ETH, 1,000 TAC, 2,000 DAI and 2 wstETH (in units of 1e-8), each buying as many shares as units.
    function _seed() internal {
        uint256[4] memory amt = [uint256(5e8), 1e11, 2e11, 2e8];
        Blk memory b;
        for (uint256 a; a < 4; ++a) {
            _deposit(bytes32(a + 1), amt[a], amt[a], bytes32(a + 1));
            b.deposits = bytes.concat(b.deposits, _dep(bytes32(a + 1), amt[a], amt[a], bytes32(a + 1)));
            (b.pool[a], b.shares[a]) = (amt[a], amt[a]);
        }
        _land(b);
    }

    // ── tests ──

    function test_genesis() public view {
        assertEq(chain.noteRoot(), EMPTY_ROOT);
        assertTrue(chain.state() != bytes32(0));
        assertEq(chain.VERIFIER_COUNT(), 2);
        assertEq(chain.ETH_ASSET(), ETH);
        assertEq(chain.TAC_ASSET(), TAC);
        assertEq(chain.DAI_ASSET(), DAI);
        assertEq(chain.WSTETH_ASSET(), WST);
        assertEq(chain.TAC(), address(tac));
        assertEq(chain.tokenOf(ETH), address(0));
        assertEq(chain.tokenOf(TAC), address(tac));
        assertEq(chain.tokenOf(DAI), address(dai));
        assertEq(chain.tokenOf(WST), address(wst));
    }

    function test_landTakesInEveryAsset() public {
        _seed();
        assertEq(chain.height(), 1);
        uint256[4] memory amt = [uint256(5e8), 1e11, 2e11, 2e8];
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            (uint64 p, uint64 s) = chain.pools(asset);
            assertEq(chain.inChain(asset), amt[a]);
            assertEq(chain.pendingIn(asset), 0);
            assertEq(p, amt[a]);
            assertEq(s, amt[a]);
        }
        assertEq(address(chain).balance, 5 ether);
        assertEq(tac.balanceOf(address(chain)), 1e11 * UNIT);
        assertEq(dai.balanceOf(address(chain)), 2e11 * UNIT);
        assertEq(wst.balanceOf(address(chain)), 2e8 * UNIT);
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
        TacitBlocksV2 other = _deploy([NONE, NONE, NONE, NONE]);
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
        _deposit(TAC, 1e8, 1e8, bytes32(uint256(5))); // 1 TAC still pending
        uint256 held = tac.balanceOf(address(chain));
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.switchTac();
        vm.prank(gov);
        chain.switchTac();
        TokenV2 next = TokenV2(chain.tacToken());
        assertTrue(address(next) != address(tac));
        assertEq(chain.tokenOf(TAC), address(next));
        assertEq(chain.tokenOf(DAI), address(dai), "the other assets keep their tokens");
        assertEq(next.balanceOf(address(chain)), held, "the new TAC is backed by every old TAC held");
        // an exit pays the new TAC; the old TAC stays locked
        Blk memory b = _still();
        b.exits = _exit(TAC, 5e10, bob);
        (b.pool[1], b.shares[1]) = (5e10, 5e10);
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

    function test_exitsCreditAndWithdrawPaysEveryAsset() public {
        _seed();
        Blk memory b = _still();
        uint256[4] memory out = [uint256(1e8), 5e10, 1e11, 5e7];
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), out[a], bob));
            b.pool[a] -= out[a];
            b.shares[a] -= out[a] + out[a] / 1_000;
        }
        _land(b);
        for (uint256 a; a < 4; ++a) {
            assertEq(chain.owed(bytes32(a + 1), bob), out[a] * UNIT);
            chain.withdraw(bytes32(a + 1), bob);
            assertEq(chain.owed(bytes32(a + 1), bob), 0);
        }
        assertEq(bob.balance, 1 ether);
        assertEq(tac.balanceOf(bob), 5e10 * UNIT);
        assertEq(dai.balanceOf(bob), 1e11 * UNIT);
        assertEq(wst.balanceOf(bob), 5e7 * UNIT);
        assertEq(dai.balanceOf(address(chain)), (2e11 - 1e11) * UNIT);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        chain.withdraw(bytes32(uint256(5)), bob);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(0)));
        chain.withdraw(bytes32(0), bob);
    }

    function test_exitBeyondAnAssetsEscrowRefused() public {
        _seed();
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            Blk memory b = _still();
            b.exits = _exit(asset, chain.inChain(asset) + 1, bob);
            bytes memory words = _words(b);
            vm.expectRevert(TacitBlocksV2.Insolvent.selector);
            chain.land(words, _proofs(), _lists(b));
        }
    }

    /// A block's tips are exits like any other, to the address it names beside its time: whoever sends the landing gets nothing.
    function test_tipsAreExitsToWhomTheBlockNames() public {
        _seed();
        Blk memory b = _still();
        b.feeTo = carol;
        b.exits = bytes.concat(_exit(ETH, 3e5, carol), _exit(DAI, 5e5, carol));
        b.pool[0] -= 3e5;
        b.shares[0] -= 3e5 + 1e3;
        b.pool[2] -= 5e5;
        b.shares[2] -= 5e5 + 2e6;
        bytes memory words = _words(b);
        vm.prank(bob);
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.owed(ETH, carol), 3e5 * UNIT, "the block's named recipient");
        assertEq(chain.owed(DAI, carol), 5e5 * UNIT);
        assertEq(chain.owed(ETH, bob), 0, "a copy of the landing takes nothing");
        assertEq(chain.inChain(ETH), 5e8 - 3e5, "out of the ETH behind the notes");
        (uint64 p, uint64 s) = chain.pools(ETH);
        assertEq(p, 5e8 - 3e5);
        assertEq(s, 5e8 - 3e5 - 1e3);
        chain.withdraw(ETH, carol);
        chain.withdraw(DAI, carol);
        assertEq(carol.balance, 3e5 * UNIT);
        assertEq(dai.balanceOf(carol), 5e5 * UNIT);
    }

    /// Words 13 and 14 must hold, for every asset, the pool the contract holds for it: a block that says otherwise of any one
    /// asset, or swaps two, does not land.
    function test_everyAssetsPoolMustBeWhatTheChainHolds() public {
        _seed();
        for (uint256 a; a < 4; ++a) {
            for (uint256 k; k < 2; ++k) {
                Blk memory b = _still();
                b.pool[a] = k == 0 ? b.pool[a] + 1 : b.pool[a] - 1;
                bytes memory words = _words(b);
                vm.expectRevert(TacitBlocksV2.Insolvent.selector);
                chain.land(words, _proofs(), _lists(b));
            }
        }
        Blk memory swapped = _still();
        (swapped.pool[2], swapped.pool[3]) = (swapped.pool[3], swapped.pool[2]);
        bytes memory w = _words(swapped);
        vm.expectRevert(TacitBlocksV2.Insolvent.selector);
        chain.land(w, _proofs(), _lists(swapped));
        _land(_still());
        assertEq(chain.height(), 2);
    }

    function test_reclaimPaysTheRefundAddress() public {
        address escrow = address(0xE5C);
        vm.deal(escrow, 1 ether);
        dai.mint(escrow, 1e18);
        vm.startPrank(escrow); // an exit escrow deposits for alice
        chain.deposit{value: 1 ether}(ETH, 1e8, 1e8, bytes32(uint256(9)), alice);
        dai.approve(address(chain), 1e18);
        chain.deposit(DAI, 1e8, 1e8, bytes32(uint256(9)), alice);
        vm.stopPrank();
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(ETH, 1e8, 1e8, bytes32(uint256(9)));
        vm.warp(block.timestamp + 7 days);
        uint256 before = alice.balance;
        uint256 daiBefore = dai.balanceOf(alice);
        chain.reclaim(ETH, 1e8, 1e8, bytes32(uint256(9)));
        chain.reclaim(DAI, 1e8, 1e8, bytes32(uint256(9)));
        assertEq(alice.balance - before, 1 ether);
        assertEq(dai.balanceOf(alice) - daiBefore, 1e18);
        assertEq(chain.pendingIn(DAI), 0);
    }

    function test_everyDepositBuysSharesAndOnlyTheFourAssetsComeIn() public {
        vm.startPrank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: 1 ether}(ETH, 0, 1e8, bytes32(uint256(1)), alice);
        for (uint256 a = 1; a < 4; ++a) {
            _token(bytes32(a + 1)).approve(address(chain), 1e18);
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.deposit(bytes32(a + 1), 0, 1e8, bytes32(uint256(1)), alice);
        }
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        chain.deposit(bytes32(uint256(5)), 1, 1e8, bytes32(uint256(1)), alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(0)));
        chain.deposit(bytes32(0), 1, 1e8, bytes32(uint256(1)), alice);
        vm.stopPrank();
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        chain.tokenOf(bytes32(uint256(5)));
    }

    /// ETH comes as exactly its msg.value; a token deposit carries none, and all of its amount must arrive.
    function test_aDepositBringsExactlyItsAmount() public {
        vm.startPrank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: 1 ether - 1}(ETH, 1e8, 1e8, bytes32(uint256(1)), alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        chain.deposit{value: 1 ether + 1}(ETH, 1e8, 1e8, bytes32(uint256(1)), alice);
        for (uint256 a = 1; a < 4; ++a) {
            _token(bytes32(a + 1)).approve(address(chain), 1e18);
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.deposit{value: 1}(bytes32(a + 1), 1e8, 1e8, bytes32(uint256(1)), alice);
        }
        vm.stopPrank();
        assertEq(address(chain).balance, 0);
    }

    function test_aFeeOnTransferTokenIsRefused() public {
        FeeOnTransferToken fot = new FeeOnTransferToken();
        address[] memory set = new address[](1);
        set[0] = address(v0);
        TacitBlocksV2 c = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(fot), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE]);
        fot.mint(alice, 1e18);
        vm.startPrank(alice);
        fot.approve(address(c), 1e18);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.deposit(DAI, 1e8, 1e8, bytes32(uint256(1)), alice);
        vm.stopPrank();
        assertEq(c.pendingIn(DAI), 0);
    }

    function test_eachAssetsTokenIsAContractOfItsOwn() public {
        address[] memory set = new address[](1);
        set[0] = address(v0);
        uint256[4] memory caps = [NONE, NONE, NONE, NONE];
        address[3][5] memory bad = [
            [address(tac), address(0xDA1), address(wst)],
            [address(tac), address(dai), address(0x5E7)],
            [address(tac), address(tac), address(wst)],
            [address(tac), address(dai), address(dai)],
            [address(tac), address(dai), address(tac)]
        ];
        for (uint256 i; i < bad.length; ++i) {
            vm.expectRevert(TacitBlocksV2.BadToken.selector);
            new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, bad[i][0], bad[i][1], bad[i][2], EMPTY_ROOT, caps);
        }
    }

    function test_eachAssetsCapRefusesDepositsOver() public {
        chain = _deploy([uint256(1 ether), 100e18, 1_000e18, 2e18]);
        uint256[4] memory cap = [uint256(1e8), 1e10, 1e11, 2e8];
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            _deposit(asset, cap[a], cap[a], bytes32(a + 1)); // up to the cap
            vm.startPrank(alice);
            if (asset != ETH) _token(asset).approve(address(chain), UNIT);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.deposit{value: asset == ETH ? UNIT : 0}(asset, 1, 1, bytes32(uint256(10 + a)), alice);
            vm.stopPrank();
        }
    }

    function test_retireStopsDepositsOnly() public {
        _seed();
        address succ = address(new BlockVerifierStub()); // any contract stands in for a successor
        vm.prank(gov);
        chain.retire(succ);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.deposit{value: 1 ether}(ETH, 1e8, 1e8, bytes32(uint256(3)), alice);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        chain.deposit(DAI, 1e8, 1e8, bytes32(uint256(3)), alice);
        Blk memory b = _still(); // exits still land
        b.exits = _exit(ETH, 1e8, bob);
        b.pool[0] -= 1e8;
        b.shares[0] -= 1e8 + 1e5;
        _land(b);
        assertEq(chain.owed(ETH, bob), 1 ether);
    }

    function test_forcedDepositOnlyByItsRefundAddress() public {
        _deposit(DAI, 1e8, 1e8, bytes32(uint256(7)));
        bytes memory payload = abi.encodePacked(bytes32(0), DAI, uint8(1), uint64(1e8), uint64(1e8), bytes32(uint256(7)), hex"c0ffee");
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
        chain.force(payload);
        // the header must name the deposit's shares
        bytes memory other = abi.encodePacked(bytes32(0), DAI, uint8(1), uint64(0), uint64(1e8), bytes32(uint256(7)), hex"c0ffee");
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
        chain.force(other);
        vm.prank(alice);
        chain.force(payload);
        assertEq(chain.queued(), 1);
        (,, uint56 forced) = chain.pending(keccak256(abi.encode(DAI, uint256(1e8), bytes32(uint256(7)), uint256(1e8))));
        assertEq(forced, 1);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector); // cannot reclaim while its entry is ahead
        vm.warp(block.timestamp + 8 days);
        chain.reclaim(DAI, 1e8, 1e8, bytes32(uint256(7)));
    }

    function test_notOnTopRefused() public {
        Blk memory b;
        bytes32[15] memory w = abi.decode(_words(b), (bytes32[15]));
        w[0] = bytes32(uint256(0xdead));
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        w = abi.decode(_words(b), (bytes32[15]));
        w[9] = bytes32(uint256(0xbad));
        vm.expectRevert(TacitBlocksV2.WrongRelation.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        // fourteen words are not a block's
        bytes memory short = new bytes(32 * 14);
        vm.expectRevert(TacitBlocksV2.BadPublicValues.selector);
        chain.land(short, _proofs(), _lists(b));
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
        dai.mint(alice, type(uint256).max / 2);
        vm.startPrank(alice);
        dai.approve(address(chain), type(uint256).max);
        vm.expectRevert(TacitBlocksV2.BadValue.selector); // past u64 in one deposit: no record could carry it
        chain.deposit(DAI, 1, uint256(type(uint64).max) + 1, bytes32(uint256(1)), alice);
        chain.deposit(DAI, 1, type(uint64).max, bytes32(uint256(2)), alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(DAI, 1, 1, bytes32(uint256(3)), alice);
        vm.stopPrank();
        assertEq(chain.pendingIn(DAI), type(uint64).max);
        _deposit(WST, 1e8, 1e8, bytes32(uint256(4))); // another asset is counted alone
    }

    /// A deposit must buy its shares at the rate the last block left, in every asset: one stale when made is refused, and one
    /// pending when the rate rises goes back at once.
    function test_aDepositStaleWhenMadeIsRefusedInEveryAsset() public {
        _seed(); // every rate one unit a share
        _deposit(DAI, 1e6, 1e6, bytes32(uint256(40))); // pending at that rate
        // exits that leave their 10 bps behind: 1e8 shares of each asset go for 1e8 - 1e5 units, so a share is worth more than a unit
        Blk memory b = _still();
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), 1e8 - 1e5, bob));
            b.pool[a] -= 1e8 - 1e5;
            b.shares[a] -= 1e8;
        }
        _land(b);
        vm.startPrank(alice);
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            if (asset != ETH) _token(asset).approve(address(chain), type(uint256).max);
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.deposit{value: asset == ETH ? 1e8 * UNIT : 0}(asset, 1e8, 1e8, bytes32(uint256(50 + a)), alice);
            chain.deposit{value: asset == ETH ? 1.001e8 * UNIT : 0}(asset, 1e8, 1.001e8, bytes32(uint256(60 + a)), alice);
        }
        vm.stopPrank();
        uint256 before = dai.balanceOf(alice);
        chain.reclaim(DAI, 1e6, 1e6, bytes32(uint256(40)));
        assertEq(dai.balanceOf(alice) - before, 1e6 * UNIT);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector); // a deposit at the raised rate waits out RECLAIM_AFTER
        chain.reclaim(DAI, 1e8, 1.001e8, bytes32(uint256(62)));
    }

    function test_theCapCountsWhatTheChainAnswersForNotDonations() public {
        TacitBlocksV2 capped = _deploy([uint256(1 ether), NONE, 10e18, NONE]);
        vm.deal(address(capped), 1 ether); // sent to the contract outside a deposit: it holds the cap no longer
        dai.mint(address(capped), 10e18);
        vm.startPrank(alice);
        capped.deposit{value: 1 ether}(ETH, 1e8, 1e8, bytes32(uint256(1)), alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        capped.deposit{value: 0.01 ether}(ETH, 1e6, 1e6, bytes32(uint256(2)), alice);
        dai.approve(address(capped), 10e18);
        capped.deposit(DAI, 1e9, 1e9, bytes32(uint256(3)), alice);
        vm.stopPrank();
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

    function test_aBlockThatCannotLandCostsNoVerification() public {
        Blk memory b;
        bytes memory words = _words(b);
        _seed(); // the state moved: the block is no longer on top
        v0.set(false);
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector); // not BadProof: the verifiers were never asked
        chain.land(words, _proofs(), _lists(b));
    }

    function test_forceRefusesUnknownFlagsAndAssets() public {
        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(4), hex"00"));
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        chain.force(abi.encodePacked(bytes32(0), bytes32(uint256(5)), uint8(2), hex"00"));
        chain.force(abi.encodePacked(bytes32(0), WST, uint8(2), hex"00"));
        assertEq(chain.queued(), 1);
    }

    // ── what a deposit names, and where nothing is paid ──

    /// A deposit names its spend by a body hash as the block program makes one, each 4-byte word below 2^30: one naming any other
    /// could never be taken in, so it is refused when made, in every asset.
    function test_aDepositNamesABodyASpendCanHave() public {
        bytes32[3] memory bad = [bytes32(uint256(0x80) << 248), bytes32(uint256(0x40) << 216), bytes32(uint256(0xc0) << 24)];
        bytes32 widest = bytes32(uint256(0x3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff));
        vm.startPrank(alice);
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 value = asset == ETH ? 1e8 * UNIT : 0;
            if (asset != ETH) _token(asset).approve(address(chain), type(uint256).max);
            for (uint256 k; k < bad.length; ++k) {
                vm.expectRevert(TacitBlocksV2.BadBody.selector);
                chain.deposit{value: value}(asset, 1e8, 1e8, bad[k], alice);
            }
            chain.deposit{value: value}(asset, 1e8, 1e8, widest, alice); // every bit a body hash may set
            assertEq(chain.pendingIn(asset), 1e8);
        }
        vm.stopPrank();
    }

    /// Nothing is paid where it could never be passed on: `withdraw` pays neither this contract nor a token it holds (an exit credited
    /// to one stays with the chain), and no deposit names one for its reclaim. After a TAC switch the new TAC is one too.
    function test_nothingIsPaidWhereItCannotBePassedOn() public {
        _seed();
        address[4] memory dead = [address(chain), address(tac), address(dai), address(wst)];
        Blk memory b = _still();
        for (uint256 k; k < dead.length; ++k) {
            b.exits = bytes.concat(b.exits, _exit(ETH, 1e6, dead[k]));
        }
        b.pool[0] -= 4e6;
        b.shares[0] -= 4e6;
        _land(b);
        for (uint256 k; k < dead.length; ++k) {
            assertEq(chain.owed(ETH, dead[k]), 1e6 * UNIT);
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.withdraw(ETH, dead[k]);
            assertEq(chain.owed(ETH, dead[k]), 1e6 * UNIT, "the credit stays with the chain");
        }
        vm.startPrank(alice);
        for (uint256 k; k < dead.length; ++k) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.deposit{value: 1e8 * UNIT}(ETH, 1e8, 1e8, bytes32(uint256(70 + k)), dead[k]);
        }
        vm.stopPrank();
        vm.prank(gov);
        chain.switchTac();
        address switched = chain.tacToken();
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(TAC, switched);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.withdraw(TAC, address(tac));
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.deposit{value: 1e8 * UNIT}(ETH, 1e8, 1e8, bytes32(uint256(80)), switched);
        assertEq(address(chain).balance, 5 ether, "every ETH unit the chain holds is still its own");
    }

    /// `_words(b)` for a block that reaches only `done` entries of the queue.
    function _wordsUpTo(Blk memory b, uint256 done) internal view returns (bytes memory) {
        bytes32[15] memory w = abi.decode(_words(b), (bytes32[15]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        return abi.encode(w);
    }
}
