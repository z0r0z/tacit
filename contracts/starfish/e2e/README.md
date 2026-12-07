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
