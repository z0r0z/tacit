// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {ERC721} from "solady/tokens/ERC721.sol";
import {CollectionRequests} from "../src/CollectionRequests.sol";

contract ReqTac is ERC20 {
    function name() public pure override returns (string memory) { return "Tacit Token"; }
    function symbol() public pure override returns (string memory) { return "TAC"; }
    function mint(address to, uint256 v) external { _mint(to, v); }
    function _versionHash() internal pure override returns (bytes32) { return keccak256("1"); }
}

contract ReqNft is ERC721 {
    function name() public pure override returns (string memory) { return "Nft"; }
    function symbol() public pure override returns (string memory) { return "NFT"; }
    function tokenURI(uint256) public pure override returns (string memory) { return ""; }
}

contract ReqShop {
    mapping(address => bool) public allowed;
    bool public open;
    function allow(address c) external { allowed[c] = true; }
    function openAll() external { open = true; }
}

contract NotAnNft {
    function supportsInterface(bytes4) external pure returns (bool) { return false; }
}

contract NoErc165 {}

contract CollectionRequestsTest is Test {
    ReqTac tac;
    ReqShop shop;
    CollectionRequests req;
    ReqNft nft;
    ReqNft nft2;
    address owner = address(0xA11CE);
    address sink = address(0x51C);
    address alice;
    uint256 ak;
    address bob = address(0xB0B);
    uint256 constant FEE = 1000e18;

    event Requested(address indexed collection, address indexed requester, uint256 fee, bytes memo);
    event Accepted(address indexed collection, address indexed requester);
    event Declined(address indexed collection, address indexed requester, bool refunded);
    event Reclaimed(address indexed collection, address indexed requester);

    function setUp() public {
        (alice, ak) = makeAddrAndKey("alice");
        tac = new ReqTac();
        shop = new ReqShop();
        req = new CollectionRequests(owner, address(tac), address(shop), sink, FEE);
        nft = new ReqNft();
        nft2 = new ReqNft();
        tac.mint(alice, 10_000e18);
        tac.mint(bob, 10_000e18);
        vm.prank(alice);
        tac.approve(address(req), type(uint256).max);
        vm.prank(bob);
        tac.approve(address(req), type(uint256).max);
    }

    function _pending() internal view returns (uint256) {
        return tac.balanceOf(address(req));
    }

    // ── asking ──
    function test_request_holds_the_fee_and_says_so() public {
        vm.expectEmit(true, true, false, true);
        emit Requested(address(nft), alice, FEE, bytes("https://example.org/collection"));
        vm.prank(alice);
        req.request(address(nft), "https://example.org/collection");
        assertEq(tac.balanceOf(alice), 9_000e18);
        assertEq(_pending(), FEE);
        (address who, uint64 at, CollectionRequests.State st, uint128 paid) = req.requests(address(nft));
        assertEq(who, alice); assertEq(at, block.timestamp); assertEq(uint8(st), uint8(CollectionRequests.State.Pending)); assertEq(paid, FEE);
    }

    function test_request_with_permit_is_one_step_and_survives_a_used_permit() public {
        vm.prank(alice);
        tac.approve(address(req), 0);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit(ak, alice, FEE, dl);
        vm.prank(alice);
        req.requestWithPermit(address(nft), "", dl, v, r, s);
        assertEq(_pending(), FEE);
        // the same permit again (front-run or reused) does not stop a request whose approval is there
        (uint8 v2, bytes32 r2, bytes32 s2) = _permit(ak, alice, FEE, dl);
        vm.prank(alice);
        tac.approve(address(req), FEE);
        vm.prank(alice);
        req.requestWithPermit(address(nft2), "", dl, v2, r2, s2);       // a stale permit nonce: the call to permit fails, the approval is already there
        assertEq(_pending(), 2 * FEE);
    }

    function test_request_with_a_bad_permit_and_no_approval_reverts() public {
        vm.prank(alice);
        tac.approve(address(req), 0);
        vm.prank(alice);
        vm.expectRevert();
        req.requestWithPermit(address(nft), "", block.timestamp + 1, 27, bytes32(uint256(1)), bytes32(uint256(2)));
        assertEq(_pending(), 0);
    }

    function test_what_may_not_be_asked_for() public {
        address notNft = address(new NotAnNft());
        address noErc165 = address(new NoErc165());
        vm.startPrank(alice);
        vm.expectRevert(CollectionRequests.BadCollection.selector); req.request(address(0), "");
        vm.expectRevert(CollectionRequests.BadCollection.selector); req.request(address(0xdead), "");           // no code
        vm.expectRevert(CollectionRequests.BadCollection.selector); req.request(address(tac), "");
        vm.expectRevert(CollectionRequests.BadCollection.selector); req.request(address(shop), "");
        vm.expectRevert(CollectionRequests.BadCollection.selector); req.request(address(req), "");
        vm.expectRevert(CollectionRequests.NotAnErc721.selector); req.request(notNft, "");
        vm.expectRevert(CollectionRequests.NotAnErc721.selector); req.request(noErc165, "");
        vm.expectRevert(CollectionRequests.MemoTooLong.selector); req.request(address(nft), new bytes(513));
        vm.stopPrank();
        shop.allow(address(nft2));
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.AlreadyAllowed.selector); req.request(address(nft2), "");
        assertEq(_pending(), 0);
        shop.openAll();
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.AlreadyAllowed.selector); req.request(address(nft), "");              // nothing to ask once the shop sells everything
    }

    function test_one_open_request_per_collection() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.prank(bob);
        vm.expectRevert(CollectionRequests.AlreadyOpen.selector);
        req.request(address(nft), "");
        vm.prank(owner);
        req.accept(address(nft));
        vm.prank(bob);
        vm.expectRevert(CollectionRequests.AlreadyOpen.selector);                                                   // an accepted one is not asked again
        req.request(address(nft), "");
    }

    // ── deciding ──
    function test_accept_pays_the_reserve_and_only_the_owner_can() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.prank(bob);
        vm.expectRevert();
        req.accept(address(nft));
        vm.expectEmit(true, true, false, false);
        emit Accepted(address(nft), alice);
        vm.prank(owner);
        req.accept(address(nft));
        assertEq(tac.balanceOf(sink), FEE); assertEq(_pending(), 0);
        vm.prank(owner);
        vm.expectRevert(CollectionRequests.NotPending.selector);
        req.accept(address(nft));
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.NotPending.selector);
        req.reclaim(address(nft));
    }

    function test_decline_refunds_or_keeps_and_can_be_asked_again() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.expectEmit(true, true, false, true);
        emit Declined(address(nft), alice, true);
        vm.prank(owner);
        req.decline(address(nft), true);
        assertEq(tac.balanceOf(alice), 10_000e18); assertEq(_pending(), 0); assertEq(tac.balanceOf(sink), 0);
        vm.prank(bob);
        req.request(address(nft), "again");                           // a declined collection may be asked for again
        vm.prank(owner);
        req.decline(address(nft), false);                              // a request that was not one: the reserve keeps the fee
        assertEq(tac.balanceOf(sink), FEE); assertEq(tac.balanceOf(bob), 9_000e18); assertEq(_pending(), 0);
        vm.prank(owner);
        vm.expectRevert(CollectionRequests.NotPending.selector);
        req.decline(address(nft), true);
    }

    function test_reclaim_after_the_window_by_the_requester_only() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.TooSoon.selector);
        req.reclaim(address(nft));
        skip(90 days - 1);
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.TooSoon.selector);
        req.reclaim(address(nft));
        skip(1);
        vm.prank(bob);
        vm.expectRevert(CollectionRequests.NotRequester.selector);
        req.reclaim(address(nft));
        vm.expectEmit(true, true, false, false);
        emit Reclaimed(address(nft), alice);
        vm.prank(alice);
        req.reclaim(address(nft));
        assertEq(tac.balanceOf(alice), 10_000e18); assertEq(_pending(), 0);
        vm.prank(alice);
        req.request(address(nft), "");                                  // and may ask again
        assertEq(_pending(), FEE);
        // the owner may still decide a request after the window if the requester has not taken it back
        vm.prank(owner);
        req.accept(address(nft));
    }

    // ── the fee ──
    function test_the_fee_changes_for_new_requests_and_an_open_one_keeps_what_it_paid() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.prank(bob);
        vm.expectRevert();
        req.setFee(1);
        vm.prank(owner);
        req.setFee(2500e18);
        vm.prank(bob);
        req.request(address(nft2), "");
        assertEq(tac.balanceOf(bob), 7_500e18); assertEq(_pending(), FEE + 2500e18);
        vm.prank(owner);
        req.accept(address(nft));                                       // alice's request paid 1000
        assertEq(tac.balanceOf(sink), FEE);
        vm.prank(owner);
        req.setFee(10e18);
        skip(90 days);
        vm.prank(bob);
        req.reclaim(address(nft2));                                      // bob gets the 2500 he paid back, not the current fee
        assertEq(tac.balanceOf(bob), 10_000e18); assertEq(_pending(), 0);
    }

    function test_a_request_naming_a_max_fee() public {
        vm.prank(alice);
        vm.expectRevert(CollectionRequests.BadFee.selector);
        req.request(address(nft), "", FEE - 1);
        vm.prank(alice);
        req.request(address(nft), "", FEE);
        assertEq(_pending(), FEE);
    }

    function test_the_fee_has_bounds() public {
        uint256 max = req.MAX_FEE();
        vm.startPrank(owner);
        vm.expectRevert(CollectionRequests.BadFee.selector); req.setFee(0);
        vm.expectRevert(CollectionRequests.BadFee.selector); req.setFee(max + 1);
        req.setFee(max);
        vm.stopPrank();
        vm.expectRevert(CollectionRequests.BadFee.selector);
        new CollectionRequests(owner, address(tac), address(shop), sink, 0);
    }

    // ── money never gets stuck or taken ──
    function test_held_tac_always_equals_what_open_requests_paid() public {
        ReqNft[4] memory n;
        for (uint256 i; i < 4; ++i) n[i] = new ReqNft();
        vm.prank(alice); req.request(address(n[0]), "");
        vm.prank(owner); req.setFee(300e18);
        vm.prank(bob);   req.request(address(n[1]), "");
        vm.prank(alice); req.request(address(n[2]), "");
        assertEq(_pending(), FEE + 600e18);
        vm.prank(owner); req.decline(address(n[1]), true);
        assertEq(_pending(), FEE + 300e18);
        vm.prank(owner); req.accept(address(n[0]));
        assertEq(_pending(), 300e18);
        skip(91 days);
        vm.prank(alice); req.reclaim(address(n[2]));
        assertEq(_pending(), 0);
        assertEq(tac.balanceOf(sink), FEE);
        assertEq(tac.balanceOf(alice) + tac.balanceOf(bob) + tac.balanceOf(sink), 20_000e18, "no TAC was made or lost");
    }

    function test_nothing_can_move_the_held_tac_but_the_three_calls() public {
        vm.prank(alice);
        req.request(address(nft), "");
        vm.prank(owner);
        vm.expectRevert(CollectionRequests.BadCollection.selector);
        req.rescue(address(tac), owner);
        ReqTac other = new ReqTac();
        other.mint(address(req), 5e18);
        vm.prank(owner);
        req.rescue(address(other), bob);
        assertEq(other.balanceOf(bob), 5e18); assertEq(_pending(), FEE);
        vm.prank(bob);
        vm.expectRevert();
        req.rescue(address(other), bob);
    }

    function test_no_eth_is_taken() public {
        (bool ok,) = address(req).call{value: 1 ether}("");
        assertFalse(ok);
        vm.deal(owner, 1 ether);
        vm.deal(bob, 1 ether);
        vm.prank(owner);
        vm.expectRevert(CollectionRequests.Stray.selector);
        req.transferOwnership{value: 1}(bob);
        vm.prank(owner);
        vm.expectRevert(CollectionRequests.Stray.selector);
        req.renounceOwnership{value: 1}();
        vm.prank(bob);
        vm.expectRevert(CollectionRequests.Stray.selector);
        req.requestOwnershipHandover{value: 1}();
    }

    function testFuzz_a_request_then_any_decision_returns_to_the_ledger(uint8 how, uint96 fee_) public {
        uint256 f = bound(fee_, 1e18, 50_000e18);
        vm.prank(owner);
        req.setFee(f);
        tac.mint(alice, 100_000e18);
        uint256 before = tac.balanceOf(alice) + tac.balanceOf(sink);
        vm.prank(alice);
        req.request(address(nft), "");
        if (how % 4 == 0) { vm.prank(owner); req.accept(address(nft)); }
        else if (how % 4 == 1) { vm.prank(owner); req.decline(address(nft), true); }
        else if (how % 4 == 2) { vm.prank(owner); req.decline(address(nft), false); }
        else { skip(90 days); vm.prank(alice); req.reclaim(address(nft)); }
        assertEq(_pending(), 0);
        assertEq(tac.balanceOf(alice) + tac.balanceOf(sink), before, "the fee is with the requester or the reserve, never here");
    }

    function _permit(uint256 pk, address who, uint256 value, uint256 deadline) internal view returns (uint8 v, bytes32 r, bytes32 s) {
        bytes32 structHash = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), who, address(req), value, tac.nonces(who), deadline));
        (v, r, s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", tac.DOMAIN_SEPARATOR(), structHash)));
    }
}

