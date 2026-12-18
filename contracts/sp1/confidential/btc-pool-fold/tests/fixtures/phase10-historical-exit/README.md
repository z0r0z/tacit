# Historical mainnet pool-exit regression

Real Bitcoin mainnet withdrawal referenced in issue #92.

## Evidence

- Exit transaction:
  ce03b2ef4453fda112a0c952ab1b8d70523677f2093da9c6b0612f7187191b5d
- Exit output: 0
- Exit block: 977247
- Pool anchor height: 977243
- Reconstructed anchor tree: 580 leaves
- Original Halo2 proof: 2080 bytes
- Subsequent spending transaction:
  834007c9a9266cd2bfaac90c9ec80d14890ced8e46db8a5344ad3ea32804303a
- Spending input: 1
- Spending block: 977279

The fixture contains public transaction data, Merkle
inclusion paths, BIP141 witness inclusion evidence,
33 linked Bitcoin headers, and historical public
pool leaves obtained from the replay service.

## Reproduce

From the repository root:

    cargo test --locked --offline \
      --manifest-path contracts/sp1/confidential/btc-pool-fold/Cargo.toml \
      --test historical_exit -- --nocapture

Requires cached Cargo dependencies and the existing
pinned pool verifier artifacts.

## Validated

- Header chain verification against a pinned anchor.
- Original carrier TXID and witness inclusion.
- Exit script and commitment binding.
- Original Halo2 proof against the reconstructed root.
- Rejection of corrupted proofs, witness paths,
  substituted roots and invalid spending paths.
- Inclusion of the subsequent transaction spending
  the exact historical exit outpoint.

## Security boundary

The terminal Bitcoin block hash is an externally
supplied trust anchor, corroborated by two explorers.

Historical pool leaves are replay-service-derived.
Successful proof verification does not independently
authenticate historical pool-wide backing or
nullifier freshness.

This is negative recovery evidence: a valid historical
withdrawal can subsequently be spent on Bitcoin.
The original exit must not be treated as recoverable.

This test does not establish positive recovery
eligibility, exercise the V2 recovery precheck,
or authorize recovery. No production code, verifier
keys, dependencies or deployed contracts are changed.
