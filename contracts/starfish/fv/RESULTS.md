# TacitBlocks v2 formal verification: results

First real run of this package, 2026-12-07/08 (UTC), against commit `461610874a60c5ba250d160181ef5224655d5a8d`
(branch `starfish-spec`), on a rented Linux box (Ubuntu 22.04, 64 cores, each tool under a memory cap).

## Summary

- **Passed:** B5 (decoder totality) at its stated bounds, with Kani and a 10-minute fuzz run; the P2 timing model's `Safety`
  invariant with Apalache, at 12 steps; Slither found nothing in `src/`.
- **Failed:** nothing on a property. Every failure seen was a harness or tool problem, listed below. No counterexample was found.
- **Not run:** S1, B1 to B4, B6, C1 to C13. Most have no harness in this package. The ones that do (Halmos, Certora) could not run:
  Halmos crashes inside the fixture's `setUp`, and Certora needs a licence key we do not have.

The package so far is a skeleton. Its harnesses cover a few guards and decoder bounds, not the properties SOUNDNESS.md and
docs/V2-FV-BRIEF.md name. None of the funds-critical properties (C1 solvency, C3 only proofs move notes, C4 governance cannot
move funds, C5 forced inclusion, C13 exodus, B1 conservation, B2 no double spend, S1 spend soundness) has been formally checked.

## Per property

| Property | Tool and harness | Result | Note |
| --- | --- | --- | --- |
| S1 Spend soundness | none | **Not run** | No harness. Research-grade per the brief. |
| B1 Conservation | none | **Not run** | No harness. |
| B2 No double spend | none | **Not run** | No harness. |
| B3 Notes | none | **Not run** | No harness. |
| B4 Deposits | none | **Not run** | No harness. |
| B5 Totality | Kani `kani/src/lib.rs` (4 harnesses) | **Pass (bounded)** | Inputs of exactly 64 bytes (`State`, `NfWitness`, `NfMember`, `SpendData`) and 128 bytes (`BlockIn`), plus `STATE_LEN == 2264`. Not other lengths, and not `run`, `plan`, `apply`, `forced_parts` or `spend::read`. |
| B5 Totality | cargo-fuzz `fuzz/fuzz_targets/decode.rs` | **Pass (no crash)** | 601 s, 80,332,939 inputs, inputs up to 4096 bytes, same five decoders. Coverage plateaued at 53 edges. |
| B6 Fees | none | **Not run** | No harness. |
| C1 Solvency | Certora `accounted_books` | **Not run** | No Certora key. The rule as written (`a + b + c >= a`) is always true and would not prove solvency even if it ran. |
| C2 Caps | Halmos `check_caps_are_u64` | **Not run** | Halmos crashes in `setUp` (below). Only checks a cap fits in u64, not that landings respect caps. |
| C3 Only proofs move notes | Certora `verifier_table_is_bounded`, `configured_verifier_slots`; Halmos `check_enabled_verifier_set_is_nonempty` | **Not run** | No Certora key; Halmos crash. These check the verifier table's shape, not `land`. |
| C4 Governance cannot move funds | none | **Not run** | No harness. |
| C5 Forced inclusion | none (contract); see P2 | **Not run** | No contract harness. |
| C6 Deposits | Certora `refund_domain_separation`; Halmos `check_dead_end_refunds_are_rejected` | **Not run** | No Certora key; Halmos crash. |
| C7 Withdrawals | Certora `withdrawals_do_not_rewrite_state` | **Not run** | No Certora key. |
| C8 TAC switch | none | **Not run** | No harness. |
| C9 Boxes | none | **Not run** | No harness. |
| C10 Zap | none | **Not run** | No harness. |
| C11 Legs | none | **Not run** | No harness. |
| C12 Reentrancy and dead ends | Slither 0.11.6 (static, all detectors) | **Pass (lint only)** | 0 findings in `src/` (tests, scripts, libs filtered). A lint, not a proof. Halmos `check_dead_end_refunds_are_rejected` and `check_oversized_forced_payload_is_rejected` not run (crash). |
| C13 Exodus | none | **Not run** | No harness. |
| P2 Timing rules compose | Apalache `apalache/TacitBlocksV2Timing.tla` | **Pass (bounded, weak)** | `Safety` holds for every run of 12 steps with ForceDelay=2, SkipAfter=2, ExodusAfter=8, MaxForced=2. `Safety` only checks bookkeeping (`now >= lastLanded`, `queueDone <= Len(queuedAt)`, `skipRun <= 3`, `lastSkipped <= now`). The model has no exodus or stuck transitions, does not use `TimeWindow`, and does not state that a forced entry is eventually included. It does not yet prove P2. |

