# Stuck TAC, option D: verified-outpoint anchors and provenance checkpoints

Status: design with tests, no deploy. Entry for [`docs/STUCK-TAC-BOUNTY.md`](STUCK-TAC-BOUNTY.md) option D.

- Code: [`contracts/sp1/confidential/provenance-voa/`](../contracts/sp1/confidential/provenance-voa) (own crate, path dependency on `cxfer-core`, not linked by any guest)
- JS mirror: [`dapp/burn-deposit-voa.js`](../dapp/burn-deposit-voa.js), tested in [`tests/burn-deposit-voa.test.mjs`](../tests/burn-deposit-voa.test.mjs)
- Parity vector: [`contracts/sp1/confidential/fixtures/voa_anchor_vector.json`](../contracts/sp1/confidential/fixtures/voa_anchor_vector.json)
- Generated cryptographic long-history fixture: [`contracts/sp1/confidential/fixtures/voa_long_history.txt`](../contracts/sp1/confidential/fixtures/voa_long_history.txt), written by [`tests/gen-voa-long-history.mjs`](../tests/gen-voa-long-history.mjs)
- Coverage measurement: [`tools/voa-coverage.mjs`](../tools/voa-coverage.mjs), over the output of `tools/tac-history-index.mjs` (`--inventory` for one provider's notes, §9.6); break-even: [`tools/voa-breakeven.mjs`](../tools/voa-breakeven.mjs)
- SP1 execution bench (research only): [`contracts/sp1/confidential/provenance-voa/bench/`](../contracts/sp1/confidential/provenance-voa/bench), results in §11
- V2 moving-frontier successor (Phase 7 research): [`contracts/sp1/confidential/successor-migration-research/src/`](../contracts/sp1/confidential/successor-migration-research/src) (`v2.rs`, `ancestry.rs`, `transition.rs`, `recovery.rs`), Appendix B
- Pinned-ELF reflection adapter (Milestone 12 research): [`successor-migration-research/src/pinned_exec.rs`](../contracts/sp1/confidential/successor-migration-research/src/pinned_exec.rs), [`pinned-exec/`](../contracts/sp1/confidential/successor-migration-research/pinned-exec) (fixtures, input generator, `accept.sh`) and the `reflect-execute-v2` bin in [`contracts/sp1/reflect-exec/`](../contracts/sp1/reflect-exec), Appendix B.8
- Scope: isolated research crates, tests and tooling; no production guest, deployed contract, legacy reflection digest or verifying key changes.

## 0. One page

**Proposal: verify provenance once, commit it, reuse it.**
A verified-outpoint accumulator (VOA) binds each eligible
note's outpoint, asset and commitment. One shared consumed-
outpoint state prevents conflicting use across the reflection
and pool lanes. The proposal addresses both long transfer
histories and shielded-pool exits without requiring private
note openings.

**Long histories.** Bounded provenance checkpoints reuse
the existing burn-deposit verifier, checking at most 256
transfers per chunk. Later burns can terminate at verified
anchors rather than repeat the full history back to the etch.

**Pool exits.** A value-blind pool fold checks shields,
spends, nullifiers, exit commitments and the existing
pinned Halo2 proofs. Complete-block scanning derives
canonical envelope order. Historical acceptance and
reflection backing remain separate conditions.

**V2 successor.** Appendix B defines the current migration
research model: a pinned pool start, a moving live reflection
frontier and a historical catch-up frontier over shared
Bitcoin ancestry and consumed-outpoint state.

The historical scan cannot advance past an undecidable
event. Live reflection can continue under the modeled
authentication assumptions. Successor activation and
recovery authorization remain disabled.

**Pinned-ELF integration (Milestone 12).** A research
adapter binds each V2 live block to one execution of the
committed reflection ELF, exact input and public values
included. Operator-run WSL acceptance passed on synthetic
live-only and state-changing fixtures (Appendix B.8). Its
receipts are trusted executor reports, not SP1 proofs.

Earlier migration sketches are retained as research history;
Appendix B supersedes their migration-specific assumptions.

**Historical evidence.** The December 3 index identified
129 structural long-history candidates among 368 stranded
notes. Checkpointing projects a reduction to 239 stranded
notes (35.1%), excluding pool-exit recovery.

A separate structural survey at height 978728 identified
207 shield inputs and 158 historical exits. Of those shield
inputs, 198 were structurally provable and nine required
checkpoints. No backing boundary was identified under the
survey assumptions.

Targeted checks matched 389 cached transaction witnesses
across 287 selected Bitcoin blocks. These observations
are not exhaustive cryptographic replay or proof of
recoverable TAC value. See Appendix B.4.

**Provider outcome.** With 50,000 TAC initially on Ethereum,
100 TAC per bridge, equal-value receipts, zero fees or
screening, and immediate eligible rebalancing:

| Bridges | BTC today | ETH today | BTC successor | ETH successor |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 93.83 | 49,906.17 | 60.94 | 49,939.06 |
| 100 | 938.30 | 49,061.70 | 609.38 | 49,390.62 |
| 500 | 4,691.48 | 45,308.52 | 3,046.91 | 46,953.09 |

The modeled Ethereum-side liquidity improvement after
500 bridges is 1,644.57 TAC, excluding pool-exit recovery.
With 200 TAC initial liquidity, modeled settlement capacity
increases from 11 to 17 bridges.

These are hypothetical outcomes, not observed provider
balances or guaranteed recoveries. See section 9.4.

**Execution measurements.** The isolated SP1 benchmark
reports 31.4-fold fewer execution cycles for a two-transfer
anchored burn than a 256-transfer walk, excluding the
initial checkpoint cost.

Aggregate guest execution at n=16 uses 46.66 million
cycles, 82.3% fewer than sixteen separate executions.
The projected population catch-up cost is 9.313 billion
execution cycles. None is a measurement of proving prices
or end-to-end settlement costs.

**Validation evidence.**

- The generated 258-transfer cryptographic fixture exercises
  checkpoint verification and corrupted-witness rejection.
- Phase 6 independently reproduced 194 regression tests.
- Phase 7 reports 258 total tests and a subsequent focused
  84-check validation. These counts overlap and are not
  additive. See Appendix B.5.
- Milestone 12 acceptance (operator-executed on WSL): 82
  unit, 6 integration and 6 compile-fail tests passed (4
  ignored), and seven pinned-ELF executions matched the JS
  assembler and the independently reconstructed digests.
  See Appendix B.8.
- [Phase 10 mainnet regression](../contracts/sp1/confidential/btc-pool-fold/tests/fixtures/phase10-historical-exit/README.md):
  the original issue #92 Halo2 proof verifies against a
  replay-derived historical root. Bitcoin transaction and
  witness inclusion, exit binding and a subsequent spend
  of the exact exit are verified against an externally
  anchored header chain. The offline native regression
  passed in an operator-reported 41.15 seconds.

- [Milestone 13 mainnet provenance regression](../contracts/sp1/confidential/provenance-voa/tests/mainnet_checkpoint/README.md):
  258 authentic Bitcoin transfers across two bounded
  checkpoints. Three native integration tests passed.
  The terminal spend scan found no spend of the target
  outpoint through its fixed historical cut.
- [Milestone 14 mainnet pool regression](../contracts/sp1/confidential/btc-pool-scan/tests/mainnet_pool/README.md):
  45 authentic provenance transfers, 157 consecutive
  Bitcoin blocks and 708,209 transactions. One backed
  shield and five pool spends produce one credited exit
  under explicit historical state assumptions. Both native
  integration tests passed in 6.43 seconds.

Phase 10 is negative recovery evidence: valid historical
pool-exit proof evidence alone cannot authorize recovery.
Milestone 14 provides a complementary positive historical
backing regression, not recovery authorization.

**Limitations.** This is a tested design, not a deployed
recovery mechanism. Milestone 14 demonstrates historical
backing and nullifier freshness for a bounded mainnet
interval, assuming an empty initial shared Ethereum
consumed set and an external Bitcoin terminal anchor.
Exhaustive historical replay, authenticated exit eligibility,
wrapped aggregate verification, and production reflection,
Ethereum, relay and settlement authentication remain open.

The consumed-outpoint state is not a Bitcoin UTXO set.
Recovery requires additional authenticated evidence.

Resource bounds, actual recovery amounts and end-to-end
proving and settlement costs remain unverified. No deployed
contract, production guest, verifying key or provider
message changes.

## 1. Why the walk stops

A note the reflection tracks burns in one transaction. Every other note takes the burn-deposit path:
`fold_burn_deposit` (`contracts/sp1/confidential/src/reflect.rs`) verifies a provenance DAG back to the etch supply
note `C_0` through confirmed, conserving transfers (`cxfer-core/src/burn_deposit.rs`).

- **The cap.** `ProvenanceBlob::parse` refuses `ncx > 256`. That is a proving-cost bound, not a cryptographic one.
  Measured: 27.6M cycles for 1 hop, 665.2M for 256, about 25M fixed plus 2.48M per transfer
  (`ops/DESIGN-burndep-live-tracer.md`; reproduced exactly in §11.1). Of the 25M, about 15M is a one-time setup each
  execution pays once (§11.2), not a per-burn cost.
- **The count is the whole closure.** Every input of every hop must resolve, so a merge brings in its inputs' full
  histories. Closures only grow, and splitting resets nothing.
- **The missing shortcut.** `verify_pool_membership_leaf` would let the walk stop at a tracked note, but the guest
  refuses it (`fold_burn_deposit` step 4). A note-tree leaf commits `(asset, cx, cy, owner)` and no outpoint, so a
  holder could spend a dust UTXO "as" a tracked note and mint its value. The guest's own comment names what is
  missing: "an outpoint→leaf accumulator the reflection does not keep".

The VOA is that accumulator.

## 2. The rule

For a burn-deposit or a checkpoint of asset `A`:

```
valid_leaves = base_leaves ∪ { (o, ch) : anchor (o, ch) verifies }
```

`base_leaves` are `C_0` and the authorized cmint leaves, verified exactly as today. An anchor `(o, ch)` verifies iff

```
utxo_membership(voa_root, o, next, voa_value(A, ch), index, path)
imt_non_membership(consumed_outpoints_root, o, low, low_next, low_index, low_path)
voa_value(A, ch) = keccak("tacit-voa-v1" ‖ A ‖ ch)
```

At most 64 anchors, pairwise distinct. Then the existing check runs unchanged:
`burn_deposit::verify_provenance_leaves(A, valid_leaves, burned_outpoint, prov)`, with at most 256 transfers.

On success, every output of every hop is a VOA entry `(outpoint_key(txid, canonical_vout), A, commitment_hash)`.
The VOA gets writes from three places only:

| Source | When | Bound notes |
| --- | --- | --- |
| Scan, frontier hook | A live note is spent by a transaction whose outputs do not fold | Refused |
| Accepted burn-deposit | Its verified DAG's outputs | Cannot occur (§4.1) |
| Checkpoint | Its verified chunk's outputs | Cannot occur (§4.1) |

## 3. Why it is sound

The claim is the same as today's: the burned note's value is real supply.

1. **Every hop conserves and is real.** It is verified by `verify_provenance_leaves`, unchanged: tx-derived txid,
   merkle inclusion in a canonical block, BIP141 witness binding, envelope parsed from the transaction, kernel and
   range proof, canonical vouts.
2. **Every DAG input resolves to a real note.** It resolves to `C_0`, a cmint leaf, the output of another verified
   hop with the same commitment hash, or an anchor. An anchor is a VOA member, and a VOA member is the output of a
   verified hop or a note the scan verified.
3. **The binding is exact.** The VOA key is the outpoint and its value binds the asset and the commitment. A hop's
   input resolves to an anchor only if it spends that exact outpoint and claims that exact commitment.
4. **No value is counted twice.** Bitcoin spends an outpoint once, so a VOA note feeds one real transfer.
   Siblings that share an anchored ancestor each burn their own output, and the existing ν and `burnId` gates are
   per outpoint.

By induction from `C_0`, the value at the burned outpoint is conserved real supply, the same conclusion
`burn_deposit.rs` reaches for a walk that goes all the way back.

## 4. Attacks and how each is closed

| Attack | Closed by | Test |
| --- | --- | --- |
| A dust UTXO presented "as" a tracked note (the reason the guest refuses shortcuts today) | The outpoint is the VOA key; the transfer's real input stays unresolved | `real_transfer_refuses_a_dust_outpoint_dressed_as_the_note`, `anchor_binds_outpoint_asset_and_commitment` |
| A forged commitment at a real outpoint | The commitment is inside the VOA value | `anchor_binds_outpoint_asset_and_commitment`, `present_entry_is_a_no_op_and_a_conflicting_value_is_refused` |
| A note of one asset anchoring another asset's lineage | The asset is inside the VOA value | `anchor_binds_outpoint_asset_and_commitment` |
| A cross-lane double mint (§4.1) | Bound notes never enter, and every anchor proves consumed-set non-membership | `bound_notes_never_enter_the_voa`, `consumed_outpoint_is_never_an_anchor`, `a_corrupted_or_consumed_anchor_is_refused`, `bound_transfer_envelopes_are_never_parsed_into_a_dag` |
| Anchoring the sentinel | A VOA value is a hash, never zero | `sentinel_key_is_never_written_or_anchored` |
| Checkpoints applied out of order, or replayed | An unanchored chunk does not verify; a replay folds only present-proofs | `checkpoint_two_needs_checkpoint_one`, `replaying_a_checkpoint_changes_nothing` |
| A value-swapping seam or an island in a chunk | The existing DAG rule | `a_corrupted_intermediate_commitment_is_refused` |
| Proving-cost amplification | 256 hops per chunk (the existing parser), 64 anchors, 8 checkpoints and 512 hops per batch | `batch_budget_bounds_hops_and_count`, `anchors_are_capped_and_distinct`, `wire_format_refuses_etch_carrying_or_oversized_sections` |
| A hop in a fabricated block (its block root is a witness field) | Canonical roots only from a PoW header chain checked to the batch anchor | `real_transfer_refuses_a_block_on_no_header_chain`, `a_corrupted_transaction_or_a_block_off_the_chain_is_refused` |
| A lineage rooted at another asset's supply or an invented note | Supply leaves only from a verified etch of this asset | `an_etch_in_a_block_off_the_chain_roots_nothing`, compile-fail test on `BaseLeaves` |
| Unverified entries written as if verified | `VerifiedEntries` only from the verifying functions; the single-entry writer is private | Compile-fail tests on `VerifiedEntries` and `fold_entry` |
| A failed batch leaving partial state | Every transition works on a copy and commits on success | `a_failed_batch_leaves_the_voa_untouched`, `verified_entries_fold_all_or_nothing_across_many` |
| A second encoding of one proof (index aliasing above 2^32), and a Rust/JS verdict split on it | Indexes must be below 2^32, in Rust and JS | `an_aliased_index_is_refused_in_every_witness`, the `aliased-index` parity case |

### 4.1 The cross-lane case

A generation-bound note can be consumed on Ethereum's fast lane while its Bitcoin UTXO stays spendable; the guest
says so where it gates the burned outpoint. Suppose such a note `N` were an anchor. Its holder could consume it on
Ethereum, spend its UTXO on Bitcoin into `N'` (which the scan does not track, because `N` left `live`), and
burn-deposit `N'` with the DAG `[N → N']`. The same value would be minted twice.

Today this cannot happen only because no DAG can reach a bound note: `parse_cxfer_envelope_full` reads `0x22`,
`0x23`, `0x26` and `0x3C`, never `0x39`. The VOA keeps that property and adds two explicit guards:

- bound notes are never written (`admissible`);
- every anchor proves its outpoint is not in `consumed_outpoints_root`.

`bound_transfer_envelopes_are_never_parsed_into_a_dag` fails if the parser ever widens. A successor generation must keep
that test, or check DAG-derived entries for bound opcodes explicitly, because the exclusion of bound notes from
DAG-derived entries rests on it.

### 4.2 Reorgs

Checkpoint and DAG blocks must be on the canonical header chain that ends at the batch's relay-anchored tip, as
burn-deposits require today. A reorg deeper than the confirmation depth halts reflection rather than rewriting
it (SPEC §6.6), so a VOA entry is never derived from a block that is later replaced.

### 4.3 Privacy

Every witness here is public Bitcoin data: transactions, commitments, merkle paths, accumulator paths. No amount,
blinding factor or key is needed, so nothing new is published through the reflection's open batch API. Provenance
graphs are already public on Bitcoin, and a burn-deposit already links its burned outpoint to a mint.

## 5. Checkpoints: proving history once

A checkpoint is a prover's choice, like today's optional witnesses, and `apply_checkpoints` is all-or-nothing. An
invalid checkpoint means the batch has no proof, so an honest prover never includes one and no third party can
force one in or out. Checkpoints are applied in order against the VOA as the previous ones left it, so chunk
`k + 1` may anchor at chunk `k`.

**Cost** (§11, SP1 execution cycles). Verifying one transfer costs the same as in a burn-deposit (2.48M), and each
output it inserts into the VOA costs 0.99M more. The total to ingest the backlog is proportional to the untracked
transfers and outputs in TAC's history, paid once instead of once per burn. At mainnet's average of 2.40 outputs
per transfer, a 512-hop batch projects to about 2.5B cycles, against roughly 0.5B per Bitcoin block a batch already
spends and a 100B request limit. The 512-hop budget is an empirical estimate, not a proven worst case (§11.6).
Checkpoint data rides the existing open-batch flow, so anyone can supply it.

**Example** (`checkpoints_then_a_two_transfer_anchored_burn`, authentic). A 258-transfer history does not parse
as one provenance blob. In one batch, checkpoint 1 ingests transfers 1–200 from `C_0` and checkpoint 2 ingests
201–256 from an anchor at transfer 200's output, which checkpoint 1 created. The burn of transfer 258's output then
walks 2 transfers from an anchor at transfer 256.

## 6. Wiring for a successor generation

> Earlier successor wiring sketch. Appendix B defines the later V2 migration model and supersedes conflicting migration assumptions in this section.

### 6.0 What the crate trusts

| Input | Where it comes from | Trusted? |
| --- | --- | --- |
| Canonical block roots | `ConfirmedRoots::from_header_chain(headers, anchor)`: PoW on every header, linkage, last header hashes to the anchor | No: verified. Only the anchor is state |
| Supply leaf `C_0` | `BaseLeaves::from_etch`: asset id, range-bounded `C_0`, canonical block, BIP141 witness | No: verified |
| DAG-derived VOA entries | `VerifiedEntries`, built only by `accept_burn_anchored` / `verify_checkpoint` | No: the type cannot be built elsewhere (compile-fail tests) |
| Fold and anchor witnesses | Prover | No: checked against the root |
| `VoaState`, `consumed_outpoints_root`, the batch anchor hash | The reflection's committed state and relay-anchored tip | Yes: they are the state |
| A scan-hook entry `(outpoint, asset, commitment, bound)` | The guest's own live-set record | Yes: the guest's own verified state |

Every state transition (`fold_scan`, `fold_verified`, `apply_checkpoints`) is all-or-nothing: on `Err` the state is
unchanged.

None of this is implemented in a guest. It is the work a successor deployment would do, with its own
reproducible build and verifying-key pin.

### 6.1 State and digest

The first cycle from a **legacy predecessor** must authenticate that predecessor with the exact existing
`ScanReflection::digest()` encoding, before calling `ScanReflection::rebase()`. Its `rebasedFromDigest` uses the
existing `generational_rebase_anchor(legacy_digest, consumed_count, crossout_count)` and must match the predecessor's
handoff or live attestation digest, counters and tip from the same getter set. The consumed count must be drained as
the existing rebase rule requires. Only after these checks does the successor rebase the scan state and initialize
`VoaState::genesis()` (empty accumulator root, count 1). Appending VOA fields to the legacy predecessor digest would
change its attested value and fail the contract's first-cycle comparison.

The isolated [Track B research harness](../contracts/sp1/confidential/successor-migration-research/README.md)
proposes a **new V1 digest**, not a replacement for the predecessor's encoding:
`keccak256("tacit-reflection-voa-v1" || bitcoin_network[4] || generation[32] || chain_binding[32] || exact ScanReflection::digest()[32] || ScanState::digest()[32] || continues_height[4] || continues_hash[32] || tip_flag[1] [|| tip[32]])`.
`ScanState` is A2's pool state (Appendix A.3): the VOA, nullifiers, unbacked exits, note tree, anchor roots,
heights, backing latches and activation height. There is **one** consumed set: the scan's
`consumed_outpoints_root/count`, the fast lane's double-mint gate. The pool's copy must equal it on resume, and
every cycle writes the pool's shield consumes back into it, so a note consumed in either lane is refused in the
other. The Bitcoin network and generation are
compile-time constants of the successor guest; `chain_binding` stays a runtime input the contract checks.

The successor genesis is **not** pinned in deployment configuration. The deployed generational constructor
requires `reflectionResumeDigest_ = 0` (`ConfidentialPool.sol`); the guest derives the successor's first state, and
the contract binds it to the predecessor through `rebasedFromDigest`, tried against the predecessor's handoff record
first and then its live state, as `ReflectionLib.attest` does. Resume is mandatory: a successor state exists only
through `migrate()` and advances only through `cycle()`, which first authenticates the prior state (pinned context
and activation height, shared set, pool validity, digest, consumed root, committed tip). `cycle()` then takes a
header chain that continues the committed tip (on the first cycle, passes through the predecessor's tip at its
height), runs A2 over every transaction of every block of it, requires A2 to reach the chain's end, and commits the
chain's last header as the new tip. No caller-chosen carrier or tip enters the state, and any failure leaves the
prior state unchanged. The contract must still check the new tip against the relay, as it does today. The pool's
start height is supplied at migration, not pinned, and the scan reflection's own block scan (the fast lane) is not
modelled: only its consumed set is shared. The harness has 20 tests, including legacy migration followed by two
authenticated cycles, substituted state and tips, incomplete blocks and both anchor paths. No production guest or
contract uses this format, and no SP1 proof was generated or verified.

### 6.2 Scan hooks

- **Frontier hook (recommended).** In the block loop, after the cxfer fold decision: for each detected live spend
  whose transaction did not fold outputs, if its live tag is unbound, read a `VoaFoldWitness` and
  `fold_scan(.., bound, ..)`. This records an anchor exactly where tracking breaks.
  The predicate is the same fold gate the JS assembler already mirrors.
- **Onboarding hook (alternative).** Record every unbound note in `fold_output` and the refunds. This is simpler,
  but costs one insert per output.

### 6.3 Burn-deposit

In `fold_burn_deposit`, read an anchors section (`parse_anchors`) after the provenance blob. Keep steps 1–3 and
the pool-membership refusal of step 4. Replace step 6's call with `accept_burn_anchored(..)`, with
`BaseLeaves::from_etch` and `ConfirmedRoots::from_header_chain` built from the deposit's own etch and header chain.
(Cmint leaves of a mintable asset are not admitted by `BaseLeaves`; TAC is fixed-supply, and a smaller leaf set only
refuses more.) On `Folded`, fold the returned `VerifiedEntries` with `fold_verified`. The burned
outpoint's consumed gate, the opening bind, ν and the spent / burn / note folds are unchanged, and an unverified
deposit still becomes pending.

### 6.4 Checkpoints

Add a per-batch stdin section, `parse_checkpoints`, with its own header chain to the batch anchor (as a
burn-deposit carries one). Base leaves: `BaseLeaves::from_etch` over TAC's etch, once per section. Then call
`apply_checkpoints(.., BatchBudget::default(), &roots)`. Apply checkpoints before the block loop, so a burn in the
same batch can anchor at what they add.

### 6.5 Indexer and dapp

The indexer keeps a `VoaAccumulator` mirror, which produces fold and anchor witnesses. The tracer, after `C_0`,
looks for the nearest VOA member and emits its anchor witness. `dapp/burn-deposit-voa.js` gives the same anchor
verdicts as the Rust; the pinned vector holds them together.

### 6.6 Cost per event (SP1 execution cycles, §11)

| Event | Work | Measured |
| --- | --- | ---: |
| VOA insert | One `utxo_insert_transition`: two depth-32 Keccak paths | 0.99M per output |
| Anchor | One `utxo_membership` plus one `imt_non_membership` | 0.50M |
| Checkpoint hop | Same as a burn-deposit hop, plus reading its outputs | 2.48M (1 in, 1 out) |
| Header | One header in the chain to the anchor | 3.7K |

## 7. Relation to #112

- **#112** (segmented provenance with deposit-leaf anchors) aims at the same accumulator but does not bind the
  commitment: `fold_deposit_leaf_auto` ignores it, and `verify_deposit_leaf` passes it where `imt_membership`
  expects the IMT's `next` pointer. It also writes bound notes as anchors with no consumed-set check, and it edits
  `ScanReflection::digest()` and `ConfidentialPool.sol`. This entry uses the value-carrying `utxo_leaf` shape,
  refuses bound notes, checks the consumed set, records verified DAG outputs (which #112 does not), and touches no
  shared code.

## 8. Tests

```sh
cd contracts/sp1/confidential/provenance-voa && cargo test --release   # 44 tests (14 + 4 + 22 + 4 compile-fail), ~4 s
node --test tests/burn-deposit-voa.test.mjs                            # 6 tests (JS parity)
```

**Authentic long history** (`tests/long_history.rs`). `tests/gen-voa-long-history.mjs` makes a TAC-shaped etch
and 258 conserving transfers with the dapp's own prover (`evm-confidential.js`, `bulletproofs-plus.js`), the same
construction as `tests/gen-reflection-burn-deposit-chain.mjs`. The fixture keeps only what cannot be recomputed:
the etch payload and each transfer's kernel signature, output commitment and range proof (357 KB). The test
rebuilds every transaction, block, BIP141 witness commitment and proof-of-work header with cxfer-core's own
primitives. No verification is mocked.

| Case | Result |
| --- | --- |
| 258 transfers as one provenance blob | Refused by `ProvenanceBlob::parse` (the same blob cut to 256 parses) and by this crate |
| Checkpoint 1 (1–200 from `C_0`) and checkpoint 2 (201–256 from an anchor checkpoint 1 created), one batch | Accepted; 256 entries; witnessed root equals the indexer mirror |
| Burn of transfer 258 anchored at transfer 256 | Accepted; returns the burned note's commitment |
| An intermediate input commitment replaced (a value seam), in a burn and in a chunk | Refused: does not conserve |
| An output commitment changed in the transaction, block and headers rebuilt | Refused: does not conserve |
| A kernel signature flipped in a confirmed transaction, block and headers rebuilt | Refused: does not conserve; nothing folds |
| A transaction body byte changed | Refused: not in the confirmed block |
| A witness byte changed (txid unchanged) | Refused: witness not committed |
| A block off the header chain; a tampered header; a chain not ending at the anchor | Refused |
| The etch under another asset, from a block off the chain, or with a changed witness | Refused |
| An anchor with another commitment, outpoint, index or path; an anchor the first hop does not spend | Refused |
| The anchor's outpoint consumed on the fast lane | Refused |
| Checkpoint 2 without checkpoint 1; a replayed checkpoint | Refused; no-op |
| A valid checkpoint followed by an invalid one; a bad witness after valid ones | Refused; the VOA is untouched |

**Cross-batch persistence** (`tests/persistence.rs`, authentic chain). Each batch resumes from the committed
`(root, count)` pair alone, encoded as the digest carries it, with an indexer mirror rebuilt from its persisted
insertion-ordered log. Checkpoint 1–128 in batch 1; a generational rebase and a fast-lane consume between batches;
checkpoint 129–256 in batch 2, anchored at what batch 1 added; the burn of transfer 258 in batch 3. Witnesses from
an earlier batch fail against the advanced roots and are rebuilt. A failed batch leaves both the committed state
and the indexer's planned mirror unchanged. The root depends on insertion order, so the indexer's log must keep it.

**Break-it-on-purpose check.** This was a manual campaign run while developing the crate, and no harness or log of it is
kept, so treat it as an account rather than evidence; the negative tests themselves are the evidence. Each of 15
deliberate defects made at least one test fail: dropping the index
bound, the consumed check, the bound-note refusal, the commitment binding, the header-chain anchor check, the hop or
etch canonical-block check, or the etch's asset binding; making `apply_checkpoints` or `fold_verified` non-atomic;
admitting aliased indexes in fold witnesses; and making `VerifiedEntries`, `ConfirmedRoots`, `BaseLeaves` or the
single-entry writer constructible from outside (caught by the compile-fail tests).

`cargo clippy --all-targets` reports nothing for this crate; its `Cargo.lock` pins exactly the versions
`cxfer-core`'s lockfile pins, and adds no crate. `npm run build:verify` passes. No tracked file changes.

**In the zkVM** (`bench/`, §11.8). The same flows run in SP1's executor with real verifiers: two chained checkpoint
batches, a failed batch, a forged prior state, a burn before its checkpoint, an anchored burn, and a consumed
anchor. Each committed state matches the indexer mirror; every refusal holds.

## 9. Measured coverage on mainnet

Everything in this section counts **notes**. Amounts are hidden by the commitments, so no figure here is a TAC amount
unless it is stated as one under an explicit assumption (§9.4). Every recovery figure is **projected**: nothing has
been recovered, because recovery needs a successor generation that wires §6. Every cycle figure is a
**measurement-derived projection** (§11): measured per-operation SP1 execution cycles multiplied by mainnet counts.
None is a measured aggregate, and none is a proving cost.

### 9.1 Method

1. `node tools/tac-history-index.mjs --out tac-index.json` walks every TAC note forward from the etch over public
   Bitcoin data, then reads the reflection's tracked set from `/reflection/dump`. The run finished on 2026-12-03
   (UTC) with 10,628 transactions, against the reflection's attested height **978,544**. It is read-only: no
   transaction, no key, no write anywhere but the output file.
   **This is not an atomic snapshot.** The walk follows spends as the public explorers reported them while it crawled,
   and the tracked set comes from a separate fetch of the reflection dump at the end. A note spent between the
   reflection's attested height and the crawl is classed by the crawl. The run's log reported no failed fetches, but
   the crawler logs a failure and carries on rather than stopping, and the saved index does not record the count, so
   that figure cannot be checked from the artifact. Preserving it in the index output is a change to the upstream
   indexer, proposed separately.
2. For each unspent note the reflection does not track, it records the distinct transfers between the note and the
   etch. If any transaction in that ancestry is not a transfer, or any input of one is a TAC output the walk did not
   reach from the etch, the note is marked unprovable with the cause, and it is never counted as recoverable.
3. `node tools/voa-coverage.mjs --index tac-index.json` reads that file only. It recomputes each provable note's
   ancestry, throws if the size differs from the indexer's hop count, and reports the bands below and the one-time
   catch-up (the union of the ancestries).
4. An independent re-walk of the index, written for this check and not part of the PR, agreed on all 1,606 untracked
   notes: 1,367 provable, 239 unprovable, 0 hop-count mismatches, 0 disagreements. Every transfer in a provable
   ancestry is opcode `0x22`, `0x23` or `0x26`, all of which the existing DAG parser accepts. The index holds no
   `0x39` (generation-bound) or `0x3C` transfer, and no untracked note is generation-bound.

The index file holds holder addresses and is not part of this entry. The commands reproduce it.

### 9.2 Results (notes, in the 2026-12-03 index)

| Unspent TAC notes | Notes | Share of unspent |
| --- | ---: | ---: |
| Tracked by the reflection | 2,314 | 59.0% |
| Untracked, history ≤ 63 transfers | 676 | 17.2% |
| Untracked, 64–255 transfers | 562 | 14.3% |
| Untracked, over 255 transfers | **129** | **3.29%** |
| Untracked, ancestry leaves the transfer graph | **239** | **6.09%** |
| Created after the attested height (not classified) | 2 | 0.05% |
| **Total** | **3,922** | 100% |

Every figure here is a **structural** classification: the indexer follows spends and envelope types, and does not
re-verify kernels or range proofs (§9.5). A candidate is a note whose history the checkpoints could carry, not a note
proven recoverable on mainnet. All 239 unprovable notes have the same cause: an input in their ancestry was created by a transfer the forward walk
never reached from the etch (`cxfer-off-graph`). The index does not tell whether that transfer's own ancestry runs
through a pool exit, a cross-out mint or something else, so all 239 are counted as not recoverable by this design.

**Projected recovery of structural candidates, by denominator** (note counts, not TAC value):

| Denominator | Recovered by checkpoints | Share |
| --- | ---: | ---: |
| Over-limit notes (129) | 129 | 100% |
| Untracked notes that cannot bridge today (129 + 239 = 368) | 129 | 35.1% |
| All unspent notes (3,922): stranded before → after | 368 → 239 | 9.38% → 6.09% |

The over-limit histories range from 258 to 1,141 transfers (median 361). The deepest one needs at least three
batches at the default budget, and the persistence tests (§8) cover a history checkpointed across batches.

### 9.3 One-time catch-up (projected execution cycles)

| Scope | Distinct transfers | Outputs inserted | Batches at 512 | Verify | Inserts | Projected total |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Only the 129 over-limit notes | at most 1,782 | 4,971 | at least 4 | 4.4B | 4.9B | **about 9.3B** |
| Every provable untracked note (1,367) | 4,248 | 10,183 | at least 9 | 10.5B | 10.0B | **about 20.6B** |

Batch counts are lower bounds, `ceil(transfers / 512)`. Each checkpoint must anchor at outputs already in the VOA, so
a real schedule follows the ancestry's dependency order and may need more batches; no such schedule is computed here.

These are **measurement-derived projections**, not measured aggregates: `transfers × 2.48M + outputs × 0.99M`, both
per-operation costs measured in SP1's executor (§11.2), with transfer and output counts from the mainnet index. They
are execution cycles, not proving costs. They leave out per-batch setup (about 15M, shared with whatever else the
batch proves), anchors at chunk boundaries (0.50M each) and header chains (3.7K per header). They take the per-transfer
verify cost from 1-input, 1-output transfers; mainnet transfers average 1.43 inputs and 2.40 outputs, and the extra
range-proof and kernel work that adds is **not measured** (§11.7), so the verify column is a lower bound. The insert
column already uses mainnet's real output counts. An earlier version of this entry estimated 10.8B and 4.5B because it
left out the inserts.

The first row is an upper bound on the transfers needed, because a history only needs to be checkpointed until the
remaining walk is at most 255. The second row is what `voa-coverage.mjs` reports; ingesting it lets every provable
untracked note burn from a nearby anchor instead of walking up to 255 transfers.

### 9.4 Provider balance-sheet model

The deterministic offline simulator
[`voa-provider-economics.mjs`](../tools/voa-provider-economics.mjs)
models provider inventory on both Bitcoin and Ethereum.

Assumptions:

- Initial inventory: 50,000 TAC on Ethereum, zero on Bitcoin.
- Each bridge receives 100 TAC on Bitcoin.
- Eligible receipts are immediately returned to Ethereum.
- No screening, fees or settlement delays in the baseline.
- Receipt classes follow the historical 3,922-note population.
- Equal note values in the baseline; unequal values tested separately.

| Bridges | BTC today | ETH today | BTC successor | ETH successor | Liquidity restored |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 10 | 93.83 | 49,906.17 | 60.94 | 49,939.06 | 32.89 |
| 100 | 938.30 | 49,061.70 | 609.38 | 49,390.62 | 328.91 |
| 500 | 4,691.48 | 45,308.52 | 3,046.91 | 46,953.09 | 1,644.57 |

All balances are in TAC. Bitcoin balances represent stranded
inventory under the model's immediate-rebalancing assumption.
The simulator conserves capital exactly in integer base units;
displayed values are rounded independently.

#### Unequal note-value sensitivity

The model assigns stranded notes a relative value weight
against bridgeable notes, normalized over the whole population.
This is a sensitivity assumption, not measured note values.

After 500 bridges:

| Relative stranded weight | Stranded today | Stranded successor | Liquidity restored |
| ---: | ---: | ---: | ---: |
| 1 | 4,691.48 | 3,046.91 | 1,644.57 |
| 2 | 8,578.09 | 5,571.10 | 3,006.99 |
| 5 | 17,055.99 | 11,077.12 | 5,978.87 |

#### Capital-constrained provider

With only 200 TAC initially available on Ethereum, 100 TAC
per bridge and otherwise identical baseline assumptions:

| Rule | Bridges completed | BTC balance | ETH balance |
| --- | ---: | ---: | ---: |
| Current | 11 | 103.21 | 96.79 |
| Successor | 17 | 103.60 | 96.40 |

The modeled successor increases settlement capacity by 54.5%
before Ethereum liquidity is exhausted. These are deterministic
expected-value outcomes, not guaranteed discrete-note outcomes.

#### Fees and recovery workload

At 500 completed bridges, illustrative fees of 25 and 100
basis points contribute 125 and 500 TAC respectively. They
increase total provider capital but do not alter the modeled
recovery difference between the two rules at equal volume.
These fee scenarios are not a reproduction of live bridge pricing.

The population-wide recovery workload for the 129 over-limit
candidates comprises 1,782 distinct transfers and 4,971 inserts:
at least seven checkpoints and four reflection batches under
the assumed budgets, with approximately 9.313 billion projected
execution cycles (72.19 million per candidate on average).

This workload is not attributable to the hypothetical provider
above. Actual costs depend on its inventory, shared ancestry,
proof generation, settlement fees and checkpoint scheduling.

#### Reproduction

```sh
node tools/voa-provider-economics.mjs
node --test tests/voa-provider-economics.test.mjs
```

Twelve regression tests cover population reconciliation, capital
conservation, rounding, fee accounting, liquidity exhaustion,
invalid parameters and unequal note-value sensitivity.

The model excludes pool-exit recovery, gas, Bitcoin fees,
confirmation delays and actual proving prices. It assumes
successful settlement and a functioning successor generation.
It neither splits real UTXOs nor predicts realized provider
returns.

### 9.5 Limitations

- **Not value-weighted.** Every share is a share of notes.
- **Kernels and range proofs are not re-verified by the indexer.** It classifies transactions and follows spends.
  Separate native regressions verify cryptography on selected authentic mainnet provenance and pool histories
  (Milestones 13 and 14). These regressions do not cryptographically validate the entire measured population.
- **The frontier hook is not measured.** The index does not record which spent notes were once tracked, so it
  cannot count histories that would stop at a tracked note. Shorter walks from that hook are not in these figures.
- **Not comparable with the bounty's count.** The bounty counted 230 of 4,546 unspent notes over the limit on
  2026-11-22. This run is later, uses a different snapshot, and separates over-limit histories (129) from
  histories that leave the graph (239).
- **An upstream observation, not part of this entry.** The reflection's live set holds 3,139 entries, of which 2,314
  match unspent notes. Of the rest, 780 were spent on Bitcoin at heights 949,098–956,635 by transactions the
  pre-launch seed does not contain, and 44 are not on the walked graph. None of this changes the counts above,
  which classify notes by what Bitcoin shows. The index also saw 74 TAC notes destroyed by plain spends and
  162 envelopes it could not decode.
- **Point in time.** The figures hold at height 978,544 and will drift as notes move.

### 9.6 For providers

**Today, without this entry.** A provider already has what it needs to sort what it holds. `lineageScreen` refuses, or
prices through `lineageBps`, a lock whose notes the proof cannot follow. `tools/fastbridge-lp-inventory.mjs` opens the
provider's own notes with its key (so it knows their amounts), asks the live trace about each, and splits them into
bridgeable, shielded-pool exit, pool or farm trade, arrived from Ethereum, too long, and other. Then
`tools/fastbridge-lp-bridge-home.mjs` brings home the bridgeable ones. This entry changes none of that, and nothing in
it brings home a note that cannot go home today.

**What VOA would add, under a successor generation.** The notes that tool classes `too long` split into two kinds: a
history that reaches the etch by transfers but is over the limit, which checkpoints would recover, and a history
that leaves the transfer graph, which they would not. `tools/voa-coverage.mjs --inventory` reads the inventory
tool's output file as it is, and reports the first kind for that provider:

```sh
node tools/voa-coverage.mjs --index tac-index.json --inventory "$TMPDIR/fastbridge-lp-inventory.json"
```

The `provider` section gives the candidate notes and the sum of their amounts as the inventory file holds them. It
also gives the reasons the other `too long` notes are not candidates, and the recovery workload: distinct transfers,
how much ancestry the notes share, VOA inserts from real output counts, lower bounds on checkpoints and batches, and
projected execution cycles (§11.2). It does not classify notes again: the inventory's `cls` stands, and a value that
tool does not write is refused. A generation-bound note, or one with a generation-bound transfer in its history, is
never a candidate.

The section is aggregate only: counts, sums and workload, with no outpoint from the inventory. The summed amount is
the operator's own figure and is sensitive, so the output should be kept private. The `--json` file is not anonymous
as a whole, because its population list still holds the index's public outpoints, as it always has. Candidates are
judged against the index's snapshot (its timestamp and attested height are in the section), not against live,
verified unspent inventory. The figures are projections for a successor generation, not something a provider can act
on today.

Run over every over-limit note in the index, it reproduces §9.3: 129 candidates whose histories sum to 47,265
transfers but share all but 1,782 of them (a 96% reduction), 4,971 inserts and about 9.3B projected execution cycles.

## 10. Risks, and what was not tested

0. **Self-audit before submission.** A first version of this crate took the canonical-block check as a caller
   predicate, took supply leaves as a caller slice, let any caller write entries labelled verified, applied
   checkpoint batches non-atomically, and admitted aliased witness indexes. Each was reproduced, fixed and
   pinned by a regression test (§8). A later review found that the indexer mirror advanced while planning a batch
   and could not be rolled back, so a failed batch would leave it ahead of the committed state (a liveness issue,
   not a soundness one); it now keeps an insertion-ordered log, rebuilds from it and is cloneable, so a batch is
   planned on a copy.
1. **No guest wiring.** §6 is a specification. No reflection ELF, digest or verifying key changes, and the stdin
   layout and assembler parity for the new sections are not exercised end to end.
2. **Execution cycles only, in an isolated guest.** §11 and Appendix A.4 measure isolated execution paths in SP1's executor; proof generation and
   verification are not measured, and the per-transfer cost of multi-input, multi-output transfers is not either.
3. **Coverage is measured in notes, not value.** §9 measures it on mainnet; the frontier hook's effect and the
   value of stranded notes stay unmeasured.
7. **Fixture size.** The generated cryptographic fixture is 357 KB (258 range proofs of 591 bytes, hex). It can be regenerated
   with the script; the range prover is randomized, so a regenerated fixture differs byte for byte and verifies
   just the same.
8. **CI scope.** `tools/run-js-suites.mjs` runs only suites that touch worker or relay code, so the JS parity test
   runs by hand, like the existing dapp-only provenance suites. The Rust crate is not a workspace member and has no
   CI job.
4. **Header chains.** A checkpoint near the etch needs a contiguous header chain to the batch anchor, tens of
   thousands of headers for TAC's earliest history (estimated from block heights). A one-time header accumulator
   would replace it with a log-size path; that is not part of this entry.
5. **The VOA grows without bound**, like the spent and burn sets. The frontier hook keeps the growth to the points
   where tracking breaks.
6. **Reliance on the existing verifier.** Soundness inherits `verify_provenance_leaves` and the parser invariant in
   §4.1, which a test pins.

## 11. Execution cost, measured in SP1

Every figure in this section is an **SP1 execution cycle count**: the number of RISC-V instructions SP1's executor
runs, read from its report. No proof was generated or verified, so nothing here is a proving time, a proving cost
or a prover-network price. Projections built from these counts are labelled as projections.

### 11.1 Method and calibration

`provenance-voa/bench/` holds an isolated SP1 guest that links only this crate and `cxfer-core`, with the deployed
reflection guest's `sha2` and `k256` precompile patches, and a host that feeds it the authentic 258-transfer
fixture (§8). Cycle-tracker markers split each run into phases. Toolchain, ELF hash and commands are in the bench
README; raw output is `bench/results-2026-12-03.jsonl`.

To check the setup, the host re-ran the pinned reflection ELF on upstream's own fixtures
(`tests/gen-reflection-burn-deposit-chain.mjs`) through the shared `reflect-stdin` writer:

| Transfers | Reproduced | `ops/DESIGN-burndep-live-tracer.md` | Digest |
| ---: | ---: | ---: | --- |
| 1 | 27,569,116 | 27.6M | matches the JS assembler |
| 16 | 64,695,999 | 64.7M | matches |
| 64 | 183,735,841 | 183.8M | matches |
| 256 | 665,102,922 | 665.2M | matches |

### 11.2 Per-operation costs

| Operation | Cycles | How measured |
| --- | ---: | --- |
| Verify one transfer, today's `verify_provenance_leaves` | 2.44M | slope, 16 → 256 transfers |
| Verify one transfer through `accept_burn_anchored` (also reads its outputs) | 2.48M | slope, 16 → 256 |
| Insert one VOA entry (`fold_verified`) | 0.99M | 252.3M / 256 inserts |
| Verify one anchor (VOA membership + consumed non-membership) | 0.50M | direct |
| Verify the etch `C_0` (one range proof, inclusion, witness commitment) | 2.34M | warm |
| One header in the chain to the anchor | 3.7K | 952K / 257 headers |
| One-time setup per execution (BP+ generator table, NUMS `H`) | 15.1M | cold minus warm, same input |

The fixture's transfers have one input and one output. The setup is paid once by whichever verification runs
first in an execution, so in a batch it is shared by every burn and checkpoint the batch proves. It is most of the
"25M fixed" in §1.

### 11.3 Scenarios

The bench repeats some work to split it: a full-DAG run verifies the walk twice (today's `verify_provenance_leaves`,
then `accept_burn_anchored`), and a checkpoint run verifies and folds once for the per-phase split and once more
through `apply_checkpoints`. So the executor's raw total for a run is not the cost of the operation. The
**phase-derived execution cost** sums only the phases one production pass would run: parse + header chain + etch
(if any) + one verification (`verify_provenance_leaves` for the full DAG, `accept_burn_anchored` for a burn,
`apply_checkpoints` for a checkpoint batch, which includes its inserts). Every figure in this section other than the
raw column is phase-derived. Each run is a separate execution, and the setup (§11.2) is paid by whichever phase does
crypto first. In every row but one, that phase is counted, so the figure includes the setup. The exception is the
anchored 128-transfer checkpoint: it has no etch, so its uncounted per-phase split pays the setup and the counted
`apply_checkpoints` runs warm.

| Scenario | Phase-derived cycles | Raw executor total | Witness bytes |
| --- | ---: | ---: | ---: |
| Full DAG from `C_0`, 1 transfer | 19.5M | 21.9M | 2,666 |
| Full DAG from `C_0`, 16 / 64 / 128 transfers | 56.1M / 173.5M / 330.2M | 95.7M / 331.7M / 647.0M | 23,186 / 88,850 / 176,402 |
| Full DAG from `C_0`, 256 transfers | **644.1M** | 1,278.5M | **351,506** |
| Anchored burn, 1 / 16 / 64 transfers | 18.1M / 55.2M / 174.1M | 18.6M / 55.8M / 174.7M | 3,769 / 24,289 / 89,953 |
| Anchored burn, 2 transfers (the burn after checkpointing) | **20.5M** | 21.1M | **5,137** |
| Anchored burn, 128 / 256 transfers | 333.0M / 651.5M | 333.8M / 652.5M | 177,505 / 352,609 |
| Checkpoint from `C_0`, 64 / 128 / 256 transfers | 239.2M / 461.9M / 907.4M | 523.5M / 1,031.1M / 2,046.6M | 227,286 / 453,142 / 904,854 |
| Checkpoint anchored at a prior chunk, 128 transfers | 445.1M warm (459.8M cold) | 1,029.3M | 454,141 |
| One batch, two checkpoints (200 + 56) | 907.3M | 2,046.4M | 907,170 |
| One batch, four checkpoints (4 × 64, three anchored at the chunk before) | 907.7M | 2,047.2M | 911,802 |

The anchored-burn raw totals exceed the phase-derived ones only by a separate anchor check made for the split
(0.50M) and by committing public values.

**What anchoring buys.** After a history is checkpointed, burning a note two transfers past the last anchor costs
20.5M cycles and 5,137 witness bytes. Walking the same kind of note 256 transfers from `C_0` costs 644.1M cycles and
351,506 bytes: **31.4× fewer execution cycles (phase-derived) and 68.4× fewer witness bytes**. Both runs include the one-time setup;
without it the cycle ratio is about 115×. The comparison **excludes the initial checkpoint cost**, which is paid
once per history (907.4M for these 256 transfers) and is what §11.5 weighs. A transfer costs the same to verify on
either path, so all of the saving comes from walking fewer transfers.

### 11.4 Mainnet catch-up

§9.3 gives the projection: about **20.6B** cycles for every provable untracked note and **9.3B** for the over-limit
notes alone, from `transfers × 2.48M + outputs × 0.99M`. These are measurement-derived projections, not a measured
aggregate. Inserts are about half of it.

### 11.5 Break-even, pressure-tested

The comparison is the same burn on both paths. A bridge burn-deposit burns the output of the holder's move transfer
(the page's 256 is 255 transfers of history plus the move), so both paths verify that move. Today the burn walks the
source note's whole history and the move: the etch plus `h + 1` transfers. With the VOA, once the source note's
history is ingested the note itself is a VOA entry, so the burn is one anchor (the source note) plus the move.

For the 1,238 notes bridgeable today, the histories sum to 88,676 transfers over 3,738 distinct ones (a 23.7×
overlap). Burning each once today projects to about 223B cycles. Ingesting their union projects to 18.4B, after which
each burn is about 3.0M. With the average note (72.6 transfers including the move), the up-front ingest pays for
itself after about 104 burns.

`tools/voa-breakeven.mjs` (offline, over the index) tests that figure against the actual ancestry graph. It burns
the notes one at a time, each at most once, in several orders, and records two crossings: the **first** burn at
which today's cumulative cost reaches the VOA strategy's, and the **sustained** crossing, the first burn from which
it stays at or above it for every later burn. Its output is `bench/breakeven-2026-12-03.jsonl`.

Eager ingests everything first. Lazy ingests, at each burn, only the transfers no earlier burn ingested, anchored
where they meet ingested ones.

| Burn order | Eager, first = sustained | Lazy, first | Lazy, sustained |
| --- | ---: | ---: | ---: |
| Random (25 orders: min / median / max) | 94 / 105 / 127 | 9 / 18 / 22 | 9 / 19 / 23 |
| Deepest history first | 34 | 5 | 5 |
| Newest first | 94 | 14 | 14 |
| Oldest first | 191 | 12 | 12 |
| Shallowest history first (eager's worst case) | 320 | 4 | 4 |

These assume checkpoints ride batches that are proven anyway. For eager, every burn after the ingest saves cost, so
the first crossing is also the sustained one. Lazy can cross and fall back, because a burn that reaches new history
pays for ingesting it: in the random orders it crossed once in the median and up to five times.

**Setup assumptions.** Giving each eager catch-up batch its own proof (setup plus etch) moves eager by at most 2
burns. Making every burn its own proof adds the same setup to both sides and moves neither. Lazy is sensitive to the
first of these. If each lazy checkpoint is its own proof, the random median moves to 22 first and 22 sustained, and
shallowest-first to 26 first and **35 sustained**, after three sign changes. Lazy's total for all 1,238 burns rises
from about 22.5–23.0B to 34.2–41.8B, against eager's 22.2B.

**Unmeasured multi-output overhead.** If multi-output transfers cost 1.5× or 2× the measured per-transfer verify
(§11.7), the eager random median falls to 86 or 78. The lazy sustained median falls to 12 or 8.

So the 104-burn figure holds as a median (105 over random orders). Under adversarial orders eager ranges from 34 to
320 burns (3% to 26% of the notes), and lazy's sustained crossing stays at or below 35 in every case tested.
Burning all 1,238 once projects to about 22.1B with eager against about 223B today. For the 129 over-limit notes
there is no break-even to compute: today they cannot be burned at any cost.

### 11.6 The batch budget is an estimate, not a bound

`DEFAULT_BATCH_HOP_BUDGET = 512` counts transfers. It does not count inputs, outputs or bytes, so it does not bound
cycles by itself. At mainnet's average shape, 512 transfers project to about 2.5B cycles. What does bound a batch:
at most 8 checkpoints of at most 256 transfers, at most 64 anchors each (0.50M apiece), a header chain of at most
65,536 headers (about 0.24B), and at most 8 MB per checkpoint blob. A transfer the DAG parser accepts has 1, 2, 4 or
8 outputs (`parse_cxfer_envelope_full` in `cxfer-core/src/bitcoin.rs`), so a hop adds at most 8 inserts (7.9M);
inputs are not capped by the format, and the verify cost of a multi-output transfer is not measured. A checkpoint is the prover's own choice, and an invalid one means no
proof, so it cannot change the VOA. It can still spend shared resources: a batch carrying costly checkpoints uses
proving capacity, open-batch witness bandwidth and request budget that other work shares. How a successor meters and
admits checkpoints is an integration question this entry does not settle. If it wants a hard cycle bound, it should
budget by outputs and bytes as well as transfers.

### 11.7 What is not measured

- **Proof generation and verification.** Execution cycles are the input to proving cost, not the cost.
- **Multi-input, multi-output transfers.** The fixture is 1-in, 1-out. Mainnet averages 1.43 inputs and 2.40
  outputs per transfer, and 441 of the 4,248 catch-up transfers have 8 outputs. Their larger range proofs and kernel
  sums cost more per transfer; how much is not measured. Inserts are counted from real outputs.
- **Real header chains.** Mined headers here have easy bits; real ones cost the same to hash, but a chain reaching
  back to TAC's earliest history is far longer than the fixture's.
- **A Keccak precompile.** The deployed guest computes Keccak in software, which is most of the insert cost. A
  successor could adopt SP1's Keccak patch; the saving is not measured.

### 11.8 Integration run and its trust boundary

`voa-bench-host integration` runs the successor flow in the zkVM with the real verifiers: checkpoint batch A
(1–200 from `C_0`), a corrupted batch, a batch from a forged prior state, a burn before its checkpoint, batch B
(201–256 from A's output), the anchored burn of transfer 258, a consumed anchor and a stale consumed root.

The guest verifies the header chain, the etch, every transfer and anchor, and every insert. It does **not**
authenticate three inputs: the prior VOA state, the consumed-outpoint root and the header chain's tip. It commits
them as public values, and the verifier compares them with what it trusts. Here the host plays that verifier; a
successor reflection guest would bind the same three through its chained digest and the relay-attested anchor.
Results:

| Check | Result |
| --- | --- |
| Batch A: committed prior is genesis, consumed root current, anchor the expected tip | Pass |
| Batch A and B: committed state equals the indexer mirror | Pass |
| Batch B: committed prior equals batch A's committed output | Pass |
| Corrupted batch: the guest refuses, so no proof and no state change | Pass |
| Forged prior state: the guest executes, but its committed prior differs from A's output, so the verifier refuses | Pass |
| Burn before its checkpoint: refused | Pass |
| Anchored burn: accepted; commits B's root, the current consumed root and the expected tip | Pass |
| Consumed anchor: the indexer cannot build it; a stale witness against the current root is refused in the guest | Pass |
| Stale consumed root presented: executes, but the committed root differs from the current one, so the verifier refuses | Pass |
| Generation carry-over (`rebase`, a no-op on `(root, count)`) | Pass, on the host only |

Corruption of the hop cryptography itself (commitments, signatures, transactions, witnesses, headers) is covered by
the native tests in §8, which run the same verifiers; it is not repeated in the zkVM.

The bench's public values are enough to check the state chain, not to wire a burn. A production integration must
also bind, through the reflection digest and the fold it drives:
- **the asset**, so a lineage proven for one asset cannot be credited to another;
- **the burned outpoint**, and through it the burn's ν and destination, so a verified history cannot be credited to
  a different burn;
- **the operation domain**: which operation (burn-deposit or checkpoint), which network and which generation, so a
  result from one context cannot be replayed in another.

The bench guest checks the asset internally (the etch and every envelope must match it) but does not commit it, the
burned outpoint or a domain. No proof was generated or verified here: "verifier" above means the host comparing
public values, not cryptographic proof verification.

### 11.9 A possible optimization, not adopted

The rule stays: every output of every verified transfer enters the VOA, so any later burn or checkpoint can anchor
anywhere in an ingested history. A successor could insert only the outputs a later burn or checkpoint will anchor at
(the unspent notes and the chunk boundaries), which would cut most of the 0.99M-per-output insert cost, about half
of the catch-up. It would make the indexer's choice of entries part of what later burns depend on, and it is not
implemented or measured here.

## Credits

The construction of the authentic transfers follows `tests/gen-reflection-burn-deposit-chain.mjs`; the per-hop cost
figures are from `ops/DESIGN-burndep-live-tracer.md`; the snapshot gap behind most long histories was reported and
traced in [issue #61](https://github.com/z0r0z/tacit/issues/61). [#112](https://github.com/z0r0z/tacit/pull/112) first
proposed an outpoint-keyed anchor accumulator, and this entry's VOA is a corrected form of that idea (§7).

## Appendix A: pool exits, value-blind Phase 5 research

Per-note provenance cannot pass through the shielded pool, because unlinking spends from shields is the pool's
purpose. An exit can only be admitted on pool-wide facts. The proposed rule needs no openings:

1. **Mirror the pool.** The reflection keeps the pool's Poseidon note tree, its nullifier IMT and its 144-root
   anchor window.
2. **Shields.** Verify the boundary (cross-curve sigma and BP+; `btc-pool-zk-core::boundary` already builds on the
   SP1-patched BN254 crate) and the kernel against the inputs' commitments. Each input must be a live note or carry
   a VOA anchor; that is public data, with no amounts. If any shield's inputs cannot be shown, flip a per-asset
   `pool_backed = false` latch, after which exits of that asset are refused (fail closed).
3. **Spends.** Verify each `0x6D` / `0x6E` proof against a root in the window, check nullifier freshness, and append
   the outputs. An exit's `C_secp` at `(carrier_txid, exit_vout)` becomes a live note and a VOA entry.

**Blockers.** A1 uses the repository's pinned Halo2-KZG verifier natively, but no such verifier is linked into the
SP1 reflection guest. `btc-pool-zk-core`'s in-guest verifier is Groth16 for the same circuit; moving the pool to
that relation would require a new generation and a circuit ceremony (`ceremony-phase2/`). A0 found no structural
backing boundary in the observed pool history under its assumptions, but did not cryptographically verify it.
Most critically, A1's per-carrier proofs do not establish that the fold saw *every* accepted pool envelope in a
canonical block. A2 (A.3) closes that gap in native research code and is Track B's pool transition; no guest links
it yet.

### A.1 A0: structural backing survey

[`tools/voa-pool-backing.mjs`](../tools/voa-pool-backing.mjs) is a read-only measurement tool. It cuts the pool replay
at the first status height read, follows the accepted shield and spend feeds, classifies each shield input through
the TAC transfer index and public producers, and checks observable feed completeness. It runs both a strict mode
that leaves `tracked-now` inputs unresolved and a candidate mode that treats the current reflection dump as
possible evidence; the current dump is not the historical tracked set at each shield. The tool prints aggregates,
not holder addresses or outpoints.

| A0 run result | Count or status |
| --- | ---: |
| Cut height | 978,728 |
| Accepted pool transactions | 389 |
| Shields / spends | 207 / 182 |
| Exits (subset of spends) | 158 |
| Structurally provable shield inputs | 198 |
| Shield inputs requiring provenance checkpoints | 9 |
| Inputs depending on previously accepted pool exits | 22 |
| Invalid / unknown inputs | 0 / 0 |
| Blocking completeness failures in the tool's checks | 0 |
| Backing boundary under the stated assumptions | None found |
| Replay lag at the run's cut | 2 blocks |

The 22 prior-exit dependencies are a lineage relationship, not an additional disjoint input class. The result is
conditional on the replay's acceptance decisions, the feeds and explorers being complete and consistent at the
cut, the index's TAC-only scope, and the tool's funding-input and historical-tracking assumptions
([`ASSUMPTIONS`](../tools/voa-pool-backing.mjs)). A two-block replay lag is reported separately from the zero
blocking failures; neither figure proves whole-chain completeness. The survey does **not** re-verify Halo2 proofs,
kernel signatures, range proofs or historical reflection state. It measures no recoverable TAC amount. “No backing
boundary” means only that this structural scan did not find one under those assumptions, not that pool exits are
cryptographically recoverable now.

### A.2 A1: native pool-fold spike

[`btc-pool-fold`](../contracts/sp1/confidential/btc-pool-fold/) exercises the proposed value-blind state transition
without changing a live guest, verifier key or contract. Its root-only [`PoolFoldState`](../contracts/sp1/confidential/btc-pool-fold/src/fold.rs)
contains the VOA, the shared consumed-outpoint IMT, a pool nullifier IMT, the note-tree frontier and rolling
anchor roots, plus the last canonical envelope position and carrier output claims. Its `digest()` is keccak over a
canonical encoding of every one of those fields, with explicit lengths and presence flags
([`PoolFoldState::encode`](../contracts/sp1/confidential/btc-pool-fold/src/fold.rs)). `validate()` refuses a
structurally impossible state before any envelope is read, and `resume()` accepts a prior state only if it is well
formed and matches the attested digest. The tests show what that prevents: a nullifier set rolled back at a batch
boundary would otherwise let a spent note exit twice. It is still a research commitment, not a production state
digest; the successor commits A2's state instead (§6.1).

- **Canonical carrier.** A proof-of-work header chain ends at the relay anchor. A transaction is proven at its
  block height and index by a txid Merkle path and a BIP141 witness commitment, which binds its Taproot envelope
  ([`chain.rs`](../contracts/sp1/confidential/btc-pool-fold/src/chain.rs)).
- **Shield.** Each asset input is the carrier's exact Bitcoin input outpoint, an unconsumed VOA member whose
  authenticated commitment matches the witness. The fold inserts that outpoint into the same consumed set the
  fast lane checks. The BIP340 kernel binds the input-commitment sum to the pool commitment; the boundary proof
  and pinned Halo2-KZG proof bind that value to new private notes. Their leaves enter the note tree
  ([`fold_shield`](../contracts/sp1/confidential/btc-pool-fold/src/fold.rs)).
- **Spend and exit.** A spend proof uses the fold's root at its stated height, which must lie in the 144-block
  window below the spending block (`h_anchor < height` and `h_anchor >= height - 144`, written without arithmetic
  that can wrap); the root lookup itself refuses the spending block and anything above it. Each nullifier is
  inserted once. The exit boundary and destination script hash bind its commitment and exact
  carrier output. Only then does the exit enter the VOA; output claims cannot be reused in that carrier
  ([`fold_spend`](../contracts/sp1/confidential/btc-pool-fold/src/fold.rs)).
- **Ordering and rollback.** Envelopes advance by `(height, transaction index, input index)`. Provenance
  checkpoints can interleave after the notes they anchor. [`apply_batch`](../contracts/sp1/confidential/btc-pool-fold/src/fold.rs)
  works on a copy and commits only if every operation succeeds. No amount, blinding or note secret is a fold input.

The native fixture and tests cover a real long-history checkpoint feeding a shield, shield and spend proofs,
replay-root agreement after each step, cross-lane consumption, nullifier uniqueness, exact outpoint and destination
binding, canonical ordering, malformed envelopes and rollback. Generated parity vectors
([`gen-a1-parity.mjs`](../tests/gen-a1-parity.mjs)) add real envelopes for bind/want/exit spends, cross-asset
shields and spends and multi-envelope carriers, each with the canonical replay's recorded decision, and the tests
check header-chain anchor substitution against them. Overflowing, future, same-block and boundary anchor heights
are regression-tested (43 tests in total;
[`tests/fold.rs`](../contracts/sp1/confidential/btc-pool-fold/tests/fold.rs),
[`tests/units.rs`](../contracts/sp1/confidential/btc-pool-fold/tests/units.rs)). The verifier artifacts are
SHA-256 pinned in the spike. This is native execution of the proof checks, **not** a successor SP1 execution,
proof-generation benchmark, or deployed recovery path. Its carrier witnesses rely on the relay-anchored header tip
and base height, and it cannot see an omitted envelope; the successor uses A2 instead.

### A.3 A2: the fold driven by complete blocks

[`completeness_carrier_proofs_cannot_see_a_left_out_envelope`](../contracts/sp1/confidential/btc-pool-fold/tests/fold.rs)
stays in A1 as a deliberately passing test of an unsafe omission: a prover that leaves `X1` out can have A1 fold the
conflicting `X1alt` the replay refused. [`btc-pool-scan`](../contracts/sp1/confidential/btc-pool-scan/) removes the
prover's choice.

- **Every envelope.** A batch supplies every transaction of every block from the state's next height, contiguously.
  The scan checks the txid Merkle root against the relay-anchored header, coinbase first and only, and the BIP141
  witness commitment (as `reflect.rs` does), then derives each block's pool envelopes itself with the canonical
  carrier rule (`carrierPoolEnvelopes`): shield on vin 0 read alone, aggregate only on vin > 0, the vin-0 Tacit op.
- **Every decision forced.** Each envelope gets the replay's decision (`acceptShield` / `acceptSpend`, same order of
  checks). A decision that depends on state is fixed by a witness whose both outcomes are provable: VOA membership
  (which also authenticates the input's asset and commitment) or absence, consumed-set membership or a fresh
  insert, a nullifier spent or fresh. A witness that does not verify aborts the batch; it never becomes a decision.
- **Acceptance and backing are separate.** Acceptance keeps the tree, nullifiers and exits in step with the live
  pool. Backing is per asset: an accepted shield with an authenticated input that is not eligible (a note the fast
  lane already consumed, or an exit recorded while the asset was unbacked) trips that asset's latch. Afterwards its
  exits go to an unbacked-exit set and are never credited to the VOA. Only such an authenticated acceptance moves
  the latch, so a prover can neither set it nor avoid it. The latch set, both sets and all pool state are committed
  in `ScanState::digest()`, and `resume()` refuses any other state.
- **Fail closed.** Under the historical rule, a shield input the reflection knows nothing about makes acceptance
  undecidable (the live resolver may accept it): unless an input-independent check already refuses the shield, the
  scan halts.
- **Aggregates as the replay decides them.** Aggregates are parsed canonically (`parseAggregate`: wrap PLONK or
  Groth16, n ≥ 1, proof length 1–4096, nothing trailing). Before any envelope of a carrier, its proofless spends are
  refused, and replay continues, unless the carrier holds exactly one canonical aggregate whose n matches and whose
  covered spends' publics are derivable (`aggregateFor`). Such a potentially valid aggregate can only be decided by
  verifying its wrapped proof, which A2 cannot do, so under the historical rule the batch halts and nothing of it is
  kept.

**Successor rule.** From an activation height fixed at genesis and committed in the state, shield acceptance *is*
reflection eligibility: every input must be a VOA note of the shield's asset that is fresh in the consumed set
shared with the fast lane. Unknown inputs, unbacked exits and fast-lane-consumed notes are refused, so no shield is
undecidable and none can trip a latch; fresh-set claims are verified whatever the outcome. Below the activation
height the historical rule, its decisions and its latches are unchanged. This is a pool-protocol rule: it is sound
only if the pool's own validators adopt it at the same height (a new pool generation or a coordinated activation),
and nothing here changes the live pool. From the same height a potentially valid aggregate and its covered spends
are refused instead of halting the scan; that too is sound only if the successor pool refuses aggregate-covered
spends from the same height, and it disables aggregates there until a wrap verifier exists.

**Aggregate statement.** An aggregate (`0x6E`) commits SHA-256(`tacit-btc-pool-agg-v1` ‖ BLAKE2b-512 of the pinned
spend key ‖ n ‖ the twelve publics of each covered spend, in carrier input order). `aggregate_statement` recomputes it
from publics the scan derives; the fixture [`a2_agg_statement.json`](../contracts/sp1/confidential/fixtures/a2_agg_statement.json)
holds eight real proofs, and the btc-pool-agg host, the canonical JavaScript and A2 agree on the statement for
n = 1, 2, 4, 8 and 16. Order, n, each of the twelve publics and the spend key all change it, and the publics match
the spends' own envelopes (four of the eight carriers are stored in the A1 fixtures). The statement does not
contain the aggregate program's key or the wrap: a verifier must pin both, as the relay does through `pin.agg`.
The repository's `dapp/btc-pool/pin.json` pins no aggregate key, so the in-tree indexer has no aggregate verifier
and halts at the first carrier whose aggregate it would have to check, where A2 halts too. Checking a wrapped proof
inside a guest would mean running `sp1-verifier` (PLONK or Groth16) there; that cost is not measured.

The [tests](../contracts/sp1/confidential/btc-pool-scan/tests/) (25) cover the real history from complete blocks,
omitted and substituted envelopes, incomplete or altered blocks, forged backing failures, the fast-lane latch,
per-asset latches, unknown-input halts, canonical aggregate syntax and refusals with continued replay, atomic halts
on unresolved aggregates, parity with every replay world, state substitution across batches, the relay-anchored
header chain, the successor rules from their activation height and the statement binding. Track B's tests drive
the same scan through the successor `cycle()` (§6.1).

### A.4 Validation and execution cost

Passing tests after the Phase 6 remediation (A1, A2, Track B and economics validated locally on macOS; A0 includes
the replay-rollback regression added with this revision):

| Research suite | Passing tests |
| --- | ---: |
| A0 structural backing | 30 |
| A1 native pool fold | 43 |
| A2 authenticated block scan | 25 |
| Track B successor migration | 20 |
| Track D provider economics | 12 |
| Total | 130 |

The mutation results below were measured on the Phase 5 revision and do not validate the Phase 6 changes. The runner's table
has since been updated for Phase 6: eight stale definitions retargeted, G17a superseded (P0.2 removed its guard) and
19 mutants added, 96 in all with four controls. Phase 6 results are to be reported on their own, never merged with
the Phase 5 score.

The initial Phase 5 mutation campaign detected 71 of 78 mutations.
Five additional adversarial tests addressed surviving guards
for coinbase structure, authenticated VOA absence, spent
nullifier membership, unset predecessor handoff and Bitcoin
network digest separation.

The consolidated campaign produced:

| Family | Detected | Tested |
| --- | ---: | ---: |
| A1 | 38 | 38 |
| A2 | 22 | 24 |
| Track B | 16 | 16 |
| Total | 76 | 78 |

All four controls passed, with no execution or compilation
errors. The raw detection rate is 97.44%.

G17 and G17a survive individually because the remaining
aggregate guard preserves the fail-closed outcome in the
tested case. A targeted double-removal experiment was
reported to fail the aggregate regression test. Their
diagnostic timing and halt position can differ. This
classification requires independent review; the raw result
remains 76/78, not 100% security coverage.

#### Aggregate guest execution

The committed btc-pool-agg ELF (unchanged in Phase 6) was
executed locally using real Halo2 proof fixtures. All five executions returned
exit code zero and matched the expected aggregate statement.

| Proofs | Cycles | Cycles/proof | Seconds | Peak RSS (GiB) |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 16,455,253 | 16,455,253 | 7.7 | 7.45 |
| 2 | 18,534,731 | 9,267,365 | 8.1 | 7.49 |
| 4 | 22,789,940 | 5,697,485 | 8.4 | 7.51 |
| 8 | 31,067,357 | 3,883,419 | 8.8 | 7.59 |
| 16 | 46,664,658 | 2,916,541 | 9.1 | 7.75 |

Guest ELF SHA-256:

`5de5d5e04891329cf43531edfee497c3840241196eea411956aa36aff4f4c717`

The least-squares fit over these five cases is:

`cycles = 14,615,561 + 2,014,004 * n`

At n=16, batching reduces execution cycles by 82.3%
relative to sixteen independent single-proof executions.
This is a measured guest execution comparison, not a
proof-generation benchmark or an end-to-end reflection cost.

#### Reproduction

From the repository root:

```sh
tools/phase5/validate.sh tests
node --test tests/voa-pool-backing.test.mjs
node --test tests/voa-provider-economics.test.mjs
tools/phase5/validate.sh mutation
tools/phase5/validate.sh sp1-check
tools/phase5/validate.sh sp1-measure 1 2 4 8 16
```

The mutation runner uses fingerprinted disposable inputs,
preserves earlier results and stops on unsuccessful controls.
The measurement runner excludes unsuccessful executions and
statement mismatches from its fitted cost model.

Raw operator-produced validation evidence was preserved
locally with SHA-256 checksums. Independent reproduction
of the final research revision remains outstanding.

**Limitations.** Nothing in A0, A1, A2 or Track B is linked into a guest, deployed or proven. The pool's Halo2-KZG
proofs are verified natively in the research code and inside the separate aggregate guest; verification of wrapped
aggregate proofs inside the successor reflection is unimplemented and unmeasured. Under the historical rule an
unknown shield input or a well-formed aggregate halts the scan, which an attacker can trigger cheaply; the successor
rules remove that, but only for a pool that adopts them at the same height. The successor's new tip must still be
relay-checked by the contract, its pool start height is a migration input, and the fast lane's block scan is not
modelled. No pool exit is recoverable through the current reflection.

Appendix B (Phase 7) supersedes the Track B successor model for its pool start (now pinned by network), its tip
handling (one ancestry per cycle, settled only against the relay tip) and its aggregate rule (halt at every height).

## Appendix B: V2 moving-frontier successor, Phase 7 research

Status: two research stages, neither deployed.

- **Phase 7 baseline.** Native research code with tests at `d0bb90d56c062f73e25d113752be6678e80f88a9` (branch
  `phase7-v2-research`, from the Phase 6 revision `21bbdf5b`). B.1–B.5 describe this baseline; B.5's test counts are
  Phase 7's.
- **Milestone 12, validated.** The pinned-ELF research adapter at `930b0412d` (branch `research/voa-pinned-reflection`)
  passed operator-executed WSL acceptance. B.6 records its measured executions, B.8 describes it with the latest
  acceptance results, and B.9 gives its reproduction.

Nothing here is linked into a guest, deployed or proven. Milestone 12 runs the pinned reflection ELF in SP1 execute mode
only, and its receipts are trusted executor reports, not proofs. `reflect.rs`, every committed ELF, `elf-vkey-pin.json`,
every verifying key and every contract are unchanged. Successor activation and public recovery authorization are
disabled.

### B.1 Architecture

A V2 state is the legacy `ScanReflection` (struct and `digest()` unchanged), a `PoolStateV2` (A2's pool state
without a consumed-set copy), a permanent typed etch base and the generation context. Two cursors are committed
separately: the live reflection height `L` (`ScanReflection::height`) and the historical pool cursor `P`
(`PoolStateV2::processed`), with `P <= L` enforced. One cycle moves `L` to the candidate tip `T` and `P` to `P + k`,
`k >= 0`, never past `T`.

- **Digests.** New domains `tacit-reflection-voa-v2`, `tacit-pool-scan-state-v2` and `tacit-etch-base-v2`. The legacy
  reflection genesis digest, the A2 `ScanState` digest and the V1 successor digest are pinned by tests.
- **One consumed accumulator.** The consumed-outpoint set lives only in `ScanReflection`. A2 borrows it per block and
  its inserts are written straight back; the live reflection is checked not to touch it.
- **Shared ancestry.** One header chain per cycle ends at `T` and passes through the committed tip. `T = L +
  live_count` and the low height `T - (n - 1)` use checked `u32` arithmetic. Each segment's chain and every junction
  are verified before any root is derived. Bounds: at most 2 segments, 131,072 headers and 10,485,760 header bytes
  (provisional research limits, not measured capacity), and at most 2,016 live blocks (a proposed guest bound).
- **Cycle order.** Ethereum consumes are folded first (`ScanReflection::fold_consumed`) up to the assumed on-chain
  count. Blocks then run in height order: historical-only blocks go to A2; each overlapping block is verified,
  checked to spend no outpoint twice (input lists compared when both transaction parsers succeed, one-parser
  fallback otherwise), reflected, then scanned by A2; live-only blocks are verified and reflected.
- **Checkpoints.** A checkpoint applied before A2 scans block `h` sees roots only through `h - 1`, over the linked
  chain and across segment junctions. A trailing checkpoint is refused.
- **Fail closed.** A2's opt-in `HaltAlways` policy halts on an undecidable aggregate and on a shield with an input
  outside the reflection's knowledge, at every height. The transition is a pure function of its prior; a failed cycle
  changes nothing. Live-only cycles keep advancing through a historical stall.
- **Initialization.** Pending only: the legacy handoff (drain check, `rebase`, rebase anchor) is reused unchanged; the
  pool start is pinned by network (mainnet 969,026, signet 323,699, from `worker-relay/render.yaml`
  `BTC_POOL_START_HEIGHT`); the etch asset is the guests' TAC constant; the etch block must lie in the initialization
  ancestry and its height is derived from its header position. A pending state has no settlement.
- **Settlement.** Recomputes the post-transition digest, binds the prior digest (or the legacy rebase anchor on the
  first cycle) and requires the candidate tip to equal the assumed relay tip. Settled records are constructible only
  by settlement.
- **Persistence.** A persisted state is plain data. `reconstruct` re-authenticates the etch with `BaseLeaves::from_etch`
  against a chain ending at the settled tip, requires each of the four committed etch fields to match, and then
  requires digest equality.
- **Recovery precheck.** `research_recovery_precheck` runs preliminary membership and freshness checks only: the
  state's digest equals the supplied attested digest, which comes through an assumed authentication boundary (relay
  and Ethereum authentication are assumed); `P == L` with the modeled prefix resolved; the outpoint is a VOA member
  of the base asset; and it is proven absent from the shared consumed set. It does **not** establish that the
  outpoint is an accepted pool exit, or its Bitcoin spend status: in the tests, X2's exit passes although the
  transfer T already spent it. The precheck returns an inert record that nothing consumes; `authorize_recovery`
  always refuses.

### B.2 Implemented invariants

| Invariant | Enforcement |
| --- | --- |
| `P <= L <= T`, `k >= 0`, contiguous historical prefix from `P + 1` | `V2State::validate`, transition range checks, A2 contiguity |
| One consumed accumulator | `PoolStateV2` has no copy; per-block borrow and write-back; reflection may not change it |
| Supply base cannot be invented | `EtchBase` has no public constructor and carries the `BaseLeaves` from `from_etch`; `provenance-voa` is byte-identical to its baseline; compile-fail tests |
| Etch height authenticated | Derived from the etch block's header position; never a caller input |
| No future provenance evidence | Checkpoint roots end at the previous block |
| Lane order consistent with per-transaction reflection-then-A2 | Block-level reflection then A2, plus a refusal of any overlapping block that spends an outpoint twice. Input lists are compared when both transaction parsers succeed; if only one parses a transaction, its list is used alone (a one-parser fallback remains possible) |
| Undecidable events never classified | `HaltAlways` for aggregates and unknown shield inputs; successor activation refused in V2 |
| Pool start not caller-selected | Canonical start per network; every V2 state checked |
| No premature or forged settlement | Pending initialization has no settlement; settlement recomputes the digest and checks the assumed relay tip; settled records sealed |
| Persisted base re-authenticated | Field-by-field check after `from_etch`, then digest equality |
| Recovery disabled | `authorize_recovery` always refuses; the research precheck authorizes nothing and is not an eligibility decision |

### B.3 Security remediations

Each review finding was fixed in its own commit and is covered by adversarial tests.

| Review | Finding | Fix | Commit |
| --- | --- | --- | --- |
| 7.5 | Externally mutable initialization could substitute a trusted digest; settlement at `L` | Pending-only initialization, settlement removed at `L` | `9a6cd735` |
| 7.5 | Caller-selected pool start | Pinned by network | `9a6cd735` |
| 7.5 | Checkpoint roots not height-aware; unchecked segment arithmetic | `roots_through`, checked flattening | `9a6cd735` |
| 7.5 NO-GO | `BaseLeaves::from_committed_leaf` allowed an invented supply base | Removed; base sealed in `EtchBase` | `c965157d` |
| 7.5 NO-GO | Same-block checkpoint evidence could follow the dependent shield | Previous-block boundary | `ba1d1c4e` |
| 7.5 NO-GO | A2-before-reflection assumed commutative | Reflection-then-A2 restored; duplicate-spend guard | `6baea10f` |
| 7.5 NO-GO | Stand-ins could pass for authenticated state | Renamed `Assumed*` / `*Model`; `SettledV2` sealed | `6e2b2eca` |
| 7.6 | Undecidable shield backing could be classified after activation | `HaltAlways` covers unknown inputs; activation refused | `2fa11dce` |
| 7.6 | No safe reconstruction across process boundaries | `reconstruct` re-authenticates the etch | `7d5fda85` |
| 7.6 | Recovery freshness undefined | Research precheck (membership and freshness only); recovery stays disabled | `d0bb90d5` |

Earlier Phase 7 commits: `6a9c85ed` (state and digest), `cc6b8ad0` (review tests), `8c151cda` (ancestry and
initialization), `a99a7b5d` (unified transition).

### B.4 Historical evidence (observed 2026-12-05)

Collected read-only; aggregates only. Mainnet pool start 969,026 with an independently matched checkpoint hash. To
height 978,728: 207 shields, 182 spends, 753 notes, 292 nullifiers. All 287 identified note-producing blocks were
authenticated in full and 389 of 389 cached witnesses matched them. No aggregate envelope appeared in any decoded
non-coinbase transaction of those blocks. None of the 207 historical shield inputs intersects the 12-key consumed set
at height 978,941. The reflection digest reconstructed at 978,941 equals the pool's commitment on Ethereum at block
26,568,981, which is finalized.

This supports feasibility; it does not establish exhaustive coverage. Unselected blocks may hold aggregate
candidates, the zero-intersection result excludes only that one conflict class, and the counts rest on the replay
service's acceptance.

### B.5 Validation (Phase 7)

Historical Phase 7 counts, kept as recorded. The latest measured acceptance results (Milestone 12, at `930b0412d`) are
in B.8.

Run at `d0bb90d5` with the commands recorded for the Phase 6 baseline (`21bbdf5b`, 194 tests). Each test is counted
once. The Phase 6 suites' test files are unchanged since the baseline.

| Suite | Phase 6 baseline | Phase 7 | Result |
| --- | ---: | ---: | --- |
| A0 structural backing (JS) | 30 | 30 | pass |
| A1 native pool fold | 43 | 43 | pass |
| A2 authenticated block scan | 25 | 25 | pass |
| Track B successor harness | 20 | 20 | pass |
| Provider economics (JS) | 12 | 12 | pass |
| VOA, Rust | 44 | 44 | pass |
| VOA, JS parity | 6 | 6 | pass |
| Coverage inventory (JS) | 14 | 14 | pass |
| **Phase 6 baseline** | **194** | **194** | **pass** |
| V2 state, ancestry, initialization, reconstruction (`v2::tests`) | | 33 | pass |
| V2 transition, settlement, remediations, recovery (`transition::tests`) | | 26 | pass |
| Compile-fail boundaries (doc tests) | | 5 | pass |
| **Consolidated** | | **258** | **pass** |

The Track B row overlaps the successor crate's run (`cargo test` reports 73 unit, 6 integration and 5 doc tests); its
20 are counted once, in the baseline. The mutation campaign was not repeated and its earlier results do not
validate Phase 7. Milestone 12 added tests to the successor crate (82 unit, 6 integration and 6 compile-fail passed,
4 ignored; B.8); this table is not updated with them.

### B.6 Resource costs

**Measured: pinned reflection ELF execution (Milestone 12).** The operator ran the committed
`elf/reflection-prover` (SHA-256 `55b5ccff…2c5b`) in SP1 execute mode on WSL, once per block, over the research
fixtures of B.8. All seven executions succeeded:

| Scenario | Block | Content | Instructions |
| --- | --- | --- | ---: |
| Live-only | 900,265, 900,266, 900,267 | coinbase only | 4,879,536 each |
| State-change | 900,262 | X2 (overlapping A2) | 5,061,181 |
| State-change | 900,263 | T (overlapping A2) | 5,007,699 |
| State-change | 900,264 | S3 shield (overlapping A2) | 5,080,340 |
| State-change | 900,265 | live spend of N1 and N2 | 6,073,274 |

These are executor instruction counts for single-block reflection inputs on synthetic blocks. They are not proving
costs, not mainnet block costs, and not V2 transition costs.

**Not measured:** the V2 transition, reconstruction and recovery precheck run natively and have not been executed in
SP1. The measured costs in §11 and in A.4 (aggregate guest) apply only to those components. The 490,895,259 bytes of
authenticated blocks in B.4 is evidence volume, not a V2 cost.

**Estimated:** catch-up over `[969,026, 978,941]` is about 9,916 headers, one segment, inside the provisional bounds.
The per-cycle bounds, the 65,536-block historical cap and the 65,536-header checkpoint window are provisional
research limits. Cycle costs and cadence remain estimates until a V2 guest is measured.

### B.7 Assumptions and limitations

- **Synthetic fixtures, not mainnet V2 execution.** The pinned-ELF executions of B.8 run on the A2 harness history
  and synthetic blocks, not on mainnet V2 blocks.
- **Trusted execution receipts, not SP1 proofs.** A receipt is an executor's report. No SP1 proof is produced or
  verified and no verifying key is checked, so the executor operator is trusted. Proof authentication of the same
  ELF against the pinned relay vkey is not implemented.
- **Live reflection outside the adapter is a model.** Cycles not run through `cycle_with_pinned_execution` still
  drive a `LiveReflectionModel` stand-in. The adapter binds only blocks whose post-state the research crate can
  reconstruct independently: in the fixtures, coinbase-only blocks and plain spends of live notes. Blocks with Tacit
  envelopes (CXFER, burns, cBTC, AMM) are not yet bound.
- **Ethereum authentication is assumed** (`AssumedEthView`): the consumed-set root and count, and the
  `eth_refl_digest` continuity that `reflect.rs` checks, are not authenticated here.
- **Relay authentication is assumed** (`AssumedRelayTip`).
- **Guest Mode-B consumption is untested.** The research transition folds Ethereum consumes before any block (its
  Ethereum-first rule), and the ELF then runs forward batches from the post-consume state. The guest's own Mode-B
  path (in-guest consume folding behind a verified Ethereum-reflection proof) was not executed. It needs a real
  Ethereum-reflection SP1 proof.
- **A burn-deposit of an Ethereum-consumed outpoint is untested.** No fixture exercises the already-consumed
  burn-deposit path.
- **The recovery precheck is not exit eligibility.** It relies on an assumed attestation and does not establish
  accepted pool-exit origin or Bitcoin UTXO spend status.
- **Finite etch reconstruction horizon.** Reconstruction needs the etch block within the ancestry bounds of the
  settled tip. For TAC's etch (948,242) that holds while the settled tip is at or below 1,079,313; beyond it, a
  committed etch header hash or a contract-side ancestry anchor is needed.
- **Same-block provenance is unresolved.** Checkpoint evidence ends at the previous block and transaction position is
  not authenticated, so a shield whose input's provenance needs a transaction in its own block halts the historical
  scan instead of being decided.
- **Successor activation is disabled** until the successor rule's acceptance is shown equivalent to the canonical
  pool's; **public recovery is disabled**.
- Double spends across blocks are excluded only by the canonical-chain assumption all reflection rests on.
- Overlapping block bodies are verified twice (before reflection and inside A2): an efficiency cost.
- Deployment gates remain: deployment continuity, the deployed aggregate verifier's identity, exhaustive historical
  incidence, the V1 deployment record and measured V2 resource bounds.

### B.8 Pinned-ELF research adapter (Milestone 12)

Implemented at `930b0412d` (branch `research/voa-pinned-reflection`) and accepted by operator-executed WSL runs. It is
research only. `reflect.rs`, every committed ELF, `elf-vkey-pin.json`, every verifying key, `reflect-stdin`, the
dapp and both lockfiles are unchanged. Successor activation and recovery remain disabled.

**Components.**

- `transition.rs`: the transition passes each live block's prev field and hash, taken from the verified ancestry, to
  the reflection model (`reflect_linked_block`). Existing models ignore them and behave as before.
- `pinned_exec.rs`: the binding and its only entry point, `cycle_with_pinned_execution`.
- `reflect-exec`'s new bin `reflect-execute-v2`:
  - it refuses any ELF whose SHA-256 is not the pin;
  - it serializes the input with the shared `reflect_stdin::write_stdin` and executes it;
  - it refuses a guest `newDigest` that differs from the JS assembler's;
  - it writes a receipt: the ELF hash, the input file's SHA-256, and the committed public values byte for byte.

  It adds no dependency and leaves `Cargo.lock` unchanged.
- `pinned-exec/gen-inputs.mjs`: builds the inputs with the dapp's `assembleReflectionScanInput` and the blocks' real
  transaction inputs. `pinned-exec/fixtures/` holds the deterministic, checksummed outputs.

**Input binding.** Each block supplies the exact input bytes it was executed on, assembled independently of the
executor. The receipt's input hash must equal their SHA-256.

**Public-value binding.** The committed bytes must be exactly one canonical ABI encoding of
`BitcoinReflectionPublicValues`:

- the leading `0x20` offset and 24 head words;
- the seven dynamic arrays at their canonical offsets, with in-range lengths and canonical elements (`uint8`,
  `uint64`, right-padded `bytes16`);
- no trailing bytes.

The decoded values must then satisfy all of the following:

- `priorDigest` equals the current `ScanReflection::digest()`. Executions are chained this way, so a substituted,
  skipped or reordered one is refused.
- `bitcoinHeight` is the block's height, and `bitcoinPrevHash` and `bitcoinTipHash` are the block's prev field and
  hash in the verified ancestry.
- `rebasedFromDigest` is zero and `chainBinding` is the V2 context's.
- The caller's post-state hashes to `newDigest` and matches the committed roots, consumed and cross-out counts and
  cBTC backing.
- The shared consumed accumulator and the Ethereum consume count are unchanged.
- Each receipt is used exactly once; leftovers are refused.

**Atomic rollback.** The receipt reflector is private to `cycle_with_pinned_execution` (a compile-fail test checks it
cannot be named). It exists for one call, so its cursor cannot outlive a failed transition. On any error the prior
state and settled record are unchanged, and a retry starts from the first receipt.

**Scenarios.** Both run on the A2 harness history. Every block is complete: tx[0] is a real coinbase with a BIP141
commitment, the header commits the txid root with proof of work against its own bits, and the chain links to the
settled tip.

- *Live-only:* three coinbase-only blocks after a state settled at 900,264.
- *State-change:* the predecessor holds live notes N1 and N2, and the state is settled at 900,261 with A2 lagging.
  The next cycle:
  1. folds N1's Ethereum consume first;
  2. A2 processes S1..S3, with X2, T and the S3 shield overlapping the live range. Each is reflected by the pinned ELF
     before A2 scans it, and A2 inserts S3's shield input into the shared consumed set after S3's reflection;
  3. block 900,265 spends N1 and N2. Only N2 is nullified (spent count 2→3, a new spent root, live set 1→0), because
     N1 was consumed on Ethereum first.

  The assembler loads each block's exact carried V2 state (live entries, spent and consumed-outpoint IMT links,
  counts, height; each checked against the V2 state at export) and must reproduce its digest. Between blocks only
  A2's consumed-outpoint inserts may differ. Each post-state is reconstructed independently in Rust (`cxfer-core`
  `scan_tx_spends` and `fold_spent`), never taken from the assembler.

**Acceptance results (operator-executed on WSL).**

- The research crate's suite passed: 82 unit, 6 integration and 6 compile-fail tests, with 4 ignored. The ignored
  tests are the acceptance-only exports and real-receipt bindings, which `accept.sh` runs explicitly.
- Seven ELF executions succeeded, three live-only and four state-change. Each had exact digest parity: the guest's
  `newDigest` equals the JS assembler's, and the independently reconstructed post-state.
- The real receipts and input files bound to both V2 cycles, which settled, with recovery refused.
- A copy of the ELF with one byte appended was refused before execution, and no receipt was written.
- Real receipts were rejected when reordered, skipped or extra, and when paired with a substituted input. Synthetic
  receipts also cover:
  - a wrong ELF hash, prev or tip hash, height, rebase digest or chain binding;
  - malformed or trailing public values;
  - a forged post-state, or one that changes the consumed set;
  - an execution assembled before the Ethereum consume, or without A2's inserts.
- A2 refused S3 after X2, T and S3 had been bound. The transition returned nothing, and the same receipts then
  settled on retry, identically to a run that never failed.

### B.9 Reproduction

From the repository root:

```sh
for c in btc-pool-fold successor-migration-research btc-pool-scan provenance-voa; do
  (cd contracts/sp1/confidential/$c && cargo test --release --locked)
done
node --test tests/burn-deposit-voa.test.mjs tests/voa-coverage-inventory.test.mjs \
  tests/voa-pool-backing.test.mjs tests/voa-provider-economics.test.mjs   # 62 tests
```

Pinned-ELF acceptance (B.8), on a host that runs the SP1 executor:

```sh
bash contracts/sp1/confidential/successor-migration-research/pinned-exec/accept.sh
```

The script is read-only with respect to the repository; outputs go to `$PINNED_EXEC_DIR` (default
`~/.cache/tacit-m126d/<UTC timestamp>`). It:

1. checks the ELF pin and both fixture checksum files;
2. runs the research suite;
3. re-exports both V2 worlds, regenerates the inputs and requires them byte-identical to the fixtures;
4. builds `reflect-execute-v2` and executes the pinned ELF on all seven blocks;
5. checks that a tampered ELF is refused;
6. binds the real receipts and input files to both V2 cycles.

It ends with `ACCEPTANCE_OK <dir>`. Optional variables:

- `CARGO_TARGET_DIR` reuses build artifacts.
- `EXISTING_REFLECT_EXECUTE` adds a parity run with an already-built upstream `reflect-execute`.

The fixture generator's self-check (`node pinned-exec/selfcheck.mjs`) needs no Rust or SP1.

## Appendix C — Historical mainnet pool-exit evidence

The historical withdrawal referenced in issue #92 was
verified using the native pinned Halo2 verifier against
a reconstructed replay-service root of 580 leaves at
Bitcoin height 977243.

The regression verifies the original carrier's TXID,
BIP141 witness commitment, exit script, commitment
binding, and original 2080-byte Halo2 proof.

A subsequent transaction in block 977279 spends the
exact exit outpoint from block 977247. Both transactions
are bound to a linked 33-header chain terminating at
an externally supplied Bitcoin block anchor.

Corrupted proofs, substituted roots, corrupted witness
paths and invalid spending inclusion paths are rejected.

The offline regression demonstrates why a valid historical
withdrawal must not automatically authorize recovery.

This Phase 10 regression does not establish historical
pool-wide backing or nullifier freshness. Milestone 14
separately demonstrates both for a bounded historical
interval under explicit state assumptions. Positive recovery
eligibility remains unproven.
Recovery authorization remains disabled.

See [fixture documentation](../contracts/sp1/confidential/btc-pool-fold/tests/fixtures/phase10-historical-exit/README.md).

---

## Authentic mainnet checkpoint regression

The bounded VOA checkpoint design has been validated against
an authentic historical TAC provenance graph.

Candidate outpoint:

`c80e3645d7630e2ef3e51a6ca60d31b83d59d3eb4e33c38464fb0763c1dc74ab:1`

The graph requires 258 distinct transfers, exceeding the existing
provenance limit. Its longest causal path is 107 transfers.

| Validation item | Result |
| --- | ---: |
| Authentic producer transactions, including etch | 259 |
| Producer blocks | 185 |
| Contiguous Bitcoin headers | 29,368 |
| Checkpoint partition | 200 + 58 |
| Boundary anchors | 8 |
| Native integration tests passed | 3/3 |
| Total native test runtime | 7.76 seconds |
| Consecutive spend-scan blocks | 29 |
| Transactions examined for spends | 131,502 |
| Candidate spends through terminal height | 0 |

The native regression authenticates the etch and verifies the
producer graph through the existing confidential provenance
verifier, including transaction and witness inclusion, commitment
conservation and checkpoint boundary-anchor verification.

The final candidate's VOA membership, asset and pinned commitment
are checked. Negative regressions reject corrupted transaction
witnesses, inclusion paths, ancestry and boundary anchors.

The historical Bitcoin terminal is height 977609:

`00000000000000000001b73a5a2490567c8470294263e2f64838e477e803f1c9`

Its hash was independently retrieved from two public Bitcoin
explorer endpoints. All headers were checked for linkage and
proof of work against this external anchor.

A separate full-block scan from height 977581 through 977609
found no Bitcoin input spending the candidate outpoint.

These are operator-executed native validation results.
The 7.76-second runtime is not an SP1 proving or settlement
cost measurement.

The regression uses an isolated, empty consumed accumulator.
The spend scan does not authenticate Ethereum-side consumption,
establish current Bitcoin spend status or demonstrate provider
ownership. Recovery authorization and successor activation
remain disabled.

The checksummed compact evidence bundle, native integration
regression and historical spend-scan reproduction materials
are available in
[`provenance-voa/tests/mainnet_checkpoint`](../contracts/sp1/confidential/provenance-voa/tests/mainnet_checkpoint/README.md).

No production guest, contract, verifying key or external
dependency changes are required for this regression.

## Authentic historical backed pool exit (Milestone 14)

The native A2 scanner was exercised against 157 consecutive Bitcoin
blocks, from pool activation at height 969026 through a fixed
historical terminal at height 969182.

| Evidence | Result |
| --- | --- |
| Complete Bitcoin blocks | 157 |
| Bitcoin transactions authenticated | 708,209 |
| Shield provenance transfers | 45 |
| Producer transactions including etch | 46 |
| Accepted shields | 1 |
| Accepted internal spends | 4 |
| Credited exits | 1 |
| Native integration regressions | 2 passed, 0 failed |
| Native test execution | 6.43 seconds |

The provenance checkpoint is applied immediately before shield block
969148, after all preceding blocks have been processed. Every producer
predates the shield. The regression verifies absence of the shield
input before checkpoint insertion, authenticated membership afterward,
and preservation of the block cursor.

The existing A2 scanner derives decisions from complete authenticated
blocks rather than trusting the preliminary event inventory.
Witness planning shares the scanner's carrier parser.

The historical exit is:

`f0bc06434201cd037874ec53907ab59f45091e9b8bd74fe82c8ece7a1851607d:0`

It occurs at height 969170. The regression verifies its VOA membership,
consumed-set nonmembership, fresh nullifiers, absence of the TAC backing
latch and Bitcoin nonspending through height 969182.

The terminal Bitcoin block hash is:

`000000000000000000009e27f2e39ab29331136e2c995671931be94fbcace4f6`

Adversarial coverage includes skipped blocks, corrupted backing
membership, invalid nullifier insertion, direct rejection of corrupted
proof data by the pinned Halo2 verifier, separate BIP141 rejection of
the mutated carrier, and scanner rollback.

This is a conditional historical backing result. The Bitcoin terminal
is externally anchored and the initial shared Ethereum consumed set
is assumed empty. It establishes neither current UTXO status nor
provider ownership, authenticated cross-chain settlement or recovery
eligibility. Recovery authorization remains disabled.

The regression uses existing native verifiers and introduces no
production changes or dependencies. The compact evidence, reconstruction
script, checksums and execution report are available in the
[mainnet pool regression directory](../contracts/sp1/confidential/btc-pool-scan/tests/mainnet_pool/).

All 157 framed block checksums were reproduced from cached authenticated
raw blocks. Fresh network acquisition through the bundled reconstruction
script was not separately exercised.

## Bounded authenticated replay retry (M15 research)

Ross's post-activation liveness question identifies a real boundary: under
`HaltAlways`, a canonically valid shield whose input is unknown to the VOA
halts historical replay. The submitted V2 research model keeps that rule;
it does not turn an undecidable shield into a canonical refusal. M15 adds
authenticated provenance resolution for two such inputs, then retries the
same historical transition against the current committed state.

For a transfer and dependent shield in one block, `Step::OrderedBlock`
authenticates the complete Bitcoin block, the producer's exact transaction
index, TXID inclusion and BIP141 witness commitment. Its one-hop provenance
checkpoint is verified and folded when scanning reaches the producer, before
the later shield. A future or substituted producer cannot enter the VOA
early. The synthetic canonical JavaScript reference has transfer T at index
1 and shield S3 at index 2 of block 900263; its pool root is
`1c8f1fc4b9962535c5c40c202e03e2be6e9048646839dff99722858d5dde7f41`
with five leaves, two spent nullifiers and two recorded exits. The Rust
transition reproduces that state.

For a direct TAC issuance shield, `Step::Issuance` reauthenticates the etch
against prior-block ancestry and the committed supply base. It can fold only
the exact CETCH:0 asset and commitment; the transfer verifier's nonempty
lineage rule remains intact. The generated synthetic shield uses a proof
verified by the pinned Halo2 verifier. Its fixture-supplied JavaScript
resolver accepts it at height 900259 with root
`19445e704b973e45e7744226ac14da92a8422856c97b04feb010953d436c75b9`
and one leaf.

Both fixtures first halt without sufficient provenance, reject invalid
recovery evidence, then retry successfully. A failed cycle leaves the VOA,
shared consumed-outpoint accumulator, pool root, historical cursor and V2
digest unchanged; a valid retry reaches the same digest as uninterrupted
execution. Ethereum consumption is folded before Bitcoin replay. Freshness
and membership witnesses are checked against that shared accumulator, so a
consumed input can retain canonical acceptance while receiving no backing
credit and latching TAC. The existing private pinned-execution adapter does
not retain a receipt cursor after a failed transition. Live-only reflection
can continue while the historical cursor stalls within the ancestry bound.

On December 13, 2026, offline locked native suites passed: `provenance-voa`
44 passed and 3 ignored; `btc-pool-scan` 25 passed and 2 ignored;
`successor-migration-research` 103 passed and 4 ignored. The two M15
JavaScript reference files passed with no skips. Ignored mainnet and
acceptance fixtures were not validated by this run. An independent M15.7
source review found no high- or medium-severity defect within this bounded
research scope. The reference resolvers use fixture-supplied commitments;
they do not establish live provider resolver equivalence.

Reproduce from the repository root with existing local dependencies:

```sh
cargo test --offline --locked --manifest-path contracts/sp1/confidential/provenance-voa/Cargo.toml
cargo test --offline --locked --manifest-path contracts/sp1/confidential/btc-pool-scan/Cargo.toml
cargo test --offline --locked --manifest-path contracts/sp1/confidential/successor-migration-research/Cargo.toml
node --test tests/m15-same-block-reference.test.mjs tests/m15-direct-issuance-reference.test.mjs
```

This remains bounded research: only one same-block transfer producer and
prior-block direct issuance are supported. Canonical resolver equivalence is
incomplete; historical ancestry is bounded; external Ethereum and relay
authentication are assumed. Permanently unverifiable provenance still halts,
so universal post-activation liveness is unresolved. Successor activation
and public recovery authorization remain disabled. No production guest,
contract, verifying key or external dependency is changed.
