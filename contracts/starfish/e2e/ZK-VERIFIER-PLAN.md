# Plan: an EVM verifier for the zero-knowledge Ziren shrink

Goal: `ZirenBlockVerifier` checks a zero-knowledge compact shrink proof from the zk fork (branch `zk-main`, head `e8f7f17`, based on Ziren
`d991994`). The verifier must accept exactly what `verify_zk_shrink_for_digest` accepts, including every canonical-encoding rule, and must
fit within 16,777,216 gas and 128 KB per transaction.

## What is reused (2026-12-08 survey of public ProjectZKM repos)

| Source | What | Used for |
| --- | --- | --- |
| ProjectZKM/OPSuccinct `f7fcb14` + `ziren-main-cargo.diff` + `ziren-main-port.diff` | non-zk shrink generator: `crates/ziren-shrink-export` (wire format + AIR "machine" export), `contracts/ziren-shrink-verifier` (reference Solidity, `native/compile.py` source passes, `steps.py` streaming, transport, Keccak transcript, KoalaBear and quintic arithmetic) | base of the new generator; local checkout `/Users/z/opsuccinct-zk`, branch `ziren-zk-verifier` (commit `874ae63` = baseline + port diffs) |
| ProjectZKM/Ziren PR #586 `feat/zk-shrink` (head `9c0009c`, open) | Rust-only zk shrink (no Solidity, export or generator files) | nothing extra for the EVM side; our fork's zk ring goes beyond it |
| OPSuccinct PRs #1-#7, branches `main`, `feat/binary-whir-*`, `feat/bls12381-verifier` | none is zk | — |

Conclusion: no partial zk EVM verifier or generator exists upstream. Everything zk-specific below is new work.

## How the existing generator works (main, not zk)

- The Rust exporter (`export_fixture`) emits only the **AIR constraints** as an RPN "machine" plus the decoded wire packet. The
  **verification procedure** (key absorb, single shard, LogUp-GKR, skip zerocheck, jagged, WHIR) is hand-written in
  `ShrinkReferenceVerifier.sol`, `StackedWhir.sol` and the Yul templates. `compile.py` specializes it through about 60 source passes,
  and `steps.py` splits it into `begin` + `step(i)` transactions.
- So the zk change mostly affects the **hand-written procedure and the wire decoder**. The machine export carries over
  (the zk chips are the same AIRs, shown in the masked zerocheck by `C(T(b)) - pi [b >= h]`).

## Stage map: main shrink to zk shrink (reference = `/Users/z/ziren-zk/src/crates`)

| # | zk stage (Rust reference) | Main counterpart | Work |
| --- | --- | --- | --- |
| 0 | `decode_zk_shrink_strict` (prover/src/shrink/zk.rs:140): bincode vk + proof, requiring the re-encoding to be byte-identical | `wire.rs` packet | NEW strict decoder: fixed `u64` lengths, Option/enum tags 0/1 only, canonical field elements `< p`, sorted unique map keys (`chip_heights`), no trailing bytes. The vk bytes are pinned by hash (`zk_shrink_key_digest` == trusted id) |
| 1 | statement (`zk_shrink_statement_for_digest`): public values fully determined by the digest, the app vk hash and `vk_root`; `digest` = root PV hash | same idea | adapt: `ReduceToStatement` layout; recompute PV digest (Poseidon2) on chain or bake every constant part |
| 2 | `check_canonical_shard` (pcs/src/shard_level/zk_verifier.rs:241), `check_zk_chip`, width checks, no global round or PoW | partial | NEW: every rule, one mutation test per rule |
| 3 | transcript: observe PVs, commitment, chip count, then per chip height + name length + name bytes | similar | adapt the absorb order |
| 4 | random rows: `height_bits` opened in `quotient[0]`, `constrained_height(h, width, 10)`, prep height == key | none | NEW small kernel (heights are fixed by the shape, so most can be baked and checked for equality) |
| 5 | masked LogUp-GKR `verify_logup_gkr_zk_host` (row_gkr/zk.rs:607): virtual leaves, `z_correction`, masked round polys, `ZkCellClaim` outputs | LogUp-GKR kernel | NEW kernel (largest new piece in the procedure) |
| 6 | masked zerocheck `verify_zerocheck_zk_host` (zk_zerocheck.rs:519) with a univariate skip and the `[b < c]`, `[b >= h]` weights | skip zerocheck | NEW kernel; reuses the machine folder |
| 7 | `verify_zk_opening` (zk_verifier.rs:287): zk jagged with full jagged-eval sumcheck (`verify_jagged_evaluation_full`) | jagged step | NEW sumcheck kernel |
| 8 | hiding WHIR `verify_zk_whir_rounds` (whir/zk.rs:1096): zk stages (`zk_stages`), mask weights, zk witnesses, OOD seeds, grind | `StackedWhir` + query kernels | adapt: same Merkle and query skeleton, new per-round mask and weight terms, and a new geometry (`zk_compact_whir_config`) |
| 9 | Keccak transport, KoalaBear and quintic arithmetic, streaming skeleton | same | carry over unchanged |

