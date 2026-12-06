// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IBlockVerifier} from "./TacitBlocksV2.sol";

/// @notice SP1's on-chain verifier (gateway or a version's verifier): reverts unless `proofBytes` proves `publicValues` under the
///         program `programVKey`.
interface ISP1Verifier {
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

/// @title SP1BlockVerifier
/// @notice TacitBlocksV2's SP1 leg: a block proof checked by SP1's verifier against the one block program it pins. This is the
///         path the live chain uses (an SP1 STARK wrapped in Groth16 over BN254), kept beside the hash-based leg so that a forged
///         block needs both broken.
contract SP1BlockVerifier is IBlockVerifier {
    ISP1Verifier public immutable SP1;
    /// @notice The block program's verifying key hash.
    bytes32 public immutable PROGRAM_VKEY;

    constructor(ISP1Verifier sp1, bytes32 programVKey) {
        require(address(sp1).code.length != 0 && programVKey != bytes32(0));
        SP1 = sp1;
        PROGRAM_VKEY = programVKey;
    }

    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool) {
        try SP1.verifyProof(PROGRAM_VKEY, publicValues, proof) {
            return true;
        } catch {
            return false;
        }
    }
}
