# Round 3: block selection and financial projection

Base: `d26310b301a38dbaf3d936671218566ec77bcf45` (PR267 head supplied for this round).
Source: [`contracts/starfish/block/src/lib.rs`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/lib.rs).

## Delivered result

`Tacit/BlockControlFlow.lean` adds **27 kernel-checked theorems** over a handwritten projection of `posted`, `choose`, `take`, and the financial part of `apply`. The financial theorem starts with successful modeled selection and derives the selected effects' pricing witnesses. It does not assume that the chosen list was already priced.

The projection follows these source decisions:

| Source behavior | Modeled operation and verified result |
| --- | --- |
| Own spends decode, pass `effects`, and verify; one failure rejects the block | `prepareOwn`, `prepareOwns`; every prepared own candidate is `Good` |
| Unparseable posted bytes require an empty answer list | `preparePosted`; malformed answer inputs reject preparation |
| A parsed posted spend requires one membership answer per key; any false membership claim rejects the block; any valid membership claim makes it spent | `preparePosted` accepts no candidate after a valid membership answer; failed effects also produce no candidate |
| Own deposits accumulate first, and a positive deposit past its asset cap rejects the block | `holdOwns`; this intentionally does not add a queued-style u64 guard to own accumulation |
| Read queued entries are considered in order; missing candidates and used-key conflicts are skipped | `take_preserves_queue_order`, `take_absent_rejected`, `take_conflict_rejected` |
| Queued acceptance requires cap/u64/proof success and changes held balances and used keys only on acceptance | `Eligible`, `take_eligible_taken`, `take_rejected_passes_state`, `eligible_capacity_bounds` |
| Every read entry receives one taken flag, including invalid or rejected entries | `take_length`, `choose_mask_length` |
| Previously accepted keys cannot be reused by later accepted entries | `take_keys_fresh`, `take_keys_nodup`; per-candidate uniqueness follows from `effectsArithmetic` guards |
| Own effects precede selected queued effects; skipped hashes precede all read payload hashes | `choose_success`, with the exact effect-list concatenation and queue fold |
| Global duplicate keys are rejected after selection, including duplicates between own spends | `plan_no_duplicate`, `settle_rejects_duplicate_keys` |
| Successful per-asset settlement conserves balances and does not dilute the virtual-offset rate | `settle_conservation`, `choose_settlement_rate` |

`Good prev c` means the actual modeled `effectsArithmetic` call succeeded, the candidate contains precisely the modeled spent keys, and its explicit proof-decision input is true. `choose_good` establishes this for the output of `choose`. `selected_asset_effects_valid` carries those witnesses through the per-asset filter into the existing `BlockRefinement.effects_settlement_rate` theorem. Paid tips and retained tips are both covered by the `payTips` parameter.

For previous balances `(P,S)`, next balances `(P′,S′)`, and asset virtual offset `v`, the resulting rate statement is:

`(P + v) * (S′ + v) ≤ (P′ + v) * (S + v)`.

The conservation theorem separately establishes `P′ + paidOut + paidTips = P + paidIn` and `S′ + sharesOut = S + sharesIn`. These are exact equalities for successful checked settlement, not claims about a saturating subtraction.

## Why both queued uniqueness and the final duplicate gate are present

The used-key collection begins with every own spend's keys. Its Lean representation is a list used only for membership; its source counterpart is a `BTreeSet`. The initial collection is allowed to contain duplicate keys. Every selected queued candidate avoids the initial collection, and accepted queued candidates avoid each other. When each candidate has internally unique keys, the entire selected queued key list is duplicate-free.

This does **not** make arbitrary own-spend input duplicate-free. Source `choose` can finish before the final sorted-key check rejects duplicate own keys. The projection preserves that distinction. `settle` runs `plan` before the per-asset financial calculation; duplicate selected keys reject it.

## Abstraction and realization obligations

These are the exact limits of the new result:

