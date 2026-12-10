# TacitBlocks v2 formal verification: results

Current status as of `9c60f2d42` (branch `starfish-spec`), 2026-12-08 UTC. The sections below are in the order the work was done; the
per-property table ("Per property") is the place to look up one property. The first pass ran against `461610874a60`.

## Summary

- **Proved, for the functions named (Halmos 0.3.3, symbolic pre-states):** 11 of 11 checks pass. They cover withdraw, deposit and
  reclaim solvency, the SP1 leg's key and gateway refusal, `land` refusing when any verifier refuses, governance access and its
  no-fund-movement cases, and withdraw never paying a dead end. They are proofs only for the functions they call: `land`, `exit`,
  `freeze` and `switchTac` are covered by fuzzing (below), because `land` past the verifier check hits a Halmos SHA-256 tool bug.
- **Fuzzed (not proofs):** the adversarial suite (`fv/adversarial/`) lets the caller choose every verifier answer, every block
  word and list, the exodus state bytes and the hash checks. 20,000 runs x 200 calls (4,000,000 calls) pass for the chain suite,
  and 10,000 x 200 for boxes and the zap, 100,000 runs each for the two legs. Mutation testing: 44 mutants of the five contracts
  were all killed, and after the packed-pools change the 25 chain mutants (M01 to M25) were rerun and all killed.
- **Spend and block programs (Kani, proptest, cargo-fuzz):** S1's value balance and limb checks are proven over all values (the
  spend's ownership and nullifier derivation are tested, not proven); B2, B3 and B5 pass at stated bounds; B1, B4 and B6 are
  tested only (Kani ran out of memory). See "Per property" for each bound.
- **Open:** one solvency-invariant failure in a 20,000-run campaign did not reproduce under a straight replay (see "Packed pools"). Update 2026-12-09: it follows the forge version, not the contract: fails only on forge 1.5.1 to 1.7.1 (non-isolated mode), passes on 1.5.1 with `--isolate` and on every run of 1.8.0 or later (30 of 30 fresh seeds on 1.10.0, 25 of 25 mutants killed); the mechanism inside forge is not identified (see "Packed pools"). Earlier note: fixed-seed reruns are in
  progress. The timing model (P2) checks bookkeeping only. S1 does not cover Poseidon2's own constraints or the FRI/STARK soundness.
- **Not run:** Kontrol (needs the K toolchain), Certora (needs a licence key we do not have), solc's SMTChecker (it does not support
  transient storage), Aderyn (download failed), and the differential suite (it is the leader end-to-end test, not a property proof).
- **The Ziren shrink verifier** has its own section at the end: a differential against Ziren's native verifier, source mutants of the
  generated WHIR tail, and fuzzed streaming transactions.

First pass (2026-12-07/08, against `461610874a60`, branch `starfish-spec`), kept for the record: the package then held a few guards
and decoder bounds, Halmos crashed in the fixture's `setUp`, and the funds-critical properties had no harness. The second pass below
and the per-property table supersede it.

## Contract properties, second pass (2026-12-08 UTC)

Against `starfish-spec` at `bf238db36` (src/ unchanged since), on box A (Ubuntu 22.04, forge 1.10.1, solc 0.8.39, Halmos 0.3.3,
`ulimit -v` 32-64 GB, `nice 10`). The rows for C1-C8, C12 and C13 below are this pass.

- **Halmos now runs.** `fv/halmos/TacitBlocksV2HalmosC.t.sol` etches the chain's runtime code and genesis storage from a
  concrete deployment (`gen_fixture.py` -> `TacitBlocksV2Fixture.sol`), so setUp runs no constructor (whose SHA-256 call
  Halmos 0.3.3 cannot execute). Verifiers, tokens, turns and hasher are mocks at fixed addresses. **11 of 11 checks pass** (36 s,
  loop bound 4, no solver timeout on assertions). These are proofs only for the functions they call, from the symbolic
  pre-states written in each check.
