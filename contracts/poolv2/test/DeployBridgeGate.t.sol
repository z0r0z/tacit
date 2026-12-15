// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {MockToken, FlagVerifier} from "./PoolV2Mocks.sol";
import {SmokeSP1, MockGateRelay} from "./BridgeGateMocks.sol";
import {SmokePins} from "./SmokePins.sol";
import {DeployBridgeGate} from "../script/DeployBridgeGate.s.sol";

/// A verifier that refuses an empty proof, as a real one does, and reports an owner (as the Succinct gateway does).
contract OwnedVerifier {
    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {
        revert("bad proof");
    }

    function owner() external pure returns (address) {
        return address(0x0123);
    }
}

/// The script with pins of the test's choosing.
contract PinnedGate is SmokePins {
    address public sp;
    bytes32 public rk;
    bytes32 public mk;

    function setPins(address s, bytes32 r, bytes32 m) external {
        sp = s;
        rk = r;
        mk = m;
    }

    /// The variables the script would read from the environment, held here instead (the process environment is shared across parallel tests).
    mapping(bytes32 => bytes32) internal vars;

    function put(string memory name, bytes32 v) external {
        vars[keccak256(bytes(name))] = v;
    }

    function envAddr(string memory name, address dflt) public view override returns (address) {
        bytes32 v = vars[keccak256(bytes(name))];
        return v == 0 ? dflt : address(uint160(uint256(v)));
    }

    function envWord(string memory name, bytes32 dflt) public view override returns (bytes32) {
        bytes32 v = vars[keccak256(bytes(name))];
        return v == 0 ? dflt : v;
    }

    function envNum(string memory name, uint256 dflt) public view override returns (uint256) {
        bytes32 v = vars[keccak256(bytes(name))];
        if (v == bytes32(type(uint256).max)) return 0; // an explicit "0"
        return v == 0 ? dflt : uint256(v);
    }

    function envFlag(string memory name, bool dflt) public view override returns (bool) {
        bytes32 v = vars[keccak256(bytes(name))];
        return v == 0 ? dflt : v == bytes32(uint256(1));
    }

    /// The suite drives the real path on anvil and Sepolia, so the harness reads every chain unless a test asks for the script's own rule.
    bool public strictChain;

    function denyAnyChain() external {
        strictChain = true;
    }

    function realGateChainIsReadable() public view override returns (bool) {
        return !strictChain || block.chainid == 1;
    }

    function sp1VerifierPin() public view override returns (address) {
        return sp;
    }

    function relayVKeyPin() public view override returns (bytes32) {
        return rk;
    }

    function mintVKeyPin() public view override returns (bytes32) {
        return mk;
    }
}

