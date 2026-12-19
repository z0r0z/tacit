// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";
import {IGateRelay, IGateAncestry, Ancestry, GATE_REFLECTION_MAX_LAG} from "./GateInterfaces.sol";

interface IGateSP1Verifier {
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

/// @title BridgeGate
/// @notice The bridge between ShieldedPoolV2 and Bitcoin for Ethereum-origin assets (ETH and ERC-20s). Immutable, no
///         owner, no setters. ShieldedPoolV2 is untouched: the gate is a router the pool already supports (a recipient that
///         is also the `caller`).
///
///         ETH -> Bitcoin (`crossOut`): the user proves an ordinary pool spend that pays `exit` units to this gate. The gate
///         holds the value in escrow and records a cross-out (claimId -> destCommitment, units) in fixed storage that the
///         Ethereum-reflection guest proves into the Bitcoin reflection, which mints the Bitcoin note.
///
///         Bitcoin -> ETH (`bridgeMint`): an SP1 proof that Bitcoin notes were burned for this gate releases escrow into
///         the pool as a private note (`pool.shield`). A mint can never exceed what was crossed out for that asset
///         (`escrowUnits`), so a forged proof is capped at the escrow of the assets it names.
///
///         `attestReflection` advances the Bitcoin state the mints are proven against: an SP1 proof from the relay
///         guest, chained digest to digest, anchored to the header relay's canonical chain `REFLECTION_CONFIRMATIONS`
///         deep and only to a block that has stood there for `ANCHOR_DWELL` Ethereum blocks (`noteAnchor`), so a fork
///         the relay briefly adopts cannot be attested in the same transaction that put it there. A lane that falls more than REFLECTION_MAX_LAG blocks behind recovers through
///         `advanceReflectionAncestry` (ported from v1's `advanceAncestry`), so a lagging lane never halts for good.
contract BridgeGate {
    using SafeTransferLib for address;

    // ─────────────────────────── types ───────────────────────────

    /// What the relay guest commits per attested reflection batch (this gate's own, minimal: no cBTC, no fast lane).
    struct ReflectionPV {
        bytes32 chainBinding; // keccak(chainid, gate)
        bytes32 priorDigest; // must equal knownReflectionDigest
        bytes32 newDigest;
        bytes32 bitcoinPrevHash; // must equal lastReflectionBlockHash
        bytes32 bitcoinTipHash; // must be the settled relay anchor or an ancestor within REFLECTION_MAX_LAG
        uint64 bitcoinHeight;
        bytes32 bitcoinPoolRoot; // marked canonical: a mint proves burned-note membership against a known pool root
        bytes32 bitcoinBurnRoot; // the bridge-burn set a mint proves membership against
        uint64 crossOutCount; // cross-outs the reflection folded (a prefix of the gate's log): at most the live count, never below the last attested one
        uint64 ethFinalizedSlot; // the finalized Ethereum beacon slot the folded cross-outs were read at: not in the future, not older than MAX_ETH_FINALIZED_AGE
    }

    struct Mint {
        bytes32 bridgeId;
        bytes32 burnId; // one mint per burn
        uint64 unitsOut; // units shielded into the pool
        uint64 fee; // units paid to the submitter (pinned by the burner through destCommitment)
        uint256 inner; // the pool note's secret commitment (below R; the pool re-checks)
        bytes32 memoHash; // keccak256 of the pool memo that must travel with the note (the burner pins it through destCommitment)
        address feeTo; // who is paid `fee` (the burner pins it through destCommitment); zero means whoever submits the mint
    }

    struct MintPV {
        uint16 version;
        bytes32 chainBinding;
        bytes32 bitcoinBurnRoot; // must be a burn root an attested reflection recorded (knownBurnRoot)
        bytes32 bitcoinPoolRoot; // must be a known pool root
        Mint[] mints;
    }

    // ─────────────────────────── constants ───────────────────────────

    uint16 internal constant DEST_CHAIN_BITCOIN = 1;
    uint16 internal constant MINT_VERSION = 1;
    uint256 internal constant MEMO_BYTES = 1152;
    /// Bytes of one `Mint` in the public values (seven static words).
    uint256 internal constant MINT_BYTES = 224;
    /// How far below the matured anchor a batch tip may sit (about two weeks of Bitcoin blocks).
    uint256 internal constant REFLECTION_MAX_LAG = GATE_REFLECTION_MAX_LAG;
    uint256 internal constant MAX_REFLECTION_CONFIRMATIONS = 144;
    /// Ethereum blocks (about twenty minutes) a matured anchor must stand on the relay's canonical chain before a batch may
    /// anchor to it: the window in which anyone can put the heavier honest chain on the relay if a fork got there first.
    uint256 internal constant ANCHOR_DWELL = 100;
    /// How far (in Bitcoin blocks, a day) the settled anchor may trail the matured one. Past it a `noteAnchor` pair renews it.
    uint256 internal constant ANCHOR_MAX_AGE = 144;
    /// Ethereum blocks (about two days) after the last attestation past which `crossOut` takes no new deposits. A cross-out only becomes a
    /// Bitcoin note once an attestation folds it, so a lane that no longer attests (the Ethereum-reflection guest is built on a light client
    /// that cannot read a consensus fork it was not written for, and the gate cannot be changed) would otherwise keep accepting value it can
    /// never reflect. Two days outlasts a prover or relay outage and a lagging-lane recovery; and anyone can attest, so a stale lane is
    /// revived by one proof, never locked. Burns an attestation already recorded still mint (`bridgeMint` needs no new attestation).
    uint256 internal constant MAX_LANE_STALE = 14_400;
    /// Seconds per beacon slot, and the most a proof's finalized Ethereum slot may trail the block it lands in (six hours). The Ethereum-reflection
    /// guest runs in a zkVM with no clock: the slot it treats as "now" is a prover input it can only check against the sync committee's own
    /// signatures, so a prover holding old committee data could fold cross-outs as of a long-gone slot. The guest commits the finalized slot
    /// it proved and the gate bounds it against its own clock here. A cross-out recorded after the proof's slot is not in the batch, so the
    /// window is also the longest a hostile prover can keep a cross-out out of a batch by submitting one pinned to an old slot. The honest
    /// path is an Ethereum-reflection proof and a relay proof that take on the order of an hour to prove and submit, and a slot finalizes in
    /// about thirteen minutes, so six hours leaves several times that to absorb a slow prover, a busy proving network or a few reverted
    /// submissions, and a fresh proof is always available from any prover.
    uint256 internal constant SECONDS_PER_SLOT = 12;
    uint256 internal constant MAX_ETH_FINALIZED_AGE = 6 hours;

    // ─────────────────────────── immutables ───────────────────────────

    ShieldedPoolV2 public immutable POOL;
    IGateSP1Verifier public immutable SP1_VERIFIER;
    bytes32 public immutable RELAY_VKEY; // relay guest program key (reflection batches)
    bytes32 public immutable MINT_VKEY; // mint guest program key
    IGateRelay public immutable HEADER_RELAY;
    /// The recovery walk (`advanceReflectionAncestry`), a stateless sibling: see `IGateAncestry`.
    IGateAncestry public immutable ANCESTRY;
    uint256 public immutable REFLECTION_CONFIRMATIONS;
    bytes32 public immutable CHAIN_BINDING;
    /// Unix time of the Ethereum beacon chain's slot 0 (a constant of the chain: mainnet 1606824023).
    uint256 public immutable ETH_GENESIS_TIME;

    // ─────────────────────────── storage ───────────────────────────
    // Slots 0..3 are read by the Ethereum-reflection guest (storage proofs); do not reorder. Tested in BridgeGate.t.sol.
    // Slots 4 and up are in the order below. Only what a client needs to build the next proof or a mint has a getter (code is paid
    // for by the byte on some chains, and the gate must fit one transaction there); the rest is internal and readable by slot
    // (`eth_getStorageAt`; the layout is pinned by BridgeGate.t.sol `test_storageLayoutIsPinned`). The constants are in the source.

    /// 0: claimId -> destCommitment (the storage anchor the reflection proves).
    mapping(bytes32 => bytes32) public crossOutCommitment;
    /// 1: claimId -> units crossed out (the Bitcoin note's value; its commitment must be units * H).
    mapping(bytes32 => uint64) internal crossOutUnits;
    /// 2: index -> claimId (enumerable log the reflection folds contiguously).
    mapping(uint256 => bytes32) public crossOutAt;
    /// 3: number of cross-outs recorded.
    uint64 public crossOutCount;

    /// bridgeId -> units the gate holds for it (crossed out, not yet minted back).
    mapping(bytes32 => uint256) public escrowUnits;
    mapping(bytes32 => uint256) public poolAssetOf; // bridgeId -> pool asset id (0 = not listed)
    mapping(uint256 => bytes32) public bridgeIdOf; // pool asset id -> bridgeId (0 = not listed)
    mapping(bytes32 => bool) public minted; // burnId -> minted

    mapping(bytes32 => bool) internal knownBitcoinRoot;
    bytes32 internal knownBitcoinBurnRoot;
    bytes32 public knownReflectionDigest;
    bytes32 public lastReflectionBlockHash;
    uint64 internal lastRelayHeight;
    Ancestry internal ancestry;
    /// every burn root an attested reflection has recorded. The burn set only grows (the reflection digest chain is
    /// append-only), so a mint proved against an earlier root stays valid; `minted[burnId]` is the replay guard.
    mapping(bytes32 => bool) internal knownBurnRoot;
    /// cross-outs the latest attested reflection covers. Only claims below this have been folded into the Bitcoin pool.
    uint64 public attestedCrossOutCount;
    /// The anchor batches are checked against: a matured relay anchor that stood on the canonical chain for ANCHOR_DWELL
    /// Ethereum blocks (the genesis anchor until the first `noteAnchor` pair). It counts only while it is still the
    /// matured anchor or an ancestor of it within ANCHOR_MAX_AGE.
    bytes32 internal settledAnchor;
    /// The matured anchor waiting out its dwell, and the Ethereum block it was first seen at. Nothing replaces it while it
    /// waits on the canonical chain, so a caller cannot restart its clock.
    bytes32 internal pendingAnchor;
    uint64 internal pendingSince;
    /// The Ethereum block of the latest attestation (zero until the first one).
    uint64 internal lastAttestBlock;

    bool transient _locked;
    /// True only while `crossOut` has the pool paying this gate its exit, so ETH the pool sends for any other spend
    /// (a plain transaction that names the gate as recipient or relayer) is refused instead of stranded here.
    bool transient _expectingEth;

    // ─────────────────────────── events / errors ───────────────────────────

    event Listed(bytes32 indexed bridgeId, address indexed token, uint256 poolAsset);
    event CrossOutRecorded(bytes32 indexed claimId, bytes32 destCommitment, bytes32 indexed bridgeId, uint64 units);
    event Minted(bytes32 indexed burnId, bytes32 indexed bridgeId, uint64 unitsOut, uint64 fee, uint256 inner);
    event ReflectionAttested(bytes32 newDigest, uint64 bitcoinHeight, bytes32 tip);
    event AnchorNoted(bytes32 indexed anchor);
    event AnchorSettled(bytes32 indexed anchor);

    error Locked();
    error ZeroAddress();
    error BadConfig();
    error NotListed();
    error NotPoolAsset();
    error NotForThisGate();
    error BadDestination();
    error ZeroUnits();
    error ShortArrival();
    error OnlyPool();
    error ChainMismatch();
    error StaleReflectionDigest();
    error StaleRelayProof();
    error ZeroRoot();
    error CrossOutCountMismatch();
    error UnanchoredReflection();
    error BadVersion();
    error UnknownBurnRoot();
    error UnknownPoolRoot();
    error AlreadyMinted();
    error InsufficientEscrow();
    error BadMemos();
    error BadPublicValues();
    error BadMemo();
    error ZeroSteps();
    error EmptyBatch();
    error HeightMismatch();
    error LaneStale();
    error StaleEthState();

    modifier locked() {
        if (_locked) revert Locked();
        _locked = true;
        _;
        _locked = false;
    }

    constructor(
        ShieldedPoolV2 pool_,
        IGateSP1Verifier sp1Verifier_,
        bytes32 relayVKey_,
        bytes32 mintVKey_,
        IGateRelay headerRelay_,
        uint256 reflectionConfirmations_,
        bytes32 genesisAnchor_,
        bytes32 genesisDigest_,
        uint256 ethGenesisTime_,
        IGateAncestry ancestry_
    ) {
        if (
            address(pool_) == address(0) || address(sp1Verifier_) == address(0) || address(headerRelay_) == address(0)
                || address(ancestry_) == address(0)
        ) revert ZeroAddress();
        if (relayVKey_ == 0 || mintVKey_ == 0 || genesisAnchor_ == 0 || genesisDigest_ == 0) revert BadConfig();
        if (reflectionConfirmations_ == 0 || reflectionConfirmations_ > MAX_REFLECTION_CONFIRMATIONS) revert BadConfig();
        if (ethGenesisTime_ == 0 || ethGenesisTime_ > block.timestamp) revert BadConfig();
        ETH_GENESIS_TIME = ethGenesisTime_;
        POOL = pool_;
        SP1_VERIFIER = sp1Verifier_;
        RELAY_VKEY = relayVKey_;
        MINT_VKEY = mintVKey_;
        HEADER_RELAY = headerRelay_;
        ANCESTRY = ancestry_;
        REFLECTION_CONFIRMATIONS = reflectionConfirmations_;
        CHAIN_BINDING = keccak256(abi.encodePacked(block.chainid, address(this)));
        lastReflectionBlockHash = genesisAnchor_;
        knownReflectionDigest = genesisDigest_;
        settledAnchor = genesisAnchor_;
        // The lane never goes back past its own genesis: a first batch whose tip sits below the genesis anchor is stale.
        lastRelayHeight = uint64(headerRelay_.blockHeight(genesisAnchor_));
        // The lane's clock starts at deployment: a lane whose FIRST proof never comes (an unbuildable guest, an outage, a chain the
        // Ethereum-reflection guest cannot read) stops taking cross-outs MAX_LANE_STALE blocks after deployment, as one that
        // stopped later does. Zero used to mean "never attested, always open".
        lastAttestBlock = uint64(block.number);
    }

    /// The pool pays this gate an ETH exit only inside `crossOut`; any other ETH is refused, so none can be stranded.
    receive() external payable {
        if (msg.sender != address(POOL) || !_expectingEth) revert OnlyPool();
    }

    // ─────────────────────────── listing ───────────────────────────

    /// @notice Lists a token the pool already lists. Open to anyone; the bridge id is scoped to this gate:
    ///         sha256("tacit-evm-token-v2" || uint64 chainid || gate || token), token = address(0) for ETH.
    function list(address token) external returns (bytes32 bridgeId) {
        uint256 asset = POOL.assetOfToken(token);
        if (asset == 0) revert NotPoolAsset();
        bridgeId = bridgeIdFor(token);
        if (poolAssetOf[bridgeId] == 0) {
            poolAssetOf[bridgeId] = asset;
            bridgeIdOf[asset] = bridgeId;
            emit Listed(bridgeId, token, asset);
        }
    }

    function bridgeIdFor(address token) public view returns (bytes32) {
        return sha256(abi.encodePacked("tacit-evm-token-v2", uint64(block.chainid), address(this), token));
    }

    // ─────────────────────────── ETH -> Bitcoin ───────────────────────────

    /// @notice Crosses a private balance out to Bitcoin. `t` is an ordinary pool spend with this gate as recipient and
    ///         caller and `exitData = abi.encode(destCommitment)`, so the destination is bound by the proof (a relayer
    ///         cannot swap it). The exit is held in escrow and recorded; Bitcoin mints a note worth `exit` units. Refused
    ///         (`LaneStale`) once the lane has attested before but not within MAX_LANE_STALE blocks: a deposit is only worth
    ///         anything if a later attestation folds it, and a lane that has stopped attesting (for example at a consensus
    ///         fork the Ethereum-reflection guest cannot read) would hold it for ever. Anyone can attest to reopen it.
    function crossOut(ShieldedPoolV2.Transaction calldata t) external locked returns (bytes32 claimId) {
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisGate();
        if (block.number > uint256(lastAttestBlock) + MAX_LANE_STALE) revert LaneStale();
        if (t.exit == 0) revert ZeroUnits();
        if (t.exitData.length != 32) revert BadDestination();
        bytes32 destCommitment = abi.decode(t.exitData, (bytes32));
        if (destCommitment == 0) revert BadDestination();
        bytes32 bridgeId = bridgeIdOf[t.asset];
        if (bridgeId == 0) revert NotListed();

        address token = POOL.tokenOf(t.asset);
        uint256 amount = uint256(t.exit) * POOL.unitOf(t.asset);
        uint256 before = _balance(token);
        _expectingEth = true;
        POOL.transact(t);
        _expectingEth = false;
        if (_balance(token) - before != amount) revert ShortArrival();

        escrowUnits[bridgeId] += t.exit;
        claimId = keccak256(abi.encodePacked(DEST_CHAIN_BITCOIN, destCommitment, t.nf[0], bridgeId));
        crossOutCommitment[claimId] = destCommitment;
        crossOutUnits[claimId] = t.exit;
        crossOutAt[crossOutCount] = claimId;
        unchecked {
            ++crossOutCount;
        }
        emit CrossOutRecorded(claimId, destCommitment, bridgeId, t.exit);
    }

    // ─────────────────────────── reflection ───────────────────────────

    /// @notice Advances the attested Bitcoin state with a relay-guest proof. Permissionless.
    function attestReflection(bytes calldata publicValues, bytes calldata proof) external locked {
        SP1_VERIFIER.verifyProof(RELAY_VKEY, publicValues, proof);
        ReflectionPV memory r = abi.decode(publicValues, (ReflectionPV));
        if (r.chainBinding != CHAIN_BINDING) revert ChainMismatch();
        if (r.priorDigest != knownReflectionDigest) revert StaleReflectionDigest();
        if (r.newDigest == 0) revert StaleReflectionDigest();
        // The guest folds at least one header, so a batch always ends on a block after the one it started from.
        if (r.bitcoinTipHash == r.bitcoinPrevHash) revert EmptyBatch();
        if (r.bitcoinPoolRoot == 0 || r.bitcoinBurnRoot == 0) revert ZeroRoot();
        // The proof folds the cross-outs recorded as of an Ethereum slot that is already finalized, so cross-outs that
        // landed since are not in it. It covers a prefix of the log: never fewer than the last attestation (the lane
        // does not go backwards) and never more than exist.
        if (r.crossOutCount < attestedCrossOutCount || r.crossOutCount > crossOutCount) revert CrossOutCountMismatch();
        // The finalized slot the proof read the cross-outs at is a real, recent one: its time (never later than now) is at most
        // MAX_ETH_FINALIZED_AGE before this block.
        uint256 slotTime = ETH_GENESIS_TIME + uint256(r.ethFinalizedSlot) * SECONDS_PER_SLOT;
        if (slotTime > block.timestamp || block.timestamp - slotTime > MAX_ETH_FINALIZED_AGE) revert StaleEthState();
        bytes32 matured = _maturedAnchor();
        _anchor(r.bitcoinPrevHash, r.bitcoinTipHash, _settledAnchor(matured));
        // The height the proof commits is the height the relay holds for that block, so the monotonic height guard below
        // is measured on the relay's own numbers and not only on the prover's.
        if (r.bitcoinHeight != HEADER_RELAY.blockHeight(r.bitcoinTipHash)) revert HeightMismatch();
        if (r.bitcoinHeight < lastRelayHeight) revert StaleRelayProof();

        lastReflectionBlockHash = r.bitcoinTipHash;
        lastRelayHeight = r.bitcoinHeight;
        knownBitcoinRoot[r.bitcoinPoolRoot] = true;
        knownBitcoinBurnRoot = r.bitcoinBurnRoot;
        knownBurnRoot[r.bitcoinBurnRoot] = true;
        attestedCrossOutCount = r.crossOutCount;
        knownReflectionDigest = r.newDigest;
        lastAttestBlock = uint64(block.number);
        emit ReflectionAttested(r.newDigest, r.bitcoinHeight, r.bitcoinTipHash);
        _note(matured);
    }

    /// @notice Starts, or completes, the dwell of the relay's current matured anchor. Permissionless and idempotent: the
    ///         first call records the anchor and the Ethereum block it was seen at; a later call, once ANCHOR_DWELL
    ///         blocks have passed with that anchor still on the canonical chain, settles it. A pending anchor the relay
    ///         has since orphaned (or that trails the matured one by more than ANCHOR_MAX_AGE) is dropped and the current one
    ///         starts over. Every attestation also calls this.
    function noteAnchor() external {
        _note(_maturedAnchor());
    }

    function _note(bytes32 matured) internal {
        bytes32 p = pendingAnchor;
        if (p != 0 && _isAncestorWithin(p, matured, ANCHOR_MAX_AGE)) {
            if (block.number < uint256(pendingSince) + ANCHOR_DWELL) return;
            settledAnchor = p;
            emit AnchorSettled(p);
        }
        if (p != matured) {
            pendingAnchor = matured;
            pendingSince = uint64(block.number);
            emit AnchorNoted(matured);
        }
    }

    /// The settled anchor, valid only while it is still the matured anchor or an ancestor of it within ANCHOR_MAX_AGE.
    function _settledAnchor(bytes32 matured) internal view returns (bytes32 s) {
        s = settledAnchor;
        if (!_isAncestorWithin(s, matured, ANCHOR_MAX_AGE)) revert UnanchoredReflection();
    }

    /// Anchors a reflection batch to canonical Bitcoin. Two independent gates:
    ///   * CONTINUITY: `prev` must equal the last attested tip EXACTLY. This is the append-only cursor: no skipping,
    ///     reordering or replay.
    ///   * CANONICALITY + MATURITY + DWELL: `tip` must be the settled anchor (a matured relay anchor, the relay tip walked
    ///     back REFLECTION_CONFIRMATIONS, that has stood on the canonical chain for ANCHOR_DWELL Ethereum blocks) or an
    ///     ancestor of it within REFLECTION_MAX_LAG, so only the relay's own fork choice decides which chain is
    ///     canonical, every folded effect is buried, and a fork the relay adopted a moment ago is never attestable.
    ///     A lane further behind anchors to the recovery checkpoint instead (see `advanceReflectionAncestry`).
    function _anchor(bytes32 prev, bytes32 tip, bytes32 settled) internal view {
        if (prev != lastReflectionBlockHash || tip == 0) revert UnanchoredReflection();
        bytes32 checkpoint = ancestry.checkpoint;
        bool ok = checkpoint == 0
            ? _isAnchorOrAncestor(tip, settled)
            : ANCESTRY.anchored(HEADER_RELAY, tip, settled, checkpoint, ancestry.anchor);
        if (!ok) revert UnanchoredReflection();
    }

    /// @notice Recovery for a lane more than REFLECTION_MAX_LAG blocks behind the settled anchor, where a batch from
    ///         the last reflected block could otherwise land only by spanning the whole excess in one proof. The
    ///         checkpoint is the canonical block at height(lastReflected) + REFLECTION_MAX_LAG, the deepest one a
    ///         batch starting there can still reach, and batch tips are checked against it instead of the anchor.
    ///         Each call walks at most `maxSteps` (1..REFLECTION_MAX_LAG; the full walk reads about two thousand relay
    ///         slots) parents from the settled anchor toward that height, keeping its progress in `cursor`, and
    ///         promotes the block it reaches to the checkpoint only on arrival, so the usable checkpoint changes only
    ///         to the best one for the lane's position and a caller can never swap it for a worse one. The target is
    ///         fixed by chain state, so any caller moves the walk the same way, and smaller steps only take more calls
    ///         to arrive at the same place. Canonicality is unchanged: every step is a parent walk from a settled
    ///         anchor, and a checkpoint or cursor counts only while that anchor is still the settled anchor or an
    ///         ancestor of it. The walk itself is `ANCESTRY`'s (a stateless view); the gate keeps what it returns.
    ///         Permissionless.
    function advanceReflectionAncestry(uint256 maxSteps) external {
        if (maxSteps == 0) revert ZeroSteps();
        ancestry = ANCESTRY.advance(
            HEADER_RELAY,
            lastReflectionBlockHash,
            _settledAnchor(_maturedAnchor()),
            ancestry,
            maxSteps > REFLECTION_MAX_LAG ? REFLECTION_MAX_LAG : maxSteps
        );
    }

    function _maturedAnchor() internal view returns (bytes32 matured) {
        matured = HEADER_RELAY.tip();
        for (uint256 i; i < REFLECTION_CONFIRMATIONS; ++i) {
            if (matured == 0) revert UnanchoredReflection();
            matured = HEADER_RELAY.blockParent(matured);
        }
        if (matured == 0) revert UnanchoredReflection();
    }

    function _isAnchorOrAncestor(bytes32 h, bytes32 anchor) internal view returns (bool) {
        return _isAncestorWithin(h, anchor, REFLECTION_MAX_LAG);
    }

    /// True iff `h == anchor` or `h` is within `limit` parents of `anchor`. The walk only descends the relay's canonical
    /// chain, so an orphaned block is never reachable however large the bound is, and a block at or above `anchor` is
    /// never reachable at all, which keeps the maturity (upper) bound absolute.
    function _isAncestorWithin(bytes32 h, bytes32 anchor, uint256 limit) internal view returns (bool) {
        if (h == 0) return false;
        if (h == anchor) return true;
        bytes32 walk = anchor;
        for (uint256 i; i < limit; ++i) {
            walk = HEADER_RELAY.blockParent(walk);
            if (walk == 0) return false;
            if (walk == h) return true;
        }
        return false;
    }

    // ─────────────────────────── Bitcoin -> ETH ───────────────────────────

    /// @notice Mints private notes for Bitcoin burns. `memos[i]` is the pool memo for `mints[i]` (empty or MEMO_BYTES) and
    ///         must hash to the `memoHash` the burn committed, so a submitter can neither strip nor swap the memo that
    ///         lets the recipient find and spend the note. Anyone may submit; the proof fixes the destination note and
    ///         the memo, and the burner fixes the fee and who gets it (`feeTo`, or the submitter when the burner left it
    ///         zero), so copying a proof from the mempool and sending it first earns the copier nothing.
    function bridgeMint(bytes calldata publicValues, bytes calldata proof, bytes[] calldata memos) external locked {
        SP1_VERIFIER.verifyProof(MINT_VKEY, publicValues, proof);
        MintPV calldata p = _mintPV(publicValues);
        if (p.version != MINT_VERSION) revert BadVersion();
        if (p.chainBinding != CHAIN_BINDING) revert ChainMismatch();
        if (!knownBurnRoot[p.bitcoinBurnRoot]) revert UnknownBurnRoot();
        if (!knownBitcoinRoot[p.bitcoinPoolRoot]) revert UnknownPoolRoot();
        if (memos.length != p.mints.length) revert BadMemos();

        for (uint256 i; i < p.mints.length; ++i) {
            Mint calldata m = p.mints[i];
            if (keccak256(memos[i]) != m.memoHash) revert BadMemo();
            if (minted[m.burnId]) revert AlreadyMinted();
            minted[m.burnId] = true;
            if (m.unitsOut == 0) revert ZeroUnits();
            uint256 asset = poolAssetOf[m.bridgeId];
            if (asset == 0) revert NotListed();
            uint256 total = uint256(m.unitsOut) + m.fee;
            if (total > escrowUnits[m.bridgeId]) revert InsufficientEscrow();
            escrowUnits[m.bridgeId] -= total;

            address token = POOL.tokenOf(asset);
            uint256 unit = POOL.unitOf(asset);
            uint256 amount = uint256(m.unitsOut) * unit;
            if (token == address(0)) {
                POOL.shield{value: amount}(asset, m.unitsOut, m.inner, memos[i]);
            } else {
                token.safeApproveWithRetry(address(POOL), amount);
                POOL.shield(asset, m.unitsOut, m.inner, memos[i]);
            }
            emit Minted(m.burnId, m.bridgeId, m.unitsOut, m.fee, m.inner);
            if (m.fee != 0) _pay(token, m.feeTo == address(0) ? msg.sender : m.feeTo, uint256(m.fee) * unit);
        }
    }

    // ─────────────────────────── internals ───────────────────────────

    /// The mint public values in place in calldata (no copy into memory). They are exactly the bytes the SP1 proof was
    /// made over, so they are the guest's own canonical encoding; the struct's leading word is the offset of its body.
    /// The shape is checked here as well, so the read never depends on the proof alone: the struct's five head words and the
    /// `mints` array (its length word and every element) all lie inside `publicValues`.
    function _mintPV(bytes calldata publicValues) internal pure returns (MintPV calldata p) {
        bool ok;
        assembly ("memory-safe") {
            let len := publicValues.length
            let base := publicValues.offset
            ok := iszero(lt(len, 192)) // the offset word, then the five head words
            let off := 0
            let arr := 0
            if ok {
                off := calldataload(base)
                ok := iszero(gt(off, sub(len, 160))) // the head words fit after the offset
            }
            if ok {
                arr := calldataload(add(base, add(off, 128)))
                ok := iszero(gt(arr, sub(sub(len, off), 32))) // the array's length word fits
            }
            if ok {
                // and so do its elements
                ok := iszero(gt(calldataload(add(base, add(off, arr))), div(sub(sub(sub(len, off), arr), 32), MINT_BYTES)))
            }
            p := add(base, off)
        }
        if (!ok) revert BadPublicValues();
    }

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : token.balanceOf(address(this));
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) to.safeTransferETH(amount);
        else token.safeTransfer(to, amount);
    }
}
