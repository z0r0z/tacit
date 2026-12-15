// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Poseidon2BLS} from "./Poseidon2BLS.sol";

// The three parts of the pool v2 hasher (see Poseidon2Hasher). Each is stateless, has no owner and fits one transaction on a
// chain that prices code by the byte (the unrolled permutations make the whole hasher over twice what such a chain allows in
// one). They compute exactly what the single contract did: the same Poseidon2BLS code, the same range checks and errors.

/// h2(tag, a, b) = Poseidon2_t3([a, b, tag])[0].
contract Poseidon2H2 {
    uint256 internal constant R = Poseidon2BLS.R;

    error NotField();

    function h2(uint256 tag, uint256 a, uint256 b) external pure returns (uint256) {
        if (tag >= R || a >= R || b >= R) revert NotField();
        return Poseidon2BLS.h2(tag, a, b);
    }
}

/// h3(tag, a, b, c) = Poseidon2_t4([a, b, c, tag])[0].
contract Poseidon2H3 {
    uint256 internal constant R = Poseidon2BLS.R;

    error NotField();

    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external pure returns (uint256) {
        if (tag >= R || a >= R || b >= R || c >= R) revert NotField();
        return Poseidon2BLS.h3(tag, a, b, c);
    }
}

/// The empty-subtree roots and the climb of a leaf pair up a depth-32 tree.
contract Poseidon2Climb {
    uint256 internal constant R = Poseidon2BLS.R;
    uint256 internal constant DEPTH = 32;

    error NotField();
    error BadIndex();

    /// Root of an empty subtree of height `level` (leaf 0), 0 <= level <= 32.
    function zero(uint256 level) external pure returns (uint256) {
        return Poseidon2BLS.zeros()[level];
    }

    /// See Poseidon2Hasher.insertPair.
    function insertPair(uint256 left, uint256 right, uint256 index, uint256[31] calldata frontier)
        external
        pure
        returns (uint256 root, uint256[31] memory nodes)
    {
        if (left >= R || right >= R) revert NotField();
        if (index & 1 != 0 || index >= 2 ** DEPTH - 1) revert BadIndex();
        root = Poseidon2BLS.climb(left, right, index, frontier, nodes, NotField.selector);
    }
}
