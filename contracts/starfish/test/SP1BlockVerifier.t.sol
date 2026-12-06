// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";

/// Accepts only proofs equal to keccak(vkey, publicValues), as a stand-in for SP1's check.
contract SP1Stub is ISP1Verifier {
    function verifyProof(bytes32 vkey, bytes calldata publicValues, bytes calldata proof) external pure {
        require(keccak256(proof) == keccak256(abi.encode(keccak256(abi.encode(vkey, publicValues)))), "bad proof");
    }
}

contract SP1BlockVerifierTest is Test {
    function test_acceptsOnlyItsProgramsProofs() public {
        SP1Stub sp1 = new SP1Stub();
        bytes32 vkey = bytes32(uint256(0xb10c));
        SP1BlockVerifier v = new SP1BlockVerifier(sp1, vkey);
        bytes memory pv = hex"1234";
        bytes memory good = abi.encode(keccak256(abi.encode(vkey, pv)));
        assertTrue(v.verify(pv, good));
        assertFalse(v.verify(hex"1235", good), "another block");
        assertFalse(v.verify(pv, abi.encode(keccak256(abi.encode(bytes32(uint256(1)), pv)))), "another program");
        vm.expectRevert();
        new SP1BlockVerifier(sp1, bytes32(0));
    }
}
