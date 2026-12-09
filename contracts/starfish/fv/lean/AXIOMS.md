# Axioms, hypotheses, and the implementation boundary

This project distinguishes three things: logical axioms used by Lean proofs; explicit premises of model theorems; and unproved obligations needed to apply those theorems to Tacit. A clean build establishes only the statements Lean actually checks.

## 1. Complete logical axiom list

There are **zero project-defined Lean axioms**. Every theorem is checked for its transitive axiom dependencies by `scripts/audit_axioms.py`. The complete per-theorem output is [validation/axioms.txt](validation/axioms.txt). The only permitted logical foundations are:

| Lean axiom | Meaning | Real-world interpretation |
|---|---|---|
| `propext` | Logically equivalent propositions are equal. | A foundation of the logic, not an assumption about Ethereum or cryptography. |
| `Classical.choice` | A value can be chosen from a nonempty type. | Classical mathematical reasoning; it does not assert an efficient algorithm or extractor. |
| `Quot.sound` | Equivalent representatives have equal quotient values. | A foundation for quotient reasoning in the library. |

The project uses no `sorry`, `admit`, `sorryAx`, custom `axiom`, `native_decide`, or `unsafe` proof shortcut. Closed certificates use kernel-reduced `decide`; arithmetic tactics generate proofs checked by Lean. Lean 4.19.0's kernel and correctly functioning execution hardware remain part of the checking trust base. The source-alignment and differential scripts are evidence about implementation correspondence, not additions to Lean's logic.

## 2. Explicit model and implementation hypotheses

These are theorem parameters or restrictions of a modeled successful transition, not global axioms. Round two derives several former hypotheses from source-directed transcriptions. **A transcription still needs the stated Rust/Solidity semantic correspondence.** No theorem obtains source correspondence merely from a matching source hash or finite test.

