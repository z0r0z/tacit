# V2.1 verifier pass: report (PARTIAL, see "Not done")

Status: analysis and upstream review done; NO optimized entry was built, so no class V/P code exists yet. The session was cut by a laptop reboot; the box had no /root/verifier-work (nothing was run there).

## Where our entry comes from
- Deployed entry 0x00000000000142412d89f92d9bb215f96cf8741d: on-chain code hash == pins.json `entry_codehash` 0xebdaade5...864c (checked with cast code + keccak). Plus ZirenWhirTail, ZirenClosing, 40 kernels (script/create3.json).
- Generator: github.com/z0r0z/OPSuccinct branch `tune-first-fold` (7 commits on ProjectZKM/OPSuccinct f7fcb14 of 2026-11-05). Cloned to /Users/z/q6-final/v21/opsuccinct. Build path: programs/ziren-entry.sh -> compile-machine.py + scripts/build-native.py --two-step. src/zk/ZkShrinkStream (stub stages) is a different, undeployed design.
- Rust exporter + solc + python venv are needed to rebuild; none of that exists on the test box now (/root/opsuccinct-tune, /root/vk missing; no foundry there), so a rebuild needs a box setup first.

## Hotspot table (replayed on an anvil fork at block 26624497, real calldata of mainnet txs 26623551-53)
Replay gas equals mainnet exactly for begin (11,648,536) and step 1 (2,995,100); step 2 is 20k lower only because `verified[digest]` was already set (a fresh SSTORE costs ~20k on mainnet). Floor check: step 1 = 21000 + 10*(zeros+4*nonzeros) = 2,995,100 exactly.

begin (61,188 B calldata, intrinsic 938,592):
| part | gas |
|---|---|
| 40 kernel STATICCALLs (each receives a 351,386-byte context) | 8.74M (K34 605k, K35 546k, K03 400k, K16 358k, K31 347k, K32 303k, K33 300k, ... K00 6.7k) |
| helper contract 0x078f..f415 (111,688 B input, 2.6 KB code) | 696k |
| entry's own work (decode, canonical checks, 351 KB context build/memory expansion, root-digest Poseidon2, record SSTORE) | ~1.27M |
| intrinsic | 0.94M |
step 1 (75,236 B, floor-bound): WhirTail 878k, Closing 432k+33k; the rest is the floor, so execution 2.99M-1.21M(std calldata)=1.78M of real work is "free" under the floor. Headroom: ~1.2M gas of execution could move into this tx at zero cost.
step 2 (96,100 B): WhirTail 3.27M (of which Closing 1.41M for 4 big calls + a nested call to 0x4939..c983, 7 KB code, 1.40M; 4x 0x8a0ceac9 1.02M), floor 3.76M vs billed 5.35M.
Sum of calldata+execution is what matters: begin is execution-bound (10.7M exec), step 2 is execution-bound (3.9M above floor), step 1 is floor-bound. Rebalancing: cutting the tail at a different round boundary to move ~1.2M of step-2 execution into step 1 would save ~1.2M total gas (about 6%) with no soundness change (class V, needs regenerating with different `--step-bytes`/cuts; the generator picks cuts only by calldata bytes today, so it needs a gas-aware cut).
Not measured (opcode level): memory expansion vs field arithmetic vs Keccak per kernel. The structLogs run (anvil --steps-tracing) was cut by the reboot. Per-kernel input is 351 KB for all 40 calls: copying/expanding that per callee is a prime suspect (callee gas for K00 is only 6.7k, so not every kernel copies it) but is unconfirmed.

