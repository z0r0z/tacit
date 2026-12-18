// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {LibClone} from "solady/utils/LibClone.sol";

/// @notice What the router reads of the core (TacitBlocksV2): how many assets it has, which token an asset is (zero for ETH), what its
///         exits have credited an address and the permissionless pull of that credit.
interface ICallsCore {
    function ASSETS() external view returns (uint256);
    function tokenOf(bytes32 asset) external view returns (address);
    function owed(bytes32 asset, address to) external view returns (uint256);
    function withdraw(bytes32 asset, address to) external;
}

/// @notice One call an escrow makes: first, when `token` is not zero and `amount` is not, hand the target that much of `token`
///         (`push`: transferred to it; else approved to it for the call and set back to zero after), then call `target` with `value` wei
///         and `data`. A call that fails fails the whole run, with its own revert data.
struct Call {
    address target;
    uint256 value;
    address token;
    uint256 amount;
    bool push;
    bytes data;
}

/// @notice What an exit to `escrowOf(intent)` does once it has landed. The exit pays `amount` base units of `asset` (one of the core's
///         assets) to the escrow. `execute` pays `bounty` of it to whoever calls it, runs `calls` in order from the escrow, sends the
///         escrow's whole balance of each `outTokens[i]` (zero: ETH), at least `minOuts[i]`, to `to`, and what is left of the exit's
///         asset to `refund`. An output is never the exit's own asset (what is left of that goes to `refund`). Until `deadline` anyone
///         may run it, once. After the run or the deadline anyone may send what the escrow holds to `refund`; before both, `refund`,
///         `to` or `canceller` may, when the escrow holds less of the exit's asset than `amount`, which no run can use. `nonce` tells two
///         otherwise equal intents apart: a wallet picks it at random for every exit.
struct Intent {
    bytes32 asset;
    uint256 amount;
    uint256 bounty;
    Call[] calls;
    address[] outTokens;
    uint256[] minOuts;
    address to;
    address refund;
    uint64 deadline;
    uint256 nonce;
    /// Who besides `refund` and `to` may send the early refund (zero: no one else). For an intent that pays deposit boxes, which
    /// cannot call.
    address canceller;
}

