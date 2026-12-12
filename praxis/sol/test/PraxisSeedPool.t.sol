// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks} from "../src/PraxisLocks.sol";
import {PraxisWshLocks} from "../src/PraxisWshLocks.sol";
import {PraxisPool, ICanonicalAssetFactory} from "../src/PraxisPool.sol";
import {PraxisSeedPool} from "../src/PraxisSeedPool.sol";
import {AnyBlock, StandInFactory, IToken} from "./PraxisPool.t.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function load(address, bytes32) external view returns (bytes32);
    function getNonce(address) external view returns (uint64);
    function computeCreateAddress(address, uint256) external pure returns (address);
}

/// The seed pool over P2WSH locks. Payments are built by hand, each alone in its block.
contract PraxisSeedPoolTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint64 constant SIZE = 10_000;
    uint256 constant LOCKFUL = 1e14;
    address constant MAKER = address(0xa0);
    address constant ALICE = address(0xa11ce);
    address constant BOB = address(0xb0b);
    uint256 constant GATE = 0x00aa5d8bcd46ce0ea2d0a1b3ba1c4b1e16d6a3f2e3c7d0c2d0b1a3e1f2c3d4e5;
    bytes32 constant SEED = keccak256("seed one");
    /// sha256 of some witness script, and the maker's commitment to the seed behind it
    bytes32 constant WSH = keccak256("witness script");
    bytes32 constant COMMIT = keccak256("commitment");
    /// an x-only key on the curve (the gate core's tests')
    bytes32 constant NEW_KEY = 0x5560d779699793a271c114db0e356f47c25d778e3d3fd6587814c4c9340c98d3;

    AnyBlock relay;
    PraxisWshLocks locks;
    PraxisSeedPool pool;
    IToken token;
    ICanonicalAssetFactory factory;

    function setUp() public {
        relay = new AnyBlock();
        locks = new PraxisWshLocks(relay, 1, 0, address(0));
        factory = ICanonicalAssetFactory(address(new StandInFactory()));
        pool = new PraxisSeedPool(factory, locks, SIZE, MAKER, GATE, words());
        token = IToken(address(pool.token()));
        vm.prank(MAKER);
        pool.list(SEED, WSH, COMMIT, "ipfs://ciphertext");
    }

    function words() internal pure returns (uint64[9] memory) {
        return [uint64(100), 128, 8, 8, 3, 1, 1, 64, 64];
    }

    /// a payment of `sats` to the script `OP_<version> PUSH32 <program>`
    function pays(bytes2 prefix, bytes32 program, uint64 sats) internal pure returns (bytes memory) {
        bytes8 value;
        for (uint256 i; i < 8; ++i) {
            value |= bytes8(bytes1(uint8(sats >> (8 * i)))) >> (8 * i);
        }
        bytes memory input = abi.encodePacked(keccak256("coin"), hex"00000000", hex"00", hex"ffffffff");
        return abi.encodePacked(hex"02000000", hex"01", input, hex"01", value, hex"22", prefix, program, hex"00000000");
    }

    function show(bytes memory raw) internal {
        relay.set(sha256(abi.encodePacked(sha256(raw))));
    }

    function deposit(bytes32 key, bytes memory raw) internal {
        show(raw);
        pool.deposit(key, "", "", 1, raw, new bytes32[](0), 0, 0);
    }

    function test_the_maker_lists_a_wsh_lock() public view {
        require(pool.outputKeyOf(SEED) == WSH && pool.seedOf(WSH) == SEED, "listed");
        require(pool.commitmentOf(SEED) == COMMIT, "commitment");
        (,, address reserver,,) = locks.locks(WSH);
        require(reserver == address(pool), "the pool's");
    }

    function test_only_the_maker_lists_and_once() public {
        bytes32 seed = keccak256("seed two");
        bytes32 wsh = keccak256("another script");
        vm.prank(BOB);
        vm.expectRevert(PraxisSeedPool.NotMaker.selector);
        pool.list(seed, wsh, COMMIT, "");
        vm.prank(MAKER);
        vm.expectRevert(PraxisSeedPool.SeedListed.selector);
        pool.list(SEED, wsh, COMMIT, "");
        vm.prank(MAKER);
        vm.expectRevert(PraxisSeedPool.SeedListed.selector);
        pool.list(seed, WSH, COMMIT, "");
        vm.prank(MAKER);
        vm.expectRevert(PraxisSeedPool.Zero.selector);
        pool.list(seed, wsh, 0, "");
        // a script hash someone reserved first is not listed
        vm.prank(BOB);
        locks.reserve(wsh);
        vm.prank(MAKER);
        vm.expectRevert(PraxisLocks.Taken.selector);
        pool.list(seed, wsh, COMMIT, "");
    }

    function test_a_p2wsh_payment_mints_to_the_booker() public {
        vm.prank(ALICE);
        pool.book(WSH);
        vm.prank(BOB);
        deposit(WSH, pays(0x0020, WSH, SIZE));
        require(token.balanceOf(ALICE) == LOCKFUL && token.totalSupply() == LOCKFUL, "minted");
        (address holder, uint64 sats,,,) = locks.locks(WSH);
        require(holder == address(pool) && sats == SIZE, "held");
    }

    function test_a_taproot_output_with_the_same_bytes_is_not_a_payment() public {
        vm.prank(ALICE);
        pool.book(WSH);
        bytes memory raw = pays(0x5120, WSH, SIZE);
        show(raw);
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        pool.deposit(WSH, "", "", 1, raw, new bytes32[](0), 0, 0);
        // nor a P2WSH output of too little
        raw = pays(0x0020, WSH, SIZE - 1);
        show(raw);
        vm.expectRevert(PraxisSeedPool.TooSmall.selector);
        pool.deposit(WSH, "", "", 1, raw, new bytes32[](0), 0, 0);
    }

    function test_taproot_locks_still_take_only_taproot_payments() public {
        PraxisLocks v1 = new PraxisLocks(relay, 1, 0, address(0));
        bytes32 key = keccak256("output key");
        v1.reserve(key);
        bytes memory raw = pays(0x0020, key, SIZE);
        show(raw);
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        v1.claim(key, "", "", 1, raw, new bytes32[](0), 0, 0);
        raw = pays(0x5120, key, SIZE);
        show(raw);
        v1.claim(key, "", "", 1, raw, new bytes32[](0), 0, 0);
        (, uint64 sats,,,) = v1.locks(key);
        require(sats == SIZE, "v1 claim");
    }

    function test_the_redeem_key_is_where_the_gate_reads_it() public {
        vm.prank(ALICE);
        pool.book(WSH);
        deposit(WSH, pays(0x0020, WSH, SIZE));
        vm.prank(ALICE);
        pool.redeem(WSH, NEW_KEY);
        require(token.totalSupply() == 0, "burned");
        // the gate program reads redeemKeyOf[seed] at slot 7, as in PraxisPool
        bytes32 slot = keccak256(abi.encode(SEED, uint256(7)));
        require(vm.load(address(pool), slot) == NEW_KEY, "slot 7");
        (address holder,,,, bytes32 redeemKey) = locks.locks(WSH);
        require(holder == address(0) && redeemKey == NEW_KEY, "lock burned");
    }

    function test_the_token_has_a_symbol_of_its_own() public view {
        // neither the v1 pools' "txBTC" nor PraxisPool's "txBTC2"
        require(keccak256(bytes(token.symbol())) == keccak256("txBTCq"), "symbol");
        require(token.MINTER() == address(pool), "the pool's");
    }

    function test_the_header_is_praxis_pool_s() public {
        // the same words give the same prefix; the statement differs only by the pool's address
        address[] memory m = new address[](1);
        m[0] = MAKER;
        PraxisLocks own = new PraxisLocks(relay, 1, 0, vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1));
        PraxisPool v1 = new PraxisPool(factory, own, SIZE, m, GATE, words(), 1_861_920_000, 1_893_456_000, 1);
        require(keccak256(v1.headerPrefix()) == keccak256(pool.headerPrefix()), "prefix");
        require(v1.ciphertextId(SEED) == pool.ciphertextId(SEED), "id");
        require(v1.proofNonce(SEED) == pool.proofNonce(SEED), "nonce");
        bytes memory a = v1.gateValues(SEED);
        bytes memory b = pool.gateValues(SEED);
        require(a.length == 93 && b.length == 93, "length");
        for (uint256 i; i < 93; ++i) {
            bool inPool = i >= 41 && i < 61;
            if (inPool) {
                require(b[i] == bytes20(address(pool))[i - 41], "pool");
            } else {
                require(a[i] == b[i], "same");
            }
        }
        require(pool.header(SEED).length == 272, "header");
    }
}
