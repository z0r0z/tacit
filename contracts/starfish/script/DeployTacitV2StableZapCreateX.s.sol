// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitV2StableZap, TacitBlocksV2, ICurve3Pool, IUniswapV3PoolMinimal} from "../src/TacitV2StableZap.sol";

/// CreateX, at one address on every chain: a CREATE3 deployment's address depends on its salt alone, and for a salt that starts with
/// the deployer's address and a zero byte, on that deployer (no one else reaches it) and on no chain id (the same on every chain).
interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
    function computeCreate3Address(bytes32 salt) external view returns (address);
}

/// @notice Deploys TacitV2StableZap via CreateX CREATE3, wired to the live beta core and the live Curve 3pool, Uniswap V3
///         DAI/USDS pool, Permit2, USDC, USDT and USDS, at the place its salt names.
contract DeployTacitV2StableZapCreateX is Script {
    address constant CREATEX = 0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed;

    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant CURVE_3POOL = 0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7;
    address constant USDS_V3_POOL = 0xe9F1E2EF814f5686C30ce6fb7103d0F780836C67;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address constant USDS = 0xdC035D45d973E3EC169d2276DDab16f1e407384F;

    function run() external {
        bytes32 salt = vm.envBytes32("SALT_STABLE_ZAP");
        address expected = vm.envAddress("EXPECTED_STABLE_ZAP");
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address deployer = vm.addr(key);

        require(bytes20(salt) == bytes20(deployer) && salt[20] == 0, "CREATE3: a salt not the deployer's");
        bytes32 guarded = keccak256(abi.encode(bytes32(uint256(uint160(deployer))), salt));
        require(ICreateX(CREATEX).computeCreate3Address(guarded) == expected, "CREATE3: a place not its salt's");
        require(expected.code.length == 0, "CREATE3: a place already taken");

        bytes memory initCode = abi.encodePacked(
            type(TacitV2StableZap).creationCode,
            abi.encode(
                TacitBlocksV2(payable(CHAIN_ADDR)),
                ICurve3Pool(CURVE_3POOL),
                IUniswapV3PoolMinimal(USDS_V3_POOL),
                PERMIT2,
                USDC,
                USDT,
                USDS
            )
        );

        vm.startBroadcast(key);
        address deployed = ICreateX(CREATEX).deployCreate3(salt, initCode);
        vm.stopBroadcast();

        console2.log("TacitV2StableZap deployed at:", deployed);
        require(deployed == expected, "CREATE3: not where its salt says");
    }
}
