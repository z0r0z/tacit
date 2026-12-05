# Successor migration research harness (Track B)

This isolated native crate models the first handoff from the current reflection generation to a successor that
carries a verified-outpoint accumulator (VOA) and the pool fold's state (`btc-pool-fold`). No production guest links
it. It does not change `ScanReflection`, the Solidity contracts, a verifier key or the ABI, and it neither generates
nor verifies an SP1 proof. Every test here is a native model test.

## Predecessor authentication and the two anchors

The predecessor's digest is **the existing `ScanReflection::digest()`**, with no new fields and no alternate encoding.
The pinned legacy genesis digest equals `ConfidentialPool.sol`'s `REFLECTION_GENESIS_DIGEST`. As in `reflect.rs`'s
rebase cycle, the guest:

- reads the predecessor state and the predecessor's on-chain consumed and cross-out counters;
- applies `rebase_drain_check`: every fast-lane consume must be folded, and folded cross-outs may lag but never
  exceed the on-chain count;
- calls the existing `ScanReflection::rebase()`;
- commits `rebasedFromDigest = keccak256(abi.encodePacked(digest, consumed, crossouts))`, using
  `generational_rebase_anchor`.

The guest authenticates nothing itself; the contract does. `contract_settle_migration` mirrors `ReflectionLib.attest`'s
migration branch. A nonzero **handoff** record (`handoffReflectionDigest`, `handoffCounts`) is tried first, then the
**live** attested state (`attestedReflectionDigest`, `attestedBitcoinConsumedCount`, `attestedCrossOutCount`). Any
other binding is stale. The successor's header chain must continue from the matching set's tip (`settle`). Both paths
are tested, including a handoff that exists but does not match a live-bound proof.

**The successor genesis is not pinned in deployment config.** A generational deploy must leave
`reflectionResumeDigest_` and `genesisReflectionAnchor_` zero (`ConfidentialPool.sol`, `BadGenerationalConfig`). The
guest derives the successor genesis by rebasing the predecessor state it witnessed. The contract binds that state
through `rebasedFromDigest` and then knows the successor's digest from the proof's public values.

## Successor state and digest

`SuccessorState` holds the rebased `ScanReflection`, the pool fold's `PoolFoldState`, and the context. Its V1 digest is:

`keccak256("tacit-reflection-voa-v1" ‖ bitcoin_network[4] ‖ generation[32] ‖ chain_binding[32] ‖ ScanReflection::digest()[32] ‖ PoolFoldState::digest()[32])`

The pool digest is the canonical commitment from `btc-pool-fold`. It covers the VOA, the consumed set, the pool
nullifier set, the note tree, the anchor roots, the last position and the carrier claims, with explicit lengths and
presence flags. Migrating from a legacy predecessor seeds a fresh pool state. Migrating from a V1 predecessor carries
the whole pool state across.

- **One VOA.** The VOA lives only in the pool state.
- **One consumed set.** The consumed-outpoint set is the scan's `consumed_outpoints_root` and
  `consumed_outpoints_count`: the fast lane's double-mint gate, which `rebase()` keeps. The pool fold works on a copy
  that must equal it, and `cycle` writes the fold's shield consumes back into the scan. A state whose two copies differ
  is refused on resume and on migration. So a note can leave on the fast lane or enter the pool, never both.
- **Pinned identity.** The Bitcoin network and the generation come from a `Generation` implementation compiled into
  the guest, so they are bound by its verifying key and never supplied by a prover. `chain_binding` stays a run-time
  input, which the contract checks against its own.
- **Mandatory authenticated resume.** A `SuccessorState` is created only by `migrate` and advanced only by `cycle`.
  `cycle` first runs `authenticate_prior`: pinned identity, context, the shared consumed set, structural validity of
  the pool state, prior digest, consumed root and header tip.

## Trust boundary

`PredecessorView`, `TrustedPrior`, `BurnFacts` and `ProvenanceResult` stand for values a production guest and
contract would authenticate:
- Ethereum getters and the relay tip;
- the burn envelope from the full canonical block scan;
- `accept_burn_anchored` plus the existing opening and nullifier checks.

This harness verifies the binding, migration and resume logic. It does not authenticate Ethereum state, Bitcoin
blocks or an SP1 proof. The successor-cycle integration tests (`tests/cycle.rs`) do run the real pool fold over real
proofs and the authentic long history. The pool state here is A1's. A2 (`btc-pool-scan`) replaces it with its
block-scan state, which carries a backing latch. The digest slot is the same kind of canonical state digest.

## Validation

From this directory, run `cargo test --release --locked`.
