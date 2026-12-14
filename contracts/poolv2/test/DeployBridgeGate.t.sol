// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {MockToken, FlagVerifier} from "./PoolV2Mocks.sol";
import {MockSP1, MockGateRelay} from "./BridgeGateMocks.sol";
import {DeployBridgeGate} from "../script/DeployBridgeGate.s.sol";

/// The script with pins of the test's choosing.
contract PinnedGate is DeployBridgeGate {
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
    MockSP1 sp1;
    MockGateRelay relay;
    address deployer = makeAddr("deployer");

    function setUp() public {
        script = new PinnedGate();
        ShieldedPoolV2.AssetConfig[] memory a = new ShieldedPoolV2.AssetConfig[](1);
        a[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(new Poseidon2Hasher())), a);
        sp1 = new MockSP1();
        relay = new MockGateRelay(50);
        vm.chainId(31337);
        _env(address(pool), false, address(0), bytes32(0), bytes32(0), address(relay), relay.at(0), keccak256("digest"), 6);
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));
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
        assertEq(w.digest, keccak256("digest"));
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

        _env(address(pool), false, address(0), 0, 0, address(relay), relay.at(0), keccak256("digest"), 144);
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
