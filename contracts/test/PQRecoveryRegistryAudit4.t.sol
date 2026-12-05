// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import "../src/PQRecoveryRegistry.sol";

/// 7702 delegate that registers an attacker-chosen key whenever the EOA receives ETH.
contract HookDelegate {
    PQRecoveryRegistry public immutable reg;
    constructor(PQRecoveryRegistry r) { reg = r; }
    receive() external payable {
        reg.register(0x01, keccak256("attacker pk"), bytes32(0));
    }
}

/// An unrelated dapp the EOA calls: pays the caller (like a withdraw/claim).
contract Payer {
    function withdraw() external {
        (bool ok,) = msg.sender.call{value: 1}("");
        require(ok);
    }
    receive() external payable {}
}

contract PQRecoveryRegistryAudit4 is Test {
    PQRecoveryRegistry reg;
    uint256 pk = 0xA11CE;
    address eoa;

    function setUp() public {
        vm.warp(1_000_000);
        reg = new PQRecoveryRegistry();
        eoa = vm.addr(pk);
    }

    function _sig(address acct, uint8 alg, bytes32 c, bytes32 r, uint256 dl) internal view returns (bytes memory) {
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                reg.domainSeparator(),
                keccak256(abi.encode(reg.REGISTER_TYPEHASH(), acct, alg, c, r, dl))
            )
        );
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(rr, s, v);
    }

    /// F1 (fixed): a 7702 delegate running inside a tx the EOA sent can register, but never with keyAuthorized.
    /// Run with --evm-version prague.
    function test_7702DelegateInSelfSentTx_notKeyAuthorized() public {
        HookDelegate hook = new HookDelegate(reg);
        Payer payer = new Payer();
        vm.deal(address(payer), 1 ether);
        vm.signAndAttachDelegation(address(hook), pk);
        assertEq(eoa.code.length, 23);

        vm.prank(eoa, eoa);
        payer.withdraw();

        PQRecoveryRegistry.Entry memory e = reg.entryOf(eoa);
        assertEq(e.commitment, keccak256("attacker pk"));
        assertFalse(e.keyAuthorized, "delegate code must not earn keyAuthorized");
    }

    /// F1 (fixed): a plain EOA sending its own register still earns keyAuthorized; a delegated one signs instead.
    function test_plainEoaRegisterKeyAuthorized_delegatedSigns() public {
        vm.prank(eoa, eoa);
        reg.register(1, bytes32(uint256(0xA)), bytes32(0));
        assertTrue(reg.entryOf(eoa).keyAuthorized);

        uint256 pk2 = 0xB0B;
        address eoa2 = vm.addr(pk2);
        HookDelegate hook = new HookDelegate(reg);
        vm.signAndAttachDelegation(address(hook), pk2);
        vm.prank(eoa2, eoa2);
        reg.register(1, bytes32(uint256(0xA)), bytes32(0));
        assertFalse(reg.entryOf(eoa2).keyAuthorized);
    }

    /// F2 (fixed): a signature always expires before the earliest rotation, so it cannot be replayed as a contest.
    function test_noReplayAfterRotation_atBoundary() public {
        bytes32 secret = keccak256("s");
        bytes32 rh = reg.rotationHashOf(eoa, secret);
        uint256 R = block.timestamp;

        uint256 dl = R + 7 days; // the old boundary is now refused
        bytes memory sig = _sig(eoa, 1, bytes32(uint256(0xA)), rh, dl);
        vm.expectRevert(PQRecoveryRegistry.BadDeadline.selector);
        reg.registerFor(eoa, 1, bytes32(uint256(0xA)), rh, dl, sig);

        dl = R + 7 days - 1;
        sig = _sig(eoa, 1, bytes32(uint256(0xA)), rh, dl);
        reg.registerFor(eoa, 1, bytes32(uint256(0xA)), rh, dl, sig);
        reg.seal(reg.sealOf(eoa, 2, bytes32(uint256(0xB)), bytes32(0), secret));

        vm.warp(R + 7 days - 1);
        vm.expectRevert(PQRecoveryRegistry.SealTooYoung.selector);
        reg.rotate(eoa, 2, bytes32(uint256(0xB)), bytes32(0), secret);

        vm.warp(R + 7 days);
        reg.rotate(eoa, 2, bytes32(uint256(0xB)), bytes32(0), secret);
        vm.prank(address(0xBAD));
        vm.expectRevert(PQRecoveryRegistry.BadDeadline.selector);
        reg.registerFor(eoa, 1, bytes32(uint256(0xA)), rh, dl, sig);
        assertEq(reg.entryOf(eoa).contestedAt, 0);
    }

    /// F3: a conflicting signature can be replayed by anyone until its deadline: event spam, no state change.
    function test_contestReplaySpam_onlyEvents() public {
        vm.prank(eoa, eoa);
        reg.register(1, bytes32(uint256(0xA)), bytes32(0));
        uint256 dl = block.timestamp + 1 days;
        bytes memory sig = _sig(eoa, 1, bytes32(uint256(0xC)), bytes32(0), dl);
        reg.registerFor(eoa, 1, bytes32(uint256(0xC)), bytes32(0), dl, sig);
        uint64 first = reg.entryOf(eoa).contestedAt;
        bytes32 w = vm.load(address(reg), bytes32(uint256(keccak256(abi.encode(eoa, uint256(0)))) + 2));
        for (uint256 i; i < 20; ++i) {
            vm.warp(block.timestamp + 60);
            vm.expectEmit(address(reg));
            emit PQRecoveryRegistry.Contested(eoa, 1, bytes32(uint256(0xC)), true);
            reg.registerFor(eoa, 1, bytes32(uint256(0xC)), bytes32(0), dl, sig);
        }
        assertEq(reg.entryOf(eoa).contestedAt, first);
        assertEq(vm.load(address(reg), bytes32(uint256(keccak256(abi.encode(eoa, uint256(0)))) + 2)), w);
    }

    /// P1/P2 fuzz: any sequence of second registrations never changes anything but contestedAt, set once.
    function testFuzz_contestsNeverMoveEntry(bytes32[4] memory cs, uint8[4] memory algs, uint32[4] memory dts) public {
        vm.prank(eoa, eoa);
        reg.register(1, bytes32(uint256(0xA)), keccak256("r"));
        PQRecoveryRegistry.Entry memory before = reg.entryOf(eoa);
        uint64 firstContest;
        for (uint256 i; i < 4; ++i) {
            vm.warp(block.timestamp + 1 + dts[i]);
            bool same = cs[i] == bytes32(uint256(0xA)) && algs[i] == 1;
            vm.prank(eoa, address(uint160(i))); // also through code (origin != sender)
            try reg.register(algs[i], cs[i], keccak256(abi.encode(i))) {
                assertTrue(!same && algs[i] != 0 && cs[i] != 0);
                if (firstContest == 0) firstContest = uint64(block.timestamp);
            } catch {}
            PQRecoveryRegistry.Entry memory a = reg.entryOf(eoa);
            assertEq(a.commitment, before.commitment);
            assertEq(a.rotationHash, before.rotationHash);
            assertEq(a.registeredAt, before.registeredAt);
            assertEq(a.updatedAt, before.updatedAt);
            assertEq(a.nonce, before.nonce);
            assertEq(a.alg, before.alg);
            assertEq(a.keyAuthorized, before.keyAuthorized);
            assertEq(a.contestedAt, firstContest);
        }
    }

    /// P5 with every field at its max width.
    function test_layoutMaxWidths() public {
        bytes32 secret = keccak256("s");
        vm.warp(type(uint64).max - 30 days);
        bytes32 rh0 = reg.rotationHashOf(eoa, secret);
        vm.prank(eoa, eoa);
        reg.register(0xff, bytes32(uint256(1)), rh0);
        reg.seal(reg.sealOf(eoa, 0xfe, bytes32(uint256(2)), bytes32(0), secret));
        bytes32 sh = reg.sealOf(eoa, 0xfe, bytes32(uint256(2)), bytes32(0), secret);
        vm.warp(block.timestamp + 7 days);
        vm.prank(eoa, address(1));
        reg.register(0x01, bytes32(uint256(3)), 0); // contest
        reg.rotate(eoa, 0xfe, bytes32(uint256(2)), bytes32(0), secret);
        uint256 base = uint256(keccak256(abi.encode(eoa, uint256(0))));
        uint256 w = uint256(vm.load(address(reg), bytes32(base + 2)));
        PQRecoveryRegistry.Entry memory e = reg.entryOf(eoa);
        assertEq(vm.load(address(reg), bytes32(base)), e.commitment);
        assertEq(uint64(w), e.registeredAt);
        assertEq(uint64(w >> 64), e.updatedAt);
        assertEq(uint32(w >> 128), 1);
        assertEq(uint8(w >> 160), 0xfe);
        assertEq(uint8(w >> 168), 1);
        assertEq(uint64(w >> 176), e.contestedAt);
        assertEq(w >> 240, 0);
        assertEq(uint256(vm.load(address(reg), keccak256(abi.encode(sh, uint256(1))))), reg.sealedAt(sh));
        bytes32 spentKey = keccak256(abi.encode(reg.rotationHashOf(eoa, secret), uint256(2)));
        assertEq(uint256(vm.load(address(reg), spentKey)), 1);
    }
}
