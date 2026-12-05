---
eip: 8810
title: Post-Quantum Recovery Registry
description: Accounts commit early to a post-quantum key. Only a hash secret can change it, never ECDSA.
author: z0r0z (@z0r0z)
discussions-to: TBD
status: Draft
type: Standards Track
category: ERC
created: 2026-12-05
requires: 712, 1271, 7702
---

## Abstract

This ERC defines a singleton registry. Any account (an EOA, an [EIP-7702](./eip-7702.md) EOA, or a smart account) can use it to commit to a post-quantum (PQ) key now, while secp256k1 is still safe. The account can register itself, or sign an [EIP-712](./eip-712.md) message so that anyone can pay the gas. The entry records when it was registered, and that time never changes. After registration, ECDSA can never change the entry: rotation needs the preimage of a hash secret, sealed first and revealed after a delay. The entry can also be made permanent. The registry has no owner, no upgrade path and no fees.

## Motivation

A quantum computer running Shor's algorithm recovers any secp256k1 key whose public key is on chain. After that, a signature cannot tell the owner from an attacker. Only two things still can: a secret that was never derived from the key, or a commitment that was made while signatures were trustworthy and that a forged signature cannot change later.

Earlier drafts of [EIP-8425](./eip-8425.md) admitted recovery commitments registered before a separate safe-recovery deadline. Its 27 November 2026 revision removed them, and kept seed proofs after the freeze and [EIP-8298](./eip-8298.md) migration before it. The reasons given were to avoid a separate commitment state machine and conflicts between commitments and seed proofs, and that a commitment could have been registered after a private break. That leaves two cases open, which this ERC handles at the application layer, without touching EIP-8425:

1. **Owners without a seed.** Raw keys, exchanges, HSMs and MPC setups cannot make a seed proof. Their only path is to migrate before the freeze, authorized by the key that is about to break.
2. **Owners who register early.** The private-break objection holds for any registration made after a break. It need not hold for one made before. Here the first entry is final against ECDSA: once an owner registers, a later break of their key cannot replace, append to or revoke the entry. Corrections use a hash secret, not the key.

Validators already get this: [EIP-8483](./eip-8483.md) has them commit PQ material long before BLS breaks, through a channel that does not depend on BLS. This ERC is the account-side counterpart. It needs no fork and works today. The registry only records commitments. Whatever reads it checks signatures or proofs against them: a future fork rule, a PQ smart account, or a 4337 validator.

### Prior work

- **"Quantum disaster recovery" (ethresear.ch, 2018).** It commits to an HD secret and a new PQ key after a fork, then reveals them.
- **Michael Connor's "Post-quantum account recovery registry" (Ethereum Magicians, December 2024).** It stores a hash of a secret per address, proven later with a STARK. It disallows overwrites and leaves rotation and front-running open.
- **Pre-freeze commitments in earlier EIP-8425 drafts,** and the discussion of them in its Magicians thread, summarized above.
- **10102's `QuantumRecoveryRegistry`.** An ownerless contract that keeps an append-only history of commitments per account. Append-only means a forged signature can add entries after a break, so a consumer must choose between earliest-wins, which allows no correction, and latest-wins, where the attacker wins. This ERC keeps one entry that ECDSA cannot touch after the first write and rotates it with a secret. That gives earliest-wins with correction.
- **ACE-GF (ethresear.ch, December 2026).** It proposes committing to hashes of PQ public keys before the threat, and asks whether that should be standardized. This ERC is one answer.
- **[ERC-8373](./eip-8373.md).** It binds classical keys to PQ keys for signed artifacts and identity. This ERC covers recovering accounts, and the two are complementary.
- **Owner-managed key registries.** Rotation and revocation there are authorized by the address itself, so after Shor a forged signature rewrites them.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in RFC 2119 and RFC 8174.

### Values

