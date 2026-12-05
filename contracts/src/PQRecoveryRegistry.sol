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
///  2. After `ROTATION_DELAY` blocks, `rotate(...)` reveals the secret.
/// Seeing the secret in the mempool does not help an attacker: their own seal would be newer than the owner's
/// and would still have to wait the full delay, by which time the owner's reveal has spent the secret.
///
/// No owner, no upgrade, no pause, no fees.
contract PQRecoveryRegistry {
    /// @dev Algorithm ids. 0 is invalid. Ids 1-5 name NIST schemes; 0x80 and above are left to future drafts.
    uint8 public constant ALG_ML_DSA_44 = 1;
    uint8 public constant ALG_ML_DSA_65 = 2;
    uint8 public constant ALG_ML_DSA_87 = 3;
    uint8 public constant ALG_FALCON_512 = 4;
    uint8 public constant ALG_SLH_DSA_SHA2_128S = 5;

    /// @notice Blocks a seal must age before it can be revealed: about one day of 12-second slots.
    uint256 public constant ROTATION_DELAY = 7200;

    bytes32 public constant ROTATION_TAG = keccak256("PQRecoveryRegistry/rotation/v1");
    bytes32 public constant SEAL_TAG = keccak256("PQRecoveryRegistry/seal/v1");

    struct Entry {
        bytes32 commitment; // keccak256(alg || pk) of the current PQ key
        bytes32 rotationHash; // keccak256(abi.encode(ROTATION_TAG, chainid, account, secret))
        uint64 registeredAt; // block of the first registration; what a fork cutoff compares against
        uint64 updatedAt; // block of the latest change (registration or rotation)
        uint32 nonce; // number of rotations
        uint8 alg;
    }

    mapping(address account => Entry) internal _entries;
    /// @notice seal hash => block it was first submitted (0 = never).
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

    /// @notice Commit `msg.sender` to a post-quantum key. Allowed once: an ECDSA signature can never change it.
    /// @param rotationHash keccak256(abi.encode(ROTATION_TAG, block.chainid, msg.sender, secret)); see `rotationHashOf`.
    function register(uint8 alg, bytes32 commitment, bytes32 rotationHash) external {
        if (alg == 0 || commitment == 0 || rotationHash == 0) revert BadInput();
        Entry storage e = _entries[msg.sender];
        if (e.registeredAt != 0) revert AlreadyRegistered();
        e.commitment = commitment;
        e.rotationHash = rotationHash;
        e.alg = alg;
        e.registeredAt = uint64(block.number);
        e.updatedAt = uint64(block.number);
        emit Registered(msg.sender, alg, commitment, rotationHash);
    }

    /// @notice Step 1 of a rotation: record an opaque seal. Anyone may call it.
    function seal(bytes32 sealHash) external {
        if (sealHash == 0) revert BadInput();
        if (sealedAt[sealHash] != 0) revert AlreadySealed();
        sealedAt[sealHash] = block.number;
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
        if (alg == 0 || commitment == 0 || nextRotationHash == 0) revert BadInput();
        Entry storage e = _entries[account];
        if (e.registeredAt == 0) revert NotRegistered();
        if (rotationHashOf(account, secret) != e.rotationHash) revert WrongSecret();

        bytes32 s = sealOf(account, alg, commitment, nextRotationHash, secret);
        uint256 at = sealedAt[s];
        if (at == 0 || block.number < at + ROTATION_DELAY) revert SealTooYoung();
        // A seal made before the last change belongs to an older secret epoch. Rejecting it means a seal made
        // and left alone can never be replayed after a later rotation.
        if (at < e.updatedAt) revert SealPredatesUpdate();

        e.commitment = commitment;
        e.rotationHash = nextRotationHash;
        e.alg = alg;
        e.updatedAt = uint64(block.number);
        unchecked {
            ++e.nonce;
        }
        emit Rotated(account, e.nonce, alg, commitment, nextRotationHash);
    }

    function entryOf(address account) external view returns (Entry memory) {
        return _entries[account];
    }

    /// @notice True if `account` had an entry at or before block `cutoff`. This is what a fork or verifier checks.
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
