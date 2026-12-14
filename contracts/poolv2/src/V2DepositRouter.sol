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
///         count in the same unit (1e10 base units), so the exit pays V2's deposit to the wei. The pool asset's token must be
///         V2's token for `v2Asset` (ETH for ETH). V2's own checks then apply: a stale rate, a full cap, a retired or frozen
///         chain, a deposit already pending on the same record, a bad body or refund all revert the whole transaction, so
///         no note is spent. The user then hands the V2 spend whose body is `body` to a V2 leader.
///
///         `refund` gets the deposit back from V2 if no block takes it in (V2's `reclaim`; V2 forces ETH). A ShieldBoxes
///         address works, so a refund can go back into pool v2 without a public balance.
///         Public: the exit amount, the router, and V2's Deposited(asset, shares, amount, body, refund, from = router).
contract V2DepositRouter {
    using SafeTransferLib for address;

    uint8 public constant V2_DEPOSIT = 3;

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

    function run(ShieldedPoolV2.Transaction calldata t) external {
        if (_running) revert Busy();
        _running = true;
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisRouter();
        if (t.exitData.length != 192) revert BadKind();
        (uint8 kind, bytes32 v2Asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) =
            abi.decode(t.exitData, (uint8, bytes32, uint256, uint256, bytes32, address));
        if (kind != V2_DEPOSIT) revert BadKind();
        if (refund == address(this)) revert BadRefund(); // V2's reclaim could force ETH here, and nothing moves it out
        if (amount != t.exit) revert WrongAmount();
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
