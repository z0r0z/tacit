# Remaining work after round three

This handoff contains **569 checked theorem declarations**, including 226 additions to the merged 343-theorem baseline. It closes substantial mathematical and implementation-directed slices. It does not complete all of claim levels L1–L4. [AXIOMS.md](AXIOMS.md) names the explicit boundaries; [README.md](README.md) identifies the delivered scope.

## 1. Final release identity

Source pins are current, but the brief marks vk-map, program keys, pins.json and generated entry code hash pending. When final inputs exist, compare source hashes, actual stage plans/step count, program/public-statement keys, recursion configuration and stripe counts. Recompute the frozen schedule digest and repeat the reported begin gas measurement on the actual release artifact. The current compiled templates and fixture plans are not substitutes for those identities.

## 2. Settlement: remaining implementation and progress connection

Delivered: per-index statement/state records, clear-before-advance, transactional rollback, final ACCEPT-only verification, monotone verified state, valid-prefix order/no-skip, caller neutrality and per-incarnation replay refusal. A new begin may recreate a record. The supplied harness imports actual `ZkStreamBase` and defines ten checks.

Remaining: source-to-EVM storage/call semantics, cryptographic local key binding, real stage/plan correctness, final release identity and user-run symbolic execution. To claim stronger stranger non-griefing, show that any accepted continuation is uniquely determined or remains extendible to valid completion; add transaction availability and gas assumptions. Permissionless access alone does not prove this progress property.

## 3. Funds: remaining contract connection

Delivered: arbitrary finite currency-aware histories conserve funding and payouts, preserve active liability backing, include one-time guarded TAC replacement and preserve old-token donations. Separate freeze/exodus lemmas bound note credits while protecting covered pending/owed amounts. Guarded financial entry points, ordered financial land lists and rollback refine this model. Skip-only accepted landing updates the casted last-landed time and keeps the time-triggered exodus condition closed for the stated interval.

Remaining: full Solidity/EVM execution correspondence; actual storage enumeration; proof/owner/commitment/hash authentication; all governance, reentrancy and external-token interactions; concrete deployment constructor parameters; and timestamp/cast bounds. Exact-transfer/fresh-mint semantics are named assumptions. Fee-on-transfer behavior, unrecorded adverse rebases or malicious extra debits cannot be covered by ordinary balance equations without additional modeling. The five actual-contract financial/liveness specifications are compiled; Halmos/Kontrol runs are still the next gate.

## 4. Current parameter and paper connection

Delivered: exact Theorem 4.4 multiplicity, ceilings, domains and raw-floor checks; rejection of theorem m=1; current Rust fragment outputs; independent calculator snapshot/reconciliation; minimal query counts; and explicit sufficient finite interpolation witnesses for four curve batching caps. Historical fixtures are labeled historical.

Remaining decisions and proofs:

1. Connect private binary folds to the intended polynomial coefficient count. The source holds a rate fixed; the calculator holds a coefficient count fixed. Their declared results differ, and both interpretations are recorded.
2. Resolve the final-mix coefficient-count/degree convention against the actual polynomial, where source K=58 and calculator K=59.
3. Justify the source's smaller curve challenge degree by another construction, or adopt/derive a sound bound with an explicit interpolation witness. The conservative witnesses supplied here clear 112 raw bits but do not prove that the source's larger reported bits are theorem-backed. Failure of this sufficient test is not a lower bound on all possible interpolants.
4. Formally connect the integer inequalities to real roots/logs, the paper's linear algebra and coding theory, the finite field/challenge distribution and Rust f64 branch decisions. At present this application is conditional and explained in the parameter report.
5. Bind parameter tables to final keys/configuration and actual stripe counts. Assemble the complete current event budget, with recursion, transcripts and all non-WHIR terms. The Q6 conservative curve floor 113 does not instantiate the historical conditional 114-bit batching premise. Raw per-term floors do not by themselves prove a whole-protocol bit claim.

## 5. Full block, builder and adversarial opening connection

Delivered: source-directed own-before-queued selection, proof/cap/conflict branches, order-preserving selected queues, key freshness/no-duplicate facts, selected effects and numerical settlement/rate consequences. Builder cache writes derive all mathematical ancestor levels and the two-write witness root; complete record/map/order/uniqueness invariants hold from sentinel genesis through arbitrary finite fresh histories. Exact-height accepted openings now imply genuine leaf/path or a concrete encountered compression collision, and successful insertion implies fresh key or a record/path collision.

Remaining: complete Rust `run`/`plan`/`apply` parsing and return-state correspondence, actual count-to-overflow bounds, note frontier/appends, public list/anchor/migration outputs, exact stored pre-block inputs and guest execution. The complete cache algorithm uses a mathematical level representation; Rust Vec layout and BTreeMap predecessor semantics are representation boundaries. Adversarial authentication still needs actual byte/hash correspondence and computational collision bounds. The new deterministic reduction does not establish a quantum extractor or full adversarial insertion history security.

## 6. Spend AIR, trace and byte codec

The earlier source-ordered non-chip AIR, canonical limbs/carries, integer conservation, selectors, positions, fixed layout, shape metadata and public encoding remain checked. Mathematical KoalaBear primality/no-zero-divisors remains closed.

Still open: accepted proof to canonical satisfying trace; fixed-column/key identity; exact vendor Poseidon2 round constraints; full witness assembly and root/nullifier relation; and concrete Rust/serde/postcard decoding, variable lengths, canonical encodings, truncation and trailing-data semantics. This round does not close the requested byte-codec refinement. Existing encoding comparisons are finite executable evidence.

## 7. L3/L4 cryptographic research

The classical memo coupling and finite-count components remain available. Real memo secrecy still needs correlated-entropy/HMAC/ML-KEM/ECDH game instantiation. Application hash security needs a shared ideal-permutation treatment of `prefix8(P(x)+x)` and the duplex. Whole-tree extraction, quantum Fiat–Shamir, masking/PRG hybrids, recursion composition and wallet unlinkability remain uninstantiated research obligations. No quantum or end-to-end cryptographic security claim is made.

## Recommended next bounded pass

Run the 15 supplied symbolic checks on the pinned compiler/source and retain solver/runner versions and results. Finalize release artifacts and resolve the three parameter interpretation issues before publishing protocol-level bit figures. Then extend full block state and byte-codec correspondence, reusing the existing selector/cache/record, opening-or-collision and arithmetic lemmas.