1. **Handwritten source projection.** This is a Lean model of source control flow, not a theorem about compiled Rust, a verified translation, or an extraction of the entire program. The source links and finite differential below make the correspondence reviewable.
2. **Parsing and representation.** `Own.decoded` and `RawPosted.parsed` explicitly supply decoding outcomes. A posted parsed outcome includes the source forced-spend packet/header consistency result. Public-byte canonicality, reader bounds, vector lengths originating from the input format, fixed-width integer decoding, and serialization are not re-proved here. An application to the Rust program must supply the actual outcomes and u64/u32 field bounds.
3. **Cryptographic interfaces.** `proofValid` is the actual relation verifier's Boolean result; each optional membership answer supplies the actual `nf_member` outcome; `bodyMatches` is the existing effects model's digest-comparison outcome. The model proves how these decisions govern selection, not cryptographic soundness, hash binding, or spend ownership. Proof outcomes are total input decisions in this projection, so verifier side effects, host behavior, panics, and resource exhaustion are outside it.
4. **Queue hashing.** `payloadHash` and `queueStep` are explicit interface values/functions. The queue fold is in source order: every skipped hash, then every read entry's payload hash, whether taken or rejected. The model does not prove these supplied skipped hashes correspond to bytes posted on-chain, or identify the modeled hash function with Keccak.
5. **Fixed-width accumulation.** Balance arithmetic uses natural numbers. Actual held/flow `u128` accumulation requires source field bounds and cardinality bounds; existing `BlockRefinement` bounded-list results are available, but this module does not derive reader bounds or close every accumulator's machine-integer correspondence. The queue-length equation likewise requires non-overflow when applied to source `u64` increments. Caps are natural-number inputs here and must correspond to source u64 caps.
6. **Partial `apply` projection.** `settle` checks global duplicate keys and the selected asset's aggregate pool settlement. The complete Rust `apply` additionally checks nullifier witness length, authenticated tree insertion, note append/root behavior, address/list sorting, migration aggregation, other assets, and the returned public/state encoding. This module neither bypasses those checks in production nor proves their implementation. Its success is a financial projection result, not a theorem that complete Rust `apply` succeeds. Conversely, a complete source-to-model realization theorem remains to be supplied to infer this projection from an arbitrary Rust execution.
7. **No liveness claim.** Queue rejection, proof failure, and chosen input errors are modeled as skip or reject branches. No censorship resistance, completion guarantee, fairness, gas bound, or front-running immunity follows from these theorems.

Source anchors: posted handling 999–1026; take 1031–1046; effects 1070–1137; choose 1157–1220; plan 1225–1233; apply and aggregate settlement 1258–1396. Error text and effect-origin diagnostic indices are intentionally erased; they do not control the projected state transitions.

## Executed verification

- `lake build Tacit.BlockControlFlow`: passed with Lean 4.19.0.
- Individual `#print axioms` checks for all **27** declarations: passed; only the approved Lean logical axioms appear. Evidence: `validation/block-control-axioms.txt`.
- `python3 scripts/block_selection_differential.py`: **862 finite cases, zero mismatches** between the Lean selector and Rust. Evidence: `validation/block-selection-differential.json`.

The differential script extracts **the actual source `take` function and the actual `choose` held/cap/u64/proof callback verbatim**, verifies the full source SHA-256, and compiles those fragments with Rust 1.100.1. Its Rust adapter supplies the source data shapes and a stub verifier decision. The Lean adapter invokes `Tacit.BlockControlFlow.take`. Both return the taken flags and final held balances for all four assets.

The deterministic corpus includes cap and u64 boundaries, over-u64 starting held balances, absent candidates, failed proof decisions, repeated initial keys, conflicts with earlier accepted entries, and rejected-then-valid entries sharing a key. Some candidates are deliberately not `Prepared`; this exercises selector branches independently of effects preparation. The results establish agreement for those finite cases only. They do not convert the handwritten correspondence into a universal Rust refinement theorem, and do not test full parsing, proof verification, queue hashing, or full `apply`.

## Integration artifacts

- `Tacit/BlockControlFlow.lean`
- `round3-block-control-map.json` — 27 declaration-to-source entries, matching the main theorem-map format.
- `BlockSelectionVectors.lean` — executable Lean differential adapter.
- `scripts/block_selection_differential.py` — reproducible source-guarded comparison.
- `validation/block-selection-source.rs` — generated Rust adapter retaining the verbatim extracted source fragments.
- `validation/block-selection-differential.json`
- `validation/block-control-axioms.txt`
- This report.

The module imports only the existing `Tacit.BlockRefinement`. No production Rust/Solidity file is changed by this deliverable.