- **Fuzzing, not proof:** `fv/adversarial/TacitBlocksV2Adversarial.t.sol`. The caller chooses every verifier's answer
  (accept, refuse, or accept only other values), every block word and list (pools, shares, exits, moves, deposits and refund
  addresses, queue position, skips, caps word, time), the state bytes the freeze reads, and the exodus hash checks (the mock
  hasher accepts any note opening and non-membership witness). One re-entering receiver is among the actors. Each call
  records the first property it sees broken, and two invariants read it. **20000 runs x 200 calls (4,000,000 calls), 1546 s:
  pass.** `test_reach` shows the handler reaches a landing, a forged-state landing, a freeze, a binding and an exit.
- **Periphery (third pass, 02:02-02:50 UTC):** `fv/adversarial/PeripheryAdversarial.t.sol` covers boxes (C9), the zap (C10)
  and both legs (C11), with the same approach. The chain suite gained `capsNeverStopAWayOut` (C2) and `livenessHolds` (C5);
  rerun at 10000 x 200 (2,000,000 calls): pass.
- **Non-vacuity:** `fv/adversarial/mutate.py` writes 44 mutants of the five contracts (chain, boxes, zap, Ziren leg, SP1 leg)
  into `fv/adversarial/mut/`, and clears forge's persisted failures before each one. **44 of 44 are killed (512 x 150 per
  invariant mutant, 256 runs per leg test).** Earlier wording, for the first 19 chain mutants: it writes 19 mutants of a copy of the contract into `fv/adversarial/mut/`. It never
  touches src/, and it deletes the copy afterwards. **All 19 are killed by the fuzz suite (512 runs x 150 calls each).** The
  8 that name a Halmos check: 7 are killed by it with a counterexample. On M03 (verifier answer ignored), Halmos reaches the
  path past the guard and then stops with its own `f_sha256` sort-mismatch error (a tool bug), not a counterexample.
- **Not covered here:** symbolic `land`/`exit`/`freeze` in Halmos (`land` past the verifier check hits the same SHA-256 bug).

Notes:
1. C13's pro-rata cap (exits of an asset pay at most `exodusHeld`) holds whenever the frozen state's pool equals `inChain`. It
   does when the block proofs are sound, since `land` requires words 13/14 to equal `inChain` and the proven state carries the
   same pools. If a forged state names a smaller pool, the exits are still bounded by `inChain` x UNIT, so C1 holds, but they can
   pay more than `exodusHeld`. That case needs both verifier legs broken, and then `land` could pay out everything anyway. The
   fuzz suite asserts the `exodusHeld` bound only when the pools matched, and asserts the `inChain` bound always.
2. forge 1.10 collects tests only under the `test` directory, so the suite runs with `FOUNDRY_TEST=fv/adversarial`. Halmos
   builds the whole project itself; it was run in a copy without `test/ExodusAudit.t.sol`.

```sh
# from contracts/starfish
FOUNDRY_TEST=fv/adversarial FOUNDRY_INVARIANT_RUNS=20000 FOUNDRY_INVARIANT_DEPTH=200 \
  forge test --skip test/ExodusAudit.t.sol --match-contract TacitBlocksV2AdversarialTest -vv
FOUNDRY_TEST=fv/adversarial FOUNDRY_INVARIANT_RUNS=10000 FOUNDRY_INVARIANT_DEPTH=200 \
  forge test --skip test/ExodusAudit.t.sol --match-contract "BoxesAdversarialTest|ZapAdversarialTest" -vv
FOUNDRY_TEST=fv/adversarial FOUNDRY_FUZZ_RUNS=100000 forge test --skip test/ExodusAudit.t.sol --match-contract "ZirenLegTest|SP1LegTest"
FV_RUNS=512 FV_DEPTH=150 FV_HALMOS=$(command -v halmos) python3 fv/adversarial/mutate.py   # 44 of 44 killed
python3 fv/halmos/gen_fixture.py && halmos --root . --contract TacitBlocksV2HalmosC --loop 4 --solver-timeout-assertion 0
```

## Packed pools (branch `land-gas`, 2026-12-08 UTC)

