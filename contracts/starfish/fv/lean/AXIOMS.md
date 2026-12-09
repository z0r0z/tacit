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

## 2. Explicit model hypotheses

These are theorem parameters or restrictions of the modeled transition relation. They are not installed as global axioms.

| ID | Premise and affected results | What must hold in the implementation |
|---|---|---|
| M1 | Successful `Block.apply` and `Block.run` over natural-number flows. | Rust decoding, `effects`, cumulative u128 arithmetic, migrations, tips, and output conversion must produce precisely these flows. Model `run` is not Rust's byte parser. |
| M2 | `Block.Priced`, or executable `Conformance.covers`/`pays`/`tip` premises used by `Pricing`. | Correct pre-block virtual rate; all burns, exits, paid tips and retained tips classified correctly. Numerical cover/pay/tip implications and arbitrary finite aggregation are proved; extraction from full Rust `apply` is not. |
| M3 | Abstract spent-set membership and accepted insertions. | Indexed Merkle predecessor witnesses authenticate actual records, preserve the ordered successor-list invariant, and correspond to the abstract set. No global injectivity of a finite hash is assumed. |
| M4 | Equal unhashed record inputs, fixed field widths, and ordered numerical lanes. | Big-endian encoding and Solidity ABI agreement must be refined. Computational collision binding is needed when replacing input equality with equality of SHA-256/Keccak/Poseidon digests. Encoding injectivity alone is not hash collision resistance. |
| M5 | Queue guard applied to ordered `dueAt` values and already-computed `judged` time. | Correct timestamps, authenticated queue hash, force delay, slack, skip timing and backlog guards. The 16-read exception is modeled. Eventual execution requires additional scheduling/progress assumptions and is not proved. |
| M6 | `Contract.Step` successful transitions and zero initial ghost counters. | Per-asset escrow operations, pending slots, `UNIT` conversion, external transfers and reverts must refine the model. Transfers change balances exactly as recorded; no asynchronous negative rebase. Positive donations are modeled. Governance/TAC switching needs its own refinement. |
| M7 | Exodus payment does not exceed its reserved base-unit value. | Frozen-rate scaling, note authorization, nullifier absence and `exodusHeld` arithmetic must justify that premise. The model records a haircut but does not prove the source payout calculation. |
| M8 | Eligible authenticated binding candidates; consumed pending slots not re-funded during the repeated-consumption claim. | Commitment and owner authentication, reveal/settlement delays, and relation of pending slots to aggregate counters. Equal-time candidates cannot replace an incumbent. A later new funded deposit is a different instance. |
| M9 | `Spend.NoZeroDivisorsModP` in `boolean_constraint_is_bit`. | A missing mathematical lemma about the concrete prime field, plus a refinement from the Rust field representation. This is not a new cryptographic hardness assumption. The proof is conditional until that lemma/refinement is supplied. |
| M10 | `Spend.ModEq`, canonical cells, raw local constraints, fixed signs and copy wiring. | Every actual `eval` constraint must imply the modeled congruence/row relation. The full AIR, fixed-column commitment, decoder, live/empty selectors and position-bit linkage have not been extracted. |
| M11 | `Spend.RowCorrect compress row` for each hash row. | Plonky3's Poseidon2 AIR must enforce the intended compression. The wiring theorem is valid for any function `compress`; its local row-correctness premise is not a proof of the Poseidon AIR. |
| M12 | Default security-table geometry at stacking-height logarithm 21. | The hand-transcribed schedules must match Rust's resolver, actual field/domain parameters and deployed artifacts. Source hashes are checked; general Rust/float refinement, other heights and overrides are not. |

The same M6 accounting model is applied separately to each asset. Authentic mapping from source asset identifiers to those separate books is a remaining refinement step.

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
| P4 | Security-error interpretation | The modeled query, fold, OOD, batching and mask expressions must be justified by the correct soundness theorems with their hypotheses. Integer certificates do not establish those theorems. |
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
| Q6 | Proximity soundness | Instantiate `ProximitySoundness` for the exact WHIR/FRI schedule and every non-WHIR reduction. The acknowledged superseded batching/union row must be replaced with a justified bound. |
| Q7 | Wallet derivation unlinkability | Instantiate `WalletKeyUnlinkability` under HMAC-PRF and seed assumptions with all published/revealed values in the game. Deterministic derivation is not injectivity across different seeds or unlinkability. |

No axiom in this list licenses a “proven post-quantum” claim.
