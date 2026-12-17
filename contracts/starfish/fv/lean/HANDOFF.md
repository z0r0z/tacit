# Round-five agent handoff

## Delivery and exact prerequisite

This package completes the requested model review and source repin for the ten drifted files after `4d812ae55`. It is based on **`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`**, the reviewed `starfish-spec` snapshot, and uses local branch **`proof/lean-round5-2026-12-10`**. The accompanying top-level `DELIVERY.json` records the actual deliverable commit and tree without embedding a self-referential commit ID here.

The final development has **833 kernel-checked theorem declarations**. It starts from a 760-declaration baseline, including the 17 upstream cost/refund additions, and updates the changed source interfaces with new or revised results. Obsolete freeze/security names are retired explicitly in the domain maps and reports. All 35 local source inputs were compared with the reviewed Git bytes: exactly ten hashes changed and 25 did not. All 46 external inputs retain their own immutable revisions.

## Import and validate

Use an existing Tacit clone containing the exact prerequisite commit:

```sh
git bundle verify ../tacit-v2-lean-round5.bundle
git fetch ../tacit-v2-lean-round5.bundle \
  refs/heads/proof/lean-round5-2026-12-10:refs/heads/proof/lean-round5-2026-12-10
git switch proof/lean-round5-2026-12-10
cd contracts/starfish/fv/lean
python3 scripts/setup_symbolic.py
python3 scripts/setup_pin_checker.py
python3 scripts/validate.py --clean --fetch-external \
  --solc "$PWD/.cache/tools/solc-0.8.39" \
  --cast "$PWD/.cache/tools/cast-v1.10.1"
```

Use another destination branch name if that branch already contains unrelated work. The bundle contains this round’s changes relative to the prerequisite, not all upstream history. The ZIP preserves the repository layout for the proof project, local source inputs, focused block/spend/vendor crates, pin tools, pinned Solady files/licenses, CI workflow, validation evidence and manifest. Compiler binaries, dependency caches and build outputs are excluded.

Tools are Lean 4.19.0, Rust 1.100.1, Python 3, solc 0.8.39, Solady v0.1.26 and Foundry cast 1.10.1. Setup helpers support Linux x86-64. The full validation may download immutable dependencies; the Lean build is offline after installation. A local validation pass is not a hosted CI or symbolic solver result.

## Changes to preserve

| Area | Current model/evidence | Boundary |
|---|---|---|
| Deposit record and pool intake | Original funding remains in the authenticated record; rounded-up share cost enters the pool; the difference is the refund. Existing rate proofs remain valid. | Source arithmetic and guarded projections; full parser/hash/guest/EVM refinement remains. |
| Land accounting | Full pending funding is consumed, cost becomes in-chain backing, refund becomes the named recipient’s owed credit, with explicit UNIT scaling and rollback. | Storage/authentication, checked-machine and exact-token correspondence remain named premises. |
| Early reclaim | Current/previous caps apply to share cost and preserve the one-hour transition boundary. | Record, asset, time and token inputs must match actual storage. |
| Freeze | The current queued head’s age controls eligibility. A recent landing alone does not restart its clock. Advancing to a younger head can change eligibility. | Eligibility does not imply transaction submission, authentication success or scheduling fairness. |
| Bind commitment | Chain ID is included in the preimage and commitment lookup. | Preimage distinction and explicit pairwise noncollision; no global Keccak injectivity. |
| Spend/codec | Query count is 32 throughout. Actual relation description, literal and pin agree; the corpus uses current shape bounds. | No valid-proof generation or full accepted-language equivalence is claimed. |
| Wallet | Only signature-root documentation changes; non-doc-comment bytes match the prior file. | Correct v2 message selection and key secrecy remain external. |
| Pins | All requested source hashes are current; runtime fixture equality is checked using Ethereum Keccak. | Observed pins do not establish independent generation or deployed identity. |

The numeric spend results distinguish three questions: with 20 query-grinding credit bits, the DKT26 list-decoding optimum has floor 113 at m9; removing credit at that same m gives floor 93; reoptimizing with zero credit gives floor 95 at m128. The BCIKS20 comparison remains floor 96. These are minimum-of-terms arithmetic results, not whole-protocol or quantum-security figures.

## Read these files first

- `README.md`: current overview and complete theorem index.
- `ROUND5_BLOCK.md`: source effects, record/funding split and finite Rust comparison.
- `ROUND5_CONTRACT.md`: cost/refund accounting, reclaim, freeze and bind interfaces.
- `ROUND5_SPEND_SECURITY.md`: query/relation/codec change, exact accounting and optimization conventions.
- `ROUND5_SOURCE_STATUS.md`: every drift classification and artifact scope.
- `ROUND5_SYMBOLIC.md`: 21 current specifications and their exact limits.
- `AXIOMS.md`, `LIMITATIONS.md`, `FINDINGS.md`, `REMAINING.md`: logical premises, implementation boundaries and retained open work.

`validation/round5-source-review.json` holds the ten before/after hashes and the 25 unchanged paths. Current theorem and axiom inventories are `validation/theorems.json` and `validation/axioms.txt`. `validation/verification.log` records the clean aggregate run and actual command exits. New per-domain JSON/logs retain the current source hashes and comparisons. Historical round-four numerical and symbolic artifacts keep their original input meanings.

## Revision and evidence boundaries

The mathematical Ziren accounting/geometry/cap inputs remain **`6a9a8f27af5573394a4ee6965e16056d7e473a7d`**, introduced by `16fd2fe734f8d172569ebe6baaa8df52258b671a`. The observed host/artifact revision is instead **`df22272f0501ff5e83c33a3bcafbd308f2cea8c8`**. The source lock records both purposes; this pass does not transfer historical certificates to the newer build merely by updating hashes.

The source repin is complete. `final_pin_commit` remains null and release finality remains false because independent final build/key-map/plan correspondence and deployment identity were not supplied or established. Actual shape enumeration and native-cap correspondence remain open. Both current symbolic harnesses compile and all 21 specifications map to Lean statements, but no raw Halmos/Kontrol results were reviewed: **zero solver-result discharges**.

The only permitted logical foundations are `propext`, `Classical.choice` and `Quot.sound`. There are no project-defined axioms or proof holes. Source hashing and finite tests are correspondence evidence; they do not change the theorem premises or complete L1–L4.

## Integration checks

The bundle is verified and imported into an isolated repository containing the exact prerequisite, and its commit/tree is compared with the deliverable. The ZIP carries a per-file SHA-256 manifest and a `DELIVERY.json` describing its base and scope. External checksums identify the bundle, ZIP, handoff and validation log.

Apply these proof/validation changes to the reviewed base, rerun the validator, and review any later source drift before repinning again. A future release pass must bind its final source, keys, runtime and stage plan, then review actual solver/shape evidence with the precise source, compiler and runner provenance. The remaining full Rust/EVM and cryptographic obligations are listed in `REMAINING.md`.
