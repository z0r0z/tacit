# Phase 2 ceremony (BLS12-381, SP1's wrap circuit)

The second half of the setup behind Praxis's next proving key: the circuit-specific Groth16 phase 2 for SP1 v6.2.4's wrap circuit
ported to BLS12-381 (15,973,406 constraints, domain 2^24), on top of the sealed output of Tacit's BLS12-381 phase 1
(`ceremony-phase1`). **One honest contributor in this chain (and one in phase 1) is enough.**

The files are gnark's `Phase2` serialization (`backend/groth16/bls12-381/mpcsetup`, gnark v0.16.5). Each contribution carries the
SHA-256 of the file before it as its challenge and is checked against that file with the checks of gnark's `Phase2.Verify`.
The queue, the HTTP coordinator, the receipts and the beacon are `ceremony-phase1`'s (copied, not shared: the file-format parts
differ), with the files named `phase2-<n>`.

## Restarting an interrupted download

Run `contribute` with the same `--workdir <private-directory>` each time. You rejoin the queue and get a new slot.
If its index, size and SHA-256 still match, the client can reuse up to 75% of the public head. It fetches at least
a quarter because the coordinator counts only bytes served during this turn. The usual deadlines still apply.
On a resumed transfer, start uploading before the full-download deadline (default three hours), since the
coordinator cannot count cached bytes. The client checks the entire SHA-256 before computing and retries from
scratch once if a resumed file fails that check.

Each format keeps at most one partial in `.tacit-p2-gnark-download` or `.tacit-p2-zkey-download` under that directory.
The free-space check still requires room for both files in addition to any partial. You can remove these
directories while the client is stopped. A concurrent client with a busy cache downloads
privately. The cache never stores queue credentials, randomness or contribution output. Omitting `--workdir`
keeps downloads temporary.

## The steps

    tacit-bls-p2ceremony init [--gnark] [--commons-sha256 <hex>] <dir> <commons> <circuit.r1cs> "<label>"   Initialize (every core)
    tacit-bls-p2ceremony serve <dir> <addr>                                the queue and API (behind HTTPS)
    tacit-bls-p2ceremony contribute --coordinator <url> --coordinator-key <key> --name '<name>'
    tacit-bls-p2ceremony verify [--gnark] <prev> <next>                    one link
    tacit-bls-p2ceremony verify-chain [--gnark] --commons <f> --circuit <f> [--commons-sha256 <hex>] <dir> [<from> <to>]
    tacit-bls-p2ceremony beacon-plan <bitcoin-height> <quicknet-round>     while open: the seal's Bitcoin block and drand round
    tacit-bls-p2ceremony close                                             fixes the closed head (needs the plan and a contribution)
    tacit-bls-p2ceremony seal [--compressed-pk] [--commons-sha256 <hex>] <dir> <commons> <bitcoin-block-hash> <pk-out> <vk-out>
    tacit-bls-p2ceremony beacon <bitcoin-block-hash> <quicknet-round>      SHA-256("tacit-praxis-bls12-381-phase2-beacon-v1" || block || drand)

- `<commons>` is the file `tacit-p1ceremony seal` writes from the closed phase-1 chain (gnark's `SrsCommons`, 2^25). Its SHA-256 is
  pinned (`PinnedCommonsSHA256` in seal.go, once phase 1 is sealed; `--commons-sha256` until then, with no default): `init`,
  `verify-chain` and `seal` refuse any other file, and `seal` also requires the commons and evals `init.json` names. A larger
  commons is cut to the circuit's domain (the next power of two above its constraints): the prefix of every vector, as
  `tacit-p1ceremony trim` writes it, and the same keys as a phase 1 of that domain would give.
- `<circuit.r1cs>` is gnark's R1CS serialization (`ConstraintSystem.WriteTo`, the `groth16_circuit.bin` of SP1's gnark-ffi build).
- `init` runs no randomness: anyone re-runs it from the same two files and gets the same `phase2-0` and `evals` byte for byte.
  `verify-chain --commons --circuit <dir>` does that and then checks every link to the closed head, with every receipt.
- `evals` (Phase2Evaluations: the A, B and public-input parts of the keys, which no contribution touches) has no gnark
  serialization; it is gnark-crypto's encoder over its fields (`ceremony.go`).
