// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";

/// Accepts only proofs equal to keccak(vkey, publicValues), as a stand-in for SP1's check; it names itself as a version's verifier
/// does.
contract SP1Stub is ISP1Verifier {
    function VERIFIER_HASH() external pure returns (bytes32) {
        return keccak256("SP1Stub");
    }

    function verifyProof(bytes32 vkey, bytes calldata publicValues, bytes calldata proof) external pure {
        require(keccak256(proof) == keccak256(abi.encode(keccak256(abi.encode(vkey, publicValues)))), "bad proof");
    }
}

/// The shape of SP1's gateway: it verifies by routing a proof to a verifier its owner added, and names no hash of its own.
contract SP1GatewayLike is ISP1Verifier {
    address public owner = msg.sender;
    mapping(bytes4 => address) public routes;

    function addRoute(bytes4 selector, address verifier) external {
        require(msg.sender == owner);
        routes[selector] = verifier;
    }

    function verifyProof(bytes32 vkey, bytes calldata publicValues, bytes calldata proof) external view {
        ISP1Verifier(routes[bytes4(proof[:4])]).verifyProof(vkey, publicValues, proof);
    }
}

/// A verifier that names a zero hash.
contract SP1ZeroHash is ISP1Verifier {
    function VERIFIER_HASH() external pure returns (bytes32) {
        return bytes32(0);
    }

    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {}
}

contract SP1BlockVerifierTest is Test {
    function test_acceptsOnlyItsProgramsProofs() public {
        SP1Stub sp1 = new SP1Stub();
        bytes32 vkey = bytes32(uint256(0xb10c));
        SP1BlockVerifier v = new SP1BlockVerifier(sp1, vkey);
        assertEq(v.SP1_VERIFIER_HASH(), keccak256("SP1Stub"));
        bytes memory pv = hex"1234";
        bytes memory good = abi.encode(keccak256(abi.encode(vkey, pv)));
        assertTrue(v.verify(pv, good));
        assertFalse(v.verify(hex"1235", good), "another block");
        assertFalse(v.verify(pv, abi.encode(keccak256(abi.encode(bytes32(uint256(1)), pv)))), "another program");
        vm.expectRevert(SP1BlockVerifier.BadProgram.selector);
        new SP1BlockVerifier(sp1, bytes32(0));
    }

    /// The leg takes a version's own verifier, fixed for good: one whose proofs an owner can route elsewhere later (the gateway's
    /// shape, which names no hash of its own), or one that names no hash, is refused.
    function test_onlyAVersionsOwnVerifier() public {
        bytes32 vkey = bytes32(uint256(0xb10c));
        SP1GatewayLike gateway = new SP1GatewayLike();
        gateway.addRoute(bytes4(keccak256("SP1Stub")), address(new SP1Stub()));
        vm.expectRevert(SP1BlockVerifier.NotAVersionsVerifier.selector);
        new SP1BlockVerifier(gateway, vkey);
        SP1ZeroHash zero = new SP1ZeroHash();
        vm.expectRevert(SP1BlockVerifier.NotAVersionsVerifier.selector);
        new SP1BlockVerifier(zero, vkey);
        vm.expectRevert(SP1BlockVerifier.BadProgram.selector);
        new SP1BlockVerifier(ISP1Verifier(address(0xdead)), vkey);
    }
}
