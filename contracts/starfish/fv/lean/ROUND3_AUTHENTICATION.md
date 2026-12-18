# Round 3: accepted openings or explicit collision witnesses

## Checked result

`Tacit/AuthenticatedOpening.lean` adds **nine checked theorems** for the mathematical `rootOf` algorithm and the existing source-directed `nfInsert` model, pinned to Tacit **`d26310b301a38dbaf3d936671218566ec77bcf45`**. It replaces the strongest form of the previously assumed genuine-opening conclusion with a deterministic disjunction:

> At a fixed index and exact tree height, an accepted claimed leaf/path is the genuine leaf/path, or there are two distinct compression input pairs actually encountered by the claimed and genuine root computations that have equal compression output.

For a record leaf, there is one further explicit alternative: the claimed `(value, next)` fields differ from the actual record fields, while both record hashes are equal. No globally collision-free hash function is assumed. In particular, the theorem does not postulate injectivity of a finite-output hash over all possible inputs.

This is a formally checked deterministic reduction in the model. It strengthens the partial L1 authentication connection and supplies a useful lemma for the cryptographic L3 task. It does **not** establish a probability bound, collision-finding work factor, random-oracle theorem, concrete SHA-256 security theorem or quantum security theorem. The round-three work-item label L5(c) should not be confused with completion of a project claim level.

## How the witness is tied to computation

`inputPair` chooses `(sibling, current)` for an odd index and `(current, sibling)` for an even index. `calls` records that ordered pair, computes its hash and continues at the parent index. It therefore records exactly the compression inputs used by the [source root loop](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/lib.rs#L272-L278), in leaf-to-root order. `calls_length` proves that the trace contains precisely one call per sibling.

`PathCollision` contains two input pairs, one a member of the claimed computation's trace and the other a member of the genuine computation's trace, together with unequal-input and equal-output proofs. It does not merely assert the existence of a collision somewhere in a function's domain. This is the data a later algorithmic or probabilistic reduction needs to account for.

`equal_root_openings_or_collision` is proved by induction over the supplied paths. With no siblings, equality of roots already is equality of leaves. For one more level, induction compares the parent openings. If those parent openings differ, it supplies a collision further up the two actual traces. If the parent opening is identical but the ordered child input pairs differ, those two immediate input pairs are the collision. If both parent openings and child input pairs agree, equality of the original leaf and sibling follows without assuming anything about the hash function.

The complete-tree theorem `accepted_opening_or_collision` then compares the claimed computation with `MerkleRefinement.rootOf_genuine_path`. It uses the already-proved genuine path length and genuine root. The height and index are explicit premises. An unbounded, variable-length path or different-index statement is not silently substituted.

## Indexed record authentication

`indexed_record_or_collision` permits distinct functions for record hashing and internal compression. It uses an explicit binding between the true tree leaf and the actual record hash. If the accepted leaf digest differs from the true leaf, the path theorem supplies a compression collision. If the digest is equal but the record fields differ, the two records are an explicit record-hash collision. If neither differs, the fields and path are genuine.

For Tacit's existing model, record and internal-node hashing use the same `h` parameter, matching the [source record/hash relationship](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/lib.rs#L240-L258). `nfInsert_predecessor_or_collision` obtains the accepted path length, occupied-index check and root equality directly from `nfInsert_success_iff`. The committed complete tree and `RecordBinding` connect the actual record array to those leaves. The result identifies the genuine predecessor and path or produces the explicit collision alternative. It does not take `OpeningBinds` as an input.

`nfInsert_fresh_or_collision` combines this result with the ordered-successor invariant and the strict predecessor checks in [nf_insert](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/lib.rs#L325-L347). Therefore a successful insertion either names a nonzero fresh key, or exposes a record/path collision witness. A statement that successful insertion is unconditionally fresh would discard that disjunction and is not what this file proves.

## What remains conditional

The reduction assumes a complete tree actually bound to the indexed record array. BuilderCache and MerkleRefinement supply deterministic preservation results for the modeled builder; the machine semantics of concrete Rust vectors/maps, serialized bytes and hash implementations remain separate correspondence obligations. The proof parameter is an arbitrary natural-number hash function, not a verified implementation of SHA-256 compression.

A cryptographic reduction must still define the relevant adversary and accepted transcript distribution, show how to construct and output the witness efficiently from those computations, account for hash queries and failure events, and bound the chance or cost of a concrete collision. The present proof supplies the finite mathematical witness but no extracted algorithm, runtime bound or security probability. It also does not finish the entire sequential two-path insertion/root-update refinement against adversarial openings: it authenticates the original predecessor opening and freshness alternative. The existing genuine-path two-write theorem remains the starting point for the appended-slot and updated-state composition.

The financial exit model still receives `openingOK` as a predicate. This new module is not silently wired into a Solidity authentication proof. Applying the reduction to the actual exodus note/predecessor hashing and owner-binding checks remains further interface work.

## Validation and integration

Run from `contracts/starfish/fv/lean`:

```sh
lake build Tacit.AuthenticatedOpening
```

The module compiled with Lean 4.19.0. The focused nine-theorem axiom audit reports no custom axioms or proof holes, with only the logical foundations listed in `validation/round3-authentication-axioms.json`. There is no `sorry`, `native_decide`, global hash-injectivity axiom or additional cryptographic axiom. The supplemental `round3-authentication-map.json` maps every declaration individually to a precise English statement and pinned source reference. Parent integration owns the root import and the combined theorem/axiom inventory.
