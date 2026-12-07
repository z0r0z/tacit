// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {DeployTacitBlocksV2} from "../script/DeployTacitBlocksV2.s.sol";

/// The two-step shrink entry's shape: `begin` and `finish` settle a proof, and `verify` reads what they recorded.
contract TwoStepEntry {
    mapping(bytes32 => bool) public verified;
    mapping(bytes32 => bool) public pending;

    function begin(bytes calldata packet, bytes32 digest) external returns (bytes memory) {
        pending[keccak256(abi.encode(digest, packet))] = true;
        return packet;
    }

    function finish(bytes calldata context) external {
        verified[bytes32(context[:32])] = true;
    }

    function verify(bytes calldata, bytes32 digest) external view returns (bool) {
        return verified[digest];
    }
}

/// The one-transaction build's shape: `verify` alone.
contract OneStepEntry {
    function verify(bytes calldata packet, bytes32 digest) external pure returns (bool) {
        return keccak256(packet) == digest;
    }
}

/// What the deploy script checks before it deploys: the Ziren entry is the pinned code and the two-step build, and every program
/// pin comes from `programs/pins.json`, none missing or zero.
contract DeployTacitBlocksV2Test is Test {
    DeployTacitBlocksV2 d;

    function setUp() public {
        d = new DeployTacitBlocksV2();
    }

    function test_theZirenEntryMustBeThePinnedTwoStepBuild() public {
        address two = address(new TwoStepEntry());
        d.checkZirenEntry(two, two.codehash);
        vm.expectRevert(bytes("Ziren entry: not the pinned code"));
        d.checkZirenEntry(two, keccak256("another build"));
        address one = address(new OneStepEntry());
        vm.expectRevert(bytes("Ziren entry: not the two-step build"));
        d.checkZirenEntry(one, one.codehash);
        vm.expectRevert(bytes("Ziren entry: no code"));
        d.checkZirenEntry(address(0xdead), bytes32(0));
    }

    function test_theProgramsComeFromThePins() public view {
        DeployTacitBlocksV2.Pins memory p = d.readPins(_pins(bytes32(uint256(5))));
        assertEq(p.sp1Elf, bytes32(uint256(1)));
        assertEq(p.sp1Vkey, bytes32(uint256(2)));
        assertEq(p.zirenElf, bytes32(uint256(3)));
        assertEq(p.zirenVkey, bytes32(uint256(4)));
        assertEq(p.zirenEntry, bytes32(uint256(5)));
    }

    function test_aMissingOrZeroPinIsRefused() public {
        vm.expectRevert(bytes("pins: a pin is zero"));
        d.readPins(_pins(bytes32(0)));
        vm.expectRevert();
        d.readPins('{"sp1": {"elf_sha256": "0x01", "vkey": "0x02"}, "ziren": {"elf_sha256": "0x03", "program_vkey": "0x04"}}');
    }

    /// `programs/pins.json`'s shape, with the Ziren entry's code hash given.
    function _pins(bytes32 entry) internal pure returns (string memory) {
        return string.concat(
            '{"sp1": {"elf_sha256": "', vm.toString(bytes32(uint256(1))), '", "vkey": "', vm.toString(bytes32(uint256(2))),
            '"}, "ziren": {"elf_sha256": "', vm.toString(bytes32(uint256(3))), '", "program_vkey": "', vm.toString(bytes32(uint256(4))),
            '", "entry_codehash": "', vm.toString(entry), '"}}'
        );
    }
}
