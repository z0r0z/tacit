// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IZkStage, ZkCtx} from "./IZkStage.sol";

/// @title ZkStreamBase
/// @notice Streaming settlement of a zk shrink proof: `begin(chunk0, digest)` then `step(k, state, chunk_{k+1})` for each later
///         chunk, with the same external interface as the non-zk streaming build (`begin-steps-v3`), so the leader
///         (`starfish-leader/ziren.mjs`) and `ZirenBlockVerifier` are unchanged. The generated plan (`_plan`) fixes for each
///         transaction its chunk length, the stage segments it runs (slot, segment index, offset and length in the chunk) and where
///         its field units lie. Every packet byte belongs to exactly one segment, so the chunks are a fixed permutation of the packet.
///
///         A carried state is `digest || ctx`. Each record key is keccak(digest, k, keccak(state)): `begin` records key k = 0,
///         step k requires and clears key k, then records key k + 1 (or, after the last step, `verified[digest]`). A failing stage
///         reverts the whole transaction, so a record exists only for a state that every stage before it produced.
abstract contract ZkStreamBase {
    uint256 internal constant P = 0x7f000001;

    IZkStage internal immutable S0;
    IZkStage internal immutable S1;
    IZkStage internal immutable S2;
    IZkStage internal immutable S3;
    IZkStage internal immutable S4;
    IZkStage internal immutable S5;

    mapping(bytes32 => bool) internal recorded;
    mapping(bytes32 => bool) public verified;

    error BadStep();
    error BadChunk();
    error BadField();
    error BadState();
    error Rejected();

    event Verified(bytes32 indexed digest);

    constructor(IZkStage[6] memory s) {
        (S0, S1, S2, S3, S4, S5) = (s[0], s[1], s[2], s[3], s[4], s[5]);
    }

    /// @dev Step k's plan (k = 0 is begin's chunk): its chunk length, its segments (each 10 bytes: slot u8, segment u8, offset u32,
    ///      length u32) and its field runs (each 8 bytes: offset u32, count u32).
    function _plan(uint256 k) internal pure virtual returns (uint256 chunkBytes, bytes memory segs, bytes memory fieldRuns);

    function _steps() internal pure virtual returns (uint256);

    function verify(bytes calldata, bytes32 digest) external view returns (bool) {
        return verified[digest];
    }

    function begin(bytes calldata chunk, bytes32 digest) external returns (bytes memory next) {
        next = _run(0, digest, "", chunk);
    }

    function step(uint256 index, bytes calldata state, bytes calldata chunk) external returns (bytes memory next) {
        if (index >= _steps() || state.length < 32) revert BadStep();
        bytes32 digest = bytes32(state[:32]);
        bytes32 key = keccak256(abi.encode(digest, index, keccak256(state)));
        if (!recorded[key]) revert BadState();
        delete recorded[key];
        next = _run(index + 1, digest, state[32:], chunk);
    }

    function _run(uint256 k, bytes32 digest, bytes memory ctx, bytes calldata chunk) internal returns (bytes memory next) {
        (uint256 n, bytes memory segs, bytes memory runs) = _plan(k);
        if (chunk.length != n) revert BadChunk();
        _checkFields(chunk, runs);
        for (uint256 i; i < segs.length; i += 10) {
            uint256 w;
            assembly ("memory-safe") { w := mload(add(add(segs, 32), i)) }
            uint256 slot = w >> 248;
            uint256 seg = (w >> 240) & 0xff;
            uint256 off = (w >> 208) & 0xffffffff;
            uint256 len = (w >> 176) & 0xffffffff;
            ctx = _stage(slot).run(digest, seg, ctx, chunk[off:off + len]);
        }
        if (k == _steps()) {
            if (ctx.length != 32 || bytes32(ctx) != ZkCtx.ACCEPT) revert Rejected();
            verified[digest] = true;
            emit Verified(digest);
            return "";
        }
        next = abi.encodePacked(digest, ctx);
        recorded[keccak256(abi.encode(digest, k, keccak256(next)))] = true;
    }

    function _stage(uint256 slot) internal view returns (IZkStage) {
        if (slot == 0) return S0;
        if (slot == 1) return S1;
        if (slot == 2) return S2;
        if (slot == 3) return S3;
        if (slot == 4) return S4;
        if (slot == 5) return S5;
        revert BadStep();
    }

    /// @dev Every field unit of the chunk is below p: with this the packet is a one-to-one encoding of a strictly decoded proof.
    function _checkFields(bytes calldata chunk, bytes memory runs) internal pure {
        bool bad;
        assembly ("memory-safe") {
            let base := chunk.offset
            let top := add(base, chunk.length)
            for { let r := add(runs, 32) let end := add(r, mload(runs)) } lt(r, end) { r := add(r, 8) } {
                let w := mload(r)
                let at := add(base, shr(224, w))
                let fin := add(at, mul(4, and(shr(192, w), 0xffffffff)))
                // a run past the chunk would read what calldata holds beyond it, not the chunk's fields
                bad := or(bad, gt(fin, top))
                for {} lt(at, fin) { at := add(at, 4) } {
                    bad := or(bad, iszero(lt(shr(224, calldataload(at)), 0x7f000001)))
                }
            }
        }
        if (bad) revert BadField();
    }
}
