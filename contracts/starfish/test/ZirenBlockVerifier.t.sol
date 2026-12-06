// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";

/// Accepts a packet equal to keccak(digest), refuses other packets, and reverts on an empty one: a stand-in for the generated entry.
contract ShrinkStub is IZirenProofVerifier {
    function verify(bytes calldata packet, bytes32 digest) external pure returns (bool) {
        require(packet.length != 0, "empty");
        return keccak256(packet) == keccak256(abi.encode(keccak256(abi.encode(digest))));
    }
}

contract ZirenBlockVerifierTest is Test {
    function test_checksTheShrinkAgainstTheWordsDigest() public {
        ZirenBlockVerifier v = new ZirenBlockVerifier(new ShrinkStub());
        bytes memory pv = hex"1234";
        bytes memory good = abi.encode(keccak256(abi.encode(sha256(pv))));
        assertTrue(v.verify(pv, good));
        assertFalse(v.verify(hex"1235", good), "another block");
        assertFalse(v.verify(pv, hex"00"), "another proof");
        assertFalse(v.verify(pv, ""), "a reverting check is a refusal");
        vm.expectRevert();
        new ZirenBlockVerifier(IZirenProofVerifier(address(0xdead)));
    }
}
