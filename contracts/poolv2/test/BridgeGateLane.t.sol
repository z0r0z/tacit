// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {BridgeGate} from "../src/BridgeGate.sol";
import {ShieldedPoolV2} from "../src/ShieldedPoolV2.sol";
import {BridgeGateTest} from "./BridgeGate.t.sol";
import {DeployBridgeGateTest} from "./DeployBridgeGate.t.sol";
import {GateRead} from "./GateRead.sol";
import {DeployBridgeGate} from "../script/DeployBridgeGate.s.sol";

/// The lane's clock starts at deployment: a gate whose first proof never comes stops taking cross-outs after MAX_LANE_STALE blocks.
contract BridgeGateLaneTest is BridgeGateTest {
    using GateRead for BridgeGate;

    /// Orphans the block the gate last attested (relay block 33) by a heavier branch that forks 13 blocks below it
    /// (a reorg of the attested block, deeper than CONF = 6), and lets the new matured anchor settle.
    function _deepReorg() internal returns (bytes32 newHead) {
        newHead = relay.fork(relay.at(20), 40, 4242);
        relay.setTip(newHead);
        _settle(gate);
    }



    // ───────── first-proof outage ─────────

    function test_crossOutRefusesWhenTheLaneNeverAttestedWithinTheBound() public {
        vm.roll(block.number + gate.MAX_LANE_STALE() + 1);
        ShieldedPoolV2.Transaction memory t = _tx(ETH, 11, 1e8, DEST);
        vm.prank(alice);
        vm.expectRevert(BridgeGate.LaneStale.selector); 
        gate.crossOut(t);
    }
}

/// a real (non-mock) gate script run on a chain whose beacon chain is not Ethereum mainnet. The eth-reflection guest is
/// pinned to MAINNET_PINS (genesis validators root, fork schedule), so such a gate can never be attested, and meanwhile
/// it would keep taking cross-outs. The script refuses.
contract BridgeGateRealChainTest is DeployBridgeGateTest {
    function test_aRealGateOnANonMainnetChainIsRefused() public {
        address(script).call(abi.encodeWithSignature("denyAnyChain()")); // the harness asks for the script's own chain rule (patched head only)
        uint256[3] memory ids = [uint256(11155111), 8453, 10];
        for (uint256 i; i < ids.length; ++i) {
            vm.chainId(ids[i]);
            script.put("GATE_ETH_GENESIS_TIME", bytes32(uint256(1_606_824_023))); // L2s are not known to the script: named
            if (ids[i] == 11155111) script.put("GATE_ETH_GENESIS_TIME", bytes32(0)); // Sepolia's is built in
            vm.expectRevert(); // SAFE behaviour
            script.wiringFor(deployer, "v1");
        }
    }
}
