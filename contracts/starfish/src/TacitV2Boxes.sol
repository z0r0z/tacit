// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @notice A box's code: it holds what was paid to its address until the boxes contract that created it releases it. Payments may
///         arrive before it exists (to the counterfactual address) or after (`receive`).
contract TacitV2Box {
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

/// @title TacitV2Boxes
/// @notice Deposit boxes for TacitBlocksV2: a counterfactual address per deposit that anything can pay with a plain transfer (an exit
///         from the live tacit chain, a withdrawal from the v1 pool, the pay pool or Tornado, an exchange withdrawal), which anyone
///         then completes into the chain as exactly that deposit, or which pays its refund address back after the deadline.
///
///         The box's address fixes the deposit record (asset, shares, amount, body hash) and who gets it back, so completing it can
///         only make the deposit its owner prepared; the spend that takes it in (its proof) goes to the chain's leader or queue as
///         any other. This is how a holder moves from the live chain without a step in between: its exit pays the box. No owner and
///         no admin function.
contract TacitV2Boxes {
    /// @notice What a box is for: the chain deposit `deposit(asset, shares, amount, body, refund)`, and when `refund` may take
    ///         the box's balance back if it was not completed. `amount` is in value units (1e-8 of the asset's token).
    struct Intent {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint64 deadline;
    }

    TacitBlocksV2 public immutable CHAIN;
    bytes32 internal constant BOX_CODE_HASH = keccak256(type(TacitV2Box).creationCode);

    bool private transient locked;

    event BoxCompleted(address indexed box, bytes32 indexed intentHash, address completer);
    event BoxReclaimed(address indexed box, address indexed token, address refund, uint256 amount);

    error BadIntent();
    error TooEarly();
    error TooLate();
    error Reentered();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    constructor(TacitBlocksV2 chain) {
        CHAIN = chain;
    }

    /// @dev ETH a box releases to be deposited arrives here.
    receive() external payable {}

    /// @notice The box address for `intent`, payable before the box exists.
    function boxOf(Intent calldata intent) public view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(intent), BOX_CODE_HASH)))));
    }

    /// @notice Permissionless, until the deadline: makes the intent's deposit from the box. Reverts unless the box holds the amount
    ///         (and the chain takes the deposit). After the deadline the box only goes back to its refund address.
    function complete(Intent calldata intent) external nonReentrant {
        if (intent.refund == address(0)) revert BadIntent();
        if (block.timestamp > intent.deadline) revert TooLate();
        address box = _box(_salt(intent));
        uint256 base = intent.amount * CHAIN.UNIT();
        address token = CHAIN.tokenOf(intent.asset);
        if (token == address(0)) {
            TacitV2Box(payable(box)).release(address(0), address(this), base);
            CHAIN.deposit{value: base}(intent.asset, intent.shares, intent.amount, intent.body, intent.refund);
        } else {
            TacitV2Box(payable(box)).release(token, address(this), base);
            SafeTransferLib.safeApprove(token, address(CHAIN), base);
            CHAIN.deposit(intent.asset, intent.shares, intent.amount, intent.body, intent.refund);
        }
        emit BoxCompleted(box, _salt(intent), msg.sender);
    }

    /// @notice Permissionless, after the deadline: the box's whole balance of `token` (address(0) = ETH) goes to `intent.refund`.
    ///         Works for any token, so anything paid to the box by mistake comes back too.
    function reclaim(Intent calldata intent, address token) external nonReentrant {
        if (block.timestamp <= intent.deadline) revert TooEarly();
        if (intent.refund == address(0)) revert BadIntent();
        address box = _box(_salt(intent));
        uint256 bal = token == address(0) ? box.balance : SafeTransferLib.balanceOf(token, box);
        TacitV2Box(payable(box)).release(token, intent.refund, bal);
        emit BoxReclaimed(box, token, intent.refund, bal);
    }

    function _salt(Intent calldata intent) internal pure returns (bytes32) {
        return keccak256(abi.encode(intent));
    }

    /// @dev The box for `salt`, created on first use.
    function _box(bytes32 salt) internal returns (address box) {
        box = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, BOX_CODE_HASH)))));
        if (box.code.length == 0) box = address(new TacitV2Box{salt: salt}());
    }
}
