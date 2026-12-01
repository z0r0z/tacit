// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {ERC721} from "solady/tokens/ERC721.sol";
import {ECDSA} from "solady/utils/ECDSA.sol";
import {TacitShop, ShopBox, IShopPool} from "../src/TacitShop.sol";

/// TAC as the pool sees it: minted and burned by the pool, with EIP-2612 permit.
contract MockTac is ERC20 {
    address public minter;

    constructor(address m) {
        minter = m;
    }

    function name() public pure override returns (string memory) {
        return "Tacit Token";
    }

    function symbol() public pure override returns (string memory) {
        return "TAC";
    }

    function mint(address to, uint256 a) external {
        require(msg.sender == minter);
        _mint(to, a);
    }

    function burn(address from, uint256 a) external {
        require(msg.sender == minter);
        _burn(from, a);
    }

    function setMinter(address m) external {
        require(minter == address(0) || msg.sender == minter);
        minter = m;
    }
}

/// The pool's wrap (burn TAC / take ETH, a deposit per (asset, value, commit), once) and its unwrap (mint TAC / send ETH).
contract MockPool is IShopPool {
    bytes32 public constant TAC_ASSET = keccak256("tac");
    bytes32 public constant ETH_ASSET = keccak256("eth");
    MockTac public tac;
    bool public refuse;
    mapping(bytes32 => uint256) public deposits; // keccak(asset, value, commit) => count

    function setTac(MockTac t) external {
        tac = t;
    }

    function setRefuse(bool r) external {
        refuse = r;
    }

    function wrap(bytes32 assetId, uint256 amount, bytes32 commit) external payable {
        require(!refuse, "refused");
        require(amount % 1e10 == 0, "grain");
        bytes32 k = keccak256(abi.encode(assetId, amount / 1e10, commit));
        require(deposits[k] == 0, "exists");
        deposits[k] = 1;
        if (assetId == TAC_ASSET) {
            require(msg.value == 0);
            tac.burn(msg.sender, amount);
        } else if (assetId == ETH_ASSET) {
            require(msg.value == amount);
        } else {
            revert("asset");
        }
    }

    function unwrap(bool eth, address to, uint256 amount) external {
        if (eth) {
            (bool ok,) = to.call{value: amount}("");
            require(ok);
        } else {
            tac.mint(to, amount);
        }
    }

    function deposited(bool eth, uint256 amount, bytes32 commit) external view returns (bool) {
        return deposits[keccak256(abi.encode(eth ? ETH_ASSET : TAC_ASSET, amount / 1e10, commit))] != 0;
    }

    receive() external payable {}
}

/// The chain's exits: `owed` credited by a landed block, `withdraw` pays it to anyone's ask.
contract MockChain {
    MockTac public tac;
    mapping(address => uint256) public owed;

    constructor(MockTac t) {
        tac = t;
    }

    function credit(address to, uint256 a) external {
        owed[to] += a;
    }

    function withdraw(address to) external {
        uint256 a = owed[to];
        owed[to] = 0;
        tac.transfer(to, a);
    }
}

contract MockNft is ERC721 {
    function name() public pure override returns (string memory) {
        return "Card";
    }

    function symbol() public pure override returns (string memory) {
        return "CARD";
    }

    function tokenURI(uint256) public pure override returns (string memory) {
        return "";
    }

    function mint(address to, uint256 id) external {
        _mint(to, id);
    }
}

/// Says it moves the card, never does.
contract NoopNft {
    mapping(uint256 => address) public ownerOf;

    function mint(address to, uint256 id) external {
        ownerOf[id] = to;
    }

    function transferFrom(address, address, uint256) external {}
}

/// Tries to get back into the shop while moving the card.
contract ReentrantNft is MockNft {
    TacitShop public shop;
    bytes public call;
    bool public blocked;

    function arm(TacitShop s, bytes calldata c) external {
        shop = s;
        call = c;
    }

    function transferFrom(address from, address to, uint256 id) public payable override {
        if (address(shop) != address(0)) {
            (bool ok,) = address(shop).call(call);
            blocked = !ok;
        }
        super.transferFrom(from, to, id);
    }
}

/// A smart wallet seller: ERC-1271 by its owner's key.
contract Wallet1271 {
    address public owner;

    constructor(address o) {
        owner = o;
    }

    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        return ECDSA.recoverCalldata(h, sig) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }

    function approve(ERC721 nft, address op) external {
        require(msg.sender == owner);
        nft.setApprovalForAll(op, true);
    }
}

