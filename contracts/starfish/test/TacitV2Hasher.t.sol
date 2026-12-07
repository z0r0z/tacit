// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test, console2} from "forge-std/Test.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";

/// @notice The hasher bit for bit against test/fixtures/exodus-hashes.json, which the spend crate's own Poseidon2 and the block crate's
///         nullifier tree write (`cargo run --example exodus_vectors` in contracts/starfish/spend): whole permutations, compress,
///         owner_of, leaf, nullifier, both trees' empty subtree roots, 32-level note paths, SHA-256's compression function and
///         nullifier-tree paths, at edge values and at a few hundred random ones; and every input that is not canonical is refused.
contract TacitV2HasherTest is Test {
    uint256 constant P = 0x7f000001;
    string constant FIXTURE = "test/fixtures/exodus-hashes.json";

    ITacitV2Hasher h;
    string json;

    function setUp() public {
        h = ITacitV2Hasher(address(new TacitV2Hasher()));
        json = vm.readFile(FIXTURE);
    }

    function test_permutations() public view {
        uint256[] memory ins = vm.parseJsonUintArray(json, ".permIn");
        uint256[] memory outs = vm.parseJsonUintArray(json, ".permOut");
        assertEq(ins.length % 16, 0);
        for (uint256 k; k < ins.length / 16; ++k) {
            uint256[16] memory s;
            for (uint256 i; i < 16; ++i) {
                s[i] = ins[16 * k + i];
            }
            uint256[16] memory got = h.permute(s);
            for (uint256 i; i < 16; ++i) {
                assertEq(got[i], outs[16 * k + i], "permutation");
            }
        }
    }

    function test_compress() public view {
        bytes32[] memory a = vm.parseJsonBytes32Array(json, ".compressA");
        bytes32[] memory b = vm.parseJsonBytes32Array(json, ".compressB");
        bytes32[] memory o = vm.parseJsonBytes32Array(json, ".compressOut");
        assertEq(a.length, 256);
        for (uint256 i; i < a.length; ++i) {
            assertEq(h.compress(a[i], b[i]), o[i], "compress");
        }
    }

    function test_ownerLeafNullifier() public view {
        bytes32[] memory secrets = vm.parseJsonBytes32Array(json, ".secrets");
        bytes32[] memory owners = vm.parseJsonBytes32Array(json, ".owners");
        uint256[] memory rhos = vm.parseJsonUintArray(json, ".rhos");
        uint256[] memory assets = vm.parseJsonUintArray(json, ".assets");
        uint256[] memory values = vm.parseJsonUintArray(json, ".values");
        uint256[] memory indices = vm.parseJsonUintArray(json, ".indices");
        bytes32[] memory leaves = vm.parseJsonBytes32Array(json, ".leaves");
        bytes32[] memory nfs = vm.parseJsonBytes32Array(json, ".nullifiers");
        assertEq(secrets.length, 128);
        for (uint256 i; i < secrets.length; ++i) {
            assertEq(h.ownerOf(secrets[i]), owners[i], "owner_of");
            uint256[3] memory rho = [rhos[3 * i], rhos[3 * i + 1], rhos[3 * i + 2]];
            assertEq(h.leaf(owners[i], rho, assets[i], values[i]), leaves[i], "leaf");
            assertEq(h.nullifier(secrets[i], indices[i]), nfs[i], "nullifier");
        }
    }

    function test_emptySubtreeRoots() public view {
        bytes32[] memory z = vm.parseJsonBytes32Array(json, ".noteZeros");
        bytes32[] memory nz = vm.parseJsonBytes32Array(json, ".nfZeros");
        assertEq(z.length, 33);
        assertEq(nz.length, 33);
        assertEq(z[0], bytes32(0));
        assertEq(nz[0], bytes32(0));
        for (uint256 d; d < 32; ++d) {
            assertEq(h.compress(z[d], z[d]), z[d + 1], "note tree");
            assertEq(h.h64(nz[d], nz[d]), nz[d + 1], "nullifier tree");
        }
    }

    function test_notePaths() public view {
        bytes32[] memory leaves = vm.parseJsonBytes32Array(json, ".pathLeaf");
        uint256[] memory idx = vm.parseJsonUintArray(json, ".pathIndex");
        bytes32[] memory sib = vm.parseJsonBytes32Array(json, ".pathSiblings");
        bytes32[] memory roots = vm.parseJsonBytes32Array(json, ".pathRoot");
        for (uint256 k; k < leaves.length; ++k) {
            bytes32[32] memory s;
            for (uint256 d; d < 32; ++d) {
                s[d] = sib[32 * k + d];
            }
            assertEq(h.noteRoot(leaves[k], idx[k], s), roots[k], "note path");
        }
    }

    /// `note` is `leaf` up its path and `nullifier`, in one call.
    function test_noteIsLeafPathAndNullifier() public view {
        bytes32[] memory secrets = vm.parseJsonBytes32Array(json, ".secrets");
        bytes32[] memory owners = vm.parseJsonBytes32Array(json, ".owners");
        uint256[] memory rhos = vm.parseJsonUintArray(json, ".rhos");
        bytes32[] memory sib = vm.parseJsonBytes32Array(json, ".pathSiblings");
        uint256[] memory idx = vm.parseJsonUintArray(json, ".pathIndex");
        for (uint256 k; k < 8; ++k) {
            bytes32[32] memory s;
            for (uint256 d; d < 32; ++d) {
                s[d] = sib[32 * k + d];
            }
            uint256[3] memory rho = [rhos[3 * k], rhos[3 * k + 1], rhos[3 * k + 2]];
            uint256 value = uint256(keccak256(abi.encode(k))) >> 192;
            (bytes32 root, bytes32 nf) = h.note(owners[k], secrets[k], rho, 1 + k % 4, value, idx[k], s);
            assertEq(root, h.noteRoot(h.leaf(owners[k], rho, 1 + k % 4, value), idx[k], s));
            assertEq(nf, h.nullifier(secrets[k], idx[k]));
        }
    }

    function test_h64() public view {
        bytes32[] memory a = vm.parseJsonBytes32Array(json, ".h64A");
        bytes32[] memory b = vm.parseJsonBytes32Array(json, ".h64B");
        bytes32[] memory o = vm.parseJsonBytes32Array(json, ".h64Out");
        assertEq(a.length, 256);
        for (uint256 i; i < a.length; ++i) {
            assertEq(h.h64(a[i], b[i]), o[i], "h64");
        }
    }

    function test_nullifierTreePaths() public view {
        bytes32 root = vm.parseJsonBytes32(json, ".nfRoot");
        bytes32[] memory lv = vm.parseJsonBytes32Array(json, ".nfLowValue");
        bytes32[] memory ln = vm.parseJsonBytes32Array(json, ".nfLowNext");
        uint256[] memory li = vm.parseJsonUintArray(json, ".nfLowIndex");
        bytes32[] memory lp = vm.parseJsonBytes32Array(json, ".nfLowPath");
        assertEq(lv.length, 40);
        for (uint256 k; k < lv.length; ++k) {
            bytes32[32] memory p;
            for (uint256 d; d < 32; ++d) {
                p[d] = lp[32 * k + d];
            }
            assertEq(h.nfRoot(lv[k], ln[k], li[k], p), root, "nullifier path");
        }
    }

    /// Every limb of every digest at p or past it, every rho element and asset at p, a value past u64 and an index past u32 are
    /// refused; and a call too short or of no selector.
    function test_refusesWhatIsNotCanonical() public {
        bytes32 ok = bytes32(uint256(0x0000000100000002000000030000000400000005000000060000000700000008));
        for (uint256 i; i < 8; ++i) {
            uint256 clear = uint256(ok) & ~(uint256(0xffffffff) << (224 - 32 * i));
            bytes32 bad = bytes32(clear | (P << (224 - 32 * i)));
            bytes32 worst = bytes32(clear | (uint256(0xffffffff) << (224 - 32 * i)));
            vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
            h.compress(bad, ok);
            vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
            h.compress(ok, worst);
            vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
            h.ownerOf(bad);
            vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
            h.nullifier(bad, 0);
            vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
            h.leaf(bad, [uint256(0), 0, 0], 1, 1);
        }
        // one below p is canonical
        h.compress(bytes32((uint256(ok) & (type(uint256).max >> 32)) | ((P - 1) << 224)), ok);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.leaf(ok, [P, 0, 0], 1, 1);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.leaf(ok, [uint256(0), 0, P], 1, 1);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.leaf(ok, [uint256(0), 0, 0], P, 1);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.leaf(ok, [uint256(0), 0, 0], 1, uint256(type(uint64).max) + 1);
        h.leaf(ok, [P - 1, P - 1, P - 1], P - 1, type(uint64).max);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.nullifier(ok, uint256(type(uint32).max) + 1);
        bytes32[32] memory s;
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.noteRoot(ok, uint256(type(uint32).max) + 1, s);
        s[31] = bytes32(P);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.noteRoot(ok, 0, s);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.note(ok, ok, [uint256(0), 0, 0], 1, 1, 0, s);
        s[31] = 0;
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.note(ok, ok, [uint256(0), 0, 0], 1, 1, uint256(type(uint32).max) + 1, s);
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.nfRoot(ok, ok, uint256(type(uint32).max) + 1, s);
        uint256[16] memory st;
        st[15] = P;
        vm.expectRevert(ITacitV2Hasher.NotCanonical.selector);
        h.permute(st);

        (bool success,) = address(h).staticcall(abi.encodeWithSelector(ITacitV2Hasher.compress.selector, ok));
        assertFalse(success, "too short");
        (success,) = address(h).staticcall(abi.encodeWithSelector(bytes4(0xdeadbeef), ok, ok));
        assertFalse(success, "no such function");
        (success,) = address(h).call{value: 1}(abi.encodeWithSelector(ITacitV2Hasher.compress.selector, ok, ok));
        assertFalse(success, "no ETH");
    }

    /// What each costs, for the record (forge test -vv prints it).
    function test_gas() public view {
        bytes32 a = vm.parseJsonBytes32Array(json, ".compressA")[5];
        bytes32 b = vm.parseJsonBytes32Array(json, ".compressB")[5];
        uint256 g = gasleft();
        h.compress(a, b);
        uint256 compressGas = g - gasleft();
        g = gasleft();
        h.h64(a, b);
        uint256 h64Gas = g - gasleft();
        bytes32[32] memory s;
        bytes32[] memory sib = vm.parseJsonBytes32Array(json, ".pathSiblings");
        for (uint256 d; d < 32; ++d) {
            s[d] = sib[d];
        }
        g = gasleft();
        h.noteRoot(a, 0x12345678, s);
        uint256 pathGas = g - gasleft();
        g = gasleft();
        h.nfRoot(a, b, 0x12345678, s);
        uint256 nfGas = g - gasleft();
        console2.log("compress", compressGas);
        console2.log("h64", h64Gas);
        console2.log("noteRoot (32 levels)", pathGas);
        console2.log("nfRoot (33 h64)", nfGas);
    }
}
