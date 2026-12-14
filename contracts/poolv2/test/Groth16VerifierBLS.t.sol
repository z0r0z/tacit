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
            assertFalse(v.verifyProof(bad, pu));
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

    /// The gas a proof can burn is bounded: a point the pairing precompile refuses burns what that call was given (2x its price, the
    /// margin that keeps exits working through a repricing), not 63/64 of the transaction. A bad proof ends well under 700k whatever limit is
    /// offered, and a good one stays near its price.
    function test_aBadProofBurnsABoundedAmount() public view {
        bytes memory pr = _proof(0);
        uint256[8] memory pu = _pub(0);
        bytes memory pt = vm.parseJsonBytes(json, ".offCurveG1");
        uint256 g = gasleft();
        assertFalse(v.verifyProof(_replace(pr, 384, pt), pu)); // C off the curve: the pairing call fails
        uint256 bad = g - gasleft();
        g = gasleft();
        assertTrue(v.verifyProof(pr, pu));
        uint256 good = g - gasleft();
        assertLt(bad, 700_000);
        assertLt(good, 300_000);
        assertGt(bad, good); // the failed call burned its whole allowance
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
