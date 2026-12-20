# Phase 1 ceremony (BLS12-381 powers of tau)

The first half of the setup behind Praxis's next proving key. Praxis moves its lock and its Groth16 statement from BN254 to BLS12-381,
and a Groth16 proof needs a setup in two phases. This is phase 1: a chain of contributions to one file, the powers of tau of the domain 2^25
(33,554,432). SP1's BLS12-381 wrap circuit has 15,973,406 constraints (2^24, with little room), so 2^25 leaves room for it to grow, and every
circuit takes the prefix of its own domain from the sealed file (`trim`; `export-ptau` for snarkjs). Phase 2 follows, on the circuit, once it is frozen.

It starts from the all-generators accumulator (every point the group's generator), not from another ceremony's file: Filecoin's 2^27 file,
which would have given 19 earlier contributors, can no longer be downloaded. Security therefore rests on the contributors of this chain:
**one honest contributor anywhere in it is enough**, so the more independent people contribute, the better.

The files are gnark's `Phase1` serialization (`backend/groth16/bls12-381/mpcsetup`, gnark v0.16.5). Each contribution is checked against the
file before it with gnark's own check, and carries the SHA-256 of that file as its challenge, so a chain with a link removed or swapped does not verify.

## Contributing

A contribution streams the file (9.66 GB at 2^25) a block at a time on every core, so it needs little memory (712 MB measured; the tool asks for
2 GB in the machine), about 22 GB of free disk, and 4 or more cores. It downloads 9.66 GB and uploads 9.66 GB. Measured at 2^25 on a 46-core
AMD EPYC 7K62 server: 833 s and 10.6 core-hours. It scales with the cores (at 2^22 on that server: 525 s on 8 cores, 261 s on 16,
99 s on 46), so at 2^25 about 70 minutes on 8 such cores, 35 on 16 and two and a half hours on 4.
The streamed contribution (stream.go) writes the file gnark's would, and its tests check it with gnark's own verifier.

    go run ./cmd/tacit-p1ceremony contribute --coordinator <url> --coordinator-key <key> --name '<your name>'

It joins the queue, waits for its turn, downloads the head, adds fresh randomness (kept only in memory, gone when the program ends), uploads, and checks the
coordinator's signed receipt. Save the receipt and post your contribution hash somewhere public.

For the standalone contributor, give `--workdir` the same private directory on each run to resume an interrupted head download. The client joins the queue again. Only an identical head index, size and SHA-256 can reuse partial input in `.tacit-p1-download`. The whole file is checked before use. A different head starts fresh. Switching to a single stream discards a segmented partial. Without this flag, downloads stay in a temporary session directory.

If another client holds the download lock, the client downloads in its own session directory. If a resumed head fails the full SHA-256 check, the client discards the partial and tries one fresh download there. A failed hash on a fresh download stops the attempt. The queue position and slot deadline do not reset during fallback.

The cache contains public input only. Each contribution starts with fresh randomness and output. Keep sufficient free space for a full run even when resuming. To discard saved segments, remove `.tacit-p1-download` only when no client is using that directory.

## Checking

    tacit-p1ceremony verify-chain [--gnark] <dir>               a closed chain: start to closed head, receipts and the signed close
    tacit-p1ceremony verify-chain [--gnark] <dir> <from> <to>   link by link, from the all-generators start when <from> is 0
    tacit-p1ceremony verify [--gnark] <prev> <next>             one link (--gnark: gnark's own check, in memory)

`verify-chain` from 0 rebuilds the all-generators accumulator and compares it with `phase1-0`, then checks every link. A link takes
7.5 minutes at 2^25 on 46 cores (5.5 core-hours, 1.4 GB). `ceremony-bls-phase2/verify-ceremony.sh` runs the whole check, through phase 2.

## Running the coordinator

    tacit-p1ceremony init <dir> 25 "<label>"            writes phase1-0 and the coordinator's key (12 s at 2^25)
    tacit-p1ceremony serve <dir> <addr>                 the queue and API (put it behind HTTPS)

The coordinator checks each upload against the head streamed (vstream.go: gnark's checks, a block at a time on every core), so it needs
little memory, and disk for the chain (9.66 GB a contribution, plus one upload in flight and 12 GB kept free). `verify-chain --gnark` is
gnark's own check, both files in memory: about 60 GB at 2^25; run it on the whole chain before sealing.
The timings default to hours (slot cap 14 h, download within 3 h, upload to start within 10 h) and are in `Config`.

## Sealing

After the last contribution, a public beacon is mixed in so that no contributor could have chosen the final randomness. Its inputs
are fixed before the chain closes, so whoever seals cannot try several and keep one:

    tacit-p1ceremony beacon-plan <bitcoin-height> <quicknet-round>   while open: the Bitcoin block and drand quicknet round the seal
                                                                      takes, both still ahead (signed into state.json; announce it)
    tacit-p1ceremony close                                            refused without a plan, before any contribution, or once the
                                                                      round is less than 10 minutes away; fixes the closed head
    tacit-p1ceremony seal [--gnark] <dir> <bitcoin-block-hash> <out> the closed head with the planned beacon: SHA-256 of the block hash
                                                                      (checked against the planned height, 6 confirmations) and the
                                                                      round's randomness (checked against drand's key); the sealed
                                                                      commons are checked (generators at index 0, one tau across the
                                                                      four vectors, [beta]_1 against [beta]_2); out.json records it
    tacit-p1ceremony beacon <bitcoin-block-hash> <quicknet-round>   prints a beacon's inputs and value

Anyone with the published transcript runs the same `seal` and compares the SHA-256. The chain's base (no contribution) is never
sealed. `rehearse-seal <head-file> <beacon-hex> <out>` seals any head with any beacon, for size rehearsals only.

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
gnark's stays on one. At 2^25 on the 46-core EPYC: 1,290 s, 16.4 core-hours, 1.35 GB; gnark's would take about 20 hours on its one core (2^18 scaled by 128).

## Smaller circuits

    tacit-p1ceremony trim <commons> <logM> <out>          the commons of the domain 2^logM: the prefix of every vector (same τ, α, β),
                                                          as gnark's SrsCommons, checked; what phase 2 of a smaller circuit starts from
    tacit-p1ceremony export-ptau <commons> <logM> <out>   the same prefix as a snarkjs .ptau (BLS12-381, no contribution section), for
                                                          circom circuits: snarkjs powersoftau prepare phase2, then groth16 setup

The phase-2 tool cuts the commons to the circuit's domain itself. snarkjs's own `powersoftau verify` refuses a .ptau with no
contribution section; check an exported file by exporting it again from the sealed commons and comparing the SHA-256.

## Status

Tested at small domains (`go test ./...`), measured at 2^25 (init, a contribution, its check and the seal, above), and run end to end at
small sizes through the HTTP coordinator, the beacon plan, the close and the seal, into phase 2. The browser page shows the ceremony on
`/prove/` once a coordinator address is set in `dapp/prove/phase1.js`.
