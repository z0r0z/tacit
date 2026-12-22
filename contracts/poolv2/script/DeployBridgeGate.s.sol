// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {ShieldedPoolV2} from "../src/ShieldedPoolV2.sol";
import {BridgeGate, IGateSP1Verifier} from "../src/BridgeGate.sol";
import {IGateRelay, IGateAncestry} from "../src/GateInterfaces.sol";
import {GateAncestry} from "../src/GateAncestry.sol";
import {MockSP1, MockGateRelay} from "../test/BridgeGateMocks.sol";
import {ICreateX} from "./DeployPoolV2.s.sol";

/// @notice Deploys BridgeGate beside an already-deployed pool v2. The gate lands through CreateX's CREATE3 on a salt permissioned to the
///         deployer in the same namespace as the pool suite ("tacit.pool-v2.<tag>.bridge-gate"), so it keeps the same address on every
///         chain whatever its arguments. It has no owner and no setters: everything it needs is fixed here.
///
///         What it is wired to, and where each value comes from:
///           pool          POOL_V2_DEPLOYER + POOL_V2_SALT_TAG name the pool suite (DeployPoolV2.plan), or GATE_POOL names a pool. It must
///                         already be on chain and list ETH.
///           SP1 verifier  PINNED in this file (SP1_VERIFIER_PIN), like the ceremony verifier in DeployPoolV2. Zero until the BLS12-381 SP1
///                         wrap exists, so a deploy that is not on test mocks refuses. GATE_SP1_VERIFIER may only repeat the pin.
///           program keys  PINNED too (RELAY_VKEY_PIN, MINT_VKEY_PIN): the relay and mint guests' keys. Zero until those guests are built
///                         for SP1 and their ELFs are fixed. GATE_RELAY_VKEY / GATE_MINT_VKEY may only repeat the pins.
///           header relay  GATE_HEADER_RELAY (the Bitcoin header relay; mainnet's is deployments/1.json headerRelay). No default.
///           anchor        GATE_GENESIS_ANCHOR: a Bitcoin block hash the relay already knows; the lane resumes from it.
///           digest        GATE_GENESIS_DIGEST: GateScan::genesis_at(height of the anchor).digest(), from the Rust tool in cxfer-core
///                         (examples/gate_genesis.rs). No default. The script recomputes it (genesisDigestAt) from the genesis state's fixed
///                         roots and the anchor's height on the relay, and refuses a different value.
///           eth genesis   GATE_ETH_GENESIS_TIME: the Unix time of the Ethereum beacon chain's slot 0, which the gate turns a proof's finalized slot
///                         into a time with. Mainnet, Sepolia, Holesky and Hoodi have it built in (an env value may only repeat it); any other
///                         chain (anvil) names it. It may not be later than the chain's latest block.
///           confirmations GATE_CONFIRMATIONS (at most MAX_REFLECTION_CONFIRMATIONS). On a test chain the default is 6 and any value is
///                         taken; anywhere else the default is 24 and the floor is 12, because the gate's cursor never moves back: a
///                         Bitcoin reorg deeper than the confirmations, after an attestation landed on the losing branch, halts it for good.
///
///         Before a gate that is not on mocks is built, the script reads the chain it is wired to and refuses what it can see is wrong:
///         the anchor must be on the header relay's canonical chain, buried by the confirmations and within the lag the gate walks (an
///         orphaned block has a height too, so a height alone proves nothing); the SP1 verifier must refuse an empty proof (a verifier
///         that accepts one is a mock), must accept one pinned known-good proof per program key (RELAY_SMOKE_*, MINT_SMOKE_*: public values and
///         proof) and refuse each with one byte flipped in the proof, and in the public values, and must have no owner and no proxy slot (the Succinct gateway is ownable: its owner can add or
///         freeze routes, which an immutable gate must not depend on, so pin a concrete verifier).
///
///         A TEST CHAIN (the same list as DeployPoolV2: Sepolia, Holesky, Hoodi, anvil) may use mocks (GATE_MOCKS=true): an SP1 verifier
///         that accepts every proof and a header relay with a built-in chain, so the contract's own paths can be driven end to end
///         before the real guests exist. Such a gate proves nothing about Bitcoin, and the script says so in its output. The mocks never
///         land anywhere else.
///
///         A dry run needs no key:
///           POOL_V2_DEPLOYER=0x... GATE_MOCKS=true forge script script/DeployBridgeGate.s.sol --fork-url $SEPOLIA_RPC
///         The deploy adds --broadcast and the deployer's key (--private-key, or --account for a keystore).
///
///         A rerun after a partial deploy finds the gate already landed: it is then held to this build's code (sameCode) and every
///         immutable it was wired to, so a gate that differs fails the run instead of standing at the address a wallet would use.
contract DeployBridgeGate is Script {
    ICreateX internal constant CREATEX = ICreateX(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    /// The concrete (not gateway, not proxy) SP1 verifier for the BLS12-381 wrap. Zero until that wrap exists and its verifier is deployed and reviewed.
    address internal constant SP1_VERIFIER_PIN = address(0);
    /// The relay guest's program key (reflection batches). Zero until the guest is built for SP1.
    bytes32 internal constant RELAY_VKEY_PIN = bytes32(0);
    /// The mint guest's program key. Zero until the guest is built for SP1.
    bytes32 internal constant MINT_VKEY_PIN = bytes32(0);

    /// One known-good proof per program key, as (public values, proof) the pinned verifier accepts for that key: the deploy runs
    /// them, then runs them again with one byte flipped and requires a revert. Empty until the guests are built and each has a real
    /// proof; while one is empty a deploy that is not on test mocks refuses.
    bytes internal constant RELAY_SMOKE_PUBLIC_VALUES = hex"";
    bytes internal constant RELAY_SMOKE_PROOF = hex"";
    bytes internal constant MINT_SMOKE_PUBLIC_VALUES = hex"";
    bytes internal constant MINT_SMOKE_PROOF = hex"";

    /// Mock-mode keys and digest: fixed words so a mock gate's constructor args are the same on every run.
    bytes32 internal constant MOCK_RELAY_VKEY = keccak256("tacit.bridge-gate.mock.relay-vkey");
    bytes32 internal constant MOCK_MINT_VKEY = keccak256("tacit.bridge-gate.mock.mint-vkey");
    bytes32 internal constant MOCK_GENESIS_DIGEST = keccak256("tacit.bridge-gate.mock.genesis-digest");
    /// Outside the test chains: the least GATE_CONFIRMATIONS the script takes, and what it uses when none is said.
    uint256 internal constant LIVE_MIN_CONFIRMATIONS = 12;
    uint256 internal constant LIVE_DEFAULT_CONFIRMATIONS = 24;
    /// The most blocks below the matured anchor the genesis anchor may sit (the gate's REFLECTION_MAX_LAG).
    uint256 internal constant MAX_ANCHOR_DEPTH = 2016;
    /// ERC-1967 implementation slot: nonzero on an upgradeable proxy.
    bytes32 internal constant ERC1967_IMPLEMENTATION_SLOT = 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc;
    /// GateScan::genesis().digest() is keccak256(GENESIS_HEAD ‖ uint256(height) ‖ GENESIS_TAIL): everything but the Bitcoin start height is a
    /// constant of the genesis state (an empty note tree, the sentinel-seeded spent, burn and consumed sets, an empty live set, no Ethereum
    /// chaining values). HEAD is the domain tag "tacit-gate-scan-v2", the empty-tree root, note count 0, the empty spent-set root, spent count 1,
    /// the empty-tree root, live count 0, the sentinel burn-set root and burn count 1. TAIL is two zero words (the Ethereum digest and sync
    /// committee), the empty consumed-cross-out root and its count 1, then the last finalized Ethereum slot (a zero word at genesis). Checked against the Rust tool's output in DeployBridgeGate.t.sol.
    bytes internal constant GENESIS_HEAD =
        hex"74616369742d676174652d7363616e2d763227ae5ba08d7291c96c8cbddcc148bf48a6d68c7974b94356f53754ef6171d75700000000000000000000000000000000000000000000000000000000000000005f3e94ca833807f1196d5ebe6d8f764b8dbc4edd0f473ff628fb4fd9abd17eb0000000000000000000000000000000000000000000000000000000000000000127ae5ba08d7291c96c8cbddcc148bf48a6d68c7974b94356f53754ef6171d7570000000000000000000000000000000000000000000000000000000000000000ae277ba2588457dbaf81ba23ca8cf28373074420e4dccce0fde1eeeb901fc2410000000000000000000000000000000000000000000000000000000000000001";
    bytes internal constant GENESIS_TAIL =
        hex"000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000005f3e94ca833807f1196d5ebe6d8f764b8dbc4edd0f473ff628fb4fd9abd17eb000000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000";
    uint256 internal constant MOCK_CHAIN_LENGTH = 400; // blocks in the mock relay (the gate needs the anchor plus CONFIRMATIONS and lag headroom)

    /// Where the pins are read from (virtual so a test can stand in values of its own).
    function sp1VerifierPin() public view virtual returns (address) {
        return SP1_VERIFIER_PIN;
    }

    function relayVKeyPin() public view virtual returns (bytes32) {
        return RELAY_VKEY_PIN;
    }

    function mintVKeyPin() public view virtual returns (bytes32) {
        return MINT_VKEY_PIN;
    }

    function relaySmokePublicValues() public view virtual returns (bytes memory) {
        return RELAY_SMOKE_PUBLIC_VALUES;
    }

    function relaySmokeProof() public view virtual returns (bytes memory) {
        return RELAY_SMOKE_PROOF;
    }

    function mintSmokePublicValues() public view virtual returns (bytes memory) {
        return MINT_SMOKE_PUBLIC_VALUES;
    }

    function mintSmokeProof() public view virtual returns (bytes memory) {
        return MINT_SMOKE_PROOF;
    }

    /// Whether the Ethereum-reflection guest can read this chain (virtual so a test can stand in a chain of its own).
    function realGateChainIsReadable() public view virtual returns (bool) {
        return block.chainid == 1;
    }

    /// Where the optional variables are read from (virtual so a test supplies its own without touching the shared process environment).
    function envAddr(string memory name, address dflt) public view virtual returns (address) {
        return vm.envOr(name, dflt);
    }

    function envWord(string memory name, bytes32 dflt) public view virtual returns (bytes32) {
        return vm.envOr(name, dflt);
    }

    function envNum(string memory name, uint256 dflt) public view virtual returns (uint256) {
        return vm.envOr(name, dflt);
    }

    function envFlag(string memory name, bool dflt) public view virtual returns (bool) {
        return vm.envOr(name, dflt);
    }

    /// The deployer and the salt tag (the pool suite's: POOL_V2_DEPLOYER and POOL_V2_SALT_TAG, default "v1").
    function deployerAndTag() public view virtual returns (address deployer, string memory tag) {
        deployer = vm.envAddress("POOL_V2_DEPLOYER");
        tag = vm.envOr("POOL_V2_SALT_TAG", string("v1"));
    }

    struct Wiring {
        address deployer;
        address pool;
        address sp1Verifier;
        bytes32 relayVKey;
        bytes32 mintVKey;
        address headerRelay;
        address ancestry;
        uint256 confirmations;
        bytes32 anchor;
        bytes32 digest;
        uint256 ethGenesisTime;
        bool mocks;
    }

    bytes32 internal constant CREATE3_PROXY_INITCODE_HASH = 0x21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f;

    /// The salt of one contract in the pool suite's namespace: permissioned to `deployer`, no chain id in it (as DeployPoolV2.saltOf).
    function saltOf(address deployer, string memory tag, string memory name) public pure returns (bytes32) {
        return bytes32(
            abi.encodePacked(deployer, bytes1(0), bytes11(keccak256(bytes(string.concat("tacit.pool-v2.", tag, ".", name)))))
        );
    }

    /// Where CreateX lands `salt` for `deployer` (as DeployPoolV2.predict: the guarded salt, then the CREATE3 proxy's first CREATE).
    function predict(address deployer, bytes32 salt) public pure returns (address) {
        bytes32 guarded = keccak256(abi.encode(deployer, salt));
        address proxy = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(CREATEX), guarded, CREATE3_PROXY_INITCODE_HASH))))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", proxy, hex"01")))));
    }

    function predictGate(address deployer, string memory tag) public pure returns (address) {
        return predict(deployer, saltOf(deployer, tag, "bridge-gate"));
    }

    function predictAncestry(address deployer, string memory tag) public pure returns (address) {
        return predict(deployer, saltOf(deployer, tag, "gate-ancestry"));
    }

    function predictPool(address deployer, string memory tag) public pure returns (address) {
        return predict(deployer, saltOf(deployer, tag, "pool"));
    }

    struct ImmutableRef {
        uint256 length;
        uint256 start;
    }

    /// Whether the code at `at` is this build's contract `name` of source `file`, the bytes of its immutables left out of the comparison.
    function sameCode(address at, string memory file, string memory name) public view returns (bool) {
        bytes memory want = vm.getDeployedCode(string.concat(file, ":", name));
        bytes memory got = at.code;
        if (got.length != want.length) return false;
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/out/", file, "/", name, ".json"));
        string memory refs = ".deployedBytecode.immutableReferences";
        if (vm.keyExistsJson(json, refs)) {
            string[] memory ids = vm.parseJsonKeys(json, refs);
            for (uint256 i; i < ids.length; ++i) {
                ImmutableRef[] memory r = abi.decode(vm.parseJson(json, string.concat(refs, ".", ids[i])), (ImmutableRef[]));
                for (uint256 j; j < r.length; ++j) {
                    for (uint256 k; k < r[j].length; ++k) {
                        got[r[j].start + k] = 0;
                        want[r[j].start + k] = 0;
                    }
                }
            }
        }
        return keccak256(got) == keccak256(want);
    }

    /// Beacon-chain genesis time of the chains the script knows (zero for any other).
    function ethGenesisTimeOf(uint256 id) public pure returns (uint256) {
        if (id == 1) return 1606824023;
        if (id == 11155111) return 1655733600;
        if (id == 17000) return 1695902400;
        if (id == 560048) return 1742213400;
        return 0;
    }

    function isTestChain(uint256 id) public pure returns (bool) {
        return id == 11155111 || id == 17000 || id == 560048 || id == 31337;
    }

    function run() external returns (address gate, Wiring memory w) {
        (address deployer, string memory tag) = deployerAndTag();
        require(address(CREATEX).code.length != 0, "CreateX not on this chain");
        w = wiringFor(deployer, tag);
        gate = predictGate(deployer, tag);
        bytes memory init = _init(w);
        bool fresh = gate.code.length == 0;
        if (fresh) {
            vm.startBroadcast(deployer);
            // The recovery walk is its own small contract (the gate must fit one transaction on a chain that prices code by the byte);
            // stateless, so any gate of this build may share it, and it lands first.
            if (w.ancestry.code.length == 0) {
                CREATEX.deployCreate3(saltOf(deployer, tag, "gate-ancestry"), type(GateAncestry).creationCode);
            }
            if (w.mocks) {
                // The mocks land first; their addresses are the wiring (the init code is rebuilt with them below).
                w.sp1Verifier = address(new MockSP1());
                w.headerRelay = address(new MockGateRelay(MOCK_CHAIN_LENGTH));
                w.anchor = MockGateRelay(w.headerRelay).at(0);
                init = _init(w);
            }
            address got = CREATEX.deployCreate3(saltOf(deployer, tag, "bridge-gate"), init);
            vm.stopBroadcast();
            require(got == gate, "bridge-gate: landed at an address other than predicted");
        } else {
            console2.log("already landed: bridge-gate", gate);
            // A rerun in mock mode cannot rebuild the mocks it used, so it holds the gate to its own recorded wiring only.
            if (w.mocks) {
                w.sp1Verifier = address(BridgeGate(payable(gate)).SP1_VERIFIER());
                w.headerRelay = address(BridgeGate(payable(gate)).HEADER_RELAY());
                w.anchor = BridgeGate(payable(gate)).lastReflectionBlockHash();
            }
        }
        _check(gate, w, fresh);
        _print(gate, w);
    }

    /// The wiring this run is told to build, with every refusal that does not need the chain's state about the gate.
    function wiringFor(address deployer, string memory tag) public view returns (Wiring memory w) {
        w.deployer = deployer;
        w.mocks = envFlag("GATE_MOCKS", false);
        require(!w.mocks || isTestChain(block.chainid), "GATE_MOCKS is for test chains only (it accepts every proof)");

        w.ancestry = predictAncestry(deployer, tag);
        w.pool = envAddr("GATE_POOL", predictPool(deployer, tag));
        require(w.pool.code.length != 0, "the pool is not on this chain (deploy pool v2 first, or set GATE_POOL)");
        require(ShieldedPoolV2(w.pool).assetOfToken(address(0)) != 0, "the pool does not list ETH: not a pool v2");

        uint256 known = ethGenesisTimeOf(block.chainid);
        // a mock gate on an unlisted test chain (anvil) takes mainnet's: its proofs are not read
        w.ethGenesisTime = envNum("GATE_ETH_GENESIS_TIME", known != 0 ? known : (w.mocks ? ethGenesisTimeOf(1) : 0));
        require(known == 0 || w.ethGenesisTime == known, "GATE_ETH_GENESIS_TIME is not this chain's beacon genesis time");
        require(w.ethGenesisTime != 0 && w.ethGenesisTime <= block.timestamp, "GATE_ETH_GENESIS_TIME must be set, and not later than now");

        bool live = !isTestChain(block.chainid);
        w.confirmations = envNum("GATE_CONFIRMATIONS", live ? LIVE_DEFAULT_CONFIRMATIONS : 6);
        require(w.confirmations != 0 && w.confirmations <= 144, "GATE_CONFIRMATIONS must be 1..144");
        require(!live || w.confirmations >= LIVE_MIN_CONFIRMATIONS, "GATE_CONFIRMATIONS is below the floor for a live chain (12)");

        if (w.mocks) {
            // the mocks are landed by run(); these placeholders only keep the argument shape and are replaced there
            w.relayVKey = MOCK_RELAY_VKEY;
            w.mintVKey = MOCK_MINT_VKEY;
            w.digest = MOCK_GENESIS_DIGEST;
            w.sp1Verifier = address(1);
            w.headerRelay = address(1);
            w.anchor = bytes32(uint256(1));
            return w;
        }

        // The Ethereum-reflection guest reads Ethereum MAINNET's beacon chain only (MAINNET_PINS: genesis validators root and fork
        // schedule are constants of the guest), so a gate anywhere else can never take a first attestation, and until one lands it
        // keeps accepting cross-outs it can never reflect. A real gate is mainnet's; other chains are mock-only (above).
        require(realGateChainIsReadable(), "a real gate is only for Ethereum mainnet: the Ethereum-reflection guest reads no other chain");
        w.sp1Verifier = _pinned("GATE_SP1_VERIFIER", sp1VerifierPin());
        w.relayVKey = _pinnedKey("GATE_RELAY_VKEY", relayVKeyPin());
        w.mintVKey = _pinnedKey("GATE_MINT_VKEY", mintVKeyPin());
        require(w.sp1Verifier.code.length != 0, "the pinned SP1 verifier has no code on this chain");
        _checkVerifier(w.sp1Verifier, w.relayVKey, w.mintVKey);

        w.headerRelay = envAddr("GATE_HEADER_RELAY", address(0));
        require(w.headerRelay.code.length != 0, "GATE_HEADER_RELAY has no code");
        w.anchor = envWord("GATE_GENESIS_ANCHOR", bytes32(0));
        w.digest = envWord("GATE_GENESIS_DIGEST", bytes32(0));
        require(w.anchor != 0 && w.digest != 0, "GATE_GENESIS_ANCHOR and GATE_GENESIS_DIGEST must be set");
        // the lane resumes from a block the relay already holds
        require(IGateRelay(w.headerRelay).blockHeight(w.anchor) != 0, "the header relay does not know GATE_GENESIS_ANCHOR");
        _checkAnchor(IGateRelay(w.headerRelay), w.anchor, w.confirmations);
        require(
            w.digest == genesisDigestAt(IGateRelay(w.headerRelay).blockHeight(w.anchor)),
            "GATE_GENESIS_DIGEST is not the genesis digest at the height of GATE_GENESIS_ANCHOR"
        );
    }

    /// GateScan::genesis_at(height).digest() as the Rust guests compute it.
    function genesisDigestAt(uint256 height) public pure returns (bytes32) {
        return keccak256(bytes.concat(GENESIS_HEAD, bytes32(height), GENESIS_TAIL));
    }

    /// The anchor is on the relay's canonical chain: the relay's tip walked back `confirmations` is the matured anchor, and the anchor is it
    /// or one of its ancestors at most MAX_ANCHOR_DEPTH below (exactly the blocks the gate's own first attestation can reach). The walk
    /// follows parents from the matured anchor and meets the anchor at the height it claims, so a block the relay stored on a side branch
    /// (it keeps their heights too) is refused.
    function _checkAnchor(IGateRelay rel, bytes32 anchor, uint256 confirmations) internal view {
        bytes32 matured = rel.tip();
        for (uint256 i; i < confirmations; ++i) {
            require(matured != 0, "the header relay is shorter than GATE_CONFIRMATIONS");
            matured = rel.blockParent(matured);
        }
        require(matured != 0, "the header relay is shorter than GATE_CONFIRMATIONS");
        uint256 hMatured = rel.blockHeight(matured);
        uint256 hAnchor = rel.blockHeight(anchor);
        require(hAnchor <= hMatured, "GATE_GENESIS_ANCHOR is not buried by GATE_CONFIRMATIONS on the relay's canonical chain");
        require(hMatured - hAnchor <= MAX_ANCHOR_DEPTH, "GATE_GENESIS_ANCHOR is more than 2016 blocks below the matured anchor");
        bytes32 walk = matured;
        for (uint256 i; i < hMatured - hAnchor; ++i) {
            walk = rel.blockParent(walk);
            require(walk != 0, "GATE_GENESIS_ANCHOR is not on the relay's canonical chain");
        }
        require(walk == anchor, "GATE_GENESIS_ANCHOR is not on the relay's canonical chain");
    }

    /// The SP1 verifier is a verifier, and one the gate can rely on to stay what it is.
    function _checkVerifier(address verifier, bytes32 relayVKey, bytes32 mintVKey) internal view {
        // Both smoke proofs are pinned before the verifier is asked anything.
        _requireSmokePin(relaySmokePublicValues(), relaySmokeProof(), "relay");
        _requireSmokePin(mintSmokePublicValues(), mintSmokeProof(), "mint");
        // A verifier that accepts an empty proof accepts anything (the test mock does): refuse it. A real one reverts.
        try IGateSP1Verifier(verifier).verifyProof(relayVKey, "", "") {
            revert("the SP1 verifier accepted an empty proof");
        } catch {}
        // The Succinct SP1VerifierGateway is Ownable: its owner can add or freeze routes, so the gate's proofs would depend on a key.
        (bool ok, bytes memory ret) = verifier.staticcall(abi.encodeWithSignature("owner()"));
        require(!(ok && ret.length >= 32 && abi.decode(ret, (address)) != address(0)), "the SP1 verifier has an owner: pin a concrete, immutable verifier, not a gateway");
        require(uint256(vm.load(verifier, ERC1967_IMPLEMENTATION_SLOT)) == 0, "the SP1 verifier is an upgradeable proxy");
        // A real proof per key: the verifier, the key and the public-values encoding must agree, or the immutable gate could never verify anything.
        _smoke(verifier, relayVKey, relaySmokePublicValues(), relaySmokeProof(), "relay");
        _smoke(verifier, mintVKey, mintSmokePublicValues(), mintSmokeProof(), "mint");
    }

    function _requireSmokePin(bytes memory pv, bytes memory proof, string memory which) internal pure {
        require(pv.length != 0 && proof.length != 0, string.concat("no value is pinned in this script yet for the ", which, " smoke proof"));
    }

    /// The pinned (public values, proof) verify under `vkey`, and the same with one byte of the proof, and separately of the public values, flipped do not.
    function _smoke(address verifier, bytes32 vkey, bytes memory pv, bytes memory proof, string memory which) internal view {
        try IGateSP1Verifier(verifier).verifyProof(vkey, pv, proof) {}
        catch {
            revert(string.concat("the SP1 verifier refused the pinned ", which, " smoke proof"));
        }
        bytes memory badProof = bytes.concat(proof);
        badProof[badProof.length - 1] ^= 0x01;
        try IGateSP1Verifier(verifier).verifyProof(vkey, pv, badProof) {
            revert(string.concat("the SP1 verifier accepted a tampered ", which, " proof"));
        } catch {}
        bytes memory badPv = bytes.concat(pv);
        badPv[badPv.length - 1] ^= 0x01;
        try IGateSP1Verifier(verifier).verifyProof(vkey, badPv, proof) {
            revert(string.concat("the SP1 verifier accepted tampered ", which, " public values"));
        } catch {}
    }

    /// An address that is pinned in this script; an env var may only repeat the pin, and a deploy refuses while the pin is zero.
    function _pinned(string memory name, address pin) internal view returns (address) {
        require(pin != address(0), string.concat("no value is pinned in this script yet for ", name));
        address said = envAddr(name, address(0));
        require(said == address(0) || said == pin, string.concat(name, " is not the pin in the script"));
        return pin;
    }

    function _pinnedKey(string memory name, bytes32 pin) internal view returns (bytes32) {
        require(pin != bytes32(0), string.concat("no value is pinned in this script yet for ", name));
        bytes32 said = envWord(name, bytes32(0));
        require(said == bytes32(0) || said == pin, string.concat(name, " is not the pin in the script"));
        return pin;
    }

    function _init(Wiring memory w) internal pure returns (bytes memory) {
        return abi.encodePacked(
            type(BridgeGate).creationCode,
            abi.encode(
                ShieldedPoolV2(w.pool),
                IGateSP1Verifier(w.sp1Verifier),
                w.relayVKey,
                w.mintVKey,
                IGateRelay(w.headerRelay),
                w.confirmations,
                w.anchor,
                w.digest,
                w.ethGenesisTime,
                IGateAncestry(w.ancestry)
            )
        );
    }

    /// The landed gate is this build's code, wired exactly as asked. Reverts on any difference.
    function _check(address gate, Wiring memory w, bool fresh) internal view {
        require(gate.code.length != 0, "the gate is not on chain");
        require(sameCode(gate, "BridgeGate.sol", "BridgeGate"), "gate code is not this build's BridgeGate");
        BridgeGate g = BridgeGate(payable(gate));
        require(sameCode(w.ancestry, "GateAncestry.sol", "GateAncestry"), "gate-ancestry code is not this build's GateAncestry");
        require(address(g.ANCESTRY()) == w.ancestry, "gate ANCESTRY");
        require(address(g.POOL()) == w.pool, "gate POOL");
        require(address(g.SP1_VERIFIER()) == w.sp1Verifier, "gate SP1_VERIFIER");
        require(g.RELAY_VKEY() == w.relayVKey, "gate RELAY_VKEY");
        require(g.MINT_VKEY() == w.mintVKey, "gate MINT_VKEY");
        require(address(g.HEADER_RELAY()) == w.headerRelay, "gate HEADER_RELAY");
        require(g.REFLECTION_CONFIRMATIONS() == w.confirmations, "gate REFLECTION_CONFIRMATIONS");
        require(g.CHAIN_BINDING() == keccak256(abi.encodePacked(block.chainid, gate)), "gate CHAIN_BINDING");
        require(g.ETH_GENESIS_TIME() == w.ethGenesisTime, "gate ETH_GENESIS_TIME");
        // The genesis is storage, not an immutable: a gate this run just landed must stand at it. A gate found already landed may have
        // attested since, so it is judged by its code and immutables only (its genesis is in the deploy transaction's arguments).
        if (fresh) {
            require(g.lastReflectionBlockHash() == w.anchor, "gate genesis anchor");
            require(g.knownReflectionDigest() == w.digest, "gate genesis digest");
        }
        require(ShieldedPoolV2(w.pool).assetOfToken(address(0)) != 0, "the pool does not list ETH");
    }

    function _print(address gate, Wiring memory w) internal view {
        console2.log("chain", block.chainid);
        console2.log("deployer", w.deployer);
        console2.log("pool", w.pool);
        console2.log("bridge gate", gate);
        console2.log("gate ancestry", w.ancestry);
        console2.log("sp1 verifier", w.sp1Verifier);
        console2.log("header relay", w.headerRelay);
        console2.log("confirmations", w.confirmations);
        console2.log("eth genesis time", w.ethGenesisTime);
        console2.log("genesis anchor");
        console2.logBytes32(w.anchor);
        console2.log("genesis digest");
        console2.logBytes32(w.digest);
        console2.log("relay vkey");
        console2.logBytes32(w.relayVKey);
        console2.log("mint vkey");
        console2.logBytes32(w.mintVKey);
        if (w.mocks) {
            console2.log("MOCK MODE: the SP1 verifier accepts every proof and the relay is a fixed chain. This gate proves nothing about Bitcoin.");
        }
        console2.log("deployBlock (the block this ran against)", block.number);
    }
}
