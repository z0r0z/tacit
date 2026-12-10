# Round-four agent handoff

## Delivery and source prerequisite

This is the concrete review package for the
[round-four brief](https://gist.github.com/z0r0z/2ebed094755667097073aecc7bc4b397):
**760 kernel-checked theorem declarations, 174 more than the merged
round-three baseline**. The review-bundle prerequisite is
**`f818d3562ad6d63bdcda027eb569a26e15e5c780`**, and the branch is
**`proof/lean-round4-2026-12-09`**. The accompanying top-level `DELIVERY.json`
identifies the exact deliverable commit and tree, avoiding a self-referential
commit ID inside this file.

**This is not the final-release repin requested in M2.** The brief says the
final pin commit will be named after the key-map/pin regeneration. It has not
been supplied. The native stripe-cap/shape-enumeration output and raw
Halmos/Kontrol result artifacts are also absent. All three remain explicit
external gates; the review package is usable now without claiming those
gates passed.

The reviewed PR update from the brief's `bb9cc015b` to `f818d35` changes only
two security documents. Previously reviewed production-source bytes are
unchanged. Ziren accounting remains
`6a9a8f27af5573394a4ee6965e16056d7e473a7d`, introduced in
`16fd2fe734f8d172569ebe6baaa8df52258b671a`. All 81 locked inputs have hashes;
the source lock records `final_pin_commit: null` and finality false.

The changes are in `contracts/starfish/fv/lean/`, its CI workflow,
`programs/pins.sh`, and the new `programs/check-entry-code.py`. Contracts,
production Rust logic, parameters and existing pin values are unchanged.
Read `README.md`, `AXIOMS.md`, `FINDINGS.md`, `REMAINING.md`, and the seven
`ROUND4_*.md` domain reports. The README contains all 760 theorem statements
in plain English with source/paper links.

## Import the bundle

From an existing Tacit clone containing the exact prerequisite commit:

```sh
git bundle verify ../tacit-v2-lean-round4.bundle
git fetch ../tacit-v2-lean-round4.bundle \
  refs/heads/proof/lean-round4-2026-12-09:refs/heads/proof/lean-round4-2026-12-09
git switch proof/lean-round4-2026-12-09
cd contracts/starfish/fv/lean
python3 scripts/setup_symbolic.py
python3 scripts/setup_pin_checker.py
python3 scripts/validate.py --clean --fetch-external \
  --solc "$PWD/.cache/tools/solc-0.8.39" \
  --cast "$PWD/.cache/tools/cast-v1.10.1"
```

Use another local branch name if this one already contains unrelated work;
no forced checkout/reset is required. The bundle contains the round-four
change relative to the reviewed prerequisite, not all upstream history.
The ZIP contains the proof project, actual validation evidence, local source
inputs and focused crates, the two pinned Solady files/licenses, updated pin
tools, CI workflow, input brief and artifact manifest in the same relative
layout. It excludes compiler binaries, dependency caches and build outputs.

Lean 4.19.0 uses bundled `Std` only. Full validation also uses Rust 1.100.1,
Python 3, solc 0.8.39, Solady v0.1.26 and Foundry cast v1.10.1. Setup helpers
support Linux x86-64; supply native tools on other platforms. Immutable
source/Cargo downloads may be needed. The Lean-only build is offline after
the toolchain is installed. A successful local run does not assert a hosted
CI run or a symbolic solver result.

## Results to preserve

| Area | Checked result | Boundary to keep |
|---|---|---|
| Settlement | Viable continuation survives arbitrary finite interference; an existential remaining-step completion and eventual verification under explicit fairness are proved. | Policy closure for all accepted intermediate outputs, continuation availability, local key binding, fixed execution and fairness need production instantiation. Replay refusal is per attempt. |
| Private geometry | All 16 source fold charges conservatively cover direct row geometry; final mix really has K59, and source K58 is conservative at this pin. | The paper's coding/interleaving results and protocol application remain external. |
| Query margin | K545, n=2^20, q23 has 112.009569657… bits and an exact 112.0095–112.0096 enclosure. | Hypothetical K546 fails 112; no such source error was found. General f64 refinement remains open. |
| Stripes | Sum of per-round padded-area shifts, registry certificate infrastructure and cap batching floors 116/117/120/113/114 are proved. | Actual registry, completeness/area authentication and new native guard are pending; only zk enforcement is observed. |
| Codec | Concrete scanner/Montgomery/layout/parser results and derived accounting laws; 133,084 actual-source comparisons pass. | Supplied metadata, raw-payload-to-metadata consistency and full field-validation composition remain before Rust acceptance equivalence. |
| Spend | Source DKT floor 109 with 20 query-grinding credit bits; zero-credit floor 89; explicit higher-degree curve witnesses. | Minimum-of-terms arithmetic, not whole-protocol error or grinding/quantum security. |
| Runtime pin | Exact supplied runtime Keccak comparison passes for the 13,338-byte current fixture; 13 positive/rejection cases pass. | File equality does not establish final release, deployment, application key or codePins identity. |
| Symbolic checks | All 15 specs map to existing Lean statements and bounded harness behaviors; production-import harnesses compile. | No supplied/reviewed runner logs, hence zero solver-result discharges. |

The source framework has no `StateRecorded` event. Recovery from such an
event belongs to the separately generated entry and needs final-artifact
correspondence. Arbitrary-history financial and builder results from round
three remain available with their exact-token, authentication and
representation assumptions.

## Validation and claim levels

`validation/verification.log` retains the clean aggregate build, all-theorem
axiom audit, complete documentation mapping, all source hashes, inherited and
new executable comparisons, real spend AIR probe/tests, compiler checks,
runtime-pin cases and exact 15-spec mapping check. Per-domain logs provide
inputs and detail. The symbolic and shape statuses remain visibly pending;
synthetic checker cases do not count as production shapes.

The only permitted logical foundations are `propext`, `Classical.choice` and
`Quot.sound`. There are zero project-defined axioms and no proof holes. The
bundle import is separately checked in an isolated repository containing its
prerequisite, and the imported tree is compared with the deliverable tree.
The archive carries a file manifest; external checksums identify the bundle,
ZIP and handoff files.

L0 means mathematical models/arithmetic; L1 Rust/circuit correspondence;
L2 Solidity correspondence; L3 cryptographic reductions; L4 quantum
extraction/composition. All improvements are scoped slices. No final
production verification, complete paper formalization, end-to-end protocol
soundness or quantum security is claimed.

## Next integration work

1. Supply the explicitly named final pin commit and final build/key-map/plan
   outputs. Review its affected source before repinning. Run the existing
   `ziren-entry` application/recursion binding check and new `ziren-entry-code`
   check on its exact runtime, then regenerate the bundle against that base.
2. Supply the native cap patch and unedited shape enumeration at full pins.
   Use `round4-stripe-shapes.schema.json` and the checker to certify the actual
   round vectors; establish enumeration completeness and runtime-area
   authentication separately. A missing registry exits 2, deliberately.
3. Attach unedited Halmos/Kontrol commands, versions, source/harness hashes,
   coverage settings and all 15 outcomes. Review each row of
   `round4-symbolic-map.json` under the precise limits in `ROUND4_SYMBOLIC.md`.
4. Connect payload atoms to decoded proof metadata and compose field validity,
   then continue the complete block state/output and contract authentication
   refinements in `REMAINING.md`. Complete the current event ledger and
   cryptographic reductions before promoting any protocol-level bit claim.
