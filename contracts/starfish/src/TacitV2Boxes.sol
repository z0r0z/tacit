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
///         then completes into the chain as exactly that deposit, or which pays its refund address back: after the deadline, at any
///         time the refund address asks, and at once when the box can no longer complete.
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
    /// @notice The furthest ahead a box's deadline may lie: a box that can neither complete nor be taken back by its refund address
    ///         goes back within this long.
    uint256 public constant MAX_WAIT = 30 days;
    bytes32 internal constant BOX_CODE_HASH = keccak256(type(TacitV2Box).creationCode);
    /// The chain's TAC (before any switch), DAI and wstETH: tokens no refund may name.
    address internal immutable TAC;
    address internal immutable DAI;
    address internal immutable WSTETH;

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
        TAC = chain.TAC();
        DAI = chain.DAI();
        WSTETH = chain.WSTETH();
    }

    /// @dev ETH a box releases to be deposited arrives here.
    receive() external payable {}

    /// @notice The box address for `intent`, payable before the box exists; refused for an intent no box may have (`_valid`).
    function boxOf(Intent calldata intent) public view returns (address) {
        if (!_valid(intent)) revert BadIntent();
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), _salt(intent), BOX_CODE_HASH)))));
    }

    /// @notice Permissionless, until the deadline: makes the intent's deposit from the box. Reverts unless the box holds the amount
    ///         (and the chain takes the deposit). After the deadline the box only goes back to its refund address.
    function complete(Intent calldata intent) external nonReentrant {
        if (!_valid(intent)) revert BadIntent();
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

    /// @notice The box's whole balance of `token` (address(0) = ETH) goes to `intent.refund`: by anyone's call after the deadline or
    ///         once the box can no longer complete with that token (`_completes`), and by the refund address's own at any time. Works
    ///         for any token, so anything paid to the box by mistake comes back too.
    function reclaim(Intent calldata intent, address token) external nonReentrant {
        if (intent.refund == address(0)) revert BadIntent();
        if (block.timestamp <= intent.deadline && msg.sender != intent.refund && _completes(intent, token)) revert TooEarly();
        address box = _box(_salt(intent));
        uint256 bal = token == address(0) ? box.balance : SafeTransferLib.balanceOf(token, box);
        TacitV2Box(payable(box)).release(token, intent.refund, bal);
        emit BoxReclaimed(box, token, intent.refund, bal);
    }

    /// @dev Whether a box may have `intent`: a refund address that can pass a refund on (not none, this contract, the chain, or a
    ///      token the chain holds: what went there would stay there), and a deadline at most MAX_WAIT ahead.
    function _valid(Intent calldata intent) internal view returns (bool) {
        address r = intent.refund;
        return r != address(0) && r != address(this) && r != address(CHAIN) && r != TAC && r != DAI && r != WSTETH && r != CHAIN.tacToken()
            && intent.deadline <= block.timestamp + MAX_WAIT;
    }

    /// @dev Whether the box could still complete with what it holds of `token`: the chain still takes deposits, the intent is one a
    ///      box may have and its deposit one the chain could take, `token` is the one the chain takes for the asset (not TAC from
    ///      before a switch, nor anything paid by mistake), and the deposit is not stale at the chain's rate (no block lowers a rate,
    ///      so a stale one stays stale).
    function _completes(Intent calldata intent, address token) internal view returns (bool) {
        if (CHAIN.successor() != address(0) || !_valid(intent)) return false;
        try CHAIN.depositKey(intent.asset, intent.shares, intent.amount, intent.body, intent.refund) {} catch { return false; }
        return token == CHAIN.tokenOf(intent.asset) && !CHAIN.stale(intent.asset, intent.shares, intent.amount);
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
