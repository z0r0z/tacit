# V2.1 verifier pass: report

Local only: nothing pushed, deployed or sent on chain. Every number below is labelled MEASURED (run on our entry, with a real proof, on the spare test box) or ESTIMATE / UPSTREAM (not measured on our entry).
Evidence (build outputs, logs, fixtures, hashes) is in `/Users/z/q6-final/v21/verifier-data/v21-bundle/` (layout of the C4 bundle: `README.md`, `MANIFEST.tsv`, `source/`, `build/`, `stage2/`, `entry/`, `variants/`, `logs/`).

## 1. Provenance (which source each binary came from)
| name | source | where |
|---|---|---|
| p0 | deployed fork pin `df22272f` | box `/root/v21/bin/p0` |
| p1 | pin + #623 pick `72f699f6` (branch `v21-pin-candidates`) | `bin/p1` |
| p2 | pin + #623 + #624 pick `ead148bf` (same branch) | `bin/p2`, exporter `target-op624` |
| s0 | successor `c58fe358` + one example file (`v21_prove_small`, commits `ac617c63`, `81c32c0d`, branch `v21-succ-tools`) | `bin/s0` |
| s1, s2 | successor + #623 (`7613847d`), + #624 (`08dfef93`); head with the stripe minimum `4a5cece4` (branch `successor/v21-upstream-candidates`) | compiled and tested only (see 5), no proof chain |

All p0/p1/p2 are PIN-based. The step-4 proof is bit-identical (sha256 `2a8486c9...`) for p0, p1, p2 and for the earlier baseline run on the other box: #623/#624 do not touch the zk wrap or step 4 (MEASURED). The p0/p1 step-5 runs were stopped before finishing (CPU time), so "#623 gives the same step-5 proof/key" is NOT shown on the pin; it must be shown on the final base.
Generator: `z0r0z/OPSuccinct` clone `/Users/z/q6-final/v21/opsuccinct`, branch `v21-verifier` (base `49c8fdf`, the deployed generator): `92ab530` (`--extra` passthrough), `08d574c` (compile-machine mirrors whole-block round padding, read from `block_rounding`), `02f1411` (exporter passes the shrink key to `compact_shrink_prover` and writes `block_rounding`).

## 2. Baseline reproduced (MEASURED)
The deployed entry rebuilt from the pinned sources has runtime code hash `0xebdaade5...864c` (= pins.json `entry_codehash` = code on mainnet at `0x00000000000142412d89...`); 40 kernels + tail + closing match mainnet code hashes; build A == build B (7 artifacts); `frontrun.py` passes. Commands and hashes: `verifier-data/entry-repro/COMMANDS.md`. The same build through our quick pipeline on the spare box gives the same gas.

## 3. Gas, MEASURED on the pin base (real proof, generator `measure.py`, capped Osaka, zero-run transport, local node on the box)
| | begin | step 0 | step 1 | total | packet B (expanded) | kernels |
|---|---|---|---|---|---|---|
| baseline (deployed) | 11,649,380 (61,188 B) | 2,999,800 (75,364 B, floor) | 5,346,973 (96,132 B) | 19,996,153 | 225,412 (259,182) | 40 |
| p2 = #623 + #624 (+#4, row count from key) | 10,923,344 (54,788 B) | 2,993,230 (75,172 B, floor) | 5,333,093 (95,428 B) | 19,249,667 (-746,486, -3.73%) | 218,112 (252,102) | 36 |

Cut variants on the baseline proof (`--step-bytes`): 126000 gives the same single cut as baseline, 19,996,153; 98000/100000 (3 steps, rounds 1-3 | 4) 20,542,123 (+545,970); 94000/96000 (3 steps, rounds 1-2 | 3-4) 20,518,315 (+522,162); 90000 and below do not build (round 0 alone exceeds the budget). Every extra step costs about +0.52..0.55M; the single cut after round 0 is the best buildable one. Gas-aware cut: nothing to gain, DROPPED.

