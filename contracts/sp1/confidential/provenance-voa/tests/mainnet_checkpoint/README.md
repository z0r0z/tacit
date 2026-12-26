# Authentic mainnet checkpoint regression

This native integration regression verifies an authentic TAC
provenance graph containing 258 transfers through two bounded
VOA checkpoints of 200 and 58 transfers, with eight boundary anchors.

## Offline reproduction

Run from the repository root with the existing Rust dependencies
available in the Cargo cache.

```sh
BASE="$PWD/contracts/sp1/confidential/provenance-voa/tests/mainnet_checkpoint"
EVIDENCE="$BASE/evidence"

(cd "$EVIDENCE" && sha256sum -c SHA256SUMS)

export TACIT_M13_COMPACT_DIR="$(mktemp -d)"

tar -xzf "$EVIDENCE/compact.tar.gz" \
  -C "$TACIT_M13_COMPACT_DIR"

(
  cd "$TACIT_M13_COMPACT_DIR"

  echo "4da4c03dcbcc8ccfce1939e60fc0bdf53407afdf8dd9897acc2c2caeee6e4211  SHA256SUMS" \
    | sha256sum -c -

  sha256sum -c SHA256SUMS
)

cargo test \
  --manifest-path contracts/sp1/confidential/provenance-voa/Cargo.toml \
  --release --locked --offline \
  --test mainnet_checkpoint \
  -- --ignored --nocapture --test-threads=1
```

Expected: three passing integration tests.

The compact fixture contains 259 producer transactions,
their TXID and BIP141 inclusion witnesses, and 29,368
contiguous Bitcoin headers.

## Historical spend scan

The separate spend scan requires network access to the
existing Esplora endpoints and the repository's installed
JavaScript dependencies.

After extracting the compact bundle above, run:

```sh
export INPUT="$TACIT_M13_COMPACT_DIR"
export REPO="$PWD"

node "$EVIDENCE/scan-spends.mjs"

(
  cd "$INPUT/spend-scan"
  sha256sum -c "$EVIDENCE/spend-blocks.sha256"
)

cmp "$INPUT/spend-scan/report.json" \
    "$EVIDENCE/spend-report.json"
```

Expected: 29 verified consecutive blocks, 131,502
transactions examined, and zero spends of the candidate
through Bitcoin height 977609.

The scan retains full blocks locally and can resume from
its cache. Full spend-scan blocks are not included in Git.

## Validation boundaries

The terminal Bitcoin hash is an externally supplied
research anchor, not an authenticated Ethereum relay tip.

The native regression uses an empty consumed accumulator
to exercise the checkpoint interface. The separate historical
spend scan establishes nonspending only through the fixed
terminal height.

Neither test establishes provider ownership, current unspent
status, recovery eligibility or production settlement.

No SP1 proof is generated. Recovery and successor activation
remain disabled.
