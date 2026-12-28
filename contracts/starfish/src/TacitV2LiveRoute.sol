// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {LibClone} from "solady/utils/LibClone.sol";
import {LibTransient} from "solady/utils/LibTransient.sol";
import {ReentrancyGuardTransient} from "solady/utils/ReentrancyGuardTransient.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {Intent, Call} from "./TacitV2Calls.sol";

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
///         for its block, and an aggregator's calldata is stale long before that; the intent therefore commits to one call of `swap`, which
///         names only who may choose the route, and the runner hands the route to `execute` here, which runs the intent. TacitV2Calls is
///         unchanged and still enforces the floor and the recipient: whatever the route does, the run reverts whole unless the escrow ends
///         up holding at least `minOuts[0]` of `outTokens[0]`, which goes to `intent.to`.
///
///         Such an intent has one shape, and `execute` refuses any other: one call, to this contract; one output, not the coin that left,
///         with a floor above zero; neither `to` nor `refund` this contract. The coin that left is the intent's asset, and `amount - bounty`
///         of it is swapped, so the call is made with that much ETH as its value, or with that much of the token approved.
///
///         What a runner is trusted with is only what a route pays above the floor. The intent names the runner, so nobody else can
///         take that margin (zero: anyone may). If the named runner does not run it, the intent's refund after its deadline is as ever.
///
///         A route runs from an executor of its own, a clone made for that escrow and never used again, holding only the coin being
///         swapped: whatever allowance or right a route leaves behind is on an address nothing will ever pass through again, and
///         so is anything of a third coin that a route leaves there. This contract
///         itself approves no one. It has no owner and holds nothing between transactions; anything sent to it otherwise is anyone's to
///         take.
contract TacitV2LiveRoute is ReentrancyGuardTransient {
    using LibTransient for LibTransient.TBytes;
    using LibTransient for LibTransient.TAddress;
    using LibTransient for LibTransient.TUint256;

    /// @notice The exit and call router whose intents this runs.
    ILiveRouteCalls public immutable CALLS;
    /// @notice The core of `CALLS`, asked which token an intent's asset is.
    ILiveRouteCore public immutable CORE;
    /// @notice The code every executor is a clone of.
    address public immutable EXECUTOR_IMPL;

    /// @dev The escrow being run, the caller of `execute`, what the intent swaps and the route it brought, for one `execute`.
    bytes32 private constant BOX = keccak256("TacitV2LiveRoute.box");
    bytes32 private constant RUNNER = keccak256("TacitV2LiveRoute.runner");
    bytes32 private constant TOKEN_IN = keccak256("TacitV2LiveRoute.tokenIn");
    bytes32 private constant TOKEN_OUT = keccak256("TacitV2LiveRoute.tokenOut");
    bytes32 private constant AMOUNT_IN = keccak256("TacitV2LiveRoute.amountIn");
    bytes32 private constant TARGET = keccak256("TacitV2LiveRoute.target");
    bytes32 private constant SPENDER = keccak256("TacitV2LiveRoute.spender");
    bytes32 private constant DATA = keccak256("TacitV2LiveRoute.data");

    /// @dev The intent is not of the one shape `execute` runs.
    error BadIntent();
    /// @dev `swap` was called by someone other than the escrow `execute` is running, or a second time.
    error NotEscrow();
    /// @dev The intent names another runner.
    error NotRunner();
    error BadRoute();

    constructor(ILiveRouteCalls calls) {
        CALLS = calls;
        CORE = ILiveRouteCore(calls.CORE());
        EXECUTOR_IMPL = address(new TacitV2LiveRouteExecutor());
    }

    /// @dev Takes the bounty when it is ETH.
    receive() external payable {}

    /// @notice Where the route of `escrow`'s run is made from: what an aggregator is asked to quote for.
    function executorOf(address escrow) public view returns (address) {
        return
            LibClone.predictDeterministicAddress_PUSH0(EXECUTOR_IMPL, bytes32(uint256(uint160(escrow))), address(this));
    }

    /// @notice Runs `intent` with the route `data` to `target`, approving `spender` for the coin in (ignored for ETH), and pays the
    ///         caller the intent's bounty.
    function execute(Intent calldata intent, address target, address spender, bytes calldata data)
        external
        nonReentrant
    {
        address tokenIn = CORE.tokenOf(intent.asset);
        if (
            intent.calls.length != 1 || intent.calls[0].target != address(this) || intent.outTokens.length != 1
                || intent.minOuts.length != 1 || intent.minOuts[0] == 0 || intent.outTokens[0] == tokenIn
                || intent.to == address(this) || intent.refund == address(this)
        ) revert BadIntent();
        _checkCall(intent.calls[0], tokenIn, intent.amount - intent.bounty);
        LibTransient.tAddress(BOX).set(CALLS.escrowOf(intent));
        LibTransient.tAddress(RUNNER).set(msg.sender);
        LibTransient.tAddress(TOKEN_IN).set(tokenIn);
        LibTransient.tAddress(TOKEN_OUT).set(intent.outTokens[0]);
        LibTransient.tUint256(AMOUNT_IN).set(intent.amount - intent.bounty);
        LibTransient.tAddress(TARGET).set(target);
        LibTransient.tAddress(SPENDER).set(spender);
        LibTransient.tBytes(DATA).setCalldata(data);
        CALLS.execute(intent);
        // the one call did not come here to swap: nothing to run
        if (LibTransient.tAddress(BOX).get() != address(0)) revert BadIntent();
        _send(
            tokenIn,
            msg.sender,
            tokenIn == address(0) ? address(this).balance : SafeTransferLib.balanceOf(tokenIn, address(this))
        );
    }

    /// @notice The one call an intent commits to: swaps the intent's `amount - bounty` (ETH sent as the call's value, a token taken by
    ///         the caller's approval) along the runner's route, and returns what it bought, and any of the coin in the route left, to the
    ///         calling escrow. It checks no price: the intent's floor does, after it. Only the escrow `execute` is running, once.
    /// @param runner Who may choose the route: the caller of `execute` must be it (zero: anyone).
    function swap(address runner) external payable {
        if (msg.sender != LibTransient.tAddress(BOX).get()) revert NotEscrow();
        if (runner != address(0) && runner != LibTransient.tAddress(RUNNER).get()) revert NotRunner();
        LibTransient.tAddress(BOX).set(address(0));
        address target = LibTransient.tAddress(TARGET).get();
        if (target.code.length == 0) revert BadRoute();
        address tokenIn = LibTransient.tAddress(TOKEN_IN).get();
        uint256 amountIn = LibTransient.tUint256(AMOUNT_IN).get();
        if (msg.value != (tokenIn == address(0) ? amountIn : 0)) revert BadIntent();

        address executor = LibClone.cloneDeterministic_PUSH0(EXECUTOR_IMPL, bytes32(uint256(uint160(msg.sender))));
        if (tokenIn != address(0)) SafeTransferLib.safeTransferFrom(tokenIn, msg.sender, executor, amountIn);
        TacitV2LiveRouteExecutor(payable(executor)).run{value: msg.value}(
            tokenIn,
            LibTransient.tAddress(TOKEN_OUT).get(),
            amountIn,
            target,
            LibTransient.tAddress(SPENDER).get(),
            LibTransient.tBytes(DATA).get(),
            msg.sender
        );
    }

    /// The one call brings exactly what is swapped, and nothing else: a second coin pushed with it would be left here for anyone to take.
    function _checkCall(Call calldata c, address tokenIn, uint256 amountIn) private pure {
        bool ok = tokenIn == address(0)
            ? c.token == address(0) && c.amount == 0 && c.value == amountIn
            : c.token == tokenIn && c.amount == amountIn && c.value == 0;
        if (!ok || c.push) revert BadIntent();
    }

    function _send(address token, address to, uint256 amount) private {
        if (amount == 0) return;
        if (token == address(0)) SafeTransferLib.safeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }
}