- `seal` takes a closed chain: its closed head and the beacon plan fixed before the close (both signed into state.json), the
  Bitcoin block at the planned height (6 confirmations) and the planned drand round. It is gnark's `Phase2.Seal` (the
  beacon-derived last update, then the keys), reading only [α]₁, [β]₁, [β]₂ and the domain from the commons. The proving key is
  written with `WriteDump` (raw, what SP1's gnark-ffi loads) or `WriteTo` with `--compressed-pk`; the verifying key with `WriteTo`;
  `<vk-out>.seal.json` records the inputs. The chain's base (no contribution) is never sealed; `rehearse-seal` seals any head with
  any beacon, for size rehearsals only.
- **A circom circuit's chain (pool v2's transact circuit)** runs on the same queue with snarkjs zkey files instead (zkey.go): the
  head says `"format": "zkey"`, and contribute, contribute-file, upload and verify take the files as they come. snarkjs itself
  (`zkey/snarkjs.mjs`, node + the repo's snarkjs 0.7.6) makes the first file, checks each upload a second time, checks the chain from
  the circuit and seals it:

      tacit-bls-p2ceremony init-zkey --snarkjs zkey/snarkjs.mjs --ptau-sha256 <hex> <dir> <ptau> <circuit.r1cs> "<label>"
      tacit-bls-p2ceremony serve --snarkjs zkey/snarkjs.mjs <dir> <addr>
      tacit-bls-p2ceremony verify-chain --snarkjs zkey/snarkjs.mjs --ptau <f> --ptau-sha256 <hex> --circuit <f> <dir> [<from> <to>]
      tacit-bls-p2ceremony seal --snarkjs zkey/snarkjs.mjs --ptau-sha256 <hex> <dir> <ptau> <bitcoin-block-hash> <final.zkey> <vk.json>

  The ptau is `tacit-p1ceremony export-ptau <commons> <power>` then `snarkjs powersoftau prepare phase2` (both deterministic). A
  contribution is a record with no name (552 bytes) and [δ] scaled by a fresh δ, made in Go (crypto/rand) or by snarkjs; zkey.go's
  check is the record's proof of knowledge against snarkjs's hashToG2 of its transcript, [δ]₁/[δ]₂ against it, and one random linear
  combination of the L and H sections (every point decoded and checked); the seal is snarkjs's beacon step (2^10 iterations) on the
  closed head with the planned beacon, then snarkjs's full check from the circuit.
- `verify-ceremony.sh` re-derives the keys from both published transcripts (phase-1 chain, phase-1 seal against the pin, phase-2
  chain from Initialize, phase-2 seal) and compares them with the published ones.

## Streaming

gnark's in-memory `Contribute` and `Verify` hold whole files as affine points, and `Verify` builds copies of every vector for its
linear combinations. Measured here (synthetic files of the wrap circuit's shape, no commitment, PKK = N), the peak memory grows
by about 190 bytes a point for gnark's `Contribute` and about 1 KB a point for gnark's `Verify` (2^16 to 2^18). At 2^24 a file
holds about 33 million points (N-1 Z points and the private-wire keys, assumed about 16 million), so gnark's in-memory contribution
would need about 6 GB and its check about 32 GB.

So both run streamed, a block of points at a time on every core:

- `stream.go`: a contribution is a scaling of each part by one scalar (δ for [δ]₁ and [δ]₂, δ⁻¹ for PKK and Z, σᵢ for the
  commitment parts), with gnark-crypto's `UpdateValues` proofs over the input's SHA-256. Every point is decoded with gnark's
  checks (curve and subgroup) and must re-encode to its bytes. The output is byte-identical to gnark's update for the same
  secrets (`TestStreamContributionMatchesGnark`, any worker count and block split).
- `vstream.go`: the coordinator's check sums the same random linear combinations gnark-crypto's `UpdateProof.Verify` makes,
  both files side by side, and hands the two sums to that same `UpdateProof.Verify` (one point each), so the pairing and the
  proof-of-knowledge checks are gnark-crypto's own.

Peak resident memory measured (whole test process, Apple M2, 8 cores): streamed contribution 63 MB at 2^16 and 74 MB at 2^18;
streamed check 88 MB and 122 MB; gnark's in-memory contribution 47 MB and 122 MB; gnark's check 140 MB and 523 MB.
Expect about 100 MB for a streamed contribution at 2^24, and about 3.2 GB of disk (the head and the new file, about 1.6 GB each).

**Time.** The work is about 330 µs of CPU per point for both the streamed and gnark's contribution, measured at 2^16 and 2^18 on
an M2 that was heavily loaded (load average 15 to 35 from other jobs; a single G1 decompress-and-check took 140 µs and a scalar
multiplication 185 µs then, which is 2 to 3 times what an idle core does). At 2^24 that is about 3 core-hours: about 25 minutes on
8 free cores, and probably well under that on an idle machine. The streamed check costs the same per point.

**Measured at 2^24** (the frozen wrap circuit: 15,766,586 private-wire keys, 32,543,801 points, files of 1,562,102,747 bytes; AMD
EPYC 7B13): a streamed contribution pinned to 8 cores (16 threads) took 8 min 55 s, 8,501 CPU-s (261 µs a point), peak 129 MB;
on all 128 threads `contribute` over HTTP took 200 s end to end (100 s contributing, 97 s for the upload and the coordinator's
streamed check), client peak 729 MB; the offline `verify` of that link 97 s, 1.3 GB peak. Each contribution adds 32 bytes.

**Initialize and seal** run once, on the coordinator, in memory. Initialize holds the commons (about 9.7 GB as affine points at
2^24), its Lagrange forms (about 8 GB), six per-wire vectors (about 11 GB at 16 million wires), Z and PKK, and the circuit: plan on
80 GB (measured on the wrap circuit at 2^24: peak 65.0 GB, 37 minutes on 112 threads, 66 core-hours; `evals` 3,027,186,008 bytes;
the seal then took 3 minutes and 27.4 GB). `init` runs it on every core (initialize.go, lagrange.go) and writes byte for byte what gnark's own Phase2.Initialize writes
(`TestInitializeParallelMatchesGnark`: 1 to 64 workers, with and without a commitment, with a split wire); `init --gnark` runs
gnark's as a second opinion. What changed:

- the main loop (every term of every constraint, scaled by its coefficient, into six per-wire sums) is one goroutine in gnark; here
  each worker sums the wires it owns, in gnark's order, and wires in very many constraints (the constant wire) are split by
  constraint range and the partial sums added at the end;
- the Lagrange FFTs (four of them: [τⁱ]₁, [τⁱ]₂, [ατⁱ]₁, [βτⁱ]₁; (N/2)·log N scalar multiplications each) run their first stages on
  one, two, four... goroutines in gnark; here every stage keeps about every core busy;
- Z and the per-wire keys (affine additions over N and over the wires) are spread too.

On a Poseidon-like test circuit on the loaded 8-core M2 (`TestInitBench`): 16,201 constraints (domain 2^14) in 22.5 s against
gnark's 43.0 s; 64,801 constraints (domain 2^16) in 108.6 s against gnark's 286.3 s (gnark's run met a heavier load, 25 to 47
against 8 to 30). The time is now nearly all the FFTs (at 2^14: 21.6 s of 23; the main loop 1.4 s, Z and the keys under 0.1 s). The FFTs are the floor: about
0.8 billion scalar multiplications at 2^24 (three G1 FFTs and one G2, which costs about 2.3 times a G1 one), roughly 80 core-hours at
the loaded M2's rate, so about 1.5 to 2.5 hours on 36 cores (the rehearsal box's cores ran a phase-1 contribution at about the
loaded M2's rate per point); gnark's FFTs keep fewer cores busy in their first stages (about 3.7 times
the ideal at 2^24 on 36 cores) and its main loop on one core would add hours more. Not run at 2^24.

The seal (gnark's) holds the head, the evaluations and gnark's copies of them for the key (about 20 GB).

## Status

Built and tested at small sizes only (`go test ./...`: synthetic circuits with and without a gnark commitment; three contributors
through the HTTP coordinator; gnark's `VerifyPhase2` over the transcript gives byte-identical keys to `seal`, and a proof made
with them verifies; tampered links refused by both checks; a phase 1 of four times the circuit's domain cut to it gives gnark's
own keys), and end to end on a box through both HTTP coordinators: a phase 1 at 2^10, closed under a beacon plan and sealed, then a
302-constraint circuit's phase 2 on its pinned output, closed and sealed, and `verify-ceremony.sh` re-deriving the keys.
`fullsize.sh` is the full-size rehearsal for a large box; it has not been run.

Benchmarks: `P2_BENCH=gen,<logN>,<pkk>,<dir>` then `P2_BENCH=<stream|gnark|vstream|gverify>,<logN>,<pkk>,<dir> go test -run TestBench`,
each mode in its own process; `P2_INIT_BENCH=<rounds> go test -run TestInitBench`.