What p2 changed (MEASURED from the compiled program): row cube 2^20 -> 2^17 (the tallest preprocessed table, ExtAlu, has 70,048 rows, above 65,536, so the key's cube is 17, not upstream's 16); operations 30,647 -> 28,581 (GKR 13,402 -> 11,485, zerocheck 7,945 -> 7,812, jagged 8,501 -> 8,506); fields 27,922 -> 26,152; main-round padding columns 2 -> 9; WHIR trees and Merkle paths unchanged (heights 24/21/19/17/15), so no path calldata is saved. Step 0 stays EIP-7623 floor-bound; `shrink.bin` 414,653 -> 406,575 B.
Reproducibility of p2 (MEASURED): two clean builds (no compiler cache) give byte-identical `entry-creation.bin`, `whir-creation.bin`, `closing-creation.bin`, `native.json` and the three artifact JSONs, and identical gas.
Verification of p2: the Rust verifier accepts the proof (`native verification passed`), the on-chain entry accepts it (`verified True`), and section 6 for the tampered corpus.
Upstream's own number for #624 is -4.4% (-711,237 gas) on its Fibonacci fixture; ours is -3.73% (2^17 cube). A 2^16 cube would need ExtAlu to drop 6.4% (70,048 -> at most 65,536 rows): not tried.

## 4. NOT measured on the final base
The successor `c58fe358` is the final fork but I could not produce its shrink proof: its committed `vk_map.bin` (41,882 keys) does not contain the compress keys of its own current AIR (`vk not allowed ... map_size=41882` at compress with the vk check on; with `VERIFY_VK=false` compress succeeds but `zk_p2_wrap` stops at its own membership check). Recursion batch size was already the default 2 (retry with auto options: same digest). So s0/s1/s2 gas, the successor-vs-pin difference (the successor changes recursion circuit code, so the step-4/5 program size can differ) and the check "#623 changes no proof or key" on the final base are open until a proof under a matching catalog exists (the prover agent's). Everything is prepared: binaries `bin/s0`, scripts in `build/`, commands in 7. The new entry's code hash cannot be final before that: it bakes the final guest's application key and the final recursion root, and the committed place manifest has 40 kernel places while p2 builds 36 (the research team's route is a local N-place manifest).

## 5. Picks (take / skip) with evidence level
| item | verdict | evidence |
|---|---|---|
| #623 (Plonky3 hasher, compact shrink always built) | TAKE (adapted `7613847d`) | builds on pin and successor; step 4 identical; step-5 key/proof identity NOT shown (see 1) |
| #624 + generator #4 (whole blocks, row count from the key) | TAKE (adapted `08dfef93`; generator `08d574c`, `02f1411`) | -3.73% total MEASURED on the pin; successor head `4a5cece4` compiles, 27 pcs zk tests pass; no proof chain |
| #625 (v2.2.0 partial STARK key file) | SKIP | 52-byte file identical to the 2.1.0 one, used only by the Groth16/Plonk wrap path (read-only review) |
| generator #1 (pin Ziren 2.2.0) | SKIP | dependency pin; our fork has its own pin |
| generator #2 depth-first multiproofs | SKIP for V2.1 (not built) | ESTIMATE from our packet counts: step 0 hash section 62.7 KB -> ~55.7 KB, step 1 58.2 KB -> ~49.7 KB, 15.5 KB total (6.9% of the packet, not their 17%: our dictionary already removes repeats); step 0 is floor-bound (40 gas/byte, slack ~0.39M) so ~0.28M there + ~0.14M in step 1, minus the walk (~0.1-0.14M): net ~0.25-0.4M (1.2-2%), unmeasured. Effort ~1-2 days with tests and recertification; clashes: our mode 4 is hash zero-run commands, segments are cut per round and the stream length varies |
| generator #3 (mode 5, field runs) | SKIP | closed 94 s after opening with no recorded reason; its own claim is -17,712 gas (0.11%); we already have field zero-runs |
| Ziren #586 (zk compress, hiding opening) | SKIP the design; TAKE the stripe minimum and tests | read-only review: our zk implementation has the same construction family plus extra items; `ZK_MIN_MAIN_STRIPES` added as a prover-side assert (`4a5cece4`, no proof or key change; the production wrap has 4 main stripes); upstream's three GKR tests and the every-chip admission and two-witness tests are worth porting (not done) |
| gas-aware cut | DROP | MEASURED, section 3 |
| merged begin + step 0 | not built | needs the packet under ~131 KB; only possible after depth-first + #624 (ESTIMATE ~0.45M) |

