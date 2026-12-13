// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

interface IBlocksCheck {
    function check(address lander, bytes calldata publicValues) external view;
}

interface IZirenStream {
    function begin(bytes calldata chunk, bytes32 digest) external returns (bytes memory next);
    function step(uint256 index, bytes calldata state, bytes calldata chunk) external returns (bytes memory next);
    function verify(bytes calldata proofPacket, bytes32 digest) external view returns (bool);
}

/// @title ZirenStreamGate
/// @notice The hash leg's streaming calls (`begin`, `step`), sent through here, stop at once and cheaply when the block they settle
///         can no longer land: another block took its place on top (`NotOnTop`), its time ran out, the queue moved, and so on, the very
///         checks `TacitBlocksV2.land` makes before it verifies a proof (`check`). A leader that lost a race then pays one cheap
///         reverted call, not the rest of the stream's ~20M gas. The checks and the heavy call are one transaction, so no landing can
///         slip between them. Stateless, no owner: it records nothing (the entry does), and the entry takes the same calls from
///         anyone, so the gate can neither block a leader that skips it nor help a forger.
contract ZirenStreamGate {
    IBlocksCheck public immutable BLOCKS;
    IZirenStream public immutable SHRINK;

    error AlreadyVerified();
    error WrongBlock();

    constructor(IBlocksCheck blocks, IZirenStream shrink) {
        BLOCKS = blocks;
        SHRINK = shrink;
    }

    /// @notice `SHRINK.begin(chunk, sha256(publicValues))`, if `publicValues` could still land from the caller.
    function begin(bytes calldata publicValues, bytes calldata chunk) external returns (bytes memory) {
        bytes32 digest = sha256(publicValues);
        BLOCKS.check(msg.sender, publicValues);
        if (SHRINK.verify("", digest)) revert AlreadyVerified();
        return SHRINK.begin(chunk, digest);
    }

    /// @notice `SHRINK.step(index, state, chunk)` for the block `publicValues` (whose digest is the state's first word), if it could
    ///         still land from the caller.
    function step(bytes calldata publicValues, uint256 index, bytes calldata state, bytes calldata chunk) external returns (bytes memory) {
        BLOCKS.check(msg.sender, publicValues);
        if (state.length < 32 || bytes32(state[:32]) != sha256(publicValues)) revert WrongBlock();
        return SHRINK.step(index, state, chunk);
    }
}
