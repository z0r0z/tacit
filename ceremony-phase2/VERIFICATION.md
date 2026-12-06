# Independent re-verification of the closed ceremony (6 December 2026)

Everything below was re-run from public files after the ceremony closed. Anyone can repeat it with the commands shown.
The inputs are the files and hashes in [CLOSE.md](CLOSE.md), [final/files.json](final/files.json) and [final/transcript.json](final/transcript.json).

| Check | Result |
|---|---|
| The start. `phase2-17` is Succinct's last file. | sha256 `bf6f7799c77a90009ae356fd0d3a69a91cf153825e6762ce344fe804cf5db2df`, the pinned value |
| Every file `phase2-17` to `phase2-282` matches the sha256 in `files.json`, and each adjacent pair passes `tacit-ceremony verify-chain` | 265 of 265 links pass |
| The end. `phase2-282` | sha256 `fae64faf8c14aeda28900a58bf138c4cb8da7e190c4b9aec93e666689a8a0000`, as in CLOSE.md |
| The transcript: 265 receipts, contiguous 18 to 282, all coordinator signatures | all verify against the published key; every receipt's file hash equals `files.json` |
| The beacon. Bitcoin block 978520 and drand quicknet round 34480294 | block hash agrees across two explorers; the round is the first one after the block's timestamp (1796244245); the round signature verifies against the pinned quicknet key; the beacon is `2637719cbd353e5baa4d63200d1c0f723d4f5ce4ef9a9e2ed2f3251dc093bac3`, as published |
| The seal. `seal` on `phase1`, `phase2-282`, `evals` and that beacon | `groth16_pk.bin` `34fe3a55…183a`, `groth16_vk.bin` `37a97008…6654`, `Groth16Verifier.sol` `735d68a6…8785`: all three equal the published files (about 54 minutes on one core, 17 GB of memory) |
| The Solidity verifier is exactly what the published verifying key generates (`tacit-ceremony solidity groth16_vk.bin out.sol`) | byte for byte equal |

## Repeat it

```sh
# build (Go 1.24 or later)
cd ceremony-phase2 && go build -o tacit-ceremony ./cmd/tacit-ceremony

# the chain: fetch each file by its CID in final/files.json, check its sha256, then for every adjacent pair
./tacit-ceremony verify-chain <dir> <i> <i+1>        # for i = 17 .. 281

# the beacon
./tacit-ceremony beacon 0000000000000000000045c787cea7e83e3153616f63aeb069ecdfd994ada214 34480294

# the keys (inputs and their CIDs are in CLOSE.md)
./tacit-ceremony seal phase1 phase2-282 evals 2637719cbd353e5baa4d63200d1c0f723d4f5ce4ef9a9e2ed2f3251dc093bac3 keys
sha256sum keys/*
```

Note that `verify-chain <dir> <from> <to>` checks that each file correctly continues the one before it. It does not
compare `phase2-<from>` with Succinct's `phase2-17`: when you start anywhere else, compare the start file's sha256 with
`bf6f7799…` yourself, as the first row above does.

## What this does not show

- That one of the Perpetual Powers of Tau's first contributors, or one of Succinct's 18 Phase 2 contributors, or one
  of the 265 here, was honest and destroyed their secret. No check on files can show that; the key is sound if one of them was.
- Anything about the coordinator beyond what its signed receipts and the files show.
