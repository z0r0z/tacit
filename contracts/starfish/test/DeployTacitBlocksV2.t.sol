// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {DeployTacitBlocksV2} from "../script/DeployTacitBlocksV2.s.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {TacitV2Hasher} from "../src/TacitV2Hasher.sol";

/// The streaming shrink entry's shape: `begin`, then `step` for each segment, settle a proof, and `verify` reads what they recorded.
contract StreamingEntry {
    mapping(bytes32 => bool) public verified;

    function begin(bytes calldata packet, bytes32 digest) external pure returns (bytes memory) {
        return abi.encode(digest, keccak256(packet));
    }

    function step(uint256, bytes calldata state, bytes calldata) external returns (bytes memory) {
        verified[bytes32(state[:32])] = true;
        return "";
    }

    function verify(bytes calldata, bytes32 digest) external view returns (bool) {
        return verified[digest];
    }
}

/// The two-step build's shape: `begin` and `finish` settle a proof, but `finish` carries the whole recorded context (about 280 KB).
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

/// What the deploy script checks before it deploys: the Ziren entry is the pinned code and the streaming build, and every program
/// pin comes from `programs/pins.json`, none missing or zero.
contract DeployTacitBlocksV2Test is Test {
    DeployTacitBlocksV2 d;

    function setUp() public {
        d = new DeployTacitBlocksV2();
    }

    function test_theZirenEntryMustBeThePinnedStreamingBuild() public {
        address streaming = address(new StreamingEntry());
        d.checkZirenEntry(streaming, streaming.codehash);
        vm.expectRevert(bytes("Ziren entry: not the pinned code"));
        d.checkZirenEntry(streaming, keccak256("another build"));
        address two = address(new TwoStepEntry());
        vm.expectRevert(bytes("Ziren entry: not the streaming build"));
        d.checkZirenEntry(two, two.codehash);
        address one = address(new OneStepEntry());
        vm.expectRevert(bytes("Ziren entry: not the streaming build"));
        d.checkZirenEntry(one, one.codehash);
        vm.expectRevert(bytes("Ziren entry: no code"));
        d.checkZirenEntry(address(0xdead), bytes32(0));
    }

    /// The streaming entry OPSuccinct's generator (with `e2e/ziren-main-port.diff`) built on Ziren main for the block program before
    /// the four assets (the build the streaming settlement was measured on; its source program hash 0x43449f5b...), as its runtime
    /// code with the immutables blank: the deploy script takes it, and so does the Ziren leg's scan.
    function test_theGeneratedStreamingEntryPassesBothChecks() public {
        bytes memory code = vm.parseBytes(vm.readFile("test/fixtures/ziren-streaming-entry.hex"));
        address entry = address(0x5157);
        vm.etch(entry, code);
        d.checkZirenEntry(entry, keccak256(code));
        ZirenBlockVerifier leg = new ZirenBlockVerifier(IZirenProofVerifier(entry));
        assertEq(leg.SHRINK_CODEHASH(), keccak256(code));
    }

    /// The committed CREATE3 places: every salt the deployer's (its address, then a zero byte, so only the deployer reaches the
    /// address and it is the same on every chain), the chain, the zap and the boxes behind six zero bytes and the rest behind five,
    /// no two alike, and the three the UI wires in and the exodus hasher as recorded.
    function test_theCommittedPlacesAreTheDeployers() public view {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile("script/create3.json"));
        assertEq(p.deployer, 0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7, "the protocol's deployer");
        DeployTacitBlocksV2.Place[8] memory all = [p.chain, p.zap, p.boxes, p.turns, p.sp1, p.zirenLeg, p.sp1Leg, p.hasher];
        for (uint256 i; i < 8; ++i) {
            assertEq(bytes20(all[i].salt), bytes20(p.deployer), "the deployer's salt");
            assertEq(uint8(all[i].salt[20]), 0, "no chain id in the salt");
            assertLt(uint160(all[i].addr), uint160(1) << (i < 3 ? 112 : 120), "six leading zero bytes for the core, five for the rest");
            for (uint256 j; j < i; ++j) {
                assertTrue(all[i].addr != all[j].addr, "two places alike");
            }
        }
        assertEq(p.chain.addr, 0x0000000000000C9e1D42cBD694a1DD3715e22D83);
        assertEq(p.zap.addr, 0x0000000000002b78A4B9cDfc4578cd47576B6D16);
        assertEq(p.boxes.addr, 0x000000000000405778DcE503380Cfc52Cd3b4116);
        assertEq(p.hasher.addr, 0x000000000001ff6d6228b14c7120565E801FbC0E);
    }

    function test_theProgramsComeFromThePins() public view {
        DeployTacitBlocksV2.Pins memory p = d.readPins(_pins(bytes32(uint256(5))));
        assertEq(p.sp1Elf, bytes32(uint256(1)));
        assertEq(p.sp1Vkey, bytes32(uint256(2)));
        assertEq(p.zirenElf, bytes32(uint256(3)));
        assertEq(p.zirenVkey, bytes32(uint256(4)));
        assertEq(p.zirenEntry, bytes32(uint256(5)));
        assertEq(p.hasher, bytes32(uint256(6)));
    }

    /// The exodus hasher's pin is the code this repository compiles for it: the deploy script refuses any other.
    function test_theHasherPinIsTheCompiledHasher() public {
        assertEq(address(new TacitV2Hasher()).codehash, vm.parseJsonBytes32(vm.readFile("programs/pins.json"), ".exodus.hasher_codehash"));
    }

    function test_aMissingOrZeroPinIsRefused() public {
        vm.expectRevert(bytes("pins: a pin is zero"));
        d.readPins(_pins(bytes32(0)));
        vm.expectRevert();
        d.readPins('{"sp1": {"elf_sha256": "0x01", "vkey": "0x02"}, "ziren": {"elf_sha256": "0x03", "program_vkey": "0x04"}}');
        vm.expectRevert();
        d.readPins(
            string.concat(
                '{"sp1": {"elf_sha256": "', vm.toString(bytes32(uint256(1))), '", "vkey": "', vm.toString(bytes32(uint256(2))),
                '"}, "ziren": {"elf_sha256": "', vm.toString(bytes32(uint256(3))), '", "program_vkey": "', vm.toString(bytes32(uint256(4))),
                '", "entry_codehash": "', vm.toString(bytes32(uint256(5))), '"}}'
            )
        );
    }

    /// `programs/pins.json`'s shape, with the Ziren entry's code hash given.
    function _pins(bytes32 entry) internal pure returns (string memory) {
        return string.concat(
            '{"sp1": {"elf_sha256": "', vm.toString(bytes32(uint256(1))), '", "vkey": "', vm.toString(bytes32(uint256(2))),
            '"}, "ziren": {"elf_sha256": "', vm.toString(bytes32(uint256(3))), '", "program_vkey": "', vm.toString(bytes32(uint256(4))),
            '", "entry_codehash": "', vm.toString(entry), '"}, "exodus": {"hasher_codehash": "', vm.toString(bytes32(uint256(6))), '"}}'
        );
    }
}
