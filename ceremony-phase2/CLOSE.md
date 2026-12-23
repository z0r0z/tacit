# The Tacit Praxis ceremony is closed

No new contributions are taken.

| | |
|---|---|
| Final file | `phase2-282` |
| sha256 | `fae64faf8c14aeda28900a58bf138c4cb8da7e190c4b9aec93e666689a8a0000` |
| Contributions | 265 in this ceremony on top of Succinct's 18, 283 in all |
| Bitcoin tip when this notice was written | block 978519 |
| **Seal block** | **block 978520**, the first one mined after this notice |

## The seal

As fixed in [README.md](README.md) before the close: the final randomness is
`SHA-256("tacit-praxis-beacon-v1" ‖ block hash ‖ quicknet randomness)`, with the hash of Bitcoin block 978520 and the
first drand quicknet round after that block's timestamp. Neither existed while anyone was contributing.

```sh
./tacit-ceremony beacon <hash of block 978520> <quicknet round>
./tacit-ceremony seal <phase1> phase2-282 <evals> <beacon hex> <out dir>
```

## The beacon

| | |
|---|---|
| Bitcoin block 978520 | `0000000000000000000045c787cea7e83e3153616f63aeb069ecdfd994ada214` |
| drand quicknet round | 34480294 |
| round signature | `a84316e0c2f386eea18b777be180b01e42a3fa7b835bc7e0e1b4f6b3cf9dcdc81d662ad672fe4da99c1b2a7c0e7ed63b` |
| round randomness | `80787ae7b82c63e9a7bac21e8a8e7538962172d1067b7118768a4398c8d02082` |
| **beacon** | `2637719cbd353e5baa4d63200d1c0f723d4f5ce4ef9a9e2ed2f3251dc093bac3` |

## The keys

| file | sha256 | where |
|---|---|---|
| `groth16_pk.bin` (5,862,173,061 bytes) | `34fe3a555fe2f34b6fa586312578164f437a23ccb7f7d36da320cbd786da183a` | [IPFS `Qmc4NTHitHaenq2k8nC2nEVJR6c7H5kmqrQ6PrmSGLub2E`](https://ipfs.filebase.io/ipfs/Qmc4NTHitHaenq2k8nC2nEVJR6c7H5kmqrQ6PrmSGLub2E) |
| `groth16_vk.bin` (492 bytes) | `37a970087109bf93d0aa5abb39ad925e967e977553713fad35923e9dc67a6654` | [final/groth16_vk.bin](final/groth16_vk.bin) |
| `Groth16Verifier.sol` | `735d68a63b2e29d5e3962bde304ec48476abcbb15af58bd9ffec308f18188785` | [final/Groth16Verifier.sol](final/Groth16Verifier.sol) |

The verifier hash (SHA-256 of the verifying key) is `0x37a970087109bf93d0aa5abb39ad925e967e977553713fad35923e9dc67a6654`.

`Groth16Verifier.sol` checks the proof against its five public inputs and nothing else. A contract that accepts SP1
proofs with it must also require exit code (`input[2]`) 0 and vk root (`input[3]`)
`0x002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352`, as SP1's `SP1VerifierGroth16` wrapper does.

Checked before publishing:

- both keys have the sizes of Succinct's, and the verifying key differs from Succinct's only in delta;
- SP1 v6.1.0's own prover code made a proof with this proving key (from Succinct's sample witness); this verifying key
  accepts it and Succinct's refuses it ([final/sample-proof.json](final/sample-proof.json));
- the Solidity verifier accepts that proof and refuses it with a changed input.

## The inputs

Everything needed to rebuild and check the keys, so that none of it depends on another server staying up:

| file | sha256 | where |
|---|---|---|
| `groth16_circuit.bin` (SP1 v6.1.0) | `d6a66be2702206e2b1a20bebf7096142864feac9e399a309e5e6e00353264cbc` | [IPFS `QmTzMUogLFVxEuXBK4XazLQe6UaGQ5rcA2nf126aFqcjAZ`](https://ipfs.filebase.io/ipfs/QmTzMUogLFVxEuXBK4XazLQe6UaGQ5rcA2nf126aFqcjAZ) |
| `phase1` | `6acd8f6517f1d911a1eb12bdd7f0b817ba9e8fea33e34564c45cd50706976edb` | [IPFS `Qmd2qJNQHk4btG3HjJ6W7kVL8sXcz5tdgYrfhxNPVFur1r`](https://ipfs.filebase.io/ipfs/Qmd2qJNQHk4btG3HjJ6W7kVL8sXcz5tdgYrfhxNPVFur1r) |
| `evals` | `53373457073ca7cd0756fc1e64a9f0391769bb8870ba1f8d54a678b2a35e4155` | [IPFS `QmeWXpPZw9tkX2JjNRNhNmSQg11cKNJ23kDpU1199kDW8X`](https://ipfs.filebase.io/ipfs/QmeWXpPZw9tkX2JjNRNhNmSQg11cKNJ23kDpU1199kDW8X) |
| `groth16_witness.json` (Succinct's sample) | `ee2ac8e094712a87ec3b0dc50ed39704aa90ee066ce4c5bf6160d54f04014c94` | [IPFS `Qmb7xAGau3DKPwqBGuSaF7JxL3R6xaf8JAGcw4g2D6yfsX`](https://ipfs.filebase.io/ipfs/Qmb7xAGau3DKPwqBGuSaF7JxL3R6xaf8JAGcw4g2D6yfsX) |

The proof check itself is in [final/_provecheck](final/_provecheck/README.md).

## The record

[final/transcript.json](final/transcript.json) holds all 265 receipts, each signed by the coordinator key.
[final/files.json](final/files.json) gives the SHA-256 and IPFS CID of every file from `phase2-17` to `phase2-282`.
To rebuild the keys, fetch `phase2-282` (its CID is in `files.json`), `phase1` and `evals` (above; they are Succinct's
v6.1.0 files, re-derived in [genesis/RESULT.md](genesis/RESULT.md)), and run:

```sh
./tacit-ceremony beacon 0000000000000000000045c787cea7e83e3153616f63aeb069ecdfd994ada214 34480294
./tacit-ceremony seal phase1 phase2-282 evals 2637719cbd353e5baa4d63200d1c0f723d4f5ce4ef9a9e2ed2f3251dc093bac3 keys
```

Thank you to everyone who contributed, and to those who were still in line.
