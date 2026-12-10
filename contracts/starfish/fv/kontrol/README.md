# Kontrol targets

The contract-level targets are the `check_*` functions in
`../halmos/TacitBlocksV2Halmos.t.sol`, imported by
`../../test/fv/FVImport.t.sol`. They keep the harness tied to the real
Solidity source and avoid a second model of the guards.

The first bounded proof targets are:

1. the genesis accounting shape;
2. the non-empty fixed verifier set;
3. the u64 cap boundary;
4. dead-end refund rejection; and
5. the forced-payload length boundary.

The expected command is in `run.sh`. A successful Kontrol run is recorded
with its bound and tool version in the private FV report.