/// @notice One run's route: it is made from here, with only that run's coin, and what it leaves goes back to the escrow at once.
contract TacitV2LiveRouteExecutor {
    address private immutable HELPER;

    error NotHelper();

    constructor() {
        HELPER = msg.sender;
    }

    receive() external payable {}

    function run(
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        address target,
        address spender,
        bytes calldata data,
        address back
    ) external payable {
        if (msg.sender != HELPER) revert NotHelper();
        if (tokenIn != address(0)) SafeTransferLib.safeApproveWithRetry(tokenIn, spender, amountIn);
        uint256 value = msg.value;
        assembly ("memory-safe") {
            let m := mload(0x40)
            calldatacopy(m, data.offset, data.length)
            if iszero(call(gas(), target, value, m, data.length, 0, 0)) {
                returndatacopy(m, 0, returndatasize())
                revert(m, returndatasize())
            }
        }
        _sweep(tokenOut, back);
        _sweep(tokenIn, back);
    }

    function _sweep(address token, address to) private {
        if (token == address(0)) {
            if (address(this).balance != 0) SafeTransferLib.safeTransferETH(to, address(this).balance);
        } else {
            uint256 bal = SafeTransferLib.balanceOf(token, address(this));
            if (bal != 0) SafeTransferLib.safeTransfer(token, to, bal);
        }
    }
}
