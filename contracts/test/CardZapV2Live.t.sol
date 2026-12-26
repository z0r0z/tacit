// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test, console2} from "forge-std/Test.sol";
import {CardZapV2, ICardShopV2} from "../src/CardZapV2.sol";

interface IShopLive {
    struct Listing {
        address collection;
        uint256 tokenId;
        address seller;
        uint256 priceTac;
        uint256 priceEth;
        bytes32 tacCommit;
        bytes32 ethCommit;
        address payTo;
        uint64 expiry;
        uint256 nonce;
        uint16 feeBps;
        uint16 royaltyBps;
    }

    function listingId(Listing calldata l) external view returns (bytes32);
    function feeBps() external view returns (uint16);
    function TAC() external view returns (address);
    function allowed(address) external view returns (bool);
    function minNonce(address) external view returns (uint256);
    function royaltyOn(address collection, uint256 tokenId, uint256 price) external view returns (address, uint256);
}

interface INftLive {
    function ownerOf(uint256) external view returns (address);
    function setApprovalForAll(address, bool) external;
    function transferFrom(address, address, uint256) external;
}

interface IErc20Like {
    function balanceOf(address) external view returns (uint256);
}

/// The royalty shop's zap against the real thing: the deployed shop, the live zRouter and its quoter, live TAC, and a real card from a collection the shop allows.
/// Nothing here is a mock but the seller, who has to be a key this test can sign with -- a real holder lends the card for the purchase. The zap is the DEPLOYED one.
///   forge test --match-path test/CardZapV2Live.t.sol --fork-url <mainnet>
contract CardZapV2LiveTest is Test {
    address constant SHOP = 0x0000000049dB6f5269312ebD5f6c0eB7589fd1ef;
    address constant ZROUTER = 0x000000000000FB114709235f1ccBFfb925F600e4;
    address constant ZQUOTER = 0x000000bd2DB80567c23E353ca95a251c573cBf9B;
    address constant ZAP = 0x000000004D760092F71524C8A29b0659bA959170; // the deployed zap: this test buys through it, not through a copy
    address constant ZOMBI = 0x000000000000765241E6295cd414DEaBd647A1a1;
    address constant AEON = 0xc374a204334d4Edd4C6a62f0867C752d65E9579c;
    address constant AEON_ROYALTY_TO = 0x457D955eF9b1E942AE3D7185E69a3EcfBcDD625D;
    uint256 constant SLIP = 50;

    CardZapV2 zap;
    address tac;
    address seller;
    uint256 sk;
    address buyer = makeAddr("zap buyer");
    address recipient = makeAddr("zap recipient");

    function _live() internal returns (bool) {
        if (block.chainid != 1) return false;
        tac = IShopLive(SHOP).TAC();
        zap = CardZapV2(payable(ZAP));
        require(ZAP.code.length > 0, "the zap is not deployed on this fork");
        require(zap.SHOP() == SHOP && zap.TAC() == tac && zap.ZROUTER() == ZROUTER, "the deployed zap is wired to something else");
        (seller, sk) = makeAddrAndKey("zap live seller");
        vm.deal(buyer, 50 ether);
        return true;
    }

    /// A real card of `collection`, moved to the seller this test can sign for, and approved to the shop.
    function _lend(address collection, uint256 id) internal {
        address holder = INftLive(collection).ownerOf(id);
        vm.prank(holder);
        INftLive(collection).transferFrom(holder, seller, id);
        vm.prank(seller);
        INftLive(collection).setApprovalForAll(SHOP, true);
    }

    function _listing(address collection, uint256 id, uint256 price) internal view returns (IShopLive.Listing memory l) {
        (, uint256 asks) = IShopLive(SHOP).royaltyOn(collection, id, price);
        uint16 bps;
        while (price * bps / 10_000 < asks) ++bps; // the smallest whole share that covers what the collection asks, which is what the sell panel signs
        l = IShopLive.Listing({ collection: collection, tokenId: id, seller: seller, priceTac: price, priceEth: 0, tacCommit: bytes32(0), ethCommit: bytes32(0),
            payTo: seller, expiry: uint64(block.timestamp + 7 days), nonce: IShopLive(SHOP).minNonce(seller), feeBps: IShopLive(SHOP).feeBps(), royaltyBps: bps });
    }

    function _sign(IShopLive.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, IShopLive(SHOP).listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function _z(IShopLive.Listing memory l) internal pure returns (ICardShopV2.Listing memory z) {
        z = ICardShopV2.Listing(l.collection, l.tokenId, l.seller, l.priceTac, l.priceEth, l.tacCommit, l.ethCommit, l.payTo, l.expiry, l.nonce, l.feeBps, l.royaltyBps);
    }

    /// The swap the page itself would build for this purchase: made by the dapp's own venue builder against the live chain (tools/mkswap in the scratchpad writes it),
    /// and replayed here at the block it was built at. zRouter's quoter has no ETH-to-TAC route of its own -- TAC trades on Tacit's AMM -- so this is the only real path.
    function _route() internal view returns (bytes memory swap, uint256 value, uint256 price) {
        string memory j = vm.readFile("test/fixtures/cardzapv2-swap.json");
        require(vm.parseJsonUint(j, ".block") == block.number, "fixture is for another block: rerun mkswap.mjs and pass --fork-block-number");
        require(vm.parseJsonAddress(j, ".zap") == address(zap), "fixture was built for another zap address");
        swap = vm.parseJsonBytes(j, ".data");
        value = vm.parseJsonUint(j, ".value");
        price = vm.parseJsonUint(j, ".price");
        require(vm.parseJsonAddress(j, ".to") == ZROUTER, "the route must go to zRouter");
    }

    /// A Zombi, which asks no royalty: the price splits the shop's fee from the seller's share and nothing else, and the buyer's change comes back.
    function test_a_real_card_is_bought_with_eth_through_the_live_router() public {
        if (!_live()) return;
        require(IShopLive(SHOP).allowed(ZOMBI), "zombi not allowed");
        (bytes memory swap, uint256 value, uint256 price) = _route();
        _lend(ZOMBI, 1);
        IShopLive.Listing memory l = _listing(ZOMBI, 1, price);
        assertEq(l.royaltyBps, 0, "a Zombi asks no royalty");
        bytes memory sig = _sign(l);
        uint256 sellerBefore = IErc20Like(tac).balanceOf(seller);
        uint256 ethBefore = buyer.balance;

        vm.prank(buyer);
        zap.buyWithEth{value: value}(swap, _z(l), sig, recipient);

        assertEq(INftLive(ZOMBI).ownerOf(1), recipient, "the card is the buyer's");
        uint256 fee = price * l.feeBps / 10_000;
        assertEq(IErc20Like(tac).balanceOf(seller) - sellerBefore, price - fee, "the seller is paid the price less the shop's fee");
        assertEq(IErc20Like(tac).balanceOf(address(zap)), 0, "the zap keeps no TAC");
        assertEq(address(zap).balance, 0, "and no ETH");
        assertLe(ethBefore - buyer.balance, value, "no more ETH than the route asked for");
        console2.log("zombi: ETH spent", ethBefore - buyer.balance, "for TAC price", price);
    }

    /// An AEON, which asks 3%: the live collection's own royaltyInfo is read and its real receiver is paid, out of the price the swap paid in.
    function test_a_real_royalty_card_pays_its_creator_on_the_live_path() public {
        if (!_live()) return;
        require(IShopLive(SHOP).allowed(AEON), "aeon not allowed");
        (bytes memory swap, uint256 value, uint256 price) = _route();
        _lend(AEON, 1);
        IShopLive.Listing memory l = _listing(AEON, 1, price);
        assertGt(l.royaltyBps, 0, "AEON asks a royalty");
        bytes memory sig = _sign(l);
        (address to, uint256 asks) = IShopLive(SHOP).royaltyOn(AEON, 1, price);
        assertEq(to, AEON_ROYALTY_TO, "the receiver is the one the collection names");
        bytes memory sigCopy = sig;
        uint256 creatorBefore = IErc20Like(tac).balanceOf(to);
        uint256 sellerBefore = IErc20Like(tac).balanceOf(seller);

        vm.prank(buyer);
        zap.buyWithEth{value: value}(swap, _z(l), sigCopy, recipient);

        assertEq(INftLive(AEON).ownerOf(1), recipient, "the card is the buyer's");
        uint256 paid = IErc20Like(tac).balanceOf(to) - creatorBefore;
        assertGe(paid, asks, "the creator is paid at least what the collection asks");
        uint256 fee = price * l.feeBps / 10_000;
        assertEq(IErc20Like(tac).balanceOf(seller) - sellerBefore, price - fee - paid, "and the seller keeps the rest of the price");
        assertEq(IErc20Like(tac).balanceOf(address(zap)), 0);
        assertEq(address(zap).balance, 0);
        console2.log("aeon: creator paid", paid, "of price", price);
    }
}
