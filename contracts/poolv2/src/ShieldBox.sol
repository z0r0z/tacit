// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {LibClone} from "solady/utils/LibClone.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

/// @title ShieldBox
/// @notice The code behind every box: a box holds what was paid to it until its factory moves it, and does nothing
///         else. Boxes are minimal proxies of one ShieldBox that ShieldBoxes deploys (Solady's LibClone layout behind
///         a check for a plain payment: ShieldBoxes.BOX_HEAD), so `factory` is that ShieldBoxes for every box.
contract ShieldBox {
    using SafeTransferLib for address;

    address public immutable factory = msg.sender;

    error NotFactory();

    receive() external payable {}

    /// ETH is forced, so a recipient's code can neither refuse it nor run.
    function move(address token, address to, uint256 amount) external {
        if (msg.sender != factory) revert NotFactory();
        if (token == address(0)) to.forceSafeTransferETH(amount);
        else token.safeTransfer(to, amount);
    }
}

/// @title ShieldBoxes
/// @notice Counterfactual deposit addresses for ShieldedPoolV2 (no owner). An intent names an asset, the note's inner,
///         a memo hash, a refund address, a deadline and a tip; its box address follows from it (`boxOf`) before any
///         code is there, so anything that can pay an address can pay into a note: an exchange, a bridge, or an old
///         pool's public withdrawal (migration, design section 11). Nothing about the intent is on chain until the box
///         is used.
///
///         `complete` (anyone, any number of times) shields the box's balance less the tip, in whole units of the
///         asset, into a note h3(LEAF; asset, units, inner) with the intent's memo, and pays the tip to the caller.
///         The remainder below one unit stays in the box for the next completion or the refund. A failed `complete` (a
///         wrong memo, say) reverts and the funds stay.
///
///         `refund` sends all of one token (or ETH) in the box to the refund address: the refund address may call it
///         at any time, anyone else only after the deadline. Tokens paid by mistake leave the same way.
///
///         Every completion of one intent makes a note to the same inner, with the same memo; the units differ and
///         are public in the pool's Shielded event, so a memo for a box must not carry the value.
///
///         A box that is already deployed takes a plain payment (value, no calldata) in 15 gas, without running the
///         proxy, so a payer that forwards Solidity's 2300-gas stipend (`transfer`, `send`) can pay it any number of
///         times. A payer that sends a plain transfer with a 21,000 gas limit (an exchange's or a wallet's default)
///         leaves no gas for any code at all: it can pay a box only while the box has no code, that is before its
///         first `complete` or `refund`, so such a payer should be given a new intent's box each time.
contract ShieldBoxes {
    using SafeTransferLib for address;

    struct Intent {
        uint256 asset;
        uint256 inner;
        bytes32 memoHash; // keccak256 of the memo `complete` must carry (of empty bytes for none)
        address refund;
        uint64 deadline; // unix seconds; after it anyone may refund
        uint256 tip; // base units of the asset paid to whoever completes, per completion
    }

    ShieldedPoolV2 public immutable pool;
    address public immutable boxCode;
    /// keccak256 of a box's init code (boxInitCode)
    bytes32 public immutable boxInitCodeHash;

    // A box's runtime: BOX_HEAD, then Solady's 44-byte minimal proxy (LibClone) with its one jump moved 6 bytes on.
    //   BOX_HEAD: CALLDATASIZE PUSH1 5 JUMPI STOP JUMPDEST: no calldata stops (the value is kept), else on to the proxy
    // Its init code (Solady's, for 50 bytes): PUSH1 0x32 RETURNDATASIZE DUP2 PUSH1 9 RETURNDATASIZE CODECOPY RETURN.
    bytes9 internal constant BOX_INIT = hex"60323d8160093d39f3";
    bytes6 internal constant BOX_HEAD = hex"36600557005b";
    bytes11 internal constant PROXY_HEAD = hex"3d3d3d3d363d3d37363d73";
    bytes13 internal constant PROXY_TAIL = hex"5af43d3d93803e603057fd5bf3";

    bool transient _running;

    event Completed(address indexed box, uint256 indexed asset, uint256 index, uint64 units, uint256 tip);
    event Refunded(address indexed box, address indexed token, address indexed refund, uint256 amount);

    error Busy();
    error BadMemo();
    error TooLittle();
    error NotYet();
    error NotRunning();
    error DeploymentFailed();

    constructor(ShieldedPoolV2 pool_) {
        pool = pool_;
        address code = address(new ShieldBox());
        boxCode = code;
        boxInitCodeHash = keccak256(_initCode(code));
    }

    /// ETH comes only from a box, during `complete`.
    receive() external payable {
        if (!_running) revert NotRunning();
    }

    function boxOf(Intent calldata i) public view returns (address) {
        return LibClone.predictDeterministicAddress(boxInitCodeHash, _salt(i), address(this));
    }

    /// The init code every box is deployed with (CREATE2 from this contract, salt keccak256(abi.encode(intent))).
    function boxInitCode() external view returns (bytes memory) {
        return _initCode(boxCode);
    }

    function _initCode(address code) internal pure returns (bytes memory) {
        return abi.encodePacked(BOX_INIT, BOX_HEAD, PROXY_HEAD, code, PROXY_TAIL);
    }

    /// @notice Shields what the intent's box holds; returns the note's leaf index and units.
    function complete(Intent calldata i, bytes calldata memo) external returns (uint256 index, uint64 units) {
        if (_running) revert Busy();
        _running = true;
        if (keccak256(memo) != i.memoHash) revert BadMemo();
        address token = pool.tokenOf(i.asset); // reverts UnknownAsset
        uint256 unit = pool.unitOf(i.asset);
        ShieldBox box = _box(i);

        uint256 balance = token == address(0) ? address(box).balance : token.balanceOf(address(box));
        uint256 n = balance > i.tip ? (balance - i.tip) / unit : 0;
        if (n == 0) revert TooLittle();
        if (n > type(uint64).max) n = type(uint64).max;
        units = uint64(n);
        uint256 amount = n * unit;

        box.move(token, address(this), amount);
        if (i.tip != 0) box.move(token, msg.sender, i.tip);
        if (token == address(0)) {
            index = pool.shield{value: amount}(i.asset, units, i.inner, memo);
        } else {
            token.safeApprove(address(pool), amount);
            index = pool.shield(i.asset, units, i.inner, memo);
        }
        emit Completed(address(box), i.asset, index, units, i.tip);
        _running = false;
    }

    /// @notice Sends all of `token` (address(0) = ETH) in the intent's box to its refund address.
    function refund(Intent calldata i, address token) external returns (uint256 amount) {
        if (_running) revert Busy();
        _running = true; // a token's transfer hook cannot re-enter `complete` or `refund` while the box is being emptied
        if (msg.sender != i.refund && block.timestamp <= i.deadline) revert NotYet();
        ShieldBox box = _box(i);
        amount = token == address(0) ? address(box).balance : token.balanceOf(address(box));
        if (amount != 0) box.move(token, i.refund, amount);
        emit Refunded(address(box), token, i.refund, amount);
        _running = false;
    }

    function _salt(Intent calldata i) internal pure returns (bytes32) {
        return keccak256(abi.encode(i));
    }

    /// The intent's box, deployed now if it has no code yet (a box may hold funds before it exists).
    function _box(Intent calldata i) internal returns (ShieldBox) {
        bytes32 salt = _salt(i);
        address b = LibClone.predictDeterministicAddress(boxInitCodeHash, salt, address(this));
        if (b.code.length == 0) {
            bytes memory c = _initCode(boxCode);
            address made;
            assembly ("memory-safe") {
                made := create2(0, add(c, 0x20), mload(c), salt)
            }
            if (made != b) revert DeploymentFailed();
        }
        return ShieldBox(payable(b));
    }
}
