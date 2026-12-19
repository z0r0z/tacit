# TacitBlocksV2 formal verification: results

Results for the deployed beta contracts: the sources in `contracts/starfish/src` (the core `TacitBlocksV2` is at
`0x000000000000001a8f86d612db457d7c0252a282`; the other addresses are in `script/create3.json`). Run on 2026-12-18 (UTC) on
`contracts/starfish/src` at git tree `8153bdeef51adcfc6113abfab10cd5ef2731bacb`, with the harness in this folder. That tree is the one of the
release commit `58afa1ea8`, and `contracts/starfish/src` has not changed on `main` since. From a clean checkout on forge 1.5.1,
`script/verify-pins.sh` ends with "source matches the pins" (all 15 rows ok), and `script/verify-pins.sh <RPC URL>` against Ethereum
mainnet ends with "source and deployed contracts match the pins": the sources compile to the creation codes of `programs/pins.json`, and the
code at every address of `script/create3.json` is the pinned code.

The properties (S1, B1 to B6, C1 to C13) are stated in `docs/V2-FV-BRIEF.md`.

## Summary

- **Symbolic (Halmos): 28 of 28 checks pass** (23 in `TacitBlocksV2HalmosC`, 5 in `TacitBlocksV2Halmos`). That result needs Halmos 0.3.3
  with the one-line SHA-256 fix in `fv/halmos/halmos-0.3.3-sha256.patch`; stock Halmos 0.3.3 on the same checks passes 17 and reports the
  other 11 as errors (a sort mismatch on a SHA-256 call, never a counterexample). See "Halmos and SHA-256". The checks prove, from symbolic
  pre-states and for the functions they name: solvency over `withdraw`, `deposit`, `reclaim` and `refundForced`, and `force`'s escrow;
  `land` refusing when a verifier refuses; the freeze rule (`freeze(s, i)` opens exactly when `_exodusDue` says, never before the oldest
  unread entry has waited FORCE_DELAY + EXODUS_AFTER) and the lag `force` stamps on an entry; what the freeze sets aside; governance access and its
  no-fund-movement cases, `retire`'s refusals included; `switchTac`'s refusals; `withdraw` paying once and never to a dead end; and the SP1
  leg. They are proofs for those functions and no others. Run Halmos on an otherwise idle machine: on a busy one `check_force_lag_rule`
  reports counterexamples that do not replay (see "Halmos against the mutants").
