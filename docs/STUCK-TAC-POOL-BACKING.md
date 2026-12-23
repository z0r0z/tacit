# Privacy-preserving pool backing & segmented provenance anchors

Status: design + tests. No deployed contract, verifying key, ELF, or existing source file is changed.
Entry for [`docs/STUCK-TAC-BOUNTY.md`](STUCK-TAC-BOUNTY.md), **option D**.

- **Crate:** `contracts/sp1/confidential/provenance-anchor/` (`1,673` lines `src/lib.rs`, `1,690` lines `src/tests.rs`, `16` offline tests, zero new external dependencies)
- **Mainnet fixtures (bundled, offline):**
  - `src/mainnet_shield_969148.fixture` — Bitcoin mainnet genesis `T_BTC_SHIELD` (block `969148`, tx `2556426c6dd2a320794e57824954ca399d512ab894937e38e0567d6fc0c9cfe3`, parent `T_CXFER` `09e57853020b9ac4386d6deca46410d9ab488ab77c796d001d81bbcfc592615e:0`)
  - `src/mainnet_exit_977247.fixture` — Bitcoin mainnet issue #92 `T_BTC_SPEND` exit (block `977247`, tx `ce03b2ef4453fda112a0c952ab1b8d70523677f2093da9c6b0612f7187191b5d`, `h_anchor = 977243`, 972.07564851 TAC)
- **Read first:** `docs/STUCK-TAC-BOUNTY.md` §1, `contracts/sp1/confidential/DESIGN-btc-shielded-pool.md` §3–§5, `worker/src/btc-shielded-pool.js`
- **Target fold:** `contracts/sp1/confidential/cxfer-core/src/burn_deposit.rs` (`verify_provenance_dag_leaves`, `ncx > 256`), `contracts/sp1/confidential/src/reflect.rs`

## 0. One page

**What it does.** A standalone Rust crate for a successor reflection fold that unblocks both stuck-TAC classes without breaking note privacy or widening the 256-transfer proving cap:

1. **Bitcoin shielded-pool exits (`T_BTC_SPEND`, `0x6D`, `has_exit = 1`) — with zero private openings.** On Bitcoin mainnet, neither shields nor exits publish plaintext amounts or blindings (`DESIGN-btc-shielded-pool.md` §3). `PoolBackingState` therefore never asks for `(value, blinding)`. Instead, it verifies supply backing directly through the pool's own zero-knowledge conservation:
   - `fold_shield` authenticates the carrier (txid merkle + BIP141 witness commitment), checks every shielded input `vin[1..=n_in]` resolves to proven real supply, verifies the BIP-340 kernel signature `E = C_secp − Σ C_in` in-crate, verifies the 825-byte cross-curve sigma + 64-bit Bulletproofs+ boundary in-crate, derives the 12 circuit public inputs in-crate, appends the leaves to the depth-32 Poseidon tree (`btc_pool_zk_core::Tree`), and adds `C_secp` to per-asset homomorphic `c_funded`.
   - `fold_spend` replays spends against the retained 144-block Poseidon root window and cross-block nullifier set, enforcing every carrier rule of `worker/src/btc-shielded-pool.js` (including `T_BTC_AGG` `0x6E` and `vin[0] == T_BTC_SHIELD` silencing). A verified exit emits an authenticated `ProvenanceAnchor` `(outpoint, commitment_hash, asset)` and adds `C_secp` to per-asset homomorphic `c_exited`.
   - If a shield's input provenance is unknown, live reflection does **not** halt: the caller may prove that input with a bounded checkpoint and retry, or call `record_unbacked_shield` to keep the Poseidon tree in lockstep while quarantining (`tainted = true`) **only that asset**.
2. **Long transfer histories (`ncx > 256`).** `AnchorSet::admit_checkpoint` invokes the existing `cxfer_core::burn_deposit::verify_provenance_dag_leaves` on any `1..=256`-hop segment rooted in `C_0`, cmints, or prior anchors, admitting the segment's output as a reusable anchor. `AnchorSet::verify_burn` proves both arbitrarily long histories (tested at 600 hops in 3 segments) and post-exit chains (tested with issue #92's real mainnet exit followed by 300 transfers) against one shared `consumed_burns` set.

