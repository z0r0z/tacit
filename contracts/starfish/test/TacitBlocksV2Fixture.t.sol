// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Lands what the block program makes: test/fixtures/tacit-blocks-v2.json holds four blocks as `contracts/starfish/block`
///         (tacit-block-v2, its test `fixture`) commits and publishes them under a stand-in relation. The block proofs are stubs;
///         what this checks is that the contract and the program agree on every word and list: the genesis state, the caps each
///         block names (governance setting them anew before the fourth),
///         deposit records in every asset, the forced-spend queue and its headers, a deposit the program passes over at its cap,
///         outputs and memos, nullifiers, exits and tips, every asset's pool, and a third block that, after a week with no landing,
///         passes over two queue entries unread (word 12 counts them, and the queue hash it reaches is the contract's): the
///         deposit whose spend it passed over stays pending, to be queued again or reclaimed.
contract TacitBlocksV2FixtureTest is Test {
    string constant FIXTURE = "test/fixtures/tacit-blocks-v2.json";
    uint256 constant UNIT = 1e10;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address anyone = address(0xA2);
    /// Who the second block pays its tips to (the block program's test `LEADER`).
    address leader = address(0x1EAD);

    TacitBlocksV2 chain;
    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    string json;

    function setUp() public {
        json = vm.readFile(FIXTURE);
        vm.chainId(vm.parseJsonUint(json, ".chainId"));
        address[] memory set = new address[](2);
        set[0] = address(new BlockVerifierStub());
        set[1] = address(new BlockVerifierStub());
        TurnsStub turns = new TurnsStub();
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
        address lander = vm.parseJsonAddress(json, ".lander");
        // the caps the program's genesis holds, in value units
        uint256[] memory caps = vm.parseJsonUintArray(json, ".caps");
        // the program binds its spends to this chain id and this address
        deployCodeTo(
            "TacitBlocksV2.sol:TacitBlocksV2",
            abi.encode(
                set,
                gov,
                vm.parseJsonBytes32(json, ".relation"),
                address(turns),
                uint256(600),
                uint256(10 minutes),
                address(tac),
                address(dai),
                address(wst),
                vm.parseJsonBytes32(json, ".emptyRoot"),
                [caps[0] * UNIT, caps[1] * UNIT, caps[2] * UNIT, caps[3] * UNIT],
                bytes32(0),
                address(new TacitV2Hasher()),
                uint256(0),
                uint256(0)
            ),
            lander
        );
        chain = TacitBlocksV2(lander);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
        dai.mint(alice, 1_000_000e18);
        wst.mint(alice, 1_000_000e18);
    }

    function test_landsWhatTheBlockProgramMakes() public {
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".genesis"), "genesis");
        uint256 count = vm.parseJsonUint(json, ".count");
        for (uint256 i; i < count; ++i) {
            string memory k = string.concat(".blocks[", vm.toString(i), "]");
            _make(vm.parseJsonBytes(json, string.concat(k, ".make")));
            bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
            for (uint256 j; j < forced.length; ++j) {
                // a spend that takes a deposit in is queued by the deposit's refund address; anything else by anyone
                vm.prank(uint8(forced[j][64]) & 1 != 0 ? alice : anyone);
                chain.force(forced[j]);
            }
            vm.warp(vm.parseJsonUint(json, string.concat(k, ".time")));
            TacitBlocksV2.Lists memory l = _lists(k);
            bytes memory words = vm.parseJsonBytes(json, string.concat(k, ".publicValues"));
            // the caps the block names (word 17): governance sets them first where they are not those in force
            uint256[] memory caps = vm.parseJsonUintArray(json, string.concat(k, ".caps"));
            bytes32 packed = bytes32((caps[0] << 192) | (caps[1] << 128) | (caps[2] << 64) | caps[3]);
            assertEq(bytes32(_slice(words, 17 * 32, 32)), packed, "word 17 is the block's caps");
            if (chain.capsAt(block.timestamp) != packed) {
                assertEq(i, 3, "only the fourth block's caps are new");
                uint256[4] memory base;
                for (uint256 a; a < 4; ++a) {
                    base[a] = caps[a] == type(uint64).max ? type(uint256).max : caps[a] * UNIT;
                }
                vm.prank(gov);
                chain.setCaps(base);
            }
            // word 12's first four bytes: how many queue entries the block passed over unread
            uint256 skipped = vm.parseJsonUint(json, string.concat(k, ".skipped"));
            assertEq(uint256(bytes32(_slice(words, 12 * 32, 32))) >> 224, skipped, "the entries passed over");
            if (skipped != 0) {
                // the same words naming a second earlier, before the chain was stuck long enough, are refused
                bytes memory early = bytes.concat(words);
                early[12 * 32 + 31] = bytes1(uint8(early[12 * 32 + 31]) - 1);
                vm.expectRevert(TacitBlocksV2.BadSkip.selector);
                vm.prank(anyone);
                chain.land(early, new bytes[](2), l);
            }
            // this test checks the books of credits, so the block's payees refuse payment as it lands (the pushed path is tested apart)
            _refusePayees(l, true);
            // the landing names the digest of the words it landed, so its calldata can be checked from logs alone
            vm.expectEmit(address(chain));
            emit TacitBlocksV2.Landed(
                i + 1,
                vm.parseJsonBytes32(json, string.concat(k, ".state")),
                vm.parseJsonBytes32(json, string.concat(k, ".noteRoot")),
                anyone,
                sha256(words)
            );
            vm.prank(anyone);
            chain.land(words, new bytes[](2), l);
            _refusePayees(l, false);

            assertEq(chain.height(), i + 1);
            assertEq(chain.state(), vm.parseJsonBytes32(json, string.concat(k, ".state")), "state");
            assertEq(chain.noteRoot(), vm.parseJsonBytes32(json, string.concat(k, ".noteRoot")), "note root");
            uint256[] memory pools = vm.parseJsonUintArray(json, string.concat(k, ".pools"));
            for (uint256 a; a < 4; ++a) {
                (uint64 p, uint64 s) = chain.pools(bytes32(a + 1));
                assertEq(p, pools[2 * a], "pool");
                assertEq(s, pools[2 * a + 1], "shares");
                assertEq(chain.inChain(bytes32(a + 1)), p, "what the chain holds is the pool");
            }
            assertEq(chain.queueDone(), chain.queued(), "every queued entry passed, taken or not");
            // a deposit the program passed over at its asset's cap is still pending, alice's to reclaim
            bytes memory passed = vm.parseJsonBytes(json, string.concat(k, ".passed"));
            for (uint256 at; at < passed.length; at += 128) {
                (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(_slice(passed, at, 128), (bytes32, uint256, bytes32, uint256));
                (address refund,,) = chain.pending(chain.depositKey(asset, shares, amount, body, alice));
                assertEq(refund, alice, "passed over, still pending");
                assertEq(chain.pendingIn(asset), amount);
            }
            _paid(l);
            moved += l.migrationTotals.length / 96;
        }
        assertEq(moved, 3, "the fourth block's three successor totals");
        // the deposit passed over at DAI's cap goes back to alice: it is stale now that DAI's rate has risen
        bytes memory left = vm.parseJsonBytes(json, ".blocks[0].passed");
        (, uint256 leftShares, bytes32 leftBody, uint256 leftAmount) = abi.decode(_slice(left, 0, 128), (bytes32, uint256, bytes32, uint256));
        uint256 daiBefore = dai.balanceOf(alice);
        chain.reclaim(DAI, leftShares, leftAmount, leftBody, alice);
        assertEq(dai.balanceOf(alice) - daiBefore, leftAmount * UNIT);
        assertEq(chain.pendingIn(DAI), 0);
        // the ETH deposit whose queued spend the third block passed over: pending, its entry behind the chain, so alice may queue the
        // spend again (and may not reclaim it while that entry is ahead) or reclaim it
        bytes memory skipped3 = vm.parseJsonBytes(json, ".blocks[2].passed");
        (, uint256 sh3, bytes32 body3, uint256 amount3) = abi.decode(_slice(skipped3, 0, 128), (bytes32, uint256, bytes32, uint256));
        bytes32 key3 = chain.depositKey(ETH, sh3, amount3, body3, alice);
        (,, uint56 forced3) = chain.pending(key3);
        assertTrue(forced3 != 0 && forced3 <= chain.queueDone(), "its entry passed over");
        uint256 snap = vm.snapshotState();
        vm.prank(alice);
        chain.force(vm.parseJsonBytesArray(json, ".blocks[2].forced")[1]);
        (,, forced3) = chain.pending(key3);
        assertEq(forced3, chain.queued(), "queued again");
        vm.expectRevert(TacitBlocksV2.DepositQueued.selector);
        chain.reclaim(ETH, sh3, amount3, body3, alice);
        vm.revertToState(snap);
        uint256 ethBefore = alice.balance;
        chain.reclaim(ETH, sh3, amount3, body3, alice);
        assertEq(alice.balance - ethBefore, amount3 * UNIT);
        assertEq(chain.pendingIn(ETH), 0);
        // ETH: 0.5 in; 0.1998 out to an address and 0.002997 to the leader as the second block's tip (0.003 above the least fees,
        // less the exit fee on it); 0.04998738 moved to a successor in the fourth; the 0.24721562 left backs the notes
        assertEq(chain.inChain(ETH), 24_721_562, "ETH units behind the notes");
        assertEq(chain.migrated(4, address(0x2e47), ETH), 4_998_738, "the ETH moved");
        assertEq(address(chain).balance, 0.24721562 ether);
        assertEq(leader.balance, 0.002997 ether, "the ETH tip");
        assertEq(tac.balanceOf(leader), 1_798_200 * UNIT, "the TAC tip");
        assertEq(dai.balanceOf(leader), 499_500 * UNIT, "the DAI tip");
        assertEq(wst.balanceOf(leader), 0, "no wstETH spend paid above the least");
        // every token the chain holds is what it answers for
        assertEq(tac.balanceOf(address(chain)), chain.inChain(TAC) * UNIT);
        assertEq(dai.balanceOf(address(chain)), chain.inChain(DAI) * UNIT);
        assertEq(wst.balanceOf(address(chain)), chain.inChain(WST) * UNIT);
        // the contract prices a deposit as the program does, each asset's VIRTUAL included: at the rate the last block left, a
        // million units buy the most shares the program says they buy, and one share more is stale
        uint256[] memory most = vm.parseJsonUintArray(json, ".buys");
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 value = asset == ETH ? 1_000_000 * UNIT : 0;
            vm.startPrank(alice);
            if (asset != ETH) _token(asset).approve(address(chain), 2_000_000 * UNIT);
            (bytes32 over, bytes32 fits) = (_body(abi.encode("one share more", a)), _body(abi.encode("the most", a)));
            vm.expectRevert(TacitBlocksV2.BadValue.selector);
            chain.deposit{value: value}(asset, most[a] + 1, 1_000_000, over, alice);
            chain.deposit{value: value}(asset, most[a], 1_000_000, fits, alice);
            vm.stopPrank();
        }
    }

    /// A body hash as the block program makes one (`body_hash`): SHA-256 with the top two bits of each 4-byte word cleared.
    function _body(bytes memory b) internal pure returns (bytes32) {
        return bytes32(uint256(sha256(b)) & 0x3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff);
    }

    /// The outputs list binds every memo and leaf byte: the first block's lists with one memo byte or one leaf byte changed, or a memo
    /// short, are refused, and the lists as published land.
    function test_aChangedMemoOrLeafIsRefused() public {
        string memory k = ".blocks[0]";
        _make(vm.parseJsonBytes(json, string.concat(k, ".make")));
        bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
        for (uint256 j; j < forced.length; ++j) {
            vm.prank(uint8(forced[j][64]) & 1 != 0 ? alice : anyone);
            chain.force(forced[j]);
        }
        vm.warp(vm.parseJsonUint(json, string.concat(k, ".time")));
        TacitBlocksV2.Lists memory l = _lists(k);
        bytes memory words = vm.parseJsonBytes(json, string.concat(k, ".publicValues"));
        bytes memory memos = l.memos;
        bytes memory leaves = l.leaves;
        require(memos.length >= 1152 && leaves.length >= 32, "the first block has an output");

        l.memos = bytes.concat(memos);
        l.memos[memos.length - 1] ^= 0x01;
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(1)));
        vm.prank(anyone);
        chain.land(words, new bytes[](2), l);

        l.memos = memos;
        l.leaves = bytes.concat(leaves);
        l.leaves[0] ^= 0x01;
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(1)));
        vm.prank(anyone);
        chain.land(words, new bytes[](2), l);

        l.leaves = leaves;
        l.memos = _slice(memos, 0, memos.length - 1152);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadList.selector, uint8(1)));
        vm.prank(anyone);
        chain.land(words, new bytes[](2), l);

        l.memos = memos;
        vm.prank(anyone);
        chain.land(words, new bytes[](2), l);
        assertEq(chain.height(), 1);
    }

    /// An entry overdue by the clock is reached, whatever time the block names: one posted 9m50s before the second block's time, which
    /// that block does not reach, keeps it from landing 50 minutes after its time (FORCE_DELAY + OVERDUE_SLACK have passed), though it
    /// was not overdue by the block's own time. The second block is the one used: it reads two entries, fewer than MAX_FORCED, so
    /// nothing excuses its stopping short (the first reads four, which is MAX_FORCED).
    function test_anEntryOverdueByTheClockIsReached() public {
        for (uint256 i; i < 2; ++i) {
            string memory k = string.concat(".blocks[", vm.toString(i), "]");
            _make(vm.parseJsonBytes(json, string.concat(k, ".make")));
            bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
            for (uint256 j; j < forced.length; ++j) {
                vm.prank(uint8(forced[j][64]) & 1 != 0 ? alice : anyone);
                chain.force(forced[j]);
            }
            uint256 t = vm.parseJsonUint(json, string.concat(k, ".time"));
            bytes memory words = vm.parseJsonBytes(json, string.concat(k, ".publicValues"));
            TacitBlocksV2.Lists memory l = _lists(k);
            if (i == 0) {
                vm.warp(t);
                vm.prank(anyone);
                chain.land(words, new bytes[](2), l);
                continue;
            }
            assertLt(forced.length, chain.MAX_FORCED(), "the block reads fewer entries than MAX_FORCED");
            vm.warp(t - 590);
            vm.prank(address(0xC0FFEE));
            chain.force(new bytes(65));
            vm.warp(t + 3000);
            vm.expectRevert(TacitBlocksV2.QueueOverdue.selector);
            vm.prank(anyone);
            chain.land(words, new bytes[](2), l);
            // landed within FORCE_DELAY + OVERDUE_SLACK of the entry, the block does not have to reach it
            vm.warp(t + 9);
            vm.prank(anyone);
            chain.land(words, new bytes[](2), l);
            assertEq(chain.queued() - chain.queueDone(), 1, "still waiting, as it may");
        }
    }

    /// Block `k`'s lists as the fixture holds them, every deposit alice's.
    function _lists(string memory k) internal view returns (TacitBlocksV2.Lists memory l) {
        l.leaves = vm.parseJsonBytes(json, string.concat(k, ".leaves"));
        l.memos = vm.parseJsonBytes(json, string.concat(k, ".memos"));
        l.nullifiers = _words(vm.parseJsonBytes(json, string.concat(k, ".nullifiers")));
        l.anchors = _words(vm.parseJsonBytes(json, string.concat(k, ".anchors")));
        l.deposits = vm.parseJsonBytes(json, string.concat(k, ".deposits"));
        l.exits = vm.parseJsonBytes(json, string.concat(k, ".exits"));
        l.migrations = vm.parseJsonBytes(json, string.concat(k, ".migrations"));
        l.migrationTotals = vm.parseJsonBytes(json, string.concat(k, ".migrationTotals"));
        l.refunds = new address[](l.deposits.length / 128);
        for (uint256 i; i < l.refunds.length; ++i) {
            l.refunds[i] = alice;
        }
    }

    function _token(bytes32 asset) internal view returns (TokenV2) {
        return asset == TAC ? tac : asset == DAI ? dai : wst;
    }

    function _balance(bytes32 asset, address who) internal view returns (uint256) {
        return asset == ETH ? who.balance : _token(asset).balanceOf(who);
    }

    /// The deposits a block takes in, made beforehand: 128-byte records asset ‖ shares ‖ body ‖ amount, refunds to alice.
    function _make(bytes memory records) internal {
        for (uint256 at; at < records.length; at += 128) {
            (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(_slice(records, at, 128), (bytes32, uint256, bytes32, uint256));
            vm.startPrank(alice);
            if (asset == ETH) {
                chain.deposit{value: amount * UNIT}(asset, shares, amount, body, alice);
            } else {
                _token(asset).approve(address(chain), amount * UNIT);
                chain.deposit(asset, shares, amount, body, alice);
            }
            vm.stopPrank();
        }
    }

    uint256 moved;

    /// Makes every address the block pays refuse payment (ETH: code that reverts; tokens: blacklisted), or lets the tokens through again.
    function _refusePayees(TacitBlocksV2.Lists memory l, bool refuse) internal {
        for (uint256 at; at < l.migrationTotals.length; at += 96) {
            _blacklist(abi.decode(_slice(l.migrationTotals, at, 32), (address)), refuse);
        }
        for (uint256 at; at < l.exits.length; at += 96) {
            _blacklist(abi.decode(_slice(l.exits, at + 64, 32), (address)), refuse);
        }
    }

    function _blacklist(address to, bool refuse) internal {
        if (refuse && to.code.length == 0) vm.etch(to, hex"fe");
        tac.setRefuses(to, refuse);
        dai.setRefuses(to, refuse);
        wst.setRefuses(to, refuse);
    }

    /// Every exit, tips among them, is owed to its address and withdrawn; every successor's total is too, kept for the block beside
    /// the hash of its moves.
    function _paid(TacitBlocksV2.Lists memory l) internal {
        uint256 h = chain.height();
        assertEq(chain.migrationsOf(h), l.migrations.length == 0 ? bytes32(0) : sha256(abi.encodePacked("tacit-v2-list", uint8(6), uint64(l.migrations.length / 52), l.migrations)));
        for (uint256 at; at < l.migrationTotals.length; at += 96) {
            (address to, bytes32 asset, uint256 amount) = abi.decode(_slice(l.migrationTotals, at, 96), (address, bytes32, uint256));
            assertEq(chain.migrated(h, to, asset), amount, "a successor's total");
            assertEq(chain.owed(asset, to), amount * UNIT, "owed to the successor");
            uint256 before = _balance(asset, to);
            chain.withdraw(asset, to);
            assertEq(_balance(asset, to) - before, amount * UNIT, "paid to the successor");
        }
        for (uint256 at; at < l.exits.length; at += 96) {
            (bytes32 asset, uint256 amount, address to) = abi.decode(_slice(l.exits, at, 96), (bytes32, uint256, address));
            assertEq(chain.owed(asset, to), amount * UNIT, "owed");
            uint256 before = _balance(asset, to);
            chain.withdraw(asset, to);
            assertEq(_balance(asset, to) - before, amount * UNIT, "paid");
        }
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; ++i) {
            out[i] = b[from + i];
        }
    }

    function _words(bytes memory b) internal pure returns (bytes32[] memory w) {
        w = new bytes32[](b.length / 32);
        for (uint256 i; i < w.length; ++i) {
            w[i] = bytes32(_slice(b, 32 * i, 32));
        }
    }
}