/// @title TacitV2Calls
/// @notice Exit and call: a spend of TacitBlocksV2 exits to the escrow of an intent, and whoever runs the intent, the user's relayer, a
///         keeper or the user, makes the calls the intent names (a swap, a zap, a repayment, a bridge) with the funds the exit paid.
///         It is a periphery contract: the core has no hook for it and knows nothing of it, so a block never fails for a user's call.
///
///         The escrow of an intent is a clone of one box code at the CREATE2 address `escrowOf(intent)`, which commits to every field of
///         the intent. A spend's exit binds its 20-byte destination and exact amount inside the proof, so exiting to the escrow binds
///         the intent: whoever relays it cannot change a call, an output or a recipient, because any change is another escrow, where
///         nothing was paid. The box exists once it is used and takes payments before and after, so an exit that lands late, a credit
///         pulled late or a second payment is never stranded.
///
///         `execute` is permissionless. It needs the escrow to hold at least `intent.amount` of the exit's asset (so dust sent to the
///         address cannot start a half run), and when it does not it first pulls what the core has credited to the escrow
///         (`withdraw`, which anyone may send: the core credits an exit it could not push). The bounty, in the exit's asset, goes to the
///         caller first, so keepers (the leader, or anyone) are paid without a subsidy. A run that fails reverts whole and the funds
///         stay in the escrow, to be run again until the deadline. After it, `refund` sends the escrow's balance of any token to
///         `intent.refund`, as often as something is there.
///
///         An intent runs once: a payment that reaches its escrow after the run is refunded, not run. The caller of `execute` chooses
///         its gas and its time, and a target that handles a failure of its own returns as a success, so the floors in `minOuts` are
///         what a run guarantees: a wallet names every output it relies on, with a floor it would accept. An allowance or permission
///         a call grants (other than the one `Call.token` approval, which is reset) is the escrow's and outlives the run.
///
///         The calls may go anywhere but the core, this router, the escrow itself and the zero address. Pointing `to` and `refund` at the user's own
///         deposit box (`TacitV2Boxes.boxOf`) puts a swap's output back into the pool through the box's `Complete`.
///
///         What an observer learns is public: the intent's calls, outputs, recipient and executor, and the exit's exact amount. This is
///         public composability, not privacy. Nothing here holds value between transactions but the escrows, and no function is owned.
///         An escrow cannot be refunded without its intent (its address is the intent's hash): a wallet keeps it, or has it published
///         with `announce`, which logs it.
contract TacitV2Calls {
    /// @notice The domain of an intent's escrow salt: keccak256(abi.encode(INTENT_TAG, chain id, intent)).
    bytes32 public constant INTENT_TAG = keccak256("TacitV2Calls.Intent.v1");

    /// @notice The core whose exits fund the escrows (and whose credits `execute` and `refund` pull).
    ICallsCore public immutable CORE;
    /// @notice The box code every escrow is a clone of.
    address public immutable BOX_IMPL;
    uint256 internal immutable ASSETS;
    /// @dev Contracts that can never pass funds on, none of which may be an intent's refund or output address: the periphery that
    ///      takes no deposit from a stranger, and the token TAC was when this router was made (the core's other tokens are asked
    ///      each time, so the switched TAC is covered).
    address internal immutable BOXES;
    address internal immutable ZAP;
    address internal immutable FIRST_TAC;

    /// @notice Whether the intent of `escrow` has run.
    mapping(address escrow => bool) public ran;

    bool private transient locked;

    /// @notice `escrow` ran its intent for `keeper`, who was paid `bounty` base units of the exit's asset.
    event Executed(address indexed escrow, address indexed keeper, uint256 bounty);
    /// @notice The escrow's balance of `token` (zero: ETH) went to `to`, the intent's refund address.
    event Refunded(address indexed escrow, address indexed token, address indexed to, uint256 amount);
    /// @notice `intent` was published, with its escrow, for keepers and for its owner to find again: it moves nothing and anyone may
    ///         publish any.
    event Announced(address indexed escrow, Intent intent);

    error Reentered();
    error BadCore();
    error BadIntent();
    error Expired();
    error NotExpired();
    error NotFunded();
    error NothingToRefund();
    error AlreadyRan();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    /// @param boxes The deposit boxes contract and `zap` the zap of this deployment: neither may be paid by an intent (zero for none).
    constructor(ICallsCore core, address boxes, address zap) {
        if (address(core).code.length == 0) revert BadCore();
        CORE = core;
        BOXES = boxes;
        ZAP = zap;
        ASSETS = core.ASSETS();
        FIRST_TAC = ASSETS > 1 ? core.tokenOf(bytes32(uint256(2))) : address(0);
        BOX_IMPL = address(new TacitV2CallBox(address(core)));
    }

    /// @notice The escrow of `intent`: where its exit pays, which the wallet derives itself and refuses anything else for. A box need
    ///         not exist yet to be paid.
    function escrowOf(Intent calldata intent) public view returns (address) {
        return _boxAt(_salt(intent));
    }

    /// @notice Publishes `intent` in an event, with its escrow, for keepers to find and for its owner to recover from the chain (an
    ///         escrow cannot be refunded without the intent it is the address of). It checks and moves nothing.
    function announce(Intent calldata intent) external {
        emit Announced(escrowOf(intent), intent);
    }

    /// @notice Anyone may send it, until the intent's deadline: pays the caller the intent's bounty and runs the intent from its escrow
    ///         (see the contract). Reverts, with nothing moved, unless the escrow holds `intent.amount` of the exit's asset (once
    ///         the core's credit to it is pulled), when a call fails, or when an output is short.
    function execute(Intent calldata intent) external nonReentrant {
        _check(intent);
        if (block.timestamp > intent.deadline) revert Expired();
        bytes32 salt = _salt(intent);
        address box = _boxAt(salt);
        if (ran[box]) revert AlreadyRan();
        ran[box] = true;
        address token = CORE.tokenOf(intent.asset);
        if (_balanceOf(token, box) < intent.amount) {
            _pull(intent.asset, box);
            if (_balanceOf(token, box) < intent.amount) revert NotFunded();
        }
        if (box.code.length == 0) LibClone.cloneDeterministic_PUSH0(BOX_IMPL, salt);
        TacitV2CallBox(payable(box)).run(intent, token, msg.sender);
        emit Executed(box, msg.sender, intent.bounty);
    }

    /// @notice Anyone may send it, once the intent has run or its deadline has passed: sends the escrow's whole balance of `token`
    ///         (zero: ETH) to `intent.refund` (with what the core has credited the escrow first, when `token` is the exit's asset and
    ///         the core pays it), without running the calls. It works again whenever something more has come in. Before the run and
    ///         the deadline, `intent.refund`, `intent.to` or `intent.canceller` may send it, for the TAC the router was made with once
    ///         the core has switched TAC (no run of a TAC intent can use it then), and for the exit's own token while the escrow holds less of that
    ///         than `intent.amount` (once the core's credit is pulled): then `execute` cannot run (an exit that paid a unit short,
    ///         since the pool moved between the wallet's quote and the block), and the funds need not wait for the deadline. An intent
    ///         whose `asset` is none of the core's can still be refunded (it can only be run never): a refund asks the core about the
    ///         asset only when it is one.
    function refund(Intent calldata intent, address token) external nonReentrant {
        _checkAddress(intent.refund);
        bytes32 salt = _salt(intent);
        address box = _boxAt(salt);
        bool exitToken = intent.asset != 0 && uint256(intent.asset) <= ASSETS && token == CORE.tokenOf(intent.asset);
        bool pulled = !exitToken || _tryPull(intent.asset, box);
        uint256 amount = _balanceOf(token, box);
        if (block.timestamp <= intent.deadline && !ran[box]) {
            // early: only for a party to the intent, and only on a balance that includes all the core owes
            bool party = msg.sender == intent.refund || msg.sender == intent.to || msg.sender == intent.canceller;
            bool unusable = exitToken
                ? pulled && amount < intent.amount
                : token == FIRST_TAC && intent.asset == bytes32(uint256(2)) && CORE.tokenOf(intent.asset) != FIRST_TAC;
            if (!(party && unusable)) revert NotExpired();
        }
        if (amount == 0) revert NothingToRefund();
        if (box.code.length == 0) LibClone.cloneDeterministic_PUSH0(BOX_IMPL, salt);
        TacitV2CallBox(payable(box)).release(token, intent.refund, amount);
        emit Refunded(box, token, intent.refund, amount);
    }

    /// @dev Pulls what the core has credited `box` in `asset` (an exit it could not push to it), if anything: the core's `withdraw` is
    ///      for anyone to send.
    function _pull(bytes32 asset, address box) internal {
        if (CORE.owed(asset, box) != 0) CORE.withdraw(asset, box);
    }

    /// @dev `_pull`, returning false instead of reverting when the core does not answer or does not pay: what the escrow already holds
    ///      can then still be refunded.
    function _tryPull(bytes32 asset, address box) internal returns (bool) {
        try CORE.owed(asset, box) returns (uint256 o) {
            if (o == 0) return true;
        } catch {
            return false;
        }
        try CORE.withdraw(asset, box) {
            return true;
        } catch {
            return false;
        }
    }

    /// @dev What an intent must be for `execute`: an asset of the core, an amount that covers the bounty, matching outputs and floors,
    ///      and addresses that can be paid (a refund always, an output address when there are outputs), none of which is the core,
    ///      this router, a token of the core, the escrow's code, the boxes or the zap.
    function _check(Intent calldata intent) internal view {
        if (intent.asset == 0 || uint256(intent.asset) > ASSETS || intent.amount == 0 || intent.bounty > intent.amount) revert BadIntent();
        if (intent.outTokens.length != intent.minOuts.length) revert BadIntent();
        _checkAddress(intent.refund);
        if (intent.outTokens.length != 0) {
            _checkAddress(intent.to);
            address token = CORE.tokenOf(intent.asset);
            for (uint256 i; i < intent.outTokens.length; ++i) {
                if (intent.outTokens[i] == token) revert BadIntent();
            }
        }
    }

    /// @dev An address an intent may pay: not zero, this router, the core, an escrow's code, the boxes or the zap, and not one of the
    ///      core's tokens (a token contract holds what it is sent for good).
    function _checkAddress(address a) internal view {
        if (a == address(0) || a == address(this) || a == address(CORE) || a == BOX_IMPL || a == BOXES || a == ZAP || a == FIRST_TAC) revert BadIntent();
        for (uint256 k = 2; k <= ASSETS; ++k) {
            if (a == CORE.tokenOf(bytes32(k))) revert BadIntent();
        }
    }

    function _salt(Intent calldata intent) internal view returns (bytes32) {
        return keccak256(abi.encode(INTENT_TAG, block.chainid, intent));
    }

    function _boxAt(bytes32 salt) internal view returns (address) {
        return LibClone.predictDeterministicAddress_PUSH0(BOX_IMPL, salt, address(this));
    }

    function _balanceOf(address token, address holder) internal view returns (uint256) {
        return token == address(0) ? holder.balance : SafeTransferLib.balanceOf(token, holder);
    }
}

