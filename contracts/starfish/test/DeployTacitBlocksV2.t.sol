// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {DeployTacitBlocksV2} from "../script/DeployTacitBlocksV2.s.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {TacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Box} from "../src/TacitV2Boxes.sol";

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

/// A plain contract, standing in for a kernel, a token or Permit2 (it only needs code).
contract Plain {
    function f() external pure returns (uint256) {
        return 1;
    }
}

/// A contract that can run another's code as its own (a proxy's DELEGATECALL).
contract Proxyish {
    function f(address to) external returns (bool ok) {
        (ok,) = to.delegatecall("");
    }
}

/// The streaming entry with the generated entry's kernel list (`kernelCount()`, `kernels(i)`).
contract KernelEntry is StreamingEntry {
    address[] public kernels;

    constructor(address[] memory ks) {
        kernels = ks;
    }

    function kernelCount() external view returns (uint256) {
        return kernels.length;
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

    /// The code pins are the code this repository compiles: the deploy script refuses any other compile (`checkCode`). The Ziren
    /// entry's kernel list is pinned once the entry is deployed (blank until then: nothing deploys).
    function test_theCodePinsAreTheCompiledCode() public view {
        string memory json = vm.readFile("programs/pins.json");
        DeployTacitBlocksV2.CodePins memory have = d.compiledCode();
        assertEq(have.chain, vm.parseJsonBytes32(json, ".code.TacitBlocksV2"), "TacitBlocksV2");
        assertEq(have.boxes, vm.parseJsonBytes32(json, ".code.TacitV2Boxes"), "TacitV2Boxes");
        assertEq(have.box, vm.parseJsonBytes32(json, ".code.TacitV2Box"), "TacitV2Box");
        assertEq(have.zap, vm.parseJsonBytes32(json, ".code.TacitV2Zap"), "TacitV2Zap");
        assertEq(have.zirenLeg, vm.parseJsonBytes32(json, ".code.ZirenBlockVerifier"), "ZirenBlockVerifier");
        assertEq(have.sp1Leg, vm.parseJsonBytes32(json, ".code.SP1BlockVerifier"), "SP1BlockVerifier");
        assertEq(have.sp1, vm.parseJsonBytes32(json, ".code.SP1VerifierPraxis"), "SP1VerifierPraxis");
        assertEq(have.fixedTurns, vm.parseJsonBytes32(json, ".code.FixedTurns"), "FixedTurns");
        assertEq(have.seats, vm.parseJsonBytes32(json, ".code.TacitSeatsV2"), "TacitSeatsV2");
        // the boxes' BOX_CODE_HASH, every box address's, is the pinned box code
        assertEq(have.box, keccak256(type(TacitV2Box).creationCode));
    }

    function test_anotherCompileIsRefused() public {
        DeployTacitBlocksV2.CodePins memory p = d.compiledCode();
        d.checkCode(p, 1);
        d.checkCode(p, 2);
        DeployTacitBlocksV2.CodePins memory bad = p;
        bad.chain = keccak256("another chain");
        vm.expectRevert(bytes("TacitBlocksV2: not the pinned code"));
        d.checkCode(bad, 0);
        bad = d.compiledCode();
        bad.box = keccak256("another box");
        vm.expectRevert(bytes("TacitV2Box: not the pinned code"));
        d.checkCode(bad, 0);
        bad = d.compiledCode();
        bad.seats = keccak256("other seats");
        d.checkCode(bad, 1);
        vm.expectRevert(bytes("TacitSeatsV2: not the pinned code"));
        d.checkCode(bad, 2);
        vm.expectRevert(); // (the kernel list is blank until the entry is deployed: nothing deploys)
        d.readCodePins(vm.readFile("programs/pins.json"));
    }

    /// The Ziren entry's kernels: each must be plain code that runs only itself, and their (address, code hash) list is what the
    /// pin fixes.
    function test_theZirenKernelsArePinnedAndScanned() public {
        address[] memory ks = new address[](2);
        ks[0] = address(new Plain());
        ks[1] = address(new OneStepEntry());
        address entry = address(new KernelEntry(ks));
        assertEq(d.zirenKernels(entry), keccak256(abi.encode(ks[0], ks[0].codehash, ks[1], ks[1].codehash)));
        // the same addresses with other code there: another hash
        bytes32 before = d.zirenKernels(entry);
        vm.etch(ks[1], address(new TwoStepEntry()).code);
        assertTrue(d.zirenKernels(entry) != before, "a kernel's code is in the pin");

        ks[1] = address(new Proxyish());
        address proxied = address(new KernelEntry(ks));
        vm.expectRevert(bytes("Ziren entry: a kernel not plain code that runs only itself"));
        d.zirenKernels(proxied);
        ks[1] = address(0xdead);
        address empty = address(new KernelEntry(ks));
        vm.expectRevert(bytes("Ziren entry: a kernel not plain code that runs only itself"));
        d.zirenKernels(empty);
        ks[1] = address(0x1234);
        vm.etch(ks[1], hex"ef0100000000000000000000000000000000000000beef");
        address delegated = address(new KernelEntry(ks));
        vm.expectRevert(bytes("Ziren entry: a kernel not plain code that runs only itself"));
        d.zirenKernels(delegated);
        address none = address(new KernelEntry(new address[](0)));
        vm.expectRevert(bytes("Ziren entry: no kernel list"));
        d.zirenKernels(none);
        address streaming = address(new StreamingEntry());
        vm.expectRevert(bytes("Ziren entry: no kernel list"));
        d.zirenKernels(streaming);
    }

    /// A whole deployment (plain CREATE, a test chain): it passes its own post-deploy checks, and each check refuses a contract
    /// whose code or inputs are not the ones given.
    function test_aDeploymentPassesItsPostDeployChecks() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        d.verifyDeployment(c, dep);
        assertEq(dep.boxes.BOX_CODE_HASH(), c.code.box);

        DeployTacitBlocksV2.Config memory bad = _copy(c);
        bad.relation = bytes32(uint256(0xbad));
        vm.expectRevert(bytes("chain: not the pinned code run with the inputs given"));
        d.verifyDeployment(bad, dep);
        bad = _copy(c);
        bad.code.box = keccak256("another box");
        vm.expectRevert(bytes("boxes: not the pinned box code"));
        d.verifyDeployment(bad, dep);
        bad = _copy(c);
        bad.live = address(new Plain());
        vm.expectRevert(bytes("boxes: not the pinned code run with the inputs given"));
        d.verifyDeployment(bad, dep);

        // the zap's place with other code: the check finds it
        vm.etch(address(dep.zap), address(new Plain()).code);
        vm.expectRevert(bytes("zap: not the pinned code run with the inputs given"));
        d.verifyDeployment(c, dep);
    }

    function test_aDeploymentChecksTheKernelsAndTheCodeFirst() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Config memory bad = _copy(c);
        bad.code.zirenKernels = keccak256("other kernels");
        vm.expectRevert(bytes("Ziren entry: not the pinned kernels"));
        d.deploy(bad);
        bad = _copy(c);
        bad.code.zap = keccak256("another zap");
        vm.expectRevert(bytes("TacitV2Zap: not the pinned code"));
        d.deploy(bad);
    }

    /// A copy of `c` (a memory struct assigned is the same struct).
    function _copy(DeployTacitBlocksV2.Config memory c) internal pure returns (DeployTacitBlocksV2.Config memory) {
        return abi.decode(abi.encode(c), (DeployTacitBlocksV2.Config));
    }

    function _config() internal returns (DeployTacitBlocksV2.Config memory c) {
        address[] memory ks = new address[](1);
        ks[0] = address(new Plain());
        address entry = address(new KernelEntry(ks));
        c.ops = address(0x0915);
        c.tac = address(new Plain());
        c.dai = address(new Plain());
        c.wsteth = address(new Plain());
        c.permit2 = address(new Plain());
        c.pins = DeployTacitBlocksV2.Pins(
            bytes32(uint256(1)), bytes32(uint256(0x5b1)), bytes32(uint256(3)), bytes32(uint256(4)), entry.codehash,
            address(new TacitV2Hasher()).codehash
        );
        c.code = d.compiledCode();
        c.code.zirenKernels = d.zirenKernels(entry);
        c.shrink = entry;
        c.relation = bytes32(uint256(0x5bd));
        c.emptyRoot = d.emptyNoteRoot(address(new TacitV2Hasher()));
        c.caps = [uint256(10 ether), 100_000 ether, 25_000 ether, 10 ether];
        c.window = 600;
        c.forceDelay = 1 hours;
        c.minForcedLen = 65_536;
        c.leader = address(0x1EAD);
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