- `alg`: a scheme byte from the table below. `0` is invalid.
- `commitment = keccak256(abi.encodePacked(alg, pk))`
- `secret`: 32 bytes, non-zero. It MUST NOT be derived from the account's secp256k1 key, and MUST be unique per chain, account and rotation epoch. Revealing a secret makes it public, so one secret shared between two accounts or two chains hands the other to anyone watching. A wallet MAY derive it from the seed, for example `keccak256(abi.encode("PQRecoveryRegistry/secret/v1", seedSecret, chainid, account, nonce))` along a hardened, hash-only path.
- `rotationHash = keccak256(abi.encode(ROTATION_TAG, block.chainid, account, secret))`, or `0` for a permanent entry that can never be rotated
- `seal = keccak256(abi.encode(SEAL_TAG, block.chainid, account, alg, commitment, nextRotationHash, secret))`
- `ROTATION_TAG = keccak256("PQRecoveryRegistry/rotation/v1")`
- `SEAL_TAG = keccak256("PQRecoveryRegistry/seal/v1")`
- `ROTATION_DELAY = 604800` seconds (7 days)
- `REGISTER_TYPEHASH = keccak256("Register(address account,uint8 alg,bytes32 commitment,bytes32 rotationHash,uint256 deadline)")`, with the EIP-712 domain `name = "PQRecoveryRegistry"`, `version = "1"`, `chainId`, and `verifyingContract` = the registry

| `alg` | Scheme | `pk` |
|---|---|---|
| `0x01` | ML-DSA-44 (FIPS 204) | 1312 bytes |
| `0x02` | ML-DSA-65 (FIPS 204) | 1952 bytes |
| `0x03` | ML-DSA-87 (FIPS 204) | 2592 bytes |
| `0x11` | SLH-DSA-SHA2-128s (FIPS 205) | 32 bytes |
| `0x12` | SLH-DSA-SHA2-192s (FIPS 205) | 48 bytes |
| `0x13` | SLH-DSA-SHA2-256s (FIPS 205) | 64 bytes |

These bytes match the open Post-Quantum Account ERC draft, so `commitment` is the `keccak256` of that draft's `scheme || publicKey` credential. The registry accepts any non-zero byte, so schemes added later need no new registry. Bytes `0x80`-`0xff` are reserved for commitments to things other than a single key, such as a set of keys, for later ERCs to define. A consumer MUST check a key against the stored `alg` and `commitment` together, and MUST ignore an `alg` it does not know.

### Interface

```solidity
interface IPQRecoveryRegistry {
    struct Entry {
        bytes32 commitment;
        bytes32 rotationHash;
        uint64 registeredAt;
        uint64 updatedAt;
        uint32 nonce;
        uint8 alg;
    }

    event Registered(address indexed account, uint8 alg, bytes32 commitment, bytes32 rotationHash);
    event Sealed(bytes32 indexed seal);
    event Rotated(address indexed account, uint32 nonce, uint8 alg, bytes32 commitment, bytes32 rotationHash);

    function register(uint8 alg, bytes32 commitment, bytes32 rotationHash) external;
    function registerFor(
        address account,
        uint8 alg,
        bytes32 commitment,
        bytes32 rotationHash,
        uint256 deadline,
        bytes calldata signature
    ) external;
    function seal(bytes32 sealHash) external;
    function rotate(address account, uint8 alg, bytes32 commitment, bytes32 nextRotationHash, bytes32 secret) external;

    function entryOf(address account) external view returns (Entry memory);
    function entriesOf(address[] calldata accounts) external view returns (Entry[] memory);
    function domainSeparator() external view returns (bytes32);
    function registeredBy(address account, uint256 cutoff) external view returns (bool);
    function sealedAt(bytes32 sealHash) external view returns (uint256);
}
```

### Rules

All times are `block.timestamp`.

