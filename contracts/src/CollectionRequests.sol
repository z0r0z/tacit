// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "solady/auth/Ownable.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

/// TacitShop (contracts/src/TacitShop.sol): whether a collection may be sold there.
interface IRequestShop {
    function allowed(address collection) external view returns (bool);
    function open() external view returns (bool);
}

/// TAC's EIP-2612 permit.
interface IRequestPermit {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// ERC-165, to see that a collection says it is an ERC-721.
interface IRequestErc165 {
    function supportsInterface(bytes4 id) external view returns (bool);
}

/// @title CollectionRequests: asking for another NFT collection to be sold in the shop
/// @notice TacitShop sells only the collections its owner (the ops multisig) has allowed. Asking for one costs `fee` TAC (1000 at first, adjustable by the owner within a cap), paid here with the request and kept here until the
///         owner decides:
///           - `accept`: the fee goes to `SINK` (the TAC reserve). The owner then allows the collection in the shop itself, in the same multisig transaction if it likes; this
///             contract cannot allow anything.
///           - `decline(collection, refund)`: the fee goes back to whoever asked, or, for a request that is plainly not one (a spam address, not a collection), to `SINK`.
///           - `reclaim`: if the owner has decided nothing in `REVIEW_WINDOW`, the one who asked takes the fee back whole.
///         So the fee pays for a review, never for a listing, and TAC is never stuck here: it ends with the reserve, with the requester, or (after the window) with the requester.
/// @dev    The owner can do nothing with the TAC held except send it where the three moves above say; there is no sweep of it. A request names a collection that says it is an
///         ERC-721 (ERC-165) and is not already allowed in the shop; one request per collection is open at a time.
contract CollectionRequests is Ownable {
    using SafeTransferLib for address;

    enum State { None, Pending, Accepted, Declined, Reclaimed }

    /// `paid`: the fee this request paid, whatever the fee is by the time it is decided.
    struct Request {
        address requester;
        uint64 at;
        State state;
        uint128 paid;
    }

    address public immutable TAC;
    address public immutable SHOP;
    address public immutable SINK;
    /// The fee for a new request. The owner may change it, up to `MAX_FEE`; a request already made keeps what it paid.
    uint256 public fee;
    uint256 public constant MAX_FEE = 100_000e18;
    uint64 public constant REVIEW_WINDOW = 90 days;
    uint256 public constant MAX_MEMO = 512;

    mapping(address collection => Request) public requests;

    /// `memo`: whatever the requester wants the reviewer to read (a link, a contact), only ever in this event.
    event Requested(address indexed collection, address indexed requester, uint256 fee, bytes memo);
    event FeeSet(uint256 fee);
    event Accepted(address indexed collection, address indexed requester);
    event Declined(address indexed collection, address indexed requester, bool refunded);
    event Reclaimed(address indexed collection, address indexed requester);

    error BadCollection();
    error NotAnErc721();
    error AlreadyAllowed();
    error AlreadyOpen();
    error NotPending();
    error NotRequester();
    error TooSoon();
    error MemoTooLong();
    error BadFee();
    error Stray();

    constructor(address owner_, address tac, address shop, address sink, uint256 fee_) {
        if (owner_ == address(0) || tac == address(0) || shop == address(0) || sink == address(0)) revert BadCollection();
        if (fee_ == 0 || fee_ > MAX_FEE) revert BadFee();
        _initializeOwner(owner_);
        TAC = tac;
        SHOP = shop;
        SINK = sink;
        fee = fee_;
        emit FeeSet(fee_);
    }

    /// @notice Sets the fee for requests made from now on (not zero, not above `MAX_FEE`). Requests already open keep the fee they paid.
    function setFee(uint256 fee_) external onlyOwner {
        if (fee_ == 0 || fee_ > MAX_FEE) revert BadFee();
        fee = fee_;
        emit FeeSet(fee_);
    }

    // Ownable's calls are payable, and this contract has no receive: ETH sent with one would be stuck, so none is taken.
    function transferOwnership(address newOwner) public payable override {
        _noValue();
        super.transferOwnership(newOwner);
    }

    function renounceOwnership() public payable override {
        _noValue();
        super.renounceOwnership();
    }

    function requestOwnershipHandover() public payable override {
        _noValue();
        super.requestOwnershipHandover();
    }

    function cancelOwnershipHandover() public payable override {
        _noValue();
        super.cancelOwnershipHandover();
    }

    function completeOwnershipHandover(address pendingOwner) public payable override {
        _noValue();
        super.completeOwnershipHandover(pendingOwner);
    }

    function _noValue() internal view {
        if (msg.value != 0) revert Stray();
    }

    /*//////////////////////////////////////////////////////////////
                                 REQUEST
    //////////////////////////////////////////////////////////////*/

    /// @notice Asks for `collection` to be sold in the shop, paying `fee` TAC (approve this contract for it first, or use `requestWithPermit`).
    function request(address collection, bytes calldata memo) public {
        _request(collection, memo);
    }

    /// @notice The same, only while the fee is at most `maxFee`.
    function request(address collection, bytes calldata memo, uint256 maxFee) external {
        if (fee > maxFee) revert BadFee();
        _request(collection, memo);
    }

    function _request(address collection, bytes calldata memo) internal {
        if (memo.length > MAX_MEMO) revert MemoTooLong();
        _check(collection);
        uint256 f = fee;
        requests[collection] = Request({requester: msg.sender, at: uint64(block.timestamp), state: State.Pending, paid: uint128(f)});
        TAC.safeTransferFrom(msg.sender, address(this), f);
        emit Requested(collection, msg.sender, f, memo);
    }

    /// @notice The same with TAC's EIP-2612 permit for the fee signed first, so one transaction does it. A permit that has been used or front-run does not stop the request
    ///         if the approval it would have made is already there.
    function requestWithPermit(address collection, bytes calldata memo, uint256 permitDeadline, uint8 v, bytes32 r, bytes32 s) external {
        try IRequestPermit(TAC).permit(msg.sender, address(this), fee, permitDeadline, v, r, s) {} catch {}
        _request(collection, memo);
    }

    /// @dev What may be asked for: a contract that says it is an ERC-721, that the shop does not sell already (nor sells everything), with no request open for it.
    function _check(address collection) internal view {
        if (collection == address(0) || collection == address(this) || collection == TAC || collection == SHOP || collection == SINK || collection.code.length == 0) revert BadCollection();
        State st = requests[collection].state;
        if (st == State.Pending || st == State.Accepted) revert AlreadyOpen();
        if (IRequestShop(SHOP).allowed(collection) || IRequestShop(SHOP).open()) revert AlreadyAllowed();
        bool ok;
        try IRequestErc165(collection).supportsInterface(0x80ac58cd) returns (bool b) {
            ok = b;
        } catch {}
        if (!ok) revert NotAnErc721();
    }

    /*//////////////////////////////////////////////////////////////
                                 DECIDE
    //////////////////////////////////////////////////////////////*/

    /// @notice The collection will be allowed: the fee goes to the reserve. (The shop's own `allow` is a separate call by the same owner.)
    function accept(address collection) external onlyOwner {
        Request storage r = requests[collection];
        if (r.state != State.Pending) revert NotPending();
        r.state = State.Accepted;
        TAC.safeTransfer(SINK, r.paid);
        emit Accepted(collection, r.requester);
    }

    /// @notice The collection will not be: the fee goes back to the requester (`refund`), or to the reserve for a request that was not one.
    function decline(address collection, bool refund) external onlyOwner {
        Request storage r = requests[collection];
        if (r.state != State.Pending) revert NotPending();
        r.state = State.Declined;
        TAC.safeTransfer(refund ? r.requester : SINK, r.paid);
        emit Declined(collection, r.requester, refund);
    }

    /// @notice The requester takes the fee back whole once the owner has had `REVIEW_WINDOW` to decide and has not.
    function reclaim(address collection) external {
        Request storage r = requests[collection];
        if (r.state != State.Pending) revert NotPending();
        if (msg.sender != r.requester) revert NotRequester();
        if (block.timestamp < uint256(r.at) + REVIEW_WINDOW) revert TooSoon();
        r.state = State.Reclaimed;
        TAC.safeTransfer(r.requester, r.paid);
        emit Reclaimed(collection, r.requester);
    }

    /// @notice Sends any token other than TAC that reached this contract by mistake to `to`. TAC is never moved except by the three calls above.
    function rescue(address token, address to) external onlyOwner {
        if (token == TAC || to == address(0)) revert BadCollection();
        token.safeTransfer(to, token.balanceOf(address(this)));
    }
}
