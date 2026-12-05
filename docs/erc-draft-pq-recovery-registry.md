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
requires: 7702, 8425, 8801
---

## Abstract

A singleton registry where any account (EOA, [EIP-7702](./eip-7702.md) EOA, or smart account) commits to a post-quantum key now, while secp256k1 still holds. The commitment is `keccak256` of an [ERC-8801](./eip-8801.md) credential. The block it was registered in is stored forever. After that, ECDSA can never touch the entry: rotation takes the preimage of a hash secret, revealed through seal-then-reveal so it can't be front-run. The registry has no owner, no upgrade path and no fees.

## Motivation

Once a quantum computer can run Shor's algorithm, every secp256k1 key with a public key on chain is gone, and so is any way of proving who owns that account.

[EIP-8425](./eip-8425.md) recovers accounts with a seed proof. That covers wallets derived from a seed, but not raw keys, exchanges, HSMs or MPC setups. The other approach, committing to a PQ key before a cutoff, only lives inside the protocol in current proposals, so it doesn't exist until a fork happens.

Commitments are worth most if they are made early and all in one place, so a fork can set a cutoff well before any quantum threat, and wallets have a single address to read. This ERC is that place. It records commitments and nothing else. Verifying signatures or seed proofs is left to whatever reads it: fork rules, ERC-8801 accounts or 4337 validators.

## Specification

The key words "MUST", "MUST NOT", "REQUIRED", "SHALL", "SHALL NOT", "SHOULD", "SHOULD NOT", "RECOMMENDED", "NOT RECOMMENDED", "MAY", and "OPTIONAL" in this document are to be interpreted as described in RFC 2119 and RFC 8174.

### Values

