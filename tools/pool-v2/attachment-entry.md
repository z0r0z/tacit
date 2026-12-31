# Read back an attached txBTC adapter (Ethereum alpha)

Use this after AttachTxbtc on the ETH-first mainnet pool in DEPLOYMENTS.md.
Keep the original successful deployment-entry.mjs JSON and its broadcast
record. The original entry must be trusted, including its deployBlock and
unrelated contracts. A failed deployment-entry.mjs run can also print JSON, so check its exit
status before retaining any entry. Never replace the input file in place.

With the pool's pinned Foundry build available, from the repository root:

    node tools/pool-v2/attachment-entry.mjs initial.json "$RPC"

The optional third argument is a TaxisV2Adapter Foundry JSON artifact.
Only its creation bytecode is used, checked against CodePins.sol. Use an
Ethereum RPC supporting finalized and EIP-1898 canonical block hashes.
The tool makes read-only requests. It never signs, broadcasts or edits files.

On success stdout is a candidate entry with contracts.adapter, taxisGate,
the full decimal txbtcAsset and its read.tokenOf mapping. The original
commit and deployBlock still refer to the pool. Keep stderr's block hash,
number, token and adapter alongside the result. Rechecking the same candidate
preserves address casing. Addresses are compared by value without validating
checksum capitalization. A conflicting or partially edited candidate is refused.

The check uses finalized state, independent of who registered the token
or whether a retry produced receipts. It checks the manifest identities,
wrapper, listing in both directions, satoshi unit, predicted CREATE2 address
and adapter getters. A missing wrapper, registration without an adapter,
inconsistent reads or unsupported RPC must leave stdout empty and exit
nonzero. Keep the last verified entry and retry the readback later.

This trusts the selected RPC, the checked-out manifest and source, and the
original verified suite. It does not repeat the gate/draw linkage,
classOf(PROFILE) or seatValues checks performed during deployment.
It does not authenticate receipts, establish the
history of a Bitcoin lock, compare all runtime bytes or check operational
readiness. Review the result independently before using it. Wallet routing,
relayers, artifact pins and any stop time are separate configuration.

## Offline checks

    node tests/pool-v2-attachment-entry.test.mjs
    node tests/pool-v2-deployment-entry.test.mjs

The first uses the pinned local artifact (or ADAPTER_ARTIFACT pointing to
the equivalent JSON) and synthetic responses. Both suites use loopback
for CLI checks. Neither requires a live provider.