/// Refuses ETH.
contract NoEth {}

/// Moves any card its operator is approved for, whatever `from` says (a non-standard collection).
contract LaxNft is MockNft {
    function transferFrom(address, address to, uint256 id) public payable override {
        address o = ownerOf(id);
        require(isApprovedForAll(o, msg.sender));
        _transfer(o, to, id);
    }
}


/// Burns its gas in an ERC-1271 check (a hostile seller in a keeper's batch).
contract GasHogWallet {
    function isValidSignature(bytes32, bytes calldata) external view returns (bytes4) {
        uint256 x;
        while (gasleft() > 5000) x++;
        return bytes4(uint32(x));
    }
}

/// Refuses every signature through ERC-1271, explicitly.
contract RefusingWallet {
    function isValidSignature(bytes32, bytes calldata) external pure returns (bytes4) {
        return 0xffffffff;
    }
}

/// Answers ownerOf with a single byte.
contract ShortNft {
    fallback() external {
        assembly {
            mstore(0, 1)
            return(31, 1)
        }
    }
}

/// A plain token, sent to a box by mistake.
contract StrayToken is ERC20 {
    function name() public pure override returns (string memory) { return "Stray"; }
    function symbol() public pure override returns (string memory) { return "STR"; }
    function mint(address to, uint256 a) external { _mint(to, a); }
}