- `register` MUST revert if `alg` or `commitment` is zero, or if `msg.sender` already has an entry. Otherwise it MUST store the entry, set `registeredAt = updatedAt = block.timestamp`, and emit `Registered`. A zero `rotationHash` is allowed and makes the entry permanent.
- `registerFor` MUST revert if `block.timestamp > deadline`. It MUST revert unless `signature` is `account`'s secp256k1 signature of the EIP-712 digest of `Register(account, alg, commitment, rotationHash, deadline)`, with `s` at most `secp256k1n / 2` and `v` 27 or 28, or `account` has code and returns the ERC-1271 magic value for that digest and signature. Otherwise it MUST behave as `register` for `account`. Anyone MAY call it. Since an account registers only once, a signature cannot be replayed.
- `seal` MUST revert on zero or on a seal already recorded. Otherwise it MUST record `sealedAt[sealHash] = block.timestamp` and emit `Sealed`. Anyone MAY call it.
- `rotate` MUST revert if `alg`, `commitment` or `secret` is zero, if `account` has no entry, if `nextRotationHash` equals the stored `rotationHash`, or if the secret does not match the stored `rotationHash`. A zero `nextRotationHash` is allowed and makes the entry permanent.
  - Let `at = sealedAt[seal(...)]`. It MUST revert unless `at != 0`, `block.timestamp >= at + ROTATION_DELAY`, and `at >= updatedAt`.
  - Otherwise it MUST replace `alg`, `commitment` and `rotationHash`, set `updatedAt = block.timestamp`, increment `nonce`, and emit `Rotated`.
  - It MUST NOT change `registeredAt`. Anyone MAY call it.
- `registeredBy(account, cutoff)` MUST return `registeredAt != 0 && registeredAt <= cutoff`.
- The registry MUST have no owner, admin, upgrade path or fees. It SHOULD be deployed at the same address on every chain.

### Storage layout

So that a fork can read entries directly from state, the registry's layout is part of this standard:

- `_entries` is a `mapping(address => Entry)` at slot `0`. For an account, let `base = keccak256(abi.encode(account, uint256(0)))`.
  - `base` holds `commitment`.
  - `base + 1` holds `rotationHash`.
  - `base + 2` packs, from the least significant bits: `registeredAt` (bits 0-63), `updatedAt` (64-127), `nonce` (128-159) and `alg` (160-167).
- `sealedAt` is a `mapping(bytes32 => uint256)` at slot `1`. `sealedAt[seal]` is at `keccak256(abi.encode(seal, uint256(1)))`.

### Consumers

- A fork SHOULD pick a cutoff timestamp and accept only entries where `registeredBy` is true. When a frozen account has such an entry, the fork MAY let a signature from the committed key install successor code.
- A consumer that also accepts seed proofs MUST define which wins when the two conflict. It SHOULD let a valid seed proof prevail, since only the owner can make one. The entry then serves owners without a seed.
- An account or validator MAY accept `pk` for `account` when `keccak256(abi.encodePacked(alg, pk)) == entryOf(account).commitment`.

## Rationale

- **Registering once, never changed by ECDSA.** If a secp256k1 signature could overwrite or append to an entry, a quantum attacker would do so for every account. Registration itself uses ECDSA, which is why `registeredAt` exists: a fork trusts only entries made before its cutoff. The registry cannot tell whether a first registration came after a private break. Nothing can, which is why registering early matters.
- **Rotation is needed.** People lose keys and make mistakes. Without rotation, a wrong entry is stuck forever, because a second registration is not allowed.
- **A hash secret, not a PQ signature, for rotation.** Verifying a PQ signature in the EVM costs over a million gas today, and the precompiles are drafts. A preimage is post-quantum, cheap, and works with any scheme. A wallet can derive the secret from the seed along a hardened, hash-only path, so there is no extra backup.
- **Seal then reveal.** A bare preimage in the mempool can be copied. The seal fixes the new key to the secret before the secret is public. An attacker's seal, made after the reveal, is newer and still has to wait the delay, and by then the secret has been spent. The rule `at >= updatedAt` stops seals left over from an earlier epoch.
- **Timestamps.** The cutoffs in EIP-8425 and related designs are timestamps, and block times differ between chains, so a time-based delay is the same everywhere.
- **Chain id and account in every hash.** The registry has the same address on every chain, so a secret can't be replayed on another chain or for another account.

