// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ERC20} from "solady/tokens/ERC20.sol";

/// @notice The TAC that replaces TAC in this chain after `TacitBlocksV2.switchTac`: its whole supply, the old TAC the chain held at
///         the switch, is minted once to the chain, and nothing can mint more.
contract SwitchedTac is ERC20 {
    constructor(uint256 supply) {
        _mint(msg.sender, supply);
    }

    function name() public pure override returns (string memory) {
        return "TAC";
    }

    function symbol() public pure override returns (string memory) {
        return "TAC";
    }
}

/// @notice One block proof check by one verifier of the fixed set: true only for a valid proof of `publicValues` under the
///         block program that verifier is built for (each verifier pins its own program).
interface IBlockVerifier {
    function verify(bytes calldata publicValues, bytes calldata proof) external view returns (bool);
}

/// Whose turn it is to land (TacitSeats); zero means no one leads now.
interface ITurns {
    function turn() external returns (address);
}

/// @title TacitBlocksV2
/// @notice The staging ground as one chain: private ETH and TAC notes, spends within the chain, and exits. It is the live
///         TacitBlocks with these changes (docs/TACITBLOCKS-V2.md): a fixed set of block verifiers that must all accept a block
///         (two at launch, one hash-based and one the live SP1 path, so a forged block needs both broken), with one-way, delayed
///         drops; two assets, ETH (1) and TAC (2): TAC keeps its share pool, ETH is a plain value that gives the holders nothing (an ETH spend may pay whoever lands its block a fee); deposits named
///         by their spend's body hash, so nothing here is tied to BN254; deposits that name who gets a reclaim; an optional cap on
///         what the contract holds of each asset; and no hops, locks, TAC inbox, moves to a successor or blobs. The block program
///         is `contracts/starfish/block` (tacit-block-v2), the spend relation `contracts/starfish/spend`.
///
///         Governance (the ops multisig) may only: switch TAC once, at once (`switchTac`: if the bridge that mints TAC on
///         Ethereum is ever exploited, the chain moves to a new TAC backed 1:1 by the old TAC it holds, which stays locked, so TAC
///         that entered before the switch keeps its value and forged TAC cannot come in after it); schedule the drop of a verifier, which takes effect DROP_DELAY later so anyone
///         who disagrees can leave first, and drops the first verifier only while no block has landed for STUCK_AFTER (so a
///         verifier that refuses every block cannot freeze funds, and the hash-based leg cannot be dropped while it works); and
///         retire the chain to a successor once (deposits stop; blocks and exits go on). It can never add a verifier, move funds
///         or change what a block may do.
contract TacitBlocksV2 {
    bytes internal constant LIST_DOMAIN = "tacit-v2-list";
    bytes internal constant MEMO_DOMAIN = "tacit-v2-memo";
    bytes internal constant STATE_DOMAIN = "tacit-v2-state";
    bytes internal constant CHAIN_DOMAIN = "tacit-v2-chain";
    bytes internal constant QUEUE_DOMAIN = "tacit-v2-queue";

    uint256 internal constant NOTE_TREE_DEPTH = 32;
    uint256 internal constant RECENT = 32;
    uint256 internal constant PUBLIC_WORDS = 14;
    uint256 internal constant DEPOSIT_LEN = 128; // asset ‖ shares ‖ body ‖ amount
    uint256 internal constant EXIT_LEN = 96; // asset ‖ amount ‖ address
    uint256 internal constant VIRTUAL = 1e8;
    uint256 internal constant FORCED_HEADER = 32 + 32 + 1; // anchor ‖ asset ‖ flags
    uint256 internal constant FORCED_DEPOSIT = 8 + 8 + 32; // shares ‖ amount ‖ body
    /// @dev The nullifier tree before any spend (the block program's `nf_genesis_root`, the live chain's too).
    bytes32 internal constant NF_GENESIS_ROOT = 0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c;

    /// @notice The two assets, as the block program names them.
    bytes32 public constant ETH_ASSET = bytes32(uint256(1));
    bytes32 public constant TAC_ASSET = bytes32(uint256(2));
    /// @notice One value unit of ETH or TAC: 1e10 base units (1e-8 of a token with 18 decimals).
    uint256 public constant UNIT = 1e10;
    /// @notice How long after the time a block names it may land.
    uint256 public constant TIME_WINDOW = 1 hours;
    uint256 public constant MEMO_LEN = 1152;
    uint256 public constant RECLAIM_AFTER = 7 days;
    uint256 public constant MAX_WINDOW = 1 days;
    uint256 public constant MAX_FORCED = 16;
    uint256 public constant MIN_FORCE_DELAY = 10 minutes;
    uint256 public constant MAX_FORCE_DELAY = 1 days;
    /// @notice A forced spend's size limit: one ordinary transaction.
    uint256 public constant MAX_FORCED_LEN = 1 << 17;
    /// @notice How long a scheduled verifier drop waits, and how long the chain must have been stuck to drop the first verifier.
    uint256 public constant DROP_DELAY = 7 days;
    uint256 public constant STUCK_AFTER = 7 days;

    address internal immutable V0;
    address internal immutable V1;
    address internal immutable V2;
    address internal immutable V3;
    /// @notice How many verifiers the chain started with; every one not dropped must accept a block.
    uint256 public immutable VERIFIER_COUNT;
    /// @notice The ops multisig; address(0) for none.
    address public immutable GOVERNANCE;
    /// @notice The spend relation's id, which the block program commits to (public word 9).
    bytes32 public immutable SPEND_VK;
    ITurns public immutable TURNS;
    uint256 public immutable WINDOW;
    uint256 public immutable FORCE_DELAY;
    bytes32 public immutable CHAIN;
    /// @notice The TAC the chain started with.
    address public immutable TAC;
    /// @notice The most base units of ETH and of TAC the chain may answer for after a deposit: its notes and its pending deposits
    ///         (type(uint256).max for no cap; within u64 value units always, the block program's counts).
    uint256 public immutable ETH_CAP;
    uint256 public immutable TAC_CAP;

    bytes32 public state;
    bytes32 public noteRoot;
    uint64 public height;
    uint64 public lastLanded;
    uint64 public queued;
    uint64 public queueDone;
    mapping(bytes32 => bool) public knownRoot;

    /// A deposit waiting for its spend: who gets it back on a reclaim, when it was made, and the queue entry (+1) that takes it.
    struct Pending {
        address refund;
        uint40 madeAt;
        uint56 forced;
    }

    mapping(bytes32 => Pending) public pending;
    mapping(uint256 => bytes32) public queueHash;
    mapping(uint256 => uint256) public queuedAt;
    /// @notice What exits have credited, by asset and address, in base units; `withdraw` pays it out.
    mapping(bytes32 => mapping(address => uint256)) public owed;
    /// @notice Value units each asset's notes are worth (TAC: the share pool's worth).
    mapping(bytes32 => uint256) public inChain;
    /// @notice Value units of each asset in deposits no block has taken in yet.
    mapping(bytes32 => uint256) public pendingIn;
    uint64 public pool;
    uint64 public shares;
    /// @notice Bit i set: verifier i is dropped for good.
    uint8 public disabled;
    /// @notice A scheduled drop: the verifier's index + 1 (0 for none), and when it may take effect.
    uint8 public dropping;
    uint64 public dropAt;
    /// @notice The successor this chain was retired to; address(0) while deposits are open.
    address public successor;
    /// @notice The TAC the chain takes and pays: `TAC` until `switchTac`, then the `SwitchedTac` it made.
    address public tacToken;

    bool private transient locked;

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from);
    event Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by);
    event Withdrawn(bytes32 indexed asset, address indexed to, uint256 amount);
    event Reclaimed(bytes32 indexed asset, address indexed to, uint256 amount);
    event Forced(uint256 indexed index, address indexed by, bytes payload);
    event DropScheduled(uint8 indexed index, uint256 at);
    event DropCancelled(uint8 indexed index);
    event VerifierDropped(uint8 indexed index, address verifier);
    event Retired(address indexed successor);
    event TacSwitched(address indexed token, uint256 supply);

    error Reentered();
    error BadVerifierSet();
    error BadVerifierIndex();
    error BadTurns();
    error BadWindow();
    error BadToken();
    error BadRoot();
    error BadAsset(bytes32 asset);
    error BadValue();
    error OverCap();
    error DepositPending();
    error NotPending();
    error TooSoon();
    error NotStuck();
    error NotYourTurn();
    error BadPublicValues();
    error BadProof(uint256 verifier);
    error NotOnTop();
    error WrongRelation();
    error BadList(uint8 list);
    error UnknownAnchor(bytes32 anchor);
    error NoSuchDeposit(uint256 deposit);
    error BadAddress(uint256 entry);
    error BadForceDelay();
    error BadPayload();
    error NotDepositor();
    error DepositQueued();
    error BadQueue();
    error QueueOverdue();
    error BadTime();
    error Insolvent();
    error NotGovernance();
    error Retired_();
    error Switched();

    /// @notice The lists a block publishes, in the block program's committed order: the new notes' leaves (32 bytes each) and
    ///         their memos (MEMO_LEN bytes each), nullifiers, anchors, deposits (128 bytes each) and exits (96).
    struct Lists {
        bytes leaves;
        bytes memos;
        bytes32[] nullifiers;
        bytes32[] anchors;
        bytes deposits;
        bytes exits;
    }

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    modifier onlyGovernance() {
        if (msg.sender != GOVERNANCE || GOVERNANCE == address(0)) revert NotGovernance();
        _;
    }

    /// @param verifiers_ The fixed verifier set (one to four), the hash-based leg first.
    /// @param emptyNoteRoot The empty note tree's root under the relation's hash, which the block program's genesis state uses.
    /// @param ethCap, tacCap The most base units of each asset the contract may hold after a deposit.
    constructor(
        address[] memory verifiers_,
        address governance,
        bytes32 spendVk,
        ITurns turns,
        uint256 window,
        uint256 forceDelay,
        address tac,
        bytes32 emptyNoteRoot,
        uint256 ethCap,
        uint256 tacCap
    ) {
        uint256 n = verifiers_.length;
        if (n == 0 || n > 4) revert BadVerifierSet();
        for (uint256 i; i < n; ++i) {
            if (verifiers_[i].code.length == 0) revert BadVerifierSet();
            for (uint256 j; j < i; ++j) {
                if (verifiers_[j] == verifiers_[i]) revert BadVerifierSet();
            }
        }
        if (address(turns).code.length == 0) revert BadTurns();
        if (window > MAX_WINDOW) revert BadWindow();
        if (forceDelay < MIN_FORCE_DELAY || forceDelay > MAX_FORCE_DELAY) revert BadForceDelay();
        if (tac.code.length == 0) revert BadToken();
        if (emptyNoteRoot == bytes32(0)) revert BadRoot();
        V0 = verifiers_[0];
        V1 = n > 1 ? verifiers_[1] : address(0);
        V2 = n > 2 ? verifiers_[2] : address(0);
        V3 = n > 3 ? verifiers_[3] : address(0);
        VERIFIER_COUNT = n;
        GOVERNANCE = governance;
        SPEND_VK = spendVk;
        TURNS = turns;
        WINDOW = window;
        FORCE_DELAY = forceDelay;
        TAC = tac;
        tacToken = tac;
        ETH_CAP = ethCap;
        TAC_CAP = tacCap;
        bytes32 chain = sha256(abi.encodePacked(CHAIN_DOMAIN, block.chainid, address(this)));
        CHAIN = chain;
        // the block program's genesis state digest: the empty note tree, the nullifier tree holding its head record, the
        // recent roots with the empty root newest, the binding, the queue's start, and an empty share pool
        state = sha256(
            abi.encodePacked(
                STATE_DOMAIN,
                emptyNoteRoot,
                uint64(0),
                new bytes(32 * NOTE_TREE_DEPTH),
                NF_GENESIS_ROOT,
                uint64(1),
                new bytes(32 * (RECENT - 1)),
                emptyNoteRoot,
                chain,
                uint64(0),
                bytes32(0),
                uint64(0),
                uint64(0)
            )
        );
        noteRoot = emptyNoteRoot;
        lastLanded = uint64(block.timestamp);
    }

    // ──────────────────── verifiers and governance ────────────────────

    /// @notice Verifier `i` of the fixed set.
    function verifierAt(uint256 i) public view returns (address) {
        if (i >= VERIFIER_COUNT) revert BadVerifierIndex();
        return i == 0 ? V0 : i == 1 ? V1 : i == 2 ? V2 : V3;
    }

    function _enabledCount() internal view returns (uint256 n) {
        for (uint256 i; i < VERIFIER_COUNT; ++i) {
            if (disabled & (1 << i) == 0) ++n;
        }
    }

    /// @notice Governance: schedule dropping verifier `i`, DROP_DELAY from now (replacing any drop not yet made).
    function scheduleDrop(uint8 i) external onlyGovernance {
        if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0) revert BadVerifierIndex();
        if (_enabledCount() < 2) revert BadVerifierSet();
        dropping = i + 1;
        dropAt = uint64(block.timestamp + DROP_DELAY);
        emit DropScheduled(i, dropAt);
    }

    /// @notice Governance: cancel a scheduled drop.
    function cancelDrop() external onlyGovernance {
        _cancelDrop();
    }

    function _cancelDrop() internal {
        uint8 d = dropping;
        if (d == 0) return;
        dropping = 0;
        dropAt = 0;
        emit DropCancelled(d - 1);
    }

    /// @notice Makes a scheduled drop once its time has come; anyone may call it. The first verifier drops only while no block
    ///         has landed for STUCK_AFTER, and one verifier always stays. A block landing cancels a scheduled drop of the first
    ///         verifier (the chain is not stuck), so dropping it always takes a fresh schedule while it is.
    function drop() external {
        uint8 d = dropping;
        if (d == 0 || block.timestamp < dropAt) revert TooSoon();
        uint8 i = d - 1;
        if (_enabledCount() < 2) revert BadVerifierSet();
        if (i == 0 && block.timestamp < uint256(lastLanded) + STUCK_AFTER) revert NotStuck();
        disabled |= uint8(1 << i);
        dropping = 0;
        dropAt = 0;
        emit VerifierDropped(i, verifierAt(i));
    }

    /// @notice Governance, once: name the successor and stop taking deposits. Blocks and exits go on.
    function retire(address next) external onlyGovernance {
        if (successor != address(0)) revert Retired_();
        if (next.code.length == 0) revert BadAddress(0);
        successor = next;
        emit Retired(next);
    }

    /// @notice Governance, once, at once: replace TAC in this chain. A new TAC is made with a supply equal to all the old TAC
    ///         the chain holds (notes, credits and pending deposits), minted to the chain; from then on every TAC deposit, exit,
    ///         credit and reclaim is in the new TAC, and the old TAC stays here for good. Nothing else changes: notes keep their
    ///         shares and the pool its count. Send it to builders privately: a deposit of forged TAC placed just ahead of it would
    ///         be switched too.
    function switchTac() external onlyGovernance nonReentrant {
        if (tacToken != TAC) revert Switched();
        uint256 supply = SafeTransferLib.balanceOf(TAC, address(this));
        address token = address(new SwitchedTac(supply));
        tacToken = token;
        emit TacSwitched(token, supply);
    }

    // ──────────────────── deposits ────────────────────

    /// @notice Deposits `amount` value units of `asset` for the spend that takes it in: the spend whose deposit record is
    ///         (asset, shareCount, body, amount): `body` names that one spend. TAC buys `shareCount` shares at the chain's rate;
    ///         ETH names no shares. ETH comes as msg.value; TAC is pulled from the caller (approved here). `refund` gets it back
    ///         if no block takes it in within RECLAIM_AFTER, so a deposit box or an exit escrow can deposit for someone.
    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external payable nonReentrant {
        if (successor != address(0)) revert Retired_();
        if (refund == address(0)) revert BadAddress(0);
        bytes32 key = _depositKey(asset, shareCount, amount, body);
        if (pending[key].refund != address(0)) revert DepositPending();
        // TAC buys its shares at today's rate (a deposit stale when made could hold the cap and leave at will)
        if (asset == TAC_ASSET && _stale(shareCount, amount)) revert BadValue();
        // what the chain answers for in the asset stays within u64 value units (the block program's pool, shares and notes) and
        // within the asset's cap
        uint256 accounted = inChain[asset] + pendingIn[asset] + amount;
        if (accounted > type(uint64).max || accounted * UNIT > (asset == ETH_ASSET ? ETH_CAP : TAC_CAP)) revert OverCap();
        uint256 base = amount * UNIT;
        if (asset == ETH_ASSET) {
            if (msg.value != base) revert BadValue();
        } else {
            if (msg.value != 0) revert BadValue();
            address token = tacToken;
            uint256 before = SafeTransferLib.balanceOf(token, address(this));
            SafeTransferLib.safeTransferFrom(token, msg.sender, address(this), base);
            if (SafeTransferLib.balanceOf(token, address(this)) - before != base) revert BadValue();
        }
        pendingIn[asset] = pendingIn[asset] + amount;
        pending[key] = Pending(refund, uint40(block.timestamp), 0);
        emit Deposited(asset, shareCount, amount, body, refund, msg.sender);
    }

    /// @notice Sends a deposit no block has taken in within RECLAIM_AFTER back to its refund address, unless an entry its
    ///         depositor queued to take it in is still ahead of the chain. Anyone may call it. A TAC deposit whose amount no
    ///         longer buys its shares at the chain's rate goes back at once.
    function reclaim(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body) external nonReentrant {
        bytes32 key = keccak256(abi.encode(asset, shareCount, body, amount));
        Pending memory p = pending[key];
        if (p.refund == address(0)) revert NotPending();
        bool stale = asset == TAC_ASSET && _stale(shareCount, amount);
        if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale) revert TooSoon();
        if (p.forced > queueDone) revert DepositQueued();
        delete pending[key];
        pendingIn[asset] -= amount;
        _pay(asset, p.refund, amount * UNIT);
        emit Reclaimed(asset, p.refund, amount);
    }

    /// @dev Whether `amount` units no longer buy `shareCount` TAC shares at the rate the last block left.
    function _stale(uint256 shareCount, uint256 amount) internal view returns (bool) {
        return amount * (uint256(shares) + VIRTUAL) < shareCount * (uint256(pool) + VIRTUAL);
    }

    /// @dev A deposit's key: keccak256 of the record the block program publishes for it (asset ‖ shares ‖ body ‖ amount),
    ///      checked to be one a spend could take in.
    function _depositKey(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body) internal pure returns (bytes32) {
        if (asset != ETH_ASSET && asset != TAC_ASSET) revert BadAsset(asset);
        if (amount == 0 || amount > type(uint64).max || shareCount > type(uint64).max) revert BadValue();
        if ((asset == TAC_ASSET) != (shareCount != 0)) revert BadValue(); // only TAC buys shares
        return keccak256(abi.encode(asset, shareCount, body, amount));
    }

    // ──────────────────── the forced-spend queue ────────────────────

    /// @notice Posts a spend to the queue every block takes in order. Its header is what the contract checks, ahead of the
    ///         opaque rest (the proof, memos, body and openings): anchor root ‖ asset ‖ flags (bit 0: it takes a deposit in,
    ///         bit 1: it exits) ‖ for a deposit, shares (8) ‖ amount (8) ‖ body. The block program takes a spend whose proof
    ///         verifies and whose header matches it, and passes over anything else, so no entry can make a block unlandable.
    ///         Only a deposit's refund address may queue the spend that takes it in.
    function force(bytes calldata payload) external nonReentrant {
        if (payload.length < FORCED_HEADER || payload.length > MAX_FORCED_LEN) revert BadPayload();
        bytes32 anchor = bytes32(payload[0:32]);
        if (anchor != bytes32(0) && !knownRoot[anchor]) revert UnknownAnchor(anchor);
        bytes32 asset = bytes32(payload[32:64]);
        uint8 flags = uint8(payload[64]);
        if (flags & ~uint8(3) != 0) revert BadPayload();
        if (flags & 2 != 0 && asset != ETH_ASSET && asset != TAC_ASSET) revert BadAsset(asset);
        uint256 i = queued;
        if (flags & 1 != 0) {
            if (payload.length < FORCED_HEADER + FORCED_DEPOSIT) revert BadPayload();
            uint256 off = FORCED_HEADER;
            uint256 shareCount = uint64(bytes8(payload[off:off + 8]));
            uint256 amount = uint64(bytes8(payload[off + 8:off + 16]));
            bytes32 body = bytes32(payload[off + 16:off + 48]);
            Pending storage p = pending[keccak256(abi.encode(asset, shareCount, body, amount))];
            if (p.refund != msg.sender) revert NotDepositor();
            if (p.forced > queueDone) revert DepositQueued();
            p.forced = uint56(i + 1);
        }
        queueHash[i + 1] = sha256(abi.encodePacked(QUEUE_DOMAIN, queueHash[i], sha256(payload)));
        queuedAt[i] = block.timestamp;
        queued = uint64(i + 1);
        emit Forced(i, msg.sender, payload);
    }

    /// @notice Whether a queued entry has waited FORCE_DELAY + WINDOW: then anyone may land a block that reaches it.
    function backlogged() public view returns (bool) {
        return queueDone < queued && block.timestamp >= queuedAt[queueDone] + FORCE_DELAY + WINDOW;
    }

    // ──────────────────── landing ────────────────────

    /// @notice Lands a block: `publicValues` (14 words), one proof per verifier of the set (`proofs[i]` for verifier i; a dropped
    ///         verifier's is ignored), and the lists it publishes. The ETH the block's spends pay as fees is owed to the address the
    ///         block names beside its time (word 12), or to the caller where it names none.
    function land(bytes calldata publicValues, bytes[] calldata proofs, Lists calldata lists) external nonReentrant {
        if (block.timestamp < uint256(lastLanded) + WINDOW && !backlogged()) {
            address lead = TURNS.turn();
            if (lead != address(0) && msg.sender != lead) revert NotYourTurn();
        }
        if (publicValues.length != 32 * PUBLIC_WORDS) revert BadPublicValues();
        if (proofs.length != VERIFIER_COUNT) revert BadProof(proofs.length);
        bytes32[14] memory w = abi.decode(publicValues, (bytes32[14]));
        if (w[0] != state || w[2] != noteRoot) revert NotOnTop();
        // word 12: 4 zero bytes, who the fees are owed to, the block's time
        uint256 w12 = uint256(w[12]);
        uint256 t = uint64(w12);
        if (w12 >> 224 != 0 || block.timestamp < t || block.timestamp > t + TIME_WINDOW) revert BadTime();
        if (w[9] != SPEND_VK) revert WrongRelation();
        uint256 done = uint256(w[10]);
        if (done < queueDone || done > queued || w[11] != queueHash[done]) revert BadQueue();
        // an entry is overdue by the block's own time, so one posted while a block is proven cannot make it late
        if (done < queued && t >= queuedAt[done] + FORCE_DELAY && done - queueDone < MAX_FORCED) revert QueueOverdue();
        // the proofs last: a block that cannot land on these grounds costs no verification
        for (uint256 i; i < VERIFIER_COUNT; ++i) {
            if (disabled & (1 << i) != 0) continue;
            if (!IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i])) revert BadProof(i);
        }

        _checkOutputs(lists.leaves, lists.memos, w[4]);
        if (_listHash(2, lists.nullifiers.length, abi.encodePacked(lists.nullifiers)) != w[5]) revert BadList(2);
        if (_listHash(3, lists.anchors.length, abi.encodePacked(lists.anchors)) != w[6]) revert BadList(3);
        for (uint256 i; i < lists.anchors.length; ++i) {
            if (!knownRoot[lists.anchors[i]]) revert UnknownAnchor(lists.anchors[i]);
        }

        bytes calldata deposits = lists.deposits;
        if (deposits.length % DEPOSIT_LEN != 0) revert BadList(4);
        uint256 nDeposits = deposits.length / DEPOSIT_LEN;
        if (_listHash(4, nDeposits, deposits) != w[7]) revert BadList(4);
        for (uint256 i; i < nDeposits; ++i) {
            bytes calldata d = deposits[DEPOSIT_LEN * i:DEPOSIT_LEN * (i + 1)];
            bytes32 key = keccak256(d);
            if (pending[key].refund == address(0)) revert NoSuchDeposit(i);
            delete pending[key];
            uint256 amount = uint256(bytes32(d[96:128]));
            pendingIn[bytes32(d[0:32])] -= amount;
            inChain[bytes32(d[0:32])] += amount;
        }

        bytes calldata exits = lists.exits;
        if (exits.length % EXIT_LEN != 0) revert BadList(5);
        uint256 nExits = exits.length / EXIT_LEN;
        if (_listHash(5, nExits, exits) != w[8]) revert BadList(5);
        for (uint256 i; i < nExits; ++i) {
            bytes32 asset = bytes32(exits[EXIT_LEN * i:EXIT_LEN * i + 32]);
            if (asset != ETH_ASSET && asset != TAC_ASSET) revert BadAsset(asset);
            uint256 out = uint256(bytes32(exits[EXIT_LEN * i + 32:EXIT_LEN * i + 64]));
            uint256 to = uint256(bytes32(exits[EXIT_LEN * i + 64:EXIT_LEN * (i + 1)]));
            if (to >> 160 != 0 || to == 0) revert BadAddress(i);
            if (out > inChain[asset]) revert Insolvent();
            inChain[asset] -= out;
            owed[asset][address(uint160(to))] += out * UNIT;
        }

        // word 13: the ETH the block's spends pay as fees, then TAC's pool and shares. TAC: the program's pool (the TAC behind the
        // notes, by its count) is what this contract holds for them, by its own
        uint256 values = uint256(w[13]);
        uint256 ethFees = uint64(values >> 128);
        pool = uint64(values >> 64);
        shares = uint64(values);
        if (values >> 192 != 0 || pool != inChain[TAC_ASSET] || ethFees > inChain[ETH_ASSET]) revert Insolvent();
        if (ethFees != 0) {
            address feeTo = address(uint160(w12 >> 64));
            inChain[ETH_ASSET] -= ethFees;
            owed[ETH_ASSET][feeTo == address(0) ? msg.sender : feeTo] += ethFees * UNIT;
        }
        // a block landed: the chain is not stuck, so a scheduled drop of the first verifier lapses
        if (dropping == 1) _cancelDrop();

        state = w[1];
        noteRoot = w[3];
        knownRoot[w[3]] = true;
        queueDone = uint64(done);
        uint64 h = height + 1;
        height = h;
        lastLanded = uint64(block.timestamp);
        emit Landed(h, w[1], w[3], msg.sender);
    }

    /// @notice Pays `to` what exits have credited it in `asset`. Anyone may call it.
    function withdraw(bytes32 asset, address to) external nonReentrant {
        if (asset != ETH_ASSET && asset != TAC_ASSET) revert BadAsset(asset);
        if (to == address(this)) revert BadAddress(0);
        uint256 amount = owed[asset][to];
        owed[asset][to] = 0;
        _pay(asset, to, amount);
        emit Withdrawn(asset, to, amount);
    }

    function _pay(bytes32 asset, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (asset == ETH_ASSET) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(tacToken, to, amount);
    }

    function _checkOutputs(bytes calldata leaves, bytes calldata memos, bytes32 want) internal pure {
        if (leaves.length % 32 != 0) revert BadList(1);
        uint256 n = leaves.length / 32;
        if (memos.length != n * MEMO_LEN) revert BadList(1);
        bytes memory items = new bytes(64 * n);
        for (uint256 i; i < n; ++i) {
            bytes32 leaf = bytes32(leaves[32 * i:32 * i + 32]);
            bytes32 m = sha256(abi.encodePacked(MEMO_DOMAIN, memos[MEMO_LEN * i:MEMO_LEN * (i + 1)]));
            assembly {
                let at := add(add(items, 32), mul(64, i))
                mstore(at, leaf)
                mstore(add(at, 32), m)
            }
        }
        if (_listHash(1, n, items) != want) revert BadList(1);
    }

    /// @dev SHA-256(LIST_DOMAIN ‖ tag ‖ count (u64 BE) ‖ items), the block program's `list_hash`.
    function _listHash(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(LIST_DOMAIN, tag, uint64(count), items));
    }
}
