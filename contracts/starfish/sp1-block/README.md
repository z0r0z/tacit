# The block program in SP1

`program` is TacitBlocks v2's block program as an SP1 guest, the program `SP1BlockVerifier` pins: it reads a block's input
(`tacit_block_v2::BlockIn`), runs `tacit_block_v2::run` with the spend relation and commits the seventeen words
`TacitBlocksV2.land` checks. `host` builds blocks of real spends (n ETH deposits, then n spends of those notes with two outputs each,
every other one exiting), runs them natively and in SP1's executor, checks that both commit the same words and prints the cost;
`--prove` also proves the second block (compressed, CPU). Needs the SP1 toolchain (`sp1up`) and `protoc`; run
`cargo run --release -- 1,4,16` in `host`.

Measured 2026-12-07 (SP1 6.10.0, 34 cores): a block of 1 spend 12.7M instructions, 4 spends 30.9M, 16 spends 103.6M: about 6.1M per
spend and 6.6M per block. A block's input is about 90 KB per spend, nearly all of it the spend proofs.
