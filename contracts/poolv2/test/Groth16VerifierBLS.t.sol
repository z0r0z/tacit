// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Pub8VerifierBLS} from "./Pub8VerifierBLS.sol";

/// The EIP-2537 Groth16 verifier template (tools/pool-v2/gen-verifier.mjs), on a DEV key for an 8-input test circuit
/// (dapp/circuits/pool-v2/test/pub8.circom; fixture by tools/pool-v2/make-pub8-fixture.mjs). Needs evm_version prague.
contract Groth16VerifierBLSTest is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;

    Pub8VerifierBLS v;
    string json;

    function setUp() public {
        v = new Pub8VerifierBLS();
        json = vm.readFile("test/fixtures/pub8.json");
    }

    function _proof(uint256 i) internal view returns (bytes memory) {
        return vm.parseJsonBytes(json, string.concat(".proofs[", vm.toString(i), "].proof"));
    }

    function _pub(uint256 i) internal view returns (uint256[8] memory p) {
        uint256[] memory a = vm.parseJsonUintArray(json, string.concat(".proofs[", vm.toString(i), "].pub"));
        for (uint256 k; k < 8; ++k) p[k] = a[k];
    }

    function test_vkHash() public view {
        assertEq(v.VK_HASH(), vm.parseJsonBytes32(json, ".vk_hash"));
        assertEq(v.N_PUBLIC(), 8);
    }

    function test_valid() public view {
        for (uint256 i; i < 3; ++i) assertTrue(v.verifyProof(_proof(i), _pub(i)));
    }

    function test_gas() public {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        uint256 g = gasleft();
        bool ok = v.verifyProof(pr, pu);
        g -= gasleft();
        assertTrue(ok);
        emit log_named_uint("verifyProof gas (8 inputs, incl. call)", g);
    }

    /// Flip one bit in each of A (x, y), B (x.c0, x.c1, y.c0, y.c1) and C (x, y): every one refused.
    function test_flippedBits() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        uint256[8] memory at = [uint256(127), 191, 255, 319, 383, 447, 511, 100];
        for (uint256 k; k < at.length; ++k) {
            bytes memory bad = bytes.concat(pr);
            bad[at[k]] = bytes1(uint8(bad[at[k]]) ^ 1);
            // a flipped bit is either refused (false) or breaks a precompile call, which now burns the gas it was offered
            // and reverts; neither is ever accepted. A bounded stipend keeps the burn small.
            (bool ok, bytes memory out) = address(v).staticcall{gas: 3_000_000}(abi.encodeCall(Pub8VerifierBLS.verifyProof, (bad, pu)));
            assertFalse(ok && abi.decode(out, (bool)));
        }
    }

    /// Changing, swapping or zeroing a public input: refused.
    function test_wrongPublicInputs() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        for (uint256 k; k < 8; ++k) {
            uint256[8] memory bad = pu;
            bad[k] = addmod(bad[k], 1, R);
            assertFalse(v.verifyProof(pr, bad));
        }
        uint256[8] memory sw = pu;
        (sw[0], sw[1]) = (sw[1], sw[0]);
        assertFalse(v.verifyProof(pr, sw));
        // another proof's inputs
        assertFalse(v.verifyProof(pr, _pub(1)));
    }

    /// x + R gives the same MSM result as x, so without the range check it would verify. It must be refused.
    function test_aliasXPlusR() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        uint256 hits;
        for (uint256 k; k < 8; ++k) {
            if (pu[k] > type(uint256).max - R) continue; // x + R would not fit a word
            uint256[8] memory bad = pu;
            bad[k] = pu[k] + R;
            assertFalse(v.verifyProof(pr, bad));
            ++hits;
        }
        assertGt(hits, 0);
        // and the raw MSM really does alias: the precompile result for x and x + R is the same
        assertTrue(_msmAliases(pu[0]));
    }

    function _msmAliases(uint256 x) internal view returns (bool) {
        // generator-ish point: take A from the proof (a G1 point), multiply by x and by x + R
        bytes memory pr = _proof(0);
        bytes memory a = new bytes(128);
        for (uint256 i; i < 128; ++i) a[i] = pr[i];
        (bool ok1, bytes memory r1) = address(0x0c).staticcall(bytes.concat(a, bytes32(x)));
        (bool ok2, bytes memory r2) = address(0x0c).staticcall(bytes.concat(a, bytes32(x + R)));
        return ok1 && ok2 && keccak256(r1) == keccak256(r2);
    }

    function test_publicInputAtLeastR() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        pu[3] = R;
        assertFalse(v.verifyProof(pr, pu));
        pu[3] = type(uint256).max;
        assertFalse(v.verifyProof(pr, pu));
    }

    /// A point on the curve but outside the order-R subgroup, as A and as C: the precompile's subgroup check refuses it.
    function test_offSubgroupPoint() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        bytes memory pt = vm.parseJsonBytes(json, ".offSubgroupG1");
        assertEq(pt.length, 128);
        // the point really is on the curve: G1ADD (no subgroup check) accepts it
        (bool addOk,) = address(0x0b).staticcall(bytes.concat(pt, pt));
        assertTrue(addOk);
        // and the MSM precompile (subgroup check) refuses it
        (bool msmOk,) = address(0x0c).staticcall(bytes.concat(pt, bytes32(uint256(1))));
        assertFalse(msmOk);
        assertFalse(v.verifyProof(_replace(pr, 0, pt), pu));
        assertFalse(v.verifyProof(_replace(pr, 384, pt), pu));
    }

    function test_offCurvePoint() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        bytes memory pt = vm.parseJsonBytes(json, ".offCurveG1");
        assertFalse(v.verifyProof(_replace(pr, 0, pt), pu));
        assertFalse(v.verifyProof(_replace(pr, 384, pt), pu));
    }

    /// The precompile calls are given all the gas left, not a fixed allowance, so a repricing of any of them can never make an honest
    /// proof read as invalid (the verifier is immutable). The visible signature: a proof a precompile refuses burns what it was
    /// offered (this one, a point off the curve, is refused by the pairing call), where an allowance of 2x the price would stop it near
    /// 336k whatever limit was offered; and an honest proof still costs only its price. The burn is paid by the sender of the bad proof.
    function test_precompilesAreGivenAllRemainingGas() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        bytes memory pt = vm.parseJsonBytes(json, ".offCurveG1");
        bytes memory bad = _replace(pr, 384, pt); // C off the curve: the pairing call fails
        uint256 small = _burn(bad, pu, 1_000_000);
        uint256 large = _burn(bad, pu, 4_000_000);
        assertGt(small, 900_000);
        assertGt(large, 3_900_000);
        assertGt(large, small + 2_900_000, "the burn follows the gas offered, not a fixed allowance");
        // a valid proof costs its price whatever it is offered
        assertLt(_burn(pr, pu, 1_000_000), 300_000);
        assertLt(_burn(pr, pu, 4_000_000), 300_000);
    }

    function _burn(bytes memory pr, uint256[8] memory pu, uint256 limit) internal view returns (uint256 used) {
        bytes memory data = abi.encodeCall(Pub8VerifierBLS.verifyProof, (pr, pu));
        address t = address(v);
        uint256 g;
        assembly {
            g := gas()
            pop(staticcall(limit, t, add(data, 32), mload(data), 0, 0))
        }
        used = g - gasleft();
    }

    /// A's y at or above the field modulus Q is refused up front. y = Q used to negate to 0, so A = (0, Q) read as the encoding of
    /// infinity (and ran the whole pairing before failing); y > Q wrapped to a value the pairing precompile refuses, burning all the gas
    /// it was given. Now neither costs more than a few thousand gas.
    function test_aYAtOrAboveTheFieldModulusIsRefusedCheaply() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        bytes memory q = hex"1a0111ea397fe69a4b1ba7b6434bacd764774b84f38512bf6730d2a0f6b0f6241eabfffeb153ffffb9feffffffffaaab";
        bytes memory yQ = _y(q, 0);
        bytes memory yQ1 = _y(q, 1);
        bytes memory yBelow = _y(q, -1); // Q - 1: still a canonical encoding, goes on to the precompiles
        assertFalse(v.verifyProof(_replace(pr, 64, yQ), pu));
        assertFalse(v.verifyProof(_replace(pr, 64, yQ1), pu));
        assertLt(_burn(_replace(pr, 64, yQ), pu, 1_000_000), 60_000, "y = Q: no pairing");
        assertLt(_burn(_replace(pr, 64, yQ1), pu, 1_000_000), 60_000, "y > Q: nothing burned");
        assertGt(_burn(_replace(pr, 64, yBelow), pu, 1_000_000), 100_000, "a canonical y still reaches the precompiles");
        assertTrue(v.verifyProof(pr, pu));
    }

    /// The 64-byte encoding of Q + `d` (d is -1, 0 or 1: the low word ends in 0xab, so it never carries).
    function _y(bytes memory q, int256 d) internal pure returns (bytes memory out) {
        uint256 lo = uint256(bytes32(_tail(q)));
        uint256 hi = uint256(bytes32(_head(q)));
        lo = uint256(int256(lo) + d);
        out = abi.encodePacked(hi, lo);
    }

    function _head(bytes memory q) internal pure returns (bytes memory h) {
        h = new bytes(32);
        for (uint256 i; i < 16; ++i) h[16 + i] = q[i];
    }

    function _tail(bytes memory q) internal pure returns (bytes memory t) {
        t = new bytes(32);
        for (uint256 i; i < 32; ++i) t[i] = q[16 + i];
    }

    /// A = infinity (all zero) and a non-canonical y (y + Q does not fit; set the padding byte instead).
    function test_degenerateA() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        assertFalse(v.verifyProof(_replace(pr, 0, new bytes(128)), pu));
        bytes memory bad = bytes.concat(pr);
        bad[64] = 0x01; // a nonzero byte in y's 16-byte zero padding
        assertFalse(v.verifyProof(bad, pu));
        bad = bytes.concat(pr);
        bad[0] = 0x01; // in x's padding
        assertFalse(v.verifyProof(bad, pu));
    }

    function test_wrongLength() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        assertFalse(v.verifyProof(bytes.concat(pr, hex"00"), pu));
        bytes memory short_ = new bytes(511);
        for (uint256 i; i < 511; ++i) short_[i] = pr[i];
        assertFalse(v.verifyProof(short_, pu));
        assertFalse(v.verifyProof("", pu));
    }

    /// A public-input array of the wrong length cannot even be decoded: the call reverts.
    function test_wrongInputCountReverts() public {
        bytes memory pr = _proof(0);
        uint256[] memory seven = new uint256[](7);
        bytes memory cd = abi.encodeWithSelector(v.verifyProof.selector, pr, seven);
        // cut the call data so the fixed uint256[8] runs past its end
        bytes memory cut = new bytes(4 + 32 + 32 * 7);
        for (uint256 i; i < cut.length; ++i) cut[i] = cd[i];
        (bool ok,) = address(v).staticcall(cut);
        assertFalse(ok);
    }

    function _replace(bytes memory pr, uint256 at, bytes memory pt) internal pure returns (bytes memory out) {
        out = bytes.concat(pr);
        for (uint256 i; i < pt.length; ++i) out[at + i] = pt[i];
    }
}
