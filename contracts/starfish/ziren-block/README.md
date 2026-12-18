# The block program in Ziren (the hash leg)

`guest` is TacitBlocks v2's block program as a Ziren guest: the same statement as the SP1 guest (`../sp1-block`), so both legs of
the verifier set prove the same eighteen words. It builds on upstream Ziren `d991994c` (`ziren_zk.base` in `../programs/pins.json`),
with the guest's runtime and the host's SDK taken from our fork at the commit `pins.json` names (`ziren.guest_runtime_commit`,
`9dad0989`, public as tag `starfish-beta` on `z0r0z/Ziren`). `../programs/pins.sh ziren` rebuilds the guest and compares its ELF
hash, program key and relation id with `pins.json`; [`docs/REPRODUCE-BETA.md`](../../../docs/REPRODUCE-BETA.md) gives the steps.
`host` runs blocks of real spends natively and in
Ziren's executor and checks both commit the same words; `--prove <dir>` proves the block of spends (compressed) and writes what
OPSuccinct's `export_fixture shrink` takes (`proof.bin`, `program.elf`, `public_values.bin`), and `prove_input` is what
`../e2e/prove-ziren-rec-leg.sh` calls. Needs the Ziren toolchain (`zkmup`, release 20260917 or later, `. ~/.zkm-toolchain/env`).
