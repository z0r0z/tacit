// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {PraxisAdapter, IPraxisPool, IPraxisLocks} from "../src/PraxisAdapter.sol";
import {TransactVerifierDEV} from "./TransactVerifierDEV.sol";

interface IToken {
    function totalSupply() external view returns (uint256);
    function balanceOf(address) external view returns (uint256);
}

interface IPraxisPoolView {
    function bookedBy(bytes32) external view returns (address);
}

/// PraxisAdapter on a Sepolia fork against the REAL PraxisPool, PraxisLocks, signet relay and txBTC, with the real
/// signet payment behind Sepolia's first txBTC mint (5 Dec) and a real DEV-key proof
/// (tools/pool-v2/make-praxis-fork-fixture.mjs writes test/fixtures/praxis-fork.json).
///
/// That payment's lock was claimed on 5 Dec, so the test first puts the lock back as it was before (unclaimed, not
/// booked) with vm.store: the lock's holder/sats word and deposit word in PraxisLocks, and its bookedBy in PraxisPool,
/// each read before and after through the contracts' own getters. Everything after that is the deployed code: book
/// through the adapter, the SPV deposit over the relay's stored signet chain (every header from the payment's block
/// to the relay's tip at the fork block), the mint, the shield, the spend and PraxisPool.redeem.
///
///   SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com forge test --match-contract PraxisAdapterFork -vv
/// Skipped without SEPOLIA_RPC_URL. A pruned node serves the fork block for about a day after the fixture is made;
/// later runs need an archive RPC or Foundry's cache of an earlier run.
contract PraxisAdapterForkTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;
    uint64 constant SIZE = 10_000;

    string json;
    address praxis;
    address locks;
    address token;
    bytes32 k;
    ShieldedPoolV2 pool;
    PraxisAdapter adapter;
    uint256 supply;

    function _locks() internal view returns (address holder, uint64 sats, address reserver, bytes32 dep, bytes32 rk) {
        return IPraxisLocks(locks).locks(k);
    }

    function test_realPraxisPoolBookDepositShieldRedeem() public {
        string memory rpc = vm.envOr("SEPOLIA_RPC_URL", string(""));
        if (bytes(rpc).length == 0) {
            vm.skip(true);
            return;
        }
        json = vm.readFile("test/fixtures/praxis-fork.json");
        vm.createSelectFork(rpc, vm.parseJsonUint(json, ".forkBlock"));
        assertEq(block.chainid, 11155111);
        praxis = vm.parseJsonAddress(json, ".praxis.pool");
        locks = vm.parseJsonAddress(json, ".praxis.locks");
        token = vm.parseJsonAddress(json, ".praxis.token");
        k = vm.parseJsonBytes32(json, ".outputKey");
        assertEq(address(IPraxisPool(praxis).locks()), locks);
        assertEq(IPraxisPool(praxis).token(), token);
        assertEq(IPraxisPool(praxis).size(), SIZE);

        pool = _deployPool();
        adapter = _deployAdapter();

        bytes32 liveDeposit = _unclaim();
        supply = IToken(token).totalSupply();

        // book through the adapter: PraxisPool now mints this lock to the adapter
        address alice = makeAddr("alice");
        vm.prank(alice);
        adapter.book(k, vm.parseJsonUint(json, ".inner"), alice, "");
        assertEq(IPraxisPoolView(praxis).bookedBy(k), address(adapter));

        _deposit();
        (address holder, uint64 sats, address reserver, bytes32 dep,) = _locks();
        assertEq(holder, praxis);
        assertEq(reserver, praxis);
        assertEq(sats, SIZE);
        assertEq(dep, liveDeposit); // the same payment the live claim recorded
        assertEq(IToken(token).totalSupply(), supply + SIZE * UNIT);
        assertEq(IToken(token).balanceOf(address(pool)), SIZE * UNIT);
        assertEq(IToken(token).balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), SIZE);
        assertEq(pool.root(), vm.parseJsonUint(json, ".root"));

        _redeem();
    }

    /// The SPV deposit, sent by anyone, through the adapter: claim, mint and shield in one transaction.
    function _deposit() internal {
        bytes memory depositCall = abi.encodeCall(
            IPraxisPool.deposit,
            (
                k,
                bytes(""),
                vm.parseJsonBytes(json, ".headers"),
                vm.parseJsonUint(json, ".height"),
                vm.parseJsonBytes(json, ".rawTx"),
                vm.parseJsonBytes32Array(json, ".merkle"),
                vm.parseJsonUint(json, ".index"),
                vm.parseJsonUint(json, ".vout")
            )
        );
        vm.prank(makeAddr("keeper"));
        uint256 g = gasleft();
        assertTrue(adapter.deposit(depositCall, ""));
        emit log_named_uint("adapter.deposit (real claim over the headers, mint, shield)", g - gasleft());
        emit log_named_uint("  signet headers in the claim", vm.parseJsonUint(json, ".headerCount"));
    }

    /// A real proof spends the note; the pool pays the adapter, which burns it in PraxisPool.redeem.
    function _redeem() internal {
        ShieldedPoolV2.Transaction memory t = _redeemTx();
        assertEq(pool.extHashOf(t), vm.parseJsonUint(json, ".redeem.extHash"));
        vm.prank(makeAddr("relayer"));
        uint256 g = gasleft();
        adapter.redeem(t);
        emit log_named_uint("adapter.redeem (real proof, transact, PraxisPool.redeem)", g - gasleft());

        (address holder,,,, bytes32 rk) = _locks();
        assertEq(holder, address(0));
        assertEq(rk, vm.parseJsonBytes32(json, ".redeem.redeemKey"));
        assertEq(IToken(token).totalSupply(), supply);
        assertEq(IToken(token).balanceOf(address(pool)), 0);
        assertEq(IToken(token).balanceOf(address(adapter)), 0);
        assertEq(pool.held(TXBTC), 0);
        assertTrue(pool.spent(t.nf[0]));

        vm.expectRevert(ShieldedPoolV2.Spent.selector);
        adapter.redeem(t);
    }

    /// Puts the 5 Dec lock back to listed-but-unbooked; returns the payment id its live claim recorded.
    function _unclaim() internal returns (bytes32 liveDeposit) {
        (address holder, uint64 sats, address reserver, bytes32 dep, bytes32 rk) = _locks();
        assertEq(holder, praxis);
        assertEq(sats, SIZE);
        assertEq(reserver, praxis);
        assertTrue(dep != 0);
        assertEq(rk, 0);
        assertEq(IPraxisPoolView(praxis).bookedBy(k), vm.parseJsonAddress(json, ".praxis.liveBooker"));
        liveDeposit = dep;

        // both mappings sit at slot 0 of their contracts; Lock is (holder|sats, reserver, deposit, redeemKey)
        bytes32 base = keccak256(abi.encode(k, uint256(0)));
        vm.store(locks, base, 0);
        vm.store(locks, bytes32(uint256(base) + 2), 0);
        vm.store(praxis, base, 0);

        (holder, sats, reserver, dep, rk) = _locks();
        assertEq(holder, address(0));
        assertEq(sats, 0);
        assertEq(reserver, praxis);
        assertEq(dep, 0);
        assertEq(IPraxisPoolView(praxis).bookedBy(k), address(0));
    }

    function _deployPool() internal returns (ShieldedPoolV2 p) {
        Poseidon2Hasher hasher = HasherStack.make();
        TransactVerifierDEV verifier = new TransactVerifierDEV();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT);
        address at = vm.parseJsonAddress(json, ".pool");
        deployCodeTo(
            "src/ShieldedPoolV2.sol:ShieldedPoolV2",
            abi.encode(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg),
            at
        );
        p = ShieldedPoolV2(at);
    }

    function _deployAdapter() internal returns (PraxisAdapter a) {
        address at = vm.parseJsonAddress(json, ".adapter");
        deployCodeTo("src/PraxisAdapter.sol:PraxisAdapter", abi.encode(pool, praxis, TXBTC), at);
        a = PraxisAdapter(at);
        assertEq(a.amount(), SIZE * UNIT);
    }

    function _redeemTx() internal view returns (ShieldedPoolV2.Transaction memory t) {
        t.proof = vm.parseJsonBytes(json, ".redeem.proof");
        t.root = vm.parseJsonUint(json, ".redeem.root");
        t.asset = TXBTC;
        uint256[] memory nf = vm.parseJsonUintArray(json, ".redeem.nf");
        t.nf = [nf[0], nf[1]];
        t.recipient = address(adapter);
        t.exit = SIZE;
        t.caller = address(adapter);
        t.exitData = vm.parseJsonBytes(json, ".redeem.exitData");
    }
}
