// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IGateSP1Verifier, IGateRelay} from "../src/BridgeGate.sol";

// Stand-ins for the gate's SP1 verifier and Bitcoin header relay. Shared by the unit tests and the deploy script (which lands them on test chains only).

/// Accepts any proof unless told to refuse; remembers which program key it was asked about.
contract MockSP1 is IGateSP1Verifier {
    bool public refuse;
    bytes32 public lastKey;

    function setRefuse(bool r) external {
        refuse = r;
    }

    function verifyProof(bytes32 key, bytes calldata, bytes calldata) external view override {
        require(!refuse, "bad proof");
        key; // silence unused
    }
}

/// A header relay with a canonical chain (blocks 0..n-1, height BASE + i) that tests can fork and reorg: every block it
/// has ever seen keeps its height and parent (as the real relay does), and `tip` is whatever the test last set.
contract MockGateRelay is IGateRelay {
    uint256 public constant BASE = 800_000;
    bytes32[] public chain;
    bytes32 public tipHash;
    mapping(bytes32 => bytes32) public parentOf;
    mapping(bytes32 => uint256) public heightOf;

    constructor(uint256 n) {
        for (uint256 i; i < n; ++i) {
            bytes32 h = keccak256(abi.encode("btc", i));
            parentOf[h] = i == 0 ? bytes32(0) : chain[i - 1];
            heightOf[h] = BASE + i;
            chain.push(h);
        }
        tipHash = chain[n - 1];
    }

    function at(uint256 i) external view returns (bytes32) {
        return chain[i];
    }

    function length() external view returns (uint256) {
        return chain.length;
    }

    /// The canonical chain grows by `n` blocks (and the tip with it).
    function extend(uint256 n) external {
        for (uint256 k; k < n; ++k) {
            bytes32 h = keccak256(abi.encode("btc", chain.length));
            parentOf[h] = chain[chain.length - 1];
            heightOf[h] = BASE + chain.length;
            chain.push(h);
        }
        tipHash = chain[chain.length - 1];
    }

    /// Adds `n` blocks on top of `base` (not canonical until setTip) and returns the new head.
    function fork(bytes32 base, uint256 n, uint256 salt) external returns (bytes32 head) {
        head = base;
        for (uint256 k; k < n; ++k) {
            bytes32 nh = keccak256(abi.encode("fork", salt, heightOf[head] + 1, head));
            parentOf[nh] = head;
            heightOf[nh] = heightOf[head] + 1;
            head = nh;
        }
    }

    function setTip(bytes32 h) external {
        tipHash = h;
    }

    function tip() external view override returns (bytes32) {
        return tipHash;
    }

    function blockParent(bytes32 h) external view override returns (bytes32) {
        return parentOf[h];
    }

    function blockHeight(bytes32 h) external view override returns (uint256) {
        return heightOf[h];
    }
}
