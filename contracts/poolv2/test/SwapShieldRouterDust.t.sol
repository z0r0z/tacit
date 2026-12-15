// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {FlagVerifier, MockToken, MockVenue, RefusesEth} from "./PoolV2Mocks.sol";

/// SwapShieldRouter's dust payout, with the pool's stub verifier (the swap itself is covered with real proofs in
/// ShieldedPoolV2.t.sol).
contract SwapShieldRouterDustTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    ShieldedPoolV2 pool;
    SwapShieldRouter router;
    MockToken txbtc;
    MockVenue venue;
    address alice = makeAddr("alice");

    function setUp() public {
        txbtc = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        pool = new ShieldedPoolV2(
            IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), cfg
        );
        router = new SwapShieldRouter(pool);
        venue = new MockVenue(txbtc);
        venue.setRate(3e18); // 3 token base units per wei: ETH out = input / 3, which leaves a remainder below one unit
        vm.deal(address(venue), 100 ether);
        txbtc.mint(alice, 10e8 * UNIT);
        vm.startPrank(alice);
        txbtc.approve(address(pool), type(uint256).max);
        pool.shield(TXBTC, 1e8, 42, "");
        vm.stopPrank();
    }

    function _tx(address relayer) internal view returns (ShieldedPoolV2.Transaction memory t) {
        uint64 units = 1e8;
        SwapShieldRouter.Swap memory s = SwapShieldRouter.Swap({
            venue: address(venue),
            venueCall: abi.encodeCall(MockVenue.tokenForEth, (uint256(units) * UNIT)),
            assetOut: ETH,
            minOut: 1,
            deadline: block.timestamp + 1 hours,
            innerOut: 7,
            memoOut: ""
        });
        t.root = pool.root();
        t.asset = TXBTC;
        t.nf = [uint256(11), uint256(0)];
        t.recipient = address(router);
        t.caller = address(router);
        t.exit = units;
        t.relayer = relayer;
        t.exitData = abi.encode(uint8(1), s);
    }

    /// The remainder below one unit is ETH here, and a relayer whose code refuses ETH must not be able to make the
    /// whole swap revert: the dust is forced to it.
    function test_ethDustReachesARelayerThatRefusesEth() public {
        RefusesEth refuser = new RefusesEth();
        ShieldedPoolV2.Transaction memory t = _tx(address(refuser));
        router.run(t);
        assertTrue(pool.spent(11), "the note was spent");
        uint256 got = uint256(1e8) * UNIT * 1e18 / 3e18;
        uint256 shielded = (got / UNIT) * UNIT;
        assertGt(got, shielded, "there is dust to pay");
        assertEq(address(refuser).balance, got - shielded, "the refusing relayer got the dust");
        assertEq(address(router).balance, 0, "router keeps nothing");
    }

    function test_runNeedsAnExit() public {
        ShieldedPoolV2.Transaction memory t = _tx(address(0));
        t.exit = 0;
        vm.expectRevert(SwapShieldRouter.ZeroExit.selector);
        router.run(t);
        assertFalse(pool.spent(11));
    }

    function test_venueCannotBeAListedToken() public {
        ShieldedPoolV2.Transaction memory t = _tx(address(0));
        (, SwapShieldRouter.Swap memory s) = abi.decode(t.exitData, (uint8, SwapShieldRouter.Swap));
        s.venue = address(txbtc);
        t.exitData = abi.encode(uint8(1), s);
        vm.expectRevert(SwapShieldRouter.BadVenue.selector);
        router.run(t);
        assertFalse(pool.spent(11));
    }
}