contract TacitShopTest is Test {
    TacitShop shop;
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
        shop = new TacitShop(owner, address(tac), pool, pool.TAC_ASSET(), pool.ETH_ASSET(), reserve, buyback, address(chain), 100, cols);
        nft.mint(seller, 7);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), true);
        vm.deal(address(pool), 100 ether);
    }

    // ───────────────────────── helpers ─────────────────────────

    function _listing() internal view returns (TacitShop.Listing memory l) {
        l = TacitShop.Listing({
            collection: address(nft),
            tokenId: 7,
            seller: seller,
            priceTac: PRICE_TAC,
            priceEth: PRICE_ETH,
            tacCommit: TAC_COMMIT,
            ethCommit: ETH_COMMIT,
            payTo: payTo,
            expiry: uint64(block.timestamp + 7 days),
            nonce: 0
        });
    }

    function _sign(TacitShop.Listing memory l, uint256 key) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function _order(TacitShop.Listing memory l, bool eth, address to) internal view returns (TacitShop.Order memory) {
        return TacitShop.Order({
            listing: shop.listingId(l),
            recipient: to,
            eth: eth,
            pay: eth ? l.priceEth : l.priceTac,
            refundCommit: REFUND_COMMIT,
            refundTo: refundTo,
            deadline: uint64(block.timestamp + 1 hours)
        });
    }

    function _payBox(TacitShop.Order memory o, uint256 amount) internal {
        pool.unwrap(o.eth, shop.boxOf(o), amount);
    }

    // ───────────────────────── private buys ─────────────────────────

    function test_fill_tac_from_pool_unwrap() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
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
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient);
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
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        pool.unwrap(false, address(chain), PRICE_TAC); // the chain holds the TAC behind its notes
        chain.credit(shop.boxOf(o), PRICE_TAC); // a landed exit to the box
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
        assertEq(chain.owed(shop.boxOf(o)), 0);
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT));
    }

    function test_surplus_goes_to_refund_address() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC + 3e18);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(refundTo), 3e18);
        assertTrue(pool.deposited(false, 99e18, TAC_COMMIT));
    }

    function test_underpaid_reverts_then_refund_after_deadline() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC - 1e10);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(abi.encodeWithSelector(TacitShop.Underpaid.selector, PRICE_TAC - 1e10, PRICE_TAC));
        shop.fill(l, sig, o);
        assertEq(nft.ownerOf(7), seller);
        vm.expectRevert(TacitShop.NotYet.selector);
        shop.refund(o);
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertEq(tac.balanceOf(refundTo), PRICE_TAC - 1e10, "not the committed amount: paid in public");
        assertFalse(shop.done(o.listing), "the listing is still good");
    }

    function test_lost_race_refunds_at_once_into_pool() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory a = _order(l, false, recipient);
        TacitShop.Order memory b = _order(l, false, makeAddr("other"));
        _payBox(a, PRICE_TAC);
        _payBox(b, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        shop.fill(l, sig, a);
        vm.expectRevert(TacitShop.Done.selector);
        shop.fill(l, sig, b);
        shop.refund(b); // before b's deadline: the listing is sold
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "refund back into the pool");
        assertEq(tac.balanceOf(shop.boxOf(b)), 0);
    }

    function test_late_fill_reverts_and_refunds() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        bytes memory sig = _sign(l, sk);
        vm.warp(o.deadline + 1);
        vm.expectRevert(TacitShop.Late.selector);
        shop.fill(l, sig, o);
        shop.refund(o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));
    }

    function test_stray_payment_after_fill_is_refundable() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        _payBox(o, PRICE_TAC); // paid twice by mistake, into the box that now exists
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_wrong_currency_in_box_is_refunded_in_public() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient); // an ETH order
        pool.unwrap(false, shop.boxOf(o), 5e18); // but TAC was sent
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertEq(tac.balanceOf(refundTo), 5e18);
    }

    function test_refund_with_nothing_reverts() public {
        TacitShop.Order memory o = _order(_listing(), false, recipient);
        vm.warp(o.deadline + 1);
        vm.expectRevert(TacitShop.Nothing.selector);
        shop.refund(o);
    }

    function test_box_cannot_be_redirected() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory mine = _order(l, false, recipient);
        _payBox(mine, PRICE_TAC);
        TacitShop.Order memory stolen = _order(l, false, recipient); // a copy (memory structs alias)
        stolen.recipient = makeAddr("thief");
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(abi.encodeWithSelector(TacitShop.Underpaid.selector, 0, PRICE_TAC));
        shop.fill(l, sig, stolen);
        stolen = _order(l, false, recipient);
        stolen.refundTo = makeAddr("thief");
        vm.expectRevert(abi.encodeWithSelector(TacitShop.Underpaid.selector, 0, PRICE_TAC));
        shop.fill(l, sig, stolen);
        shop.fill(l, sig, mine);
        assertEq(nft.ownerOf(7), recipient);
    }

    function test_pool_refusal_pays_seller_in_public() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        pool.setRefuse(true);
        shop.fill(l, _sign(l, sk), o);
        assertEq(tac.balanceOf(payTo), 99e18);
        assertEq(tac.balanceOf(reserve), 1e18);
    }

    function test_reused_seller_commit_falls_back_to_public() public {
        // a second listing reusing the same proceeds note: the pool refuses the duplicate deposit, the seller is paid in public
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        nft.mint(seller, 8);
        TacitShop.Listing memory l2 = _listing();
        l2.tokenId = 8;
        TacitShop.Order memory o2 = _order(l2, false, recipient);
        _payBox(o2, PRICE_TAC);
        shop.fill(l2, _sign(l2, sk), o2);
        assertEq(tac.balanceOf(payTo), 99e18);
    }

    function test_seller_moved_card_buyer_refunded() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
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
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient);
        o.refundTo = address(new NoEth());
        _payBox(o, PRICE_ETH + 1 ether);
        shop.fill(l, _sign(l, sk), o);
        assertEq(o.refundTo.balance, 1 ether, "forced through");
    }

    // ───────────────────────── listing rules ─────────────────────────

    function test_bad_signature() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        (, uint256 other) = makeAddrAndKey("other");
        bytes memory sig = _sign(l, other);
        vm.expectRevert(TacitShop.BadSignature.selector);
        shop.fill(l, sig, o);
    }

    function test_listing_fields_are_signed() public {
        TacitShop.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        l.priceTac = 1e10; // a buyer lowering the price
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, 1e10);
        vm.expectRevert(TacitShop.BadSignature.selector);
        shop.fill(l, sig, o);
    }

    function test_smart_wallet_seller() public {
        (address walletOwner, uint256 wk) = makeAddrAndKey("walletOwner");
        Wallet1271 w = new Wallet1271(walletOwner);
        nft.mint(address(w), 9);
        vm.prank(walletOwner);
        w.approve(nft, address(shop));
        TacitShop.Listing memory l = _listing();
        l.seller = address(w);
        l.tokenId = 9;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, wk), o);
        assertEq(nft.ownerOf(9), recipient);
    }

    function test_cancel_and_cancelBelow() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotSeller.selector);
        shop.cancel(l);
        vm.prank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShop.Done.selector);
        shop.fill(l, sig, o);
        shop.refund(o); // called back: refund at once
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));

        TacitShop.Listing memory l2 = _listing();
        l2.nonce = 4;
        TacitShop.Order memory o2 = _order(l2, false, recipient);
        _payBox(o2, PRICE_TAC);
        vm.startPrank(seller);
        shop.cancelBelow(5);
        vm.expectRevert(TacitShop.NotHigher.selector);
        shop.cancelBelow(5);
        vm.stopPrank();
        bytes memory sig2 = _sign(l2, sk);
        vm.expectRevert(TacitShop.Cancelled.selector);
        shop.fill(l2, sig2, o2);
    }

    function test_expired_listing() public {
        TacitShop.Listing memory l = _listing();
        l.expiry = uint64(block.timestamp + 10);
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.warp(block.timestamp + 11);
        vm.expectRevert(TacitShop.Expired.selector);
        shop.fill(l, sig, o);
    }

    function test_listing_without_expiry_never_fills() public {
        TacitShop.Listing memory l = _listing();
        l.expiry = 0;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.Expired.selector);
        shop.fill(l, sig, o);
    }

    function test_currency_not_accepted_and_bad_grain() public {
        TacitShop.Listing memory l = _listing();
        l.priceEth = 0;
        TacitShop.Order memory o = _order(l, true, recipient);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotForSale.selector);
        shop.fill(l, sig, o);
        l = _listing();
        l.priceTac = 100e18 + 1;
        o = _order(l, false, recipient);
        sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotForSale.selector);
        shop.fill(l, sig, o);
    }

    function test_order_pay_must_equal_price() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        o.pay = PRICE_TAC + 1e10;
        _payBox(o, PRICE_TAC + 1e10);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.fill(l, sig, o);
    }

    function test_double_fill() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, 2 * PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        shop.fill(l, sig, o);
        vm.expectRevert(TacitShop.Done.selector);
        shop.fill(l, sig, o);
    }

    // ───────────────────────── collections ─────────────────────────

    function test_collection_allowlist_and_open() public {
        MockNft other = new MockNft();
        other.mint(seller, 1);
        vm.prank(seller);
        other.setApprovalForAll(address(shop), true);
        TacitShop.Listing memory l = _listing();
        l.collection = address(other);
        l.tokenId = 1;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotAllowed.selector);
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
        TacitShop.Listing memory l = _listing();
        l.collection = address(bad);
        l.tokenId = 1;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotDelivered.selector);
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
        TacitShop.Listing memory l = _listing();
        l.collection = address(bad);
        l.tokenId = 1;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        // a second order whose box also holds money: the collection tries to refund it mid-sale
        // (its deadline has passed, so outside a sale its refund would go through)
        TacitShop.Order memory victim = _order(_listing(), false, makeAddr("victim"));
        victim.deadline = uint64(block.timestamp + 10);
        _payBox(victim, PRICE_TAC);
        vm.warp(block.timestamp + 11);
        bad.arm(shop, abi.encodeCall(TacitShop.refund, (victim)));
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
        TacitShop.Listing memory l = _listing(); // seller = the outsider (our signing key), who does not hold card 1
        l.collection = address(lax);
        l.tokenId = 1;
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.NotForSale.selector);
        shop.fill(l, sig, o);
        assertEq(lax.ownerOf(1), holder);
    }

    function test_refundDead_at_once() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        vm.expectRevert(TacitShop.NotYet.selector);
        shop.refundDead(l, o); // the listing can still sell
        TacitShop.Listing memory other = _listing();
        other.tokenId = 99;
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.refundDead(other, o); // must be the order's own listing
        vm.prank(seller);
        nft.transferFrom(seller, makeAddr("elsewhere"), 7); // the card has gone
        shop.refundDead(l, o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT));
    }

    function test_refundDead_after_cancelBelow_and_expiry() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        vm.prank(seller);
        shop.cancelBelow(1);
        shop.refundDead(l, o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));

        TacitShop.Listing memory l2 = _listing();
        l2.nonce = 1;
        l2.expiry = uint64(block.timestamp + 10);
        TacitShop.Order memory o2 = _order(l2, true, recipient);
        o2.refundCommit = keccak256("second refund note");
        _payBox(o2, PRICE_ETH);
        vm.warp(block.timestamp + 11); // the listing expired; the order's own deadline is still an hour off
        shop.refundDead(l2, o2);
        assertTrue(pool.deposited(true, PRICE_ETH, o2.refundCommit));
    }

    function test_7702_seller_signs_with_its_key() public {
        vm.etch(seller, type(NoEth).runtimeCode); // the seller account now has code with no ERC-1271
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        shop.fill(l, _sign(l, sk), o);
        assertEq(nft.ownerOf(7), recipient);
    }

    function test_shop_is_never_a_payout_target() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        o.refundTo = address(shop);
        _payBox(o, PRICE_TAC);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.fill(l, sig, o);
        l.payTo = address(shop);
        o = _order(l, false, recipient);
        sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadListing.selector);
        shop.fill(l, sig, o);
    }

    function test_events_say_shielded_or_public() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        pool.setRefuse(true);
        bytes memory sig = _sign(l, sk);
        vm.expectEmit(true, true, true, true, address(shop));
        emit TacitShop.Sold(o.listing, address(nft), 7, shop.orderKey(o), recipient, false, PRICE_TAC, 1e18, false);
        shop.fill(l, sig, o);
    }

    function test_post_publishes_a_signed_listing() public {
        TacitShop.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        bytes32 id = shop.listingId(l);
        vm.expectEmit(true, true, true, true, address(shop));
        emit TacitShop.Listed(id, address(nft), 7, l, sig);
        vm.prank(keeper); // a relay posting it for the seller
        shop.post(l, sig);

        (, uint256 other) = makeAddrAndKey("other");
        bytes memory bad = _sign(l, other);
        vm.expectRevert(TacitShop.BadSignature.selector);
        shop.post(l, bad);
        TacitShop.Listing memory free = _listing();
        free.priceTac = 0;
        free.priceEth = 0;
        bytes memory freeSig = _sign(free, sk);
        vm.expectRevert(TacitShop.NotForSale.selector);
        shop.post(free, freeSig);
        vm.prank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShop.Done.selector);
        shop.post(l, sig);
    }


    // ───────────────────────── after the external review ─────────────────────────

    function test_topup_cannot_push_a_refund_into_the_open() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, false, recipient);
        _payBox(o, PRICE_TAC);
        _payBox(o, 1); // anyone tops the box up by one wei
        vm.warp(o.deadline + 1);
        shop.refund(o);
        assertTrue(pool.deposited(false, PRICE_TAC, REFUND_COMMIT), "the order's pay still goes back into the pool");
        assertEq(tac.balanceOf(refundTo), 1, "only the extra wei is public");
    }

    function test_refundDead_when_the_shop_may_no_longer_move_the_card() public {
        TacitShop.Listing memory l = _listing();
        TacitShop.Order memory o = _order(l, true, recipient);
        _payBox(o, PRICE_ETH);
        vm.expectRevert(TacitShop.NotYet.selector);
        shop.refundDead(l, o);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), false); // the seller keeps the card and stops the sale
        shop.refundDead(l, o);
        assertTrue(pool.deposited(true, PRICE_ETH, REFUND_COMMIT));
    }

    function test_refundDead_when_the_order_can_never_match() public {
        TacitShop.Listing memory l = _listing();
        l.priceEth = 0; // TAC only, but the buyer paid an ETH order
        TacitShop.Order memory o = _order(l, true, recipient);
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
        TacitShop.Listing[] memory ls = new TacitShop.Listing[](2);
        bytes[] memory sigs = new bytes[](2);
        TacitShop.Order[] memory os = new TacitShop.Order[](2);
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
        TacitShop.Order memory o = _order(_listing(), true, recipient);
        t.mint(shop.boxOf(o), 5e18);
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.rescue(o, address(tac)); // not TAC: that is refund's
        shop.rescue(o, address(t));
        assertEq(t.balanceOf(refundTo), 5e18);
        vm.expectRevert(TacitShop.Nothing.selector);
        shop.rescue(o, address(t));
    }

    function test_owner_calls_take_no_eth() public {
        vm.deal(address(this), 1 ether);
        vm.expectRevert(TacitShop.Stray.selector);
        shop.requestOwnershipHandover{value: 1}();
        shop.requestOwnershipHandover(); // without value it works as Ownable's
        vm.deal(owner, 1 ether);
        vm.prank(owner);
        vm.expectRevert(TacitShop.Stray.selector);
        shop.transferOwnership{value: 1}(makeAddr("next"));
    }

    function test_nonce_max_and_far_expiry_are_refused() public {
        vm.prank(seller);
        vm.expectRevert(TacitShop.NotHigher.selector);
        shop.cancelBelow(type(uint256).max);
        TacitShop.Listing memory l = _listing();
        l.nonce = type(uint256).max;
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadListing.selector);
        shop.post(l, sig);
        l = _listing();
        l.expiry = type(uint64).max;
        sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadListing.selector);
        shop.post(l, sig);
        l.expiry = uint64(block.timestamp + shop.MAX_LISTING_LIFE());
        shop.post(l, _sign(l, sk)); // the longest life is fine
    }

    function test_recipient_cannot_be_the_seller_or_the_collection() public {
        TacitShop.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        vm.startPrank(buyer);
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.buy{value: PRICE_ETH}(l, sig, seller);
        vm.expectRevert(TacitShop.BadOrder.selector);
        shop.buy{value: PRICE_ETH}(l, sig, address(nft));
        vm.stopPrank();
    }

    function test_an_erc1271_refusal_stands() public {
        RefusingWallet w = new RefusingWallet();
        // the wallet's own address has no key, so the only way past would be the raw-key fallback: it must not be taken
        TacitShop.Listing memory l = _listing();
        l.seller = address(w);
        bytes memory sig = _sign(l, sk);
        vm.expectRevert(TacitShop.BadSignature.selector);
        shop.post(l, sig);
        // and an EIP-7702 account with a key: a delegate that refuses explicitly is not overridden by the key
        vm.etch(seller, address(w).code);
        TacitShop.Listing memory l2 = _listing();
        bytes memory sig2 = _sign(l2, sk);
        vm.expectRevert(TacitShop.BadSignature.selector);
        shop.post(l2, sig2);
    }

    function test_cancel_twice_is_refused() public {
        TacitShop.Listing memory l = _listing();
        vm.startPrank(seller);
        shop.cancel(l);
        vm.expectRevert(TacitShop.Done.selector);
        shop.cancel(l);
        vm.stopPrank();
    }

    function test_constructor_checks() public {
        address[] memory none;
        bytes32 a = pool.TAC_ASSET();
        bytes32 b = pool.ETH_ASSET();
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(address(0), address(tac), pool, a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(owner, makeAddr("notac"), pool, a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(owner, address(tac), IShopPool(makeAddr("nopool")), a, b, reserve, buyback, address(chain), 100, none);
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(owner, address(tac), pool, a, b, reserve, buyback, makeAddr("nochain"), 100, none);
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(owner, address(tac), pool, a, a, reserve, buyback, address(chain), 100, none);
        new TacitShop(owner, address(tac), pool, a, b, reserve, buyback, address(0), 100, none); // no chain is fine
    }

    function test_a_malformed_collection_reads_as_cannot_fill() public {
        ShortNft bad = new ShortNft();
        vm.prank(owner);
        shop.allow(address(bad));
        TacitShop.Listing memory l = _listing();
        l.collection = address(bad);
        TacitShop.Order memory o = _order(l, false, recipient);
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
        vm.expectRevert(TacitShop.BadConfig.selector);
        new TacitShop(owner, address(tac), pool, bytes32(0), bytes32(0), reserve, buyback, address(0), 501, none);
    }

    // ───────────────────────── one-transaction public buys ─────────────────────────

    function test_buy_with_public_eth() public {
        TacitShop.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.deal(buyer, 1 ether);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(TacitShop.Underpaid.selector, 0.4 ether, PRICE_ETH));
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
        TacitShop.Listing memory l = _listing();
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
        TacitShop.Listing memory l = _listing();
        bytes memory sig = _sign(l, sk);
        vm.prank(buyer);
        vm.expectRevert();
        shop.buyWithTac(l, sig, recipient, 0, 0, 0, 0);
    }

    // ───────────────────────── keeper batch ─────────────────────────

    function test_fillMany_skips_what_cannot_fill() public {
        nft.mint(seller, 8);
        TacitShop.Listing[] memory ls = new TacitShop.Listing[](3);
        bytes[] memory sigs = new bytes[](3);
        TacitShop.Order[] memory os = new TacitShop.Order[](3);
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
        TacitShop.Listing memory l = _listing();
        if (eth) l.priceEth = price;
        else l.priceTac = price;
        TacitShop.Order memory o = _order(l, eth, recipient);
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
}
