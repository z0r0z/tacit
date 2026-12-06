// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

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
/// @notice The staging ground as one chain: lands blocks whose single proof covers every spend in them, and holds every
///         listed asset the chain's notes are worth. It is the live TacitBlocks with these changes (docs/TACITBLOCKS-V2.md):
///         a fixed verifier set with a quorum instead of one SP1 Groth16 verifier; an asset registry (TAC keeps its share
///         pool, every other asset is a plain value with its own escrow total); hash commitments instead of curve points,
///         so nothing here is tied to BN254; deposits that name who gets a reclaim; asset-aware migration out, credited to
///         the successor rather than pushed; and no hops, locks or TAC inbox.
///
///         Governance (the ops multisig) may only: retire a verifier for good while the quorum stays reachable, list an
///         asset, and retire the chain to a successor once (deposits stop; blocks, exits and migrations go on). It can
///         never add a verifier, change a quorum, move funds or change what a block may do.
contract TacitBlocksV2 {
    bytes internal constant ASSET_TAG = "tacit-v2-asset";
    bytes internal constant LIST_DOMAIN = "tacit-v2-list";
    bytes internal constant MEMO_DOMAIN = "tacit-v2-memo";
    bytes internal constant STATE_DOMAIN = "tacit-v2-state";
    bytes internal constant CHAIN_DOMAIN = "tacit-v2-chain";
    bytes internal constant QUEUE_DOMAIN = "tacit-v2-queue";

    uint256 internal constant NOTE_TREE_DEPTH = 32;
    uint256 internal constant RECENT = 32;
    uint256 internal constant PUBLIC_WORDS = 19;
    uint256 internal constant DEPOSIT_LEN = 160; // asset ‖ shares ‖ commit ‖ body ‖ amount
    uint256 internal constant EXIT_LEN = 96; // asset ‖ amount ‖ address
    uint256 internal constant TOTAL_LEN = 64; // asset ‖ total
    uint256 internal constant MIGRATION_LEN = 84; // to (20) ‖ asset ‖ item
    uint256 internal constant MIGRATION_TOTAL_LEN = 96; // to ‖ asset ‖ value
    uint256 internal constant BLOB_OPENING_LEN = 160;
    address internal constant POINT_EVALUATION = address(0x0a);
    uint256 internal constant VIRTUAL = 1e8;
    uint256 internal constant FORCED_HEADER = 32 + 32 + 1; // anchor ‖ asset ‖ flags
    uint256 internal constant FORCED_DEPOSIT = 8 + 8 + 32 + 32; // shares ‖ amount ‖ commit ‖ body

    /// @notice How long after the time a block names it may land.
    uint256 public constant TIME_WINDOW = 1 hours;
    /// @notice TAC's and ETH's unit: one value unit is 1e10 base units (1e-8 of a token with 18 decimals).
    uint256 public constant UNIT = 1e10;
    uint256 public constant MEMO_LEN = 1152;
    uint256 public constant RECLAIM_AFTER = 7 days;
    uint256 public constant MAX_WINDOW = 1 days;
    uint256 public constant MAX_FORCED = 16;
    uint256 public constant MIN_FORCE_DELAY = 10 minutes;
    uint256 public constant MAX_FORCE_DELAY = 1 days;
    /// @notice A forced spend's size limit; a hash-based spend proof is large.
    uint256 public constant MAX_FORCED_LEN = 1 << 20;

    address internal immutable V0;
    address internal immutable V1;
    address internal immutable V2;
    address internal immutable V3;
    /// @notice How many verifiers the chain may ever use, and how many must accept a block.
    uint256 public immutable VERIFIER_COUNT;
    uint256 public immutable QUORUM;
    /// @notice The ops multisig; address(0) for none.
    address public immutable GOVERNANCE;
    /// @notice The spend relation's id, which the block program commits to (public word 9).
    bytes32 public immutable SPEND_VK;
    ITurns public immutable TURNS;
    uint256 public immutable WINDOW;
    uint256 public immutable FORCE_DELAY;
    bytes32 public immutable CHAIN;
    address public immutable TAC;
    bytes32 public immutable TAC_ASSET;
    bytes32 public immutable ETH_ASSET;

    struct Asset {
        address token; // address(0) for ETH
        uint64 unitScale; // base units per value unit
        bool listed;
    }

    /// @notice The listed assets, by asset id.
    mapping(bytes32 => Asset) public assets;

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
    /// @notice What exits and migrations have credited, by asset and address, in base units; `withdraw` pays it out.
    mapping(bytes32 => mapping(address => uint256)) public owed;
    mapping(uint256 => bytes32) public migrationsOf;
    /// @notice Each successor's total of each asset from block `height`, in value units.
    mapping(uint256 => mapping(address => mapping(bytes32 => uint256))) public migrated;
    /// @notice Value units each asset's notes are worth (TAC: the share pool's worth).
    mapping(bytes32 => uint256) public inChain;
    uint64 public pool;
    uint64 public shares;
    /// @notice Bit i set: verifier i is retired for good.
    uint8 public disabled;
    /// @notice The successor this chain was retired to; address(0) while deposits are open.
    address public successor;

    bool private transient locked;

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 commit, bytes32 body, address refund, address indexed from);
    event Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by);
    event Withdrawn(bytes32 indexed asset, address indexed to, uint256 amount);
    event Reclaimed(bytes32 indexed asset, address indexed to, uint256 amount);
    event Migrated(uint256 indexed height, address indexed to, bytes32 indexed asset, uint256 value);
    event Forced(uint256 indexed index, address indexed by, bytes payload);
    event VerifierDisabled(uint8 indexed index, address verifier);
    event AssetListed(bytes32 indexed asset, address token, uint64 unitScale);
    event Retired(address indexed successor);

    error Reentered();
    error BadVerifierSet();
    error BadVerifierIndex();
    error BadTurns();
    error BadWindow();
    error BadToken();
    error BadRoot();
    error BadValue();
    error BadCommitment();
    error DepositPending();
    error NotPending();
    error TooSoon();
    error NotYourTurn();
    error BadPublicValues();
    error NoQuorum();
    error BadProof(uint256 verifier);
    error NotOnTop();
    error WrongRelation();
    error BadList(uint8 list);
    error UnknownAnchor(bytes32 anchor);
    error NoSuchDeposit(uint256 deposit);
    error NotListed(bytes32 asset);
    error BadAddress(uint256 entry);
    error BadForceDelay();
    error BadPayload();
    error NotDepositor();
    error DepositQueued();
    error BadQueue();
    error QueueOverdue();
    error BadTime();
    error BadBlob(uint256 blob);
    error Insolvent();
    error NotGovernance();
    error Retired_();
    error Listed();

    /// @notice The lists a block publishes, in the block program's committed order: the new notes' leaves (32 bytes each) and
    ///         their memos (MEMO_LEN bytes each), nullifiers, anchors, deposits (160 bytes each), exits (96), plain-asset
    ///         totals (64), and migrations (84) with their per-successor, per-asset totals (96); for a block whose notes, memos
    ///         and nullifiers travel in EIP-4844 blobs instead (public word 15), each blob's opening.
    struct Lists {
        bytes leaves;
        bytes memos;
        bytes32[] nullifiers;
        bytes32[] anchors;
        bytes deposits;
        bytes exits;
        bytes totals;
        bytes blobs;
        bytes migrations;
        bytes migrationTotals;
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

    /// @param verifiers_ The fixed verifier set (one to four). @param quorum How many must accept a block.
    /// @param emptyNoteRoot, nfGenesisRoot The empty note tree's root and the nullifier tree's genesis root under the
    ///        relation's hash, which the block program's genesis state uses.
    constructor(
        address[] memory verifiers_,
        uint256 quorum,
        address governance,
        bytes32 spendVk,
        ITurns turns,
        uint256 window,
        uint256 forceDelay,
        address tac,
        bytes32 emptyNoteRoot,
        bytes32 nfGenesisRoot
    ) {
        uint256 n = verifiers_.length;
        if (n == 0 || n > 4 || quorum == 0 || quorum > n) revert BadVerifierSet();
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
        if (emptyNoteRoot == bytes32(0) || nfGenesisRoot == bytes32(0)) revert BadRoot();
        V0 = verifiers_[0];
        V1 = n > 1 ? verifiers_[1] : address(0);
        V2 = n > 2 ? verifiers_[2] : address(0);
        V3 = n > 3 ? verifiers_[3] : address(0);
        VERIFIER_COUNT = n;
        QUORUM = quorum;
        GOVERNANCE = governance;
        SPEND_VK = spendVk;
        TURNS = turns;
        WINDOW = window;
        FORCE_DELAY = forceDelay;
        TAC = tac;
        bytes32 tacAsset = assetOf(tac);
        bytes32 ethAsset = assetOf(address(0));
        TAC_ASSET = tacAsset;
        ETH_ASSET = ethAsset;
        assets[tacAsset] = Asset(tac, uint64(UNIT), true);
        assets[ethAsset] = Asset(address(0), uint64(UNIT), true);
        emit AssetListed(tacAsset, tac, uint64(UNIT));
        emit AssetListed(ethAsset, address(0), uint64(UNIT));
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
                nfGenesisRoot,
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

    /// @notice The asset id the spend relation uses for `token` (address(0) = ETH): SHA-256(ASSET_TAG ‖ token as a word).
    function assetOf(address token) public pure returns (bytes32) {
        return sha256(abi.encodePacked(ASSET_TAG, bytes32(uint256(uint160(token)))));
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

    /// @notice Governance: retire verifier `i` for good, only while QUORUM of them stay enabled.
    function disableVerifier(uint8 i) external onlyGovernance {
        if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0) revert BadVerifierIndex();
        if (_enabledCount() - 1 < QUORUM) revert NoQuorum();
        disabled |= uint8(1 << i);
        emit VerifierDisabled(i, verifierAt(i));
    }

    /// @notice Governance: list an ERC-20 (not rebasing, not fee-on-transfer) with `unitScale` base units per value unit.
    function listAsset(address token, uint64 unitScale) external onlyGovernance {
        if (token.code.length == 0 || unitScale == 0) revert BadToken();
        bytes32 asset = assetOf(token);
        if (assets[asset].listed) revert Listed();
        assets[asset] = Asset(token, unitScale, true);
        emit AssetListed(asset, token, unitScale);
    }

    /// @notice Governance, once: name the successor and stop taking deposits. Blocks, exits and migrations go on.
    function retire(address next) external onlyGovernance {
        if (successor != address(0)) revert Retired_();
        if (next.code.length == 0) revert BadAddress(0);
        successor = next;
        emit Retired(next);
    }

    // ──────────────────── deposits ────────────────────

    /// @notice Deposits `amount` value units of `asset` for the spend that takes it in: the spend whose deposit record is
    ///         (asset, shareCount, commit, body, amount). TAC buys `shareCount` shares at the chain's rate; every other asset
    ///         names no shares. ETH comes as msg.value; an ERC-20 is pulled from the caller (approved here). `refund` gets it
    ///         back if no block takes it in within RECLAIM_AFTER, so a deposit box or an exit escrow can deposit for someone.
    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 commit, bytes32 body, address refund)
        external
        payable
        nonReentrant
    {
        if (successor != address(0)) revert Retired_();
        if (refund == address(0)) revert BadAddress(0);
        Asset memory a = assets[asset];
        bytes32 key = _depositKey(a, asset, shareCount, amount, commit, body);
        if (pending[key].refund != address(0)) revert DepositPending();
        uint256 base = amount * a.unitScale;
        if (a.token == address(0)) {
            if (msg.value != base) revert BadValue();
        } else {
            if (msg.value != 0) revert BadValue();
            uint256 before = SafeTransferLib.balanceOf(a.token, address(this));
            SafeTransferLib.safeTransferFrom(a.token, msg.sender, address(this), base);
            if (SafeTransferLib.balanceOf(a.token, address(this)) - before != base) revert BadValue();
        }
        pending[key] = Pending(refund, uint40(block.timestamp), 0);
        emit Deposited(asset, shareCount, amount, commit, body, refund, msg.sender);
    }

    /// @notice Sends a deposit no block has taken in within RECLAIM_AFTER back to its refund address, unless an entry its
    ///         depositor queued to take it in is still ahead of the chain. Anyone may call it. A TAC deposit whose amount no
    ///         longer buys its shares at the chain's rate goes back at once.
    function reclaim(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 commit, bytes32 body) external nonReentrant {
        bytes32 key = keccak256(abi.encode(asset, shareCount, commit, body, amount));
        Pending memory p = pending[key];
        if (p.refund == address(0)) revert NotPending();
        bool stale = asset == TAC_ASSET && _stale(shareCount, amount);
        if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale) revert TooSoon();
        if (p.forced > queueDone) revert DepositQueued();
        delete pending[key];
        Asset memory a = assets[asset];
        _pay(a.token, p.refund, amount * a.unitScale);
        emit Reclaimed(asset, p.refund, amount);
    }

    /// @dev Whether `amount` units no longer buy `shareCount` TAC shares at the rate the last block left.
    function _stale(uint256 shareCount, uint256 amount) internal view returns (bool) {
        return amount * (uint256(shares) + VIRTUAL) < shareCount * (uint256(pool) + VIRTUAL);
    }

    /// @dev A deposit's key: keccak256 of the record the block program publishes for it (asset ‖ shares ‖ commit ‖ body ‖
    ///      amount), checked to be one a spend could take in.
    function _depositKey(Asset memory a, bytes32 asset, uint256 shareCount, uint256 amount, bytes32 commit, bytes32 body)
        internal
        view
        returns (bytes32)
    {
        if (!a.listed) revert NotListed(asset);
        if (amount == 0 || amount > type(uint64).max || shareCount > type(uint64).max) revert BadValue();
        if ((asset == TAC_ASSET) != (shareCount != 0)) revert BadValue(); // only TAC buys shares
        if (commit == bytes32(0)) revert BadCommitment();
        return keccak256(abi.encode(asset, shareCount, commit, body, amount));
    }

    // ──────────────────── the forced-spend queue ────────────────────

    /// @notice Posts a spend to the queue every block takes in order. Its header is what the contract checks, ahead of the
    ///         opaque rest (the proof, memos, body and openings): anchor root ‖ asset ‖ flags (bit 0: it takes a deposit in,
    ///         bit 1: it exits) ‖ for a deposit, shares (8) ‖ amount (8) ‖ commit ‖ body. The block program takes a spend whose
    ///         proof verifies and whose header matches it, and passes over anything else, so no entry can make a block
    ///         unlandable. Only a deposit's refund address may queue the spend that takes it in.
    function force(bytes calldata payload) external nonReentrant {
        if (payload.length < FORCED_HEADER || payload.length > MAX_FORCED_LEN) revert BadPayload();
        bytes32 anchor = bytes32(payload[0:32]);
        if (anchor != bytes32(0) && !knownRoot[anchor]) revert UnknownAnchor(anchor);
        bytes32 asset = bytes32(payload[32:64]);
        uint8 flags = uint8(payload[64]);
        if (flags & 2 != 0 && !assets[asset].listed) revert NotListed(asset);
        uint256 i = queued;
        if (flags & 1 != 0) {
            if (payload.length < FORCED_HEADER + FORCED_DEPOSIT) revert BadPayload();
            uint256 off = FORCED_HEADER;
            uint256 shareCount = uint64(bytes8(payload[off:off + 8]));
            uint256 amount = uint64(bytes8(payload[off + 8:off + 16]));
            bytes32 commit = bytes32(payload[off + 16:off + 48]);
            bytes32 body = bytes32(payload[off + 48:off + 80]);
            Pending storage p = pending[keccak256(abi.encode(asset, shareCount, commit, body, amount))];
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

    /// @notice Lands a block: `publicValues` (19 words), proofs of it from at least QUORUM distinct enabled verifiers
    ///         (`which[k]` names the verifier `proofs[k]` is for, strictly ascending), and the lists it publishes.
    function land(bytes calldata publicValues, bytes[] calldata proofs, uint8[] calldata which, Lists calldata lists) external nonReentrant {
        if (block.timestamp < uint256(lastLanded) + WINDOW && !backlogged()) {
            address lead = TURNS.turn();
            if (lead != address(0) && msg.sender != lead) revert NotYourTurn();
        }
        if (publicValues.length != 32 * PUBLIC_WORDS) revert BadPublicValues();
        _checkQuorum(publicValues, proofs, which);
        bytes32[19] memory w = abi.decode(publicValues, (bytes32[19]));
        if (w[0] != state || w[2] != noteRoot) revert NotOnTop();
        if (block.timestamp < uint256(w[14]) || block.timestamp > uint256(w[14]) + TIME_WINDOW) revert BadTime();
        if (w[9] != SPEND_VK) revert WrongRelation();
        if (w[13] != bytes32(0)) revert BadPublicValues(); // reserved for migration-in claims (W1b)
        uint256 done = uint256(w[10]);
        if (done < queueDone || done > queued || w[11] != queueHash[done]) revert BadQueue();
        if (done < queued && block.timestamp >= queuedAt[done] + FORCE_DELAY && done - queueDone < MAX_FORCED) revert QueueOverdue();

        if (w[15] == 0) {
            if (lists.blobs.length != 0) revert BadList(8);
            _checkOutputs(lists.leaves, lists.memos, w[4]);
            if (_listHash(2, lists.nullifiers.length, abi.encodePacked(lists.nullifiers)) != w[5]) revert BadList(2);
        } else {
            if (lists.leaves.length != 0 || lists.memos.length != 0 || lists.nullifiers.length != 0) revert BadList(8);
            _checkBlobs(lists.blobs, w[15]);
        }
        if (_listHash(3, lists.anchors.length, abi.encodePacked(lists.anchors)) != w[6]) revert BadList(3);
        for (uint256 i; i < lists.anchors.length; ++i) {
            if (!knownRoot[lists.anchors[i]]) revert UnknownAnchor(lists.anchors[i]);
        }

        // every asset whose total this block moves, in the order first moved, so the totals list can be checked to cover them
        bytes32[] memory touched = new bytes32[](_touchBound(lists));
        uint256 nTouched;

        bytes calldata deposits = lists.deposits;
        if (deposits.length % DEPOSIT_LEN != 0) revert BadList(4);
        uint256 nDeposits = deposits.length / DEPOSIT_LEN;
        if (_listHash(4, nDeposits, deposits) != w[7]) revert BadList(4);
        for (uint256 i; i < nDeposits; ++i) {
            bytes calldata d = deposits[DEPOSIT_LEN * i:DEPOSIT_LEN * (i + 1)];
            bytes32 key = keccak256(d);
            if (pending[key].refund == address(0)) revert NoSuchDeposit(i);
            delete pending[key];
            bytes32 asset = bytes32(d[0:32]);
            inChain[asset] += uint256(bytes32(d[128:160]));
            nTouched = _touch(touched, nTouched, asset);
        }

        bytes calldata exits = lists.exits;
        if (exits.length % EXIT_LEN != 0) revert BadList(5);
        uint256 nExits = exits.length / EXIT_LEN;
        if (_listHash(5, nExits, exits) != w[8]) revert BadList(5);
        for (uint256 i; i < nExits; ++i) {
            bytes32 asset = bytes32(exits[EXIT_LEN * i:EXIT_LEN * i + 32]);
            Asset memory a = assets[asset];
            if (!a.listed) revert NotListed(asset);
            uint256 out = uint256(bytes32(exits[EXIT_LEN * i + 32:EXIT_LEN * i + 64]));
            uint256 to = uint256(bytes32(exits[EXIT_LEN * i + 64:EXIT_LEN * (i + 1)]));
            if (to >> 160 != 0 || to == 0) revert BadAddress(i);
            if (out > inChain[asset]) revert Insolvent();
            inChain[asset] -= out;
            owed[asset][address(uint160(to))] += out * a.unitScale;
            nTouched = _touch(touched, nTouched, asset);
        }

        nTouched = _migrate(lists.migrations, lists.migrationTotals, w[16], w[17], height + 1, touched, nTouched);

        // TAC: the program's pool (the TAC behind the notes, by its count) is what this contract holds for them, by its own
        pool = uint64(uint256(w[18]) >> 64);
        shares = uint64(uint256(w[18]));
        if (uint256(w[18]) >> 128 != 0 || pool != inChain[TAC_ASSET]) revert Insolvent();
        // every other asset this block moved: the program's total for it is what this contract holds for it
        _checkTotals(lists.totals, w[12], touched, nTouched);

        state = w[1];
        noteRoot = w[3];
        knownRoot[w[3]] = true;
        queueDone = uint64(done);
        uint64 h = height + 1;
        height = h;
        lastLanded = uint64(block.timestamp);
        emit Landed(h, w[1], w[3], msg.sender);
    }

    /// @dev At least QUORUM distinct enabled verifiers, named in strictly ascending order, each accepting its proof.
    function _checkQuorum(bytes calldata publicValues, bytes[] calldata proofs, uint8[] calldata which) internal view {
        if (proofs.length != which.length || which.length < QUORUM) revert NoQuorum();
        for (uint256 k; k < which.length; ++k) {
            uint8 i = which[k];
            if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0 || (k != 0 && i <= which[k - 1])) revert BadVerifierIndex();
            if (!IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[k])) revert BadProof(i);
        }
    }

    function _touchBound(Lists calldata lists) internal pure returns (uint256) {
        return lists.deposits.length / DEPOSIT_LEN + lists.exits.length / EXIT_LEN + lists.migrationTotals.length / MIGRATION_TOTAL_LEN;
    }

    function _touch(bytes32[] memory touched, uint256 n, bytes32 asset) internal view returns (uint256) {
        if (asset == TAC_ASSET) return n; // TAC is checked against the pool word
        for (uint256 i; i < n; ++i) {
            if (touched[i] == asset) return n;
        }
        touched[n] = asset;
        return n + 1;
    }

    /// @dev The plain-asset totals list (asset ‖ total, strictly ascending by asset): each listed total must be what this
    ///      contract holds for that asset, and every asset the block moved must be listed.
    function _checkTotals(bytes calldata totals, bytes32 want, bytes32[] memory touched, uint256 nTouched) internal view {
        if (totals.length % TOTAL_LEN != 0) revert BadList(10);
        uint256 n = totals.length / TOTAL_LEN;
        if (_listHash(10, n, totals) != want) revert BadList(10);
        bytes32 prev;
        for (uint256 i; i < n; ++i) {
            bytes32 asset = bytes32(totals[TOTAL_LEN * i:TOTAL_LEN * i + 32]);
            if (i != 0 && uint256(asset) <= uint256(prev)) revert BadList(10);
            prev = asset;
            if (asset == TAC_ASSET || !assets[asset].listed) revert NotListed(asset);
            if (uint256(bytes32(totals[TOTAL_LEN * i + 32:TOTAL_LEN * (i + 1)])) != inChain[asset]) revert Insolvent();
        }
        for (uint256 t; t < nTouched; ++t) {
            bool found;
            for (uint256 i; i < n && !found; ++i) {
                found = bytes32(totals[TOTAL_LEN * i:TOTAL_LEN * i + 32]) == touched[t];
            }
            if (!found) revert BadList(10);
        }
    }

    /// @dev A block's migrations out: the lists checked against the words the proof committed, the hash of the moves kept for
    ///      successors, and each successor's total of each asset credited to it (`owed`), never pushed, so a successor that
    ///      refuses a payment cannot hold a block back.
    function _migrate(
        bytes calldata moves,
        bytes calldata totals,
        bytes32 movesHash,
        bytes32 totalsHash,
        uint256 h,
        bytes32[] memory touched,
        uint256 nTouched
    ) internal returns (uint256) {
        if (moves.length % MIGRATION_LEN != 0 || _listHash(8, moves.length / MIGRATION_LEN, moves) != movesHash) revert BadList(9);
        if (totals.length % MIGRATION_TOTAL_LEN != 0) revert BadList(10);
        uint256 n = totals.length / MIGRATION_TOTAL_LEN;
        if (_listHash(9, n, totals) != totalsHash) revert BadList(10);
        if (moves.length != 0) migrationsOf[h] = movesHash;
        for (uint256 i; i < n; ++i) {
            uint256 toWord = uint256(bytes32(totals[MIGRATION_TOTAL_LEN * i:MIGRATION_TOTAL_LEN * i + 32]));
            if (toWord >> 160 != 0 || toWord == 0) revert BadAddress(i);
            address to = address(uint160(toWord));
            bytes32 asset = bytes32(totals[MIGRATION_TOTAL_LEN * i + 32:MIGRATION_TOTAL_LEN * i + 64]);
            Asset memory a = assets[asset];
            if (!a.listed) revert NotListed(asset);
            uint256 out = uint256(bytes32(totals[MIGRATION_TOTAL_LEN * i + 64:MIGRATION_TOTAL_LEN * (i + 1)]));
            if (out > inChain[asset]) revert Insolvent();
            inChain[asset] -= out;
            migrated[h][to][asset] += out;
            owed[asset][to] += out * a.unitScale;
            nTouched = _touch(touched, nTouched, asset);
            emit Migrated(h, to, asset, out);
        }
        return nTouched;
    }

    /// @notice Pays `to` what exits and migrations have credited it in `asset`. Anyone may call it.
    function withdraw(bytes32 asset, address to) external nonReentrant {
        if (to == address(this)) revert BadAddress(0);
        uint256 amount = owed[asset][to];
        owed[asset][to] = 0;
        _pay(assets[asset].token, to, amount);
        emit Withdrawn(asset, to, amount);
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (token == address(0)) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(token, to, amount);
    }

    function _checkBlobs(bytes calldata data, bytes32 want) internal view {
        if (data.length == 0 || data.length % BLOB_OPENING_LEN != 0) revert BadList(8);
        uint256 n = data.length / BLOB_OPENING_LEN;
        bytes memory items = new bytes(96 * n);
        for (uint256 i; i < n; ++i) {
            bytes calldata o = data[BLOB_OPENING_LEN * i:BLOB_OPENING_LEN * (i + 1)];
            // EIP-4844's versioned hash: 0x01 ‖ SHA-256(commitment)[1:]
            bytes32 vh = bytes32((uint256(sha256(o[0:48])) & (type(uint256).max >> 8)) | (uint256(1) << 248));
            if (blobhash(i) != vh) revert BadBlob(i);
            (bool ok, bytes memory ret) = POINT_EVALUATION.staticcall(abi.encodePacked(vh, o[48:80], o[80:112], o[0:48], o[112:160]));
            if (!ok || ret.length != 64) revert BadBlob(i);
            bytes32 z = bytes32(o[48:80]);
            bytes32 y = bytes32(o[80:112]);
            assembly {
                let at := add(add(items, 32), mul(96, i))
                mstore(at, vh)
                mstore(add(at, 32), z)
                mstore(add(at, 64), y)
            }
        }
        if (sha256(items) != want) revert BadList(8);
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
