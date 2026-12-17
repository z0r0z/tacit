// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Poseidon2H2, Poseidon2H3, Poseidon2Climb} from "./Poseidon2Parts.sol";

/// @title Poseidon2Hasher
/// @notice Pool v2's hashes as one shared, stateless address: Poseidon2 over BLS12-381 Fr (Poseidon2BLS), and the
///         climb of a leaf pair up a depth-32 tree. A pool, a later TAC pool or any instance of the same note model
///         uses the same deployment. No owner, no storage.
///
///           h2(tag, a, b)    = Poseidon2_t3([a, b, tag])[0]       node = h2(0, left, right)
///           h3(tag, a, b, c) = Poseidon2_t4([a, b, c, tag])[0]
///
///         Every input must be a field element (< R); anything else reverts, so x and x + R never alias.
///
///         The unrolled permutations are over twice the code a chain that prices code by the byte (Sepolia today, about
///         1,549 gas per byte against about 225) lets one transaction create, so the work lives in three immutable parts
///         (`Poseidon2H2`, `Poseidon2H3`, `Poseidon2Climb`, each under that limit) and this contract, the address the pool
///         holds, only forwards to them. Same results and same errors as the single contract it replaces: the parts run the
///         same code and their revert data passes straight through.
contract Poseidon2Hasher {
    uint256 public constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 public constant DEPTH = 32;

    Poseidon2H2 public immutable PART_H2;
    Poseidon2H3 public immutable PART_H3;
    Poseidon2Climb public immutable PART_CLIMB;

    error NotField();
    error BadIndex();
    error BadConfig();

    constructor(Poseidon2H2 h2_, Poseidon2H3 h3_, Poseidon2Climb climb_) {
        if (address(h2_).code.length == 0 || address(h3_).code.length == 0 || address(climb_).code.length == 0) {
            revert BadConfig();
        }
        PART_H2 = h2_;
        PART_H3 = h3_;
        PART_CLIMB = climb_;
    }

    function h2(uint256 tag, uint256 a, uint256 b) external view returns (uint256) {
        return PART_H2.h2(tag, a, b);
    }

    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external view returns (uint256) {
        return PART_H3.h3(tag, a, b, c);
    }

    /// @notice Root of an empty subtree of height `level` (leaf 0), 0 <= level <= 32.
    function zero(uint256 level) external view returns (uint256) {
        return PART_CLIMB.zero(level);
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
        view
        returns (uint256 root, uint256[31] memory nodes)
    {
        return PART_CLIMB.insertPair(left, right, index, frontier);
    }
}
