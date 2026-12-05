// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {PQRecoveryRegistry} from "../src/PQRecoveryRegistry.sol";


/// Everything that decides who controls the entry. `contestedAt` is excluded on purpose: a dispute may be recorded,
/// but it never changes the commitment, the key, the secret or the registration time.
function coreOf(PQRecoveryRegistry.Entry memory e) pure returns (bytes32) {
    return keccak256(abi.encode(e.commitment, e.rotationHash, e.registeredAt, e.updatedAt, e.nonce, e.alg, e.keyAuthorized));
}

contract AuditTest is Test {
    PQRecoveryRegistry reg;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address attacker = makeAddr("attacker");
    bytes32 constant S1 = keccak256("secret-1");
    bytes32 constant S2 = keccak256("secret-2");
    bytes32 constant SA = keccak256("attacker-secret");
    uint256 D;

    function setUp() public {
        reg = new PQRecoveryRegistry();
        vm.warp(1_000_000);
        D = reg.ROTATION_DELAY();
    }

    function _reg(address who, bytes32 secret) internal {
        bytes32 r = reg.rotationHashOf(who, secret);
        vm.prank(who);
        reg.register(1, keccak256("c1"), r);
    }

    // ---- spec test vectors ----
    function test_vectors() public {
        vm.chainId(1);
        address a = address(1);
        bytes32 s = bytes32(0x1111111111111111111111111111111111111111111111111111111111111111);
        bytes32 n = bytes32(0x2222222222222222222222222222222222222222222222222222222222222222);
        assertEq(reg.ROTATION_TAG(), 0x5b9acc0dcd36a62b367ebaad5855bca5dce6feecca208aaa41d631d79ccdd0ef);
        assertEq(reg.SEAL_TAG(), 0xceab92070aa4aa79d2d6cd2b5a28e03c653dd3a4f8ab777f40f64e590ed5832d);
        bytes32 c = reg.commitmentOf(1, hex"aabbccdd");
        assertEq(c, 0xb22c9c1b6aa397011057df77b9353dcf86a8f3ea68a1c71e5070ed941a08fdcf);
        // The rotation and seal hashes include the registry's address: check them at the real deployment address.
        PQRecoveryRegistry live = PQRecoveryRegistry(0x0000000000002128fD14004c9f5EA831e93f2022);
        vm.etch(address(live), address(reg).code);
        assertEq(live.rotationHashOf(a, s), 0xbba4c63cd84a5354ae49b8b8d6e18ba1e41da24df60005bbb1bfa88eeb6f9c79);
        assertEq(live.sealOf(a, 2, c, n, s), 0x4ec1740b4c43a1b041681baafd88e84a7f5fefb324570951eca4e212e2241395);
    }

    // ---- storage layout, as a fork would read it ----
    function test_storageSlots() public {
        vm.warp(0x1122334455);
        bytes32 r = reg.rotationHashOf(alice, S1);
        vm.prank(alice);
        reg.register(0x13, keccak256("c1"), r);
        bytes32 c2 = keccak256("c2");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        bytes32 sh = reg.sealOf(alice, 0x12, c2, n2, S1);
        reg.seal(sh);
        vm.warp(block.timestamp + D);
        reg.rotate(alice, 0x12, c2, n2, S1);

        bytes32 base = keccak256(abi.encode(alice, uint256(0)));
        assertEq(vm.load(address(reg), base), c2);
        assertEq(vm.load(address(reg), bytes32(uint256(base) + 1)), n2);
        uint256 w = uint256(vm.load(address(reg), bytes32(uint256(base) + 2)));
        assertEq(uint64(w), 0x1122334455); // registeredAt bits 0..63
        assertEq(uint64(w >> 64), 0x1122334455 + D); // updatedAt bits 64..127
        assertEq(uint32(w >> 128), 1); // nonce bits 128..159
        assertEq(uint8(w >> 160), 0x12); // alg bits 160..167
        assertEq(w >> 168, 0); // rest zero
        assertEq(uint256(vm.load(address(reg), keccak256(abi.encode(sh, uint256(1))))), 0x1122334455);
    }

    // ---- F1: same secret on two accounts (spec suggests seed-derived secret) ----
    function test_sharedSecretAcrossAccounts_revealOnAStealsB() public {
        _reg(alice, S1);
        _reg(bob, S1); // same seed-derived secret, different account
        bytes32 c2 = keccak256("alice-new");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 1, c2, n2, S1));
        vm.warp(block.timestamp + D);
        reg.rotate(alice, 1, c2, n2, S1); // S1 now public

        // attacker uses S1 against bob
        bytes32 cA = keccak256("attacker-key");
        bytes32 nA = reg.rotationHashOf(bob, SA);
        reg.seal(reg.sealOf(bob, 1, cA, nA, S1));
        vm.warp(block.timestamp + D);
        vm.prank(attacker);
        reg.rotate(bob, 1, cA, nA, S1);
        assertEq(reg.entryOf(bob).commitment, cA);
    }

    // ---- F1b: same secret on two chains (same registry address) ----
    function test_sharedSecretAcrossChains() public {
        PQRecoveryRegistry regL2 = new PQRecoveryRegistry();
        vm.chainId(1);
        _reg(alice, S1);
        vm.chainId(10);
        bytes32 r10 = regL2.rotationHashOf(alice, S1);
        vm.prank(alice);
        regL2.register(1, keccak256("c1"), r10);

        vm.chainId(1);
        bytes32 c2 = keccak256("alice-new");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 1, c2, n2, S1));
        vm.warp(block.timestamp + D);
        reg.rotate(alice, 1, c2, n2, S1);

        vm.chainId(10);
        bytes32 cA = keccak256("attacker-key");
        bytes32 nA = regL2.rotationHashOf(alice, SA);
        regL2.seal(regL2.sealOf(alice, 1, cA, nA, S1));
        vm.warp(block.timestamp + D);
        regL2.rotate(alice, 1, cA, nA, S1);
        assertEq(regL2.entryOf(alice).commitment, cA);
    }

    // ---- F2: nextRotationHash == current rotationHash keeps a now-public secret live ----
    function test_rotateKeepingSameSecret_refused() public {
        _reg(alice, S1);
        bytes32 c2 = keccak256("alice-new");
        bytes32 same = reg.rotationHashOf(alice, S1);
        reg.seal(reg.sealOf(alice, 1, c2, same, S1));
        vm.warp(block.timestamp + D);
        // Hardened: keeping the same hash would leave the revealed secret live, so it is refused.
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.rotate(alice, 1, c2, same, S1);
    }

    // ---- F3: a reveal that reverts (no/mismatched seal) still publishes the secret; attacker wins the race ----
    function test_failedRevealLeaksSecret() public {
        _reg(alice, S1);
        bytes32 c2 = keccak256("alice-new");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        // owner's seal tx never landed (or params differ); reveal reverts but calldata is public
        vm.expectRevert(PQRecoveryRegistry.SealTooYoung.selector);
        reg.rotate(alice, 1, c2, n2, S1);
        // attacker seals first (same block, ordered ahead); owner reseals in same block
        bytes32 cA = keccak256("attacker-key");
        bytes32 nA = reg.rotationHashOf(alice, SA);
        reg.seal(reg.sealOf(alice, 1, cA, nA, S1));
        reg.seal(reg.sealOf(alice, 1, c2, n2, S1));
        vm.warp(block.timestamp + D);
        reg.rotate(alice, 1, cA, nA, S1); // attacker lands first at maturity
        assertEq(reg.entryOf(alice).commitment, cA);
        vm.expectRevert(PQRecoveryRegistry.WrongSecret.selector);
        reg.rotate(alice, 1, c2, n2, S1);
    }

    // ---- F4: spec says rotate MUST revert on any zero argument; secret = 0 is accepted ----
    function test_zeroSecretRefused() public {
        _reg(alice, bytes32(0));
        bytes32 c2 = keccak256("c2");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 1, c2, n2, bytes32(0)));
        vm.warp(block.timestamp + D);
        // Hardened: a zero secret is guessable, so it can never authorize a rotation.
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.rotate(alice, 1, c2, n2, bytes32(0));
    }

    // ---- F5: timestamp 0 (test chains / devnets) makes the entry re-registrable ----
    function test_timestampZeroReRegister() public {
        vm.warp(0);
        _reg(alice, S1);
        vm.prank(alice);
        reg.register(1, keccak256("other"), keccak256("x"));
        assertEq(reg.entryOf(alice).commitment, keccak256("other"));
    }

    // ---- Front-run of the owner's seal tx with the same hash: harmless, same timestamp ----
    function test_sealFrontrunSameHash() public {
        _reg(alice, S1);
        bytes32 c2 = keccak256("alice-new");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        bytes32 sh = reg.sealOf(alice, 1, c2, n2, S1);
        vm.prank(attacker);
        reg.seal(sh);
        vm.expectRevert(PQRecoveryRegistry.AlreadySealed.selector);
        reg.seal(sh);
        vm.warp(block.timestamp + D);
        reg.rotate(alice, 1, c2, n2, S1);
        assertEq(reg.entryOf(alice).commitment, c2);
    }

    // ---- Same-timestamp: owner's own reveal + attacker seal in same block cannot win ----
    function test_sameBlockAttackerSealAfterReveal() public {
        _reg(alice, S1);
        bytes32 c2 = keccak256("alice-new");
        bytes32 n2 = reg.rotationHashOf(alice, S2);
        reg.seal(reg.sealOf(alice, 1, c2, n2, S1));
        vm.warp(block.timestamp + D);
        bytes32 cA = keccak256("attacker-key");
        bytes32 nA = reg.rotationHashOf(alice, SA);
        reg.seal(reg.sealOf(alice, 1, cA, nA, S1)); // same timestamp as reveal
        reg.rotate(alice, 1, c2, n2, S1);
        vm.warp(block.timestamp + D);
        vm.expectRevert(PQRecoveryRegistry.WrongSecret.selector);
        reg.rotate(alice, 1, cA, nA, S1);
    }

    // ---- Fuzz: msg.sender = victim, any call sequence without the secret, never changes the entry ----
    function testFuzz_victimSenderCannotTouch(uint8 alg, bytes32 c, bytes32 r, bytes32 guess, bytes32 sh, uint32 dt)
        public
    {
        vm.assume(guess != S1);
        _reg(alice, S1);
        PQRecoveryRegistry.Entry memory before = reg.entryOf(alice);
        vm.startPrank(alice);
        try reg.register(alg, c, r) {} catch {}
        try reg.seal(sh) {} catch {}
        try reg.seal(reg.sealOf(alice, alg, c, r, guess)) {} catch {}
        vm.warp(block.timestamp + uint256(dt) + D);
        try reg.rotate(alice, alg, c, r, guess) {} catch {}
        vm.stopPrank();
        assertEq(coreOf(reg.entryOf(alice)), coreOf(before));
    }
}

