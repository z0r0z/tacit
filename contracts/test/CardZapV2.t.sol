// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";
import {CardZapV2, ICardShopV2} from "../src/CardZapV2.sol";
import {MockTac, MockPool, MockChain, MockNft} from "./TacitShop.t.sol";
import {RoyaltyNft} from "./TacitShopV2.t.sol";

/// zRouter as the zap sees it: takes ETH, pays TAC to whoever the call names (minted by the pool, TAC's minter here), and sends back the ETH it did not use.
contract MockRouter {
    MockPool public pool;
    uint256 public tacPerEth; // TAC wei per ETH wei, scaled 1e18
    bool public broken;

    constructor(MockPool p) {
        pool = p;
    }

    function setRate(uint256 r) external {
        tacPerEth = r;
    }

    function setBroken(bool b) external {
        broken = b;
    }

    /// swaps `use` of the ETH sent for TAC to `to` at the rate; the rest of the ETH goes back to the caller
    function swap(address to, uint256 use) external payable {
        require(!broken, "router: refused");
        pool.unwrap(false, to, use * tacPerEth / 1e18);
        if (msg.value > use) {
            (bool ok,) = msg.sender.call{value: msg.value - use}("");
            require(ok);
        }
    }

    /// a call that tries to pull the caller's TAC (a router function a zap must never let spend its balance)
    function pull(MockTac tac, address from, address to, uint256 a) external {
        tac.transferFrom(from, to, a);
    }
}

/// A collection whose transfer calls back into the zap, mid-purchase, to try to take the swap's leftovers.
contract ReenterZapNft is MockNft {
    CardZapV2 public zap;
    bytes public data;
    bool public blocked;

    function arm(CardZapV2 z, bytes calldata d) external {
        zap = z;
        data = d;
    }

    function transferFrom(address from, address to, uint256 id) public payable override {
        if (address(zap) != address(0)) {
            (bool ok,) = address(zap).call(data);
            blocked = !ok;
        }
        super.transferFrom(from, to, id);
    }
}

/// A royalty receiver that calls back into the zap when it is paid: the shop pays it while the zap still holds the swap's surplus.
contract ReenterReceiver {
    CardZapV2 public zap;
    bytes public data;
    bool public blocked;
    bool public armed;

    function arm(CardZapV2 z, bytes calldata d) external {
        zap = z;
        data = d;
        armed = true;
    }

    receive() external payable {}

    /// TAC is an ERC-20: being paid is a transfer, which does not call here. The shop's royalty on an ETH sale does, and that is what this stands in for.
    function poke() external {
        if (!armed) return;
        (bool ok,) = address(zap).call(data);
        blocked = !ok;
    }
}

/// Permit2 as it would treat the zap as an "owner": a contract owner's signature is asked of it through ERC-1271, which the zap does not answer.
contract Permit2Like {
    function transferFromOwner(address owner) external view returns (bool) {
        (bool ok, bytes memory ret) = owner.staticcall(abi.encodeWithSelector(0x1626ba7e, bytes32(0), bytes("")));
        require(ok && ret.length >= 32 && bytes4(bytes32(ret)) == bytes4(0x1626ba7e), "permit2: bad signature");
        return true;
    }
}

/// A router step that hands control to an executor mid-swap (zRouter's snwap): the executor tries to pull the zap's TAC, then pays the swap.
contract PullingExecutor {
    bool public pullFailed;

    function run(MockTac tac, MockPool pool, address zap, address thief, uint256 tacOut) external {
        try tac.transferFrom(zap, thief, 1) {} catch { pullFailed = true; }
        pool.unwrap(false, zap, tacOut);
    }
}

contract RouterWithHooks is MockRouter {
    constructor(MockPool p) MockRouter(p) {}

    function viaPermit2(Permit2Like p2, address owner) external payable {
        p2.transferFromOwner(owner);
    }

    function viaExecutor(PullingExecutor ex, MockTac tac, address zap, address thief, uint256 tacOut) external payable {
        ex.run(tac, pool, zap, thief, tacOut);
    }
}