## Upstream review (public repos only; ProjectZKM/OPSuccinct main has NOTHING since 2026-11-05)
The maintainers' work is in felicityin/OPSuccinct-zkm branch feat/zkm-contracts (56 commits since f7fcb14; fetched as remote `felicity`). Verifier-relevant commits:
- 6d8a1cc (12-09) Ziren 2.1 compact shrink: quintic challenges, skip rounds, 2^20 rows, wide-query-folds; deploy 147.6M. Our tune branch already has the quintic port (test-quintic.py), so this is largely duplicated; their figure 15.8M/16.0M for a small guest is for a different program. Conflicts with our fork's Poseidon2 8+30 rounds, WHIR queries, machine constraints unless merged by hand: do not take wholesale.
- 6e45db3 (12-11) depth-first Merkle multiproofs, packet mode 4: siblings shared by queries sent once; their numbers 16,006,550 -> 15,461,091 gas (-3.4%), packet 256,030 -> 213,374 B (-17%); tail code 17.4 -> 20.4 KB. This is the one change worth taking: class V, no proof-system change (the proof is the same, only transport + path walk), new entry, needs re-certification. It cuts calldata, which helps floor-bound txs and the mempool limit. Its dfs_transport.py replays the reference model for query indices. Untested against our fork's parameters.
- 022956f row count read from the shrink key (Ziren PR 624): needed only if our Ziren pin moves to compact shrink variable rows; our pin df22272f is older: check before taking. Class C/V coupling.
- Nothing that looks like a security fix to the entry was found in the commit messages; one note: their testing says 1 of 454 single-field mutations is accepted (`local_cumulative_sum`, unconstrained in Ziren's own verifier): our tune branch commit 1ea0784 already rejects nonzero local_cumulative_sum in begin.
- ProjectZKM/zkm-contracts (12-03) only adds Groth16/Plonk v2.0/2.1 gateway verifiers: not our hash leg.

## ZirenBlockVerifier.sol / hardening review (code read only, nothing run)
- Constructor pins SHRINK_CODEHASH and scans code for DELEGATECALL/CALLCODE/SELFDESTRUCT with PUSH-data skipping: logic reads correct, covered by ZirenBlockVerifier.t.sol (not run this session). Known limits already documented in the contract: entry storage and created/called code are not covered; the scan cannot see CREATE-ed code or calls to storage addresses.
- `verify` swallows reverts into false and returns an unconstrained `ok` from the entry: fine since entry is pinned.
- Suspicions NOT confirmed: records keyed by (digest,k,keccak(state)) are callable by anyone (front-running a step with a re-encoded chunk is covered by fv/ziren/frontrun.py per ziren-entry.sh); `verified[digest]` is never cleared, so reuse across leaders depends on digest binding to the statement (TacitBlocksV2 side, not reviewed here). Griefing by flooding records: each costs the attacker a full valid begin. No fixes made.

## Class P estimate (not implemented)
Not computed. Fewer WHIR queries + grinding would shrink Merkle paths roughly linearly in queries (per-query paths dominate the tail's 170 KB calldata); each query removed costs about log2(1/rate) bits of soundness that grinding must replace (2^-k work: at 3.9 G hash/s a 40-bit grind costs ~5 min, 32 bits seconds but the verifier cost of a grinding check is one Keccak). The research team must redo soundness; do not default.

## Not done / not verified
Optimized entry, rebalanced cuts, tamper tests, forge tests, opcode-level profile, class P numbers, any rebuild of the generator. No commits besides this report. Local anvil replays only; no transactions sent anywhere live. Data/scripts: /Users/z/q6-final/v21/verifier-data (rpc.py, calls*.json, in*.hex).

## Addendum: #624 gas estimate and the stripe-count lead (estimates, nothing built or measured)
1. #624 (row cube 2^20 -> 2^16, bf52dad9). From the call breakdown above: begin spends 8.74M in the 40 kernels (GKR layers, zerocheck, jagged eval, openings), and the tail's Merkle paths shrink by 4 levels. GKR layer i costs about i sumcheck rounds, so total GKR work goes from ~210 to ~136 round-units (-35%); zerocheck rounds 20 -> 16 (-20%); jagged-eval branching programs scale with log rows. Rough guess: kernels -15..30% (1.3M-2.6M), tail path hashing and calldata a further few hundred k (about -4 of ~20 levels per path), packet smaller by roughly 10-15 KB. Total about 1.5-3M of ~20M (8-15%), unmeasured: the split inside the kernels is not profiled. Caveats: it needs #623 and a new shrink key and proofs (so our certification and vk_map regen redo), and the conflict hunks (config.rs, jagged.rs, shard_level/verifier.rs) sit in proof-system code. Recommendation: the best single gas lever, take it for V2.1 only as a separate class P/V/C bundle after the host merge, regenerate the entry from the new proof, and measure before claiming; do not mix it with the DFS multiproof change (also useful, -17% packet) until each is measured alone. Also need to confirm our entry really is at 2^20 rows today (pin df22272f; upstream says the compiler assumed a fixed 20 before 022956f).
2. ZK_MIN_MAIN_STRIPES lead. Checked /Users/z/ziren-zk/src (branch successor/ziren-v2-merge): crates/pcs/src/whir/zk.rs:827-828 only asserts `main_stripes > 0`; no minimum exists. The budget (zk_budget.rs:195-226) sets stage-0 leaf_cells = main_stripes * width and leaf_bits = floor_bits(leaf_cells - EF_DIM), and `leaf_guess_bits` (line ~456) is the minimum over stages minus LOG_RO_QUERIES and log2(leaves). So the leaf-hiding term scales linearly with main_stripes: a main round of one stripe has half the leaf cells of two. Whether production shapes are affected depends on the real main_stripes of our shards, which I did not compute (needs the printed `[zk_compact_shrink.budget]` of a real shard, a box run). Recommendation: take the minimum-of-two guard as a host/prover assert (proof-neutral for honest large shapes, rejects the degenerate case), and have the research team confirm the printed leaf_guess_bits for our shapes. Not a verified weakness; no commit text mentions it.
