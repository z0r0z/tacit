> Retained round-two derivation notes. Current source pins and proof scope are in the round-three README and reports. Historical Ziren arithmetic in these notes is not current DKT26 certification.

# N3 supplement: Merkle root and indexed-record update correspondence

`Tacit/MerkleRefinement.lean` closes the deterministic tree-update gap listed
in the first N3 notes. It adds 23 Lean-checked theorems against Tacit
`c04d14c19557d446b238364cfff8e128645e3aea`. Its compression function is arbitrary;
none of the tree-algorithm results needs hash injectivity or a security axiom.

## What is represented

`Tree height` contains all `2^height` leaves of a full binary tree. `parents`
hashes adjacent even/odd leaves and `root` repeats that operation up to one
root. `path` returns the genuine leaf-to-root siblings. The integer index
operations match `nf_root_of`: choose the left/right orientation from the low
bit, then divide the index by two. This is a faithful algorithmic transcription,
not an extraction of Rust arrays or its cached `levels` vectors.

The proof first establishes that replacing one leaf changes exactly one
parent and then inducts over **arbitrary height**. `rootOf_update` consequently
proves that the source root computation with genuine old siblings equals the
root of the complete tree after the leaf replacement. `rootOf_genuine_path`
proves ordinary root reconstruction as a corollary.

## The two actual insertion writes

`nfInsert_genuine_paths` specializes to depth 32. Its inputs are:

- A genuine predecessor leaf and its path in the original tree.
- A zero leaf at the first free slot in the original tree.
- The free slot's genuine path in the tree **after** changing the predecessor.
- The source's nonzero key, strict predecessor/successor guard, and index bounds.

It derives all of `nf_insert`'s root checks, path lengths, success, and final
returned root. **No equality between a computed new root and an updated tree
root is assumed.** The free slot remains empty through the predecessor write
because its index differs from the predecessor's.

`RecordBinding` says each occupied leaf hashes its entire indexed record,
every unoccupied leaf is literal zero, and the record count fits the tree.
`twoWrites_preserves_record_binding` proves that predecessor replacement plus
append matches `NullifierTree.insertRecords` at every leaf, including all
unchanged and empty leaves. `nfInsert_record_root` combines that array binding
with the actual source root result.

Finally, `genuine_insert_refines_abstract` combines this deterministic proof
with N3's ordered-successor proof. A source-style insertion simultaneously
produces the derived new root, preserves tree/record binding and ordered
uniqueness, and performs exactly the abstract spent-key insertion. **Freshness
is derived from ordering and the predecessor guard, not taken as a premise.**

## Remaining authentication and implementation boundaries

The paths are genuine paths at the two specified snapshots. Turning an
adversary-supplied path that merely hashes to a committed root into such a
semantic opening still needs the named cryptographic authentication argument.
This supplement does not assume that argument or provide a global injective
finite hash. Binding source SHA-256 bytes to the generic compression and
proving the actual builder's `levels`/`by_value` caches implement this full
tree and record array remain implementation obligations. Parsing, note-tree
append, queue selection, and the whole Rust `run` refinement also remain open.

## Validation and integration

`lake env lean Tacit/MerkleRefinement.lean` passed on Lean 4.19.0. All 23 theorem
axiom dependencies were checked and are limited to the project's ordinary
Lean logical foundations. No custom axioms, proof holes, or native evaluation
proof shortcuts were introduced.

`Tacit.MerkleRefinement` is imported by the project root. All 23 theorem
descriptions and pinned source links are integrated into the main theorem map
and README index. The deterministic update gap is closed as stated above; the
source cache and cryptographic opening boundaries remain open.
