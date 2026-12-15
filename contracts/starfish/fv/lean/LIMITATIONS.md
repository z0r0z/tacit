# Limitations

What the Lean development (`contracts/starfish/fv/lean`, 884 theorems, Lean 4.19.0) does not prove. Read with `AXIOMS.md` (premises per theorem family) and `README.md` (theorem index).

## What is formalized

An accounting and refinement specification of TacitBlocks v2, hand-transcribed from the Rust block guest (`block/src/lib.rs`) and the Solidity contract (`TacitBlocksV2.sol`) at the pinned sources:

- Deposits with the round-up pool cost (`Pool::cost`) and the refund credit (L-12): intake plus refund equals what was paid, each refund is credited once to its named address (`BlockRefinement`, `Conformance`, `Contract`).
- Pricing, fee, tip, cover and pay arithmetic, with u64/u128 overflow guards (`Pricing`, `Conformance`).
- Caps, masks, queue order, conflict rejection, settlement and per-currency solvency, exodus scaling (`BlockControlFlow`, `Settlement`, `CurrencySolvency`, `Contract`).
- Byte codecs and the spend relation's arithmetic, and conditional security-parameter calculations (`ByteCodec`, `SpendAir`, `StripeBounds`, `DKT26`, ...).

These are theorems about Lean models of the rules. A theorem applies to the real system only through the correspondences listed below.

## What is not formalized

- The Rust guest and the Solidity contract themselves. There is no machine-checked refinement from either to the Lean. Compilers, the EVM, and u64/u128 machine behaviour are assumed to match the arithmetic projection.
- Soundness or zero-knowledge of the hash-based proof systems (Plonky3 / DKT26-style folding, FRI-like queries). Only finite parameter arithmetic and deterministic reductions are checked; the batching premise, grinding credit and curve envelope are external (`AXIOMS.md` M14, M15, M19, M21).
- The Ziren and SP1 verifiers, and accepted-proof-to-trace soundness.
- Poseidon2 and SHA-256: abstract. Hash collisions appear as explicit alternatives in deterministic disjunctions, with no probability bound.
- Networking, inclusion fairness, censorship resistance, gas and liveness beyond the conditional theorems in `SettlementLiveness`.
- Economic assumptions: token behaviour (no unrecorded negative rebases), price or incentive models, governance multisig honesty.
- Privacy. No theorem states that the protocol is private.
- Quantum security. All reductions are classical.
- Deployment identity. The requested source repin is complete, but final release/build/deployment correspondence is unestablished; the entry-code check proves file equality to an observed pin only.
- Symbolic tools: Halmos results are recorded and re-checked from bundled logs (`validation/round5-halmos-evidence.json`, `ROUND5_SYMBOLIC.md`), but they are symbolic and bounded, from a patched tool with sha256 modelled as an uninterpreted function. They are not a proof of the bytecode beyond what Halmos covers. No Kontrol result exists, and no contract-refinement obligation is discharged from runner evidence.

Nothing here establishes that the protocol, its privacy or its deployment is "formally verified".

## Trust base

- The Lean 4.19.0 kernel and correct hardware.
- Exactly three standard axioms: `propext`, `Classical.choice`, `Quot.sound`. No project-defined axiom, no `sorry`/`sorryAx`, no `native_decide`, no `unsafe`. Closed certificates use kernel `decide`. `scripts/audit_axioms.py` asks Lean for the transitive axioms of every declaration; its output, `validation/axioms.txt`, has 833 lines, one per theorem, each listing only those three or none.
- The premises M1-M21 in `AXIOMS.md` are theorem parameters, not axioms. The statements assume them; they are not proved here.

## Matched by hand versus extracted

The Lean is not extracted from the Rust or Solidity. Each Lean definition (`Conformance.cost`, `rate`, `covers`, `pays`, the effects guards, the statement encoding) is a hand transcription, with a source reference per theorem in the README index. Correspondence is checked only by evidence:

- `scripts/differential.py` extracts the pinned Rust `Pool` methods verbatim into a temporary harness and compares seven functions (`covers`, `pays`, `bought`, `paid_out`, `tip`, `least_fee`, `cost`) against the Lean mirror: 22,393 cases, 156,751 comparisons, 0 mismatches (`validation/pricing-differential.json`). It is a finite test of the arithmetic, not a refinement proof, and it excludes `run`, `apply`, proof verification, hashing and Solidity.
- Further differentials exist for statements, nullifiers, the codec (133,084 comparisons), spend layout and block selection (`validation/*-differential.json`), plus source hashes (`scripts/check_sources.py`, `check_entry_pin.py`).

## Known deviations and approximations

- Natural numbers model u64/u128; overflow is handled by explicit guards in `cost`, `covers` and `pays`, not by machine semantics.
- Current theorem-map links identify the reviewed Tacit snapshot. Some inherited module comments and historical reports retain their original input commits. Mathematical Ziren certificates remain at 6a9a8f2; the newer observed host/artifact revision df22272 needs separate correspondence review.
- 225f01baf core (local commit): the escrow of entries a landing passes over is locked for good (not paid, not refundable, not in the exodus reserve); `ForcedQueue.passed_over_escrow_stays` assumes the held escrow covers every queued fee from `queueDone` (a premise about `forcedEscrow`, not derived). The calls router's target checks and the nullifier count a forced entry contributes toward `MAX_SPENDS` are not modeled. `SeatsClaim` models only the write order and one re-entry, not token behavior. The `symbolic/*.t.sol` Halmos harnesses were not recompiled or rerun against 225f01baf in this pass.
- Halmos evidence (e0a938f00 package): the 23 original checks (13 `TacitRound3Solvency`, 10 `SettlementHalmos`) all PASS, but were run at 225f01baf and are carried, not re-run at e0a938f00. e0a938f00 is reported by the peer to have identical bytecode (runtime 24,569 bytes, comment-only source difference); that comparison was not reproduced here. The harness patch adds 13 checks that PASS and 13 vacuity guards that FAIL as required; those 26 runs were made at both 225f01baf and e0a938f00. The guards are non-properties: their required failure only shows the guarded path is reachable. The original run of `check_recent_landing_does_not_postpone_exodus` used a body the patch later rewrote, so it is kept as history only and the map cites its new-harness runs.
- Lean models the credit path of the overfunded-land refund (`landRefund_no_external_payment`, `ForcedQueue`), not the contract's push with credit fallback. `check_overfunded_land_refund_is_pushed` has no Lean statement and the passed-over escrow mapping is partial for the same reason.
- The `Calls` target checks are covered by neither Halmos nor Lean.
- `check_entry_pin.py --cast` was skipped: it needs a node, and none was used.
- `validation/round5-spend-security.json` and `validation/round5-source-review.json` record the sha256 of `docs/QUANTUM-STATUS.md` at the frozen commit 8e8dfab21 (`4f43d3ae...`). The file was edited in `5b1f6890b` on 2026-12-11, and `source-lock.json` holds the new hash (`80f839fb...705a`). This is a provenance note only; the fixtures were not regenerated.
- Block flows are successful-transition projections; the full note frontier, migration lists and complete `run`/`apply` state are not modeled.
- Several security figures are conservative or credited calculator results (32-query list-decoding floor 113 includes 20 query-grinding bits; fixed-m raw floor is 93 and reoptimized zero-credit floor is 95), not whole-protocol theorems.

## How to check

From `contracts/starfish/fv/lean`:

```sh
lake build                              # every theorem is kernel-checked
python3 scripts/audit_axioms.py         # axioms per declaration; fails on anything but the three
python3 scripts/check_documentation.py  # every theorem has a plain-English entry and source link
rg -c "depends on|does not depend" validation/axioms.txt   # 884
rg -n "sorry|native_decide|^axiom" Tacit            # no proof shortcut (one comment mention of native_decide)
python3 scripts/differential.py         # re-runs the pricing differential (needs rustc)
python3 scripts/validate.py --clean --fetch-external ...   # full source/Rust/solc/pin checks (Linux x86-64)
```

`validation/verification.log` keeps the recorded exit statuses.
