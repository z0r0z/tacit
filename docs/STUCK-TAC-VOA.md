# Stuck TAC, option D: verified-outpoint anchors and provenance checkpoints

Status: design with tests, no deploy. Entry for [`docs/STUCK-TAC-BOUNTY.md`](STUCK-TAC-BOUNTY.md) option D.

- Code: [`contracts/sp1/confidential/provenance-voa/`](../contracts/sp1/confidential/provenance-voa) (own crate, path dependency on `cxfer-core`, not linked by any guest)
- JS mirror: [`dapp/burn-deposit-voa.js`](../dapp/burn-deposit-voa.js), tested in [`tests/burn-deposit-voa.test.mjs`](../tests/burn-deposit-voa.test.mjs)
- Parity vector: [`contracts/sp1/confidential/fixtures/voa_anchor_vector.json`](../contracts/sp1/confidential/fixtures/voa_anchor_vector.json)
- Authentic long history: [`contracts/sp1/confidential/fixtures/voa_long_history.txt`](../contracts/sp1/confidential/fixtures/voa_long_history.txt), written by [`tests/gen-voa-long-history.mjs`](../tests/gen-voa-long-history.mjs)
- Coverage measurement: [`tools/voa-coverage.mjs`](../tools/voa-coverage.mjs), over the output of `tools/tac-history-index.mjs`
- Nothing else changes: `cxfer-core`, `reflect.rs`, the reflection digest, every verifying key and every contract are untouched.

## 0. One page

**What it does.** It lets a burn-deposit's provenance walk stop at a note the reflection has already proven, instead
of walking every transfer back to the etch. It also lets anyone prove a long history once, in pieces of up to 256
transfers, so that later burns walk only from the nearest proven point. Two pieces:

1. **A verified-outpoint accumulator (VOA).** An append-only indexed Merkle tree keyed by the Bitcoin outpoint,
   whose value binds the note's asset and commitment. Only the reflection writes it, and only from notes it has
   verified. A generation-bound note, the only kind Ethereum's fast lane can consume, is never written.
2. **Provenance checkpoints.** A chunk of at most 256 confirmed transfers, rooted at the etch or at VOA anchors,
   carried in the reflection's witness. No Bitcoin transaction, no holder signature, no secret: the data is public
   chain data. Every output of every verified hop enters the VOA.

A burn then presents a short DAG plus anchors. Nothing a caller hands the verifier is taken on trust: canonical
blocks come only from a proof-of-work header chain checked up to the batch anchor, the supply note only from a
verified etch, and DAG-derived entries only from the verifying functions (§6.0). Each anchor proves that the VOA holds exactly
`(outpoint, asset, commitment)` and that the outpoint is absent from the fast lane's consumed-outpoint set. The
per-hop cryptography and the DAG rule are the existing `burn_deposit` code, called unchanged.