- **Fuzzed, not proofs (`fv/adversarial/`):** the caller chooses every verifier answer, every block word and list,
  the exodus state bytes and the hash checks. Chain suite: three campaigns of 20,000 runs x 200 calls, 4,000,000 calls each, 12,000,000 in
  all (two at the suite's test parameters, one at the deployed launch parameters); boxes 2,000,000 calls; zap 2,000,000 calls; both verifier
  legs 100,000 runs per fuzz test. All pass, with no handler call reverting unexpectedly (`reverts: 0`). The three chain campaigns ran before
  the scripted test `test_switch_tac_refuses_a_pending_tac_deposit` was added to the chain suite, which is the one difference from the final
  harness (see "Fuzz campaigns"); the boxes, zap and leg campaigns ran on the final harness.
- **Mutation testing:** 129 mutants of the five contracts (the core, the boxes, the zap, the Ziren leg, the SP1 leg); **129 of 129 killed**
  in the one full run of the final harness. The six full runs before `test_switch_tac_refuses_a_pending_tac_deposit` was added killed 129
  five times and 128 once (M86 survived that run: the random campaign alone kills it only some of the time, the scripted test kills it every time). Halmos was also
  run against 59 of the mutants: 44 are killed by at least one of its checks and 15 by none (the fuzz suites kill those), and five of the 28
  checks kill none of the mutants it was run on. See "Halmos against the mutants".
- **Spend and block programs (Kani, proptest, cargo-fuzz):** Kani verdicts exist for B5 (4 of 4 harnesses), for S1's value balance and limbs, for
  B2's `nf_insert`, for B3's `Notes::append` at 1+1 and 1+2 leaves, and for one pricing helper of B4 (`b4_pricing_covers`). **B1, B4 and B6
  have no Kani verdict** for the block program itself (CBMC ran out of memory or the time limit passed): they are covered by tests only, and
  nothing in this file calls them proven. proptest (4 tests) and the S1 constraint-mutation tests (11 tests) pass; cargo-fuzz ran
  79,146,816 inputs on the decoders with no crash. See "Spend and block programs".
- **Static analysis:** Slither reports 272 results on `src/` (2 High, 16 Medium, 47 Low, 206 Informational, 1 Optimization); each High and Medium
  finding was read and none is a defect (see "Static analysis").
- **Build and unit tests, over the whole tree with no test skipped by flag, on the final tree:** `forge build` and `forge test` exit 0 on forge 1.5.1, the version the repository pins (45 suites: 495 tests
  passed, 0 failed, 5 skipped), and on forge 1.10.1 (40 suites: 469 passed, 0 failed, 5 skipped). The 5 skipped are the five mainnet-fork suites (one test each), which skip themselves when
  no fork is given; they were not run. The five adversarial suites run inside `forge test` on 1.5.1 only (at forge's default invariant size), which
  is the difference in the counts.
- **Not covered, not run:** `TacitV2Calls`, `TacitV2Lens`, `ZirenStreamGate`, `TacitV2Hasher`, `FixedTurns` and
  `SP1VerifierPraxis` have no tool run beyond their unit suites and Slither. `TacitSeatsV2` has no Halmos, fuzz or mutation harness either
  (unit suites and Slither), but all 9 of its external state-changing functions have Lean models and theorems (`lean/CONTRACT.md`). Kontrol, Certora, solc's SMTChecker, Aderyn, the Apalache
  timing model and the differential suite were not run. S1 does not cover Poseidon2's own constraints or the FRI/STARK soundness. See
  "Not covered, not run".

## What the results mean

- **Proved:** a solver found no counterexample for any input of the stated shape. Halmos: every value of the symbolic arguments, from the
  symbolic pre-state each check writes (not from every reachable state). Kani: every value within the harness's stated bounds.
- **Fuzzed:** no violation in the stated number of random calls. Not a proof. The invariant campaigns run with
  `FOUNDRY_INVARIANT_FAIL_ON_REVERT=true`: a handler call that reverts unexpectedly fails the run.
- **Tested:** fixed or property-based test cases pass.
- **Killed mutant:** a copy of a contract with one deliberate bug (`fv/adversarial/mutate.py`; `src/` is never touched) makes a test or a
  Halmos check fail. A mutant that survives would show a check that cannot fail.

## Tested tree, tools and environment

| Item | Version |
| --- | --- |
| Contracts | `contracts/starfish/src`, git tree `8153bdeef51adcfc6113abfab10cd5ef2731bacb` (solc 0.8.39, via-IR, EVM prague: `foundry.toml`) |
| Libraries | forge-std v1.16.1 (`620536f`), solady v0.1.26 (`acd959a`), as `programs/toolchain.json` pins |
| forge 1.5.1 (`b0a9dd9c`, 2025-12-19) | the version `programs/toolchain.json` and `programs/install-forge-deps.sh` pin: the full-tree `forge build` and `forge test`, `script/verify-pins.sh` |
| forge 1.10.1 (`7c15a1dd`, 2026-11-26) | the fuzz campaigns, the mutation runs, the Halmos builds, a second full-tree run |
| Halmos 0.3.3 (z3 4.12.6, Yices 2.6.4, Python 3.12) | with `fv/halmos/halmos-0.3.3-sha256.patch` applied (see "Halmos and SHA-256"), and the stock package for the comparison |
| Kani 0.68.0 (CBMC 6.11.0), cargo-fuzz 0.13.2 on nightly-2026-03-04, Slither 0.11.6 | |
| Machine | a rented box, AMD Ryzen 9 5950X (16 cores, 32 threads), 125 GB RAM, Ubuntu 22.04; several jobs ran side by side |

Why two forge versions: 1.5.1 is the version the repository pins, so the build, the unit suites and `verify-pins.sh` ran on it. The long
invariant campaigns ran on 1.10.1. Foundry 1.10 collects tests only under the `test` directory, so the fv suites run with
`FOUNDRY_TEST=fv/adversarial`; the adapters in `test/fv/` import the suites, so that a plain `forge build` fails when a harness falls behind
the contracts, and a plain `forge test` on 1.5.1 runs the adversarial suites at forge's default invariant size (256 runs x 15 calls).

## Per property

Each row says what was run; the mutants of `mutate.py` for each property are listed under "Mutation testing".

| Property | Tool and harness | Result |
| --- | --- | --- |
| S1 Spend soundness | Kani `fv/kani/src/lib.rs` (`s1_*`, with the transcription `fv/s1/balance.rs`); tests `fv/s1/air_mutation.rs` | **Value balance and limbs: verified (Kani). Ownership, nullifier derivation, asset and empty slots: tested only** |
| B1 Conservation | proptest `fv/kani/tests/block_props.rs`; Kani `b_apply_*` (`fv/kani/block_props.rs`) | **Tested only: no Kani verdict** |
| B2 No double spend | Kani `b2_nf_insert_*`; proptest | **`nf_insert` verified under a model of the tree (bounded); `apply` tested only** |
| B3 Notes | Kani `b3_append_*`; proptest | **`Notes::append` verified for 1+1 and 1+2 leaves; 2+3 and 3+3: no verdict; tested** |
| B4 Deposits | Kani `b4_pricing_covers`, `b4_pricing_cost`; proptest | **Tested only for deposits; the pricing helper `covers` verified at 2^40 bounds; `b4_pricing_cost`: no result** |
| B5 Totality | Kani `fv/kani/src/lib.rs` (4 harnesses); cargo-fuzz `fv/fuzz/fuzz_targets/decode.rs` | **Verified (bounded) and fuzzed: no crash** |
| B6 Fees | proptest; Kani `b6_pricing_*` | **Tested only: no Kani verdict** |
| C1 Solvency | Halmos `check_withdraw_keeps_solvency`, `check_deposit_keeps_solvency`, `check_reclaim_waits`, `check_refund_forced_credits_once`, `check_refund_forced_refusals`, `check_force_escrow_rules`; fuzz `invariant_C1_solvency` and per-call checks | **Proved per function (Halmos); fuzzed for every call** |
| C2 Caps | fuzz (every landing; `capsNeverStopAWayOut`); `test_land_refuses_deposits_past_the_caps`; Halmos `check_caps_are_u64` | **Fuzzed and scripted** |
| C3 Only proofs move notes | Halmos `check_land_needs_every_verifier`; fuzz | **Proved for the verifier refusal (Halmos); fuzzed for the rest** |
| C4 Governance cannot move funds | Halmos `check_governance_only`, `check_governance_moves_nothing`, `check_retire_refuses_unusable_successors`, `check_retire_refuses_a_delegated_account`, `check_enabled_verifier_set_is_nonempty`; fuzz | **Proved for access, for no fund movement and for `retire`'s refusals (Halmos); fuzzed for every governance call** |
| C5 Forced inclusion | Halmos `check_force_escrow_rules`, `check_oversized_forced_payload_is_rejected`; fuzz (safety on every landing, bounded liveness); scripted tests | **Proved for `force`'s escrow and size bound (Halmos); fuzzed for the queue rules and liveness** |
| C6 Deposits | Halmos `check_reclaim_waits`, `check_reclaim_waits_for_a_queued_entry`, `check_deposit_keeps_solvency`, `check_dead_end_refunds_are_rejected`; fuzz | **Proved (Halmos) for one ETH deposit and its reclaim, for a queued entry's hold, and for dead-end refunds; fuzzed** |
| C7 Withdrawals | Halmos `check_withdraw_pays_exactly_once`; fuzz | **Proved (Halmos, ETH and a token); fuzzed** |
| C8 TAC switch | Halmos `check_switch_tac_refusals`; fuzz | **Proved for the refusals (Halmos); fuzzed** |
| C9 Boxes | fuzz `BoxesAdversarialTest` | **Fuzzed (2,000,000 calls)** |
| C10 Zap | fuzz `ZapAdversarialTest` | **Fuzzed (2,000,000 calls)** |
| C11 Verifier legs | Halmos `check_sp1_leg_only_under_its_key`, `check_sp1_leg_refuses_gateway`; fuzz `SP1LegTest`, `ZirenLegTest` | **Proved for the SP1 leg (Halmos); fuzzed for both legs (100,000 runs per test)** |
| C12 Reentrancy and dead ends | Halmos `check_withdraw_never_to_a_dead_end`, `check_dead_end_refunds_are_rejected`; fuzz; Slither | **Proved for `withdraw` and deposit refunds (Halmos); fuzzed; static analysis read** |
| C13 Exodus | Halmos `check_freeze_only_when_due`, `check_freeze_waits_for_the_oldest_entry`, `check_freeze_sets_aside_what_the_chain_holds`, `check_force_lag_rule`, `check_refund_forced_credits_once`; fuzz; `testFuzz_freeze_rule` | **Proved for the freeze rule, the lag and the set-aside (Halmos); fuzzed for binding, exits and refunds** |

The two layout checks (`check_layout`, `check_layout_of_the_pass_over_run`) and `check_genesis_books_are_empty` are guards of the harness
itself: the first two compare the contract's getters with the storage slots the other checks write, and the third reads the books the
constructor leaves. `check_caps_are_u64` holds by the type of the getter (`capOf` returns a `uint64`): it can fail only if the getter's
signature changes, and it is no evidence about the caps (C2's evidence is the fuzz suite and the scripted cap test).

What each row covers, and what it does not:

- **C1.** Halmos, from symbolic solvent books (ETH and a token): `withdraw` and `deposit` leave them solvent (the inductive step for each);
  `refundForced` moves an entry's escrow from the escrow book to the poster's credit and leaves them solvent; `force` books the escrow it was
  paid and holds it. `check_reclaim_waits` starts from the genesis books: it makes one ETH deposit and checks solvency after it and after its
  reclaim. Fuzz: after every call, for each asset the chain's balance covers `(inChain + pendingIn) x UNIT + totalOwed` (plus the forced
  entries' escrow for ETH); a landing moves the books exactly as it moves the balance; the escrow of the entries a block takes reaches its
  payee. `land`, `exit`, `freeze` and `switchTac` are covered for solvency by the fuzz suite only.
- **C2.** On every landing, deposits taken in stay within the caps in force at the block's time; and what-if checks on a snapshot show that
  a block's exits and moves, a reclaim and a withdrawal that go through under the caps also go through with every cap at zero. A scripted
  test lands three deposits under a cap one unit short of their sum (refused) and at their sum (lands). The exodus `exit` reads no cap (by
  inspection; the what-if does not exercise it).
- **C3.** Halmos: with either verifier refusing, no path of `land` succeeds, for any public values and any caller (the proofs are empty; the
  mock verifier's answer does not depend on them). Fuzz: every successful `land` had every enabled verifier's yes; no governance call
  changes `state` or `height`; a block that publishes more than MAX_SPENDS keys is refused `TooManySpends`, and one within the limit never
  is for its size. "Exactly these public values" is not separately checked.
- **C4.** Halmos: no address but governance can call a governance function (`scheduleDrop`, `cancelDrop`, `retire`, `switchTac`,
  `setCaps`); `scheduleDrop`, `cancelDrop`, `setCaps` and `retire` leave every balance and book as they were and disable no verifier at
  once; `retire(next)` refuses an account with no code, a dead end for credits and an EIP-7702 delegated account. Fuzz: no governance call
  changes a balance, `inChain`, `pendingIn`, `totalOwed` or `state` (`switchTac` aside, which mints the switched TAC to the chain); the
  verifier set stays fixed, a drop is never undone, one verifier stays, a drop comes DROP_DELAY after its schedule, the first verifier drops
  only from a retired, stuck chain, and a landing clears a scheduled drop of it.
- **C5.** Halmos: `force` takes an escrow exactly when it is at least `forceFeeNow()`, a whole number of value units and at most FEE_MASK
  of them, then books it beside the entry and holds it (with an entry of the deployed least size); an entry over MAX_FORCED_LEN is refused
  `BadPayload`. Fuzz, on every successful `land`: the block's time lies inside its window and not back in time; outside the open day after a
  pass-over (`openUntil`), an entry overdue at the block's time is read unless the block already takes MAX_FORCED (4) entries; a pass-over
  only after `skipWait` (by the last landing and by the first entry), only of overdue entries and never more than the block reached; the
  queue, the clock and the pass-over run (`skipRun`, `runFrom`) follow their model; each entry is kept as posted (time, escrow, lag, poster)
  and the queue hash chains the payload hashes; `forceFeeNow` is the stated formula at any base fee. Within WINDOW of the last landing (the
  leader's turn), once the oldest unread entry has waited FORCE_DELAY + WINDOW (`backlogged`), a block that reads none is refused: at a
  WINDOW under OVERDUE_SLACK the overdue rule alone does not imply it, and `test_backlog_refuses_a_block_that_reads_nothing` scripts that
  case. Liveness, bounded to the states the fuzzer reaches: anyone can land a block that reads every queued entry; once the chain is stuck
  for `skipWait`, a block passing the overdue entries over lands; in the open day after a pass-over, a block that reads none lands. Not
  shown: that a prover exists, or who may land in the leader's turn (the turns contract is a mock that names no leader in the fuzz and
  Halmos suites; `NotYourTurn` is covered by the unit suites).
- **C6.** Halmos, for an ETH deposit made from the genesis books within the cap: a reclaim at any later time goes through only once
  RECLAIM_AFTER has passed (or the deposit has gone stale), pays the refund address exactly the deposit, and only once; a pending deposit
  that a queued entry names is not reclaimed until a block reaches the entry (after the freeze it goes back at once); a deposit whose refund
  address is a dead end is refused `BadAddress`. Fuzz, which also reaches reclaims of a deposit gone stale or past the caps: a reclaim goes
  through exactly when the model allows it and pays exactly the deposit; no deposit is taken in twice or after a reclaim; a pending deposit
  repeated (same record and refund address) is refused.
- **C7.** `withdraw` pays exactly what is owed and a second call pays nothing.
- **C8.** Halmos: `switchTac` refuses while a TAC deposit is pending and after the freeze. Fuzz: once only; the supply minted is
  `inChain x UNIT + totalOwed` in TAC (no TAC deposit is pending); the token is at SWITCHED_TAC; the total supply never changes; the old TAC
  never leaves.
- **C9.** Adversarial signers and callers: the attacker's key, high-s, v as 0 or 1 and short signatures, expired deadlines, a signed message
  sent later by anyone, replay of a used message, a message signed before a completion or reclaim of its box (the box's epoch), a revoked
  digest, front-running relayers. Only the owner's low-s, unexpired, unused, current-epoch signature completes or reclaims; a completion
  makes exactly the signed deposit (the deposit id differs per asset), pays exactly the signed tip and never pays or refunds a dead end; a
  reclaim pays the whole box (with its live credit) to the signed address; every box holds what was paid less what signed calls took; the
  boxes contract holds nothing; a box's address is CREATE2 of (asset, owner) alone; a TAC box collects its live credit first; a box
  releases only to the boxes contract.
- **C10.** Covers EIP-2612, DAI permit, Permit2 and ETH-to-wstETH. An attacker front-runs each permit, replays Permit2 signatures as its own
  caller and straight at Permit2, and tries every entry against standing approvals. No balance moves except by its owner's own deposit, by
  exactly the cost (the ETH path's excess returns to the refund address); the zap holds nothing and leaves no allowance; a front-run permit
  never blocks the deposit; each deposit is the one asked. "No admin path" is by inspection.
- **C11.** SP1 leg: answers true only when its fixed-version verifier accepts, under the pinned program key, exactly these public values
  and this proof, and never reverts (Halmos, with symbolic key, values and proof, byte strings of length 0, 65 and 1,024; fuzz, which
  varies the key and the values). A leg over a gateway (no VERIFIER_HASH) or with a zero program key is refused at deployment (Halmos); the
  fuzz suite's scripted test also refuses a zero VERIFIER_HASH. Ziren leg: answers exactly its entry's answer for (proof,
  sha256(publicValues)) and never reverts; the entry scan, against generated bytecode with its own reachability model, refuses exactly
  reachable DELEGATECALL, CALLCODE and SELFDESTRUCT and accepts them in push data or dead code. Not covered: the entry's own calls to other
  contracts (the scan allows CALL and STATICCALL).
- **C12.** No withdraw, deposit refund, tip or push reaches a dead end (the chain or a token it holds); a re-entering receiver cannot
  re-enter; a push that needs more than PUSH_GAS does not reach its receiver.
- **C13.** `freeze(s, i)` goes through exactly when the rule its comment states holds (restated in the checks; Halmos, for any queue, entry
  named, entry time and lag, last landing, pass-over run and time, on a state `freeze` accepts; `testFuzz_freeze_rule` sets the same
  storage at each clause's edge and requires the refusal `NotStuck`, and the campaigns check every freeze they try against the model's
  rule): the entry named, or the oldest unread one when the named entry is behind it, is posted, FORCE_DELAY + EXODUS_AFTER has passed
  since its posting, and then also its lag, or STUCK_AFTER since the last landing, or a pass-over run whose blocks have reached the run's
  first unread entry. Never before the oldest unread entry has waited FORCE_DELAY + EXODUS_AFTER, whatever the lag, the last landing or a
  run. The lag `force` stamps on an entry is the stated rule and at most MAX_LAG (335 days; Halmos for any queue depth, and
  `test_lag_is_capped_at_MAX_LAG` on a queue 80,000 entries deep). The freeze sets aside the lesser of the pool's worth and what the chain
  holds beyond pending deposits, credits and the forced entries' escrow (Halmos for ETH; the campaigns for all four assets). The fuzz
  suite freezes only on bytes the state hashes from, and once. After the freeze `refundForced` credits the escrow of an entry no block took
  to its poster, once, and refuses an entry a block took, one not posted and one with no escrow. Fuzz, with the hash checks broken outright
  (any note opening and witness passes): the earliest revealed commitment holds the binding and an earlier one always replaces it; each
  nullifier pays once, to the bound address, at the frozen rate scaled by `exodusHeld`; the exits of an asset never pay more than its
  pool's worth.

## Halmos

Run: `fv/halmos/run.sh` (both harnesses, `--loop 4 --solver-timeout-assertion 0`), from `contracts/starfish`, after `python3
fv/halmos/gen_fixture.py` (which reproduces the committed fixture byte for byte). Halmos 0.3.3 with the patch, forge 1.10.1. Two harnesses:

- `TacitBlocksV2HalmosC` etches the chain's runtime code and genesis storage from a concrete deployment made with the deployed launch
  parameters (WINDOW 1200 s, FORCE_DELAY one hour, forced entries from 65,536 bytes, escrow from 0.001 ether;
  `fv/halmos/TacitBlocksV2Fixture.sol`, written by `gen_fixture.py`), so its `setUp` runs no constructor. The verifiers, tokens, turns and
  hasher are mocks at fixed addresses. Each check writes the pre-state it needs into storage, constrained only by its hypothesis; the slots
  are the contract's layout, and `check_layout` reads each one back through its public getter.
- `TacitBlocksV2Halmos` (the unit-test base) deploys the chain with its constructor in `setUp`.

| Check | Property | What it checks | Paths | Halmos time |
| --- | --- | --- | --- | --- |
| `check_layout` | C (guard) | the fixture's storage layout is the one the other checks write: each slot read back through its public getter | 1 | 0.28 s |
| `check_layout_of_the_pass_over_run` | C (guard) | the same for `runFrom`, which is internal: read back through the freeze | 1 | 0.08 s |
| `check_withdraw_pays_exactly_once` | C7 | `withdraw` pays `to` exactly what it is owed, once; a second call pays nothing (ETH and a token) | 18 | 0.64 s |
| `check_withdraw_keeps_solvency` | C1 | from any solvent books, `withdraw` leaves them solvent | 24 | 26.92 s |
| `check_withdraw_never_to_a_dead_end` | C12 | no `withdraw` reaches a dead end (the chain or a token it holds), whatever is owed | 22 | 0.71 s |
| `check_reclaim_waits` | C6, C1 | from the genesis books, an ETH deposit with any terms within the cap, then a reclaim at any later time by anyone: the deposit keeps solvency; the reclaim goes through only once RECLAIM_AFTER has passed or the deposit is stale, pays the refund address exactly the deposit, keeps solvency, and a second reclaim is refused `NotPending` | 19 | 1.18 s |
| `check_reclaim_waits_for_a_queued_entry` | C6 | a pending deposit a queued entry names is not reclaimed, however late, until a block reaches the entry; after the freeze it goes back at once | 10 | 0.37 s |
| `check_deposit_keeps_solvency` | C1 | from any solvent books, a `deposit` (ETH and DAI) leaves them solvent | 51 | 1.50 s |
| `check_governance_only` | C4 | no address but GOVERNANCE may call a governance function: each of the five is refused `NotGovernance`, by no other error | 9 | 0.04 s |
| `check_governance_moves_nothing` | C4 | `scheduleDrop`, `cancelDrop`, `setCaps` and `retire` leave every balance and book as they were, from any books | 26 | 0.93 s |
| `check_retire_refuses_unusable_successors` | C4 | `retire(next)` names only an account with code that is no dead end for credits (this contract or a token it holds) | 10 | 0.08 s |
| `check_retire_refuses_a_delegated_account` | C4 | `retire(next)` refuses an EIP-7702 delegated account and takes an ordinary one | 2 | 0.02 s |
| `check_switch_tac_refusals` | C8 | `switchTac` refuses `PendingTac` while a TAC deposit is pending and `Frozen` once the chain has frozen, by no other error | 4 | 0.04 s |
| `check_land_needs_every_verifier` | C3 | with either verifier refusing, no `land` goes through, whatever the public values and caller (the proofs are empty: the mock verifier's answer does not depend on them) | 48 | 0.30 s |
| `check_sp1_leg_only_under_its_key` | C11 | the SP1 leg answers true only if the verifier accepted under the pinned key for exactly these values and this proof, and never reverts (lengths 0, 65 and 1024 for both byte strings) | 36 | 0.63 s |
| `check_sp1_leg_refuses_gateway` | C11 | no SP1 leg over a gateway (no VERIFIER_HASH) or with a zero program key: refused `NotAVersionsVerifier` and `BadProgram`, by no other error | 1 | 0.02 s |
| `check_force_escrow_rules` | C5, C1 | `force` takes an escrow exactly when it is at least `forceFeeNow()`, a whole number of value units and at most FEE_MASK of them; it books it beside the entry (units, poster, time), counts it in the escrow book and holds it | 8 | 0.23 s |
| `check_force_lag_rule` | C13 | the lag `force` stamps on an entry is the stated rule (none for the first entry; otherwise what the previous entry's lag still leaves, at most SERVICE_TIME per unread entry ahead, at most MAX_LAG) and fits its 25 bits | 122 | 1.97 s |
| `check_refund_forced_credits_once` | C1, C13 | after the freeze, `refundForced(i)` credits an entry's escrow to its poster, once, and the books stay solvent (any caller, any entry no block has taken, any books) | 110 | 3.20 s |
| `check_refund_forced_refusals` | C1 | `refundForced(i)` refuses before the freeze, for an entry a block has reached or none has posted, and for an entry with no escrow left | 7 | 0.90 s |
| `check_freeze_only_when_due` | C13 | `freeze(s, i)` goes through exactly when the freeze rule says, for any queue, entry named, entry time and lag, last landing, pass-over run and time | 40 | 0.83 s |
| `check_freeze_waits_for_the_oldest_entry` | C13 | no freeze while nothing is queued, and none before the oldest unread entry has waited FORCE_DELAY + EXODUS_AFTER, whichever entry is named, whatever the lag, the last landing or a run | 84 | 1.99 s |
| `check_freeze_sets_aside_what_the_chain_holds` | C13 | what the freeze sets aside for ETH's exits is the lesser of the pool's worth and what the chain holds beyond pending deposits, credits and the forced entries' escrow; it records the pool the state names beyond the chain's own count | 26 | 0.72 s |
| `check_caps_are_u64` | C2 | each asset's cap is at most a u64 | 5 | 0.10 s |
| `check_dead_end_refunds_are_rejected` | C6, C12 | a deposit whose refund address is the chain, TAC, the switched TAC, DAI or wstETH is refused `BadAddress` | 1 | 0.04 s |
| `check_enabled_verifier_set_is_nonempty` | C4 | after construction every verifier slot has code and at least one verifier is enabled | 3 | 0.05 s |
| `check_genesis_books_are_empty` | C1 (guard) | after construction every asset's pool, shares, `inChain`, `pendingIn` and `totalOwed` are zero | 1 | 0.06 s |
| `check_oversized_forced_payload_is_rejected` | C5 | `force` of MAX_FORCED_LEN + 1 bytes is refused `BadPayload` | 1 | 0.01 s |

28 passed, 0 failed, 45 s of solver time in all (0.4 s for the five checks of `TacitBlocksV2Halmos`, 44.5 s for the 23 of
`TacitBlocksV2HalmosC`, of which `check_withdraw_keeps_solvency` is 27 s); the whole run, builds included, took 3 min 36 s. Path counts differ
by a few from run to run. The run was made on a box with nothing else running: one check, `check_force_lag_rule`, reports counterexamples that
do not replay when the machine is busy (see "Halmos against the mutants"), so run Halmos on an otherwise idle machine.

**A check can pass for nothing, and Halmos does not say so.** It reports a pass when no path violates the assertions, including when no
path reaches them, or when a call that should be refused reverts for another reason. None of these checks asserts that its hypotheses are
satisfiable or that its call is reached: there is no reachability assertion anywhere in the two harnesses. `TacitBlocksV2HalmosC` has 28
`vm.assume` statements (they bound values and exclude addresses that cannot take part) and 22 `try` statements. What stands in for one:

1. Where a call that gets past its refusal still reverts further on in this fixture (`switchTac` does; `retire`, the SP1 leg's constructor
   and a second `reclaim` can), the check asserts the error that refuses it: `check_governance_only` (`NotGovernance`),
   `check_switch_tac_refusals` (`PendingTac`, `Frozen`), `check_sp1_leg_refuses_gateway` (`NotAVersionsVerifier`, `BadProgram`), the second
   reclaim of `check_reclaim_waits` (`NotPending`); and `check_dead_end_refunds_are_rejected` and
   `check_oversized_forced_payload_is_rejected` assert `BadAddress` and `BadPayload`. The other refusal checks take any revert as the refusal.
2. The layout checks read back every slot the other checks write, through the contract's getters, so a moved slot fails there.
3. The mutation run below lists, for every check, the mutants it fails. A check that failed no mutant shows no sign that it can fail;
   the list below names each of them.

### Halmos and SHA-256

Halmos 0.3.3 declares its stand-in for the SHA-256 precompile over `arg_size` bits, where the argument is `arg_size` bytes: the declared
width is a bit-width that should be `8 x arg_size`. Any path that hashes (the chain's own digests in `land`, `freeze` and `force`, and the
constructor) stops with `Sort mismatch ... f_sha256_N`, an ERROR and not a counterexample. `fv/halmos/halmos-0.3.3-sha256.patch` changes that
width to `8 x arg_size` and nothing else: the function stays uninterpreted (a hash is still an unconstrained function of its input), so no
check gets an assumption about SHA-256 that stock Halmos does not make. Apply it once to the installed package:

```sh
patch -p1 -d "$(python3 -c 'import halmos, os; print(os.path.dirname(os.path.dirname(halmos.__file__)))')" < fv/halmos/halmos-0.3.3-sha256.patch
```

**All 28 results above are from the patched package.** Stock Halmos 0.3.3 on the same tree and the same command: 17 pass, 11 error, 0
counterexamples. The 11 are the five checks of `TacitBlocksV2Halmos` (its constructor hashes in `setUp`) and six of `TacitBlocksV2HalmosC`
(`check_force_escrow_rules`, `check_force_lag_rule`, `check_freeze_only_when_due`, `check_freeze_sets_aside_what_the_chain_holds`,
`check_freeze_waits_for_the_oldest_entry`, `check_layout_of_the_pass_over_run`), each with the sort mismatch.

## Fuzz campaigns

Forge 1.10.1, `FOUNDRY_INVARIANT_FAIL_ON_REVERT=true`, `FOUNDRY_TEST=fv/adversarial`. The boxes, zap and leg campaigns ran on the committed
`PeripheryAdversarial.t.sol`, byte for byte. The three chain campaigns ran on `TacitBlocksV2Adversarial.t.sol` without
`test_switch_tac_refuses_a_pending_tac_deposit`, a scripted test added after them (the file is otherwise the committed one: handlers,
invariants and the other 12 tests); that test passes on the tree (it runs in `forge test` on 1.5.1) and kills mutant M86, which the
random campaign alone missed in 2 of 10 mutation runs. Test parameters: FORCE_DELAY 10 minutes, WINDOW 300 s, entries of
at least 100 bytes. Launch parameters (`FV_LAUNCH=1`): FORCE_DELAY one hour, WINDOW 1200 s, entries of at least 65,536 bytes. Both with an
escrow floor of 0.001 ether. The scripted tests `test_reach`, `test_boxReach` and `test_zapReach` drive the handlers' own actions through the states the
properties are about (chain: a landing, a pass-over, a freeze, a binding, an exit; boxes: a completion, a refused replay, a reclaim with live
credit; zap: each deposit path and a refused theft of an allowance) and assert they get there, so the invariants can fire on those states;
they do not count how often the random campaigns reach them. The `testFuzz_*` tests of the chain suite (`testFuzz_force_size_bounds`,
`testFuzz_freeze_rule`, `testFuzz_force_fee_formula`, `testFuzz_force_below_the_floor_reverts`) ran at forge's default of 256 runs each, inside
these campaigns; the campaign sizes below are the invariants'.

| Suite | Parameters | Seed | Runs x calls | Calls | Result | Wall time |
| --- | --- | --- | --- | --- | --- | --- |
| `TacitBlocksV2AdversarialTest` (chain) | test | `0x41` | 20,000 x 200 | 4,000,000 | 3 invariants and 12 tests pass (forge counts 13 passed, 0 failed), `reverts: 0` | 52 min 26 s |
| `TacitBlocksV2AdversarialTest` (chain) | test | `0x42` | 20,000 x 200 | 4,000,000 | the same | 47 min 47 s |
| `TacitBlocksV2AdversarialTest` (chain) | launch (`FV_LAUNCH=1`) | `0x43` | 20,000 x 200 | 4,000,000 | the same | 55 min 46 s |
| `BoxesAdversarialTest` | none | `0x36` | 10,000 x 200 | 2,000,000 | `invariant_C9_boxes` and `test_boxReach` pass, `reverts: 0` | 22 min 53 s, with the zap suite |
| `ZapAdversarialTest` | none | `0x36` | 10,000 x 200 | 2,000,000 | `invariant_C10_zap` and `test_zapReach` pass, `reverts: 0` | (with the boxes suite) |
| `SP1LegTest`, `ZirenLegTest` | none | `0x44` | 100,000 runs per fuzz test | 3 fuzz tests x 100,000 runs | all 4 tests pass | 55 s |

The suites and what they check are described in the per-property notes above; `test_constants_match_the_contract` holds the handler's restated
constants to the compiled values.

## Mutation testing

`fv/adversarial/mutate.py` writes 129 mutants, each one deliberate bug in a copy of one source file, and runs the suite on each: a mutant is
killed when a test or a check fails on it (setUp and build failures do not count). By target: `TacitBlocksV2` 96, `TacitV2Boxes` 20,
`ZirenBlockVerifier` 5, `TacitV2Zap` 4, `SP1BlockVerifier` 4. By property:

| Property | Mutants | Ids |
| --- | --- | --- |
| C1 | 20 | M01, M14, M17, M18, M24, M26 to M30, M37, M53 to M57, M77, M79, M80, M97 |
| C2 | 3 | M16, M20, M21 |
| C3 | 1 | M03 |
| C4 | 9 | M04, M05, M19, M83, M84, M88 to M91 |
| C5 | 30 | M06, M07, M22, M23, M31, M33 to M36, M38 to M48, M71 to M76, M78, M81, M82, M85 |
| C6 | 6 | M10, M92 to M96 |
| C7 | 1 | M02 |
| C8 | 3 | M11, M86, M87 |
| C9 | 20 | B01 to B20 |
| C10 | 4 | Z01 to Z04 |
| C11 | 9 | L01 to L09 |
| C12 | 3 | M12, M13, M32 |
| C13 | 20 | M08, M09, M15, M25, M49 to M52, M59 to M70 |

**Result: 129 of 129 killed**, in the one full run of the final harness, from 22:22 to 22:32 UTC on 2026-12-18 (10 jobs at a time; 512 runs x 150
calls per invariant mutant for the chain, boxes and zap suites; 256 runs per fuzz test for the legs). The full runs before it were on earlier
revisions of the harness. The last six of them, on the harness without `test_switch_tac_refuses_a_pending_tac_deposit` (the suites are otherwise the
final ones), killed 129 five times and 128 once: M86 (the `PendingTac` refusal of `switchTac` removed) survived the random campaign in that run, and in
2 of 10 runs of that mutant in all. The scripted test fails M86 every time (3 of 3 repeats, 2 to 3 s each), so the final harness no longer leaves M86 to
chance. Earlier survivors each led to a new or strengthened test (the history is in git).

Which test fails which mutant, in the final run (a mutant counts once for every test that fails on it, so the counts add up to more than 129): for
58 core mutants the only failure was a chain invariant (`invariant_C1_solvency`, `invariant_queue_and_clock_model` or `invariant_properties`;
the run's log does not keep which). The others, by the test the log names:

| Test | Mutants it fails |
| --- | --- |
| `invariant_C9_boxes` | 20 (all the boxes' mutants) |
| `test_reach` | 12 |
| `testFuzz_freeze_rule`, `test_backlog_refuses_a_block_that_reads_nothing` | 9 each |
| `test_boxReach` | 8 |
| `invariant_C10_zap`, `test_zapReach`, `test_refund_forced_pays_once` | 4 each |
| `test_switch_tac_refuses_a_pending_tac_deposit`, `test_land_refuses_deposits_past_the_caps`, `test_exodus_exits_never_exceed_the_pool`, `testFuzz_force_below_the_floor_reverts`, `test_storage_layout_the_suite_reads`, `test_lag_is_capped_at_MAX_LAG`, `testFuzz_zirenEntryScan` | 3 each |
| `testFuzz_force_fee_formula`, `testFuzz_force_size_bounds`, `testFuzz_zirenAnswersOnlyForItsEntry`, `testFuzz_sp1AnswersOnlyUnderItsKey`, `test_sp1RefusesGatewayAndNoKey` | 2 each |

Accounting for the one mutant whose kill depends on the parameters: M75 (the `backlog && done == queueDone` refusal removed) is killed at
the suite's test parameters (WINDOW 300 s) by `test_backlog_refuses_a_block_that_reads_nothing` and the invariants. At the deployed WINDOW
(1200 s, which is not under OVERDUE_SLACK, 600 s) the line is implied by the overdue rule above it, so the mutant is equivalent there:
that is why the scripted test returns at a WINDOW of OVERDUE_SLACK or more.

### Halmos against the mutants

`mutate.py` also runs Halmos on a mutant (`FV_HALMOS`): the core is mutated, the fixture is regenerated from the mutated source, and the mutant is
killed when a check fails on it. With `FV_HALMOS_ALL=1` every check runs on the mutant; without it, only the check named for that mutant in
`mutate.py` (38 core mutants have one). Halmos ran on 59 of the 129 mutants: 33 with every check and 26 with only the named check. "Every
check" is the 23 checks of `TacitBlocksV2HalmosC` for 27 of the 33; the five checks of `TacitBlocksV2Halmos` build the contract from `src/`, so they
ran only on the six mutants that are written over `src/` (M46, M94, L06 to L09), with all 28. The other 70 were not run, or have no verdict:

- 29 mutants of the boxes, the zap and the Ziren leg: the Halmos checks cover only the core and the SP1 leg.
- 38 core mutants that no check is named for (M25 to M27, M29, M30, M32 to M34, M38, M40 to M45, M47, M48, M70 to M85, M91, M93, M95 to M97): the
  all-checks run was cut short, and these were never reached.
- M51 and M52 (the lag arithmetic): started with every check in the idle-box batch, and stopped after 34 minutes with no verdict, the solver
  still on `check_force_lag_rule`. M56 (`refundForced` credits the poster without counting it in `totalOwed`): stopped after 25 minutes with no verdict.

**44 of the 59 are killed by at least one check; 15 are killed by none** (M01, M04, M06 to M09, M11, M13, M14, M16, M20 to M24). The fuzz suites kill all 15.
Two limits on what "none" means. The all-checks runs on M01 to M24 and M28 were made before the last edit to four checks
(`check_governance_only`, `check_reclaim_waits`, `check_switch_tac_refusals`, `check_sp1_leg_refuses_gateway`: each now asserts the refusing
error, see "A check can pass for nothing"). Kills of those four are counted only from runs of the final checks (M05, M10, M86, M87, L07, L08),
so the final four were not run on the 15. And `check_force_lag_rule` is counted only from runs on an idle box (below): on ten of the 15 (M01, M04,
M06 to M09, M11, M13, M14, M16) it was the only check that failed, on a busy box, so whether it kills them is not known. None of the 15 edits
`force`; they edit `land`, `drop`, `scheduleDrop`, `_admit`, `bind`, `_exit`, `reclaim`, `switchTac` and `_lock`.

Kills per check. The kills of the four edited checks and of `check_force_lag_rule` are from the runs named above; the other 23 are from the
earlier runs, on a busier box, of checks that are the same as the final ones.

| Check | Mutants killed | Which |
| --- | --- | --- |
| `check_layout` | 0 | none |
| `check_layout_of_the_pass_over_run` | 0 | none |
| `check_withdraw_pays_exactly_once` | 1 | M02 |
| `check_withdraw_keeps_solvency` | 1 | M17 |
| `check_withdraw_never_to_a_dead_end` | 1 | M12 |
| `check_reclaim_waits` | 1 | M10 |
| `check_reclaim_waits_for_a_queued_entry` | 1 | M92 |
| `check_deposit_keeps_solvency` | 1 | M18 |
| `check_governance_only` | 1 | M05 |
| `check_governance_moves_nothing` | 1 | M19 |
| `check_retire_refuses_unusable_successors` | 2 | M88, M89 |
| `check_retire_refuses_a_delegated_account` | 1 | M90 |
| `check_switch_tac_refusals` | 2 | M86, M87 |
| `check_land_needs_every_verifier` | 1 | M03 |
| `check_sp1_leg_only_under_its_key` | 2 | L06, L09 |
| `check_sp1_leg_refuses_gateway` | 2 | L07, L08 |
| `check_force_escrow_rules` | 5 | M31, M35, M36, M37, M39 |
| `check_force_lag_rule` | 2 | M49, M50 |
| `check_refund_forced_credits_once` | 3 | M28, M55, M57 |
| `check_refund_forced_refusals` | 2 | M53, M54 |
| `check_freeze_only_when_due` | 7 | M15, M61 to M66 |
| `check_freeze_waits_for_the_oldest_entry` | 3 | M15, M59, M60 |
| `check_freeze_sets_aside_what_the_chain_holds` | 3 | M67, M68, M69 |
| `check_caps_are_u64` | 0 | none |
| `check_dead_end_refunds_are_rejected` | 1 | M94 |
| `check_enabled_verifier_set_is_nonempty` | 0 | none |
| `check_genesis_books_are_empty` | 0 | none |
| `check_oversized_forced_payload_is_rejected` | 1 | M46 |

**Five checks killed no mutant**: `check_layout` and `check_layout_of_the_pass_over_run` (run on the 33 mutants that had every check), and
`check_caps_are_u64`, `check_enabled_verifier_set_is_nonempty` and `check_genesis_books_are_empty` (run on the six mutants written over `src/`). None
of those mutants moves a slot, the caps' type, the constructor's books or the verifier set, so these five have shown no sign that they can fail: they
pass, and nothing here shows what they would say on a broken layout or constructor. `check_caps_are_u64` cannot fail at all: `capOf` returns a
`uint64`, so the check is true by its type. There is no reachability assertion in either harness, so a mutant killed by a check is the only
evidence that the check reaches its assertion.

**`check_force_lag_rule` and machine load.** On a busy machine this check reports counterexamples on the unmodified tree that do not replay. On
an idle box it passed in the final run (the 28 of 28 above) and in 12 of 12 repeats while only that batch ran (load average 2.8 to 10.6, 122 to 148
paths, 3 to 4 s each). Repeats made after more jobs were started (22:23 to 22:27, the first at a load average of 10.5 that was still rising) all
failed (4 of 4; load average to 49, 148 or 149 paths, 27 to 35 s each). In a paired experiment at load average 21 to 30, the same command failed in 4
of 5 runs with the default flags, and passed in 5 of 5 with `--solver-timeout-branching 0` (Halmos's default is 1 ms), each time with 12 paths in place
of 142 to 149. The six counterexamples of an earlier busy run, replayed as concrete calls in the real EVM against the unmodified source (a
throwaway forge test, not kept), all pass. So the failures come from the solver on a loaded machine, not from the contract; why a path of the
larger search ends in a counterexample that does not replay was not investigated. In the matrix runs on the busy box this check also failed on
twelve mutants that do not touch `force` (M01, M04 to M11, M13, M14, M16): those are not counted, and its two kills above (M49, M50) are from the idle-box batch,
in which it passed 12 of 12 times on the unmodified tree meanwhile. Run Halmos on an otherwise idle machine.

## Spend and block programs (Kani, proptest, cargo-fuzz)

The Rust sources the harnesses cover, `contracts/starfish/block/` and `contracts/starfish/spend/`, are used unchanged: `fv/kani-block/` and
`fv/s1-spend/` build copies of them with the harness files added, and the pinned guest sources stay byte-identical. Kani is run one harness
at a time with `fv/kani/run-b.sh` (assertion reach checks and memory-safety checks off: the code is safe Rust; overflow, unwinding and every
assertion stay on); a `mutant_*` harness passes when Kani finds its counterexample. What the harnesses leave out: the block harnesses
replace SHA-256 by a cheap fold and the spend proof check by a stand-in relation (a proof verifies exactly when it is the byte 1), and the
`b_apply_*` harnesses also stub the nullifier tree's insert, the notes' append and the state digest, so they check the program's logic around
those and not the hashes or the tree (`b2_*` and `b3_*` check the tree's insert and the notes' append themselves). The S1 harnesses check a
written transcription of the value constraints, compared with the real constraints under "S1 tests" below.

| Harness | Property | Result |
| --- | --- | --- |
| `state_length_is_fixed`, `block_decoder_is_total_for_short_inputs`, `witness_decoders_are_total_for_short_inputs`, `state_decoder_is_total_for_short_inputs` (`fv/kani/run.sh`) | B5 | **4 of 4 verified** (0.03 s to 7.4 s) |
| `s1_limb_is_16_bits`, `s1_balance_limb_equations_hold_over_the_integers`, `s1_balance_implies_integer_conservation` | S1 | **verified** (2.0 s, 27.9 s, 2,531.6 s) |
| `mutant_s1_limb_bits_unconstrained`, `mutant_s1_carries_unconstrained`, `mutant_s1_top_limb_dropped` | S1 | counterexample found, as the harness expects (45.9 s, 6.9 s, 1.8 s) |
| `b2_nf_insert_refuses_present_and_keeps_order` | B2 | **verified** (20.7 s) |
| `mutant_b2_nf_insert_weak_order` | B2 | counterexample found, as expected (26.7 s) |
| `b3_append_1_1`, `b3_append_1_2` | B3 | **verified** (427 s, 435 s) |
| `mutant_b3_append_forgets` | B3 | counterexample found, as expected (174 s) |
| `b4_pricing_covers` | B4 | **verified** at 2^40 bounds (1,692 s) |

Not completed: `b3_append_2_3` and `b3_append_3_3` (the only failed check is the unwinding assertion: the loop bound is too small); `b4_pricing_cost` (the 5,400 s
limit passed); `b_apply_one_spend_deposit` (out of memory at the 60 GB cap; the other four `b_apply_*` harnesses were not run); the mutants
`mutant_b4_covers_always`, `mutant_b6_pays_always`, `mutant_b6_no_exit_fee`, `mutant_b6_tip_no_least` and `mutant_b1_tip_plus_one` (out of memory);
`b6_pricing_pays` and `mutant_b2_deposit_key_dropped` (stopped by hand before they finished); `b6_pricing_tip`, `b4_b6_pricing_helpers` and
`mutant_valid_any_proof` (not run). None of these has a verdict, in either direction.

**Tests of the block program** (`fv/kani/tests/block_props.rs`, 4 tests, all pass): proptest draws random chains (up to 6 blocks of up to 8
own spends and 4 queued entries, four assets, caps, tips) and checks each block against a specification written apart from the program (the property test
`b_blocks_match_the_specification` draws 256 chains, or `PROPTEST_CASES` of them when that variable is set: 100,000 in the run reported here,
31.8 s for all four tests; it runs under a stand-in relation with real SHA-256 and the full nullifier tree). A fixed run of 300 seeded chains
(1,800 blocks: 1,286 applied; 5,073 spends, 1,413 queued entries taken, 581 passed over, 3,565 deposits, 1,128 exits, 569 moves, 649 blocks with a tip) shows
the paths are reached, and seven tamperings of a block (pool +1, shares -1, an exit amount, a key dropped, outputs reordered, a wrong root, a
deposit dropped) are each caught 1,151 to 4,792 times.

**S1 tests** (`fv/s1/air_mutation.rs`, 11 tests, all pass): 14 bad witnesses (overspend, exit and fee past the inputs, a carry out of range,
a limb out of range with and without its bits, not the owner, no spend key, another nullifier, the wrong nullifier position, a hidden
nullifier both ways, the wrong asset, an empty output with value) are each refused by the full AIR (371 constraints per row: 148 of the
Poseidon2 sub-AIR and the spend's own 223) and only by the one constraint group that guards that part, so dropping that group alone would
admit the witness. The written transcription of the value constraints matches `SpendAir::eval` on 64 honest and unbalanced traces.

**cargo-fuzz** (`fv/fuzz/fuzz_targets/decode.rs`): 79,146,816 inputs of up to 4096 bytes in 601 s over the same five decoders as B5, no crash;
coverage reached 53 edges and stayed there.

## Static analysis

Slither 0.11.6 over `src/` (`slither . --foundry-compile-all --filter-paths "lib|test|fv|script"`): 272 results: 2 High, 16 Medium, 47 Low,
206 Informational, 1 Optimization. Every High and Medium finding was read:

- High: `TacitV2Hasher`'s fallback assembly `ret()` ("incorrect return": the hasher answers by `return` from assembly by design), and
  `TacitSeatsV2.join()`'s balance-delta check around the stake-token transfer ("reentrancy-balance": the check is the fee-on-transfer guard).
- Medium: divide-before-multiply in `_checkOutputs` (the length is checked to be a multiple of 32 first), in `forceFeeNow` (rounds up to a value
  unit on purpose) and in `_exit` (rounds down on purpose); strict equalities on `== 0` amounts and commitments; `land` flagged
  "reentrancy-no-eth" (`land` is `nonReentrant`, and its one external call ahead of its writes is to the fixed `TURNS.turn()`);
  uninitialised local counters (`paid`, `moved`); an unused return value of `LibClone.cloneDeterministic_PUSH0`.

None is a defect. The Low and Informational results were not triaged one by one.

## Not covered, not run

- Contracts with no harness: `TacitV2Calls`, `TacitV2Lens`, `ZirenStreamGate`, `TacitSeatsV2`, `TacitV2Hasher`, `FixedTurns`, `SP1VerifierPraxis`:
  unit suites (`forge test`) and Slither only; of these, `TacitSeatsV2` also has Lean models and theorems for all 9 of its external
  state-changing functions (`lean/CONTRACT.md`). The generated Ziren verifier behind `ZirenBlockVerifier`'s pinned entry is outside these runs; its
  code hash is checked by `script/verify-pins.sh`.
- Properties without a proof tool: C2, C5 (but for `force`'s escrow and size), C9, C10, C12 (but for `withdraw`) and C13 (but for the freeze
  rule, the lag and the set-aside) are fuzzed; B1, B4 and B6 are tested; none is called proven.
- Tools not run: Kontrol (`fv/kontrol/`: not installed), Certora (`fv/certora/`: no licence key), solc's SMTChecker, Aderyn, the Apalache
  timing model (`fv/apalache/`) and the differential suite (`fv/differential/`, the leader end-to-end test).
- S1 does not cover Poseidon2's own constraints, the FRI/STARK soundness or the collision resistance of the hashes.
- The Lean proofs under `fv/lean/` are reported there, not here.

## Commands

From `contracts/starfish` (the libraries from `programs/install-forge-deps.sh`):

```sh
# build and unit suites, no test skipped (forge 1.5.1 as pinned; the same on 1.10.1)
forge build && forge test

# the source against the pins; with an RPC URL, the deployed code too (read only)
script/verify-pins.sh
script/verify-pins.sh <RPC URL>

# Halmos (patched, see "Halmos and SHA-256"); regenerate the fixture after any change to src/TacitBlocksV2.sol
python3 fv/halmos/gen_fixture.py
fv/halmos/run.sh

# fuzz campaigns (forge 1.10.1)
export FOUNDRY_TEST=fv/adversarial FOUNDRY_INVARIANT_FAIL_ON_REVERT=true
FOUNDRY_INVARIANT_RUNS=20000 FOUNDRY_INVARIANT_DEPTH=200 forge test --match-contract TacitBlocksV2AdversarialTest --fuzz-seed 0x41 -vv
FOUNDRY_INVARIANT_RUNS=20000 FOUNDRY_INVARIANT_DEPTH=200 forge test --match-contract TacitBlocksV2AdversarialTest --fuzz-seed 0x42 -vv
FV_LAUNCH=1 FOUNDRY_INVARIANT_RUNS=20000 FOUNDRY_INVARIANT_DEPTH=200 forge test --match-contract TacitBlocksV2AdversarialTest --fuzz-seed 0x43 -vv
FOUNDRY_INVARIANT_RUNS=10000 FOUNDRY_INVARIANT_DEPTH=200 forge test --match-contract 'BoxesAdversarialTest|ZapAdversarialTest' --fuzz-seed 0x36 -vv
FOUNDRY_FUZZ_RUNS=100000 forge test --match-contract 'ZirenLegTest|SP1LegTest' --fuzz-seed 0x44 -vv

# mutation testing (jobs run in private copies of the project; warm `FOUNDRY_TEST=fv/adversarial forge build` first)
FV_JOBS=10 FV_RUNS=512 FV_DEPTH=150 python3 fv/adversarial/mutate.py
# Halmos on the mutants (build with FOUNDRY_DYNAMIC_TEST_LINKING=false first): every check on each mutant, or only the check named for each
FV_JOBS=10 FV_HALMOS=$(command -v halmos) FV_HALMOS_ALL=1 FV_FUZZ=0 python3 fv/adversarial/mutate.py
FV_JOBS=4 FV_HALMOS=$(command -v halmos) FV_FUZZ=0 python3 fv/adversarial/mutate.py M05 M10 M86 M87

# Kani, proptest, S1 tests, cargo-fuzz
fv/kani/run.sh          # B5
fv/kani/run-b.sh        # S1, B1 to B4, B6, the property tests (CASES=100000 to scale them: `CASES=100000 fv/kani/run-b.sh props`) and the S1 tests
(cd fv/fuzz && cargo +nightly-2026-03-04 fuzz run --fuzz-dir . decode -- -max_total_time=600 -rss_limit_mb=4096 -malloc_limit_mb=4096)

# static analysis
slither . --foundry-compile-all --filter-paths "lib|test|fv|script"
```
