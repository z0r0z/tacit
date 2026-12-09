# Remaining work after round two

This delivery contains **343 checked theorems**, including 208 additions to the
135-theorem round-one baseline. It closes mathematical M9 and adds substantial
implementation-directed slices. It does not complete L1, L2, L3 or L4 as a whole.
The task-by-task table in [README.md](README.md) and the named premises in
[AXIOMS.md](AXIOMS.md) define the scope. These are outstanding proofs, not axioms
silently accepted by `lake build`.

## N1 — field arithmetic and re-pin

**Delivered:** exact source pins, a kernel-checked proof that 2130706433 is prime,
integer Euclid's lemma, `Spend.noZeroDivisorsModP`, and an unconditional
`boolean_constraint_is_bit` field lemma. The shared application compressor is
`prefix8(P(x) + x)`.

**Remaining implementation boundary:** show that the source KoalaBear field
representation, operations and canonical conversions implement this modular
integer interpretation. Primality itself is no longer an assumption.

## N2 — complete the spend trace and verifier connection (L1)

The transcribed non-chip `eval` assertions now derive Boolean/range facts,
signed carry bounds, every arithmetic accumulator transition, final balance,
local live/empty/copy/public bindings and both position halves. The exact
128-by-14 fixed layout is compared to the unchanged Rust layout. Shape and
public-value encoding models also have checked lemmas; see
[SPEND_BRIDGE.md](SPEND_BRIDGE.md).

Next work:

1. Derive a satisfying canonical 128-row trace from actual accepted proof
   verification, accounting for the hiding expansion to 256 rows. Keep the
   proof-system soundness/extraction assumptions separate from implementation
   refinement.
2. Connect the committed preprocessing key and verifier's fixed columns to
   `FixedBinding`, including configuration and key/artifact identity.
3. Prove or explicitly instantiate the vendor chip interface for the exact
   KoalaBear Poseidon2 round constants and layers. `ChipCorrect` already implies
   the shared feed-forward `RowCorrect`; the vendor round constraints do not yet
   imply `ChipCorrect` in Lean.
4. Assemble the local consequences into the entire input/output/path witness
   relation (`InputWiring`, `PathRows`, roots and nullifiers). Position and
   conservation are available components; full witness reconstruction is not
   yet established. Preserve the source's salted-owner output witness semantics
   without strengthening it to knowledge of an owner preimage.
5. Refine actual Rust byte/field conversions and `relation.rs` parsing.
   Instantiate `SpendShape.CodecAccounting` for complete decoded proof values
   and the actual postcard reader, including canonical encoding, truncation,
   trailing data and variable-length fields. Shape metadata alone cannot
   identify proof bytes.

## N3 — complete Rust block refinement (L1)

Delivered slices include `effects` guards to pricing, all five flow columns,
checked pool settlement, finite aggregation, sorted-key duplicate refusal,
indexed immediate-successor preservation, and abstract spent-set histories.
The Merkle supplement also proves the two-write root update and complete
occupied/empty record-array correspondence for genuine paths. The updated-root
equation is derived, not a premise. See [ROUND2_N3.md](ROUND2_N3.md) and
[ROUND2_MERKLE.md](ROUND2_MERKLE.md).

Next work:

1. Refine complete `run`, `choose`, `plan` and `apply`, including success/failure,
   count parsing, list selection, actual pre-block pools and inputs to the
   numerical effects projection. Connect source count guards to the proved
   u128 accumulator bounds.
2. Prove that actual `NfTree.levels` and `NfTree.by_value` implement the full
   logical tree and indexed records, and connect SHA-256 byte encoding to the
   generic compression parameter.
3. Instantiate the authentication argument turning an accepted adversarial
   predecessor/path into genuine semantic openings at the old and intermediate
   roots. The deterministic update proof does not itself give hash binding.
4. Refine note-frontier append, recent-root tracking, migration grouping and
   output/list construction. Connect their digests to N4 under computational
   hash binding.
5. Refine forced queue/cap/skip decisions. Preserve the actual guarantee:
   reach all overdue entries or meet the 16-read cap, subject to skips.
   Eventual execution requires separate scheduling/progress assumptions.

## N4 — finish the public interface connection (L1/L2 slices)

**Delivered:** exact 18-word / 576-byte layout, injectivity in all bounded
fields, word-12's 4/20/8-byte split, pool/cap lane packing, seven list tags,
counts and record widths, and injectivity of the list-hash preimages.
Rust encoder/decoder and reviewed Solidity numeric-adapter comparisons pass.

