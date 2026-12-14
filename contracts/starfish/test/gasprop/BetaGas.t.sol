// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../../src/TacitBlocksV2.sol";
import {TacitBlocksV2FixtureTest} from "../TacitBlocksV2Fixture.t.sol";
import {GasMeter} from "../TacitBlocksV2Gas.t.sol";
import {TacitBlocksV2Alpha} from "./TacitBlocksV2Alpha.sol";

/// The beta contract against the alpha, on the fixture's four blocks (blocks as the block program makes them): what each landing costs in
/// execution, and what the alpha needs on top of it, the `withdraw` transactions that pay the credits a landing leaves (each its
/// intrinsic 21,000, its calldata and its execution), which the beta contract pays as it lands. Stub verifiers: the legs' own costs are the
/// same in both and are measured apart. Run with --isolate for storage priced as in a transaction of its own.
contract BetaGasTest is TacitBlocksV2FixtureTest {
    struct Run {
        uint256[4] land; // `land` execution per block
        uint256[4] withdraws; // the withdraw transactions the block's credits need, in gas, intrinsic included
        uint256[4] count; // how many
    }

    function _args14() internal view returns (bytes memory) {
        address[] memory set = new address[](2);
        set[0] = chain.verifierAt(0);
        set[1] = chain.verifierAt(1);
        uint256[] memory caps = vm.parseJsonUintArray(json, ".caps");
        return abi.encode(
            set, gov, vm.parseJsonBytes32(json, ".relation"), address(chain.TURNS()), uint256(600), uint256(10 minutes), address(tac), address(dai),
            address(wst), vm.parseJsonBytes32(json, ".emptyRoot"), [caps[0] * UNIT, caps[1] * UNIT, caps[2] * UNIT, caps[3] * UNIT], bytes32(0),
            address(chain.HASHER()), uint256(0)
        );
    }

    function _calldataGas(bytes memory data) internal pure returns (uint256 g) {
        for (uint256 i; i < data.length; ++i) {
            g += data[i] == 0 ? 4 : 16;
        }
    }

    function _run() internal returns (Run memory r) {
        GasMeter meter = new GasMeter();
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
            r.land[i] = meter.measure(address(chain), abi.encodeCall(TacitBlocksV2.land, (words, new bytes[](2), l)));
            // every credit left, paid by one `withdraw` each
            address[] memory who = new address[](l.exits.length / 96 + l.migrationTotals.length / 96 + l.refunds.length);
            uint256 n;
            for (uint256 at; at < l.exits.length; at += 96) {
                who[n++] = abi.decode(_slice(l.exits, at + 64, 32), (address));
            }
            for (uint256 at; at < l.migrationTotals.length; at += 96) {
                who[n++] = abi.decode(_slice(l.migrationTotals, at, 32), (address));
            }
            for (uint256 q; q < l.refunds.length; ++q) {
                who[n++] = l.refunds[q];
            }
            for (uint256 a; a < 4; ++a) {
                for (uint256 q; q < n; ++q) {
                    bool seen;
                    for (uint256 z; z < q; ++z) {
                        if (who[z] == who[q]) seen = true;
                    }
                    if (seen || chain.owed(bytes32(a + 1), who[q]) == 0) continue;
                    bytes memory data = abi.encodeCall(TacitBlocksV2.withdraw, (bytes32(a + 1), who[q]));
                    vm.cool(address(chain));
                    uint256 g = meter.measure(address(chain), data);
                    r.withdraws[i] += 21_000 + _calldataGas(data) + g;
                    r.count[i] += 1;
                }
            }
            assertEq(chain.state(), vm.parseJsonBytes32(json, string.concat(k, ".state")), "state");
        }
    }

    function test_gas_betaAgainstTheAlpha() public {
        uint256 snap = vm.snapshotState();
        Run memory beta = _run();
        vm.revertToState(snap);
        address at = address(chain);
        // what `deployCodeTo` does, by type (the artifact lookup by name does not find a file under test/gasprop)
        vm.etch(at, abi.encodePacked(type(TacitBlocksV2Alpha).creationCode, _args14()));
        (bool ok, bytes memory runtime) = at.call("");
        require(ok, "the alpha did not construct");
        vm.etch(at, runtime);
        Run memory alpha = _run();
        uint256 sumA;
        uint256 sumB;
        for (uint256 i; i < 4; ++i) {
            console2.log("block", i + 1);
            console2.log("  alpha: land", alpha.land[i], "+ withdraw txs", alpha.withdraws[i]);
            console2.log("  beta : land", beta.land[i], "+ withdraw txs", beta.withdraws[i]);
            sumA += alpha.land[i] + alpha.withdraws[i];
            sumB += beta.land[i] + beta.withdraws[i];
        }
        console2.log("alpha total (land execution + withdraw transactions)", sumA);
        console2.log("beta  total (land execution + withdraw transactions)", sumB);
        assertLt(sumB, sumA, "the leader pays less to get every block's payouts out");
    }
}
