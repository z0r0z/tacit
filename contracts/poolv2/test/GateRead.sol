// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {BridgeGate} from "../src/BridgeGate.sol";

/// Reads the gate's state that has no getter (it is internal to fit one transaction on a chain that prices code by the
/// byte) by storage slot, with the same names, so a test says `gate.settledAnchor()` as before: `using GateRead for BridgeGate`.
/// The slots are BridgeGate's storage layout (the guest reads 0..3; `test_storageLayoutIsPinned` pins the rest through these).
/// The constants are repeated here as the values the behaviour tests are built around; a gate with other constants fails them.
library GateRead {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function _w(BridgeGate g, uint256 slot) private view returns (bytes32) {
        return vm.load(address(g), bytes32(slot));
    }

    function _m(BridgeGate g, bytes32 key, uint256 slot) private view returns (bytes32) {
        return vm.load(address(g), keccak256(abi.encode(key, slot)));
    }

    function crossOutUnits(BridgeGate g, bytes32 claimId) internal view returns (uint64) {
        return uint64(uint256(_m(g, claimId, 1)));
    }

    function knownBitcoinRoot(BridgeGate g, bytes32 root) internal view returns (bool) {
        return _m(g, root, 8) != 0;
    }

    function knownBitcoinBurnRoot(BridgeGate g) internal view returns (bytes32) {
        return _w(g, 9);
    }

    function lastRelayHeight(BridgeGate g) internal view returns (uint64) {
        return uint64(uint256(_w(g, 12)));
    }

    function ancestry(BridgeGate g) internal view returns (bytes32, bytes32, bytes32, bytes32) {
        return (_w(g, 13), _w(g, 14), _w(g, 15), _w(g, 16));
    }

    function knownBurnRoot(BridgeGate g, bytes32 root) internal view returns (bool) {
        return _m(g, root, 17) != 0;
    }

    function settledAnchor(BridgeGate g) internal view returns (bytes32) {
        return _w(g, 19);
    }

    function pendingAnchor(BridgeGate g) internal view returns (bytes32) {
        return _w(g, 20);
    }

    function pendingSince(BridgeGate g) internal view returns (uint64) {
        return uint64(uint256(_w(g, 21)));
    }

    function lastAttestBlock(BridgeGate g) internal view returns (uint64) {
        return uint64(uint256(_w(g, 21)) >> 64);
    }

    // constants
    function ANCHOR_DWELL(BridgeGate) internal pure returns (uint256) {
        return 100;
    }

    function ANCHOR_MAX_AGE(BridgeGate) internal pure returns (uint256) {
        return 144;
    }

    function MAX_LANE_STALE(BridgeGate) internal pure returns (uint256) {
        return 14_400;
    }

    function MAX_ETH_FINALIZED_AGE(BridgeGate) internal pure returns (uint256) {
        return 6 hours;
    }

    function REFLECTION_MAX_LAG(BridgeGate) internal pure returns (uint256) {
        return 2016;
    }
}
