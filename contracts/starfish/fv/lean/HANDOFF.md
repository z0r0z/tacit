# Round-three agent handoff

## Deliverable and base

This is the checked partial implementation bridge requested by the [round-three brief](https://gist.github.com/z0r0z/b5499ba9258551cf8140ec69773da045). The bundle prerequisite is **d26310b301a38dbaf3d936671218566ec77bcf45** and its branch is **proof/lean-round3-2026-12-09**. There are **569 kernel-checked theorem declarations**, 226 more than the merged round-two baseline. The committed change is limited to `contracts/starfish/fv/lean/` and its read-only CI workflow. Production source is unchanged.

The current accounting source is Ziren **6a9a8f27af5573394a4ee6965e16056d7e473a7d**; its introducing commit is **16fd2fe734f8d172569ebe6baaa8df52258b671a**. The independent calculator is the user-supplied gist revision **b73a6c0c3d83cc3514f36de4a3c3536454eb64cf**. Historical arithmetic remains explicitly pinned to 7b8ba29. Final release keys and entry identity remain pending.

Read [README.md](README.md), [AXIOMS.md](AXIOMS.md), [FINDINGS.md](FINDINGS.md) and [REMAINING.md](REMAINING.md), followed by the round-three settlement, solvency, builder, authentication, block-control and parameter reports. The README contains every theorem's plain-English statement and modeled source reference.

## Import the Git bundle

From an existing Tacit clone containing the exact prerequisite commit:

```sh
git bundle verify ../tacit-v2-lean-round3.bundle
git fetch ../tacit-v2-lean-round3.bundle refs/heads/proof/lean-round3-2026-12-09:refs/heads/proof/lean-round3-2026-12-09
git switch proof/lean-round3-2026-12-09
cd contracts/starfish/fv/lean
python3 scripts/setup_symbolic.py
python3 scripts/validate.py --clean --fetch-external --solc "$PWD/.cache/tools/solc-0.8.39"
```

If that branch name already holds unrelated work, fetch to a new local branch instead of forcing it. The bundle includes the round-three change relative to the named base, not the complete upstream history. The accompanying ZIP provides a review/reproduction snapshot with the proof project, pinned local source inputs, focused Rust crates, two used Solady source files and licenses, and CI workflow, in the same relative layout. It excludes Git history, compiler binaries, build outputs and Cargo caches.

The setup helper supports Linux x86-64. On another platform, supply a native solc 0.8.39 and the pinned Solady files manually. Lean 4.19.0 uses `Std` only. Full validation also requires Rust 1.100.1, Python 3 and network access or populated source/Cargo caches. The proof-only build is offline after Lean installation.

## Results to preserve during integration

- Settlement ordering/no-skip follows from a valid-prefix invariant and explicit local key binding. Clear-before-call and rollback are modeled. The verified flag is gated by final ACCEPT. Replay refusal is per incarnation: new begin may re-record. Stranger callers have the same checked transitions, without a blanket progress guarantee.
- Currency-aware arbitrary finite histories preserve physical funding/payout balance per token and active liability backing. Switching requires zero pending TAC and mints chain-plus-owed backing in a fresh currency, retaining the old currency's donations. Financial entry points and ordered land projections feed this history theorem; exact token/EVM/authentication semantics remain assumptions.
- Incremental cache writes derive the full logical tree update and honest builder witness root; record and map invariants are inductive. This is a mathematical cache representation, not verified Rust memory layout. Freshness and capacity are explicit.
- Adversarial exact-height openings either match the genuine opening or expose encountered compression collisions. Accepted indexed insertion gives freshness or a concrete record/path collision. Computational collision bounds remain separate.
- Current DKT arithmetic rejects theorem m=1, includes exact domains and curve degree, and separates raw source expressions from sufficient curve interpolation witnesses. Private-fold K and final-mix K differ between source and calculator. Conservative curve floors at enforced caps are `[116,117,113,114]`; this does not discharge the historical conditional 114-bit Q6 batching premise.
- Fifteen symbolic specifications import actual production contracts. Both harnesses compile with pinned solc/Solady. **Halmos/Kontrol were not run.** User-run commands and Lean correspondences are in the domain reports.

## Evidence

`validation/verification.log` records the final clean build, all-theorem axiom audit, documentation completeness, source hashes, executable comparisons, focused actual spend tests and compiler checks. Zero project-defined axioms or proof holes are allowed. Only Lean's `propext`, `Classical.choice`, and `Quot.sound` are permitted by the audit; exact per-theorem dependencies are retained. The bundle is additionally checked by importing it into an isolated repository containing only the prerequisite base and comparing the resulting tree.

The archive includes a file manifest and a separate checksum file covers the downloadable artifacts. The top-level handoff identifies the finished commit and branch; the source pin remains the prerequisite commit above. A local passing check is not a hosted CI run, deployed-runtime match or symbolic solver result.

## Next actions for your agent

1. Run the supplied symbolic specifications and retain runner/solver versions and output.
2. Finalize release key/plan/code-hash inputs, recompute the digest and gas evidence, and update only after reviewing source/parameter alignment.
3. Resolve the private-fold and final-mix geometry and the curve challenge-degree application against the actual protocol. Then assemble the current full error ledger.
4. Continue complete block state/byte-codec/contract authentication correspondence using the proved pieces. Keep L0–L4 claim levels and source, paper, cryptographic and release boundaries explicit.
