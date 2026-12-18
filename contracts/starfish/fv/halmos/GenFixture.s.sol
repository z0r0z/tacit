// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console} from "forge-std/Script.sol";
import {ITurns} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";
import {FVVerifier, FVTurns, FVToken, FVHasher, fvDeploy} from "../adversarial/FVMocks.sol";
import {HalmosAddrs} from "./HalmosAddrs.sol";

/// Deploys the chain (src/, or FV_CHAIN_JSON) concretely against mocks at fixed addresses and prints its runtime code and every
/// non-zero storage slot, which gen_fixture.py writes into TacitBlocksV2Fixture.sol: Halmos then etches the chain instead of
/// running its constructor (whose SHA-256 call Halmos 0.3.3 cannot execute). WINDOW, FORCE_DELAY, MIN_FORCED_LEN and FORCE_FEE are the
/// deployed values (`script/DeployTacitBlocksV2.s.sol`: LAUNCH_WINDOW, LAUNCH_FORCE_DELAY, LAUNCH_MIN_FORCED_LEN, LAUNCH_FORCE_FEE).
contract GenFixture is Script, HalmosAddrs {
    function run() external {
        vm.warp(T0);
        vm.etch(V0, type(FVVerifier).runtimeCode);
        vm.etch(V1, type(FVVerifier).runtimeCode);
        vm.etch(TURNS, type(FVTurns).runtimeCode);
        vm.etch(TAC, type(FVToken).runtimeCode);
        vm.etch(DAI, type(FVToken).runtimeCode);
        vm.etch(WST, type(FVToken).runtimeCode);
        vm.etch(HASHER, type(FVHasher).runtimeCode);
        address[] memory set = new address[](2);
        (set[0], set[1]) = (V0, V1);
        uint256[4] memory caps = [uint256(50 ether), type(uint256).max, 1e30, type(uint256).max];
        bytes memory args = abi.encode(
            set, GOV, bytes32(uint256(0x5bd)), ITurns(TURNS), uint256(1200), uint256(1 hours), TAC, DAI, WST, bytes32(uint256(0xe0)), caps,
            bytes32(0), ITacitV2Hasher(HASHER), uint256(65_536), uint256(0.001 ether)
        );
        address chain = fvDeploy(vm, args);
        console.log("CHAIN", chain);
        console.log("CODE");
        console.logBytes(chain.code);
        for (uint256 i; i < 64; ++i) {
            bytes32 v = vm.load(chain, bytes32(i));
            if (v != 0) {
                console.log("SLOT", i);
                console.logBytes32(v);
            }
        }
    }
}