## 6. Tamper and state-machine tests on the p2 entry (MEASURED, fresh local node on the box)
- `fv/ziren/run.sh diff`: 747 cases in 67 classes (field and hash mutations, header bit flips, chunk edges, truncations, statement bit flips) through both the on-chain entry and the Rust verifier: 0 unexpected disagreements; 41 are the documented hardening (begin refuses nonzero `local_cumulative_sum` and nonzero WHIR-only slots that the native verifier accepts).
- `fv/ziren/run.sh pins`: no failures (no caller-supplied key/program/module; profile id bit flips refused).
- `fv/ziren/run.sh fuzz`: 200 random state-machine sequences, 2,400 transactions, 0 model violations.
- `frontrun.py`: front-run with a re-encoded chunk, the honest prover resumes from the logs, statement verified.
- Not run: source mutation (`mut`), wire scan, the official `ziren-entry.sh` flow (needs 40 places).

## 7. How to rerun (spare box, only under `/root/v21`; scripts in `verifier-data/v21-bundle/build/` and `contracts/starfish/fv/ziren/v21-box/`)
1. `build-ziren-box2.sh VARIANT` (examples `zk_rec_leg`, `zk_p2_wrap`; sources from `sync-src.sh GITDIR COMMIT`), `build-exp-box2.sh OPDIR TARGET` (exporter; the generator's Cargo.toml is pointed at the Ziren tree by `patch-exporter.py`).
2. `run-leg-box2.sh VARIANT NAME` (steps 4-5 over a saved zk wrap), `pipeline-box2.sh NAME SHRINKDIR EXPORTER OPDIR PORT "--jobs N"` (replay, compile-machine, build, measure), `run-frontrun-box2.sh`, `fv/ziren/run.sh diff|pins|fuzz`.
3. Small stand-in proof: `v21_prove_small <elf> <n> <dir>` (needs a catalog that covers the base; prefix `proof.bin` with `01 00 00 00` for `zk_p2_wrap`).

## 8. Earlier analysis (kept, corrected)
- Where the gas goes (opcode profile of the three mainnet transactions, MEASURED earlier): begin execution 10.7M = stack ops 52% (5.52M), arithmetic 30% (3.25M), jumps 9% (1.0M), copies 0.40M, memory 0.28M, Keccak 0.056M, storage 22k; the 40 kernels cost 8.74M (largest K34 605k, K35 546k, K03 400k), the helper contract 0.70M, the entry's own work ~1.27M. Memory expansion and Keccak are not hotspots; the cost is straight-line register arithmetic and stack shuffling. Step 0 is floor-bound (floor 2,999,800 vs ~2.64M real). Earlier claims "1.2M of slack / 6% from a gas-aware cut" and "351 KB context copied per kernel" were wrong and are withdrawn; "#624 saves 1.5-3M" was a guess, the measured value is 0.75M.
- Upstream (public repos, read-only): nothing verifier-relevant in OPSuccinct main since 2026-11-05; the maintainers' work is in `felicityin/OPSuccinct-zkm`; Ziren post-base PRs are #620 (already in ours), #623, #624, #625, #586, #626.
- Class P (NOT implemented, estimates; the research team must redo soundness): fewer WHIR queries with more grinding shrink Merkle paths roughly linearly in queries (the 170 KB tail calldata dominates); a nonce grind is capped near 31 bits by the 32-bit witness (28 bits fail 0.036% of searches, 30 bits ~13%); lowering the target from 145 to 128 bits removes about 21 of 171 queries; each removed query costs about log2(1/rate) bits that grinding must replace. Not default.
- Hardening suspicions not confirmed (code read only): record flooding costs the attacker a full valid begin; `verified[digest]` is never cleared (its binding to the statement is on the TacitBlocksV2 side, not reviewed here); `_runsOnlyItself` completeness not tested.

## 9. Risks / not verified
Successor chain (section 4); the new entry's code hash; step-5 identity for #623; depth-first gas (estimate); kernel compile timeouts under load can split kernels (determinism risk; the two clean p2 builds above were identical); all measurements are on a local capped-Osaka node, no live-chain transaction; the stand-in program is not the final guest.
