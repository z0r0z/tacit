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
///         test/TransactVerifierDEV.sol, whose toxic waste is known, so its proofs prove nothing): refused on Ethereum mainnet.
///
///         A dry run needs no key: it simulates from POOL_V2_DEPLOYER.
///           POOL_V2_DEPLOYER=0x… POOL_V2_DEV_VERIFIER=true forge script script/DeployPoolV2.s.sol --fork-url $SEPOLIA_RPC
///         The deploy adds --broadcast and the deployer's key (--private-key, or --account for a keystore).
///
///         Env, all optional but the deployer: POOL_V2_PRAXIS (a PraxisPool; Sepolia's by default, none elsewhere), POOL_V2_TACITBLOCKS
///         (TacitBlocksV2; mainnet's by default), POOL_V2_ETH_CAP / POOL_V2_TXBTC_CAP (flat caps in units of 1e10 base units; default 10
///         ETH and 0.5 txBTC), POOL_V2_SALT_TAG (a word in every salt, to land a second suite from the same deployer; default "v1").
contract DeployPoolV2 is Script {
    ICreateX internal constant CREATEX = ICreateX(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);
    bytes32 internal constant CREATE3_PROXY_INITCODE_HASH = 0x21c35dbe1b344a2488cf3321d6ce542f8e9f305544ff09e4993a62319a497c1f;

    address internal constant SEPOLIA_PRAXIS = 0xcdcc309831cEFBF3C0Cb91D18012f35432d503F2;
    address internal constant MAINNET_TACITBLOCKS = 0x0000000000000C9e1D42cBD694a1DD3715e22D83;

    uint256 internal constant ETH = 1;
    uint256 internal constant TXBTC = 5;
    uint256 internal constant UNIT = 1e10;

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
        s.tacitBlocks = vm.envOr("POOL_V2_TACITBLOCKS", block.chainid == 1 ? MAINNET_TACITBLOCKS : address(0));
        if (s.praxis != address(0)) s.adapter = predict(deployer, saltOf(deployer, tag, "praxis-adapter"));
        if (s.tacitBlocks != address(0)) s.v2Router = predict(deployer, saltOf(deployer, tag, "v2-router"));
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
            require(block.chainid != 1, "the development verifier is for test networks only");
            verifierInit = type(TransactVerifierDEV).creationCode;
            verifierRuntime = type(TransactVerifierDEV).runtimeCode;
        } else {
            string memory artifact = vm.envOr("POOL_V2_VERIFIER_ARTIFACT", string("TransactVerifier.sol:TransactVerifier"));
            verifierInit = vm.getCode(artifact);
            verifierRuntime = vm.getDeployedCode(artifact);
            require(keccak256(verifierInit) == vm.envBytes32("POOL_V2_VERIFIER_INITCODE_HASH"), "verifier is not the pinned ceremony verifier");
        }

        ShieldedPoolV2.AssetConfig[] memory assets = new ShieldedPoolV2.AssetConfig[](s.praxis == address(0) ? 1 : 2);
        uint64 ethCap = uint64(vm.envOr("POOL_V2_ETH_CAP", uint256(10 ether / UNIT)));
        assets[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, ethCap, 0, 0, ethCap);
        if (s.praxis != address(0)) {
            IPraxisPool p = IPraxisPool(s.praxis);
            require(p.UNIT_SCALE() == UNIT, "the PraxisPool's unit is not 1e10");
            uint64 btcCap = uint64(vm.envOr("POOL_V2_TXBTC_CAP", uint256(50_000_000))); // 0.5 txBTC in sats
            assets[1] = ShieldedPoolV2.AssetConfig(TXBTC, p.token(), UNIT, btcCap, 0, 0, btcCap);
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
        _print(s);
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

    function _check(Suite memory s, bytes memory verifierRuntime, ShieldedPoolV2.AssetConfig[] memory assets) internal view {
        // the hasher and the verifier have no immutables: what is at their addresses is exactly this build's code (a rerun after a partial
        // deploy finds what an earlier run landed, and this holds it to the suite)
        require(keccak256(s.hasher.code) == keccak256(type(Poseidon2Hasher).runtimeCode), "hasher code");
        require(keccak256(s.verifier.code) == keccak256(verifierRuntime), "verifier code");
        ShieldedPoolV2 pool = ShieldedPoolV2(s.pool);
        require(address(pool.verifier()) == s.verifier && address(pool.hasher()) == s.hasher, "pool wiring");
        uint256[] memory ids = pool.assetIds();
        require(ids.length == assets.length, "pool assets");
        for (uint256 i; i < assets.length; ++i) {
            require(ids[i] == assets[i].id && pool.tokenOf(ids[i]) == assets[i].token && pool.unitOf(ids[i]) == assets[i].unit, "pool asset");
            require(pool.capOf(ids[i]) == assets[i].capMax, "pool cap");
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

    function _print(Suite memory s) internal view {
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
        console2.log("deployBlock (the block this ran against; the pool's first log is at or after it)", block.number);
    }
}
