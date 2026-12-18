# TacitBlocks v2: formal verification and hardening brief

> **Historical working brief (2026-12-07), kept for the record.** Its "local only" instructions no longer apply. The results are
> summarized in [`contracts/starfish/fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md); every V2 document is listed in
> [`V2-START-HERE.md`](V2-START-HERE.md).

For the agent team that formally verifies TacitBlocks v2 and hardens it before the external audit. Written 2026-12-07 by the v2 lead
for z.

**This brief and the work it asks for are local only.** Read "Branch and commits" (section 9) before the first commit.

## 1. The goal

Bring v2 to a production-secure state backed by a verification package:
- Every property that protects user funds or keeps the chain live is stated precisely.
- Each property is established by the strongest method that fits it: proved, model-checked, symbolically checked, or fuzzed.
- Each property carries its assumptions and the command that rechecks it.

The package has two readers:
- z, who needs to know what is proven and what is only tested;
- the external auditors, who get a map of what was checked and how, so their time goes to what is left.

**The contracts are verified as written, in Solidity. Nothing is rewritten.** We looked at Tama (`Bacon-labs/tama`, Verity
contracts in Lean) and set it aside: it proves contracts written in Verity, so using it would mean re-expressing ours.

## 2. What to verify against

- **A freeze commit the lead names** on `starfish-spec`. Three things came before it, all done:
  - the exodus mode is merged (`freeze`, `commit`, `bind`, `exit`, with `TacitV2Hasher`);
  - the private migration op to a successor is built (a spend's exit sent to a successor, `migrationsOf`, `migrated`);
  - the contracts compile with solc 0.8.39.
- Work against that commit. If the lead changes production code after it, the lead says which properties to rerun.
- **The handoff comes in two parts.** The spend relation's keys are still changing: a note's owner commits to a spend key and a
  separate bind key, so the exodus reveals only a key that cannot spend. That change also widens the note randomness and shuffles
  the output slots. It touches the spend relation, the block program, `TacitV2Hasher`, the exodus calls and the wallet's keys.
  - **Part 1, now, against `d7ac3a428`:** C2, C3, C4, C5, C6, C7, C8, C9, C10, C11, C12, P2, P3, W1, W2, W3, and C1 outside the
    exodus. These rest on code the key change does not touch: the queue, the escape and its run (`skipWait`), `stuck`, the drop
    path, caps, reclaim, governance, boxes, the zap and the legs.
  - **Part 2, at the freeze commit:** C13, C1 for the exodus's payouts, B1 to B6, S1, P1, P4 and W4. They wait for the key change
    and the final Ziren proof format, and the lead names the freeze commit when both are in.
- **Read first:**
  - `docs/TACITBLOCKS-V2.md`, the spec.
  - The internal audit dossier `docs/internal/TACITBLOCKS-V2-AUDIT.md`: section 3 (architecture), 4 (trust model), 5
    (invariants), 6 (parameters), 7 (known limitations) and 8 (round-1 findings and their status).
  - **The dossier is internal.** It is git-excluded. Read it on disk; never copy its text into a tracked file, a commit message
    or anything that leaves the machine.

## 3. The code in scope

All paths are under `contracts/starfish/` unless they say otherwise.

| Part | Files | Why it matters |
|---|---|---|
| The chain | `src/TacitBlocksV2.sol` | Holds every asset. External functions: `land`, `deposit`, `reclaim`, `force`, `refundForced`, `withdraw`, `switchTac`, `scheduleDrop`/`cancelDrop`/`drop`, `retire`, the views (`stuck`, `backlogged`, `forceFeeNow`, `stale`, `depositKey`, `tokenOf`, `verifierAt`, `turn`). `SwitchedTac` in the same file |
| Deposit boxes | `src/TacitV2Boxes.sol` | Moving in from the earlier pools and private receive: CREATE2 boxes, owner-signed (EIP-712) `complete` and `reclaim` |
| Deposit zap | `src/TacitV2Zap.sol` | One-transaction deposits: EIP-2612, DAI's permit, Permit2, ETH to wstETH |
| Verifier legs | `src/SP1BlockVerifier.sol`, `src/ZirenBlockVerifier.sol`, `src/sp1-praxis/` | A block lands only if every leg says yes |
| Leader turns | `src/TacitSeatsV2.sol` (mainnet), `src/FixedTurns.sol` (tests) | Who may land when |
| Exodus | `src/TacitBlocksV2.sol` (`freeze`, `commit`, `bind`, `exit`), `src/TacitV2Hasher.sol` (KoalaBear Poseidon2, SHA-256's compression) | The proof-free way out of a dead chain |
| Deploy | `script/DeployTacitBlocksV2.s.sol`, `script/create3.json` | Pins, CREATE3 places, mainnet checks |
| Block program | `block/src/lib.rs` (`run`, `plan`, `apply`, `effects`, `forced_parts`, `time_word`, `pools_word`, `deposit_record`), `block/src/nf_tree.rs` | The state transition both proofs attest to. The contract accepts whatever it allows, so funds are only as safe as this code is correct |
| Spend relation | `spend/src/lib.rs` (the AIR's `eval`, `read`, `verify`, `check`, `leaf`, `nullifier`, `owner_of`), `spend/src/relation.rs`, `spend/src/shape.rs` (`holds`, `encoded_len`) | What one spend may do: ownership, value conservation, nullifiers |
| Wallet | `wallet/src/` (`wallet.rs`, `boxes.rs`, `keys.rs`, `memo.rs`, `tree.rs`) | Keys, boxes, digests, dead ends, recovery from the seed |
| Leader and node | `../../starfish-leader/*.mjs` (`abi.mjs` `landRefusal`, `stuckAt`), `node/src/` (replay, mempool, `/build`) | Liveness: blocks keep landing, forced entries get in, the escape works |

**Out of scope:**
- the generated Ziren verifier (keep its pinned code hash and mutation tests);
- the zero-knowledge shrink in our Ziren fork (the lead's open items);
- the superseded `StarfishPool*`/`StarfishBoxes` contracts and `DeployStarfish.s.sol`;
- the dapp.

## 4. Properties

Use these ids in the report, and add more as you find them. The exact formulas are in the spec and the dossier's section 5. Where
this list and the code disagree, the code is what you verify; report the disagreement.

**Contracts**
- **C1 Solvency.** For each asset, what the chain holds covers what it owes: the token balance (ETH: the contract's balance) is at
  least `(inChain + pendingIn) × UNIT + totalOwed` (for ETH also `forcedEscrow × UNIT`, the escrow `force` takes), after every
  external call, from any sequence of calls.
- **C2 Caps.** A landing takes deposits in only within the caps in force at its block's time (`capsAt`, which `setCaps` moves for
  blocks timed from the change on), and no cap ever stops an exit, a move or a reclaim. A pending deposit that no longer fits the
  current caps can be reclaimed at once.
- **C3 Only proofs move notes.** The state root, pools and lists change only through `land`, and only when every verifier in the
  set returns true for exactly these public values.
- **C4 Governance cannot move funds.** No sequence of governance calls (`switchTac`, `scheduleDrop`, `cancelDrop`, `drop`,
  `retire`) moves any asset to an address governance chooses. The verifier set never grows. One verifier always stays. The hash leg
  drops only from a retired chain that is stuck. A drop takes `DROP_DELAY` and lapses unless it is made within `DROP_GRACE`.
- **C5 Forced inclusion.** Once an entry is overdue (by `FORCE_DELAY`, or `FORCE_DELAY + OVERDUE_SLACK` by the clock), no landing
  leaves it unreached, except a landing that skips it under the escape rule. The escape rule holds exactly:
  - the chain stuck for `skipWait()`: `SKIP_AFTER` doubled for each block of the run that passed entries over (a stall
    continues the run when its first entry fell overdue within `EXODUS_AFTER` of `lastSkipped`; the run counts at most 3);
  - every skipped entry overdue;
  - `MAX_FORCED` counts only entries read.
  Block times never go back.
- **C6 Deposits.**
  - A deposit is keyed by (record, refund).
  - Only its refund address reclaims it, and only after `RECLAIM_AFTER` or once it is stale.
  - A deposit is taken in at most once, or reclaimed at most once, never both.
- **C7 Withdrawals.** `withdraw` pays exactly what is owed, once, to the address credited, never to a dead end. `land` pays each
  payout as the block lands, with at most `PUSH_GAS` (10,000) of gas in an ETH receiver, and credits `owed` only when that push fails.
- **C8 The TAC switch.**
  - It happens once.
  - The new supply equals what the chain owes in TAC.
  - The token appears at `SWITCHED_TAC`, and nothing mints more.
  - Old TAC never leaves.
- **C9 Boxes.**
  - Only the owner's signature (low s, v 27/28, unexpired, not used before) completes or reclaims a box.
  - A completion makes exactly the deposit it signs.
  - The tip is at most what it names.
  - The box address depends only on (asset, owner).
  - A TAC box collects the live chain's credit first.
- **C10 Zap.**
  - Holds nothing between calls.
  - Moves exactly the deposit's cost from the caller.
  - Leaves no allowance to the chain.
  - Sends what is minted above the deposit to the refund address.
  - Has no admin path.
- **C11 Legs.**
  - The SP1 leg returns true only for a proof under the pinned program key and the Praxis verifying key, over exactly these public
    values.
  - The Ziren leg calls only its pinned entry.
  - Neither reverts in a way that blocks a block the other leg accepts.
- **C12 Reentrancy and dead ends.** No external call re-enters a state-changing function. No payout, refund or tip goes to the
  chain, the boxes, the tokens or `SWITCHED_TAC`.
- **C13 Exodus:**
  - The freeze happens only when `_exodusDue` allows it, and is irreversible: the oldest unreached entry (or the later one `freeze`
    names) has been overdue for `EXODUS_AFTER`, whatever has landed since, and has then waited its lag besides, or nothing has
    landed for `STUCK_AFTER`, or a pass-over run is on.
  - The earliest commitment revealed holds an owner's binding: a bind from a later one never replaces it, and a bind from an earlier
    one always does, whatever has paid.
  - Each note pays out at most once, to the bound address, at the final rate.
  - The payouts never exceed what the chain holds (the pro-rata cap).

**Block program and spend relation**
- **B1 Conservation.**
  - For each asset, a block changes the pool by exactly deposits taken in, less exits paid, less tips.
  - Fees stay with holders.
  - Shares change by exactly what the spends' prices say.
  - A share's value never falls.
- **B2 No double spend.** A nullifier enters the nullifier tree at most once (`nf_insert` refuses a present value). A spend's
  keys are distinct.
- **B3 Notes.** The note tree only grows. Each block's outputs are appended in order, and the root matches.
- **B4 Deposits.** A deposit is taken in only with its record and its refund, at most once, and within the cap.
- **B5 Totality.** For any input bytes, `run`, `plan`, `apply`, `forced_parts`, `spend::read` and the `from_bytes` decoders
  return or refuse: they never panic, overflow or allocate without bound. A malformed queued entry is passed over, never fatal.
  This is the class of the dossier's finding 1.
- **B6 Fees.** Every spend pays at least its asset's least fee. Every exit leaves 10 bps. A tip is priced as an exit.
- **S1 Spend soundness.** Every witness the AIR accepts satisfies the intended relation:
  - the spender knows the secret of every input note;
  - inputs equal outputs plus fee plus exit;
  - every value is in range;
  - nullifiers and leaves are derived as `nullifier`/`leaf` say.

**Protocol and liveness**
- **P1 A way out always exists.** Under the stated assumptions, any note can leave in finite time: an honest lander lands it, or
  the chain becomes stuck and the escape passes the blocking entry, or exodus pays it.
- **P2 The timing rules compose.** `FORCE_DELAY`, `OVERDUE_SLACK`, `SKIP_AFTER` and the run (`skipWait`), `STUCK_AFTER`,
  `DROP_DELAY`, `RECLAIM_AFTER`, exodus's delays and `MAX_FORCED` hold together:
  - no rule can be gamed to hold an entry out for good: an entry posted again within `EXODUS_AFTER` of each pass is either
    read or the chain becomes freezable within a bounded time (three passes, then `EXODUS_AFTER` of the fourth stall), whoever
    proves the blocks;
  - a stuck chain may always pass its stalling entry over before the hash leg can be dropped (`stuck` needs a day past
    `skipWait`);
  - entries no block can read freeze the chain only as the fourth stall of a run (one such entry, or ones a month apart, never
    does);
  - none lets a drop happen before users can leave.
- **P3 The leader matches the contract.** `landRefusal` refuses exactly what `land` would revert on.
- **P4 Replay matches the contract.** The node's replayed state equals the contract's state after every landing.

**Wallet**
- **W1 Digests.** The wallet's EIP-712 digests for `Complete` and `Reclaim` equal the contract's for every input.
- **W2 Box addresses.** Every box address equals the contract's `boxOf`.
- **W3 Dead ends.** No exit, refund or reclaim goes to a dead end.
- **W4 Recovery.** The seed and the chain alone recover every note and box.

## 5. Methods and tools

Pick the strongest method that fits each property. All the tools below are public. Pin every tool's version in the package.

**Solidity, verified as written**
- **Halmos** (a16z): symbolic execution of Foundry-style `check_*` tests against the real contracts. It is cheap and fits the
  existing Foundry project. Use it first for function-level properties (C6, C7, C9, C10, C12), with loop bounds stated.
- **Kontrol** (Runtime Verification, K's EVM semantics) or the **Certora Prover** (open source): use one for the invariants that
  matter most (C1, C2, C4, C5, C8, C13).
  - Kontrol proves Foundry tests against the compiled bytecode, so a proof also covers solc's output for the proven paths.
  - Certora's parametric rules state an invariant across every function at once.
  - Try both on C1 over `land` first, then commit to one.
- **solc's SMTChecker** (CHC engine): a first pass for assertions and arithmetic.
- **hevm** `equivalence`: proves two builds equivalent. Use it when compiler settings change (0.8.37 vs 0.8.39 builds, or optimizer
  runs).
- **Hardening:**
  - Slither and Aderyn for static analysis (triage every finding; record false positives with the reason);
  - Echidna or Medusa, seeded from the invariant suites (`test/TacitBlocksV2Invariant.t.sol`, `TacitBlocksV2Fuzz.t.sol`), run long;
  - Gambit for mutation testing of the forge suites: every surviving mutant is a missing test or a dead line.

**Rust**
- **Kani** (bounded model checking): B5 on every decoder and parser, and the arithmetic of `effects`/`apply` (no overflow, B1 for
  bounded block sizes).
- **cargo-fuzz** (libFuzzer) on the same entry points, run long. Seed it with the round-1 malformed corpus (3,004 entries), which
  the spend crate writes with `cargo test --release -- --ignored write_the_malformed_corpus`.
- **Proofs in Lean**, via Aeneas or hax: B1 and B2 on the pure core, if Kani's bounds are not enough. Phase 3, if time allows.
- **S1** is research-grade. Do it with:
  - a written transcription of each AIR constraint, with a test that the transcription matches the AIR's `eval`
    (`spend/src/lib.rs`);
  - a proof (Lean, or careful hand proof) that the constraints imply the relation for value conservation and range checks;
  - constraint-mutation tests: drop or weaken each constraint and show a bad witness then passes;
  - leave a short "not covered" list.

**Protocol**
- **Quint** (or TLA+ with Apalache): model `land`, `force`, `deposit`, `reclaim`, `withdraw`, `setCaps`, the drop path, `retire`, the escape
  and exodus with time and the real constants. Check P1 and P2, and the C4 and C5 timing rules, at small bounds.
- **Differential tests on anvil:**
  - P3: random states, comparing `landRefusal`'s verdict with what `land` actually does (`tests/starfish-leader-anvil.mjs` has the
    setup).
  - W1 and W2: the wallet's digests and box addresses against the contract's `completeDigest`/`boxOf`.

**Existing tests to build on:**
- forge: 234 tests in 22 suites, plus 12 in the 2 fork suites (at `461610874`), with fuzz, invariant, replay and fixture suites, and mainnet-fork suites (`*Fork.t.sol`, `--fork-url`);
- block: `block/src/tests/` (a seeded engine with its own model, about 70 malformed queue entries);
- wallet tests; node tests; `tests/starfish-leader-units.test.mjs`; `tests/starfish-leader-anvil.mjs` (9 blocks end to end).
- The lead's gate runs all of them (ask for the script).

## 6. The trusted base (write it down, do not prove it)

- **The Solidity compiler.** solc 0.8.39 with via-IR and the optimizer (Kontrol and hevm narrow this).
- **The EVM semantics** each tool assumes.
- **Plonky3, SP1 v6 and Ziren**, and their verifiers.
- **The Praxis Groth16 setup.** The ceremony was re-verified from public files.
- **The hash and field assumptions:**
  - SHA-256;
  - KoalaBear Poseidon2;
  - BN254 for the SP1 leg's Groth16 only, while the Ziren leg is hash-based.
- **The spend proofs' security level.** 113 bits proven under DKT26 (grind counted), 96.6 under BCIKS20 (`security_bits`).
- **External tokens and contracts.** TAC, DAI, wstETH, Permit2, CreateX and the live Tacit chain behave as deployed.
- **The governance multisig.**

## 7. What to hand back

1. **The package.** Put it under `contracts/starfish/fv/` (tracked, on your branch):
   - the Halmos, Kontrol or Certora specs;
   - the Kani harnesses and fuzz targets;
   - the Quint model;
   - a `run.sh` per tool with pinned versions and expected run times.
   Comments describe properties neutrally; no attack narratives.
2. **The report.** Write it at `docs/internal/TACITBLOCKS-V2-FV.md` (internal, git-excluded, never committed). It contains:
   - a property table: id, statement, part, method, status (proved / checked to bound N / fuzzed for T / open), assumptions, and the
     command;
   - the trusted base;
   - what is not covered;
   - every finding, with severity, a failing test, and a proposed fix.
3. **Findings go to the lead.** Don't patch `src/`, the block program, the spend relation, the wallet or the leader yourselves. Send
   the failing test and the proposed fix; the lead decides and merges. Harness code is yours.
4. **A short summary for the external auditors**, in plain words: what is proven, under what assumptions, and where to look hardest.

## 8. Order of work

1. **Set up.**
   - Install and pin the tools.
   - Build at the freeze commit.
   - Run the existing suites green.
   - Heavy tools (Kontrol, Certora, Lean with Mathlib) need more than this laptop has (8 GB of memory, a few GB of disk free): ask the
     lead for a rented box.
2. **Hardening sweep (fast).**
   - Run static analysis and SMTChecker.
   - Run fuzzers from the invariant suites and the mutation score.
   - Run Kani and cargo-fuzz on the decoders (B5).
   - Report triaged findings.
3. **Contract properties.** Halmos for the function-level properties; Kontrol or Certora for C1, C2, C4, C5, C8 and C13.
4. **Block program.** Kani for B1 and B4–B6 at bounds; Lean proofs if needed.
5. **Protocol model.** Quint for P1, P2 and the timing side of C4 and C5. Differential tests for P3, P4, W1 and W2.
6. **Spend relation.** S1 as above.
7. **Report** and the auditors' summary.

Report to the lead at the end of each step: what was proved, what was found, what is next.

## 9. Branch and commits

- **Branch.** Work on a local branch `starfish-fv` made from the freeze commit, in a worktree of your own:
  `git worktree add -b starfish-fv ../tacit-wt-fv <freeze commit>`. The lead merges your work into `starfish-spec`.
- **Never push, open a PR, post or deploy.** Nothing from this work leaves the machine until z says so.
- **Commit locally as soon as a piece runs.** Commit by explicit path, never `git add -A` or `git add .` (the tree has other people's
  untracked files).
- **Commit messages follow z's commit-message rule**, the netspek routine in the global `CLAUDE.md` every session loads. Read the rule
  file it names before your first commit, and follow it for every commit. No Co-Authored-By or "Generated with" lines.
- **The internal dossier and your report stay in `docs/internal/`** and are never committed. No committed file describes an open
  weakness.
- **This machine is small.**
  - One heavy job at a time, with `nice`.
  - Never kill processes by name pattern.
  - A rented box comes from the lead, who keeps at least $3 of credit, and destroys only its own boxes with a watchdog.
