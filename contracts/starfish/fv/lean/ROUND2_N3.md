> Retained round-two derivation notes. Current source pins and proof scope are in the round-three README and reports. Historical Ziren arithmetic in these notes is not current DKT26 certification.

# N3: source-directed block and nullifier refinement

## Scope and level

This is a **partial L1 bridge**, with 32 new Lean theorems in
`Tacit/BlockRefinement.lean` and `Tacit/NullifierTree.lean`, against Tacit
`c04d14c19557d446b238364cfff8e128645e3aea`. It is a faithful hand transcription
of the listed source slices; it is not Rust extraction and does not claim that
all of `run`, `choose`, `plan`, or `apply` has been verified.

The numeric `Effects` projection retains every accepting/rejecting predicate
in `effects`, its live-nullifier and deposit-key list construction, the exact
fee minimum selection, the zero-deposit and zero-exit cases, both ordinary
exit and migration pricing, and fee-share addition with its u64 guard. It
collapses error strings and reorders only total side-effect-free predicates.
`bodyMatches` is the result of the actual body's digest comparison at the
projection boundary; `depositKey` is the actual `deposit_nullifier(body)`.
Neither is asserted to be cryptographically secure by the projection.

The five flow columns aggregate into the round-one `Block.Flow` with precise
handling of retained versus paid tips. The source-style checked settlement
is separately defined and proven to refine `Block.apply`. Consequently,
accepted effects imply non-dilution without assuming an already-priced flow.
The two u32-count/u64-value batch arithmetic proves u128 accumulator safety;
connecting those count bounds to every successful parser path remains open.

The indexed nullifier model proves the exact immediate-successor invariant,
not merely sorted insertion into an abstract set. Rewriting the predecessor
and appending the new record preserve membership, ordering, and uniqueness.
The sentinel represents no spent key. Under a local authenticated-opening
premise, all `nf_insert` guards imply freshness and the exact round-one
`spendNullifier` transition. Any finite sequence with those per-step premises
refines `Block.NullifierRun` and preserves already-spent keys.

`planKeys` transcribes ascending sorting plus adjacent equality rejection,
proving a duplicate-free permutation. This covers the key-list portion of
`plan`, not all of `choose`'s proof checks, queue and cap decisions.

## Explicit premises and remaining interfaces

- The supplied Nat fields represent the source's u64 quantities and unsigned
  big-endian hash/address words. The proof of all Rust byte conversions and
  array lexicographic comparison is not included in N3. The reference functions
  are meaningful more generally over natural numbers.
- `effectsArithmetic` receives the correct pre-block asset pool, decoded values,
  body comparison result and deposit nullifier. The implementation-to-these-inputs
  relation has not been extracted.
- `OpeningBinds h root t w` means that this one accepted length-32 predecessor
  opening names the actual record at its index. It is an explicit local hash
  authentication assumption, not global injectivity of a finite hash.
- The initial indexed records are ordered and unique; those properties are
  proven at genesis and preserved by the modeled record writes.
- `Represents t used` identifies the abstract spent set with **nonzero** occupied
  record values; the sentinel is correctly excluded.
- The deterministic new-root and full updated-array correspondence is now
  proved for genuine paths by [ROUND2_MERKLE.md](ROUND2_MERKLE.md), adding 23
  theorems to the 32 above. Deriving genuine paths from adversarial accepted
  openings, SHA-256 byte correspondence, and showing `NfTree.levels` and
  `NfTree.by_value` implement the logical records remain open.
- Proof acceptance, parsing, note append, recent-root tracking, queue/cap
  selection, migration grouping/list hashes, and the complete Rust `run`
  refinement are not closed by these arithmetic/nullifier slices.

`NfTree::insert` is an unchecked builder of witnesses and records. It does not
itself reject duplicate values. Duplicate refusal is proved for `nf_insert`
and the sorted checks in `plan`/`apply`. Calling the builder on a duplicate
and then having the verifier reject its witness is an expected boundary,
not a demonstrated production defect.

## Validation actually performed

Both modules compile on Lean 4.19.0 with Std and the existing project, with no
proof holes or additional axioms. Their theorem descriptions and exact source
links are in `round2-block-map.json` for the main README index.

`python3 scripts/nullifier_differential.py` builds the **unchanged pinned Rust
block crate** with its pinned Cargo.lock. Its actual `NfTree` constructs valid
witnesses, and its actual `nf_insert` supplies the expected decisions and roots.
The hash-parametric Lean model receives finite query tables from the real
SHA-256 compression function `h64`. The check covers 768 cases: 64 accepted
insertions and 704 rejections, with zero mismatches. Cases include full-width
256-bit keys, nontrivial predecessor indices, both path directions, short/long
paths, zero keys, full-tree counts, wrong roots/indices/slot siblings, and
already-present keys. Every accepted result also equals the actual updated
builder root.

This finite test supports the transcription and the hash interface; it is not
a proof of Rust/Lean equivalence, compiler correctness, SHA-256 security, or
Merkle-opening binding. Exact hashes and counts are recorded in
`validation/nullifier-differential.json`. A first execution may download the
locked Rust dependencies. ZIP source snapshots need `block/Cargo.toml`,
`block/Cargo.lock`, `block/src/lib.rs`, `block/src/relation.rs`, and
`block/src/nf_tree.rs` for this check.
