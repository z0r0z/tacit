// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {StarfishPoolFactory} from "../src/StarfishPoolFactory.sol";

/// @notice Deploys the staging ground: the factory (its fixed verifier set, the ops multisig as governance) and the ETH
///         and TAC pools with their deposit boxes.
///
///         The ops multisig and TAC addresses are read from contracts/deployments/1.json (`engineAdmin`, `tacToken`) and
///         never typed here: a mistyped ops address strands governance. VERIFIERS (one to four comma-separated addresses)
///         and EMPTY_ROOT (the empty tree's root under the relation's hash) come from the environment once the hash-based
///         verifier and the relation are fixed. Not for use before then.
contract DeployStarfish is Script {
    function run() external {
        string memory json = vm.readFile("../deployments/1.json");
        address ops = vm.parseJsonAddress(json, ".engineAdmin");
        address tac = vm.parseJsonAddress(json, ".tacToken");
        if (block.chainid == 1) {
            require(ops.code.length == 45, "ops multisig: not the 45-byte multisig clone");
            require(tac.code.length != 0, "TAC: no code");
        }
        address[] memory verifiers = vm.envAddress("VERIFIERS", ",");
        bytes32 emptyRoot = vm.envBytes32("EMPTY_ROOT");

        vm.startBroadcast();
        StarfishPoolFactory factory = new StarfishPoolFactory(verifiers, ops, emptyRoot);
        (address ethPool, address ethBoxes) = factory.create(address(0));
        (address tacPool, address tacBoxes) = factory.create(tac);
        vm.stopBroadcast();

        console2.log("factory", address(factory));
        console2.log("ETH pool", ethPool, "boxes", ethBoxes);
        console2.log("TAC pool", tacPool, "boxes", tacBoxes);
        console2.log("governance (ops multisig)", ops);
    }
}
