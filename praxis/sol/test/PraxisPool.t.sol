// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";
import {PraxisPool, ICanonicalAssetFactory} from "../src/PraxisPool.sol";
import {Secp256k1} from "../src/Secp256k1.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
    function createWallet(uint256) external returns (Wallet memory);
    function load(address, bytes32) external view returns (bytes32);
    function warp(uint256) external;
}

struct Wallet {
    address addr;
    uint256 publicKeyX;
    uint256 publicKeyY;
    uint256 privateKey;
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
    string public symbol;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;

    constructor(address minter, string memory symbol_) {
        MINTER = minter;
        symbol = symbol_;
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
        made[slot] = token = address(new StandInToken(minter, symbol));
    }
}

/// stands in for the header chain: it vouches for whatever block the test last set, at the tip the test last set
contract AnyBlock is ISignetRelay {
    bytes32 public root;
    uint256 public tipHeight;

    function set(bytes32 root_) external {
        root = root_;
    }

    function setTip(uint256 height) external {
        tipHeight = height;
    }

    /// the timestamp in the tip's header: the current time, unless a test sets it
    bool public stamped;
    uint32 public stamp;

    function setTipTime(uint32 t) external {
        stamped = true;
        stamp = t;
    }

    function tip() external pure returns (bytes32) {
        return bytes32(uint256(1));
    }

    function blockTimestamp(bytes32) external view returns (uint32) {
        return stamped ? stamp : uint32(block.timestamp);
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
    address constant ALICE = address(0xa11ce);
    address constant BOB = address(0xb0b);
    uint256 constant N = Secp256k1.N;
    uint256 constant GATE = 0x00aa5d8bcd46ce0ea2d0a1b3ba1c4b1e16d6a3f2e3c7d0c2d0b1a3e1f2c3d4e5;
    uint256 constant MAKERS = 3;
    /// the pool's dates and daily cap, as deployed here
    uint256 constant LIST_CLOSE = 1_861_920_000; // 2029-01-01
    uint256 constant HORIZON = 1_893_456_000; // 2030-01-01
    uint256 constant PER_DAY = 2;
    bytes32 constant SEED_ONE = keccak256("seed one");
    bytes32 constant SEED_TWO = keccak256("seed two");
    /// the output keys the shares of SEED_ONE and SEED_TWO add up to
    bytes32 ONE;
    bytes32 TWO;
    /// the redeem key of the gate core's tests (`praxis/gate/core/tests/burn.rs`): an x-only key on the curve
    bytes32 constant NEW_KEY = 0x5560d779699793a271c114db0e356f47c25d778e3d3fd6587814c4c9340c98d3;

    AnyBlock relay;
    PraxisLocks locks;
    PraxisPool pool;
    ICanonicalAssetFactory factory;
    IToken token;

    function setUp() public {
        relay = new AnyBlock();
        factory = ICanonicalAssetFactory(FACTORY.code.length != 0 ? FACTORY : address(new StandInFactory()));
        pool = deployPool(makerList());
        locks = pool.locks();
        token = IToken(address(pool.token()));
        ONE = outputKey(SEED_ONE);
        TWO = outputKey(SEED_TWO);
        // the last maker's share lists the first lock; the second is listed apart, by anyone
        shareAll(SEED_ONE, ONE);
        shareAll(SEED_TWO, 0);
        pool.list(SEED_TWO, TWO);
    }

    // ---- makers and shares, made here with the cheatcode's own scalar multiplication ----

    function maker(uint256 i) internal pure returns (address) {
        return address(uint160(0xa0 + i));
    }

    function makerList() internal pure returns (address[] memory m) {
        m = new address[](MAKERS);
        for (uint256 i; i < MAKERS; ++i) {
            m[i] = maker(i);
        }
    }

    /// TOY-sized encoder words, in `file::write_header` order: unknowns, n, k1, k2, jq, jr, k, d_r, g
    function words() internal pure returns (uint64[9] memory) {
        return [uint64(100), 128, 8, 8, 3, 1, 1, 64, 64];
    }

    /// a locks contract on which only the next contract this test makes may reserve: one confirmation, no wait
    function locksForNext() internal returns (PraxisLocks) {
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        return new PraxisLocks(relay, 1, 0, next);
    }

    function poolOn(PraxisLocks l, address[] memory m) internal returns (PraxisPool) {
        return new PraxisPool(factory, l, SIZE, m, GATE, words(), LIST_CLOSE, HORIZON, PER_DAY);
    }

    function deployPool(address[] memory m) internal returns (PraxisPool) {
        return poolOn(locksForNext(), m);
    }

    function scalar(bytes32 seed, uint256 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("share", seed, i))) % N;
    }

    function pointOf(uint256 d) internal returns (bytes memory) {
        Wallet memory w = vm.createWallet(d);
        return abi.encodePacked(w.publicKeyY & 1 == 1 ? bytes1(0x03) : bytes1(0x02), bytes32(w.publicKeyX));
    }

    /// BIP-340 by the x-only key of d over m
    function sign(uint256 d, bytes32 m) internal returns (bytes memory) {
        Wallet memory p = vm.createWallet(d);
        if (p.publicKeyY & 1 == 1) d = N - d;
        uint256 k = uint256(keccak256(abi.encode("nonce", d, m))) % N;
        Wallet memory r = vm.createWallet(k);
        if (r.publicKeyY & 1 == 1) k = N - k;
        uint256 e = uint256(Secp256k1.tagged("BIP0340/challenge", abi.encodePacked(r.publicKeyX, p.publicKeyX, m))) % N;
        return abi.encodePacked(r.publicKeyX, addmod(k, mulmod(e, d, N), N));
    }

    /// what a share's proof signs: the header, the maker that sends it and the point
    function challenge(bytes memory head, address by, bytes memory point) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-praxis/share/v2", head, by, point));
    }

    /// the share maker i puts into `seed`: its point, and its proof over this pool's header
    function shareOf(bytes32 seed, uint256 i) internal returns (bytes memory point, bytes memory proof) {
        uint256 d = scalar(seed, i);
        point = pointOf(d);
        proof = sign(d, challenge(pool.header(seed), maker(i), point));
    }

    function shareAs(uint256 i, bytes32 seed, bytes32 key) internal {
        (bytes memory point, bytes memory proof) = shareOf(seed, i);
        vm.prank(maker(i));
        pool.share(seed, point, proof, "ipfs://ciphertext", key);
    }

    function shareAll(bytes32 seed, bytes32 key) internal {
        for (uint256 i; i < MAKERS; ++i) {
            shareAs(i, seed, key);
        }
    }

    /// x(lift_x(P) + H_TapTweak(x(P))·G) for P the sum of the shares' points, by scalars alone
    function outputKey(bytes32 seed) internal returns (bytes32) {
        uint256 sum;
        for (uint256 i; i < MAKERS; ++i) {
            sum = addmod(sum, scalar(seed, i), N);
        }
        Wallet memory p = vm.createWallet(sum);
        if (p.publicKeyY & 1 == 1) sum = N - sum;
        uint256 t = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(p.publicKeyX)));
        return bytes32(vm.createWallet(addmod(sum, t, N)).publicKeyX);
    }

    function internalKey(bytes32 seed) internal returns (bytes32) {
        uint256 sum;
        for (uint256 i; i < MAKERS; ++i) {
            sum = addmod(sum, scalar(seed, i), N);
        }
        return bytes32(vm.createWallet(sum).publicKeyX);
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
        sendAt(key, raw, relay.tipHeight() + 1);
    }

    /// show `raw` mined at `height`
    function sendAt(bytes32 key, bytes memory raw, uint256 height) internal {
        pool.deposit(key, "", "", height, raw, new bytes32[](0), 0, 0);
    }

    function deposit(bytes32 key, bytes memory raw) internal {
        show(raw);
        send(key, raw);
    }

    function refused(bytes32 key, bytes memory raw, bytes4 why) internal {
        show(raw);
        uint256 height = relay.tipHeight() + 1;
        vm.expectRevert(why);
        sendAt(key, raw, height);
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
        vm.expectRevert(Secp256k1.NotOnCurve.selector);
        pool.redeem(ONE, 0);
        // a key no BIP-340 signature can be by: no point has x = 7, so the gate could never open the lock
        vm.prank(ALICE);
        vm.expectRevert(Secp256k1.NotOnCurve.selector);
        pool.redeem(ONE, bytes32(uint256(7)));
        // nor x at or above the field
        vm.prank(ALICE);
        vm.expectRevert(Secp256k1.NotOnCurve.selector);
        pool.redeem(ONE, bytes32(type(uint256).max));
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
        // a claim the pool did not make, on a locks contract anyone reserves on, handed to the pool
        PraxisLocks open = new PraxisLocks(relay, 1, 0, address(0));
        bytes32 stray = keccak256("stray");
        open.reserve(stray);
        bytes memory raw = pays(stray, SIZE, "coin");
        show(raw);
        open.claim(stray, "", "", 1, raw, new bytes32[](0), 0, 0);
        open.transfer(stray, address(pool));
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.NotListed.selector);
        pool.redeem(stray, NEW_KEY);
        require(token.balanceOf(ALICE) == LOCKFUL && token.totalSupply() == LOCKFUL, "untouched");
    }

    function test_only_the_pool_reserves_on_its_locks() public {
        // nobody can take a key on the pool's locks contract ahead of the pool, so a listing is never front-run
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        vm.prank(BOB);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.reserve(key);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.reserve(key);
        shareAll(seed, key);
        require(pool.outputKeyOf(seed) == key, "listed");
    }

    function test_a_pool_takes_only_locks_that_name_it() public {
        // the setUp pool's locks name that pool, an open locks contract names nobody
        vm.expectRevert(PraxisPool.BadLocks.selector);
        poolOn(locks, makerList());
        PraxisLocks open = new PraxisLocks(relay, 1, 0, address(0));
        vm.expectRevert(PraxisPool.BadLocks.selector);
        poolOn(open, makerList());
    }

    // ---- bookings that lapse, dates, the daily cap ----

    function test_only_a_payment_mined_in_the_booking_s_window_mints() public {
        relay.setTip(1000);
        book(ALICE, ONE);
        require(pool.bookedAt(ONE) == 1000, "the relay's tip");
        bytes memory raw = pays(ONE, SIZE, "coin");
        show(raw);
        // mined at or before the booking: a payment made for someone else's earlier booking
        vm.expectRevert(PraxisPool.NotInWindow.selector);
        sendAt(ONE, raw, 1000);
        // mined after the window
        vm.expectRevert(PraxisPool.NotInWindow.selector);
        sendAt(ONE, raw, 1000 + 144 + 1);
        sendAt(ONE, raw, 1000 + 144);
        require(token.balanceOf(ALICE) == LOCKFUL, "the last block of the window");
    }

    function test_an_unused_booking_lapses_after_its_grace() public {
        relay.setTip(1000);
        book(ALICE, ONE);
        // still hers through the window and the grace after it
        relay.setTip(1000 + 144 + 432);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.Taken.selector);
        pool.book(ONE);
        // her payment, mined in her window, still mints for her until somebody books again
        bytes memory hers = pays(ONE, SIZE, "her coin");
        show(hers);
        relay.setTip(1000 + 144 + 432 + 1);
        book(BOB, ONE);
        require(pool.bookedBy(ONE) == BOB && pool.bookedAt(ONE) == 1000 + 144 + 433, "his now");
        // and after that, it mints for nobody: it was mined before his booking
        vm.expectRevert(PraxisPool.NotInWindow.selector);
        sendAt(ONE, hers, 1001);
        // his own payment mints for him
        bytes memory his = pays(ONE, SIZE, "his coin");
        show(his);
        sendAt(ONE, his, 1000 + 144 + 434);
        require(token.balanceOf(BOB) == LOCKFUL && token.balanceOf(ALICE) == 0, "his");
    }

    function test_a_deposited_lock_is_never_booked_again() public {
        fill(ALICE, ONE);
        relay.setTip(1_000_000);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.Taken.selector);
        pool.book(ONE);
        require(pool.bookedBy(ONE) == ALICE, "hers for good");
    }

    function test_the_daily_cap() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, key);
        fill(ALICE, ONE);
        fill(ALICE, TWO);
        book(BOB, key);
        bytes memory raw = pays(key, SIZE, "coin");
        refused(key, raw, PraxisPool.Capped.selector);
        // a day after the first of the two takes it
        require(pool.depositCount() == 2, "two so far");
        uint256 first = pool.depositTime(0);
        vm.warp(first + 1 days - 1);
        refused(key, raw, PraxisPool.Capped.selector);
        vm.warp(first + 1 days);
        send(key, raw);
        require(token.balanceOf(BOB) == LOCKFUL && pool.depositCount() == 3, "next day");
    }

    /// the cap was by UTC day: perDay deposits at 23:59:48 and perDay more at 00:00:00 made 2 * perDay in 12 seconds
    function test_the_cap_holds_across_midnight() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, key);
        vm.warp(10 days - 12);
        fill(ALICE, ONE);
        fill(ALICE, TWO);
        book(BOB, key);
        vm.warp(10 days);
        refused(key, pays(key, SIZE, "coin"), PraxisPool.Capped.selector);
        vm.warp(11 days - 12);
        send(key, pays(key, SIZE, "coin"));
        require(token.balanceOf(BOB) == LOCKFUL, "a day after the first two");
    }

    // ---- one booking at a time, and room for every booking ----

    function test_an_account_holds_one_booking_at_a_time() public {
        relay.setTip(1000);
        book(ALICE, ONE);
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.Holding.selector);
        pool.book(TWO);
        // another account books the other lock
        book(BOB, TWO);
        // her booking lapses (the relay a window and a grace past it), and she books again
        relay.setTip(1000 + 144 + 432 + 1);
        book(ALICE, TWO);
        require(pool.bookedBy(TWO) == ALICE, "hers");
    }

    function test_a_deposited_booking_frees_its_account() public {
        book(ALICE, ONE);
        deposit(ONE, pays(ONE, SIZE, "coin"));
        book(ALICE, TWO);
        require(pool.bookedBy(TWO) == ALICE, "booked after her deposit");
    }

    function test_a_relay_far_behind_bitcoin_takes_no_booking() public {
        vm.warp(1_000_000);
        relay.setTipTime(uint32(1_000_000 - 6 hours));
        book(ALICE, ONE);
        relay.setTipTime(uint32(1_000_000 - 6 hours - 1));
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.StaleRelay.selector);
        pool.book(TWO);
        // a tip stamped ahead of the clock (a header may be up to two hours early) is not behind
        relay.setTipTime(uint32(1_000_000 + 2 hours));
        book(BOB, TWO);
    }

    /// perDay = 1: deposits can serve at most 7 bookings before deposits end, so an 8th fresh lock is refused until one
    /// of them is deposited into
    function test_bookings_never_outnumber_the_deposits_that_can_serve_them() public {
        pool = new PraxisPool(factory, locksForNext(), SIZE, makerList(), GATE, words(), LIST_CLOSE, HORIZON, 1);
        locks = pool.locks();
        bytes32[] memory keys = new bytes32[](8);
        for (uint256 i; i < 8; ++i) {
            bytes32 seed = keccak256(abi.encode("room", i));
            keys[i] = outputKey(seed);
            shareAll(seed, keys[i]);
        }
        vm.warp(LIST_CLOSE - 1);
        for (uint256 i; i < 7; ++i) {
            book(address(uint160(0xb00 + i)), keys[i]);
        }
        require(pool.openBookings() == 7, "seven open");
        vm.prank(address(0xb99));
        vm.expectRevert(PraxisPool.Full.selector);
        pool.book(keys[7]);
        require(pool.openBookings() == 7, "the refused booking is not counted");
        // a payment to one of the seven mints, and its place is free
        deposit(keys[0], pays(keys[0], SIZE, "coin"));
        require(pool.openBookings() == 6, "one deposited");
        book(address(uint160(0xb99)), keys[7]);
    }

    function test_the_dates() public {
        book(ALICE, ONE);
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, 0);
        vm.warp(LIST_CLOSE);
        // listing and booking end at listClose
        vm.expectRevert(PraxisPool.Closed.selector);
        pool.list(seed, key);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.Closed.selector);
        pool.book(TWO);
        // a booking made before can still be deposited into for DEPOSIT_GRACE
        vm.warp(LIST_CLOSE + 7 days - 1);
        deposit(ONE, pays(ONE, SIZE, "coin"));
        require(token.balanceOf(ALICE) == LOCKFUL, "in the grace");
        // and redeemed until REDEEM_MARGIN before the horizon
        require(pool.redeemClose() == HORIZON - 30 days, "redeem close");
        vm.warp(HORIZON - 30 days);
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.Closed.selector);
        pool.redeem(ONE, NEW_KEY);
        vm.warp(HORIZON - 30 days - 1);
        vm.prank(ALICE);
        pool.redeem(ONE, NEW_KEY);
    }

    function test_deposits_end_after_their_grace() public {
        book(ALICE, ONE);
        vm.warp(LIST_CLOSE + 7 days);
        refused(ONE, pays(ONE, SIZE, "coin"), PraxisPool.Closed.selector);
    }

    function test_the_dates_and_cap_are_checked() public {
        PraxisLocks l = locksForNext();
        vm.expectRevert(PraxisPool.BadDates.selector);
        new PraxisPool(factory, l, SIZE, makerList(), GATE, words(), block.timestamp, HORIZON, PER_DAY);
        l = locksForNext();
        vm.expectRevert(PraxisPool.BadDates.selector);
        new PraxisPool(factory, l, SIZE, makerList(), GATE, words(), LIST_CLOSE, LIST_CLOSE + 66 days, PER_DAY);
        l = locksForNext();
        vm.expectRevert(PraxisPool.Zero.selector);
        new PraxisPool(factory, l, SIZE, makerList(), GATE, words(), LIST_CLOSE, HORIZON, 0);
        l = locksForNext();
        new PraxisPool(factory, l, SIZE, makerList(), GATE, words(), LIST_CLOSE, LIST_CLOSE + 67 days, PER_DAY);
        require(l.RESERVER() != address(0), "a pool deployed with exactly the least redeem window");
    }

    // ---- listing ----

    function test_listed_locks_are_the_pool_s() public view {
        require(pool.outputKeyOf(SEED_ONE) == ONE && pool.outputKeyOf(SEED_TWO) == TWO, "keyed");
        (,, address r1,,) = locks.locks(ONE);
        (,, address r2,,) = locks.locks(TWO);
        require(r1 == address(pool) && r2 == address(pool), "reserved by the pool");
    }

    function test_listing_needs_every_maker() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAs(0, seed, key);
        shareAs(1, seed, key);
        vm.expectRevert(PraxisPool.Incomplete.selector);
        pool.list(seed, key);
        // the last share without a key does not list
        shareAs(2, seed, 0);
        require(pool.outputKeyOf(seed) == 0, "not yet");
        vm.prank(BOB);
        pool.list(seed, key);
        require(pool.outputKeyOf(seed) == key, "listed by anyone");
    }

    function test_only_makers_share_and_once() public {
        bytes32 seed = keccak256("three");
        (bytes memory point, bytes memory proof) = shareOf(seed, 0);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.NotMaker.selector);
        pool.share(seed, point, proof, "", 0);
        vm.prank(maker(0));
        pool.share(seed, point, proof, "", 0);
        vm.prank(maker(0));
        vm.expectRevert(PraxisPool.AlreadyShared.selector);
        pool.share(seed, point, proof, "", 0);
    }

    function test_a_share_for_any_other_statement_is_refused() public {
        bytes32 seed = keccak256("three");
        uint256 d = scalar(seed, 0);
        bytes memory point = pointOf(d);
        bytes memory head = pool.header(seed);
        // signed over another seed's header
        refuseShare(seed, point, sign(d, challenge(pool.header(SEED_ONE), maker(0), point)), PraxisPool.BadShare.selector);
        // over the same header with another gate program: the first public input sits after prefix and seed
        bytes memory other = bytes.concat(head);
        other[80 + 32] = bytes1(uint8(other[80 + 32]) ^ 1);
        refuseShare(seed, point, sign(d, challenge(other, maker(0), point)), PraxisPool.BadShare.selector);
        // over another pool's header: the digest names the pool
        PraxisPool elsewhere = deployPool(makerList());
        refuseShare(seed, point, sign(d, challenge(elsewhere.header(seed), maker(0), point)), PraxisPool.BadShare.selector);
        // and the right one is taken
        bytes memory proof = sign(d, challenge(head, maker(0), point));
        vm.prank(maker(0));
        pool.share(seed, point, proof, "", 0);
    }

    function test_a_point_whose_scalar_is_unknown_is_refused() public {
        bytes32 seed = keccak256("three");
        // someone else's point with a proof by another key: as a point picked to cancel the others would be
        bytes memory point = pointOf(scalar(seed, 1));
        bytes memory proof = sign(scalar(seed, 0), challenge(pool.header(seed), maker(0), point));
        refuseShare(seed, point, proof, PraxisPool.BadShare.selector);
        // a broken signature
        (bytes memory good, bytes memory sig) = shareOf(seed, 0);
        sig[63] = bytes1(uint8(sig[63]) ^ 1);
        refuseShare(seed, good, sig, PraxisPool.BadShare.selector);
        // not a compressed point, and not on the curve
        refuseShare(seed, abi.encodePacked(bytes1(0x04), bytes32(good)), sig, PraxisPool.BadShare.selector);
        refuseShare(seed, abi.encodePacked(bytes1(0x02), bytes32(uint256(5))), sig, Secp256k1.NotOnCurve.selector);
    }

    function test_a_share_is_its_maker_s_alone() public {
        bytes32 seed = keccak256("three");
        (bytes memory point, bytes memory proof) = shareOf(seed, 0);
        vm.prank(maker(0));
        pool.share(seed, point, proof, "", 0);
        // another maker sends the same point and proof: the proof names maker 0
        vm.prank(maker(1));
        vm.expectRevert(PraxisPool.BadShare.selector);
        pool.share(seed, point, proof, "", 0);
        // the proof is for this seed's header, this pool and this maker: the same bytes mean nothing elsewhere
        require(pool.shareCount(seed) == 1, "only the first");
    }

    function test_two_shares_never_have_one_x() public {
        bytes32 seed = keccak256("three");
        (bytes memory point, bytes memory proof) = shareOf(seed, 0);
        vm.prank(maker(0));
        pool.share(seed, point, proof, "", 0);
        // someone who holds the first share's scalar signs for the second maker: the proof is good, the x is not new
        bytes memory again = sign(scalar(seed, 0), challenge(pool.header(seed), maker(1), point));
        vm.prank(maker(1));
        vm.expectRevert(PraxisPool.DuplicateShare.selector);
        pool.share(seed, point, again, "", 0);
        // and the negated point has the same x
        bytes32 px;
        assembly {
            px := mload(add(point, 33))
        }
        bytes memory flipped = abi.encodePacked(point[0] == 0x02 ? bytes1(0x03) : bytes1(0x02), px);
        bytes memory flippedProof = sign(N - scalar(seed, 0), challenge(pool.header(seed), maker(2), flipped));
        vm.prank(maker(2));
        vm.expectRevert(PraxisPool.DuplicateShare.selector);
        pool.share(seed, flipped, flippedProof, "", 0);
        require(pool.shareCount(seed) == 1, "the second and third were refused");
    }

    function refuseShare(bytes32 seed, bytes memory point, bytes memory proof, bytes4 why) internal {
        vm.prank(maker(0));
        vm.expectRevert(why);
        pool.share(seed, point, proof, "", 0);
    }

    function test_only_the_key_the_shares_add_up_to() public {
        bytes32 seed = keccak256("three");
        shareAll(seed, 0);
        // the untweaked sum, the key of another seed, and the right key with one share's sign flipped
        vm.expectRevert(PraxisPool.NotTheKey.selector);
        pool.list(seed, internalKey(seed));
        vm.expectRevert(PraxisPool.NotTheKey.selector);
        pool.list(seed, ONE);
        pool.list(seed, outputKey(seed));
    }

    function test_the_last_share_with_a_wrong_key_fails_whole() public {
        bytes32 seed = keccak256("three");
        shareAs(0, seed, 0);
        shareAs(1, seed, 0);
        (bytes memory point, bytes memory proof) = shareOf(seed, 2);
        vm.prank(maker(2));
        vm.expectRevert(PraxisPool.NotTheKey.selector);
        pool.share(seed, point, proof, "", ONE);
        require(pool.shareCount(seed) == 2, "undone");
    }

    function test_a_seed_lists_once() public {
        vm.expectRevert(PraxisPool.SeedListed.selector);
        pool.list(SEED_ONE, ONE);
        (bytes memory point, bytes memory proof) = shareOf(SEED_ONE, 0);
        vm.prank(maker(0));
        vm.expectRevert(PraxisPool.SeedListed.selector);
        pool.share(SEED_ONE, point, proof, "", 0);
    }

    function test_the_maker_set_is_checked() public {
        PraxisLocks l = locksForNext();
        vm.expectRevert(PraxisPool.BadMakers.selector);
        poolOn(l, new address[](0));
        address[] memory twice = makerList();
        twice[2] = twice[0];
        l = locksForNext();
        vm.expectRevert(PraxisPool.BadMakers.selector);
        poolOn(l, twice);
        address[] memory zero = makerList();
        zero[1] = address(0);
        l = locksForNext();
        vm.expectRevert(PraxisPool.BadMakers.selector);
        poolOn(l, zero);
        l = locksForNext();
        vm.expectRevert(PraxisPool.Zero.selector);
        new PraxisPool(factory, l, SIZE, makerList(), 0, words(), LIST_CLOSE, HORIZON, PER_DAY);
    }

    /// the gate program reads mapping slot 7 at keccak256(seed ‖ 7); moving it changes every gate built for it
    function test_the_gate_slot() public {
        fill(ALICE, ONE);
        require(pool.seedOf(ONE) == SEED_ONE && pool.redeemKeyOf(SEED_ONE) == 0, "not yet");
        vm.prank(ALICE);
        pool.redeem(ONE, NEW_KEY);
        bytes32 slot = keccak256(abi.encode(SEED_ONE, uint256(7)));
        require(vm.load(address(pool), slot) == NEW_KEY, "slot 7 holds the key, by seed");
        require(pool.redeemKeyOf(SEED_TWO) == 0, "only the burned lock's");
    }

    function test_the_curve_constants() public pure {
        require(Secp256k1.P == 2 ** 256 - 2 ** 32 - 977, "p");
        require(Secp256k1.N == 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141, "n");
        uint256 x = Secp256k1.GX;
        uint256 y = Secp256k1.GY;
        require(mulmod(y, y, Secp256k1.P) == addmod(mulmod(mulmod(x, x, Secp256k1.P), x, Secp256k1.P), 7, Secp256k1.P), "G on the curve");
    }

    /// the header as `file::write_header` lays it out: magic, nine u64, seed, five Fr, all little-endian
    function test_the_header_bytes() public view {
        bytes memory h = pool.header(SEED_ONE);
        require(h.length == 8 + 72 + 32 + 160, "272 bytes");
        bytes memory expectPrefix = hex"50584c4f434b3031" hex"6400000000000000" hex"8000000000000000"
            hex"0800000000000000" hex"0800000000000000" hex"0300000000000000" hex"0100000000000000"
            hex"0100000000000000" hex"4000000000000000" hex"4000000000000000";
        for (uint256 i; i < 80; ++i) {
            require(h[i] == expectPrefix[i], "prefix");
        }
        bytes32 seed;
        bytes32 vkey;
        bytes32 digest;
        bytes32 exitCode;
        bytes32 root;
        bytes32 nonce;
        assembly {
            seed := mload(add(h, 112))
            vkey := mload(add(h, 144))
            digest := mload(add(h, 176))
            exitCode := mload(add(h, 208))
            root := mload(add(h, 240))
            nonce := mload(add(h, 272))
        }
        require(seed == SEED_ONE, "seed as is");
        require(vkey == hex"e5d4c3f2e1a3b1d0c2d0c7e3f2a3d6161e4b1cbab3a1d0a20ece46cd8b5daa00", "vkey little-endian");
        require(root == hex"5253f257d0403257286d46defa5bc098b01408cd500ec06c4d9798e90e852f00", "vk root little-endian");
        require(exitCode == 0, "exit 0");
        // the v2 nonce (praxis/STATEMENT-v2.md), computed apart (Python) for SEED_ONE under these words: three of its
        // words (fdfdafa2, 94505955, f1c37d7b) are above KoalaBear's p and are reduced, as SP1 reduces them
        require(pool.proofNonce(SEED_ONE) == 0x0000000000000000000000000000000006210951ffbf6be84aa82caa72c37d7a, "nonce");
        require(nonce == hex"7a7dc372aa2ca84ae86bbfff5109210600000000000000000000000000000000", "nonce little-endian");
        // the digest's top 3 bits are cleared: in little-endian, the high bits of the last byte
        require(uint8(digest[31]) < 0x20, "253 bits");
        require(
            pool.gateDigest(SEED_ONE)
                == sha256(
                    abi.encodePacked(
                        "tacit-praxis-statement-v2",
                        hex"01000000",
                        hex"3c000000",
                        bytes8(0x697a000000000000),
                        address(pool),
                        SEED_ONE
                    )
                )
                    & bytes32((uint256(1) << 253) - 1),
            "digest of S: kind 1, 60 bytes, chain 31337, pool, seed"
        );
    }

    function test_the_token_is_canonical_and_the_pool_s_alone() public {
        require(token.MINTER() == address(pool) && token.decimals() == 18, "the pool's, 18 decimals");
        require(keccak256(bytes(token.symbol())) == keccak256("txBTC2"), "symbol");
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
        // deployPool makes the pool's locks contract first, then the pool. Someone else etches, so that this
        // contract's own nonce stays where the address was computed from
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        vm.prank(BOB);
        (, address early) = factory.etchCanonical(next, bytes32(0), next, "txBTC2", 18, bytes32(0));
        PraxisPool second = deployPool(makerList());
        require(address(second) == next && address(second.token()) == early, "taken up");
    }

    // ---- a share made by the Rust maker (`tests/pool_header.rs`), from this header ----

    bytes32 constant SEED_RUST = keccak256("seed rust");

    /// prints the bytes `tests/pool_header.rs` pins: `forge test --mt test_rust_header -vvvv`
    function test_rust_header() public view returns (bytes memory) {
        return pool.header(SEED_RUST);
    }

    /// the share `tests/pool_header.rs` makes with the Rust maker's own signing (`lock::sign_share`) over the header
    /// that crate read from this pool
    function test_a_share_made_in_rust() public {
        bytes memory point = hex"02e04639fbdefe87aa4fae9da6a3dfc3d902c1b14f63c1f0ea604b5ae7f2f8d8e9";
        bytes memory proof = hex"6a761274e9fab1f8e24ebabadb979375ab46245fe0f9974a8e25ac73e3ccbb26a47c633711677d1b6f37043729b571949f71420f38c91c5f011bbf631cc795e5";
        vm.prank(maker(0));
        pool.share(SEED_RUST, point, proof, "ipfs://ciphertext", 0);
        require(pool.shareCount(SEED_RUST) == 1, "taken");
        // the same share over another seed's header is refused
        vm.prank(maker(0));
        vm.expectRevert(PraxisPool.BadShare.selector);
        pool.share(keccak256("another"), point, proof, "ipfs://ciphertext", 0);
    }
}
