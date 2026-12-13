// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Poseidon2BLS} from "./Poseidon2BLS.sol";

/// @title Poseidon2Hasher
/// @notice Pool v2's hashes as one shared, stateless contract: Poseidon2 over BLS12-381 Fr (Poseidon2BLS), and the
///         climb of a leaf pair up a depth-32 tree. A pool, a later TAC pool or any instance of the same note model
///         uses the same deployment. No owner, no storage.
///
///           h2(tag, a, b)    = Poseidon2_t3([a, b, tag])[0]       node = h2(0, left, right)
///           h3(tag, a, b, c) = Poseidon2_t4([a, b, c, tag])[0]
///
///         Every input must be a field element (< R); anything else reverts, so x and x + R never alias.
contract Poseidon2Hasher {
    uint256 public constant R = Poseidon2BLS.R;
    uint256 public constant DEPTH = 32;

    error NotField();
    error BadIndex();

    function h2(uint256 tag, uint256 a, uint256 b) external pure returns (uint256) {
        if (tag >= R || a >= R || b >= R) revert NotField();
        return Poseidon2BLS.h2(tag, a, b);
    }

    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external pure returns (uint256) {
        if (tag >= R || a >= R || b >= R || c >= R) revert NotField();
        return Poseidon2BLS.h3(tag, a, b, c);
    }

    /// @notice Root of an empty subtree of height `level` (leaf 0), 0 <= level <= 32.
    function zero(uint256 level) external pure returns (uint256) {
        return Poseidon2BLS.zeros()[level];
    }

    /// @notice Hashes the pair (left, right), placed at leaves index and index + 1, up the tree.
    /// @param index    The left leaf's position: even, and index + 1 < 2^32.
    /// @param frontier frontier[l - 1] is the left sibling at level l (1..31), read only where the path is a right
    ///                 child at that level, that is where bit l of index is 1. Other entries are ignored.
    /// @return root  The new root.
    /// @return nodes nodes[l - 1] is the path's node at level l (1..31). The caller keeps it as the next frontier
    ///               entry where the path is a left child (bit l of index is 0).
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
