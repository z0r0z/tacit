// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {V2DepositRouter, ITacitBlocksV2} from "../src/V2DepositRouter.sol";
import {ShieldBoxes} from "../src/ShieldBox.sol";
import {FlagVerifier} from "./PoolV2Mocks.sol";

interface ITacitBlocksV2Live {
    function frozen() external view returns (bool);
    function successor() external view returns (address);
    function pools(bytes32 asset) external view returns (uint64 pool, uint64 shares);
    function stale(bytes32 asset, uint256 shareCount, uint256 amount) external view returns (bool);
    function pendingIn(bytes32 asset) external view returns (uint256);
    function RECLAIM_AFTER() external view returns (uint256);
    function reclaim(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external;
}

/// V2DepositRouter into the DEPLOYED Starfish V2 (mainnet 0x0000000000000C9e1D42cBD694a1DD3715e22D83) on a mainnet fork at
/// the latest block: pool v2 (stub verifier: proofs are ShieldedPoolV2.t.sol's job) spends a note into V2.deposit with
/// the refund named as a ShieldBoxes box; after RECLAIM_AFTER, V2.reclaim pays the box (the deposit was only pending in V2),
/// and a second call, ShieldBoxes.complete, shields it back into pool v2. Skipped without MAINNET_RPC_URL:
///   MAINNET_RPC_URL=https://ethereum-rpc.publicnode.com forge test --match-contract V2DepositRouterFork -vv
contract V2DepositRouterForkTest is Test {
    address constant V2 = 0x0000000000000C9e1D42cBD694a1DD3715e22D83;
    bytes32 constant V2_ETH = bytes32(uint256(1));
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant UNIT = 1e10;
    uint256 constant VIRTUAL_ETH = 1e5; // TacitBlocksV2._virtual(ETH)
    uint64 constant AMOUNT = 1e6; // 0.01 ETH

    ShieldedPoolV2 pool;
    V2DepositRouter router;
    ShieldBoxes boxes;

    function test_poolV2NoteIntoLiveV2AndReclaimedBack() public {
        string memory rpc = vm.envOr("MAINNET_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(rpc);
        ITacitBlocksV2Live live = ITacitBlocksV2Live(V2);
        assertFalse(live.frozen());
        assertEq(live.successor(), address(0));

        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](1);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        pool = new ShieldedPoolV2(
            IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), cfg
        );
        router = new V2DepositRouter(pool, ITacitBlocksV2(V2));
        boxes = new ShieldBoxes(pool);
        address alice = makeAddr("alice");
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        pool.shield{value: 0.02 ether}(ETH, 2e6, 42, "");

        // the most shares AMOUNT buys at the live rate, and a body as V2's block program makes one
        (uint64 p, uint64 s) = live.pools(V2_ETH);
        uint256 shareCount = uint256(AMOUNT) * (uint256(s) + VIRTUAL_ETH) / (uint256(p) + VIRTUAL_ETH);
        assertFalse(live.stale(V2_ETH, shareCount, AMOUNT));
        bytes32 body = keccak256("pool-v2 fork body") & bytes32(~uint256(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000));
        ShieldBoxes.Intent memory back =
            ShieldBoxes.Intent(ETH, 77, keccak256(""), alice, uint64(block.timestamp + 60 days), 0);
        address box = boxes.boxOf(back);

        ShieldedPoolV2.Transaction memory t;
        t.root = pool.root();
        t.asset = ETH;
        t.nf = [uint256(11), 0];
        t.recipient = address(router);
        t.caller = address(router);
        t.exit = AMOUNT;
        t.exitData = abi.encode(uint8(3), V2_ETH, shareCount, uint256(AMOUNT), body, box);

        uint256 v2Before = V2.balance;
        uint256 pendingBefore = live.pendingIn(V2_ETH);
        uint256 g = gasleft();
        router.run(t);
        emit log_named_uint("router.run into live V2.deposit (stub verifier)", g - gasleft());
        assertEq(V2.balance, v2Before + uint256(AMOUNT) * UNIT);
        assertEq(live.pendingIn(V2_ETH), pendingBefore + AMOUNT);
        assertEq(pool.held(ETH), 2e6 - AMOUNT);

        // no block takes it in: after RECLAIM_AFTER anyone sends it back to the box, which shields it into pool v2
        vm.warp(block.timestamp + live.RECLAIM_AFTER() + 1);
        live.reclaim(V2_ETH, shareCount, AMOUNT, body, box);
        assertEq(box.balance, uint256(AMOUNT) * UNIT);
        (, uint64 units) = boxes.complete(back, "");
        assertEq(units, AMOUNT);
        assertEq(pool.held(ETH), 2e6);
        assertEq(live.pendingIn(V2_ETH), pendingBefore);
    }
}
