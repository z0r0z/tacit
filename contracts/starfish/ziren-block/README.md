# The block program in Ziren (the hash leg)

`guest` is TacitBlocks v2's block program as a Ziren guest: the same statement as the SP1 guest (`../sp1-block`), so both legs of
the verifier set prove the same fourteen words. Ziren is pinned at `d1932fd9`, the revision whose compact shrink OPSuccinct's
Solidity verifier (`contracts/ziren-shrink-verifier` in ProjectZKM/OPSuccinct) checks. `host` runs blocks of real spends natively and
in Ziren's executor and checks both commit the same words; `--prove <dir>` proves the block of spends (compressed) and writes the
files OPSuccinct's `export_fixture shrink` takes. Needs the Ziren toolchain (`zkmup`, release 20260917 or later, `. ~/.zkm-toolchain/env`).
