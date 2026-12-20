// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, stdStorage, StdStorage} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {TacitBlocksV2, IBlockVerifier, ITurns, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitV2Lens} from "../src/TacitV2Lens.sol";
import {TacitBlocksV2Exposed} from "./helpers/TacitBlocksV2Exposed.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";

contract BlockVerifierStub is IBlockVerifier {
    bool public accept = true;

    function set(bool a) external {
        accept = a;
    }

    function verify(bytes calldata, bytes calldata) external view returns (bool) {
        return accept;
    }
}

/// Burns every bit of gas it is given.
contract GasBurner {
    receive() external payable {
        while (true) {}
    }
}

/// A payee that, paid ETH with the gas it is given (`withdraw` pays so), tries to reach `freeze` and `refundForced` from inside the call.
contract ReenteringPayee {
    TacitBlocksV2 public chain;
    bytes public freezeError;
    bytes public refundError;
    uint256 public paid;

    constructor(TacitBlocksV2 c) {
        chain = c;
    }

    receive() external payable {
        paid += msg.value;
        try chain.freeze(new bytes(0), 0) {} catch (bytes memory e) {
            freezeError = e;
        }
        try chain.refundForced(0) {} catch (bytes memory e) {
            refundError = e;
        }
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
    /// Receivers this token refuses to pay (a blacklist): a payout to one is credited, not sent.
    mapping(address => bool) public refuses;

    function setRefuses(address a, bool r) external {
        refuses[a] = r;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    /// A call the token makes as it pays (a token with a hook, as ERC-777 has), what it answered, and whether a failed call stops the
    /// transfer.
    address public hookTo;
    bytes public hookData;
    bool public hookStrict;
    uint256 public hookCalls;
    bool public hookOk;
    /// What the hook's call answered (the revert data of a call that failed).
    bytes public hookRet;

    function setHook(address to, bytes calldata data, bool strict) external {
        (hookTo, hookData, hookStrict) = (to, data, strict);
    }

    function transfer(address to, uint256 a) external returns (bool) {
        require(!refuses[to], "refused");
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        if (hookTo != address(0)) {
            (bool ok, bytes memory ret) = hookTo.call(hookData);
            ++hookCalls;
            hookOk = ok;
            hookRet = ret;
            if (hookStrict) require(ok, "hook failed");
        }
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

/// A chain with two stub verifiers and blocks written by hand: what the contract's own checks and books do with them.
abstract contract TacitBlocksV2Base is Test {
    bytes32 constant EMPTY_ROOT = bytes32(uint256(0xe0));
    bytes32 constant SPEND_VK = bytes32(uint256(0x5bd));
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    /// setUp's time, as a literal: under via_ir a read of block.timestamp may be made again after a vm.warp.
    uint256 constant T0 = 1_800_000_000;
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
    TacitV2Lens lens;
    ITacitV2Hasher hasher;

    function setUp() public virtual {
        vm.warp(T0);
        hasher = ITacitV2Hasher(address(new TacitV2Hasher()));
        v0 = new BlockVerifierStub();
        v1 = new BlockVerifierStub();
        turns = new TurnsStub();
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
        chain = _deploy([NONE, NONE, NONE, NONE]);
        lens = new TacitV2Lens(chain);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
        dai.mint(alice, 1_000_000e18);
        wst.mint(alice, 1_000_000e18);
    }

    function _deploy(uint256[4] memory caps) internal returns (TacitBlocksV2) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        return new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, caps, bytes32(0), hasher, 0, 0);
    }

    /// The chain's internal constants, read from a test-only contract that inherits them.
    function _exposed() internal returns (TacitBlocksV2Exposed) {
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        return new TacitBlocksV2Exposed(set, gov, SPEND_VK, turns, address(tac), address(dai), address(wst), EMPTY_ROOT, hasher);
    }

    /// The token a test asset moves in (none for ETH).
    function _token(bytes32 asset) internal view returns (TokenV2) {
        return asset == TAC ? tac : asset == DAI ? dai : asset == WST ? wst : TokenV2(address(0));
    }

    // ── block building ──

    /// A block's deposits and exits, every asset's pool and shares after it (in asset order), whom its tips go to, its time, and
    /// the refund address the landing names for each deposit (none: alice for every one).
    struct Blk {
        bytes deposits;
        bytes exits;
        uint256[4] pool;
        uint256[4] shares;
        address feeTo;
        uint256 time; // 0: the current block's
        address[] refunds;
        bytes moves; // successor ‖ item each
        bytes totals; // successor (left-padded) ‖ asset ‖ amount each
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
        bytes32[18] memory w;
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
        w[15] = _lh(6, b.moves.length / 52, b.moves);
        w[16] = _lh(7, b.totals.length / 96, b.totals);
        w[17] = chain.capsAt(b.time == 0 ? block.timestamp : b.time);
        return abi.encode(w);
    }

    function _lists(Blk memory b) internal view returns (TacitBlocksV2.Lists memory l) {
        l.deposits = b.deposits;
        l.exits = b.exits;
        l.migrations = b.moves;
        l.migrationTotals = b.totals;
        l.refunds = b.refunds;
        if (b.refunds.length == 0) {
            l.refunds = new address[](b.deposits.length / 128);
            for (uint256 i; i < l.refunds.length; ++i) {
                l.refunds[i] = alice;
            }
        }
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

    /// A move to `to` of `amt` units of `asset` making `note` there, as a block publishes it (successor ‖ item).
    function _move(address to, bytes32 asset, bytes32 note, uint256 amt) internal pure returns (bytes memory) {
        return abi.encodePacked(to, sha256(abi.encodePacked("tacit-v2-migrate", to, asset, note, uint64(amt))));
    }

    function _total(address to, bytes32 asset, uint256 amt) internal pure returns (bytes memory) {
        return abi.encode(uint256(uint160(to)), asset, amt);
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

    /// Makes `who` refuse every payout (ETH: code that reverts; tokens: blacklisted), so a block's exit to it is credited (`owed`)
    /// and pulled with `withdraw`; `_accept` undoes the token side (withdraw's ETH pays through forceSafeTransferETH either way).
    function _refuse(address who) internal {
        vm.etch(who, hex"fe");
        tac.setRefuses(who, true);
        dai.setRefuses(who, true);
        wst.setRefuses(who, true);
    }

    function _accept(address who) internal {
        tac.setRefuses(who, false);
        dai.setRefuses(who, false);
        wst.setRefuses(who, false);
    }

    /// The state bytes of the genesis chain this test deploys (the block program's `State::to_bytes`): the empty note tree, the
    /// nullifier tree's head record, the recent roots with the empty root newest, the chain's id, and every pool empty.
    function _genesisState() internal view returns (bytes memory) {
        return abi.encodePacked(
            EMPTY_ROOT,
            uint64(0),
            new bytes(32 * 32),
            bytes32(0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c),
            uint64(1),
            new bytes(32 * 31),
            EMPTY_ROOT,
            chain.CHAIN(),
            uint64(0),
            bytes32(0),
            new bytes(16 * 4)
        );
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

}

contract TacitBlocksV2Test is TacitBlocksV2Base {
    using stdStorage for StdStorage;

    // ── tests ──

    function test_genesis() public view {
        assertEq(chain.noteRoot(), EMPTY_ROOT);
        assertEq(chain.EMPTY_NOTE_ROOT(), EMPTY_ROOT, "the genesis root, in the runtime code");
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
        uint256 t = T0;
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
        // stuck: retired, and an entry left overdue for STUCK_AFTER with no block; scheduled afresh, it takes effect after its notice
        vm.startPrank(gov);
        chain.retire(address(v1));
        chain.scheduleDrop(0);
        vm.stopPrank();
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        assertEq(_exposed().stuckAfter(), 8 days);
        vm.warp(t + 98 days + 10 minutes - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector); // the entry has been overdue for a second less than STUCK_AFTER
        chain.drop();
        vm.warp(t + 98 days + 10 minutes);
        assertTrue(chain.stuck());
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
        _seed(); // 1,000 TAC in notes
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

    /// The switched TAC's address is fixed when the chain is deployed (CREATE2 from the chain under its salt over a creation code
    /// with no argument), so a salt mined for a short address gives that address before anything exists there; the switch makes the
    /// token exactly there with what the chain owes, and before it nothing pays to that address.
    function test_theSwitchedTacIsWhereTheChainSaidAtDeployment() public {
        bytes32 salt = bytes32(uint256(0x5a17));
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        TacitBlocksV2 c = new TacitBlocksV2(
            set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], salt, hasher, 0, 0);
        address expected = vm.computeCreate2Address(salt, keccak256(type(SwitchedTac).creationCode), address(c));
        assertEq(c.TAC_SALT(), salt);
        assertEq(c.SWITCHED_TAC(), expected, "known at deployment");
        assertTrue(expected != chain.SWITCHED_TAC(), "another salt and chain, another address");
        assertEq(expected.code.length, 0);
        // nothing pays to it before the switch
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        c.deposit{value: 0.01 ether}(ETH, 1e6, 1e6, bytes32(uint256(7)), expected);
        // a TAC deposit pending at the switch holds it back (`PendingTac`)
        vm.startPrank(alice);
        tac.approve(address(c), 3e8 * UNIT);
        c.deposit(TAC, 3e8, 3e8, bytes32(uint256(8)), alice);
        vm.stopPrank();
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.PendingTac.selector);
        c.switchTac();
        vm.warp(block.timestamp + 7 days);
        c.reclaim(TAC, 3e8, 3e8, bytes32(uint256(8)), alice);
        vm.prank(gov);
        c.switchTac();
        assertEq(c.tacToken(), expected, "made exactly there");
        assertEq(SwitchedTac(expected).totalSupply(), 0, "the chain owes no TAC: nothing minted");
        assertEq(c.switchingSupply(), 0, "set only while the switch runs");
        assertEq(SwitchedTac(expected).symbol(), "TAC");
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
        _refuse(bob);
        _land(b);
        _accept(bob);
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

    /// An exit is paid as the block lands, in every asset: nothing is credited, nothing waits for a `withdraw`, and the receiver's
    /// books close the same (the pool down, the chain's holdings down by what was paid).
    function test_exitsArePaidAsTheBlockLands() public {
        _seed();
        Blk memory b = _still();
        uint256[4] memory out = [uint256(1e8), 5e10, 1e11, 5e7];
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), out[a], bob));
            b.pool[a] -= out[a];
            b.shares[a] -= out[a] + out[a] / 1_000;
        }
        uint256 ethBefore = address(chain).balance;
        for (uint256 a; a < 4; ++a) {
            vm.expectEmit(address(chain));
            emit TacitBlocksV2.Withdrawn(bytes32(a + 1), bob, out[a] * UNIT);
        }
        _land(b);
        for (uint256 a; a < 4; ++a) {
            assertEq(chain.owed(bytes32(a + 1), bob), 0, "nothing credited");
            assertEq(chain.totalOwed(bytes32(a + 1)), 0);
        }
        assertEq(bob.balance, 1 ether);
        assertEq(ethBefore - address(chain).balance, 1 ether);
        assertEq(tac.balanceOf(bob), 5e10 * UNIT);
        assertEq(dai.balanceOf(bob), 1e11 * UNIT);
        assertEq(wst.balanceOf(bob), 5e7 * UNIT);
        chain.withdraw(ETH, bob); // nothing left to pull
        assertEq(bob.balance, 1 ether);
    }

    /// A receiver that cannot take the payout (here a contract that reverts, and a blacklisted token receiver) does not stop the
    /// block: its exit is credited and it pulls it with `withdraw`, as every exit once was. A receiver that burns gas is cut off at
    /// PUSH_GAS.
    function test_aReceiverThatRefusesIsCreditedAndTheBlockLands() public {
        _seed();
        Blk memory b = _still();
        GasBurner burner = new GasBurner();
        b.exits = bytes.concat(_exit(ETH, 1e8, bob), _exit(ETH, 2e8, address(burner)), _exit(DAI, 1e10, bob), _exit(TAC, 1e10, bob));
        b.pool[0] -= 3e8;
        b.shares[0] -= 3e8 + 3e5;
        b.pool[2] -= 1e10;
        b.shares[2] -= 1e10 + 1e7;
        b.pool[1] -= 1e10;
        b.shares[1] -= 1e10 + 1e7;
        _refuse(bob);
        uint256 g = gasleft();
        _land(b);
        assertLt(g - gasleft(), 1_000_000, "the burner is cut off");
        assertEq(chain.owed(ETH, bob), 1 ether);
        assertEq(chain.owed(ETH, address(burner)), 2 ether, "out of gas in PUSH_GAS: credited");
        assertEq(chain.owed(DAI, bob), 1e10 * UNIT);
        assertEq(chain.owed(TAC, bob), 1e10 * UNIT);
        assertEq(chain.totalOwed(ETH), 3 ether);
        assertEq(chain.inChain(ETH), 5e8 - 3e8, "the pool is down by what the block paid out, credited or sent");
        _accept(bob);
        chain.withdraw(ETH, bob);
        chain.withdraw(DAI, bob);
        chain.withdraw(TAC, bob);
        assertEq(bob.balance, 1 ether);
        assertEq(dai.balanceOf(bob), 1e10 * UNIT);
        assertEq(chain.totalOwed(DAI), 0);
    }

    /// A block's moves: each successor's total in each asset credited to it as an exit is and recorded by height, the hash of the
    /// moves kept for the successors, and every pool down by what moved; `withdraw` pays a successor as it pays any payee.
    function test_movesCreditEachSuccessorAndKeepTheBlocksRecord() public {
        _seed();
        address next = address(0x2e47);
        address other = address(0x07e2);
        Blk memory b = _still();
        b.moves = bytes.concat(_move(next, TAC, bytes32("n1"), 3e10), _move(next, TAC, bytes32("n2"), 1e10), _move(next, ETH, bytes32("n3"), 1e8));
        b.moves = bytes.concat(b.moves, _move(other, DAI, bytes32("n4"), 5e10));
        b.totals = bytes.concat(_total(other, DAI, 5e10), _total(next, ETH, 1e8), _total(next, TAC, 4e10));
        (b.pool[1], b.shares[1]) = (b.pool[1] - 4e10, b.shares[1] - 4e10 - 4e7);
        (b.pool[0], b.shares[0]) = (b.pool[0] - 1e8, b.shares[0] - 1e8 - 1e5);
        (b.pool[2], b.shares[2]) = (b.pool[2] - 5e10, b.shares[2] - 5e10 - 5e7);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.Migrated(2, other, DAI, 5e10);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.Migrated(2, next, ETH, 1e8);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.Migrated(2, next, TAC, 4e10);
        _land(b);
        assertEq(chain.migrationsOf(2), _lh(6, 4, b.moves));
        assertEq(chain.migrationsOf(1), bytes32(0), "a block that moved nothing keeps no hash");
        assertEq(chain.migrated(2, next, TAC), 4e10);
        assertEq(chain.migrated(2, next, ETH), 1e8);
        assertEq(chain.migrated(2, other, DAI), 5e10);
        assertEq(chain.migrated(2, next, DAI), 0);
        assertEq(chain.inChain(TAC), 1e11 - 4e10);
        assertEq(chain.inChain(DAI), 2e11 - 5e10);
        // each successor is paid its totals as the block lands (a successor that refuses is credited: tested apart)
        assertEq(chain.owed(TAC, next), 0);
        assertEq(chain.totalOwed(TAC), 0);
        assertEq(tac.balanceOf(next), 4e10 * UNIT);
        assertEq(next.balance, 1 ether);
        assertEq(dai.balanceOf(other), 5e10 * UNIT);
        // a later block's moves to the same successor are their own record
        Blk memory c = _still();
        c.moves = _move(next, TAC, bytes32("n5"), 1e9);
        c.totals = _total(next, TAC, 1e9);
        (c.pool[1], c.shares[1]) = (c.pool[1] - 1e9, c.shares[1] - 1e9);
        _land(c);
        assertEq(chain.migrated(3, next, TAC), 1e9);
        assertEq(chain.migrated(2, next, TAC), 4e10);
        assertEq(chain.migrationsOf(3), _lh(6, 1, c.moves));
    }

    /// The move lists must be the ones the words commit, whole records, each total to an address and in an asset of the chain's,
    /// and no total more than its asset's pool holds.
    function test_movesThatAreNotTheWordsOrPayTooMuchAreRefused() public {
        _seed();
        address next = address(0x2e47);
        Blk memory b = _still();
        b.moves = _move(next, TAC, bytes32("n1"), 1e10);
        b.totals = _total(next, TAC, 1e10);
        (b.pool[1], b.shares[1]) = (b.pool[1] - 1e10, b.shares[1] - 1e10);
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        l.migrations = _move(next, TAC, bytes32("n2"), 1e10);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(6)));
        chain.land(words, _proofs(), l);
        l = _lists(b);
        l.migrations = bytes.concat(b.moves, hex"00");
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(6)));
        chain.land(words, _proofs(), l);
        l = _lists(b);
        l.migrationTotals = _total(next, TAC, 1e10 + 1);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(7)));
        chain.land(words, _proofs(), l);
        l = _lists(b);
        l.migrationTotals = bytes.concat(b.totals, hex"00");
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(7)));
        chain.land(words, _proofs(), l);
        // committed by the words, yet to no address, past 160 bits, in no asset, or more than the pool holds
        bytes[4] memory bad = [
            abi.encode(uint256(0), TAC, uint256(1e10)),
            abi.encode(uint256(1) << 160 | uint256(uint160(next)), TAC, uint256(1e10)),
            abi.encode(uint256(uint160(next)), bytes32(uint256(5)), uint256(1e10)),
            abi.encode(uint256(uint160(next)), TAC, chain.inChain(TAC) + 1)
        ];
        bytes[4] memory why = [
            abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, uint256(0)),
            abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, uint256(0)),
            abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))),
            abi.encodeWithSelector(TacitBlocksV2.Insolvent.selector)
        ];
        for (uint256 i; i < 4; ++i) {
            Blk memory c = _still();
            c.moves = b.moves;
            c.totals = bad[i];
            words = _words(c);
            vm.expectRevert(why[i]);
            chain.land(words, _proofs(), _lists(c));
        }
        _land(b);
        assertEq(chain.migrated(2, next, TAC), 1e10);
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
        assertEq(carol.balance, 3e5 * UNIT, "the block's named recipient is paid as it lands");
        assertEq(dai.balanceOf(carol), 5e5 * UNIT);
        assertEq(chain.owed(ETH, bob), 0, "a copy of the landing takes nothing");
        assertEq(bob.balance, 0);
        assertEq(chain.inChain(ETH), 5e8 - 3e5, "out of the ETH behind the notes");
        (uint64 p, uint64 s) = chain.pools(ETH);
        assertEq(p, 5e8 - 3e5);
        assertEq(s, 5e8 - 3e5 - 1e3);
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
        chain.reclaim(ETH, 1e8, 1e8, bytes32(uint256(9)), alice);
        vm.warp(block.timestamp + 7 days);
        uint256 before = alice.balance;
        uint256 daiBefore = dai.balanceOf(alice);
        // a deposit is kept by its refund address: named otherwise there is none
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        chain.reclaim(ETH, 1e8, 1e8, bytes32(uint256(9)), address(0xE5C));
        chain.reclaim(ETH, 1e8, 1e8, bytes32(uint256(9)), alice);
        chain.reclaim(DAI, 1e8, 1e8, bytes32(uint256(9)), alice);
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
        TacitBlocksV2 c = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(fot), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0);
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
            new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, bad[i][0], bad[i][1], bad[i][2], EMPTY_ROOT, caps, bytes32(0), hasher, 0, 0);
        }
        // and the exodus hasher is a contract
        vm.expectRevert(TacitBlocksV2.BadHasher.selector);
        new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, caps, bytes32(0), ITacitV2Hasher(address(0x4a5)), 0, 0);
    }

    /// Each asset's cap bounds what the chain holds for its notes, in whole value units: a deposit that could not fit at once is
    /// refused, one up to it is taken in, and then nothing more fits (the fixture holds the block program to the caps each block
    /// names).
    function test_eachAssetsCapRefusesDepositsOver() public {
        chain = _deploy([uint256(1 ether), 100e18, 1_000e18, 2e18 + UNIT - 1]);
        uint256[4] memory cap = [uint256(1e8), 1e10, 1e11, 2e8];
        assertEq(chain.capOf(ETH), cap[0]);
        assertEq(chain.capOf(TAC), cap[1]);
        assertEq(chain.capOf(DAI), cap[2]);
        assertEq(chain.capOf(WST), cap[3], "counted in whole value units");
        assertEq(chain.caps(), bytes32((uint256(1e8) << 192) | (uint256(1e10) << 128) | (uint256(1e11) << 64) | 2e8), "packed as word 17");
        assertEq(chain.capsBefore(), chain.caps());
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        chain.capOf(bytes32(uint256(5)));
        Blk memory b;
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            vm.startPrank(alice);
            if (asset != ETH) _token(asset).approve(address(chain), (cap[a] + 1) * UNIT);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.deposit{value: asset == ETH ? (cap[a] + 1) * UNIT : 0}(asset, cap[a] + 1, cap[a] + 1, bytes32(uint256(10 + a)), alice);
            vm.stopPrank();
            _deposit(asset, cap[a], cap[a], bytes32(a + 1)); // up to the cap
            b.deposits = bytes.concat(b.deposits, _dep(asset, cap[a], cap[a], bytes32(a + 1)));
            (b.pool[a], b.shares[a]) = (cap[a], cap[a]);
        }
        _land(b);
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            vm.startPrank(alice);
            if (asset != ETH) _token(asset).approve(address(chain), UNIT);
            vm.expectRevert(TacitBlocksV2.OverCap.selector);
            chain.deposit{value: asset == ETH ? UNIT : 0}(asset, 1, 1, bytes32(uint256(20 + a)), alice);
            vm.stopPrank();
        }
    }

    /// Governance sets the caps, and no one else: deposits are held to the new caps at once, blocks timed from the change take
    /// deposits in under them (one naming any other caps is refused), and a block timed before it, proven under the caps before,
    /// still lands. A second change in the same second keeps the caps before the first.
    function test_governanceSetsTheCapsForBlocksFromThen() public {
        _seed(); // 5 ETH, 1,000 TAC, 2,000 DAI, 2 wstETH
        bytes32 none = bytes32(type(uint256).max);
        assertEq(chain.caps(), none);
        uint256[4] memory lower = [uint256(4 ether), NONE, 3_000e18, NONE];
        bytes32 packed = bytes32((uint256(4e8) << 192) | (uint256(type(uint64).max) << 128) | (uint256(3e11) << 64) | type(uint64).max);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.NotGovernance.selector);
        chain.setCaps(lower);
        vm.warp(block.timestamp + 100);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.CapsSet(packed, block.timestamp);
        vm.prank(gov);
        chain.setCaps(lower);
        assertEq(chain.caps(), packed);
        assertEq(chain.capsFrom(), block.timestamp);
        assertEq(chain.capsAt(block.timestamp), packed);
        assertEq(chain.capsAt(block.timestamp - 1), none, "a block timed before the change is held to the caps before it");
        assertEq(chain.capOf(ETH), 4e8);
        // a deposit is held to the new caps at once: ETH's pool already holds more than its cap
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit{value: UNIT}(ETH, 1, 1, bytes32(uint256(9)), alice);
        // a block timed before the change, proven under the caps before it, lands
        Blk memory b = _still();
        b.time = block.timestamp - 1;
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        assertEq(w[17], none);
        _land(b);
        // one timed after it naming the caps before is refused; naming the new ones it lands
        b = _still();
        w = abi.decode(_words(b), (bytes32[18]));
        w[17] = none;
        vm.expectRevert(TacitBlocksV2.WrongCaps.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        _land(b);
        // another change within TIME_WINDOW is refused: only the caps before the latest are kept, so a block timed before two changes
        // could not land
        uint256 changed = chain.capsFrom();
        vm.warp(changed + chain.TIME_WINDOW());
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.setCaps([uint256(6 ether), NONE, NONE, NONE]);
        // past it, a block timed just before the next change still finds its caps: at most one change falls after any block's time
        vm.warp(changed + chain.TIME_WINDOW() + 1);
        Blk memory late = _still();
        late.time = vm.getBlockTimestamp() - 1; // (block.timestamp under via_ir may be read before the warp)
        // a second change in the same second keeps the caps before the first
        vm.startPrank(gov);
        chain.setCaps([uint256(6 ether), NONE, NONE, NONE]);
        chain.setCaps([uint256(7 ether), NONE, NONE, NONE]);
        vm.stopPrank();
        assertEq(chain.capsBefore(), packed, "the caps before the first");
        assertEq(chain.capsAt(late.time), packed);
        _land(late);
        assertEq(chain.capOf(ETH), 7e8);
        assertEq(chain.capOf(DAI), type(uint64).max);
    }

    /// Reclaiming early for the cap counts what landing takes in (the shares' cost), not the funded amount: a deposit that pays
    /// above its cost and whose cost still fits cannot be cut short (an outside review, L-01); one whose cost does not fit can.
    function test_earlyCapReclaimCountsTheCostNotTheAmount() public {
        _seed(); // 2,000 DAI in the chain (2e11 units), rate 1
        _deposit(DAI, 1e11, 2e11, bytes32(uint256(70))); // buys 1e11 shares (cost 1e11), funds 2e11
        _deposit(DAI, 2e11, 2e11, bytes32(uint256(71))); // cost 2e11
        vm.prank(gov);
        chain.setCaps([NONE, NONE, 3_500e18, NONE]); // headroom 1.5e11
        vm.warp(block.timestamp + chain.TIME_WINDOW() + 1); // past the previous-cap grace, well before 7 days
        // (a) cost 1e11 fits (3e11 <= 3.5e11) though 2e11 funded would not: not reclaimable
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e11, 2e11, bytes32(uint256(70)), alice);
        // (b) cost 2e11 does not fit (4e11): reclaimable at once
        uint256 had = dai.balanceOf(alice);
        vm.prank(bob);
        chain.reclaim(DAI, 2e11, 2e11, bytes32(uint256(71)), alice);
        assertEq(dai.balanceOf(alice) - had, 2e11 * UNIT);
        // (d) after RECLAIM_AFTER the first goes back as ever
        vm.warp(block.timestamp + chain.RECLAIM_AFTER());
        chain.reclaim(DAI, 1e11, 2e11, bytes32(uint256(70)), alice);
        assertEq(chain.pendingIn(DAI), 0);
    }

    /// The same rule under the previous caps: while a block timed before the latest change may still land, a deposit is only cut
    /// short if its cost is past the caps before it too.
    function test_earlyCapReclaimCostAgainstThePreviousCaps() public {
        _seed();
        _deposit(DAI, 2e11, 2e11, bytes32(uint256(72))); // cost 2e11: past both 3.5e11 and 2.5e11
        _deposit(DAI, 1e11, 2e11, bytes32(uint256(73))); // cost 1e11, funded 2e11
        _deposit(DAI, 1e11, 1e11, bytes32(uint256(74))); // cost 1e11
        vm.prank(gov);
        chain.setCaps([NONE, NONE, 3_500e18, NONE]);
        vm.warp(block.timestamp + chain.TIME_WINDOW() + 1);
        vm.prank(gov);
        chain.setCaps([NONE, NONE, 2_500e18, NONE]); // now 5e10 headroom; before 1.5e11
        // 72 is past the caps before as well (4e11 > 3.5e11): goes back at once
        chain.reclaim(DAI, 2e11, 2e11, bytes32(uint256(72)), alice);
        // 73 and 74 are past the new cap (3e11 > 2.5e11) but fit the caps before (3e11 <= 3.5e11): kept until the window passes
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e11, 2e11, bytes32(uint256(73)), alice);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e11, 1e11, bytes32(uint256(74)), alice);
        vm.warp(block.timestamp + chain.TIME_WINDOW());
        chain.reclaim(DAI, 1e11, 2e11, bytes32(uint256(73)), alice);
        chain.reclaim(DAI, 1e11, 1e11, bytes32(uint256(74)), alice);
    }

    /// Over shares, funded amount and headroom: an early cap reclaim succeeds exactly when the shares' cost is past the cap.
    function testFuzz_earlyCapReclaimIffCostPastCap(uint256 shares, uint256 extra, uint256 headroom) public {
        _seed(); // 2e11 DAI units, 1:1
        shares = bound(shares, 1, 1e12);
        extra = bound(extra, 0, 1e12);
        headroom = bound(headroom, 0, 1e12);
        uint256 amount = shares + extra; // pays at least its cost (rate 1)
        _deposit(DAI, shares, amount, bytes32(uint256(80)));
        vm.prank(gov);
        chain.setCaps([NONE, NONE, (2e11 + headroom) * UNIT, NONE]);
        vm.warp(block.timestamp + chain.TIME_WINDOW() + 1);
        if (2e11 + shares > 2e11 + headroom) {
            chain.reclaim(DAI, shares, amount, bytes32(uint256(80)), alice);
            assertEq(chain.pendingIn(DAI), 0);
        } else {
            vm.expectRevert(TacitBlocksV2.TooSoon.selector);
            chain.reclaim(DAI, shares, amount, bytes32(uint256(80)), alice);
        }
    }

    /// Lowering a cap keeps no one in: a pending deposit that no longer fits goes back once no block proven before the change may
    /// still take it in under the caps before (TIME_WINDOW after it), one that still fits waits out RECLAIM_AFTER as ever, and
    /// exits land with every pool past its cap.
    function test_aLoweredCapKeepsNoOneIn() public {
        _seed();
        _deposit(DAI, 1e11, 1e11, bytes32(uint256(7))); // 1,000 DAI pending beside a pool of 2,000
        _deposit(TAC, 1e10, 1e10, bytes32(uint256(8))); // 100 TAC pending beside a pool of 1,000
        uint256 changed = vm.getBlockTimestamp();
        vm.prank(gov);
        chain.setCaps([NONE, NONE, 2_500e18, NONE]);
        // a block timed before the change takes deposits in under the caps before it and may land until TIME_WINDOW after it, so
        // until then no one can pull the deposit out from under it (an outside review: anyone could make such a block fail)
        vm.prank(bob);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e11, 1e11, bytes32(uint256(7)), alice);
        vm.warp(changed + chain.TIME_WINDOW() - 1);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(DAI, 1e11, 1e11, bytes32(uint256(7)), alice);
        vm.warp(changed + chain.TIME_WINDOW());
        uint256 had = dai.balanceOf(alice);
        vm.prank(bob); // anyone may send a deposit back
        chain.reclaim(DAI, 1e11, 1e11, bytes32(uint256(7)), alice);
        assertEq(dai.balanceOf(alice) - had, 1e11 * UNIT, "past the cap, and no block may take it in under the one before");
        assertEq(chain.pendingIn(DAI), 0);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector);
        chain.reclaim(TAC, 1e10, 1e10, bytes32(uint256(8)), alice);
        // every pool past its cap: exits still land and are paid
        vm.warp(changed + chain.TIME_WINDOW() + 1);
        vm.prank(gov);
        chain.setCaps([uint256(1 ether), 1e18, 1e18, 1e18]);
        vm.warp(block.timestamp + 1);
        Blk memory b = _still();
        b.exits = _exit(ETH, 1e8, bob);
        b.pool[0] -= 1e8;
        b.shares[0] -= 1e8 + 1e5;
        _land(b);
        assertEq(bob.balance, 1e8 * UNIT, "paid as the block landed");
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
        assertEq(bob.balance, 1 ether);
    }

    function test_pendingDepositsLandAfterRetirement() public {
        Blk memory b;
        for (uint256 i; i < 4; ++i) {
            bytes32 a = bytes32(i + 1);
            _deposit(a, 1e8, 1e8, a);
            b.deposits = bytes.concat(b.deposits, _dep(a, 1e8, 1e8, a));
            b.pool[i] = 1e8;
            b.shares[i] = 1e8;
        }
        vm.prank(gov);
        chain.retire(address(v1));
        _land(b);
        for (uint256 i = 1; i <= 4; ++i) {
            bytes32 a = bytes32(i);
            assertEq(chain.pendingIn(a), 0);
            assertEq(chain.inChain(a), 1e8);
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.reclaim(a, 1e8, 1e8, a, alice);
        }
    }

    // These deposits are unforced, still at rate one and within caps. Retirement alone does not accelerate reclaim.
    function test_pendingDepositsKeepReclaimDeadlineAfterRetirement() public {
        for (uint256 i = 1; i <= 4; ++i) {
            _deposit(bytes32(i), 1e8, 1e8, bytes32(i));
        }
        vm.prank(gov);
        chain.retire(address(v1));
        uint256 deadline = T0 + chain.RECLAIM_AFTER();
        vm.warp(deadline - 1);
        for (uint256 i = 1; i <= 4; ++i) {
            vm.expectRevert(TacitBlocksV2.TooSoon.selector);
            chain.reclaim(bytes32(i), 1e8, 1e8, bytes32(i), alice);
        }
        vm.warp(deadline);
        for (uint256 i = 1; i <= 4; ++i) {
            bytes32 a = bytes32(i);
            uint256 beforeRefund = a == ETH ? alice.balance : _token(a).balanceOf(alice);
            chain.reclaim(a, 1e8, 1e8, a, alice);
            assertEq(a == ETH ? alice.balance : _token(a).balanceOf(alice), beforeRefund + 1e8 * UNIT);
            assertEq(chain.pendingIn(a), 0);
        }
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
        (,, uint56 forced) = chain.pending(chain.depositKey(DAI, 1e8, 1e8, bytes32(uint256(7)), alice));
        assertEq(forced, 1);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector); // cannot reclaim while its entry is ahead
        vm.warp(block.timestamp + 8 days);
        chain.reclaim(DAI, 1e8, 1e8, bytes32(uint256(7)), alice);
    }

    function test_notOnTopRefused() public {
        Blk memory b;
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[0] = bytes32(uint256(0xdead));
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        w = abi.decode(_words(b), (bytes32[18]));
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
        chain.reclaim(DAI, 1e6, 1e6, bytes32(uint256(40)), alice);
        assertEq(dai.balanceOf(alice) - before, 1e6 * UNIT);
        vm.expectRevert(TacitBlocksV2.TooSoon.selector); // a deposit at the raised rate waits out RECLAIM_AFTER
        chain.reclaim(DAI, 1e8, 1.001e8, bytes32(uint256(62)), alice);
    }

    function test_theCapCountsWhatTheChainHoldsNotDonations() public {
        chain = _deploy([uint256(1 ether), NONE, 10e18, NONE]);
        vm.deal(address(chain), 1 ether); // sent to the contract outside a deposit: it holds the cap no longer
        dai.mint(address(chain), 10e18);
        _deposit(ETH, 1e8, 1e8, bytes32(uint256(1)));
        Blk memory b;
        b.deposits = _dep(ETH, 1e8, 1e8, bytes32(uint256(1)));
        (b.pool[0], b.shares[0]) = (1e8, 1e8);
        _land(b);
        vm.startPrank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit{value: 0.01 ether}(ETH, 1e6, 1e6, bytes32(uint256(2)), alice);
        dai.approve(address(chain), 10e18);
        chain.deposit(DAI, 1e9, 1e9, bytes32(uint256(3)), alice);
        vm.stopPrank();
    }

    function test_anEntryPostedWhileABlockIsProvenDoesNotMakeItLate() public {
        uint256 t0 = T0;
        Blk memory b; // built at t0, with the queue empty
        b.time = t0;
        bytes memory words = _words(b);
        vm.warp(t0 + 1);
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        vm.warp(t0 + 20 minutes); // proving took longer than FORCE_DELAY, not FORCE_DELAY + OVERDUE_SLACK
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

    // ── what the cap holds, whose deposit a landing takes, the queue's bound, the drop rule, the switch ──

    /// The cap bounds what the chain holds for its notes, not what is pending: a pending deposit as large as the cap's whole room
    /// keeps no one out, a deposit that could not fit at once is refused, and a landing that would take what the chain holds past
    /// the cap is refused whatever its block says (the block program passes such a deposit over); the deposit left out stays pending
    /// and goes back to its own refund address.
    function test_aPendingDepositHoldsNoRoomUnderTheCap() public {
        uint256 t = T0;
        chain = _deploy([uint256(10 ether), NONE, NONE, NONE]);
        _deposit(ETH, 1e8, 1e8, bytes32(uint256(1)));
        Blk memory b;
        b.deposits = _dep(ETH, 1e8, 1e8, bytes32(uint256(1)));
        (b.pool[0], b.shares[0]) = (1e8, 1e8);
        _land(b);
        address mallory = address(0xBAD);
        vm.deal(mallory, 100 ether);
        vm.prank(mallory);
        chain.deposit{value: 9 ether}(ETH, 9e8, 9e8, bytes32(uint256(0xbad)), mallory);
        _deposit(ETH, 2, 2, bytes32(uint256(77)));
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit{value: 9e8 * UNIT + UNIT}(ETH, 9e8 + 1, 9e8 + 1, bytes32(uint256(78)), alice);
        // both taken in would hold more than the cap
        Blk memory c = _still();
        c.deposits = bytes.concat(_dep(ETH, 9e8, 9e8, bytes32(uint256(0xbad))), _dep(ETH, 2, 2, bytes32(uint256(77))));
        c.refunds = new address[](2);
        (c.refunds[0], c.refunds[1]) = (mallory, alice);
        (c.pool[0], c.shares[0]) = (1e8 + 9e8 + 2, 1e8 + 9e8 + 2);
        bytes memory w = _words(c);
        TacitBlocksV2.Lists memory l = _lists(c);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.land(w, _proofs(), l);
        Blk memory d = _still();
        d.deposits = _dep(ETH, 2, 2, bytes32(uint256(77)));
        (d.pool[0], d.shares[0]) = (1e8 + 2, 1e8 + 2);
        _land(d);
        assertEq(chain.pendingIn(ETH), 9e8, "left pending");
        vm.warp(t + 7 days);
        chain.reclaim(ETH, 9e8, 9e8, bytes32(uint256(0xbad)), mallory);
        assertEq(mallory.balance, 100 ether);
    }

    /// A pending deposit is kept by its record and its refund address: one who copies a pending deposit's record makes a deposit of
    /// its own and keeps out neither the owner's deposit nor the spend the owner queues for it; a landing names whose deposit it takes
    /// in (none kept for a name is refused, as is a name missing), and the copy goes back to its own refund address.
    function test_aCopyOfAPendingDepositKeepsNoOneOut() public {
        uint256 t = T0;
        address squatter = address(0xBAD);
        vm.deal(squatter, 100 ether);
        bytes32 body = bytes32(uint256(0x1234));
        vm.prank(squatter);
        chain.deposit{value: 1e6 * UNIT}(ETH, 1e6, 1e6, body, squatter);
        _deposit(ETH, 1e6, 1e6, body);
        bytes memory p = abi.encodePacked(bytes32(0), ETH, uint8(1), uint64(1e6), uint64(1e6), body);
        vm.prank(carol);
        vm.expectRevert(TacitBlocksV2.NotDepositor.selector);
        chain.force(p);
        vm.prank(alice);
        chain.force(p);
        Blk memory b;
        b.deposits = _dep(ETH, 1e6, 1e6, body);
        (b.pool[0], b.shares[0]) = (1e6, 1e6);
        b.refunds = new address[](1);
        b.refunds[0] = carol;
        bytes memory w = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.NoSuchDeposit.selector, 0));
        chain.land(w, _proofs(), l);
        l.refunds = new address[](0);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(4)));
        chain.land(w, _proofs(), l);
        b.refunds[0] = alice;
        _land(b);
        assertEq(chain.pendingIn(ETH), 1e6, "the copy is still pending");
        vm.warp(t + 7 days);
        chain.reclaim(ETH, 1e6, 1e6, body, squatter);
        assertEq(squatter.balance, 100 ether);
        assertEq(address(chain).balance, 1e6 * UNIT, "what the chain holds is alice's deposit, in its notes");
    }

    /// A forced entry under the floor fixed at deployment is refused, one at it is queued, and no floor above MAX_FORCED_LEN deploys.
    function test_aForcedEntryPaysForItsBytes() public {
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(new BlockVerifierStub()), address(new BlockVerifierStub()));
        uint256[4] memory none = [NONE, NONE, NONE, NONE];
        TacitBlocksV2 c = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, none, bytes32(0), hasher, 65_536, 0);
        assertEq(c.MIN_FORCED_LEN(), 65_536);
        bytes memory head = abi.encodePacked(bytes32(0), ETH, uint8(0));
        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        c.force(bytes.concat(head, new bytes(65_536 - head.length - 1)));
        c.force(bytes.concat(head, new bytes(65_536 - head.length)));
        assertEq(c.queued(), 1);
        vm.expectRevert(TacitBlocksV2.BadPayload.selector);
        new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, none, bytes32(0), hasher, 126_977, 0);
    }

    /// A landing publishes its public values and lists in a log, so it is read whoever sent it.
    function test_aLandingPublishesItsData() public {
        Blk memory b = _still();
        bytes memory w = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.recordLogs();
        chain.land(w, _proofs(), l);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 topic = keccak256("Published(uint256,bytes,(bytes,bytes,bytes32[],bytes32[],bytes,bytes,address[],bytes,bytes))");
        bool seen;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] != topic) continue;
            (bytes memory pv, TacitBlocksV2.Lists memory got) = abi.decode(logs[i].data, (bytes, TacitBlocksV2.Lists));
            assertEq(pv, w);
            assertEq(got.exits, l.exits);
            assertEq(uint256(logs[i].topics[1]), chain.height());
            seen = true;
        }
        assertTrue(seen);
    }

    /// The hash-based leg does not drop on an idle chain: with no queued entry left unserved, a scheduled drop of the first verifier
    /// is refused however long nothing lands, retired or not.
    function test_theHashLegDoesNotDropOnAnIdleChain() public {
        uint256 t = T0;
        vm.prank(gov);
        chain.scheduleDrop(0);
        vm.warp(t + 30 days);
        assertFalse(chain.stuck());
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        vm.prank(gov);
        chain.retire(address(v1));
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        assertEq(chain.disabled(), 0);
    }

    /// The first verifier drops only from a retired chain left stuck: not while it takes deposits, nor before its oldest entry has
    /// been overdue for STUCK_AFTER, and a block that serves the entry cancels the drop.
    function test_theHashLegDropsOnlyFromARetiredChainLeftStuck() public {
        uint256 t = T0;
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        vm.prank(gov);
        chain.scheduleDrop(0);
        vm.warp(t + 8 days);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector); // still taking deposits
        chain.drop();
        vm.prank(gov);
        chain.retire(address(v1));
        // a block serves the entry: the drop lapses, and the chain is not stuck
        Blk memory b;
        _land(b);
        assertEq(chain.queueDone(), 1);
        assertEq(chain.dropping(), 0, "the landing cancelled the drop");
        vm.prank(gov);
        chain.scheduleDrop(0);
        vm.warp(t + 30 days);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        // an entry left overdue for STUCK_AFTER, no block meanwhile
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0c"));
        vm.warp(t + 38 days + 10 minutes - 1);
        vm.expectRevert(TacitBlocksV2.NotStuck.selector); // a block that passes the entry over may land a day before
        chain.drop();
        vm.warp(t + 38 days + 10 minutes);
        chain.drop();
        assertEq(chain.disabled(), 1);
    }

    /// The stuck rule is what decides: a scheduled drop of the first verifier, due, goes through exactly when the chain is retired
    /// and an entry has been overdue for STUCK_AFTER with no block meanwhile, and is refused as not stuck otherwise.
    function testFuzz_theFirstVerifierDropsExactlyWhenStuck(bool retired, bool posted, uint256 postAt, uint256 dropAt) public {
        uint256 t = T0;
        postAt = bound(postAt, t, t + 30 days);
        dropAt = bound(dropAt, t + 7 days, t + 37 days); // up to the end of DROP_GRACE
        if (retired) {
            vm.prank(gov);
            chain.retire(address(v1));
        }
        vm.prank(gov);
        chain.scheduleDrop(0);
        posted = posted && postAt <= dropAt;
        if (posted) {
            vm.warp(postAt);
            vm.prank(bob);
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        }
        vm.warp(dropAt);
        bool stuck = retired && posted && dropAt >= postAt + 10 minutes + 8 days;
        assertEq(chain.stuck(), stuck);
        if (!stuck) vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.drop();
        assertEq(chain.disabled(), stuck ? 1 : 0);
    }

    /// An entry overdue by the clock is reached whatever time a block names: naming a time up to TIME_WINDOW old skips no entry
    /// older than FORCE_DELAY + OVERDUE_SLACK, by the leader or by anyone else.
    function test_anOverdueEntryIsReachedWhateverTimeABlockNames() public {
        uint256 t = T0;
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        // a second before FORCE_DELAY + OVERDUE_SLACK, a block naming an old time may leave it
        vm.warp(t + 20 minutes - 1);
        Blk memory b;
        b.time = t + 20 minutes - 1 hours;
        _check(alice, _wordsUpTo(b, 0), b, bytes4(0));
        // from then on none may, whatever time it names
        vm.warp(t + 20 minutes);
        _check(alice, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        vm.warp(t + 59 minutes);
        b.time = t + 59 minutes - 1 hours + 1;
        _check(carol, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        _check(carol, _wordsUpTo(b, 1), b, bytes4(0));
    }

    /// No block names a time earlier than the last one's.
    function test_blockTimesNeverGoBack() public {
        uint256 t = T0;
        Blk memory b;
        b.time = t;
        _land(b);
        assertEq(chain.lastTime(), t);
        vm.warp(t + 30 minutes);
        Blk memory c;
        c.time = t - 1;
        _check(alice, _words(c), c, TacitBlocksV2.BadTime.selector);
        c.time = t;
        _check(alice, _words(c), c, bytes4(0));
    }

    /// In the leader's turn, a landing another makes because an entry is backlogged reaches past that entry, even where the entry is
    /// not yet overdue by the slack (a WINDOW shorter than OVERDUE_SLACK).
    function test_aBacklogLandingReachesPastTheBacklog() public {
        uint256 t = T0;
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        chain = new TacitBlocksV2(set, gov, SPEND_VK, turns, 120, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0);
        turns.setLead(bob);
        vm.prank(carol);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"0b"));
        vm.warp(t + 11 minutes);
        Blk memory b;
        b.time = t + 9 minutes;
        _check(bob, _wordsUpTo(b, 0), b, bytes4(0));
        vm.warp(t + 12 minutes);
        assertTrue(chain.backlogged());
        _check(carol, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        _check(carol, _wordsUpTo(b, 1), b, bytes4(0));
    }

    /// A block's tips go to the address it names beside its time, or stay in the pools when it names none; one naming this contract
    /// or a token it holds (TAC before and after a switch, DAI, wstETH), where nothing paid could ever be passed on, is refused.
    function test_aBlockPayingItsTipsToADeadEndIsRefused() public {
        _seed();
        address[4] memory dead = [address(chain), address(tac), address(dai), address(wst)];
        for (uint256 k; k < dead.length; ++k) {
            Blk memory b = _still();
            b.feeTo = dead[k];
            _check(alice, _words(b), b, TacitBlocksV2.BadFeeTo.selector);
        }
        vm.prank(gov);
        chain.switchTac();
        Blk memory c = _still();
        c.feeTo = chain.tacToken();
        _check(alice, _words(c), c, TacitBlocksV2.BadFeeTo.selector);
        c.feeTo = carol;
        _check(alice, _words(c), c, bytes4(0));
    }

    /// The switched TAC's supply is what the chain owes in TAC (its notes and the credits not withdrawn), not
    /// whatever its old TAC balance says: TAC sent to it outside a deposit adds nothing, and a balance an exploited TAC took from it
    /// takes nothing away.
    function test_theSwitchedSupplyIsWhatTheChainOwes() public {
        _seed(); // 1,000 TAC in notes
        Blk memory b = _still();
        b.exits = _exit(TAC, 5e8, bob); // 5 TAC credited to bob, not withdrawn (his TAC payout is refused)
        (b.pool[1], b.shares[1]) = (1e11 - 5e8, 1e11 - 5e8 - 5e5);
        tac.setRefuses(bob, true);
        _land(b);
        tac.setRefuses(bob, false);
        uint256 owes = (1e11 - 5e8) * UNIT + 5e8 * UNIT;
        assertEq(chain.totalOwed(TAC), 5e8 * UNIT);
        uint256 snap = vm.snapshotState();
        tac.mint(address(chain), 7e18);
        vm.prank(gov);
        chain.switchTac();
        assertEq(TokenV2(chain.tacToken()).balanceOf(address(chain)), owes, "TAC sent outside a deposit adds nothing");
        vm.revertToState(snap);
        deal(address(tac), address(chain), owes - 3e18);
        vm.prank(gov);
        chain.switchTac();
        TokenV2 next = TokenV2(chain.tacToken());
        assertEq(next.balanceOf(address(chain)), owes, "a balance taken from the chain takes nothing away");
        chain.withdraw(TAC, bob);
        assertEq(next.balanceOf(bob), 5e8 * UNIT);
        assertEq(chain.totalOwed(TAC), 0);
    }

    /// Scheduling a drop over one not yet made cancels that one first, and says so.
    function test_aReplacedDropIsCancelledFirst() public {
        vm.startPrank(gov);
        chain.scheduleDrop(1);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.DropCancelled(1);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.DropScheduled(0, block.timestamp + 7 days);
        chain.scheduleDrop(0);
        vm.stopPrank();
        assertEq(chain.dropping(), 1);
    }

    /// A scheduled drop is good for DROP_GRACE past its time and lapses after: no one can make a drop scheduled long ago and forgotten
    /// (governance schedules anew), and a drop made inside the grace goes through.
    function test_aScheduledDropLapsesAfterItsGrace() public {
        uint256 t = T0;
        vm.prank(gov);
        chain.scheduleDrop(1);
        uint256 late = t + 7 days + 30 days + 1;
        vm.warp(late);
        vm.expectRevert(TacitBlocksV2.DropExpired.selector);
        chain.drop();
        assertEq(chain.disabled(), 0);
        vm.prank(gov);
        chain.scheduleDrop(1); // anew
        vm.warp(late + 7 days + 30 days);
        chain.drop(); // the last second of the grace
        assertEq(chain.disabled(), 2);
    }

    /// A successor is a contract that can pass credits on: never this contract or a token it holds (TAC, switched TAC, DAI, wstETH),
    /// and never an EIP-7702 delegated account; the call ends deposits for good, so none of those may be named.
    function test_retireRefusesDeadEndsAndDelegations() public {
        address delegated = address(0xDE1E6A7ED);
        vm.etch(delegated, abi.encodePacked(hex"ef0100", address(v1)));
        address[6] memory bad =
            [address(chain), address(tac), address(dai), address(wst), chain.SWITCHED_TAC(), delegated];
        vm.startPrank(gov);
        for (uint256 k; k < bad.length; ++k) {
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
            chain.retire(bad[k]);
        }
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0));
        chain.retire(address(0xBEEF)); // no code
        chain.retire(address(v1));
        vm.stopPrank();
        assertEq(chain.successor(), address(v1));
    }

    /// The switch mints for notes and credits only: with any TAC deposit pending it waits (a forged TAC parked there ahead of it would
    /// be minted as new TAC, which no cap bounds). With the TAC cap at zero none is made and what is pending goes back, and then the
    /// switch goes through.
    function test_theSwitchWaitsForPendingTac() public {
        uint256 t = T0;
        _seed();
        _deposit(TAC, 1e8, 1e8, bytes32(uint256(5)));
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.PendingTac.selector);
        chain.switchTac();
        // the runbook: TAC cap to zero, so nothing more is pending and the pending one goes back at once
        vm.prank(gov);
        chain.setCaps([NONE, uint256(0), NONE, NONE]);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.OverCap.selector);
        chain.deposit(TAC, 1e8, 1e8, bytes32(uint256(6)), alice);
        vm.warp(t + 1 hours + 1);
        chain.reclaim(TAC, 1e8, 1e8, bytes32(uint256(5)), alice);
        assertEq(chain.pendingIn(TAC), 0);
        vm.prank(gov);
        chain.switchTac();
        assertEq(SwitchedTac(chain.tacToken()).totalSupply(), 1e11 * UNIT, "the notes' TAC alone");
    }

    // ── escape from a poisoned queue ──

    /// A block may pass the queue's next entries over unread only once the chain is stuck by the block's own time: nothing landed
    /// for SKIP_AFTER and the first entry no block reached overdue for all of it. A second before, a block that passes the entry
    /// over is refused, and so is one that leaves it unreached (it is overdue); a block naming that second is refused however late
    /// it lands. From then on it lands, and the queue moves past the entry. An entry posted after cannot be passed over: the chain
    /// has just landed, and once the day after the pass-over is over (`openUntil`) a block must read it.
    function test_aBlockPassesAnEntryOverOnlyOnceTheChainIsStuck() public {
        uint256 t = T0;
        _poison(hex"01");
        uint256 edge = t + 10 minutes + 7 days;
        assertEq(chain.SKIP_AFTER(), 7 days);
        vm.warp(edge - 1);
        Blk memory b;
        b.time = edge - 1;
        _check(alice, _skipping(b, 1, 1), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        vm.warp(edge + 30 minutes);
        _check(alice, _skipping(b, 1, 1), b, TacitBlocksV2.BadSkip.selector);
        b.time = edge;
        vm.recordLogs();
        _check(alice, _skipping(b, 1, 1), b, bytes4(0));
        assertEq(chain.queueDone(), 1);
        // the landing says what it passed over: one entry, the first (entry 0), in block 1
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 skipped;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != address(chain) || logs[i].topics[0] != TacitBlocksV2.Skipped.selector) continue;
            assertEq(logs[i].topics[1], bytes32(uint256(chain.height())));
            assertEq(logs[i].data, abi.encode(uint256(0), uint256(1)));
            ++skipped;
        }
        assertEq(skipped, 1);
        _poison(hex"02");
        assertEq(chain.openUntil(), edge + 30 minutes + 1 days);
        vm.warp(edge + 30 minutes + 1 days);
        b.time = edge + 30 minutes + 1 days;
        _check(alice, _skipping(b, 2, 1), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _wordsUpTo(b, 1), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 2), b, bytes4(0));
    }

    /// Each part of the stuck rule can be the one that binds: the last landing, the first entry passed over, or the last one.
    function test_eachPartOfTheStuckRuleBinds() public {
        uint256 t = T0;
        uint256 snap = vm.snapshotState();
        // the last landing: a block naming a time before the entry was overdue lands later and leaves it unreached
        _poison(hex"01");
        vm.warp(t + 1198);
        Blk memory b;
        b.time = t + 599;
        _check(alice, _wordsUpTo(b, 0), b, bytes4(0));
        _skipEdge(t + 7 days + 1198, 1, 1);
        vm.revertToState(snap);
        // the first entry passed over: posted a day after the last landing
        vm.warp(t + 1 days);
        _poison(hex"01");
        _skipEdge(t + 8 days + 10 minutes, 1, 1);
        vm.revertToState(snap);
        // the last entry passed over: posted after the first was stuck, it must be overdue too; the first alone may go before
        vm.warp(t);
        _poison(hex"01");
        vm.warp(t + 8 days);
        _poison(hex"02");
        uint256 inner = vm.snapshotState();
        vm.warp(t + 8 days + 10 minutes - 1);
        Blk memory c;
        c.time = t + 8 days + 10 minutes - 1;
        _check(alice, _skipping(c, 1, 1), c, bytes4(0));
        vm.revertToState(inner);
        _skipEdge(t + 8 days + 10 minutes, 2, 2);
    }

    /// Entries posted one after another, each stopping the program, are passed over together: an entry posted while the chain was
    /// stuck on another is overdue once that one may be passed over, and no block may leave it unreached, so a block passes both.
    function test_poisonedEntriesPostedOneAfterAnotherArePassedOverTogether() public {
        uint256 t = T0;
        _poison(hex"01");
        vm.warp(t + 6 days);
        _poison(hex"02");
        uint256 edge = t + 7 days + 10 minutes;
        vm.warp(edge);
        Blk memory b;
        b.time = edge;
        _check(alice, _skipping(b, 1, 1), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _skipping(b, 2, 2), b, bytes4(0));
        assertEq(chain.queueDone(), 2);
    }

    /// `freeze` and `refundForced` stand behind the same lock as every other entry that moves value: reached from inside a call the
    /// chain makes (here the ETH of a `withdraw`, sent with the receiver's whole gas), each reverts `Reentered`, before it reads a thing.
    function test_freezeAndRefundForcedAreLockedWhileTheChainCalls() public {
        ReenteringPayee payee = new ReenteringPayee(chain);
        vm.deal(address(chain), 1 ether);
        stdstore.target(address(chain)).sig("owed(bytes32,address)").with_key(ETH).with_key(address(payee)).checked_write(1 ether);
        stdstore.target(address(chain)).sig("totalOwed(bytes32)").with_key(ETH).checked_write(1 ether);
        chain.withdraw(ETH, address(payee));
        assertEq(payee.paid(), 1 ether, "paid, with the reentry tried");
        assertEq(bytes4(payee.freezeError()), TacitBlocksV2.Reentered.selector, "freeze");
        assertEq(bytes4(payee.refundError()), TacitBlocksV2.Reentered.selector, "refundForced");
        // and outside a call each answers as before
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(new bytes(0), 0);
        vm.expectRevert(TacitBlocksV2.NotFrozen.selector);
        chain.refundForced(0);
    }

    /// The escrow of the entries a block passes over unread is paid to no one: the block's payee gets the escrow of the entries it
    /// read, and what the passed-over ones escrowed stays in the chain for good, counted in `forcedEscrow` (the books stay equal), out
    /// of reach of the freeze's refund and out of the exodus's share. Paying it to the lander would let one who posts junk entries,
    /// waits for the pass-over and lands the block itself take its escrow back: a stall priced at nothing.
    function test_theEscrowOfEntriesPassedOverIsPaidToNoOne() public {
        uint256 t = T0;
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        chain.force{value: 1 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"01"));
        vm.warp(t + 6 days);
        vm.prank(bob);
        chain.force{value: 2 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"02"));
        uint256 edge = t + 7 days + 10 minutes;
        vm.warp(edge);
        vm.prank(alice);
        chain.force{value: 4 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"03"));
        assertEq(uint256(chain.forcedEscrow()) * UNIT, 7 ether);
        assertEq(address(chain).balance, 7 ether);
        Blk memory b;
        b.time = edge;
        b.feeTo = carol;
        uint256 before = carol.balance;
        // passes the first two over and reads the third
        bytes32[18] memory w = abi.decode(_skipping(b, 3, 2), (bytes32[18]));
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.ForcedPaid(1, carol, 4 ether);
        vm.prank(alice);
        chain.land(abi.encode(w), _proofs(), _lists(b));
        assertEq(chain.queueDone(), 3);
        assertEq(carol.balance - before, 4 ether, "the escrow of the entry it read, and only that");
        assertEq(uint256(chain.forcedEscrow()) * UNIT, 3 ether, "the two passed over stay counted");
        assertEq(address(chain).balance, 3 ether, "and held: the books are equal");
        // an entry the queue is past is refunded by no one
        vm.expectRevert(TacitBlocksV2.NotFrozen.selector);
        chain.refundForced(0);
        // a block that passes over every entry it reaches pays no one at all
        vm.warp(edge + 7 days);
        vm.prank(bob);
        chain.force{value: 5 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"04"));
        vm.warp(edge + 21 days + 100 minutes); // the second pass-over waits 14 days after the first landing
        b.time = edge + 21 days + 100 minutes;
        before = carol.balance;
        vm.prank(alice);
        chain.land(_skipping(b, 4, 1), _proofs(), _lists(b));
        assertEq(carol.balance, before, "nothing paid for entries all passed over");
        assertEq(uint256(chain.forcedEscrow()) * UNIT, 8 ether);
        assertEq(address(chain).balance, 8 ether);
    }

    /// The escrow kept for entries passed over stays out of the exodus: the freeze sets aside for the notes only what the chain holds
    /// beyond it, and the entries still waiting are refunded to their posters as before.
    function test_theEscrowOfEntriesPassedOverIsNoPartOfTheExodus() public {
        uint256 t = T0;
        vm.deal(bob, 10 ether);
        vm.prank(bob);
        chain.force{value: 1 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"01"));
        uint256 edge = t + 7 days + 10 minutes;
        vm.warp(edge);
        Blk memory b;
        b.time = edge;
        vm.prank(alice);
        chain.land(_skipping(b, 1, 1), _proofs(), _lists(b));
        assertEq(uint256(chain.forcedEscrow()) * UNIT, 1 ether);
        // another entry posted, left overdue past the freeze's wait
        vm.prank(bob);
        chain.force{value: 2 ether}(abi.encodePacked(bytes32(0), ETH, uint8(0), hex"02"));
        vm.warp(chain.queuedAt(1) + chain.FORCE_DELAY() + uint256(30 days));
        bytes memory s = _genesisState();
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        chain.freeze(s, 0);
        assertEq(chain.exodusHeld(ETH), 0, "no notes: nothing is set aside, and the kept escrow is not it");
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        chain.refundForced(0);
        uint256 had = bob.balance;
        chain.refundForced(1);
        chain.withdraw(ETH, bob);
        assertEq(bob.balance - had, 2 ether, "the entry still waiting is refunded");
        assertEq(uint256(chain.forcedEscrow()) * UNIT, 1 ether, "what was passed over stays");
        assertEq(address(chain).balance, 1 ether);
    }

    /// An idle chain is no stuck one: a month with no landing lets no block pass over an entry posted at its end, which must wait
    /// overdue for SKIP_AFTER like any other; a block reads it.
    function test_anIdleChainPassesNoFreshEntryOver() public {
        uint256 t = T0;
        vm.warp(t + 30 days);
        _poison(hex"01");
        vm.warp(t + 30 days + 20 minutes);
        Blk memory b;
        b.time = t + 30 days + 20 minutes;
        _check(alice, _skipping(b, 1, 1), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 1), b, bytes4(0));
    }

    /// A flooded queue is no stuck chain: an entry left overdue for SKIP_AFTER behind MAX_FORCED-sized blocks cannot be passed over
    /// while blocks land, and a block reads it.
    function test_aFloodedQueueIsNoStuckChain() public {
        uint256 t = T0;
        for (uint256 i; i < 33; ++i) {
            _poison(abi.encodePacked(uint8(i)));
        }
        vm.warp(t + 1 hours);
        Blk memory b;
        b.time = t + 1 hours;
        _check(alice, _wordsUpTo(b, 16), b, bytes4(0));
        vm.warp(t + 3 days);
        b.time = t + 3 days;
        _check(alice, _wordsUpTo(b, 32), b, bytes4(0));
        vm.warp(t + 7 days + 10 minutes);
        b.time = t + 7 days + 10 minutes;
        _check(alice, _skipping(b, 33, 1), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _wordsUpTo(b, 33), b, bytes4(0));
    }

    /// Entries passed over count nothing toward MAX_FORCED: a block that passes some over still reads every overdue entry after
    /// them, or MAX_FORCED of them.
    function test_entriesPassedOverCountNothingTowardMaxForced() public {
        uint256 t = T0;
        for (uint256 i; i < 40; ++i) {
            _poison(abi.encodePacked(uint8(i)));
        }
        vm.warp(t + 7 days + 10 minutes);
        Blk memory b;
        b.time = t + 7 days + 10 minutes;
        uint256 m = chain.MAX_FORCED();
        assertEq(m, 4);
        _check(alice, _skipping(b, m, m), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _skipping(b, 2 * m - 1, m), b, TacitBlocksV2.QueueOverdue.selector);
        uint256 snap = vm.snapshotState();
        _check(alice, _skipping(b, 40, 40), b, bytes4(0));
        vm.revertToState(snap);
        _check(alice, _skipping(b, 2 * m, m), b, bytes4(0));
        assertEq(chain.queueDone(), 2 * m);
    }

    /// The most a landing must read of the overdue entries is MAX_FORCED (4): every valid forced spend costs the prover the work of an
    /// own spend, and the floor is what the weakest landing the design counts on can prove, so a deeper queue is read over several
    /// landings. A block that reads fewer than that while a longer overdue run waits is refused, and one that reads that many lands.
    function test_aBlockMustReadAtMostFourOverdueEntries() public {
        uint256 t = T0;
        assertEq(chain.MAX_FORCED(), 4);
        for (uint256 i; i < 9; ++i) {
            _poison(abi.encodePacked(uint8(i)));
        }
        vm.warp(t + 1 hours);
        Blk memory b;
        b.time = t + 1 hours;
        _check(alice, _wordsUpTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 3), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 4), b, bytes4(0));
        assertEq(chain.queueDone(), 4);
        // the next four, then the last one (fewer than four wait: it must be read, being overdue, all of them)
        vm.warp(t + 1 hours + 1 minutes);
        b.time = t + 1 hours + 1 minutes;
        _check(alice, _wordsUpTo(b, 7), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 8), b, bytes4(0));
        vm.warp(t + 1 hours + 2 minutes);
        b.time = t + 1 hours + 2 minutes;
        _check(alice, _wordsUpTo(b, 8), b, TacitBlocksV2.QueueOverdue.selector);
        _check(alice, _wordsUpTo(b, 9), b, bytes4(0));
    }

    /// The count must be borne out by the queue: no more than the block reached, so none past the queue's end, however large; and
    /// the queue hash the block reached is the contract's at its position, so a block given a wrong hash for an entry it passed over
    /// (its queue ends elsewhere) is refused.
    function test_aCountTheQueueDoesNotBearOutIsRefused() public {
        uint256 t = T0;
        _poison(hex"01");
        _poison(hex"02");
        vm.warp(t + 7 days + 10 minutes);
        Blk memory b;
        b.time = t + 7 days + 10 minutes;
        _check(alice, _skipping(b, 0, 1), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _skipping(b, 1, 2), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _skipping(b, 2, 3), b, TacitBlocksV2.BadSkip.selector);
        _check(alice, _skipping(b, 2, type(uint32).max), b, TacitBlocksV2.BadSkip.selector);
        bytes32[18] memory w = abi.decode(_skipping(b, 2, 2), (bytes32[18]));
        w[10] = bytes32(uint256(3));
        _check(alice, abi.encode(w), b, TacitBlocksV2.BadQueue.selector);
        w[10] = bytes32(uint256(2));
        w[11] = sha256(abi.encodePacked("tacit-v2-queue", chain.queueHash(1), sha256(hex"00")));
        _check(alice, abi.encode(w), b, TacitBlocksV2.BadQueue.selector);
        _check(alice, _skipping(b, 2, 2), b, bytes4(0));
    }

    /// A forced deposit whose spend is passed over loses only its place: the deposit stays pending, and its refund address may
    /// queue the spend again (which a block then takes in) or reclaim it, neither of which it could while the entry was ahead.
    function test_aDepositWhoseSpendIsPassedOverIsQueuedAgainOrReclaimed() public {
        uint256 t = T0;
        bytes32 body = bytes32(uint256(9));
        _deposit(ETH, 1e6, 1e6, body);
        bytes memory spend = abi.encodePacked(bytes32(0), ETH, uint8(1), uint64(1e6), uint64(1e6), body, hex"c0ffee");
        vm.prank(alice);
        chain.force(spend);
        bytes32 key = chain.depositKey(ETH, 1e6, 1e6, body, alice);
        uint256 edge = t + 7 days + 10 minutes;
        vm.warp(edge);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.force(spend);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(ETH, 1e6, 1e6, body, alice);
        Blk memory b;
        b.time = edge;
        _check(alice, _skipping(b, 1, 1), b, bytes4(0));
        (address refund,, uint56 forced) = chain.pending(key);
        assertEq(refund, alice, "still pending");
        assertEq(forced, 1);
        assertEq(chain.pendingIn(ETH), 1e6);
        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        chain.force(spend);
        (,, forced) = chain.pending(key);
        assertEq(forced, 2);
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(ETH, 1e6, 1e6, body, alice);
        Blk memory c;
        c.time = edge;
        c.deposits = _dep(ETH, 1e6, 1e6, body);
        (c.pool[0], c.shares[0]) = (1e6, 1e6);
        _check(alice, _wordsUpTo(c, 2), c, bytes4(0));
        (refund,,) = chain.pending(key);
        assertEq(refund, address(0), "taken in");
        assertEq(chain.pendingIn(ETH), 0);
        vm.revertToState(snap);
        uint256 before = alice.balance;
        chain.reclaim(ETH, 1e6, 1e6, body, alice);
        assertEq(alice.balance - before, 1e6 * UNIT);
        assertEq(chain.pendingIn(ETH), 0);
    }

    /// Bob posts an entry no block can read (none the stub verifiers could tell from another), told apart by `tag`.
    function _poison(bytes memory tag) internal {
        vm.prank(bob);
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), tag));
    }

    /// `_wordsUpTo(b, done)` for a block that passed over the first `skip` of the entries it reached, unread.
    function _skipping(Blk memory b, uint256 done, uint256 skip) internal view returns (bytes memory) {
        bytes32[18] memory w = abi.decode(_wordsUpTo(b, done), (bytes32[18]));
        w[12] |= bytes32(skip << 224);
        return abi.encode(w);
    }

    /// A block passing over `skip` entries to `done` is refused one second before `edge`, by its time and the clock, and lands at it.
    function _skipEdge(uint256 edge, uint256 done, uint256 skip) internal {
        vm.warp(edge - 1);
        Blk memory b;
        b.time = edge - 1;
        _check(alice, _skipping(b, done, skip), b, TacitBlocksV2.BadSkip.selector);
        vm.warp(edge);
        b.time = edge;
        _check(alice, _skipping(b, done, skip), b, bytes4(0));
        assertEq(chain.queueDone(), done);
    }

    /// `from` lands `w` with `b`'s lists, which `why` refuses (none: it lands, and the chain moves).
    function _check(address from, bytes memory w, Blk memory b, bytes4 why) internal {
        TacitBlocksV2.Lists memory l = _lists(b);
        bytes[] memory proofs = _proofs();
        uint64 h = chain.height();
        if (why != bytes4(0)) vm.expectRevert(why);
        vm.prank(from);
        chain.land(w, proofs, l);
        assertEq(chain.height(), why == bytes4(0) ? h + 1 : h);
    }

    /// `_words(b)` for a block that reaches only `done` entries of the queue.
    function _wordsUpTo(Blk memory b, uint256 done) internal view returns (bytes memory) {
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        return abi.encode(w);
    }

    /// `_words(_still())` and a `Lists` naming `n` nullifiers (dummy values; `TooManySpends` is checked ahead of any list binding
    /// to the notes they spend), word 5 matching as the block program would commit it.
    function _withNullifiers(uint256 n) internal view returns (bytes memory w, TacitBlocksV2.Lists memory l) {
        bytes32[] memory nullifiers = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            nullifiers[i] = keccak256(abi.encode("nullifier", i));
        }
        bytes32[18] memory ws = abi.decode(_words(_still()), (bytes32[18]));
        ws[5] = _lh(2, n, abi.encodePacked(nullifiers));
        w = abi.encode(ws);
        l = _lists(_still());
        l.nullifiers = nullifiers;
    }

    /// A landing may have to take MAX_FORCED overdue entries of three keys each, so the key cap must hold them: raising MAX_FORCED
    /// past MAX_SPENDS / 3 would make a landing that the rule obliges impossible.
    function test_theKeyCapHoldsEveryEntryALandingMustTake() public {
        assertLe(3 * chain.MAX_FORCED(), _exposed().maxSpends(), "3 * MAX_FORCED <= MAX_SPENDS");
    }

    function test_aBlockOverMaxSpendsIsRefused() public {
        (bytes memory w, TacitBlocksV2.Lists memory l) = _withNullifiers(uint256(45) + 1);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.TooManySpends.selector, uint256(45) + 1));
        chain.land(w, _proofs(), l);
    }

    function test_aBlockAtMaxSpendsLands() public {
        (bytes memory w, TacitBlocksV2.Lists memory l) = _withNullifiers(uint256(45));
        uint64 h = chain.height();
        chain.land(w, _proofs(), l);
        assertEq(chain.height(), h + 1);
    }
}
