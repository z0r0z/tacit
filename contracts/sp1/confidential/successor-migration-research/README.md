# Successor migration research harness (Track B)

This isolated native crate models the first handoff from the current reflection generation to a successor that
carries a verified-outpoint accumulator (VOA) and the A2 pool scan's state (`btc-pool-scan`). No production guest links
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

`SuccessorState` holds the rebased `ScanReflection`, the A2 `ScanState`, the context and the header position: the
predecessor's tip (height, hash) and, once a cycle has run, the last authenticated block's hash. Its V1 digest is:

`keccak256("tacit-reflection-voa-v1" ‖ bitcoin_network[4] ‖ generation[32] ‖ chain_binding[32] ‖ ScanReflection::digest()[32] ‖ ScanState::digest()[32] ‖ continues_height[4] ‖ continues_hash[32] ‖ tip_flag[1] [‖ tip[32]])`

`ScanState::digest()` covers the VOA, the shared consumed set, the pool nullifier set, the unbacked-exit set, the
note tree, the anchor roots, the start and next heights, the backing latches and the activation height. Migrating
from a legacy predecessor seeds a fresh pool scan at the pool's start height, whose first cycle must pass through the
predecessor's tip (`scan.height`, `continues_from`). Migrating from a V1 predecessor carries the pool scan and header
position across and must continue from the predecessor's committed tip; the activation height may only be scheduled
for blocks not yet processed.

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
  the pool state, the pinned activation height (`Generation::ACTIVATION`), prior digest, consumed root and header tip.
- **Complete blocks, derived tip.** `cycle` takes a header chain and A2's steps (`PoolBatch`). The chain must continue
  the committed tip (on the first cycle, pass through the predecessor's tip at its height); A2 processes every
  transaction of every block of it against the shared consumed set and must reach the chain's end; the new tip is the
  hash of the chain's last header. No caller-chosen carrier or tip enters the state, and any failure, including an
  A2 halt on an unresolved aggregate, leaves the prior state unchanged.

## Trust boundary

`PredecessorView`, `TrustedPrior`, `BurnFacts` and `ProvenanceResult` stand for values a production guest and
contract would authenticate:
- Ethereum getters and the relay tip;
- the burn envelope from the full canonical block scan;
- `accept_burn_anchored` plus the existing opening and nullifier checks.

This harness verifies the binding, migration, resume and pool-transition logic. It does not authenticate Ethereum
state or an SP1 proof, and the new tip still has to be checked against the relay by the contract, as today. The
integration tests (`tests/cycle.rs`) run A2 over complete blocks with real proofs on the authentic long history,
through `cycle`, using A2's test harness. The scan reflection's own block scan (the fast lane) is not modelled here:
only its consumed set is shared, and `scan.height` is not advanced by a cycle.

## Validation

From this directory, run `cargo test --release --locked`.
