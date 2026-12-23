// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitShop, IShopPool} from "../src/TacitShop.sol";

interface IForkTac {
    function mint(address to, uint256 amount) external;
    function balanceOf(address who) external view returns (uint256);
    function totalSupply() external view returns (uint256);
}

interface IForkNft {
    function ownerOf(uint256 id) external view returns (address);
    function transferFrom(address from, address to, uint256 id) external;
    function setApprovalForAll(address op, bool ok) external;
}

interface IForkPool {
    function depositStatus(bytes32 id) external view returns (uint8);
}

interface IForkChain {
    function owed(address who) external view returns (uint256);
}

/// TacitShop on a mainnet fork, against the live contracts it will meet: TAC, the confidential pool (its real `wrap` for TAC
/// and for ETH), the TAC reserve and the ETH buyback, the Tacit chain's `withdraw` to a box, and real Zombi, zOrgz and a
/// transmuted Zombi (hybrid) moved to a test seller. A pool unwrap to a box is what the pool's payout does: TAC minted to it
/// (the pool is TAC's minter) or ETH sent to it. A chain exit is its `owed` credit (slot 7) over the TAC the chain holds.
///   FORK_URL=https://ethereum-rpc.publicnode.com forge test --match-contract TacitShopFork -vv
contract TacitShopForkTest is Test {
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant POOL = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    bytes32 constant CTAC = 0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b;
    bytes32 constant TETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    address constant RESERVE = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;
    address constant BUYBACK = 0x6919cbEf0e70AFFA02Ae02c86c532A137154f250;
    address constant CHAIN = 0x00000000000A9147fFd8d41D152d730cA5F84E6c;
    address constant ZOMBI = 0x000000000000765241E6295cd414DEaBd647A1a1;
    address constant ZORGZ = 0x00000000008835ceF3E0D2333695f288Ee6b63A6;
    uint256 constant HYBRID = 1_001_410;
    address constant MILADY = 0x5Af0D9827E0c53E4799BB226655A1de152A425a5;      // Milady Maker: a plain ERC-721, 10,000 cards, pictures off chain

    TacitShop shop;
    address seller;
    uint256 sk;
    address recipient;
    address refundTo;
    address payTo;
    bool ready;

    function setUp() public {
        string memory url = vm.envOr("FORK_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        sk = uint256(keccak256("tacit shop fork seller"));
        seller = vm.addr(sk);
        recipient = vm.addr(uint256(keccak256("tacit shop fork recipient")));
        refundTo = vm.addr(uint256(keccak256("tacit shop fork refund")));
        payTo = vm.addr(uint256(keccak256("tacit shop fork payTo")));
        address[] memory cols = new address[](2);
        cols[0] = ZOMBI;
        cols[1] = ZORGZ;
        shop = new TacitShop(address(this), TAC, IShopPool(POOL), CTAC, TETH, RESERVE, BUYBACK, CHAIN, 100, cols);
        ready = true;
    }

    modifier forked() {
        if (!ready) vm.skip(true, "needs FORK_URL");
        _;
    }

    function _take(address nft, uint256 id) internal {
        address holder = IForkNft(nft).ownerOf(id);
        vm.prank(holder);
        IForkNft(nft).transferFrom(holder, seller, id);
        vm.prank(seller);
        IForkNft(nft).setApprovalForAll(address(shop), true);
    }

    function _liveZombi() internal view returns (uint256 id) {
        for (id = 1; id < 200; ++id) {
            try IForkNft(ZOMBI).ownerOf(id) returns (address o) {
                if (o.code.length == 0) return id;
            } catch {}
        }
        revert("no live zombi");
    }

    function _listing(address nft, uint256 id, uint256 priceTac, uint256 priceEth) internal view returns (TacitShop.Listing memory) {
        return TacitShop.Listing({
            collection: nft,
            tokenId: id,
            seller: seller,
            priceTac: priceTac,
            priceEth: priceEth,
            tacCommit: keccak256(abi.encode("tac note", nft, id)),
            ethCommit: keccak256(abi.encode("eth note", nft, id)),
            payTo: payTo,
            expiry: uint64(block.timestamp + 7 days),
            nonce: 0
        });
    }

    function _sign(TacitShop.Listing memory l) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, shop.listingId(l));
        return abi.encodePacked(r, s, v);
    }

    function _order(TacitShop.Listing memory l, bool eth) internal view returns (TacitShop.Order memory) {
        return TacitShop.Order({
            listing: shop.listingId(l),
            recipient: recipient,
            eth: eth,
            pay: eth ? l.priceEth : l.priceTac,
            refundCommit: keccak256(abi.encode("refund note", l.tokenId, eth)),
            refundTo: refundTo,
            deadline: uint64(block.timestamp + 1 hours)
        });
    }

    function _deposited(bytes32 asset, uint256 amount, bytes32 commit) internal view returns (bool) {
        return IForkPool(POOL).depositStatus(keccak256(abi.encode(asset, amount / 1e10, commit))) == 1;
    }

    function test_fork_zombi_for_shielded_tac() public forked {
        uint256 id = _liveZombi();
        _take(ZOMBI, id);
        TacitShop.Listing memory l = _listing(ZOMBI, id, 50e18, 0);
        TacitShop.Order memory o = _order(l, false);
        uint256 reserveBefore = IForkTac(TAC).balanceOf(RESERVE);
        uint256 supplyBefore = IForkTac(TAC).totalSupply();
        address box = shop.boxOf(o);
        vm.prank(POOL);
        IForkTac(TAC).mint(box, 50e18); // the pool's unwrap to the box
        shop.fill(l, _sign(l), o);
        assertEq(IForkNft(ZOMBI).ownerOf(id), recipient);
        assertEq(IForkTac(TAC).balanceOf(RESERVE) - reserveBefore, 0.5e18);
        assertTrue(_deposited(CTAC, 49.5e18, l.tacCommit), "proceeds are a live pool deposit");
        assertEq(IForkTac(TAC).totalSupply(), supplyBefore + 0.5e18, "49.5 burned back into the pool");
        assertEq(IForkTac(TAC).balanceOf(payTo), 0);
        assertEq(IForkTac(TAC).balanceOf(address(shop)), 0);
    }

    function test_fork_zorg_for_shielded_eth() public forked {
        _take(ZORGZ, 1);
        TacitShop.Listing memory l = _listing(ZORGZ, 1, 0, 0.2 ether);
        TacitShop.Order memory o = _order(l, true);
        uint256 bbBefore = BUYBACK.balance;
        uint256 poolBefore = POOL.balance;
        vm.deal(shop.boxOf(o), 0.2 ether); // the pool's unwrap to the box
        shop.fill(l, _sign(l), o);
        assertEq(IForkNft(ZORGZ).ownerOf(1), recipient);
        assertEq(BUYBACK.balance - bbBefore, 0.002 ether);
        assertEq(POOL.balance - poolBefore, 0.198 ether);
        assertTrue(_deposited(TETH, 0.198 ether, l.ethCommit), "proceeds are a live tETH deposit");
        assertEq(payTo.balance, 0);
    }

    function test_fork_hybrid_from_chain_exit() public forked {
        _take(ZOMBI, HYBRID);
        TacitShop.Listing memory l = _listing(ZOMBI, HYBRID, 25e18, 0);
        TacitShop.Order memory o = _order(l, false);
        address box = shop.boxOf(o);
        vm.store(CHAIN, keccak256(abi.encode(box, uint256(7))), bytes32(uint256(25e18))); // a landed exit to the box
        assertEq(IForkChain(CHAIN).owed(box), 25e18);
        shop.fill(l, _sign(l), o);
        assertEq(IForkNft(ZOMBI).ownerOf(HYBRID), recipient);
        assertEq(IForkChain(CHAIN).owed(box), 0);
        assertTrue(_deposited(CTAC, 24.75e18, l.tacCommit));
    }

    function test_fork_lost_race_refund_back_into_pool() public forked {
        uint256 id = _liveZombi();
        _take(ZOMBI, id);
        TacitShop.Listing memory l = _listing(ZOMBI, id, 0, 0.1 ether);
        TacitShop.Order memory o = _order(l, true);
        vm.deal(shop.boxOf(o), 0.1 ether);
        vm.prank(seller);
        shop.cancel(l);
        shop.refund(o);
        assertTrue(_deposited(TETH, 0.1 ether, o.refundCommit), "refund is a live tETH deposit");
        assertEq(refundTo.balance, 0);
    }

    function test_fork_public_eth_buy_one_tx() public forked {
        _take(ZORGZ, 2);
        TacitShop.Listing memory l = _listing(ZORGZ, 2, 0, 0.3 ether);
        address b = vm.addr(uint256(keccak256("tacit shop fork buyer")));
        vm.deal(b, 1 ether);
        bytes memory sig = _sign(l);
        vm.prank(b);
        shop.buy{value: 0.3 ether}(l, sig, b);
        assertEq(IForkNft(ZORGZ).ownerOf(2), b);
        assertTrue(_deposited(TETH, 0.297 ether, l.ethCommit));
    }

    // ── Milady Maker, a collection the shop is not built around ──
    function test_fork_milady_waits_for_the_owner_then_sells_for_eth() public forked {
        _take(MILADY, 7);
        TacitShop.Listing memory l = _listing(MILADY, 7, 0, 2 ether);
        bytes memory sig = _sign(l);
        address b = vm.addr(uint256(keccak256("tacit shop fork buyer")));
        vm.deal(b, 3 ether);
        vm.prank(b);
        vm.expectRevert(TacitShop.NotAllowed.selector);
        shop.buy{value: 2 ether}(l, sig, b);                         // refused until the owner allows the collection
        assertEq(IForkNft(MILADY).ownerOf(7), seller);
        shop.allow(MILADY);
        uint256 buybackBefore = BUYBACK.balance;
        vm.prank(b);
        shop.buy{value: 2 ether}(l, sig, b);
        assertEq(IForkNft(MILADY).ownerOf(7), b, "the real Milady contract moved the card to the buyer");
        assertTrue(_deposited(TETH, 1.98 ether, l.ethCommit), "the seller's 99% is a live pool deposit");
        assertEq(BUYBACK.balance - buybackBefore, 0.02 ether, "1% to the buyback");
    }

    function test_fork_milady_for_tac_from_a_chain_exit() public forked {
        shop.allow(MILADY);
        _take(MILADY, 9999);                                         // the last id
        TacitShop.Listing memory l = _listing(MILADY, 9999, 40e18, 0);
        TacitShop.Order memory o = _order(l, false);
        address box = shop.boxOf(o);
        vm.store(CHAIN, keccak256(abi.encode(box, uint256(7))), bytes32(uint256(40e18)));   // a landed exit to the box
        shop.fill(l, _sign(l), o);
        assertEq(IForkNft(MILADY).ownerOf(9999), recipient);
        assertEq(IForkChain(CHAIN).owed(box), 0);
        assertTrue(_deposited(CTAC, 39.6e18, l.tacCommit));
    }

    function test_fork_milady_sale_stops_when_the_seller_moves_the_card() public forked {
        shop.allow(MILADY);
        _take(MILADY, 123);
        TacitShop.Listing memory l = _listing(MILADY, 123, 0, 1 ether);
        bytes memory sig = _sign(l);
        vm.prank(seller);
        IForkNft(MILADY).transferFrom(seller, address(0xbeef), 123);   // sold elsewhere, after listing
        address b = vm.addr(uint256(keccak256("tacit shop fork buyer")));
        vm.deal(b, 2 ether);
        vm.prank(b);
        vm.expectRevert();
        shop.buy{value: 1 ether}(l, sig, b);
        assertEq(b.balance, 2 ether, "the buyer keeps the ETH");
    }
}
