// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Poseidon2BLS} from "../src/Poseidon2BLS.sol";

/// External wrappers, so each call is a real message call whose gas the test can read.
contract Poseidon2BLSHarness {
    function permute3(uint256 a, uint256 b, uint256 c) external pure returns (uint256, uint256, uint256) {
        return Poseidon2BLS.permute3(a, b, c);
    }

    function permute4(uint256 a, uint256 b, uint256 c, uint256 d)
        external
        pure
        returns (uint256, uint256, uint256, uint256)
    {
        return Poseidon2BLS.permute4(a, b, c, d);
    }

    function h2(uint256 tag, uint256 a, uint256 b) external pure returns (uint256) {
        return Poseidon2BLS.h2(tag, a, b);
    }

    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external pure returns (uint256) {
        return Poseidon2BLS.h3(tag, a, b, c);
    }

    /// 32 chained node hashes, as one insertion up a depth-32 tree: gas per level without call overhead.
    function chain32(uint256 x) external pure returns (uint256) {
        for (uint256 i; i < 32; ++i) x = Poseidon2BLS.h2(0, x, i);
        return x;
    }
}

/// The Yul Poseidon2 against tests/vectors/pool-v2-poseidon2-bls.json (outputs computed by the HorizenLabs reference
/// code; the JS and the circuits are checked against the same file by tests/pool-v2-poseidon2.test.mjs).
contract Poseidon2BLSTest is Test {
    Poseidon2BLSHarness h;
    string json;

    function setUp() public {
        h = new Poseidon2BLSHarness();
        json = vm.readFile("../../tests/vectors/pool-v2-poseidon2-bls.json");
    }

    function _vec(string memory key, uint256 i, string memory io) internal view returns (uint256[] memory) {
        return vm.parseJsonUintArray(json, string.concat(".", key, "[", vm.toString(i), "].", io));
    }

    function test_t3_vectors() public view {
        uint256 n;
        for (uint256 i; ; ++i) {
            if (!vm.keyExistsJson(json, string.concat(".t3[", vm.toString(i), "]"))) break;
            uint256[] memory x = _vec("t3", i, "in");
            uint256[] memory y = _vec("t3", i, "out");
            (uint256 o0, uint256 o1, uint256 o2) = h.permute3(x[0], x[1], x[2]);
            assertEq(o0, y[0]);
            assertEq(o1, y[1]);
            assertEq(o2, y[2]);
            ++n;
        }
        assertGe(n, 64);
    }

    function test_t4_vectors() public view {
        uint256 n;
        for (uint256 i; ; ++i) {
            if (!vm.keyExistsJson(json, string.concat(".t4[", vm.toString(i), "]"))) break;
            uint256[] memory x = _vec("t4", i, "in");
            uint256[] memory y = _vec("t4", i, "out");
            (uint256 o0, uint256 o1, uint256 o2, uint256 o3) = h.permute4(x[0], x[1], x[2], x[3]);
            assertEq(o0, y[0]);
            assertEq(o1, y[1]);
            assertEq(o2, y[2]);
            assertEq(o3, y[3]);
            ++n;
        }
        assertGe(n, 64);
    }

    function test_h2_h3_are_first_lane_with_tag_last() public view {
        (uint256 o0,,) = h.permute3(5, 6, 0);
        assertEq(h.h2(0, 5, 6), o0);
        (uint256 q0,,,) = h.permute4(5, 6, 7, 3);
        assertEq(h.h3(3, 5, 6, 7), q0);
    }

    /// Gas of one hash as a library call inside a contract (the harness adds a message call around it).
    /// An input at or above R is reduced mod R inside the library, so x + R hashes like x in every argument position
    /// (this is why callers, Poseidon2Hasher included, must refuse it before it gets here).
    function test_inputsAtOrAboveRAliasTheReducedValue() public view {
        uint256 R = Poseidon2BLS.R;
        uint256[4] memory base = [uint256(11), 22, 33, 44];
        uint256 ref3 = h.h3(base[3], base[0], base[1], base[2]);
        uint256 ref2 = h.h2(base[2], base[0], base[1]);
        for (uint256 pos; pos < 4; ++pos) {
            uint256[4] memory v = base;
            v[pos] += R;
            assertEq(h.h3(v[3], v[0], v[1], v[2]), ref3, "h3 position");
        }
        for (uint256 pos; pos < 3; ++pos) {
            uint256[4] memory v = base;
            v[pos] += R;
            assertEq(h.h2(v[2], v[0], v[1]), ref2, "h2 position");
        }
    }

    function test_gas() public {
        uint256 g = gasleft();
        h.h2(0, 123, 456);
        uint256 g2 = g - gasleft();
        g = gasleft();
        h.h3(3, 123, 456, 789);
        uint256 g3 = g - gasleft();
        h.chain32(1); // warm
        g = gasleft();
        h.chain32(7);
        uint256 g32 = g - gasleft();
        emit log_named_uint("h2 gas (incl. call)", g2);
        emit log_named_uint("32 x h2 in one call (warm)", g32);
        emit log_named_uint("h3 gas (incl. call)", g3);
    }
}
