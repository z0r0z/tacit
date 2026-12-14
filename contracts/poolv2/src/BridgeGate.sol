// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ShieldedPoolV2} from "./ShieldedPoolV2.sol";

interface IGateSP1Verifier {
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

interface IGateRelay {
    function tip() external view returns (bytes32);
    function blockParent(bytes32 blockHash) external view returns (bytes32);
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
///         deep. KNOWN GAP versus v1: no checkpoint recovery for a lane more than REFLECTION_MAX_LAG blocks behind
///         (v1's `advanceAncestry`); such a lane halts here. Do not deploy before that is decided.
contract BridgeGate {
    using SafeTransferLib for address;

    // ─────────────────────────── types ───────────────────────────

    /// What the relay guest commits per attested reflection batch (this gate's own, minimal: no cBTC, no fast lane).
    struct ReflectionPV {
        bytes32 chainBinding; // keccak(chainid, gate)
        bytes32 priorDigest; // must equal knownReflectionDigest
        bytes32 newDigest;
        bytes32 bitcoinPrevHash; // must equal lastReflectionBlockHash
        bytes32 bitcoinTipHash; // must be the matured relay anchor or an ancestor within REFLECTION_MAX_LAG
        uint64 bitcoinHeight;
        bytes32 bitcoinPoolRoot; // marked canonical: a mint proves burned-note membership against a known pool root
        bytes32 bitcoinBurnRoot; // the bridge-burn set a mint proves membership against
        uint64 crossOutCount; // cross-outs the reflection folded: must equal this gate's live count
    }

    struct Mint {
        bytes32 bridgeId;
        bytes32 burnId; // one mint per burn
        uint64 unitsOut; // units shielded into the pool
        uint64 fee; // units paid to the submitter (pinned by the burner through destCommitment)
        uint256 inner; // the pool note's secret commitment (below R; the pool re-checks)
    }

    struct MintPV {
        uint16 version;
        bytes32 chainBinding;
        bytes32 bitcoinBurnRoot; // must equal knownBitcoinBurnRoot
        bytes32 bitcoinPoolRoot; // must be a known pool root
        Mint[] mints;
    }

    // ─────────────────────────── constants ───────────────────────────

    uint16 public constant DEST_CHAIN_BITCOIN = 1;
    uint16 public constant MINT_VERSION = 1;
    uint256 public constant MEMO_BYTES = 1152;
    /// How far below the matured anchor a batch tip may sit (about two weeks of Bitcoin blocks).
    uint256 public constant REFLECTION_MAX_LAG = 2016;
    uint256 public constant MAX_REFLECTION_CONFIRMATIONS = 144;

    // ─────────────────────────── immutables ───────────────────────────

    ShieldedPoolV2 public immutable POOL;
    IGateSP1Verifier public immutable SP1_VERIFIER;
    bytes32 public immutable RELAY_VKEY; // relay guest program key (reflection batches)
    bytes32 public immutable MINT_VKEY; // mint guest program key
    IGateRelay public immutable HEADER_RELAY;
    uint256 public immutable REFLECTION_CONFIRMATIONS;
    bytes32 public immutable CHAIN_BINDING;

    // ─────────────────────────── storage ───────────────────────────
    // Slots 0..3 are read by the Ethereum-reflection guest (storage proofs); do not reorder. Tested in BridgeGate.t.sol.

    /// 0: claimId -> destCommitment (the storage anchor the reflection proves).
    mapping(bytes32 => bytes32) public crossOutCommitment;
    /// 1: claimId -> units crossed out (the Bitcoin note's value; its commitment must be units * G).
    mapping(bytes32 => uint64) public crossOutUnits;
    /// 2: index -> claimId (enumerable log the reflection folds contiguously).
    mapping(uint256 => bytes32) public crossOutAt;
    /// 3: number of cross-outs recorded.
    uint64 public crossOutCount;

    /// bridgeId -> units the gate holds for it (crossed out, not yet minted back).
    mapping(bytes32 => uint256) public escrowUnits;
    mapping(bytes32 => uint256) public poolAssetOf; // bridgeId -> pool asset id (0 = not listed)
    mapping(uint256 => bytes32) public bridgeIdOf; // pool asset id -> bridgeId (0 = not listed)
    mapping(bytes32 => bool) public minted; // burnId -> minted

    mapping(bytes32 => bool) public knownBitcoinRoot;
    bytes32 public knownBitcoinBurnRoot;
    bytes32 public knownReflectionDigest;
    bytes32 public lastReflectionBlockHash;
    uint64 public lastRelayHeight;

    bool transient _locked;

    // ─────────────────────────── events / errors ───────────────────────────

    event Listed(bytes32 indexed bridgeId, address indexed token, uint256 poolAsset);
    event CrossOutRecorded(bytes32 indexed claimId, bytes32 destCommitment, bytes32 indexed bridgeId, uint64 units);
    event Minted(bytes32 indexed burnId, bytes32 indexed bridgeId, uint64 unitsOut, uint64 fee, uint256 inner);
    event ReflectionAttested(bytes32 newDigest, uint64 bitcoinHeight, bytes32 tip);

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
    error StaleBurnRoot();
    error UnknownPoolRoot();
    error AlreadyMinted();
    error InsufficientEscrow();
    error BadMemos();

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
        bytes32 genesisDigest_
    ) {
        if (
            address(pool_) == address(0) || address(sp1Verifier_) == address(0) || address(headerRelay_) == address(0)
        ) revert ZeroAddress();
        if (relayVKey_ == 0 || mintVKey_ == 0 || genesisAnchor_ == 0 || genesisDigest_ == 0) revert BadConfig();
        if (reflectionConfirmations_ == 0 || reflectionConfirmations_ > MAX_REFLECTION_CONFIRMATIONS) revert BadConfig();
        POOL = pool_;
        SP1_VERIFIER = sp1Verifier_;
        RELAY_VKEY = relayVKey_;
        MINT_VKEY = mintVKey_;
        HEADER_RELAY = headerRelay_;
        REFLECTION_CONFIRMATIONS = reflectionConfirmations_;
        CHAIN_BINDING = keccak256(abi.encodePacked(block.chainid, address(this)));
        lastReflectionBlockHash = genesisAnchor_;
        knownReflectionDigest = genesisDigest_;
    }

