# A block landed with both real proofs (local Osaka node)

The scripts here are the ones run on the rented box (layout under `/root/w3`) on 2026-12-07 to land one real block on
`TacitBlocksV2` with its two verifiers both real: Ziren's compact shrink checked by the Solidity verifier OPSuccinct's generator made
for the block program, and SP1's v6.1.0 Groth16 verifier. The keys in them are anvil's well-known test accounts (local only).

Prerequisites on the box: the Ziren toolchain (`zkmup`, release 20260917, linked into rustup as `zkm`), Ziren's nightly
(`nightly-2026-09-17`), SP1 6.10 (`sp1up`), Go (gnark), Python 3.11, solc 0.8.30, Foundry, and ProjectZKM/OPSuccinct `f7fcb14` at
`/root/opsuccinct` with its venv and `export_fixture` built (`--features machine`).

What ran, in order:

1. The Ziren proof of a one-deposit block built for the contract anvil account 1 deploys first (`0x8464135c…18bC`) at a fixed time:
   `ziren-block/host 1 --prove /root/w3/e2e-probe --lander 0x8464135c8F25Da09e49BC8782676a84730C318bC --time 1796609937 --block deposits`
   (compressed, CPU, 898 s).
2. `sp1-groth16.sh`: the same block proven by SP1 for Ethereum (Groth16, CPU, 1,392 s). Its public values equal the Ziren run's
   byte for byte: a block's words do not depend on the spend proofs' blinding.
3. `e2e-rest.sh /root/w3/e2e-probe`: the compact shrink (`export_fixture shrink ... --derived`), the machine compiled and the
   verifier built (`compile-machine.py`, `build-native.py`).
4. `land-both.sh`: a fresh anvil (`--hardfork osaka --enable-tx-gas-limit`) set to the block's time, the generated verifier deployed
   and checked (`measure.py`), then `script/LandBlock.s.sol` deploys the chain with `SP1_VKEY` set (SP1's verifier real) and lands the
   block.

Result: the land transaction succeeded with **14,334,295 gas** and 209,604 bytes of calldata (the raw packet; the zero-run transport
saves about 125K gas and 25 KB), and the contract's state is the one the block program computes. With SP1's leg a stand-in the same
block landed for 14,112,070 gas.

Memory: Ziren's CPU prover sizes its shards from the machine's whole memory (94 GB here: 2^22 shards, four at a time), but the
container allows 64 GiB, so blocks past one spend were killed for memory. With one shard batch at a time
(`ziren-block/host ... --shard-batch 1`) a two-deposit block (22M cycles) proved in 1,449 s at about 33 GB. Production proves on
Ziren's GPU prover. `ziren-host.sh` is the benchmark wrapper the hosts' cycle counts came from.

## On Ziren main (post-quantum), 2026-12-07

The commit above (`d1932fd9`) still proves cross-shard memory with a septic-curve sum; Ziren main (`d991994c`, after PR #597)
replaces it with a hash chain under a global challenge and moves the challenge field to the quintic extension (X^5 + X^2 - 1), and
its zerocheck opens with a univariate skip. OPSuccinct's generator has no build for it, so `ziren-main-port.diff` ports it (against
OPSuccinct `f7fcb14`, with `Cargo.toml` pinned to Ziren main): the field degree everywhere (Python, Yul, Solidity, the Rust
exporter) and the verification procedure (the key absorb, the single-shard path, LogUp-GKR, the skip zerocheck, the jagged step).

1. `zmain-setup.sh`: the guest and host on Ziren main; the same one-deposit block (identical words) proved compressed in 997 s.
2. `zshrink-main.rs` (with `zshrink-Cargo.toml`): main's compact shrink, 529 s at 7.4 GB, accepted by main's own
   `verify_shrink_with`, saved for `export_fixture replay`.
3. With the port applied: `export_fixture replay` (native verification again), `compile-machine.py` (29,792 operations),
   `build-native.py`.
4. `zmain-measure2.sh`: the honest proof verifies on a local Osaka node, **22,963,622 gas** (19.0M execution, 256 KB of calldata;
   22,776,097 with the zero-run transport). That is over Osaka's 16,777,216 per-transaction cap (`gas-profile.py`: kernels about
   10.2M, the WHIR tail with its closing about 7.3M, the entry 4.56M with the calldata), so it is split over two transactions.
5. `zmain-mutate.sh` with `mutate.py`: 601 of 602 single-field and single-bit mutants across every proof section are refused, as are
   another statement digest, a truncated packet and one byte appended; Ziren's native verifier gives the same verdict on every one
   sampled. The one accepted is a chip's opened local cumulative sum, which neither verifier reads (`probe-lcs.py`: all seven chips;
   OPSuccinct's README says so of these sums).
