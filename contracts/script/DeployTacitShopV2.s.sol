// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {IShopPool} from "../src/TacitShop.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";

interface ICreateX3ShopV2 {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address newContract);
    function computeCreate3Address(bytes32 guardedSalt, address deployer) external pure returns (address computedAddress);
}

interface IPoolAssetsV2 {
    function assets(bytes32 assetId)
        external
        view
        returns (bool registered, address underlying, uint256 unitScale, bytes32 crossChainLink, bool poolMinted, uint8 decimals);
}

/// @notice Deploys TacitShopV2 (the royalty-respecting shop) through CreateX's CREATE3. NOT TO BE RUN until the outside review of its difference from
///         TacitShop has passed. Unlike the first shop it has no reserved address: name the salt (first 20 bytes the deployer, then 0x00; or one of the
///         stockpile's portable salts with SHOP_SALT_PORTABLE=1, which anyone may use, so send that deploy through a private relay) and the
///         address it must give, so the page and the API can name it before the code exists.
///           SHOP_SALT=0x… SHOP_EXPECTED=0x… forge script script/DeployTacitShopV2.s.sol --rpc-url $RPC --sender $DEPLOYER                    (simulate)
///           SHOP_SALT=0x… SHOP_EXPECTED=0x… forge script script/DeployTacitShopV2.s.sol --rpc-url $RPC --broadcast --private-key $KEY       (deploy)
///         Build it with the settings the review saw (solc 0.8.37, prague, via_ir, 200 optimizer runs, no metadata hash), not this repo's size-minimising
///         foundry.toml, so the verified source matches. SHOP_OWNER defaults to the ops multisig (the owner can only allow a collection or open the shop
///         to every collection, for good, and set the fee RATE asked of a NEW listing within MAX_FEE_BPS, which reaches no listing already signed). Wiring is the first shop's, to the same two fee addresses; the fee RATE starts at FEE_BPS below and the owner may change it within
///         MAX_FEE_BPS, which reaches only listings signed after the change (each listing signs and pays its own rate). The collections the first shop
///         sells are allowed here from the start. A royalty is the share of the price a LISTING pays (at most 10%, `MAX_ROYALTY_BPS`), signed by
///         the seller and paid to whoever the collection names through ERC-2981; the collection's own answer only bounds a sale, never raises it.
///         After it lands: CARDS_SHOP and CARDS_FROM_BLOCK in dapp/shop/cards.js, SHOP_ADDR on tacit-api and on tacit-settle, and each collection with a
///         transfer validator (Normies) adds the new address to its operator whitelist.
contract DeployTacitShopV2 is Script {
    ICreateX3ShopV2 constant CREATEX = ICreateX3ShopV2(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    address constant OPS = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2; // owner, and the TAC fee's reserve
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant POOL = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    bytes32 constant TAC_ASSET = 0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b;
    bytes32 constant ETH_ASSET = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    address constant BUYBACK = 0x6919cbEf0e70AFFA02Ae02c86c532A137154f250; // the ETH fee: TacBuyback turns it into TAC for the reserve
    address constant CHAIN = 0x00000000000A9147fFd8d41D152d730cA5F84E6c; // the Tacit chain (TacitBlocks): exits to a box are taken in by a fill
    /// The rate the shop ASKS of a new listing at deploy; the owner may change it within MAX_FEE_BPS, and it never changes a listing already signed.
    uint256 constant FEE_BPS = 50;

    // the collections the first shop sells (all verified allowed on it), so a listing of any of them works here from the first block
    address constant ZOMBI = 0x000000000000765241E6295cd414DEaBd647A1a1;
    address constant ZORGZ = 0x00000000008835ceF3E0D2333695f288Ee6b63A6;
    address constant MILADY = 0x5Af0D9827E0c53E4799BB226655A1de152A425a5;
    address constant AEON = 0xc374a204334d4Edd4C6a62f0867C752d65E9579c;
    address constant FACE = 0x000000EfFDC3c95de4385781007BB89467182050;
    address constant VANITY_MARKET = 0x000000000000b361194cfe6312EE3210d53C15AA;
    address constant NORMIES = 0x9Eb6E2025B64f340691e424b7fe7022fFDE12438;
    address constant WNS = 0x0000000000696760E15f265e828DB644A0c242EB;
    address constant GNS = 0x9D51D507BC7264d4fE8Ad1cf7Fe191933A0a81d6;

    function run() external returns (TacitShopV2 shop) {
        bytes32 salt = vm.envBytes32("SHOP_SALT");
        address expected = vm.envAddress("SHOP_EXPECTED");
        address owner = vm.envOr("SHOP_OWNER", OPS);
        require(owner.code.length > 0 || vm.envOr("SHOP_OWNER_IS_EOA", false), "SHOP_OWNER has no code here: name the multisig, or SHOP_OWNER_IS_EOA=1");

        // the wiring, against the live contracts: the pool counts TAC and ETH in units of 1e10, TAC is the pool's to mint, the fee addresses can take it
        (bool tReg, address tUnder, uint256 tScale,, bool tMinted,) = IPoolAssetsV2(POOL).assets(TAC_ASSET);
        (bool eReg, address eUnder, uint256 eScale,,,) = IPoolAssetsV2(POOL).assets(ETH_ASSET);
        require(tReg && tUnder == TAC && tScale == 1e10 && tMinted, "the pool does not count TAC as the shop does");
        require(eReg && eUnder == address(0) && eScale == 1e10, "the pool does not count ETH as the shop does");
        require(BUYBACK.code.length > 0 && CHAIN.code.length > 0, "a contract the shop names is not on this chain");

        address[] memory collections = new address[](9);
        collections[0] = ZOMBI;
        collections[1] = ZORGZ;
        collections[2] = MILADY;
        collections[3] = AEON;
        collections[4] = FACE;
        collections[5] = VANITY_MARKET;
        collections[6] = NORMIES;
        collections[7] = WNS;
        collections[8] = GNS;
        for (uint256 i; i < collections.length; ++i) {
            require(collections[i].code.length > 0, "a collection the shop sells is not on this chain");
        }
        bytes memory initCode = abi.encodePacked(
            type(TacitShopV2).creationCode,
            abi.encode(owner, TAC, IShopPool(POOL), TAC_ASSET, ETH_ASSET, OPS, BUYBACK, CHAIN, FEE_BPS, collections)
        );

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        require(salt[20] == 0x00, "this salt's flag byte is not 0x00");
        // A salt whose first 20 bytes are the deployer's address is one only that deployer can use, so its place cannot be taken.
        // SHOP_SALT_PORTABLE=1 takes instead a salt from the stockpile's portable form, whose first 20 bytes are not an address:
        // CreateX lets ANYONE use such a salt, so its place is open to whoever deploys there first. Send such a deploy privately.
        bool portable = vm.envOr("SHOP_SALT_PORTABLE", false);
        require(portable || address(bytes20(salt)) == deployer, "this salt is not the deployer's: set SHOP_SALT_PORTABLE=1 to use a portable one");
        require(!portable || address(bytes20(salt)) != deployer, "SHOP_SALT_PORTABLE is set but this salt IS the deployer's");
        address predicted = CREATEX.computeCreate3Address(
            portable ? keccak256(abi.encode(salt)) : keccak256(abi.encode(deployer, salt)), address(CREATEX)
        );
        require(predicted == expected, "this salt's address is not the expected one");
        require(predicted.code.length == 0, "something is already at the expected address (spent)");
        // ETH anyone sent to the announced address before the code existed can never leave it (`receive` refuses, and nothing sweeps),
        // so a place that already holds some is not a clean place to deploy into
        require(predicted.balance == 0, "the expected address already holds ETH: it would be stuck there for good");
        address deployed = CREATEX.deployCreate3(salt, initCode);
        require(deployed == predicted, "did NOT land at the expected address");
        vm.stopBroadcast();

        shop = TacitShopV2(payable(deployed));
        // The code is this contract's by construction: `initCode` above is `type(TacitShopV2).creationCode` with the args appended, and
        // CreateX runs exactly that. (It cannot be compared against `runtimeCode`, which Solidity does not offer for a contract with
        // immutables, since those are written into the code at construction.) What is checked here is that code arrived and answers as itself.
        require(deployed.code.length > 1000, "nothing, or a stub, at the deployed address");
        require(shop.owner() == owner && shop.TAC() == TAC && address(shop.POOL()) == POOL, "wiring mismatch");
        require(shop.TAC_FEE_TO() == OPS && shop.ETH_FEE_TO() == BUYBACK && shop.CHAIN() == CHAIN, "fee or chain wiring mismatch");
        // the literals the review saw, not the constants this script built the init code from (those cannot catch a wrong constant)
        require(shop.feeBps() == 50, "the fee rate is not the 0.5% the review saw");
        require(shop.MAX_FEE_BPS() == 500 && shop.MAX_ROYALTY_BPS() == 1000, "a ceiling is not what the review saw");
        require(shop.UNIT() == 1e10 && !shop.open(), "unit or open mismatch");
        require(owner == OPS || vm.envOr("SHOP_OWNER_IS_EOA", false), "the owner is not the ops multisig: set SHOP_OWNER_IS_EOA=1 to mean it");
        for (uint256 i; i < collections.length; ++i) {
            require(shop.allowed(collections[i]), "collections mismatch");
        }

        console2.log("TacitShopV2 deployed at:", deployed, "block", block.number);
        console2.log("Next: dapp/shop/cards.js CARDS_SHOP + CARDS_FROM_BLOCK; SHOP_ADDR on tacit-api and tacit-settle; Normies whitelists the shop");
    }
}