**Remaining:** connect these hand models to compiler/EVM semantics and actual
upstream/downstream use; prove the seven actual list producers and hash calls
use the modeled preimages. The differential harness covers statement bytes and
decode behavior, not SHA-256 or the seven list implementations. Digest equality
requires computational binding when used to identify lists. It is not an
unconditional injectivity property of a finite hash.

## N5 — finish contract refinement (L2)

The new proofs derive pending/owed aggregates from finite individual records,
cover successful deposit/consume/reclaim/credit/withdraw projections, prove the
freeze cap and exodus rounded-payout bound, derive the old reserve premise,
and cover commit/bind timing, skip/stuck arithmetic and one-time TAC supply.
See [ROUND2_STATEMENT_CONTRACT.md](ROUND2_STATEMENT_CONTRACT.md).

Next work:

1. Link finite record indices to distinct authenticated storage keys. Pending
   amounts are reconstructed from deposit keys; prove consumed keys name the
   same amounts. Preserve units: pending/inChain use value units, owed/credits
   use base units, and `UNIT = 10^10` connects them.
2. Refine every guard, storage write and revert path of complete `land`,
   `force`, governance and the other entry points. Model token calls,
   reentrancy/revert atomicity, checked uint arithmetic and supported transfer
   behavior. No new Halmos or EVM execution result is claimed here.
3. Establish authenticated frozen-state and note/share semantics, the initial
   `inChain = frozen pool` relation, and the actual quotient supplying accepted
   exodus units. The scaling theorem does not prove note ownership/membership
   or nullifier absence.
4. Discharge source timestamp narrowing conditions (`2^40`/`2^64`), zero-sentinel
   interpretations and positive first-commit time.
5. Extend histories with currency-indexed physical balances or an explicit
   one-time currency replacement. `switchTac` preserves liabilities and mints
   exact backing, but generally changes active-token cash and cannot be the
   old unchanged-cash `Step.other`. [FINDINGS.md](FINDINGS.md) gives the concrete
   accounting counterexample and proposed repair.

## N6 — security formulas, resolver and composition

**Delivered:** selected actual resolver bodies executed for four profiles over
heights 4–26; 50 returned configurations, 138 query minima and 547 fold floors;
kernel certificates and independent 100-digit numerical comparisons; explicit
finite-event union theorems. The standard pinned PCS still fixes height 21.
The generalized table has a 111-bit fold at core height 26, so a universal
112-bit fold claim is false. See [validation/round2-security.md](validation/round2-security.md).

Next work:

1. Prove the real-logarithm and positive-radical equivalence of the displayed
   expressions and integer certificates. The algebra is documented, but the
   real-analysis theorem is not in the Std-only project.
2. Refine actual Rust floating-point behavior, resolver control flow and all
   intended environment overrides. Executing unchanged bodies with explicit
   default-only harness inputs is evidence, not a formal compiler theorem.
3. Supply the precise corrected batching expression, arities, hypotheses and
   proximity theorem. The public guide's rounded numbers are insufficient.
   The example 27-event union has an explicit assumed batching floor of 114;
   only the conditional sum and count bound are proved.
4. Bind every component, transcript, challenge distribution and generated
   verifier artifact to the actual protocol. Account for all required events
   before assigning a protocol union bound. The dyadic normalization premise
   and each per-event probability bound must be instantiated.
5. Justify grinding credit, mask/leaf-guess entropy and nominal security
   conventions cryptographically. A scalar count is not a simulation theorem.

## N7 and L3 — cryptographic reductions

The existing classical memo coupling remains a useful reduction component.
Instantiate its actual/random-key games, side-information-conditioned guessing
bounds, ML-KEM/ECDH reductions, common-entropy HMAC hybrids and implementation
encoding. Its classical finite-query bound is not a QROM result.

The feed-forward construction is now shared by the circuit model and research
interfaces. Still prove ideal-permutation preimage/collision bounds with forward
and inverse access and all uses sharing the same permutation. Proximity and
wallet unlinkability reductions remain separate obligations. No new L3
security reduction is delivered in this round.

## L4 — quantum extraction and recursive composition

Keep `WholeTreeQuantumExtractability` and `RecursiveCompositionObligation` as
uninstantiated proposition definitions. Supply quantum game semantics, one
efficient straightline extractor, compatible shared-oracle simulation,
commutation losses, actual recursion graph and complete query census before
assigning an end-to-end numerical claim. The existing composition ledger records
the cited theorem's coefficients; it does not prove that theorem or its Tacit
instantiation. All research assumptions remain centralized in [AXIOMS.md](AXIOMS.md).
