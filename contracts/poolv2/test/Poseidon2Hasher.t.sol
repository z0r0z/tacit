// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {Poseidon2BLS} from "../src/Poseidon2BLS.sol";
import {Poseidon2H2, Poseidon2H3, Poseidon2Climb} from "../src/Poseidon2Parts.sol";

contract ChainHarness {
    /// 64 chained node hashes inline: the gas of one t = 3 permutation without call overhead.
    function chain64(uint256 x) external pure returns (uint256) {
        for (uint256 i; i < 64; ++i) x = Poseidon2BLS.h2(0, x, i);
        return x;
    }

    function chain64h3(uint256 x) external pure returns (uint256) {
        for (uint256 i; i < 64; ++i) x = Poseidon2BLS.h3(3, x, i, 7);
        return x;
    }
}

/// The deployed shared hasher: h2 and h3 against the reference vectors, insertPair (one Yul climb) against a chain of
/// h2 calls at any position, and gas (execution only, the contract already warm).
contract Poseidon2HasherTest is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    Poseidon2Hasher hasher;
    ChainHarness chain;
    string json;

    function setUp() public {
        hasher = HasherStack.make();
        chain = new ChainHarness();
        json = vm.readFile("../../tests/vectors/pool-v2-poseidon2-bls.json");
    }

    function _vec(string memory key, uint256 i, string memory io) internal view returns (uint256[] memory) {
        return vm.parseJsonUintArray(json, string.concat(".", key, "[", vm.toString(i), "].", io));
    }

    /// h2(tag, a, b) = Poseidon2_t3([a, b, tag])[0] and h3(tag, a, b, c) = Poseidon2_t4([a, b, c, tag])[0].
    function test_vectors() public view {
        uint256 n;
        for (uint256 i; vm.keyExistsJson(json, string.concat(".t3[", vm.toString(i), "]")); ++i) {
            uint256[] memory x = _vec("t3", i, "in");
            assertEq(hasher.h2(x[2], x[0], x[1]), _vec("t3", i, "out")[0]);
            ++n;
        }
        for (uint256 i; vm.keyExistsJson(json, string.concat(".t4[", vm.toString(i), "]")); ++i) {
            uint256[] memory x = _vec("t4", i, "in");
            assertEq(hasher.h3(x[3], x[0], x[1], x[2]), _vec("t4", i, "out")[0]);
            ++n;
        }
        assertGe(n, 144);
    }

    /// insertPair at any even index below 2^32 - 1, with any frontier, = the same path hashed level by level with h2.
    function testFuzz_insertPairMatchesH2(uint256 left, uint256 right, uint256 index, uint256 seed) public view {
        left %= R;
        right %= R;
        index = (index % (2 ** 31 - 1)) * 2; // even, at most 2^32 - 4
        uint256[31] memory f;
        for (uint256 i; i < 31; ++i) f[i] = uint256(keccak256(abi.encode(seed, i))) % R;
        (uint256 root, uint256[31] memory nodes) = hasher.insertPair(left, right, index, f);
        uint256 cur = hasher.h2(0, left, right);
        for (uint256 l = 1; l < 32; ++l) {
            assertEq(nodes[l - 1], cur);
            cur = (index >> l) & 1 == 0 ? hasher.h2(0, cur, hasher.zero(l)) : hasher.h2(0, f[l - 1], cur);
        }
        assertEq(root, cur);
    }

    /// The work is split so that each piece fits one transaction on a chain that prices code by the byte (Sepolia today: about
    /// 1,549 gas per byte, 16,777,216 gas per transaction, so about 10,700 bytes at most). Growth past it would stop a deploy there.
    function test_everyPieceFitsOneRepricedTransaction() public view {
        assertLt(address(hasher.PART_H2()).code.length, 10_700);
        assertLt(address(hasher.PART_H3()).code.length, 10_700);
        assertLt(address(hasher.PART_CLIMB()).code.length, 10_700);
        assertLt(address(hasher).code.length, 10_700);
    }

    /// The address the pool holds forwards to the three parts and the parts' revert data comes back unchanged.
    function test_theFacadeForwardsAndPassesErrorsThrough() public {
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.h2(R, 0, 0);
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.h3(0, 0, 0, R);
        uint256[31] memory f;
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.insertPair(R, 0, 0, f);
        vm.expectRevert(Poseidon2Hasher.BadIndex.selector);
        hasher.insertPair(0, 0, 1, f);
        vm.expectRevert(Poseidon2Hasher.BadIndex.selector);
        hasher.insertPair(0, 0, 2 ** 32 - 2 + 2, f);
        assertEq(hasher.R(), R);
        assertEq(hasher.DEPTH(), 32);
        assertEq(hasher.zero(0), 0);
        assertEq(hasher.zero(1), Poseidon2BLS.zeros()[1]);
    }

    function test_theFacadeNeedsAllThreeParts() public {
        Poseidon2H2 a = new Poseidon2H2();
        Poseidon2H3 b = new Poseidon2H3();
        Poseidon2Climb c = new Poseidon2Climb();
        vm.expectRevert(Poseidon2Hasher.BadConfig.selector);
        new Poseidon2Hasher(Poseidon2H2(address(0)), b, c);
        vm.expectRevert(Poseidon2Hasher.BadConfig.selector);
        new Poseidon2Hasher(a, Poseidon2H3(address(1)), c);
        vm.expectRevert(Poseidon2Hasher.BadConfig.selector);
        new Poseidon2Hasher(a, b, Poseidon2Climb(makeAddr("no code")));
    }

    function test_gasPerHashAndInsert() public {
        chain.chain64(1);
        uint256 g = gasleft();
        chain.chain64(2);
        uint256 per = (g - gasleft()) / 64;
        emit log_named_uint("t=3 hash, inline (per hash of 64 chained)", per);
        chain.chain64h3(1);
        g = gasleft();
        chain.chain64h3(2);
        emit log_named_uint("t=4 hash, inline (per hash of 64 chained)", (g - gasleft()) / 64);

        hasher.h2(0, 1, 2);
        g = gasleft();
        hasher.h2(0, 3, 4);
        emit log_named_uint("h2 via the hasher (warm call)", g - gasleft());
        g = gasleft();
        hasher.h3(3, 3, 4, 5);
        emit log_named_uint("h3 via the hasher (warm call)", g - gasleft());

        uint256[31] memory f;
        for (uint256 i; i < 31; ++i) f[i] = i + 1;
        uint256[4] memory at = [uint256(0), 2 ** 20 - 2, 2 ** 31 - 2, 2 ** 32 - 2];
        for (uint256 k; k < at.length; ++k) {
            g = gasleft();
            hasher.insertPair(11, 12, at[k], f);
            emit log_named_uint(string.concat("insertPair at index ", vm.toString(at[k])), g - gasleft());
        }
    }
}
