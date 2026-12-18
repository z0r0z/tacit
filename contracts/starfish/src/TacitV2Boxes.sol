// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {EIP712} from "solady/utils/EIP712.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @notice A box's code: it holds what was paid to its address until the boxes contract that created it releases it. Payments may
///         arrive before it exists (to the counterfactual address) or after (`receive`).
contract TacitV2Box {
    address internal immutable BOXES;

    constructor() {
        BOXES = msg.sender;
    }

    receive() external payable {}

    /// @notice Sends `amount` of `token` (zero: ETH) to `to`; only the boxes contract that created this box may call it.
    function release(address token, address to, uint256 amount) external {
        require(msg.sender == BOXES);
        if (token == address(0)) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }
}

/// @notice The live Tacit chain (TacitBlocks, TAC only): what its exits have credited an address, which anyone may send on.
interface ILiveTacitChain {
    function TAC() external view returns (address);
    function owed(address to) external view returns (uint256);
    function withdraw(address to) external;
}

/// @title TacitV2Boxes
/// @notice Deposit boxes for TacitBlocksV2: an address per asset and owner that anything can pay with a plain transfer (an exit from
///         the live Tacit chain, a withdrawal from the v1 EVM pool or a tETH withdrawal from the confidential pool, the pay pool or
///         Tornado, an exchange withdrawal), whose owner's signature then completes it into the chain as a deposit, or sends what it
///         holds anywhere. A wallet finds its boxes from its seed alone: the owner is the Ethereum address of a key the wallet derives
///         from its seed and the box's index, and the box's address follows from the asset and the owner (`boxOf`).
///
///         Nothing about a deposit is fixed in advance: the owner signs it when the box completes, at the rate then (`Complete`,
///         EIP-712), with an optional tip for whoever completes it, and anyone may send the call. The same key signs a reclaim of the
///         box's whole balance of any token to an address it names (`Reclaim`), at any time. Each signature names the time it is good
///         until and is taken once, and one deposit (asset, shares, amount, body and refund) completes from an owner's box once,
///         whatever tip, tip address or time its signatures name. A rate that moved, a retired chain or a switched TAC therefore strands nothing: the owner signs
///         a new completion or a reclaim. A box no one signs for holds what it holds.
///
///         The live chain credits its exits to their address (`owed`), and anyone may send a credit on (`withdraw`), so a TAC box
///         first collects what the live chain owes it. tETH is the confidential pool's native-ETH asset with no token of its own: a
///         withdrawal of it pays ETH, one value unit for 1e10 wei, which is v2's unit of ETH too, so an ETH box takes it as it is.
///         No owner and no admin function.
contract TacitV2Boxes is EIP712 {
    /// @notice The two messages a box's owner signs (EIP-712, domain "TacitV2Boxes", version "1", the chain id and this contract):
    ///         a completion into the deposit `deposit(asset, shares, amount, body, refund)`, paying `tip` base units of the asset's
    ///         token to `tipTo` (zero: whoever sends the call); and a reclaim of the box's whole balance of `token` (zero: ETH) to `to`.
    bytes32 public constant COMPLETE_TYPEHASH = keccak256(
        "Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address refund,uint256 tip,address tipTo,uint64 validUntil,uint256 epoch)"
    );
    bytes32 public constant RECLAIM_TYPEHASH = keccak256("Reclaim(bytes32 asset,address token,address to,uint64 validUntil,uint256 epoch)");
    /// @notice The hash of the code every box is created with, which its CREATE2 address depends on (`boxOf`).
    bytes32 public constant BOX_CODE_HASH = keccak256(type(TacitV2Box).creationCode);
    /// @dev Half the secp256k1 group order, rounded down: no signature with a larger s is taken, so none has a second form.
    uint256 internal constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// @notice The chain every completion deposits into.
    TacitBlocksV2 public immutable CHAIN;
    /// @notice The live Tacit chain, whose exit credits a TAC box collects, and its TAC; both address(0) for none.
    ILiveTacitChain public immutable LIVE;
    address public immutable LIVE_TAC;
    uint256 internal immutable UNIT;
    /// @dev The chain's TAC (before any switch), DAI and wstETH: tokens nothing here pays.
    address internal immutable TAC;
    address internal immutable DAI;
    address internal immutable WSTETH;

    /// @notice The signatures taken, by owner and digest: each is taken once. It also marks the deposits completed, by owner and
    ///         `depositId`: each is completed once.
    mapping(address owner => mapping(bytes32 digest => bool)) public used;
    /// @notice How many completions and reclaims the box of `asset` owned by `owner` has made. Every message the owner signs names it,
    ///         so whatever leaves a box ends every signature given for that box before.
    mapping(address owner => mapping(bytes32 asset => uint256)) public epoch;

    bool private transient locked;
    /// @dev The box releasing ETH to this contract for a deposit: the only sender `receive` takes ETH from.
    address private transient releasing;

    event Revoked(address indexed owner, bytes32 indexed digest);
    event BoxCompleted(address indexed box, bytes32 indexed digest, address tipTo, uint256 tip);
    event BoxReclaimed(address indexed box, bytes32 indexed digest, address indexed token, address to, uint256 amount);

    error BadTarget();
    error NoOwner();
    error Expired();
    error Used();
    error BadSignature();
    error WrongSigner();
    error DeadEnd();
    error NotReleasing();
    error Reentered();
    error Empty();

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

    /// @notice Takes ETH only from the box releasing it here for a deposit, so a plain send to this contract by mistake is refused.
    ///         ETH forced here (a self-destruct, or a payer that force-sends when its call fails) cannot be refused: nothing here
    ///         ever pays it out, so it stays here for good.
    receive() external payable {
        if (msg.sender != releasing) revert NotReleasing();
    }

    /// @notice The box of `asset` (its 32-byte word) owned by `owner`, payable before it exists: CREATE2 by this contract with the
    ///         salt keccak256(abi.encode(asset, owner)) and BOX_CODE_HASH. A box is created on first use, so one used and emptied
    ///         still has code. Refused for no owner, whose box no signature could move.
    function boxOf(bytes32 asset, address owner) external view returns (address) {
        if (owner == address(0)) revert NoOwner();
        return _boxAt(_salt(asset, owner));
    }

    /// @notice EIP-712's domain separator: name "TacitV2Boxes", version "1", the chain id and this contract.
    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparator();
    }

    /// @notice The digest a box's owner signs to complete it into the deposit `deposit(asset, shares, amount, body, refund)`, with a
    ///         tip of `tip` base units of the asset's token to `tipTo` (zero: whoever sends the call), good until `validUntil`.
    function completeDigest(
        address owner,
        bytes32 asset,
        uint256 shares,
        uint256 amount,
        bytes32 body,
        address refund,
        uint256 tip,
        address tipTo,
        uint64 validUntil
    ) public view returns (bytes32) {
        return _hashTypedData(
            keccak256(abi.encode(COMPLETE_TYPEHASH, asset, shares, amount, body, refund, tip, tipTo, validUntil, epoch[owner][asset]))
        );
    }

    /// @notice The digest a box's owner signs to send the box's whole balance of `token` (zero: ETH) to `to`, good until `validUntil`.
    function reclaimDigest(address owner, bytes32 asset, address token, address to, uint64 validUntil) public view returns (bytes32) {
        return _hashTypedData(keccak256(abi.encode(RECLAIM_TYPEHASH, asset, token, to, validUntil, epoch[owner][asset])));
    }

    /// @notice The key in `used` of a deposit of `asset` for the spend `body` names, which a completion marks for its owner. A spend
    ///         is taken in once, so nothing else of the deposit is in it: every signature for that spend shares it, whatever refund,
    ///         amount, tip or time it names.
    function depositId(bytes32 asset, bytes32 body) public pure returns (bytes32) {
        return keccak256(abi.encode("TacitV2Boxes.deposit", asset, body));
    }

    /// @notice Anyone may send it, with the owner's signature of the completion: makes the deposit `deposit(asset, shares, amount,
    ///         body, refund)` from the box of `asset` owned by `owner` and pays `tip` base units of the asset's token from it to
    ///         `tipTo`, or to the caller when `tipTo` is zero. A TAC box first collects what the live chain's exits have credited it.
    ///         Reverts unless the box holds the amount and the tip in the token the chain takes for the asset and the chain takes the
    ///         deposit (it refuses a retired chain, a rate that has passed the deposit, and anything its rules refuse); what the box
    ///         holds above them stays for a later reclaim. `refund` gets the deposit back if no block takes it in, and may queue its
    ///         spend (`force`).
    function complete(
        bytes32 asset,
        address owner,
        uint256 shares,
        uint256 amount,
        bytes32 body,
        address refund,
        uint256 tip,
        address tipTo,
        uint64 validUntil,
        bytes calldata signature
    ) external nonReentrant {
        if (refund == address(0) || _deadEnd(refund) || (tipTo != address(0) && _deadEnd(tipTo))) revert DeadEnd();
        bytes32 digest = completeDigest(owner, asset, shares, amount, body, refund, tip, tipTo, validUntil);
        _take(owner, digest, validUntil, signature);
        ++epoch[owner][asset];
        _takeDeposit(owner, depositId(asset, body));
        bytes32 salt = _salt(asset, owner);
        address box = _boxAt(salt);
        address token = CHAIN.tokenOf(asset);
        _collect(box, token);
        _create(salt, box);
        uint256 base = amount * UNIT;
        if (token == address(0)) {
            releasing = box;
            TacitV2Box(payable(box)).release(address(0), address(this), base);
            releasing = address(0);
            CHAIN.deposit{value: base}(asset, shares, amount, body, refund);
        } else {
            TacitV2Box(payable(box)).release(token, address(this), base);
            SafeTransferLib.safeApprove(token, address(CHAIN), base);
            CHAIN.deposit(asset, shares, amount, body, refund);
        }
        address to = tipTo == address(0) ? msg.sender : tipTo;
        if (tip != 0) TacitV2Box(payable(box)).release(token, to, tip);
        emit BoxCompleted(box, digest, to, tip);
    }

    /// @notice Anyone may send it, with the owner's signature of the reclaim: the whole balance of `token` (zero: ETH) of the box of
    ///         `asset` owned by `owner` goes to `to`, with what the live chain owes the box first when `token` is the live chain's
    ///         TAC. Works for any token and at any time, so anything paid to the box by mistake comes back too. Reverts when there
    ///         is nothing of `token` to send, which takes no signature.
    function reclaim(bytes32 asset, address owner, address token, address to, uint64 validUntil, bytes calldata signature)
        external
        nonReentrant
    {
        if (to == address(0) || _deadEnd(to)) revert DeadEnd();
        bytes32 digest = reclaimDigest(owner, asset, token, to, validUntil);
        _take(owner, digest, validUntil, signature);
        ++epoch[owner][asset];
        bytes32 salt = _salt(asset, owner);
        address box = _boxAt(salt);
        _collect(box, token);
        _create(salt, box);
        uint256 amount = token == address(0) ? box.balance : SafeTransferLib.balanceOf(token, box);
        if (amount == 0) revert Empty();
        TacitV2Box(payable(box)).release(token, to, amount);
        emit BoxReclaimed(box, digest, token, to, amount);
    }

    /// @notice The caller, a box's owner, withdraws a signature it gave: the message `digest` (`completeDigest`, `reclaimDigest`)
    ///         is marked taken, so no one can send it. A signature not yet sent is otherwise good until its `validUntil`.
    function revoke(bytes32 digest) external {
        used[msg.sender][digest] = true;
        emit Revoked(msg.sender, digest);
    }

    /// @dev Takes `owner`'s signature of `digest` (r ‖ s ‖ v, 65 bytes): until `validUntil`, once, with s at most half the group
    ///      order and v 27 or 28, and only when it names `owner`, which is never no one.
    function _take(address owner, bytes32 digest, uint64 validUntil, bytes calldata signature) internal {
        if (block.timestamp > validUntil) revert Expired();
        if (used[owner][digest]) revert Used();
        if (signature.length != 65) revert BadSignature();
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_N || (v != 27 && v != 28)) revert BadSignature();
        address signer = ecrecover(digest, v, r, s);
        if (signer == address(0) || signer != owner) revert WrongSigner();
        used[owner][digest] = true;
    }

    /// @dev Marks the deposit `id` completed from `owner`'s box, which it may be once.
    function _takeDeposit(address owner, bytes32 id) internal {
        if (used[owner][id]) revert Used();
        used[owner][id] = true;
    }

    /// @dev Where nothing paid could be passed on: this contract, the chain, the live chain, and the tokens either chain holds (TAC
    ///      before and after a switch, and where the switch puts it, the live chain's TAC, DAI and wstETH). No refund, reclaim or
    ///      named tip goes to one.
    function _deadEnd(address a) internal view returns (bool) {
        return a == address(this) || a == address(CHAIN) || a == TAC || a == DAI || a == WSTETH || a == CHAIN.tacToken()
            || a == CHAIN.SWITCHED_TAC() || (address(LIVE) != address(0) && (a == address(LIVE) || a == LIVE_TAC));
    }

    /// @dev Sends on to `box` what the live chain's exits have credited it, when `token` is the live chain's TAC. A live chain that
    ///      cannot pay it now (or say what it owes) keeps the credit owed to the box, for a later completion or reclaim to collect,
    ///      and what the box already holds moves anyway: no box waits on the live chain.
    function _collect(address box, address token) internal {
        if (token == address(0) || token != LIVE_TAC) return;
        try LIVE.owed(box) returns (uint256 o) {
            if (o != 0) {
                try LIVE.withdraw(box) {} catch {}
            }
        } catch {}
    }

    function _salt(bytes32 asset, address owner) internal pure returns (bytes32) {
        return keccak256(abi.encode(asset, owner));
    }

    function _boxAt(bytes32 salt) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, BOX_CODE_HASH)))));
    }

    /// @dev Creates the box for `salt` at `box` on first use.
    function _create(bytes32 salt, address box) internal {
        if (box.code.length == 0) new TacitV2Box{salt: salt}();
    }

    function _domainNameAndVersion() internal pure override returns (string memory name, string memory version) {
        name = "TacitV2Boxes";
        version = "1";
    }
}