**What it assumes.** (1) Soundness of the pinned Halo2-KZG spend circuit (`dapp/btc-pool/pin.json`) and any `T_BTC_AGG` wrapper, supplied via `SpendProofVerifier` / `AggregateProofVerifier` against the 12 public inputs derived in-crate. (2) Header-chain PoW and relay finality remain the reflection guest's responsibility. (3) Pre-existing pool custody at activation requires choosing a genesis strategy (§0.5).

**Numbers.** From the bounty's 2026-11-22 count, **230 of 4,546 unspent notes (5.06%)** exceed the 256-transfer limit (pool exits not counted — e.g., issue #92's real mainnet `0x6D` exit `ce03b2ef...` is 972.07564851 TAC in a single note). At 100 TAC per bridge with no screening (`anyTac`), a provider accumulates 50.6 TAC stuck after 10 bridges, 506 TAC after 100, and 2,530 TAC after 500 (at par, excluding pool exits). With genesis replay or fork-block checkpointing enabled, both stuck classes become bridgeable again (§6).

**Risks.** (1) `SpendProofVerifier` / `AggregateProofVerifier` is an external seam: wiring a permissive stub would let forged proofs pass. (2) State sets (`nullifiers`, `credited_shields`, `admitted_exits`, `anchors`, `consumed_burns`) grow monotonically like the existing spent/burn sets. (3) Adding `PoolBackingState::digest()` and `AnchorSet::digest()` to the reflection guest's `priorDigest` is a successor-generation fork, not digest-compatible with the live ELF. (4) An unbacked shield in mainnet history taints that asset's pool exits until provenance is supplied.

**What was not tested.** No SP1 guest ELF rebuild, no proving-cycle benchmark, no live Halo2-KZG pairing check inside this crate (kept out to avoid adding `halo2_proofs` as a new dependency; the 12 circuit public inputs and exact 2,080-byte mainnet proofs are pinned and passed to `SpendProofVerifier`), and no signet/mainnet deployment.

