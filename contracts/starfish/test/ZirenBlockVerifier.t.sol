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

/// A proxy: it runs whatever its implementation is, as its own.
contract ShrinkProxy {
    address immutable IMPL;

    constructor(address impl) {
        IMPL = impl;
    }

    fallback() external {
        address impl = IMPL;
        assembly {
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), impl, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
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

    /// The leg records the entry's code hash, and takes only an entry whose code is the only code it runs as its own: no proxy (a
    /// DELEGATECALL or CALLCODE that can run), no SELFDESTRUCT that can run, no EIP-7702 delegation. The code is read as the EVM runs
    /// it: a PUSH's data, or bytes after a STOP, RETURN, REVERT, INVALID or JUMP with no JUMPDEST before them, are no instructions.
    function test_theEntryIsPinnedAndRunsOnlyItself() public {
        ShrinkStub stub = new ShrinkStub();
        ZirenBlockVerifier v = new ZirenBlockVerifier(stub);
        assertEq(v.SHRINK_CODEHASH(), address(stub).codehash);
        assertTrue(v.SHRINK_CODEHASH() != bytes32(0));

        ShrinkProxy proxy = new ShrinkProxy(address(stub));
        vm.expectRevert(ZirenBlockVerifier.BadEntry.selector);
        new ZirenBlockVerifier(IZirenProofVerifier(address(proxy)));
        bytes[6] memory refused = [
            bytes(hex"5f5f5f5f5f5f5ff400"), // DELEGATECALL
            hex"5f5f5f5f5f5f5f5ff200", // CALLCODE
            hex"5fff", // SELFDESTRUCT
            hex"005bf4", // a JUMPDEST after a STOP: what follows runs
            hex"6100f45bf4", // after PUSH2's data, a JUMPDEST and a DELEGATECALL
            abi.encodePacked(hex"ef0100", address(stub)) // an EIP-7702 delegation
        ];
        for (uint256 k; k < refused.length; ++k) {
            address at = address(uint160(0xe0000 + k));
            vm.etch(at, refused[k]);
            vm.expectRevert(ZirenBlockVerifier.BadEntry.selector);
            new ZirenBlockVerifier(IZirenProofVerifier(at));
        }
        bytes[4] memory taken = [
            bytes(hex"60f400"), // PUSH1 0xf4: data
            hex"7f5bf4f2ff5bf4f2ff5bf4f2ff5bf4f2ff5bf4f2ff5bf4f2ff5bf4f2ff5bf4f2ff00", // PUSH32's data
            hex"00f4f2ff", // after a STOP, no JUMPDEST: never runs
            hex"5f56fef4" // after a JUMP and an INVALID, no JUMPDEST
        ];
        for (uint256 k; k < taken.length; ++k) {
            address at = address(uint160(0xf0000 + k));
            vm.etch(at, taken[k]);
            assertEq(new ZirenBlockVerifier(IZirenProofVerifier(at)).SHRINK_CODEHASH(), keccak256(taken[k]));
        }
    }
}
