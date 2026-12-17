// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {DeployTacitBlocksV2} from "../script/DeployTacitBlocksV2.s.sol";
import {TacitBlocksV2, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
import {FixedTurns} from "../src/FixedTurns.sol";
import {TacitSeatsV2} from "../src/TacitSeatsV2.sol";
import {TacitV2Hasher} from "../src/TacitV2Hasher.sol";

interface ICreateXView {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
    function computeCreate3Address(bytes32 salt) external view returns (address);
}

/// The two-step build's shape: `begin` and `finish`, no `step`.
contract TwoStepShape {
    function begin(bytes calldata, bytes32) external pure returns (bytes memory) {}
    function finish(bytes calldata) external {}
    function verify(bytes calldata, bytes32) external pure returns (bool) {}
}

/// The script as the fork test runs it, with one stand-in: the entry's kernels here are mocked (plain stub code at each place, since the
/// real kernels come from the Ziren build, which this tree does not hold), so their hash cannot be `ziren_kernels_hash` of `pins.json`;
/// it answers that pinned value. Every other check, `checkCanonical` (the pins and code pins of `pins.json`, whole) included, is the script's.
contract KernelStubbedScript is DeployTacitBlocksV2 {
    /// The mined TAC pair of mainnet is a placeholder until the values for the new chain place are set: the fork suite stands in for it with
    /// the pair of the scratch chain place (set by the test), so the script's own checks run on it.
    bytes32 scratchSalt;
    address scratchTac;

    function setScratchTac(bytes32 salt, address tac) external {
        (scratchSalt, scratchTac) = (salt, tac);
    }

    function tacSaltMainnet() public view override returns (bytes32) {
        return scratchSalt;
    }

    function switchedTacMainnet() public view override returns (address) {
        return scratchTac;
    }

    function zirenKernels(address) public view override returns (bytes32) {
        return readCodePins(vm.readFile(PINS)).zirenKernels;
    }
}

/// The script with the mined TAC pair back at its zero placeholder: mainnet must refuse, by name.
contract PlaceholderTacScript is DeployTacitBlocksV2 {
    function tacSaltMainnet() public pure override returns (bytes32) {
        return bytes32(0);
    }

    function switchedTacMainnet() public pure override returns (address) {
        return address(0);
    }
}

/// The committed places on the live chain, in a suite of its own: the suite below puts stand-in code at the Ziren places.
contract DeployTacitBlocksV2PlacesForkTest is Test {
    function setUp() public {
        if (block.chainid != 1) vm.skip(true);
    }

    /// The NEW deployment's places file (`script/create3.json`, from `script/gen-create3-places.py`) on the live CreateX: every core place is
    /// the deployer's, is where CreateX's CREATE3 puts its salt and holds no code yet, the Ziren places included; no two places are
    /// alike. And the mined TAC pair (the chain place was fixed on 14 Dec 2026) gives its address from the chain place.
    function test_fork_theNewPlacesFileIsFreeAndItsSaltsGiveItsAddresses() public {
        DeployTacitBlocksV2 plain = new DeployTacitBlocksV2();
        DeployTacitBlocksV2.Places memory p = plain.readPlaces(vm.readFile(plain.placesFile()));
        plain.checkPlaces(p, true);
        plain.checkZirenPlaces(p, true);
        plain.requireCallsPlace(p);
        plain.requireLensPlaces(p);
        assertEq(p.calls.addr.code.length + p.lens.addr.code.length + p.gate.addr.code.length, 0, "router, lens, gate: free");
        assertEq(p.chain.addr, 0x000000000000001a8f86d612db457d7c0252a282, "the core place fixed on 14 Dec 2026");
        plain.requireTacMined();
        address tac = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), p.chain.addr, plain.tacSaltMainnet(), keccak256(type(SwitchedTac).creationCode)))))
        );
        assertEq(tac, plain.switchedTacMainnet(), "the TAC pair is the chain place's");
    }
}

