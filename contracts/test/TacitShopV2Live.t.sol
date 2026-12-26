// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";

interface INormies {
    function ownerOf(uint256) external view returns (address);
    function transferFrom(address, address, uint256) external;
    function setApprovalForAll(address, bool) external;
    function royaltyInfo(uint256, uint256) external view returns (address, uint256);
}

interface IValidator {
    function addAccountsToList(uint48 id, uint8 listType, address[] calldata a) external;
    function isAccountInList(uint48 id, uint8 listType, address a) external view returns (bool);
}

/// The LIVE shop, the LIVE Normies collection, its LIVE transfer validator and its LIVE royalty receiver, on a fork of mainnet.
/// Nothing here is a mock: the only thing simulated is the Normies owner adding the shop to their whitelist, which is their call to make.
contract TacitShopV2LiveTest is Test {
    TacitShopV2 constant SHOP = TacitShopV2(payable(0x0000000049dB6f5269312ebD5f6c0eB7589fd1ef));
    address constant NORMIES = 0x9Eb6E2025B64f340691e424b7fe7022fFDE12438;
    address constant VALIDATOR = 0x721C008fdff27BF06E7E123956E2Fe03B63342e3;
    address constant LIST_OWNER = 0xAF8e9BDcF6463EA1f50f8f70ECF13d85a092a1Aa;
    uint48 constant LIST = 181;
    address constant BUYBACK = 0x6919cbEf0e70AFFA02Ae02c86c532A137154f250;

    address seller;
    uint256 sk;
    address buyer = address(0xB0B);
    address recipient = address(0xCAFE);
    address payTo = address(0xA11CE);

    function setUp() public {
        if (block.chainid != 1) vm.skip(true);
        (seller, sk) = makeAddrAndKey("seller");
        vm.deal(buyer, 10 ether);
    }

    function _listing(uint16 feeBps, uint16 royaltyBps, uint256 id) internal view returns (TacitShopV2.Listing memory l) {
        l = TacitShopV2.Listing({
            collection: NORMIES, tokenId: id, seller: seller, priceTac: 0, priceEth: 1 ether,
            tacCommit: bytes32(0), ethCommit: bytes32(0), // public proceeds: this test is about the royalty, not the pool wrap
            payTo: payTo, expiry: uint64(block.timestamp + 1 days), nonce: 0, feeBps: feeBps, royaltyBps: royaltyBps
        });
    }

    function _sign(TacitShopV2.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, SHOP.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function _giveSeller(uint256 id) internal {
        address holder = INormies(NORMIES).ownerOf(id);
        vm.prank(holder);
        INormies(NORMIES).transferFrom(holder, seller, id);
        vm.prank(seller);
        INormies(NORMIES).setApprovalForAll(address(SHOP), true);
    }

    function _whitelistShop() internal {
        address[] memory a = new address[](1);
        a[0] = address(SHOP);
        vm.prank(LIST_OWNER);
        IValidator(VALIDATOR).addAccountsToList(LIST, 1, a);
    }

    /// Today, before the Normies owner acts: the live shop is NOT on the whitelist, so a Normie cannot sell through it.
    function test_live_normies_cannot_sell_until_its_owner_whitelists_the_shop() public {
        assertFalse(IValidator(VALIDATOR).isAccountInList(LIST, 1, address(SHOP)), "already whitelisted: update this test");
        _giveSeller(1);
        TacitShopV2.Listing memory l = _listing(50, 500, 1);
        bytes memory sig = _sign(l);
        vm.prank(buyer);
        vm.expectRevert();
        SHOP.buy{value: 1 ether}(l, sig, recipient);
        assertEq(INormies(NORMIES).ownerOf(1), seller, "the card did not move");
    }

    /// After that one call by the Normies owner, a real Normie sells through the live shop and its real royalty receiver is paid.
    function test_live_normies_sells_and_pays_its_real_royalty_receiver() public {
        _whitelistShop();
        assertTrue(IValidator(VALIDATOR).isAccountInList(LIST, 1, address(SHOP)));
        _giveSeller(1);

        (address recv, uint256 asks) = INormies(NORMIES).royaltyInfo(1, 1 ether);
        assertEq(asks, 0.05 ether, "Normies asks 5% of the price");
        (address readTo, uint256 readAmt) = SHOP.royaltyOn(NORMIES, 1, 1 ether);
        assertEq(readTo, recv, "the shop reads the same receiver the collection names");
        assertEq(readAmt, asks, "and the same amount");

        uint256 recvBefore = recv.balance;
        uint256 feeBefore = BUYBACK.balance;
        uint256 payToBefore = payTo.balance;

        TacitShopV2.Listing memory l = _listing(50, 500, 1); // 0.5% fee, 5% royalty, both signed
        vm.prank(buyer);
        SHOP.buy{value: 1 ether}(l, _sign(l), recipient);

        assertEq(INormies(NORMIES).ownerOf(1), recipient, "the card reached the buyer through the live validator");
        assertEq(recv.balance - recvBefore, 0.05 ether, "the real royalty receiver got its 5%");
        assertEq(BUYBACK.balance - feeBefore, 0.005 ether, "the shop took 0.5%");
        assertEq(payToBefore + 0.945 ether, payTo.balance, "the seller got the rest");
        assertEq(address(SHOP).balance, 0, "the shop kept nothing");
    }

    /// A listing that signs less royalty than Normies asks cannot sell: a listing cannot turn a published royalty off.
    function test_live_a_listing_cannot_underpay_the_normies_royalty() public {
        _whitelistShop();
        _giveSeller(1);
        TacitShopV2.Listing memory l = _listing(50, 400, 1);
        bytes memory sig = _sign(l);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 0.05 ether, 0.04 ether));
        SHOP.buy{value: 1 ether}(l, sig, recipient);
        assertEq(INormies(NORMIES).ownerOf(1), seller);
    }
}