contract Handler is Test {
    PQRecoveryRegistry public reg;
    address public alice;
    bytes32 constant S1 = keccak256("secret-1");
    bytes32[] guesses;

    constructor(PQRecoveryRegistry r, address a) {
        reg = r;
        alice = a;
    }

    function asVictimRegister(uint8 alg, bytes32 c, bytes32 h) external {
        vm.prank(alice);
        try reg.register(alg, c, h) {} catch {}
    }

    function sealAny(bytes32 sh) external {
        vm.prank(alice);
        try reg.seal(sh) {} catch {}
    }

    function sealGuess(uint8 alg, bytes32 c, bytes32 n, bytes32 g) external {
        if (g == S1) g = bytes32(uint256(g) ^ 1);
        guesses.push(g);
        try reg.seal(reg.sealOf(alice, alg, c, n, g)) {} catch {}
    }

    function rotateGuess(uint8 alg, bytes32 c, bytes32 n, bytes32 g, uint256 i) external {
        if (guesses.length > 0 && i % 2 == 0) g = guesses[i % guesses.length];
        if (g == S1) g = bytes32(uint256(g) ^ 1);
        vm.prank(alice);
        try reg.rotate(alice, alg, c, n, g) {} catch {}
    }

    function warp(uint32 dt) external {
        vm.warp(block.timestamp + dt);
    }
}

contract AuditInvariant is Test {
    PQRecoveryRegistry reg;
    Handler h;
    address alice = makeAddr("alice");
    bytes32 snap;

    function setUp() public {
        reg = new PQRecoveryRegistry();
        vm.warp(1_000_000);
        bytes32 r = reg.rotationHashOf(alice, keccak256("secret-1"));
        vm.prank(alice);
        reg.register(1, keccak256("c1"), r);
        snap = coreOf(reg.entryOf(alice));
        h = new Handler(reg, alice);
        targetContract(address(h));
    }

    function invariant_entryUnchangedWithoutSecret() public view {
        assertEq(coreOf(reg.entryOf(alice)), snap);
    }
}
