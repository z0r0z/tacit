# Remaining work after this checked partial handoff

## Tier A: implementation refinement and missing components

1. **A1:** extract/refine Rust `run`, `plan`, `effects`, `apply`, `pools_word` and `nf_tree` into the model. Finish the indexed-tree ordered-list invariant and its authenticated-opening refinement. The numerical rate bridge now includes fees/tips and arbitrary finite aggregation. The queue theorem is a safety statement with the implemented work cap; fair scheduling and eventual inclusion are separate.
2. **A2:** complete the bridge from every `eval` constraint to the semantic trace, including the real Poseidon2 AIR, field algebra, fixed-column commitment, live/empty slots and position-bit/nullifier linkage. Refine `shape.rs`, the decoder and public-value binding. Use the existing whole-integer-balance proof as a component of that work.
3. **A3:** instantiate the written Halmos refinement map and tie separate accounting/pending/binding models to Solidity execution. Prove exodus scaling, the one-time TAC denomination switch and exact token-transfer semantics. No new Halmos result is claimed in this delivery.
4. **A4:** formalize the real-log/radical equivalence and Rust resolver/float rounding; generalize beyond default height 21; bind the actual generated artifact and arities. Replace the known superseded batching expression and certify the actual union. The current package does not reproduce and validate every possible printed bit count in `params.py`.
5. **A5:** instantiate the finite oracle coupling with real/random-key probability games, prove the full side-information-aware KEM or ECDH guessing reduction, and account for the common entropy/HMAC derivation. A QROM version needs a different quantum argument.

These are outstanding proofs, not assumptions silently accepted by `lake build`.

## Tier B

**B1:** the exact feed-forward function and a quantitative-security interface exist in `Obligations.lean`. The next deliverable is an ideal-permutation collision/preimage reduction, including inverse access and the shared-mode interaction. Removing one construction-specific shortcut does not establish those bounds.

**B2:** import a suitably pinned proximity framework only after checking that it covers the concrete rate, folding, interleaving, masking and challenge distributions. Prove the arithmetic-to-theorem hypothesis map, including non-WHIR rows. The current exact certificates can discharge numerical subgoals afterward.

**B3:** formalize the deterministic key pipeline and its HMAC domain labels, then define the full public-view PRF games. Clarify that “one spend secret per seed” means a deterministic result; a function from seeds into finite digests cannot be assumed globally collision-free. Include exodus disclosure of bind/nk and the resulting nullifier linkage.

## Tier C

Keep `WholeTreeQuantumExtractability` and `RecursiveCompositionObligation` as open proposition definitions. Their game semantics must be instantiated against the same shared permutation and duplex. The whole-tree statement quantifies over every admissible adaptive quantum adversary and asks for an efficient straightline extractor with bounded failure, simulation error, commutation error and query cost.

The composition ledger includes the explicit shifts and coefficient from [CDHZ26, Theorem 10.6, March 2 revision, pp.72–73](https://opencryptology.org/2025/2166/versions/20260428T172000Z.pdf#page=73). The same-oracle and commutation hypotheses remain obligations. No numerical end-to-end bound is assigned without an actual graph/query census and the missing extraction/simulation proofs.

All research assumptions are centralized in [AXIOMS.md](AXIOMS.md). No Tier B/C claim is proved by merely constructing these interface types.