Other entry points:

| Entry point | Result | Why |
| --- | --- | --- |
| solc SMTChecker (`static/run.sh`) | **Cannot run** | solc 0.8.39's SMTChecker stops with "Transient storage variables are not supported." |
| Aderyn | **Not run** | Release download failed on the box; not retried. |
| Kontrol | **Not run** | Not installed: needs the K toolchain (kup/nix), a large install, and it would run the same `check_*` targets Halmos cannot set up. |
| Differential (`differential/run.sh`) | **Not run** | Needs node, anvil and the node/wallet binaries built on the box. It is the existing leader end-to-end suite, not a property proof. |

## Problems found in the package (fixed in this commit)

1. `apalache/TacitBlocksV2Timing.tla` did not parse: `Min` was undefined, `Next` bound `t` twice in one scope, `Advance`
   left the other variables unassigned, and `2 ^ skipRun` made Z3 answer "unknown". Fixed with a `Min` and `Pow2` definition,
   parenthesised quantifiers, `UNCHANGED`, type annotations and a `CInit` for the constants. The transitions are otherwise
   unchanged.
2. `apalache/run.sh` used a `--const` flag Apalache does not have; it now uses `--cinit=CInit`.
3. `halmos/run.sh` passed `--match-test 'check_.*'`, which Halmos prefixes again (`^check_.*check_.*`), so no test matched.
   The flag is removed.
4. `kani/src/lib.rs`: `witness_decoders_are_total_for_short_inputs` used `unwind(2)` for a two-iteration loop in
   `SpendData::from_bytes`, so Kani reported an unwinding-assertion failure (the bound, not the code). Raised to `unwind(3)`;
   all four harnesses then pass.
5. `fuzz/run.sh` failed with "could not find a cargo project"; it now passes `--fuzz-dir .`.

Not fixed: Halmos cannot execute the fixture's `setUp` (`TacitBlocksV2Base` in `test/TacitBlocksV2.t.sol`). Halmos 0.1.13
stops on opcode `0x5e` (MCOPY) while deploying the contract; 0.2.4 fails with a Z3 "parser error"; 0.3.3 fails with
`Sort mismatch ... f_sha256_66 ... supplied sort is (_ BitVec 528)` on a SHA-256 precompile call. These are tool limits; the
harness needs a fixture Halmos can execute (or a newer Halmos) before any `check_*` result exists.

## Tools and exact commands

Tools: forge 1.10.1, solc 0.8.39 (solc-select), Halmos 0.1.13 / 0.2.4 / 0.3.3, Kani 0.68.0 (cargo-kani), cargo-fuzz 0.13.2
on nightly-2026-03-04, Apalache 0.47.2 (OpenJDK 17, `JVM_ARGS=-Xmx4g`), Slither 0.11.6. Certora and Kontrol: not installed.

From the repository root:

```sh
# B5, Kani (exit 0: 4 of 4 harnesses verified)
cargo kani --manifest-path contracts/starfish/fv/kani/Cargo.toml --tests

# B5, fuzz (no crash in 600 s); ASan needs no `ulimit -v`
(cd contracts/starfish/fv/fuzz && cargo +nightly-2026-03-04 fuzz run --fuzz-dir . decode -- \
  -max_total_time=600 -rss_limit_mb=4096 -malloc_limit_mb=4096)

# P2, Apalache (EXITCODE: OK, no invariant violation up to 12 steps)
apalache-mc check --cinit=CInit --init=Init --next=Next --inv=Safety --length=12 \
  contracts/starfish/fv/apalache/TacitBlocksV2Timing.tla

# C12 lint, Slither (0 results)
(cd contracts/starfish && slither . --foundry-compile-all --filter-paths "lib|test|fv|script")

# Halmos (fails in setUp, see above)
halmos --root contracts/starfish --match-contract TacitBlocksV2Halmos

# SMTChecker (stops: transient storage unsupported)
(cd contracts/starfish && solc --via-ir --optimize --model-checker-engine chc --model-checker-targets all \
  --base-path . --include-path ../lib/solady/src solady/=../lib/solady/src/ src/TacitBlocksV2.sol)
```

The `run.sh` scripts in each directory run the same commands.

## What is needed next

Harnesses for the funds-critical properties: C1, C3, C4, C5 and C13 over `land`, `withdraw`, `reclaim` and governance
(Certora with a key, or Kontrol); Kani or Lean for B1, B2, B4 and B6 on `apply`; a Halmos-compatible fixture; a P2 model
with the exodus, stuck and forced-inclusion liveness rules; and the S1 plan in the brief.
