// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {TacitShop, IShopPool} from "../src/TacitShop.sol";

interface ICreateX3Shop {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address newContract);
    function computeCreate3Address(bytes32 guardedSalt, address deployer) external pure returns (address computedAddress);
}

interface IPoolAssets {
    function assets(bytes32 assetId)
        external
        view
        returns (bool registered, address underlying, uint256 unitScale, bytes32 crossChainLink, bool poolMinted, uint8 decimals);
}

/// @notice Deploys TacitShop to its reserved address. NOT TO BE RUN until the outside review has passed and the contract is final.
///
///         The address is CreateX's CREATE3 address for a banked salt of the deployer 0x68575B07…: 0x0000000000013C24454E1172517f8aEa9856711f (47 zero bits),
///         fixed by the salt and the deployer alone, so the page and the API can name it before the code exists, and no other account can deploy to it.
///           forge script script/DeployTacitShop.s.sol --rpc-url $RPC --sender 0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7                 (simulate)
///           forge script script/DeployTacitShop.s.sol --rpc-url $RPC --broadcast --private-key $KEY                                     (deploy)
///         Build it with the settings the review saw (solc 0.8.37, prague, via_ir, 200 optimizer runs, no metadata hash), not this repo's size-minimising
///         foundry.toml, so the verified source matches. SHOP_SALT / SHOP_EXPECTED override the reserved salt and address; SHOP_OWNER defaults to the ops
///         multisig (the owner can only allow a collection or open the shop to every collection, for good). The fee is 1% (immutable).
///         After it lands: CARDS_SHOP and CARDS_FROM_BLOCK in dapp/shop/cards.js, SHOP_ADDR on tacit-api and on tacit-settle.
contract DeployTacitShop is Script {
    bytes32 constant SALT = 0x68575b073de49a94e3e3acf6f3a0d6e3b66267c700511eefa6f3aad001a7786a;
    address constant EXPECTED = 0x0000000000013C24454E1172517f8aEa9856711f;
    ICreateX3Shop constant CREATEX = ICreateX3Shop(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    address constant OPS = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;          // owner, and the TAC fee's reserve
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant POOL = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    bytes32 constant TAC_ASSET = 0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b;
    bytes32 constant ETH_ASSET = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    address constant BUYBACK = 0x6919cbEf0e70AFFA02Ae02c86c532A137154f250;      // the ETH fee: TacBuyback turns it into TAC for the reserve
    address constant CHAIN = 0x00000000000A9147fFd8d41D152d730cA5F84E6c;        // the Tacit chain (TacitBlocks): exits to a box are taken in by a fill
    address constant ZOMBI = 0x000000000000765241E6295cd414DEaBd647A1a1;
    address constant ZORGZ = 0x00000000008835ceF3E0D2333695f288Ee6b63A6;
    uint256 constant FEE_BPS = 100;

    function run() external returns (TacitShop shop) {
        bytes32 salt = vm.envOr("SHOP_SALT", SALT);
        address expected = vm.envOr("SHOP_EXPECTED", EXPECTED);
        address owner = vm.envOr("SHOP_OWNER", OPS);
        require(owner.code.length > 0 || vm.envOr("SHOP_OWNER_IS_EOA", false), "SHOP_OWNER has no code here: name the multisig, or SHOP_OWNER_IS_EOA=1");

        // the wiring, against the live contracts: the pool counts TAC and ETH in units of 1e10, TAC is the pool's to mint, the fee addresses can take it
        (bool tReg, address tUnder, uint256 tScale,, bool tMinted,) = IPoolAssets(POOL).assets(TAC_ASSET);
        (bool eReg, address eUnder, uint256 eScale,,,) = IPoolAssets(POOL).assets(ETH_ASSET);
        require(tReg && tUnder == TAC && tScale == 1e10 && tMinted, "the pool does not count TAC as the shop does");
        require(eReg && eUnder == address(0) && eScale == 1e10, "the pool does not count ETH as the shop does");
        require(BUYBACK.code.length > 0 && CHAIN.code.length > 0 && ZOMBI.code.length > 0 && ZORGZ.code.length > 0, "a contract the shop names is not on this chain");

        address[] memory collections = new address[](2);
        collections[0] = ZOMBI;
        collections[1] = ZORGZ;
        bytes memory initCode = abi.encodePacked(
            type(TacitShop).creationCode,
            abi.encode(owner, TAC, IShopPool(POOL), TAC_ASSET, ETH_ASSET, OPS, BUYBACK, CHAIN, FEE_BPS, collections)
        );

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        require(address(bytes20(salt)) == deployer, "this salt is not the deployer's: its first 20 bytes are another address");
        require(salt[20] == 0x00, "this salt's flag byte is not 0x00");
        address predicted = CREATEX.computeCreate3Address(keccak256(abi.encode(deployer, salt)), address(CREATEX));
        require(predicted == expected, "this salt's address is not the reserved one");
        require(predicted.code.length == 0, "something is already at the reserved address (spent)");
        address deployed = CREATEX.deployCreate3(salt, initCode);
        require(deployed == predicted, "did NOT land at the reserved address");
        vm.stopBroadcast();

        shop = TacitShop(payable(deployed));
        require(shop.owner() == owner && shop.TAC() == TAC && address(shop.POOL()) == POOL && shop.FEE_BPS() == FEE_BPS, "wiring mismatch");
        require(shop.TAC_FEE_TO() == OPS && shop.ETH_FEE_TO() == BUYBACK && shop.CHAIN() == CHAIN, "fee or chain wiring mismatch");
        require(shop.allowed(ZOMBI) && shop.allowed(ZORGZ) && !shop.open(), "collections mismatch");

        console2.log("TacitShop deployed at:", deployed, "block", block.number);
        console2.log("Next: dapp/shop/cards.js CARDS_SHOP + CARDS_FROM_BLOCK; SHOP_ADDR on tacit-api and tacit-settle");
    }
}
