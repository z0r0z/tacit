// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../../src/TacitBlocksV2.sol";
import {TacitV2Hasher} from "../../src/TacitV2Hasher.sol";
import {BlockVerifierStub, TurnsStub} from "../TacitBlocksV2.t.sol";
import {TacitBlocksV2FixtureTest} from "../TacitBlocksV2Fixture.t.sol";
import {GasMeter} from "../TacitBlocksV2Gas.t.sol";

/// Gas measure: lands the four fixture blocks through a GasMeter and prints each landing's execution gas,
/// for the contract named by VARIANT (e.g. VARIANT=NoPublished.sol:NoPublished; default the audited src). Run with --isolate.
///
/// Measured 2026-12-08 (land execution, stub verifiers, blocks 1..4 of the fixture):
///   src (audited)      443,761  504,489  138,934  332,747  total 1,419,931
///   NoPublished        342,692  394,786  114,608  303,456  total 1,155,542  (-264,389, -18.6%)
///   NoPoolsWrite       353,265  482,393  125,250  313,461  total 1,274,369  (upper bound for packing `pools`; it duplicates inChain)
///   NoKnownRootWrite   421,567 (block 1; attribution only: anchors need it)
///   packed pools (this branch: `pools` kept as words 13 and 14, two slots)  397,617  492,545  132,602  323,613  total 1,346,377 (-73,554, -5.2%)
/// The variants in v/ are copies of src/TacitBlocksV2.sol with one change each; src/ is untouched.
contract LandGasTest is TacitBlocksV2FixtureTest {
    function test_gas_fixtureBlocks() public {
        string memory art = vm.envOr("VARIANT", string("TacitBlocksV2.sol:TacitBlocksV2"));
        uint256[] memory caps = vm.parseJsonUintArray(json, ".caps");
        address[] memory set = new address[](2);
        set[0] = address(new BlockVerifierStub());
        set[1] = address(new BlockVerifierStub());
        deployCodeTo(
            art,
            abi.encode(
                set, gov, vm.parseJsonBytes32(json, ".relation"), address(new TurnsStub()), uint256(600), uint256(10 minutes), address(tac),
                address(dai), address(wst), vm.parseJsonBytes32(json, ".emptyRoot"),
                [caps[0] * UNIT, caps[1] * UNIT, caps[2] * UNIT, caps[3] * UNIT], bytes32(0), address(new TacitV2Hasher()), uint256(0), uint256(0)
            ),
            address(chain)
        );
        GasMeter meter = new GasMeter();
        uint256 total;
        uint256 count = vm.parseJsonUint(json, ".count");
        for (uint256 i; i < count; ++i) {
            string memory k = string.concat(".blocks[", vm.toString(i), "]");
            _make(vm.parseJsonBytes(json, string.concat(k, ".make")));
            bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
            for (uint256 j; j < forced.length; ++j) {
                vm.prank(uint8(forced[j][64]) & 1 != 0 ? alice : anyone);
                chain.force(forced[j]);
            }
            vm.warp(vm.parseJsonUint(json, string.concat(k, ".time")));
            TacitBlocksV2.Lists memory l = _lists(k);
            bytes memory words = vm.parseJsonBytes(json, string.concat(k, ".publicValues"));
            uint256[] memory c = vm.parseJsonUintArray(json, string.concat(k, ".caps"));
            bytes32 packed = bytes32((c[0] << 192) | (c[1] << 128) | (c[2] << 64) | c[3]);
            if (chain.capsAt(block.timestamp) != packed) {
                uint256[4] memory base;
                for (uint256 a; a < 4; ++a) {
                    base[a] = c[a] == type(uint64).max ? type(uint256).max : c[a] * UNIT;
                }
                vm.prank(gov);
                chain.setCaps(base);
            }
            vm.cool(address(chain));
            uint256 g = meter.measure(address(chain), abi.encodeCall(TacitBlocksV2.land, (words, new bytes[](2), l)));
            total += g;
            console2.log("block", i + 1, "land exec gas", g);
            assertEq(chain.state(), vm.parseJsonBytes32(json, string.concat(k, ".state")), "state");
        }
        console2.log("four blocks, total", total);
    }
}
