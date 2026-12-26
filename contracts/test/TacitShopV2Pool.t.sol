// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import {IShopPool} from "../src/TacitShop.sol";
import {TacitShopV2} from "../src/TacitShopV2.sol";

interface IPoolRead {
    function depositStatus(bytes32 id) external view returns (uint8);
    function wrap(bytes32 assetId, uint256 amount, bytes32 commit) external payable;
}

/// A collection whose ERC-2981 royalty the owner can change, as a real one can.
contract Coll {
    mapping(uint256 => address) public ownerOf;
    mapping(address => mapping(address => bool)) public isApprovedForAll;
    address public recv;
    uint256 public bps;

    function set(address r, uint256 b) external { recv = r; bps = b; }
    function mint(address to, uint256 id) external { ownerOf[id] = to; }
    function setApprovalForAll(address op, bool v) external { isApprovedForAll[msg.sender][op] = v; }
    function transferFrom(address from, address to, uint256 id) external { require(ownerOf[id] == from); ownerOf[id] = to; }
    function royaltyInfo(uint256, uint256 price) external view returns (address, uint256) { return (recv, price * bps / 10_000); }
}

/// The seller's proceeds are wrapped into the REAL confidential pool. The seller's note commits to the value the
/// seller worked out when signing. If the collection's royalty is not exactly what it was then, the shop wraps a
/// different value under that same commitment: the pool takes it, and the id the seller's proof reproduces was
/// never registered.
contract StrandShopTest is Test {
    address constant POOL_ADDR = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    bytes32 constant ETH_ASSET = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    bytes32 constant TAC_ASSET = 0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b;
    uint256 constant UNIT = 1e10;
    uint256 constant PRICE = 1 ether;

    TacitShopV2 shop;
    Coll coll;
    address seller;
    uint256 sk;
    address creator = address(0xC0FFEE);
    address buyer = address(0xB0B);

    function setUp() public {
        if (block.chainid != 1) vm.skip(true);
        (seller, sk) = makeAddrAndKey("seller");
        coll = new Coll();
        address[] memory cols = new address[](1);
        cols[0] = address(coll);
        shop = new TacitShopV2(
            address(this), TAC, IShopPool(POOL_ADDR), TAC_ASSET, ETH_ASSET,
            address(0x7E5E), address(0xBBBB), address(0), 100, cols
        );
        coll.mint(seller, 1);
        vm.prank(seller);
        coll.setApprovalForAll(address(shop), true);
        vm.deal(buyer, 10 ether);
    }

    function _hash3(bytes32 a, uint256 b, bytes32 c) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked(a, b, c));
    }

    function _buy(uint16 maxBps, bytes32 commit) internal {
        TacitShopV2.Listing memory l = TacitShopV2.Listing({
            collection: address(coll), tokenId: 1, seller: seller, priceTac: 0, priceEth: PRICE,
            tacCommit: bytes32(0), ethCommit: commit, payTo: address(0xA11CE),
            expiry: uint64(block.timestamp + 1 days), nonce: 0, feeBps: 100, royaltyBps: maxBps
        });
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(sk, shop.listingId(l));
        vm.prank(buyer);
        shop.buy{value: PRICE}(l, abi.encodePacked(r, s, v), address(0xCAFE));
    }

    /// Whatever the collection answers at the time of the sale, AND whatever rate the shop's owner moves the fee to, the value wrapped for
    /// the seller is the one their listing fixes, so the id their proof reproduces is the id the pool registered. A wrap of any other value
    /// is taken by the pool and never claimable again. These are the only two levers that touch a seller's proceeds.
    function test_the_sellers_wrap_is_always_the_value_their_listing_fixed(uint16 signed_, uint16 moved, bool lower, uint16 newFee) public {
        signed_ = uint16(bound(signed_, 0, 1000));
        moved = uint16(bound(moved, 0, 1000));
        newFee = uint16(bound(newFee, 0, 100)); // a rate above what the listing signed stops it selling; tested in the unit suite
        uint256 due = (PRICE * signed_ / 10_000);
        due -= due % UNIT;
        uint256 committedValue = (PRICE - 0.01 ether - due) / UNIT; // the listing's own 1% fee, not the shop's new rate
        bytes32 commit = keccak256(abi.encode("seller note", signed_, moved, lower, newFee));

        shop.setFee(newFee); // the owner moves the rate the shop asks, after the listing was signed
        coll.set(creator, signed_);
        // the creator moves the rate after the listing is signed, either way
        coll.set(creator, lower ? (moved > signed_ ? signed_ : moved) : moved);
        bool asksMore = (PRICE * (lower ? (moved > signed_ ? signed_ : moved) : moved) / 10_000) - ((PRICE * (lower ? (moved > signed_ ? signed_ : moved) : moved) / 10_000) % UNIT) > due;

        try this.buyFor(signed_, commit) {
            assertFalse(asksMore, "a collection asking more than the listing pays must not sell");
            assertEq(
                IPoolRead(POOL_ADDR).depositStatus(_hash3(ETH_ASSET, committedValue, commit)), 1,
                "the seller can claim their proceeds: the pool registered the value their note commits to"
            );
        } catch {
            assertTrue(asksMore, "the sale failed for a reason other than a collection asking more than the listing pays");
        }
    }

    function buyFor(uint16 bps, bytes32 commit) external {
        _buy(bps, commit);
    }

    /// The seller signs a 5% cap while the collection asks 5%, and commits to 94% of the price. The creator then
    /// LOWERS the royalty to 3%. The sale still goes through, and 96% is wrapped under the seller's commitment.
    function test_a_lowered_royalty_leaves_the_sellers_proceeds_claimable() public {
        coll.set(creator, 500);
        bytes32 commit = keccak256("the seller's note: 0.94 ETH");
        uint256 committedValue = (PRICE - 0.01 ether - 0.05 ether) / UNIT; // price - fee - 5% royalty

        uint256 cBefore = creator.balance;
        coll.set(creator, 300); // the creator lowers the royalty after the listing was signed
        _buy(500, commit);

        assertEq(
            IPoolRead(POOL_ADDR).depositStatus(_hash3(ETH_ASSET, committedValue, commit)), 1,
            "the seller's proceeds are claimable under the note they signed"
        );
        assertEq(creator.balance - cBefore, 0.05 ether, "the listing's 5% is paid, not the collection's new 3%");
    }

    /// The same loss with the royalty RAISED but still inside the cap the seller signed.
    function test_a_raised_royalty_inside_the_listings_share_is_claimable_too() public {
        coll.set(creator, 300);
        bytes32 commit = keccak256("the seller's note: 0.96 ETH");
        uint256 committedValue = (PRICE - 0.01 ether - 0.03 ether) / UNIT;

        coll.set(creator, 500); // still <= the 1000 bps the seller signed
        committedValue = (PRICE - 0.01 ether - 0.10 ether) / UNIT; // the listing's own share, which is what the note commits to
        _buy(1000, commit);

        assertEq(IPoolRead(POOL_ADDR).depositStatus(_hash3(ETH_ASSET, committedValue, commit)), 1, "claimable");
    }

    /// Unchanged royalty: the wrap matches, which is the only safe case.
    function test_an_unchanged_royalty_is_claimable() public {
        coll.set(creator, 500);
        bytes32 commit = keccak256("the seller's note: 0.94 ETH, unchanged");
        uint256 committedValue = (PRICE - 0.01 ether - 0.05 ether) / UNIT;
        _buy(500, commit);
        assertEq(IPoolRead(POOL_ADDR).depositStatus(_hash3(ETH_ASSET, committedValue, commit)), 1, "claimable");
    }
}

contract TacitShopV2PoolTest is Test {
    // The fact the whole design rests on: the pool takes a wrap for whatever value it is handed under a commitment. It cannot
    // check the value against the note, so a wrap of a value the note does not commit to is accepted and never claimable again.
    // Every amount the shop wraps must therefore be fixed by what a signer signed, never by what a collection answers at sale time.
    IPoolRead constant POOL = IPoolRead(0x000000000Ed1eabD231Be41d93b719056F7febFC);
    bytes32 constant ETH_ASSET = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;

    function test_the_live_pool_takes_any_amount_under_one_commitment() public {
        if (block.chainid != 1) vm.skip(true);
        bytes32 commit = keccak256("a seller's note, committing to 0.99 ETH");
        address payer = address(0xA11CE);
        vm.deal(payer, 10 ether);

        // what the seller's note commits to
        vm.prank(payer);
        POOL.wrap{value: 0.99 ether}(ETH_ASSET, 0.99 ether, commit);

        // the SAME commitment, a different amount: if the pool bound amount to commitment this must revert
        vm.prank(payer);
        POOL.wrap{value: 0.97 ether}(ETH_ASSET, 0.97 ether, commit);

        emit log_string("the live pool accepted a second, different amount under the same commitment");
    }
}
