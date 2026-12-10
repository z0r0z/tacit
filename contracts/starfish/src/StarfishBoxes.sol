// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {StarfishPool} from "./StarfishPool.sol";

/// @notice A deposit box's code: it holds what was paid to its address until the boxes contract that created it releases
///         it. Payments may arrive before it exists (to the counterfactual address) or after (`receive`).
contract StarfishBox {
    address internal immutable BOXES;

    constructor() {
        BOXES = msg.sender;
    }

    receive() external payable {}

    function release(address token, address to, uint256 amount) external {
        require(msg.sender == BOXES);
        if (token == address(0)) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }
}

/// @title StarfishBoxes
/// @notice Deposit boxes for one StarfishPool: a counterfactual address per deposit intent that anything can pay with a
///         plain transfer (a withdrawal from another pool, a confidential-pool exit, an exchange withdrawal, a future
///         migration), then completed into the pool by anyone holding the owner's proof, or refunded after the deadline.
///
///         The intent fixes the amount, both output leaves and both memo hashes, so a completer can only finish the deposit
///         the owner proved; the owner's proof also binds the relayer and its fee. No owner, no admin function.
contract StarfishBoxes {
    /// @notice What a box is for. `amount` is in the pool asset's base units; `refund` receives the box's balance once
    ///         `deadline` has passed and it was not completed.
    struct DepositIntent {
        uint256 amount;
        bytes32 outLeaf0;
        bytes32 outLeaf1;
        bytes32 memo0Hash;
        bytes32 memo1Hash;
        address refund;
        uint64 deadline;
    }

    /// @notice A pool transact() as its owner proved it.
    struct Tx {
        bytes proof;
        bytes32[11] publicInputs;
        address recipient;
        int256 extAmount;
        address relayer;
        uint256 fee;
        bytes memo0;
        bytes memo1;
    }

    StarfishPool public immutable POOL;
    address public immutable ASSET;
    bytes32 internal constant BOX_CODE_HASH = keccak256(type(StarfishBox).creationCode);
    uint256 internal constant VALUE_MAX = 1 << 120;

    bool private transient locked;

    event BoxCompleted(address indexed box, bytes32 indexed intentHash, address completer);
    event BoxReclaimed(address indexed box, address indexed token, address refund, uint256 amount);

    error BadIntent();
    error TooEarly();
    error Reentered();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    constructor(address pool_) {
        POOL = StarfishPool(pool_);
        ASSET = StarfishPool(pool_).ASSET();
    }

    /// @notice The box address for `intent`, payable before the box exists.
    function boxOf(DepositIntent calldata intent) public view returns (address) {
        bytes32 h = keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(intent), BOX_CODE_HASH));
        return address(uint160(uint256(h)));
    }

    /// @notice Permissionless. `t` must deposit exactly `intent.amount` into the intent's two leaves with its memos; the
    ///         box pays the pool and the pool pays `t.relayer` its `t.fee`.
    function complete(DepositIntent calldata intent, Tx calldata t) external nonReentrant {
        if (intent.amount == 0 || intent.amount >= VALUE_MAX) revert BadIntent();
        if (t.extAmount != int256(intent.amount) || t.recipient != address(0)) revert BadIntent();
        if (t.publicInputs[9] != intent.outLeaf0 || t.publicInputs[10] != intent.outLeaf1) revert BadIntent();
        if (keccak256(t.memo0) != intent.memo0Hash || keccak256(t.memo1) != intent.memo1Hash) revert BadIntent();
        address box = _box(_salt(intent));
        StarfishBox(payable(box)).release(ASSET, address(this), intent.amount);
        if (ASSET == address(0)) {
            POOL.transact{value: intent.amount}(t.proof, t.publicInputs, address(0), t.extAmount, t.relayer, t.fee, t.memo0, t.memo1);
        } else {
            SafeTransferLib.safeApprove(ASSET, address(POOL), intent.amount);
            POOL.transact(t.proof, t.publicInputs, address(0), t.extAmount, t.relayer, t.fee, t.memo0, t.memo1);
        }
        emit BoxCompleted(box, _salt(intent), msg.sender);
    }

    /// @notice Permissionless, after the deadline: the box's whole balance of `token` (address(0) = ETH) goes to
    ///         `intent.refund`. Works for any token, so anything paid to the box by mistake comes back too.
    function reclaim(DepositIntent calldata intent, address token) external nonReentrant {
        if (block.timestamp <= intent.deadline) revert TooEarly();
        if (intent.refund == address(0)) revert BadIntent();
        address box = _box(_salt(intent));
        uint256 bal = token == address(0) ? box.balance : SafeTransferLib.balanceOf(token, box);
        StarfishBox(payable(box)).release(token, intent.refund, bal);
        emit BoxReclaimed(box, token, intent.refund, bal);
    }

    function _salt(DepositIntent calldata intent) internal pure returns (bytes32) {
        return keccak256(abi.encode(intent));
    }

    /// @dev The box for `salt`, created on first use.
    function _box(bytes32 salt) internal returns (address box) {
        box = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, BOX_CODE_HASH)))));
        if (box.code.length == 0) box = address(new StarfishBox{salt: salt}());
    }
}
