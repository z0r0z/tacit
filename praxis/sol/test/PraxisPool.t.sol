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

    /// the sats in a payment's output, little-endian
    function le8(uint64 sats) internal pure returns (bytes8 value) {
        for (uint256 i; i < 8; ++i) {
            value |= bytes8(bytes1(uint8(sats >> (8 * i)))) >> (8 * i);
        }
    }

    /// the OP_RETURN output that names who a payment is for: 6a, a push of 26 bytes, PXMINT and the account
    function mintOutput(address to) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes8(0), hex"1c6a1a", "PXMINT", to);
    }

    /// the same, with a 32 byte reference after the account (a push of 58 bytes)
    function mintOutputRef(address to, bytes32 ref) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes8(0), hex"3c6a3a", "PXMINT", to, ref);
    }

    function lockOutput(bytes32 key, uint64 sats) internal pure returns (bytes memory) {
        return abi.encodePacked(le8(sats), hex"225120", key);
    }

    function inputOf(string memory coin) internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256(bytes(coin)), hex"00000000", hex"00", hex"ffffffff");
    }

    /// a payment of `sats` to the taproot key, from the coin named `coin`, naming `to` in its OP_RETURN (output 1)
    function pays(bytes32 key, uint64 sats, string memory coin, address to) internal pure returns (bytes memory) {
        return abi.encodePacked(
            hex"02000000", hex"01", inputOf(coin), hex"02", lockOutput(key, sats), mintOutput(to), hex"00000000"
        );
    }

    /// the payment's neighbour in the block's tree: the first transaction, a coinbase
    bytes constant COINBASE = hex"01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff0451010151ffffffff0100f2052a01000000015100000000";
    bytes32 immutable SIBLING = sha256(abi.encodePacked(sha256(COINBASE)));

    mapping(bytes32 => bytes32) internal madeTxid;

    function proofOne(bytes memory raw) internal view returns (bytes memory) {
        bytes32[] memory p = new bytes32[](1);
        bytes32[] memory c = new bytes32[](1);
        p[0] = SIBLING;
        c[0] = madeTxid[keccak256(raw)];
        return abi.encode(p, COINBASE, c);
    }

    function txidOf(bytes memory raw) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(raw)));
    }

    /// put `raw` in the block the relay vouches for, at index 1 beside the coinbase
    function show(bytes memory raw) internal {
        madeTxid[keccak256(raw)] = sha256(abi.encodePacked(sha256(raw)));
        relay.set(sha256(abi.encodePacked(sha256(abi.encodePacked(SIBLING, txidOf(raw))))));
    }

    function send(bytes32 key, bytes memory raw) internal {
        sendAt(key, raw, relay.tipHeight() + 1);
    }

    /// show `raw` mined at `height`
    function sendAt(bytes32 key, bytes memory raw, uint256 height) internal {
        pool.deposit(key, "", "", height, raw, proofOne(raw), 1, 0);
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

    /// pay `key` a lock's worth, naming `who`, and show it
    function fill(address who, bytes32 key) internal {
        deposit(key, pays(key, SIZE, string(abi.encodePacked("coin", who)), who));
    }

    /// past the wait after a lock's last deposit
    function matured() internal {
        vm.warp(block.timestamp + 3 days);
    }

    /// the script `praxis/tests/pay.rs` builds, byte for byte: what a wallet puts in the payment
    function test_the_mint_script_bytes() public pure {
        bytes memory out = mintOutput(ALICE);
        // value (8 bytes), script length, the script
        require(
            keccak256(out) == keccak256(abi.encodePacked(bytes8(0), hex"1c", hex"6a1a50584d494e5400000000000000000000000000000000000a11ce")),
            "no reference"
        );
        bytes memory withRef = mintOutputRef(ALICE, bytes32(hex"1111111111111111111111111111111111111111111111111111111111111111"));
        require(
            keccak256(withRef) == keccak256(abi.encodePacked(bytes8(0), hex"3c", hex"6a3a50584d494e5400000000000000000000000000000000000a11ce", bytes32(hex"1111111111111111111111111111111111111111111111111111111111111111"))),
            "with one"
        );
    }

    function test_a_payment_mints_to_the_account_it_names() public {
        bytes memory raw = pays(ONE, SIZE, "coin", ALICE);
        show(raw);
        // anyone may send the proof, and it still mints to the account the payment names
        vm.prank(BOB);
        bytes32 returned = pool.deposit(ONE, "", "", 1, raw, proofOne(raw), 1, 0);
        require(
            token.balanceOf(ALICE) == LOCKFUL && token.balanceOf(BOB) == 0 && token.totalSupply() == LOCKFUL, "minted"
        );
        require(pool.mintedOn(ONE) == LOCKFUL && pool.lastDepositAt(ONE) == block.timestamp, "recorded on the lock");
        bytes32 id = keccak256(abi.encode(txidOf(raw), uint256(0)));
        // the id deposit returns is the one the record is kept under (PraxisAdapter settles by it)
        require(returned == id, "deposit returns the payment's id");
        (address to, uint64 sats, bytes32 ref) = pool.paymentOf(id);
        require(to == ALICE && sats == SIZE && ref == 0, "the payment's record");
        require(locks.shown(id), "shown");
    }

    /// whoever sees a payment can send it, never redirect it
    function test_a_front_runner_gets_nothing_from_a_payment_he_shows() public {
        bytes memory hers = pays(ONE, SIZE, "her coin", ALICE);
        show(hers);
        vm.prank(BOB);
        pool.deposit(ONE, "", "", 1, hers, proofOne(hers), 1, 0);
        require(token.balanceOf(BOB) == 0 && token.balanceOf(ALICE) == LOCKFUL, "hers");
        // a payment of his own mints for him, and costs him the coin
        fill(BOB, TWO);
        require(token.balanceOf(BOB) == LOCKFUL, "his own");
    }

    function test_a_payment_names_one_account_or_mints_nothing() public {
        // no OP_RETURN
        bytes memory bare = abi.encodePacked(hex"02000000", hex"01", inputOf("bare"), hex"01", lockOutput(ONE, SIZE), hex"00000000");
        refused(ONE, bare, PraxisLocks.NoMint.selector);
        // a zero account
        refused(ONE, pays(ONE, SIZE, "zero", address(0)), PraxisLocks.NoMint.selector);
        // two of them: which is meant?
        bytes memory twice = abi.encodePacked(
            hex"02000000", hex"01", inputOf("twice"), hex"03", lockOutput(ONE, SIZE), mintOutput(ALICE), mintOutput(BOB), hex"00000000"
        );
        refused(ONE, twice, PraxisLocks.NoMint.selector);
        // another tag, or the wrong length of push
        bytes memory otherTag = abi.encodePacked(
            hex"02000000", hex"01", inputOf("tag"), hex"02", lockOutput(ONE, SIZE), bytes8(0), hex"1c6a1a", "PXMINU", ALICE, hex"00000000"
        );
        refused(ONE, otherTag, PraxisLocks.NoMint.selector);
        bytes memory shortPush = abi.encodePacked(
            hex"02000000", hex"01", inputOf("short"), hex"02", lockOutput(ONE, SIZE), bytes8(0), hex"1b6a19", "PXMINT", bytes19(bytes20(ALICE)), hex"00000000"
        );
        refused(ONE, shortPush, PraxisLocks.NoMint.selector);
        require(token.totalSupply() == 0, "nothing minted");
        // a payment that does name one still mints, the OP_RETURN before the lock output as well as after it
        bytes memory first = abi.encodePacked(
            hex"02000000", hex"01", inputOf("first"), hex"02", mintOutput(ALICE), lockOutput(ONE, SIZE), hex"00000000"
        );
        show(first);
        pool.deposit(ONE, "", "", 1, first, proofOne(first), 1, 1);
        require(token.balanceOf(ALICE) == LOCKFUL, "output 1 pays the lock");
    }

    function test_a_reference_in_the_payment_is_kept() public {
        bytes memory raw = abi.encodePacked(
            hex"02000000", hex"01", inputOf("ref"), hex"02", lockOutput(ONE, SIZE), mintOutputRef(BOB, keccak256("intent")), hex"00000000"
        );
        deposit(ONE, raw);
        bytes32 id = keccak256(abi.encode(txidOf(raw), uint256(0)));
        (address to,, bytes32 ref) = pool.paymentOf(id);
        require(to == BOB && ref == keccak256("intent") && token.balanceOf(BOB) == LOCKFUL, "kept");
    }

    function test_a_payment_is_shown_once() public {
        bytes memory raw = pays(ONE, SIZE, "coin", ALICE);
        deposit(ONE, raw);
        show(raw);
        // the lock took its one payment: the same payment is refused as a second one, before `show` sees it again
        vm.expectRevert(PraxisPool.AlreadyPaid.selector);
        sendAt(ONE, raw, 1);
        require(token.totalSupply() == LOCKFUL, "once");
        // only the pool shows a payment to its locks
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.show(ONE, "", "", 1, raw, proofOne(raw), 1, 0);
    }

    /// a lock takes one payment: a second, of any account and of exactly `size`, mints nothing and uses nothing up
    function test_a_second_payment_to_one_lock_mints_nothing() public {
        fill(ALICE, ONE);
        uint256 stamp = pool.lastDepositAt(ONE);
        uint256 count = pool.depositCount();
        uint256 slot = pool.depositTime(count % PER_DAY);
        vm.warp(block.timestamp + 1 hours);
        bytes memory second = pays(ONE, SIZE, "coinBob", BOB);
        refused(ONE, second, PraxisPool.AlreadyPaid.selector);
        bytes32 id = keccak256(abi.encode(txidOf(second), uint256(0)));
        require(!locks.shown(id), "the payment was not taken");
        require(pool.depositCount() == count && pool.depositTime(count % PER_DAY) == slot, "no slot of the cap used");
        require(pool.lastDepositAt(ONE) == stamp, "the redeem wait did not move");
        require(token.balanceOf(BOB) == 0 && token.balanceOf(ALICE) == LOCKFUL, "nothing more minted");
        require(pool.mintedOn(ONE) == LOCKFUL && token.totalSupply() == LOCKFUL, "the lock backs one lockful");
    }

    /// a payment that pays more than it should, or a second one, leaves the cap's count where it was, so those who
    /// pay a lock they should not cannot use up the day's places for others
    function test_refused_payments_leave_the_cap_alone() public {
        fill(ALICE, ONE);
        require(pool.depositCount() == 1, "one");
        for (uint256 i = 0; i < 4; i++) {
            bytes32 coin = keccak256(abi.encode("spam", i));
            refused(ONE, pays(ONE, SIZE, string(abi.encodePacked(coin)), BOB), PraxisPool.AlreadyPaid.selector);
            refused(TWO, pays(TWO, SIZE + 1, string(abi.encodePacked(coin)), BOB), PraxisPool.WrongAmount.selector);
        }
        require(pool.depositCount() == 1, "still one");
        fill(BOB, TWO);
        require(pool.depositCount() == 2 && token.totalSupply() == 2 * LOCKFUL, "a day still has its places");
    }

    function test_a_payment_to_one_lock_does_not_mint_for_another() public {
        refused(TWO, pays(ONE, SIZE, "coin", ALICE), PraxisLocks.NotPaid.selector);
    }

    function test_nobody_claims_a_listed_lock_around_the_pool() public {
        bytes memory raw = pays(ONE, SIZE, "coin", ALICE);
        show(raw);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.claim(ONE, "", "", 1, raw, proofOne(raw), 1, 0);
    }

    function test_too_little_uses_nothing_up() public {
        bytes memory small = pays(ONE, SIZE - 1, "short", ALICE);
        refused(ONE, small, PraxisPool.WrongAmount.selector);
        bytes32 id = keccak256(abi.encode(txidOf(small), uint256(0)));
        require(!locks.shown(id) && pool.depositCount() == 0 && pool.mintedOn(ONE) == 0, "undone");
        fill(ALICE, ONE);
        require(token.balanceOf(ALICE) == LOCKFUL, "then a full payment mints");
    }

    /// the pool mints one lockful per payment and nothing else: a payment of any other amount, up to the 64-bit field
    /// a raw transaction can hold, is refused, so no single payment mints more than `size` and `perDay` caps the day
    function test_a_payment_of_any_other_amount_mints_nothing() public {
        uint64[4] memory amounts = [SIZE + 1, SIZE * 3, type(uint64).max, uint64(type(uint64).max - SIZE)];
        for (uint256 i = 0; i < amounts.length; i++) {
            refused(ONE, pays(ONE, amounts[i], string(abi.encodePacked("big", i)), ALICE), PraxisPool.WrongAmount.selector);
        }
        require(token.totalSupply() == 0 && pool.mintedOn(ONE) == 0 && pool.depositCount() == 0, "nothing minted");
        fill(ALICE, ONE);
        require(token.totalSupply() == LOCKFUL && pool.mintedOn(ONE) == LOCKFUL, "exactly one lockful");
    }

    /// whatever the relay shows, a day mints at most perDay lockfuls
    function test_a_day_mints_at_most_perday_lockfuls() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, key);
        bytes32[2] memory keys = [ONE, TWO];
        for (uint256 i = 0; i < PER_DAY; i++) {
            deposit(keys[i], pays(keys[i], SIZE, string(abi.encodePacked("d", i)), ALICE));
        }
        require(token.totalSupply() == PER_DAY * LOCKFUL, "perDay lockfuls and no more");
        refused(key, pays(key, SIZE, "d-more", ALICE), PraxisPool.Capped.selector);
    }

    function test_any_holder_redeems_any_paid_lock() public {
        fill(ALICE, ONE);
        fill(BOB, TWO);
        vm.prank(ALICE);
        token.transfer(address(this), LOCKFUL);
        matured();
        // a lock someone else paid
        pool.redeem(TWO, NEW_KEY);
        require(pool.redeemKeyOf(SEED_TWO) == NEW_KEY, "named");
        require(token.balanceOf(address(this)) == 0 && token.totalSupply() == LOCKFUL, "burned");
    }

    function test_redeeming_needs_the_tokens_and_a_paid_lock() public {
        fill(ALICE, ONE);
        matured();
        // no tokens
        vm.expectRevert();
        pool.redeem(ONE, NEW_KEY);
        // listed but never paid
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.NotPaid.selector);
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
        // and not twice, even with tokens
        fill(ALICE, TWO);
        vm.prank(ALICE);
        vm.expectRevert(PraxisPool.AlreadyRedeemed.selector);
        pool.redeem(ONE, NEW_KEY);
    }

    /// a lock backs the one lockful it minted, so burning that is all it takes to redeem it
    function test_a_lock_is_redeemed_by_burning_all_it_minted() public {
        fill(ALICE, ONE);
        matured();
        // not by someone who holds none of it
        vm.prank(BOB);
        vm.expectRevert();
        pool.redeem(ONE, NEW_KEY);
        vm.prank(ALICE);
        pool.redeem(ONE, NEW_KEY);
        require(token.totalSupply() == 0 && pool.redeemKeyOf(SEED_ONE) == NEW_KEY, "all burned, key named");
    }

    /// the racer's payment is shown first, and he cannot redeem before the wait; the victim's payment, to a lock that
    /// already holds one, mints nothing and cannot move the wait. This is the cost of one payment per lock, and why
    /// the docs say to pay only a lock with no payment on Bitcoin
    function test_a_second_payment_cannot_move_the_redeem_wait() public {
        fill(BOB, ONE);
        uint256 first = pool.lastDepositAt(ONE);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.TooSoon.selector);
        pool.redeem(ONE, NEW_KEY);
        vm.warp(first + 3 days - 1);
        vm.prank(BOB);
        vm.expectRevert(PraxisPool.TooSoon.selector);
        pool.redeem(ONE, NEW_KEY);
        // the victim's payment is refused, and the wait stays where the first deposit put it
        refused(ONE, pays(ONE, SIZE, "coinAlice", ALICE), PraxisPool.AlreadyPaid.selector);
        require(token.balanceOf(ALICE) == 0, "nothing minted");
        require(pool.lastDepositAt(ONE) == first, "wait unmoved");
        vm.warp(first + 3 days);
        vm.prank(BOB);
        pool.redeem(ONE, NEW_KEY);
        require(pool.redeemKeyOf(SEED_ONE) == NEW_KEY && token.totalSupply() == 0, "redeemed at the first wait's end");
    }

    /// a payment shown after the lock was redeemed would mint tokens nothing backs: its coin is the redeemer's
    function test_a_redeemed_lock_takes_no_more_payments() public {
        fill(ALICE, ONE);
        matured();
        vm.prank(ALICE);
        pool.redeem(ONE, NEW_KEY);
        refused(ONE, pays(ONE, SIZE, "late", BOB), PraxisPool.AlreadyRedeemed.selector);
        require(token.totalSupply() == 0, "nothing minted");
    }

    function test_a_claim_sent_to_the_pool_is_not_backing() public {
        fill(ALICE, ONE);
        matured();
        // a claim the pool did not make, on a locks contract anyone reserves on, handed to the pool
        PraxisLocks open = new PraxisLocks(relay, 1, 0, address(0));
        bytes32 stray = keccak256("stray");
        open.reserve(stray);
        bytes memory raw = pays(stray, SIZE, "coin", ALICE);
        show(raw);
        open.claim(stray, "", "", 1, raw, proofOne(raw), 1, 0);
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

    // ---- dates, the daily cap ----

    function test_the_daily_cap() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, key);
        fill(ALICE, ONE);
        fill(ALICE, TWO);
        bytes memory raw = pays(key, SIZE, "coin", BOB);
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
        vm.warp(10 days);
        refused(key, pays(key, SIZE, "coin", BOB), PraxisPool.Capped.selector);
        vm.warp(11 days - 12);
        send(key, pays(key, SIZE, "coin", BOB));
        require(token.balanceOf(BOB) == LOCKFUL, "a day after the first two");
    }

    /// a share put in after listing closed could never be listed
    function test_a_share_after_listing_closes_is_refused() public {
        bytes32 seed = keccak256("late");
        (bytes memory point, bytes memory proof) = shareOf(seed, 0);
        vm.warp(LIST_CLOSE);
        vm.prank(maker(0));
        vm.expectRevert(PraxisPool.Closed.selector);
        pool.share(seed, point, proof, "ipfs://ciphertext", 0);
        vm.warp(LIST_CLOSE - 1);
        vm.prank(maker(0));
        pool.share(seed, point, proof, "ipfs://ciphertext", 0);
    }

    function test_the_dates() public {
        bytes32 seed = keccak256("three");
        bytes32 key = outputKey(seed);
        shareAll(seed, 0);
        vm.warp(LIST_CLOSE);
        // listing ends at listClose
        vm.expectRevert(PraxisPool.Closed.selector);
        pool.list(seed, key);
        // a payment made before can still be deposited into for DEPOSIT_GRACE
        vm.warp(LIST_CLOSE + 7 days - 1);
        fill(ALICE, ONE);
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
        vm.warp(LIST_CLOSE + 7 days);
        refused(ONE, pays(ONE, SIZE, "coin", ALICE), PraxisPool.Closed.selector);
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
        // the gate's key is an element of the field, every word is positive, and a lock has two makers at least
        l = locksForNext();
        vm.expectRevert(PraxisPool.BadGate.selector);
        new PraxisPool(factory, l, SIZE, makerList(), 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001, words(), LIST_CLOSE, HORIZON, PER_DAY);
        for (uint256 i; i < 9; ++i) {
            uint64[9] memory w = words();
            w[i] = 0;
            l = locksForNext();
            vm.expectRevert(PraxisPool.BadWords.selector);
            new PraxisPool(factory, l, SIZE, makerList(), GATE, w, LIST_CLOSE, HORIZON, PER_DAY);
        }
        address[] memory one = new address[](1);
        one[0] = maker(0);
        l = locksForNext();
        vm.expectRevert(PraxisPool.BadMakers.selector);
        new PraxisPool(factory, l, SIZE, one, GATE, words(), LIST_CLOSE, HORIZON, PER_DAY);
        l = locksForNext();
        new PraxisPool(factory, l, SIZE, makerList(), GATE, words(), LIST_CLOSE, LIST_CLOSE + 67 days, PER_DAY);
        require(l.RESERVER() != address(0), "a pool deployed with exactly the least redeem window");
    }

    // ---- what a payment's transaction must be

    /// the first transaction of a block is its coinbase, which pays no one a lock's coin
    function test_a_coinbase_position_is_refused() public {
        bytes memory raw = pays(ONE, SIZE, "coin", ALICE);
        show(raw);
        vm.expectRevert(PraxisLocks.BadTx.selector);
        pool.deposit(ONE, "", "", 1, raw, proofOne(raw), 0, 0);
        require(token.totalSupply() == 0, "nothing minted");
    }

    /// no inputs is the marker of a transaction with witness data: its outputs would be read from the wrong place
    function test_a_transaction_with_no_inputs_is_refused() public {
        bytes memory raw = abi.encodePacked(
            hex"02000000", hex"00", hex"02", lockOutput(ONE, SIZE), mintOutput(ALICE), hex"00000000"
        );
        refused(ONE, raw, PraxisLocks.BadTx.selector);
        // the claim of a lock does the same
        PraxisLocks open = new PraxisLocks(relay, 1, 0, address(0));
        open.reserve(ONE);
        show(raw);
        vm.expectRevert(PraxisLocks.BadTx.selector);
        open.claim(ONE, "", "", 1, raw, proofOne(raw), 1, 0);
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
        matured();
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
        matured();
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
