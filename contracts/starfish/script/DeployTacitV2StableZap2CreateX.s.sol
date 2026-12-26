// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {ICurve3Pool} from "../src/TacitV2StableZap.sol";
import {TacitV2StableZap2, ICurveNg} from "../src/TacitV2StableZap2.sol";

/// CreateX, at one address on every chain: a CREATE3 deployment's address depends on its salt alone, and for a salt that starts with
/// the deployer's address and a zero byte, on that deployer (no one else reaches it) and on no chain id (the same on every chain).
interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
    function computeCreate3Address(bytes32 salt) external view returns (address);
}

/// @notice Deploys TacitV2StableZap2 via CreateX CREATE3, wired to the live beta core, the Curve USDe/DAI and BOLD/USDC pools, the
///         Curve 3pool, Permit2, USDe, BOLD and USDC, at the place its salt names.
contract DeployTacitV2StableZap2CreateX is Script {
    address constant CREATEX = 0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed;

    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant CURVE_3POOL = 0xbEbc44782C7dB0a1A60Cb6fe97d0b483032FF1C7;
    address constant USDE_POOL = 0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d;
    address constant BOLD_POOL = 0xEFc6516323FbD28e80B85A497B65A86243a54B3E;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant USDE = 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3;
    address constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;

    function run() external {
        bytes32 salt = vm.envBytes32("SALT_STABLE_ZAP2");
        address expected = vm.envAddress("EXPECTED_STABLE_ZAP2");
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address deployer = vm.addr(key);

        require(bytes20(salt) == bytes20(deployer) && salt[20] == 0, "CREATE3: a salt not the deployer's");
        bytes32 guarded = keccak256(abi.encode(bytes32(uint256(uint160(deployer))), salt));
        require(ICreateX(CREATEX).computeCreate3Address(guarded) == expected, "CREATE3: a place not its salt's");
        require(expected.code.length == 0, "CREATE3: a place already taken");

        bytes memory initCode = abi.encodePacked(
            type(TacitV2StableZap2).creationCode,
            abi.encode(
                TacitBlocksV2(payable(CHAIN_ADDR)),
                ICurveNg(USDE_POOL),
                ICurveNg(BOLD_POOL),
                ICurve3Pool(CURVE_3POOL),
                PERMIT2,
                USDE,
                BOLD,
                USDC
            )
        );

        vm.startBroadcast(key);
        address deployed = ICreateX(CREATEX).deployCreate3(salt, initCode);
        vm.stopBroadcast();

        console2.log("TacitV2StableZap2 deployed at:", deployed);
        require(deployed == expected, "CREATE3: not where its salt says");
    }
}
