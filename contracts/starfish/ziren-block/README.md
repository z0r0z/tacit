# The block program in Ziren (the hash leg)

`guest` is TacitBlocks v2's block program as a Ziren guest: the same statement as the SP1 guest (`../sp1-block`), so both legs of
the verifier set prove the same eighteen words. Ziren is pinned at main `d991994c` (after PR #597: cross-shard lookups under a
global challenge and a hash chain, no curve anywhere, and the quintic challenge field), whose compact shrink the Solidity verifier
from OPSuccinct's generator with `../e2e/ziren-main-port.diff` applied checks. `host` runs blocks of real spends natively and in
Ziren's executor and checks both commit the same words; `--prove <dir>` proves the block of spends (compressed) and writes the files
the compact shrink (`../e2e/zshrink-main.rs`) and the generator's `export_fixture` take. Needs the Ziren toolchain (`zkmup`, release 20260917 or later, `. ~/.zkm-toolchain/env`).

The guest's runtime (`zkm-zkvm`: entrypoint, allocator, input reads) is NOT upstream's: `guest/Cargo.toml` redirects it by a path `[patch]` to
our fork's `crates/zkvm`, which `../programs/pins.sh ziren` stages at `/tmp/tacit-v2-guests/ziren-fork` from the commit pins.json records as
`ziren.guest_runtime_commit` (a checkout of the fork named by `ZIREN_FORK_TREE`, at that commit). The recipe refuses a guest that resolves
its runtime from upstream (`../programs/check-guest-runtime.py`). Building the guest anywhere else finds no such path and stops.
