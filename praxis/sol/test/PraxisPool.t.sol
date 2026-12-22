// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";
import {PraxisPool, ICanonicalAssetFactory} from "../src/PraxisPool.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
}

interface IToken {
    function MINTER() external view returns (address);
    function decimals() external view returns (uint8);
    function symbol() external view returns (string memory);
    function totalSupply() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
    function transfer(address, uint256) external returns (bool);
    function mint(address, uint256) external;
    function burn(address, uint256) external;
}

/// stands in for the canonical factory and its token; with `--fork-url <mainnet>` the deployed ones are used instead
contract StandInToken {
    address public immutable MINTER;
    uint8 public constant decimals = 18;
    string public constant symbol = "txBTC";
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    constructor(address minter) {
        MINTER = minter;
    }

    function mint(address to, uint256 amount) external {
        require(msg.sender == MINTER);
        totalSupply += amount;
        balanceOf[to] += amount;
    }

    function burn(address from, uint256 amount) external {
        require(msg.sender == MINTER);
        balanceOf[from] -= amount;
        totalSupply -= amount;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract StandInFactory {
    mapping(bytes32 => address) made;

    function deriveAssetId(address etcher, bytes32 salt, string calldata symbol, uint8 decimals, bytes32 cid)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(etcher, salt, symbol, decimals, cid));
    }

    function tokenOf(bytes32 id, address minter, string calldata, uint8, bytes32) external view returns (address) {
        return made[keccak256(abi.encode(id, minter))];
    }

    function etchCanonical(
        address etcher,
        bytes32 salt,
        address minter,
        string calldata symbol,
        uint8 decimals,
        bytes32 cid
    ) external returns (bytes32 id, address token) {
        id = deriveAssetId(etcher, salt, symbol, decimals, cid);
        bytes32 slot = keccak256(abi.encode(id, minter));
        require(made[slot] == address(0));
        made[slot] = token = address(new StandInToken(minter));
    }
}

/// stands in for the header chain: it vouches for whatever block the test last set
contract AnyBlock is ISignetRelay {
    bytes32 public root;

    function set(bytes32 root_) external {
        root = root_;
    }

    function advanceTip(bytes calldata) external {}

    function verifyBlock(bytes calldata, uint256, uint256) external view returns (bytes32) {
        return root;
    }
}

