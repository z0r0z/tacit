// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2StableZap} from "../src/TacitV2StableZap.sol";

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice Finishes the one leg `CanaryStableZap` left stranded: that run's USDC deposit signed a permit for the
///         swap's *simulated* output, but the real swap (mined moments later, at a real-but-moved price) delivered
///         slightly less, so the deposit's `transferFrom` asked for more USDC than the canary actually held and
///         reverted -- the USDC itself was never lost, just left sitting in the canary's own wallet. This script
///         reads that live balance fresh, in the same pass that signs and sends, so there is no earlier step's
///         simulated value to go stale against.
contract CanaryUsdcRecover is Script {
    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant ZAP = 0x0000000000016243148c63Bf552735cb4C57c562;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;

    TacitBlocksV2 chain_ = TacitBlocksV2(payable(CHAIN_ADDR));
    TacitV2StableZap zap = TacitV2StableZap(ZAP);

    function run() external {
        uint256 key = vm.envUint("CANARY_KEY");
        address canary = vm.addr(key);
        bytes32 daiAsset = chain_.DAI_ASSET();

        uint256 amountIn = IERC20Like(USDC).balanceOf(canary);
        console2.log("canary USDC balance to deposit:", amountIn);
        require(amountIn > 0, "nothing to recover");

        uint256 dy = zap.quote(USDC, amountIn);
        uint256 minDy = dy * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        (uint64 pool_, uint64 shares_) = chain_.pools(daiAsset);
        uint256 shares = (amount * (uint256(shares_) + 1e8)) / (uint256(pool_) + 1e8);
        bytes32 body = bytes32(
            uint256(keccak256(abi.encode("stable-zap-canary-recover", block.timestamp)))
                & ~uint256(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000)
        );
        uint256 deadline = block.timestamp + 1800;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IERC20Like(USDC).DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        canary, address(zap), amountIn, IERC20Like(USDC).nonces(canary), deadline
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);

        vm.startBroadcast(key);
        zap.depositUsdcWithPermit(
            TacitV2StableZap.Deposit(daiAsset, shares, amount, body, canary), amountIn, minDy, deadline, v, r, s
        );
        vm.stopBroadcast();
        console2.log("USDC zap deposit recovered: amount-units", amount);
    }
}
