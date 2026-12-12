# Phase 1 ceremony (BLS12-381 powers of tau)

The first half of the setup behind Praxis's next proving key. Praxis moves its lock and its Groth16 statement from BN254 to BLS12-381,
and a Groth16 proof needs a setup in two phases. This is phase 1: a chain of contributions to one file, the powers of tau of the domain 2^24
(16,777,216), enough for the 15,973,406 constraints of SP1's BLS12-381 wrap circuit. Phase 2 follows, on the circuit, once it is frozen.

It starts from the all-generators accumulator (every point the group's generator), not from another ceremony's file: Filecoin's 2^27 file,
which would have given 19 earlier contributors, can no longer be downloaded. Security therefore rests on the contributors of this chain:
**one honest contributor anywhere in it is enough**, so the more independent people contribute, the better.

The files are gnark's `Phase1` serialization (`backend/groth16/bls12-381/mpcsetup`, gnark v0.16.5). Each contribution is checked against the
file before it with gnark's own check, and carries the SHA-256 of that file as its challenge, so a chain with a link removed or swapped does not verify.

## Contributing

A contribution streams the file (about 5 GB) a block at a time on every core, so it needs little memory (about 100 MB; the tool asks for 2 GB
in the machine), about 12 GB of free disk, and roughly 9 core-hours: about 2 hours on 8 cores. It downloads about 5 GB and uploads about 5 GB.
At 2^16 a streamed contribution took 25.7 s and 57 MB on 8 cores, against 89 s and 128 MB for gnark's in-memory one; the 2^24 figures are scaled
from that, not yet run. The streamed contribution (stream.go) writes the file gnark's would, and its tests check it with gnark's own verifier.

    go run ./cmd/tacit-p1ceremony contribute --coordinator <url> --coordinator-key <key> --name '<your name>'

It joins the queue, waits for its turn, downloads the head, adds fresh randomness (kept only in memory, gone when the program ends), uploads, and checks the
coordinator's signed receipt. Save the receipt and post your contribution hash somewhere public.

## Checking

    tacit-p1ceremony verify-chain [--gnark] <dir> <from> <to>   link by link, from the all-generators start when <from> is 0
    tacit-p1ceremony verify [--gnark] <prev> <next>             one link (--gnark: gnark's own check, in memory)

`verify-chain` from 0 rebuilds the all-generators accumulator and compares it with `phase1-0`, then checks every link.

## Running the coordinator

    tacit-p1ceremony init <dir> 24 "<label>"            writes phase1-0 and the coordinator's key
    tacit-p1ceremony serve <dir> <addr>                 the queue and API (put it behind HTTPS)

The coordinator checks each upload against the head streamed (vstream.go: gnark's checks, a block at a time on every core), so it needs
little memory, and disk for the chain (about 5 GB a contribution). `verify-chain --gnark` is gnark's own check, both files in memory:
about 30 GB at 2^24; run it on the whole chain before sealing.
The timings default to hours (slot cap 14 h, download within 3 h, upload to start within 10 h) and are in `Config`.

## Sealing

After the last contribution, a public beacon is mixed in so that no contributor could have chosen the final randomness:

    tacit-p1ceremony beacon <bitcoin-block-hash> <quicknet-round>       SHA-256 of the block hash and the drand quicknet randomness
    tacit-p1ceremony seal [--gnark] <head-file> <beacon-hex> <out>      the sealed commons, checked (generators at index 0, one tau
                                                                         across the four vectors, [beta]_1 against [beta]_2)

The seal is streamed (seal.go): the beacon's τ', α', β' are derived as gnark's Phase1.Seal derives them (BeaconContributions over
the head's SHA-256, gnark's domain separator and the beacon), applied a block of points at a time on every core with the code a
contribution uses, and written as gnark's SrsCommons serialization; the file is then checked streamed (CheckSRSFile: one SameRatio
pass with an independent random scalar per group, then [β]₁ against [β]₂) before it takes its name. Its bytes are gnark's Seal
followed by SrsCommons.WriteTo (tested at 2^1, 2^4 and 2^10). `seal --gnark` is gnark's own Seal and check, the head in memory and
the update on one core, as a second opinion: compare the two files' SHA-256s.

Measured on the 8-core M2 laptop, under load from other jobs, the same head sealed both ways (the files identical):

| domain | streamed seal + check | `seal --gnark` |
|---|---|---|
| 2^16 | 36.8 s, 197 CPU-s, 123 MB | 137.9 s, 137 CPU-s, 249 MB |
| 2^18 | 254 s, 780 CPU-s, 129 MB (load average 44 to 69) | 610 s, 553 CPU-s, 565 MB |

The streamed seal does about 1.4 times gnark's work (its check decodes the written file again) and spreads it over every core;
gnark's stays on one. Scaled from 2^16 (×256), the streamed seal at 2^24 is about 14 core-hours, about 25 minutes on 36 cores,
in about 130 MB; gnark's is about 10 hours on its one core.

## Status

Built and tested at small domains only (`go test ./...`). Not run at 2^24. The browser page shows the ceremony on `/prove/` once a coordinator address is set
in `dapp/prove/phase1.js`.
