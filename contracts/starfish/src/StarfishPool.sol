// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

/// @notice The hash-based proof check for the pool's one relation. Public inputs, in order: root, oldRoot, newRoot,
///         startIndex, publicAmount, extDataHash, asset, nf[2], outLeaf[2]. Each is a full 32-byte word (publicAmount is
///         `extAmount - fee` as a two's-complement word); fitting the words to the proof system's field is the verifier's
///         and the relation's job, never the pool's.
interface IStarfishVerifier {
    function verify(bytes calldata proof, bytes32[11] calldata publicInputs) external view returns (bool);
}

/// @title StarfishPool
/// @notice A single-asset shielded pool proved on the user's device: fungible notes, private transfers with change, and
///         deposit/withdraw at the boundary, all through one relation checked by a hash-based proof. It is the live pay
///         pool (TacitEvmPool) with one change: the proof is opaque bytes for a pluggable hash-based verifier, and the
///         public inputs are plain 32-byte words, so no curve or field of any proof system is fixed here.
///
///         VERIFIERS. The verifiers the pool may ever use are fixed at deployment (one to four). Governance picks which
///         one is live (`setVerifier`) and may retire one for good (`disableVerifier`); it can never point the pool at any
///         other code. With no governance address the first verifier is the only one, forever.
///
///         RETIREMENT. Governance may name a successor once (`retire`). From then on deposits are refused; withdrawals and
///         transfers stay open, so holders move to the successor by withdrawing into it (its deposit boxes take a
///         withdrawal paid to them). No owner, no pause, and nothing else is adjustable.
///
///         Notes live in an append-only tree of depth 32 whose hash the relation fixes. A transact() with at least one
///         output inserts one pair of leaves (an empty slot of a non-empty pair is a zero leaf) at the pool's current size.
///         The insertion is proven against `oldRoot`/`newRoot`, so the contract never hashes the tree; the proof must build
///         on the current head, so submit through private order flow. A transact() whose outputs are both empty inserts
///         nothing and cannot go stale. Every root the pool has held is kept with the tree size it had, so inputs can be
///         proven against a root that is no longer current.
contract StarfishPool {
    address internal immutable V0;
    address internal immutable V1;
    address internal immutable V2;
    address internal immutable V3;
    /// @notice How many verifiers the pool may ever use.
    uint256 public immutable VERIFIER_COUNT;
    /// @notice Who may pick the live verifier, retire one, and retire the pool; address(0) for none.
    address public immutable GOVERNANCE;
    /// @notice The pooled asset; address(0) is native ETH.
    address public immutable ASSET;
    /// @notice The relation's `asset` public input: keccak256(abi.encode(chainid, pool, ASSET)).
    bytes32 public immutable ASSET_ID;
    /// @notice The root of the empty tree under the relation's hash, the pool's first head.
    bytes32 public immutable EMPTY_ROOT;

    uint256 internal constant VALUE_MAX = 1 << 120; // the relation's value range

    /// @notice The current Merkle root.
    bytes32 public root;
    /// Tree size + 1 when each root was the head, 0 for a root the pool never held. The head's entry is the pool's size.
    mapping(bytes32 => uint256) internal _sizeOf;
    /// @notice Whether a nullifier has been spent.
    mapping(bytes32 => bool) public nullified;
    /// @notice Index of the live verifier.
    uint8 public active;
    /// @notice Bit i set: verifier i is retired for good.
    uint8 public disabled;
    /// @notice The successor this pool was retired to; address(0) while deposits are open.
    address public successor;

    /// @notice One transact(). `firstIndex` is the tree position of `outLeaf0` (`outLeaf1` follows it); when both leaves
    ///         are zero nothing was inserted and `newRoot` is the unchanged head.
    event Transact(
        bytes32 indexed nf0,
        bytes32 indexed nf1,
        bytes32 outLeaf0,
        bytes32 outLeaf1,
        uint256 firstIndex,
        bytes32 newRoot,
        address recipient,
        int256 extAmount,
        address relayer,
        uint256 fee,
        bytes memo0,
        bytes memo1
    );

    event VerifierSet(uint8 indexed index, address verifier);
    event VerifierDisabled(uint8 indexed index, address verifier);
    event Retired(address indexed successor);

    error ZeroAddress();
    error NotGovernance();
    error BadVerifierIndex();
    error BadVerifierSet();
    error Retired_();
    error ZeroRoot();
    error NotAContract();
    error WrongAsset();
    error StaleRoot();
    error UnknownMembershipRoot();
    error WrongInsertionIndex();
    error PoolFull();
    error AlreadyNullified();
    error BadProof();
    error ValueOutOfRange();
    error EthValueMismatch();
    error EthNotAccepted();
    error FeeOnTransferAsset();

    constructor(address[] memory verifiers_, address governance_, address asset_, bytes32 emptyRoot_) {
        uint256 n = verifiers_.length;
        if (n == 0 || n > 4) revert BadVerifierSet();
        for (uint256 i; i < n; ++i) {
            if (verifiers_[i] == address(0)) revert ZeroAddress();
            if (verifiers_[i].code.length == 0) revert NotAContract();
        }
        if (asset_ != address(0) && asset_.code.length == 0) revert NotAContract();
        if (emptyRoot_ == bytes32(0)) revert ZeroRoot();
        V0 = verifiers_[0];
        V1 = n > 1 ? verifiers_[1] : address(0);
        V2 = n > 2 ? verifiers_[2] : address(0);
        V3 = n > 3 ? verifiers_[3] : address(0);
        VERIFIER_COUNT = n;
        GOVERNANCE = governance_;
        ASSET = asset_;
        ASSET_ID = keccak256(abi.encode(block.chainid, address(this), asset_));
        EMPTY_ROOT = emptyRoot_;
        root = emptyRoot_;
        _sizeOf[emptyRoot_] = 1;
    }

    // ──────────────────── verifiers and retirement ────────────────────

    /// @notice Verifier `i` of the fixed set.
    function verifierAt(uint256 i) public view returns (address) {
        if (i >= VERIFIER_COUNT) revert BadVerifierIndex();
        return i == 0 ? V0 : i == 1 ? V1 : i == 2 ? V2 : V3;
    }

    /// @notice The live verifier.
    function verifier() public view returns (address) {
        return verifierAt(active);
    }

    /// @notice Governance: make verifier `i` of the fixed set the live one. It must not be retired.
    function setVerifier(uint8 i) external {
        if (msg.sender != GOVERNANCE || GOVERNANCE == address(0)) revert NotGovernance();
        if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0) revert BadVerifierIndex();
        active = i;
        emit VerifierSet(i, verifierAt(i));
    }

    /// @notice Governance: retire verifier `i` for good. The live one cannot be retired; switch away from it first.
    function disableVerifier(uint8 i) external {
        if (msg.sender != GOVERNANCE || GOVERNANCE == address(0)) revert NotGovernance();
        if (i >= VERIFIER_COUNT || i == active) revert BadVerifierIndex();
        disabled |= uint8(1 << i);
        emit VerifierDisabled(i, verifierAt(i));
    }

    /// @notice Governance, once: name the successor and stop taking deposits. Withdrawals and transfers stay open.
    function retire(address next) external {
        if (msg.sender != GOVERNANCE || GOVERNANCE == address(0)) revert NotGovernance();
        if (successor != address(0)) revert Retired_();
        if (next.code.length == 0) revert NotAContract();
        successor = next;
        emit Retired(next);
    }

    /// @notice The pool's leaf count (always even): where the next insertion starts.
    function nextIndex() public view returns (uint256) {
        return _sizeOf[root] - 1;
    }

    /// @notice The current root and leaf count: what an inserting proof is built against (`oldRoot`, `startIndex`).
    function head() external view returns (bytes32, uint256) {
        return (root, nextIndex());
    }

    /// @notice Whether `r` has ever been the pool's root: the roots a `root` public input may name.
    function everKnownRoot(bytes32 r) external view returns (bool) {
        return _sizeOf[r] != 0;
    }

    /// @notice The leaf count when `r` was the head; reverts for a root the pool never held.
    function rootSize(bytes32 r) external view returns (uint256) {
        uint256 s = _sizeOf[r];
        if (s == 0) revert UnknownMembershipRoot();
        return s - 1;
    }

    /// @notice `nullified` for each of `nfs`.
    function isSpent(bytes32[] calldata nfs) external view returns (bool[] memory spent) {
        spent = new bool[](nfs.length);
        for (uint256 i; i < nfs.length; ++i) {
            spent[i] = nullified[nfs[i]];
        }
    }

    /// @notice Deposit, private transfer and withdraw in one relation. `extAmount > 0` pulls that much ASSET from
    ///         msg.sender (for ETH, msg.value must equal it); `extAmount < 0` pays `-extAmount` to `recipient`;
    ///         `extAmount == 0` is an in-pool transfer. A non-zero `fee` is paid to `relayer` from the pool in the same
    ///         call, whatever the sign of `extAmount`. `recipient`, `extAmount`, `relayer`, `fee` and both memos are bound
    ///         by `extDataHash`, which the pool recomputes, so none can be changed after the owner proves.
    function transact(
        bytes calldata proof,
        bytes32[11] calldata publicInputs,
        address recipient,
        int256 extAmount,
        address relayer,
        uint256 fee,
        bytes calldata memo0,
        bytes calldata memo1
    ) external payable {
        if (publicInputs[6] != ASSET_ID) revert WrongAsset();
        bool inserts = publicInputs[9] != 0 || publicInputs[10] != 0;
        bytes32 head_ = root;
        uint256 firstIndex = _sizeOf[head_] - 1;
        if (inserts) {
            if (publicInputs[1] != head_) revert StaleRoot();
            if (uint256(publicInputs[3]) != firstIndex) revert WrongInsertionIndex();
            if (firstIndex + 2 > (1 << 32)) revert PoolFull();
        }
        if (_sizeOf[publicInputs[0]] == 0) revert UnknownMembershipRoot();
        if (extAmount <= -int256(VALUE_MAX) || extAmount >= int256(VALUE_MAX)) revert ValueOutOfRange();
        if (fee >= VALUE_MAX) revert ValueOutOfRange();
        if (fee != 0 && relayer == address(0)) revert ZeroAddress();
        if (extAmount < 0 && recipient == address(0)) revert ZeroAddress();
        if (extAmount > 0 && successor != address(0)) revert Retired_();

        bytes32 nf0 = publicInputs[7];
        bytes32 nf1 = publicInputs[8];
        if (nf0 != bytes32(0) && nullified[nf0]) revert AlreadyNullified();
        if (nf1 != bytes32(0) && nf1 == nf0) revert AlreadyNullified();
        if (nf1 != bytes32(0) && nullified[nf1]) revert AlreadyNullified();

        bytes32 wantExtHash = keccak256(
            abi.encode(block.chainid, address(this), recipient, extAmount, relayer, fee, keccak256(memo0), keccak256(memo1))
        );
        if (publicInputs[5] != wantExtHash) revert BadProof();
        // |extAmount| and fee are below 2^120, so the difference cannot overflow
        if (publicInputs[4] != bytes32(uint256(extAmount - int256(fee)))) revert BadProof();

        if (!IStarfishVerifier(verifier()).verify(proof, publicInputs)) revert BadProof();

        if (nf0 != bytes32(0)) nullified[nf0] = true;
        if (nf1 != bytes32(0)) nullified[nf1] = true;
        bytes32 newRoot = head_;
        if (inserts) {
            newRoot = publicInputs[2];
            root = newRoot;
            _sizeOf[newRoot] = firstIndex + 3;
        }

        _settle(recipient, extAmount, relayer, fee);

        emit Transact(nf0, nf1, publicInputs[9], publicInputs[10], firstIndex, newRoot, recipient, extAmount, relayer, fee, memo0, memo1);
    }

    function _settle(address recipient, int256 extAmount, address relayer, uint256 fee) internal {
        if (ASSET == address(0)) {
            uint256 inflow = extAmount > 0 ? uint256(extAmount) : 0;
            if (msg.value != inflow) revert EthValueMismatch();
            if (extAmount < 0) SafeTransferLib.forceSafeTransferETH(recipient, uint256(-extAmount));
            if (fee != 0) SafeTransferLib.forceSafeTransferETH(relayer, fee);
        } else {
            if (msg.value != 0) revert EthNotAccepted();
            if (extAmount > 0) {
                uint256 amount = uint256(extAmount);
                uint256 before = SafeTransferLib.balanceOf(ASSET, address(this));
                SafeTransferLib.safeTransferFrom(ASSET, msg.sender, address(this), amount);
                if (SafeTransferLib.balanceOf(ASSET, address(this)) - before != amount) revert FeeOnTransferAsset();
            } else if (extAmount < 0) {
                SafeTransferLib.safeTransfer(ASSET, recipient, uint256(-extAmount));
            }
            if (fee != 0) SafeTransferLib.safeTransfer(ASSET, relayer, fee);
        }
    }
}