`land` and `freeze` now keep the four share pools as two words, exactly as words 13 and 14 carry them (`poolWords`, read by
`pools()`), in place of four slots: 73,554 gas less over the four fixture blocks (`test/gasprop/LandGas.t.sol`, -5.2%). Run on a
laptop (forge 1.10, `nice 15`), one job at a time, on the rebased branch:

- **Harness:** the adversarial handler now keeps its own pools and shares, from the words 13 and 14 it sends and from the bytes of
  the state it freezes with, never read back from the chain. After every landing and freeze it checks `pools()` against them (and
  that a non-asset reads zero), and it prices exodus exits from them.
- **New mutants:** M24 (words 13 and 14 swapped in `land`, C1) and M25 (the freeze reads the wrong offset, C13). Both are killed by
  the adversarial suite, and before this harness change they survived it (the unit suites killed them).
- **Mutants, 512 x 150:** M01 to M25, **25 of 25 killed** (M08 and M14 included).
- **Fuzz, 20000 x 200:** `invariant_properties` and `test_reach` pass (4,000,000 calls). `invariant_C1_solvency` failed once in
  the first campaign, at run 13631 ("balance covers what the chain owes: 0 < 7717257630000000000", a 154-call sequence). It did not
  reproduce: the exact 154 calls replayed as a plain test, with C1 checked after each, pass; a second 20000 x 200 C1 campaign on
  this branch passes, and so does one on the unchanged contract (48cff73de) with the same harness. The handler's what-if checks
  (`capsNeverStopAWayOut`, `livenessHolds`) revert to snapshots inside the campaign, which a straight replay does not; that is the
  likely cause, not shown. The failure file was cleared by the mutant run that followed, so the seed is lost. Open: a seeded rerun on
  a box.

Update 2026-12-09: the failure follows the forge version. Seeds `0x101` (current contract) and `0x1` (earlier contract, `48cff73de`) FAIL
under forge 1.5.1 and PASS under forge 1.10.0, deterministically per seed and version, and replays of the saved calls never fail. Further runs (current head `9c60f2d42`, 20,000 x 200,
`invariant_C1_solvency` only): forge 1.10.0 passes 30 of 30 fresh seeds (`0x5eed01` to `0x5eed1e`) and kills 25 of 25 mutants (512 x 150); forge
1.8.0 passes with and without `--no-isolate` (`0x101`, `0x5eed02`, `0x5eed09`); the real 1.7.1 fails `0x101`; forge 1.5.1 fails `0x101`,
`0x5eed02` and `0x5eed09` and passes the same three seeds with `--isolate`. Forge's own replay of a persisted failure passes (also
`0x5eed09`, whose failure showed a nonzero balance and was not replayed with balance logs). Reading: a forge artifact of non-isolated
mode in 1.5.1 to 1.7.1, fixed by 1.8.0 (by more than the isolate default); the mechanism is not identified and a contract path is not
excluded by a mechanism, only by no failure on 1.8.0 or later. Fuzz on forge 1.8.0 or later. Every fuzz
result above should be read with its forge version: the results in this file were run under 1.10.x; the audit guide's recorded test
counts came from 1.5.1. The earlier "six of six fixed seeds pass" is superseded.

## Per property

