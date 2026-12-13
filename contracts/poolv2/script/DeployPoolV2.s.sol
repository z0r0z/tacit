// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {SwapEscrow} from "../src/SwapEscrow.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {ShieldBoxes} from "../src/ShieldBox.sol";
import {PraxisAdapter, IPraxisPool} from "../src/PraxisAdapter.sol";
import {V2DepositRouter, ITacitBlocksV2} from "../src/V2DepositRouter.sol";
import {TransactVerifierDEV} from "../test/TransactVerifierDEV.sol";

interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
}

/// @notice Deploys pool v2: the Poseidon2 hasher, the transact verifier, the pool (ETH = asset 1, and txBTC = asset 5 when a PraxisPool
///         is named), SwapEscrow, SwapShieldRouter, ShieldBoxes, the PraxisAdapter for that PraxisPool, and V2DepositRouter when the chain
///         has TacitBlocksV2. Every contract lands through CreateX's CREATE3 on a salt permissioned to the deployer (bytes 0..19 = the
///         deployer, byte 20 = 0x00), so only the deployer can land these addresses, and it lands the same ones on every chain whatever the
///         bytecode or arguments. Nothing here has an owner: the pool's assets and caps are fixed by this deploy (design D2).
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
///         txBTC's cap is a fixed ramp (TXBTC_CAP_*, z 12-12): 1 BTC at deploy, 1 BTC more every 30 days, 25 BTC at most (reached 720
///         days after deploy). The pool keeps it for good; nothing can change it. A test network may take a flat cap instead.
///
///         Env, all optional but the deployer: POOL_V2_PRAXIS (a PraxisPool; Sepolia's by default, none elsewhere), POOL_V2_TACITBLOCKS
///         (the TacitBlocksV2 the router deposits into; no default, and on mainnet it must be set: an address, or 0x0 for a pool without
///         the router), POOL_V2_ETH_CAP (a flat cap in units of 1e10 wei, at most 1e12 = 10,000 ETH; default 10
///         ETH; on mainnet another value is taken only when POOL_V2_ETH_CAP_CONFIRM repeats it), POOL_V2_TXBTC_CAP
///         (a flat txBTC cap in sats instead of the ramp, test networks only; the Sepolia preview, tag dev1, was landed with 50000000, so
///         a rerun of it sets that), POOL_V2_SALT_TAG (a word in every salt, to land a second suite from the same deployer; default "v1").
///
///         A rerun after a partial deploy finds what an earlier run landed: every contract of the suite is then held to this build's code
///         (sameCode: the runtime code with the compiler's immutables left out) and its wiring, so a contract changed between the two runs
///         fails the run instead of standing at the address the wallet uses (the fix is a new tag). Every cap is printed.
contract DeployPoolV2 is Script {
    ICreateX internal constant CREATEX = ICreateX(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);
    bytes32 internal constant CREATE3_PROXY_INITCODE_HASH = 0x21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f;

    address internal constant SEPOLIA_PRAXIS = 0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2;

    uint256 internal constant ETH = 1;
    uint256 internal constant TXBTC = 5;
    uint256 internal constant UNIT = 1e10;

    // ETH's cap, in units of 1e10 wei: 10 ETH unless set, at most 10,000 ETH (a wei amount typed by mistake is far past it)
    uint64 public constant ETH_CAP_DEFAULT = uint64(10 ether / UNIT);
    uint256 public constant ETH_CAP_MOST = 1e12;

    // txBTC's cap in sats (one unit is one sat): cap0 at deploy, plus CAP_STEP every CAP_PERIOD, up to CAP_MAX (design 8.2)
    uint64 public constant TXBTC_CAP0 = 1e8;
    uint64 public constant TXBTC_CAP_STEP = 1e8;
    uint64 public constant TXBTC_CAP_PERIOD = 30 days;
    uint64 public constant TXBTC_CAP_MAX = 25e8;

    struct Suite {
        address deployer;
        address hasher;
        address verifier;
        address pool;
        address escrow;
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
        require(address(CREATEX).code.length != 0, "CreateX not on this chain");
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
            verifierRuntime = vm.getDeployedCode(artifact);
            require(keccak256(verifierInit) == vm.envBytes32("POOL_V2_VERIFIER_INITCODE_HASH"), "verifier is not the pinned ceremony verifier");
        }

        ShieldedPoolV2.AssetConfig[] memory assets = new ShieldedPoolV2.AssetConfig[](s.praxis == address(0) ? 1 : 2);
        uint64 ethCap = ethCapOf(vm.envOr("POOL_V2_ETH_CAP", uint256(ETH_CAP_DEFAULT)), vm.envOr("POOL_V2_ETH_CAP_CONFIRM", uint256(0)));
        assets[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, ethCap, 0, 0, ethCap);
        if (s.praxis != address(0)) {
            IPraxisPool p = IPraxisPool(s.praxis);
            require(p.UNIT_SCALE() == UNIT, "the PraxisPool's unit is not 1e10");
            assets[1] = txbtcConfig(p.token(), vm.envOr("POOL_V2_TXBTC_CAP", uint256(0)));
        }

        vm.startBroadcast(deployer);
        _land(s.hasher, deployer, tag, "hasher", type(Poseidon2Hasher).creationCode);
        _land(s.verifier, deployer, tag, "verifier", verifierInit);
        _land(
            s.pool,
            deployer,
            tag,
            "pool",
            abi.encodePacked(type(ShieldedPoolV2).creationCode, abi.encode(s.verifier, s.hasher, assets))
        );
        _land(s.escrow, deployer, tag, "escrow", abi.encodePacked(type(SwapEscrow).creationCode, abi.encode(s.pool)));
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

    /// @notice The chains a development verifier or a flat txBTC cap may land on: Sepolia, Holesky, Hoodi and a local anvil.
    function isTestChain(uint256 id) public pure returns (bool) {
        return id == 11155111 || id == 17000 || id == 560048 || id == 31337;
    }

    /// @notice ETH's flat cap from the env value `raw` (units of 1e10 wei): above zero and at most ETH_CAP_MOST; on mainnet a value other
    ///         than ETH_CAP_DEFAULT only when `confirm` repeats it.
    function ethCapOf(uint256 raw, uint256 confirm) public view returns (uint64) {
        require(raw != 0 && raw <= ETH_CAP_MOST, "POOL_V2_ETH_CAP is in units of 1e10 wei, at most 1e12 (10,000 ETH)");
        if (block.chainid == 1 && raw != ETH_CAP_DEFAULT) require(confirm == raw, "on mainnet, POOL_V2_ETH_CAP_CONFIRM must repeat POOL_V2_ETH_CAP");
        return uint64(raw);
    }

    /// @notice txBTC's asset: with `flatCap` 0, the fixed ramp TXBTC_CAP_*; a flat cap (in sats) instead, on a test network only.
    function txbtcConfig(address token, uint256 flatCap) public view returns (ShieldedPoolV2.AssetConfig memory) {
        if (flatCap == 0) {
            return ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT, TXBTC_CAP0, TXBTC_CAP_STEP, TXBTC_CAP_PERIOD, TXBTC_CAP_MAX);
        }
        require(isTestChain(block.chainid), "a flat txBTC cap is for test networks only");
        require(flatCap <= type(uint64).max, "POOL_V2_TXBTC_CAP is too large");
        return ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT, uint64(flatCap), 0, 0, uint64(flatCap));
    }

    /// @notice The cap `a` gives `elapsed` seconds after deploy: cap0 plus capStep per whole capPeriod, at most capMax.
    function capAt(ShieldedPoolV2.AssetConfig memory a, uint256 elapsed) public pure returns (uint256) {
        if (a.capStep == 0) return a.capMax;
        uint256 c = uint256(a.cap0) + (elapsed / a.capPeriod) * a.capStep;
        return c < a.capMax ? c : a.capMax;
    }

    /// @notice Holds the pool's cap for `a.id` to `a`'s whole schedule. The pool shows only `capOf` now, so the local clock is moved to
    ///         the points that pin each number (deploy, either side of the first and second steps, either side of the step that reaches
    ///         capMax, and well past it), then put back. Local only: nothing here is broadcast.
    function checkCap(ShieldedPoolV2 pool, ShieldedPoolV2.AssetConfig memory a) public {
        require(a.capStep == 0 ? a.cap0 == a.capMax : a.cap0 < a.capMax && a.capPeriod != 0, "cap schedule");
        uint256 t0 = pool.deployedAt();
        uint256 back = block.timestamp;
        uint256[] memory at;
        if (a.capStep == 0) {
            at = new uint256[](3);
            (at[0], at[1], at[2]) = (0, 1, 3650 days);
        } else {
            uint256 p = a.capPeriod;
            uint256 n = (uint256(a.capMax) - a.cap0 + a.capStep - 1) / a.capStep; // steps until the cap is capMax
            at = new uint256[](8);
            (at[0], at[1], at[2], at[3], at[4]) = (0, p - 1, p, 2 * p - 1, 2 * p);
            (at[5], at[6], at[7]) = (n * p - 1, n * p, (n + 10) * p);
        }
        for (uint256 i; i < at.length; ++i) {
            vm.warp(t0 + at[i]);
            require(pool.capOf(a.id) == capAt(a, at[i]), "pool cap");
        }
        vm.warp(back);
        require(pool.capOf(a.id) == capAt(a, back - t0), "pool cap");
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

    function _check(Suite memory s, bytes memory verifierRuntime, ShieldedPoolV2.AssetConfig[] memory assets) internal {
        // every contract of the suite is this build's code (a rerun after a partial deploy finds what an earlier run landed, and this
        // holds it to the suite): the hasher and the verifier exactly (they have no immutables), the rest with their immutables left out
        require(keccak256(s.hasher.code) == keccak256(type(Poseidon2Hasher).runtimeCode), "hasher code");
        require(keccak256(s.verifier.code) == keccak256(verifierRuntime), "verifier code");
        require(sameCode(s.pool, "ShieldedPoolV2.sol", "ShieldedPoolV2"), "pool code");
        require(sameCode(s.escrow, "SwapEscrow.sol", "SwapEscrow"), "escrow code");
        require(sameCode(s.swapRouter, "SwapShieldRouter.sol", "SwapShieldRouter"), "swap router code");
        require(sameCode(s.boxes, "ShieldBox.sol", "ShieldBoxes"), "boxes code");
        require(sameCode(ShieldBoxes(payable(s.boxes)).boxCode(), "ShieldBox.sol", "ShieldBox"), "box code");
        if (s.adapter != address(0)) require(sameCode(s.adapter, "PraxisAdapter.sol", "PraxisAdapter"), "adapter code");
        if (s.v2Router != address(0)) require(sameCode(s.v2Router, "V2DepositRouter.sol", "V2DepositRouter"), "v2 router code");
        ShieldedPoolV2 pool = ShieldedPoolV2(s.pool);
        require(address(pool.verifier()) == s.verifier && address(pool.hasher()) == s.hasher, "pool wiring");
        uint256[] memory ids = pool.assetIds();
        require(ids.length == assets.length, "pool assets");
        for (uint256 i; i < assets.length; ++i) {
            require(ids[i] == assets[i].id && pool.tokenOf(ids[i]) == assets[i].token && pool.unitOf(ids[i]) == assets[i].unit, "pool asset");
            checkCap(pool, assets[i]);
        }
        require(address(SwapEscrow(payable(s.escrow)).pool()) == s.pool, "escrow wiring");
        require(address(SwapShieldRouter(payable(s.swapRouter)).pool()) == s.pool, "swap router wiring");
        require(address(ShieldBoxes(payable(s.boxes)).pool()) == s.pool, "boxes wiring");
        if (s.adapter != address(0)) {
            PraxisAdapter a = PraxisAdapter(s.adapter);
            require(address(a.pool()) == s.pool && address(a.praxis()) == s.praxis && a.asset() == TXBTC, "adapter wiring");
        }
        if (s.v2Router != address(0)) {
            V2DepositRouter r = V2DepositRouter(payable(s.v2Router));
            require(address(r.pool()) == s.pool && address(r.v2()) == s.tacitBlocks, "v2 router wiring");
        }
    }

    function _print(Suite memory s, ShieldedPoolV2.AssetConfig[] memory assets) internal view {
        console2.log("chain", block.chainid);
        console2.log("deployer", s.deployer);
        console2.log("hasher", s.hasher);
        console2.log("verifier", s.verifier);
        console2.log("pool", s.pool);
        console2.log("escrow", s.escrow);
        console2.log("swapRouter", s.swapRouter);
        console2.log("boxes", s.boxes);
        console2.log("adapter", s.adapter);
        console2.log("v2Router", s.v2Router);
        for (uint256 i; i < assets.length; ++i) {
            ShieldedPoolV2.AssetConfig memory a = assets[i];
            console2.log("asset", a.id, "token", a.token);
            console2.log("  cap now (units)", ShieldedPoolV2(s.pool).capOf(a.id));
            console2.log("  cap0, capStep (units)", a.cap0, a.capStep);
            console2.log("  capPeriod (s), capMax (units)", a.capPeriod, a.capMax);
        }
        console2.log("deployBlock (the block this ran against; the pool's first log is at or after it)", block.number);
    }
}
