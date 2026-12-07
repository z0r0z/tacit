# The block program in Ziren (the hash leg)

`guest` is TacitBlocks v2's block program as a Ziren guest: the same statement as the SP1 guest (`../sp1-block`), so both legs of
the verifier set prove the same seventeen words. Ziren is pinned at main `d991994c` (after PR #597: cross-shard lookups under a
global challenge and a hash chain, no curve anywhere, and the quintic challenge field), whose compact shrink the Solidity verifier
from OPSuccinct's generator with `../e2e/ziren-main-port.diff` applied checks. `host` runs blocks of real spends natively and in
Ziren's executor and checks both commit the same words; `--prove <dir>` proves the block of spends (compressed) and writes the files
the compact shrink (`../e2e/zshrink-main.rs`) and the generator's `export_fixture` take. Needs the Ziren toolchain (`zkmup`, release 20260917 or later, `. ~/.zkm-toolchain/env`).