/// @notice An escrow's code, which every escrow is a clone of (delegating to it): it takes any payment, before it exists and after, and
///         moves what it holds only on its router's instruction. It holds the intent's funds for the calls it makes from its own address.
contract TacitV2CallBox {
    address private immutable ROUTER;
    address private immutable CORE;

    error NotRouter();
    error BadTarget();
    error ShortOutput();

    constructor(address core) {
        ROUTER = msg.sender;
        CORE = core;
    }

    receive() external payable {}

    /// @notice Sends `amount` of `token` (zero: ETH) to `to`. Only the router.
    function release(address token, address to, uint256 amount) external {
        if (msg.sender != ROUTER) revert NotRouter();
        _send(token, to, amount);
    }

    /// @notice Runs an intent from this escrow's funds: the bounty to the keeper, the calls in order, each output's whole balance to
    ///         `c.to` (at least its floor), and what is left of the exit's asset (`token`) to `c.refund`. Only the router, which has
    ///         checked the escrow holds the amount. A call to the core, the router, this escrow or the zero address (where a call with value
    ///         burns it) is refused, and so is a call with data to an address with no code (it would succeed and do nothing).
    function run(Intent calldata c, address token, address keeper) external {
        if (msg.sender != ROUTER) revert NotRouter();
        _send(token, keeper, c.bounty);
        for (uint256 i; i < c.calls.length; ++i) {
            Call calldata k = c.calls[i];
            address target = k.target;
            if (target == address(0) || target == CORE || target == ROUTER || target == address(this)) revert BadTarget();
            // a call with data to an address with no code succeeds and does nothing: a mistyped target must not look like a run that worked
            if (target.code.length == 0 && k.data.length != 0) revert BadTarget();
            bool moves = k.token != address(0) && k.amount != 0;
            if (moves) {
                if (k.push) SafeTransferLib.safeTransfer(k.token, target, k.amount);
                else SafeTransferLib.safeApproveWithRetry(k.token, target, k.amount);
            }
            bytes calldata data = k.data;
            uint256 value = k.value;
            bool ok;
            assembly ("memory-safe") {
                let m := mload(0x40)
                calldatacopy(m, data.offset, data.length)
                ok := call(gas(), target, value, m, data.length, 0, 0)
                if iszero(ok) {
                    returndatacopy(m, 0, returndatasize())
                    revert(m, returndatasize())
                }
            }
            if (moves && !k.push) SafeTransferLib.safeApproveWithRetry(k.token, target, 0);
        }
        for (uint256 i; i < c.outTokens.length; ++i) {
            uint256 bal = _balance(c.outTokens[i]);
            if (bal < c.minOuts[i]) revert ShortOutput();
            _send(c.outTokens[i], c.to, bal);
        }
        _send(token, c.refund, _balance(token));
    }

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : SafeTransferLib.balanceOf(token, address(this));
    }

    function _send(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }
}
