// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitShop, IShopPool} from "../src/TacitShop.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";
import {
    MockTac,
    MockPool,
    MockChain,
    MockNft,
    NoopNft,
    ReentrantNft,
    Wallet1271,
    NoEth,
    LaxNft,
    GasHogWallet,
    RefusingWallet,
    ShortNft,
    StrayToken
} from "./TacitShop.t.sol";

/// A collection with an ERC-2981 royalty it can change at any time, and every way a collection can answer badly.
contract RoyaltyNft is MockNft {
    address public receiver;
    uint256 public bps;
    uint8 public mode; // 0 normal, 1 reverts, 2 burns all its gas, 3 one word, 4 returns 16 KB, 5 zero receiver, 6 returns a megabyte, 7 spends about 70,000 gas then answers

    function set(address r, uint256 b) external {
        receiver = r;
        bps = b;
    }

    function setMode(uint8 m) external {
        mode = m;
    }

    function royaltyInfo(uint256, uint256 price) external view returns (address, uint256) {
        if (mode == 1) revert("no");
        if (mode == 2) {
            while (true) {}
        }
        if (mode == 3) {
            assembly {
                mstore(0, 1)
                return(0, 32)
            }
        }
        if (mode == 4) {
            address r = receiver;
            uint256 a = price * bps / 10_000;
            assembly {
                mstore(0, r)
                mstore(0x20, a)
                return(0, 0x4000)
            }
        }
        if (mode == 6) {
            address r = receiver;
            uint256 a = price * bps / 10_000;
            assembly {
                mstore(0, r)
                mstore(0x20, a)
                return(0, 0x100000)
            }
        }
        if (mode == 5) return (address(0), price);
        if (mode == 7) {
            uint256 g0 = gasleft();
            while (g0 - gasleft() < 70_000) {}
        }
        return (receiver, price * bps / 10_000);
    }
}

/// Pays a fixed amount whatever the price is (a collection that does not scale its royalty).
contract FlatRoyaltyNft is MockNft {
    address public receiver;
    uint256 public amount;

    function set(address r, uint256 a) external {
        receiver = r;
        amount = a;
    }

    function royaltyInfo(uint256, uint256) external view returns (address, uint256) {
        return (receiver, amount);
    }
}

/// A collection whose royalty turns on who holds the card: one answer while the seller has it, another once it has moved. Nothing forbids
/// a real one from doing this, and it is the sale -- which moves the card -- that would see the second answer.
contract TwoFacedNft {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    address public held;
    uint256 public heldBps;
    address public moved;
    uint256 public movedBps;
    address internal seller_;

    constructor(address s) { seller_ = s; }
    function set(address h, uint256 hb, address m, uint256 mb) external { held = h; heldBps = hb; moved = m; movedBps = mb; }
    function mint(address to, uint256 id) external { ownerOf[id] = to; }
    function setApprovalForAll(address op, bool v) external { isApprovedForAll[msg.sender][op] = v; }
    function transferFrom(address from, address to, uint256 id) external { require(ownerOf[id] == from); ownerOf[id] = to; }

    function royaltyInfo(uint256 id, uint256 price) external view returns (address, uint256) {
        return ownerOf[id] == seller_ ? (held, price * heldBps / 10_000) : (moved, price * movedBps / 10_000);
    }
}