- `alg`: an ERC-8801 scheme byte. `0` is invalid.
- `commitment = keccak256(abi.encodePacked(alg, pk))`, which is `keccak256` of the ERC-8801 credential.
- `secret`: 32 random bytes. It MUST NOT be derived from the account's secp256k1 key.
- `rotationHash = keccak256(abi.encode(ROTATION_TAG, block.chainid, account, secret))`
- `seal = keccak256(abi.encode(SEAL_TAG, block.chainid, account, alg, commitment, nextRotationHash, secret))`
- `ROTATION_TAG = keccak256("PQRecoveryRegistry/rotation/v1")`
- `SEAL_TAG = keccak256("PQRecoveryRegistry/seal/v1")`
- `ROTATION_DELAY = 7200` blocks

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
    function seal(bytes32 sealHash) external;
    function rotate(address account, uint8 alg, bytes32 commitment, bytes32 nextRotationHash, bytes32 secret) external;

    function entryOf(address account) external view returns (Entry memory);
    function registeredBy(address account, uint256 cutoff) external view returns (bool);
    function sealedAt(bytes32 sealHash) external view returns (uint256);
}
```

### Rules

- `register` MUST revert on any zero argument, or if `msg.sender` already has an entry. Otherwise it MUST store the entry, set `registeredAt = updatedAt = block.number`, and emit `Registered`.
- `seal` MUST revert on zero or on a seal already recorded. Otherwise it MUST record `sealedAt[sealHash] = block.number` and emit `Sealed`. Anyone MAY call it.
- `rotate` MUST revert on any zero argument, if `account` has no entry, or if the secret does not match the stored `rotationHash`. Let `at = sealedAt[seal(...)]`. It MUST revert unless `at != 0`, `block.number >= at + ROTATION_DELAY`, and `at >= updatedAt`. Otherwise it MUST replace `alg`, `commitment` and `rotationHash`, set `updatedAt = block.number`, increment `nonce`, and emit `Rotated`. It MUST NOT change `registeredAt`. Anyone MAY call it.
- `registeredBy(account, cutoff)` MUST return `registeredAt != 0 && registeredAt <= cutoff`.
- The registry MUST have no owner, admin, upgrade path or fees. It SHOULD be deployed at the same address on every chain.

### Consumers

- A fork that honors the registry SHOULD pick a cutoff block and accept only entries where `registeredBy` is true.
- An account or validator MAY accept `pk` for `account` when `keccak256(abi.encodePacked(alg, pk)) == entryOf(account).commitment`.

## Rationale

### How it fits with other proposals

This ERC is the on-chain commitment layer the post-quantum proposals assume, deployable today with no fork:

- **[EIP-8425](./eip-8425.md), Quantum Freeze and Account Recovery.** It recovers frozen accounts by seed proof and has no path for keys committed in advance. A fork can add one rule: an account with `registeredBy(account, cutoff)` may install code that verifies the committed key. That covers accounts a seed proof can't recover.
- **[ERC-8801](./eip-8801.md), Post-Quantum Account.** It uses the same scheme bytes and the same credential. An account can register `keccak256(credential)` here before it migrates, and later check its ERC-8801 credential against the entry.
- **Protocol-level enrollment registries,** such as the "Correctable Enrollment" design for EOAs. They use the same `keccak256(alg || pk)` commitment, so a fork can import pre-cutoff entries from this contract as they are.
- **ML-DSA and SLH-DSA verification precompiles.** Consumers use these to verify signatures from the committed key. The registry itself never calls them.

- **Registering once, never changed by ECDSA.** If a secp256k1 signature could overwrite an entry, a quantum attacker would overwrite all of them. The first registration does use ECDSA, which is why `registeredAt` exists: a fork only trusts entries made before its cutoff.
- **Hash secret, not a PQ signature.** Verifying a PQ signature in the EVM costs millions of gas today, and the precompiles are still drafts. A preimage is post-quantum and cheap. Wallets can derive it from the seed along a hardened, hash-only path, so there is nothing extra to back up.
- **Seal then reveal.** A bare preimage sitting in the mempool can be copied. The seal fixes the new key to the secret before the secret is public. An attacker's seal made after the reveal is newer and still has to wait out the delay, and by then the secret has been spent. `at >= updatedAt` kills seals left over from an earlier epoch.
- **ERC-8801 scheme bytes and credentials.** No second scheme table to maintain, and an ERC-8801 account can check its credential against this registry directly.
- **Chain id and account in every hash.** The registry has the same address on every chain, so these stop a secret being replayed on another chain or another account.

## Backwards Compatibility

This ERC adds a new contract and changes nothing existing.

## Test Cases

With `chainid = 1`, `account = 0x0000000000000000000000000000000000000001`, `secret = 0x1111…11`, and `nextRotationHash = 0x2222…22` (each repeated to 32 bytes):

- `ROTATION_TAG = 0x5b9acc0dcd36a62b367ebaad5855bca5dce6feecca208aaa41d631d79ccdd0ef`
- `SEAL_TAG = 0xceab92070aa4aa79d2d6cd2b5a28e03c653dd3a4f8ab777f40f64e590ed5832d`
- `commitment(0x01, 0xaabbccdd) = 0xb22c9c1b6aa397011057df77b9353dcf86a8f3ea68a1c71e5070ed941a08fdcf`
- `rotationHash(account, secret) = 0xb7dba42c0b0c1af7906201d9e251eb503e20b181a4343dff083ad3e7309c52b1`
- `seal(account, 0x02, 0xb22c…fdcf, nextRotationHash, secret) = 0x242e64a5f905c83e12e1e652ab4d107d620dc1e767d8ae66a49863060c3998e8`

The reference tests also check:
- a second `register` reverts;
- `rotate` reverts on a wrong secret, a missing or too-young seal, and a seal older than the last update;
- a front-running seal is useless;
- the hashes differ across accounts and chains.

## Reference Implementation

See [`PQRecoveryRegistry.sol`](../assets/erc-8810/PQRecoveryRegistry.sol) and [its tests](../assets/erc-8810/PQRecoveryRegistry.t.sol).

## Security Considerations

- **Register early.** An entry made after quantum attackers exist could be theirs. Consumers MUST check `registeredAt` against a cutoff they trust.
- **Censorship.** If the owner's reveal is censored for `ROTATION_DELAY` blocks after an attacker has seen the secret, the attacker's seal can mature first. Send reveals privately.
- **Secrets are single-use.** One that leaks before its reveal lets an attacker seal first. A secret derived from the secp256k1 key is worthless.
- **Rotation changes the key.** A consumer that caches `pk` SHOULD re-check that the commitment is still current.
- **The registry moves no funds.** Protection comes from a fork rule or an account that honors it. Assets moved before a freeze are out of scope.

## Copyright

Copyright and related rights waived via [CC0](../LICENSE.md).
