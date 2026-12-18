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
    /// @notice `SP1`'s code hash, as it was when this leg was made and stays (a deployment pins it, as the Ziren leg pins its entry).
    bytes32 public immutable SP1_CODEHASH;

    error BadProgram();
    error NotAVersionsVerifier();

    constructor(ISP1Verifier sp1, bytes32 programVKey) {
        bytes memory code = address(sp1).code;
        // the scan reads the code's bytes, so it can fail closed on a verifier whose metadata holds a JUMPDEST (0x5b) followed by
        // 0xf2, 0xf4 or 0xff: the deploy rehearsal against the real verifier must pass
        // contract code, not an EIP-7702 delegation (which its account could point elsewhere) and no DELEGATECALL, CALLCODE or
        // SELFDESTRUCT in it that can run: no proxy can swap what it runs and it cannot remove itself
        if (code.length == 0 || programVKey == bytes32(0)) revert BadProgram();
        if (code[0] == 0xef || !_runsOnlyItself(code)) revert NotAVersionsVerifier();
        (bool ok, bytes memory ret) = address(sp1).staticcall(abi.encodeWithSignature("VERIFIER_HASH()"));
        if (!ok || ret.length != 32 || abi.decode(ret, (bytes32)) == bytes32(0)) revert NotAVersionsVerifier();
        SP1 = sp1;
        PROGRAM_VKEY = programVKey;
        SP1_VERIFIER_HASH = abi.decode(ret, (bytes32));
        SP1_CODEHASH = address(sp1).codehash;
    }

    /// @notice True when `proof` proves `publicValues` under `PROGRAM_VKEY`; false (never a revert) otherwise.
    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool) {
        try SP1.verifyProof(PROGRAM_VKEY, publicValues, proof) {
            return true;
        } catch {
            return false;
        }
    }

    /// @dev Whether no DELEGATECALL, CALLCODE or SELFDESTRUCT in `code` can run. The code is read as the EVM reads it, instruction by
    ///      instruction from the start, a PUSH's data being no instruction; after a STOP, JUMP, RETURN, REVERT or INVALID nothing runs
    ///      until the next JUMPDEST (no jump lands anywhere else), so data placed there is not read as code.
    function _runsOnlyItself(bytes memory code) internal pure returns (bool ok) {
        assembly ("memory-safe") {
            ok := 1
            let live := 1
            let end := add(add(code, 32), mload(code))
            for { let p := add(code, 32) } lt(p, end) { p := add(p, 1) } {
                let op := byte(0, mload(p))
                if eq(op, 0x5b) { live := 1 }
                if live {
                    if or(or(eq(op, 0xf4), eq(op, 0xf2)), eq(op, 0xff)) {
                        ok := 0
                        break
                    }
                    if or(or(iszero(op), eq(op, 0x56)), or(eq(op, 0xf3), or(eq(op, 0xfd), eq(op, 0xfe)))) { live := 0 }
                }
                // PUSH1 to PUSH32: their data follows
                if and(gt(op, 0x5f), lt(op, 0x80)) { p := add(p, sub(op, 0x5f)) }
            }
        }
    }
}
