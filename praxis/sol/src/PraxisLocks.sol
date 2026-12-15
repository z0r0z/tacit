// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// A Bitcoin header chain that anyone extends. `verifyBlock` returns the merkle root of a block on it.
interface ISignetRelay {
    function advanceTip(bytes calldata headers) external;
    function verifyBlock(bytes calldata headers, uint256 height, uint256 confirmations) external view returns (bytes32);
    /// the height of the relay's tip
    function tipHeight() external view returns (uint256);
    /// the hash of the relay's tip, and the timestamp in a stored block's header
    function tip() external view returns (bytes32);
    function blockTimestamp(bytes32 blockHash) external view returns (uint32);
}

/// @title PraxisLocks
/// @notice Claims on Praxis locks. A lock is a taproot output whose private key is witness-encrypted, and it is named
/// here by its output key. One lock carries one claim: reserve the lock, pay it, show the payment. Burning the claim
/// records the Bitcoin key that the lock is then to be opened for.
///
/// Whoever burns a lock's claim is to get the lock's key, and with it everything ever paid to the lock. So:
/// - Reserve first, and pay only once the reservation is final and `locks(outputKey)` shows you as `reserver`. Never
///   pay a lock another account reserved, or one whose claim you no longer hold. A reservation never lapses: if it
///   did, the next account could pay a little, claim, and take what the first one paid.
/// - Anyone may reserve any lock, so a lock can be taken before its maker's intended payer gets to it.
/// - `sats` and `deposit` say what was shown to the relay, once. Before relying on a claim, and before a lock is
///   opened for one, check on Bitcoin itself that the payment is there and unspent.
///
/// A pool over these locks does not use the claim: `show` takes any number of payments to a lock, each once (the pool
/// then takes one per lock), and reads the account each is for from an OP_RETURN in the same transaction (see
/// `PraxisPool`).
///
/// How deep a payment must be, and for how long that depth must have been on the relay, are fixed at deploy:
/// - `CONFIRMATIONS` blocks must sit on top of the payment's block.
/// - The `CONFIRMATIONS`-th of them must have been noted here (`note` or `advance`) at least `DELAY` Ethereum blocks
///   before the claim. Headers a claim brings along count only once they have waited that long, so a claim cannot
///   bring a payment's block and its confirmations at once, and a branch made up for one claim has `DELAY` blocks in
///   which anyone can move the relay back onto Bitcoin's heavier chain. A `DELAY` of zero skips this wait.
/// - Only a header on the relay's chain can be noted, so a branch that never was the relay's chain cannot be noted ahead
///   of the claim that overtakes with it: its wait starts when the relay first follows it. A header that the relay's
///   chain left (another is noted at its height) loses its note, and waits afresh if the relay returns to it. That
///   needs somebody to note the chain the relay went back to, as whoever moves the relay back does (`advance`). A relay
///   shared with keepers who extend it directly (`advanceTip`) does not give this for free: until somebody calls `note`
///   with the chain's headers, a branch the relay left keeps its note, and if the relay returns to it after `DELAY` its
///   claims need no further wait. Whoever runs a pool on a shared relay must keep noting (`tools/praxis-gate.mjs
///   advance` re-notes any height at which the note is not Bitcoin's header). The branch has to out-weigh Bitcoin's
///   chain twice for this, once to be noted and once to return.
/// - `RESERVER`, if not zero, is the one account that may reserve: a pool names itself, so that nobody can take a
///   lock's key on this contract before the pool lists it.
///
/// @dev The relay used on signet checks proof of work and not signet's block signature, and signet's work is small:
/// the account that reserved a lock can make up a payment to it, and anyone can push the relay onto a made-up branch
/// and stall claims. Claim soon after paying: a claim carries every header from its block to the relay's tip.
contract PraxisLocks {
    struct Lock {
        address holder; // of the claim; zero before the claim and after the burn
        uint64 sats; // value of the output that was shown
        address reserver; // the one account that can claim
        bytes32 deposit; // the shown payment's txid in internal byte order; nonzero once claimed
        bytes32 redeemKey; // x-only key named by the burn; written once
    }

    /// the first six bytes of the data of a payment's OP_RETURN: `PXMINT`
    bytes6 internal constant MINT_TAG = "PXMINT";

    /// the least depth a deploy on Ethereum takes
    uint256 public constant MAINNET_CONFIRMATIONS = 6;
    /// the least wait, in Ethereum blocks (about an hour), that a deploy on Ethereum takes: time for anyone to move the
    /// relay back onto Bitcoin's heavier chain before a payment on a made-up branch can be claimed
    uint256 public constant MAINNET_MIN_DELAY = 300;

    /// blocks on top of the payment's block
    uint256 public immutable CONFIRMATIONS;
    /// Ethereum blocks that the `CONFIRMATIONS`-th block on top of a payment must have been noted here before its claim
    uint256 public immutable DELAY;
    /// the one account that may reserve, or zero for any
    address public immutable RESERVER;

    ISignetRelay public immutable relay;

    /// Slot 0. For a storage proof: a lock's record starts at keccak256(abi.encode(outputKey, uint256(0))), and
    /// `redeemKey` is the word at that start plus 3.
    mapping(bytes32 outputKey => Lock) public locks;
    /// the Ethereum block in which a header on the relay's chain was first noted here, by its hash in internal byte
    /// order; zero for one never noted, or one that another header displaced at its height
    mapping(bytes32 blockHash => uint256) public seenAt;
    /// the header last noted at each height of Bitcoin's chain
    mapping(uint256 height => bytes32 blockHash) public notedAt;
    /// the payments `show` has taken, by `keccak256(abi.encode(txid, vout))`: each pays once
    mapping(bytes32 paymentId => bool) public shown;

    event Published(bytes32 indexed outputKey, address indexed maker, bytes header, bytes shares, string uri);
    event Reserved(bytes32 indexed outputKey, address indexed by);
    event Claimed(bytes32 indexed outputKey, address indexed holder, uint64 sats, bytes32 txid, uint256 height);
    event Transferred(bytes32 indexed outputKey, address indexed from, address indexed to);
    event Burned(bytes32 indexed outputKey, address indexed holder, bytes32 redeemKey, uint64 sats);
    event Seen(bytes32 indexed blockHash);

    error Taken();
    error NotReserver();
    error AlreadyClaimed();
    error NotHolder();
    error NotInBlock();
    error NotPaid();
    error BadTx();
    error Zero();
    error Shallow();
    error Unknown();
    error TooSoon();
    error NoMint();
    error AlreadyShown();

    constructor(ISignetRelay relay_, uint256 confirmations_, uint256 delay_, address reserver_) {
        if (confirmations_ == 0 || address(relay_) == address(0)) revert Zero();
        if (block.chainid == 1 && (confirmations_ < MAINNET_CONFIRMATIONS || delay_ < MAINNET_MIN_DELAY)) revert Shallow();
        relay = relay_;
        CONFIRMATIONS = confirmations_;
        DELAY = delay_;
        RESERVER = reserver_;
    }

    /// Note headers on the relay's chain, so that their wait starts: `headers` are consecutive headers, the first at
    /// `height`, ending on the relay's chain at or within a few blocks of its tip (the relay's `verifyBlock` with no
    /// confirmations, which reverts otherwise). Anyone may, at any time; a header noted before keeps its first block. A
    /// header noted at a height where another was noted before replaces it: the relay's chain left the old one, whose
    /// note is cleared.
    function note(bytes calldata headers, uint256 height) public {
        if (headers.length == 0 || headers.length % 80 != 0) revert Unknown();
        relay.verifyBlock(headers, height, 0);
        for (uint256 i; i < headers.length; i += 80) {
            bytes32 h = _hash(headers[i:i + 80]);
            uint256 at = height + i / 80;
            bytes32 before = notedAt[at];
            if (before != h) {
                if (before != 0) seenAt[before] = 0;
                notedAt[at] = h;
            }
            if (seenAt[h] == 0) {
                seenAt[h] = block.number;
                emit Seen(h);
            }
        }
    }

    /// Extend the relay with `headers`, the first at `height`, and note them. Reverts unless they end on the relay's chain.
    function advance(bytes calldata headers, uint256 height) external {
        relay.advanceTip(headers);
        note(headers, height);
    }

    /// What a maker puts out about a lock: the encrypted share's header, the share's point and proof of possession, and
    /// where the ciphertext is. Anyone can send this for any lock, and nothing is checked or stored: readers check that
    /// the shares are signed and add up to the lock's key.
    function publish(bytes32 outputKey, bytes calldata header, bytes calldata shares, string calldata uri) external {
        emit Published(outputKey, msg.sender, header, shares, uri);
    }

    /// Take the lock, once and for good. Do this before paying it.
    function reserve(bytes32 outputKey) external {
        if (RESERVER != address(0) && msg.sender != RESERVER) revert NotReserver();
        Lock storage l = locks[outputKey];
        if (l.reserver != address(0)) revert Taken();
        l.reserver = msg.sender;
        emit Reserved(outputKey, msg.sender);
    }

    /// Show your payment to a lock you reserved, and hold its claim.
    /// @param outputKey of the lock
    /// @param newHeaders headers to extend the relay with first, or empty
    /// @param headers the payment's block and the blocks on it, up to within six of the relay's tip. The
    /// `CONFIRMATIONS`-th block on the payment's must have been noted at least `DELAY` Ethereum blocks ago.
    /// @param height of the payment's block
    /// @param rawTx the payment without witness data
    /// @param proof `abi.encode(bytes32[] path, bytes coinbase, bytes32[] coinbasePath)`: the merkle path from the txid, the
    /// block's coinbase without witness data, and the merkle path from the coinbase's txid (internal byte order)
    /// @param index of the payment in its block
    /// @param vout the output that pays the lock
    function claim(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes calldata proof,
        uint256 index,
        uint256 vout
    ) external {
        Lock storage l = locks[outputKey];
        if (l.reserver != msg.sender) revert NotReserver();
        if (l.deposit != 0) revert AlreadyClaimed();
        bytes32 txid = _verified(newHeaders, headers, height, rawTx, proof, index);
        uint64 sats = _paid(rawTx, vout, outputKey);

        l.holder = msg.sender;
        l.sats = sats;
        l.deposit = txid;
        emit Claimed(outputKey, msg.sender, sats, txid, height);
    }

    /// Show a payment to a lock the caller reserved, for a pool that mints for every payment shown: the payment must
    /// carry, in the same transaction, one OP_RETURN naming who it is for. Only `RESERVER` (the pool) may call, and each
    /// payment (txid and output) is shown once. Nothing else is recorded here: the pool keeps what each payment minted.
    /// The arguments are those of `claim`.
    /// @return paymentId `keccak256(abi.encode(txid, vout))`
    /// @return sats the value of output `vout`
    /// @return to the 20 bytes after the tag of the transaction's OP_RETURN (`PXMINT`, then 20 bytes, then optionally 32)
    /// @return ref the optional 32 bytes after them, or zero
    function show(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes calldata proof,
        uint256 index,
        uint256 vout
    ) external returns (bytes32 paymentId, uint64 sats, address to, bytes32 ref) {
        if (RESERVER == address(0) || msg.sender != RESERVER || locks[outputKey].reserver != msg.sender) {
            revert NotReserver();
        }
        bytes32 txid = _verified(newHeaders, headers, height, rawTx, proof, index);
        sats = _paid(rawTx, vout, outputKey);
        (to, ref) = _memo(rawTx);
        paymentId = keccak256(abi.encode(txid, vout));
        if (shown[paymentId]) revert AlreadyShown();
        shown[paymentId] = true;
    }

    /// the transaction `rawTx` is in a block on the relay's chain, deep enough and waited for: its txid
    function _verified(
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes calldata proof,
        uint256 index
    ) private returns (bytes32 txid) {
        if (newHeaders.length != 0) relay.advanceTip(newHeaders);
        bytes32 root = relay.verifyBlock(headers, height, CONFIRMATIONS);
        if (DELAY != 0) {
            uint256 seen = seenAt[_hash(headers[CONFIRMATIONS * 80:(CONFIRMATIONS + 1) * 80])];
            if (seen == 0 || block.number < seen + DELAY) revert TooSoon();
        }

        // an inner node of the tree is 64 bytes and must not pass for a transaction, and the first transaction of a block
        // is its coinbase, which pays no one a lock's coin
        if (rawTx.length <= 64 || index == 0) revert BadTx();
        (bytes32[] memory path, bytes memory coinbase, bytes32[] memory coinbasePath) =
            abi.decode(proof, (bytes32[], bytes, bytes32[]));
        // the proof carries the block's coinbase and its path as well
        if (!_isCoinbase(coinbase)) revert BadTx();
        if (coinbasePath.length != path.length || _climb(_hash(coinbase), coinbasePath, 0) != root) revert NotInBlock();
        txid = _hash(rawTx);
        if (_climb(txid, path, index) != root) revert NotInBlock();
    }

    /// the shape of a coinbase
    function _isCoinbase(bytes memory t) private pure returns (bool) {
        if (t.length <= 64 || t[4] != 0x01) return false;
        bytes32 prevHash;
        bytes32 prevIndex;
        assembly ("memory-safe") {
            prevHash := mload(add(t, 37))
            prevIndex := mload(add(t, 69))
        }
        return prevHash == 0 && bytes4(prevIndex) == 0xffffffff;
    }

    function transfer(bytes32 outputKey, address to) external {
        Lock storage l = locks[outputKey];
        if (l.holder != msg.sender) revert NotHolder();
        if (to == address(0)) revert Zero();
        l.holder = to;
        emit Transferred(outputKey, msg.sender, to);
    }

    /// Give up the claim and name the Bitcoin key the lock is to be opened for. This cannot be undone, and the key is
    /// not checked here: make sure it is one you hold.
    function burn(bytes32 outputKey, bytes32 redeemKey) external {
        Lock storage l = locks[outputKey];
        if (l.holder != msg.sender) revert NotHolder();
        if (redeemKey == 0) revert Zero();
        l.holder = address(0);
        l.redeemKey = redeemKey;
        emit Burned(outputKey, msg.sender, redeemKey, l.sats);
    }

    /// Bitcoin's double SHA-256
    function _hash(bytes memory data) private pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(data)));
    }

    /// the merkle root over `node` at position `index`
    function _climb(bytes32 node, bytes32[] memory proof, uint256 index) private pure returns (bytes32) {
        for (uint256 i; i < proof.length; ++i) {
            node = _hash(index & 1 == 0 ? abi.encodePacked(node, proof[i]) : abi.encodePacked(proof[i], node));
            index >>= 1;
        }
        // a position past the depth of the path
        if (index != 0) revert NotInBlock();
        return node;
    }

    /// The value of output `vout` of `t`, which must pay `OP_1 PUSH32 <outputKey>`: a taproot output whose key is the
    /// lock's name. A read past the end of `t` reverts.
    function _paid(bytes calldata t, uint256 vout, bytes32 outputKey) private pure returns (uint64) {
        // after the 4 byte version: the inputs, each an outpoint (36 bytes), a script and a sequence (4)
        (uint256 inputs, uint256 p) = _varint(t, 4);
        // no inputs is the marker of a transaction with witness data, whose outputs would be read from the wrong place
        if (inputs == 0) revert BadTx();
        for (uint256 i; i < inputs; ++i) {
            (uint256 len, uint256 q) = _varint(t, p + 36);
            p = q + len + 4;
        }
        // then the outputs, each a value (8 bytes) and a script
        (uint256 outputs, uint256 o) = _varint(t, p);
        if (vout >= outputs) revert NotPaid();
        for (uint256 i; i < vout; ++i) {
            (uint256 len, uint256 q) = _varint(t, o + 8);
            o = q + len;
        }
        (uint256 n, uint256 s) = _varint(t, o + 8);
        if (n != 34 || bytes2(t[s:s + 2]) != 0x5120 || bytes32(t[s + 2:s + 34]) != outputKey) revert NotPaid();
        return uint64(_little(t, o, 8));
    }

    /// The one output of `t` that is an OP_RETURN with the mint tag: script `6a`, a direct push of 26 bytes or 58,
    /// `PXMINT`, 20 bytes for `to`, and with 58 a further 32 bytes for `ref`. Reverts unless there is exactly one, and
    /// its `to` is not zero.
    function _memo(bytes calldata t) private pure returns (address to, bytes32 ref) {
        (uint256 inputs, uint256 p) = _varint(t, 4);
        // no inputs is the marker of a transaction with witness data, whose outputs would be read from the wrong place
        if (inputs == 0) revert BadTx();
        for (uint256 i; i < inputs; ++i) {
            (uint256 len, uint256 q) = _varint(t, p + 36);
            p = q + len + 4;
        }
        (uint256 outputs, uint256 o) = _varint(t, p);
        uint256 found;
        for (uint256 i; i < outputs; ++i) {
            (uint256 n, uint256 s) = _varint(t, o + 8);
            if ((n == 28 || n == 60) && t[s] == 0x6a && uint8(t[s + 1]) == n - 2 && bytes6(t[s + 2:s + 8]) == MINT_TAG) {
                ++found;
                to = address(bytes20(t[s + 8:s + 28]));
                ref = n == 60 ? bytes32(t[s + 28:s + 60]) : bytes32(0);
            }
            o = s + n;
        }
        if (found != 1 || to == address(0)) revert NoMint();
    }

    function _varint(bytes calldata t, uint256 p) private pure returns (uint256 value, uint256 next) {
        uint8 first = uint8(t[p]);
        if (first < 0xfd) return (first, p + 1);
        if (first == 0xff) revert BadTx();
        uint256 width = first == 0xfd ? 2 : 4;
        return (_little(t, p + 1, width), p + 1 + width);
    }

    /// a little-endian number of `width` bytes at `p`
    function _little(bytes calldata t, uint256 p, uint256 width) private pure returns (uint256 value) {
        for (uint256 i = width; i > 0; --i) {
            value = (value << 8) | uint8(t[p + i - 1]);
        }
    }
}