## Approach

1. **Correctness first: a readable Solidity reference** (`ZkShrinkReferenceVerifier.sol`, no gas limit, run in forge with a large
   gas limit) that ports stages 0-8 one to one. Differential check: a Rust harness in the zk fork dumps the transcript state and each
   stage's claim (`zk_test_hooks.rs` already exists). The Solidity test compares them stage by stage on the real fixture.
2. Mutation suite against the reference: bit flips across the packet (sampled plus every structural field), one case per canonical
   rule, and wrong digest, app vk or key. The native verifier must give the same verdict on each case (a Rust runner over the same
   mutated bytes).
3. **Gas second:** bring the reference into the generator's pipeline (`compile.py` passes, `steps.py` segmentation) as
   `begin` + N `step`s, each under 16.7M gas and 128 KB. The lead estimate is 4-5 transactions and 26-32M gas, unconfirmed.
4. `ZirenBlockVerifier.sol` switches to the zk verifier's digest and statement. `prove-ziren-leg.sh` uses `zk_shrink` plus the new export.

## Fixture

`contracts/starfish/test/fixtures/ziren-zk/` (copied from the box at `/root/zk/out_c`, made by the zk fork's `zk_shrink` example,
result log at `/Users/z/ziren-zk/results/zk-canonical-2026-12-08/`):
`zk_shrink.bin` 324,421 B (sha256 `8a109bd2…2861b`), `application_vk.bin`, `public_values.bin`.
Note: the fixture's packet (324 KB) is larger than main's (about 256 KB). The calldata spans at least 3 transactions before compression.

## Wire format (established by `e2e/zk/zkwire.py`, checked against the native verifier)

- The outer layer is bincode 1.3.3 with fixed-width integers: `usize` and every length are u64 LE, `Option` is a u8 tag 0/1, an enum is a
  u32 variant, and `String` must be UTF-8. A field element is 4 bytes LE in **Montgomery form** (`x * 2^32 mod p`) and must be below p.
  `BTreeMap` keys must be strictly increasing. The vk's `commit` is a Merkle cap (`Vec<[u8; 32]>`), and its `chip_ordering` is a
  `HashMap`, so any order decodes: the vk is pinned by its digest, not by its bytes. Fixture spans: vk 0-560, PVs (250) 560-1560,
  LogUp-GKR 2592-68837 (27 rounds), zerocheck 68837-72249 (17 rounds), opened values to 84501, heights to 84689, and the opening
  bundle 84689-324311 (239,622 B). Then come fixed tails (all empty or zero), and lane = 0.
- The opening bundle is **MessagePack** (`rmp_serde`, structs as arrays). It is accepted only if it re-encodes byte for byte. That
  means minimal integers and array lengths, `[u8; 4]` field limbs below p, an extension element as `[[F; 5], []]`, a digest as a
  32-byte array, and each leaf's rows as the enum `Uniform{width, values}` (width > 0 and divides the values) or `Ragged` (refused
  when it could be `Uniform`). Geometry: commit `chip_dims [(1, 23)]`, area 6,291,456, log stacking 21; 24 reduction rounds;
  3 WHIR rounds plus the final round, with 74/25/18/16 queries; jagged-eval sumcheck 50 rounds; one preceding (preprocessed) commit.
- On chain, the verifier takes the same kind of compact packet as main (the exporter's re-encoding), not these raw bytes. The
  packet must be a one-to-one encoding of a strictly decoded proof, so the canonical rules above hold: every packet maps back
  to exactly one proof the native decoder accepts. The mutation suite is defined on the raw proof and mapped through the exporter.

## Status (2026-12-08)

- Done: generator located and checked out with port diffs (`/Users/z/opsuccinct-zk` `874ae63`), upstream survey, stage map,
  fixture in repo, this plan.
- Stage 0 DONE (reference, not yet Solidity): `e2e/zk/zkwire.py` (strict decoder: bincode + typed MessagePack bundle),
  `e2e/zk/zkmutate.py` (249 cases: 40 canonical/structural rules plus 6 seeded bit flips per span and 16 bundle slices), and
  `e2e/zk/zk_oracle.rs` (native oracle, built on the box as the zk fork's example `zk_oracle`). Result: the native verifier accepts
  the genuine proof and refuses 249/249 mutations. The reference decoder and the native decoding stage agree on 249/249
  (125 refused at decoding, 124 decode and are refused later, by the native shape, statement or proof checks).
- Not done: the Solidity decoder/packet, the statement check, kernels 4-8, the Solidity reference verifier, and gas.

## Estimates (one engineer-agent, with the fork as the reference)

- Strict decoder + statement + canonical/shape checks (0-4): 1-2 days
- Masked GKR (5): 2-3 days; masked zerocheck (6): 2 days; jagged-eval sumcheck (7): 1-2 days; hiding WHIR (8): 3-4 days
- Differential harness + mutation suite: 2 days
- Generator integration, streaming split and gas tuning under the cap: 4-6 days
- Total: about 3 weeks to a tested, cap-compliant verifier.
