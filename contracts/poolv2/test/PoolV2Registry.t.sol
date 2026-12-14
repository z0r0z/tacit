// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {MockToken, FeeToken, FlagVerifier, RefusesEth} from "./PoolV2Mocks.sol";

/// A plain token with chosen decimals.
contract DecToken is ERC20 {
    uint8 internal immutable _d;

    constructor(uint8 d) {
        _d = d;
    }

    function name() public pure override returns (string memory) {
        return "Dec";
    }

    function symbol() public pure override returns (string memory) {
        return "DEC";
    }

    function decimals() public view override returns (uint8) {
        return _d;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// The open ERC-20 registry: anyone lists a token, nothing is chosen by the caller, and a listed token behaves as an
/// asset like ETH and txBTC. The proof is stubbed (FlagVerifier): this is the contract's own job.
contract PoolV2RegistryTest is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockToken txbtc;
    ShieldedPoolV2 pool;
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        hasher = new Poseidon2Hasher();
        verifier = new FlagVerifier();
        txbtc = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
    }

    /// v1's id for an EVM token (ConfidentialPool._evmAssetId), reduced into the field.
    function _v1Id(address token) internal view returns (uint256) {
        return uint256(sha256(abi.encodePacked("tacit-evm-token-v1", uint64(block.chainid), token))) % R;
    }

    function test_registerDerivesTheV1IdAndTheUnit() public {
        DecToken usdc = new DecToken(6);
        DecToken weth = new DecToken(18);
        DecToken eight = new DecToken(8);
        DecToken big = new DecToken(27);

        vm.expectEmit(true, true, false, true, address(pool));
        emit ShieldedPoolV2.AssetListed(_v1Id(address(usdc)), address(usdc), 1);
        uint256 a = pool.register(address(usdc));
        assertEq(a, _v1Id(address(usdc)));
        assertLt(a, R);
        assertEq(pool.unitOf(a), 1); // 6 decimals: one unit is one base unit
        assertEq(pool.tokenOf(a), address(usdc));
        assertEq(pool.assetOfToken(address(usdc)), a);

        assertEq(pool.unitOf(pool.register(address(weth))), 1e10); // 18 decimals: 8 decimals per unit
        assertEq(pool.unitOf(pool.register(address(eight))), 1);
        assertEq(pool.unitOf(pool.register(address(big))), 1e19); // the largest unit that stays below 2^64

        uint256[] memory ids = pool.assetIds();
        assertEq(ids.length, 6); // ETH, txBTC and the four
        assertEq(ids[0], ETH);
        assertEq(ids[1], TXBTC);
        assertEq(ids[2], _v1Id(address(usdc)));
    }

    /// The id is v1's sha256 only when that is below R; otherwise it is v1's id mod R, a different number (about 55% of tokens).
    function test_theIdIsV1sIdModRNotV1sIdWhenTheHashIsAtLeastR() public {
        uint256 below;
        uint256 above;
        for (uint256 i; i < 24 && (below == 0 || above == 0); ++i) {
            DecToken t = new DecToken(18);
            uint256 h = uint256(sha256(abi.encodePacked("tacit-evm-token-v1", uint64(block.chainid), address(t))));
            uint256 a = pool.register(address(t));
            assertEq(a, h % R);
            if (h < R) {
                assertEq(a, h);
                ++below;
            } else {
                assertTrue(a != h);
                ++above;
            }
        }
        assertGt(below, 0);
        assertGt(above, 0);
    }

    function test_anyoneRegistersAndTheIdDoesNotDependOnTheCaller() public {
        DecToken t = new DecToken(18);
        vm.prank(bob);
        uint256 a = pool.register(address(t));
        assertEq(a, _v1Id(address(t)));
        // the same token cannot be listed again, by anyone
        vm.prank(alice);
        vm.expectRevert(ShieldedPoolV2.AlreadyListed.selector);
        pool.register(address(t));
    }

    function test_registerRefusesWhatIsNotAPlainToken() public {
        vm.expectRevert(ShieldedPoolV2.BadToken.selector);
        pool.register(address(0)); // ETH is listed at deploy
        vm.expectRevert(ShieldedPoolV2.BadToken.selector);
        pool.register(address(0xdead)); // no code
        address noDecimals = address(new RefusesEth()); // code, but no decimals()
        address tooBig = address(new DecToken(28)); // the unit would not fit in 64 bits
        vm.expectRevert(ShieldedPoolV2.BadToken.selector);
        pool.register(noDecimals);
        vm.expectRevert(ShieldedPoolV2.BadToken.selector);
        pool.register(tooBig);
        vm.expectRevert(ShieldedPoolV2.AlreadyListed.selector);
        pool.register(address(txbtc)); // listed at deploy under its own id
        assertEq(pool.assetIds().length, 2);
    }

    function test_aListedTokenShieldsAndExitsLikeAnyAsset() public {
        DecToken usdc = new DecToken(6);
        uint256 a = pool.register(address(usdc));
        usdc.mint(alice, 1_000_000e6);
        vm.prank(alice);
        usdc.approve(address(pool), type(uint256).max);

        vm.prank(alice);
        pool.shield(a, 250e6, 42, "");
        assertEq(usdc.balanceOf(address(pool)), 250e6);
        assertEq(pool.held(a), 250e6);

        ShieldedPoolV2.Transaction memory t;
        t.root = pool.root();
        t.asset = a;
        t.nf = [uint256(7), uint256(0)];
        t.recipient = bob;
        t.exit = 100e6;
        pool.transact(t);
        assertEq(usdc.balanceOf(bob), 100e6);
        assertEq(pool.held(a), 150e6);
    }

    function test_aTokenThatPaysLessThanItWasSentIsRefusedAtShield() public {
        FeeToken fee = new FeeToken();
        uint256 a = pool.register(address(fee));
        fee.mint(alice, 1e30);
        vm.prank(alice);
        fee.approve(address(pool), type(uint256).max);
        vm.prank(alice);
        vm.expectRevert(ShieldedPoolV2.ShortArrival.selector);
        pool.shield(a, 1000, 42, "");
        assertEq(pool.held(a), 0);
    }

    function test_noPayoutGoesToAListedToken() public {
        DecToken usdc = new DecToken(6);
        DecToken dai = new DecToken(18);
        pool.register(address(usdc));
        pool.register(address(dai));
        vm.deal(alice, 10 ether);
        vm.prank(alice);
        pool.shield{value: 10 * UNIT}(ETH, 10, 42, "");
        // a payout to a token's own address (any listed one) or to the pool could never move again
        address[4] memory dead = [address(usdc), address(dai), address(txbtc), address(pool)];
        for (uint256 i; i < dead.length; ++i) {
            ShieldedPoolV2.Transaction memory t;
            t.root = pool.root();
            t.asset = ETH;
            t.nf = [uint256(100 + i), uint256(0)];
            t.recipient = dead[i];
            t.exit = 1;
            vm.expectRevert(ShieldedPoolV2.DeadEnd.selector);
            pool.transact(t);
        }
    }

    function test_aBadTokenHurtsOnlyItsOwnAsset() public {
        DecToken good = new DecToken(18);
        uint256 g = pool.register(address(good));
        good.mint(alice, 1e30);
        vm.prank(alice);
        good.approve(address(pool), type(uint256).max);
        vm.deal(alice, 10 ether);
        vm.startPrank(alice);
        pool.shield{value: 5 * UNIT}(ETH, 5, 42, "");
        pool.shield(g, 3, 43, "");
        vm.stopPrank();
        // a spend of one asset cannot take units held for another: held is per asset
        ShieldedPoolV2.Transaction memory t;
        t.root = pool.root();
        t.asset = g;
        t.nf = [uint256(9), uint256(0)];
        t.recipient = bob;
        t.exit = 4; // one more than the asset holds
        vm.expectRevert(); // held[g] would underflow
        pool.transact(t);
        assertEq(pool.held(ETH), 5);
        assertEq(pool.held(g), 3);
    }
}