/// The gate deploy script's refusals and wiring. Landing through CreateX is in BridgeGateFork.t.sol (it needs CreateX on chain).
contract DeployBridgeGateTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    uint256 constant UNIT = 1e10;

    PinnedGate script;
    ShieldedPoolV2 pool;
    SmokeSP1 sp1;
    MockGateRelay relay;
    address deployer = makeAddr("deployer");

    function setUp() public {
        script = new PinnedGate();
        ShieldedPoolV2.AssetConfig[] memory a = new ShieldedPoolV2.AssetConfig[](1);
        a[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), a);
        sp1 = new SmokeSP1(); // refuses everything but the pinned smoke proofs, as a real verifier does
        relay = new MockGateRelay(50);
        vm.chainId(31337);
        vm.warp(1_606_824_023 + 1000 days);
        script.put("GATE_ETH_GENESIS_TIME", bytes32(uint256(1_606_824_023))); // anvil is not a chain the script knows: it is named
        _env(address(pool), false, address(0), bytes32(0), bytes32(0), address(relay), relay.at(0), keccak256("digest"), 6);
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.teach(sp1, keccak256("relay-vkey"), keccak256("mint-vkey"));
    }

    /// Every variable the script reads, set in one place; zero stands for "not said".
    function _env(
        address poolAddr,
        bool mocks,
        address saidSp1,
        bytes32 saidRelayKey,
        bytes32 saidMintKey,
        address headerRelay,
        bytes32 anchor,
        bytes32 digest,
        uint256 confirmations
    ) internal {
        script.put("GATE_POOL", bytes32(uint256(uint160(poolAddr))));
        script.put("GATE_MOCKS", mocks ? bytes32(uint256(1)) : bytes32(0));
        script.put("GATE_SP1_VERIFIER", bytes32(uint256(uint160(saidSp1))));
        script.put("GATE_RELAY_VKEY", saidRelayKey);
        script.put("GATE_MINT_VKEY", saidMintKey);
        script.put("GATE_HEADER_RELAY", bytes32(uint256(uint160(headerRelay))));
        script.put("GATE_GENESIS_ANCHOR", anchor);
        // keccak256("digest") stands for "the genesis digest at this anchor's height", which the script requires
        if (digest == keccak256("digest") && headerRelay.code.length != 0) {
            digest = script.genesisDigestAt(MockGateRelay(headerRelay).blockHeight(anchor));
        }
        script.put("GATE_GENESIS_DIGEST", digest);
        script.put("GATE_CONFIRMATIONS", bytes32(confirmations));
    }

    function test_wiringFollowsThePinsAndTheEnv() public view {
        DeployBridgeGate.Wiring memory w = script.wiringFor(deployer, "v1");
        assertEq(w.pool, address(pool));
        assertEq(w.sp1Verifier, address(sp1));
        assertEq(w.relayVKey, keccak256("relay-vkey"));
        assertEq(w.mintVKey, keccak256("mint-vkey"));
        assertEq(w.headerRelay, address(relay));
        assertEq(w.anchor, relay.at(0));
        assertEq(w.digest, script.genesisDigestAt(relay.BASE()));
        assertEq(w.confirmations, 6);
        assertFalse(w.mocks);
    }

    /// The pool defaults to the one the pool suite lands for the same deployer and tag.
    function test_thePoolDefaultsToTheSuitesPrediction() public {
        address predicted = script.predictPool(deployer, "v1");
        vm.etch(predicted, address(pool).code);
        // an etched copy has no storage, so ETH is not listed there: the script must refuse it as "not a pool v2"
        script.put("GATE_POOL", bytes32(0)); // not said: the default is the suite's prediction
        vm.expectRevert(bytes("the pool does not list ETH: not a pool v2"));
        script.wiringFor(deployer, "v1");
    }

    function test_refusesAPoolThatIsNotThere() public {
        _env(address(0xdead), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("the pool is not on this chain (deploy pool v2 first, or set GATE_POOL)"));
        script.wiringFor(deployer, "v1");
    }

    /// Until the SP1 verifier and both program keys are pinned in the script, a gate that is not on mocks cannot be deployed.
    function test_refusesWhileAPinIsZero() public {
        script.setPins(address(0), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("no value is pinned in this script yet for GATE_SP1_VERIFIER"));
        script.wiringFor(deployer, "v1");

        script.setPins(address(sp1), bytes32(0), keccak256("mint-vkey"));
        vm.expectRevert(bytes("no value is pinned in this script yet for GATE_RELAY_VKEY"));
        script.wiringFor(deployer, "v1");

        script.setPins(address(sp1), keccak256("relay-vkey"), bytes32(0));
        vm.expectRevert(bytes("no value is pinned in this script yet for GATE_MINT_VKEY"));
        script.wiringFor(deployer, "v1");
    }

    /// The env can repeat a pin and nothing else.
    function test_anEnvValueMayOnlyRepeatThePin() public {
        _env(address(pool), false, address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"), address(relay), relay.at(0), keccak256("digest"), 6);
        script.wiringFor(deployer, "v1"); // repeating all three is fine

        _env(address(pool), false, address(0xbeef), 0, 0, address(relay), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_SP1_VERIFIER is not the pin in the script"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), keccak256("other"), 0, address(relay), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_RELAY_VKEY is not the pin in the script"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), 0, keccak256("other"), address(relay), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_MINT_VKEY is not the pin in the script"));
        script.wiringFor(deployer, "v1");
    }

    /// Mocks accept every proof: only the listed test chains may take them.
    function test_mocksAreForTestChainsOnly() public {
        _env(address(pool), true, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 6);
        DeployBridgeGate.Wiring memory w = script.wiringFor(deployer, "v1");
        assertTrue(w.mocks);

        uint256[4] memory real = [uint256(1), 10, 8453, 42161];
        for (uint256 i; i < real.length; ++i) {
            vm.chainId(real[i]);
            vm.expectRevert(bytes("GATE_MOCKS is for test chains only (it accepts every proof)"));
            script.wiringFor(deployer, "v1");
        }
    }

    function test_theAnchorMustBeABlockTheRelayKnows() public {
        _env(address(pool), false, address(0), 0, 0, address(relay), keccak256("not a block"), keccak256("digest"), 6);
        vm.expectRevert(bytes("the header relay does not know GATE_GENESIS_ANCHOR"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), 0, 0, address(relay), bytes32(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR and GATE_GENESIS_DIGEST must be set"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), bytes32(0), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR and GATE_GENESIS_DIGEST must be set"));
        script.wiringFor(deployer, "v1");
    }

    /// The pinned verifier must have code on the chain: a pin for another chain's address is refused.
    function test_theSp1VerifierMustHaveCode() public {
        script.setPins(address(0xbeef), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("the pinned SP1 verifier has no code on this chain"));
        script.wiringFor(deployer, "v1");
    }

    function test_theRelayMustBeOnChainAndConfirmationsInRange() public {
        _env(address(pool), false, address(0), 0, 0, address(0xdead), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_HEADER_RELAY has no code"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), type(uint256).max);
        vm.expectRevert(bytes("GATE_CONFIRMATIONS must be 1..144"));
        script.wiringFor(deployer, "v1");

        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 145);
        vm.expectRevert(bytes("GATE_CONFIRMATIONS must be 1..144"));
        script.wiringFor(deployer, "v1");

        MockGateRelay big = new MockGateRelay(200); // 144 confirmations need a relay at least that long
        _env(address(pool), false, address(0), 0, 0, address(big), big.at(0), keccak256("digest"), 144);
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 144);
        vm.expectRevert(bytes("the header relay is shorter than GATE_CONFIRMATIONS"));
        script.wiringFor(deployer, "v1");
    }

    // ───────── the beacon genesis time ─────────

    function test_aChainTheScriptDoesNotKnowMustNameTheBeaconGenesisTime() public {
        script.put("GATE_ETH_GENESIS_TIME", bytes32(0));
        vm.expectRevert(bytes("GATE_ETH_GENESIS_TIME must be set, and not later than now"));
        script.wiringFor(deployer, "v1");
        script.put("GATE_ETH_GENESIS_TIME", bytes32(block.timestamp + 1));
        vm.expectRevert(bytes("GATE_ETH_GENESIS_TIME must be set, and not later than now"));
        script.wiringFor(deployer, "v1");
        script.put("GATE_ETH_GENESIS_TIME", bytes32(uint256(1_606_824_023)));
        assertEq(script.wiringFor(deployer, "v1").ethGenesisTime, 1_606_824_023);
    }

    /// Mainnet, Sepolia, Holesky and Hoodi have their genesis time built in: it is the default, and an env value may only repeat it.
    function test_aKnownChainHasItsBeaconGenesisTimeBuiltIn() public {
        uint256[4] memory ids = [uint256(1), 11155111, 17000, 560048];
        uint256[4] memory times = [uint256(1606824023), 1655733600, 1695902400, 1742213400];
        for (uint256 i; i < 4; ++i) {
            vm.chainId(ids[i]);
            vm.warp(times[i] + 1000 days);
            script.put("GATE_CONFIRMATIONS", bytes32(0)); // the default for the chain (24 live, 6 test)
            assertEq(script.ethGenesisTimeOf(ids[i]), times[i]);
            script.put("GATE_ETH_GENESIS_TIME", bytes32(0));
            assertEq(script.wiringFor(deployer, "v1").ethGenesisTime, times[i]);
            script.put("GATE_ETH_GENESIS_TIME", bytes32(times[i] + 1));
            vm.expectRevert(bytes("GATE_ETH_GENESIS_TIME is not this chain's beacon genesis time"));
            script.wiringFor(deployer, "v1");
        }
    }

    // ───────── the genesis digest is the one the Rust tool prints ─────────

    /// Values printed by cxfer-core's `GateScan::genesis_at(height).digest()` (the same functions, run natively): the script's recomputation
    /// from the genesis state's fixed roots must give the same words.
    function test_theGenesisDigestMatchesTheRustTool() public view {
        assertEq(script.genesisDigestAt(880000), bytes32(hex"1e555449f02fda88d02b6d1f79e69eea0f2dbdb3416310f69da1ef6c60f593c0"));
        assertEq(script.genesisDigestAt(0), bytes32(hex"6d9156810e88f0c2955b6beb15b2be6ea50e9a9fa76c724ab926941e84c37f73"));
    }

    function test_aDigestForAnotherHeightOrNoneIsRefused() public {
        // the digest at the anchor's height is taken (the setUp's); one for the next block's height, or an arbitrary word, is not
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), script.genesisDigestAt(relay.BASE() + 1), 6);
        vm.expectRevert(bytes("GATE_GENESIS_DIGEST is not the genesis digest at the height of GATE_GENESIS_ANCHOR"));
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), bytes32(uint256(7)), 6);
        vm.expectRevert(bytes("GATE_GENESIS_DIGEST is not the genesis digest at the height of GATE_GENESIS_ANCHOR"));
        script.wiringFor(deployer, "v1");
    }

    // ───────── the anchor is canonical and matured ─────────

    /// A relay stores the height of a side-branch block as it does a canonical one, so "the relay knows it" is not "it is canonical".
    function test_theAnchorMustBeOnTheCanonicalChain() public {
        bytes32 side = relay.fork(relay.at(20), 3, 1); // a stored side branch; its blocks have heights
        assertTrue(relay.blockHeight(side) != 0);
        _env(address(pool), false, address(0), 0, 0, address(relay), side, keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR is not on the relay's canonical chain"));
        script.wiringFor(deployer, "v1");
        // a block at the height of a canonical one, one step off it
        bytes32 sibling = relay.fork(relay.at(29), 1, 2);
        _env(address(pool), false, address(0), 0, 0, address(relay), sibling, keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR is not on the relay's canonical chain"));
        script.wiringFor(deployer, "v1");
        // the canonical block at that height is taken
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(30), keccak256("digest"), 6);
        script.wiringFor(deployer, "v1");
    }

    function test_theAnchorMustBeBuriedByTheConfirmations() public {
        // 50 blocks, 6 confirmations: the matured anchor is block 43
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(43), keccak256("digest"), 6);
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(44), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR is not buried by GATE_CONFIRMATIONS on the relay's canonical chain"));
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(49), keccak256("digest"), 6); // the tip itself
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR is not buried by GATE_CONFIRMATIONS on the relay's canonical chain"));
        script.wiringFor(deployer, "v1");
    }

    function test_theAnchorMustBeWithinTheLagTheGateWalks() public {
        MockGateRelay long_ = new MockGateRelay(2100);
        // matured = 2093; block 77 is 2016 below it, block 76 is 2017
        _env(address(pool), false, address(0), 0, 0, address(long_), long_.at(77), keccak256("digest"), 6);
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(long_), long_.at(76), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_GENESIS_ANCHOR is more than 2016 blocks below the matured anchor"));
        script.wiringFor(deployer, "v1");
    }

    // ───────── confirmations floor on a live chain ─────────

    function test_aLiveChainHasAConfirmationsFloorAndADefault() public {
        vm.chainId(1);
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 6);
        vm.expectRevert(bytes("GATE_CONFIRMATIONS is below the floor for a live chain (12)"));
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 11);
        vm.expectRevert(bytes("GATE_CONFIRMATIONS is below the floor for a live chain (12)"));
        script.wiringFor(deployer, "v1");
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 12);
        assertEq(script.wiringFor(deployer, "v1").confirmations, 12);
        // none said: 24 on a live chain, 6 on a test chain
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 0);
        assertEq(script.wiringFor(deployer, "v1").confirmations, 24);
        vm.chainId(11155111);
        script.put("GATE_ETH_GENESIS_TIME", bytes32(0)); // Sepolia's is built in
        assertEq(script.wiringFor(deployer, "v1").confirmations, 6);
        // a test chain takes any value
        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 1);
        assertEq(script.wiringFor(deployer, "v1").confirmations, 1);
    }

    // ───────── the SP1 verifier is a verifier, and not an owned one ─────────

    function test_aVerifierThatAcceptsAnEmptyProofIsRefused() public {
        sp1.setAcceptAll(true); // the mock accepts every proof
        vm.expectRevert(bytes("the SP1 verifier accepted an empty proof"));
        script.wiringFor(deployer, "v1");
    }

    // ───────── a real proof per key: pinned, accepted, and refused once tampered ─────────

    function test_aZeroSmokePinRefuses() public {
        bytes memory e = "";
        bytes memory x = "x";
        script.setSmoke(e, x, x, x);
        vm.expectRevert(bytes("no value is pinned in this script yet for the relay smoke proof"));
        script.wiringFor(deployer, "v1");
        script.setSmoke(x, e, x, x);
        vm.expectRevert(bytes("no value is pinned in this script yet for the relay smoke proof"));
        script.wiringFor(deployer, "v1");
        script.setSmoke(x, x, e, x);
        vm.expectRevert(bytes("no value is pinned in this script yet for the mint smoke proof"));
        script.wiringFor(deployer, "v1");
        script.setSmoke(x, x, x, e);
        vm.expectRevert(bytes("no value is pinned in this script yet for the mint smoke proof"));
        script.wiringFor(deployer, "v1");
    }

    /// The shipped script pins no smoke proof yet, so a live deploy refuses until it does.
    function test_theShippedScriptPinsNoSmokeProofYet() public {
        DeployBridgeGate shipped = new DeployBridgeGate();
        assertEq(shipped.relaySmokePublicValues().length, 0);
        assertEq(shipped.relaySmokeProof().length, 0);
        assertEq(shipped.mintSmokePublicValues().length, 0);
        assertEq(shipped.mintSmokeProof().length, 0);
    }

    function test_aVerifierThatRefusesTheRelaySmokeProofIsRefused() public {
        SmokeSP1 other = new SmokeSP1(); // knows no proof
        script.setPins(address(other), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("the SP1 verifier refused the pinned relay smoke proof"));
        script.wiringFor(deployer, "v1");
    }

    function test_aVerifierThatRefusesTheMintSmokeProofIsRefused() public {
        SmokeSP1 other = new SmokeSP1();
        other.allow(keccak256("relay-vkey"), script.rPv(), script.rProof());
        script.setPins(address(other), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("the SP1 verifier refused the pinned mint smoke proof"));
        script.wiringFor(deployer, "v1");
    }

    /// A proof pinned for the relay key does not stand in for the mint key.
    function test_theSmokeProofIsHeldToItsOwnKey() public {
        SmokeSP1 other = new SmokeSP1();
        other.allow(keccak256("relay-vkey"), script.rPv(), script.rProof());
        other.allow(keccak256("relay-vkey"), script.mPv(), script.mProof()); // the mint proof under the wrong key
        script.setPins(address(other), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("the SP1 verifier refused the pinned mint smoke proof"));
        script.wiringFor(deployer, "v1");
    }

    function test_aVerifierThatIgnoresTheProofBytesIsRefused() public {
        sp1.setIgnoreProof(true);
        vm.expectRevert(bytes("the SP1 verifier accepted a tampered relay proof"));
        script.wiringFor(deployer, "v1");
    }

    function test_aVerifierThatIgnoresThePublicValuesIsRefused() public {
        sp1.setIgnorePv(true);
        vm.expectRevert(bytes("the SP1 verifier accepted tampered relay public values"));
        script.wiringFor(deployer, "v1");
    }

    /// The mint key is tampered too: a verifier that is strict for the relay proof only is caught on the mint one.
    function test_theMintProofIsTamperedToo() public {
        SmokeSP1 other = new SmokeSP1();
        other.allow(keccak256("relay-vkey"), script.rPv(), script.rProof());
        other.allow(keccak256("mint-vkey"), script.mPv(), script.mProof());
        script.setPins(address(other), keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.wiringFor(deployer, "v1"); // strict for both: passes
        other.setIgnoreProof(true);
        other.setIgnoreKey(keccak256("mint-vkey"));
        vm.expectRevert(bytes("the SP1 verifier accepted a tampered mint proof"));
        script.wiringFor(deployer, "v1");
        other.setIgnoreProof(false);
        other.setIgnorePv(true);
        vm.expectRevert(bytes("the SP1 verifier accepted tampered mint public values"));
        script.wiringFor(deployer, "v1");
    }

    function test_anOwnedVerifierGatewayIsRefused() public {
        OwnedVerifier gw = new OwnedVerifier();
        script.setPins(address(gw), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("the SP1 verifier has an owner: pin a concrete, immutable verifier, not a gateway"));
        script.wiringFor(deployer, "v1");
    }

    function test_anUpgradeableProxyVerifierIsRefused() public {
        vm.store(address(sp1), 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc, bytes32(uint256(uint160(address(0xabc)))));
        vm.expectRevert(bytes("the SP1 verifier is an upgradeable proxy"));
        script.wiringFor(deployer, "v1");
    }

    /// The gate's salt sits in the pool suite's namespace and is permissioned to the deployer (bytes 0..19) with the cross-chain flag off (byte 20).
    function test_theSaltIsPermissionedToTheDeployer() public {
        bytes32 s = script.saltOf(deployer, "v1", "bridge-gate");
        assertEq(address(bytes20(s)), deployer);
        assertEq(uint8(s[20]), 0);
        assertTrue(s != script.saltOf(deployer, "v1", "pool"));
        assertTrue(s != script.saltOf(deployer, "v2", "bridge-gate"));
        assertTrue(s != script.saltOf(makeAddr("other"), "v1", "bridge-gate"));
    }
}
