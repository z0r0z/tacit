// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {FlagVerifier} from "./PoolV2Mocks.sol";
import {BridgeGate} from "../src/BridgeGate.sol";
import {DeployPoolV2} from "../script/DeployPoolV2.s.sol";
import {DeployBridgeGate} from "../script/DeployBridgeGate.s.sol";
import {SmokeSP1, MockGateRelay} from "./BridgeGateMocks.sol";
import {SmokePins} from "./SmokePins.sol";

/// The gate script with the deployer, tag, pool and optional variables supplied by the test (not the shared process environment).
contract ForkGateScript is SmokePins {
    address public who;
    string public tagged;
    bool public mocking;
    address public poolAddr;
    address public headerRelay;
    bytes32 public anchorHash;
    bytes32 public digestWord;
    address public sp;
    bytes32 public rk;
    bytes32 public mk;
    uint256 public confs = 6;

    function setConfirmations(uint256 c) external {
        confs = c;
    }

    function configure(address d, string memory t, bool mocks, address pool_, address relay_, bytes32 anchor_, bytes32 digest_) external {
        who = d;
        tagged = t;
        mocking = mocks;
        poolAddr = pool_;
        headerRelay = relay_;
        anchorHash = anchor_;
        digestWord = digest_;
    }

    function setPins(address s, bytes32 r, bytes32 m) external {
        sp = s;
        rk = r;
        mk = m;
    }

    function deployerAndTag() public view override returns (address, string memory) {
        return (who, tagged);
    }

    function envFlag(string memory name, bool dflt) public view override returns (bool) {
        return keccak256(bytes(name)) == keccak256("GATE_MOCKS") ? mocking : dflt;
    }

    function envAddr(string memory name, address dflt) public view override returns (address) {
        bytes32 n = keccak256(bytes(name));
        if (n == keccak256("GATE_POOL")) return poolAddr;
        if (n == keccak256("GATE_HEADER_RELAY")) return headerRelay;
        return dflt;
    }

    function envWord(string memory name, bytes32 dflt) public view override returns (bytes32) {
        bytes32 n = keccak256(bytes(name));
        if (n == keccak256("GATE_GENESIS_ANCHOR")) return anchorHash;
        if (n == keccak256("GATE_GENESIS_DIGEST")) return digestWord;
        return dflt;
    }

    function envNum(string memory name, uint256 dflt) public view override returns (uint256) {
        bytes32 n = keccak256(bytes(name));
        if (n == keccak256("GATE_ETH_GENESIS_TIME")) return 1655733600; // Sepolia's; the test also reads the gate on another chain id
        return n == keccak256("GATE_CONFIRMATIONS") ? confs : dflt;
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

/// Lands the pool suite and then the gate on a fork of Sepolia, through the real CreateX, with the real deploy scripts. Skipped unless
/// SEPOLIA_RPC_URL is set. What it proves: the scripts land at the addresses they predict, hold a rerun to this build's code and wiring,
/// and the landed gate stands wired to the landed pool. What it does not: any real SP1 or Bitcoin proof (the verifier and relay are the
/// test mocks) or a real pool spend (the pool is on the development verifier, whose proofs this test does not make).
contract BridgeGateForkTest is Test {
    address deployer = makeAddr("fork deployer");
    ShieldedPoolV2 pool;
    ForkGateScript script;

    function setUp() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        vm.setEnv("POOL_V2_DEPLOYER", vm.toString(deployer));
        vm.setEnv("POOL_V2_SALT_TAG", "fork-gate-pool");
        vm.setEnv("POOL_V2_DEV_VERIFIER", "true");
        vm.setEnv("POOL_V2_ESCROW_ADMIN", vm.toString(makeAddr("escrow admin")));
        vm.setEnv("POOL_V2_PRAXIS", vm.toString(address(0)));
        vm.setEnv("POOL_V2_NO_PRAXIS", "true");
        DeployPoolV2.Suite memory suite = new DeployPoolV2().run();
        pool = ShieldedPoolV2(suite.pool);
        script = new ForkGateScript();
    }

    /// The genesis digest at the height of block 3 of a mock relay (the anchor these tests use).
    function _dg(MockGateRelay r) internal view returns (bytes32) {
        return script.genesisDigestAt(r.blockHeight(r.at(3)));
    }

    /// Mock mode on a test chain: the script lands the mocks and the gate, and the gate stands wired to the pool.
    function test_landsTheGateWithMocksOnASepoliaFork() public {
        script.configure(deployer, "fork-gate-a", true, address(pool), address(0), bytes32(0), bytes32(0));
        address want = script.predictGate(deployer, "fork-gate-a");
        assertEq(want.code.length, 0, "not landed yet");

        (address gate, DeployBridgeGate.Wiring memory w) = script.run();
        assertEq(gate, want, "landed where predicted");
        assertTrue(gate.code.length != 0);
        BridgeGate g = BridgeGate(payable(gate));
        assertEq(address(g.POOL()), address(pool));
        assertEq(address(g.SP1_VERIFIER()), w.sp1Verifier);
        assertEq(address(g.HEADER_RELAY()), w.headerRelay);
        assertEq(g.CHAIN_BINDING(), keccak256(abi.encodePacked(block.chainid, gate)));
        assertEq(g.lastReflectionBlockHash(), w.anchor);
        assertEq(g.knownReflectionDigest(), w.digest);
        assertTrue(w.mocks);

        // the gate lists ETH from the landed pool (open, no allowlist)
        bytes32 id = g.list(address(0));
        assertEq(id, g.bridgeIdFor(address(0)));
        assertEq(g.poolAssetOf(id), pool.assetOfToken(address(0)));

        // a rerun finds it landed and holds it to this build and its wiring: it passes
        (address again,) = script.run();
        assertEq(again, gate);
    }

    /// A rerun refuses a gate whose code is not this build's.
    function test_aRerunRefusesAChangedGate() public {
        script.configure(deployer, "fork-gate-b", true, address(pool), address(0), bytes32(0), bytes32(0));
        (address gate,) = script.run();
        vm.etch(gate, hex"600160005260206000f3");
        vm.expectRevert(bytes("gate code is not this build's BridgeGate"));
        script.run();
    }

    /// Pinned mode on the fork: the pins name a verifier and keys, the env names a relay and an anchor it knows; the gate lands wired to them.
    function test_landsTheGateWithPinsOnASepoliaFork() public {
        SmokeSP1 sp1 = new SmokeSP1(); // refuses all but the pinned smoke proofs, as a real verifier does
        script.teach(sp1, keccak256("relay-vkey"), keccak256("mint-vkey"));
        MockGateRelay relay = new MockGateRelay(40);
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.configure(deployer, "fork-gate-c", false, address(pool), address(relay), relay.at(3), _dg(relay));

        (address gate, DeployBridgeGate.Wiring memory w) = script.run();
        BridgeGate g = BridgeGate(payable(gate));
        assertFalse(w.mocks);
        assertEq(address(g.SP1_VERIFIER()), address(sp1));
        assertEq(g.RELAY_VKEY(), keccak256("relay-vkey"));
        assertEq(g.MINT_VKEY(), keccak256("mint-vkey"));
        assertEq(address(g.HEADER_RELAY()), address(relay));
        assertEq(g.REFLECTION_CONFIRMATIONS(), 6);
        assertEq(g.lastReflectionBlockHash(), relay.at(3));
        assertEq(g.knownReflectionDigest(), _dg(relay));
    }

    /// A rerun holds a landed gate to every value it was wired to: change any one of them and the run refuses.
    function test_aRerunHoldsTheGateToItsWiring() public {
        SmokeSP1 sp1 = new SmokeSP1(); // refuses all but the pinned smoke proofs, as a real verifier does
        script.teach(sp1, keccak256("relay-vkey"), keccak256("mint-vkey"));
        MockGateRelay relay = new MockGateRelay(40);
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.configure(deployer, "fork-gate-f", false, address(pool), address(relay), relay.at(3), _dg(relay));
        (address gate,) = script.run();
        (address again,) = script.run(); // the same wiring passes
        assertEq(again, gate);

        SmokeSP1 other = new SmokeSP1();
        script.teach(other, keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.setPins(address(other), keccak256("relay-vkey"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("gate SP1_VERIFIER"));
        script.run();

        script.teach(sp1, keccak256("other relay key"), keccak256("mint-vkey"));
        script.setPins(address(sp1), keccak256("other relay key"), keccak256("mint-vkey"));
        vm.expectRevert(bytes("gate RELAY_VKEY"));
        script.run();

        script.teach(sp1, keccak256("relay-vkey"), keccak256("other mint key"));
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("other mint key"));
        vm.expectRevert(bytes("gate MINT_VKEY"));
        script.run();
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));

        MockGateRelay relay2 = new MockGateRelay(40);
        script.configure(deployer, "fork-gate-f", false, address(pool), address(relay2), relay2.at(3), _dg(relay));
        vm.expectRevert(bytes("gate HEADER_RELAY"));
        script.run();
        script.configure(deployer, "fork-gate-f", false, address(pool), address(relay), relay.at(3), _dg(relay));

        script.setConfirmations(7);
        vm.expectRevert(bytes("gate REFLECTION_CONFIRMATIONS"));
        script.run();
        script.setConfirmations(6);

        ShieldedPoolV2.AssetConfig[] memory a = new ShieldedPoolV2.AssetConfig[](1);
        a[0] = ShieldedPoolV2.AssetConfig(0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34, address(0), 1e10);
        ShieldedPoolV2 pool2 = new ShieldedPoolV2(IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), a);
        script.configure(deployer, "fork-gate-f", false, address(pool2), address(relay), relay.at(3), _dg(relay));
        vm.expectRevert(bytes("gate POOL"));
        script.run();
        script.configure(deployer, "fork-gate-f", false, address(pool), address(relay), relay.at(3), _dg(relay));

        // the same landed gate read on another chain id (a test chain, so the live-chain confirmations floor does not stop the script
        // first): its binding is to the chain it was deployed on
        vm.chainId(31337);
        vm.expectRevert(bytes("gate CHAIN_BINDING"));
        script.run();
    }

    /// The same gate address on a second fork chain id is the same: nothing about the address depends on the chain.
    function test_theAddressDoesNotDependOnTheChain() public {
        address a = script.predictGate(deployer, "fork-gate-d");
        vm.chainId(10);
        assertEq(script.predictGate(deployer, "fork-gate-d"), a);
    }

    /// The anchor must be a block the relay knows, even on a fork.
    function test_refusesAnAnchorTheRelayDoesNotKnow() public {
        SmokeSP1 sp1 = new SmokeSP1(); // refuses all but the pinned smoke proofs, as a real verifier does
        script.teach(sp1, keccak256("relay-vkey"), keccak256("mint-vkey"));
        MockGateRelay relay = new MockGateRelay(40);
        script.setPins(address(sp1), keccak256("relay-vkey"), keccak256("mint-vkey"));
        script.configure(deployer, "fork-gate-e", false, address(pool), address(relay), keccak256("unknown block"), keccak256("d"));
        vm.expectRevert(bytes("the header relay does not know GATE_GENESIS_ANCHOR"));
        script.run();
    }
}
