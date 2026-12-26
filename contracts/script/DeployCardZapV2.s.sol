// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {CardZapV2} from "../src/CardZapV2.sol";

interface ICreateX3ZapV2 {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address newContract);
    function computeCreate3Address(bytes32 guardedSalt, address deployer) external pure returns (address computedAddress);
}

interface IShopWiring {
    function TAC() external view returns (address);
    function feeBps() external view returns (uint16);
    function MAX_ROYALTY_BPS() external view returns (uint256);
}

/// @notice Deploys CardZapV2 through CreateX's CREATE3: the zap that pays for a royalty-shop card with ETH in one transaction. It holds no money
///         between transactions, has no owner and nothing to set; what it is built with -- the router, TAC and the shop -- it is built with for good.
///           ZAP_SALT=0x… ZAP_EXPECTED=0x… forge script script/DeployCardZapV2.s.sol --rpc-url $RPC --sender $DEPLOYER                 (simulate)
///           ZAP_SALT=0x… ZAP_EXPECTED=0x… forge script script/DeployCardZapV2.s.sol --rpc-url $RPC --broadcast --private-key $KEY    (deploy)
///         Build it with the settings the shop was verified under (solc 0.8.37, prague, via_ir, 200 optimizer runs, no metadata hash), not this
///         repo's size-minimising foundry.toml, so the verified source matches. A portable salt (ZAP_SALT_PORTABLE=1) is one anyone may use, so
///         send that deploy through a private relay. After it lands: CARD_ZAP_V2 in dapp/shop/cards.js.
contract DeployCardZapV2 is Script {
    ICreateX3ZapV2 constant CREATEX = ICreateX3ZapV2(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    address constant ZROUTER = 0x000000000000FB114709235f1ccBFfb925F600e4;
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant SHOP = 0x0000000049dB6f5269312ebD5f6c0eB7589fd1ef; // TacitShopV2, the royalty shop

    function run() external returns (CardZapV2 zap) {
        bytes32 salt = vm.envBytes32("ZAP_SALT");
        address expected = vm.envAddress("ZAP_EXPECTED");

        // the wiring, against the live contracts: the shop pays in the TAC this zap approves, and the router is a contract on this chain
        require(ZROUTER.code.length > 0, "zRouter is not on this chain");
        require(SHOP.code.length > 0, "the shop is not on this chain");
        require(IShopWiring(SHOP).TAC() == TAC, "the shop does not take the TAC this zap would approve");
        require(IShopWiring(SHOP).MAX_ROYALTY_BPS() == 1000, "this is not the royalty shop the zap is for");

        bytes memory initCode = abi.encodePacked(type(CardZapV2).creationCode, abi.encode(ZROUTER, TAC, SHOP));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        require(salt[20] == 0x00, "this salt's flag byte is not 0x00");
        // A salt whose first 20 bytes are the deployer's address is one only that deployer can use, so its place cannot be taken. A portable
        // salt's are not an address, and CreateX lets ANYONE use such a salt: its place is open to whoever deploys there first, so send it privately.
        bool portable = vm.envOr("ZAP_SALT_PORTABLE", false);
        require(portable || address(bytes20(salt)) == deployer, "this salt is not the deployer's: set ZAP_SALT_PORTABLE=1 to use a portable one");
        require(!portable || address(bytes20(salt)) != deployer, "ZAP_SALT_PORTABLE is set but this salt IS the deployer's");
        address predicted = CREATEX.computeCreate3Address(
            portable ? keccak256(abi.encode(salt)) : keccak256(abi.encode(deployer, salt)), address(CREATEX)
        );
        require(predicted == expected, "this salt's address is not the expected one");
        require(predicted.code.length == 0, "something is already at the expected address (spent)");
        // ETH sent to the announced address before the code existed is not this contract's to pay back: a purchase pays back only what its own
        // swap left, so a place that already holds some is not a clean place to deploy into.
        require(predicted.balance == 0, "the expected address already holds ETH");
        address deployed = CREATEX.deployCreate3(salt, initCode);
        require(deployed == predicted, "did NOT land at the expected address");
        vm.stopBroadcast();

        zap = CardZapV2(payable(deployed));
        require(deployed.code.length > 500, "nothing, or a stub, at the deployed address");
        require(zap.ZROUTER() == ZROUTER && zap.TAC() == TAC && zap.SHOP() == SHOP, "wiring mismatch");
        // the literals, not the constants this script built the init code from (those cannot catch a wrong constant)
        require(zap.SHOP() == 0x0000000049dB6f5269312ebD5f6c0eB7589fd1ef, "the zap does not point at the royalty shop");
        console2.log("CardZapV2", deployed);
        console2.log("  shop", zap.SHOP());
        console2.log("  router", zap.ZROUTER());
    }
}