/// The deploy script run whole on a mainnet fork (`--fork-url`, skipped without one): against Ethereum's own ops multisig, TAC,
/// DAI, wstETH, Permit2 and the live Tacit chain, with the real generated streaming Ziren entry (its runtime code from
/// `test/fixtures/ziren-streaming-entry.hex`) as the hash leg's verifier. Everything is wired as the script says, a deposit goes
/// in, a box completes into the chain with its owner's signature, and each mainnet check refuses what it is there to refuse.
contract DeployTacitBlocksV2ForkTest is Test {
    KernelStubbedScript script;
    DeployTacitBlocksV2.Config c;
    address entry;
    address constant HOUSE = 0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d;
    address leader = address(0x1EAD);

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        script = new KernelStubbedScript();
        c.create3 = true;
        // the Ziren places are the new deployment's (the pinned entry names them; code is put at them below), the eleven the script
        // makes are SCRATCH places made here, from the live CreateX, for this deployer
        c.places = script.readPlaces(vm.readFile("script/create3.json"));
        address dep = c.places.deployer;
        c.places.turns = _scratch(dep, "seats");
        c.places.sp1 = _scratch(dep, "sp1");
        c.places.zirenLeg = _scratch(dep, "ziren leg");
        c.places.sp1Leg = _scratch(dep, "sp1 leg");
        c.places.hasher = _scratch(dep, "hasher");
        c.places.chain = _scratch(dep, "chain");
        c.places.boxes = _scratch(dep, "boxes");
        c.places.zap = _scratch(dep, "zap");
        c.places.calls = _scratch(dep, "calls");
        c.places.lens = _scratch(dep, "lens");
        c.places.gate = _scratch(dep, "gate");
        // the entry is at its CREATE3 place with its final runtime code, over its tail, closing module and kernels at theirs
        entry = c.places.zirenEntry.addr;
        bytes memory code = vm.parseBytes(vm.readFile("test/fixtures/ziren-streaming-entry.hex"));
        vm.etch(entry, code);
        vm.etch(c.places.zirenTail.addr, address(new FixedTurns(address(1))).code);
        vm.etch(c.places.zirenClosing.addr, address(new FixedTurns(address(1))).code);
        string memory json = vm.readFile("../deployments/1.json");
        c.ops = vm.parseJsonAddress(json, ".engineAdmin");
        c.tac = vm.parseJsonAddress(json, ".tacToken");
        c.dai = script.DAI_MAINNET();
        c.wsteth = script.WSTETH_MAINNET();
        c.permit2 = script.PERMIT2();
        c.live = script.LIVE_CHAIN_MAINNET();
        // the canonical pins: programs/pins.json, which the fixture entry's code hash and the compiled hasher must be
        string memory pinsJson = vm.readFile("programs/pins.json");
        c.pins = script.readPins(pinsJson);
        require(keccak256(code) == c.pins.zirenEntry, "fixture: not the pinned Ziren entry");
        require(address(new TacitV2Hasher()).codehash == c.pins.hasher, "fixture: not the pinned hasher");
        c.shrink = entry;
        // (the entry's kernels are not deployed here: plain code stands at each place and the entry's list is mocked to them)
        uint256 n = c.places.zirenKernels.length;
        vm.mockCall(entry, abi.encodeWithSignature("kernelCount()"), abi.encode(n));
        for (uint256 i; i < n; ++i) {
            vm.etch(c.places.zirenKernels[i].addr, address(new FixedTurns(address(1))).code);
            vm.mockCall(entry, abi.encodeWithSignature("kernels(uint256)", i), abi.encode(c.places.zirenKernels[i].addr));
        }
        // the entry's cache module, the closing module's driver and the kernel table (a STOP and the kernel addresses)
        vm.mockCall(entry, abi.encodeWithSignature("proofCacheModule()"), abi.encode(c.places.zirenTail.addr));
        vm.mockCall(c.places.zirenClosing.addr, abi.encodeWithSignature("closingDriver()"), abi.encode(c.places.zirenTail.addr));
        address table = address(0x7AB1E);
        bytes memory tableCode = hex"00";
        for (uint256 i; i < n; ++i) {
            tableCode = bytes.concat(tableCode, bytes20(c.places.zirenKernels[i].addr));
        }
        vm.etch(table, tableCode);
        vm.mockCall(entry, abi.encodeWithSignature("kernelTable()"), abi.encode(table));
        c.code = script.readCodePins(pinsJson);
        // the compile is the pinned code (the L-01 pin update)
        DeployTacitBlocksV2.CodePins memory have = script.compiledCode();
        require(have.chain == c.code.chain && have.boxes == c.code.boxes && have.box == c.code.box && have.zap == c.code.zap, "fixture: code pins moved");
        require(have.zirenLeg == c.code.zirenLeg && have.sp1Leg == c.code.sp1Leg && have.sp1 == c.code.sp1 && have.seats == c.code.seats, "fixture: code pins moved");
        c.relation = c.pins.relationId;
        c.emptyRoot = script.emptyNoteRoot(address(new TacitV2Hasher()));
        c.caps = [uint256(10 ether), 100_000 ether, 25_000 ether, 10 ether];
        c.window = 1200;
        c.forceDelay = 1 hours;
        c.minForcedLen = 65_536;
        c.forceFee = 0.001 ether;
        // the canonical mainnet policy: the house's seats (no leader, no turns), on the live seats' terms
        c.leader = address(0);
        c.turns = address(0);
        c.house = HOUSE;
        c.houseSeats = 10;
        address live = 0x00000000001F703eAE70De3B528213E4802790Fb;
        (, bytes memory r) = live.staticcall(abi.encodeWithSignature("SEAT()"));
        c.seatStake = abi.decode(r, (uint256));
        (, r) = live.staticcall(abi.encodeWithSignature("SLOT_BLOCKS()"));
        c.slotBlocks = abi.decode(r, (uint256));
        // the TAC salt (zero here) and the address it gives from the scratch chain place, which stand in for the mined pair, and the seats'
        // link to the chain's CREATE3 place
        c.tacSalt = bytes32(0);
        script.setScratchTac(
            c.tacSalt,
            address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), c.places.chain.addr, c.tacSalt, keccak256(type(SwitchedTac).creationCode))))))
        );
        c.seatsChain = c.places.chain.addr;
    }

    /// A place of this suite's own: the deployer's salt (its address, a zero byte, eleven bytes of the label's hash) and the address
    /// CreateX's CREATE3 gives it, which holds no code.
    function _scratch(address deployer, string memory label) internal view returns (DeployTacitBlocksV2.Place memory p) {
        p.salt = bytes32(bytes.concat(bytes20(deployer), bytes1(0), bytes11(keccak256(bytes(string.concat("scratch place ", label))))));
        p.addr = ICreateXView(script.CREATEX()).computeCreate3Address(keccak256(abi.encode(bytes32(uint256(uint160(deployer))), p.salt)));
        require(p.addr.code.length == 0, "scratch place: taken");
    }

    function test_fork_mainnetTurnsDefaultToSeatsWithTheHouse() public {
        // the canonical config on mainnet deploys TacitSeatsV2 on the live seats' terms
        DeployTacitBlocksV2.Deployed memory d = script.deploy(c);
        TacitSeatsV2 seats = TacitSeatsV2(d.turns);
        assertEq(address(d.chain.TURNS()), d.turns);
        assertEq(d.turns, c.places.turns.addr);
        assertEq(seats.house(), c.house);
        assertEq(seats.HOUSE_SEATS(), 10);
        assertEq(address(seats.TAC()), c.tac);
        assertEq(seats.SEAT(), 1000 ether);
        assertEq(seats.SLOT_BLOCKS(), 50);
        assertEq(seats.turn(), c.house, "the house leads an empty draw");
    }

    function test_fork_theScriptDeploysAndWiresEverything() public {
        DeployTacitBlocksV2.Deployed memory d = script.deploy(c);
        TacitBlocksV2 chain = d.chain;
        // each contract where its CREATE3 salt says, through the live CreateX, from the deployer
        assertEq(address(chain), c.places.chain.addr, "the chain at its address");
        assertEq(address(d.zap), c.places.zap.addr, "the zap at its address");
        assertEq(address(d.boxes), c.places.boxes.addr, "the boxes at their address");
        assertEq(chain.SWITCHED_TAC(), script.switchedTacMainnet(), "the TAC a switch would make is the pair's");
        assertEq(d.turns, c.places.turns.addr);
        assertEq(address(d.sp1), c.places.sp1.addr);
        assertEq(address(d.zirenLeg), c.places.zirenLeg.addr);
        assertEq(address(d.sp1Leg), c.places.sp1Leg.addr);
        assertEq(address(d.hasher), c.places.hasher.addr);
        assertEq(address(chain.HASHER()), address(d.hasher), "the chain takes the exodus hasher");
        assertEq(chain.verifierAt(0), address(d.zirenLeg), "the hash leg first");
        assertEq(chain.verifierAt(1), address(d.sp1Leg), "then SP1");
        assertEq(d.zirenLeg.SHRINK_CODEHASH(), c.pins.zirenEntry);
        assertEq(address(d.zirenLeg.SHRINK()), entry);
        assertEq(d.sp1Leg.PROGRAM_VKEY(), c.pins.sp1Vkey);
        assertEq(address(d.sp1Leg.SP1()), address(d.sp1));
        assertEq(chain.GOVERNANCE(), c.ops);
        assertEq(chain.TAC(), c.tac);
        assertEq(chain.DAI(), c.dai);
        assertEq(chain.WSTETH(), c.wsteth);
        assertEq(address(chain.TURNS()), d.turns);
        assertEq(TacitSeatsV2(d.turns).house(), HOUSE, "the house seats are the turns");
        assertEq(chain.WINDOW(), 1200);
        assertEq(chain.FORCE_DELAY(), 1 hours);
        assertEq(chain.capOf(chain.ETH_ASSET()), 1e9, "10 ETH in value units");
        assertEq(chain.capOf(chain.TAC_ASSET()), 1e13);
        assertEq(chain.capOf(chain.DAI_ASSET()), 25e11);
        assertEq(chain.capOf(chain.WSTETH_ASSET()), 1e9);
        assertEq(address(d.boxes.CHAIN()), address(chain));
        assertEq(address(d.boxes.LIVE()), c.live);
        assertEq(d.boxes.LIVE_TAC(), c.tac, "the live chain's TAC is the chain's");
        assertEq(address(d.zap.CHAIN()), address(chain));
        assertEq(address(d.zap.PERMIT2()), c.permit2);
        assertEq(address(chain.HASHER()), address(d.hasher), "the exodus hasher");
        assertEq(address(d.hasher).codehash, c.pins.hasher, "the pinned hasher");

        // the deployed chain takes a deposit
        address refund = address(0xA11CE);
        chain.deposit{value: 0.01 ether}(chain.ETH_ASSET(), 1e6, 1e6, bytes32(uint256(0xb0d1)), refund);
        (address r,,) = chain.pending(chain.depositKey(chain.ETH_ASSET(), 1e6, 1e6, bytes32(uint256(0xb0d1)), refund));
        assertEq(r, refund);
        assertEq(chain.pendingIn(chain.ETH_ASSET()), 1e6);

        // and a box completes into it with its owner's signature, the tip to whoever sends the call
        TacitV2Boxes boxes = d.boxes;
        bytes32 eth = chain.ETH_ASSET();
        (address owner, uint256 key) = makeAddrAndKey("box owner");
        address box = boxes.boxOf(eth, owner);
        vm.deal(box, 0.02 ether + 1e14);
        uint64 until = uint64(block.timestamp + 1 days);
        bytes32 body = bytes32(uint256(0xb0d2));
        (uint8 v, bytes32 rr, bytes32 s) = vm.sign(key, boxes.completeDigest(vm.addr(key), eth, 2e6, 2e6, body, refund, 1e14, address(0), until));
        address keeper = makeAddr("keeper");
        uint256 before = keeper.balance;
        vm.prank(keeper);
        boxes.complete(eth, owner, 2e6, 2e6, body, refund, 1e14, address(0), until, abi.encodePacked(rr, s, v));
        (r,,) = chain.pending(chain.depositKey(eth, 2e6, 2e6, body, refund));
        assertEq(r, refund);
        assertEq(keeper.balance - before, 1e14);
        assertEq(box.balance, 0);
    }

    function test_fork_eachMainnetCheckRefusesWhatItIsFor() public {
        DeployTacitBlocksV2.Config memory bad = c;
        // the alpha's own places (the committed fixture) are refused: its chain place is the live chain's, and it holds code
        bad.places = script.readPlaces(vm.readFile("test/fixtures/create3-alpha.json"));
        vm.expectRevert(bytes("places: the chain's place is the live alpha's, give CREATE3_PLACES the new deployment's file"));
        script.deploy(bad);

        // while the mined TAC pair is a placeholder (zero), mainnet refuses by name
        PlaceholderTacScript plain = new PlaceholderTacScript();
        vm.expectRevert(bytes("TAC_SALT_MAINNET and SWITCHED_TAC_MAINNET: placeholders, set the values mined for the new chain place"));
        plain.checkCanonical(c);
        vm.expectRevert(bytes("TAC_SALT_MAINNET and SWITCHED_TAC_MAINNET: placeholders, set the values mined for the new chain place"));
        plain.requireTacMined();

        bad = c;
        bad.pins.hasher = keccak256("another hasher");
        vm.expectRevert(bytes("pins: not those of programs/pins.json"));
        script.deploy(bad);

        bad = c;
        bad.emptyRoot = bytes32(uint256(0xe0));
        vm.expectRevert(bytes("EMPTY_ROOT: not the empty note root the pins record"));
        script.deploy(bad);

        bad = c;
        bad.forceDelay = 49 minutes;
        vm.expectRevert(bytes("FORCE_DELAY: under TIME_WINDOW - OVERDUE_SLACK"));
        script.deploy(bad);

        bad = c;
        bad.live = c.dai;
        vm.expectRevert(bytes("live chain: not the one whose TAC is the chain's"));
        script.deploy(bad);

        bad = c;
        bad.permit2 = address(0x9e2);
        vm.expectRevert(bytes("mainnet takes the canonical Permit2"));
        script.deploy(bad);

        bad = c;
        bad.dai = c.wsteth;
        vm.expectRevert(bytes("mainnet takes Ethereum's own DAI and wstETH"));
        script.deploy(bad);

        bad = c;
        bad.ops = c.tac;
        vm.expectRevert(bytes("ops: not the ops multisig of deployments/1.json"));
        script.deploy(bad);

        // another entry with its own pin altered to match is not pins.json's
        bad = c;
        bad.shrink = address(new TwoStepShape());
        bad.pins.zirenEntry = bad.shrink.codehash;
        vm.expectRevert(bytes("pins: not those of programs/pins.json"));
        script.deploy(bad);

        // pins as pins.json says, another entry behind them
        bad = c;
        bad.shrink = address(new TwoStepShape());
        vm.expectRevert(bytes("Ziren entry: not the pinned code"));
        script.deploy(bad);

        bad = c;
        bad.turns = address(0x7);
        vm.expectRevert(bytes("set one of HOUSE, LEADER and TURNS"));
        script.deploy(bad);

        bad = c;
        bad.create3 = false;
        vm.expectRevert(bytes("mainnet deploys to the CREATE3 addresses"));
        script.deploy(bad);

        bad = c;
        bad.places.deployer = address(0xBEEF);
        vm.expectRevert(bytes("CREATE3: a salt not the deployer's"));
        script.deploy(bad);

        bad = c;
        bad.places.zap.addr = address(0x2A9);
        vm.expectRevert(bytes("CREATE3: a place not its salt's"));
        script.deploy(bad);

        vm.etch(c.places.boxes.addr, hex"00");
        vm.expectRevert(bytes("CREATE3: a place already taken"));
        script.deploy(c);
    }

    /// A direct `deploy(c)` takes the canonical policy and the pins of `pins.json` as `config()` does.
    function test_fork_directDeployTakesTheCanonicalInputsOnly() public {
        // (a) another ops address that also has 45 bytes of code
        DeployTacitBlocksV2.Config memory bad = c;
        address other = address(0x0b5);
        vm.etch(other, new bytes(45));
        bad.ops = other;
        vm.expectRevert(bytes("ops: not the ops multisig of deployments/1.json"));
        script.deploy(bad);

        // (b) caps other than the pilot's starting ones
        bad = c;
        bad.caps = [uint256(10 ether) + 1, 100_000 ether, 25_000 ether, 10 ether];
        vm.expectRevert(bytes("CAP: not the pilot's starting caps"));
        script.deploy(bad);

        // (c) another entry in the pins
        bad = c;
        bad.pins.zirenEntry = keccak256("another program's entry");
        vm.expectRevert(bytes("pins: not those of programs/pins.json"));
        script.deploy(bad);

        // (d) other code pins
        bad = c;
        bad.code.chain = keccak256("another chain");
        vm.expectRevert(bytes("code pins: not those of programs/pins.json"));
        script.deploy(bad);

        // (e) a leader in the house's place
        bad = c;
        bad.house = address(0);
        bad.leader = leader;
        vm.expectRevert(bytes("turns: mainnet takes the house's seats only"));
        script.deploy(bad);
    }

    /// The post-deploy and creation checks, run alone, take the same canonical inputs.
    function test_fork_verifyAndCreationChecksTakeTheCanonicalInputsToo() public {
        DeployTacitBlocksV2.Config memory bad = c;
        bad.pins.zirenEntry = keccak256("another program's entry");
        DeployTacitBlocksV2.Deployed memory none;
        vm.expectRevert(bytes("pins: not those of programs/pins.json"));
        script.verifyDeployment(bad, none);
        address createx = script.CREATEX();
        vm.expectRevert(bytes("pins: not those of programs/pins.json"));
        script.requireCreation(bad, "hasher", c.places.deployer, createx, 0, "");
    }

    /// The deployer's salts are its own: from any other broadcaster CreateX puts the contract elsewhere, which the script refuses.
    function test_fork_anotherBroadcasterDoesNotReachThePlaces() public {
        vm.prank(address(0xBEEF));
        address elsewhere = ICreateXView(script.CREATEX()).deployCreate3(
            c.places.zap.salt, abi.encodePacked(type(FixedTurns).creationCode, abi.encode(address(1)))
        );
        assertTrue(elsewhere != c.places.zap.addr, "only the deployer reaches the zap's address");
        assertEq(c.places.zap.addr.code.length, 0);
    }
}
