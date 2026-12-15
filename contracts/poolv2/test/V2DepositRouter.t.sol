// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {V2DepositRouter, ITacitBlocksV2} from "../src/V2DepositRouter.sol";
import {FlagVerifier, MockToken, MockTacitBlocksV2} from "./PoolV2Mocks.sol";

/// V2DepositRouter against a stand-in for TacitBlocksV2.deposit (its checks copied) and the pool with a stub verifier.
/// The deployed V2 on a mainnet fork: V2DepositRouterFork.t.sol.
contract V2DepositRouterTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    bytes32 constant V2_ETH = bytes32(uint256(1));
    bytes32 constant BODY = bytes32(uint256(0x1234567));

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockToken txbtc;
    MockToken dai; // V2's DAI (asset 3), also listed in pool v2 with `register`
    uint256 daiId;
    ShieldedPoolV2 pool;
    MockTacitBlocksV2 v2;
    V2DepositRouter router;
    address alice = makeAddr("alice");
    address relayer = makeAddr("relayer");
    address refund = makeAddr("refund");

    function setUp() public {
        hasher = HasherStack.make();
        verifier = new FlagVerifier();
        txbtc = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
        dai = new MockToken();
        v2 = new MockTacitBlocksV2(address(new MockToken()), address(dai), address(new MockToken()));
        daiId = pool.register(address(dai));
        router = new V2DepositRouter(pool, ITacitBlocksV2(address(v2)));
        vm.deal(alice, 100 ether);
        vm.prank(alice);
        pool.shield{value: 2 ether}(ETH, 2e8, 42, "");
        txbtc.mint(alice, 1e6 * UNIT);
        vm.startPrank(alice);
        txbtc.approve(address(pool), type(uint256).max);
        pool.shield(TXBTC, 1e6, 43, "");
        dai.mint(alice, 1e8 * UNIT);
        dai.approve(address(pool), type(uint256).max);
        pool.shield(daiId, 1e8, 44, "");
        vm.stopPrank();
    }

    function _exitData(bytes32 asset, uint256 shares, uint256 amount, bytes32 body, address to)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encode(uint8(3), asset, shares, amount, body, to);
    }

    function _tx(uint256 nf, uint64 amount, uint64 fee) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t = _txOf(ETH, nf, amount, fee);
    }

    function _txOf(uint256 asset, uint256 nf, uint64 amount, uint64 fee) internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.root = pool.root();
        t.asset = asset;
        t.nf = [nf, uint256(0)];
        t.recipient = address(router);
        t.caller = address(router);
        t.exit = amount;
        t.relayer = fee == 0 ? address(0) : relayer;
        t.fee = fee;
        t.exitData = _exitData(V2_ETH, amount, amount, BODY, refund);
    }

    function test_depositsTheExitIntoV2() public {
        ShieldedPoolV2.Transaction memory t = _tx(11, 0.5e8, 0.001e8);
        vm.expectEmit(address(v2));
        emit MockTacitBlocksV2.Deposited(V2_ETH, 0.5e8, 0.5e8, BODY, refund, address(router));
        vm.prank(relayer);
        router.run(t);
        assertEq(address(v2).balance, 0.5 ether);
        assertEq(v2.pendingIn(V2_ETH), 0.5e8);
        assertEq(v2.pendingRefund(v2.depositKey(V2_ETH, 0.5e8, 0.5e8, BODY, refund)), refund);
        assertEq(address(router).balance, 0);
        assertEq(relayer.balance, 0.001 ether);
        assertEq(pool.held(ETH), 2e8 - 0.501e8);
        assertTrue(pool.spent(11));
    }

    /// Pool v2's ETH (v1's tETH id) is V2's ETH (1); a listed ERC-20 is the V2 asset whose token it is. Nothing else maps.
    function test_poolAssetsMapToV2sExplicitly() public {
        assertEq(router.POOL_ETH(), ETH); // the id the pool is deployed with
        assertEq(router.v2AssetOf(ETH), V2_ETH);
        assertEq(router.v2AssetOf(daiId), bytes32(uint256(3)));
        // pool v2's txBTC is no V2 asset's token
        vm.expectRevert(V2DepositRouter.UnmappedAsset.selector);
        router.v2AssetOf(TXBTC);
        // V2's ETH id is not a pool v2 asset (the pool's ETH used to be 1); nor is 0, V2's other ids, or one nobody listed
        for (uint256 id = 0; id <= 6; ++id) {
            vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector); // the pool refuses an id it does not list
            router.v2AssetOf(id == 5 ? type(uint256).max : id); // 5 is txBTC: tried above
        }
        // a token V2 does not take, listed in the pool, is unmapped; a token V2 takes maps once the pool lists it
        MockToken other = new MockToken();
        uint256 otherId = pool.register(address(other));
        vm.expectRevert(V2DepositRouter.UnmappedAsset.selector);
        router.v2AssetOf(otherId);
        MockToken tac = MockToken(v2.TAC());
        MockToken wsteth = MockToken(v2.WSTETH());
        assertEq(router.v2AssetOf(pool.register(address(tac))), bytes32(uint256(2)));
        assertEq(router.v2AssetOf(pool.register(address(wsteth))), bytes32(uint256(4)));
    }

    /// An unmapped pool asset reverts the spend, and so does naming a V2 asset the pool asset does not map to.
    function test_runRefusesAnUnmappedAssetAndAWrongV2Asset() public {
        ShieldedPoolV2.Transaction memory t = _tx(11, 1000, 0);
        t.asset = TXBTC;
        vm.expectRevert(V2DepositRouter.UnmappedAsset.selector);
        router.run(t);
        t = _tx(11, 1000, 0);
        t.asset = 1; // pool v2's old ETH id: not listed
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        router.run(t);
        // pool ETH into V2's DAI, V2's DAI-less ETH asset named by the pool's id, DAI into V2's ETH
        t = _tx(11, 1000, 0);
        t.exitData = _exitData(bytes32(uint256(3)), 1000, 1000, BODY, refund);
        vm.expectRevert(V2DepositRouter.WrongAsset.selector);
        router.run(t);
        t = _tx(11, 1000, 0);
        t.exitData = _exitData(bytes32(ETH), 1000, 1000, BODY, refund);
        vm.expectRevert(V2DepositRouter.WrongAsset.selector);
        router.run(t);
        t = _txOf(daiId, 11, 1000, 0);
        t.exitData = _exitData(V2_ETH, 1000, 1000, BODY, refund);
        vm.expectRevert(V2DepositRouter.WrongAsset.selector);
        router.run(t);
        assertFalse(pool.spent(11));
    }

    /// An ERC-20 goes through the same way: pool v2's DAI is V2's asset 3.
    function test_depositsAnErc20IntoV2() public {
        ShieldedPoolV2.Transaction memory t = _txOf(daiId, 11, 0.5e8, 0.001e8);
        t.exitData = _exitData(bytes32(uint256(3)), 0.5e8, 0.5e8, BODY, refund);
        vm.prank(relayer);
        router.run(t);
        assertEq(dai.balanceOf(address(v2)), 0.5e8 * UNIT);
        assertEq(v2.pendingIn(bytes32(uint256(3))), 0.5e8);
        assertEq(dai.balanceOf(address(router)), 0);
        assertEq(dai.balanceOf(relayer), 0.001e8 * UNIT);
        assertEq(pool.held(daiId), 1e8 - 0.501e8);
        assertTrue(pool.spent(11));
    }

    function test_refusals() public {
        ShieldedPoolV2.Transaction memory t;
        t = _tx(11, 1e8, 0);
        t.recipient = alice;
        vm.expectRevert(V2DepositRouter.NotForThisRouter.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.caller = address(0);
        vm.expectRevert(V2DepositRouter.NotForThisRouter.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.exitData = abi.encode(uint8(1), V2_ETH, uint256(1e8), uint256(1e8), BODY, refund);
        vm.expectRevert(V2DepositRouter.BadKind.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.exitData = bytes.concat(t.exitData, hex"00");
        vm.expectRevert(V2DepositRouter.BadKind.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8, 1e8, BODY, address(router)); // a refund to the router could never be moved out
        vm.expectRevert(V2DepositRouter.BadRefund.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8, 1e8, BODY, address(pool)); // forced ETH there would sit outside the pool's accounting
        vm.expectRevert(V2DepositRouter.BadRefund.selector);
        router.run(t);
        t = _tx(11, 1e8, 0);
        t.exit = 1e8 - 1; // V2's amount must be the exit to the unit
        vm.expectRevert(V2DepositRouter.WrongAmount.selector);
        router.run(t);

        // only the router may submit a transaction naming it as caller, and it takes ETH only while running
        t = _tx(11, 1e8, 0);
        vm.expectRevert(ShieldedPoolV2.NotCaller.selector);
        pool.transact(t);
        vm.prank(alice);
        (bool ok,) = address(router).call{value: 1}("");
        assertFalse(ok);
    }

    /// Whatever V2 refuses reverts the spend: no note is used up.
    function test_v2RefusalsRevertTheSpend() public {
        ShieldedPoolV2.Transaction memory t;

        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8 + 1, 1e8, BODY, refund); // stale: more shares than the rate gives
        _expectV2Refusal(t, "BadValue");
        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8, 1e8, bytes32(uint256(1) << 255), refund);
        _expectV2Refusal(t, "BadBody");
        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8, 1e8, BODY, address(0));
        _expectV2Refusal(t, "BadAddress");
        t = _tx(11, 1e8, 0);
        t.exitData = _exitData(V2_ETH, 1e8, 1e8, BODY, address(v2));
        _expectV2Refusal(t, "BadAddress");

        v2.setCap(V2_ETH, 1e8 - 1);
        _expectV2Refusal(_tx(11, 1e8, 0), "OverCap");
        v2.setCap(V2_ETH, type(uint64).max);
        v2.setFrozen(true);
        _expectV2Refusal(_tx(11, 1e8, 0), "Frozen");
        v2.setFrozen(false);
        v2.setSuccessor(address(1));
        _expectV2Refusal(_tx(11, 1e8, 0), "Retired");
        v2.setSuccessor(address(0));

        // the same deposit record twice: V2 refuses the second, which keeps its note
        router.run(_tx(11, 0.5e8, 0));
        _expectV2Refusal(_tx(12, 0.5e8, 0), "DepositPending");
        assertTrue(pool.spent(11));
    }

    /// A V2 whose caps are constants (the real one with `GOVERNANCE = 0`: `setCaps` always reverts `NotGovernance`)
    /// is modelled by setting the mock's cap once and never touching it again. The router must then meet the cap
    /// exactly: a deposit at the cap goes in, one unit over reverts the whole spend and the note stays unspent.
    /// This is a model: the mock's `setCap` is open, so it does not prove the real V2 refuses a cap change.
    function test_aFlatCapIsMetExactlyAndNeverMoved() public {
        v2.setCap(V2_ETH, 1e8); // the deploy-time constant
        _expectV2Refusal(_tx(11, 1e8 + 1, 0), "OverCap"); // one unit over: the spend reverts, note 11 stays unspent
        router.run(_tx(11, 1e8, 0)); // exactly at the cap: goes in
        assertTrue(pool.spent(11));
        assertEq(v2.pendingIn(V2_ETH), 1e8);
        // the router never moves a cap, and a second deposit is over what is left
        assertEq(v2.capOf(V2_ETH), 1e8);
        _expectV2Refusal(_tx(12, 1, 0), "OverCap");
        assertEq(v2.capOf(V2_ETH), 1e8);
    }

    function _expectV2Refusal(ShieldedPoolV2.Transaction memory t, bytes memory reason) internal {
        uint256 held = pool.held(ETH);
        vm.expectRevert(reason);
        router.run(t);
        assertFalse(pool.spent(t.nf[0]));
        assertEq(pool.held(ETH), held);
    }
}