| ID | Premise / round-two status | Real-world fact needed |
|---|---|---|
| M1 | `Block.apply`/`run` successful natural-number flows. `BlockRefinement.effectsArithmetic`, `collect` and `applyPool` now derive the numerical projection. | Actual decoded values, asset index, pre-block pool, body comparison and deposit key are the projection inputs. Complete Rust `run`/`choose`/`plan`/`apply`, queue/caps, note append and migration/list effects still need refinement. |
| M2 | Price inequalities are **derived** from transcribed effects guards, cover/pay/tip arithmetic and finite aggregation. | The fields are the actual source u64 values; source failure/success and u128 operations correspond to the arithmetic projection. The u128 bound assumes at most two u32-counted lists of u64 entries; the parser-to-count connection remains. |
| M3 | Ordered/unique indexed records, genesis, strict predecessor tests and accepted insertions. The record invariant and abstract spent-set refinement are proved. | `OpeningBinds` authenticates one predecessor opening against the actual occupied record, without assuming a globally injective hash. `MerkleRefinement` derives the new root and complete record-array binding from genuine predecessor and free-slot paths at the original and intermediate snapshots. Deriving those paths from adversarial accepted witnesses, SHA-256 byte correspondence, and actual builder-cache refinement remain. See `ROUND2_N3.md` and `ROUND2_MERKLE.md`. |
| M4 | Canonical unsigned fields and fixed-width big-endian bytes in `Statement`. The complete 18-word encoding and seven list preimages are injective. | Rust array/u64 byte operations and Solidity ABI/shift/cast semantics correspond to the transcription. Seven digest fields are actual list hashes. Digest equality needs computational binding when used to identify preimages; no finite hash is assumed globally injective. |
| M5 | Actual capped queue guard, ordered timestamps and judged time. | Authenticated queue hash, force delay, slack, explicit skips and source queue bookkeeping. The 16-read exception is retained. Eventual execution still requires progress/scheduling assumptions. |
| M6 | Per-asset contract bookkeeping and successful transfers. `ContractRefinement` derives aggregate changes from finite record sums for deposit, land consumption, reclaim, credit and withdraw. | Finite indices enumerate distinct authenticated storage keys/addresses. A pending amount is reconstructed from its authenticated deposit key, not stored in `Pending`; this reconstruction must identify the amount being consumed. Pending/inChain amounts convert with `UNIT=10^10`; owed records and exit credits are already base units. Actual token transfers supply the cash equations, and Solidity checked arithmetic/revert atomicity must match successful natural-number updates. |
| M7 | The old `paid ≤ reserved` exodus premise is **derived** from `held ≤ pool*UNIT` and the source rounded scaling formula. Aggregate accepted payouts are bounded by `held`. | Frozen pool/state authentication establishes initial `inChain = pool`. Source checked subtractions match `takeUnits`. Note membership, nullifier absence, owner binding and the share-to-units quotient supply the accepted `units`; those authentication/share semantics are not proved by the scaling lemma. The observed freeze balance must cover pending/owed funds to conclude their coverage; later negative rebases are not excluded by arithmetic. |
| M8 | Earliest eligible binding, first nonzero commitment, and consumed-instance uniqueness. Source-style bind guards now refine the reference binding update. | Authentic commitment and owner association; allowed destination and zero-address sentinel mapping; source times below `2^40`/`2^64` so narrowing casts preserve them; positive first-commit time for the zero sentinel. Re-funding the same key creates a new instance outside the repeated-consumption theorem. |
| M9 | **Closed mathematical obligation.** `KoalaBear.prime` proves p=2130706433 prime; `Spend.noZeroDivisorsModP` follows; no field-fact argument is required by `boolean_constraint_is_bit`. | Rust KoalaBear's canonical interpretation must still implement integer arithmetic modulo p. This is a representation/implementation boundary, not an unproved primality premise or cryptographic assumption. |
| M10 | `SpendAir.Eval` faithfully transcribes the source polynomial assertions. Canonical rows plus exact fixed columns imply limb bits/ranges, carries, accumulation, conservation, local selectors/wiring and position accumulation. | `Trace` means an actual satisfying canonical 128-row trace, with each fixed row equal to `layout`. Fixed-column commitment and verifier-key binding, source field-expression interpretation, public-value decoding and accepted-proof-to-trace soundness must be supplied at their stated interfaces. Decoder/shape lemmas cover the explicit hand models, not the Rust/serde parser semantics. |
| M11 | `SpendAir.ChipCorrect` implies `Spend.RowCorrect` for the **shared actual feed-forward construction**. | The vendor Poseidon2 AIR must make its final round columns equal the exact 16-lane permutation of the row input, with the KoalaBear constants/linear layers and configured round counts at the locked Plonky3 revision. The add-back uses the same input lanes, modulo p. Low-level vendor round constraints are not themselves proved in Lean; tests of honest traces cannot establish adversarial soundness. |
| M12 | The original height-21 tables remain certified; `ResolverFixtures` certifies 138 query counts and 547 fold floors from observed resolver outputs at heights 4–26. | The harness executes selected unchanged bodies with explicit field constants, default-only environment accessors and no test hooks. Its source comparison and compiler are evidence, not a formal execution theorem. Standard production PCS fixes height 21; returning another height from the resolver does not show that a deployment uses it. No all-overrides or all-heights 112-fold claim is made. |
| M13 | One-time TAC switch and replacement supply are separate contract lemmas. | Successful creation produces a fresh address distinct from original TAC and mints exactly the computed liability supply to the chain. A currency-indexed/rebased cash and ghost-accounting projection is still required to include switching in whole histories. It is not `Contract.Step.other`. |
| M14 | `SecurityComposition.Component.valid` supplies per-event bounds; Q6 conditional union assumes the enumerated budgets, including a 114-bit batching bound. | Each event must correspond to the actual protocol and its probability theorem. The supplied guide reports corrected rounded batching numbers but no precise expression/hypotheses. This package does **not** prove that batching premise. The normalized finite-tape theorem explicitly requires a sample list of length 2^300; choosing a denominator is not proof that an arbitrary experiment has that distribution. |

Canonical range conditions, list lengths, positivity, nonzero denominators, sortedness, source success guards, and initial-state equations remain explicit in the Lean signatures. They have their ordinary mathematical meanings; none is replaced by an undocumented inference about program execution. Honest trace/byte/hash equality in a test corpus does not discharge a universal authentication premise.

The model is applied separately to each asset. The record enumeration must respect the source asset mapping. TAC switching changes the active currency and is deliberately excluded from unchanged-currency deposit/donation history claims until M13 is refined.

## 3. Memo combiner: exactly what is conditional

`Memo.eval_patch_of_not_queried` is an unconditional deterministic theorem about a terminating **classical** adaptive oracle program. `Memo.either_component_bound` is a finite-tape counting theorem: if the query-hit count for either secret component is bounded, the disagreement count between an oracle and its single-point replacement obeys the same bound. `acceptance_count_bound` relates any coupled Boolean acceptance counts to disagreements. `union_guess_bound` supplies the finite union bound from per-query bounds without requiring independent query events.

Applying this to secrecy of the actual 256-bit memo key needs all of the following:

