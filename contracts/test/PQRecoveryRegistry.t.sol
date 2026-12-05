// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {PQRecoveryRegistry} from "../src/PQRecoveryRegistry.sol";

contract PQRecoveryRegistryTest is Test {
    PQRecoveryRegistry reg;
    address alice = makeAddr("alice");
    address attacker = makeAddr("attacker");
    bytes pk = hex"aabbccdd";
    bytes32 constant S1 = keccak256("secret-1");
    bytes32 constant S2 = keccak256("secret-2");

    function setUp() public {
        reg = new PQRecoveryRegistry();
        vm.warp(1_000_000);
    }

    function _register() internal returns (bytes32 c) {
        c = reg.commitmentOf(1, pk);
        bytes32 r = reg.rotationHashOf(alice, S1); // compute before prank: a view call would consume it
        vm.prank(alice);
        reg.register(1, c, r);
    }

    function test_commitmentFormat() public view {
        assertEq(reg.commitmentOf(1, pk), keccak256(abi.encodePacked(uint8(1), pk)));
    }

    function test_register() public {
        bytes32 c = _register();
        PQRecoveryRegistry.Entry memory e = reg.entryOf(alice);
        assertEq(e.commitment, c);
        assertEq(e.alg, 1);
        assertEq(e.registeredAt, 1_000_000);
        assertTrue(reg.registeredBy(alice, 1_000_000));
        assertFalse(reg.registeredBy(alice, 999_999));
        assertFalse(reg.registeredBy(attacker, 1e9));
    }

    function test_registerOnce_ecdsaCannotOverwrite() public {
        _register();
        // Models a quantum attacker who can sign as alice: a second register always fails.
        vm.prank(alice);
        vm.expectRevert(PQRecoveryRegistry.AlreadyRegistered.selector);
        reg.register(1, bytes32(uint256(1)), bytes32(uint256(2)));
    }

    function test_badInput() public {
        vm.startPrank(alice);
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.register(0, bytes32(uint256(1)), bytes32(uint256(1)));
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.register(1, 0, bytes32(uint256(1)));
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.register(1, bytes32(uint256(1)), 0);
    }

    function test_rotate() public {
        _register();
        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 2, c2, next, S1));
        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        vm.prank(attacker); // a sponsor may submit; the secret is the authority
        reg.rotate(alice, 2, c2, next, S1);
        PQRecoveryRegistry.Entry memory e = reg.entryOf(alice);
        assertEq(e.commitment, c2);
        assertEq(e.alg, 2);
        assertEq(e.nonce, 1);
        assertEq(e.registeredAt, 1_000_000); // the cutoff anchor never moves
        assertEq(e.rotationHash, next);
    }

    function test_rotate_wrongSecret() public {
        _register();
        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 2, c2, next, S2));
        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        vm.expectRevert(PQRecoveryRegistry.WrongSecret.selector);
        reg.rotate(alice, 2, c2, next, S2);
    }

    function test_rotate_needsAgedSeal() public {
        _register();
        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        vm.expectRevert(PQRecoveryRegistry.SealTooYoung.selector);
        reg.rotate(alice, 2, c2, next, S1);
        reg.seal(reg.sealOf(alice, 2, c2, next, S1));
        vm.warp(block.timestamp + reg.ROTATION_DELAY() - 1);
        vm.expectRevert(PQRecoveryRegistry.SealTooYoung.selector);
        reg.rotate(alice, 2, c2, next, S1);
    }

    /// The attacker sees S1 in the owner's reveal and seals their own key. Their seal is too young, and once
    /// the owner's reveal lands S1 is spent, so the attacker's seal is useless.
    function test_frontrunRevealFails() public {
        _register();
        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 2, c2, next, S1));
        vm.warp(block.timestamp + reg.ROTATION_DELAY());

        bytes32 cA = reg.commitmentOf(2, hex"dead");
        bytes32 nextA = reg.rotationHashOf(alice, keccak256("attacker"));
        reg.seal(reg.sealOf(alice, 2, cA, nextA, S1));
        vm.expectRevert(PQRecoveryRegistry.SealTooYoung.selector);
        reg.rotate(alice, 2, cA, nextA, S1);

        reg.rotate(alice, 2, c2, next, S1);
        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        vm.expectRevert(PQRecoveryRegistry.WrongSecret.selector);
        reg.rotate(alice, 2, cA, nextA, S1);
    }

    function test_staleSealRejectedAfterRotation() public {
        _register();
        // A seal for the secret-2 epoch, made before secret 2 became live.
        bytes32 c3 = reg.commitmentOf(3, hex"33");
        bytes32 next3 = reg.rotationHashOf(alice, keccak256("s3"));
        reg.seal(reg.sealOf(alice, 3, c3, next3, S2));

        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 2, c2, next, S1));
        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        reg.rotate(alice, 2, c2, next, S1);

        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        vm.expectRevert(PQRecoveryRegistry.SealPredatesUpdate.selector);
        reg.rotate(alice, 3, c3, next3, S2);
    }

    function test_rotationHashBindsAccountAndChain() public {
        assertTrue(reg.rotationHashOf(alice, S1) != reg.rotationHashOf(attacker, S1));
        bytes32 h = reg.rotationHashOf(alice, S1);
        vm.chainId(10);
        assertTrue(reg.rotationHashOf(alice, S1) != h);
    }

    /// No secret other than the registered one rotates the entry, even with a correctly aged seal.
    function testFuzz_wrongSecretNeverRotates(bytes32 guess) public {
        vm.assume(guess != S1);
        _register();
        bytes32 c2 = reg.commitmentOf(2, hex"1234");
        bytes32 next = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 2, c2, next, guess));
        vm.warp(block.timestamp + reg.ROTATION_DELAY());
        vm.expectRevert(PQRecoveryRegistry.WrongSecret.selector);
        reg.rotate(alice, 2, c2, next, guess);
    }

    /// Registering from any other address never touches alice's entry.
    function testFuzz_registerOnlyWritesSender(address other, bytes32 c, bytes32 r) public {
        vm.assume(other != alice && c != 0 && r != 0);
        bytes32 mine = _register();
        vm.prank(other);
        reg.register(3, c, r);
        assertEq(reg.entryOf(alice).commitment, mine);
        assertEq(reg.entryOf(other).commitment, c);
    }

    function test_doubleSeal() public {
        reg.seal(bytes32(uint256(7)));
        vm.expectRevert(PQRecoveryRegistry.AlreadySealed.selector);
        reg.seal(bytes32(uint256(7)));
    }
}
