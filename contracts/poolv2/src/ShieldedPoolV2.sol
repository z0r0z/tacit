// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {Poseidon2BLS} from "./Poseidon2BLS.sol";

interface IPoolV2Hasher {
    function h2(uint256 tag, uint256 a, uint256 b) external pure returns (uint256);
    function h3(uint256 tag, uint256 a, uint256 b, uint256 c) external pure returns (uint256);
    function insertPair(uint256 left, uint256 right, uint256 index, uint256[31] calldata frontier)
        external
        pure
        returns (uint256 root, uint256[31] memory nodes);
}

interface IPoolV2Verifier {
    /// Groth16 over BLS12-381 (EIP-2537) for transact.circom; false for any public input >= R.
    function verifyProof(bytes calldata proof, uint256[8] calldata pub) external view returns (bool);
}

/// @title ShieldedPoolV2
/// @notice A shielded pool for a fixed list of assets, fixed at deploy, with no owner: no admin, pause, upgrade,
///         listing or retire. Design: confidential pool v2 (§4-§5).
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
///         Each asset has a deposit cap that only ever grows, on a ramp fixed at deploy. Caps bound deposits only:
///         an exit never reads them.
contract ShieldedPoolV2 {
    using SafeTransferLib for address;

    uint256 public constant R = Poseidon2BLS.R;
    uint256 public constant DEPTH = 32;
    uint256 public constant MEMO_BYTES = 1152;
    uint256 internal constant TAG_LEAF = 3;
    uint256 internal constant MAX_ASSETS = 8;

    struct AssetConfig {
        uint256 id; // shared with Starfish V2: ETH = 1, txBTC = 5 (2-4 are V2's TAC, DAI, wstETH); below 2^32
        address token; // address(0) = ETH
        uint256 unit; // base units (wei) per note unit; ETH and txBTC: 1e10; below 2^64
        uint64 cap0; // cap in units at deploy
        uint64 capStep; // added every capPeriod seconds ...
        uint64 capPeriod;
        uint64 capMax; // ... up to capMax
    }

    struct Asset {
        address token;
        uint64 cap0;
        uint64 capStep;
        uint64 capPeriod;
        uint64 capMax;
        uint256 unit;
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
    uint256 public immutable deployedAt;

    // The assets, fixed at deploy, in code rather than storage (no cold storage read on a shield or a spend): asset i is two words,
    // _idUnitToken (id << 224 | unit << 160 | token) and _caps (cap0 << 192 | capStep << 128 | capPeriod << 64 | capMax).
    uint256 internal immutable _count;
    uint256 internal immutable _a0;
    uint256 internal immutable _a1;
    uint256 internal immutable _a2;
    uint256 internal immutable _a3;
    uint256 internal immutable _a4;
    uint256 internal immutable _a5;
    uint256 internal immutable _a6;
    uint256 internal immutable _a7;
    uint256 internal immutable _c0;
    uint256 internal immutable _c1;
    uint256 internal immutable _c2;
    uint256 internal immutable _c3;
    uint256 internal immutable _c4;
    uint256 internal immutable _c5;
    uint256 internal immutable _c6;
    uint256 internal immutable _c7;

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
    event Exited(
        uint256 indexed asset, address indexed recipient, uint64 exit, address relayer, uint64 fee, address caller, bytes exitData
    );

    error BadConfig();
    error UnknownAsset();
    error Locked();
    error NotField();
    error ZeroUnits();
    error WrongValue();
    error ShortArrival();
    error OverCap();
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

    constructor(IPoolV2Verifier verifier_, IPoolV2Hasher hasher_, AssetConfig[] memory assets) {
        if (address(verifier_).code.length == 0 || address(hasher_).code.length == 0) revert BadConfig();
        if (assets.length == 0 || assets.length > MAX_ASSETS) revert BadConfig();
        uint256[33] memory z = Poseidon2BLS.zeros();
        // The hasher must be pool v2's Poseidon2: its top node of two empty halves is the empty tree's root.
        if (hasher_.h2(0, z[DEPTH - 1], z[DEPTH - 1]) != z[DEPTH]) revert BadConfig();
        verifier = verifier_;
        hasher = hasher_;
        deployedAt = block.timestamp;
        uint256[MAX_ASSETS] memory w;
        uint256[MAX_ASSETS] memory c;
        for (uint256 i; i < assets.length; ++i) {
            AssetConfig memory a = assets[i];
            if (a.id == 0 || a.id >= 2 ** 32 || a.unit == 0 || a.unit >= 2 ** 64) revert BadConfig();
            if (a.cap0 > a.capMax || (a.capStep == 0) != (a.cap0 == a.capMax) || (a.capStep != 0 && a.capPeriod == 0)) {
                revert BadConfig();
            }
            if (a.token != address(0) && a.token.code.length == 0) revert BadConfig();
            for (uint256 j; j < i; ++j) {
                if (assets[j].id == a.id || assets[j].token == a.token) revert BadConfig();
            }
            w[i] = (a.id << 224) | (a.unit << 160) | uint256(uint160(a.token));
            c[i] = (uint256(a.cap0) << 192) | (uint256(a.capStep) << 128) | (uint256(a.capPeriod) << 64) | a.capMax;
        }
        _count = assets.length;
        (_a0, _a1, _a2, _a3, _a4, _a5, _a6, _a7) = (w[0], w[1], w[2], w[3], w[4], w[5], w[6], w[7]);
        (_c0, _c1, _c2, _c3, _c4, _c5, _c6, _c7) = (c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]);
        root = z[DEPTH];
        knownRoot[root] = true;
    }

    // ─────────────────────────── views ───────────────────────────

    function assetIds() external view returns (uint256[] memory ids) {
        ids = new uint256[](_count);
        for (uint256 i; i < ids.length; ++i) {
            ids[i] = _word(i) >> 224;
        }
    }

    function unitOf(uint256 asset) public view returns (uint256) {
        return _asset(asset).unit;
    }

    function tokenOf(uint256 asset) public view returns (address) {
        return _asset(asset).token;
    }

    /// @notice The deposit cap in units now: cap0, plus capStep for every whole capPeriod since deploy, up to capMax.
    function capOf(uint256 asset) public view returns (uint256) {
        return _capOf(_asset(asset));
    }

    function _capOf(Asset memory a) internal view returns (uint256) {
        if (a.capStep == 0) return a.capMax;
        uint256 steps = (block.timestamp - deployedAt) / a.capPeriod;
        if (steps > (a.capMax - a.cap0) / a.capStep) return a.capMax;
        return a.cap0 + steps * a.capStep;
    }

    /// @notice Units `shield` accepts now: cap - held (0 when full).
    function room(uint256 asset) external view returns (uint256) {
        uint256 cap = capOf(asset);
        uint256 h = held[asset];
        return cap > h ? cap - h : 0;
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
        uint256 h = held[asset] + units;
        if (h > _capOf(a)) revert OverCap();
        held[asset] = h;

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
        if (t.exit != 0 && (t.recipient == address(0) || _deadEnd(t.recipient))) revert DeadEnd();
        if (t.fee != 0 && (t.relayer == address(0) || _deadEnd(t.relayer))) revert DeadEnd();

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

    /// Asset i's first word: id << 224 | unit << 160 | token.
    function _word(uint256 i) internal view returns (uint256) {
        if (i < 4) {
            if (i < 2) return i == 0 ? _a0 : _a1;
            return i == 2 ? _a2 : _a3;
        }
        if (i < 6) return i == 4 ? _a4 : _a5;
        return i == 6 ? _a6 : _a7;
    }

    /// Asset i's caps: cap0 << 192 | capStep << 128 | capPeriod << 64 | capMax.
    function _caps(uint256 i) internal view returns (uint256) {
        if (i < 4) {
            if (i < 2) return i == 0 ? _c0 : _c1;
            return i == 2 ? _c2 : _c3;
        }
        if (i < 6) return i == 4 ? _c4 : _c5;
        return i == 6 ? _c6 : _c7;
    }

    function _asset(uint256 asset) internal view returns (Asset memory a) {
        for (uint256 i; i < _count; ++i) {
            uint256 w = _word(i);
            if (w >> 224 == asset) {
                uint256 c = _caps(i);
                return Asset(address(uint160(w)), uint64(c >> 192), uint64(c >> 128), uint64(c >> 64), uint64(c), uint64(w >> 160));
            }
        }
        revert UnknownAsset();
    }

    /// Where a payout could never move again: this pool and the tokens it holds.
    function _deadEnd(address to) internal view returns (bool) {
        if (to == address(this)) return true;
        for (uint256 i; i < _count; ++i) {
            address token = address(uint160(_word(i)));
            if (token != address(0) && to == token) return true;
        }
        return false;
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
