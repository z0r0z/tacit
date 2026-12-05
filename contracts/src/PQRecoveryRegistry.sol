// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title PQRecoveryRegistry
/// @notice A neutral, ownerless, immutable registry where any account (EOA, EIP-7702-delegated EOA or smart
/// account) commits ahead of time to a post-quantum key, so its owner can later prove control of the account
/// without secp256k1.
///
/// What it is for:
///  - A future quantum-freeze fork (see EIP-8425 and "Correctable Enrollment" arXiv:2611.25663) can honor an
///    entry whose `registeredAt` precedes its cutoff, as the account's recovery anchor.
///  - Smart accounts can read it today and accept the committed PQ key as a signer.
///
/// Commitment format, following arXiv:2611.25663:
///    commitment = keccak256(abi.encodePacked(uint8 alg, bytes pk))
/// The public key never needs to touch the chain until it is used.
///
/// Why changes never use ECDSA: once secp256k1 falls, anyone can sign as the account. Here a signature can only
/// make the first registration. Every later change needs the preimage of `rotationHash`, a 32-byte secret that
/// is never derived from the secp256k1 key. The secret is spent through seal-then-reveal:
///  1. `seal(keccak256(abi.encode(SEAL_TAG, chainid, account, alg, commitment, nextRotationHash, secret)))`.
///     Anyone may submit it, and it reveals nothing.
///  2. After `ROTATION_DELAY` (7 days), `rotate(...)` reveals the secret. Each secret must be unique per chain,
///     account and epoch, and a reveal should be sent privately only once an eth_call shows it will succeed: a
///     reverted reveal still makes the secret public.
/// Seeing the secret in the mempool does not help an attacker: their own seal would be newer than the owner's
/// and would still have to wait the full delay, by which time the owner's reveal has spent the secret.
///
/// Registration: `register` from the account itself, or `registerFor` with the account's EIP-712 signature (or
/// ERC-1271 approval) so anyone can pay the gas. A zero `rotationHash` makes an entry permanent.
///
/// No owner, no upgrade, no pause, no fees.
contract PQRecoveryRegistry {
    // `alg` is a scheme byte: 0x01-0x03 ML-DSA-44/65/87, 0x11-0x13 SLH-DSA-SHA2-128s/192s/256s (the same bytes as the
    // Post-Quantum Account ERC draft, so `commitment` is keccak256 of its `scheme || publicKey` credential). 0 is
    // invalid. The registry does not restrict the byte further, so schemes added later need no new registry.

    /// @notice Seconds a seal must age before it can be revealed: the window an owner has to get a reveal included
    /// if builders censor it. Timestamps, not blocks, so the delay is the same on every chain and the cutoff matches
    /// a timestamp-based freeze (EIP-8425 `QUANTUM_FREEZE_TIME`).
    uint256 public constant ROTATION_DELAY = 7 days;

    bytes32 public constant ROTATION_TAG = keccak256("PQRecoveryRegistry/rotation/v1");
    bytes32 public constant SEAL_TAG = keccak256("PQRecoveryRegistry/seal/v1");

    struct Entry {
        bytes32 commitment; // keccak256(alg || pk) of the current PQ key
        bytes32 rotationHash; // keccak256(abi.encode(ROTATION_TAG, chainid, account, secret))
        uint64 registeredAt; // timestamp of the first registration; what a fork cutoff compares against
        uint64 updatedAt; // timestamp of the latest change (registration or rotation)
        uint32 nonce; // number of rotations
        uint8 alg;
    }

    mapping(address account => Entry) internal _entries;
    /// @notice seal hash => timestamp it was first submitted (0 = never).
    mapping(bytes32 seal => uint256) public sealedAt;

    event Registered(address indexed account, uint8 alg, bytes32 commitment, bytes32 rotationHash);
    event Sealed(bytes32 indexed seal);
    event Rotated(address indexed account, uint32 nonce, uint8 alg, bytes32 commitment, bytes32 rotationHash);

    error AlreadyRegistered();
    error NotRegistered();
    error BadInput();
    error AlreadySealed();
    error SealTooYoung();
    error SealPredatesUpdate();
    error WrongSecret();
    error Expired();
    error BadSignature();

    /// @notice EIP-712 type of a signed registration, for `registerFor`.
    bytes32 public constant REGISTER_TYPEHASH =
        keccak256("Register(address account,uint8 alg,bytes32 commitment,bytes32 rotationHash,uint256 deadline)");
    bytes32 internal constant _DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant _NAME_HASH = keccak256("PQRecoveryRegistry");
    bytes32 internal constant _VERSION_HASH = keccak256("1");
    /// @dev secp256k1n / 2: signatures with a higher `s` are malleable copies and are refused.
    uint256 internal constant _HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    /// @notice Commit `msg.sender` to a post-quantum key. Allowed once: an ECDSA signature can never change it.
    /// @param rotationHash keccak256(abi.encode(ROTATION_TAG, block.chainid, msg.sender, secret)); see
    /// `rotationHashOf`. Zero makes the entry permanent: it can never be rotated.
    function register(uint8 alg, bytes32 commitment, bytes32 rotationHash) external {
        _register(msg.sender, alg, commitment, rotationHash);
    }

    /// @notice The same as `register`, authorized by `account`'s EIP-712 signature so anyone can pay the gas: a
    /// wallet, a relayer, or a batch for accounts that hold no ETH. An EOA signs with its key; a contract account
    /// (including an EIP-7702 EOA) may instead approve through ERC-1271. Registration is once per account, so a
    /// signature cannot be replayed; it is bound to this chain and contract and expires at `deadline`.
    function registerFor(
        address account,
        uint8 alg,
        bytes32 commitment,
        bytes32 rotationHash,
        uint256 deadline,
        bytes calldata signature
    ) external {
        if (block.timestamp > deadline) revert Expired();
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                domainSeparator(),
                keccak256(abi.encode(REGISTER_TYPEHASH, account, alg, commitment, rotationHash, deadline))
            )
        );
        if (!_validSignature(account, digest, signature)) revert BadSignature();
        _register(account, alg, commitment, rotationHash);
    }

    function _register(address account, uint8 alg, bytes32 commitment, bytes32 rotationHash) internal {
        if (account == address(0) || alg == 0 || commitment == 0) revert BadInput();
        Entry storage e = _entries[account];
        if (e.registeredAt != 0) revert AlreadyRegistered();
        e.commitment = commitment;
        e.rotationHash = rotationHash;
        e.alg = alg;
        e.registeredAt = uint64(block.timestamp);
        e.updatedAt = uint64(block.timestamp);
        emit Registered(account, alg, commitment, rotationHash);
    }

    /// @dev True if `signature` is `account`'s ECDSA signature of `digest` (low `s`, v 27/28), or, when `account`
    /// has code, if `account` approves `digest` through ERC-1271. A contract has no private key, so the ECDSA branch
    /// can only ever match an EOA (or an EIP-7702 EOA's own key).
    function _validSignature(address account, bytes32 digest, bytes calldata signature) internal view returns (bool) {
        if (signature.length == 65) {
            bytes32 r = bytes32(signature[0:32]);
            bytes32 s = bytes32(signature[32:64]);
            uint8 v = uint8(signature[64]);
            if (uint256(s) <= _HALF_N && (v == 27 || v == 28)) {
                address signer = ecrecover(digest, v, r, s);
                if (signer != address(0) && signer == account) return true;
            }
        }
        if (account.code.length == 0) return false;
        (bool ok, bytes memory ret) =
            account.staticcall(abi.encodeWithSelector(0x1626ba7e, digest, signature));
        return ok && ret.length >= 32 && abi.decode(ret, (bytes32)) == bytes32(bytes4(0x1626ba7e));
    }

    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(_DOMAIN_TYPEHASH, _NAME_HASH, _VERSION_HASH, block.chainid, address(this)));
    }

    /// @notice Step 1 of a rotation: record an opaque seal. Anyone may call it.
    function seal(bytes32 sealHash) external {
        if (sealHash == 0) revert BadInput();
        if (sealedAt[sealHash] != 0) revert AlreadySealed();
        sealedAt[sealHash] = block.timestamp;
        emit Sealed(sealHash);
    }

    /// @notice Step 2: reveal the secret and move the account to a new key and a new rotation secret.
    /// Anyone may submit it, such as a sponsor paying gas for an account whose ECDSA key is no longer safe.
    function rotate(
        address account,
        uint8 alg,
        bytes32 commitment,
        bytes32 nextRotationHash,
        bytes32 secret
    ) external {
        // nextRotationHash may be zero: the entry then becomes permanent. A zero secret is guessable, and keeping
        // the same hash would leave a secret that this call makes public still able to rotate.
        if (alg == 0 || commitment == 0 || secret == 0) revert BadInput();
        Entry storage e = _entries[account];
        if (e.registeredAt == 0) revert NotRegistered();
        if (nextRotationHash == e.rotationHash) revert BadInput();
        if (rotationHashOf(account, secret) != e.rotationHash) revert WrongSecret();

        bytes32 s = sealOf(account, alg, commitment, nextRotationHash, secret);
        uint256 at = sealedAt[s];
        if (at == 0 || block.timestamp < at + ROTATION_DELAY) revert SealTooYoung();
        // A seal made before the last change belongs to an older secret epoch. Rejecting it means a seal made
        // and left alone can never be replayed after a later rotation.
        if (at < e.updatedAt) revert SealPredatesUpdate();

        e.commitment = commitment;
        e.rotationHash = nextRotationHash;
        e.alg = alg;
        e.updatedAt = uint64(block.timestamp);
        unchecked {
            ++e.nonce;
        }
        emit Rotated(account, e.nonce, alg, commitment, nextRotationHash);
    }

    function entryOf(address account) external view returns (Entry memory) {
        return _entries[account];
    }

    /// @notice Batch read for wallets, indexers and fork tooling.
    function entriesOf(address[] calldata accounts) external view returns (Entry[] memory out) {
        out = new Entry[](accounts.length);
        for (uint256 i; i < accounts.length; ++i) {
            out[i] = _entries[accounts[i]];
        }
    }

    /// @notice True if `account` had an entry at or before timestamp `cutoff`. This is what a fork or verifier checks.
    function registeredBy(address account, uint256 cutoff) external view returns (bool) {
        uint64 r = _entries[account].registeredAt;
        return r != 0 && r <= cutoff;
    }

    function commitmentOf(uint8 alg, bytes calldata pk) external pure returns (bytes32) {
        return keccak256(abi.encodePacked(alg, pk));
    }

    function rotationHashOf(address account, bytes32 secret) public view returns (bytes32) {
        return keccak256(abi.encode(ROTATION_TAG, block.chainid, account, secret));
    }

    function sealOf(address account, uint8 alg, bytes32 commitment, bytes32 nextRotationHash, bytes32 secret)
        public
        view
        returns (bytes32)
    {
        return keccak256(abi.encode(SEAL_TAG, block.chainid, account, alg, commitment, nextRotationHash, secret));
    }
}