/// Payments here are built by hand, each alone in its block; PraxisLocks.t.sol checks the parsing and the merkle path
/// against a real signet transaction.
contract PraxisPoolTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint64 constant SIZE = 10_000;
    /// what one lock mints: 10,000 sats in 18 decimals
    uint256 constant LOCKFUL = 1e14;
    address constant FACTORY = 0x0000000042c2D57499Df64BAF81bfA2C6E100535;
    address constant CURATOR = address(0xc0);
    address constant ALICE = address(0xa11ce);
    address constant BOB = address(0xb0b);
    bytes32 constant ONE = keccak256("lock one");
    bytes32 constant TWO = keccak256("lock two");
    bytes32 constant NEW_KEY = bytes32(uint256(7));

    AnyBlock relay;
    PraxisLocks locks;
    PraxisPool pool;
    ICanonicalAssetFactory factory;
    IToken token;

    function setUp() public {
        relay = new AnyBlock();
        locks = new PraxisLocks(relay);
        factory = ICanonicalAssetFactory(FACTORY.code.length != 0 ? FACTORY : address(new StandInFactory()));
        pool = new PraxisPool(factory, locks, SIZE, CURATOR);
        token = IToken(address(pool.token()));
        list(ONE);
        list(TWO);
    }

    function list(bytes32 key) internal {
        vm.prank(CURATOR);
        pool.list(key);
    }

    function book(address who, bytes32 key) internal {
        vm.prank(who);
        pool.book(key);
    }

    /// a payment of `sats` to the taproot key, from the coin named `coin`
    function pays(bytes32 key, uint64 sats, string memory coin) internal pure returns (bytes memory) {
        bytes8 value;
        for (uint256 i; i < 8; ++i) {
            value |= bytes8(bytes1(uint8(sats >> (8 * i)))) >> (8 * i);
        }
        bytes memory input = abi.encodePacked(keccak256(bytes(coin)), hex"00000000", hex"00", hex"ffffffff");
        return abi.encodePacked(hex"02000000", hex"01", input, hex"01", value, hex"225120", key, hex"00000000");
    }

    /// put `raw` alone in the block the relay vouches for
    function show(bytes memory raw) internal {
        relay.set(sha256(abi.encodePacked(sha256(raw))));
    }

    function send(bytes32 key, bytes memory raw) internal {
        pool.deposit(key, "", "", 1, raw, new bytes32[](0), 0, 0);
    }

    function deposit(bytes32 key, bytes memory raw) internal {
        show(raw);
        send(key, raw);
    }

    function refused(bytes32 key, bytes memory raw, bytes4 why) internal {
        show(raw);
        vm.expectRevert(why);
        send(key, raw);
    }

    /// book and pay in one step
    function fill(address who, bytes32 key) internal {
        book(who, key);
        deposit(key, pays(key, SIZE, "coin"));
    }

    function claimOf(bytes32 key) internal view returns (address holder, bytes32 deposited, bytes32 redeemKey) {
        (holder,,, deposited, redeemKey) = locks.locks(key);
    }

    function test_a_payment_mints_to_the_account_that_booked() public {
        book(ALICE, ONE);
        bytes memory raw = pays(ONE, SIZE, "coin");
        show(raw);
        // anyone may send the proof
        vm.prank(BOB);
        pool.deposit(ONE, "", "", 1, raw, new bytes32[](0), 0, 0);
        require(
            token.balanceOf(ALICE) == LOCKFUL && token.balanceOf(BOB) == 0 && token.totalSupply() == LOCKFUL, "minted"
        );
        (address holder,,) = claimOf(ONE);
        require(holder == address(pool), "held");
    }

    function test_only_the_booker_is_minted_to() public {
        book(ALICE, ONE);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.Taken.selector);
        pool.book(ONE);
        // a payment shown by another account still mints to the one that booked
        bytes memory his = pays(ONE, SIZE, "bob's coin");
        show(his);
        vm.prank(BOB);
        pool.deposit(ONE, "", "", 1, his, new bytes32[](0), 0, 0);
        require(token.balanceOf(ALICE) == LOCKFUL && token.balanceOf(BOB) == 0, "hers");
        // who then holds nothing to redeem with
        vm.prank(BOB);
        vm.expectRevert();
        pool.redeem(ONE, NEW_KEY);
    }

    function test_booking_is_for_listed_locks_once() public {
        vm.expectRevert(PraxisPool.NotListed.selector);
        pool.book(keccak256("not listed"));
        book(ALICE, ONE);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.Taken.selector);
        pool.book(ONE);
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.Taken.selector);
        pool.book(ONE);
        require(pool.bookedBy(ONE) == ALICE, "hers");
    }

    function test_only_booked_locks_and_only_once() public {
        refused(ONE, pays(ONE, SIZE, "coin"), PraxisPool.NotBooked.selector);
        fill(ALICE, ONE);
        refused(ONE, pays(ONE, SIZE, "another coin"), PraxisLocks.AlreadyClaimed.selector);
        require(token.totalSupply() == LOCKFUL, "once");
    }

    function test_a_payment_to_one_lock_does_not_mint_for_another() public {
        book(ALICE, TWO);
        refused(TWO, pays(ONE, SIZE, "coin"), PraxisLocks.NotPaid.selector);
    }

    function test_nobody_claims_a_listed_lock_around_the_pool() public {
        bytes memory raw = pays(ONE, SIZE, "coin");
        show(raw);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.claim(ONE, "", "", 1, raw, new bytes32[](0), 0, 0);
    }

    function test_too_little_leaves_the_lock_open() public {
        book(ALICE, ONE);
        refused(ONE, pays(ONE, SIZE - 1, "short"), PraxisPool.TooSmall.selector);
        (, bytes32 deposited,) = claimOf(ONE);
        require(deposited == 0, "still open");
        deposit(ONE, pays(ONE, SIZE, "coin"));
        require(token.balanceOf(ALICE) == LOCKFUL, "then it mints");
    }

    function test_more_than_the_size_mints_the_size() public {
        book(ALICE, ONE);
        deposit(ONE, pays(ONE, SIZE * 3, "coin"));
        require(token.totalSupply() == LOCKFUL, "no more");
    }

    function test_any_holder_redeems_any_held_lock() public {
        fill(ALICE, ONE);
        fill(BOB, TWO);
        vm.prank(ALICE);
        token.transfer(address(this), LOCKFUL);
        // a lock someone else paid
        pool.redeem(TWO, NEW_KEY);
        (address holder,, bytes32 redeemKey) = claimOf(TWO);
        require(holder == address(0) && redeemKey == NEW_KEY, "named");
        require(token.balanceOf(address(this)) == 0 && token.totalSupply() == LOCKFUL, "burned");
    }

    function test_redeeming_needs_the_tokens_and_a_held_lock() public {
        fill(ALICE, ONE);
        // no tokens
        vm.expectRevert();
        pool.redeem(ONE, NEW_KEY);
        // listed but never paid
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        pool.redeem(TWO, NEW_KEY);
        // no key
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.Zero.selector);
        pool.redeem(ONE, 0);
        require(token.balanceOf(ALICE) == LOCKFUL, "kept");
        vm.prank(ALICE);
        pool.redeem(ONE, NEW_KEY);
        // and not twice
        fill(ALICE, TWO);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        pool.redeem(ONE, NEW_KEY);
    }

    function test_a_claim_sent_to_the_pool_is_not_backing() public {
        fill(ALICE, ONE);
        // a claim the pool did not make, handed to it
        bytes32 stray = keccak256("stray");
        locks.reserve(stray);
        bytes memory raw = pays(stray, SIZE, "coin");
        show(raw);
        locks.claim(stray, "", "", 1, raw, new bytes32[](0), 0, 0);
        locks.transfer(stray, address(pool));
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.NotListed.selector);
        pool.redeem(stray, NEW_KEY);
        require(token.balanceOf(ALICE) == LOCKFUL && token.totalSupply() == LOCKFUL, "untouched");
    }

    function test_only_the_curator_lists_and_a_taken_lock_stays_out() public {
        vm.expectRevert(PraxisPool.NotCurator.selector);
        pool.list(keccak256("three"));
        vm.prank(BOB);
        locks.reserve(keccak256("taken"));
        vm.prank(CURATOR);
        vm.expectRevert(PraxisLocks.Taken.selector);
        pool.list(keccak256("taken"));
        vm.prank(CURATOR);
        vm.expectRevert(PraxisLocks.Taken.selector);
        pool.list(ONE);
    }

    function test_the_token_is_canonical_and_the_pool_s_alone() public {
        require(token.MINTER() == address(pool) && token.decimals() == 18, "the pool's, 18 decimals");
        require(keccak256(bytes(token.symbol())) == keccak256("txBTC"), "symbol");
        require(SIZE * pool.UNIT_SCALE() == LOCKFUL, "1e10 to a sat");
        fill(ALICE, ONE);
        vm.expectRevert();
        token.mint(BOB, 1);
        vm.expectRevert();
        token.burn(ALICE, 1);
        // less than a lock's worth redeems nothing
        vm.prank(ALICE);
        token.transfer(BOB, 1);
        vm.prank(ALICE);
        vm.expectRevert();
        pool.redeem(ONE, NEW_KEY);
    }

    function test_a_token_etched_first_is_taken_up() public {
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        (, address early) = factory.etchCanonical(next, bytes32(0), next, "txBTC", 18, bytes32(0));
        PraxisPool second = new PraxisPool(factory, locks, SIZE, CURATOR);
        require(address(second) == next && address(second.token()) == early, "taken up");
    }
}
