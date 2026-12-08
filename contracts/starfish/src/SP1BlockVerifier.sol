// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IBlockVerifier} from "./TacitBlocksV2.sol";

/// @notice SP1's on-chain verifier for one SP1 version (its immutable Groth16 verifier): reverts unless `proofBytes` proves
///         `publicValues` under the program `programVKey`.
interface ISP1Verifier {
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

/// @title SP1BlockVerifier
/// @notice TacitBlocksV2's SP1 leg: a block proof checked by SP1's verifier against the one block program it pins. This is the
///         path the live chain uses (an SP1 STARK wrapped in Groth16 over BN254), kept beside the hash-based leg so that a forged
///         block needs both broken.
///
///         The verifier is a version's own, fixed for good, never SP1's gateway: the gateway's owner may route proofs to verifiers it
///         adds later, so every landing would trust that owner's key. A version's verifier names itself (`VERIFIER_HASH`, whose first
///         four bytes every proof it takes begins with); the gateway has no such hash, so it is refused here.
contract SP1BlockVerifier is IBlockVerifier {
    /// @notice The SP1 version verifier every proof is checked by.
    ISP1Verifier public immutable SP1;
    /// @notice The block program's verifying key hash.
    bytes32 public immutable PROGRAM_VKEY;
    /// @notice The hash `SP1` names itself by.
    bytes32 public immutable SP1_VERIFIER_HASH;

    error BadProgram();
    error NotAVersionsVerifier();

    constructor(ISP1Verifier sp1, bytes32 programVKey) {
        if (address(sp1).code.length == 0 || programVKey == bytes32(0)) revert BadProgram();
        (bool ok, bytes memory ret) = address(sp1).staticcall(abi.encodeWithSignature("VERIFIER_HASH()"));
        if (!ok || ret.length != 32 || abi.decode(ret, (bytes32)) == bytes32(0)) revert NotAVersionsVerifier();
        SP1 = sp1;
        PROGRAM_VKEY = programVKey;
        SP1_VERIFIER_HASH = abi.decode(ret, (bytes32));
    }

    /// @notice True when `proof` proves `publicValues` under `PROGRAM_VKEY`; false (never a revert) otherwise.
    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool) {
        try SP1.verifyProof(PROGRAM_VKEY, publicValues, proof) {
            return true;
        } catch {
            return false;
        }
    }
}
