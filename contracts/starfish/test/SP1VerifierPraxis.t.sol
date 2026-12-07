// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";
import {SP1BlockVerifier} from "../src/SP1BlockVerifier.sol";
import {Verifier as SuccinctV610} from "./sp1-v6.1.0/v6.1.0/Groth16Verifier.sol";

/// The SP1 verifier over the Tacit Praxis ceremony's key, checked against the ceremony's own files (`ceremony-phase2/final`):
/// its Groth16 verifier is the sealed file byte for byte, its hash is the sealed key's, and the ceremony's sample proof (SP1's
/// sample witness proven with the sealed key) verifies under it and under no other key.
contract SP1VerifierPraxisTest is Test {
    SP1VerifierPraxis v;
    uint256[8] proof;
    uint256[5] inputs;
    /// The sample as SP1 encodes a proof after its selector: exit code, vk root, nonce, the Groth16 proof.
    bytes encoded;

    function setUp() public {
        v = new SP1VerifierPraxis();
        string memory j = vm.readFile("test/fixtures/praxis-sample-proof.json");
        string[] memory pis = vm.parseJsonStringArray(j, ".public_inputs");
        for (uint256 i; i < 5; ++i) {
            inputs[i] = vm.parseUint(pis[i]);
        }
        encoded = vm.parseBytes(string.concat("0x", vm.parseJsonString(j, ".encoded_proof")));
        (uint256 exitCode, uint256 vkRoot, uint256 nonce, uint256[8] memory p) =
            abi.decode(encoded, (uint256, uint256, uint256, uint256[8]));
        assertEq(exitCode, inputs[2], "the encoding carries the sample's exit code");
        assertEq(vkRoot, inputs[3], "and its vk root");
        assertEq(nonce, inputs[4], "and its nonce");
        proof = p;
    }

    function test_theVerifierIsTheSealedOne() public view {
        assertEq(
            sha256(vm.readFileBinary("src/sp1-praxis/Groth16Verifier.sol")),
            0x735d68a63b2e29d5e3962bde304ec48476abcbb15af58bd9ffec308f18188785,
            "ceremony-phase2/final/Groth16Verifier.sol"
        );
        assertEq(sha256(vm.readFileBinary("test/fixtures/praxis-groth16_vk.bin")), v.VERIFIER_HASH(), "the sealed key's hash");
    }

    function test_theSampleVerifiesUnderTheSealedKeyAndNoOther() public {
        v.verifyProof(proof, inputs);
        SuccinctV610 succinct = new SuccinctV610();
        vm.expectRevert();
        succinct.verifyProof(proof, inputs);
    }

    function test_aChangedInputIsRefused() public {
        for (uint256 i; i < 5; ++i) {
            uint256[5] memory changed = inputs;
            changed[i] += 1;
            vm.expectRevert();
            v.verifyProof(proof, changed);
        }
        uint256[8] memory bent = proof;
        bent[7] ^= 1;
        vm.expectRevert();
        v.verifyProof(bent, inputs);
    }

    function test_theWrapperChecksTheKeyTheExitAndTheRoot() public {
        bytes32 program = bytes32(inputs[0]);
        bytes memory pv = hex"00";
        bytes4 key = bytes4(v.VERIFIER_HASH());
        // the sample's vk root is SP1's test root, not v6.1.0's: a real program's proof carries VK_ROOT
        vm.expectRevert(SP1VerifierPraxis.InvalidVkRoot.selector);
        v.verifyProof(program, pv, abi.encodePacked(key, encoded));
        vm.expectRevert(abi.encodeWithSelector(SP1VerifierPraxis.WrongVerifierSelector.selector, bytes4(0x4388a21c), key));
        v.verifyProof(program, pv, abi.encodePacked(bytes4(0x4388a21c), encoded));
        bytes memory exited = abi.encode(uint256(1), inputs[3], inputs[4], proof);
        vm.expectRevert(SP1VerifierPraxis.InvalidExitCode.selector);
        v.verifyProof(program, pv, abi.encodePacked(key, exited));
        // with v6.1.0's root the sample's proof no longer matches its inputs
        bytes memory rooted = abi.encode(uint256(0), uint256(v.VK_ROOT()), inputs[4], proof);
        vm.expectRevert();
        v.verifyProof(program, pv, abi.encodePacked(key, rooted));
    }

    function test_theBlockLegRefusesWithoutReverting() public {
        SP1BlockVerifier leg = new SP1BlockVerifier(v, bytes32(inputs[0]));
        assertFalse(leg.verify(hex"00", abi.encodePacked(bytes4(v.VERIFIER_HASH()), encoded)));
        assertFalse(leg.verify(hex"00", hex"37a9"), "a proof too short to name its key");
    }
}