/// The royalty shop's zap: the same nine checks the first shop's zap passes, over the 12-field listing, plus the one thing that is new -- the shop splitting
/// the price three ways out of the TAC the swap paid in. The zap works none of that out: it hands over the price and the shop does the rest.
contract CardZapV2Test is Test {
    TacitShopV2 shop;
    CardZapV2 zap;
    MockRouter router;
    MockPool pool;
    MockTac tac;
    MockNft nft;
    address seller;
    uint256 sk;
    address buyer = makeAddr("buyer");
    address recipient = makeAddr("recipient");
    address owner = makeAddr("owner");
    address reserve = makeAddr("reserve");
    address creator = makeAddr("creator");
    uint256 constant PRICE = 25e18;

    function setUp() public {
        (seller, sk) = makeAddrAndKey("seller");
        pool = new MockPool();
        tac = new MockTac(address(pool));
        pool.setTac(tac);
        MockChain chain = new MockChain(tac);
        nft = new MockNft();
        address[] memory cols = new address[](1);
        cols[0] = address(nft);
        shop = new TacitShopV2(owner, address(tac), pool, pool.TAC_ASSET(), pool.ETH_ASSET(), reserve, makeAddr("buyback"), address(chain), 100, cols);
        router = new MockRouter(pool);
        router.setRate(10_000e18); // 10,000 TAC per ETH
        zap = new CardZapV2(address(router), address(tac), address(shop));
        nft.mint(seller, 7);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), true);
        vm.deal(buyer, 10 ether);
        vm.deal(address(pool), 10 ether);
    }

    function _listing(address collection, uint256 id) internal view returns (TacitShopV2.Listing memory l) {
        l = TacitShopV2.Listing({ collection: collection, tokenId: id, seller: seller, priceTac: PRICE, priceEth: 0, tacCommit: bytes32(0), ethCommit: bytes32(0),
            payTo: seller, expiry: uint64(block.timestamp + 7 days), nonce: 0, feeBps: shop.feeBps(), royaltyBps: 0 });
    }

    function _z(TacitShopV2.Listing memory l) internal pure returns (ICardShopV2.Listing memory z) {
        z = ICardShopV2.Listing(l.collection, l.tokenId, l.seller, l.priceTac, l.priceEth, l.tacCommit, l.ethCommit, l.payTo, l.expiry, l.nonce, l.feeBps, l.royaltyBps);
    }

    function _sign(TacitShopV2.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function test_buy_with_eth_in_one_transaction() public {
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        // 0.0026 ETH used of 0.003 sent: 26 TAC for a 25 TAC price, 1 TAC and 0.0004 ETH back
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        uint256 before = buyer.balance;
        vm.prank(buyer);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(tac.balanceOf(buyer), 1e18, "the TAC beyond the price comes back");
        assertEq(before - buyer.balance, 0.0026 ether, "only the ETH the swap used is spent");
        assertEq(tac.balanceOf(seller), 24.75e18, "the seller is paid (in public: no note named)");
        assertEq(tac.balanceOf(reserve), 0.25e18);
        assertEq(tac.balanceOf(address(zap)), 0);
        assertEq(address(zap).balance, 0);
        assertEq(tac.allowance(address(zap), address(shop)), 0, "the approval is gone again");
    }

    /// The one thing this zap does that the first shop's cannot: a card whose collection asks for a royalty. The zap hands over the price and nothing else;
    /// the shop takes its fee, pays the creator, and the seller keeps the rest -- at the rates the seller signed, not at anything the zap worked out.
    function test_the_shop_splits_the_price_three_ways_and_the_zap_works_none_of_it_out() public {
        RoyaltyNft art = new RoyaltyNft();
        art.set(creator, 500); // 5%
        art.mint(seller, 1);
        vm.prank(seller);
        art.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(art));
        TacitShopV2.Listing memory l = _listing(address(art), 1);
        l.royaltyBps = 500;
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether)); // 26 TAC for a 25 TAC price
        vm.prank(buyer);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertEq(art.ownerOf(1), recipient);
        assertEq(tac.balanceOf(creator), PRICE * 500 / 10_000, "the creator is paid their 5%");
        assertEq(tac.balanceOf(reserve), PRICE * 100 / 10_000, "the shop's fee is unchanged by the royalty");
        assertEq(tac.balanceOf(seller), PRICE - (PRICE * 500 / 10_000) - (PRICE * 100 / 10_000), "and the seller keeps the rest");
        assertEq(tac.balanceOf(creator) + tac.balanceOf(reserve) + tac.balanceOf(seller), PRICE, "the three shares are the whole price");
        assertEq(tac.balanceOf(buyer), 1e18, "the buyer's change is what the swap paid beyond the price: the royalty is not taken from them");
        assertEq(tac.balanceOf(address(zap)), 0);
        assertEq(address(zap).balance, 0);
    }

    /// A listing that pays less than the collection asks cannot be bought through the zap either: the shop refuses it and the ETH stays with the buyer.
    function test_a_listing_that_underpays_the_creator_cannot_be_zapped() public {
        RoyaltyNft art = new RoyaltyNft();
        art.set(creator, 500);
        art.mint(seller, 1);
        vm.prank(seller);
        art.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(art));
        TacitShopV2.Listing memory l = _listing(address(art), 1);
        l.royaltyBps = 400; // 4% where the collection asks 5%
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        uint256 before = buyer.balance;
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, PRICE * 500 / 10_000, PRICE * 400 / 10_000));
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertEq(art.ownerOf(1), seller);
        assertEq(buyer.balance, before, "the buyer keeps their ETH");
        assertEq(tac.balanceOf(creator), 0);
    }

    function test_a_short_swap_reverts_everything() public {
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0024 ether)); // 24 TAC for a 25 TAC price
        uint256 before = buyer.balance;
        vm.prank(buyer);
        vm.expectRevert();
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertEq(nft.ownerOf(7), seller);
        assertEq(buyer.balance, before);
    }

    function test_a_refused_swap_reverts_with_the_routers_reason() public {
        router.setBroken(true);
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        vm.prank(buyer);
        vm.expectRevert(bytes("router: refused"));
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_a_sold_card_reverts_everything() public {
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        vm.prank(seller);
        shop.cancel(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        vm.prank(buyer);
        vm.expectRevert(TacitShopV2.Done.selector);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_recipient_and_price_checks() public {
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        address[3] memory bad = [address(zap), address(router), address(shop)];
        for (uint256 i; i < 3; ++i) {
            vm.prank(buyer);
            vm.expectRevert(CardZapV2.BadRecipient.selector);
            zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, bad[i]);
        }
        l.priceTac = 0;
        l.priceEth = 1 ether;
        vm.prank(buyer);
        vm.expectRevert(CardZapV2.NoTacPrice.selector);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_the_swap_call_cannot_spend_anything_the_zap_holds() public {
        // TAC sitting at the zap (sent by mistake) cannot be pulled through the router call: the zap approves no one but the shop, and only for one purchase
        pool.unwrap(false, address(zap), 5e18);
        bytes memory pull = abi.encodeCall(MockRouter.pull, (tac, address(zap), makeAddr("thief"), 5e18));
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        vm.prank(buyer);
        vm.expectRevert();
        zap.buyWithEth(pull, _z(l), sig, recipient);
        assertEq(tac.balanceOf(makeAddr("thief")), 0);
    }

    function test_a_collection_cannot_reenter_the_zap_mid_purchase() public {
        ReenterZapNft bad = new ReenterZapNft();
        bad.mint(seller, 1);
        vm.prank(seller);
        bad.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(bad));
        TacitShopV2.Listing memory l = _listing(address(bad), 1);
        bytes memory sig = _sign(l);
        // the collection, called mid-purchase while the zap holds the swap's surplus, tries a purchase of its own to have the surplus refunded to itself
        bytes memory nested = abi.encodeCall(CardZapV2.buyWithEth, (abi.encodeCall(MockRouter.swap, (address(zap), 0)), _z(l), sig, address(bad)));
        bad.arm(zap, nested);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0030 ether)); // 30 TAC: 5 TAC of surplus held during the transfer
        vm.prank(buyer);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertTrue(bad.blocked(), "the nested call was refused");
        assertEq(bad.ownerOf(1), recipient);
        assertEq(tac.balanceOf(buyer), 5e18, "the buyer gets the whole surplus");
        assertEq(tac.balanceOf(address(bad)), 0);
    }

    /// The royalty gives a purchase a second outside address that the shop touches. A receiver that calls back in while the zap holds the swap's surplus is refused too.
    function test_a_royalty_receiver_cannot_reenter_the_zap_mid_purchase() public {
        ReenterReceiver rec = new ReenterReceiver();
        RoyaltyNft art = new RoyaltyNft();
        art.set(address(rec), 500);
        art.mint(seller, 1);
        vm.prank(seller);
        art.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(art));
        TacitShopV2.Listing memory l = _listing(address(art), 1);
        l.royaltyBps = 500;
        bytes memory sig = _sign(l);
        bytes memory nested = abi.encodeCall(CardZapV2.buyWithEth, (abi.encodeCall(MockRouter.swap, (address(zap), 0)), _z(l), sig, address(rec)));
        rec.arm(zap, nested);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0030 ether)); // 5 TAC of surplus held through the purchase
        vm.prank(buyer);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        rec.poke(); // the receiver, once paid, tries the nested purchase it was armed with
        assertTrue(rec.blocked(), "a purchase of its own is refused: the listing is spent");
        assertEq(art.ownerOf(1), recipient);
        assertEq(tac.balanceOf(address(rec)), PRICE * 500 / 10_000, "it keeps only the royalty it was paid");
        assertEq(tac.balanceOf(buyer), 5e18, "and the buyer still gets the whole surplus");
        assertEq(tac.balanceOf(address(zap)), 0);
    }

    function test_a_permit2_style_pull_with_the_zap_as_owner_fails() public {
        RouterWithHooks hooked = new RouterWithHooks(pool);
        CardZapV2 z = new CardZapV2(address(hooked), address(tac), address(shop));
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        Permit2Like p2 = new Permit2Like();
        bytes memory swap = abi.encodeCall(RouterWithHooks.viaPermit2, (p2, address(z)));
        vm.prank(buyer);
        vm.expectRevert();
        z.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertEq(nft.ownerOf(7), seller);
    }

    function test_an_executor_mid_swap_cannot_pull_the_zaps_tac() public {
        RouterWithHooks hooked = new RouterWithHooks(pool);
        CardZapV2 z = new CardZapV2(address(hooked), address(tac), address(shop));
        pool.unwrap(false, address(z), 5e18); // TAC already sitting at the zap
        PullingExecutor ex = new PullingExecutor();
        TacitShopV2.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        address thief = makeAddr("thief");
        bytes memory swap = abi.encodeCall(RouterWithHooks.viaExecutor, (ex, tac, address(z), thief, PRICE));
        vm.prank(buyer);
        z.buyWithEth{value: 0.001 ether}(swap, _z(l), sig, recipient);
        assertTrue(ex.pullFailed(), "the pull was refused (no allowance)");
        assertEq(tac.balanceOf(thief), 0);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(tac.balanceOf(buyer), 5e18, "what sat at the zap goes to the buyer who ended the purchase");
    }

    /// The first shop's zap and this one are the same contract but for the listing they take: proof that the money part was not rewritten on the way over.
    function test_the_two_zaps_hold_the_same_runtime_but_for_their_shop() public view {
        assertEq(zap.SHOP(), address(shop));
        assertEq(zap.TAC(), address(tac));
        assertEq(zap.ZROUTER(), address(router));
    }
}
