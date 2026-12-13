// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {MockToken, FlagVerifier} from "./PoolV2Mocks.sol";
import {DeployPoolV2} from "../script/DeployPoolV2.s.sol";

/// The deploy script's txBTC cap: the fixed ramp a pool it lands keeps for good (1 BTC at deploy, 1 BTC more every 30 days, 25 BTC at
/// most), the flat cap only a test network may take instead, and the check the script holds a landed pool to.
contract DeployPoolV2CapTest is Test {
    uint256 constant ETH = 1;
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint64 constant BTC = 1e8; // in sats, the pool's txBTC unit

    DeployPoolV2 script;
    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockToken txbtc;
    address alice = makeAddr("alice");

    function setUp() public {
        script = new DeployPoolV2();
        hasher = new Poseidon2Hasher();
        verifier = new FlagVerifier();
        txbtc = new MockToken();
    }

    function _pool(ShieldedPoolV2.AssetConfig memory btc) internal returns (ShieldedPoolV2) {
        ShieldedPoolV2.AssetConfig[] memory a = new ShieldedPoolV2.AssetConfig[](2);
        a[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT, 10e8, 0, 0, 10e8);
        a[1] = btc;
        return new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), a);
    }

    function _ramp() internal view returns (ShieldedPoolV2.AssetConfig memory) {
        return script.txbtcConfig(address(txbtc), 0);
    }

    function test_theRampIsTheDefaultOnEveryChain() public {
        uint256[3] memory chains = [uint256(1), 11155111, 31337];
        for (uint256 i; i < chains.length; ++i) {
            vm.chainId(chains[i]);
            ShieldedPoolV2.AssetConfig memory c = _ramp();
            assertEq(c.id, TXBTC);
            assertEq(c.token, address(txbtc));
            assertEq(c.unit, UNIT);
            assertEq(c.cap0, 1 * BTC, "1 BTC at deploy");
            assertEq(c.capStep, 1 * BTC, "1 BTC a step");
            assertEq(c.capPeriod, 30 days, "a step every 30 days");
            assertEq(c.capMax, 25 * BTC, "25 BTC at most");
        }
    }

    /// The pool a deploy lands follows the ramp, read from the pool itself at each edge.
    function test_aLandedPoolFollowsTheRamp() public {
        ShieldedPoolV2 pool = _pool(_ramp());
        uint256 t0 = pool.deployedAt();
        uint256[8] memory at = [uint256(0), 30 days - 1, 30 days, 60 days, 719 days, 720 days - 1, 720 days, 3650 days];
        uint64[8] memory cap = [1 * BTC, 1 * BTC, 2 * BTC, 3 * BTC, 24 * BTC, 24 * BTC, 25 * BTC, 25 * BTC];
        for (uint256 i; i < at.length; ++i) {
            vm.warp(t0 + at[i]);
            assertEq(pool.capOf(TXBTC), cap[i]);
            assertEq(script.capAt(_ramp(), at[i]), cap[i]);
        }
    }

    /// The cap is what shield takes: 1 BTC fits at deploy and one sat more does not; after 30 days another BTC fits.
    function test_shieldStopsAtTheRamp() public {
        ShieldedPoolV2 pool = _pool(_ramp());
        txbtc.mint(alice, uint256(100 * BTC) * UNIT);
        vm.startPrank(alice);
        txbtc.approve(address(pool), type(uint256).max);
        pool.shield(TXBTC, BTC, 42, "");
        vm.expectRevert(ShieldedPoolV2.OverCap.selector);
        pool.shield(TXBTC, 1, 43, "");
        vm.warp(pool.deployedAt() + 30 days);
        pool.shield(TXBTC, BTC, 44, "");
        vm.expectRevert(ShieldedPoolV2.OverCap.selector);
        pool.shield(TXBTC, 1, 45, "");
        vm.stopPrank();
        assertEq(pool.held(TXBTC), 2 * BTC);
    }

    function test_aFlatCapOnlyOnATestNetwork() public {
        vm.chainId(11155111);
        ShieldedPoolV2.AssetConfig memory c = script.txbtcConfig(address(txbtc), 50_000_000);
        assertEq(c.cap0, 50_000_000);
        assertEq(c.capMax, 50_000_000);
        assertEq(c.capStep, 0);
        assertEq(c.capPeriod, 0);
        vm.expectRevert(bytes("POOL_V2_TXBTC_CAP is too large"));
        script.txbtcConfig(address(txbtc), uint256(type(uint64).max) + 1);

        // only the listed test chains: mainnet, and any other chain the same addresses could land on, refuse it
        uint256[3] memory live = [uint256(1), 8453, 42161];
        for (uint256 i; i < live.length; ++i) {
            vm.chainId(live[i]);
            vm.expectRevert(bytes("a flat txBTC cap is for test networks only"));
            script.txbtcConfig(address(txbtc), 50_000_000);
        }
        uint256[4] memory tests = [uint256(11155111), 17000, 560048, 31337];
        for (uint256 i; i < tests.length; ++i) {
            assertTrue(script.isTestChain(tests[i]));
        }
        assertFalse(script.isTestChain(1) || script.isTestChain(10) || script.isTestChain(8453));
    }

    /// ETH's cap: in units of 1e10 wei and at most 10,000 ETH (a wei amount typed by mistake is refused, not cut to 64 bits), and on
    /// mainnet anything but the default only when it is typed twice.
    function test_theEthCapIsBoundedAndInUnits() public {
        vm.chainId(11155111);
        assertEq(script.ethCapOf(10e8, 0), 10e8);
        assertEq(script.ethCapOf(1e12, 0), 1e12);
        vm.expectRevert(bytes("POOL_V2_ETH_CAP is in units of 1e10 wei, at most 1e12 (10,000 ETH)"));
        script.ethCapOf(100 ether, 0); // 100 ETH in wei
        vm.expectRevert(bytes("POOL_V2_ETH_CAP is in units of 1e10 wei, at most 1e12 (10,000 ETH)"));
        script.ethCapOf(0, 0);
        vm.chainId(1);
        assertEq(script.ethCapOf(script.ETH_CAP_DEFAULT(), 0), 10 ether / UNIT);
        vm.expectRevert(bytes("on mainnet, POOL_V2_ETH_CAP_CONFIRM must repeat POOL_V2_ETH_CAP"));
        script.ethCapOf(50e8, 0);
        assertEq(script.ethCapOf(50e8, 50e8), 50e8);
    }

    /// The V2 the router deposits into has no default. Mainnet must name it (or 0x0 for no router); a test network may leave it out.
    function test_theV2AddressHasNoDefault() public {
        address someV2 = makeAddr("some v2");
        assertEq(script.v2Of(true, someV2, 1), someV2);
        assertEq(script.v2Of(true, address(0), 1), address(0)); // named as "no router"
        vm.expectRevert(bytes("on mainnet, set POOL_V2_TACITBLOCKS (the V2 to deposit into, or 0x0 for no router)"));
        script.v2Of(false, address(0), 1);
        assertEq(script.v2Of(false, address(0), 11155111), address(0));
        // and the plan itself refuses mainnet with the variable unset (alpha's address is no longer filled in)
        vm.chainId(1);
        vm.expectRevert(bytes("on mainnet, set POOL_V2_TACITBLOCKS (the V2 to deposit into, or 0x0 for no router)"));
        script.plan(makeAddr("deployer"), "v1");
    }

    /// The code check a rerun holds every landed contract to: this build's code, its immutables left out (so one pool's caps or
    /// another deploy time pass), and any other code fails.
    function test_sameCodeHoldsALandedContractToThisBuild() public {
        ShieldedPoolV2 a = _pool(_ramp());
        vm.warp(block.timestamp + 3 days);
        vm.chainId(11155111);
        ShieldedPoolV2 b = _pool(script.txbtcConfig(address(txbtc), 50_000_000));
        assertTrue(script.sameCode(address(a), "ShieldedPoolV2.sol", "ShieldedPoolV2"));
        assertTrue(script.sameCode(address(b), "ShieldedPoolV2.sol", "ShieldedPoolV2"));
        assertTrue(script.sameCode(address(hasher), "Poseidon2Hasher.sol", "Poseidon2Hasher"));
        assertFalse(script.sameCode(address(hasher), "ShieldedPoolV2.sol", "ShieldedPoolV2"));
        assertFalse(script.sameCode(alice, "ShieldedPoolV2.sol", "ShieldedPoolV2"));
        // one byte changed outside the immutables
        bytes memory code = address(a).code;
        code[1] = bytes1(uint8(code[1]) ^ 0x01);
        vm.etch(address(a), code);
        assertFalse(script.sameCode(address(a), "ShieldedPoolV2.sol", "ShieldedPoolV2"));
    }

    /// The script's check passes the schedule the pool landed with, on the deploy and on a rerun later, and puts the clock back.
    function test_theCheckPassesWhatLanded() public {
        ShieldedPoolV2.AssetConfig memory ramp = _ramp();
        ShieldedPoolV2 pool = _pool(ramp);
        script.checkCap(pool, ramp);
        vm.warp(block.timestamp + 45 days);
        uint256 back = block.timestamp;
        script.checkCap(pool, ramp);
        assertEq(block.timestamp, back, "the check puts the clock back");

        vm.chainId(11155111);
        ShieldedPoolV2.AssetConfig memory flat = script.txbtcConfig(address(txbtc), 50_000_000);
        script.checkCap(_pool(flat), flat);
    }

    /// Any other schedule than the one the pool holds fails the check: each number of the ramp, and a flat cap.
    function test_theCheckRefusesAnyOtherSchedule() public {
        ShieldedPoolV2.AssetConfig memory ramp = _ramp();
        ShieldedPoolV2 pool = _pool(ramp);
        vm.warp(block.timestamp + 45 days);
        ShieldedPoolV2.AssetConfig[] memory other = new ShieldedPoolV2.AssetConfig[](7);
        for (uint256 i; i < other.length; ++i) {
            other[i] = _ramp();
        }
        other[0].cap0 = 2 * BTC;
        other[1].capStep = 2 * BTC;
        other[2].capPeriod = 29 days;
        other[3].capPeriod = 31 days;
        other[4].capMax = 24 * BTC;
        other[5].capMax = 26 * BTC;
        (other[6].cap0, other[6].capStep, other[6].capPeriod, other[6].capMax) = (25 * BTC, 0, 0, 25 * BTC);
        for (uint256 i; i < other.length; ++i) {
            vm.expectRevert(bytes("pool cap"));
            script.checkCap(pool, other[i]);
        }

        vm.chainId(11155111);
        ShieldedPoolV2 flatPool = _pool(script.txbtcConfig(address(txbtc), 50_000_000));
        vm.expectRevert(bytes("pool cap"));
        script.checkCap(flatPool, ramp);
    }
}
