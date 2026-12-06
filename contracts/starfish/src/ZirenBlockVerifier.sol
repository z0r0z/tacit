// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {IBlockVerifier} from "./TacitBlocksV2.sol";

/// @notice The entry OPSuccinct generates for Ziren's compact shrink (`contracts/ziren-shrink-verifier` in ProjectZKM/OPSuccinct):
///         true only for a complete proof whose committed values hash (SHA-256) to `expectedOutputDigest`, under the program key and
///         Ziren build fixed in it when it was generated.
interface IZirenProofVerifier {
    function verify(bytes calldata proofPacket, bytes32 expectedOutputDigest) external view returns (bool);
}

/// @title ZirenBlockVerifier
/// @notice TacitBlocksV2's hash leg: a block proof is Ziren's compact shrink of the block program (`contracts/starfish/ziren-block`),
///         Keccak commitments and hashes with no curve anywhere, checked by the verifier OPSuccinct's generator made for that program,
///         which fixes its key. The block program commits the fourteen words as they are, so the digest is SHA-256 of `publicValues`.
contract ZirenBlockVerifier is IBlockVerifier {
    IZirenProofVerifier public immutable SHRINK;

    constructor(IZirenProofVerifier shrink) {
        require(address(shrink).code.length != 0);
        SHRINK = shrink;
    }

    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool) {
        try SHRINK.verify(proof, sha256(publicValues)) returns (bool ok) {
            return ok;
        } catch {
            return false;
        }
    }
}