| ID | Required assumption/unfinished step | Meaning |
|---|---|---|
| H1 | Classical random-oracle experiment and coupling | Instantiate SHA-256 at the complete encoded input with a uniformly sampled oracle; establish that the real and random-key games correspond to the worlds in `Memo`. The lazy-sampling probability argument is not formalized here. |
| H2 | Either-component unpredictability | Bound the probability of guessing one component **conditioned on the other component, ephemeral key, scan key, KEM ciphertext, full public transcript, and other correlated outputs**. Merely calling a value “hidden” or withholding it is insufficient. |
| H3 | ML-KEM/ECDH reduction | Derive H2 from the chosen ML-KEM-768 or ECDH assumption in the actual passive or active game, with explicit computational loss. A 33-byte compressed ECDH point does not supply 264 bits of entropy. |
| H4 | Shared-entropy and PRF hybrid | `seal` derives both branches from the same 32-byte entropy with HMAC domain labels. Justify the joint distribution and leakage behavior, including the pad and published key/ciphertext; independent branch entropy cannot silently be assumed. |
| H5 | Honest encoding and implementation refinement | The fixed-length Lean input matches the slices supplied by `seal`/`open`, and Rust's SHA-256 helper hashes their ordered concatenation. The Lean encoding is proved injective and 1241 bytes long; SHA-256 itself is abstract. |
| H6 | Quantum extension, if desired | Replace the classical query/coupling argument with a quantum oracle proof and its losses. The classical q/N count bound is not a QROM theorem. |

Thus A5 is a checked reduction component with explicit missing instantiation, not a completed end-to-end combiner-secrecy theorem. HMAC encryption/tag security and recipient anonymity are additional claims outside this module.

## 4. Proof acceptance and cryptographic hypotheses

The following are **not used to prove the model/arithmetic theorems**. They would be needed to promote model claims to the protocol:

| ID | Obligation | Real-world assumption or missing proof |
|---|---|---|
| P1 | Accepted spend proof implies a satisfying AIR trace, with the intended public statement. | Spend proof-system soundness and public-value/Fiat-Shamir binding, exactly the separate hypothesis requested by A2. Knowledge claims need the corresponding extraction property. |
| P2 | Accepted block legs imply execution of the intended block program on the intended inputs. | zkVM soundness, public-word binding, program-key binding, and artifact/deployment identity. Redundancy between two legs does not prove program correctness. |
| P3 | Bytecode and runtime refinement | Rust/guest toolchains, solc, EVM semantics, Ethereum consensus and permitted external-token behavior. None is formalized by these Lean models. |
| P4 | Security-error interpretation | The modeled query, fold, OOD, batching and mask expressions must be justified by the correct soundness theorems with their hypotheses. Integer certificates and conditional finite-event union bookkeeping do not establish those theorems. |
| P5 | Real-analysis and floating-point correspondence | Establish positive-root/logarithm transformations and refinement from the f64 resolver to the exact comparisons. Numerical Decimal agreement is not this proof. The generic `floorBits_exact_lower` cardinality bound is already proved without logarithms. |

## 5. Tier B/C research assumption list

`Tacit/Obligations.lean` contains proposition definitions and abstract game interfaces. **There is no instance or theorem asserting these propositions.** This is the requested list without admitted proof terms; it is not a formal quantum-semantics development.

| ID | Open obligation | Required interpretation |
|---|---|---|
| Q1 | Ideal-permutation abstraction | Analyze the real Poseidon2 instance against **one shared** ideal permutation, with forward and inverse access. Leaf hashing, feed-forward nodes and the duplex cannot be replaced by independent random oracles without a separate joint argument. |
| Q2 | Feed-forward compression security | Instantiate `FeedForwardSecurity` for `prefix8(P(x)+x)` with valid collision/preimage games and quantitative bounds. No such bound is asserted here. |
| Q3 | Whole-tree quantum extraction and simulation | Instantiate `WholeTreeQuantumExtractability` for the exact prehashed tree, unsalted leaf distribution, openings and shared duplex, with one efficient straightline extractor, simulation/commutation bounds and query costs. |
| Q4 | Quantum Fiat-Shamir and masking hybrids | Prove the appropriate multi-round transcript reduction; justify real mask-seed PRG expansion, OOD/joint-mask invariants and programmed-oracle simulation. Numerical entropy budgets do not supply these arguments. |
| Q5 | Recursive composition | Supply the actual recursion graph, compatible relations, a common emulated oracle, commutation conditions and all verifier/extractor/relation-decider query counts. `composedExtractionNumerator` records CDHZ26 Theorem 10.6's shifts, doubled extraction terms and commutation coefficient; the theorem and its Tacit instantiation are not proved here. |
| Q6 | Proximity soundness | Instantiate `ProximitySoundness` for the exact WHIR/FRI schedule and every non-WHIR reduction. The acknowledged superseded batching row must be replaced with its precise justified bound; the conditional union bookkeeping does not supply it. |
| Q7 | Wallet derivation unlinkability | Instantiate `WalletKeyUnlinkability` under HMAC-PRF and seed assumptions with all published/revealed values in the game. Deterministic derivation is not injectivity across different seeds or unlinkability. |

None of these uninstantiated obligations is asserted by a theorem in this package.
