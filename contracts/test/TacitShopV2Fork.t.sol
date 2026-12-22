// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {IShopPool} from "../src/TacitShop.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";
import {MockTac, MockPool, MockChain} from "./TacitShop.t.sol";

interface IErc721C {
    function ownerOf(uint256) external view returns (address);
    function transferFrom(address, address, uint256) external;
    function setApprovalForAll(address, bool) external;
    function royaltyInfo(uint256, uint256) external view returns (address, uint256);
}

interface IValidator {
    function addAccountsToList(uint48 id, uint8 listType, address[] calldata a) external;
}

/// Real Normies and AEON on a mainnet fork: the shop reads their live `royaltyInfo` and pays it. Run with `--fork-url`; skipped without one.
contract TacitShopV2ForkTest is Test {
    address constant NORMIES = 0x9Eb6E2025B64f340691e424b7fe7022fFDE12438;
    address constant AEON = 0xc374a204334d4Edd4C6a62f0867C752d65E9579c;
    address constant VALIDATOR = 0x721C008fdff27BF06E7E123956E2Fe03B63342e3;
    address constant LIST_OWNER = 0xAF8e9BDcF6463EA1f50f8f70ECF13d85a092a1Aa;

    TacitShopV2 shop;
    MockPool pool;
    address seller;
    uint256 sk;
    address buyer = address(0xB0B);
    address recipient = address(0xCAFE);
    address reserve = address(0x7E5E);
    address buyback = address(0xBBBB);

    function setUp() public {
        if (block.chainid != 1) vm.skip(true);
        (seller, sk) = makeAddrAndKey("seller");
        pool = new MockPool();
        MockTac tac = new MockTac(address(pool));
        pool.setTac(tac);
        MockChain chain = new MockChain(tac);
        address[] memory cols = new address[](2);
        cols[0] = NORMIES;
        cols[1] = AEON;
        shop = new TacitShopV2(address(this), address(tac), pool, pool.TAC_ASSET(), pool.ETH_ASSET(), reserve, buyback, address(chain), 100, cols);
        vm.deal(address(pool), 100 ether);
        vm.deal(buyer, 10 ether);
        // the Normies founder's one step: the shop joins the operator whitelist (list 181)
        address[] memory a = new address[](1);
        a[0] = address(shop);
        vm.prank(LIST_OWNER);
        IValidator(VALIDATOR).addAccountsToList(181, 1, a);
    }

    function _listing(address col, uint256 id, uint16 maxBps) internal view returns (TacitShopV2.Listing memory l) {
        l = TacitShopV2.Listing({
            collection: col, tokenId: id, seller: seller, priceTac: 1_000e18, priceEth: 1 ether, tacCommit: bytes32(uint256(1)),
            ethCommit: bytes32(uint256(2)), payTo: address(0xA11CE), expiry: uint64(block.timestamp + 1 days), nonce: 0, feeBps: 100, royaltyBps: maxBps
        });
    }

    function _giveSeller(address col, uint256 id) internal {
        address holder = IErc721C(col).ownerOf(id);
        vm.prank(holder);
        IErc721C(col).transferFrom(holder, seller, id);
        vm.prank(seller);
        IErc721C(col).setApprovalForAll(address(shop), true);
    }

    function _sign(TacitShopV2.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function test_fork_royaltyOn_reads_the_live_numbers() public view {
        (address to, uint256 amt) = shop.royaltyOn(NORMIES, 1, 1 ether);
        (address to2, uint256 amt2) = IErc721C(NORMIES).royaltyInfo(1, 1 ether);
        assertEq(to, to2);
        assertEq(amt, amt2);
        assertEq(amt, 0.05 ether, "Normies publishes 5%");
        (, uint256 a) = shop.royaltyOn(AEON, 1, 1 ether);
        assertEq(a, 0.03 ether, "AEON publishes 3%");
    }

    function test_fork_a_real_normie_sells_and_pays_its_royalty_receiver() public {
        _giveSeller(NORMIES, 1);
        (address recv,) = IErc721C(NORMIES).royaltyInfo(1, 1 ether);
        uint256 before_ = recv.balance;
        uint256 feeBefore = buyback.balance;
        TacitShopV2.Listing memory l = _listing(NORMIES, 1, 500);
        bytes memory sig = _sign(l);
        vm.prank(buyer);
        shop.buy{value: 1 ether}(l, sig, recipient);
        assertEq(IErc721C(NORMIES).ownerOf(1), recipient, "the card moved through the validator");
        assertEq(recv.balance - before_, 0.05 ether, "the real royalty receiver got 5%");
        assertEq(buyback.balance - feeBefore, 0.01 ether, "1% fee unchanged");
        assertTrue(pool.deposited(true, 0.94 ether, bytes32(uint256(2))), "seller shielded proceeds = price - fee - royalty");
    }

    function test_fork_a_normie_listing_that_allows_less_than_5_percent_is_refused() public {
        _giveSeller(NORMIES, 1);
        TacitShopV2.Listing memory l = _listing(NORMIES, 1, 400);
        bytes memory sig = _sign(l);
        vm.prank(buyer);
        vm.expectRevert();
        shop.buy{value: 1 ether}(l, sig, recipient);
        assertEq(IErc721C(NORMIES).ownerOf(1), seller);
    }
}
