// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// The ERC-5564 Announcer's event, as the canonical one emits it.
contract AnnouncerStub {
    event Announcement(uint256 indexed schemeId, address indexed stealthAddress, address indexed caller, bytes ephemeralPubKey, bytes metadata);

    function announce(uint256 schemeId, address stealthAddress, bytes calldata ephemeralPubKey, bytes calldata metadata) external {
        emit Announcement(schemeId, stealthAddress, msg.sender, ephemeralPubKey, metadata);
    }
}

/// A forced exit to a one-time (ERC-5564 / ERC-8441 scheme 3) address, end to end on the contract: the largest entry Ethereum takes,
/// posted by a fresh account, lands within FORCE_DELAY + WINDOW of posting whatever the leader does, and the one-time address is paid
/// by a third party's `withdraw` without ever holding ETH or sending a transaction. The block program's side (that it reads the entry
/// and publishes its exit) is the Rust tests'; here the stub verifiers accept, and what is tested is everything the contract enforces.
contract TacitBlocksV2StealthExitTest is TacitBlocksV2Base {
    /// ERC-8441 scheme 3: ephemeralPubKey is the secp256k1 point (33) ‖ the ML-KEM-768 ciphertext (1088).
    uint256 constant SCHEME_3 = 3;
    uint256 constant EPK_3 = 1121;
    address leader = address(0x1EAD);
    address rescuer = address(0x5E5C);
    address poster;
    address oneTime;
    AnnouncerStub announcer;

    function setUp() public override {
        super.setUp();
        poster = makeAddr("fresh poster, funded from no wallet tied to anyone here");
        oneTime = vm.addr(uint256(keccak256("tacit stealth exit test: throwaway one-time key")));
        announcer = new AnnouncerStub();
        vm.deal(poster, 1 ether);
        _seed(); // lands at T0
        turns.setLead(leader);
    }

    /// `len` bytes the shape of a proven spend: the header the contract reads, then bytes that are all but never zero (as a proof's
    /// are), so the calldata cost is the worst case.
    function _spend(uint256 len) internal view returns (bytes memory p) {
        p = abi.encodePacked(chain.noteRoot(), ETH, uint8(2), new bytes(len - 65));
        for (uint256 i = 65; i < len; i += 32) {
            bytes32 r = keccak256(abi.encode(i)) | bytes32(uint256(0x0101010101010101010101010101010101010101010101010101010101010101));
            for (uint256 j; j < 32 && i + j < len; ++j) {
                p[i + j] = r[j];
            }
        }
    }

    /// What a transaction carrying `data` pays for its bytes at least (EIP-7623, live since Prague): 21,000 + 10 a token, 4 tokens a
    /// nonzero byte and 1 a zero byte. A forced entry's execution costs less than that, so this is what it pays.
    function _floor(bytes memory data) internal pure returns (uint256) {
        uint256 tokens;
        for (uint256 i; i < data.length; ++i) {
            tokens += data[i] == 0 ? 1 : 4;
        }
        return 21_000 + 10 * tokens;
    }

    function _upTo(Blk memory b, uint256 done) internal view returns (bytes memory) {
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        return abi.encode(w);
    }

    function _try(address from, bytes memory w, Blk memory b, bytes4 why) internal {
        TacitBlocksV2.Lists memory l = _lists(b);
        bytes[] memory proofs = _proofs();
        uint64 h = chain.height();
        if (why != bytes4(0)) vm.expectRevert(why);
        vm.prank(from);
        chain.land(w, proofs, l);
        assertEq(chain.height(), why == bytes4(0) ? h + 1 : h);
    }

    function test_aFullSizeForcedStealthExitLandsAgainstACensoringLeader() public {
        uint256 posted = T0 + 1;
        vm.warp(posted);

        // 1. a fresh account posts the largest entry the contract takes, and announces the one-time address under scheme 3
        bytes memory spend = _spend(chain.MAX_FORCED_LEN());
        assertEq(spend.length, 126_976);
        vm.recordLogs();
        vm.startPrank(poster);
        chain.force(spend);
        announcer.announce(SCHEME_3, oneTime, new bytes(EPK_3), hex"a7");
        vm.stopPrank();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs[0].topics[0], keccak256("Forced(uint256,address,bytes)"));
        assertEq(address(uint160(uint256(logs[0].topics[2]))), poster, "the entry names its poster: whoever posts it is linked to the spend");
        assertEq(address(uint160(uint256(logs[1].topics[3]))), poster, "the announcement's caller is the poster");
        // as a transaction it pays the calldata floor (script/MeasureForcedEntry.s.sol measures receipts: gasUsed is this floor)
        uint256 floor = _floor(abi.encodeCall(TacitBlocksV2.force, (spend)));
        emit log_named_uint("force: tx gas, EIP-7623 floor", floor);
        assertLe(floor, 21_000 + 40 * (4 + 64 + chain.MAX_FORCED_LEN()), "no forced entry costs its poster more than its bytes' floor");

        // 2. the leader may land past the entry until it is due, then not, whatever time its block names
        Blk memory b = _still();
        uint256 fd = chain.FORCE_DELAY();
        vm.warp(posted + fd - 1);
        b.time = posted + fd - 1;
        _try(leader, _upTo(b, 0), b, bytes4(0));
        vm.warp(posted + fd + chain.OVERDUE_SLACK());
        for (uint256 back; back <= chain.OVERDUE_SLACK() + 1; back += 1 minutes) {
            b.time = block.timestamp - back < posted + fd - 1 ? posted + fd - 1 : block.timestamp - back;
            _try(leader, _upTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        }

        // 3. the leader goes silent: nobody else may land in its turn until the entry has waited FORCE_DELAY + WINDOW, then anyone
        //    may, and only a block that reaches it
        uint256 due = posted + fd + chain.WINDOW();
        vm.warp(due - 2);
        b.time = due - 2;
        _try(rescuer, _upTo(b, 1), b, TacitBlocksV2.NotYourTurn.selector);
        vm.warp(due);
        b.time = due;
        _try(rescuer, _upTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        uint256 amt = 1e8; // 1 ETH, in units of 1e-8
        b.exits = _exit(ETH, amt, oneTime);
        b.pool[0] -= amt;
        b.shares[0] -= amt + amt / 1_000;
        _try(rescuer, _upTo(b, 1), b, bytes4(0));
        assertEq(chain.queueDone(), 1);
        assertLe(block.timestamp - posted, fd + chain.WINDOW(), "served within FORCE_DELAY + WINDOW of posting");
        emit log_named_uint("posted to landed, seconds", block.timestamp - posted);

        // 4. the one-time address is paid by anyone's call: it never held ETH for gas, never sent a transaction
        assertEq(oneTime.balance, 0);
        assertEq(chain.owed(ETH, oneTime), amt * UNIT);
        vm.prank(rescuer);
        chain.withdraw(ETH, oneTime);
        assertEq(oneTime.balance, amt * UNIT);
        assertEq(vm.getNonce(oneTime), 0, "the one-time address sent nothing");
        assertEq(chain.owed(ETH, oneTime), 0);
    }

    /// The deadline is the deployment's, not the leader's: an entry posted at any time is served by FORCE_DELAY + WINDOW.
    function test_theDeadlineIsForceDelayPlusWindowFuzz(uint32 lateBy) public {
        uint256 posted = T0 + 1 + (lateBy % 1 days);
        vm.warp(posted);
        vm.prank(poster);
        chain.force(_spend(4_096));
        Blk memory b = _still();
        uint256 due = posted + chain.FORCE_DELAY() + chain.WINDOW();
        vm.warp(due);
        b.time = due;
        _try(rescuer, _upTo(b, 0), b, TacitBlocksV2.QueueOverdue.selector);
        _try(rescuer, _upTo(b, 1), b, bytes4(0));
    }
}
