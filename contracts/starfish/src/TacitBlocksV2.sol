// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {ITacitV2Hasher} from "./TacitV2Hasher.sol";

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
/// @notice The staging ground as one chain: private ETH, TAC, DAI and wstETH notes, spends within the chain, and exits. It is the
///         live TacitBlocks with these changes (docs/TACITBLOCKS-V2.md): a fixed set of block verifiers that must all accept a block
///         (two at launch, one hash-based and one the live SP1 path, so a forged block needs both broken), with one-way, delayed
///         drops; four assets, ETH (1), TAC (2), DAI (3) and wstETH (4), each with a share pool as the live chain's TAC: a note
///         counts shares of its asset's pool, a deposit buys them at the rate and an exit sells them at it less 10 bps, and a spend
///         of notes pays a fee in shares worth at least the asset's least fee, which stays in the pool for the holders; what a fee
///         is worth above the least is a tip, which the block pays out as an exit to the address it names beside its time (word
///         12) or leaves in the pool where it names none; deposits named by their spend's body hash, so nothing here is tied to
///         BN254; deposits that name who gets a reclaim, kept by their record and that address; an optional cap on what the chain
///         holds of each asset for its notes, which its genesis state commits; an exodus (`freeze`) that lets every note out with no
///         proof system once no block has landed for EXODUS_AFTER while a queued entry stayed overdue for all of it; and no hops,
///         locks, TAC inbox, moves to a successor or blobs. The block program is `contracts/starfish/block` (tacit-block-v2), the
///         spend relation `contracts/starfish/spend`.
///
///         Governance (the ops multisig) may only: switch TAC once, at once (`switchTac`: if the bridge that mints TAC on
///         Ethereum is ever exploited, the chain moves to a new TAC whose supply is what the chain owes in TAC, minted to itself,
///         while the old TAC it holds stays locked, so TAC that entered before the switch keeps its value and forged TAC cannot come
///         in after it); schedule the drop of a verifier, which takes effect DROP_DELAY later so anyone who disagrees can leave
///         first, and drops the first verifier only from a retired chain that is stuck (`stuck`: no block for STUCK_AFTER while a
///         queued entry stayed overdue for all of it, so a verifier that refuses every block cannot freeze funds, while an idle
///         chain keeps its hash-based leg); and retire the chain to a successor once (deposits stop; blocks and exits go on). It
///         can never add a verifier, move funds or change what a block may do. After a freeze every one of these may still be called
///         and none reaches the exodus: no block lands to need a verifier, retiring only stops deposits that have stopped already,
///         and a TAC switch pays the rest of every TAC exit, credit and reclaim in the new TAC at the share of the pool that the
///         freeze fixed. Nothing governance can call changes a binding, an exit or what one pays.
contract TacitBlocksV2 {
    bytes internal constant LIST_DOMAIN = "tacit-v2-list";
    bytes internal constant MEMO_DOMAIN = "tacit-v2-memo";
    bytes internal constant STATE_DOMAIN = "tacit-v2-state";
    bytes internal constant CHAIN_DOMAIN = "tacit-v2-chain";
    bytes internal constant QUEUE_DOMAIN = "tacit-v2-queue";

    uint256 internal constant NOTE_TREE_DEPTH = 32;
    uint256 internal constant RECENT = 32;
    uint256 internal constant PUBLIC_WORDS = 15;
    uint256 internal constant DEPOSIT_LEN = 128; // asset ‖ shares ‖ body ‖ amount
    uint256 internal constant EXIT_LEN = 96; // asset ‖ amount ‖ address
    uint256 internal constant FORCED_HEADER = 32 + 32 + 1; // anchor ‖ asset ‖ flags
    uint256 internal constant FORCED_DEPOSIT = 8 + 8 + 32; // shares ‖ amount ‖ body
    /// @dev The two top bits of each 4-byte word of a 32-byte word, which a body hash (the block program's `body_hash`: SHA-256 with
    ///      them cleared, eight values of the spend relation's 31-bit field) never sets.
    uint256 internal constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    /// @dev The nullifier tree before any spend (the block program's `nf_genesis_root`, the live chain's too).
    bytes32 internal constant NF_GENESIS_ROOT = 0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c;

    /// @notice The four assets, as the block program names them; words 13 and 14 hold their pools in this order.
    bytes32 public constant ETH_ASSET = bytes32(uint256(1));
    bytes32 public constant TAC_ASSET = bytes32(uint256(2));
    bytes32 public constant DAI_ASSET = bytes32(uint256(3));
    bytes32 public constant WSTETH_ASSET = bytes32(uint256(4));
    uint256 public constant ASSETS = 4;
    /// @notice One value unit of any asset: 1e10 base units (1e-8 of a token with 18 decimals).
    uint256 public constant UNIT = 1e10;
    /// @notice How long after the time a block names it may land.
    uint256 public constant TIME_WINDOW = 1 hours;
    uint256 public constant MEMO_LEN = 1152;
    uint256 public constant RECLAIM_AFTER = 7 days;
    uint256 public constant MAX_WINDOW = 1 days;
    uint256 public constant MAX_FORCED = 16;
    uint256 public constant MIN_FORCE_DELAY = 10 minutes;
    uint256 public constant MAX_FORCE_DELAY = 1 days;
    /// @notice How long past FORCE_DELAY, by the clock, an entry may wait before every landing must reach it: a block names its own
    ///         time (up to TIME_WINDOW before it lands), and an entry is overdue once it has waited FORCE_DELAY by that time or
    ///         FORCE_DELAY + OVERDUE_SLACK by the clock, so an entry posted while a block is proven makes it late only if proving and
    ///         landing take longer than FORCE_DELAY + OVERDUE_SLACK, and no landing skips an entry older than that.
    uint256 public constant OVERDUE_SLACK = 10 minutes;
    /// @notice A forced spend's size limit: 124 KiB, so it is one transaction the public mempool takes (128 KB in all, framing
    ///         included).
    uint256 public constant MAX_FORCED_LEN = 126_976;
    /// @notice How long a scheduled verifier drop waits, and how long the chain must have been stuck to drop the first verifier.
    uint256 public constant DROP_DELAY = 7 days;
    uint256 public constant STUCK_AFTER = 7 days;
    /// @notice Exodus: how long the chain must have gone without a landing, while its oldest queued entry stayed overdue, before
    ///         anyone may freeze it; how old a commitment must be before it binds; and how old a binding must be before it pays.
    uint256 public constant EXODUS_AFTER = 30 days;
    uint256 public constant REVEAL_DELAY = 1 hours;
    uint256 public constant BIND_SETTLE = 1 days;
    /// @dev The block program's state bytes (`State::to_bytes`) and where the freeze reads them: the note root and count, the
    ///      nullifier tree's root and record count, and each asset's pool and shares (u64 each, big-endian, in asset order).
    uint256 internal constant STATE_LEN = 2296;
    uint256 internal constant STATE_NF = 1064;
    uint256 internal constant STATE_POOLS = 2200;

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
    /// @notice The DAI and wstETH tokens.
    address public immutable DAI;
    address public immutable WSTETH;
    /// @notice The most value units of each asset the chain holds for its notes, its pool (type(uint64).max for no cap): the
    ///         genesis state commits them, the block program takes a deposit in only while its pool stays within the cap (and passes
    ///         a queued one over otherwise), and a landing that would take more in is refused. Pending deposits count nothing against
    ///         it, so no deposit keeps another out.
    uint64 public immutable ETH_CAP;
    uint64 public immutable TAC_CAP;
    uint64 public immutable DAI_CAP;
    uint64 public immutable WSTETH_CAP;
    /// @notice The exodus hashes (`TacitV2Hasher`): the spend relation's Poseidon2 and the nullifier tree's SHA-256 compression.
    ITacitV2Hasher public immutable HASHER;

    bytes32 public state;
    bytes32 public noteRoot;
    uint64 public height;
    uint64 public lastLanded;
    uint64 public queued;
    uint64 public queueDone;
    /// @notice The time the last block named (word 12): no block names an earlier one.
    uint64 public lastTime;
    mapping(bytes32 => bool) public knownRoot;

    /// A deposit waiting for its spend: who gets it back on a reclaim, when it was made, and the queue entry (+1) that takes it.
    struct Pending {
        address refund;
        uint40 madeAt;
        uint56 forced;
    }

    /// @notice Pending deposits by `depositKey`: their record, as the block program publishes it, and their refund address, so one
    ///         who copies a pending deposit's record makes a deposit of its own and keeps no one out.
    mapping(bytes32 => Pending) public pending;
    mapping(uint256 => bytes32) public queueHash;
    mapping(uint256 => uint256) public queuedAt;
    /// @notice What exits have credited, by asset and address, in base units; `withdraw` pays it out.
    mapping(bytes32 => mapping(address => uint256)) public owed;
    /// @notice Every asset's `owed`, summed: what exits have credited and `withdraw` has not paid, in base units.
    mapping(bytes32 => uint256) public totalOwed;
    /// @notice Value units behind each asset's notes: its share pool's worth.
    mapping(bytes32 => uint256) public inChain;
    /// @notice Value units of each asset in deposits no block has taken in yet.
    mapping(bytes32 => uint256) public pendingIn;

    /// One asset's share pool as the last block left it: the value units behind its notes and the shares they count.
    struct Pool {
        uint64 pool;
        uint64 shares;
    }

    /// @notice Each asset's share pool as the last block left it (words 13 and 14): what a share of it is worth.
    mapping(bytes32 => Pool) public pools;
    /// @notice Bit i set: verifier i is dropped for good.
    uint8 public disabled;
    /// @notice A scheduled drop: the verifier's index + 1 (0 for none), and when it may take effect.
    uint8 public dropping;
    uint64 public dropAt;
    /// @notice The successor this chain was retired to; address(0) while deposits are open.
    address public successor;
    /// @notice Whether the chain is frozen for its exodus (`freeze`): no block lands and nothing comes in, ever again.
    bool public frozen;
    /// @notice The TAC the chain takes and pays: `TAC` until `switchTac`, then the `SwitchedTac` it made.
    address public tacToken;

    /// @notice The frozen state's note count, nullifier tree root and nullifier record count, which every exit is checked against
    ///         (with `noteRoot`, set from the same state).
    uint64 public exodusNotes;
    uint64 public exodusNfSize;
    bytes32 public exodusNfRoot;
    /// @notice What the freeze set aside for each asset's notes, in base units: its pool's worth, or what the chain held beyond its
    ///         pending deposits and credits where that was less. Every exit of the asset pays this share of the pool's worth.
    mapping(bytes32 => uint256) public exodusHeld;
    /// @notice When each commitment (`commit`) was first made.
    mapping(bytes32 => uint256) public commits;

    /// Where an owner's notes exit to: the address, when the commitment it was revealed from was made, when it was bound, and
    /// whether any of the owner's notes has paid (which fixes it).
    struct Binding {
        address to;
        uint40 committedAt;
        uint40 boundAt;
        bool paid;
    }

    /// @notice Each owner key's binding, and the spend secret its binding revealed.
    mapping(bytes32 => Binding) public bindings;
    mapping(bytes32 => bytes32) public secretOf;
    /// @notice Nullifiers of the notes that have exited.
    mapping(bytes32 => bool) public exited;

    bool private transient locked;

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from);
    /// @notice `words` is SHA-256 of the block's public values as landed: with it, anyone reading the landing's calldata can check
    ///         the words and, through the list hashes inside them, every list it published, from logs and calldata alone.
    event Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words);
    event Withdrawn(bytes32 indexed asset, address indexed to, uint256 amount);
    event Reclaimed(bytes32 indexed asset, address indexed to, uint256 amount);
    event Forced(uint256 indexed index, address indexed by, bytes payload);
    event DropScheduled(uint8 indexed index, uint256 when);
    event DropCancelled(uint8 indexed index);
    event VerifierDropped(uint8 indexed index, address verifier);
    event Retired(address indexed successor);
    event TacSwitched(address indexed token, uint256 supply);
    event ExodusBegun(uint256 indexed height, bytes32 noteRoot, bytes32 nfRoot);
    event Committed(bytes32 indexed commitment);
    event Bound(bytes32 indexed owner, address indexed to, uint256 committedAt);
    event Exited(bytes32 indexed owner, bytes32 indexed nullifier, bytes32 indexed asset, uint256 units, uint256 amount);

    error Reentered();
    error BadVerifierSet();
    error BadVerifierIndex();
    error BadTurns();
    error BadWindow();
    error BadToken();
    error BadRoot();
    error BadAsset(bytes32 asset);
    error BadValue();
    error BadBody();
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
    error BadFeeTo();
    error BadHasher();
    error Frozen();
    error NotFrozen();
    error BadState();
    error AlreadyBound();
    error NotBound();
    error AlreadyExited();
    error BadNote();
    error BadWitness();

    /// @notice The lists a block publishes, in the block program's committed order: the new notes' leaves (32 bytes each) and
    ///         their memos (MEMO_LEN bytes each), nullifiers, anchors, deposits (128 bytes each) and exits (96); and, which the block
    ///         does not commit, for each deposit in order the refund address of the pending deposit the landing takes in for it (a
    ///         deposit is kept by its record and its refund address, and two kept for one record are one spend's: whichever is taken,
    ///         the other goes back to its refund address).
    struct Lists {
        bytes leaves;
        bytes memos;
        bytes32[] nullifiers;
        bytes32[] anchors;
        bytes deposits;
        bytes exits;
        address[] refunds;
    }

    /// One note's exit (`exit`): its opening (asset, rho, value in shares) and position, its 32 siblings in the frozen note tree
    /// (bottom up), and the frozen nullifier tree's record just below its nullifier (value, next value, index, 32-level path),
    /// which shows the nullifier never entered: the note was never spent.
    struct ExodusNote {
        bytes32 asset;
        uint256[3] rho;
        uint256 value;
        uint256 position;
        bytes32[32] siblings;
        bytes32 lowValue;
        bytes32 lowNext;
        uint256 lowIndex;
        bytes32[32] lowPath;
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
    /// @param tac, dai, wsteth The tokens of TAC, DAI and wstETH, three different contracts.
    /// @param emptyNoteRoot The empty note tree's root under the relation's hash, which the block program's genesis state uses.
    /// @param caps The most base units of each asset the chain holds for its notes, in asset order (type(uint256).max for none), each
    ///        counted in whole value units and at most u64's (the block program's counts).
    /// @param hasher The exodus hashes (`TacitV2Hasher`), whose code hash the deploy script checks against programs/pins.json.
    constructor(
        address[] memory verifiers_,
        address governance,
        bytes32 spendVk,
        ITurns turns,
        uint256 window,
        uint256 forceDelay,
        address tac,
        address dai,
        address wsteth,
        bytes32 emptyNoteRoot,
        uint256[4] memory caps,
        ITacitV2Hasher hasher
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
        // each asset's token is its own, so no asset's payouts or switch can reach what another holds
        if (tac.code.length == 0 || dai.code.length == 0 || wsteth.code.length == 0) revert BadToken();
        if (tac == dai || tac == wsteth || dai == wsteth) revert BadToken();
        if (emptyNoteRoot == bytes32(0)) revert BadRoot();
        if (address(hasher).code.length == 0) revert BadHasher();
        HASHER = hasher;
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
        DAI = dai;
        WSTETH = wsteth;
        uint64[4] memory units = [_units(caps[0]), _units(caps[1]), _units(caps[2]), _units(caps[3])];
        ETH_CAP = units[0];
        TAC_CAP = units[1];
        DAI_CAP = units[2];
        WSTETH_CAP = units[3];
        bytes32 chain = sha256(abi.encodePacked(CHAIN_DOMAIN, block.chainid, address(this)));
        CHAIN = chain;
        // the block program's genesis state digest: the empty note tree, the nullifier tree holding its head record, the
        // recent roots with the empty root newest, the binding, the queue's start, every asset's share pool empty, and every
        // asset's cap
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
                new bytes(16 * ASSETS),
                units[0],
                units[1],
                units[2],
                units[3]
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

    /// @notice Governance: schedule dropping verifier `i`, DROP_DELAY from now (cancelling any drop not yet made).
    function scheduleDrop(uint8 i) external onlyGovernance {
        if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0) revert BadVerifierIndex();
        if (_enabledCount() < 2) revert BadVerifierSet();
        _cancelDrop();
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

    /// @notice Makes a scheduled drop once its time has come; anyone may call it. The first verifier drops only while the chain is
    ///         `stuck`, and one verifier always stays. A block landing cancels a scheduled drop of the first verifier (the chain is
    ///         not stuck), so dropping it always takes a fresh schedule while it is.
    function drop() external {
        uint8 d = dropping;
        if (d == 0 || block.timestamp < dropAt) revert TooSoon();
        uint8 i = d - 1;
        if (_enabledCount() < 2) revert BadVerifierSet();
        if (i == 0 && !stuck()) revert NotStuck();
        disabled |= uint8(1 << i);
        dropping = 0;
        dropAt = 0;
        emit VerifierDropped(i, verifierAt(i));
    }

    /// @notice Whether the first verifier, the hash-based leg, may be dropped: the chain is retired, no block has landed for
    ///         STUCK_AFTER, and the oldest entry still in the queue has been overdue (FORCE_DELAY old) for all of STUCK_AFTER. So the
    ///         leg goes only when there was demand the chain left unserved, which an idle chain never shows (no landing alone is not
    ///         enough), and only from a chain that takes no deposits: a way out on the other legs for those already in, never a quiet
    ///         downgrade of a chain still taking them. Anyone with both legs' provers can serve the entry and keep the leg.
    function stuck() public view returns (bool) {
        return successor != address(0) && block.timestamp >= uint256(lastLanded) + STUCK_AFTER && queueDone < queued
            && block.timestamp >= queuedAt[queueDone] + FORCE_DELAY + STUCK_AFTER;
    }

    /// @notice Governance, once: name the successor and stop taking deposits. Blocks and exits go on. Users move by exiting into the
    ///         successor's deposit boxes, each of whose addresses fixes the deposit made there, so what an exit pays the successor
    ///         is always someone's.
    function retire(address next) external onlyGovernance {
        if (successor != address(0)) revert Retired_();
        if (next.code.length == 0) revert BadAddress(0);
        successor = next;
        emit Retired(next);
    }

    /// @notice Governance, once, at once: replace TAC in this chain. A new TAC is made with a supply equal to what the chain owes in
    ///         TAC (its notes, the credits not yet withdrawn and its pending deposits, as it counts them, whatever its old TAC balance
    ///         says), minted to the chain; from then on every TAC deposit, exit, credit and reclaim is in the new TAC, and the old TAC
    ///         stays here for good: nothing turns new TAC back into old. Nothing else changes: notes keep their shares and the pool its
    ///         count. Send it to builders privately: a deposit of forged TAC placed just ahead of it would be switched too (the
    ///         contract cannot tell such a deposit from any other once a block takes it in, and the block program knows nothing of
    ///         the switch).
    function switchTac() external onlyGovernance nonReentrant {
        if (tacToken != TAC) revert Switched();
        uint256 supply = (inChain[TAC_ASSET] + pendingIn[TAC_ASSET]) * UNIT + totalOwed[TAC_ASSET];
        address token = address(new SwitchedTac(supply));
        tacToken = token;
        emit TacSwitched(token, supply);
    }

    // ──────────────────── deposits ────────────────────

    /// @notice Deposits `amount` value units of `asset` for the spend that takes it in: the spend whose deposit record is
    ///         (asset, shareCount, body, amount): `body` names that one spend, which buys `shareCount` shares of the asset's pool at
    ///         the chain's rate. ETH comes as msg.value; TAC, DAI and wstETH are pulled from the caller (approved here), and all of
    ///         it must arrive. `refund` gets it back if no block takes it in within RECLAIM_AFTER, so a deposit box or an exit
    ///         escrow can deposit for someone; it must be an address that can pass a reclaim on, not this contract or a token it
    ///         holds. The deposit is kept by its record and `refund`: one that copies another's record is its own deposit.
    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external payable nonReentrant {
        if (frozen) revert Frozen();
        if (successor != address(0)) revert Retired_();
        if (refund == address(0) || _deadEnd(refund)) revert BadAddress(0);
        bytes32 key = depositKey(asset, shareCount, amount, body, refund);
        if (pending[key].refund != address(0)) revert DepositPending();
        // a deposit buys its shares at today's rate (one stale when made could never be taken in)
        if (stale(asset, shareCount, amount)) revert BadValue();
        // what the chain answers for in the asset stays within u64 value units (the block program's counts), and what it holds for
        // notes within the cap: a deposit that could not fit now is refused here, one that no longer fits when a block reaches it
        // is passed over and stays pending, and pending deposits count nothing against the cap
        uint256 held = inChain[asset];
        if (held + pendingIn[asset] + amount > type(uint64).max || held + amount > _cap(asset)) revert OverCap();
        uint256 base = amount * UNIT;
        address token = tokenOf(asset);
        if (token == address(0)) {
            if (msg.value != base) revert BadValue();
        } else {
            if (msg.value != 0) revert BadValue();
            uint256 before = SafeTransferLib.balanceOf(token, address(this));
            SafeTransferLib.safeTransferFrom(token, msg.sender, address(this), base);
            if (SafeTransferLib.balanceOf(token, address(this)) - before != base) revert BadValue();
        }
        pendingIn[asset] = pendingIn[asset] + amount;
        pending[key] = Pending(refund, uint40(block.timestamp), 0);
        emit Deposited(asset, shareCount, amount, body, refund, msg.sender);
    }

    /// @notice Sends a deposit no block has taken in within RECLAIM_AFTER back to its refund address, unless an entry its
    ///         depositor queued to take it in is still ahead of the chain. Anyone may call it. A deposit whose amount no longer
    ///         buys its shares at the chain's rate goes back at once (no block can take it in: no block lowers a rate), and so does
    ///         every pending deposit once the chain is frozen.
    function reclaim(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external nonReentrant {
        bytes32 key = keccak256(abi.encode(asset, shareCount, body, amount, refund));
        Pending memory p = pending[key];
        if (p.refund == address(0)) revert NotPending();
        if (!frozen) {
            if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale(asset, shareCount, amount)) revert TooSoon();
            if (p.forced > queueDone) revert DepositQueued();
        }
        delete pending[key];
        pendingIn[asset] -= amount;
        _pay(asset, refund, amount * UNIT);
        emit Reclaimed(asset, refund, amount);
    }

    /// @notice Whether `amount` units no longer buy `shareCount` shares of `asset` at the rate the last block left: a deposit on
    ///         those terms is refused when made and goes back at once when pending, and a deposit box on them can never complete.
    function stale(bytes32 asset, uint256 shareCount, uint256 amount) public view returns (bool) {
        Pool memory p = pools[asset];
        uint256 v = _virtual(asset);
        return amount * (uint256(p.shares) + v) < shareCount * (uint256(p.pool) + v);
    }

    /// @notice A pending deposit's key: keccak256 of the record the block program publishes for it (asset ‖ shares ‖ body ‖ amount)
    ///         followed by its refund address (a word), checked to be one a spend could take in: an asset of the chain's, an amount
    ///         and a share count above zero within u64, and a body hash as the block program makes one.
    function depositKey(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) public pure returns (bytes32) {
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (amount == 0 || amount > type(uint64).max || shareCount == 0 || shareCount > type(uint64).max) revert BadValue();
        if (uint256(body) & BODY_TOP_BITS != 0) revert BadBody();
        return keccak256(abi.encode(asset, shareCount, body, amount, refund));
    }

    /// @dev Where nothing paid out could be passed on: this contract and the tokens it holds (TAC before and after a switch, DAI
    ///      and wstETH). A credit to one stays with the chain, and no deposit names one for its reclaim.
    function _deadEnd(address to) internal view returns (bool) {
        return to == address(this) || to == TAC || to == tacToken || to == DAI || to == WSTETH;
    }

    /// @dev Whether `asset` is one of the chain's four.
    function _isAsset(bytes32 asset) internal pure returns (bool) {
        return asset != bytes32(0) && uint256(asset) <= ASSETS;
    }

    /// @notice The token `asset` moves in: none (address(0)) for ETH, `tacToken` for TAC, `DAI` and `WSTETH` for theirs.
    function tokenOf(bytes32 asset) public view returns (address) {
        if (asset == ETH_ASSET) return address(0);
        if (asset == TAC_ASSET) return tacToken;
        if (asset == DAI_ASSET) return DAI;
        if (asset == WSTETH_ASSET) return WSTETH;
        revert BadAsset(asset);
    }

    /// @dev The most value units of `asset` the chain holds for its notes.
    function _cap(bytes32 asset) internal view returns (uint256) {
        if (asset == ETH_ASSET) return ETH_CAP;
        if (asset == TAC_ASSET) return TAC_CAP;
        if (asset == DAI_ASSET) return DAI_CAP;
        if (asset == WSTETH_ASSET) return WSTETH_CAP;
        revert BadAsset(asset);
    }

    /// @dev A cap in base units as the chain counts it: whole value units, at most u64's.
    function _units(uint256 cap) internal pure returns (uint64) {
        return cap / UNIT > type(uint64).max ? type(uint64).max : uint64(cap / UNIT);
    }

    /// @dev The units of pool and shares an asset's rate counts that no note holds (the block program's `VIRTUAL`): ETH and wstETH
    ///      0.001, TAC and DAI 1.
    function _virtual(bytes32 asset) internal pure returns (uint256) {
        return asset == ETH_ASSET || asset == WSTETH_ASSET ? 1e5 : 1e8;
    }

    // ──────────────────── the forced-spend queue ────────────────────

    /// @notice Posts a spend to the queue every block takes in order. Its header is what the contract checks, ahead of the
    ///         opaque rest (the proof, memos, body and openings): anchor root ‖ asset ‖ flags (bit 0: it takes a deposit in,
    ///         bit 1: it exits) ‖ for a deposit, shares (8) ‖ amount (8) ‖ body. The block program takes a spend whose proof
    ///         verifies and whose header matches it, and passes over anything else, so no entry can make a block unlandable.
    ///         Only a deposit's refund address may queue the spend that takes it in: the deposit is found by its record and the
    ///         caller, as its refund address, so no other caller finds it. What is posted is public: a queued spend's
    ///         nullifiers, outputs, memos, values, deposit and exit are linked on Ethereum to one another and to the address that
    ///         posts it, where a spend handed to a leader is seen whole only by whoever proves its block.
    function force(bytes calldata payload) external nonReentrant {
        if (frozen) revert Frozen();
        if (payload.length < FORCED_HEADER || payload.length > MAX_FORCED_LEN) revert BadPayload();
        bytes32 anchor = bytes32(payload[0:32]);
        if (anchor != bytes32(0) && !knownRoot[anchor]) revert UnknownAnchor(anchor);
        bytes32 asset = bytes32(payload[32:64]);
        uint8 flags = uint8(payload[64]);
        if (flags & ~uint8(3) != 0) revert BadPayload();
        if (flags & 2 != 0 && !_isAsset(asset)) revert BadAsset(asset);
        uint256 i = queued;
        if (flags & 1 != 0) {
            if (payload.length < FORCED_HEADER + FORCED_DEPOSIT) revert BadPayload();
            uint256 off = FORCED_HEADER;
            uint256 shareCount = uint64(bytes8(payload[off:off + 8]));
            uint256 amount = uint64(bytes8(payload[off + 8:off + 16]));
            bytes32 body = bytes32(payload[off + 16:off + 48]);
            Pending storage p = pending[keccak256(abi.encode(asset, shareCount, body, amount, msg.sender))];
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

    /// @notice Lands a block: `publicValues` (15 words), one proof per verifier of the set (`proofs[i]` for verifier i; a dropped
    ///         verifier's is ignored), and the lists it publishes. The block's tips are among its exits, one to the address it names
    ///         beside its time (word 12) for each asset that paid any. Both are whoever proves the block's free choice, which the block
    ///         program never reads: the time must lie within TIME_WINDOW before the landing and be no earlier than the last block's,
    ///         and it judges which queued entries are overdue only up to OVERDUE_SLACK behind the clock; the tips may go to anyone but
    ///         this contract or a token it holds. A block proven against the state lands only if nothing it relies on has changed
    ///         meanwhile, so whoever proves one leaves margins: no deposit near RECLAIM_AFTER (anyone may reclaim it then), a time it
    ///         can land within, and no more than it can land before its turn ends. A block that is refused is proven again.
    function land(bytes calldata publicValues, bytes[] calldata proofs, Lists calldata lists) external nonReentrant {
        if (frozen) revert Frozen();
        // the leader of the turn lands until WINDOW passes with no block; in its turn, while a queued entry has waited FORCE_DELAY +
        // WINDOW (`backlogged`), anyone may land, and only a block that reaches past that entry
        bool backlog;
        if (block.timestamp < uint256(lastLanded) + WINDOW) {
            backlog = backlogged();
            if (!backlog) {
                address lead = TURNS.turn();
                if (lead != address(0) && msg.sender != lead) revert NotYourTurn();
            }
        }
        if (publicValues.length != 32 * PUBLIC_WORDS) revert BadPublicValues();
        if (proofs.length != VERIFIER_COUNT) revert BadProof(proofs.length);
        bytes32[15] memory w = abi.decode(publicValues, (bytes32[15]));
        if (w[0] != state || w[2] != noteRoot) revert NotOnTop();
        // word 12: 4 zero bytes, who the tips are paid to, the block's time
        uint256 w12 = uint256(w[12]);
        uint256 t = uint64(w12);
        if (w12 >> 224 != 0 || block.timestamp < t || block.timestamp > t + TIME_WINDOW || t < lastTime) revert BadTime();
        address feeTo = address(uint160(w12 >> 64));
        if (feeTo != address(0) && _deadEnd(feeTo)) revert BadFeeTo();
        if (w[9] != SPEND_VK) revert WrongRelation();
        uint256 done = uint256(w[10]);
        if (done < queueDone || done > queued || w[11] != queueHash[done]) revert BadQueue();
        // an entry is overdue once it has waited FORCE_DELAY by the block's own time (so one posted while a block is proven does not
        // make it late) or FORCE_DELAY + OVERDUE_SLACK by the clock (so naming an old time skips none older than that); a block
        // reaches every overdue entry or takes MAX_FORCED of them
        uint256 judged = block.timestamp > t + OVERDUE_SLACK ? block.timestamp - OVERDUE_SLACK : t;
        if (done < queued && judged >= queuedAt[done] + FORCE_DELAY && done - queueDone < MAX_FORCED) revert QueueOverdue();
        if (backlog && done == queueDone) revert QueueOverdue();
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
        if (_listHash(4, nDeposits, deposits) != w[7] || lists.refunds.length != nDeposits) revert BadList(4);
        for (uint256 i; i < nDeposits; ++i) {
            bytes calldata d = deposits[DEPOSIT_LEN * i:DEPOSIT_LEN * (i + 1)];
            // the deposit kept for this record and the refund address the landing names for it
            bytes32 key = keccak256(abi.encodePacked(d, uint256(uint160(lists.refunds[i]))));
            if (pending[key].refund == address(0)) revert NoSuchDeposit(i);
            delete pending[key];
            bytes32 asset = bytes32(d[0:32]);
            uint256 amount = uint256(bytes32(d[96:128]));
            pendingIn[asset] -= amount;
            // what the chain holds for the asset's notes stays within its cap, counted as the block program counts its pool (what
            // comes in, exits aside), whatever a block says
            uint256 held = inChain[asset] + amount;
            if (held > _cap(asset)) revert OverCap();
            inChain[asset] = held;
        }

        bytes calldata exits = lists.exits;
        if (exits.length % EXIT_LEN != 0) revert BadList(5);
        uint256 nExits = exits.length / EXIT_LEN;
        if (_listHash(5, nExits, exits) != w[8]) revert BadList(5);
        for (uint256 i; i < nExits; ++i) {
            bytes32 asset = bytes32(exits[EXIT_LEN * i:EXIT_LEN * i + 32]);
            if (!_isAsset(asset)) revert BadAsset(asset);
            uint256 out = uint256(bytes32(exits[EXIT_LEN * i + 32:EXIT_LEN * i + 64]));
            uint256 to = uint256(bytes32(exits[EXIT_LEN * i + 64:EXIT_LEN * (i + 1)]));
            if (to >> 160 != 0 || to == 0) revert BadAddress(i);
            if (out > inChain[asset]) revert Insolvent();
            inChain[asset] -= out;
            owed[asset][address(uint160(to))] += out * UNIT;
            totalOwed[asset] += out * UNIT;
        }

        // words 13 and 14: each asset's pool and shares, two assets a word in asset order (u64 each). The program's pool of an
        // asset (the value behind its notes, by its count) is what this contract holds for them, by its own
        for (uint256 a; a < ASSETS; ++a) {
            uint256 v = uint256(w[13 + a / 2]) >> (a % 2 == 0 ? 128 : 0);
            bytes32 asset = bytes32(a + 1);
            if (uint64(v >> 64) != inChain[asset]) revert Insolvent();
            pools[asset] = Pool(uint64(v >> 64), uint64(v));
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
        lastTime = uint64(t);
        emit Landed(h, w[1], w[3], msg.sender, sha256(publicValues));
    }

    /// @notice Pays `to` what exits have credited it in `asset`. Anyone may call it. Not to this contract or a token it holds,
    ///         which could never pass it on: what an exit credits them stays with the chain.
    function withdraw(bytes32 asset, address to) external nonReentrant {
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (_deadEnd(to)) revert BadAddress(0);
        uint256 amount = owed[asset][to];
        owed[asset][to] = 0;
        totalOwed[asset] -= amount;
        _pay(asset, to, amount);
        emit Withdrawn(asset, to, amount);
    }

    function _pay(bytes32 asset, address to, uint256 amount) internal {
        if (amount == 0) return;
        address token = tokenOf(asset);
        if (token == address(0)) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }

    // ──────────────────── exodus ────────────────────

    /// @notice Freezes the chain for its exodus, once and for good; anyone may call it once no block has landed for EXODUS_AFTER and
    ///         the oldest entry still queued has been overdue (FORCE_DELAY old) for all of EXODUS_AFTER: there was demand and no one
    ///         served it, which an idle chain never shows. `s` is the last state's bytes (the block program's `State::to_bytes`),
    ///         checked against `state`; the freeze keeps its note root and count, its nullifier tree's root and record count, and each
    ///         asset's pool and shares, and sets aside for each asset's notes its pool's worth, or what the chain holds of the asset
    ///         beyond its pending deposits and credits where that is less. From then on no block lands and nothing is deposited or
    ///         queued; pending deposits go back at once (`reclaim`), credits are withdrawn as ever, and each note leaves on its own
    ///         (`commit`, `bind`, `exit`).
    function freeze(bytes calldata s) external {
        if (frozen) revert Frozen();
        if (
            block.timestamp < uint256(lastLanded) + EXODUS_AFTER || queueDone >= queued
                || block.timestamp < queuedAt[queueDone] + FORCE_DELAY + EXODUS_AFTER
        ) revert NotStuck();
        if (s.length != STATE_LEN || sha256(abi.encodePacked(STATE_DOMAIN, s)) != state) revert BadState();
        frozen = true;
        noteRoot = bytes32(s[0:32]);
        exodusNotes = uint64(bytes8(s[32:40]));
        exodusNfRoot = bytes32(s[STATE_NF:STATE_NF + 32]);
        exodusNfSize = uint64(bytes8(s[STATE_NF + 32:STATE_NF + 40]));
        for (uint256 a; a < ASSETS; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 off = STATE_POOLS + 16 * a;
            uint64 pool = uint64(bytes8(s[off:off + 8]));
            pools[asset] = Pool(pool, uint64(bytes8(s[off + 8:off + 16])));
            address token = tokenOf(asset);
            uint256 balance = token == address(0) ? address(this).balance : SafeTransferLib.balanceOf(token, address(this));
            uint256 kept = pendingIn[asset] * UNIT + totalOwed[asset];
            uint256 held = balance > kept ? balance - kept : 0;
            uint256 worth = uint256(pool) * UNIT;
            exodusHeld[asset] = held < worth ? held : worth;
        }
        emit ExodusBegun(height, noteRoot, exodusNfRoot);
    }

    /// @notice Commits to binding a spend secret's notes to an address: `commitment` is keccak256(abi.encode(address(this), secret,
    ///         to)), the chain's address, the secret and the address, each a 32-byte word. Anyone may commit at any time, before the
    ///         freeze or after it; only the first time a commitment is made counts. It reveals nothing.
    function commit(bytes32 commitment) external {
        if (commits[commitment] == 0) commits[commitment] = block.timestamp;
        emit Committed(commitment);
    }

    /// @notice After the freeze, binds the notes of the owner key `secret` gives (`owner_of`) to `to`: anyone may reveal a
    ///         commitment made at least REVEAL_DELAY before. It binds an owner bound to nothing, or replaces a binding made from a later
    ///         commitment while none of the owner's notes has paid, so one who copies a secret off a pending reveal comes too late
    ///         to bind it, and one whose binding was overtaken by a copier's takes it back with the earlier commitment. `to` must be
    ///         an address that can pass a payout on: not zero, this contract or a token it holds.
    function bind(bytes32 secret, address to) external {
        if (!frozen) revert NotFrozen();
        if (to == address(0) || _deadEnd(to)) revert BadAddress(0);
        uint256 t = commits[keccak256(abi.encode(address(this), secret, to))];
        if (t == 0 || block.timestamp < t + REVEAL_DELAY) revert TooSoon();
        bytes32 owner = HASHER.ownerOf(secret);
        Binding memory b = bindings[owner];
        if (b.to != address(0) && (b.paid || t >= b.committedAt)) revert AlreadyBound();
        bindings[owner] = Binding(to, uint40(t), uint40(block.timestamp), false);
        secretOf[owner] = secret;
        emit Bound(owner, to, t);
    }

    /// @notice After the freeze, pays out unspent notes of `owner` to the address it is bound to, once the binding is BIND_SETTLE
    ///         old; anyone may send it, with one note or many. Each note must be in the frozen note tree at its position under the
    ///         opening given, and its nullifier, `nullifier(secret, position)`, neither in the frozen nullifier tree nor exited. A
    ///         note pays its shares at the frozen pool's rate, value × (pool + VIRTUAL) / (shares + VIRTUAL) value units rounded
    ///         down, with no fee, scaled by the share of the pool's worth the freeze set aside (all of it unless the chain held
    ///         less), credited to `owed` for `withdraw`. The first payout fixes the binding.
    function exit(bytes32 owner, ExodusNote[] calldata notes) external {
        if (!frozen) revert NotFrozen();
        Binding storage b = bindings[owner];
        address to = b.to;
        if (to == address(0) || block.timestamp < uint256(b.boundAt) + BIND_SETTLE) revert NotBound();
        if (notes.length == 0) revert BadValue();
        bytes32 secret = secretOf[owner];
        for (uint256 i; i < notes.length; ++i) {
            _exit(owner, secret, to, notes[i]);
        }
        b.paid = true;
    }

    function _exit(bytes32 owner, bytes32 secret, address to, ExodusNote calldata n) internal {
        bytes32 asset = n.asset;
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (n.value == 0) revert BadValue();
        if (n.position >= exodusNotes) revert BadNote();
        bytes32 nf = HASHER.nullifier(secret, n.position);
        if (exited[nf]) revert AlreadyExited();
        if (HASHER.noteRoot(HASHER.leaf(owner, n.rho, uint256(asset), n.value), n.position, n.siblings) != noteRoot) revert BadNote();
        // the record just below the nullifier is in the frozen tree and points past it: the nullifier never entered
        if (
            n.lowIndex >= exodusNfSize || n.lowValue >= nf || (n.lowNext != 0 && nf >= n.lowNext)
                || HASHER.nfRoot(n.lowValue, n.lowNext, n.lowIndex, n.lowPath) != exodusNfRoot
        ) revert BadWitness();
        exited[nf] = true;
        Pool memory p = pools[asset];
        uint256 v = _virtual(asset);
        uint256 units = n.value * (uint256(p.pool) + v) / (uint256(p.shares) + v);
        // what every exit takes is counted out of what the chain holds for the asset's notes, so the exits of an asset never pay more
        // than its pool's worth, nor touch a pending deposit or a credit
        if (units > inChain[asset]) revert Insolvent();
        inChain[asset] -= units;
        uint256 amount = p.pool == 0 ? 0 : units * exodusHeld[asset] / p.pool;
        owed[asset][to] += amount;
        totalOwed[asset] += amount;
        emit Exited(owner, nf, asset, units, amount);
    }

    /// @dev The outputs list hash, `_listHash(1, n, leaf ‖ memo hash for each output)`, built in one buffer past the free memory
    ///      pointer: each memo is hashed from one reused area (MEMO_DOMAIN ‖ memo) through the SHA-256 precompile, so memory does not
    ///      grow with the number of memos.
    function _checkOutputs(bytes calldata leaves, bytes calldata memos, bytes32 want) internal view {
        if (leaves.length % 32 != 0) revert BadList(1);
        uint256 n = leaves.length / 32;
        if (memos.length != n * MEMO_LEN) revert BadList(1);
        bytes32 listDomain = "tacit-v2-list";
        bytes32 memoDomain = "tacit-v2-memo";
        uint256 memoLen = MEMO_LEN;
        bool ok;
        bytes32 got;
        assembly ("memory-safe") {
            // LIST_DOMAIN (13) ‖ tag 1 ‖ count (u64 BE) ‖ items, then the memo area after the items
            let list := mload(0x40)
            mstore(list, listDomain)
            mstore8(add(list, 13), 1)
            mstore(add(list, 14), shl(192, n))
            let items := add(list, 22)
            let memo := add(items, mul(64, n))
            mstore(memo, memoDomain)
            ok := 1
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let item := add(items, mul(64, i))
                calldatacopy(add(memo, 13), add(memos.offset, mul(memoLen, i)), memoLen)
                ok := and(ok, staticcall(gas(), 2, memo, add(13, memoLen), add(item, 32), 32))
                mstore(item, calldataload(add(leaves.offset, mul(32, i))))
            }
            ok := and(ok, staticcall(gas(), 2, list, add(22, mul(64, n)), 0x00, 32))
            got := mload(0x00)
        }
        if (!ok || got != want) revert BadList(1);
    }

    /// @dev SHA-256(LIST_DOMAIN ‖ tag ‖ count (u64 BE) ‖ items), the block program's `list_hash`.
    function _listHash(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(LIST_DOMAIN, tag, uint64(count), items));
    }
}
