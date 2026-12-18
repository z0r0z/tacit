// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IZirenStream} from "./IZirenStream.sol";

interface IBlocksCheck {
    function check(address lander, bytes calldata publicValues) external view;
}

/// @title ZirenStreamGate
/// @notice The hash leg's streaming calls (`begin`, which also runs the first WHIR step, and the steps after it: `IZirenStream`),
///         sent through here, stop at once and cheaply when the block they settle can no longer land from the wallet that will send the landing (`lander`): another block took its place on top
///         (`NotOnTop`), its time ran out, the queue moved, it is not that wallet's turn inside the window, and so on, the very checks
///         `TacitBlocksV2.land` makes before it verifies a proof (`check`). A leader that lost a race then pays one cheap reverted
///         call, not the rest of the stream's ~20M gas. The checks and the heavy call are one transaction, so no landing can slip
///         between them. Stateless, no owner: it records nothing (the entry does), and the entry takes the same calls from anyone,
///         so the gate can neither block a leader that skips it nor help a forger.
///
///         The gate judges the `lander` it is told of, never `msg.sender`: the wallet that streams need not be the wallet that
///         lands (a worker wallet with no seat streams for the leader, as it may straight to the entry), and the sender of a streaming
///         call has no turn of its own to be checked. Naming a lander that is not on turn only makes the call fail, so the choice
///         is the caller's to make and costs nobody else anything.
contract ZirenStreamGate {
    IBlocksCheck public immutable BLOCKS;
    IZirenStream public immutable SHRINK;

    error AlreadyVerified();

    constructor(IBlocksCheck blocks, IZirenStream shrink) {
        BLOCKS = blocks;
        SHRINK = shrink;
    }

    /// @notice `SHRINK.begin(wire, sha256(publicValues), chunk)`, if `publicValues` could still land from `lander`, the wallet that will
    ///         send the landing (any wallet may send this call). `wire` and `chunk` are the entry's own two byte arguments: the packet
    ///         with its WHIR-only values blank, and the first WHIR step's chunk. The call carries both, so the transaction is the
    ///         entry's own begin (about 120 KB) plus `publicValues` (576 B) and one more head word: it must stay under the public
    ///         mempool's 131,072 B.
    function begin(address lander, bytes calldata publicValues, bytes calldata wire, bytes calldata chunk)
        external
        returns (bytes memory)
    {
        bytes32 digest = sha256(publicValues);
        BLOCKS.check(lander, publicValues);
        // an entry that cannot answer for an empty packet counts as not having the digest (the streaming itself then decides)
        try SHRINK.verify("", digest) returns (bool done) {
            if (done) revert AlreadyVerified();
        } catch {}
        return SHRINK.begin(wire, digest, chunk);
    }

    /// @notice `SHRINK.step(index, state, chunk)` for the block `publicValues` (whose digest `begin` named), if it could still land from
    ///         `lander` (any wallet may send this call). The state is the entry's own to read (its layout is the entry's, and the gate does not look at it): the entry
    ///         takes a step only for a state it recorded for a digest, so `publicValues` here only says which block's landing to check,
    ///         and a leader that names another block than the one it streams has only checked the wrong block.
    function step(address lander, bytes calldata publicValues, uint256 index, bytes calldata state, bytes calldata chunk)
        external
        returns (bytes memory)
    {
        BLOCKS.check(lander, publicValues);
        return SHRINK.step(index, state, chunk);
    }
}
