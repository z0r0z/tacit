# Round-three nullifier builder cache refinement

Source: [nf_tree.rs](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/nf_tree.rs) and [nf_insert](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/block/src/lib.rs#L325-L347). The 31 theorems in `Tacit/BuilderCache.lean` extend the round-two indexed-record and genuine-path Merkle results. They are handwritten source-directed models, with explicit Rust representation boundaries.

## What is derived

A sparse level models the observable `get`, resize, default fill and overwrite behavior. `read_putLevel` proves that one write changes only its target; `putLevel_refines_update` connects it to the logical leaf-array update. The recursive cache stores every ancestor level explicitly. Its `put` operation reads the current sibling, computes the ordered parent using index parity, writes it and recurses. The proof `put_build` derives equality of every resulting level with the full mathematical tree update. Consistency is a precondition at the initial cache, then an invariant derived after each write.

The value-to-index map has an exact bidirectional binding to all occupied records. The predecessor rewrite leaves its value entry unchanged; the appended fresh record adds exactly one new value. A greatest strict predecessor, together with ordered immediate successors and freshness, implies the verifier's strict-between test.

The witness follows source order: read the predecessor path, perform the predecessor write, read the free-slot path from that intermediate cache, then append the new leaf. `builder_witness_verifies` proves that this witness passes the modeled `nfInsert` and returns the actual updated cache root. The new-root equation and intermediate-path authenticity are conclusions, not premises.

`initial_wellFormed` starts with the sentinel record and its actual first write. `reachable_wellFormed` carries cache consistency, complete record-leaf binding, map binding, successor ordering and uniqueness through any finite guarded insertion history. No fixed history length or loop unwind limit appears. Capacity remains bounded by the source depth 32, and each step requires an available next slot.

## Explicit boundaries

- `SparseLevel` models observable reads and writes, not Rust allocation or memory layout. The connection from Rust `Vec` indexing/resizing to this model is reviewed source correspondence.
- The recursive cache proves the ancestor loop at arbitrary depth. The storage-layout connection between the source's separate vectors and these mathematical levels remains a representation obligation.
- `GreatestBelow` expresses the result of `BTreeMap::range(..value).next_back()`. The Rust standard library's tree-ordering implementation is not proved here.
- Honest insertion requires a fresh value. Source `NfTree::insert` does not itself reject duplicates; the verifier's strict-range duplicate refusal is a separate round-two result. No claim that unchecked builder calls preserve uniqueness is made.
- Hash compression is an arbitrary deterministic function in these lemmas. No global injectivity is assumed. SHA-256 byte semantics and authentication of adversarial openings are separate obligations/results, not consequences of cache correctness.
- Existing differential evidence executes the unchanged Rust nullifier builder and verifier for 768 cases, including 64 accepted insertions, with concrete SHA-256 oracle values. It checks accepted/rejected outputs and roots, not universal equality of every internal vector cell.

## Apply the result

Use `WellFormed` for the full builder state. Supply the actual map-selected predecessor, capacity and freshness premises, and use `insert_preserves_wellFormed` for each accepted construction. `fresh_builder_witness_verifies` provides the verifier/root connection at that step. Source extraction, compiler correctness and cryptographic authentication must remain separately named.
