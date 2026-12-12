// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks} from "./PraxisLocks.sol";
import {ICanonicalAssetFactory, ICanonicalToken} from "./PraxisPool.sol";
import {Secp256k1} from "./Secp256k1.sol";

/// @title PraxisSeedPool
/// @notice DRAFT, not deployed: txBTC over Praxis locks whose Bitcoin output is a PQSB P2WSH script (praxis/pqsb/), not a
/// taproot key. A lock's ciphertext holds a 32-byte seed (`praxis seed`); the seed derives the PQSB one-time keys, and
/// the output pays `OP_0 PUSH32 sha256(witnessScript)`. Its claims live on a `PraxisWshLocks`.
///
/// ONE MAKER, WHO KNOWS THE SEED. A PraxisPool lock's key is the sum of several makers' secp256k1 shares, so no maker
/// holds it. PQSB keys are hashes and do not add up, so here the one maker named at deploy draws the seed, derives the
/// script and is trusted to forget the seed. Spreading that trust needs a multi-party key generation, which does not
/// exist yet: it would compute the script's commitments from secret-shared openings (113 HASH160s of 60-byte openings
/// at levels 80, 88 and 95: 226 SHA-256 and 113 RIPEMD-160 compressions per lock).
///
/// Everything after listing is PraxisPool's: book, deposit by SPV (the payment must pay the P2WSH output), redeem. The
/// statement, header, nonce and gate program are PraxisPool's, and `redeemKeyOf` is at the same storage slot (7), so the
/// same gate program opens these locks.
contract PraxisSeedPool {
    /// a symbol of its own: one maker backs these locks, so the token is never taken for PraxisPool's "txBTC2" nor
    /// for the v1 pools' "txBTC". The canonical factory names every token "Tacit Token"; the symbol is its identity.
    string private constant SYMBOL = "txBTCq";
    uint256 public constant UNIT_SCALE = 1e10;
    uint256 public constant VK_ROOT = 0x002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352;
    bytes32 private constant DIGEST_MASK = bytes32((uint256(1) << 253) - 1);
    uint256 private constant KOALABEAR = 2 ** 31 - 2 ** 24 + 1;
    uint32 public constant KIND_ETH_BURN = 1;

    PraxisLocks public immutable locks;
    uint64 public immutable size;
    ICanonicalToken public immutable token;
    uint256 public immutable gateVkey;
    /// the one maker, who drew every lock's seed
    address public immutable maker;

    // the storage order keeps `redeemKeyOf` at slot 7, where the gate program reads it (as in PraxisPool)
    bytes public headerPrefix; // slot 0
    /// the maker's commitment to a lock's seed: sha256("tacit-praxis/pqsb-seed/v1" ‖ header(seed) ‖ seed)
    mapping(bytes32 seed => bytes32) public commitmentOf; // slot 1
    uint256[3] private _gap; // slots 2-4
    mapping(bytes32 seed => bytes32) public outputKeyOf; // slot 5: the witness script hash
    mapping(bytes32 outputKey => bytes32) public seedOf; // slot 6
    mapping(bytes32 seed => bytes32) public redeemKeyOf; // slot 7
    mapping(bytes32 outputKey => address) public bookedBy; // slot 8

    event Listed(bytes32 indexed outputKey, bytes32 indexed seed, bytes32 commitment, string uri);
    event Booked(bytes32 indexed outputKey, address indexed by);
    event Deposited(bytes32 indexed outputKey, address indexed to);
    event Redeemed(bytes32 indexed outputKey, address indexed by, bytes32 redeemKey);

    error NotMaker();
    error SeedListed();
    error NotListed();
    error Taken();
    error NotBooked();
    error TooSmall();
    error Zero();

    constructor(
        ICanonicalAssetFactory factory,
        PraxisLocks locks_,
        uint64 size_,
        address maker_,
        uint256 gateVkey_,
        uint64[9] memory words
    ) {
        if (size_ == 0 || gateVkey_ == 0 || maker_ == address(0)) revert Zero();
        locks = locks_;
        size = size_;
        maker = maker_;
        gateVkey = gateVkey_;
        bytes memory prefix = "PXLOCK01";
        for (uint256 i; i < 9; ++i) {
            prefix = abi.encodePacked(prefix, _le64(words[i]));
        }
        headerPrefix = prefix;
        bytes32 id = factory.deriveAssetId(address(this), bytes32(0), SYMBOL, 18, bytes32(0));
        address t = factory.tokenOf(id, address(this), SYMBOL, 18, bytes32(0));
        if (t == address(0)) {
            (, t) = factory.etchCanonical(address(this), bytes32(0), address(this), SYMBOL, 18, bytes32(0));
        }
        token = ICanonicalToken(t);
    }

    /// praxis/STATEMENT-v2.md's S, as PraxisPool builds it
    function gateValues(bytes32 seed) public view returns (bytes memory) {
        return abi.encodePacked(
            "tacit-praxis-statement-v2", _le32(KIND_ETH_BURN), _le32(60), _le64(uint64(block.chainid)), address(this), seed
        );
    }

    function gateDigest(bytes32 seed) public view returns (bytes32) {
        return sha256(gateValues(seed)) & DIGEST_MASK;
    }

    function ciphertextId(bytes32 seed) public view returns (bytes32) {
        return sha256(abi.encodePacked(headerPrefix, seed));
    }

    function proofNonce(bytes32 seed) public view returns (uint256 n) {
        bytes32 h = sha256(abi.encodePacked("tacit-praxis-nonce-v2", ciphertextId(seed)));
        for (uint256 i; i < 4; ++i) {
            uint256 w = uint32(bytes4(h << (32 * i))) % KOALABEAR;
            n = (n << 31) | w;
        }
    }

    function header(bytes32 seed) public view returns (bytes memory) {
        return abi.encodePacked(
            headerPrefix,
            seed,
            _le256(gateVkey),
            _le256(uint256(gateDigest(seed))),
            bytes32(0),
            _le256(VK_ROOT),
            _le256(proofNonce(seed))
        );
    }

    /// The maker lists a lock: the header seed it encrypted to, the PQSB witness script's hash, the seed's commitment and
    /// where the ciphertext is. Nothing here can check that the ciphertext holds the seed of that script: holders trust
    /// the maker for that, as for forgetting the seed.
    function list(bytes32 seed, bytes32 outputKey, bytes32 commitment, string calldata uri) external {
        if (msg.sender != maker) revert NotMaker();
        if (outputKeyOf[seed] != 0 || seedOf[outputKey] != 0) revert SeedListed();
        if (outputKey == 0 || commitment == 0) revert Zero();
        outputKeyOf[seed] = outputKey;
        seedOf[outputKey] = seed;
        commitmentOf[seed] = commitment;
        // reverts if anyone reserved the key before
        locks.reserve(outputKey);
        emit Listed(outputKey, seed, commitment, uri);
    }

    function book(bytes32 outputKey) external {
        if (!_listed(outputKey)) revert NotListed();
        if (bookedBy[outputKey] != address(0)) revert Taken();
        bookedBy[outputKey] = msg.sender;
        emit Booked(outputKey, msg.sender);
    }

    function deposit(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata proof,
        uint256 index,
        uint256 vout
    ) external {
        address to = bookedBy[outputKey];
        if (to == address(0)) revert NotBooked();
        locks.claim(outputKey, newHeaders, headers, height, rawTx, proof, index, vout);
        (, uint64 sats,,,) = locks.locks(outputKey);
        if (sats < size) revert TooSmall();
        token.mint(to, size * UNIT_SCALE);
        emit Deposited(outputKey, to);
    }

    /// as PraxisPool's: the redeem key is the BIP-340 key the gate program checks a signature by
    function redeem(bytes32 outputKey, bytes32 redeemKey) external {
        if (!_listed(outputKey)) revert NotListed();
        Secp256k1.lift(uint256(redeemKey), false);
        token.burn(msg.sender, size * UNIT_SCALE);
        locks.burn(outputKey, redeemKey);
        redeemKeyOf[seedOf[outputKey]] = redeemKey;
        emit Redeemed(outputKey, msg.sender, redeemKey);
    }

    function _listed(bytes32 outputKey) private view returns (bool) {
        (,, address reserver,,) = locks.locks(outputKey);
        return reserver == address(this);
    }

    function _le64(uint64 v) private pure returns (bytes8 out) {
        for (uint256 i; i < 8; ++i) {
            out |= bytes8(bytes1(uint8(v >> (8 * i)))) >> (8 * i);
        }
    }

    function _le32(uint32 v) private pure returns (bytes4 out) {
        for (uint256 i; i < 4; ++i) {
            out |= bytes4(bytes1(uint8(v >> (8 * i)))) >> (8 * i);
        }
    }

    function _le256(uint256 v) private pure returns (bytes32) {
        v = ((v & 0xFF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00) >> 8)
            | ((v & 0x00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF) << 8);
        v = ((v & 0xFFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000) >> 16)
            | ((v & 0x0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF) << 16);
        v = ((v & 0xFFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000) >> 32)
            | ((v & 0x00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF) << 32);
        v = ((v & 0xFFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF0000000000000000) >> 64)
            | ((v & 0x0000000000000000FFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF) << 64);
        return bytes32((v >> 128) | (v << 128));
    }
}
