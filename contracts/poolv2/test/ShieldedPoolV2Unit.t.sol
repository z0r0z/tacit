// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {MockToken, FeeToken, FlagVerifier, RefusesEth} from "./PoolV2Mocks.sol";

/// Re-enters the pool from its ETH payout.
contract Reenterer {
    ShieldedPoolV2 public pool;
    bytes public lastError;

    function set(ShieldedPoolV2 p) external {
        pool = p;
    }

    receive() external payable {
        // Records why the pool refused, and accepts the payout.
        try pool.shield{value: 1e10}(1, 1, 1, "") {}
        catch (bytes memory e) {
            lastError = e;
        }
    }
}

/// The pool's own checks, with a verifier that answers what it is told (FlagVerifier): everything here is the
/// contract's job, not the circuit's. Real proofs: ShieldedPoolV2.t.sol.
contract ShieldedPoolV2UnitTest is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 constant ETH = 1;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockToken txbtc;
    ShieldedPoolV2 pool;
    address alice = makeAddr("alice");

    function _cfg(address token) internal pure returns (ShieldedPoolV2.AssetConfig[] memory cfg) {
        cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, 10e8, 10e8, 7 days, 1000e8);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT, 0.1e8, 0.1e8, 7 days, 10e8);
    }

    function setUp() public {
        hasher = new Poseidon2Hasher();
        verifier = new FlagVerifier();
        txbtc = new MockToken();
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), _cfg(address(txbtc)));
        vm.deal(alice, 1000 ether);
        txbtc.mint(alice, 100e8 * UNIT);
        vm.prank(alice);
        txbtc.approve(address(pool), type(uint256).max);
    }

    function _memo() internal pure returns (bytes memory) {
        return new bytes(1152);
    }

    function _shieldEth(uint64 units) internal returns (uint256) {
        vm.prank(alice);
        return pool.shield{value: uint256(units) * UNIT}(ETH, units, 42, "");
    }

    /// A transaction the FlagVerifier accepts: one input, the rest out to `to`.
    function _tx(uint256 nf, uint64 exit, address to) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.root = pool.root();
        t.asset = ETH;
        t.nf = [nf, uint256(0)];
        t.recipient = to;
        t.exit = exit;
    }

    // ─────────── constructor ───────────

    function test_constructorRefusesBadConfigs() public {
        IPoolV2Verifier v = IPoolV2Verifier(address(verifier));
        IPoolV2Hasher h = IPoolV2Hasher(address(hasher));
        ShieldedPoolV2.AssetConfig[] memory c;

        c = _cfg(address(txbtc));
        c[1].id = ETH; // duplicate id
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].id = 0;
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].id = R;
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].unit = 0;
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].cap0 = c[1].capMax + 1;
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].capStep = 0; // no ramp, but cap0 != capMax
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        c[1].capPeriod = 0; // a ramp with no period
        _expectBadConfig(v, h, c);
        c = _cfg(address(0xdead)); // a token with no code
        _expectBadConfig(v, h, c);
        c = _cfg(address(0)); // ETH twice
        _expectBadConfig(v, h, c);
        c = new ShieldedPoolV2.AssetConfig[](0);
        _expectBadConfig(v, h, c);
        c = _cfg(address(txbtc));
        _expectBadConfig(IPoolV2Verifier(address(0x1234)), h, c); // no code
        // A hasher that is not pool v2's Poseidon2.
        vm.expectRevert();
        new ShieldedPoolV2(v, IPoolV2Hasher(address(verifier)), c);

        // A fixed cap (no ramp) is fine.
        c[1].capStep = 0;
        c[1].capPeriod = 0;
        c[1].cap0 = c[1].capMax;
        ShieldedPoolV2 p = new ShieldedPoolV2(v, h, c);
        assertEq(p.capOf(TXBTC), 10e8);
    }

    function _expectBadConfig(IPoolV2Verifier v, IPoolV2Hasher h, ShieldedPoolV2.AssetConfig[] memory c) internal {
        vm.expectRevert(ShieldedPoolV2.BadConfig.selector);
        new ShieldedPoolV2(v, h, c);
    }

    function test_views() public view {
        assertEq(pool.unitOf(ETH), UNIT);
        assertEq(pool.unitOf(TXBTC), UNIT);
        assertEq(pool.tokenOf(ETH), address(0));
        assertEq(pool.tokenOf(TXBTC), address(txbtc));
        assertEq(pool.capOf(ETH), 10e8);
        assertEq(pool.room(ETH), 10e8);
        assertEq(pool.held(ETH), 0);
        uint256[] memory ids = pool.assetIds();
        assertEq(ids.length, 2);
        assertEq(ids[0], ETH);
        assertEq(ids[1], TXBTC);
        assertEq(pool.root(), hasher.zero(32));
        assertTrue(pool.knownRoot(pool.root()));
    }

    function test_unknownAsset() public {
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        pool.unitOf(2); // V2's TAC: not in this pool
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        pool.shield(3, 1, 1, "");
    }

    // ─────────── caps ───────────

    function testFuzz_capRamp(uint256 dt) public {
        dt = bound(dt, 0, 100 * 365 days);
        vm.warp(block.timestamp + dt);
        uint256 steps = dt / 7 days;
        uint256 expect = 10e8 + steps * 10e8;
        if (expect > 1000e8) expect = 1000e8;
        assertEq(pool.capOf(ETH), expect);
        assertLe(pool.capOf(ETH), 1000e8);
    }

    function test_capBoundsShieldsOnly() public {
        _shieldEth(10e8); // exactly the cap
        assertEq(pool.room(ETH), 0);
        vm.prank(alice);
        vm.expectRevert(ShieldedPoolV2.OverCap.selector);
        pool.shield{value: UNIT}(ETH, 1, 42, "");
        // Exits still work at a full cap.
        pool.transact(_tx(77, 1, alice));
        assertEq(pool.room(ETH), 1);
        // And the ramp opens room.
        vm.warp(block.timestamp + 7 days);
        assertEq(pool.room(ETH), 10e8 + 1);
    }

    // ─────────── shield ───────────

    function test_shieldChecks() public {
        vm.startPrank(alice);
        vm.expectRevert(ShieldedPoolV2.ZeroUnits.selector);
        pool.shield(ETH, 0, 1, "");
        vm.expectRevert(ShieldedPoolV2.NotField.selector);
        pool.shield{value: UNIT}(ETH, 1, R, "");
        vm.expectRevert(ShieldedPoolV2.WrongValue.selector);
        pool.shield{value: UNIT - 1}(ETH, 1, 1, "");
        vm.expectRevert(ShieldedPoolV2.WrongValue.selector);
        pool.shield{value: UNIT + 1}(ETH, 1, 1, "");
        vm.expectRevert(ShieldedPoolV2.WrongValue.selector);
        pool.shield{value: 1}(TXBTC, 1, 1, ""); // ETH with a token shield
        uint256[5] memory bad = [uint256(1), 32, 1151, 1153, 2304];
        for (uint256 i; i < bad.length; ++i) {
            bytes memory m = new bytes(bad[i]);
            vm.expectRevert(ShieldedPoolV2.BadMemo.selector);
            pool.shield{value: UNIT}(ETH, 1, 1, m);
        }
        pool.shield{value: UNIT}(ETH, 1, 1, _memo());
        pool.shield(TXBTC, 5, 1, "");
        vm.stopPrank();
        assertEq(pool.held(ETH), 1);
        assertEq(pool.held(TXBTC), 5);
        assertEq(txbtc.balanceOf(address(pool)), 5 * UNIT);
    }

    function test_shieldEventAndLeaf() public {
        uint256 leaf = hasher.h3(3, ETH, 7, 42);
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Shielded(ETH, alice, leaf, 0, 7, 42, "");
        _shieldEth(7);
        assertEq(pool.root(), _rootOfPair(leaf, 0));
        assertEq(pool.nextIndex(), 2);
    }

    function _rootOfPair(uint256 l, uint256 r) internal view returns (uint256 node) {
        node = hasher.h2(0, l, r);
        for (uint256 lvl = 1; lvl < 32; ++lvl) node = hasher.h2(0, node, hasher.zero(lvl));
    }

    function test_feeOnTransferTokenRefused() public {
        FeeToken ft = new FeeToken();
        ShieldedPoolV2 p = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), _cfg(address(ft)));
        ft.mint(alice, 1e30);
        vm.startPrank(alice);
        ft.approve(address(p), type(uint256).max);
        vm.expectRevert(ShieldedPoolV2.ShortArrival.selector);
        p.shield(TXBTC, 100, 1, "");
        vm.stopPrank();
    }

    function test_shieldFromAContract() public {
        // Anyone, any contract included (no tx.origin or EOA check): the test contract itself shields.
        vm.deal(address(this), 1 ether);
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Shielded(ETH, address(this), hasher.h3(3, ETH, 1, 9), 0, 1, 9, "");
        pool.shield{value: UNIT}(ETH, 1, 9, "");
    }

    // ─────────── transact ───────────

    function test_transactChecks() public {
        _shieldEth(100);
        ShieldedPoolV2.Transaction memory t;

        t = _tx(0, 1, alice);
        vm.expectRevert(ShieldedPoolV2.NoInput.selector);
        pool.transact(t);

        t = _tx(5, 1, alice);
        t.nf[1] = 5;
        vm.expectRevert(ShieldedPoolV2.DuplicateNullifier.selector);
        pool.transact(t);

        t = _tx(R, 1, alice);
        vm.expectRevert(ShieldedPoolV2.NotField.selector);
        pool.transact(t);
        t = _tx(5, 1, alice);
        t.out[1] = R;
        vm.expectRevert(ShieldedPoolV2.NotField.selector);
        pool.transact(t);

        t = _tx(5, 1, alice);
        t.root = 12345;
        vm.expectRevert(ShieldedPoolV2.UnknownRoot.selector);
        pool.transact(t);

        t = _tx(5, 1, alice);
        t.asset = 2;
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        pool.transact(t);

        // Memo lengths: 1152 for a non-empty output, 0 for an empty one.
        t = _tx(5, 1, alice);
        t.out[0] = 99;
        vm.expectRevert(ShieldedPoolV2.BadMemo.selector);
        pool.transact(t);
        t.memo0 = new bytes(1151);
        vm.expectRevert(ShieldedPoolV2.BadMemo.selector);
        pool.transact(t);
        t.memo0 = _memo();
        t.memo1 = new bytes(1);
        vm.expectRevert(ShieldedPoolV2.BadMemo.selector);
        pool.transact(t);

        // Dead ends.
        t = _tx(5, 1, address(0));
        vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
        pool.transact(t);
        t = _tx(5, 1, address(pool));
        vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
        pool.transact(t);
        t = _tx(5, 0, address(0));
        t.fee = 1;
        vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
        pool.transact(t);
        t.relayer = address(pool);
        vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
        pool.transact(t);

        // Caller binding.
        t = _tx(5, 1, alice);
        t.caller = address(0xCA11);
        vm.expectRevert(ShieldedPoolV2.NotCaller.selector);
        pool.transact(t);
        vm.prank(address(0xCA11));
        pool.transact(t);
        assertTrue(pool.spent(5));

        // A bad proof.
        verifier.set(false);
        t = _tx(6, 1, alice);
        vm.expectRevert(ShieldedPoolV2.InvalidProof.selector);
        pool.transact(t);
    }

    function test_deadEndToken() public {
        txbtc.mint(alice, 0);
        vm.prank(alice);
        pool.shield(TXBTC, 100, 1, "");
        ShieldedPoolV2.Transaction memory t = _tx(5, 1, address(txbtc));
        t.asset = TXBTC;
        vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
        pool.transact(t);
    }

    function test_heldIsTheLastLine() public {
        // Even if a proof were wrong (the verifier says yes to anything), an exit can never take more of an asset than
        // the pool holds for it: no reach into another asset's funds.
        _shieldEth(100);
        vm.prank(alice);
        pool.shield(TXBTC, 50, 1, "");
        ShieldedPoolV2.Transaction memory t = _tx(5, 101, alice);
        vm.expectRevert(); // arithmetic underflow
        pool.transact(t);
        t = _tx(5, 51, alice);
        t.asset = TXBTC;
        vm.expectRevert();
        pool.transact(t);
        t = _tx(5, 100, alice);
        pool.transact(t);
        assertEq(pool.held(ETH), 0);
        assertEq(address(pool).balance, 0);
    }

    function test_payoutToRefusingRecipientRevertsAll() public {
        _shieldEth(100);
        RefusesEth r = new RefusesEth();
        ShieldedPoolV2.Transaction memory t = _tx(5, 1, address(r));
        vm.expectRevert();
        pool.transact(t);
        assertFalse(pool.spent(5));
        assertEq(pool.held(ETH), 100);
    }

    function test_reentryFromPayoutIsRefused() public {
        _shieldEth(100);
        Reenterer r = new Reenterer();
        r.set(pool);
        vm.deal(address(r), 1 ether);
        ShieldedPoolV2.Transaction memory t = _tx(5, 1, address(r));
        pool.transact(t);
        assertEq(r.lastError(), abi.encodeWithSelector(ShieldedPoolV2.Locked.selector));
        assertEq(pool.held(ETH), 99, "the re-entered shield did not count");
    }

    function test_transactEvents() public {
        _shieldEth(100);
        ShieldedPoolV2.Transaction memory t = _tx(5, 3, alice);
        t.nf[1] = 6;
        t.out[0] = 11;
        t.memo0 = _memo();
        t.relayer = address(0xFEE);
        t.fee = 2;
        t.exitData = hex"c0ffee";
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Transacted(ETH, 5, 6, 11, 0, 2, t.memo0, "");
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Exited(ETH, alice, 3, address(0xFEE), 2, address(0), hex"c0ffee");
        pool.transact(t);
        assertEq(address(0xFEE).balance, 2 * UNIT);
        assertEq(pool.nextIndex(), 4);
        assertEq(pool.held(ETH), 95);
    }

    // ─────────── tree ───────────

    function test_treeMatchesAFullRecompute() public {
        // Up to 33 inserts (66 leaves) through the sparse frontier = the same leaves hashed from scratch, checked after
        // inserts that cross subtree boundaries at several levels.
        uint256[] memory leaves = new uint256[](66);
        vm.deal(address(this), 1 ether);
        for (uint256 i; i < 33; ++i) {
            pool.shield{value: UNIT}(ETH, 1, i + 100, "");
            leaves[2 * i] = hasher.h3(3, ETH, 1, i + 100);
            uint256 n = 2 * (i + 1);
            if (n <= 10 || n == 16 || n == 18 || n == 32 || n == 34 || n == 64 || n == 66) {
                assertEq(pool.root(), _recompute(leaves, n), string.concat("root after ", vm.toString(n), " leaves"));
            }
        }
    }

    function _recompute(uint256[] memory leaves, uint256 n) internal view returns (uint256) {
        uint256[] memory level = leaves;
        for (uint256 lvl; lvl < 32; ++lvl) {
            uint256 m = (n + 1) / 2;
            uint256[] memory up = new uint256[](m);
            for (uint256 i; i < m; ++i) {
                uint256 r = 2 * i + 1 < n ? level[2 * i + 1] : hasher.zero(lvl);
                up[i] = hasher.h2(0, level[2 * i], r);
            }
            level = up;
            n = m;
        }
        return level[0];
    }

    function test_hasherRefusesNonField() public {
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.h2(0, R, 0);
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.h3(0, 0, 0, R);
        uint256[31] memory f;
        vm.expectRevert(Poseidon2Hasher.BadIndex.selector);
        hasher.insertPair(1, 2, 3, f);
        vm.expectRevert(Poseidon2Hasher.BadIndex.selector);
        hasher.insertPair(1, 2, 2 ** 32, f);
        f[1] = R;
        vm.expectRevert(Poseidon2Hasher.NotField.selector);
        hasher.insertPair(1, 2, 4, f); // index 4: bit 2 set, so level 2 reads frontier[1]
    }
}