    /// The pool pays exits (ETH) and nothing else may send ETH here.
    receive() external payable {
        if (msg.sender != address(POOL)) revert OnlyPool();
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
    ///         cannot swap it). The exit is held in escrow and recorded; Bitcoin mints a note worth `exit` units.
    function crossOut(ShieldedPoolV2.Transaction calldata t) external locked returns (bytes32 claimId) {
        if (t.recipient != address(this) || t.caller != address(this)) revert NotForThisGate();
        if (t.exit == 0) revert ZeroUnits();
        if (t.exitData.length != 32) revert BadDestination();
        bytes32 destCommitment = abi.decode(t.exitData, (bytes32));
        if (destCommitment == 0) revert BadDestination();
        bytes32 bridgeId = bridgeIdOf[t.asset];
        if (bridgeId == 0) revert NotListed();

        address token = POOL.tokenOf(t.asset);
        uint256 amount = uint256(t.exit) * POOL.unitOf(t.asset);
        uint256 before = _balance(token);
        POOL.transact(t);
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
    function attestReflection(bytes calldata publicValues, bytes calldata proof) external {
        SP1_VERIFIER.verifyProof(RELAY_VKEY, publicValues, proof);
        ReflectionPV memory r = abi.decode(publicValues, (ReflectionPV));
        if (r.chainBinding != CHAIN_BINDING) revert ChainMismatch();
        if (r.priorDigest != knownReflectionDigest) revert StaleReflectionDigest();
        if (r.newDigest == 0) revert StaleReflectionDigest();
        if (r.bitcoinHeight < lastRelayHeight) revert StaleRelayProof();
        if (r.bitcoinPoolRoot == 0 || r.bitcoinBurnRoot == 0) revert ZeroRoot();
        if (r.crossOutCount != crossOutCount) revert CrossOutCountMismatch();
        _anchor(r.bitcoinPrevHash, r.bitcoinTipHash);

        lastReflectionBlockHash = r.bitcoinTipHash;
        lastRelayHeight = r.bitcoinHeight;
        knownBitcoinRoot[r.bitcoinPoolRoot] = true;
        knownBitcoinBurnRoot = r.bitcoinBurnRoot;
        knownReflectionDigest = r.newDigest;
        emit ReflectionAttested(r.newDigest, r.bitcoinHeight, r.bitcoinTipHash);
    }

    /// Continuity (`prev` is exactly the last attested tip) and canonicality + maturity (`tip` is the relay's tip walked
    /// back REFLECTION_CONFIRMATIONS, or an ancestor of it within REFLECTION_MAX_LAG).
    function _anchor(bytes32 prev, bytes32 tip) internal view {
        if (prev != lastReflectionBlockHash || tip == 0) revert UnanchoredReflection();
        bytes32 matured = HEADER_RELAY.tip();
        for (uint256 i; i < REFLECTION_CONFIRMATIONS; ++i) {
            if (matured == 0) revert UnanchoredReflection();
            matured = HEADER_RELAY.blockParent(matured);
        }
        if (matured == 0) revert UnanchoredReflection();
        if (tip == matured) return;
        bytes32 walk = matured;
        for (uint256 i; i < REFLECTION_MAX_LAG; ++i) {
            walk = HEADER_RELAY.blockParent(walk);
            if (walk == 0) revert UnanchoredReflection();
            if (walk == tip) return;
        }
        revert UnanchoredReflection();
    }

    // ─────────────────────────── Bitcoin -> ETH ───────────────────────────

    /// @notice Mints private notes for Bitcoin burns. `memos[i]` is the pool memo for `mints[i]` (empty or MEMO_BYTES).
    ///         Anyone may submit; the proof fixes the destination note, and the burner fixes the fee.
    function bridgeMint(bytes calldata publicValues, bytes calldata proof, bytes[] calldata memos) external locked {
        SP1_VERIFIER.verifyProof(MINT_VKEY, publicValues, proof);
        MintPV memory p = abi.decode(publicValues, (MintPV));
        if (p.version != MINT_VERSION) revert BadVersion();
        if (p.chainBinding != CHAIN_BINDING) revert ChainMismatch();
        if (p.bitcoinBurnRoot == 0 || p.bitcoinBurnRoot != knownBitcoinBurnRoot) revert StaleBurnRoot();
        if (!knownBitcoinRoot[p.bitcoinPoolRoot]) revert UnknownPoolRoot();
        if (memos.length != p.mints.length) revert BadMemos();

        for (uint256 i; i < p.mints.length; ++i) {
            Mint memory m = p.mints[i];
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
                token.safeApprove(address(POOL), amount);
                POOL.shield(asset, m.unitsOut, m.inner, memos[i]);
            }
            if (m.fee != 0) _pay(token, msg.sender, uint256(m.fee) * unit);
            emit Minted(m.burnId, m.bridgeId, m.unitsOut, m.fee, m.inner);
        }
    }

    // ─────────────────────────── internals ───────────────────────────

    function _balance(address token) internal view returns (uint256) {
        return token == address(0) ? address(this).balance : token.balanceOf(address(this));
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) to.safeTransferETH(amount);
        else token.safeTransfer(to, amount);
    }
}
