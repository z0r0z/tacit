# Round four M5: stripe caps and conditional batching bounds

## Result and scope

The generic model and checker are complete. At the supplied source pins, the **actual shape enumeration and the new native verifier cap patch remain pending**. No registry of real shapes has been invented and no theorem asserts that all accepted native proofs stay below the four presently unenforced caps.

`Tacit/StripeBounds.lean` has 28 kernel-checked theorems. They establish the exact per-round cardinality expression, the conditions for moving a shift outside a sum, the effect of per-round padding, a finite registry certificate, and a conditional batching budget at each of the five declared caps. The model has no custom axioms or proof holes. These are L0 results; source inspection is L1 evidence and is not a Rust refinement proof.

Sources inspected are Tacit `f818d3562ad6d63bdcda027eb569a26e15e5c780` and Ziren `6a9a8f27af5573394a4ee6965e16056d7e473a7d`. Their file hashes and immutable URLs are in `validation/round4-stripes-spend-sources.json`. The final pin commit, native cap patch, and enumeration must be checked when supplied.

## The quantity being bounded

The native jagged verifier constructs its cardinality as

```text
sum(area >> 21 for each preceding round) + (main_commit.area >> 21)
```

The inputs are the **committed, padded round areas**, in preceding-round order followed by the main round. They are not raw trace-cell totals. `DEFAULT_BATCH_SIZE = 32` is a packing constant and is not the number of challenges or stripes. The relevant challenge curve uses powers of one challenge across all stripes, so its upper degree is `max(total_stripes - 1, 1)`. See [jagged_pcs.rs](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/jagged_pcs.rs#L96-L138) and [the native total](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/jagged_pcs.rs#L1444-L1453).

Each call site pads its packed area to a multiple of `2^21`. The model defines that padding and proves its exact ceiling formula:

\[
\operatorname{pad}(x)=\left\lceil\frac{x}{2^{21}}\right\rceil 2^{21}.
\]

For aligned round areas, the model proves

\[
\sum_r(a_r\mathbin{\gg}21)
=\left(\sum_r a_r\right)\mathbin{\gg}21.
\]

Alignment is a necessary premise for that rewrite. The proof file includes exact arithmetic witnesses: shifting `[2^21-1, 1]` separately yields zero, while shifting its sum yields one; padding two one-cell rounds separately yields two stripes, while padding their combined raw cell count yields one. A checker that merely floors the sum of raw areas would validate a different quantity.

The plain [WHIR verifier](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/jagged.rs#L1145-L1180) does check round-area divisibility. The [zk verifier](https://github.com/z0r0z/Ziren/blob/6a9a8f27af5573394a4ee6965e16056d7e473a7d/crates/pcs/src/whir/zk.rs#L1138-L1185) additionally rejects zero areas, checks commitment/round counts, and rejects total stripes above `ZK_MAX_STRIPES`. Those checks do not by themselves prove that a shape registry covers every native accepted shape.

## Recorded enforcement and arithmetic at the caps

| Profile | Declared cap | Native cap check observed at 6a9a8f2 | Challenge-degree bound | Independent interpolation H | Exact conservative batch floor |
|---|---:|---|---:|---:|---:|
| core | 544 | No | 543 | 11,504 | 116 |
| compress | 64 | No | 63 | 1,102 | 117 |
| wrap | 24 | No | 23 | 492 | 120 |
| compact / q6 | 544 | No | 543 | 14,156 | 113 |
| zk / private | 544 | Yes | 543 | 14,092 | 114 |

These floors come from finite interpolation certificates and the resulting ordinary `E_ord` expression. They preserve the round-three distinction between a source expression that reuses a line H and a separately justified H for a high-degree curve. They are not assertions that the source reports these same floors. Every conservative expression in the table clears 112 bits before grinding credit. The wrap row is new in this round; its interpolation variable count is 12,021,156,975 and equation bound is 12,020,875,264, a strict surplus of 281,711.

`cap_curves_have_interpolation_surplus` and `cap_curve_floors_exact` check the table. `cap_implies_batch_budget` combines the stripe cap with the monotonicity of `max(stripes-1,1)` and the exact 112-bit arithmetic inequality. The coding-theory premise is a polynomial curve of degree **at most** that declared bound; smaller curves can use the same upper-degree envelope. DKT26 Lemma 3.11, Lemma 4.3, and the protocol's correspondence to their hypotheses remain external mathematics and implementation obligations, as in round three.

Round-three wording describing all these caps as “enforced” is incorrect at this pin. The correction applies to the docstrings for `CurrentParameters.batching_curve_degrees` and `CurrentParameters.curve_floor_112` and to the generator that emits those docstrings. The mathematical equality and conditional arithmetic certificates remain valid.

## Supplied-enumeration checker

`round4-stripe-shapes.schema.json` specifies the input. Run:

```sh
python scripts/round4_stripe_shapes.py supplied-shapes.json \
  --tacit-commit FULL_FINAL_TACIT_SHA \
  --ziren-commit FULL_ZIREN_SHA --lean
```

The input records the full source pins, enumerator path and command, a hash of its unedited output, a coverage statement, and at least one shape for each profile. Each shape records its ordered round vector and, for each round:

| Field | Required meaning |
|---|---|
| `role` | Round label; the single `main` round is last, after all preceding rounds. |
| `packed_cells_before_stripe_padding` | The source's packed-cell count immediately before that round's `next_multiple_of(2^21)` call. Earlier chip or row padding has already occurred. |
| `committed_area` | The resulting stripe-aligned area recorded in the commitment/prover data. |
| `verifier_area` | The corresponding area passed to the verifier in its ordered round-area vector. |

The checker recomputes each padded area independently, requires committed/verifier area equality, checks 64-bit input and sum bounds, computes the sum of shifts, and checks the profile cap. It rejects empty registries, duplicate IDs, wrong pins, missing profiles, partial stripes, inconsistent areas, and above-cap totals. It emits a concrete Lean registry and proves `registryCertificate suppliedShapes = true`; `covered_shape_batch_budget` then gives the conditional arithmetic budget for any runtime shape covered by that registry.

The schema deliberately accepts positive-area round vectors. That matches the zk verifier and is a sufficient subclass for the generic lemmas. The plain verifier's alignment check alone permits zero area; if the real enumerator includes zero-area rounds, their source semantics must be supplied and the schema/model boundary revisited explicitly. A positive-area registry must not be declared complete over such runtime shapes by assumption.

Running the checker without an input records `PENDING_EXTERNAL_REGISTRY` and exits **2**, so absence of evidence cannot be mistaken for a successful cap gate. The current record has zero certified actual shapes. No generated registry Lean file is shipped without real input.

## What the remaining source evidence must establish

The pending artifact must connect the enumerator's finite outputs to all relevant verification-key and shape cases at the final pin. It must also connect runtime, possibly proof-supplied round areas to the authenticated or derived areas of those shapes. A transcript containing an area is not by itself a proof of that correspondence. Finally, the native patch must enforce the chosen profile's cap on the exact same sum of per-round shifts before using a larger batching degree; the test result and source revision need to be retained.

The generic Lean model uses unbounded naturals. The supplied-data checker detects 64-bit overflow for its concrete vectors, but it does not prove every Rust arithmetic path free of wrapping, unchecked shifts, or inconsistent shape selection. No new native guard has been inserted by this deliverable.

## Reproduction

```sh
lake build Tacit.StripeBounds
lake env lean Tacit/StripeBounds.lean
```

Validation is recorded in `validation/round4-stripe-bounds-lean.log`, `validation/round4-stripes-spend-build.log`, and the per-theorem axiom report. `round4-stripes-map.json` maps all 28 new declarations to their precise English statements and source/paper anchors. The final source pin, actual registry, completeness bridge, and new native guard are explicitly pending.
