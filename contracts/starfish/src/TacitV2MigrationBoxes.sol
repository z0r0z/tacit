// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @notice A migration box's code: it holds what was paid to its address until the contract that created it releases it. Payments
///         may arrive before it exists (to the counterfactual address) or after (`receive`).
contract TacitV2MigrationBox {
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

/// The live Tacit chain (TacitBlocks, TAC only): what its exits have credited an address, which anyone may send on.
interface ILiveTacitChain {
    function TAC() external view returns (address);
    function owed(address to) external view returns (uint256);
    function withdraw(address to) external;
}

/// @title TacitV2MigrationBoxes
/// @notice Deposit boxes for moving out of the v1 system into TacitBlocksV2, with a fee for whoever completes them that the owner
///         fixes: a counterfactual address per deposit that a v1 payout pays (a tETH withdrawal from the confidential pool, a
///         withdrawal from the v1 EVM pool, an exit from the live Tacit chain), which anyone then completes into the chain as
///         exactly the deposit its owner prepared, taking the tip the intent names, or which pays its refund address back: after
///         the deadline, at any time the refund address asks, and at once when the box can no longer complete.
///
///         tETH is the confidential pool's native-ETH asset and has no token of its own: a withdrawal of it pays ETH out of the
///         pool's escrow, one value unit for 1e10 wei, which is v2's unit of ETH too, so it arrives here as ETH and goes into the
///         chain as an ETH deposit with no step between. The live chain credits its exits to their address (`owed`), and anyone may
///         send a credit on to it (`withdraw`), so a TAC box first sends on what the live chain owes it.
///
///         The box's address fixes the deposit record (asset, shares, amount, body hash), who gets it back, the deadline and the
///         tip, so completing it can only make the deposit its owner prepared and pay the tip its owner set; the spend that takes
///         the deposit in goes to the chain's leader or queue as any other. No owner and no admin function.
contract TacitV2MigrationBoxes {
    /// @notice What a box is for: the chain deposit `deposit(asset, shares, amount, body, refund)` (`amount` in value units, 1e-8
    ///         of the asset's token); `tip` base units of the same token to `tipTo`, or to whoever completes the box when `tipTo` is
    ///         zero; and when `refund` may take the box's balance back if it was not completed.
    struct Intent {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint64 deadline;
        uint256 tip;
        address tipTo;
    }

    TacitBlocksV2 public immutable CHAIN;
    /// @notice The live Tacit chain, whose exit credits a TAC box collects, and its TAC; both address(0) for none.
    ILiveTacitChain public immutable LIVE;
    address public immutable LIVE_TAC;
    /// @notice The furthest ahead a box's deadline may lie: a box that can neither complete nor be taken back by its refund address
    ///         goes back within this long.
    uint256 public constant MAX_WAIT = 30 days;
    uint256 internal immutable UNIT;
    /// The chain's TAC (before any switch), DAI and wstETH: tokens no refund or tip may name.
    address internal immutable TAC;
    address internal immutable DAI;
    address internal immutable WSTETH;
    bytes32 internal constant BOX_CODE_HASH = keccak256(type(TacitV2MigrationBox).creationCode);

    bool private transient locked;

    event BoxCompleted(address indexed box, bytes32 indexed intentHash, address completer, address tipTo, uint256 tip);
    event BoxReclaimed(address indexed box, address indexed token, address refund, uint256 amount);

    error BadTarget();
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

    /// @param live The live Tacit chain whose exits may pay TAC boxes, or address(0) for none.
    constructor(TacitBlocksV2 chain, ILiveTacitChain live) {
        if (address(chain).code.length == 0) revert BadTarget();
        if (address(live) != address(0) && address(live).code.length == 0) revert BadTarget();
        CHAIN = chain;
        LIVE = live;
        LIVE_TAC = address(live) == address(0) ? address(0) : live.TAC();
        UNIT = chain.UNIT();
        TAC = chain.TAC();
        DAI = chain.DAI();
        WSTETH = chain.WSTETH();
    }

    /// @dev ETH a box releases to be deposited arrives here.
    receive() external payable {}

    /// @notice The box address for `intent`, payable before the box exists; refused for an intent no box may have (`_valid`).
    function boxOf(Intent calldata intent) public view returns (address) {
        if (!_valid(intent)) revert BadIntent();
        return _boxAt(_salt(intent));
    }

    /// @notice Permissionless, until the deadline: makes the intent's deposit from the box and pays the tip. A TAC box first
    ///         collects what the live chain's exits have credited it. Reverts unless the box holds the amount and the tip (and the
    ///         chain takes the deposit); what it holds above them stays for `reclaim`. After the deadline the box only goes back to
    ///         its refund address.
    function complete(Intent calldata intent) external nonReentrant {
        if (!_valid(intent)) revert BadIntent();
        if (block.timestamp > intent.deadline) revert TooLate();
        bytes32 salt = _salt(intent);
        address box = _boxAt(salt);
        address token = CHAIN.tokenOf(intent.asset);
        _collect(box, token);
        _create(salt, box);
        uint256 base = intent.amount * UNIT;
        address tipTo = intent.tipTo == address(0) ? msg.sender : intent.tipTo;
        TacitV2MigrationBox(payable(box)).release(token, address(this), base + intent.tip);
        if (token == address(0)) {
            CHAIN.deposit{value: base}(intent.asset, intent.shares, intent.amount, intent.body, intent.refund);
            if (intent.tip != 0) SafeTransferLib.forceSafeTransferETH(tipTo, intent.tip);
        } else {
            SafeTransferLib.safeApprove(token, address(CHAIN), base);
            CHAIN.deposit(intent.asset, intent.shares, intent.amount, intent.body, intent.refund);
            if (intent.tip != 0) SafeTransferLib.safeTransfer(token, tipTo, intent.tip);
        }
        emit BoxCompleted(box, salt, msg.sender, tipTo, intent.tip);
    }

    /// @notice The box's whole balance of `token` (address(0) = ETH) goes to `intent.refund`, with what the live chain owes the box
    ///         first when `token` is the live chain's TAC: by anyone's call after the deadline or once the box can no longer complete
    ///         with that token (`_completes`), and by the refund address's own at any time. Works for any token, so anything paid to
    ///         the box by mistake comes back too.
    function reclaim(Intent calldata intent, address token) external nonReentrant {
        if (intent.refund == address(0)) revert BadIntent();
        if (block.timestamp <= intent.deadline && msg.sender != intent.refund && _completes(intent, token)) revert TooEarly();
        bytes32 salt = _salt(intent);
        address box = _boxAt(salt);
        _collect(box, token);
        _create(salt, box);
        uint256 bal = token == address(0) ? box.balance : SafeTransferLib.balanceOf(token, box);
        TacitV2MigrationBox(payable(box)).release(token, intent.refund, bal);
        emit BoxReclaimed(box, token, intent.refund, bal);
    }

    /// @dev Whether a box may have `intent`: a refund address, and a tip address when one is named, that can pass what it gets on
    ///      (not this contract, the chain, the live chain, or a token either chain holds: what went there would stay there; no refund
    ///      address at all), and a deadline at most MAX_WAIT ahead.
    function _valid(Intent calldata intent) internal view returns (bool) {
        return intent.refund != address(0) && _passes(intent.refund) && (intent.tipTo == address(0) || _passes(intent.tipTo))
            && intent.deadline <= block.timestamp + MAX_WAIT;
    }

    function _passes(address a) internal view returns (bool) {
        return a != address(this) && a != address(CHAIN) && a != address(LIVE) && a != TAC && a != DAI && a != WSTETH
            && a != CHAIN.tacToken() && (LIVE_TAC == address(0) || a != LIVE_TAC);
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

    /// @dev Sends on to `box` what the live chain's exits have credited it, when `token` is the live chain's TAC.
    function _collect(address box, address token) internal {
        if (token != address(0) && token == LIVE_TAC && LIVE.owed(box) != 0) LIVE.withdraw(box);
    }

    function _salt(Intent calldata intent) internal pure returns (bytes32) {
        return keccak256(abi.encode(intent));
    }

    function _boxAt(bytes32 salt) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, BOX_CODE_HASH)))));
    }

    /// @dev Creates the box for `salt` at `box` on first use.
    function _create(bytes32 salt, address box) internal {
        if (box.code.length == 0) new TacitV2MigrationBox{salt: salt}();
    }
}
