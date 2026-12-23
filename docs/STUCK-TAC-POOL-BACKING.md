# Pool backing and segmented provenance anchors

Status: design + offline tests (Option D of `docs/STUCK-TAC-BOUNTY.md`). No deployed contract, verifying key, ELF, or existing file is modified.

- Crate: `contracts/sp1/confidential/provenance-anchor/` (`1,593` lines `src/lib.rs`, `1,714` lines `src/tests.rs`, `11` tests).
- Dependencies: in-tree `cxfer-core` and `btc-pool-zk-core`; in-tree `btc-pool-halo2` in `[dev-dependencies]` to run the real pinned Halo2-KZG verifier (`dapp/btc-pool/vk.bin` + `params-k13.bin`) during `cargo test`.
- Mainnet fixtures bundled in `src/`:
  - `mainnet_shield_969148.fixture` — block `969148`, tx `2556426c...` (genesis `T_BTC_SHIELD`, parent `C_in` from `09e57853...:0`).
  - `mainnet_spend_969161.fixture` — block `969161`, tx `1c6e2089...` (first internal `T_BTC_SPEND`, `h_anchor = 969150`).
  - `mainnet_exit_969170.fixture` — block `969170`, tx `f0bc0643...` (first `T_BTC_SPEND` exit, `h_anchor = 969166`).
  - `mainnet_exit_977247.fixture` — block `977247`, tx `ce03b2ef...` (issue #92 exit, `972.07564851` TAC, `h_anchor = 977243`, 580-leaf `PoseidonFrontier`).

## 0. One page

**What it does.** Two gaps stop `cxfer_core::burn_deposit` from bridging valid Bitcoin TAC to Ethereum (`docs/STUCK-TAC-BOUNTY.md` §1):

1. A `T_BTC_SPEND` (`0x6D`) exit produces a transparent note `(asset, C_secp)` with no `T_CXFER` parent.
2. A note with more than 256 transfers hits `ncx > 256` (`burn_deposit.rs:393`), and `reflect.rs` step 4 refuses `pool_memberships` shortcuts because `bitcoinPoolRoot` leaves omit the Bitcoin outpoint (`reflect.rs:665`: *"Binding a shortcut soundly needs an outpoint→leaf accumulator the reflection does not keep — a later generation's feature"*).

`provenance-anchor` implements both rules for a successor reflection generation without requiring private note openings (mainnet `0x6C`/`0x6D` envelopes keep values and blindings confidential):

- `PoolBackingState::fold_carrier` replays confirmed carrier transactions in input order (`0..n`), mirroring `worker/src/btc-shielded-pool.js` and `DESIGN-btc-shielded-pool-security.md` (G1, G2, G3, G9): BIP141 witness auth, `T_BTC_SHIELD` BIP-340 kernel conservation (`E = C_secp − Σ C_in`), refusal of `T_CXFER_BOUND` and fast-lane consumed inputs, in-crate 825-byte sigma + 64-bit BP+ boundary check (`verify_boundary`), depth-32 `PoseidonFrontier`, 144-block anchor window, cross-block nullifiers, and `T_BTC_AGG` (`0x6E`). Verified exits emit a `ProvenanceAnchor` `(asset, outpoint, commitment_hash)`.
- `AnchorSet` is the outpoint→commitment accumulator uniting pool-exit anchors and `1..=256`-hop checkpoints verified through `cxfer_core::burn_deposit::verify_provenance_dag_leaves`, gated by one shared `consumed_burns` set.

**What it assumes.** Soundness of the pinned Halo2-KZG spend circuit (`dapp/btc-pool/pin.json`) and any `T_BTC_AGG` proof wrapper; header-chain PoW and finality stay in the reflection guest; pre-fork pool state is seeded either by genesis replay from block `969026` or by an attested `PoseidonFrontier` checkpoint (§1).

**Numbers.** From the 2026-11-22 count in the brief, `230 / 4,546` unspent notes (`5.06%`) exceed the 256-transfer limit, excluding pool exits (issue #92 alone is `972.08` TAC in one exit note). At `100` TAC/bridge with `anyTac`, dead inventory reaches `50.6` TAC after 10 bridges, `506` TAC after 100, and `2,530` TAC after 500 (at par, excluding exits). With genesis replay or a fork-block checkpoint, both stuck classes become bridgeable (§5).

**Risks.** `SpendProofVerifier` / `AggregateProofVerifier` is injected at the library boundary so the library stays guest-friendly (no `halo2_proofs` in `[dependencies]`); wiring a stub breaks soundness. State sets (`nullifiers`, `credited_shields`, `admitted_exits`, `anchors`, `consumed_burns`) grow with history like `spent_root` / `burn_root`. Adding `PoolBackingState::digest()` and `AnchorSet::digest()` to `priorDigest` is a successor-generation fork. An unbacked shield taints its asset's pool exits until provenance is supplied.

**What was not tested.** No SP1 guest ELF rebuild, no proving-cycle benchmark, no `T_BTC_AGG` SP1 wrapper proof verification (only statement derivation and carrier rules are tested for `0x6E`; all 4 mainnet `0x6C`/`0x6D` proofs are verified with the real pinned Halo2-KZG verifier), and no signet/mainnet deployment.

## 1. Genesis and unknown shield inputs

An empty `PoolBackingState::new()` replays from pool genesis (`969026`). Alternatively, `PoolBackingState::from_checkpoint(height, len, filled, anchor_root, spent_nullifiers)` restores a 32-element `PoseidonFrontier` and rejects unless the frontier hashes to `anchor_root`. Both paths are tested against real mainnet roots (`969148 → 969161 → 969170` from genesis, plus `977243 → 977247` from the 580-leaf mainnet frontier).

If a confirmed `T_BTC_SHIELD` spends a transparent input missing from `proven_supply`, `fold_carrier` returns `EnvelopeOutcome::ShieldUnprovenInput { vin: 0, missing_outpoint }` without mutating state or halting live reflection:

1. Normal recovery: prove that input's ancestry with `AnchorSet::admit_checkpoint` (or resolve its same-block parent `T_CXFER`), insert it into `proven_supply`, and retry `fold_carrier`.
2. Non-halting fallback: if the input cannot be proven, `record_unbacked_shield` checks carrier BIP141 auth, boundary, and Halo2 proof, appends the shield's leaves so the Poseidon tree stays in lockstep with mainnet, and marks `tainted = true` for `body.asset` only. Subsequent exits of that asset still advance the tree and nullifier set (`SpendExitWithheldTainted`), while ordinary reflection and all other assets remain unaffected.

## 2. Conservation argument and worker parity

Supply conservation (`Σ v_exit <= Σ v_shield` for every untainted asset) follows by induction from `DESIGN-btc-shielded-pool-security.md` §3.3 (G3) without revealing note values or blindings:

- Every backed shield proves `Σ v_out = v_dep = Σ v_in < 2^64` via BIP-340 kernel excess `E = C_secp − Σ C_in ≠ O`, the 825-byte boundary lemma (sigma + 64-bit BP+), and the Halo2 proof at `root = 0`. Shield inputs with `bound == true` (`T_CXFER_BOUND`, `0x39`) or present in `consumed_outpoints` are refused so fast-lane supply cannot double-enter the pool.
- Every spend proves `Σ v_in = Σ v_out + v_exit` with 64-bit bounds against a retained root `R[h_anchor]` (`h_anchor ∈ [H − 144, H − 1]`) and fresh nullifiers.

`fold_carrier` matches `worker/src/btc-shielded-pool.js` and `worker-relay/src/btc-pool-indexer.js` across carrier rules:

- Monotonic block height (`confirmed_block_height == tip + 1` when `tip` is set; `commit_block` advances `tip` and prunes roots `< height + 1 - 144`).
- `carrierPoolEnvelopes`: a `T_BTC_SHIELD` on `vin[0]` silences any later `T_BTC_SPEND` in that carrier; a `T_BTC_SHIELD` on `vin > 0` is rejected.
- G9 batch independence: envelopes in one carrier are processed sequentially in input order (`0..n`). Only earlier *accepted* envelopes claim `nullifiers`, `exit_vout`, and `want.vout`, so a later invalid or colliding spend cannot poison an earlier valid spend and desync the Poseidon tree.
- `vin0TacitOp` rejects exits when `vin[0]` carries a transparent Tacit op or `T_BTC_AGG`.
- `bind`, `want` (`value`, `spk_hash`, collision with `exit_vout` or earlier `claimed_vouts`), `exit_vout`, and `dest_spk_hash` match `acceptSpend`.
- `T_BTC_AGG` (`0x6E`): evaluated once per carrier over proofless spends (`proof_len == 0`) in input order, checking exact `agg.n` and `aggregate_statement` while rejecting malformed `0x6E` envelopes.

## 3. Wire format and two compatibility findings

Parsers enforce `DESIGN-btc-shielded-pool.md` §3 (`0x6C`, `0x6D`, `0x6E`), `0 < x < P_FR` on every nullifier and leaf, and strict compressed secp256k1 points on `pk_eph` and `boundary.c_secp`:

1. **`k256` `0x05` compact-point divergence.** `cxfer_core::decompress` calls `k256::EncodedPoint::from_bytes`, which accepts 33-byte points tagged `0x05`, whereas `worker/src/btc-shielded-pool.js` `pointFromCompressed` accepts only `0x02`/`0x03`. `decompress_compressed_secp` checks `b[0] == 0x02 || b[0] == 0x03` explicitly.
2. **`btc-pool-core` vs live mainnet wire layout.** `btc-pool-core::BtcPoolSpendBody` defines `BTC_POOL_OUTPUT_LEN = 218` and `BTC_POOL_EXIT_LEN = 100` (boundary out-of-line), whereas §3, `worker/src/btc-shielded-pool.js`, and mainnet transactions (`2556426c...`, `1c6e2089...`, `f0bc0643...`, `ce03b2ef...`) use `89`-byte outputs and `861`-byte exits with the `825`-byte boundary inline. This crate implements the live mainnet layout.

## 4. Segmented provenance (`AnchorSet`)

`AnchorSet` stores `(asset, outpoint) -> commitment_hash` alongside `consumed_burns: BTreeSet<[u8; 32]>`:

- `mark_consumed(outpoint)` mirrors Ethereum's `consumed_outpoints_root` into the same set.
- `valid_leaves(asset, base)` excludes any outpoint in `consumed_burns`, filters by `asset`, and lets `base` win on outpoint collisions.
- `admit_checkpoint(asset, base, target_outpoint, cxfers)` checks `1 <= cxfers.len() <= 256`, rejects any hop spending an outpoint in `consumed_burns`, calls `cxfer_core::burn_deposit::verify_provenance_dag_leaves`, and admits `target_outpoint` as a reusable `AnchorSource::Checkpoint`.
- `verify_burn(asset, base, burned_outpoint, cxfers)` rejects consumed outpoints, `> 256` hops, and consumed inputs; allows `0`-hop direct burns only against authenticated anchors in `self` (never unauthenticated `base`); runs `verify_provenance_dag_leaves` for `1..=256` hops; and inserts `burned_outpoint` into `consumed_burns`.

Both stuck classes compose: a 600-hop note verifies in `256 + 256 + 88` hops, and issue #92's mainnet pool exit followed by 300 transfers verifies as `PoolExit -> 256-hop checkpoint -> 44-hop burn`.

## 5. Provider holdings after N bridges

Using the bounty's 2026-11-22 count (`230 / 4,546 = 5.06%` of unspent notes past 256 hops, pool exits uncounted) and `L = 100` TAC/bridge under `anyTac`:

| Bridges | Taken on Bitcoin | Stuck today (at par, excl. exits) | Recoverable with this design (with genesis seeding) |
| ---: | ---: | ---: | ---: |
| 10 | 1,000 TAC | 50.6 TAC | ≤ 50.6 TAC (+ backed pool exits) |
| 50 | 5,000 TAC | 253.0 TAC | ≤ 253.0 TAC (+ backed pool exits) |
| 100 | 10,000 TAC | 506.0 TAC | ≤ 506.0 TAC (+ backed pool exits) |
| 500 | 50,000 TAC | 2,530.0 TAC | ≤ 2,530.0 TAC (+ backed pool exits) |

`5.06%` is a note-count share, not value-weighted; pool exits add on top (issue #92 is `972.08` TAC in one note). Pre-fork pool exits require genesis replay from block `969026` or a `from_checkpoint` frontier.

## 6. Fold integration

Wiring into a successor reflection guest touches three places in `reflect.rs` / `burn_deposit.rs`:

1. Carry `PoolBackingState` and `AnchorSet` across cycles and fold `PoolBackingState::digest()` and `AnchorSet::digest()` into `priorDigest` (successor-generation fork; not digest-compatible with the live ELF).
2. In block order, call `fold_carrier` on pool carriers (passing live UTXOs + `AnchorSet` as `proven_supply`, Ethereum's retired outpoints as `consumed_outpoints`, and the pinned Halo2 / `T_BTC_AGG` verifiers), admit emitted `ProvenanceAnchor`s into `AnchorSet`, and call `commit_block(height)` at block end.
3. Route segmented provenance submissions through `AnchorSet::admit_checkpoint` and `AnchorSet::verify_burn` (replacing the `pool_memberships` refusal with outpoint-bound anchors).

## 7. Running the tests

Offline from the crate directory (uses the committed `dapp/btc-pool/params-k13.bin` and `vk.bin`):

```bash
cd contracts/sp1/confidential/provenance-anchor
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

Observed on Rust `1.100.0`: `11 passed; 0 failed; 0 ignored` (`3.6s` after build), clippy clean, rustfmt clean.

| Test | Coverage |
| --- | --- |
| `mainnet_genesis_replay_969148_to_969170_verifies_real_halo2_and_exact_roots` | Genesis replay `969148 → 969161 → 969170` with real pinned Halo2-KZG (`vk_digest == pin.json`), real BIP-340 kernel against parent `C_in`, exact mainnet Poseidon roots at all 3 heights, `from_checkpoint` resumption at `969161`, 1-bit Halo2 proof / `bodyHash` tamper refusal, `bound: true` & consumed input refusal, BIP141 tamper refusal |
| `mainnet_issue_92_exit_977247_verifies_real_halo2_frontier_and_burn_dag` | Issue #92 mainnet exit (`ce03b2ef...`) from real 580-leaf `PoseidonFrontier` at `977243`, real Halo2-KZG + sigma/BP+ verification, exact `root[977247]` (`583` leaves) & `Cx/Cy` match, nullifier replay block, direct burn + 300-hop post-exit segmented burn via `verify_provenance_dag_leaves` |
| `boundary_opens_verifies_dapp_vectors_and_rejects_tampering` | Pinned JS prover boundary (`12345`) + `real_prover_envelope.hex` (`500`) + `chained_exit_envelope.hex` (`250`) + sigma/BP+ 1-byte flip & truncation checks |
| `segmented_provenance_600_hops_and_fast_lane_consumption_gate` | 600-hop history (`256 + 256 + 88`) via `verify_provenance_dag_leaves`, `mark_consumed` fast-lane gate blocking direct burns and downstream checkpoints, inclusive 256 boundary |
| `g9_batch_independence_later_colliding_spend_never_poisons_earlier_valid_spend` | G9 batch independence: colliding `exit_vout` or nullifier on `vin[1]` never rejects valid `vin[0]`; failed `vin[0]` does not block valid `vin[1]` |
| `shield_on_vin0_silences_later_spends_and_shield_on_vin1_is_rejected` | `carrierPoolEnvelopes` parity for `T_BTC_SHIELD` on `vin[0]` vs `vin[1]` |
| `unproven_shield_input_does_not_halt_and_taint_quarantines_only_that_asset` | `ShieldUnprovenInput` non-halting behavior + `record_unbacked_shield` keeping exact mainnet `root[969148]` while tainting only `TAC_ASSET` |
| `worker_carrier_rules_anchor_window_bind_want_and_bind_zero_replay` | Monotonic height guard, 144-block window & pruning, `vin[0]` transparent op, `bind`, `want`, `bind = 0` second-carrier nullifier replay |
| `t_btc_agg_covers_batched_proofless_spends_and_rejects_mismatches` | Missing agg, wrong `agg.n`, batched 2-spend `T_BTC_AGG` exact `aggregate_statement` alongside malformed `0x6E` rejection |
| `canonical_field_and_strict_secp_prefix_checks_match_worker` | `< P_FR`, duplicate nullifiers, `0x05` compact secp256k1 point rejection |
| `cross_asset_isolation_digests_and_hostile_fuzz_corpus` | Cross-asset anchor isolation, `base_leaves` collision precedence, digest sensitivity, every prefix truncation of mainnet tx `ce03b2ef...`, 4,000 pseudo-random payloads |