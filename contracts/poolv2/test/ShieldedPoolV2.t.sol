// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {MockToken, MockVenue} from "./PoolV2Mocks.sol";
import {TransactVerifierDEV} from "./TransactVerifierDEV.sol"; // for deployCodeTo: forge only links what a test imports

/// ShieldedPoolV2 with real proofs: the DEV key for transact.circom (not a ceremony) and the scenario written by
/// tools/pool-v2/make-transact-fixture.mjs, replayed on the same fixed addresses so extHash matches.
///   S1-S3 shields; T1 1-in 2-out with exit and fee; T2 through SwapShieldRouter (ETH -> txBTC, shielded in the same
///   transaction); T3 2-in txBTC exit with no outputs; T4 2-in 1-out with no exit.
contract ShieldedPoolV2Test is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 constant ETH = 1;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    string json;
    ShieldedPoolV2 pool;
    SwapShieldRouter router;
    MockVenue venue;
    MockToken txbtc;
    address recipient;
    address relayer;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        json = vm.readFile("test/fixtures/transact.json");
        assertEq(block.chainid, vm.parseJsonUint(json, ".chainId"));
        recipient = _addr("recipient");
        relayer = _addr("relayer");
        deployCodeTo("src/Poseidon2Hasher.sol:Poseidon2Hasher", _addr("hasher"));
        deployCodeTo("test/TransactVerifierDEV.sol:TransactVerifierDEV", _addr("verifier"));
        deployCodeTo("test/PoolV2Mocks.sol:MockToken", _addr("txbtc"));
        txbtc = MockToken(_addr("txbtc"));

        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, 10e8, 10e8, 7 days, 1000e8); // 10 ETH, +10/week, 1000
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT, 0.1e8, 0.1e8, 7 days, 10e8); // 0.1 BTC, +0.1/week, 10
        deployCodeTo(
            "src/ShieldedPoolV2.sol:ShieldedPoolV2",
            abi.encode(IPoolV2Verifier(_addr("verifier")), IPoolV2Hasher(_addr("hasher")), cfg),
            _addr("pool")
        );
        pool = ShieldedPoolV2(_addr("pool"));
        deployCodeTo("src/SwapShieldRouter.sol:SwapShieldRouter", abi.encode(pool), _addr("router"));
        router = SwapShieldRouter(payable(_addr("router")));
        deployCodeTo("test/PoolV2Mocks.sol:MockVenue", abi.encode(txbtc), _addr("venue"));
        venue = MockVenue(payable(_addr("venue")));
        venue.setRate(vm.parseJsonUint(json, ".rate"));

        vm.deal(alice, 10 ether);
        vm.deal(bob, 10 ether);
        txbtc.mint(alice, 1e8 * UNIT);
        txbtc.mint(bob, 1e8 * UNIT);
        vm.prank(alice);
        txbtc.approve(address(pool), type(uint256).max);
        vm.prank(bob);
        txbtc.approve(address(pool), type(uint256).max);
        assertEq(pool.root(), vm.parseJsonUint(json, ".emptyRoot"));
    }

    // ─────────── fixture access ───────────

    function _addr(string memory k) internal view returns (address) {
        return vm.parseJsonAddress(json, string.concat(".addresses.", k));
    }

    function _s(uint256 i, string memory k) internal pure returns (string memory) {
        return string.concat(".steps[", vm.toString(i), "].", k);
    }

    function _tx(uint256 i) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.proof = vm.parseJsonBytes(json, _s(i, "tx.proof"));
        t.root = vm.parseJsonUint(json, _s(i, "tx.root"));
        t.asset = vm.parseJsonUint(json, _s(i, "tx.asset"));
        uint256[] memory nf = vm.parseJsonUintArray(json, _s(i, "tx.nf"));
        uint256[] memory out = vm.parseJsonUintArray(json, _s(i, "tx.out"));
        t.nf = [nf[0], nf[1]];
        t.out = [out[0], out[1]];
        t.recipient = vm.parseJsonAddress(json, _s(i, "tx.recipient"));
        t.exit = uint64(vm.parseJsonUint(json, _s(i, "tx.exit")));
        t.relayer = vm.parseJsonAddress(json, _s(i, "tx.relayer"));
        t.fee = uint64(vm.parseJsonUint(json, _s(i, "tx.fee")));
        t.caller = vm.parseJsonAddress(json, _s(i, "tx.caller"));
        t.memo0 = vm.parseJsonBytes(json, _s(i, "tx.memo0"));
        t.memo1 = vm.parseJsonBytes(json, _s(i, "tx.memo1"));
        t.exitData = vm.parseJsonBytes(json, _s(i, "tx.exitData"));
    }

    function _shieldStep(uint256 i) internal {
        address who = keccak256(bytes(vm.parseJsonString(json, _s(i, "who")))) == keccak256("alice") ? alice : bob;
        uint256 asset = vm.parseJsonUint(json, _s(i, "asset"));
        uint64 units = uint64(vm.parseJsonUint(json, _s(i, "units")));
        uint256 inner = vm.parseJsonUint(json, _s(i, "inner"));
        vm.prank(who);
        uint256 index = asset == ETH
            ? pool.shield{value: uint256(units) * UNIT}(asset, units, inner, "")
            : pool.shield(asset, units, inner, "");
        assertEq(index, vm.parseJsonUint(json, _s(i, "index")), "shield index");
        assertEq(pool.root(), vm.parseJsonUint(json, _s(i, "rootAfter")), "root after shield (Solidity tree = JS tree)");
    }

    function _shields() internal {
        for (uint256 i; i < 3; ++i) _shieldStep(i);
    }

    function _runT1() internal {
        ShieldedPoolV2.Transaction memory t = _tx(3);
        assertEq(pool.extHashOf(t), vm.parseJsonUint(json, _s(3, "extHash")), "extHash: Solidity = JS");
        vm.prank(relayer);
        pool.transact(t);
        assertEq(pool.root(), vm.parseJsonUint(json, _s(3, "rootAfter")));
    }

    function _runT2() internal {
        vm.prank(relayer);
        router.run(_tx(4));
        assertEq(pool.root(), vm.parseJsonUint(json, _s(4, "rootAfter")));
    }

    // ─────────── the scenario ───────────

    function test_scenario() public {
        _shields();
        assertEq(pool.held(ETH), 150_000_000);
        assertEq(pool.held(TXBTC), 100_000);

        // T1
        _runT1();
        assertEq(recipient.balance, 0.09 ether);
        assertEq(relayer.balance, 0.01 ether);
        assertEq(pool.held(ETH), 140_000_000);
        ShieldedPoolV2.Transaction memory t1 = _tx(3);
        assertTrue(pool.spent(t1.nf[0]));
        assertFalse(pool.spent(0));

        // T2: router, ETH -> txBTC, shielded in the same transaction.
        uint256 swapUnits = vm.parseJsonUint(json, ".swapUnits");
        uint256 relayerTxbtc = txbtc.balanceOf(relayer);
        _runT2();
        assertEq(pool.held(ETH), 140_000_000 - 51_000_000);
        assertEq(pool.held(TXBTC), 100_000 + swapUnits);
        assertEq(relayer.balance, 0.02 ether);
        assertGt(txbtc.balanceOf(relayer), relayerTxbtc, "dust below one unit went to the relayer");
        assertLt(txbtc.balanceOf(relayer) - relayerTxbtc, UNIT);
        assertEq(address(router).balance, 0, "router keeps nothing");
        assertEq(txbtc.balanceOf(address(router)), 0, "router keeps nothing");

        // T3: txBTC, 2 in, all out.
        vm.prank(relayer);
        pool.transact(_tx(5));
        assertEq(txbtc.balanceOf(recipient), (100_000 + swapUnits - 1_000) * UNIT);
        assertEq(pool.held(TXBTC), 0);
        assertEq(pool.root(), vm.parseJsonUint(json, _s(5, "rootAfter")), "no outputs: root unchanged");

        // T4: bob joins two notes, no exit, submits it himself.
        vm.prank(bob);
        pool.transact(_tx(6));
        assertEq(pool.held(ETH), 89_000_000);
        assertEq(pool.root(), vm.parseJsonUint(json, _s(6, "rootAfter")));

        // Solvency: the pool holds exactly held * unit of each asset.
        assertEq(address(pool).balance, pool.held(ETH) * UNIT);
        assertEq(txbtc.balanceOf(address(pool)), pool.held(TXBTC) * UNIT);
    }

    /// A whole transaction's gas from execution gas and calldata (EIP-2028 and EIP-7623: tokens = zero bytes +
    /// 4 x non-zero bytes; 21,000 + max(4 x tokens + execution, 10 x tokens)).
    function _logTx(string memory what, bytes memory data, uint256 execution) internal {
        uint256 tokens;
        for (uint256 i; i < data.length; ++i) tokens += data[i] == 0 ? 1 : 4;
        uint256 standard = 4 * tokens + execution;
        uint256 floor = 10 * tokens;
        emit log_named_uint(string.concat(what, ": execution"), execution);
        emit log_named_uint(string.concat(what, ": whole transaction"), 21_000 + (standard > floor ? standard : floor));
    }

    /// Execution gas of each call (forge: no 21,000 base and no calldata), and the whole transaction from it.
    function test_gas() public {
        uint256[3] memory inner;
        for (uint256 i; i < 3; ++i) inner[i] = vm.parseJsonUint(json, _s(i, "inner"));
        uint256 used;

        vm.prank(alice);
        uint256 g = gasleft();
        pool.shield{value: 1 ether}(ETH, 100_000_000, inner[0], "");
        used = g - gasleft();
        _logTx("shield ETH, first insert", abi.encodeCall(pool.shield, (ETH, 100_000_000, inner[0], "")), used);

        vm.prank(bob);
        g = gasleft();
        pool.shield{value: 0.5 ether}(ETH, 50_000_000, inner[1], "");
        used = g - gasleft();
        _logTx("shield ETH, second insert", abi.encodeCall(pool.shield, (ETH, 50_000_000, inner[1], "")), used);

        vm.prank(alice);
        g = gasleft();
        pool.shield(TXBTC, 100_000, inner[2], "");
        used = g - gasleft();
        _logTx("shield txBTC (token pull), third insert", abi.encodeCall(pool.shield, (TXBTC, 100_000, inner[2], "")), used);
        assertEq(pool.root(), vm.parseJsonUint(json, _s(2, "rootAfter")));

        ShieldedPoolV2.Transaction memory t = _tx(3);
        vm.prank(relayer);
        g = gasleft();
        pool.transact(t);
        used = g - gasleft();
        _logTx("transact T1: 1 in, 2 out + memos, exit + fee (ETH)", abi.encodeCall(pool.transact, (t)), used);

        t = _tx(4);
        vm.prank(relayer);
        g = gasleft();
        router.run(t);
        used = g - gasleft();
        _logTx("router T2: transact + swap + shield", abi.encodeCall(router.run, (t)), used);

        t = _tx(5);
        vm.prank(relayer);
        g = gasleft();
        pool.transact(t);
        used = g - gasleft();
        _logTx("transact T3: 2 in, no outputs, exit + fee (txBTC)", abi.encodeCall(pool.transact, (t)), used);

        t = _tx(6);
        vm.prank(bob);
        g = gasleft();
        pool.transact(t);
        used = g - gasleft();
        _logTx("transact T4: 2 in, 1 out + memo, no exit", abi.encodeCall(pool.transact, (t)), used);
    }

    // ─────────── what the proof binds ───────────

    function _expectInvalid(ShieldedPoolV2.Transaction memory t) internal {
        vm.prank(relayer);
        vm.expectRevert(ShieldedPoolV2.InvalidProof.selector);
        pool.transact(t);
    }

    function test_replayIsRefused() public {
        _shields();
        _runT1();
        ShieldedPoolV2.Transaction memory t = _tx(3);
        vm.expectRevert(ShieldedPoolV2.Spent.selector);
        pool.transact(t);
    }

    function test_everyBoundFieldIsBound() public {
        _shields();
        ShieldedPoolV2.Transaction memory t;

        t = _tx(3);
        t.fee += 1;
        t.exit -= 1; // same publicOut: only extHash can tell
        _expectInvalid(t);

        t = _tx(3);
        t.recipient = address(0xBEEF);
        _expectInvalid(t);

        t = _tx(3);
        t.relayer = address(0xBEEF);
        _expectInvalid(t);

        t = _tx(3);
        t.caller = relayer;
        _expectInvalid(t);

        t = _tx(3);
        t.memo0[100] ^= 0x01;
        _expectInvalid(t);

        t = _tx(3);
        t.memo1[1151] ^= 0x80;
        _expectInvalid(t);

        t = _tx(3);
        t.exitData = hex"00";
        _expectInvalid(t);

        t = _tx(3);
        (t.out[0], t.out[1]) = (t.out[1], t.out[0]); // swapped outputs (memos swapped too, so lengths pass)
        (t.memo0, t.memo1) = (t.memo1, t.memo0);
        _expectInvalid(t);

        t = _tx(3);
        t.root = pool.knownRoot(vm.parseJsonUint(json, _s(1, "rootAfter"))) ? vm.parseJsonUint(json, _s(1, "rootAfter")) : 0;
        _expectInvalid(t); // another known root

        t = _tx(3);
        t.exit += 1; // more out than the proof allows
        _expectInvalid(t);

        t = _tx(3);
        t.proof[0] ^= 0x01;
        vm.prank(relayer);
        vm.expectRevert();
        pool.transact(t);

        // Another chain.
        t = _tx(3);
        vm.chainId(1);
        _expectInvalid(t);
        vm.chainId(31337);

        // The untouched transaction still goes through afterwards.
        _runT1();
    }

    function test_proofForAnotherPoolIsRefused() public {
        // Same verifier and hasher, same deposits, another address: extHash names the pool.
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, 10e8, 10e8, 7 days, 1000e8);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT, 0.1e8, 0.1e8, 7 days, 10e8);
        ShieldedPoolV2 other =
            new ShieldedPoolV2(IPoolV2Verifier(_addr("verifier")), IPoolV2Hasher(_addr("hasher")), cfg);
        ShieldedPoolV2 keep = pool;
        pool = other;
        vm.prank(alice);
        txbtc.approve(address(other), type(uint256).max);
        _shields();
        assertEq(other.root(), vm.parseJsonUint(json, _s(2, "rootAfter")));
        _expectInvalid(_tx(3));
        pool = keep;
    }

    // ─────────── the router: atomic or nothing ───────────

    function test_routerTxCannotBeSubmittedDirectly() public {
        _shields();
        _runT1();
        ShieldedPoolV2.Transaction memory t = _tx(4);
        vm.prank(relayer);
        vm.expectRevert(ShieldedPoolV2.NotCaller.selector);
        pool.transact(t);
    }

    function test_routerBelowMinOutRevertsEverything() public {
        _shields();
        _runT1();
        ShieldedPoolV2.Transaction memory t = _tx(4);
        uint256 heldEth = pool.held(ETH);
        uint256 rootBefore = pool.root();
        venue.setRate(0.028e18); // a sandwich: below minOut
        vm.prank(relayer);
        vm.expectRevert(SwapShieldRouter.BelowMinOut.selector);
        router.run(t);
        assertFalse(pool.spent(t.nf[0]), "note not spent");
        assertEq(pool.held(ETH), heldEth);
        assertEq(pool.root(), rootBefore);
        // The same proof goes through once the price is back.
        venue.setRate(vm.parseJsonUint(json, ".rate"));
        _runT2();
    }

    function test_routerFullCapRevertsEverything() public {
        _shields();
        _runT1();
        ShieldedPoolV2.Transaction memory t = _tx(4);
        // Bob fills the txBTC cap, leaving less room than the swap brings.
        uint256 room = pool.room(TXBTC);
        vm.prank(bob);
        pool.shield(TXBTC, uint64(room - 1000), 7, "");
        vm.prank(relayer);
        vm.expectRevert(ShieldedPoolV2.OverCap.selector);
        router.run(t);
        assertFalse(pool.spent(t.nf[0]), "note not spent");
        // The ramp grows the cap; then it goes through (on a tree with Bob's extra note, so another root).
        vm.warp(block.timestamp + 7 days);
        vm.prank(relayer);
        router.run(t);
        assertTrue(pool.spent(t.nf[0]));
    }

    function test_routerExpired() public {
        _shields();
        _runT1();
        vm.warp(vm.parseJsonUint(json, ".deadline") + 1);
        vm.expectRevert(SwapShieldRouter.Expired.selector);
        router.run(_tx(4));
    }

    function test_routerVenueKeepsInput() public {
        _shields();
        _runT1();
        venue.setKeepSome(true);
        vm.expectRevert(SwapShieldRouter.InputLeft.selector);
        router.run(_tx(4));
    }

    function test_routerRefusesStrayEth() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(router).call{value: 1}("");
        assertFalse(ok);
    }

    function test_routerRefusesOthersTransactions() public {
        _shields();
        vm.expectRevert(SwapShieldRouter.NotForThisRouter.selector);
        router.run(_tx(3)); // T1 pays a recipient, not the router
    }
}
