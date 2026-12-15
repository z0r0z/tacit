// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script} from "forge-std/Script.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "../test/HasherStack.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {MockToken, MockVenue} from "../test/PoolV2Mocks.sol";
import {TransactVerifierDEV} from "../test/TransactVerifierDEV.sol";

/// The real-proof scenario (test/fixtures/transact.json) as real transactions on a node, for gas as a receipt shows it
/// (cold storage, 21,000 base, calldata). Only for a fresh anvil --hardfork prague with its dev account 0, whose first
/// six deploys land on the fixture's addresses. Run by tools/pool-v2/anvil-pool-check.sh.
contract PoolV2Scenario is Script {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    string json;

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

    function run() external {
        json = vm.readFile("test/fixtures/transact.json");
        require(block.chainid == vm.parseJsonUint(json, ".chainId"), "chain id");
        vm.startBroadcast();
        Poseidon2Hasher hasher = HasherStack.make();
        TransactVerifierDEV verifier = new TransactVerifierDEV();
        MockToken txbtc = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        ShieldedPoolV2 pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
        SwapShieldRouter router = new SwapShieldRouter(pool);
        MockVenue venue = new MockVenue(txbtc);
        require(address(pool) == vm.parseJsonAddress(json, ".addresses.pool"), "pool address: not a fresh anvil");
        require(address(router) == vm.parseJsonAddress(json, ".addresses.router"), "router address");
        require(address(venue) == vm.parseJsonAddress(json, ".addresses.venue"), "venue address");

        venue.setRate(vm.parseJsonUint(json, ".rate"));
        txbtc.mint(msg.sender, 1e8 * UNIT);
        txbtc.approve(address(pool), type(uint256).max);

        pool.shield{value: 1 ether}(ETH, 100_000_000, vm.parseJsonUint(json, _s(0, "inner")), "");
        pool.shield{value: 0.5 ether}(ETH, 50_000_000, vm.parseJsonUint(json, _s(1, "inner")), "");
        pool.shield(TXBTC, 100_000, vm.parseJsonUint(json, _s(2, "inner")), "");
        pool.transact(_tx(3));
        router.run(_tx(4));
        pool.transact(_tx(5));
        pool.transact(_tx(6));
        vm.stopBroadcast();
        require(pool.root() == vm.parseJsonUint(json, _s(6, "rootAfter")), "final root");
    }
}
