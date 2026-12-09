# Round-three source and release status

## Current reviewed inputs

The local Tacit base is `d26310b301a38dbaf3d936671218566ec77bcf45` from PR #267. The current parameter code is Ziren `6a9a8f27af5573394a4ee6965e16056d7e473a7d` on `p2-rounds-620-m3`, with the accounting introduction at `16fd2fe734f8d172569ebe6baaa8df52258b671a`. These are the exact pins supplied/confirmed by the user. The previously cited chunk base `cd1304c` is not treated as the Theorem 4.4 accounting commit.

`source-lock.json` lists 28 local Tacit inputs, seven current Ziren accounting files, nine historical Ziren files, five Plonky3 spend dependency files and two independent calculator files. `check_sources.py --fetch-external` checks all 51. Calculator snapshots are also checked locally against their immutable downloaded file hashes. `validation/current-parameters-source-lock.json` isolates the new accounting inputs; `validation/round3-source-repin.json` records the prior-source comparison.

The inherited spend/block source files used in the earlier comparisons have unchanged hashes. The production Solidity input changed; the switch model now includes zero pending TAC and computes replacement supply from chain units and owed base units. Source-linked inherited theorem descriptions are repinned to the current Solidity locations. The actual source is not modified by this delivery.

## Release artifacts remain pending

The brief explicitly says the vk-map chunk rerun, program keys, final `programs/pins.json` and generated entry code hash are not final. The observed pins file is hashed as a pending input, not accepted as deployment identity. Its observed Ziren program pin is not silently replaced by the separately supplied accounting source pin.

The brief reports frozen schedule digest `33571d26120d736b0c9756710a33860f4248ef1420e74317001b107676267f82` and a begin measurement of 11.64M gas below a 16,777,216 cap. Neither digest computation nor gas measurement was reproduced. Current checked-in `ZkShrinkStream.sol` has one `begin` and two subsequent steps; its generated plan constants are observed source, not a certificate that the pending release will be identical. Framework symbolic tests use small explicit fixture plans.

## Historical security evidence

`SecurityBudget`, `ResolverFixtures`, `SecurityComposition`, the original resolver differential and `validation/round2-security.md` retain their stated `7b8ba29` arithmetic. They are useful regression and conditional bookkeeping results, not current DKT26 certification. `DKT26` and `CurrentParameters` supply the current expressions, geometry gates and integer witnesses. The checked-in PR calculator is retained as a source input but is not substituted for the user's current calculator gist.

## Checking tools

Lean 4.19.0 and Rust 1.100.1 were used. Both symbolic harnesses compile against solc 0.8.39, optimizer 200, via IR, EVM Prague, with metadata omitted. The Linux compiler SHA-256 is `b8b0642d46838575d3177628b685564b52f51f2aee546cb4dce781951d23c666`. Financial compilation uses Solady v0.1.26, commit `acd959aa4bd04720d640bf4e6a5c71037510cc4b`, and checks the two used source files by content. Runtime hashes are compiler templates, not deployed addresses or final release hashes. Halmos and Kontrol were not run.