| Property | Tool and harness | Result | Note |
| --- | --- | --- | --- |
| S1 Spend soundness | Kani `kani/src/lib.rs` (`s1_*`, transcription `s1/balance.rs`); tests `s1/air_mutation.rs` (spend crate, cfg(test)) | **Pass (partial: values only proven)** | Proven: the AIR's balance constraints imply the four limb equations over the integers for every u64 value and carry bit (`s1_balance_limb_equations_hold_over_the_integers`, 10 s; the step from those to in0+in1+dep = out0+out1+exit+fee is a two-line telescoping sum, by hand: the solver did not finish the whole sum in 25 min); a limb with its bit decomposition is below 2^16 (`s1_limb_is_16_bits`); a bool-constrained cell is 0 or 1 (enumeration of all P elements). The transcription matches `SpendAir::eval` on 64 traces. Mutants refuted: carries not bits, top limb dropped, limb bits unconstrained. Ownership and nullifier derivation: TESTED only: 13 bad witnesses (overspend, exit/fee past inputs, carry out of range by P, limb out of range, not the owner, no spend key, wrong nullifier position, hidden nullifier both ways, wrong asset, empty output with value) are each refused, and only by the one constraint group that guards it (so dropping that group admits it). Not covered: Poseidon2's own constraints, FRI/STARK soundness, the hash being collision resistant. |
| B1 Conservation | Kani `kani/block_props.rs` `b_apply_*`; proptest `kani/tests/block_props.rs` | **Tested only (Kani run out of memory)** | Pool and shares move by exactly deposits − exits − tips, exit records and move totals sum to the exits, a share's value never falls. |
| B2 No double spend | Kani `b2_nf_insert_*`, `b_apply_*`; proptest | **Pass (bounded, model)** for `nf_insert`; `apply` tested only | Real `nf_insert` under a binding-commitment model of the tree (4 slots, 2-byte values, any witness): a present value is always refused, an accepted one leaves the ordered list with it inserted (8.8 s). Mutant (`<=` order check) refuted. |
| B3 Notes | Kani `b3_append_*`; proptest | **Pass (bounded) for 1+1 and 1+2 leaves**; 2+3, 3+3 stopped on an unwinding-bound check (harness bound, no counterexample) | Real `Notes::append` vs a naive depth-32 tree, 1+1 to 3+3 symbolic leaves; proptest: the root after every block equals the naive root of every output in published order. |
| B4 Deposits | Kani `b_apply_*`, `b4_pricing_covers`; proptest | **Tested only** (Kani apply out of memory; pricing at 2^40 no result in 12 min) | Deposit covers its shares, published once with its record, its key entered, pool within cap. |
| B5 Totality | Kani `kani/src/lib.rs` (4 harnesses) | **Pass (bounded)** | Inputs of exactly 64 bytes (`State`, `NfWitness`, `NfMember`, `SpendData`) and 128 bytes (`BlockIn`), plus `STATE_LEN == 2264`. Not other lengths, and not `run`, `plan`, `apply`, `forced_parts` or `spend::read`. |
| B5 Totality | cargo-fuzz `fuzz/fuzz_targets/decode.rs` | **Pass (no crash)** | 601 s, 80,332,939 inputs, inputs up to 4096 bytes, same five decoders. Coverage plateaued at 53 edges. |
| B6 Fees | Kani `b_apply_*`, `b6_pricing_*`; proptest | **Tested only** (as B4) | Least fee for a spend of notes, exits leave 10 bps rounded up, tip priced as an exit. |
| C1 Solvency | Halmos `check_withdraw_keeps_solvency`, `check_deposit_keeps_solvency`, `check_reclaim_waits`; fuzz `invariant_C1_solvency` | **Pass: proved per function (Halmos) for withdraw, deposit, reclaim; fuzzed for all calls** | Halmos: from any solvent symbolic books, the call leaves them solvent (inductive step), ETH and a token. `land`, `exit`, `freeze`, `switchTac` are covered only by the fuzz suite, with every verifier answer, block word and list, the exodus state bytes and hash checks chosen by the caller. Killed mutants: M01, M14, M17, M18. The old Certora rule `accounted_books` is still vacuous and was not used. |
| C2 Caps | fuzz: `land` deposits within `capsAt(t)`; `capsNeverStopAWayOut` (on a snapshot: a block's exits and moves, a reclaim and a withdrawal that go through as the caps are also go through with every cap at zero) | **Pass (fuzzed)** | Both sides of C2 are now checked. The exodus `exit` reads no cap (by inspection; not exercised by the what-if). Killed mutants: M16, M20, M21. |
| C3 Only proofs move notes | Halmos `check_land_needs_every_verifier`; fuzz (every successful `land` needs every enabled verifier's yes; no governance call moves `state`/`height`) | **Pass (Halmos, symbolic public values and caller) + fuzzed** | Halmos: with either verifier refusing, no path of `land` succeeds. On mutant M03 Halmos reaches a path past the check and then stops on its own SHA-256 sort bug (an ERROR, not a counterexample); the fuzz kills M03. "Exactly these public values" is not separately checked. |
| C4 Governance cannot move funds | Halmos `check_governance_only`, `check_governance_moves_nothing`; fuzz | **Pass (Halmos for access and for scheduleDrop/cancelDrop/setCaps/retire; fuzzed for all including switchTac and drop)** | Fuzz: no governance call changes a balance, `inChain`, `pendingIn`, `totalOwed` or `state`; the set stays fixed, a drop is never undone, one verifier stays, a drop comes DROP_DELAY after its schedule, the first verifier drops only from a retired, stuck chain. Killed mutants: M04, M05, M19. |
| C5 Forced inclusion | fuzz: safety checked on every successful `land`; bounded liveness `livenessHolds` (on a snapshot, from every reached state of a chain not frozen) | **Pass (fuzzed)** | Safety: the time window and monotone time; no overdue entry left unreached unless 16 are read; a skip only after `skipWait` (by lastLanded and by the first entry), only of overdue entries, never more than reached. Liveness, bounded to the states the fuzzer reaches: anyone can always land a block that reads every queued entry, and once the chain is stuck for `skipWait`, a block passing every overdue entry over always lands. Not shown: that a prover exists (the P1/P2 timing model). Killed mutants: M06, M07, M22, M23. |
| C6 Deposits | Halmos `check_reclaim_waits`; fuzz | **Pass (Halmos for one ETH deposit and reclaim, symbolic terms, time and callers) + fuzzed** | Reclaim only after RECLAIM_AFTER or stale/over cap, pays the refund exactly, at most once; fuzz also checks no deposit is taken in twice or after a reclaim. Killed mutant: M10. |
| C7 Withdrawals | Halmos `check_withdraw_pays_exactly_once`; fuzz | **Pass (Halmos, symbolic books, ETH and a token) + fuzzed** | Pays exactly what is owed, a second call pays nothing. Killed mutant: M02. |
| C8 TAC switch | fuzz | **Pass (fuzzed)** | Once; supply equals (inChain + pendingIn) x UNIT + totalOwed; token at SWITCHED_TAC; total supply never changes; old TAC never leaves. Killed mutant: M11. |
| C9 Boxes | fuzz `fv/adversarial/PeripheryAdversarial.t.sol` `BoxesAdversarialTest` | **Pass (fuzzed: 10000 runs x 200 calls)** | Adversarial signers and callers: the attacker's key, high-s, v 0/1, short signatures, expired deadlines, replay of the last good call, front-running relayers. Checked: only the owner's low-s, unexpired, unused signature completes or reclaims; a completion makes exactly the signed deposit and pays exactly the signed tip; a reclaim pays the whole box (with its live credit) to the signed address; every box holds what was paid less what signed calls took; the boxes contract holds nothing; a box's address is CREATE2 of (asset, owner) alone; a TAC box collects its live credit first. Killed mutants: B01-B08. |
| C10 Zap | fuzz `ZapAdversarialTest` | **Pass (fuzzed: 10000 runs x 200 calls)** | Covers EIP-2612, DAI permit, Permit2 and ETH-to-wstETH. An attacker front-runs each permit, replays Permit2 signatures as its own caller and straight at Permit2, and tries every entry against standing approvals. Checked: no balance moves except by its owner's own deposit, by exactly the cost (the ETH path's excess returns to the refund address); the zap holds nothing and leaves no allowance; a front-run permit never blocks the deposit; each deposit is the one asked. "No admin path" is by inspection (the contract has no such function). Killed mutants: Z01-Z04. |
| C11 Legs | Halmos `check_sp1_leg_only_under_its_key`, `check_sp1_leg_refuses_gateway`; fuzz `SP1LegTest`, `ZirenLegTest` (100000 runs each) | **Pass (Halmos for the SP1 leg; fuzzed for both legs)** | SP1: true only when the fixed-version verifier accepts under the pinned key for exactly these values and proof; never reverts; a gateway, a zero VERIFIER_HASH and a zero key are refused. Ziren: answers exactly its entry's answer for (proof, sha256(publicValues)) and never reverts. The entry scan, against generated bytecode with its own reachability model, refuses exactly reachable DELEGATECALL, CALLCODE and SELFDESTRUCT, and accepts them in push data or dead code. Not covered: the generated Ziren verifier itself (out of scope), and the entry's own calls to other contracts (the scan allows CALL and STATICCALL). Killed mutants: L01-L09; Halmos also fails on L06 (checked by hand on a box copy). |
| C12 Reentrancy and dead ends | Halmos `check_withdraw_never_to_a_dead_end`; fuzz (a re-entering receiver; no ETH or token at a dead end); Slither | **Pass (Halmos for withdraw; fuzzed; lint)** | Killed mutants: M12, M13. Slither result below unchanged. |
| C13 Exodus | fuzz (hash checks broken outright: any note opening and witness passes) | **Pass (fuzzed)** | Freeze only under its rule and for good; the earliest revealed commitment holds the binding and an earlier one always replaces it; each nullifier pays once, to the bound address, at the frozen rate scaled by `exodusHeld`; payouts within the pool's worth. See note 1. Killed mutants: M08, M09, M15. |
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

## S1 and B1 to B4, B6: second run (2026-12-08, box A, each job alone under a 12 to 25 GB cap)

Kani 0.68, `-Z stubbing --no-assertion-reach-checks --no-memory-safety-checks` (overflow, unwinding and every assertion checked).
Commands: `fv/kani/run-b.sh` (groups s1, b3, b2, pricing, apply, mutants, props, s1tests). The block harnesses live in
`fv/kani/block_props.rs`, compiled into fv/kani-block (the block crate's sources, copied unchanged by a build script) under `cfg(kani)`;
the S1 tests in `fv/s1/air_mutation.rs`, compiled into fv/s1-spend the same way. block/ and spend/ carry no harness lines.

| Harness or test | Result |
| --- | --- |
| `s1_balance_limb_equations_hold_over_the_integers` | Pass, 10.5 s |
| `s1_balance_implies_integer_conservation` (the whole sum) | No result: stopped by hand after about 25 min |
| `s1_limb_is_16_bits` | Pass, 3.5 s |
| `s1_bool_constraint_is_a_bit_for_every_element` (test, all P elements) | Pass (a Kani version did not finish in 3 min) |
| mutants `s1_carries_unconstrained`, `s1_top_limb_dropped`, `s1_limb_bits_unconstrained` | Refuted (counterexample found), as required |
| `fv_s1` constraint-mutation tests (11 tests, 13 bad witnesses) | Pass: each refused only by its guarding group; groups checked against the AIR (371 constraints per row: 148 Poseidon2, 223 the spend's) |
| `b2_nf_insert_refuses_present_and_keeps_order` (3 records, swapped slots) | Pass, 8.8 s; mutant (weak order) refuted, 9.1 s |
| `b3_append_1_1`, `b3_append_1_2` | Pass, 233 s and 220 s; mutant (`filled` not kept) refuted, 269 s |
| `b3_append_2_3`, `b3_append_3_3` | Failed only an unwinding assertion in `append`'s inner loop (the harness's bound); no property failed |
| `b_apply_one_spend_{deposit,exit,all}` | Out of memory at a 12 GB cap (box shared with a rehearsal); two- and three-spend harnesses and the `apply` mutants not run |
| `b4_pricing_covers` (2^40 bounds) | No result in 12 min; other pricing harnesses not run |
| proptest `fv/kani/tests/block_props.rs` (TESTING) | Pass: the block applies exactly when the independent specification says so and takes exactly its queued entries (1,800 blocks over 300 chains: 1,286 applied, 5,073 spends, 1,413 queued taken, 581 passed over, 3,565 deposits, 1,128 exits, 569 moves, 649 tipped blocks), and B1/B2/B3/B4/B6 equations hold after each; tampered results (pool, shares, exit amount, dropped key, dropped deposit, reordered outputs, root) all caught; spent keys refused in later blocks |

No property counterexample was found. What remains: the `apply` harnesses need a bigger memory budget or a smaller encoding (B1, B4, B6
and B2's in-block part are tested, not proven); B3 at 2+ leaves per append needs the unwind bound fixed; the full S1 sum; S1's
ownership and nullifier parts are tested by mutation, not proven (they rest on Poseidon2 and the STARK). Pins: an earlier
version appended a `#[cfg(kani)]`/`#[cfg(test)]` `mod` line to block/ and spend/'s lib.rs; those compile to nothing yet changed the SP1
ELF's SHA-256 (the program key stayed the same), so the harnesses moved to fv/kani-block and fv/s1-spend and block/ and spend/ are back
to the pinned sources. `programs/pins.sh` only reproduces at its fixed staging root /tmp/tacit-v2-guests (the paths the compiler sees
move the code), and now refuses any other PINS_ROOT.

## The Ziren shrink verifier (`fv/ziren/`)

### Regenerated verifier: 30-round Poseidon2, Q6 schedule (2026-12-09; logs in `/Users/z/q6-final/results/`, outside the repo)

Build: the streaming (begin + 2 steps) verifier regenerated for the 30-round Poseidon2 and the Q6 schedule (folds [3,4,4,3,3], rates
[6,7,9,10,11], queries [49,41,30,27,24], grind 28, Johnson m=1, final polynomial 2^4). Entry runtime code hash
`0xcb04bb9a489b4ab750707177b9fee0a3a388514927cf98f80e08da4e7d6fee06` (13,338 bytes), recorded in `programs/pins.json`; one build, a
second rebuild to confirm it reproduces was not run. Program key `0x00c2ea52...fa1e7` (fork commit `c7e7058`).

| Check | Kind | Result |
| --- | --- | --- |
| Real shrink proof, 3 transactions on local Anvil with the transaction cap enforced | Measured | Accepted. `begin` 11,641,140, `step0` 2,960,100, `step1` 5,350,041: **19,951,281 gas** (+1.04% over the earlier Q6 figure 19,746,216; `begin` +283K, plausibly the added hardening, not isolated). Packet 225,246 bytes |
| `diff_corpus.py` vs Ziren's native verifier, 1,515 cases (PER_CLASS=10) | Fuzz | 47 disagreements: 45 nonzero `local_cumulative_sum`, 2 nonzero WHIR-only slots; all on-chain refuses and native accepts (the `begin` hardening). The comparator now computes the hardening predicate independently: 0 unexpected, 0 cases of on-chain accepts and native refuses; the wire check refused 40 of 40 |
| `wire_scan.py`, all 61,248 wire bytes of `begin` | Exhaustive (one flip per byte) | 40 accepted, each with the same state but for the calldata running hash, each finishing `verified` (previous build: 51 of 60,864) |
| `stream_fuzz.py` | Fuzz | 550 sequences, 6,600 transactions, 423 verified, 0 violations (previous build: 11,400 transactions) |
| `whir_mut.py` over all 542 mutation sites with the extended corpus | Mutation | 510 killed, 3 do not compile, 29 survivors, all accounted for (below). Previous build: 140 of 140 |
| `params.py` at Q6 (m=1, target 145) | Static | As printed: weakest component 145.00 bits, union of 27 components 142.02 bits. Two external reviews (9 December 2026) corrected the batching row: 142.01 / 141.01 at full grinding credit and 128.01 / 127.01 at half credit (`--quantum`); the script is unchanged and its 145.00 / 142.02 and 131.00 / 128.02 are superseded. This is accounting of the final WHIR stage under conventions (half credit for grinding is not a theorem), not a quantum security level, and not a statement about the whole proof. Zero grinding credit: batching 114.01 raw (117.01 in the Jo26 form, unchecked by us); the weakest component of the whole stack is about 101.5 raw. See `docs/QUANTUM-STATUS.md` |

The 29 survivors: Merkle loops for the 41- and 30-query rounds and several call offset, length and carried-state guards were a gap in
the tamper corpus, now killed by added tampers. The final-polynomial checks (Yul lines 716, 718, 728) cannot be reached by tampering a
real proof, because the coefficients and query points enter the Fiat-Shamir transcript first; they were separated by fault injection
after the transcript, which shows the checks are live but does **not** prove that a transcript-consistent forgery is impossible. 21
`returndatasize` and header guards were separated by a forwarding stub that bends one answer. Mutant 369 is equivalent (implied by the
`calldatasize` checks). Mutants 53, 149, 233 and 394 compile to identical bytecode.

**Not run on the regenerated build:** `testSavedFullShrinkWhirComponent` and `testSavedPackedWhirComponentParity` (they need a file no
generator produces); Halmos on the new Yul; a second rebuild to confirm the entry code hash reproduces; a build without the `begin`
hardening to isolate the gas change; Q6 fixtures for some starfish tests.

### Previous build (2026-12-08): default schedule, 20-round Poseidon2, kept for the record

Build: the streaming (begin + 2 steps) verifier OPSuccinct's generator made for the real step-5 compact shrink
(profile `0x1223f30c…`, program hash `0x973f2fe9…`). Not the pinned block-program build; rerun at the freeze.

| Check | Kind | Result |
| --- | --- | --- |
| `diff_corpus.py`: streaming on-chain verifier (3 txs at the cap) vs Ziren's native verifier, 1,514 cases in 67 classes (every field/hash class, header, chunk edges, unread slots, statement digest, length, transport) | Fuzz | 0 disagreements; 72 accepted by both, all unread slots (cumulative sums, original commitments) or equivalent transport |
| `wire_scan.py`: every byte of begin's transported wire flipped, accepted ones driven through every step | Exhaustive (one bit per byte) | 51 of 60,864 accepted, all finish `verified` with the honest chunks and a state equal to the honest one but for the calldata running hash: 16 are ABI padding past the wire, 31 the unread `main_original_commitment`, 4 the blanked `batch_grinding_witness` slot that chunk 0 supplies. Malleability, no altered checked value |
| `stream_fuzz.py`: 4 senders, honest + 3 refused mutants + 1 unread mutant, random begin/step/replay/tamper, model-checked | Fuzz | 550 sequences, 11,400 txs, 0 violations |
| `whir_mut.py`: 140 source mutants of the generated WHIR tail vs 359 tampered segment inputs (revert data compared) and `params.py` | Mutation | 140/140 killed |
| Earlier 541/542 proof-mutant run's survivor (field 13897, `local_cumulative_sum`) | Explained | Equivalent: the native verifier accepts it too (unread in the plain jagged verifier) |
| `params.py`: schedule recomputed from the Yul constants | Static, exhaustive | Matches the claim (folds [1,3,4,4,4], rates [4,6,8,10,12], queries [57,37,27,22,18], grind 27, Johnson m=3): weakest component 128.32 bits, union of the 26 WHIR components 127.15 bits (classical accounting of the final stage, not a quantum level; the reviewed batching correction applies to the Q6 schedule above) |
| `pins.py`: key, program, modules not caller-supplied | Static + node | Pass (constructor refuses permuted/missing/replaced kernels, other tail/closing; begin refuses any profile-id bit; the leg takes the real entry) |
| `ZirenFieldArith.t.sol` (tail's E5 text, generated by `extract_arith.py`) | Halmos proof / fuzz | `plus`, `minus`, canonicity proven; `times`, `scale` fuzz + edge grid (halmos unfinished); `invertE` fuzz; X^5+X^2-1 irreducible |

Hardening (generator): refuse a nonzero `local_cumulative_sum` and a nonzero WHIR-only slot in begin's packet. A check that
`main_original_commitment` equals `main_commitment` was tried and dropped: honest proofs differ there.
Union bound to 128: query grinding 27 -> 28 gives 128.13 (no gas change, about 2x the prover's query grinding); or one more
query in rounds 0 and 2 (58, 28) gives 128.37 at a few tens of thousands of gas (not measured).
Not covered: the kernels' and entry's source mutation, a second genuine proof of the same build, Merkle/transcript under SMT.