/// The contract against what it will meet: the real TAC (its real permit), the real shop (`allowed`, `openToAll`), real collections (ERC-165 on Zombi and Milady) and the real
/// reserve.   FORK_URL=https://ethereum-rpc.publicnode.com forge test --match-contract CollectionRequestsFork -vv
interface IRealTac {
    function mint(address to, uint256 amount) external;
    function balanceOf(address who) external view returns (uint256);
    function nonces(address who) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

contract CollectionRequestsForkTest is Test {
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant POOL = 0x000000000Ed1eabD231Be41d93b719056F7febFC;
    address constant SHOP = 0x0000000000013C24454E1172517f8aEa9856711f;
    address constant RESERVE = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;
    address constant ZOMBI = 0x000000000000765241E6295cd414DEaBd647A1a1;
    address constant MILADY = 0x5Af0D9827E0c53E4799BB226655A1de152A425a5;

    CollectionRequests req;
    address user;
    uint256 uk;
    bool ready;

    function setUp() public {
        string memory url = vm.envOr("FORK_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        (user, uk) = makeAddrAndKey("requester");
        req = new CollectionRequests(RESERVE, TAC, SHOP, RESERVE, 1000e18);
        vm.prank(POOL);
        IRealTac(TAC).mint(user, 5000e18);
        ready = true;
    }

    modifier forked() {
        if (!ready) vm.skip(true, "needs FORK_URL");
        _;
    }

    function test_fork_milady_request_with_the_real_tac_permit_then_accept() public forked {
        uint256 dl = block.timestamp + 1 hours;
        bytes32 sh = keccak256(abi.encode(keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"), user, address(req), uint256(1000e18), IRealTac(TAC).nonces(user), dl));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(uk, keccak256(abi.encodePacked("\x19\x01", IRealTac(TAC).DOMAIN_SEPARATOR(), sh)));
        vm.prank(user);
        req.requestWithPermit(MILADY, "https://www.miladymaker.net", dl, v, r, s);
        assertEq(IRealTac(TAC).balanceOf(address(req)), 1000e18);
        uint256 reserveBefore = IRealTac(TAC).balanceOf(RESERVE);
        vm.prank(RESERVE);
        req.accept(MILADY);
        assertEq(IRealTac(TAC).balanceOf(RESERVE) - reserveBefore, 1000e18, "the fee reaches the reserve");
        assertEq(IRealTac(TAC).balanceOf(address(req)), 0);
    }

    function test_fork_what_the_shop_sells_already_is_not_asked_for() public forked {
        vm.startPrank(user);
        IRealTac(TAC); // (approval not needed: the check comes first)
        vm.expectRevert(CollectionRequests.AlreadyAllowed.selector);
        req.request(ZOMBI, "");
        vm.stopPrank();
    }

    function test_fork_an_address_that_is_not_a_collection_is_refused() public forked {
        vm.startPrank(user);
        vm.expectRevert(CollectionRequests.NotAnErc721.selector);
        req.request(POOL, "");                                                   // a contract that is not a collection
        vm.stopPrank();
    }
}
