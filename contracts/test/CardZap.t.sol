// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitShop} from "../src/TacitShop.sol";
import {CardZap, ICardShop} from "../src/CardZap.sol";
import {MockTac, MockPool, MockChain, MockNft} from "./TacitShop.t.sol";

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
    CardZap public zap;
    bytes public data;
    bool public blocked;

    function arm(CardZap z, bytes calldata d) external {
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

contract CardZapTest is Test {
    TacitShop shop;
    CardZap zap;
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
        shop = new TacitShop(owner, address(tac), pool, pool.TAC_ASSET(), pool.ETH_ASSET(), reserve, makeAddr("buyback"), address(chain), 100, cols);
        router = new MockRouter(pool);
        router.setRate(10_000e18); // 10,000 TAC per ETH
        zap = new CardZap(address(router), address(tac), address(shop));
        nft.mint(seller, 7);
        vm.prank(seller);
        nft.setApprovalForAll(address(shop), true);
        vm.deal(buyer, 10 ether);
        vm.deal(address(pool), 10 ether);
    }

    function _listing(address collection, uint256 id) internal view returns (TacitShop.Listing memory l) {
        l = TacitShop.Listing({ collection: collection, tokenId: id, seller: seller, priceTac: PRICE, priceEth: 0, tacCommit: bytes32(0), ethCommit: bytes32(0),
            payTo: seller, expiry: uint64(block.timestamp + 7 days), nonce: 0 });
    }

    function _z(TacitShop.Listing memory l) internal pure returns (ICardShop.Listing memory z) {
        z = ICardShop.Listing(l.collection, l.tokenId, l.seller, l.priceTac, l.priceEth, l.tacCommit, l.ethCommit, l.payTo, l.expiry, l.nonce);
    }

    function _sign(TacitShop.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function test_buy_with_eth_in_one_transaction() public {
        TacitShop.Listing memory l = _listing(address(nft), 7);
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

    function test_a_short_swap_reverts_everything() public {
        TacitShop.Listing memory l = _listing(address(nft), 7);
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
        TacitShop.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        vm.prank(buyer);
        vm.expectRevert(bytes("router: refused"));
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_a_sold_card_reverts_everything() public {
        TacitShop.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        vm.prank(seller);
        shop.cancel(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        vm.prank(buyer);
        vm.expectRevert(TacitShop.Done.selector);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_recipient_and_price_checks() public {
        TacitShop.Listing memory l = _listing(address(nft), 7);
        bytes memory sig = _sign(l);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0026 ether));
        address[3] memory bad = [address(zap), address(router), address(shop)];
        for (uint256 i; i < 3; ++i) {
            vm.prank(buyer);
            vm.expectRevert(CardZap.BadRecipient.selector);
            zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, bad[i]);
        }
        l.priceTac = 0;
        l.priceEth = 1 ether;
        vm.prank(buyer);
        vm.expectRevert(CardZap.NoTacPrice.selector);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
    }

    function test_the_swap_call_cannot_spend_anything_the_zap_holds() public {
        // TAC sitting at the zap (sent by mistake) cannot be pulled through the router call: the zap approves no one but the shop, and only for one purchase
        pool.unwrap(false, address(zap), 5e18);
        bytes memory pull = abi.encodeCall(MockRouter.pull, (tac, address(zap), makeAddr("thief"), 5e18));
        TacitShop.Listing memory l = _listing(address(nft), 7);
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
        TacitShop.Listing memory l = _listing(address(bad), 1);
        bytes memory sig = _sign(l);
        // the collection, called mid-purchase while the zap holds the swap's surplus, tries a purchase of its own to have the surplus refunded to itself
        bytes memory nested = abi.encodeCall(CardZap.buyWithEth, (abi.encodeCall(MockRouter.swap, (address(zap), 0)), _z(l), sig, address(bad)));
        bad.arm(zap, nested);
        bytes memory swap = abi.encodeCall(MockRouter.swap, (address(zap), 0.0030 ether)); // 30 TAC: 5 TAC of surplus held during the transfer
        vm.prank(buyer);
        zap.buyWithEth{value: 0.003 ether}(swap, _z(l), sig, recipient);
        assertTrue(bad.blocked(), "the nested call was refused");
        assertEq(bad.ownerOf(1), recipient);
        assertEq(tac.balanceOf(buyer), 5e18, "the buyer gets the whole surplus");
        assertEq(tac.balanceOf(address(bad)), 0);
    }

    function test_a_permit2_style_pull_with_the_zap_as_owner_fails() public {
        RouterWithHooks hooked = new RouterWithHooks(pool);
        CardZap z = new CardZap(address(hooked), address(tac), address(shop));
        TacitShop.Listing memory l = _listing(address(nft), 7);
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
        CardZap z = new CardZap(address(hooked), address(tac), address(shop));
        pool.unwrap(false, address(z), 5e18); // TAC already sitting at the zap
        PullingExecutor ex = new PullingExecutor();
        TacitShop.Listing memory l = _listing(address(nft), 7);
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
}
