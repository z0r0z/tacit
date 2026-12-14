// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {MockToken, FlagVerifier} from "./PoolV2Mocks.sol";
import {DeployPoolV2} from "../script/DeployPoolV2.s.sol";

/// The deploy script's checks: the V2 address has no default, only test chains take a development verifier, and a rerun holds every
/// landed contract to this build's code.
contract DeployPoolV2Test is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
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

    function _pool(address token) internal returns (ShieldedPoolV2) {
        ShieldedPoolV2.AssetConfig[] memory a = new ShieldedPoolV2.AssetConfig[](2);
        a[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        a[1] = ShieldedPoolV2.AssetConfig(TXBTC, token, UNIT);
        return new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), a);
    }

    /// There is no cap: a txBTC shield far past the old 25 BTC ceiling is taken.
    function test_noCapOnTxbtc() public {
        ShieldedPoolV2 pool = _pool(address(txbtc));
        txbtc.mint(alice, uint256(1000 * BTC) * UNIT);
        vm.startPrank(alice);
        txbtc.approve(address(pool), type(uint256).max);
        pool.shield(TXBTC, 100 * BTC, 42, "");
        pool.shield(TXBTC, 1, 43, "");
        vm.stopPrank();
        assertEq(pool.held(TXBTC), 100 * BTC + 1);
    }

    /// Only the listed test chains take a development verifier: mainnet and any other chain the same addresses could land on refuse it.
    function test_onlyTestChainsTakeADevVerifier() public view {
        uint256[4] memory tests = [uint256(11155111), 17000, 560048, 31337];
        for (uint256 i; i < tests.length; ++i) {
            assertTrue(script.isTestChain(tests[i]));
        }
        assertFalse(script.isTestChain(1) || script.isTestChain(10) || script.isTestChain(8453) || script.isTestChain(42161));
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

    /// The code check a rerun holds every landed contract to: this build's code, its immutables left out (so two pools of different
    /// assets pass), and any other code fails.
    function test_sameCodeHoldsALandedContractToThisBuild() public {
        ShieldedPoolV2 a = _pool(address(txbtc));
        ShieldedPoolV2 b = _pool(address(new MockToken()));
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
}
