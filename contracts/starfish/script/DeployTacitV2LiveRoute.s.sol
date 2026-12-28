// SPDX-License-Identifier: MIT
pragma solidity ^0.8.34;

import {Script} from "forge-std/Script.sol";

import {TacitV2LiveRoute, ILiveRouteCalls} from "../src/TacitV2LiveRoute.sol";

/// @notice Deploys the helper that runs a Starfish exit's swap along a route chosen at run time, over the live TacitV2Calls.
///         DEPLOYER_KEY (env, never on the command line) pays the gas and is given no rights: the contract has no owner.
contract DeployTacitV2LiveRoute is Script {
    address constant CALLS = 0x000000000001D6c63B3B5A3013AB50215C407aFB;

    function run() external returns (TacitV2LiveRoute helper) {
        vm.startBroadcast(vm.envUint("DEPLOYER_KEY"));
        helper = new TacitV2LiveRoute(ILiveRouteCalls(CALLS));
        vm.stopBroadcast();
        require(helper.CALLS() == ILiveRouteCalls(CALLS) && helper.EXECUTOR_IMPL().code.length != 0, "not as built");
    }
}