**What it fixes.** Histories over 255 transfers: 129 of 3,922 unspent notes at attested height 978,544 (§9; the bounty
counted 230 of 4,546 on 2026-11-22). Most come from transfers the reflection's starting state left out
([issue #61](https://github.com/z0r0z/tacit/issues/61)), not from very large histories. They become bridgeable once
their history is checkpointed. A history whose untracked part starts at a tracked note needs no checkpoint at all:
the walk stops at the frontier.

**What it does not fix.** Pool exits (`0x6D`). Appendix A gives the sound, privacy-preserving design for them. It
is not implemented here, because it needs a Halo2-KZG verifier inside the reflection guest that does not exist yet.

**What it assumes.** A successor generation (SPEC §8) that wires the hooks in §6. The existing `burn_deposit`
verifier is sound. DAG-parseable opcodes (`0x22`, `0x23`, `0x26`, `0x3C`) never produce generation-bound notes; a
test pins this.

**Validation.** §8: 258 authentic transfers (real commitments, range proofs and kernel signatures under a
proof-of-work header chain) are refused as one history under today's cap, accepted as two checkpoints plus a
2-transfer anchored burn, and refused at every corrupted commitment, signature, transaction, witness, header or
anchor.

**Numbers.** §9, measured on mainnet, in notes. All 129 over-limit notes become bridgeable once checkpointed, which is
35% of the 368 untracked notes that cannot bridge today. The other 239 have ancestry that leaves the transfer graph
and stay stranded: 6.09% of unspent notes, down from 9.38%. These are projected note counts, not TAC amounts.

**Risks and what was not tested.** §10. In short: no guest wiring, no in-guest cycle measurement, coverage measured in notes rather than value.

## 1. Why the walk stops

A note the reflection tracks burns in one transaction. Every other note takes the burn-deposit path:
`fold_burn_deposit` (`contracts/sp1/confidential/src/reflect.rs`) verifies a provenance DAG back to the etch supply
note `C_0` through confirmed, conserving transfers (`cxfer-core/src/burn_deposit.rs`).

- **The cap.** `ProvenanceBlob::parse` refuses `ncx > 256`. That is a proving-cost bound, not a cryptographic one.
  Measured: 27.6M cycles for 1 hop, 665.2M for 256, about 25M fixed plus 2.48M per transfer
  (`ops/DESIGN-burndep-live-tracer.md`).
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

`bound_transfer_envelopes_are_never_parsed_into_a_dag` fails if the parser ever widens.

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

**Cost.** One transfer costs the same as in a burn-deposit (about 2.48M cycles). The total to ingest the backlog is
proportional to the number of untracked transfers in TAC's history, paid once, instead of once per burn. A batch
budget of 512 hops is about 1.3B cycles, against roughly 0.5B per Bitcoin block a batch already spends and a 100B
request limit. Checkpoint data rides the existing open-batch flow, so anyone can supply it.

**Example** (`checkpoints_then_a_two_transfer_anchored_burn`, authentic). A 258-transfer history does not parse
as one provenance blob. In one batch, checkpoint 1 ingests transfers 1–200 from `C_0` and checkpoint 2 ingests
201–256 from an anchor at transfer 200's output, which checkpoint 1 created. The burn of transfer 258's output then
walks 2 transfers from an anchor at transfer 256.

## 6. Wiring for a successor generation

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

`ScanReflection` gains `voa_root` and `voa_count`, appended to `digest()` as
`VoaState::digest_fields()` returns them. Genesis is `VoaState::genesis()`, the root of an empty
`UtxoAccumulator` with count 1. `rebase()` carries both unchanged, because the VOA is provenance state that stays
valid across generations.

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

### 6.6 Cost per event (unmeasured in-guest)

| Event | Work |
| --- | --- |
| VOA insert | One `utxo_insert_transition`: two depth-32 Keccak paths |
| Anchor | One `utxo_membership` plus one `imt_non_membership` |
| Checkpoint hop | Same as a burn-deposit hop |

## 7. Relation to the other option D entries

- **#112** (segmented provenance with deposit-leaf anchors) aims at the same accumulator but does not bind the
  commitment: `fold_deposit_leaf_auto` ignores it, and `verify_deposit_leaf` passes it where `imt_membership`
  expects the IMT's `next` pointer. It also writes bound notes as anchors with no consumed-set check, and it edits
  `ScanReflection::digest()` and `ConfidentialPool.sol`. This entry uses the value-carrying `utxo_leaf` shape,
  refuses bound notes, checks the consumed set, records verified DAG outputs (which #112 does not), and touches no
  shared code.
- **#107** (pool backing ledger) addresses pool exits with plaintext counters. That needs every shield's and
  exit's opening as reflection witness, and the reflection's batches are served publicly. Its long-history rule
  anchors only at `C_0`, cmints and admitted exits, so TAC's transfer-only histories stay refused. This entry
  covers that half, and Appendix A gives a value-blind alternative for the exit half. The two are complementary.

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

**Break-it-on-purpose check.** Each of 15 deliberate defects makes at least one test fail: dropping the index
bound, the consumed check, the bound-note refusal, the commitment binding, the header-chain anchor check, the hop or
etch canonical-block check, or the etch's asset binding; making `apply_checkpoints` or `fold_verified` non-atomic;
admitting aliased indexes in fold witnesses; and making `VerifiedEntries`, `ConfirmedRoots`, `BaseLeaves` or the
single-entry writer constructible from outside (caught by the compile-fail tests).

`cargo clippy --all-targets` reports nothing for this crate; its `Cargo.lock` pins exactly the versions
`cxfer-core`'s lockfile pins, and adds no crate. `npm run build:verify` passes. No tracked file changes.

## 9. Measured coverage on mainnet

Everything in this section counts **notes**. Amounts are hidden by the commitments, so no figure here is a TAC amount
unless it is stated as one under an explicit assumption (§9.4). Every recovery figure is **projected**: nothing has
been recovered, because recovery needs a successor generation that wires §6. Every cycle figure is an **estimate**
from the repo's measured per-transfer cost (§1), not a measurement in the reflection guest.

### 9.1 Method

1. `node tools/tac-history-index.mjs --out tac-index.json` walks every TAC note forward from the etch over public
   Bitcoin data, then reads the reflection's tracked set from `/reflection/dump`. The run finished on 2026-12-03
   (UTC) with 10,628 transactions fetched and **0 failed fetches**, against the reflection's attested height
   **978,544**. It is read-only: no transaction, no key, no write anywhere but the output file.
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

### 9.2 Results (notes, at attested height 978,544)

| Unspent TAC notes | Notes | Share of unspent |
| --- | ---: | ---: |
| Tracked by the reflection | 2,314 | 59.0% |
| Untracked, history ≤ 63 transfers | 676 | 17.2% |
| Untracked, 64–255 transfers | 562 | 14.3% |
| Untracked, over 255 transfers | **129** | **3.29%** |
| Untracked, ancestry leaves the transfer graph | **239** | **6.09%** |
| Created after the attested height (not classified) | 2 | 0.05% |
| **Total** | **3,922** | 100% |

All 239 unprovable notes have the same cause: an input in their ancestry was created by a transfer the forward walk
never reached from the etch (`cxfer-off-graph`). The index does not tell whether that transfer's own ancestry runs
through a pool exit, a cross-out mint or something else, so all 239 are counted as not recoverable by this design.

**Projected recovery, by denominator:**

| Denominator | Recovered by checkpoints | Share |
| --- | ---: | ---: |
| Over-limit notes (129) | 129 | 100% |
| Untracked notes that cannot bridge today (129 + 239 = 368) | 129 | 35.1% |
| All unspent notes (3,922): stranded before → after | 368 → 239 | 9.38% → 6.09% |

The over-limit histories range from 258 to 1,141 transfers (median 361). The deepest one needs at least three
batches at the default budget, and the persistence tests (§8) cover a history checkpointed across batches.

### 9.3 One-time catch-up (estimated cost)

| Scope | Distinct transfers | Batches at 512 | Estimated cycles |
| --- | ---: | ---: | ---: |
| Only the 129 over-limit notes | at most 1,782 | at least 4 | about 4.5B |
| Every provable untracked note (1,367) | 4,248 | 9 | about 10.8B |

Cycles are `transfers × 2.48M + batches × 25M`, from the repo's measured burn-deposit cost. They are not measured
in-guest, and they leave out VOA inserts, anchors and header chains (§6.6, §10). The first row is an upper bound on
the transfers needed, because a history only needs to be checkpointed until the remaining walk is at most 255. The
second row is what `voa-coverage.mjs` reports; ingesting it lets every provable untracked note burn from a nearby
anchor instead of walking up to 255 transfers.

### 9.4 What a provider holds after N bridges (stated assumptions)

Assumptions, all explicit:

- A provider takes `L = 100` TAC per bridge and screens nothing.
- The notes it receives are drawn like today's unspent notes, so the shares in §9.2 apply.
- **Par value:** a stranded note carries the same TAC as an average note. This is an assumption, not a measurement.
  If stranded notes carry `k` times the average, every stranded figure below scales by `k`; `k` cannot be measured
  without the amounts.

| Bridges | Taken on Bitcoin (TAC) | Stranded today, 9.38% | Stranded with checkpoints, 6.09% | Projected recovered, 3.29% |
| --- | ---: | ---: | ---: | ---: |
| 10 | 1,000 | 93.8 | 60.9 | 32.9 |
| 100 | 10,000 | 938 | 609 | 329 |
| 500 | 50,000 | 4,692 | 3,047 | 1,645 |

These are note shares applied to a TAC amount. They are not value-weighted recovery.

### 9.5 Limitations

- **Not value-weighted.** Every share is a share of notes.
- **Kernels and range proofs are not re-verified by the indexer.** It classifies transactions and follows spends.
  The crate's tests verify the cryptography on the authentic fixture, not on mainnet notes.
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

## 10. Risks, and what was not tested

0. **Self-audit before submission.** A first version of this crate took the canonical-block check as a caller
   predicate, took supply leaves as a caller slice, let any caller write entries labelled verified, applied
   checkpoint batches non-atomically, and admitted aliased witness indexes. Each was reproduced, fixed and
   pinned by a regression test (§8). A later review found that the indexer mirror advanced while planning a batch
   and could not be rolled back, so a failed batch would leave it ahead of the committed state (a liveness issue,
   not a soundness one); it now keeps an insertion-ordered log, rebuilds from it and is cloneable, so a batch is
   planned on a copy. The same class of seam is what this entry criticizes in #107 (§7).
1. **No guest wiring.** §6 is a specification. No reflection ELF, digest or verifying key changes, and the stdin
   layout and assembler parity for the new sections are not exercised end to end.
2. **No in-guest cycle measurement.** The per-hop figure is the repo's own; insert and anchor costs are estimates.
3. **Coverage is measured in notes, not value.** §9 measures it on mainnet; the frontier hook's effect and the
   value of stranded notes stay unmeasured.
7. **Fixture size.** The authentic fixture is 357 KB (258 range proofs of 591 bytes, hex). It can be regenerated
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

## Credits

The construction of the authentic transfers follows `tests/gen-reflection-burn-deposit-chain.mjs`; the per-hop cost
figures are from `ops/DESIGN-burndep-live-tracer.md`; the snapshot gap behind most long histories was reported and
traced in [issue #61](https://github.com/z0r0z/tacit/issues/61). The two other option D entries,
[#107](https://github.com/z0r0z/tacit/pull/107) and [#112](https://github.com/z0r0z/tacit/pull/112), are discussed
in §7; #112 first proposed an outpoint-keyed anchor accumulator, and this entry's VOA is a corrected form of that idea.

## Appendix A: pool exits, value-blind (design only)

Per-note provenance cannot pass through the shielded pool, because unlinking spends from shields is the pool's
purpose. An exit can only be admitted on pool-wide facts. A sound design that needs no openings:

1. **Mirror the pool.** The reflection keeps the pool's Poseidon note tree, its nullifier IMT and its 144-root
   anchor window.
2. **Shields.** Verify the boundary (cross-curve sigma and BP+; `btc-pool-zk-core::boundary` already builds on the
   SP1-patched BN254 crate) and the kernel against the inputs' commitments. Each input must be a live note or carry
   a VOA anchor; that is public data, with no amounts. If any shield's inputs cannot be shown, flip a per-asset
   `pool_backed = false` latch, after which exits of that asset are refused (fail closed).
3. **Spends.** Verify each `0x6D` / `0x6E` proof against a root in the window, check nullifier freshness, and append
   the outputs. An exit's `C_secp` at `(carrier_txid, exit_vout)` becomes a live note and a VOA entry.

**Blockers.** There is no Halo2-KZG (SHPLONK, BN254) verifier for the SP1 guest in-tree; `btc-pool-zk-core`'s
verifier is Groth16 for the same circuit. The alternative is a new pool generation on the Groth16 relation, which
means a circuit ceremony (`ceremony-phase2/`). It is also unknown whether today's pool already contains shields of
untracked inputs; if it does, the latch refuses its exits and the design only helps a new pool generation.
