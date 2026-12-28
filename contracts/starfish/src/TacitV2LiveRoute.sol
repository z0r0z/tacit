// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {LibTransient} from "solady/utils/LibTransient.sol";
import {ReentrancyGuardTransient} from "solady/utils/ReentrancyGuardTransient.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {Intent} from "./TacitV2Calls.sol";

interface ILiveRouteCalls {
    function CORE() external view returns (address);
    function escrowOf(Intent calldata intent) external view returns (address);
    function execute(Intent calldata intent) external;
}

interface ILiveRouteCore {
    function tokenOf(bytes32 asset) external view returns (address);
}

/// @title TacitV2LiveRoute
/// @notice Lets an exit and call of TacitV2Calls swap along a route chosen when it runs, not when the coin leaves the pool. An exit waits
///         for its block, and an aggregator's calldata is stale long before that; the intent therefore commits to a call of `swap`
///         (the coin in, the coin out, the amount and who may choose the route), and the runner hands the route to `execute` here, which
///         runs the intent. TacitV2Calls is unchanged and still enforces every floor and recipient of the intent: whatever the route
///         does, the run reverts whole unless the escrow ends up holding at least `minOuts` of each output, which goes to `intent.to`.
///
///         What a runner is trusted with is only what a route pays above the floor. The intent names the runner, so nobody else can
///         take that margin (zero: anyone may). If the named runner does not run it, the intent's refund after its deadline is as ever.
///
///         This contract has no owner and holds nothing between transactions: what it receives within one goes back to the escrow, or,
///         being the bounty TacitV2Calls pays its caller, to the runner. Anything sent to it otherwise is anyone's to take.
contract TacitV2LiveRoute is ReentrancyGuardTransient {
    using LibTransient for LibTransient.TBytes;
    using LibTransient for LibTransient.TAddress;

    /// @notice The exit and call router whose intents this runs.
    ILiveRouteCalls public immutable CALLS;
    /// @notice The core of `CALLS`, asked which token an intent's asset is.
    ILiveRouteCore public immutable CORE;

    /// @dev The escrow being run, the caller of `execute` and the route it brought, for the length of one `execute`.
    bytes32 private constant BOX = keccak256("TacitV2LiveRoute.box");
    bytes32 private constant RUNNER = keccak256("TacitV2LiveRoute.runner");
    bytes32 private constant TARGET = keccak256("TacitV2LiveRoute.target");
    bytes32 private constant SPENDER = keccak256("TacitV2LiveRoute.spender");
    bytes32 private constant DATA = keccak256("TacitV2LiveRoute.data");

    /// @dev `swap` was called by someone other than the escrow `execute` is running, or a second time.
    error NotEscrow();
    /// @dev The intent names another runner.
    error NotRunner();
    error BadRoute();

    constructor(ILiveRouteCalls calls) {
        CALLS = calls;
        CORE = ILiveRouteCore(calls.CORE());
    }

    /// @dev Takes the bounty, the coin in and the coin out when they are ETH.
    receive() external payable {}

    /// @notice Runs `intent` with the route `data` to `target`, approving `spender` for the coin in (ignored for ETH), and pays the
    ///         caller the intent's bounty.
    function execute(Intent calldata intent, address target, address spender, bytes calldata data)
        external
        nonReentrant
    {
        LibTransient.tAddress(BOX).set(CALLS.escrowOf(intent));
        LibTransient.tAddress(RUNNER).set(msg.sender);
        LibTransient.tAddress(TARGET).set(target);
        LibTransient.tAddress(SPENDER).set(spender);
        LibTransient.tBytes(DATA).setCalldata(data);
        CALLS.execute(intent);
        LibTransient.tAddress(BOX).set(address(0));
        _sendAll(CORE.tokenOf(intent.asset), msg.sender);
    }

    /// @notice The call an intent commits to: swaps `amountIn` of `tokenIn` (zero: ETH, sent as the call's value; a token is pushed here
    ///         first) along the runner's route and returns what it bought, and any of the coin in the route left, to the calling escrow.
    ///         It checks no price: the intent's `minOuts` do, after it. Only the escrow `execute` is running, once.
    /// @param runner Who may choose the route: the caller of `execute` must be it (zero: anyone).
    function swap(address tokenIn, address tokenOut, uint256 amountIn, address runner) external payable {
        if (msg.sender != LibTransient.tAddress(BOX).get()) revert NotEscrow();
        if (runner != address(0) && runner != LibTransient.tAddress(RUNNER).get()) revert NotRunner();
        LibTransient.tAddress(BOX).set(address(0));
        address target = LibTransient.tAddress(TARGET).get();
        if (
            target == address(this) || target == address(CALLS) || target == tokenIn || target == tokenOut
                || target.code.length == 0
        ) {
            revert BadRoute();
        }
        if (tokenIn == tokenOut || msg.value != (tokenIn == address(0) ? amountIn : 0)) revert BadRoute();

        // what was here before this swap's coin arrived (the bounty, when it is in the coin in) stays for the runner
        uint256 kept = _balance(tokenIn) - amountIn;
        address spender = LibTransient.tAddress(SPENDER).get();
        if (tokenIn != address(0)) SafeTransferLib.safeApproveWithRetry(tokenIn, spender, amountIn);
        bytes memory data = LibTransient.tBytes(DATA).get();
        uint256 value = msg.value;
        assembly ("memory-safe") {
            if iszero(call(gas(), target, value, add(data, 0x20), mload(data), 0, 0)) {
                let m := mload(0x40)
                returndatacopy(m, 0, returndatasize())
                revert(m, returndatasize())
            }
        }
        if (tokenIn != address(0)) SafeTransferLib.safeApproveWithRetry(tokenIn, spender, 0);

        _sendAll(tokenOut, msg.sender);
        uint256 left = _balance(tokenIn);
        if (left > kept) _send(tokenIn, msg.sender, left - kept);
    }

    function _balance(address token) private view returns (uint256) {
        return token == address(0) ? address(this).balance : SafeTransferLib.balanceOf(token, address(this));
    }

    function _sendAll(address token, address to) private {
        _send(token, to, _balance(token));
    }

    function _send(address token, address to, uint256 amount) private {
        if (amount == 0) return;
        if (token == address(0)) SafeTransferLib.safeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }
}