## Backwards Compatibility

This ERC adds a new contract and changes nothing existing. Contracts that cannot call `register` cannot use it.

## Test Cases

With `chainid = 1`, `account = 0x0000000000000000000000000000000000000001`, `secret = 0x1111…11`, and `nextRotationHash = 0x2222…22` (each repeated to 32 bytes):

- `ROTATION_TAG = 0x5b9acc0dcd36a62b367ebaad5855bca5dce6feecca208aaa41d631d79ccdd0ef`
- `SEAL_TAG = 0xceab92070aa4aa79d2d6cd2b5a28e03c653dd3a4f8ab777f40f64e590ed5832d`
- `commitment(0x01, 0xaabbccdd) = 0xb22c9c1b6aa397011057df77b9353dcf86a8f3ea68a1c71e5070ed941a08fdcf`
- `rotationHash(account, secret) = 0xb7dba42c0b0c1af7906201d9e251eb503e20b181a4343dff083ad3e7309c52b1`
- `seal(account, 0x02, 0xb22c…fdcf, nextRotationHash, secret) = 0x242e64a5f905c83e12e1e652ab4d107d620dc1e767d8ae66a49863060c3998e8`

The reference tests also check that:
- a second `register` reverts, and registering from another address never touches an entry;
- `rotate` reverts on a wrong secret (fuzzed), on a missing or too-young seal, on a seal older than the last update, on a zero secret, and on keeping the same rotation hash;
- `registerFor` accepts an EOA signature and an ERC-1271 approval, and rejects the wrong signer, changed fields, an expired deadline, a high-`s` copy, another chain, and a reverting wallet;
- an invariant run of 128,000 random calls, with the victim as `msg.sender`, never changes a registered entry;
- a front-running seal is useless;
- the hashes differ across accounts and chains.

## Reference Implementation

See [`PQRecoveryRegistry.sol`](../assets/erc-8810/PQRecoveryRegistry.sol) (Solidity 0.8.39, no dependencies; built with `via_ir`, optimizer runs 200, EVM version `cancun`) and [its tests](../assets/erc-8810/PQRecoveryRegistry.t.sol).

## Security Considerations

- **Register early.** An entry made after quantum attackers exist could be theirs. Consumers MUST check `registeredAt` against a cutoff they trust.
- **Reveal carefully.** Calldata is public even when a transaction reverts. A reveal that fails, for example because its seal never landed, still publishes the secret, and an attacker can then seal first. Wallets MUST check with `eth_call` that the reveal will succeed, and SHOULD send it privately.
- **Censorship.** If the owner's reveal is censored for `ROTATION_DELAY` after an attacker has seen the secret, the attacker's seal can mature first. Seven days is chosen to make that impractical.
- **Unique secrets.** A secret reused across accounts or chains is exposed by its first reveal. See `secret` above.
- **Signed registrations.** A `registerFor` signature authorizes exactly one registration with the stated values, until its deadline. A leaked signature can only register what the owner chose. ERC-1271 accounts decide for themselves what they approve.
- **Chain splits.** Stored hashes include the chain id, so on a split chain with a new chain id, entries keep working for consumers but cannot be rotated.
- **Secrets are single-use.** A secret that leaks before its reveal lets an attacker seal first. A secret derived from the secp256k1 key is worthless.
- **Rotation changes the key.** A consumer that caches `pk` SHOULD re-check that the commitment is still current.
- **Timestamps.** Block proposers can shift `block.timestamp` by a few seconds, which is negligible next to a cutoff or a seven-day delay.
- **The registry moves no funds.** Protection comes from a fork rule or an account that honors it. Assets moved before a freeze are out of scope.

## Copyright

Copyright and related rights waived via [CC0](../LICENSE.md).
