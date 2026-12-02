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

Checked before publishing:

- both keys have the sizes of Succinct's, and the verifying key differs from Succinct's only in delta;
- SP1 v6.1.0's own prover code made a proof with this proving key (from Succinct's sample witness); this verifying key
  accepts it and Succinct's refuses it ([final/sample-proof.json](final/sample-proof.json));
- the Solidity verifier accepts that proof and refuses it with a changed input.

## The record

[final/transcript.json](final/transcript.json) holds all 265 receipts, each signed by the coordinator key.
[final/files.json](final/files.json) gives the SHA-256 and IPFS CID of every file from `phase2-17` to `phase2-282`.
To rebuild the keys, fetch `phase2-282`, take `phase1` and `evals` from Succinct's v6.1.0 trusted setup (hashes in
[genesis/RESULT.md](genesis/RESULT.md)), and run:

```sh
./tacit-ceremony beacon 0000000000000000000045c787cea7e83e3153616f63aeb069ecdfd994ada214 34480294
./tacit-ceremony seal phase1 phase2-282 evals 2637719cbd353e5baa4d63200d1c0f723d4f5ce4ef9a9e2ed2f3251dc093bac3 keys
```

Thank you to everyone who contributed, and to those who were still in line.
