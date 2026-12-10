// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IBlockVerifier} from "./TacitBlocksV2.sol";

/// @notice The entry OPSuccinct generates for Ziren's compact shrink (`contracts/ziren-shrink-verifier` in ProjectZKM/OPSuccinct):
///         true only for a complete proof whose committed values hash (SHA-256) to `expectedOutputDigest`, under the program key and
///         Ziren build fixed in it when it was generated. The streaming build, which the pinned Ziren needs under the 16,777,216-gas
///         transaction cap and the public mempool's size limit, settles a proof first over several transactions (`begin`, then
///         `step` for each segment of the WHIR tail), and its `verify` reads only what they recorded.
interface IZirenProofVerifier {
    function verify(bytes calldata proofPacket, bytes32 expectedOutputDigest) external view returns (bool);
}

/// @title ZirenBlockVerifier
/// @notice TacitBlocksV2's hash leg: a block proof is Ziren's compact shrink of the block program (`contracts/starfish/ziren-block`),
///         Keccak commitments and hashes with no curve anywhere, checked by the verifier OPSuccinct's generator made for that program,
///         which fixes its key. The block program commits the eighteen words as they are, so the digest is SHA-256 of `publicValues`.
///
///         The entry is fixed for good, and anyone can check which it is: this leg records its code hash (`SHRINK_CODEHASH`, which a
///         deployment pins in `programs/pins.json`) and takes only an entry whose code is the only code it runs as its own. Checked
///         here, on the entry's code: it is contract code, not an EIP-7702 delegation (which its account could point elsewhere), and
///         no DELEGATECALL, CALLCODE or SELFDESTRUCT in it can run, so no proxy can swap what it runs and it cannot remove itself.
///         That it has no owner or setter, and that every module it calls is fixed and checked, are properties of the code the
///         recorded hash names, for review against that hash; they cannot be read from the chain. Nor can the entry's storage, which its code
///         hash says nothing of: an entry made by init code that wrote "verified" records would show the same code, so only
///         its creation shows what it began with (replay it), and the scan above reads the entry's own code only (code it creates, or calls by
///         an address it keeps in storage, is for the review of that code).
contract ZirenBlockVerifier is IBlockVerifier {
    /// @notice The shrink verifier entry every proof is checked by.
    IZirenProofVerifier public immutable SHRINK;
    /// @notice The shrink entry's code hash, as it was when this leg was made and stays.
    bytes32 public immutable SHRINK_CODEHASH;

    error BadEntry();

    constructor(IZirenProofVerifier shrink) {
        bytes memory code = address(shrink).code;
        if (code.length == 0 || code[0] == 0xef || !_runsOnlyItself(code)) revert BadEntry();
        SHRINK = shrink;
        SHRINK_CODEHASH = address(shrink).codehash;
    }

    /// @notice True when `proof` is a settled, complete proof whose committed values are `publicValues`; false (never a revert)
    ///         otherwise.
    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool) {
        try SHRINK.verify(proof, sha256(publicValues)) returns (bool ok) {
            return ok;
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
