// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {Poseidon2BLS} from "./Poseidon2BLS.sol";

interface IPoolV2Hasher {
    function h2(uint256 tag, uint256 a, uint256 b) external view returns (uint256);
    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external view returns (uint256);
    function insertPair(uint256 left, uint256 right, uint256 index, uint256[31] calldata frontier)
        external
        view
        returns (uint256 root, uint256[31] memory nodes);
}

interface IPoolV2Verifier {
    /// Groth16 over BLS12-381 (EIP-2537) for transact.circom; false for any public input >= R.
    function verifyProof(bytes calldata proof, uint256[8] calldata pub) external view returns (bool);
}

/// @title ShieldedPoolV2
/// @notice A shielded pool with no owner: no admin, pause, upgrade or retire. Design: confidential pool v2 (§4-§5).
///         ETH is fixed at deploy (v1's tETH id), and so is txBTC (id 5) when the deploy is given a PraxisPool (the deploy script refuses to
///         omit it unless told to, because anyone could then list the real txBTC token under another id). Any other plain ERC-20 is listed by anyone with
///         `register`, the way v1's `registerWrappedAuto` lists one: its id and unit are derived from the token, never chosen
///         by the caller, and a listing can never be changed or removed.
///
///         A note is a leaf h3(LEAF; asset, v, inner) in one depth-32 tree shared by every asset, v in units (< 2^64).
///         `shield` takes units of an asset from anyone, any contract included, and inserts the leaf it computes from
///         them. `transact` spends one or two notes with a proof, creates up to two, and may pay part of the value
///         out: `exit` units to `recipient` and `fee` units to `relayer`, both by plain transfer before it returns.
///
///         The proof covers [root, asset, nf0, nf1, out0, out1, exit + fee, extHash]; extHash (extHashOf) binds the
///         fields the circuit does not see: chain, pool, recipient, exit, relayer, fee, caller and the hashes of both
///         memos and of exitData. exitData is opaque here: a router named as recipient reads it after the payout.
///         A non-zero `caller` is the only address that may submit the transaction (a router, so that nobody can
///         pay the router without running it).
///
///         There is no deposit cap: what the pool holds for an asset is bounded only by what people shield. Each note's
///         value is below 2^64 units and the proof keeps every spend within the notes it names, so no spend can pay out
///         more than the notes behind it.
contract ShieldedPoolV2 {
    using SafeTransferLib for address;

    uint256 public constant R = Poseidon2BLS.R;
    uint256 public constant DEPTH = 32;
    uint256 public constant MEMO_BYTES = 1152;
    uint256 internal constant TAG_LEAF = 3;

    struct AssetConfig {
        uint256 id; // ETH: v1's tETH id (0x3cba71e1...126f34), txBTC: 5; below R. Starfish V2 has its own ids (V2DepositRouter maps them)
        address token; // address(0) = ETH
        uint256 unit; // base units (wei) per note unit; ETH and txBTC: 1e10; below 2^64
    }

    struct Asset {
        address token;
        uint256 unit;
    }

    /// One slot per listed asset: unit 0 means not listed.
    struct Stored {
        address token;
        uint64 unit;
    }

    struct Transaction {
        bytes proof; // 512 bytes: A (G1) || B (G2) || C (G1), EIP-2537 encoding
        uint256 root;
        uint256 asset;
        uint256[2] nf; // 0 = empty input slot; slot 0 is never empty
        uint256[2] out; // 0 = empty output slot
        address recipient;
        uint64 exit;
        address relayer;
        uint64 fee;
        address caller; // 0 = anyone may submit
        bytes memo0; // MEMO_BYTES for a non-empty output, empty otherwise
        bytes memo1;
        bytes exitData;
    }

    IPoolV2Verifier public immutable verifier;
    IPoolV2Hasher public immutable hasher;
    /// asset id -> its token and unit (unit 0 = not listed).
    mapping(uint256 => Stored) internal _assets;
    /// token -> its asset id (0 = not listed); ETH is address(0).
    mapping(address => uint256) public assetOfToken;
    uint256[] internal _ids;

    /// Units of each asset the pool holds for its notes: shields in, exits and fees out.
    mapping(uint256 => uint256) public held;
    mapping(uint256 => bool) public spent;
    mapping(uint256 => bool) public knownRoot;
    uint256 public root;
    uint256 public nextIndex;
    /// _frontier[l] = the newest full left subtree's root at level l (1..31).
    uint256[DEPTH] internal _frontier;

    bool transient _locked;

    event Shielded(
        uint256 indexed asset, address indexed from, uint256 leaf, uint256 index, uint64 units, uint256 inner, bytes memo
    );
    event Transacted(
        uint256 indexed asset, uint256 nf0, uint256 nf1, uint256 out0, uint256 out1, uint256 index, bytes memo0, bytes memo1
    );
    event AssetListed(uint256 indexed asset, address indexed token, uint256 unit);
    event Exited(
        uint256 indexed asset, address indexed recipient, uint64 exit, address relayer, uint64 fee, address caller, bytes exitData
    );

    error BadConfig();
    error UnknownAsset();
    error BadToken();
    error AlreadyListed();
    error Locked();
    error NotField();
    error ZeroUnits();
    error WrongValue();
    error ShortArrival();
    error BadMemo();
    error NotCaller();
    error UnknownRoot();
    error NoInput();
    error DuplicateNullifier();
    error Spent();
    error DeadEnd();
    error InvalidProof();
    error TreeFull();

    modifier locked() {
        if (_locked) revert Locked();
        _locked = true;
        _;
        _locked = false;
    }

    /// @dev Only plain ERC-20s are safe to list: exact transfers, no rebasing, no pause or blocklist, no upgrade. A token
    ///      that can change a balance or freeze the pool's address leaves `held` above the real balance (the last to
    ///      exit is short) or freezes every exit of that asset. The accounting is per asset, so a bad token harms only
    ///      the holders of its own notes, never another asset. A token that pays out less than it was sent is refused at
    ///      `shield` (ShortArrival). ETH, and txBTC where the deploy lists it, are the intended core list.
    constructor(IPoolV2Verifier verifier_, IPoolV2Hasher hasher_, AssetConfig[] memory assets) {
        if (address(verifier_).code.length == 0 || address(hasher_).code.length == 0) revert BadConfig();
        if (assets.length == 0) revert BadConfig();
        uint256[33] memory z = Poseidon2BLS.zeros();
        // The hasher must be pool v2's Poseidon2: its top node of two empty halves is the empty tree's root.
        if (hasher_.h2(0, z[DEPTH - 1], z[DEPTH - 1]) != z[DEPTH]) revert BadConfig();
        verifier = verifier_;
        hasher = hasher_;
        for (uint256 i; i < assets.length; ++i) {
            AssetConfig memory a = assets[i];
            if (a.id == 0 || a.id >= R || a.unit == 0 || a.unit >= 2 ** 64) revert BadConfig();
            if (a.token != address(0) && a.token.code.length == 0) revert BadConfig();
            if (_assets[a.id].unit != 0 || assetOfToken[a.token] != 0) revert BadConfig();
            _list(a.id, a.token, a.unit);
        }
        root = z[DEPTH];
        knownRoot[root] = true;
    }

    /// @notice Lists an ERC-20 as an asset. Anyone may call it; nothing is chosen by the caller. The id is v1's
    ///         `sha256("tacit-evm-token-v1" || chainid_be8 || token)` reduced into the field. That is v1's id only when the
    ///         hash is below R (about 45% of tokens): otherwise v1's 32-byte id is >= R and does not fit, so the id here is
    ///         v1's id mod R, a different number. Do not match ids across v1, v2 and the Bitcoin side: key a cross-reference
    ///         by the token address. The unit is `10^(decimals - min(decimals, 8))`, so a note is worth at most 8 decimals
    ///         of the token and a shield or exit moves whole units.
    function register(address token) external locked returns (uint256 asset) {
        if (token == address(0) || token.code.length == 0) revert BadToken();
        if (assetOfToken[token] != 0) revert AlreadyListed();
        (bool ok, bytes memory ret) = token.staticcall(abi.encodeWithSignature("decimals()"));
        if (!ok || ret.length < 32) revert BadToken();
        uint256 d = abi.decode(ret, (uint256));
        if (d > 27) revert BadToken(); // the unit must stay below 2^64
        asset = uint256(sha256(abi.encodePacked("tacit-evm-token-v1", uint64(block.chainid), token))) % R;
        if (asset == 0 || _assets[asset].unit != 0) revert AlreadyListed(); // never happens for a real token
        _list(asset, token, 10 ** (d > 8 ? d - 8 : 0));
    }

    function _list(uint256 asset, address token, uint256 unit) internal {
        _assets[asset] = Stored(token, uint64(unit));
        assetOfToken[token] = asset;
        _ids.push(asset);
        emit AssetListed(asset, token, unit);
    }

    // ─────────────────────────── views ───────────────────────────

    /// How many assets are listed, and the id at a position: a bounded way to walk the list (it is open and only
    /// grows, so assetIds() can grow past what one call can return).
    function assetCount() external view returns (uint256) {
        return _ids.length;
    }

    function assetAt(uint256 i) external view returns (uint256) {
        return _ids[i];
    }

    /// The whole list. Fine for tests and small deployments; on a pool with many listings walk it with
    /// assetCount() and assetAt(), or read the AssetListed log.
    function assetIds() external view returns (uint256[] memory) {
        return _ids;
    }

    function unitOf(uint256 asset) public view returns (uint256) {
        return _asset(asset).unit;
    }

    function tokenOf(uint256 asset) public view returns (address) {
        return _asset(asset).token;
    }

    /// @notice The extHash a transaction's proof must carry.
    function extHashOf(Transaction calldata t) public view returns (uint256) {
        bytes memory enc = abi.encode(
            block.chainid,
            address(this),
            t.asset,
            t.recipient,
            t.exit,
            t.relayer,
            t.fee,
            t.caller,
            keccak256(t.memo0),
            keccak256(t.memo1),
            keccak256(t.exitData)
        );
        return uint256(keccak256(enc)) % R;
    }

    // ─────────────────────────── shield ───────────────────────────

    /// @notice Shields `units` of `asset` into a note h3(LEAF; asset, units, inner). Anyone may call it, any contract
    ///         included: ETH comes as msg.value (exactly units * unit), a token is pulled from msg.sender and all of it
    ///         must arrive. `memo` is empty or MEMO_BYTES long.
    function shield(uint256 asset, uint64 units, uint256 inner, bytes calldata memo)
        external
        payable
        locked
        returns (uint256 index)
    {
        Asset memory a = _asset(asset);
        if (units == 0) revert ZeroUnits();
        if (inner >= R) revert NotField();
        if (memo.length != 0 && memo.length != MEMO_BYTES) revert BadMemo();
        held[asset] += units;

        uint256 amount = uint256(units) * a.unit;
        address token = a.token;
        if (token == address(0)) {
            if (msg.value != amount) revert WrongValue();
        } else {
            if (msg.value != 0) revert WrongValue();
            uint256 before = token.balanceOf(address(this));
            token.safeTransferFrom(msg.sender, address(this), amount);
            if (token.balanceOf(address(this)) - before != amount) revert ShortArrival();
        }

        uint256 leaf = hasher.h3(TAG_LEAF, asset, units, inner);
        index = _insert(leaf, 0);
        emit Shielded(asset, msg.sender, leaf, index, units, inner, memo);
    }

    // ─────────────────────────── transact ───────────────────────────

    function transact(Transaction calldata t) external locked {
        Asset memory a = _asset(t.asset);
        if (t.caller != address(0) && msg.sender != t.caller) revert NotCaller();
        if (!knownRoot[t.root]) revert UnknownRoot();

        uint256 nf0 = t.nf[0];
        uint256 nf1 = t.nf[1];
        if (nf0 == 0) revert NoInput();
        if (nf0 >= R || nf1 >= R || t.out[0] >= R || t.out[1] >= R) revert NotField();
        if (nf0 == nf1) revert DuplicateNullifier();
        if (spent[nf0]) revert Spent();
        spent[nf0] = true;
        if (nf1 != 0) {
            if (spent[nf1]) revert Spent();
            spent[nf1] = true;
        }

        if (t.memo0.length != (t.out[0] == 0 ? 0 : MEMO_BYTES)) revert BadMemo();
        if (t.memo1.length != (t.out[1] == 0 ? 0 : MEMO_BYTES)) revert BadMemo();
        if (t.exit != 0 && (t.recipient == address(0) || _deadEnd(t.recipient, a.token))) revert DeadEnd();
        if (t.fee != 0 && (t.relayer == address(0) || _deadEnd(t.relayer, a.token))) revert DeadEnd();

        uint256 publicOut = uint256(t.exit) + t.fee;
        uint256[8] memory pub =
            [t.root, t.asset, nf0, nf1, t.out[0], t.out[1], publicOut, extHashOf(t)];
        if (!verifier.verifyProof(t.proof, pub)) revert InvalidProof();

        // A valid proof conserves value, so held covers it; checked arithmetic reverts if it ever did not.
        held[t.asset] -= publicOut;

        uint256 index = nextIndex;
        if (t.out[0] != 0 || t.out[1] != 0) index = _insert(t.out[0], t.out[1]);
        emit Transacted(t.asset, nf0, nf1, t.out[0], t.out[1], index, t.memo0, t.memo1);

        if (publicOut != 0) {
            emit Exited(t.asset, t.recipient, t.exit, t.relayer, t.fee, t.caller, t.exitData);
            address token = a.token;
            if (t.exit != 0) _pay(token, t.recipient, uint256(t.exit) * a.unit);
            if (t.fee != 0) _pay(token, t.relayer, uint256(t.fee) * a.unit);
        }
    }

    // ─────────────────────────── internals ───────────────────────────

    function _asset(uint256 asset) internal view returns (Asset memory a) {
        Stored memory st = _assets[asset];
        if (st.unit == 0) revert UnknownAsset();
        a = Asset(st.token, st.unit);
    }

    /// Where a payout could never move again: this pool, and the paid token's own contract. Only the asset being
    /// paid counts, never the whole list: listing is open, so a rule over the list would let a stranger ban any
    /// address that answers decimals() as a payout address, for ever.
    function _deadEnd(address to, address token) internal view returns (bool) {
        return to == address(this) || to == token;
    }

    function _pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) to.safeTransferETH(amount);
        else token.safeTransfer(to, amount);
    }

    /// Inserts (left, right) at the next even index and records the new root; returns that index.
    function _insert(uint256 left, uint256 right) internal returns (uint256 index) {
        index = nextIndex;
        if (index >= 2 ** DEPTH - 1) revert TreeFull();
        uint256[31] memory f;
        for (uint256 l = 1; l < DEPTH; ++l) {
            if ((index >> l) & 1 == 1) f[l - 1] = _frontier[l];
        }
        (uint256 newRoot, uint256[31] memory nodes) = hasher.insertPair(left, right, index, f);
        // A left node is read back only once its subtree is full (when the path next turns right at that level), so
        // it is stored only by the insert that fills it: about one slot per insert instead of one per left turn.
        uint256 next = index + 2;
        for (uint256 l = 1; l < DEPTH; ++l) {
            if (next & ((1 << l) - 1) != 0) break; // the level-l subtree is not full yet, nor any above it
            if ((index >> l) & 1 == 0) _frontier[l] = nodes[l - 1];
        }
        nextIndex = next;
        root = newRoot;
        knownRoot[newRoot] = true;
    }
}
