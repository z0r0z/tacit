// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

/// What the router uses of Starfish V2 (contracts/starfish/src/TacitBlocksV2.sol on origin/starfish-spec; live on mainnet at
/// 0x0000000000000C9e1D42cBD694a1DD3715e22D83).
interface ITacitBlocksV2 {
    function UNIT() external view returns (uint256);
    function tokenOf(bytes32 asset) external view returns (address);
    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external payable;
}

/// @title V2DepositRouter
/// @notice Periphery for ShieldedPoolV2 (no owner, holds nothing between transactions): spends a note and deposits the exit
///         into Starfish V2 for the V2 spend that takes it in, in one transaction (harmonization doc, route Z3). The terms
///         are in exitData, which the proof binds through extHash:
///
///           exitData = abi.encode(uint8(V2_DEPOSIT), bytes32 v2Asset, uint256 shareCount, uint256 amount, bytes32 body,
///                                 address refund)
///
///         The transaction must name this router as recipient and caller, and exit exactly `amount` units: pool v2 and V2
///         count in the same unit (1e10 base units), so the exit pays V2's deposit to the wei.
///
///         The two ids differ: pool v2's ETH is v1's tETH id (POOL_ETH), V2's is 1, and V2's own ids (ETH 1, TAC 2, DAI 3,
///         wstETH 4) are the only ones it has. `v2AssetOf` maps a pool asset to V2's: POOL_ETH to V2's ETH, and an ERC-20 to the
///         V2 asset whose token (V2's `tokenOf`) is that token. `v2Asset` in exitData must be exactly that, and a pool asset
///         with none (txBTC, a token V2 does not take) reverts with UnmappedAsset, and an id the pool does not list reverts in
///         the pool (UnknownAsset): nothing is guessed, and no one can name a V2 asset the pool asset does not map to.
///         V2's own checks then apply: a stale rate, a full cap, a retired or frozen chain, a deposit already pending on the
///         same record, a bad body or refund all revert the whole transaction, so no note is spent. The user then hands the V2 spend whose body is `body` to a V2 leader.
///
///         `refund` gets the deposit back from V2 if no block takes it in (V2's `reclaim`; V2 forces ETH). A ShieldBoxes
///         address works, so a refund can go back into pool v2 without a public balance.
///         Public: the exit amount, the router, and V2's Deposited(asset, shares, amount, body, refund, from = router).
contract V2DepositRouter {
    using SafeTransferLib for address;

    uint8 public constant V2_DEPOSIT = 3;

    /// Pool v2's ETH asset id: v1's tETH id (contracts/deployments/1.json tethBitcoinId; below the field order).
    uint256 public constant POOL_ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    /// Starfish V2's own ids: ETH, and the three tokens it takes (TAC, DAI, wstETH).
    bytes32 public constant V2_ETH = bytes32(uint256(1));
    uint256 internal constant V2_LAST_ASSET = 4;

    ShieldedPoolV2 public immutable pool;
    ITacitBlocksV2 public immutable v2;
    uint256 public immutable unit;

    bool transient _running;

    error BadConfig();
    error Busy();
    error NotForThisRouter();
    error BadKind();
    error WrongAmount();
    error WrongAsset();
    error UnmappedAsset();
    error ShortArrival();
    error InputLeft();
    error BadRefund();
    error NotRunning();

    constructor(ShieldedPoolV2 pool_, ITacitBlocksV2 v2_) {
        if (address(v2_).code.length == 0) revert BadConfig();
        pool = pool_;
        v2 = v2_;
        unit = v2_.UNIT();
    }

    /// ETH comes only from the pool's payout, while a run is under way.
    receive() external payable {
        if (!_running) revert NotRunning();
    }

    /// @notice Starfish V2's asset for a pool v2 asset: V2's ETH for POOL_ETH, else the V2 asset (2-4) whose token is the
    ///         pool asset's token. Reverts with UnmappedAsset for any other listed asset, and with the pool's UnknownAsset for an id it does not list.
    function v2AssetOf(uint256 poolAsset) public view returns (bytes32) {
        if (poolAsset == POOL_ETH) return V2_ETH;
        address token = pool.tokenOf(poolAsset); // reverts UnknownAsset for an id the pool does not list
        if (token != address(0)) {
            for (uint256 a = 2; a <= V2_LAST_ASSET; ++a) {
                if (v2.tokenOf(bytes32(a)) == token) return bytes32(a);
            }
        }
        revert UnmappedAsset();
    }

    function run(ShieldedPoolV2.Transaction calldata t) external {
        if (_running) revert Busy();
        _running = true;
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisRouter();
        if (t.exitData.length != 192) revert BadKind();
        (uint8 kind, bytes32 v2Asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) =
            abi.decode(t.exitData, (uint8, bytes32, uint256, uint256, bytes32, address));
        if (kind != V2_DEPOSIT) revert BadKind();
        // V2's reclaim could force ETH to either address, and nothing moves it out of the router, nor counts it in the pool
        if (refund == address(this) || refund == address(pool)) revert BadRefund();
        if (amount != t.exit) revert WrongAmount();
        if (v2Asset != v2AssetOf(t.asset)) revert WrongAsset();
        address token = pool.tokenOf(t.asset);
        if (pool.unitOf(t.asset) != unit || v2.tokenOf(v2Asset) != token) revert WrongAsset();

        uint256 base = amount * unit;
        uint256 before = _balance(token);
        pool.transact(t);
        if (_balance(token) - before != base) revert ShortArrival();
        if (token == address(0)) {
            v2.deposit{value: base}(v2Asset, shareCount, amount, body, refund);
        } else {
            token.safeApprove(address(v2), base);
            v2.deposit(v2Asset, shareCount, amount, body, refund);
            token.safeApprove(address(v2), 0);
        }
        if (_balance(token) != before) revert InputLeft();
        _running = false;
    }

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : token.balanceOf(address(this));
    }
}