contract TacitShopV2Test is Test {
    TacitShopV2 shop;
    MockPool pool;
    MockTac tac;
    MockChain chain;
    MockNft nft;
    address seller;
    uint256 sk;
    address buyer = makeAddr("buyer");
    address recipient = makeAddr("recipient");
    address refundTo = makeAddr("refundTo");
    address payTo = makeAddr("payTo");
    address reserve = makeAddr("reserve");
    address buyback = makeAddr("buyback");
    address keeper = makeAddr("keeper");
    address owner = makeAddr("owner");

    bytes32 constant TAC_COMMIT = keccak256("seller tac note");
    bytes32 constant ETH_COMMIT = keccak256("seller eth note");
    bytes32 constant REFUND_COMMIT = keccak256("buyer refund note");
    uint256 constant PRICE_TAC = 100e18;
    uint256 constant PRICE_ETH = 0.5 ether;

    function setUp() public {
        (seller, sk) = makeAddrAndKey("seller");
        pool = new MockPool();
        tac = new MockTac(address(pool));
        pool.setTac(tac);
        chain = new MockChain(tac);
        nft = new MockNft();
        address[] memory cols = new address[](1);
        cols[0] = address(nft);
        shop = new TacitShopV2(owner, address(tac), pool, pool.TAC_ASSET(), pool.ETH_ASSET(), reserve, buyback, address(chain), 100, cols);
        nft.mint(seller, 7);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), true);
        vm.deal(address(pool), 100 ether);
    }

    // ───────────────────────── helpers ─────────────────────────

    function _listing() internal view returns (TacitShopV2.Listing memory l) {
        l = TacitShopV2.Listing({
            collection: address(nft),
            tokenId: 7,
            seller: seller,
            priceTac: PRICE_TAC,
            priceEth: PRICE_ETH,
            tacCommit: TAC_COMMIT,
            ethCommit: ETH_COMMIT,
            payTo: payTo,
            expiry: uint64(block.timestamp + 7 days),
            nonce: 0,
            feeBps: 100, royaltyBps: 0
        });
    }

    function _sign(TacitShopV2.Listing memory l, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function _order(TacitShopV2.Listing memory l, bool eth, address to) internal view returns (TacitShopV2.Order memory) {
        return TacitShopV2.Order({
            listing: shop.listingId(l),
            recipient: to,
            eth: eth,
            pay: eth ? l.priceEth : l.priceTac,
            refundCommit: REFUND_COMMIT,
            refundTo: refundTo,
            deadline: uint64(block.timestamp + 1 hours)
        });
    }

    function _payBox(TacitShopV2.Order memory o, uint256 amount) internal {
        pool.unwrap(o.eth, shop.boxOf(o), amount);
    }

    // ───────────────────────── private buys ─────────────────────────

    function test_fill_tac_from_pool_unwrap() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.prank(keeper);
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(tac.balanceOf(reserve), 1e18, "1% fee in TAC to the reserve");
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT), "seller paid into the pool");
        assertEq(tac.balanceOf(payTo), 0, "nothing public to the seller");
        assertEq(tac.balanceOf(address(shop)), 0);
        assertEq(tac.balanceOf(shop.boxOf(o)), 0);
        assertTrue(shop.done(o.listing));
    }

    function test_fill_eth_from_pool_unwrap() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        uint256 poolBefore = address(pool).balance;
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(buyback.balance, 0.005 ether, "1% fee in ETH to the buyback");
        assertTrue(pool.deposited(true, 0.495 ether, ETH_COMMIT));
        assertEq(address(pool).balance, poolBefore + 0.495 ether);
        assertEq(address(shop).balance, 0);
    }

    function test_fill_tac_from_chain_exit() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        pool.unwrap(false, address(chain), PRICE_TAC); // the chain holds the TAC behind its notes
        chain.credit(shop.boxOf(o), PRICE_TAC); // a landed exit to the box
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(chain.owed(shop.boxOf(o)), 0);
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT));
    }

    function test_surplus_goes_to_refund_address() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC + 3e18);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(refundTo), 3e18);
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT));
    }

    function test_underpaid_reverts_then_refund_after_deadline() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC - 1e10);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.Underpaid.selector, PRICE_TAC - 1e10, PRICE_TAC));
        shop.fill(l, sig, o);
        assertEq(nft.ownerOf(7), seller);
        vm.expectRevert(TacitShopV2.NotYet.selector);
        shop.refund(o);
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertEq(tac.balanceOf(refundTo), PRICE_TAC - 1e10, "not the committed amount: paid in public");
        assertFalse(shop.done(o.listing), "the listing is still good");
    }

    function test_lost_race_refunds_at_once_into_pool() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory a = _order(l, false, recipient);
        TacitShopV2.Order memory b = _order(l, false, makeAddr("other"));
        _payBox(a, PRICE_TAC);
        _payBox(b, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        shop.fill(l, sig, a);
        vm.expectRevert(TacitShopV2.Done.selector);
        shop.fill(l, sig, b);
        shop.refund(b); // before b's deadline: the listing is sold
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "refund back into the pool");
        assertEq(tac.balanceOf(shop.boxOf(b)), 0);
    }

    function test_late_fill_reverts_and_refunds() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        bytes memory sig = _sign(l, sk);
        vm.warp(o.deadline + 1);
        vm.expectRevert(TacitShopV2.Late.selector);
        shop.fill(l, sig, o);
        shop.refund(o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));
    }

    function test_stray_payment_after_fill_is_refundable() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        _payBox(o, PRICE_TAC); // paid twice by mistake, into the box that now exists
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_wrong_currency_in_box_is_refunded_in_public() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient); // an ETH order
        pool.unwrap(false, shop.boxOf(o), 5e18); // but TAC was sent
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertEq(tac.balanceOf(refundTo), 5e18);
    }

    function test_refund_with_nothing_reverts() public {
        TacitShopV2.Order memory o = _order(_listing(), false, recipient);
        vm.warp(o.deadline + 1);
        vm.expectRevert(TacitShopV2.Nothing.selector);
        shop.refund(o);
    }

    function test_box_cannot_be_redirected() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory mine = _order(l, false, recipient);
        _payBox(mine, PRICE_TAC);
        TacitShopV2.Order memory stolen = _order(l, false, recipient); // a copy (memory structs alias)
        stolen.recipient = makeAddr("thief");
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.Underpaid.selector, 0, PRICE_TAC));
        shop.fill(l, sig, stolen);
        stolen = _order(l, false, recipient);
        stolen.refundTo = makeAddr("thief");
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.Underpaid.selector, 0, PRICE_TAC));
        shop.fill(l, sig, stolen);
        shop.fill(l, sig, mine);
        assertEq(nft.ownerOf(7), recipient);
    }

    function test_pool_refusal_pays_seller_in_public() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        pool.setRefuse(true);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(payTo), 99e18);
        assertEq(tac.balanceOf(reserve), 1e18);
    }

    function test_reused_seller_commit_falls_back_to_public() public {
        // a second listing reusing the same proceeds note: the pool refuses the duplicate deposit, the seller is paid in public
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        nft.mint(seller, 8);
        TacitShopV2.Listing memory l2 = _listing();
        l2.tokenId = 8;
        TacitShopV2.Order memory o2 = _order(l2, false, recipient);
        _payBox(o2, PRICE_TAC);
        shop.fill(l2, _sign(l2, sk), o2);
        assertEq(tac.balanceOf(payTo), 99e18);
    }

    function test_seller_moved_card_buyer_refunded() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.prank(seller);
        nft.transferFrom(seller, makeAddr("elsewhere"), 7);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert();
        shop.fill(l, sig, o);
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_eth_refund_to_contract_that_refuses_eth() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient);
        o.refundTo = address(new NoEth());
        _payBox(o, PRICE_ETH + 1 ether);
        shop.fill(l, _sign(l, sk), o);
        assertEq(o.refundTo.balance, 1 ether, "forced through");
    }

    // ───────────────────────── listing rules ─────────────────────────

    function test_bad_signature() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        (, uint256 other) = makeAddrAndKey("other");
        bytes memory sig = _sign(l, other);
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.fill(l, sig, o);
    }

    function test_listing_fields_are_signed() public {
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        l.priceTac = 1e10; // a buyer lowering the price
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, 1e10);
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.fill(l, sig, o);
    }

    function test_smart_wallet_seller() public {
        (address walletOwner, uint256 wk) = makeAddrAndKey("walletOwner");
        Wallet1271 w = new Wallet1271(walletOwner);
        nft.mint(address(w), 9);
        vm.prank(walletOwner);
        w.approve(nft, address(shop));
        TacitShopV2.Listing memory l = _listing();
        l.seller = address(w);
        l.tokenId = 9;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, wk), o);
        assertEq(nft.ownerOf(9), recipient);
    }

    function test_cancel_and_cancelBelow() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotSeller.selector);
        shop.cancel(l);
        vm.prank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShopV2.Done.selector);
        shop.fill(l, sig, o);
        shop.refund(o); // called back: refund at once
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));

        TacitShopV2.Listing memory l2 = _listing();
        l2.nonce = 4;
        TacitShopV2.Order memory o2 = _order(l2, false, recipient);
        _payBox(o2, PRICE_TAC);
        vm.startPrank(seller);
        shop.cancelBelow(5);
        vm.expectRevert(TacitShopV2.NotHigher.selector);
        shop.cancelBelow(5);
        vm.stopPrank();
        bytes memory sig2 = _sign(l2, sk);
        vm.expectRevert(TacitShopV2.Cancelled.selector);
        shop.fill(l2, sig2, o2);
    }

    function test_expired_listing() public {
        TacitShopV2.Listing memory l = _listing();
        l.expiry = uint64(block.timestamp + 10);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.warp(block.timestamp + 11);
        vm.expectRevert(TacitShopV2.Expired.selector);
        shop.fill(l, sig, o);
    }

    function test_listing_without_expiry_never_fills() public {
        TacitShopV2.Listing memory l = _listing();
        l.expiry = 0;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.Expired.selector);
        shop.fill(l, sig, o);
    }

    function test_currency_not_accepted_and_bad_grain() public {
        TacitShopV2.Listing memory l = _listing();
        l.priceEth = 0;
        TacitShopV2.Order memory o = _order(l, true, recipient);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotForSale.selector);
        shop.fill(l, sig, o);
        l = _listing();
        l.priceTac = 100e18 + 1;
        o = _order(l, false, recipient);
        sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotForSale.selector);
        shop.fill(l, sig, o);
    }

    function test_order_pay_must_equal_price() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        o.pay = PRICE_TAC + 1e10;
        _payBox(o, PRICE_TAC + 1e10);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.fill(l, sig, o);
    }

    function test_double_fill() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, 2 * PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        shop.fill(l, sig, o);
        vm.expectRevert(TacitShopV2.Done.selector);
        shop.fill(l, sig, o);
    }

    // ───────────────────────── collections ─────────────────────────

    function test_collection_allowlist_and_open() public {
        MockNft other = new MockNft();
        other.mint(seller, 1);
        vm.prank(seller);
        other.setApprovalForAll(address(shop), true);
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(other);
        l.tokenId = 1;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotAllowed.selector);
        shop.fill(l, sig, o);
        vm.expectRevert();
        shop.allow(address(other));
        vm.expectRevert();
        shop.openToAll();
        vm.prank(owner);
        shop.openToAll();
        shop.fill(l, sig, o);
        assertEq(other.ownerOf(1), recipient);
    }

    function test_noop_collection_reverts_not_delivered() public {
        NoopNft bad = new NoopNft();
        bad.mint(seller, 1);
        vm.prank(owner);
        shop.allow(address(bad));
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(bad);
        l.tokenId = 1;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotDelivered.selector);
        shop.fill(l, sig, o);
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_reentrancy_from_collection_is_blocked() public {
        ReentrantNft bad = new ReentrantNft();
        bad.mint(seller, 1);
        vm.prank(seller);
        bad.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(bad));
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(bad);
        l.tokenId = 1;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        // a second order whose box also holds money: the collection tries to refund it mid-sale
        // (its deadline has passed, so outside a sale its refund would go through)
        TacitShopV2.Order memory victim = _order(_listing(), false, makeAddr("victim"));
        victim.deadline = uint64(block.timestamp + 10);
        _payBox(victim, PRICE_TAC);
        vm.warp(block.timestamp + 11);
        bad.arm(TacitShop(payable(address(shop))), abi.encodeCall(TacitShopV2.refund, (victim)));
        shop.fill(l, _sign(l, sk), o);
        assertTrue(bad.blocked(), "re-entry refused");
        assertEq(bad.ownerOf(1), recipient);
        assertEq(tac.balanceOf(shop.boxOf(victim)), PRICE_TAC, "victim untouched");
    }

    function test_seller_must_hold_the_card() public {
        // a holder who approved the shop, and a lax collection: an outsider signs a listing for the holder's card
        LaxNft lax = new LaxNft();
        address holder = makeAddr("holder");
        lax.mint(holder, 1);
        vm.prank(holder);
        lax.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(lax));
        TacitShopV2.Listing memory l = _listing(); // seller = the outsider (our signing key), who does not hold card 1
        l.collection = address(lax);
        l.tokenId = 1;
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.NotForSale.selector);
        shop.fill(l, sig, o);
        assertEq(lax.ownerOf(1), holder);
    }

    function test_refundDead_at_once() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.expectRevert(TacitShopV2.NotYet.selector);
        shop.refundDead(l, o); // the listing can still sell
        TacitShopV2.Listing memory other = _listing();
        other.tokenId = 99;
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.refundDead(other, o); // must be the order's own listing
        vm.prank(seller);
        nft.transferFrom(seller, makeAddr("elsewhere"), 7); // the card has gone
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_refundDead_after_cancelBelow_and_expiry() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        vm.prank(seller);
        shop.cancelBelow(1);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));

        TacitShopV2.Listing memory l2 = _listing();
        l2.nonce = 1;
        l2.expiry = uint64(block.timestamp + 10);
        TacitShopV2.Order memory o2 = _order(l2, true, recipient);
        o2.refundCommit = keccak256("second refund note");
        _payBox(o2, PRICE_ETH);
        vm.warp(block.timestamp + 11); // the listing expired; the order's own deadline is still an hour off
        shop.refundDead(l2, o2);
        assertTrue(pool.deposited(true, PRICE_ETH, o2.refundCommit));
    }

    function test_7702_seller_signs_with_its_key() public {
        vm.etch(seller, type(NoEth).runtimeCode); // the seller account now has code with no ERC-1271
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
    }

    function test_shop_is_never_a_payout_target() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        o.refundTo = address(shop);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.fill(l, sig, o);
        l.payTo = address(shop);
        o = _order(l, false, recipient);
        sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.fill(l, sig, o);
    }

    function test_events_say_shielded_or_public() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        pool.setRefuse(true);
        bytes memory sig = _sign(l, sk);
        vm.expectEmit(true, true, true, true, address(shop));
        emit TacitShopV2.Sold(o.listing, address(nft), 7, shop.orderKey(o), recipient, false, PRICE_TAC, 1e18, 0, address(0), false);
        shop.fill(l, sig, o);
    }

    function test_post_publishes_a_signed_listing() public {
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        bytes32 id = shop.listingId(l);
        vm.expectEmit(true, true, true, true, address(shop));
        emit TacitShopV2.Listed(id, address(nft), 7, l, sig);
        vm.prank(keeper); // a relay posting it for the seller
        shop.post(l, sig);

        (, uint256 other) = makeAddrAndKey("other");
        bytes memory bad = _sign(l, other);
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.post(l, bad);
        TacitShopV2.Listing memory free = _listing();
        free.priceTac = 0;
        free.priceEth = 0;
        bytes memory freeSig = _sign(free, sk);
        vm.expectRevert(TacitShopV2.NotForSale.selector);
        shop.post(free, freeSig);
        vm.prank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShopV2.Done.selector);
        shop.post(l, sig);
    }


    // ───────────────────────── after the external review ─────────────────────────

    function test_topup_cannot_push_a_refund_into_the_open() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        _payBox(o, 1); // anyone tops the box up by one wei
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "the order's pay still goes back into the pool");
        assertEq(tac.balanceOf(refundTo), 1, "only the extra wei is public");
    }

    function test_refundDead_when_the_shop_may_no_longer_move_the_card() public {
        TacitShopV2.Listing memory l = _listing();
        TacitShopV2.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        vm.expectRevert(TacitShopV2.NotYet.selector);
        shop.refundDead(l, o);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), false); // the seller keeps the card and stops the sale
        shop.refundDead(l, o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));
    }

    function test_refundDead_when_the_order_can_never_match() public {
        TacitShopV2.Listing memory l = _listing();
        l.priceEth = 0; // TAC only, but the buyer paid an ETH order
        TacitShopV2.Order memory o = _order(l, true, recipient);
        o.pay = PRICE_ETH;
        _payBox(o, PRICE_ETH);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));
    }

    function test_fillMany_a_gas_hog_cannot_starve_the_batch() public {
        GasHogWallet hog = new GasHogWallet();
        nft.mint(address(hog), 50);
        vm.prank(address(hog));
        nft.setApprovalForAll(address(shop), true);
        TacitShopV2.Listing[] memory ls = new TacitShopV2.Listing[](2);
        bytes[] memory sigs = new bytes[](2);
        TacitShopV2.Order[] memory os = new TacitShopV2.Order[](2);
        ls[0] = _listing(); ls[0].seller = address(hog); ls[0].tokenId = 50;
        ls[1] = _listing();
        sigs[0] = hex"00"; sigs[1] = _sign(ls[1], sk);
        os[0] = _order(ls[0], false, recipient); os[1] = _order(ls[1], false, recipient);
        _payBox(os[0], PRICE_TAC); _payBox(os[1], PRICE_TAC);
        bool[] memory ok = shop.fillMany{gas: 4_000_000}(ls, sigs, os);
        assertTrue(!ok[0] && ok[1], "the hog is skipped and the honest order still fills");
        assertEq(nft.ownerOf(7), recipient);
    }

    function test_rescue_sends_a_stray_token_to_the_refund_address() public {
        StrayToken t = new StrayToken();
        TacitShopV2.Order memory o = _order(_listing(), true, recipient);
        t.mint(shop.boxOf(o), 5e18);
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.rescue(o, address(tac)); // not TAC: that is refund's
        shop.rescue(o, address(t));
        assertEq(t.balanceOf(refundTo), 5e18);
        vm.expectRevert(TacitShopV2.Nothing.selector);
        shop.rescue(o, address(t));
    }

    function test_owner_calls_take_no_eth() public {
        vm.deal(address(this), 1 ether);
        vm.expectRevert(TacitShopV2.Stray.selector);
        shop.requestOwnershipHandover{value: 1}();
        shop.requestOwnershipHandover(); // without value it works as Ownable's
        vm.deal(owner, 1 ether);
        vm.prank(owner);
        vm.expectRevert(TacitShopV2.Stray.selector);
        shop.transferOwnership{value: 1}(makeAddr("next"));
    }

    function test_nonce_max_and_far_expiry_are_refused() public {
        vm.prank(seller);
        vm.expectRevert(TacitShopV2.NotHigher.selector);
        shop.cancelBelow(type(uint256).max);
        TacitShopV2.Listing memory l = _listing();
        l.nonce = type(uint256).max;
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.post(l, sig);
        l = _listing();
        l.expiry = type(uint64).max;
        sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.post(l, sig);
        l.expiry = uint64(block.timestamp + shop.MAX_LISTING_LIFE());
        shop.post(l, _sign(l, sk)); // the longest life is fine
    }

    function test_recipient_cannot_be_the_seller_or_the_collection() public {
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        vm.startPrank(buyer);
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.buy{value: PRICE_ETH}(l, sig, seller);
        vm.expectRevert(TacitShopV2.BadOrder.selector);
        shop.buy{value: PRICE_ETH}(l, sig, address(nft));
        vm.stopPrank();
    }

    function test_an_erc1271_refusal_stands() public {
        RefusingWallet w = new RefusingWallet();
        // the wallet's own address has no key, so the only way past would be the raw-key fallback: it must not be taken
        TacitShopV2.Listing memory l = _listing();
        l.seller = address(w);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.post(l, sig);
        // and an EIP-7702 account with a key: a delegate that refuses explicitly is not overridden by the key
        vm.etch(seller, address(w).code);
        TacitShopV2.Listing memory l2 = _listing();
        bytes memory sig2 = _sign(l2, sk);
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.post(l2, sig2);
    }

    function test_cancel_twice_is_refused() public {
        TacitShopV2.Listing memory l = _listing();
        vm.startPrank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShopV2.Done.selector);
        shop.cancel(l);
        vm.stopPrank();
    }

    function test_constructor_checks() public {
        address[] memory none;
        bytes32 a = pool.TAC_ASSET();
        bytes32 b = pool.ETH_ASSET();
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(address(0), address(tac), pool, a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(owner, makeAddr("notac"), pool, a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(owner, address(tac), IShopPool(makeAddr("nopool")), a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(owner, address(tac), pool, a, b, reserve, buyback, makeAddr("nochain"), 100, none);
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(owner, address(tac), pool, a, a, reserve, buyback, address(chain), 100, none);
        new TacitShopV2(owner, address(tac), pool, a, b, reserve, buyback, address(0), 100, none); // no chain is fine
    }

    function test_a_malformed_collection_reads_as_cannot_fill() public {
        ShortNft bad = new ShortNft();
        vm.prank(owner);
        shop.allow(address(bad));
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(bad);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.refundDead(l, o); // a one-byte ownerOf answer is not the seller: refunded at once, not stuck
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_stray_eth_to_shop_reverts() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(shop).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_fee_cap() public {
        address[] memory none;
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        new TacitShopV2(owner, address(tac), pool, bytes32(0), bytes32(0), reserve, buyback, address(0), 501, none);
    }

    // ───────────────────────── one-transaction public buys ─────────────────────────

    function test_buy_with_public_eth() public {
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.Underpaid.selector, 0.4 ether, PRICE_ETH));
        shop.buy{value: 0.4 ether}(l, sig, recipient);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(buyback.balance, 0.005 ether);
        assertTrue(pool.deposited(true, 0.495 ether, ETH_COMMIT));
    }

    function test_buy_with_tac_permit_in_one_tx() public {
        (address b, uint256 bk) = makeAddrAndKey("tacBuyer");
        pool.unwrap(false, b, PRICE_TAC);
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                tac.DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        b,
                        address(shop),
                        PRICE_TAC,
                        tac.nonces(b),
                        deadline
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(bk, digest);
        // someone front-runs the permit: the buy still goes through on the allowance it set
        tac.permit(b, address(shop), PRICE_TAC, deadline, v, r, s);
        vm.prank(b);
        shop.buyWithTac(l, sig, recipient, deadline, v, r, s);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(tac.balanceOf(b), 0);
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT));
    }

    function test_buy_with_tac_needs_allowance() public {
        pool.unwrap(false, buyer, PRICE_TAC);
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.prank(buyer);
        vm.expectRevert();
        shop.buyWithTac(l, sig, recipient, 0, 0, 0, 0);
    }

    // ───────────────────────── keeper batch ─────────────────────────

    function test_fillMany_skips_what_cannot_fill() public {
        nft.mint(seller, 8);
        TacitShopV2.Listing[] memory ls = new TacitShopV2.Listing[](3);
        bytes[] memory sigs = new bytes[](3);
        TacitShopV2.Order[] memory os = new TacitShopV2.Order[](3);
        ls[0] = _listing();
        ls[1] = _listing();
        ls[1].tokenId = 8;
        ls[2] = ls[0]; // the same listing again: sold by then
        for (uint256 i; i < 3; ++i) {
            sigs[i] = _sign(ls[i], sk);
            os[i] = _order(ls[i], false, i == 2 ? makeAddr("late") : recipient);
            _payBox(os[i], PRICE_TAC);
        }
        bool[] memory ok = shop.fillMany(ls, sigs, os);
        assertTrue(ok[0] && ok[1] && !ok[2]);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(nft.ownerOf(8), recipient);
        shop.refund(os[2]);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    // ───────────────────────── conservation ─────────────────────────

    function testFuzz_every_wei_lands_somewhere(uint64 units, uint64 extra, bool eth) public {
        uint256 price = (uint256(units) % 1e9 + 1) * 1e10; // up to 10 TAC/ETH
        uint256 surplus = uint256(extra) % 1e18;
        TacitShopV2.Listing memory l = _listing();
        if (eth) l.priceEth = price;
        else l.priceTac = price;
        TacitShopV2.Order memory o = _order(l, eth, recipient);
        vm.deal(address(pool), 100 ether);
        _payBox(o, price + surplus);
        uint256 poolBefore = address(pool).balance;
        shop.fill(l, _sign(l, sk), o);
        uint256 fee = shop.feeOn(price);
        assertEq(fee % 1e10, 0);
        if (eth) {
            assertEq(buyback.balance, fee);
            assertEq(refundTo.balance, surplus);
            assertEq(address(pool).balance, poolBefore + price - fee);
            assertEq(address(shop).balance, 0);
        } else {
            assertEq(tac.balanceOf(reserve), fee);
            assertEq(tac.balanceOf(refundTo), surplus);
            assertEq(tac.balanceOf(address(shop)), 0);
        }
        assertTrue(pool.deposited(eth, price - fee, eth ? ETH_COMMIT : TAC_COMMIT));
    }

    // ───────────────────────── royalties ─────────────────────────

    RoyaltyNft rnft;
    address creator = makeAddr("creator");

    function _royalty_setup(uint256 bps) internal {
        rnft = new RoyaltyNft();
        rnft.set(creator, bps);
        rnft.mint(seller, 9);
        vm.prank(seller);
        rnft.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(rnft));
    }

    /// A listing of card 9 of the royalty collection whose seller allows `maxBps`.
    function _rlisting(uint256 maxBps) internal view returns (TacitShopV2.Listing memory l) {
        l = _listing();
        l.collection = address(rnft);
        l.tokenId = 9;
        l.royaltyBps = uint16(maxBps);
    }

    function test_royalty_public_eth_buy_pays_the_creator_out_of_the_sellers_proceeds() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        uint256 poolBefore = address(pool).balance;
        vm.expectEmit(true, true, true, true, address(shop));
        emit TacitShopV2.Sold(shop.listingId(l), address(rnft), 9, bytes32(0), recipient, true, PRICE_ETH, 0.005 ether, 0.025 ether, creator, true);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        assertEq(rnft.ownerOf(9), recipient);
        assertEq(buyer.balance, 0.5 ether, "the buyer paid the listed price and no more");
        assertEq(creator.balance, 0.025 ether, "5% to the creator");
        assertEq(buyback.balance, 0.005 ether, "the fee is the same 1%");
        assertTrue(pool.deposited(true, 0.47 ether, ETH_COMMIT), "the seller is paid price - fee - royalty, shielded");
        assertEq(address(pool).balance, poolBefore + 0.47 ether);
        assertEq(address(shop).balance, 0);
    }

    function test_royalty_tac_buy_with_permit_free_allowance() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        pool.unwrap(false, buyer, PRICE_TAC);
        vm.startPrank(buyer);
        tac.approve(address(shop), PRICE_TAC);
        shop.buyWithTac(l, _sign(l, sk), recipient, 0, 0, 0, 0);
        vm.stopPrank();
        assertEq(rnft.ownerOf(9), recipient);
        assertEq(tac.balanceOf(creator), 5e18, "5 TAC to the creator");
        assertEq(tac.balanceOf(reserve), 1e18);
        assertTrue(pool.deposited(false, 94e18, TAC_COMMIT));
        assertEq(tac.balanceOf(address(shop)), 0);
    }

    function test_royalty_private_fill_from_a_box() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.prank(keeper);
        shop.fill(l, _sign(l, sk), o);
        assertEq(rnft.ownerOf(9), recipient);
        assertEq(tac.balanceOf(creator), 5e18);
        assertTrue(pool.deposited(false, 94e18, TAC_COMMIT));
        assertEq(tac.balanceOf(address(shop)), 0);
        assertEq(tac.balanceOf(shop.boxOf(o)), 0);
    }

    function test_a_listing_cannot_turn_the_royalty_off() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(0);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 5e18, 0)); // (the listing's TAC price is checked first)
        shop.post(l, sig);
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 0.025 ether, 0));
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        assertEq(rnft.ownerOf(9), seller, "nothing moved");
        assertFalse(shop.done(shop.listingId(l)));
        assertEq(creator.balance, 0);
    }

    function test_a_raised_royalty_cannot_take_more_than_the_seller_signed_and_the_buyer_is_refunded() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        bytes memory sig = _sign(l, sk);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        rnft.set(creator, 900); // the collection's owner raises it after the listing was signed
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 9e18, 5e18));
        shop.fill(l, sig, o);
        // the order can no longer fill: its box is paid back at once, into the pool, not at the deadline
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
        assertEq(rnft.ownerOf(9), seller);
        assertEq(creator.balance + tac.balanceOf(creator), 0);
    }

    /// A creator that LOWERS its royalty after a listing was signed is still paid what that listing says, and -- what matters -- the seller's
    /// wrap is the amount their note was signed to commit to. A wrap of any other amount would be taken by the pool and never be claimable.
    function test_a_lowered_royalty_still_pays_the_listings_share_so_the_sellers_wrap_is_what_it_signed() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        rnft.set(creator, 200);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(creator), 5e18, "the listing's 5%, not the collection's new 2%");
        assertTrue(pool.deposited(false, 94e18, TAC_COMMIT), "price - fee - the royalty the seller signed");
    }

    /// The same for a royalty raised but still inside the listing's share.
    function test_a_royalty_raised_within_the_listings_share_does_not_move_the_wrap() public {
        _royalty_setup(200);
        TacitShopV2.Listing memory l = _rlisting(500);
        rnft.set(creator, 400);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(creator), 5e18);
        assertTrue(pool.deposited(false, 94e18, TAC_COMMIT), "unmoved by anything the collection said");
    }

    /// A listing that pays a royalty cannot sell to nobody: a collection that stops naming a receiver stops the sale instead of
    /// letting the shop wrap an amount the seller's note does not commit to.
    function test_a_listing_that_pays_a_royalty_cannot_sell_when_no_receiver_is_named() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        bytes memory sig = _sign(l, sk);
        rnft.setMode(5); // names the zero address
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        vm.expectRevert(TacitShopV2.NoRoyaltyTo.selector);
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        // and the order can be paid back at once rather than waiting for its deadline
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_a_collection_without_royaltyInfo_pays_none() public {
        TacitShopV2.Listing memory l = _listing(); // the plain mock collection
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, _sign(l, sk), recipient);
        (address to, uint256 amount) = shop.royaltyOn(address(nft), 7, PRICE_ETH);
        assertEq(to, address(0));
        assertEq(amount, 0);
        assertTrue(pool.deposited(true, 0.495 ether, ETH_COMMIT));
    }

    function test_every_way_a_collection_can_answer_badly_reads_as_no_royalty() public {
        _royalty_setup(500);
        uint8[4] memory modes = [1, 2, 3, 5];
        for (uint256 i; i < modes.length; ++i) {
            rnft.setMode(modes[i]);
            (address to, uint256 amount) = shop.royaltyOn(address(rnft), 9, PRICE_ETH);
            assertEq(to, address(0), "no receiver");
            assertEq(amount, 0, "no amount");
        }
        // a listing that pays nothing sells through all of them; one that pays a royalty cannot (there is nobody to pay)
        // and the sale itself goes through, at the 1% fee only
        rnft.setMode(2);
        TacitShopV2.Listing memory l = _rlisting(0);
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, _sign(l, sk), recipient);
        assertEq(rnft.ownerOf(9), recipient);
        assertEq(creator.balance, 0);
        assertTrue(pool.deposited(true, 0.495 ether, ETH_COMMIT));
    }

    function test_a_long_answer_is_read_for_its_two_words_and_a_huge_one_pays_nothing_and_stops_nothing() public {
        _royalty_setup(500);
        // 16 KB of returndata: only the two words are read, and the royalty is paid
        rnft.setMode(4);
        TacitShopV2.Listing memory l = _rlisting(500);
        vm.deal(buyer, 2 ether);
        bytes memory sig = _sign(l, sk);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        assertEq(creator.balance, 0.025 ether);
        // a megabyte costs the collection more than the call's gas: read as no royalty, the sale goes through, and the shop spends no more than its limit
        rnft.mint(seller, 11);
        rnft.setMode(6);
        TacitShopV2.Listing memory l2 = _rlisting(0);
        l2.tokenId = 11;
        bytes memory sig2 = _sign(l2, sk);
        vm.prank(buyer);
        uint256 g = gasleft();
        shop.buy{value: PRICE_ETH}(l2, sig2, recipient);
        assertLt(g - gasleft(), 700_000, "what the collection answers cost the sale no more than the call's limit");
        assertEq(rnft.ownerOf(11), recipient);
        assertEq(creator.balance, 0.025 ether, "no second royalty");
    }

    /// A caller picks the gas of the sale. For a collection whose royaltyInfo is costly (about 70,000 gas), no gas limit may give a sale that went
    /// through without its royalty: either the call runs with all the gas it needs, or the sale does not happen.
    function test_no_gas_limit_gives_a_sale_without_its_royalty() public {
        _royalty_setup(500);
        rnft.setMode(7);
        TacitShopV2.Listing memory l = _rlisting(500);
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        uint256 sold;
        for (uint256 g = 150_000; g <= 700_000; g += 2_500) {
            uint256 snap = vm.snapshotState();
            vm.prank(buyer);
            (bool ok,) = address(shop).call{value: PRICE_ETH, gas: g}(abi.encodeCall(shop.buy, (l, sig, recipient)));
            if (ok) {
                ++sold;
                assertEq(creator.balance, 0.025 ether, "a sale went through without its royalty");
                assertEq(rnft.ownerOf(9), recipient);
            } else {
                assertEq(rnft.ownerOf(9), seller, "a failed sale moved the card");
                assertEq(creator.balance, 0);
            }
            vm.revertToState(snap);
        }
        assertGt(sold, 0, "the sweep never sold: the test proves nothing");
    }

    /// The sharper form of the same attack: a listing that pays NO royalty, on a collection that asks for one. Starving the
    /// collection's answer would read as "asks nothing" and let the card sell royalty-free. No gas limit may do it.
    function test_no_gas_limit_sells_a_royalty_collection_on_a_listing_that_pays_none() public {
        _royalty_setup(500);
        rnft.setMode(7); // about 70,000 gas to answer
        TacitShopV2.Listing memory l = _rlisting(0);
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        for (uint256 g = 150_000; g <= 700_000; g += 2_500) {
            uint256 snap = vm.snapshotState();
            vm.prank(buyer);
            (bool ok,) = address(shop).call{value: PRICE_ETH, gas: g}(abi.encodeCall(shop.buy, (l, sig, recipient)));
            assertFalse(ok, "a listing that pays no royalty sold a collection that asks for one");
            assertEq(rnft.ownerOf(9), seller);
            vm.revertToState(snap);
        }
    }

    function test_a_creator_that_refuses_eth_cannot_stop_a_sale() public {
        _royalty_setup(500);
        address refuser = address(new NoEth());
        rnft.set(refuser, 500);
        TacitShopV2.Listing memory l = _rlisting(500);
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, _sign(l, sk), recipient);
        assertEq(rnft.ownerOf(9), recipient);
        assertEq(refuser.balance, 0.025 ether, "the ETH was forced to it");
    }

    function test_the_shop_and_the_zero_address_are_never_royalty_receivers() public {
        _royalty_setup(500);
        rnft.set(address(shop), 500);
        (address to,) = shop.royaltyOn(address(rnft), 9, PRICE_ETH);
        assertEq(to, address(0));
        rnft.set(address(0), 500);
        (to,) = shop.royaltyOn(address(rnft), 9, PRICE_ETH);
        assertEq(to, address(0));
    }

    function test_a_royalty_under_one_unit_is_nothing_and_the_rest_is_rounded_down() public {
        _royalty_setup(500);
        (, uint256 a) = shop.royaltyOn(address(rnft), 9, 1e10 * 19); // 5% of 19 units is 0.95 of one
        assertEq(a, 0);
        (, a) = shop.royaltyOn(address(rnft), 9, 1e10 * 21); // 1.05 units
        assertEq(a, 1e10);
    }

    function test_the_most_a_listing_can_allow_is_ten_percent_and_a_greater_royalty_cannot_sell() public {
        _royalty_setup(5000); // a collection asking for 50%
        TacitShopV2.Listing memory l = _rlisting(1001);
        bytes memory bigSig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.post(l, bigSig);
        l = _rlisting(1000);
        vm.deal(buyer, 1 ether);
        bytes memory sig = _sign(l, sk);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 0.25 ether, 0.05 ether));
        shop.buy{value: PRICE_ETH}(l, sig, recipient);
        assertEq(shop.MAX_ROYALTY_BPS(), 1000);
    }

    /// A listing the shop would never fill (its share is above the ceiling, or it names nowhere to pay a refused wrap) lets a paid
    /// order be paid back at once, rather than making its buyer wait for the deadline.
    function test_an_order_on_a_listing_that_can_never_fill_is_paid_back_at_once() public {
        _royalty_setup(0);
        TacitShopV2.Listing memory l = _rlisting(1001); // above MAX_ROYALTY_BPS
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.fill(l, sig, o);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "the buyer has it back without waiting");
    }

    /// The sale asks the collection while the seller still holds the card, exactly as `royaltyOn`, `post` and `refundDead` ask it. Were it
    /// asked after the card moved, a collection could answer the sale one way and every check of it another: an order that cannot fill but
    /// that `refundDead` calls alive (its buyer's money held until the deadline), an order `refundDead` calls dead that would have filled,
    /// and a royalty paid to an address no one could see in advance.
    function test_a_collection_answers_the_sale_exactly_as_it_answers_every_check_of_it() public {
        address rHeld = address(0xBEEF1);
        address rMoved = address(0xBEEF2);
        TwoFacedNft two = new TwoFacedNft(seller);
        two.mint(seller, 3);
        vm.prank(seller);
        two.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(two));

        // asks nothing while held, a tenth of the price once moved: a listing that pays nothing must still sell
        two.set(address(0), 0, rMoved, 1000);
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(two);
        l.tokenId = 3;
        l.royaltyBps = 0;
        (address to, uint256 amount) = shop.royaltyOn(address(two), 3, PRICE_ETH);
        assertEq(to, address(0));
        assertEq(amount, 0);
        shop.post(l, _sign(l, sk));
        vm.deal(buyer, 2 ether);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l, _sign(l, sk), recipient);
        assertEq(two.ownerOf(3), recipient, "the sale read the collection as every check of it did");
        assertEq(rMoved.balance, 0, "nothing was paid on the answer only the sale could have seen");

        // and the payee is the one a pre-sale read named, not the one named after the card moves
        two.mint(seller, 4);
        two.set(rHeld, 500, rMoved, 500);
        TacitShopV2.Listing memory l2 = _listing();
        l2.collection = address(two);
        l2.tokenId = 4;
        l2.royaltyBps = 500;
        l2.nonce = 1;
        (address to2,) = shop.royaltyOn(address(two), 4, PRICE_ETH);
        assertEq(to2, rHeld);
        vm.prank(buyer);
        shop.buy{value: PRICE_ETH}(l2, _sign(l2, sk), recipient);
        assertEq(rHeld.balance, 0.025 ether, "paid to the receiver every pre-sale read named");
        assertEq(rMoved.balance, 0);
    }

    /// The owner sets the rate the shop ASKS of a new listing. It never changes what a listing already signed, because the seller's note
    /// commits to `price - fee - royalty`: a sale that took a different fee would wrap a value their proof can never reproduce.
    function test_the_owner_can_change_the_rate_asked_but_not_what_a_listing_already_pays() public {
        TacitShopV2.Listing memory l = _listing(); // signed at the deploy rate, 1%
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.prank(owner);
        shop.setFee(10); // the shop now asks a tenth of what it did
        assertEq(shop.feeBps(), 10);
        assertEq(shop.feeOn(PRICE_TAC), 0.1e18, "what the shop asks of a NEW listing");
        assertEq(shop.feeDue(PRICE_TAC, 100), 1e18, "what THIS listing pays");
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(reserve), 1e18, "the listing's own 1%, not the shop's new rate");
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT), "the value the seller's note commits to, untouched by the change");
    }

    /// A rate raised past what a listing signed stops that listing selling, and its buyer is paid back at once rather than at the deadline.
    function test_a_rate_raised_past_a_listing_stops_it_and_frees_its_buyer() public {
        TacitShopV2.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        TacitShopV2.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.prank(owner);
        shop.setFee(200);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.FeeTooHigh.selector, 200, 100));
        shop.fill(l, sig, o);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.FeeTooHigh.selector, 200, 100));
        shop.post(l, sig);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "the buyer has it back without waiting");
        assertEq(nft.ownerOf(7), seller);
    }

    /// A listing may sign any rate up to the ceiling, and the shop's own rate can never pass it.
    function test_the_fee_ceiling_holds_against_the_owner_and_against_a_listing() public {
        vm.prank(owner);
        vm.expectRevert(TacitShopV2.BadConfig.selector);
        shop.setFee(501);
        vm.prank(owner);
        shop.setFee(500);
        assertEq(shop.feeBps(), 500);

        TacitShopV2.Listing memory l = _listing();
        l.feeBps = 501;
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.post(l, sig);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.feeDue(PRICE_TAC, 501);
        vm.expectRevert(TacitShopV2.BadListing.selector);
        shop.royaltyDue(PRICE_TAC, 1001);
    }

    /// Only the owner moves the rate, and the role itself hands over (solady's two steps), so ops can pass it on.
    function test_only_the_owner_sets_the_rate_and_the_role_hands_over() public {
        vm.expectRevert();
        shop.setFee(0);

        address next = address(0xFEE0);
        vm.prank(owner);
        shop.transferOwnership(next);
        assertEq(shop.owner(), next);
        vm.prank(next);
        shop.setFee(25);
        assertEq(shop.feeBps(), 25);
        vm.prank(owner);
        vm.expectRevert();
        shop.setFee(0);
    }

    function test_the_royalty_is_part_of_what_the_seller_signs() public {
        _royalty_setup(500);
        TacitShopV2.Listing memory l = _rlisting(500);
        bytes memory sig = _sign(l, sk);
        l.royaltyBps = 1000; // a relay raising what the seller allowed
        vm.expectRevert(TacitShopV2.BadSignature.selector);
        shop.post(l, sig);
    }

    function test_fillMany_skips_an_order_whose_royalty_is_too_high() public {
        _royalty_setup(500);
        TacitShopV2.Listing[] memory ls = new TacitShopV2.Listing[](2);
        bytes[] memory sigs = new bytes[](2);
        TacitShopV2.Order[] memory os = new TacitShopV2.Order[](2);
        rnft.mint(seller, 10);
        ls[0] = _rlisting(0); // cannot sell: the creator's 5% is above 0
        ls[1] = _rlisting(500);
        ls[1].tokenId = 10;
        for (uint256 i; i < 2; ++i) {
            sigs[i] = _sign(ls[i], sk);
            os[i] = _order(ls[i], false, recipient);
            _payBox(os[i], PRICE_TAC);
        }
        bool[] memory ok = shop.fillMany(ls, sigs, os);
        assertFalse(ok[0]);
        assertTrue(ok[1]);
        assertEq(rnft.ownerOf(9), seller);
        assertEq(rnft.ownerOf(10), recipient);
    }

    function test_a_royalty_that_does_not_scale_with_the_price_is_still_bounded_by_the_listing() public {
        FlatRoyaltyNft flat = new FlatRoyaltyNft();
        flat.set(creator, 30e18); // 30 TAC on a 100 TAC sale
        flat.mint(seller, 3);
        vm.prank(seller);
        flat.setApprovalForAll(address(shop), true);
        vm.prank(owner);
        shop.allow(address(flat));
        TacitShopV2.Listing memory l = _listing();
        l.collection = address(flat);
        l.tokenId = 3;
        l.royaltyBps = 1000;
        pool.unwrap(false, buyer, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.startPrank(buyer);
        tac.approve(address(shop), PRICE_TAC);
        vm.expectRevert(abi.encodeWithSelector(TacitShopV2.RoyaltyTooHigh.selector, 30e18, 10e18));
        shop.buyWithTac(l, sig, recipient, 0, 0, 0, 0);
        vm.stopPrank();
    }

    function testFuzz_with_a_royalty_every_wei_still_lands_somewhere(uint64 units, uint16 bps, bool eth) public {
        uint256 b = uint256(bps) % 1001;
        _royalty_setup(b);
        uint256 price = (uint256(units) % 1e9 + 1) * 1e10;
        TacitShopV2.Listing memory l = _rlisting(b);
        if (eth) l.priceEth = price;
        else l.priceTac = price;
        TacitShopV2.Order memory o = _order(l, eth, recipient);
        vm.deal(address(pool), 100 ether);
        _payBox(o, price);
        uint256 poolBefore = address(pool).balance;
        shop.fill(l, _sign(l, sk), o);
        uint256 fee = shop.feeOn(price);
        (, uint256 royalty) = shop.royaltyOn(address(rnft), 9, price);
        assertEq(royalty % 1e10, 0);
        assertLe(royalty, price * b / 10_000);
        if (eth) {
            assertEq(buyback.balance, fee);
            assertEq(creator.balance, royalty);
            assertEq(address(pool).balance, poolBefore + price - fee - royalty);
            assertEq(address(shop).balance, 0);
        } else {
            assertEq(tac.balanceOf(reserve), fee);
            assertEq(tac.balanceOf(creator), royalty);
            assertEq(tac.balanceOf(address(shop)), 0);
        }
        assertTrue(pool.deposited(eth, price - fee - royalty, eth ? ETH_COMMIT : TAC_COMMIT));
    }
}