**How it sits with other entries.** Per bounty §5, Option D is a successor-generation design and composes cleanly with operational Option A/B/C entries (such as #450, #291, #166, #117, #118, #356) that handle stuck TAC today while the live VK stays frozen. Compared to larger Option D designs (e.g. #213), this entry prioritizes minimal review surface (**1 standalone crate, 2 existing path deps, zero edits to existing files**), full worker carrier parity, and non-halting per-asset taint handling.

## 0.5 Genesis & post-activation liveness

An empty `PoolBackingState::new()` starts with an empty Poseidon tree and no retained roots. Three activation choices exist for the successor generation:

1. **Replay from pool genesis (block `969026`).** Fold every historical `T_BTC_SHIELD` and `T_BTC_SPEND` in block order. Exact, trust-minimal, and recovers every backed historical exit; costs a one-time historical replay.
2. **Fork-block checkpoint (`PoolBackingState::from_checkpoint`).** Seed an attested `(anchor_height, anchor_root)` and spent nullifier set at the fork height. Cheaper, and tested directly against mainnet block `977243` → issue #92 exit at block `977247`; trusts the checkpoint root at the fork height.
3. **Start empty (post-fork shields only).** Simplest, but leaves pre-fork pool exits out of scope.

**Post-activation unknown shield inputs (no replay halt).** If a confirmed `T_BTC_SHIELD` spends a transparent input not yet present in the reflection's live UTXO set, `fold_shield` returns `ShieldOutcome::UnprovenInput { missing_outpoint }` without mutating state or halting live reflection:

- **Preferred recovery:** prove that input's ancestry from `C_0` / cmints / existing anchors via `AnchorSet::admit_checkpoint` (or supply its same-block parent `T_CXFER`), add it to `proven_supply`, and retry `fold_shield`.
- **Fallback without halting:** if the input genuinely cannot be proven (e.g. pre-genesis untracked supply), `record_unbacked_shield` verifies the carrier, boundary, and pool proof, appends its leaves so the Poseidon tree stays in exact lockstep with mainnet, and sets `tainted = true` **for that asset only**. Exits of that asset return `SpendOutcome::ExitWithheldTainted` (tree + nullifiers still advance), while ordinary reflection and all other assets continue uninterrupted.

## 1. The problem, stated as an accounting gap

`docs/STUCK-TAC-BOUNTY.md` §1 identifies two edges that block a burn-deposit provenance walk:

1. **Shielded-pool exits (`T_BTC_SPEND`, `0x6D`, `has_exit = 1`).** Exiting Bitcoin's shielded pool creates a transparent Tacit note `(asset, C_secp)` at `(carrier_txid, exit_vout)` with no `T_CXFER` parent. Issue #92 (`tx ce03b2ef...`, block `977247`, 972.07564851 TAC) is a live mainnet example of this class.
2. **Long histories (`ncx > 256`).** `burn_deposit.rs` caps a provenance blob at 256 transfers to bound proving cost. Splitting a note inherits its full history plus the split, so valid TAC past 256 hops is stranded.

Accepting an arbitrary pool-membership leaf without proving supply backing would be unsound (`reflect.rs` refuses unbacked leaves for that reason). Conversely, requiring plaintext `(value, blinding)` openings for shields or exits fails on mainnet because `DESIGN-btc-shielded-pool.md` §3 keeps both shield and exit amounts hidden inside Pedersen commitments.

## 2. Privacy-preserving pool backing (`PoolBackingState`)

Conservation holds end-to-end in zero knowledge without ever revealing a note's value or blinding:

1. **Shield entry (`fold_shield`).** Every transparent input `vin[1..=n_in]` must resolve to a proven real-supply commitment `C_in` of `body.asset`. In-crate `verify_shield_kernel` checks `E = C_secp − Σ C_in ≠ O` and verifies `kernel_sig` under `x(E)` over `SHA-256("tacit-btc-pool-zk-shield-v1" ‖ (txid_wire ‖ vout_le)×n_in ‖ body)`, proving `value(C_secp) == Σ value(C_in)`. In-crate `verify_boundary` checks the 169-byte cross-curve sigma and 591-byte 64-bit Bulletproofs+ range proof, proving `value(C_bjj) == value(C_secp) < 2^64`. The pool proof against derived `SpendPublicInputs` (`root = 0`, `depC = C_bjj`) proves `Σ value(out_leaves) == value(depC)`.
2. **Internal spend & exit (`fold_spend`).** Every spend proves membership in a retained Poseidon root `R[h_anchor]` (`h_anchor ∈ [H − 144, H − 1]`), spends fresh nullifiers not in the cross-block `nullifiers` set, and proves `Σ value(in_leaves) == Σ value(out_leaves) + value(exitC)`. For exits, in-crate `verify_boundary` binds `C_secp` to `exitC < 2^64`.
3. **Homomorphic tracking (`AssetBacking`).** Per asset, `c_funded += C_secp` on backed shields and `c_exited += C_secp` on admitted exits. `net_custody_commitment() = c_funded − c_exited` commits homomorphically to the exact unexited supply without opening a single commitment, while `PoolBackingState` keeps all fields and constructors private so nothing can be credited or debited out of band.

## 3. Carrier authentication & full worker parity

`authenticate_carrier` verifies both the txid merkle path to `confirmed_block_root` and the BIP141 coinbase wtxid commitment (`verify_tx_witness_committed`), stopping witness-swap forgeries that preserve `txid`.

`fold_shield` and `fold_spend` mirror all carrier and consensus checks in `worker/src/btc-shielded-pool.js` (658 lines, read in full):

1. `carrierPoolEnvelopes`: if `vin[0]` holds a `T_BTC_SHIELD`, **only** `vin[0]` is read — any `T_BTC_SPEND` on a later input of the same carrier is rejected (preventing anchoring of exits the live pool ignores).
2. `vin0TacitOp`: an exit in a carrier whose `vin[0]` holds a transparent Tacit op or `T_BTC_AGG` is rejected.
3. `h_anchor ∈ [H − 144, H − 1]` and root retained in the 144-block sliding window (`commit_block` prunes older roots and enforces monotonic block height).
4. `bind`: non-zero `bind` must match an actual carrier input (`extract_inputs`, exact wire byte order).
5. `want` & `claimed(vout)`: any `want` must name a real output paying `>= want.value` with matching `sha256(scriptPubKey)`, must not collide with `exit_vout`, and no other envelope in the carrier may claim `exit_vout`.
6. Nullifiers: unique within a spend, unique across envelopes in one carrier, and absent from the cross-block `nullifiers` set (closing `bind = 0` second-carrier replay).
7. `exit_vout` & `dest_spk_hash`: `exit_vout` must exist in the carrier and satisfy `sha256(scriptPubKey) == dest_spk_hash`.
8. `T_BTC_AGG` (`0x6E`): a proofless spend (`proof_len == 0`) requires exactly one canonical `T_BTC_AGG` on `vin > 0` with `agg.n` equal to the carrier's proofless spend count, verified against the in-crate derived `aggregate_statement`.

## 4. Wire format & two real compatibility findings

The parser follows `DESIGN-btc-shielded-pool.md` §3 and `worker/src/btc-shielded-pool.js` byte-for-byte:

```text
T_BTC_SHIELD = 0x6C ‖ asset(32) ‖ n_in(1) ‖ n_out(1) ‖ output(89)×n_out
             ‖ boundary(825) ‖ kernel_sig(64) ‖ proof_len(2) ‖ proof
T_BTC_SPEND  = 0x6D ‖ asset(32) ‖ h_anchor(4) ‖ bind(36) ‖ n_in(1) ‖ nf(32)×n_in
             ‖ n_out(1) ‖ output(89)×n_out ‖ has_exit(1) ‖ [exit(861)]
             ‖ has_want(1) ‖ [want(44)] ‖ proof_len(2) ‖ proof
T_BTC_AGG    = 0x6E ‖ wrap(1) ‖ n(1) ‖ proof_len(2) ‖ proof
```

Every `leaf` and `nf` is checked to be a non-zero BN254 field element (`0 < x < P_FR_BE`), and every `pk_eph` and `boundary.c_secp` is checked to be a strictly compressed secp256k1 point.

**Two real findings pinned by this crate:**

1. **`k256` / `sec1` `0x05` compact-point divergence.** `cxfer_core::decompress` delegates to `k256::EncodedPoint::from_bytes`, which accepts 33-byte points tagged `0x05` (`Tag::Compact`), whereas `worker/src/btc-shielded-pool.js` `pointFromCompressed` strictly requires `0x02` or `0x03`. `decompress_compressed_secp` enforces `b[0] == 0x02 || b[0] == 0x03` explicitly (pinned in `field_and_curve_canonical_checks_match_worker`).
2. **`btc-pool-core` vs §3/`worker` layout divergence.** `btc-pool-core::BtcPoolSpendBody` uses 218-byte outputs and 100-byte exits (boundary out-of-line), while §3, `worker/src/btc-shielded-pool.js`, and live mainnet transactions (`2556426c...`, `ce03b2ef...`) use 89-byte outputs and 861-byte exits with the 825-byte boundary inline. This crate pins the live mainnet wire format.

## 5. Segmented provenance for `ncx > 256` (`AnchorSet`)

`AnchorSet` unifies pool-exit anchors (`AnchorSource::PoolExit`) and transfer checkpoints (`AnchorSource::Checkpoint`) behind one asset-segregated accumulator and one shared `consumed_burns` set:

- `admit_checkpoint(asset, base_leaves, target_outpoint, cxfers)` enforces `1 <= cxfers.len() <= 256` and runs the real `cxfer_core::burn_deposit::verify_provenance_dag_leaves` over `base_leaves ∪ anchors[asset]`. On success, `(target_outpoint, commitment_hash)` enters `AnchorSet`.
- `verify_burn(asset, base_leaves, burned_outpoint, cxfers)` rejects any `burned_outpoint` already in `consumed_burns`, enforces `cxfers.len() <= 256`, verifies either a `1..=256`-hop suffix via `verify_provenance_dag_leaves` or a 0-hop direct burn of an authenticated anchor in `AnchorSet` (never resolving empty `cxfers` against unauthenticated `base_leaves`), and records `burned_outpoint` in `consumed_burns`.

Both classes compose seamlessly: a 600-hop note verifies in 3 bounded segments (`256 + 256 + 88`), and a pool exit followed by 300 transparent transfers verifies via `PoolExit -> 256-hop checkpoint -> 44-hop burn`.

## 6. Provider holdings after N bridges

Using the bounty's 2026-11-22 count (**230 of 4,546 unspent notes = 5.06%** over the 256-hop limit, pool exits not counted) and a provider taking `L = 100 TAC` per bridge with `anyTac`:

| Bridges | Taken on Bitcoin | Stuck without this design (at par, excl. exits) | Recoverable with this design (given genesis seeding) |
| ---: | ---: | ---: | ---: |
| 10 | 1,000 TAC | 50.6 TAC | ≤ 50.6 TAC (+ all backed pool exits) |
| 50 | 5,000 TAC | 253.0 TAC | ≤ 253.0 TAC (+ all backed pool exits) |
| 100 | 10,000 TAC | 506.0 TAC | ≤ 506.0 TAC (+ all backed pool exits) |
| 500 | 50,000 TAC | 2,530.0 TAC | ≤ 2,530.0 TAC (+ all backed pool exits) |

*Caveats stated plainly:* 5.06% is a count of notes, not a value-weighted share; pool exits (like issue #92's single 972.08 TAC note) add on top of that; and pre-fork exits are recovered only if genesis option 1 (full replay from block `969026`) or option 2 (fork-block checkpoint) is used.

## 7. Reflection fold integration & state digests

Wiring this crate into a successor reflection guest requires three changes in `reflect.rs` / `burn_deposit.rs`:

1. **Carry & commit state.** Thread `PoolBackingState` and `AnchorSet` across cycles and fold `PoolBackingState::digest()` and `AnchorSet::digest()` into the guest's `priorDigest` chain (both digests commit every counter, tree root, nullifier, idempotence set, taint flag, anchor, and consumed burn). Adding them to `priorDigest` is a successor-generation fork, not digest-compatible with the live ELF.
2. **Fold pool blocks.** In block order, call `fold_shield` (using the live UTXO set + `AnchorSet` as `proven_supply`, falling back to `record_unbacked_shield` if unprovable) and `fold_spend` (passing the pinned Halo2-KZG / `T_BTC_AGG` verifier), admitting emitted `ProvenanceAnchor`s into `AnchorSet`, and calling `commit_block(height)` at block end.
3. **Verify segmented burns.** Allow provenance submissions to invoke `AnchorSet::admit_checkpoint` (`<= 256` hops each) and `AnchorSet::verify_burn` against the shared `consumed_burns` set.

## 8. Offline tests & reproduction

Run from the crate directory (the same standalone pattern used by `cxfer-core` and `btc-pool-core`; no network, no external prover):

```bash
cd contracts/sp1/confidential/provenance-anchor
cargo test
cargo clippy --all-targets -- -D warnings
cargo fmt --check
```

Observed result on Rust `1.100.0`: **`16 passed; 0 failed; 0 ignored`** (~2.6s with `[profile.test] opt-level = 3`), `cargo clippy --all-targets -- -D warnings` clean, `cargo fmt --check` clean.

| Test | What it verifies |
| --- | --- |
| `mainnet_genesis_shield_block_969148_verifies_end_to_end` | Real mainnet genesis `T_BTC_SHIELD` (`2556426c...`, block `969148`): BIP141 inclusion, BIP-340 kernel conservation against real parent `C_in`, in-crate sigma + BP+ boundary, leaf #0 match (`0x18e948f3...`), idempotence, bad-`C_in` and BIP141 witness-tamper rejection |
| `mainnet_issue_92_exit_block_977247_verifies_and_anchors_for_burn` | Real mainnet issue #92 exit (`ce03b2ef...`, block `977247`, `h_anchor = 977243`): BIP141 inclusion, `dest_spk_hash`, in-crate sigma + BP+ boundary, exact `Cx/Cy` match, cross-block nullifier replay block, direct & post-exit CXFER burn via real `verify_provenance_dag_leaves` |
| `boundary_opens_verifies_real_dapp_prover_vector_and_rejects_tampering` | Pinned 825-byte JS prover vector: exact opening, wrong value/blinding, zero value, 1-byte sigma/BP+ flips, truncation |
| `real_prover_envelope_parses_and_boundary_verifies` | Dapp prover-built exit envelope (`real_prover_envelope.hex`): canonical parse + boundary verify + opening (500 vs 501) |
| `chained_exit_envelope_parses_and_boundary_verifies` | Dapp prover-built chained split exit (`chained_exit_envelope.hex`): canonical parse + boundary verify + opening (250 vs 251) |
| `segmented_provenance_proves_600_hop_history_through_real_dag_verifier` | 600-hop history proved via 3 segments (`256 + 256 + 88`) through real `verify_provenance_dag_leaves`; double-burn, tampered commitment, empty segment, and inclusive 256-hop boundary checks |
| `pool_exit_followed_by_300_transfers_bridges_via_checkpoint_and_burn` | Combines both stuck classes: real mainnet issue #92 exit + 300 transfers proved via 256-hop checkpoint + 44-hop burn |
| `field_and_curve_canonical_checks_match_worker` | `0`, `P_FR`, `> P_FR`, `fr_from_be_canonical` round-trip, duplicate nullifiers, invalid `0x05` compact secp256k1 points, invalid `0x04` boundary, empty spend |
| `shield_on_vin0_silences_later_spends_in_same_carrier` | `carrierPoolEnvelopes` parity: a `T_BTC_SHIELD` on `vin[0]` silences any `T_BTC_SPEND` on `vin[1..]` |
| `unproven_shield_input_returns_unproven_and_taint_quarantines_only_that_asset` | Unknown shield input returns `UnprovenInput`, retry succeeds when proven, and `record_unbacked_shield` keeps Poseidon root in lockstep while tainting only that asset (`ExitWithheldTainted`) |
| `cross_block_nullifier_blocks_bind_zero_second_carrier_replay` | Replaying a `bind = 0` exit payload in a second carrier is refused by the cross-block nullifier set |
| `carrier_checks_mirror_all_six_worker_rules` | `ANCHOR_WINDOW = 144` bounds & pruning, monotonic `commit_block`, `vin[0]` transparent op, `bind`, `want`, `claimed(vout)`, same-carrier nullifier repeat, `dest_spk_hash`, 2-item witness |
| `aggregate_spend_with_t_btc_agg_enforces_exact_count_and_statement` | Proofless spend requires exact 1 `T_BTC_AGG` on `vin > 0`, matching `agg.n`, and exact `aggregate_statement` |
| `cross_asset_isolation_and_outpoint_collision_defense` | Cross-asset anchor segregation, conflicting commitment refusal, `base_leaves` precedence, no empty-`cxfers` burn on unauthenticated `base_leaves` |
| `state_digests_commit_every_field_and_detect_reordering` | `PoolBackingState::digest()` and `AnchorSet::digest()` move on every state transition |
| `parsers_and_witness_reader_are_panic_free_on_hostile_and_truncated_inputs` | Every prefix truncation of real mainnet tx `ce03b2ef...`, malformed envelope scripts, and 4,000 deterministic pseudo-random payloads across all three parsers |

## 9. Risks & open questions for review

1. **Halo2 verifier wiring.** `SpendProofVerifier` receives the exact 12 derived `SpendPublicInputs` and `proof` bytes, but the Halo2-KZG pairing check itself (`btc-pool-halo2`) is injected rather than linked here to keep zero new external dependencies. Production integration must wire the pinned VK (`dapp/btc-pool/pin.json`) and never a permissive closure.
2. **Unbounded state sets.** `nullifiers`, `credited_shields`, `admitted_exits`, `anchors`, and `consumed_burns` are `BTreeSet`/`BTreeMap`s committed in full by `digest()`. Long-term scaling mirrors the existing spent/burn sets (e.g. IMT roots in the guest).
3. **Wire divergence resolution.** Should `btc-pool-core::BtcPoolSpendBody` (218/100) be updated or retired in favor of the live §3/`worker` layout (89/861)?
4. **Genesis choice.** Does a successor generation prefer full replay from pool genesis block `969026` or a fork-block checkpoint (`from_checkpoint`)?