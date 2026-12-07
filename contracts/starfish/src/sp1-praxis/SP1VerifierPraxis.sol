// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Verifier} from "./Groth16Verifier.sol";
import {ISP1Verifier} from "../SP1BlockVerifier.sol";

/// @title SP1VerifierPraxis
/// @notice SP1's v6.1.0 Groth16 verifier (Succinct Labs' `SP1VerifierGroth16`, MIT) over the key the Tacit Praxis ceremony
///         sealed: the same SP1 v6.1.0 Groth16 circuit, its Phase 2 carried on from Succinct's 18 contributions (phase2-17) to
///         283 (phase2-282, sealed with Bitcoin block 978,520). `Groth16Verifier.sol` beside it is the ceremony's file byte for
///         byte (`ceremony-phase2/final/Groth16Verifier.sol`, SHA-256 735d68a6…). Any SP1 v6.x program proven with that key
///         verifies here; a proof made with Succinct's key does not, nor does one made with this key verify on Succinct's
///         verifier: each proof names its key's hash in its first 4 bytes, and the keys differ.
contract SP1VerifierPraxis is Verifier, ISP1Verifier {
    /// @notice The proof's first 4 bytes name another key.
    error WrongVerifierSelector(bytes4 received, bytes4 expected);
    /// @notice The program did not exit with code 0.
    error InvalidExitCode();
    /// @notice The proof is not over SP1 v6.1.0's recursion programs.
    error InvalidVkRoot();

    /// @notice The SP1 circuit version the key is for.
    function VERSION() external pure returns (string memory) {
        return "v6.1.0";
    }

    /// @notice SHA-256 of the ceremony's `groth16_vk.bin`.
    function VERIFIER_HASH() public pure returns (bytes32) {
        return 0x37a970087109bf93d0aa5abb39ad925e967e977553713fad35923e9dc67a6654;
    }

    /// @notice SP1 v6.1.0's recursion vk root, the same under every key of the circuit.
    function VK_ROOT() public pure returns (bytes32) {
        return 0x002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352;
    }

    /// @notice The public values as one BN254 scalar, as SP1 commits them: SHA-256 with the top three bits cleared.
    function hashPublicValues(bytes calldata publicValues) public pure returns (bytes32) {
        return sha256(publicValues) & bytes32(uint256((1 << 253) - 1));
    }

    /// @notice Reverts unless `proofBytes` (this key's 4-byte selector, then exit code, vk root, nonce and the Groth16 proof,
    ///         ABI-encoded) proves `publicValues` under the program `programVKey`.
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view {
        bytes4 received = bytes4(proofBytes[:4]);
        bytes4 expected = bytes4(VERIFIER_HASH());
        if (received != expected) revert WrongVerifierSelector(received, expected);
        (uint256 exitCode, uint256 vkRoot, uint256 nonce, uint256[8] memory proof) =
            abi.decode(proofBytes[4:], (uint256, uint256, uint256, uint256[8]));
        if (exitCode != 0) revert InvalidExitCode();
        if (vkRoot != uint256(VK_ROOT())) revert InvalidVkRoot();
        uint256[5] memory inputs;
        inputs[0] = uint256(programVKey);
        inputs[1] = uint256(hashPublicValues(publicValues));
        inputs[2] = exitCode;
        inputs[3] = vkRoot;
        inputs[4] = nonce;
        this.verifyProof(proof, inputs);
    }
}
