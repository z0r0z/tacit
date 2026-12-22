// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {DeployTacitBlocksV2} from "../script/DeployTacitBlocksV2.s.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {IZirenStream} from "../src/IZirenStream.sol";
import {TacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Box} from "../src/TacitV2Boxes.sol";
import {SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitSeatsV2} from "../src/TacitSeatsV2.sol";

/// The streaming shrink entry's shape: `begin` (which also runs the first segment), then `step` for each later segment, settle a
/// proof, and `verify` reads what they recorded.
contract StreamingEntry {
    mapping(bytes32 => bool) public verified;

    function begin(bytes calldata packet, bytes32 digest, bytes calldata) external pure returns (bytes memory) {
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

/// The streaming build without the merged first step: `begin(bytes,bytes32)` and a step 0 (the ABI the entry had before `begin` took
/// the first chunk). The deploy script, the gate and the leader speak the merged one, so it is refused.
contract UnmergedStreamingEntry {
    function begin(bytes calldata packet, bytes32 digest) external pure returns (bytes memory) {
        return abi.encode(digest, keccak256(packet));
    }

    function step(uint256, bytes calldata, bytes calldata) external pure returns (bytes memory) {
        return "";
    }

    function verify(bytes calldata, bytes32) external pure returns (bool) {
        return false;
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

/// The script with a final program key, a pins text and the canonical check stood in for, one at a time by its setters.
contract StandInScript is DeployTacitBlocksV2 {
    bytes32 key;
    string json;

    function set(bytes32 key_, string memory json_) external {
        key = key_;
        json = json_;
    }

    function finalZirenProgramVkey() public view override returns (bytes32) {
        return key;
    }

    function pinsJson() public view override returns (string memory) {
        return json;
    }

    function checkCanonical(Config memory) public view override {}
}

/// What the deploy script checks before it deploys: the Ziren entry is the pinned code and the streaming build, and every program
/// pin comes from `programs/pins.json`, none missing or zero.
contract DeployTacitBlocksV2Test is Test {
    /// The alpha's places (the live deployment's), kept as a fixture: the structure tests read it, the new deployment's file is the script's.
    string constant ALPHA_PLACES = "test/fixtures/create3-alpha.json";
    DeployTacitBlocksV2 d;

    function setUp() public {
        d = new DeployTacitBlocksV2();
    }

    /// The one place the generator's selector for the merged `begin` is written out: a change of the entry's `begin` is a change of
    /// `IZirenStream` (and of `ENTRY_FLAGS` in `programs/ziren-entry.sh`, `ZIREN_BEGIN_SIGNATURE` in the leader), and this line.
    function test_theEntrysBeginIsTheGeneratorsMergedOne() public pure {
        assertEq(IZirenStream.begin.selector, bytes4(0x75f9411b), "begin(bytes,bytes32,bytes)");
        assertEq(IZirenStream.step.selector, bytes4(keccak256("step(uint256,bytes,bytes)")));
        assertEq(IZirenStream.verify.selector, bytes4(keccak256("verify(bytes,bytes32)")));
    }

    /// `test/fixtures/ziren-streaming-entry.hex` is the entry the pins name. Until `programs/ziren-entry.sh --write` replaces it with the
    /// merged build it is the deployed entry (`begin(bytes,bytes32)`), which the script now refuses, so the tests that run the script's
    /// entry check on that code wait for the new fixture (and run by themselves once it holds `begin(bytes,bytes32,bytes)`).
    function _skipWhileTheFixtureIsTheUnmergedEntry(bytes memory code) internal {
        bytes4 sel = IZirenStream.begin.selector;
        for (uint256 i; i + 4 < code.length; ++i) {
            if (uint8(code[i]) == 0x63 && bytes4(bytes.concat(code[i + 1], code[i + 2], code[i + 3], code[i + 4])) == sel) return;
        }
        vm.skip(true, "the entry fixture is the unmerged build: regenerate it with programs/ziren-entry.sh --write");
    }

    function test_theZirenEntryMustBeThePinnedStreamingBuild() public {
        address streaming = address(new StreamingEntry());
        d.checkZirenEntry(streaming, streaming.codehash);
        vm.expectRevert(bytes("Ziren entry: not the pinned code"));
        d.checkZirenEntry(streaming, keccak256("another build"));
        address two = address(new TwoStepEntry());
        vm.expectRevert(bytes("Ziren entry: not the streaming build"));
        d.checkZirenEntry(two, two.codehash);
        address unmerged = address(new UnmergedStreamingEntry());
        vm.expectRevert(bytes("Ziren entry: not the streaming build"));
        d.checkZirenEntry(unmerged, unmerged.codehash);
        address one = address(new OneStepEntry());
        vm.expectRevert(bytes("Ziren entry: not the streaming build"));
        d.checkZirenEntry(one, one.codehash);
        vm.expectRevert(bytes("Ziren entry: no code"));
        d.checkZirenEntry(address(0xdead), bytes32(0));
    }

    /// The streaming entry OPSuccinct's generator built for the 30-round Poseidon2 and the Q6 WHIR schedule (source program hash
    /// 0xc5795173...), from a real shrink proof of the block program, as its runtime code with the immutables blank: the deploy
    /// script takes it, and so does the Ziren leg's scan.
    function test_theGeneratedStreamingEntryPassesBothChecks() public {
        bytes memory code = vm.parseBytes(vm.readFile("test/fixtures/ziren-streaming-entry.hex"));
        _skipWhileTheFixtureIsTheUnmergedEntry(code);
        address entry = address(0x5157);
        vm.etch(entry, code);
        d.checkZirenEntry(entry, keccak256(code));
        ZirenBlockVerifier leg = new ZirenBlockVerifier(IZirenProofVerifier(entry));
        assertEq(leg.SHRINK_CODEHASH(), keccak256(code));
    }

    /// The places file may hold more kernel slots than a build uses (the R33 candidate has 38 kernels where the committed file holds
    /// 40): `ZirenKernelCount` names how many of the first are the build's, the count key is not itself a kernel place, a count that
    /// is zero or past the slots is refused, and without the key every slot is a kernel as it always was.
    function test_theKernelPlacesFollowTheirCountKey() public {
        string memory file = vm.readFile(ALPHA_PLACES);
        DeployTacitBlocksV2.Places memory all = d.readPlaces(file);
        assertEq(all.zirenKernels.length, 40, "the committed file holds forty kernel slots");

        string memory with38 = _withKernelCount(file, 38);
        DeployTacitBlocksV2.Places memory p = d.readPlaces(with38);
        assertEq(p.zirenKernels.length, 38, "the build's thirty-eight");
        assertEq(p.zirenKernels[0].addr, all.zirenKernels[0].addr, "the first slot is the first kernel");
        assertEq(p.zirenKernels[37].addr, all.zirenKernels[37].addr, "the last used slot is the thirty-eighth");
        assertEq(p.zirenKernels[37].salt, all.zirenKernels[37].salt, "with its own salt");
        assertEq(p.chain.addr, all.chain.addr, "the rest of the places do not move");
        assertEq(p.zirenEntry.addr, all.zirenEntry.addr, "nor the entry's");

        // the count key is not a kernel place: all forty named gives forty, not forty-one
        assertEq(d.readPlaces(_withKernelCount(file, 40)).zirenKernels.length, 40, "the count key is no kernel");

        string memory zero = _withKernelCount(file, 0);
        string memory past = _withKernelCount(file, 41);
        vm.expectRevert(bytes("create3.json: ZirenKernelCount is not within the kernel places"));
        d.readPlaces(zero);
        vm.expectRevert(bytes("create3.json: ZirenKernelCount is not within the kernel places"));
        d.readPlaces(past);
    }

    /// `file` (an object) with `ZirenKernelCount` as its first key.
    function _withKernelCount(string memory file, uint256 count) internal pure returns (string memory) {
        bytes memory b = bytes(file);
        bytes memory tail = new bytes(b.length - 1);
        for (uint256 i; i < tail.length; ++i) {
            tail[i] = b[i + 1];
        }
        return string.concat('{"ZirenKernelCount":', vm.toString(count), ",", string(tail));
    }

    /// The committed CREATE3 places: every salt the deployer's (its address, then a zero byte, so only the deployer reaches the
    /// address and it is the same on every chain), the chain, the zap and the boxes behind six zero bytes and the rest behind five,
    /// no two alike, and the three the UI wires in and the exodus hasher as recorded.
    function test_theCommittedPlacesAreTheDeployers() public view {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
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
        assertEq(p.emptyNoteRoot, bytes32(uint256(7)));
    }

    /// The exodus hasher's pin is the code this repository compiles for it: the deploy script refuses any other.
    function test_theHasherPinIsTheCompiledHasher() public {
        assertEq(address(new TacitV2Hasher()).codehash, vm.parseJsonBytes32(vm.readFile("programs/pins.json"), ".exodus.hasher_codehash"));
    }

    /// The genesis empty note root is pinned as a number of its own, apart from the hasher: the pinned hasher computes it, and so does the
    /// one value the live alpha chain carries (so a hasher that drifted and a root that drifted with it cannot pass together).
    function test_theEmptyNoteRootPinIsWhatThePinnedHasherComputes() public {
        string memory json = vm.readFile("programs/pins.json");
        bytes32 pinned = vm.parseJsonBytes32(json, ".exodus.empty_note_root");
        assertEq(pinned, 0x22b9a0ca0ab64bc716cc0d725d4a01805724e64e08c28ee65c1bd5364be067fd, "the value the alpha chain carries");
        assertEq(d.emptyNoteRoot(address(new TacitV2Hasher())), pinned, "the pinned hasher's empty tree");
        assertEq(d.readPins(json).emptyNoteRoot, pinned);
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
        assertEq(have.calls, vm.parseJsonBytes32(json, ".code.TacitV2Calls"), "TacitV2Calls");
        assertEq(have.lens, vm.parseJsonBytes32(json, ".code.TacitV2Lens"), "TacitV2Lens");
        assertEq(have.gate, vm.parseJsonBytes32(json, ".code.ZirenStreamGate"), "ZirenStreamGate");
        // the boxes' BOX_CODE_HASH, every box address's, is the pinned box code
        assertEq(have.box, keccak256(type(TacitV2Box).creationCode));
    }

    /// The mined mainnet TAC pair (fixed on 14 Dec 2026 for the core place 0x000000000000001a8f86d612db457d7c0252a282):
    /// the salt gives the vanity address from the chain's own CREATE3 address in the places file and the SwitchedTac creation code of this
    /// compile. It fails if the places file's chain place, SwitchedTac, its imports, the compiler or foundry.toml move; if the pair were ever
    /// the zero placeholder again, mainnet refuses by name, never silently.
    function test_theMainnetTacSaltGivesItsAddress() public {
        if (d.SWITCHED_TAC_MAINNET() == address(0)) {
            assertEq(d.TAC_SALT_MAINNET(), bytes32(0), "the placeholders come as a pair");
            vm.expectRevert(bytes("TAC_SALT_MAINNET and SWITCHED_TAC_MAINNET: placeholders, set the values mined for the new chain place"));
            d.requireTacMined();
            return;
        }
        d.requireTacMined();
        address chain = vm.parseJsonAddress(vm.readFile(d.placesFile()), ".TacitBlocksV2.address");
        assertEq(chain, 0x000000000000001a8f86d612db457d7c0252a282, "the core place fixed on 14 Dec 2026");
        bytes32 h = keccak256(type(SwitchedTac).creationCode);
        assertEq(h, 0xea629bb9671e53ad9db4128be130aa42dae77cec1c84f4c5978ffc24a2a6b947, "the creation code the salt was mined for");
        address a = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), chain, d.TAC_SALT_MAINNET(), h)))));
        assertEq(a, d.SWITCHED_TAC_MAINNET());
        assertEq(d.TAC_SALT_MAINNET(), 0xfa605ce73b390917ed735f9229b8ca4ad8310e20e695669e000005126501dea5);
        assertEq(a, 0x00000000000032A8b4B1cC7f99b5403Ae705715e);
        assertEq(uint160(a) >> 110, 0, "fifty leading zero bits");
    }

    /// The new deployment's places file (`script/create3.json`, made by `script/gen-create3-places.py` from the salt bank): eight core places
    /// distinct from each other and from the alpha's, the router, lens, gate and every Ziren place assigned and none of them the alpha's.
    function test_theNewPlacesFileIsNotTheAlphas() public view {
        DeployTacitBlocksV2.Places memory n = d.readPlaces(vm.readFile("script/create3.json"));
        DeployTacitBlocksV2.Places memory a = d.readPlaces(vm.readFile(ALPHA_PLACES));
        DeployTacitBlocksV2.Place[8] memory core = [n.chain, n.zap, n.boxes, n.turns, n.sp1, n.zirenLeg, n.sp1Leg, n.hasher];
        DeployTacitBlocksV2.Place[8] memory old = [a.chain, a.zap, a.boxes, a.turns, a.sp1, a.zirenLeg, a.sp1Leg, a.hasher];
        for (uint256 i; i < 8; ++i) {
            for (uint256 j; j < 8; ++j) {
                assertTrue(core[i].addr != old[j].addr && core[i].salt != old[j].salt, "a core place is the alpha's");
                if (i != j) assertTrue(core[i].addr != core[j].addr && core[i].salt != core[j].salt, "two core places alike");
            }
            assertTrue(bytes20(core[i].salt) == bytes20(n.deployer) && core[i].salt[20] == 0, "a salt not the deployer's");
        }
        assertEq(n.deployer, a.deployer);
        d.requireCallsPlace(n);
        d.requireLensPlaces(n);
        assertEq(n.zirenKernels.length, 36, "the final entry's kernels");
        DeployTacitBlocksV2.Place[] memory fresh = new DeployTacitBlocksV2.Place[](42);
        (fresh[0], fresh[1], fresh[2]) = (n.zirenEntry, n.zirenTail, n.zirenClosing);
        (fresh[3], fresh[4], fresh[5]) = (n.calls, n.lens, n.gate);
        for (uint256 i; i < 36; ++i) {
            fresh[6 + i] = n.zirenKernels[i];
        }
        DeployTacitBlocksV2.Place[] memory taken = new DeployTacitBlocksV2.Place[](11 + a.zirenKernels.length);
        for (uint256 i; i < 8; ++i) {
            taken[i] = old[i];
        }
        (taken[8], taken[9], taken[10]) = (a.zirenEntry, a.zirenTail, a.zirenClosing);
        for (uint256 i; i < a.zirenKernels.length; ++i) {
            taken[11 + i] = a.zirenKernels[i];
        }
        for (uint256 i; i < 42; ++i) {
            assertTrue(bytes20(fresh[i].salt) == bytes20(n.deployer) && fresh[i].salt[20] == 0, "a salt not the deployer's");
            for (uint256 j; j < taken.length; ++j) {
                assertTrue(fresh[i].addr != taken[j].addr && fresh[i].salt != taken[j].salt, "a place is the alpha's");
            }
            for (uint256 j; j < 8; ++j) {
                assertTrue(fresh[i].addr != core[j].addr && fresh[i].salt != core[j].salt, "like a core place");
            }
            for (uint256 j; j < i; ++j) {
                assertTrue(fresh[i].addr != fresh[j].addr && fresh[i].salt != fresh[j].salt, "two places alike");
            }
        }
        assertTrue(n.chain.addr != d.ALPHA_CHAIN_MAINNET());
        // the script makes its addresses for the chain, so its seats link to it (the chain place is where `check` looks)
        assertEq(n.chain.addr, 0x000000000000001a8f86d612db457d7c0252a282);
    }

    /// The places file is an input: CREATE3_PLACES names it (the new deployment's), else `script/create3.json` (the environment is not set
    /// here, process-wide as it is: the fork suite runs the script with a places file of its own); the alpha's file is a fixture, whose
    /// places hold the live alpha's code on mainnet.
    function test_thePlacesFileIsAnInput() public view {
        assertEq(d.placesFile(), "script/create3.json");
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        assertEq(p.chain.addr, 0x0000000000000C9e1D42cBD694a1DD3715e22D83, "the alpha fixture is the alpha's chain place");
        DeployTacitBlocksV2.Places memory now_ = d.readPlaces(vm.readFile(d.placesFile()));
        assertEq(now_.zirenKernels.length, 36, "the final entry's kernels");
        assertTrue(now_.zirenEntry.addr != p.zirenEntry.addr, "the new deployment has its own entry place");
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
        // the entry's kernel list is pinned now: the pins read back, kernels hash included
        string memory pinned = vm.readFile("programs/pins.json");
        assertEq(d.readCodePins(pinned).zirenKernels, vm.parseJsonBytes32(pinned, ".code.ziren_kernels_hash"));
    }

    /// The Ziren entry's places: the entry, its WHIR tail and closing module and 40 kernels, every one the deployer's salt, where
    /// CreateX itself puts it (CreateX's code etched in), none alike or like a core place, and none mined (no leading zero bytes
    /// are required of them).
    function test_theZirenPlacesAreCreateXsAndTheDeployers() public {
        vm.etch(d.CREATEX(), vm.parseBytes(vm.readFile("test/fixtures/createx.hex")));
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        assertEq(p.zirenKernels.length, 40, "the entry's 40 kernels");
        assertEq(p.zirenEntry.addr, 0x00000000000142412d89F92d9bB215f96Cf8741d, "the entry's place is the one recorded");
        d.checkZirenPlaces(p, true);
        // a salt that is not the deployer's, an address that is not its salt's, a repeat
        DeployTacitBlocksV2.Places memory bad = abi.decode(abi.encode(p), (DeployTacitBlocksV2.Places));
        bad.zirenKernels[3].salt = bytes32(uint256(bad.zirenKernels[3].salt) ^ (uint256(1) << 255));
        vm.expectRevert(bytes("CREATE3: a salt not the deployer's"));
        d.checkZirenPlaces(bad, true);
        bad = abi.decode(abi.encode(p), (DeployTacitBlocksV2.Places));
        bad.zirenClosing.addr = address(uint160(bad.zirenClosing.addr) ^ 1);
        vm.expectRevert(bytes("CREATE3: a place not its salt's"));
        d.checkZirenPlaces(bad, true);
        bad = abi.decode(abi.encode(p), (DeployTacitBlocksV2.Places));
        bad.zirenKernels[5] = bad.zirenKernels[4];
        vm.expectRevert(bytes("CREATE3: two places alike"));
        d.checkZirenPlaces(bad, true);
        // before the deploy nothing holds code; after it every place must
        vm.expectRevert(bytes("CREATE3: a place holds no code"));
        d.checkZirenPlaces(p, false);
        vm.etch(p.zirenEntry.addr, address(new Plain()).code);
        vm.expectRevert(bytes("CREATE3: a place already taken"));
        d.checkZirenPlaces(p, true);
    }

    /// The entry given must be the entry's place and list the kernel places in order.
    function test_theZirenEntryListsTheKernelPlaces() public {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        address[] memory ks = new address[](40);
        for (uint256 i; i < 40; ++i) {
            ks[i] = p.zirenKernels[i].addr;
        }
        vm.etch(p.zirenEntry.addr, address(new KernelEntry(new address[](0))).code);
        vm.mockCall(p.zirenEntry.addr, abi.encodeWithSignature("kernelCount()"), abi.encode(uint256(40)));
        for (uint256 i; i < 40; ++i) {
            vm.mockCall(p.zirenEntry.addr, abi.encodeWithSignature("kernels(uint256)", i), abi.encode(ks[i]));
        }
        d.checkZirenKernelPlaces(p.zirenEntry.addr, p);
        vm.mockCall(p.zirenEntry.addr, abi.encodeWithSignature("kernels(uint256)", uint256(7)), abi.encode(ks[8]));
        vm.expectRevert(bytes("Ziren entry: a kernel not at its place"));
        d.checkZirenKernelPlaces(p.zirenEntry.addr, p);
        vm.mockCall(p.zirenEntry.addr, abi.encodeWithSignature("kernelCount()"), abi.encode(uint256(37)));
        vm.expectRevert(bytes("Ziren entry: not the kernels of the places"));
        d.checkZirenKernelPlaces(p.zirenEntry.addr, p);
        vm.expectRevert(bytes("Ziren entry: not its CREATE3 place"));
        d.checkZirenKernelPlaces(address(0x1234), p);
    }

    /// The entry's other parts (tail, closing module, cache module, closing driver) must be plain code too, and its kernel table
    /// the STOP and the kernel places in order.
    function test_theZirenPartsAreScannedAndTheTableIsThePlaces() public {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        address plain = address(new Plain());
        vm.etch(p.zirenTail.addr, plain.code);
        vm.etch(p.zirenClosing.addr, plain.code);
        address cache = address(0xCAC4E);
        address driver = address(0xD71FE);
        vm.etch(cache, plain.code);
        vm.etch(driver, plain.code);
        bytes memory tableCode = hex"00";
        for (uint256 i; i < p.zirenKernels.length; ++i) {
            tableCode = bytes.concat(tableCode, bytes20(p.zirenKernels[i].addr));
        }
        address table = address(0x7AB1E);
        vm.etch(table, tableCode);
        address entry = p.zirenEntry.addr;
        vm.mockCall(entry, abi.encodeWithSignature("proofCacheModule()"), abi.encode(cache));
        vm.mockCall(entry, abi.encodeWithSignature("kernelTable()"), abi.encode(table));
        vm.mockCall(p.zirenClosing.addr, abi.encodeWithSignature("closingDriver()"), abi.encode(driver));
        d.checkZirenParts(entry, p);
        vm.etch(driver, address(new Proxyish()).code);
        vm.expectRevert(bytes("Ziren entry: a part not plain code that runs only itself"));
        d.checkZirenParts(entry, p);
        vm.etch(driver, plain.code);
        vm.etch(p.zirenTail.addr, address(new Proxyish()).code);
        vm.expectRevert(bytes("Ziren entry: a part not plain code that runs only itself"));
        d.checkZirenParts(entry, p);
        vm.etch(p.zirenTail.addr, plain.code);
        vm.etch(cache, hex"");
        vm.expectRevert(bytes("Ziren entry: a part not plain code that runs only itself"));
        d.checkZirenParts(entry, p);
        vm.etch(cache, plain.code);
        vm.etch(table, bytes.concat(tableCode, hex"01"));
        vm.expectRevert(bytes("Ziren entry: the kernel table is not the places'"));
        d.checkZirenParts(entry, p);
    }

    /// The pinned entry code hash is the code a deployment leaves at the entry's place (its immutables filled: the kernel count, table
    /// and cache module, the WHIR tail and closing module's places), not the generator's template, and the entry is built over the
    /// pinned block program (its baked application key is `program_vkey`).
    function test_thePinnedEntryIsTheDeployedEntryAtItsPlace() public {
        string memory json = vm.readFile("programs/pins.json");
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile("script/create3.json"));
        bytes memory code = vm.parseBytes(vm.readFile("test/fixtures/ziren-streaming-entry.hex"));
        _skipWhileTheFixtureIsTheUnmergedEntry(code);
        vm.etch(p.zirenEntry.addr, code);
        assertEq(keccak256(code), vm.parseJsonBytes32(json, ".ziren.entry_codehash"), "the pin is the deployed entry's code");
        d.checkZirenEntry(p.zirenEntry.addr, d.readPins(json).zirenEntry);
        (bool ok, bytes memory r) = p.zirenEntry.addr.staticcall(abi.encodeWithSignature("kernelCount()"));
        assertTrue(ok && abi.decode(r, (uint256)) == p.zirenKernels.length, "the kernel count is filled in");
        (ok, r) = p.zirenEntry.addr.staticcall(abi.encodeWithSignature("kernelTable()"));
        assertTrue(ok && abi.decode(r, (address)) != address(0), "the kernel table is filled in");
        (ok, r) = p.zirenEntry.addr.staticcall(abi.encodeWithSignature("proofCacheModule()"));
        assertTrue(ok && abi.decode(r, (address)) != address(0), "the cache module is filled in");
        // the entry is over the pinned block program
        assertEq(vm.parseJsonBytes32(json, ".ziren.entry_application"), vm.parseJsonBytes32(json, ".ziren.program_vkey"), "the entry's baked key");
        assertEq(vm.parseJsonBytes32(json, ".ziren.entry_recursion_root"), vm.parseJsonBytes32(json, ".ziren_zk.vk_root"), "the entry's baked recursion root");
        // and holds the places of its tail and closing module
        assertTrue(_holds(code, p.zirenTail.addr) && _holds(code, p.zirenClosing.addr), "the tail and closing module are the places'");
    }

    function _holds(bytes memory code, address a) internal pure returns (bool) {
        bytes memory needle = abi.encodePacked(a);
        for (uint256 i; i + 20 <= code.length; ++i) {
            bool same = true;
            for (uint256 j; j < 20 && same; ++j) {
                same = code[i + j] == needle[j];
            }
            if (same) return true;
        }
        return false;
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

    /// The forced entry's escrow is a deploy-time constant the deployment passes to the chain and checks there: a fee the chain takes
    /// is the one it holds, and one past what forcing a spend should cost, or that is not whole value units, is refused.
    function test_aDeploymentTakesTheForceFee() public {
        DeployTacitBlocksV2.Config memory c = _config();
        c.forceFee = 0.001 ether;
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        assertEq(dep.chain.FORCE_FEE(), 0.001 ether, "the chain holds the fee");
        assertEq(dep.chain.forceFeeNow(), 0.001 ether, "at a base fee near zero the floor is what force asks");
        d.verifyDeployment(c, dep);
        DeployTacitBlocksV2.Config memory bad = _copy(c);
        bad.forceFee = 0.002 ether;
        vm.expectRevert(bytes("chain: not the pinned code run with the inputs given"));
        d.verifyDeployment(bad, dep);
        bad = _copy(c);
        bad.forceFee = 0.02 ether;
        vm.expectRevert(bytes("FORCE_FEE: above what forcing a spend should cost"));
        d.deploy(bad);
        bad = _copy(c);
        bad.forceFee = 0.001 ether + 1;
        vm.expectRevert();
        d.deploy(bad);
    }

    /// What a deployer's init code could write beyond the constructor's own storage (it passes the code check, as a CREATE3 address
    /// commits to no init code) is found at genesis: a slot written, value held, or a caps change past the constructor's.
    function test_aPlantedGenesisStorageIsRefused() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c); // checks genesis itself, and passes
        d.checkGenesis(c, dep);
        uint256 snap = vm.snapshotState();
        vm.store(address(dep.chain), bytes32(uint256(79)), bytes32(uint256(1))); // a slot the constructor leaves empty
        vm.expectRevert(bytes("chain: genesis storage is not what its constructor writes"));
        d.checkGenesis(c, dep);
        vm.revertToState(snap);
        vm.deal(address(dep.chain), 1);
        d.checkGenesis(c, dep); // ETH anyone sent to the place does not stop the deployment
        vm.deal(address(dep.chain), 0);
        DeployTacitBlocksV2.Config memory other = _copy(c);
        other.caps[1] = c.caps[1] + 1e10 * 5;
        vm.expectRevert(bytes("chain: not the caps given"));
        d.checkGenesis(other, dep);
    }

    /// The creation code the chain keeps for `switchTac` is a long `bytes`: its length word is among the slots the genesis check compares,
    /// its data is not (it lies at keccak256(slot) onward). A deployer's init code (a CREATE3 address commits to none) that stored other
    /// code of the same length, or flipped one byte of it, would have made `switchTac` mint a different token: the check reads the data
    /// whole, every word of it, the short last one included.
    function test_aPlantedTokenCodeInTheChainsStorageIsRefused() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c); // checks genesis itself, and passes
        address at = address(dep.chain);
        uint256 length = type(SwitchedTac).creationCode.length;
        uint256 slot = type(uint256).max;
        for (uint256 i; i < 80; ++i) {
            if (vm.load(at, bytes32(i)) == bytes32(length * 2 + 1)) slot = i;
        }
        assertTrue(slot != type(uint256).max, "the stored code's length word is among the first 80 slots");
        uint256 data = uint256(keccak256(abi.encode(slot)));
        uint256 words = (length + 31) / 32;
        // the stored bytes are the token's creation code, word for word
        for (uint256 j; j < words; ++j) {
            bytes memory want = type(SwitchedTac).creationCode;
            bytes32 w;
            assembly {
                w := mload(add(add(want, 32), mul(j, 32)))
            }
            if (length - j * 32 < 32) w &= ~bytes32(type(uint256).max >> (8 * (length - j * 32)));
            bytes32 got = vm.load(at, bytes32(data + j));
            if (length - j * 32 < 32) got &= ~bytes32(type(uint256).max >> (8 * (length - j * 32)));
            assertEq(got, w, "stored word");
        }
        d.checkGenesis(c, dep);
        uint256[3] memory planted = [uint256(0), words / 2, words - 1];
        for (uint256 k; k < 3; ++k) {
            uint256 snap = vm.snapshotState();
            bytes32 old = vm.load(at, bytes32(data + planted[k]));
            // the length word is untouched: the 80 slots' own compare cannot see it
            vm.store(at, bytes32(data + planted[k]), old ^ bytes32(uint256(1) << 255));
            vm.expectRevert(bytes("chain: stored token code is not this compile's SwitchedTac creation code"));
            d.checkGenesis(c, dep);
            vm.revertToState(snap);
        }
        // a code of another length is another length word, which the slots compare finds
        vm.store(at, bytes32(slot), bytes32((length + 1) * 2 + 1));
        vm.expectRevert(bytes("chain: genesis storage is not what its constructor writes"));
        d.checkGenesis(c, dep);
    }

    /// The seats a deployment makes stand at genesis with the house it gave (the house is storage, which the code check cannot see): seats
    /// that have a proposal open, have retired, or another house than the one given are refused.
    function test_theSeatsStandAtGenesisWithTheHouseGiven() public {
        DeployTacitBlocksV2.Config memory c = _config();
        c.leader = address(0);
        c.house = address(0xA11CE);
        c.houseSeats = 10;
        c.seatStake = 1000 ether;
        c.slotBlocks = 50;
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c); // checks genesis itself, and passes
        TacitSeatsV2 st = TacitSeatsV2(dep.turns);
        assertEq(st.house(), c.house);
        assertEq(st.proposedHouse(), address(0));
        d.checkGenesis(c, dep);
        uint256 snap = vm.snapshotState();
        vm.prank(c.house);
        st.proposeHouse(address(0xB0B));
        vm.expectRevert(bytes("seats: not at genesis"));
        d.checkGenesis(c, dep);
        vm.revertToState(snap);
        vm.prank(c.house);
        st.retire();
        vm.expectRevert(bytes("seats: not at genesis"));
        d.checkGenesis(c, dep);
        vm.revertToState(snap);
        DeployTacitBlocksV2.Config memory other = _copy(c);
        other.house = address(0xBEEF); // not the house the seats were made with
        vm.expectRevert(bytes("seats: not at genesis"));
        d.checkGenesis(other, dep);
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

    /// A genesis root that is not the empty note tree's under the hasher (a planted note's tree) is refused before anything is sent.
    function test_aPlantedGenesisRootIsRefused() public {
        DeployTacitBlocksV2.Config memory bad = _copy(_config());
        bad.emptyRoot = bytes32(uint256(0xbad));
        vm.expectRevert(bytes("EMPTY_ROOT: not the empty note tree's root"));
        d.deploy(bad);
        // and a deployment made with one is found by the post-deploy check
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        bad = _copy(c);
        bad.emptyRoot = bytes32(uint256(0xbad));
        vm.expectRevert();
        d.verifyDeployment(bad, dep);
    }

    /// The Ziren entry is tied to the pinned program: the file must record the entry's baked application key and recursion root, and
    /// they must be the pinned program key and the pinned recursion root.
    function test_theEntryMustBeBuiltOverThePinnedProgramKey() public {
        string memory ok = _entryPins(bytes32(uint256(4)), bytes32(uint256(4)), bytes32(uint256(7)), bytes32(uint256(7)));
        d.checkEntryBinding(ok);
        vm.expectRevert(bytes("Ziren entry: not built over the pinned program key"));
        d.checkEntryBinding(_entryPins(bytes32(uint256(5)), bytes32(uint256(4)), bytes32(uint256(7)), bytes32(uint256(7))));
        vm.expectRevert(bytes("Ziren entry: not built over the pinned recursion root"));
        d.checkEntryBinding(_entryPins(bytes32(uint256(4)), bytes32(uint256(4)), bytes32(uint256(8)), bytes32(uint256(7))));
        vm.expectRevert(bytes("Ziren entry: not built over the pinned program key"));
        d.checkEntryBinding(_entryPins(bytes32(0), bytes32(0), bytes32(uint256(7)), bytes32(uint256(7))));
        vm.expectRevert(bytes("pins: the entry's baked keys are not recorded"));
        d.checkEntryBinding('{"ziren": {"program_vkey": "0x04"}, "ziren_zk": {"vk_root": "0x07"}}');
    }

    /// The hash leg's inputs as a final build would give them, and a pin file that records the guest's runtime commit.
    function _finalZiren() internal pure returns (DeployTacitBlocksV2.Config memory c) {
        c.shrink = address(0xE17);
        c.places.zirenEntry.addr = address(0xE17);
        c.places.zirenLeg.addr = address(0x1E6);
        c.pins.zirenEntry = keccak256("a final entry");
        c.code.zirenKernels = keccak256("final kernels");
        c.pins.zirenVkey = FINAL_KEY;
    }

    bytes32 constant FINAL_KEY = keccak256("a final program key");

    function _withFinalKey(bytes32 key) internal returns (StandInScript s) {
        s = new StandInScript();
        s.set(key, "");
    }

    /// The hash leg is refused until the final program key is set in the script, and with any other key in the pins.
    function test_theFinalProgramKeyMustBeSetAndPinned() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        assertEq(d.FINAL_ZIREN_PROGRAM_VKEY(), 0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28, "the frozen guest's key");
        assertEq(d.readPins(vm.readFile("programs/pins.json")).zirenVkey, d.FINAL_ZIREN_PROGRAM_VKEY(), "and the pinned one");
        vm.expectRevert(bytes("Ziren: not the final program key"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
        StandInScript unset = _withFinalKey(bytes32(0));
        vm.expectRevert(bytes("Ziren: the final program key is not set"));
        unset.checkZirenFinal(c, _commitPins(COMMIT));
        StandInScript s = _withFinalKey(FINAL_KEY);
        s.checkZirenFinal(c, _commitPins(COMMIT));
        c.pins.zirenVkey = 0x003476c268272130282cc279b2543d1b3d26685207b5311deb0a46c238462e91;
        vm.expectRevert(bytes("Ziren: not the final program key"));
        s.checkZirenFinal(c, _commitPins(COMMIT));
    }

    /// The post-deploy checks (all `check()` runs after a deployment finished by hand) hold the entry to the pinned program and root.
    function test_thePostDeployChecksHoldTheEntrysBinding() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        StandInScript s = new StandInScript();
        s.set(bytes32(0), _entryPins(bytes32(uint256(5)), bytes32(uint256(4)), bytes32(uint256(7)), bytes32(uint256(7))));
        vm.chainId(1);
        vm.expectRevert(bytes("Ziren entry: not built over the pinned program key"));
        s.verifyDeployment(c, dep);
        s.set(bytes32(0), _entryPins(bytes32(uint256(4)), bytes32(uint256(4)), bytes32(uint256(8)), bytes32(uint256(7))));
        vm.expectRevert(bytes("Ziren entry: not built over the pinned recursion root"));
        s.verifyDeployment(c, dep);
    }

    function _commitPins(string memory commit) internal pure returns (string memory) {
        return string.concat('{"ziren": {"guest_runtime_commit": "', commit, '"}}');
    }

    string constant COMMIT = "0123456789abcdef0123456789abcdef01234567";

    function test_aFinalZirenBuildPasses() public {
        _withFinalKey(FINAL_KEY).checkZirenFinal(_finalZiren(), _commitPins(COMMIT));
    }

    function test_theExcludedEntryIsRefusedAsZirenVerifier() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.shrink = 0x00000000000142412d89F92d9bB215f96Cf8741d;
        vm.expectRevert(bytes("Ziren entry: an excluded deployed contract"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_theExcludedEntryIsRefusedAsTheEntrysPlace() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.places.zirenEntry.addr = 0x00000000000142412d89F92d9bB215f96Cf8741d;
        vm.expectRevert(bytes("Ziren entry: an excluded deployed contract"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_theExcludedLegIsRefusedAsZirenVerifier() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.shrink = 0x000000000001a487b4bf52ac31F5F678F6375644;
        vm.expectRevert(bytes("Ziren entry: an excluded deployed contract"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_theExcludedLegIsRefusedAsTheLegsPlace() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.places.zirenLeg.addr = 0x000000000001a487b4bf52ac31F5F678F6375644;
        vm.expectRevert(bytes("Ziren leg: its place is an excluded deployed contract"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_theExcludedEntryCodehashIsRefused() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.pins.zirenEntry = 0xebdaade526b4991e772c34295f2174a86f067bd9519f83b7469195235abb864c;
        vm.expectRevert(bytes("Ziren entry: an excluded code hash"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_theExcludedKernelListIsRefused() public {
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        c.code.zirenKernels = 0xf245a1134de12b1fcdff6abdf8dc88a84362032a045f6586846a2e80680b3e6b;
        vm.expectRevert(bytes("Ziren entry: an excluded kernel list"));
        d.checkZirenFinal(c, _commitPins(COMMIT));
    }

    function test_aGuestRuntimeCommitThatIsNotACommitIsRefused() public {
        string[7] memory bad = [
            "PLACEHOLDER: the fork commit",
            "",
            "0123456789abcdef0123456789abcdef0123456",
            "0123456789abcdef0123456789abcdef012345678",
            "0123456789abcdef0123456789abcdef0123456g",
            "0123456789ABCDEF0123456789ABCDEF01234567",
            "0x0123456789abcdef0123456789abcdef012345"
        ];
        DeployTacitBlocksV2.Config memory c = _finalZiren();
        for (uint256 i; i < bad.length; ++i) {
            string memory json = _commitPins(bad[i]);
            vm.expectRevert(bytes("pins: ziren.guest_runtime_commit is not a 40-hex commit"));
            d.checkZirenFinal(c, json);
        }
        vm.expectRevert(bytes("pins: ziren.guest_runtime_commit is not a 40-hex commit"));
        d.checkZirenFinal(c, '{"ziren": {}}');
    }

    /// The router's place must be assigned for mainnet: zero in either half is refused, and so is a places file without the key.
    function test_anUnsetCallsPlaceIsRefused() public {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        vm.expectRevert(bytes("TacitV2Calls: its place is unset in the places file"));
        d.requireCallsPlace(p);
        p.calls.salt = bytes32(uint256(1));
        vm.expectRevert(bytes("TacitV2Calls: its place is unset in the places file"));
        d.requireCallsPlace(p);
        p.calls.salt = bytes32(0);
        p.calls.addr = address(0xCA11);
        vm.expectRevert(bytes("TacitV2Calls: its place is unset in the places file"));
        d.requireCallsPlace(p);
        p.calls.salt = bytes32(uint256(1));
        d.requireCallsPlace(p);
    }

    /// The router is deployed with the rest, over the chain, boxes and zap made, is checked as they are, and only as the pinned code.
    function test_aDeploymentMakesAndChecksTheCallsRouter() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        assertTrue(address(dep.calls) != address(0));
        assertEq(address(dep.calls.CORE()), address(dep.chain));
        d.verifyDeployment(c, dep);
        DeployTacitBlocksV2.Config memory bad = _copy(c);
        bad.code.calls = bytes32(0);
        vm.expectRevert(bytes("TacitV2Calls: not the pinned code"));
        d.deploy(bad);
        vm.etch(address(dep.calls), address(new Plain()).code);
        vm.expectRevert(bytes("calls: not the pinned code run with the inputs given"));
        d.verifyDeployment(c, dep);
    }

    /// The lens's and the stream gate's places must be assigned for mainnet, each of them, in both halves.
    function test_anUnsetLensOrGatePlaceIsRefused() public {
        DeployTacitBlocksV2.Places memory p = d.readPlaces(vm.readFile(ALPHA_PLACES));
        vm.expectRevert(bytes("TacitV2Lens: its place is unset in the places file"));
        d.requireLensPlaces(p);
        p.lens.salt = bytes32(uint256(1));
        vm.expectRevert(bytes("TacitV2Lens: its place is unset in the places file"));
        d.requireLensPlaces(p);
        p.lens.addr = address(0x1E25);
        vm.expectRevert(bytes("ZirenStreamGate: its place is unset in the places file"));
        d.requireLensPlaces(p);
        p.gate.addr = address(0x6A7E);
        vm.expectRevert(bytes("ZirenStreamGate: its place is unset in the places file"));
        d.requireLensPlaces(p);
        p.gate.salt = bytes32(uint256(2));
        d.requireLensPlaces(p);
    }

    /// The lens is made over the chain and the gate over that lens and the entry, both checked with the rest and only as the pinned code.
    function test_aDeploymentMakesAndChecksTheLensAndTheGate() public {
        DeployTacitBlocksV2.Config memory c = _config();
        DeployTacitBlocksV2.Deployed memory dep = d.deploy(c);
        assertEq(address(dep.lens.CORE()), address(dep.chain));
        assertEq(address(dep.gate.BLOCKS()), address(dep.lens));
        assertEq(address(dep.gate.SHRINK()), c.shrink);
        d.verifyDeployment(c, dep);
        DeployTacitBlocksV2.Config memory bad = _copy(c);
        bad.code.lens = bytes32(0);
        vm.expectRevert(bytes("TacitV2Lens: not the pinned code"));
        d.deploy(bad);
        bad = _copy(c);
        bad.code.gate = bytes32(0);
        vm.expectRevert(bytes("ZirenStreamGate: not the pinned code"));
        d.deploy(bad);
        vm.etch(address(dep.gate), address(new Plain()).code);
        vm.expectRevert(bytes("gate: not the pinned code run with the inputs given"));
        d.verifyDeployment(c, dep);
    }

    function _entryPins(bytes32 app, bytes32 vkey, bytes32 root, bytes32 pinnedRoot) internal pure returns (string memory) {
        return string.concat(
            '{"ziren": {"program_vkey": "', vm.toString(vkey), '", "entry_application": "', vm.toString(app),
            '", "entry_recursion_root": "', vm.toString(root), '"}, "ziren_zk": {"vk_root": "', vm.toString(pinnedRoot), '"}}'
        );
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
            address(new TacitV2Hasher()).codehash, bytes32(uint256(0x5bd)), d.emptyNoteRoot(address(new TacitV2Hasher()))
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

    /// The creation check reads a transaction: only the deployer's `deployCreate3` to CreateX, with no value, of the pinned creation code
    /// and the place's salt, passes; other code, another sender, another target, value, or another place's salt each fail.
    function test_theCreationCheckAcceptsOnlyThePinnedCreation() public view {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        address deployer = c.places.deployer;
        address createx = d.CREATEX();
        bytes memory good = abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.hasher.salt, type(TacitV2Hasher).creationCode);
        d.requireCreation(c, "hasher", deployer, createx, 0, good);
        bytes memory seeded = abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.hasher.salt, bytes.concat(type(TacitV2Hasher).creationCode, hex"00"));
        bytes memory elsewhere = abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.sp1.salt, type(TacitV2Hasher).creationCode);
        try d.requireCreation(c, "hasher", deployer, createx, 0, seeded) { revert("other code passed"); } catch {}
        try d.requireCreation(c, "hasher", deployer, createx, 0, elsewhere) { revert("another salt passed"); } catch {}
        try d.requireCreation(c, "hasher", address(0xBAD), createx, 0, good) { revert("another sender passed"); } catch {}
        try d.requireCreation(c, "hasher", deployer, address(0xBAD), 0, good) { revert("another target passed"); } catch {}
        try d.requireCreation(c, "hasher", deployer, createx, 1, good) { revert("value passed"); } catch {}
        try d.requireCreation(c, "nothing", deployer, createx, 0, good) { revert("an unknown contract passed"); } catch {}
    }

    /// The receipt of a real mainnet creation: the deployer's `deployCreate3` of the hasher through CreateX (block 26,599,069), as
    /// `eth_getTransactionReceipt` returned it (`test/fixtures/createx-hasher-creation-receipt.json`).
    bytes32 internal constant REAL_TX = 0xcc5be9c4c6f814a7ca39a49c71213633a42c459ba8eca88139f7027b4c9a1c23;
    /// The init code of the proxy CreateX makes under the guarded salt (CREATE2) to create a CREATE3 place.
    bytes32 internal constant PROXY_INITCODE_HASH = keccak256(hex"67363d3d37363d34f03d5260086018f3");

    function _guardedSalt(address deployer, bytes32 salt) internal pure returns (bytes32) {
        return keccak256(abi.encode(bytes32(uint256(uint160(deployer))), salt));
    }

    function _proxyOf(address createx, bytes32 guarded) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), createx, guarded, PROXY_INITCODE_HASH)))));
    }

    /// A receipt as `eth_getTransactionReceipt` gives it, for a transaction of `from` to `to` with the logs `logs` (the logs' JSON, comma-joined).
    function _receipt(bytes32 txHash, string memory status, address from, address to, string memory logs) internal pure returns (string memory) {
        return string.concat(
            '{"transactionHash":"', vm.toString(txHash), '","status":"', status, '","from":"', vm.toString(from), '","to":"', vm.toString(to),
            '","logs":[', logs, "]}"
        );
    }

    /// A log with `n` indexed topics after the event's own: `a` and then `b` (none for 0 topics, one for 1, both for 2).
    function _log(address emitter, bytes32 t0, uint256 n, address a, bytes32 b) internal pure returns (string memory) {
        string memory topics = string.concat('"', vm.toString(t0), '"');
        if (n >= 1) topics = string.concat(topics, ',"', vm.toString(bytes32(uint256(uint160(a)))), '"');
        if (n >= 2) topics = string.concat(topics, ',"', vm.toString(b), '"');
        return string.concat('{"address":"', vm.toString(emitter), '","topics":[', topics, '],"data":"0x"}');
    }

    /// The two logs CreateX's `deployCreate3` emits, in the shapes the real receipt has (see `test_theRealCreationReceiptHasTheShapesTheCheckReads`):
    /// `Create3ProxyContractCreation(proxy, guardedSalt)` (two indexed topics), then `ContractCreation(created)` (one).
    function _creation(address emitter, address proxy, bytes32 guarded, address created) internal pure returns (string memory) {
        return string.concat(
            _log(emitter, keccak256("Create3ProxyContractCreation(address,bytes32)"), 2, proxy, guarded), ",",
            _log(emitter, keccak256("ContractCreation(address)"), 1, created, 0)
        );
    }

    /// The real creation's receipt (a mainnet transaction of the deployer's through CreateX) passes the check for the place it created, and
    /// only for that one: it fails for another place, another transaction hash, and a deployer that is not the sender.
    function test_theCreationCheckAcceptsTheRealMainnetReceipt() public view {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        string memory real = vm.readFile("test/fixtures/createx-hasher-creation-receipt.json");
        d.requireReceipt(c, "hasher", REAL_TX, real);
        try d.requireReceipt(c, "sp1", REAL_TX, real) { revert("another place passed on the real receipt"); } catch {}
        try d.requireReceipt(c, "hasher", keccak256("another"), real) { revert("another transaction hash passed on the real receipt"); } catch {}
        c.places.deployer = address(0xBAD);
        try d.requireReceipt(c, "hasher", REAL_TX, real) { revert("another deployer passed on the real receipt"); } catch {}
    }

    /// The whole check on a real mainnet creation, from the JSON an RPC gave for the transaction and for its receipt (the two the runbook
    /// has `cast rpc` fetch): the deployer's `deployCreate3` of the hasher, with this compile's creation code, passes. It fails when either
    /// text is another's (a receipt for another transaction, a transaction of another place).
    function test_theCreationCheckAcceptsTheRealMainnetTransaction() public {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        string memory txJson = vm.readFile("test/fixtures/createx-hasher-creation-tx.json");
        string memory receiptJson = vm.readFile("test/fixtures/createx-hasher-creation-receipt.json");
        d.requireCreationJson(c, "hasher", txJson, receiptJson);
        try d.requireCreationJson(c, "sp1", txJson, receiptJson) { revert("another place passed on the real transaction"); } catch {}
        // the receipt of another transaction beside this one's text
        string memory other = _receipt(keccak256("another"), "0x1", c.places.deployer, d.CREATEX(), "");
        try d.requireCreationJson(c, "hasher", txJson, other) { revert("another transaction's receipt passed"); } catch {}
    }

    /// The real receipt holds the shapes this test file's `_creation` builds, which the check reads: CreateX's `deployCreate3` emits
    /// `Create3ProxyContractCreation(address,bytes32)` (three topics: the event, the proxy, the guarded salt) and then the ONE-argument
    /// `ContractCreation(address)` (two topics: the event, the place), and no `ContractCreation(address,bytes32)` (that is `deployCreate2`'s).
    function test_theRealCreationReceiptHasTheShapesTheCheckReads() public view {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        string memory real = vm.readFile("test/fixtures/createx-hasher-creation-receipt.json");
        address createx = d.CREATEX();
        bytes32 guarded = _guardedSalt(c.places.deployer, c.places.hasher.salt);
        bytes32[] memory proxyTopics = vm.parseJsonBytes32Array(real, ".logs[0].topics");
        bytes32[] memory createdTopics = vm.parseJsonBytes32Array(real, ".logs[1].topics");
        assertEq(proxyTopics.length, 3);
        assertEq(proxyTopics[0], keccak256("Create3ProxyContractCreation(address,bytes32)"));
        assertEq(address(uint160(uint256(proxyTopics[1]))), _proxyOf(createx, guarded));
        assertEq(proxyTopics[2], guarded);
        assertEq(createdTopics.length, 2);
        assertEq(createdTopics[0], keccak256("ContractCreation(address)"));
        assertEq(address(uint160(uint256(createdTopics[1]))), c.places.hasher.addr);
        assertFalse(vm.keyExistsJson(real, ".logs[2]"), "the real receipt holds exactly two logs");
        assertEq(vm.parseJsonAddress(real, ".logs[0].address"), createx);
        assertEq(vm.parseJsonAddress(real, ".logs[1].address"), createx);
        // and the logs this file builds for the other cases are those, log for log
        string memory built = _receipt(REAL_TX, "0x1", c.places.deployer, createx, _creation(createx, _proxyOf(createx, guarded), guarded, c.places.hasher.addr));
        d.requireReceipt(c, "hasher", REAL_TX, built);
    }

    /// The creation check reads the receipt: a transaction that REVERTED has the right input and creates nothing (the reviewer's benign
    /// reverted-transaction case), so it fails; so do another transaction's receipt, a receipt with no CreateX creation log, a log of
    /// another emitter, another address, another proxy or another salt, and the two-argument `ContractCreation(address,bytes32)` of
    /// `deployCreate2`, which `deployCreate3` never emits; only the successful creation of the place passes.
    function test_theCreationCheckReadsTheReceipt() public view {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        address deployer = c.places.deployer;
        address createx = d.CREATEX();
        bytes32 tx1 = keccak256("the creation");
        bytes32 guarded = _guardedSalt(deployer, c.places.hasher.salt);
        address proxy = _proxyOf(createx, guarded);
        address place = c.places.hasher.addr;
        d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _creation(createx, proxy, guarded, place)));
        // a reverted transaction: the same sender, target and logs-free receipt, status 0
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x0", deployer, createx, "")) { revert("a reverted transaction passed"); } catch {}
        // a reverted transaction can carry a creation log only if the receipt lies: status still decides
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x0", deployer, createx, _creation(createx, proxy, guarded, place))) { revert("status 0 passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(keccak256("another"), "0x1", deployer, createx, _creation(createx, proxy, guarded, place))) { revert("another transaction passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _creation(address(0xBAD), proxy, guarded, place))) { revert("another emitter passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _creation(createx, proxy, guarded, c.places.sp1.addr))) { revert("another address passed"); } catch {}
        bytes32 other = bytes32(uint256(1));
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _creation(createx, _proxyOf(createx, other), other, place))) { revert("another salt passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _creation(createx, address(0xBEEF), guarded, place))) { revert("another proxy passed"); } catch {}
        // one log without the other
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _log(createx, keccak256("ContractCreation(address)"), 1, place, 0))) { revert("no proxy log passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _log(createx, keccak256("Create3ProxyContractCreation(address,bytes32)"), 2, proxy, guarded))) { revert("no creation log passed"); } catch {}
        // the shape this check once looked for (three topics: ContractCreation(address,bytes32) for the place and the guarded salt) is deployCreate2's, not a creation here
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _log(createx, keccak256("ContractCreation(address,bytes32)"), 2, place, guarded))) { revert("the deployCreate2 shape passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", deployer, createx, _log(createx, keccak256("Other(address,bytes32)"), 2, place, guarded))) { revert("another event passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, _receipt(tx1, "0x1", address(0xBAD), createx, _creation(createx, proxy, guarded, place))) { revert("another sender passed"); } catch {}
    }

    /// A receipt's CreateX logs may stand alone, come first or last among other logs, and must hold exactly one of each for the place.
    function test_theReceiptNeedsExactlyOneCreationLogForThePlace() public view {
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile(ALPHA_PLACES));
        address deployer = c.places.deployer;
        address createx = d.CREATEX();
        bytes32 tx1 = keccak256("the creation");
        bytes32 guarded = _guardedSalt(deployer, c.places.hasher.salt);
        string memory head = string.concat('{"transactionHash":"', vm.toString(tx1), '","status":"0x1","from":"', vm.toString(deployer), '","to":"', vm.toString(createx), '","logs":[');
        string memory match_ = _creation(createx, _proxyOf(createx, guarded), guarded, c.places.hasher.addr);
        string memory other = _log(address(0xBAD), keccak256("Other(address,bytes32)"), 2, address(0xBEEF), bytes32(uint256(7)));
        // the two logs alone
        d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, "]}"));
        // another log before, another log after
        d.requireReceipt(c, "hasher", tx1, string.concat(head, other, ",", match_, "]}"));
        d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, ",", other, "]}"));
        // no logs, only another place's creation, or the same creation twice
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, "]}")) { revert("no log passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, other, "]}")) { revert("another log passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, ",", match_, "]}")) { revert("two creations passed"); } catch {}
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, ",", other, ",", match_, "]}")) { revert("two creations apart passed"); } catch {}
        // a second creation log for the place, or a second proxy log of the guarded salt, is not that transaction
        string memory second = _log(createx, keccak256("ContractCreation(address)"), 1, c.places.hasher.addr, 0);
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, ",", second, "]}")) { revert("two creation logs for the place passed"); } catch {}
        string memory secondProxy = _log(createx, keccak256("Create3ProxyContractCreation(address,bytes32)"), 2, _proxyOf(createx, guarded), guarded);
        try d.requireReceipt(c, "hasher", tx1, string.concat(head, match_, ",", secondProxy, "]}")) { revert("two proxy logs passed"); } catch {}
    }

    /// The Ziren entry, its WHIR tail, its closing module and its kernels are checked as the chain's own contracts are: their init code
    /// is the build directory's (here `test/creation-fixture`), the entry's with its constructor arguments.
    function test_theCreationCheckCoversTheZirenContracts() public {
        vm.setEnv("ZIREN_BUILD", "test/creation-fixture");
        DeployTacitBlocksV2.Config memory c;
        c.places = d.readPlaces(vm.readFile("script/create3.json"));
        address deployer = c.places.deployer;
        address createx = d.CREATEX();
        string memory native = vm.readFile("test/creation-fixture/native.json");
        bytes memory entryInit = vm.readFileBinary("test/creation-fixture/entry-creation.bin");
        uint256 n = c.places.zirenKernels.length;
        address[] memory ks = new address[](n);
        for (uint256 i; i < n; ++i) {
            ks[i] = c.places.zirenKernels[i].addr;
        }
        bytes memory entryFull = bytes.concat(entryInit, abi.encode(ks, c.places.zirenTail.addr, c.places.zirenClosing.addr));
        bytes memory k37 = vm.parseBytes(string.concat("0x", vm.parseJsonString(native, string.concat(".kernels[", vm.toString(n - 1), "].bytecode"))));
        bytes memory k0 = vm.parseBytes(string.concat("0x", vm.parseJsonString(native, ".kernels[0].bytecode")));
        bytes memory tail = vm.readFileBinary("test/creation-fixture/whir-creation.bin");
        bytes memory closing = vm.readFileBinary("test/creation-fixture/closing-creation.bin");
        d.requireCreation(c, "zirenEntry", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenEntry.salt, entryFull));
        d.requireCreation(c, "zirenTail", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenTail.salt, tail));
        d.requireCreation(c, "zirenClosing", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenClosing.salt, closing));
        d.requireCreation(c, "zirenKernel0", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenKernels[0].salt, k0));
        d.requireCreation(c, string.concat("zirenKernel", vm.toString(n - 1)), deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenKernels[n - 1].salt, k37));
        // the entry deployed without its constructor arguments, or a kernel's code at another kernel's place, or a seeded tail, fails
        try d.requireCreation(c, "zirenEntry", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenEntry.salt, entryInit)) { revert("entry without its arguments passed"); } catch {}
        try d.requireCreation(c, string.concat("zirenKernel", vm.toString(n - 1)), deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenKernels[n - 1].salt, k0)) { revert("another kernel's code passed"); } catch {}
        try d.requireCreation(c, "zirenTail", deployer, createx, 0, abi.encodeWithSignature("deployCreate3(bytes32,bytes)", c.places.zirenTail.salt, bytes.concat(tail, hex"00"))) { revert("a seeded tail passed"); } catch {}
        vm.expectRevert(bytes("creation: no such Ziren kernel"));
        d.creationOf(c, string.concat("zirenKernel", vm.toString(n)));
    }

    /// The Ziren entry's first storage slots must be empty (before its first use); a balance sent to it does not matter.
    function test_theZirenEntryMustHaveEmptyStorage() public {
        address entry = address(new StreamingEntry());
        d.checkZirenEntryEmpty(entry);
        vm.store(entry, bytes32(uint256(79)), bytes32(uint256(1)));
        vm.expectRevert(bytes("Ziren entry: a storage slot is not empty"));
        d.checkZirenEntryEmpty(entry);
        vm.store(entry, bytes32(uint256(79)), bytes32(0));
        vm.deal(entry, 1);
        d.checkZirenEntryEmpty(entry); // ETH anyone sent to the place does not stop the deployment
        vm.store(entry, bytes32(uint256(79)), bytes32(uint256(1)));
        vm.expectRevert(bytes("Ziren entry: a storage slot is not empty"));
        d.checkZirenEntryEmpty(entry);
    }

    /// Mainnet takes only the canonical inputs, whatever the environment says.
    function test_theMainnetConfigIsCanonical() public {
        DeployTacitBlocksV2.Config memory c;
        c.ops = d.OPS_MULTISIG();
        c.caps = [uint256(10 ether), 100_000 ether, 25_000 ether, 10 ether];
        c.house = 0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d;
        c.houseSeats = 10;
        c.window = 1200;
        c.forceDelay = 1 hours;
        c.minForcedLen = 65_536;
        c.forceFee = 0.001 ether;
        c.relation = bytes32(uint256(0x5bd));
        c.pins.relationId = bytes32(uint256(0x5bd));
        c.pins.emptyNoteRoot = bytes32(uint256(0xe0));
        c.emptyRoot = bytes32(uint256(0xe0));
        d.checkMainnetConfig(c);
        // each override outside the canonical one is refused
        DeployTacitBlocksV2.Config memory b = _copy(c);
        b.ops = address(0x1234);
        vm.expectRevert(bytes("ops: not the ops multisig of deployments/1.json"));
        d.checkMainnetConfig(b);
        for (uint256 i; i < 4; ++i) {
            b = _copy(c);
            b.caps[i] += 1;
            vm.expectRevert(bytes("CAP: not the pilot's starting caps"));
            d.checkMainnetConfig(b);
            b = _copy(c);
            b.caps[i] -= 1; // a lower start is another protocol too: the launch values are exact
            vm.expectRevert(bytes("CAP: not the pilot's starting caps"));
            d.checkMainnetConfig(b);
        }
        b = _copy(c);
        b.leader = address(0x1EAD);
        b.house = address(0);
        vm.expectRevert(bytes("turns: mainnet takes the house's seats only"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.turns = address(0x7);
        vm.expectRevert(bytes("turns: mainnet takes the house's seats only"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.house = address(0xBEEF);
        vm.expectRevert(bytes("turns: mainnet takes the house's seats only"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.houseSeats = 11;
        vm.expectRevert(bytes("HOUSE_SEATS: not the launch value"));
        d.checkMainnetConfig(b);
        b.houseSeats = 9;
        vm.expectRevert(bytes("HOUSE_SEATS: not the launch value"));
        d.checkMainnetConfig(b);
        // each timing and policy value is the launch value exactly, either side
        uint256[2] memory off = [uint256(1199), 1201];
        for (uint256 n; n < 2; ++n) {
            b = _copy(c);
            b.window = off[n];
            vm.expectRevert(bytes("WINDOW: not the launch value"));
            d.checkMainnetConfig(b);
            b = _copy(c);
            b.forceDelay = n == 0 ? 1 hours - 1 : 1 hours + 1;
            vm.expectRevert(bytes("FORCE_DELAY: not the launch value"));
            d.checkMainnetConfig(b);
            b = _copy(c);
            b.minForcedLen = n == 0 ? 65_535 : 65_537;
            vm.expectRevert(bytes("MIN_FORCED_LEN: not the launch value"));
            d.checkMainnetConfig(b);
            b = _copy(c);
            b.forceFee = n == 0 ? 0.001 ether - 1e10 : 0.001 ether + 1e10;
            vm.expectRevert(bytes("FORCE_FEE: not the launch value"));
            d.checkMainnetConfig(b);
        }
        // the genesis root is the pinned one, and a pin file without one reads as zero and is refused
        b = _copy(c);
        b.emptyRoot = bytes32(uint256(0xe1));
        vm.expectRevert(bytes("EMPTY_ROOT: not the empty note root the pins record"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.pins.emptyNoteRoot = 0;
        b.emptyRoot = 0;
        vm.expectRevert(bytes("EMPTY_ROOT: not the empty note root the pins record"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.relation = bytes32(uint256(0x5be));
        vm.expectRevert(bytes("RELATION_ID: not the relation id the pins record"));
        d.checkMainnetConfig(b);
        b = _copy(c);
        b.pins.relationId = 0;
        b.relation = 0;
        vm.expectRevert(bytes("RELATION_ID: not the relation id the pins record"));
        d.checkMainnetConfig(b);
    }

    /// The canonical-config hash moves with every input.
    function test_theConfigHashMovesWithEveryInput() public view {
        DeployTacitBlocksV2.Config memory c;
        c.caps = [uint256(10 ether), 100_000 ether, 25_000 ether, 10 ether];
        bytes32 h = d.configHash(c);
        assertEq(h, d.configHash(_copy(c)), "a copy hashes alike");
        DeployTacitBlocksV2.Config memory b = _copy(c);
        b.caps[2] = 1;
        assertTrue(h != d.configHash(b), "caps");
        b = _copy(c);
        b.relation = bytes32(uint256(1));
        assertTrue(h != d.configHash(b), "relation");
        b = _copy(c);
        b.pins.relationId = bytes32(uint256(1));
        assertTrue(h != d.configHash(b), "relation pin");
        b = _copy(c);
        b.window = 1;
        assertTrue(h != d.configHash(b), "window");
    }

    /// The relation id is pinned for both legs or neither, and the two agree.
    function test_theRelationIdPinNamesBothLegsAlike() public view {
        string memory base = _pins(bytes32(uint256(5)));
        assertEq(d.readPins(base).relationId, bytes32(0), "an unpinned id reads as zero (mainnet refuses it)");
        string memory both = string.concat(
            '{"sp1": {"elf_sha256": "', vm.toString(bytes32(uint256(1))), '", "vkey": "', vm.toString(bytes32(uint256(2))), '", "relation_id": "', vm.toString(bytes32(uint256(0x5bd))),
            '"}, "ziren": {"elf_sha256": "', vm.toString(bytes32(uint256(3))), '", "program_vkey": "', vm.toString(bytes32(uint256(4))),
            '", "entry_codehash": "', vm.toString(bytes32(uint256(5))), '", "relation_id": "', vm.toString(bytes32(uint256(0x5bd))),
            '"}, "exodus": {"hasher_codehash": "', vm.toString(bytes32(uint256(6))), '", "empty_note_root": "', vm.toString(bytes32(uint256(7))), '"}}'
        );
        assertEq(d.readPins(both).relationId, bytes32(uint256(0x5bd)));
    }

    function test_aRelationIdPinnedForOneLegOnlyIsRefused() public {
        string memory one = string.concat(
            '{"sp1": {"elf_sha256": "', vm.toString(bytes32(uint256(1))), '", "vkey": "', vm.toString(bytes32(uint256(2))), '", "relation_id": "', vm.toString(bytes32(uint256(0x5bd))),
            '"}, "ziren": {"elf_sha256": "', vm.toString(bytes32(uint256(3))), '", "program_vkey": "', vm.toString(bytes32(uint256(4))),
            '", "entry_codehash": "', vm.toString(bytes32(uint256(5))), '"}, "exodus": {"hasher_codehash": "', vm.toString(bytes32(uint256(6))), '", "empty_note_root": "', vm.toString(bytes32(uint256(7))), '"}}'
        );
        vm.expectRevert(bytes("pins: the relation id is pinned for one leg only"));
        d.readPins(one);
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
            '", "entry_codehash": "', vm.toString(entry), '"}, "exodus": {"hasher_codehash": "', vm.toString(bytes32(uint256(6))), '", "empty_note_root": "', vm.toString(bytes32(uint256(7))), '"}}'
        );
    }
}
