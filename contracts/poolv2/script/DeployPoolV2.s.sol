// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {Poseidon2H2, Poseidon2H3, Poseidon2Climb} from "../src/Poseidon2Parts.sol";
import {SwapEscrow} from "../src/SwapEscrow.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {ShieldBox, ShieldBoxes} from "../src/ShieldBox.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {V2DepositRouter, ITacitBlocksV2} from "../src/V2DepositRouter.sol";
import {TransactVerifierDEV} from "../test/TransactVerifierDEV.sol";

interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
}

/// @notice Deploys pool v2: the Poseidon2 hasher, the transact verifier, the pool (ETH = v1's tETH id, and txBTC = asset 5 when a PraxisPool
///         is named), SwapEscrow, SwapShieldRouter, ShieldBoxes, the PraxisAdapter for that PraxisPool, and V2DepositRouter when the chain
///         has TacitBlocksV2. Every contract lands through CreateX's CREATE3 on a salt permissioned to the deployer (bytes 0..19 = the
///         deployer, byte 20 = 0x00), so only the deployer can land these addresses, and it lands the same ones on every chain whatever the
///         bytecode or arguments. Nothing here has an owner: ETH, and txBTC when a PraxisPool is given, are fixed by this deploy (any other plain ERC-20 is listed by anyone with `register`) and there is no deposit cap (design D2).
///
///         The verifier is the ceremony's, pinned by its init code hash (POOL_V2_VERIFIER_INITCODE_HASH; artifact POOL_V2_VERIFIER_ARTIFACT,
///         default TransactVerifier.sol:TransactVerifier), or on a test network the development key's (POOL_V2_DEV_VERIFIER=true:
///         test/TransactVerifierDEV.sol, whose toxic waste is known, so its proofs prove nothing): only on the test chains TEST_CHAINS
///         names (the suite lands at the same addresses on every chain, so any other chain is treated as one that holds value).
///
///         A dry run needs no key: it simulates from POOL_V2_DEPLOYER.
///           POOL_V2_DEPLOYER=0x… POOL_V2_DEV_VERIFIER=true forge script script/DeployPoolV2.s.sol --fork-url $SEPOLIA_RPC
///         The deploy adds --broadcast and the deployer's key (--private-key, or --account for a keystore).
///
///         Env, all optional but the deployer: POOL_V2_PRAXIS (a PraxisPool; Sepolia's by default, none elsewhere), POOL_V2_TACITBLOCKS
///         (the TacitBlocksV2 the router deposits into; no default, and on mainnet it must be set: an address, or 0x0 for a pool without
///         the router), POOL_V2_SALT_TAG (a word in every salt, to land a second suite from the same deployer; default "v1").
///
///         A rerun after a partial deploy finds what an earlier run landed: every contract of the suite is then held to this build's code
///         (sameCode: the runtime code with the compiler's immutables left out) and its wiring, so a contract changed between the two runs
///         fails the run instead of standing at the address the wallet uses (the fix is a new tag).
contract DeployPoolV2 is Script {
    ICreateX internal constant CREATEX = ICreateX(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);
    /// The ceremony verifier's init code hash, committed here once the phase-2 key is final, so the pin is part of the reviewed source and not
    /// something the person deploying types in. Zero until then: a deploy that is not on the development verifier refuses to run.
    /// (An env var may only repeat it: POOL_V2_VERIFIER_INITCODE_HASH must equal it when set.)
    bytes32 internal constant CEREMONY_VERIFIER_INITCODE_HASH = bytes32(0);

    /// Where the pin is read from (virtual so a test can stand in a verifier of its own).
    function ceremonyVerifierHash() public view virtual returns (bytes32) {
        return CEREMONY_VERIFIER_INITCODE_HASH;
    }

    bytes32 internal constant CREATE3_PROXY_INITCODE_HASH = 0x21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f;

    address internal constant SEPOLIA_PRAXIS = 0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2;

    uint256 internal constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    /// The ops multisig (contracts/deployments/1.json engineAdmin): the only SwapEscrow admin allowed on mainnet.
    address internal constant MAINNET_OPS = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;
    uint256 internal constant TXBTC = 5;
    uint256 internal constant UNIT = 1e10;

    struct Suite {
        address deployer;
        address hasher; // the address the pool holds; it forwards to the three parts below (each under one Sepolia transaction's code)
        address hasherH2;
        address hasherH3;
        address hasherClimb;
        address verifier;
        address pool;
        address escrow;
        address escrowAdmin; // the SwapEscrow's token-allowlist admin (the ops wallet on mainnet)
        address swapRouter;
        address boxes;
        address adapter;
        address v2Router;
        address praxis;
        address tacitBlocks;
    }

    /// The salt of one contract of the suite: permissioned to `deployer`, no chain id in it.
    function saltOf(address deployer, string memory tag, string memory name) public pure returns (bytes32) {
        return bytes32(
            abi.encodePacked(deployer, bytes1(0), bytes11(keccak256(bytes(string.concat("tacit.pool-v2.", tag, ".", name)))))
        );
    }

    /// Where CreateX lands `salt` for `deployer` (its guard: keccak256(abi.encode(deployer, salt)) for a permissioned salt without
    /// the cross-chain flag; then the CREATE3 proxy at that salt, whose first CREATE is the contract).
    function predict(address deployer, bytes32 salt) public pure returns (address) {
        bytes32 guarded = keccak256(abi.encode(deployer, salt));
        address proxy = address(
            uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(CREATEX), guarded, CREATE3_PROXY_INITCODE_HASH))))
        );
        return address(uint160(uint256(keccak256(abi.encodePacked(hex"d694", proxy, hex"01")))));
    }

    function plan(address deployer, string memory tag) public view returns (Suite memory s) {
        s.deployer = deployer;
        s.hasher = predict(deployer, saltOf(deployer, tag, "hasher"));
        s.hasherH2 = predict(deployer, saltOf(deployer, tag, "hasher-h2"));
        s.hasherH3 = predict(deployer, saltOf(deployer, tag, "hasher-h3"));
        s.hasherClimb = predict(deployer, saltOf(deployer, tag, "hasher-climb"));
        s.verifier = predict(deployer, saltOf(deployer, tag, "verifier"));
        s.pool = predict(deployer, saltOf(deployer, tag, "pool"));
        s.escrow = predict(deployer, saltOf(deployer, tag, "escrow"));
        s.swapRouter = predict(deployer, saltOf(deployer, tag, "swap-router"));
        s.boxes = predict(deployer, saltOf(deployer, tag, "boxes"));
        s.praxis = vm.envOr("POOL_V2_PRAXIS", block.chainid == 11155111 ? SEPOLIA_PRAXIS : address(0));
        s.tacitBlocks = v2Of(vm.envExists("POOL_V2_TACITBLOCKS"), vm.envOr("POOL_V2_TACITBLOCKS", address(0)), block.chainid);
        if (s.praxis != address(0)) s.adapter = predict(deployer, saltOf(deployer, tag, "praxis-adapter"));
        if (s.tacitBlocks != address(0)) s.v2Router = predict(deployer, saltOf(deployer, tag, "v2-router"));
    }

    /// The V2 the router deposits into. There is no default: V2 alpha's address was one, and a redeploy of V2 would have left a new
    /// router wired to alpha without a word. On mainnet the variable must be set (an address, or 0x0 for a pool with no router);
    /// elsewhere leaving it out means no router.
    function v2Of(bool isSet, address v, uint256 chainId) public pure returns (address) {
        if (chainId == 1) {
            require(isSet, "on mainnet, set POOL_V2_TACITBLOCKS (the V2 to deposit into, or 0x0 for no router)");
        }
        return v;
    }

    function run() external returns (Suite memory s) {
        address deployer = vm.envAddress("POOL_V2_DEPLOYER");
        string memory tag = vm.envOr("POOL_V2_SALT_TAG", string("v1"));
        s = plan(deployer, tag);
        // The escrow's allowlist admin: set on purpose, never defaulted. On mainnet it must be the ops multisig.
        s.escrowAdmin = vm.envAddress("POOL_V2_ESCROW_ADMIN");
        require(s.escrowAdmin != address(0), "POOL_V2_ESCROW_ADMIN is 0");
        require(block.chainid != 1 || s.escrowAdmin == MAINNET_OPS, "mainnet: POOL_V2_ESCROW_ADMIN must be the ops multisig");
        require(address(CREATEX).code.length != 0, "CreateX not on this chain");
        // The pool is immutable and `register` is open: a pool deployed without txBTC lets a stranger list the real txBTC token
        // under a derived id, and id 5 (the one the wallet, the adapter and V2's numbering assume) can then never exist. So leaving the
        // PraxisPool out has to be said out loud.
        require(
            s.praxis != address(0) || vm.envOr("POOL_V2_NO_PRAXIS", false),
            "set POOL_V2_PRAXIS (the PraxisPool, so txBTC is asset 5), or POOL_V2_NO_PRAXIS=true for a pool without txBTC"
        );
        if (s.praxis != address(0)) require(s.praxis.code.length != 0, "POOL_V2_PRAXIS has no code");
        if (s.tacitBlocks != address(0)) require(s.tacitBlocks.code.length != 0, "POOL_V2_TACITBLOCKS has no code");

        bytes memory verifierInit;
        bytes memory verifierRuntime;
        if (vm.envOr("POOL_V2_DEV_VERIFIER", false)) {
            require(isTestChain(block.chainid), "the development verifier is for test networks only");
            verifierInit = type(TransactVerifierDEV).creationCode;
            verifierRuntime = type(TransactVerifierDEV).runtimeCode;
        } else {
            string memory artifact = vm.envOr("POOL_V2_VERIFIER_ARTIFACT", string("TransactVerifier.sol:TransactVerifier"));
            verifierInit = vm.getCode(artifact);
            require(keccak256(verifierInit) != keccak256(type(TransactVerifierDEV).creationCode), "the development verifier is for test networks only");
            verifierRuntime = vm.getDeployedCode(artifact);
            checkPin(verifierInit);
        }

        ShieldedPoolV2.AssetConfig[] memory assets = new ShieldedPoolV2.AssetConfig[](s.praxis == address(0) ? 1 : 2);
        assets[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        if (s.praxis != address(0)) {
            IPraxisPool p = IPraxisPool(s.praxis);
            require(p.UNIT_SCALE() == UNIT, "the PraxisPool's unit is not 1e10");
            assets[1] = ShieldedPoolV2.AssetConfig(TXBTC, p.token(), UNIT);
        }

        vm.startBroadcast(deployer);
        _land(s.hasherH2, deployer, tag, "hasher-h2", type(Poseidon2H2).creationCode);
        _land(s.hasherH3, deployer, tag, "hasher-h3", type(Poseidon2H3).creationCode);
        _land(s.hasherClimb, deployer, tag, "hasher-climb", type(Poseidon2Climb).creationCode);
        _land(
            s.hasher,
            deployer,
            tag,
            "hasher",
            abi.encodePacked(type(Poseidon2Hasher).creationCode, abi.encode(s.hasherH2, s.hasherH3, s.hasherClimb))
        );
        _land(s.verifier, deployer, tag, "verifier", verifierInit);
        _land(
            s.pool,
            deployer,
            tag,
            "pool",
            abi.encodePacked(type(ShieldedPoolV2).creationCode, abi.encode(s.verifier, s.hasher, assets))
        );
        _land(s.escrow, deployer, tag, "escrow", abi.encodePacked(type(SwapEscrow).creationCode, abi.encode(s.pool, s.escrowAdmin)));
        _land(s.swapRouter, deployer, tag, "swap-router", abi.encodePacked(type(SwapShieldRouter).creationCode, abi.encode(s.pool)));
        _land(s.boxes, deployer, tag, "boxes", abi.encodePacked(type(ShieldBoxes).creationCode, abi.encode(s.pool)));
        if (s.adapter != address(0)) {
            _land(
                s.adapter,
                deployer,
                tag,
                "praxis-adapter",
                abi.encodePacked(type(PraxisAdapter).creationCode, abi.encode(s.pool, s.praxis, TXBTC))
            );
        }
        if (s.v2Router != address(0)) {
            _land(s.v2Router, deployer, tag, "v2-router", abi.encodePacked(type(V2DepositRouter).creationCode, abi.encode(s.pool, s.tacitBlocks)));
        }
        vm.stopBroadcast();

        _check(s, verifierRuntime, assets);
        _print(s, assets);
    }

    /// @notice The ceremony verifier's init code must be the one pinned in this script (and the env var, when set, must say the same).
    function checkPin(bytes memory verifierInit) public view {
        bytes32 pin = ceremonyVerifierHash();
        require(pin != bytes32(0), "no ceremony verifier is pinned in this script yet (CEREMONY_VERIFIER_INITCODE_HASH)");
        require(keccak256(verifierInit) == pin, "verifier is not the pinned ceremony verifier");
        bytes32 said = vm.envOr("POOL_V2_VERIFIER_INITCODE_HASH", bytes32(0));
        require(said == bytes32(0) || said == pin, "POOL_V2_VERIFIER_INITCODE_HASH is not the pin in the script");
    }

    /// @notice The chains a development verifier may land on: Sepolia, Holesky, Hoodi and a local anvil.
    function isTestChain(uint256 id) public pure returns (bool) {
        return id == 11155111 || id == 17000 || id == 560048 || id == 31337;
    }

    /// Lands `init` at `want` unless something is there already (a rerun after a partial deploy), which _check then holds to the suite.
    function _land(address want, address deployer, string memory tag, string memory name, bytes memory init) internal {
        if (want.code.length != 0) {
            console2.log("already landed:", name, want);
            return;
        }
        address got = CREATEX.deployCreate3(saltOf(deployer, tag, name), init);
        require(got == want, string.concat(name, ": landed at an address other than predicted"));
    }

    struct ImmutableRef {
        uint256 length;
        uint256 start;
    }

    /// @notice Whether the code at `at` is this build's contract `name` of source `file` (as out/<file>/<name>.json has it), the bytes
    ///         of its immutables (the compiler's immutableReferences) left out of the comparison.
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

    function _check(Suite memory s, bytes memory verifierRuntime, ShieldedPoolV2.AssetConfig[] memory assets) internal view {
        // every contract of the suite is this build's code (a rerun after a partial deploy finds what an earlier run landed, and this
        // holds it to the suite): the hasher parts and the verifier exactly (they have no immutables), the rest with their immutables left out
        require(keccak256(s.hasherH2.code) == keccak256(type(Poseidon2H2).runtimeCode), "hasher h2 code");
        require(keccak256(s.hasherH3.code) == keccak256(type(Poseidon2H3).runtimeCode), "hasher h3 code");
        require(keccak256(s.hasherClimb.code) == keccak256(type(Poseidon2Climb).runtimeCode), "hasher climb code");
        require(sameCode(s.hasher, "Poseidon2Hasher.sol", "Poseidon2Hasher"), "hasher code");
        Poseidon2Hasher h = Poseidon2Hasher(s.hasher);
        require(
            address(h.PART_H2()) == s.hasherH2 && address(h.PART_H3()) == s.hasherH3 && address(h.PART_CLIMB()) == s.hasherClimb,
            "hasher wiring"
        );
        require(keccak256(s.verifier.code) == keccak256(verifierRuntime), "verifier code");
        smoke(s.verifier);
        require(sameCode(s.pool, "ShieldedPoolV2.sol", "ShieldedPoolV2"), "pool code");
        require(sameCode(s.escrow, "SwapEscrow.sol", "SwapEscrow"), "escrow code");
        require(sameCode(s.swapRouter, "SwapShieldRouter.sol", "SwapShieldRouter"), "swap router code");
        require(sameCode(s.boxes, "ShieldBox.sol", "ShieldBoxes"), "boxes code");
        require(sameCode(ShieldBoxes(payable(s.boxes)).boxCode(), "ShieldBox.sol", "ShieldBox"), "box code");
        // sameCode leaves immutables out, so what a landed ShieldBoxes was built with is read back here: the box code's factory is this
        // ShieldBoxes (else its boxes could never be moved by it, or by whoever the factory is), and boxOf's hash is the hash of the init code
        // boxes deploys with (else it names addresses boxes can never deploy to)
        require(ShieldBox(payable(ShieldBoxes(payable(s.boxes)).boxCode())).factory() == s.boxes, "box factory");
        require(ShieldBoxes(payable(s.boxes)).boxInitCodeHash() == keccak256(ShieldBoxes(payable(s.boxes)).boxInitCode()), "box init code hash");
        if (s.adapter != address(0)) require(sameCode(s.adapter, "PraxisAdapter.sol", "PraxisAdapter"), "adapter code");
        if (s.v2Router != address(0)) require(sameCode(s.v2Router, "V2DepositRouter.sol", "V2DepositRouter"), "v2 router code");
        ShieldedPoolV2 pool = ShieldedPoolV2(s.pool);
        require(address(pool.verifier()) == s.verifier && address(pool.hasher()) == s.hasher, "pool wiring");
        // the core assets are the first ids, in order; anyone may have listed more tokens since (register), so only a floor is checked
        // (read by position: the whole list is unbounded)
        require(pool.assetCount() >= assets.length, "pool assets");
        for (uint256 i; i < assets.length; ++i) {
            uint256 id = pool.assetAt(i);
            require(id == assets[i].id && pool.tokenOf(id) == assets[i].token && pool.unitOf(id) == assets[i].unit, "pool asset");
            require(pool.assetOfToken(assets[i].token) == assets[i].id, "pool asset token");
        }
        require(address(SwapEscrow(payable(s.escrow)).pool()) == s.pool, "escrow wiring");
        // (the admin is not pinned here: it may legitimately have been handed over since the deploy)
        require(SwapEscrow(payable(s.escrow)).admin() != address(0), "escrow admin");
        require(address(SwapShieldRouter(payable(s.swapRouter)).pool()) == s.pool, "swap router wiring");
        require(address(ShieldBoxes(payable(s.boxes)).pool()) == s.pool, "boxes wiring");
        if (s.adapter != address(0)) {
            PraxisAdapter a = PraxisAdapter(s.adapter);
            require(address(a.pool()) == s.pool && address(a.praxis()) == s.praxis && a.asset() == TXBTC, "adapter wiring");
            IPraxisPool p = IPraxisPool(s.praxis);
            require(a.token() == p.token() && a.size() == p.size() && a.amount() == uint256(p.size()) * p.UNIT_SCALE(), "adapter immutables");
        }
        if (s.v2Router != address(0)) {
            V2DepositRouter r = V2DepositRouter(payable(s.v2Router));
            require(address(r.pool()) == s.pool && address(r.v2()) == s.tacitBlocks, "v2 router wiring");
            require(r.POOL_ETH() == ETH, "v2 router eth");
            require(r.unit() == ITacitBlocksV2(s.tacitBlocks).UNIT(), "v2 router unit");
        }
    }

    /// The verifier can verify, on this chain: the EIP-2537 precompiles answer, it refuses garbage without reverting, and a real proof made with
    /// the key it was built from passes. Matching code hashes say nothing about a wrong circuit, a wrong curve or a chain without the
    /// precompiles, and the pool is immutable: a verifier that can never accept leaves a pool that takes deposits and never pays out.
    /// The proof is a JSON file {proof, pub[8]} (POOL_V2_SMOKE_PROOF, default smoke/transact-proof.json); a test chain may leave it out,
    /// every other chain must have it.
    function smoke(address verifier) public view {
        smokeAt(verifier, vm.envOr("POOL_V2_SMOKE_PROOF", string("smoke/transact-proof.json")));
    }

    /// `smoke` with the proof's path given, so a test does not have to set a process-wide variable that tests running in parallel would share.
    function smokeAt(address verifier, string memory path) public view {
        (bool ok, bytes memory r) = address(0x0b).staticcall(new bytes(256)); // G1ADD of two points at infinity
        require(ok && r.length == 128, "this chain has no EIP-2537 precompiles");
        uint256[8] memory zero;
        require(!IPoolV2Verifier(verifier).verifyProof(new bytes(512), zero), "verifier accepts an empty proof");
        if (!vm.exists(path)) {
            require(isTestChain(block.chainid), "no smoke proof (POOL_V2_SMOKE_PROOF): a real proof made with this verifier's key is required");
            return;
        }
        string memory json = vm.readFile(path);
        bytes memory proof = vm.parseJsonBytes(json, ".proof");
        uint256[] memory p = vm.parseJsonUintArray(json, ".pub");
        require(p.length == 8, "smoke proof: pub must have 8 inputs");
        uint256[8] memory pub;
        for (uint256 i; i < 8; ++i) pub[i] = p[i];
        require(IPoolV2Verifier(verifier).verifyProof(proof, pub), "the verifier rejects its own smoke proof");
    }

    function _print(Suite memory s, ShieldedPoolV2.AssetConfig[] memory assets) internal view {
        console2.log("chain", block.chainid);
        console2.log("deployer", s.deployer);
        console2.log("hasher", s.hasher);
        console2.log("hasher h2 part", s.hasherH2);
        console2.log("hasher h3 part", s.hasherH3);
        console2.log("hasher climb part", s.hasherClimb);
        console2.log("verifier", s.verifier);
        console2.log("pool", s.pool);
        console2.log("escrow", s.escrow);
        console2.log("escrow admin (initial)", s.escrowAdmin);
        console2.log("swapRouter", s.swapRouter);
        console2.log("boxes", s.boxes);
        console2.log("adapter", s.adapter);
        console2.log("v2Router", s.v2Router);
        for (uint256 i; i < assets.length; ++i) {
            ShieldedPoolV2.AssetConfig memory a = assets[i];
            console2.log("asset", a.id, "token", a.token);
        }
        console2.log("deployBlock (the block this ran against; the pool's first log is at or after it)", block.number);
    }
}
