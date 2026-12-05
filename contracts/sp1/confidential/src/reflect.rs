//! Reflection prover — proves the Bitcoin confidential-pool roots that
//! ConfidentialPool.attestBitcoinStateProven pins as the cross-lane / bridge_mint authority.
//!
//! FULL SCAN: the prover is HANDED the live pool UTXO set, re-derives the resume
//! digest from it (so the contract's `priorDigest == knownReflectionDigest` chain pins the handed
//! set — a wrong handoff fails the digest), then walks EVERY tx of EVERY block in the batch and
//! resolves each tx's vins against that set. Because no tx is skipped (the provided txs must
//! re-hash to the header's merkle root) and no vin is skipped, a relayer can no longer OMIT a
//! Bitcoin spend of a pool note — even a plain, non-protocol spend of a pool UTXO is nullified.
//! That is the completeness the earlier witnessed-effects model (relayer-chosen txs) could not
//! guarantee, so the cross-lane non-membership gate is now sound, not caveated.
//!
//! The note tree, spent-set, and bridge-burn set stay HEADLESS (roots + counts + witnessed
//! transitions, O(Δ)/cycle); only the UTXO set is full in-memory (`LiveUtxoSet`, the vin-lookup
//! source, O(live) to verify once per batch). Per batch: O(live) set-verify + O(block) vin-scan +
//! O(Δ) witnessed spent/note/burn — see the reflection prover memo for the scale envelope.
//!
//! ANCHOR: the guest commits `bitcoinPrevHash` (headers[0]'s prev field) +
//! `bitcoinTipHash` (the last header's hash); ConfidentialPool pins the tip to the canonical
//! BitcoinLightRelay (a matured ancestor of `RELAY.tip()`, at most REFLECTION_MAX_LAG below it) and the
//! prev to the prior attested tip, forcing the whole proven chain to be canonical Bitcoin (self-declared
//! difficulty moot; the maturity depth gives confirmation/reorg tolerance). The ctor binds them: a non-zero
//! BITCOIN_RELAY_VKEY requires a non-zero HEADER_RELAY.
#![cfg_attr(not(test), no_main)]
#[cfg(not(test))]
sp1_zkvm::entrypoint!(main);

use alloy_sol_types::private::U256;
use alloy_sol_types::sol;
use alloy_sol_types::SolType;
use cxfer_core::{
    amm_canonical_pair, amm_derive_farm_id, amm_derive_pool_id_full, bip340_verify, bitcoin, bridge_burn_id, btc_note_leaf,
    burn_deposit, commitment_hash, commitment_hash_compressed, compress, decompress, from_affine_xy,
    imt_membership, imt_non_membership, leaf, nullifier, outpoint_key, pending_deposit_value, scan_tx_spends,
    utxo_membership,
    verify_cxfer_conservation, BURN_SOURCE_DEPOSIT, BURN_SOURCE_REFLECTED,
    CbtcLockFold, FarmEntrySet, FarmRewardSet, FarmRewardState, LiveUtxoSet, Point, PoolReserveSet,
    PoolReserveState, ScanReflection, CBTC_ZK_ASSET_ID,
};
use sp1_zkvm::io;

// The in-guest BN254 Groth16 verifier for T_SWAP_BATCH (reflection-only; pulls the SP1-precompile `bn`
// crate into this ELF, not the settle one). The Track-C 0x2F dispatch (below) folds the Bitcoin-lane batch via
// `swap_batch::fold_swap_batch`, the same clearing verification the settle-side OP_SWAP_BLIND runs on the EVM
// lane, so the two lanes agree on this op. `swap_batch::fold_swap_batch`
// (swap_batch.rs) parses the 0x2F envelope, re-derives the 123 public signals, verifies them against
// the baked BATCH_VK via `groth16::groth16_bn254_verify`, checks the aggregate Pedersen identity +
// distinct-real-spend matching + per-receipt cross-curve sigma, then onboards each receipt's opening — it is
// box-validated end-to-end (guest fold digest matches the JS assembler). See
// ops/DESIGN-in-guest-groth16-verifier.md and the Track-C dispatch comment below.
mod babyjubjub;
#[allow(dead_code)]
mod groth16;
mod swap_batch;

sol! {
    // A self-custody cBTC.zk lock this batch newly tracked (cf. cxfer-core CbtcLockFold). The contract
    // records `cbtcLock[outpoint] = {vBtc, commitment}` so a later ConfidentialPool.mintCbtc can mint the
    // pre-committed cBTC note 1:1 against the lock, gated on a native-ETH escrow. The value-opening
    // (note == vBtc, the conservation peg) is checked at mint, not here.
    struct CbtcLockFolded {
        bytes32 outpoint;     // keccak(lock_txid ‖ lock_vout)
        uint256 vBtc;         // the locked output's sats (objective Bitcoin data, proven by the confirmed tx)
        bytes32 commitment;   // keccak(Cx‖Cy) of the locker's pre-committed cBTC note (anti-griefing bind)
    }
    // (asset_id, ticker, decimals, cid) parsed from an etch this batch authenticated — byte-identical to the
    // settle guest's AssetMeta + ConfidentialPool.AssetMeta so the contract's `_autoRegisterFromMeta` decodes it.
    struct AssetMeta {
        bytes32 assetId;
        bytes16 ticker;
        uint8 tickerLen;
        uint8 decimals;
        bytes32 cid;
    }
    struct BitcoinReflectionPublicValues {
        bytes32 priorDigest;       // the reflected state this cycle continues from
        bytes32 bitcoinPoolRoot;   // note-tree root after the batch
        bytes32 bitcoinSpentRoot;  // spent-set IMT root after the batch
        bytes32 bitcoinBurnRoot;   // bridge-burn set root after the batch
        uint64  bitcoinHeight;     // confirmed Bitcoin height the batch advanced to
        bytes32 newDigest;         // the reflected state after the batch (next cycle's prior)
        bytes32 bitcoinPrevHash;   // headers[0]'s prev-block field — the anchor this batch resumes from
        bytes32 bitcoinTipHash;    // double-SHA256 of the last header — the batch's new tip
        bytes32 ethPoolReflected;  // Mode B: the eth-reflection's ethPool — attest gates it == address(this)
        uint256 cbtcBackingSats;   // cBTC: Σ live self-custody cBTC.zk lock sats (the off-pool buffer reads it)
        // cBTC per-lock surfacing (ops/DESIGN-confidential-defi-v1.md §3): the per-batch deltas the contract
        // records into its per-lock registry. `cbtcLocksFolded` = locks newly tracked this batch (gate the
        // escrow-mint); `cbtcLocksSpent` = tracked locks BARE-spent this batch (a rug — the engine slashes the
        // escrow); `cbtcLocksRedeemed` = tracked locks HONESTLY redeemed this batch (cBTC burned + lock
        // unlocked atomically — the engine's TRUSTLESS escrow-claim gate). Spent and redeemed are mutually
        // exclusive (a redeem retires the lock before the rug scan). Proven arrays, like the settle guest's
        // leaves / bitcoinBurnsConsumed.
        CbtcLockFolded[] cbtcLocksFolded;
        bytes32[] cbtcLocksSpent;
        bytes32[] cbtcLocksRedeemed;
        // FAST-LANE FRESHNESS: how many eth-consumed ν this batch has folded into the spent set. attest
        // gates it == ConfidentialPool.bitcoinConsumedCount, so the spent set can advance ONLY after every
        // recorded consume is folded — closing the stale-eth-proof double-credit.
        uint64  consumedCount;
        // CROSS-OUT FRESHNESS: the eth-reflection's crossOutCount (complete as of its finalized slot). attest
        // gates it == ConfidentialPool.crossOutCount, so a 0x65 mint can fold ONLY against a cross-out set
        // current as of NOW — closing the stale-eth-proof cross-out censorship (mirror of consumedCount).
        uint64  crossOutCount;
        // FORWARD-LANE FRESHNESS: real cross-out mints (0x65) this batch has folded into the pool root. For a
        // Mode-B batch it is carried state; for a forward batch (mode_b == 0) attest gates it ==
        // ConfidentialPool.crossOutCount, so a forward scan advances only when NO cross-out mint is pending an
        // unfolded 0x65 — the skip-not-panic forward fold can then never drop a real mint. Bitcoin-driven
        // (folds when the mint lands), so it lags crossOutCount across the burn→mint gap, during which Mode-B
        // (gated on crossOutCount) still advances.
        uint64  foldedCrossOutCount;
        // Trustless metadata: assets whose etch this batch authenticated (BIP141 witness commitment + the
        // canonical provenance header chain) — surfaced so attest can lazy-register each canonical ERC20.
        // The SP1 proof binds them to a real, confirmed etch, so the contract needs no further anchor.
        AssetMeta[] attestedAssetMetas;
        // value-free Bitcoin-authorized calls → ConfidentialPool.pendingBtcCall, flat (callId, recordHash) pairs.
        bytes32[] btcCallsFolded;
        // GENERATIONAL RESUME: on a successor generation's FIRST cycle this binds the drained predecessor it
        // rebased from — keccak(predecessorDigest ‖ predecessorConsumedCount ‖ predecessorCrossOutCount), which
        // the successor contract re-derives from the predecessor's exposed getters and requires on that first
        // attest. [0;32] on every other cycle (and on a genesis-anchored deploy). Appended after the original
        // fields so the existing ABI offsets are unchanged (this struct is decoded only by
        // attestBitcoinStateProven, never the router). See ScanReflection::rebase + generational_rebase_anchor.
        bytes32 rebasedFromDigest;
        // DEPLOYMENT BINDING: keccak(chainid ‖ poolAddress) of this deployment, read as a witness and committed
        // here so a later attest gate can require it == keccak(chainid, address(this)). The bound CXFER fold
        // (0x39) onboards a note ONLY when its envelope target_chain_binding == this value, so a note homed to a
        // different deployment is skipped. Appended so existing field offsets are unchanged.
        bytes32 chainBinding;
        // FAST-LANE SOURCE BINDING: one flag per fast-lane consumed source (1:1 with the consumed-ν order),
        // 1 = the retired Bitcoin note was generation-bound, 0 = legacy. Surfaced so a later ConfidentialPool
        // commit can gate the fast lane per generation.
        uint8[] consumedBound;
        // Effects (lock spends/redemptions, cBTC-lock folds, asset-metas, btc-calls) this block authenticated
        // beyond the per-cycle surfacing cap. Rather than surface an unbounded set — which would let a
        // junk-flooded block push attest over the Ethereum gas limit and halt the pipeline — the guest surfaces
        // at most the cap in the arrays above and commits the remainder as BOUNDED CHUNKS: the deferred leaves,
        // ordered TERMINALS FIRST (0x04 spends, 0x05 redemptions, then 0x01 locks, 0x02 metas, 0x03 calls), are
        // split into groups of 8 and each group hashed into its own running-keccak root. The contract queues
        // each root and anyone drains them permissionlessly, one bounded transaction per chunk, in order — so an
        // arbitrarily large bundle always drains instead of being permanently unprocessable, and no deferred
        // registration is ever applied ahead of a deferred retirement. `overflowCount` is the TOTAL deferred
        // leaf count; each chunk holds 8 except the last. Empty list / zero count when nothing was deferred.
        bytes32[] overflowRoots;
        uint64 overflowCount;
        // Nesting level of every root in `overflowRoots`: 1 (the common case) means each is a real leaf
        // chunk (drain via ConfidentialPool.drainOverflow); N>1 means each is itself a chunk of level-(N-1)
        // roots (drain via drainOverflowRoots, which requeues them one level down). Bounds the number of
        // SSTOREs attest() performs for the overflow queue no matter how large the deferred backlog is.
        uint64 overflowRootLevel;
    }
}

fn r_n<const N: usize>() -> [u8; N] {
    let v: Vec<u8> = io::read();
    v.try_into().expect("witness field length")
}
fn r32() -> [u8; 32] {
    r_n::<32>()
}
fn r33() -> [u8; 33] {
    r_n::<33>()
}
fn r_path() -> Vec<[u8; 32]> {
    (0..32).map(|_| r32()).collect()
}

/// Resume anchor: the headless roots + counts, the HANDED live UTXO set (sorted (key,value)
/// pairs), and the height. `from_sorted` rejects an unsorted/duplicate handoff; the digest
/// re-derivation pins the set's root + size (the contract chains it), so this IS the O(live)
/// verify-once step — no separate root check needed.
fn read_scan_prior_state() -> ScanReflection {
    let pool_root = r32();
    let note_count: u64 = io::read();
    let spent_root = r32();
    let spent_count: u64 = io::read();
    let n_live: u32 = io::read();
    // Each live entry is (outpoint key, commitment_hash, asset_id, auth_key, bound): the asset and the
    // Bitcoin spend key are carried so the CXFER fold re-imposes the full authenticated leaf on a spend, and
    // the bound tag selects the leaf domain (btc_note_leaf vs btc_note_leaf_bound). The digest commits all
    // five; a retired outpoint must reproduce its own leaf under its own generation domain.
    let live_quints: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32], u8)> =
        (0..n_live).map(|_| (r32(), r32(), r32(), r32(), io::read::<u8>())).collect();
    let live =
        LiveUtxoSet::from_sorted_tagged(live_quints).expect("handed live UTXO set not sorted/unique");
    let burn_root = r32();
    let burn_count: u64 = io::read();
    let height: u64 = io::read();
    // cBTC.zk resume state: the live self-custody lock set (key, sats-as-32B, asset) + the running
    // Σ backing sats. Both ride digest() (cxfer-core), so a wrong handoff fails the priorDigest chain.
    // Empty for a no-lock batch (n=0, sats=0); the assembler/indexer emit the prior set for live locks.
    let n_cbtc_locks: u32 = io::read();
    // cBTC.zk self-custody locks carry no Bitcoin note-spend key (the zero sentinel); the set only
    // needs (key, sats, asset) for backing conservation, so the auth slot is a fixed zero.
    let cbtc_lock_quads: Vec<([u8; 32], [u8; 32], [u8; 32], [u8; 32])> =
        (0..n_cbtc_locks).map(|_| (r32(), r32(), r32(), [0u8; 32])).collect();
    let cbtc_locks = LiveUtxoSet::from_sorted(cbtc_lock_quads)
        .expect("handed cBTC lock set not sorted/unique");
    let cbtc_backing_sats: u64 = io::read();
    // Track B resume state: the per-pool reserve registry — (pool_id, asset_a, asset_b, reserve_a,
    // reserve_b, total_shares, c0_backed, fee_bps, protocol_fee_bps, k_last, protocol_fee_accrued). Rides digest()
    // (cxfer-core), so a wrong handoff (forged reserve / flipped backing flag / forged accrued skim) fails
    // the priorDigest chain. Empty for a no-AMM-pool batch (n=0).
    let n_pools: u32 = io::read();
    let pool_entries: Vec<([u8; 32], PoolReserveState)> = (0..n_pools)
        .map(|_| {
            let pool_id = r32();
            let asset_a = r32();
            let asset_b = r32();
            let reserve_a: u64 = io::read();
            let reserve_b: u64 = io::read();
            let total_shares: u64 = io::read();
            let c0_backed: u32 = io::read();
            // The pool's LP swap-fee tier — committed in the pool leaf (PoolReserveSet::root) so a resumed cycle
            // cannot hand a forged tier. Price-determining: the swap folds re-clear against the CURRENT reserves
            // with `get_amount_out(.., fee_bps)`, so a forged tier would move every subsequent clearing price.
            let fee_bps: u16 = io::read();
            // Protocol-fee (lazy mintFee) state — committed in the pool leaf (PoolReserveSet::root)
            // so a resumed cycle can't forge the accrued skim. All zero for a no-skim pool.
            let protocol_fee_bps: u16 = io::read();
            let k_last: u128 = io::read();
            let protocol_fee_accrued: u64 = io::read();
            // The pool's capability byte — committed in the pool leaf (PoolReserveSet::root) so a resumed cycle
            // cannot hand a forged byte. Read last, matching the reflect-stdin serializer's write order.
            let capability_flags: u8 = io::read();
            (
                pool_id,
                PoolReserveState {
                    asset_a,
                    asset_b,
                    reserve_a,
                    reserve_b,
                    total_shares,
                    c0_backed: c0_backed != 0,
                    fee_bps,
                    protocol_fee_bps,
                    k_last,
                    protocol_fee_accrued,
                    capability_flags,
                },
            )
        })
        .collect();
    let pools = PoolReserveSet::from_sorted(pool_entries)
        .expect("handed pool reserve set not sorted/unique");
    // FAST LANE resume: how many eth-consumed ν have already been folded into the spent set (rides
    // digest(), so a forged handoff fails the priorDigest chain). 0 until the first fast-lane consume.
    let consumed_count: u64 = io::read();
    // FAST LANE / Mode-B anchor resume: the eth-reflection accumulator digest committed by the last
    // Mode-B cycle ([0;32] until the first). Rides digest(), so a forged handoff fails the priorDigest
    // chain — and the Mode-B fold below requires the eth proof's prior to continue exactly this.
    let eth_refl_digest = r32();
    // Farms (SPEC-CONTROLLER-VAULT-AMENDMENT §4): the per-farm reward-per-share accumulator handoff —
    // (farm_id, rate, total_shares, rps, last_height), read right after eth_refl_digest. Rides digest()
    // (cxfer-core), so a forged handoff (a forged rps / total_shares that would let an over-reward harvest
    // pass) fails the priorDigest chain. Empty (n=0) for a no-farm chain. The per-staker receipts ride the
    // note tree (pool_root) + spent set (already resumed above), so they need NO separate handoff.
    let n_farms: u32 = io::read();
    let farm_entries: Vec<([u8; 32], FarmRewardState)> = (0..n_farms)
        .map(|_| {
            let farm_id = r32();
            let rate: u64 = io::read();
            let total_shares: u64 = io::read();
            let rps: u128 = io::read();
            let total_reward_debt: u128 = io::read(); // Σ shares_i·entry_i over live positions (MasterChef debt)
            let last_height: u64 = io::read();
            let launcher_pubkey = r33(); // the farm launcher (∈ farm_id); gates T_FARM_REFUND auth
            let lp_asset = r32(); // amm_derive_lp_asset_id(pool_id); a T_LP_BOND must spend this asset
            let start_height: u64 = io::read(); // campaign window [start, end] — accrue clamps to it
            let end_height: u64 = io::read();
            (
                farm_id,
                FarmRewardState {
                    rate,
                    total_shares,
                    rps,
                    total_reward_debt,
                    last_height,
                    launcher_pubkey,
                    lp_asset,
                    start_height,
                    end_height,
                },
            )
        })
        .collect();
    let farm_rewards =
        FarmRewardSet::from_sorted(farm_entries).expect("handed farm reward set not sorted/unique");
    // Per-position entry stamps (receipt leaf → entry rps), read right after the farm reward set to match
    // digest() order. This is the reflection's analogue of `FarmController.entryRps`: the checkpoint is
    // stamped at fold time, so it cannot ride the receipt note and must be handed across cycles. It rides
    // digest(), so a forged handoff (a rolled-back stamp, which is what a double-harvest needs) fails the
    // priorDigest chain. Empty (n=0) until the first bond.
    let n_stamps: u32 = io::read();
    let stamp_entries: Vec<([u8; 32], u128)> = (0..n_stamps)
        .map(|_| {
            let leaf = r32();
            let entry_rps: u128 = io::read();
            (leaf, entry_rps)
        })
        .collect();
    let farm_entries_set =
        FarmEntrySet::from_sorted(stamp_entries).expect("handed farm entry set not sorted/unique");
    // ETH→BTC cross-out replay gate resume: the consumed-cross-out (claim_id) IMT root + count, read after
    // the farm entry set (matches digest() order). Rides digest(), so a rolled-back set fails the priorDigest chain — a resumed
    // cycle can't drop an already-minted claim and re-mint it.
    let consumed_crossout_root = r32();
    let consumed_crossout_count: u64 = io::read();
    // ETH→BTC honored-message set resume: the honored msg_id IMT root + count, read right after the
    // cross-out replay gate (matches digest() order). Rides digest(), so a resumed cycle can't roll back which
    // Ethereum-authorized messages this lane has honored and re-apply one. Sentinel-seeded (count 1) fresh.
    let honored_msg_root = r32();
    let honored_msg_count: u64 = io::read();
    // Real cross-out mints folded so far (read after the honored-message set, matching digest() order). Rides
    // digest(), so a resumed forward cycle can't forge being caught up to the on-chain crossOutCount.
    let folded_crossout_count: u64 = io::read();
    // CROSS-LANE DOUBLE-MINT GATE resume: the consumed-outpoint IMT root + count, read LAST (matches digest()
    // order). Rides digest(), so a resumed cycle can't drop an already-fast-consumed outpoint and re-open its
    // scan-free burn-deposit. Sentinel-seeded (count 1) on a fresh chain.
    let consumed_outpoints_root = r32();
    let consumed_outpoints_count: u64 = io::read();
    // The Ethereum sync committee the next Mode-B proof must start from ([0;32] = the pinned genesis committee),
    // then the pending burn-deposit set. Both ride digest() in this order.
    let eth_sync_committee = r32();
    let pending_deposit_root = r32();
    let pending_deposit_count: u64 = io::read();
    ScanReflection {
        pool_root,
        note_count,
        spent_root,
        spent_count,
        live,
        burn_root,
        burn_count,
        height,
        cbtc_locks,
        cbtc_backing_sats,
        pools,
        consumed_count,
        eth_refl_digest,
        honored_msg_root,
        honored_msg_count,
        farm_rewards,
        farm_entries: farm_entries_set,
        consumed_crossout_root,
        consumed_crossout_count,
        folded_crossout_count,
        consumed_outpoints_root,
        consumed_outpoints_count,
        eth_sync_committee,
        pending_deposit_root,
        pending_deposit_count,
    }
}

/// The generational-rebase drain gate over the predecessor's folded counts vs its on-chain counters.
///
/// Fast-lane consumes MUST be fully folded. An unfolded consume's source note is still live in the reflected
/// state, and the rebase would hand that live note to the successor while its value has already left on
/// Ethereum. Every attest already forces `consumed_count == bitcoinConsumedCount`, so this never blocks.
///
/// Cross-out mints need NOT be. A cross-out's Bitcoin mint can only be broadcast by its burner (the chain
/// stores only a hash of the destination leaf), so an exact-equality gate lets anyone who records a cross-out
/// and never mints it make every rebase proof unsatisfiable — after `createNextGen` has already retired the
/// predecessor. Admitting a lag is sound: the rebase keeps the consumed-cross-out replay set, and the
/// successor's cross-out set is its own pool's (its eth-reflection is bound to the successor address), so a
/// pending claim is never a member there. Its mint folds only in the predecessor's reflection, which keeps
/// running after retirement, and the note it creates is exitable only through the predecessor — one
/// generation, never two. A folded count above the on-chain count is impossible for an honest predecessor.
fn rebase_drain_check(
    folded_consumed: u64,
    onchain_consumed: u64,
    folded_crossout: u64,
    onchain_crossout: u64,
) -> Result<(), &'static str> {
    if folded_consumed != onchain_consumed {
        return Err("predecessor not drained: unfolded fast-lane consumes");
    }
    if folded_crossout > onchain_crossout {
        return Err("predecessor inconsistent: more cross-out mints folded than recorded");
    }
    Ok(())
}

#[cfg(test)]
mod rebase_drain_tests {
    use super::rebase_drain_check;

    #[test]
    fn consumes_must_be_fully_folded() {
        assert!(rebase_drain_check(4, 4, 3, 3).is_ok());
        assert!(rebase_drain_check(4, 6, 3, 3).is_err(), "an unfolded consume must block the rebase");
        assert!(rebase_drain_check(5, 4, 3, 3).is_err(), "a folded count above the counter is inconsistent");
    }

    #[test]
    fn a_pending_cross_out_mint_does_not_block_the_rebase() {
        // A burner who records a cross-out and never broadcasts its Bitcoin mint must not be able to strand
        // the migration: the claim stays payable in the predecessor's reflection alone.
        assert!(rebase_drain_check(4, 4, 3, 4).is_ok());
        assert!(rebase_drain_check(0, 0, 0, 1_000).is_ok());
        assert!(rebase_drain_check(4, 4, 4, 3).is_err(), "more folded mints than recorded is inconsistent");
    }
}

/// One spent-set IMT insert witness (the low leaf + the two paths). ν comes from the scan.
fn read_spent_insert() -> ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>) {
    let low_value = r32();
    let low_next = r32();
    let low_index: u64 = io::read();
    let low_path = r_path();
    let new_path = r_path();
    (low_value, low_next, low_index, low_path, new_path)
}

/// One bridge-burn set insert witness (ν → destCommitment; the low node + the two paths).
fn read_burn_insert() -> (
    [u8; 32],
    [u8; 32],
    [u8; 32],
    u64,
    Vec<[u8; 32]>,
    Vec<[u8; 32]>,
) {
    let low_key = r32();
    let low_next = r32();
    let low_value = r32();
    let low_index: u64 = io::read();
    let low_path = r_path();
    let new_path = r_path();
    (low_key, low_next, low_value, low_index, low_path, new_path)
}

/// Everything a burn-deposit fold reads from the witness stream, in stream order.
struct DepositWitness {
    burned_cx: [u8; 32],
    burned_cy: [u8; 32],
    spent_insert: ([u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>),
    burn_insert: ([u8; 32], [u8; 32], [u8; 32], u64, Vec<[u8; 32]>, Vec<[u8; 32]>),
    co_is_member: u32,
    co_value: [u8; 32],
    co_next: [u8; 32],
    co_index: u64,
    co_path: Vec<[u8; 32]>,
    note_path: Vec<[u8; 32]>,
    prov_headers: Vec<Vec<u8>>,
    blob: Vec<u8>,
}

fn read_deposit_witness() -> DepositWitness {
    let burned_cx = r32();
    let burned_cy = r32();
    let spent_insert = read_spent_insert();
    let burn_insert = read_burn_insert();
    // CROSS-LANE DOUBLE-MINT GATE presence witness (mirror fold_crossout): the prover makes an EXPLICIT claim
    // about whether the burned outpoint is in consumed_outpoints_root, and must PROVE it. `co_is_member != 0` →
    // a membership proof (the outpoint was already retired on the fast lane → no second mint); else → a
    // non-membership proof (fresh → fold the burn). A lying claim is unprovable and aborts. For a member claim
    // the leaf is (burned_outpoint, co_next); for a non-member claim it is the straddling low leaf
    // (co_value, co_next).
    let co_is_member: u32 = io::read();
    let co_value = r32();
    let co_next = r32();
    let co_index: u64 = io::read();
    let co_path = r_path();
    // The proven-real burned note is onboarded as a pool member (so the Ethereum mint binds v_mint == v_burn via
    // pool-membership + kernel); its note-tree append path is witnessed.
    let note_path = r_path();
    // The deposit's historical header chain. Headers are objective, public Bitcoin facts: anyone can fetch the
    // real ones, and a forged one fails PoW/chain-linkage. Committing them on Bitcoin would blow the standard tx
    // weight limit for a note whose provenance reaches back further than the batch's own anchor window.
    let n_prov_headers: u32 = io::read();
    let prov_headers: Vec<Vec<u8>> = (0..n_prov_headers).map(|_| io::read()).collect();
    // The provenance DAG. It is verified, not trusted: every hop carries real transaction bytes whose txid is
    // recomputed, is proven into a block by merkle path, has that block proven canonical by the header chain
    // above, and has its value conservation re-checked; the chain must terminate at the burned outpoint, and
    // exactly one real transaction produces that outpoint. Anyone can rebuild it from public chain data.
    let blob: Vec<u8> = io::read();
    DepositWitness {
        burned_cx,
        burned_cy,
        spent_insert,
        burn_insert,
        co_is_member,
        co_value,
        co_next,
        co_index,
        co_path,
        note_path,
        prov_headers,
        blob,
    }
}

enum DepositOutcome {
    /// Verified and recorded (or proven already recorded).
    Folded,
    /// Verified, but the burned outpoint was already retired on the fast lane: nothing to mint.
    AlreadyConsumed,
    /// The witness did not prove the deposit. When the burn is scanned it becomes pending; a completion that
    /// does not verify is a bad proof.
    Unverified,
}

/// Verify a burn-deposit — the burned note at `(burned_txid, burned_vout)` descends from its asset's supply
/// through confirmed, conserving CXFERs, over a header chain ending at `anchor` — and fold it: ν into the spent
/// set, the deposit note into the note tree, its burnId into the burn set. Shared by the scan (the burn's own
/// block) and by the completion of a pending deposit in a later batch.
#[allow(clippy::too_many_arguments)]
fn fold_burn_deposit(
    state: &mut ScanReflection,
    attested_metas: &mut Vec<AssetMeta>,
    anchor: &[u8; 32],
    b_asset: &[u8; 32],
    env_nu: &[u8; 32],
    env_dest: &[u8; 32],
    env_target: &[u8; 32],
    burned_txid: &[u8; 32],
    burned_vout: u32,
    w: &DepositWitness,
) -> DepositOutcome {
    let verdict = (|| -> Option<DepositOutcome> {
        // The DAG (cxfers/cmints/etch/pool-memberships) is untrusted prover-supplied stdin
        // (see above): a malformed or non-conserving blob simply fails to verify (skip via
        // None). The header chain is a separate stdin field, read above.
        let pb = burn_deposit::ProvenanceBlob::parse(&w.blob)?;
        let etch_tx = pb.etch_tx;
        let etch_index = pb.etch_index;
        let etch_siblings = pb.etch_siblings;
        let etch_wtxid_siblings = pb.etch_wtxid_siblings;
        let etch_coinbase = pb.etch_coinbase;
        let etch_cb_txid_siblings = pb.etch_cb_txid_siblings;
        #[allow(clippy::type_complexity)]
        let cmints: Vec<(Vec<u8>, Vec<u8>, Vec<[u8; 32]>, u32, Vec<[u8; 32]>, Vec<u8>, Vec<[u8; 32]>)> =
            pb.cmints
                .into_iter()
                .map(|c| {
                    (
                        c.reveal_tx,
                        c.commit_tx,
                        c.merkle_siblings,
                        c.merkle_index,
                        c.reveal_wtxid_siblings,
                        c.reveal_coinbase,
                        c.reveal_cb_txid_siblings,
                    )
                })
                .collect();
        let prov = pb.prov;
        let pool_memberships = pb.pool_memberships;
        // (1) the pre-anchor chain is canonical Bitcoin: valid PoW + tip == this batch's anchor.
        let refs: Vec<&[u8]> = w.prov_headers.iter().map(|h| h.as_slice()).collect();
        if refs.is_empty() || bitcoin::verify_header_chain(&refs)? != *anchor {
            return None;
        }
        // (2) every provenance CXFER's confirmed block root is one of the canonical chain's roots.
        // Runs regardless of etch presence: a DAG cxfer's OWN inclusion must always be proven,
        // whichever leaf source (C_0 or a pool-membership shortcut) it ultimately terminates at.
        if !prov.iter().all(|c| {
            w.prov_headers
                .iter()
                .any(|h| bitcoin::extract_merkle_root(h) == c.confirmed_block_root)
        }) {
            return None;
        }
        // valid_leaves accumulates every admissible DAG-termination point this burn may use:
        // C_0 + authorized cmints (etch-anchored, below — gated on a REAL etch being present) and
        // pool-membership shortcuts (gated on nothing but their own membership proof, further
        // below). ORIGINAL holders whose note is C_0 itself (or a short cmint-rooted chain) keep
        // working exactly as before; an actively-traded coin instead reaches a pool-membership
        // leaf a few real hops back — NEITHER path is weaker than the other, both bottom out in
        // an already-proven fact (a canonical etch anchor, or the reflection's own prior state).
        let mut valid_leaves: Vec<([u8; 32], [u8; 32])> = Vec::new();
        // (3) the etch is OPTIONAL — an empty etch_tx means this burn relies solely on
        // pool-membership shortcuts below. When present, it must be a valid CETCH in a canonical
        // block, asset-bound (fixed OR mintable; the mint_authority gates the cmints). C_0 is its
        // supply note. `?` here is safe: this whole block only runs when an etch was ACTUALLY
        // supplied, so a malformed one fails this burn's verification (skip, fold nothing)
        // rather than being silently ignored.
        if !etch_tx.is_empty() {
            let etch_txid = bitcoin::compute_txid(&etch_tx)?;
            let (c0_compressed, mint_authority, _dec) =
                bitcoin::verify_etch_anchor(&etch_tx, b_asset)?;
            let etch_root =
                bitcoin::verify_merkle_path(&etch_txid, &etch_siblings, etch_index);
            if !w.prov_headers
                .iter()
                .any(|h| bitcoin::extract_merkle_root(h) == etch_root)
            {
                return None;
            }
            // The CETCH (C_0 + mint authority) is read from the etch WITNESS, so bind it to the
            // block (BIP141), not just txid-merkle inclusion — else a swapped witness with a fake
            // CETCH would pass and forge the asset's supply anchor / mint authority.
            bitcoin::verify_tx_witness_committed(
                &etch_tx,
                etch_index,
                &etch_wtxid_siblings,
                &etch_coinbase,
                &etch_cb_txid_siblings,
                &etch_root,
            )?;
            // valid supply leaves = C_0 + each issuer-authorized cmint output, the cmint reveal
            // confirmed in the canonical chain. A fixed-supply asset has mint_authority = 0, so
            // verify_cmint_authorized rejects every cmint → leaves = [C_0] (self-enforcing).
            let c0_outpoint = outpoint_key(&etch_txid, 0);
            let c0_ch = commitment_hash_compressed(&c0_compressed)?;
            valid_leaves.push((c0_outpoint, c0_ch));
            let mut seen_commits: Vec<[u8; 32]> = Vec::with_capacity(cmints.len());
            for (
                reveal_tx,
                commit_tx,
                msib,
                midx,
                reveal_wtxid_siblings,
                reveal_coinbase,
                reveal_cb_txid_siblings,
            ) in &cmints
            {
                let reveal_txid = bitcoin::compute_txid(reveal_tx)?;
                let root = bitcoin::verify_merkle_path(&reveal_txid, msib, *midx);
                if !w.prov_headers
                    .iter()
                    .any(|h| bitcoin::extract_merkle_root(h) == root)
                {
                    return None;
                }
                // Replay guard: ONE commit tx authorizes ONE mint. The issuer signature binds the
                // commit's input anchor but NOT which commit OUTPUT the reveal spends, so two
                // reveals spending different outputs of the same commit would reuse a single
                // authorization to mint two supply leaves. Reject a repeat (one commit ⇒ one leaf).
                let commit_txid = bitcoin::compute_txid(commit_tx)?;
                if seen_commits.contains(&commit_txid) {
                    return None;
                }
                seen_commits.push(commit_txid);
                // The CMINT envelope is read from the reveal's WITNESS — bind it (BIP141).
                // commit_tx needs no witness auth: bound by txid (reveal spends it) + its inputs.
                bitcoin::verify_tx_witness_committed(
                    reveal_tx,
                    *midx,
                    reveal_wtxid_siblings,
                    reveal_coinbase,
                    reveal_cb_txid_siblings,
                    &root,
                )?;
                valid_leaves.push(burn_deposit::verify_cmint_authorized(
                    b_asset,
                    &mint_authority,
                    &etch_txid,
                    reveal_tx,
                    commit_tx,
                )?);
            }
        }
        // (4) pool-membership shortcut leaves are REFUSED. A tree leaf commits (asset, cx, cy,
        // owner) but no outpoint, so `verify_pool_membership_leaf` can only hand back the outpoint
        // it was given; the DAG then accepts any hop whose witnessed input is that (outpoint,
        // commitment) pair, and a hop's conservation kernel needs nothing but the note's opening.
        // A holder of any tracked note's opening could therefore spend a dust UTXO of their own
        // "as" that note, burn the hop's output and mint the note's value here — repeatably,
        // while the real note stays live on Bitcoin. The etch and cmint leaves have no such gap
        // (their outpoints are derived from the etch / reveal tx itself), so a lineage must bottom
        // out there. A blob that carries memberships is a prover choice, deterministic for every
        // prover: skip (fold nothing), never abort. Binding a shortcut soundly needs an
        // outpoint→leaf accumulator the reflection does not keep — a later generation's feature.
        if !pool_memberships.is_empty() {
            return None;
        }
        // (5) burned note outpoint = the burn tx's first spent input (passed in by the caller).
        let burned_outpoint = outpoint_key(burned_txid, burned_vout);
        // CROSS-LANE DOUBLE-MINT GATE: the burned note must NOT be an outpoint whose ν was already
        // consumed on the Ethereum fast lane. `fold_consumed` removed such an outpoint from `live`
        // (so it scans input-free here) but recorded it in consumed_outpoints_root; its Bitcoin UTXO
        // is still spendable, so admitting it would mint the SAME supply a second time (the fast-lane
        // ν and this native burn-deposit ν are in disjoint domains → no spent-set collision).
        //
        // The prover proves its presence claim (mirror fold_crossout): a MEMBER claim needs a valid
        // membership proof and then skips (already fast-consumed → no second mint); a NON-MEMBER
        // claim needs a valid non-membership proof and then folds. The witness is prover-supplied,
        // so an unproven claim MUST abort, never skip — else a malicious prover could censor a real
        // burn (claim absent, supply a bad path) and permanently strand the burner's principal.
        if w.co_is_member != 0 {
            assert!(
                imt_membership(
                    &state.consumed_outpoints_root,
                    &burned_outpoint,
                    &w.co_next,
                    w.co_index,
                    &w.co_path,
                ),
                "burn-deposit: claimed-consumed outpoint is not a member (bad prover witness) — cannot skip a real burn"
            );
            return Some(DepositOutcome::AlreadyConsumed); // proven already fast-consumed → no second mint
        }
        assert!(
            imt_non_membership(
                &state.consumed_outpoints_root,
                &burned_outpoint,
                &w.co_value,
                &w.co_next,
                w.co_index,
                &w.co_path,
            ),
            "burn-deposit: consumed-outpoint non-membership witness invalid (bad prover witness)"
        );
        // (6) the burned note descends from a valid supply leaf (C_0 ∪ authorized cmints); the
        //     provenance DAG authenticates the commitment hash at the outpoint. A burn whose
        //     outpoint is not reachable from supply is a fake → skip.
        let real_ch =
            burn_deposit::verify_provenance_leaves(b_asset, &valid_leaves, &burned_outpoint, &prov)
                .ok()?;
        // The note opening is the prover's only remaining discretionary input here. Bind it to
        // the authenticated commitment: a prover that supplies a wrong opening for a reachable
        // (confirmed) burn would otherwise have it skipped and the digest advanced past it,
        // permanently censoring the deposit. A mismatch is a lying prover → abort.
        assert!(
            commitment_hash(&w.burned_cx, &w.burned_cy) == real_ch,
            "burn-deposit: opening does not match the authenticated provenance commitment (bad prover witness)"
        );
        // The envelope ν must equal the burned note's real ν; an inconsistent on-chain burn is
        // malformed (a tx-validity fact, deterministic for every prover) → skip. The deposit note's
        // leaf commits its own Bitcoin outpoint as the owner (see the fold below), so ν is unique to
        // this UTXO.
        if &nullifier(&leaf(b_asset, &w.burned_cx, &w.burned_cy, &burned_outpoint)) != env_nu {
            return None;
        }
        Some(DepositOutcome::Folded)
    })()
    .unwrap_or(DepositOutcome::Unverified);
    if !matches!(verdict, DepositOutcome::Folded) {
        return verdict;
    }
    // A VERIFIED burn-deposit must be recorded or the proof rejected — never silently
    // omitted, else its confirmed-on-Bitcoin burn never reaches `bitcoinBurnRoot`/the pool
    // tree and the Ethereum bridge mint is permanently blocked. Mirror the main spent loop's
    // duplicate-vs-fresh discipline: a FRESH ν whose insert witness fails is a malicious
    // prover → ABORT; a genuine duplicate ν (re-presented bridge / ν-collision) is a
    // membership-gated no-op (already recorded in both spent + burn).
    // SPENT side: a genuine spent-duplicate ν is a membership-gated no-op; a FRESH ν must
    // insert (a bad witness → abort).
    let (sv, sn, si, sp, snew) = &w.spent_insert;
    if sv == env_nu {
        assert!(
            imt_membership(&state.spent_root, env_nu, sn, *si, sp),
            "burn-deposit: claimed spent-duplicate ν is not a member of spent_root"
        );
    } else {
        state
            .fold_spent(env_nu, sv, sn, *si, sp, snew)
            .expect("burn-deposit: spent insert (bad prover witness)");
    }
    // BURN + note side, INDEPENDENT of the spent side: a ν may already be recorded in
    // spent_root yet ABSENT from burn_root — a commitment-collision ν, or a ν that was spent
    // normally before this burn-deposit — so gating the burn record on spent-freshness would
    // drop a valid fresh burn, permanently blocking its OP_BRIDGE_MINT. Mirror the reflected-burn
    // replay gate independently: a genuine burn-duplicate (bk == env_nu) is a membership-gated
    // no-op (note already appended by the first burn); otherwise record the burn AND append
    // the note whenever the BURN is fresh (a bad fresh witness → abort, never skip).
    // The burned note is a NATIVE leaf(asset, Cx, Cy, owner) whose owner is the burned UTXO's own
    // outpoint key — a DISTINCT source class from an ordinary reflected note
    // (btc_note_leaf(asset,Cx,Cy,key)). The outpoint owner makes the leaf, and so its nullifier,
    // unique to this UTXO: a payer who knows the opening cannot deposit a same-commitment clone
    // from another UTXO under the same ν and leave the real burn unmintable. Its burnId binds the
    // exact burn outpoint + this leaf under the DEPOSIT source kind. OP_BRIDGE_MINT reproduces it
    // via its self-verifying `source_class` (class 0, owner = the outpoint key).
    let src_leaf = leaf(b_asset, &w.burned_cx, &w.burned_cy, &outpoint_key(burned_txid, burned_vout));
    // Bind to the target deployment: the burn-deposit's target CHAIN_BINDING (env[129..161])
    // is folded into the id, exactly like a reflected burn.
    let burn_id = bridge_burn_id(BURN_SOURCE_DEPOSIT, burned_txid, burned_vout, &src_leaf, env_target);
    let (bk, bn, bv, bi, bp, bnew) = &w.burn_insert;
    if *bk == burn_id {
        assert!(
            utxo_membership(&state.burn_root, &burn_id, bn, bv, *bi, bp),
            "burn-deposit: claimed burn-duplicate burnId is not a member of burn_root"
        );
    } else {
        // Append-only (never live): spent now, not in-pool-spendable. The kernel binds
        // v_mint == v_burn at mint (the burned value is REAL: verify_provenance_leaves proved
        // it descends from supply).
        state
            .fold_note_append(&src_leaf, &w.note_path)
            .expect("burn-deposit note append");
        state
            .fold_burn(&burn_id, env_dest, bk, bn, bv, *bi, bp, bnew)
            .expect("burn-deposit burn fold");
        // The etch was BIP141 witness-committed + canonical above, so its declared
        // (ticker, decimals, cid) are authentic — surface them once for attest to
        // lazy-register the asset's canonical ERC20 (idempotent on the contract).
        if !attested_metas.iter().any(|m| m.assetId.0 == *b_asset) {
            // The etch tx lives in the same provenance blob the DAG verified from (parse
            // succeeds here since the fold only runs after it verified).
            if let Some(meta_env) = burn_deposit::ProvenanceBlob::parse(&w.blob)
                .and_then(|pb| bitcoin::extract_taproot_envelope(&pb.etch_tx))
            {
                if let Some((ticker, tlen, decimals, cid)) =
                    bitcoin::parse_etch_meta(&meta_env)
                {
                    attested_metas.push(AssetMeta {
                        assetId: (*b_asset).into(),
                        ticker: ticker.into(),
                        tickerLen: tlen,
                        decimals,
                        cid: cid.into(),
                    });
                }
            }
        }
    }
    DepositOutcome::Folded
}

pub fn main() {
    // GENERATIONAL RESUME: a nonzero rebase flag marks a successor generation's FIRST cycle. The state read
    // below is then the DRAINED PREDECESSOR's final attested state (not this generation's resume state); we
    // rebase it to the successor genesis before scanning. Read first so the assembler/JS mirror emits it at
    // the head of the witness stream. Zero ⇒ the ordinary resume path (genesis- or generation-anchored).
    let rebase_mode: u32 = io::read();
    // DEPLOYMENT BINDING: keccak(chainid ‖ poolAddress) of this deployment. Read right after the rebase flag
    // (fixed head position, mirrored by the assembler) and committed in the public values, where a later
    // attest gate requires it == keccak(chainid, address(this)) — so a malicious prover can't forge it. Used
    // to reconstruct bound-note leaves and to gate the bound CXFER fold's target_chain_binding.
    let chain_binding = r32();
    let mut state = read_scan_prior_state();
    // On a rebase cycle, authenticate + drain-gate the predecessor, then reset the generation-local fields so
    // `state` becomes the successor genesis this cycle resumes from (its digest is `prior_digest`, which the
    // contract pins == knownReflectionDigest == the deploy's reflectionResumeDigest_).
    let rebased_from_digest: [u8; 32] = if rebase_mode != 0 {
        let pred_digest = state.digest();
        // The predecessor's CURRENT on-chain fast-lane / cross-out counters (witnessed), bound to the
        // predecessor's exposed getters through `rebasedFromDigest`; `state` is bound to its digest by the same
        // anchor. See `rebase_drain_check` for which of the two must be fully drained and why.
        let oc_consumed: u64 = io::read();
        let oc_crossout: u64 = io::read();
        if let Err(why) =
            rebase_drain_check(state.consumed_count, oc_consumed, state.folded_crossout_count, oc_crossout)
        {
            panic!("{}", why);
        }
        state.rebase();
        cxfer_core::generational_rebase_anchor(&pred_digest, oc_consumed, oc_crossout)
    } else {
        [0u8; 32]
    };
    let prior_digest = state.digest();

    // ── Mode B reverse reflection: recursively verify the eth-reflection proof, then admit its
    // attested cross-out set. The eth-reflection guest (helios light-client + a crossOutCommitment
    // storage proof against finalized Ethereum) commits `EthReflectionPublicValues`;
    // `verify_sp1_proof` binds these bytes to THAT program (the inner Compressed proof is supplied to
    // the prover via SP1Stdin::write_proof), so a `fold_crossout` below trusts a cross-out finalized on
    // Ethereum — not the worker. See ops/PLAN-eth-reflection-modeB.md + ops/DESIGN-mode-b-recursion.md.
    // The eth-reflection guest's RECURSION vk_digest (vk.hash_u32(), the Poseidon digest verify_sp1_proof
    // checks — NOT the on-chain bytes32 0x0081d2c6…). Rebuilding that ELF rotates this; recompute via
    // prover-host/eth_vkey and keep in lockstep.
    const ETH_REFLECTION_VKEY: [u32; 8] = [
        1698740370, 761725306, 1843717690, 1218893588, 786585592, 423901230, 1310805602, 795535986,
    ];
    // The EthCallOutbox the ETH->BTC message set must come from (20-byte address). PINNED, so changing it
    // requires an ELF rebuild + re-prove. Zero here is not a valid deployment: a Mode-B proof would fail
    // the equality below (fail-closed), and that state is PERMANENT for any ELF built from such a source —
    // rebuilding + rotating the vkey does NOT replace a source constant. `verify-lockstep-pins.sh` hard-fails
    // on an all-zero placeholder for exactly that reason (override with ALLOW_UNPINNED_OUTBOX=1 for a
    // pre-cutover build), so a production build cannot silently ship ETH->BTC messaging permanently disabled.
    // EthCallOutbox @ 0x00000000a26a6e291972666a9687741dba11af46 — CREATE3 from SALT_ETH_CALL_OUTBOX
    // (permissioned, salt[0:20] == deployer 0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7), independently
    // re-derived via computeCreate3Address before build. Re-pinned 2026-09-17: the prior constant
    // (0x00000000526e89e1b461ca5631f0d3489a65ccb9) was only reachable from a deployer address whose key
    // was never actually available, discovered during deploy-prep — this address is reachable by the
    // real launch deployer. This generation mints its own outbox rather than reusing a predecessor's,
    // so the reverse lane never depends on infrastructure outside this deployment.
    const ETH_CALL_OUTBOX: [u8; 20] = [
        0x00, 0x00, 0x00, 0x00, 0xa2, 0x6a, 0x6e, 0x29, 0x19, 0x72, 0x66, 0x6a, 0x96, 0x87, 0x74, 0x1d, 0xba,
        0x11, 0xaf, 0x46,
    ];
    // Genesis sync-committee anchor (beacon weak-subjectivity bootstrap — NOT circular with the pool),
    // pinned at re-prove time to the mainnet finalized checkpoint. It anchors only the FIRST Mode-B cycle;
    // every later cycle starts from the committee the previous one ended on (`state.eth_sync_committee`). The pool address is NOT pinned
    // here: it's passed through as `ethPoolReflected` and gated on-chain == address(this), which breaks
    // the pool↔vkey circularity with the vkey still immutable in the constructor (D1).
    // MAINNET genesis sync-committee root at slot 15,228,928 (period 1859 boundary; == deployments/1.json
    // ethGenesisSyncCommittee, in lockstep with eth-reflection/src/main.rs ETH_GENESIS_VALIDATORS_ROOT). Fetched
    // fresh at v1-final re-pin time (2026-09-17) via eth_prove's [genesis-capture] against a live finalized
    // mainnet checkpoint (period 1859, slot 15,229,824) — the PRIOR pin (slot 14,745,600, period 1800) only had
    // update-retention runway to roughly 2026-12-03 (get_updates(anchor_period,128) cannot reach a finalized
    // period past anchor+128); this anchor pushes that horizon out to roughly period 1987 (~2027-02).
    const ETH_GENESIS_SYNC_COMMITTEE: [u8; 32] = [
        0xba, 0xdc, 0x9e, 0x8e, 0xdd, 0xe5, 0x25, 0xd5, 0x8e, 0xa8, 0xdf, 0x0f, 0x25, 0x8d, 0xa9,
        0x76, 0x8b, 0xe4, 0xf2, 0xd6, 0x8a, 0xdd, 0x89, 0xd8, 0xc5, 0x5b, 0x03, 0xc2, 0x17, 0xc4,
        0xf5, 0xec,
    ];

    // Mode-B gate. `verify_sp1_proof` (the eth-reflection recursion) is needed ONLY to trust a
    // `fold_crossout` below (reverse-bridge ETH→BTC). A forward-only batch (burn-deposit / cmint / CXFER
    // scan) folds no crossout, so it skips the recursion entirely — no deferred-proof obligation, no
    // eth-reflection inner proof required. mode_b == 0 ⇒ SENTINEL eth state: crossout_set_root = 0 makes
    // every 0x65 `fold_crossout` fail set-membership (skip-not-panic), so a forward batch can never mint a
    // crossout without verification; ethPoolReflected = 0 is the "no eth-state attested" sentinel the
    // contract accepts (otherwise it must == address(this)). A reverse-bridge batch sets mode_b = 1 and
    // proves exactly as before. This is what lets the forward bridge re-prove without standing up the
    // eth-reflection guest (it decouples the onboarding re-prove from Mode-B becoming operational).
    let mode_b: u32 = io::read();
    let (eth_pool_word, crossout_set_root, crossout_count, consumed_set_root, consumed_nu_count, eth_msg_set_root): (
        [u8; 32],
        [u8; 32],
        u64,
        [u8; 32],
        u64,
        [u8; 32],
    ) = if mode_b != 0 {
        let eth_pv: Vec<u8> = io::read();
        // EthReflectionPublicValues is exactly 14 static ABI words; require the exact length so no trailing
        // bytes are silently ignored by the offset reads below. This assert is EXACT, so appending a field to
        // the eth guest's struct is a breaking change here — it must be bumped in lockstep (together with
        // ETH_REFLECTION_VKEY, which any eth-guest rebuild rotates anyway).
        assert!(
            eth_pv.len() == 14 * 32,
            "eth-reflection public values: wrong length"
        );
        sp1_lib::verify::verify_sp1_proof(&ETH_REFLECTION_VKEY, &bitcoin::sha256_once(&eth_pv));
        // EthReflectionPublicValues is 14 static ABI words; read by offset. Order: priorDigest, newDigest,
        // ethPool, crossOutSetRoot, crossOutCount, finalizedSlot, finalizedExecStateRoot, syncCommitteeRoot,
        // prevSyncCommitteeRoot, consumedNuSetRoot, consumedNuCount, ethOutbox, ethMsgSetRoot, ethMsgCount.
        // WEAK-SUBJECTIVITY ANCHOR: the eth proof must chain FROM (word 8, prevSyncCommitteeRoot) the committee
        // the last Mode-B cycle ended on — the pinned genesis committee for the first cycle — and the committee
        // it ends on (word 7, syncCommitteeRoot, reached through light-client updates each signed by the
        // committee before it) becomes the next cycle's anchor. Carrying it forward keeps the trusted committee
        // current: a fixed anchor would keep trusting keys long past their validators' exit, and its update
        // chain would grow every cycle until beacon nodes no longer serve its oldest periods.
        let expected_committee = if state.eth_sync_committee == [0u8; 32] {
            ETH_GENESIS_SYNC_COMMITTEE
        } else {
            state.eth_sync_committee
        };
        assert_eq!(
            &eth_pv[8 * 32..9 * 32],
            &expected_committee,
            "eth-reflection: proof does not start from the committed sync committee"
        );
        let next_committee: [u8; 32] = eth_pv[7 * 32..8 * 32].try_into().expect("syncCommitteeRoot word");
        assert!(next_committee != [0u8; 32], "eth-reflection: zero sync-committee root");
        let ep: [u8; 32] = eth_pv[2 * 32..3 * 32].try_into().expect("ethPool word"); // gated on-chain == address(this)
                                                                                     // A Mode-B proof must carry a REAL pool: ethPool == 0 is the mode_b==0 "no eth-state" sentinel the
                                                                                     // contract accepts, so a Mode-B proof with ethPool 0 would be mistaken for it (the guest still used
                                                                                     // this proof's crossout/consumed roots). Also require a canonical 20-byte address (high 12 bytes 0)
                                                                                     // so the ABI word can't be a non-address that still compares != 0.
        assert!(
            ep != [0u8; 32] && ep[..12].iter().all(|&b| b == 0),
            "mode_b ethPool must be a nonzero canonical address"
        );
        let cr: [u8; 32] = eth_pv[3 * 32..4 * 32]
            .try_into()
            .expect("crossOutSetRoot word");
        // crossOutCount — a uint64 ABI-encoded right-aligned in the 32-byte word (field 4). attest gates this
        // == ConfidentialPool.crossOutCount (NOW), forcing the eth proof fresh enough to include every recorded
        // cross-out, so a freshly-finalized claimId can't be censored by a stale set.
        let crossout_cnt = u64::from_be_bytes(eth_pv[5 * 32 - 8..5 * 32].try_into().unwrap());
        let consumed_root: [u8; 32] = eth_pv[9 * 32..10 * 32]
            .try_into()
            .expect("consumedNuSetRoot word");
        // consumedNuCount — a uint64 ABI-encoded right-aligned in the 32-byte word (field 10).
        let consumed_cnt = u64::from_be_bytes(eth_pv[11 * 32 - 8..11 * 32].try_into().unwrap());
        // CROSS-CYCLE ANCHOR (closes the forged-eth-prior bypass). The eth-reflection accumulator prior
        // (prior_set_root / prior_consumed_root / counts) is WITNESSED into the eth guest, so the freshness
        // COUNT gate alone (consumedNuCount == bitcoinConsumedCount) is satisfiable by a forged prior that
        // folds nothing real. Bind it: the eth proof's priorDigest (word 0) MUST continue the digest the
        // last Mode-B cycle committed (resumed in `state.eth_refl_digest`, itself pinned by the contract's
        // priorDigest == knownReflectionDigest chain); the FIRST Mode-B cycle continues the eth genesis
        // (empty accumulator for this pool). Then carry forward the new committed digest (word 1). With this,
        // a witnessed prior must equal the real prior accumulation, so every folded crossout / consumed ν is
        // backed by a slot actually proven in some cycle. (DESIGN-mode-b-recursion.md §2.)
        let expected_prior = if state.eth_refl_digest == [0u8; 32] {
            cxfer_core::eth_reflection::eth_refl_genesis_digest(&ep[12..32])
        } else {
            state.eth_refl_digest
        };
        assert_eq!(
            &eth_pv[0..32],
            &expected_prior[..],
            "eth-reflection prior must continue the committed chain"
        );
        // ETH->BTC MESSAGES (EthCallOutbox). The outbox is PINNED here rather than surfaced to the
        // contract: unlike ethPool (gated on-chain == address(this)), the outbox has no on-chain counterpart
        // in the pool, so the guest is the only place that can bind which outbox a message came from.
        // Pinning it means an ELF rebuild is required to change it — the intended one-way door.
        let outbox_word: [u8; 32] = eth_pv[11 * 32..12 * 32].try_into().expect("ethOutbox word");
        assert!(
            outbox_word[..12].iter().all(|&b| b == 0),
            "eth-reflection: non-canonical ethOutbox word"
        );
        assert_eq!(&outbox_word[12..32], &ETH_CALL_OUTBOX, "eth-reflection: wrong EthCallOutbox");
        let msg_root: [u8; 32] = eth_pv[12 * 32..13 * 32].try_into().expect("ethMsgSetRoot word");
        // ethMsgCount (field 14) is an audit cursor only: the message set is membership-only with NO
        // completeness gate, so there is nothing here to gate a count against. Deliberately unread — folding
        // a subset is correct behavior, not a censored set. (ops/DESIGN-eth-call-outbox.md)
        state.eth_refl_digest = eth_pv[32..64].try_into().expect("eth newDigest word");
        state.eth_sync_committee = next_committee;
        (ep, cr, crossout_cnt, consumed_root, consumed_cnt, msg_root)
    } else {
        // sentinel: forward-only batch — no eth recursion, no crossout/consumed/message fold. A zero message
        // set root makes every 0x69 fail membership (skip-not-panic), mirroring the crossout sentinel.
        ([0u8; 32], [0u8; 32], 0u64, [0u8; 32], 0u64, [0u8; 32])
    };

    // Header chain: non-empty, links (prev_hash) + carries valid PoW, and EXPOSES its anchor
    // (headers[0]'s prev) + tip so the CONTRACT can pin them to the canonical relay — forcing the
    // whole batch to be canonical Bitcoin.
    let anchor_height: u64 = io::read();
    let num_headers: u32 = io::read();
    let headers: Vec<Vec<u8>> = (0..num_headers).map(|_| io::read()).collect();
    assert!(
        num_headers > 0,
        "reflection batch needs >=1 header to anchor"
    );
    let refs: Vec<&[u8]> = headers.iter().map(|h| h.as_slice()).collect();
    let tip_hash = bitcoin::verify_header_chain(&refs).expect("invalid Bitcoin header chain");
    let prev_hash: [u8; 32] = headers[0][4..36].try_into().expect("header prev field");
    // Strict append-only: the first scanned block must be exactly the one after the last reflected block.
    // state.height is the prior reflected height (bound by priorDigest); the contract pins prev_hash to the
    // last reflected block, so headers[0] (which extends prev_hash) is at state.height + 1. Without this a
    // prover could witness an INFLATED anchor_height — ratcheting the contract's lastRelayHeight forward to
    // brick honest proofs whose real height is lower — or a DEFLATED one to re-fold blocks at/under the
    // prior tip (the reflection has no rollback). This also makes the contract's recent-ancestor prevHash
    // tolerance unreachable: an ancestor sits below state.height, so the batch would fail this equality.
    assert_eq!(
        anchor_height,
        state.height + 1,
        "reflection must append exactly (anchor_height == prior reflected height + 1)"
    );

    // FAST LANE (Ethereum-senior): fold the NEW eth-consumed ν into the spent set BEFORE the block scan,
    // so each source UTXO is removed from `live` and a racing Bitcoin spend in this batch is voided (its
    // CXFER outputs fail conservation). COMPLETENESS is mandatory: an omitted consume leaves the note live
    // on Bitcoin (double-spend), so fold the WHOLE [prior, consumed_nu_count) range and panic on any miss
    // (the inverse of the crossout/cxfer skip-not-panic discipline). mode_b == 0 ⇒ consumed_nu_count == 0,
    // so a forward-only batch folds none and `consumed_count` carries unchanged. The witnesses (ν,
    // spendRoot, Cx, Cy, source outpoint, set-membership path, spent-IMT insert) are read here, ahead of
    // the per-block tx witnesses, so the assembler/JS mirror MUST emit them in this position. SAFETY rests
    // on two gates enforced ABOVE/outside this loop: (1) COUNT freshness — the eth guest ties consumedNuCount
    // to bitcoinConsumedCount@finalized-slot and the contract's ConsumedCountStale ties it to NOW, so the eth
    // proof covers every recorded consume; (2) the SET-CONTENT anchor just enforced in the mode_b block (the
    // eth proof's priorDigest must continue state.eth_refl_digest), so the consumed set itself is the real
    // accumulation and a forged prior can't slip fake/omitted ν past the count gate.
    // Per fast-lane consumed source: 1 = the retired Bitcoin note was generation-bound, 0 = legacy. Emitted
    // in consumed-ν order in the public values (1:1 with the fold below) for a later fast-lane gate.
    let mut consumed_bound: Vec<u8> = Vec::new();
    if mode_b != 0 {
        let prior_consumed = state.consumed_count;
        assert!(
            consumed_nu_count >= prior_consumed,
            "eth consumed count rolled back"
        );
        for _ in prior_consumed..consumed_nu_count {
            let nu = r32();
            // The consumed record's stored value = keccak(btc_spend_root ‖ btc_note_leaf(asset,Cx,Cy,auth_key))
            // — the FULL authenticated source leaf (NOT just the asset). `btc_spend_root` is the Bitcoin pool
            // root the Ethereum spend proved membership against; it is witnessed here but bound by the keccak
            // equality in fold_consumed against the reconstructed leaf, so it cannot be faked.
            let consumed_val = r32();
            let btc_spend_root = r32();
            let cx = r32();
            let cy = r32();
            let src_txid = r32();
            let src_vout: u32 = io::read();
            let set_path = r_path();
            let (sv, sn, si, sp, snew) = read_spent_insert();
            // Insert witness for the cross-lane double-mint gate: the retired outpoint is appended to
            // consumed_outpoints_root so a later scan-free burn-deposit of the same Bitcoin UTXO fails its
            // non-membership proof. Same IMT shape as the spent insert (low leaf + two paths).
            let (ov, on_, oi, op, onew) = read_spent_insert();
            let bound = state.fold_consumed(
                &nu, &consumed_val, &btc_spend_root, &cx, &cy, &src_txid, src_vout, &chain_binding, &set_path, &consumed_set_root,
                &sv, &sn, si, &sp, &snew,
                &ov, &on_, oi, &op, &onew,
            ).expect("fast-lane consumed-ν fold (completeness: every consume must mark its source note spent)");
            consumed_bound.push(bound);
        }
        assert_eq!(
            state.consumed_count, consumed_nu_count,
            "must fold the entire consumed set (completeness)"
        );
    }

    // cBTC per-lock deltas accumulated across the whole batch, surfaced in the public values for the
    // contract's per-lock registry (mint gate) + slash (rug). See ops/DESIGN-confidential-defi-v1.md §3.
    let mut cbtc_folded: Vec<CbtcLockFold> = Vec::new();
    let mut cbtc_spent: Vec<[u8; 32]> = Vec::new();
    let mut cbtc_redeemed: Vec<[u8; 32]> = Vec::new();
    let mut attested_metas: Vec<AssetMeta> = Vec::new();
    // The value-free Bitcoin-call fold pushes (callId, recordHash) pairs here (flat) → contract pendingBtcCall.
    let mut btc_calls_folded: Vec<[u8; 32]> = Vec::new();

    // FULL SCAN: every tx of every block, in order.
    for block_index in 0..(num_headers as usize) {
        let merkle_root = bitcoin::extract_merkle_root(&headers[block_index]);
        let n_tx: u32 = io::read();
        let txs: Vec<Vec<u8>> = (0..n_tx).map(|_| io::read()).collect();
        // Completeness of the tx set: the provided txs ARE the whole block — their txid merkle
        // root equals the header's. So no tx (hence no pool spend) can be silently omitted.
        let txids: Vec<[u8; 32]> = txs
            .iter()
            .map(|t| bitcoin::compute_txid(t))
            .collect::<Option<_>>()
            .expect("malformed tx in block");
        assert_eq!(
            bitcoin::compute_merkle_root_checked(&txids),
            Some(merkle_root),
            "provided txs are not the complete block" // checked: a duplicate-tail alias fails here
        );
        // Block-body shape: tx[0] MUST be a real coinbase and no later tx may be one. This
        // closes the 64-byte merkle-merge: an attacker who mines a [coinbase L, spend R] block can present a
        // fake one-tx block whose sole "tx" C = txid_L‖txid_R matches the header root (C parses as a 64-byte
        // tx), hiding R. C's prevout isn't the null outpoint, so it fails the coinbase check → the fake can't
        // be proven, only the real block can (which scans R). (An n_tx≥2 merge must KEEP the real coinbase to
        // match the root, which pins its committed wtxid root; collapsing any subtree into one 64-byte leaf
        // changes the wtxid tree shape — a leaf where an internal node belongs — so verify_witness_commitment
        // fails. This holds whether the hidden tx is segwit or legacy.)
        assert!(n_tx > 0, "empty block");
        assert!(bitcoin::is_coinbase(&txs[0]), "block tx[0] is not a coinbase");
        for t in txs.iter().skip(1) {
            assert!(!bitcoin::is_coinbase(t), "non-first coinbase in block");
        }
        // BIP141 witness commitment: bind the SegWit WITNESS data too (the txid merkle above commits only
        // the stripped serialization). Tacit envelopes live in the Taproot WITNESS, so without this a
        // prover could keep a real txid and swap the witness for a fake envelope. The commitment lives in
        // the coinbase's TXID-committed outputs, so a present commitment that doesn't match the provided
        // witnesses is tampered (hard reject); envelope extraction is gated on a verified commitment below.
        let tx_refs: Vec<&[u8]> = txs.iter().map(|t| t.as_slice()).collect();
        let witness_committed = match bitcoin::verify_witness_commitment(&tx_refs) {
            Some(true) => true,
            Some(false) => panic!("block witness commitment mismatch (tampered witnesses)"),
            None => false, // non-segwit block: no commitment, hence no witness envelopes to fold
        };
        let height = anchor_height + block_index as u64;
        assert!(
            height >= state.height,
            "reflection height must not decrease"
        );
        // Advance the reflected height NOW (after the monotonicity check), so the per-tx folds — the fair-farm
        // rps accrual in particular — see THIS block's height. Matches the JS assembler, which setHeight()s
        // before its tx loop. (The only loop reader of state.height was the monotonicity check above.)
        state.height = height;

        for (ti, tx) in txs.iter().enumerate() {
            let txid = txids[ti];

            // Vin-scan: every input that hits a live pool UTXO is a spend that MUST be folded. The
            // opening (Cx,Cy) for each is read in vin order and bound to the outpoint's stored
            // commitment inside scan_tx_spends (a forged opening is a hard reject).
            let spends = scan_tx_spends(tx, &mut state.live, &chain_binding, || (r32(), r32()))
                .expect("vin scan / opening bind");

            // The Taproot envelope (consensus-bound only when the block's witness commitment verified above;
            // a non-segwit block carries none). Parsed here so the cBTC redeem below runs BEFORE the rug scan.
            // The coinbase (ti == 0) is NEVER an envelope source: BIP-141 fixes its wtxid to zero, so its
            // witness is the one witness in the block the commitment does not bind — a prover could otherwise
            // attach a forged envelope to it while keeping the txid merkle root and witness commitment valid.
            let env = if witness_committed && ti != 0 {
                bitcoin::extract_taproot_envelope(tx)
            } else {
                None
            };

            // cBTC single-tx REDEMPTION (T_CBTC_REDEEM, 0x67) — the honest exit, classified IN-GUEST (no
            // owner attestation). This tx both UNLOCKS a tracked lock AND burns exactly its sats of cBTC in
            // the same tx (Σ C_in = v_btc·H, the CXFER burn). Recognized BEFORE the rug scan: a valid
            // redeem retires the lock HERE (off the live set), so fold_cbtc_lock_spends no longer sees it → it
            // never enters cbtcLocksSpent → an honest redeemer is never slashable (closing the slash race
            // trustlessly). The burn inputs are this tx's cBTC note spends, already bound to their stored
            // commitment + asset and nullified by scan_tx_spends. A bare lock spend with no matching in-tx burn
            // stays tracked and folds as a rug below — so a rugger can't spoof a redeem without truly burning
            // the matching cBTC (which IS the honest retirement).
            if let Some(rd) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_cbtc_redeem_envelope(e))
            {
                let cbtc_ins: Vec<_> = spends
                    .iter()
                    .filter(|s| s.asset == CBTC_ZK_ASSET_ID)
                    .collect();
                let in_ops: Vec<([u8; 32], u32)> = cbtc_ins
                    .iter()
                    .map(|s| (s.prev_txid, s.prev_vout))
                    .collect();
                if let (Some(in_pts), Some(tx_ins)) = (
                    cbtc_ins
                        .iter()
                        .map(|s| from_affine_xy(&s.cx, &s.cy))
                        .collect::<Option<Vec<Point>>>(),
                    bitcoin::extract_inputs(tx),
                ) {
                    // On a valid redeem, surface the retired outpoint so the engine's escrow-claim gate is
                    // proof-driven (`outpoint_key` — the same key the lock set / cbtcLocksSpent use).
                    if let Ok(redeemed_op) = state.fold_cbtc_redeem(
                        &rd.lock_txid,
                        rd.lock_vout,
                        rd.v_btc,
                        &tx_ins,
                        &in_ops,
                        &in_pts,
                        &rd.kernel_sig,
                    ) {
                        cbtc_redeemed.push(redeemed_op);
                    }
                }
            }

            // cBTC RUG: a self-custody lock spend NOT matched by a redeem above — any input spending a tracked
            // cBTC.zk lock outpoint drops its sats from the backing and surfaces the spent outpoint for
            // cbtcLocksSpent (the engine slashes it: spent ∧ escrow-not-released ⇒ rug). A plain Bitcoin spend
            // (no Tacit ν), independent of the pool-UTXO scan above, and BEFORE the 0x66 track below so an
            // in-block create-then-spend nets correctly.
            cbtc_spent.extend(state.fold_cbtc_lock_spends(tx));

            // Classify by envelope (`env` parsed above, before the cBTC redeem/rug scan): most txs have none
            // (their spends are plain pool-UTXO spends, still nullified). A burn envelope marks a bridge-out;
            // a cxfer envelope declares output notes.
            let burn = env.as_ref().and_then(|e| bitcoin::parse_burn_envelope(e));
            // CXFER surfaces the kernel sig + range proof too, so the fold can RE-VERIFY value
            // conservation (Σ C_in = Σ C_out) + output range before injecting any note.
            let cxfer = env
                .as_ref()
                .and_then(|e| bitcoin::parse_cxfer_envelope_full(e));
            // A generation-bound CXFER (0x39) surfaces its target_chain_binding alongside the cxfer tuple, so
            // the fold can require it == this deployment's chainBinding before onboarding bound notes.
            let cxfer_bound = env
                .as_ref()
                .and_then(|e| bitcoin::parse_cxfer_bound_envelope(e));

            // Fold the detected spends into the spent-set IMT. ν = nullifier(btc_note_leaf(asset,Cx,Cy,auth_key))
            // is over the full leaf (it must match the EVM nullifier the cross-lane non-membership guard checks;
            // both lanes reconstruct the identical leaf). Two DISTINCT live UTXOs can still share a ν when
            // asset+commitment+auth_key coincide at different outpoints (anyone can pay a CXFER output to a public
            // Taproot key using a public receipt opening) — across the SAME tx, different txs, different blocks,
            // or different proofs. Spending both must NOT double-insert: imt_insert_transition has no straddling
            // low leaf for an already-present ν, so a naive insert returns None and PANICS, bricking the
            // forward-only reflection (a fund-strand DoS). Per spend the witness is REPURPOSED: an already-spent ν
            // arrives with low_value == ν, which is impossible for a real insert (inserts require low_value < ν),
            // so it unambiguously flags a duplicate and the same (low_next, index, path) prove ν is ALREADY a
            // member of spent_root. This is a membership-GATED no-op (the value was nullified by the first spend),
            // NOT a blanket error-swallow: a fresh ν has no such membership (a prover can't drop a genuine first
            // spend), and an already-present ν has no straddling insert witness (it can't take the insert path).
            for s in &spends {
                let (sv, sn, si, sp, snew) = read_spent_insert();
                if sv == s.nu {
                    assert!(
                        imt_membership(&state.spent_root, &s.nu, &sn, si, &sp),
                        "spent-set fold: claimed-duplicate ν is not a member of spent_root"
                    );
                } else {
                    state
                        .fold_spent(&s.nu, &sv, &sn, si, &sp, &snew)
                        .expect("spent-set fold");
                }
            }

            // A bridge-out records burnId → destCommitment in the burn set. The burn's identity is
            // SOURCE-SPECIFIC — the exact spent outpoint + the note's FULL authenticated leaf (asset,
            // commitment, auth_key) — not the bare commitment ν, which collides across notes that share a
            // commitment but differ in asset or key. ν still enters the spent set (via `fold_spent`) for
            // global cross-lane spentness; the burn set keys on burnId so a mint names the exact source.
            if let Some((b_asset, env_nu, env_dest, env_target)) = &burn {
                if spends.len() == 1 && &spends[0].nu == env_nu {
                    // Reflected-note bridge-out: the burned note is in the live set (this near-tip reflection
                    // saw it created), already nullified above by `fold_spent`. burnId binds the exact outpoint
                    // + full leaf.
                    let s = &spends[0];
                    // The envelope's declared asset MUST equal the actually-spent note's asset — a burn cannot
                    // claim a dear asset while spending a cheap same-commitment clone. A MISMATCH is a
                    // hostile-but-canonical tx (spends a real note, declares a wrong asset in its 0x2B envelope):
                    // SKIP the burn record — the note stays nullified (`fold_spent` above) so it can't double-
                    // spend, but no bridge-out is minted. This must NOT abort: `b_asset` is attacker-controlled,
                    // so an assert here would let any canonical block permanently halt reflection. The burn-set
                    // witness is read ONLY inside the match branch, so the mismatch path consumes no witness (the
                    // assembler mirrors this: no burn-insert witness is emitted for an asset-mismatch burn).
                    if &s.asset == b_asset {
                        // Reconstruct the spent note's leaf over its OWN generation domain (bound vs legacy),
                        // so a bound note's burn names the same authenticated leaf the bound EVM lane derives.
                        // FAIL-CLOSED against a stranded burn: fold_burn nullifies the note on Bitcoin, so it must
                        // only record a burn the EVM OP_BRIDGE_MINT can reconstruct. The mint reproduces exactly
                        // these two reflected domains (bound → class 2, legacy → class 1); the live `bound` tag is
                        // 0/1 by construction. A future third domain MUST extend both this match AND the mint's
                        // source-class before it may be folded here — otherwise the burn strands the note.
                        let src_leaf = match s.bound {
                            1 => cxfer_core::btc_note_leaf_bound(&s.asset, &s.cx, &s.cy, &s.auth_key, &chain_binding),
                            0 => btc_note_leaf(&s.asset, &s.cx, &s.cy, &s.auth_key),
                            _ => panic!("fold_burn: unknown live-set generation domain — mint cannot reconstruct"),
                        };
                        // Bind the burn to its target deployment: fold the envelope's target CHAIN_BINDING into
                        // the id, so this burn is redeemable only in the deployment it targeted.
                        let burn_id = bridge_burn_id(BURN_SOURCE_REFLECTED, &s.prev_txid, s.prev_vout, &src_leaf, env_target);
                        // burnId embeds the spent outpoint, which Bitcoin spends exactly once, so distinct burns
                        // never collide. The duplicate branch (a prover presenting an already-present burnId) stays
                        // a membership-GATED no-op — a fresh burnId has no such membership, so a genuine first burn
                        // can't be dropped.
                        let (bk, bn, bv, bi, bp, bnew) = read_burn_insert();
                        if bk == burn_id {
                            assert!(
                                utxo_membership(&state.burn_root, &burn_id, &bn, &bv, bi, &bp),
                                "burn-set fold: claimed-duplicate burnId is not a member of burn_root"
                            );
                        } else {
                            state
                                .fold_burn(&burn_id, env_dest, &bk, &bn, &bv, bi, &bp, &bnew)
                                .expect("burn-set fold");
                        }
                    }
                } else if spends.is_empty() {
                    // BURN-DEPOSIT (scan-free onboarding): the burned note is a PRE-existing, never-reflected
                    // note (no live-set spend). Admit it ONLY if the witness proves it descends from the
                    // asset's etch supply note C_0 through confirmed, conserving CXFERs. The provenance
                    // blocks are pre-anchor, so their canonicity is a header chain whose tip == this batch's
                    // relay-pinned anchor (prev_hash). See ops/DESIGN-trustless-asset-onboarding.md.
                    // The burn tx's own witness-commitment proof (wtxid path + same-block coinbase): a real burn
                    // tx is always committed, so a failure is a bad prover witness (abort). It authenticates only
                    // the burn envelope; the provenance is separate stdin (`read_deposit_witness`).
                    let n_burn_wsib: u32 = io::read();
                    let burn_wtxid_siblings: Vec<[u8; 32]> = (0..n_burn_wsib).map(|_| r32()).collect();
                    let n_burn_cbsib: u32 = io::read();
                    let burn_cb_txid_siblings: Vec<[u8; 32]> = (0..n_burn_cbsib).map(|_| r32()).collect();
                    assert!(
                        bitcoin::verify_tx_witness_committed(
                            tx,
                            ti as u32,
                            &burn_wtxid_siblings,
                            &txs[0],
                            &burn_cb_txid_siblings,
                            &merkle_root,
                        )
                        .is_some(),
                        "burn-deposit: burn tx witness not committed (bad prover witness)"
                    );
                    let w = read_deposit_witness();
                    // The pending-deposit insert witness, read unconditionally; used only if the deposit does
                    // not verify.
                    let (pk, pn, pv, pi, pp, pnew) = read_burn_insert();
                    // The burned note's outpoint is the burn tx's first spent input. A block tx past the coinbase
                    // always has one, and no two such txs share it, so it keys the pending record uniquely.
                    if let Some((burned_txid, burned_vout)) =
                        bitcoin::extract_inputs(tx).and_then(|ins| ins.first().copied())
                    {
                        let outcome = fold_burn_deposit(
                            &mut state,
                            &mut attested_metas,
                            &prev_hash,
                            b_asset,
                            env_nu,
                            env_dest,
                            env_target,
                            &burned_txid,
                            burned_vout,
                            &w,
                        );
                        // The provenance is prover-supplied, so an unverified deposit is not proof the burn is
                        // fake: record it as pending instead of dropping it, so a prover who withholds the
                        // provenance delays the deposit but cannot erase a confirmed burn.
                        if matches!(outcome, DepositOutcome::Unverified) {
                            state
                                .fold_pending_deposit(
                                    &outpoint_key(&burned_txid, burned_vout),
                                    &pending_deposit_value(b_asset, env_nu, env_dest, env_target),
                                    &pk,
                                    &pn,
                                    &pv,
                                    pi,
                                    &pp,
                                    &pnew,
                                )
                                .expect("burn-deposit: pending insert (bad prover witness)");
                        }
                    }
                } else {
                    // A burn envelope that spends live pool notes but does not bind exactly one of those
                    // spends by ν is not a reflected bridge-out and is not a scan-free burn-deposit. The
                    // live spends were already nullified above; read no burn-deposit witnesses and fold no
                    // burn entry. This keeps malformed / multi-live-spend burns skip-not-panic and preserves
                    // the witness stream (matching the JS assembler).
                }
            }

            // A cxfer tx's outputs are new pool notes — but ONLY if the tx CONSERVES value. fold_cxfer
            // re-verifies the BIP-340 kernel + the BP+ range over the detected pool-note inputs (Σ C_in,
            // from the scan) and the envelope's outputs BEFORE appending any note, so a confirmed-but-
            // non-conserving tx (Bitcoin never checks the Tacit kernel) cannot inject unbacked, cross-
            // lane-spendable pool value. Each output note leaf is DERIVED from the envelope
            // (never a free witness), its outpoint added to the live set for later spends in the batch.
            if let Some((asset, kernel_sig, commitments, range_proof)) = &cxfer {
                // The kernel's inputs. A CXFER spends only pool notes, so they are all of this tx's spends. An
                // atomic settlement (T_AXFER / T_AXFER_BPP) names its asset inputs by position,
                // vin[1..1+asset_input_count], and the taker funds it with further inputs outside the kernel: those
                // positions must all be live spends (else the tx folds nothing), and a pool note the taker adds
                // elsewhere is nullified without entering the kernel, so it cannot keep the maker's outputs from
                // onboarding.
                let kernel_spends: Option<Vec<_>> =
                    match env.as_ref().and_then(|e| bitcoin::axfer_asset_input_count(e)) {
                        None => Some(spends.iter().collect()),
                        Some(count) => bitcoin::extract_inputs(tx).and_then(|ins| {
                            ins.get(1..1 + count)?
                                .iter()
                                .map(|(t, v)| spends.iter().find(|s| s.prev_txid == *t && s.prev_vout == *v))
                                .collect()
                        }),
                    };
                let kernel_spends = kernel_spends.unwrap_or_default();
                let in_outpoints: Vec<([u8; 32], u32)> =
                    kernel_spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                let in_points: Vec<Point> = kernel_spends
                    .iter()
                    .map(|s| from_affine_xy(&s.cx, &s.cy).expect("input commitment xy"))
                    .collect();
                let in_assets: Vec<[u8; 32]> = kernel_spends.iter().map(|s| s.asset).collect();
                // Asset preservation: every spent note must be of the envelope's declared asset. A
                // value-only conserving CXFER that RELABELS a cheap-asset note as a dear one is junk
                // here, exactly like a non-conserving one — it injects no notes and carries NO output
                // witnesses in the stream, so we read none and skip it (its spends are still nullified
                // above; the relabel just burns the attacker's input). The JS assembler gates on the
                // SAME predicate, so the witness stream stays in sync.
                let asset_preserving = in_assets.iter().all(|a| a == asset);
                // Legacy-format allowlist: a v1 (unbound) CXFER onboards notes only for an allowlisted legacy
                // asset. Every other asset is generation-bound and admissible only via the bound opcode (0x39),
                // so a v1 CXFER for a non-legacy asset injects no notes and reads no output witnesses — skipped
                // like a non-conserving one (its inputs stay nullified above). The JS assembler gates on the
                // SAME predicate, so the witness stream stays in sync.
                let legacy_admissible = cxfer_core::is_legacy_bridge_asset(asset);
                // Conservation gate: a confirmed-but-non-conserving CXFER injects no notes
                // and carries no output witnesses — read none, skip (a SKIP, not a panic, so a griefed
                // envelope can't wedge the prover). Conserving + asset-preserving cxfers read their
                // witnesses and fold; a fold error there is a real witness bug (panics).
                // Derive each output's REAL Bitcoin vout from the opcode's canonical tx layout (the single
                // convention commitmentForUtxo resolves by) — NOT the output index. Identity for
                // T_CXFER/T_CXFER_BPP/T_AXFER/T_AXFER_BPP, but the INTERLEAVED {0->0,1->2} for the
                // variable-amount atomic settlement T_AXFER_VAR/T_AXFER_VAR_BPP (vout 1 is the maker BTC
                // payment). Keying the maker-change note at the index (vout 1) instead of its true outpoint
                // (vout 2) would drop it from the live set, so its later real Bitcoin spend goes UNDETECTED
                // — a cross-lane double-spend. A witnessed vout is never trusted; only the note-tree append
                // path stays witnessed. A malformed layout (canonical None for some index) is skip-not-panic
                // (fold nothing, read no paths), exactly like the non-conserving case, so the JS assembler
                // gating on the SAME predicate keeps the witness stream in sync.
                let opcode = env.as_ref().map(|e| e[0]).unwrap_or(0);
                let canon_vouts: Option<Vec<u32>> = (0..commitments.len())
                    .map(|i| cxfer_core::canonical_output_vout(opcode, i, commitments.len()))
                    .collect();
                // Require at least one real spent pool-note input: a CXFER with NO live inputs conserves
                // only to zero-value outputs (Σ C_in = 0 ⇒ Σ value_out = 0), so it mints no value but appends
                // permanent zero-value notes to the live set — free, fee-only state bloat on the O(live) handoff.
                // A confidential transfer always spends the sender's note(s), so this is also the correct shape.
                // Destination binding (defense-in-depth): for a PURE confidential transfer (T_CXFER
                // 0x22/0x23) the sender spends only their own notes and the emitter signs SIGHASH_ALL, so
                // require every note-spend input to commit to ALL outputs — the reflected notes' destinations
                // (read from the confirmed outputs) are then Bitcoin-consensus-bound by the sender rather than
                // trusted from wallet policy. NOT applied to the atomic-settlement family (T_AXFER 0x26 and
                // variants 0x37/0x3C/0x3D), whose maker asset input legitimately spends with
                // SIGHASH_SINGLE|ANYONECANPAY (0x83); an AXFER's outputs are bound by the taker's own
                // SIGHASH_ALL funding input instead. A non-conforming pure CXFER SKIPS (injects no notes), the
                // same fail-safe as a non-conserving one — its inputs are already nullified above, and honoring
                // an unbound destination is exactly the risk being closed.
                let dest_bound = !matches!(opcode, 0x22 | 0x23 | 0x6F) // 0x6F: the post-quantum CXFER, a pure transfer too
                    || bitcoin::note_spends_bind_outputs(tx, &in_outpoints);
                if !kernel_spends.is_empty()
                    && asset_preserving
                    && legacy_admissible
                    && canon_vouts.is_some()
                    && dest_bound
                    && verify_cxfer_conservation(
                        asset,
                        &in_outpoints,
                        &in_points,
                        commitments,
                        range_proof,
                        kernel_sig,
                    )
                {
                    let vouts = canon_vouts.expect("canon_vouts is_some checked");
                    let mut paths: Vec<Vec<[u8; 32]>> = Vec::with_capacity(commitments.len());
                    for _ in 0..commitments.len() {
                        paths.push(r_path());
                    }
                    // Each output note's spend authority = the x-only key of its own destination UTXO. A
                    // non-P2TR output yields auth_key = 0: the note is still Bitcoin-spendable and
                    // bridge-mintable (neither reads the auth key), only fast-lane-unspendable. Unlike the
                    // settle-side swap-batch/crossout onboards — which reject a zero key because a prover
                    // submits them and they can fail closed — this scan MUST fold every canonical CXFER or it
                    // halts (`.expect` below), so a sender's non-P2TR output degrades rather than bricking the
                    // relay for everyone.
                    let output_auths: Vec<[u8; 32]> =
                        vouts.iter().map(|v| bitcoin::output_p2tr_xonly(tx, *v as usize).unwrap_or([0u8; 32])).collect();
                    state
                        .fold_cxfer(
                            asset,
                            &in_outpoints,
                            &in_points,
                            &in_assets,
                            &txid,
                            commitments,
                            &paths,
                            &vouts,
                            &output_auths,
                            range_proof,
                            kernel_sig,
                        )
                        .expect("cxfer fold");
                }
            }

            // A generation-bound CXFER (0x39): its outputs are new BOUND pool notes. Same conservation +
            // asset-preservation gates as the v1 cxfer above, plus a target-binding gate — the envelope's
            // target_chain_binding MUST equal this deployment's chainBinding, else the note is homed to a
            // different generation and is skipped (no notes, no output witnesses read — the JS assembler gates
            // on the SAME predicate so the stream stays in sync). Onboarded notes enter the live set tagged
            // bound, so their later spend reconstructs the btc_note_leaf_bound domain. No legacy allowlist: the
            // bound path is exactly how NON-legacy assets onboard.
            if let Some((target, asset, kernel_sig, commitments, range_proof)) = &cxfer_bound {
                let in_outpoints: Vec<([u8; 32], u32)> =
                    spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                let in_points: Vec<Point> = spends
                    .iter()
                    .map(|s| from_affine_xy(&s.cx, &s.cy).expect("input commitment xy"))
                    .collect();
                let in_assets: Vec<[u8; 32]> = spends.iter().map(|s| s.asset).collect();
                let asset_preserving = in_assets.iter().all(|a| a == asset);
                let target_ok = target == &chain_binding;
                // Bound CXFER uses the identity vout layout (canonical_output_vout accepts 0x39).
                let canon_vouts: Option<Vec<u32>> = (0..commitments.len())
                    .map(|i| cxfer_core::canonical_output_vout(0x39, i, commitments.len()))
                    .collect();
                // Destination binding: a bound CXFER is a pure confidential transfer (the sender spends only
                // their own notes and signs SIGHASH_ALL), so require every note-spend input to commit to ALL
                // outputs — the same guard the v1 pure transfer (0x22/0x23) applies.
                let dest_bound = bitcoin::note_spends_bind_outputs(tx, &in_outpoints);
                if !spends.is_empty()
                    && asset_preserving
                    && target_ok
                    && canon_vouts.is_some()
                    && dest_bound
                    && verify_cxfer_conservation(
                        asset,
                        &in_outpoints,
                        &in_points,
                        commitments,
                        range_proof,
                        kernel_sig,
                    )
                {
                    let vouts = canon_vouts.expect("canon_vouts is_some checked");
                    let mut paths: Vec<Vec<[u8; 32]>> = Vec::with_capacity(commitments.len());
                    for _ in 0..commitments.len() {
                        paths.push(r_path());
                    }
                    let output_auths: Vec<[u8; 32]> =
                        vouts.iter().map(|v| bitcoin::output_p2tr_xonly(tx, *v as usize).unwrap_or([0u8; 32])).collect();
                    state
                        .fold_cxfer_bound(
                            asset,
                            &chain_binding,
                            &in_outpoints,
                            &in_points,
                            &in_assets,
                            &txid,
                            commitments,
                            &paths,
                            &vouts,
                            &output_auths,
                            range_proof,
                            kernel_sig,
                        )
                        .expect("cxfer-bound fold");
                }
            }

            // Mode B: an Ethereum→Bitcoin cross-out mint (T_CROSSOUT_MINT, 0x65). Fold the minted note
            // ONLY if it's a member of the eth-reflection crossOutSet (verified at the top of main). A
            // spend-less mint (no pool inputs to nullify). Witnesses are read for EVERY 0x65 tx (the
            // assembler provides a set per 0x65, bogus for non-members) so the stream stays in sync; a
            // non-member folds nothing (skip-not-panic, like a non-conserving cxfer).
            if let Some((co_asset, claim_id, cx, cy, _owner)) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_crossout_mint_envelope(e))
            {
                // Cross-out replay is closed at the CONTRACT, not here: the unconditional crossOutCount freshness gate
                // (attest: r.crossOutCount == crossOutCount) rejects any batch whose reflected crossOutCount
                // lags the on-chain count. Once a cross-out is recorded (crossOutCount > 0), a forward batch
                // (mode_b == 0 ⇒ committed crossOutCount 0) can no longer attest, so this 0x65 must ride a
                // Mode-B batch whose set is complete (the eth guest asserts count == on-chain count) and the
                // confirmed mint folds. When crossOutCount == 0 no real cross-out exists, so a 0x65 here is a
                // fake and correctly folds nothing as a non-member (skip-not-panic — never stall a forward scan).
                // Cross-out IMT presence witness (read per 0x65 for stream sync). `is_member` selects a
                // membership proof (→ fold the confirmed mint) or a non-membership proof (→ skip a fake 0x65);
                // a lying claim aborts inside fold_crossout. `m_next` = the leaf's successor (membership) or
                // the straddling low leaf's successor (non-membership); `m_low_value` = the low leaf's value
                // (non-membership only).
                let is_member: u32 = io::read();
                let m_next = r32();
                let m_low_value = r32();
                let m_index: u64 = io::read();
                let m_path = r_path();
                let note_path = r_path();
                // The consumed-cross-out (claim_id) IMT insert witness — read for EVERY 0x65 tx so the stream
                // stays in sync (a replay's already-present claim_id has no valid witness → the mint skips).
                let (clv, cln, cli, clp, cnp) = read_spent_insert();
                // vout 0 = the mint's single confidential output (the dapp's T_CROSSOUT_MINT layout).
                // The destination note lands at vout 0; its authority is that output's x-only Taproot key.
                // A non-P2TR (or absent) vout 0 yields no valid authority — the reconstructed leaf then can't
                // match the eth-authorized destination, so the mint folds nothing (fail-closed).
                let dest_auth_key = bitcoin::output_p2tr_xonly(tx, 0).unwrap_or([0u8; 32]);
                let _ = state.fold_crossout(
                    &co_asset,
                    &claim_id,
                    &cx,
                    &cy,
                    is_member != 0,
                    &m_next,
                    &m_low_value,
                    m_index,
                    &m_path,
                    &crossout_set_root,
                    &txid,
                    0,
                    &dest_auth_key,
                    &note_path,
                    &clv,
                    &cln,
                    cli,
                    &clp,
                    &cnp,
                );
            }

            // cBTC.zk: a real-BTC self-custody lock (T_CBTC_LOCK, 0x66). TRACK it (no note minted here) if
            // the envelope tx has, at lock_vout != 0, a confirmed self-custody lock output (the locker's OWN
            // output, any scriptPubKey) of value v_btc. The cBTC note is minted later by
            // ConfidentialPool.mintCbtc — gated on this lock (surfaced in cbtcLocksFolded) + a native-ETH
            // escrow, where the value-opening (note == v_btc) is checked. A later spend of the lock is a rug
            // caught by fold_cbtc_lock_spends above. No witness is read per 0x66 (track-not-mint appends no
            // note); a wrong-asset / duplicate / vout-0 lock folds nothing (skip-not-panic). See
            // ops/DESIGN-confidential-defi-v1.md §3. cf. cxfer-core::ScanReflection::fold_cbtc_lock.
            if let Some(cb) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_cbtc_lock_envelope(e))
            {
                if let Ok(f) =
                    state.fold_cbtc_lock(&cb.asset, &cb.cx, &cb.cy, tx, cb.lock_vout, &txid)
                {
                    cbtc_folded.push(f);
                }
            }

            // Ethereum→Bitcoin authenticated message (T_ETH_CALL, 0x69). The mirror of 0x68 in the other
            // direction: there a BIP-340 signature proves a Bitcoin party authorized the call; here the
            // authority is `sender` having called EthCallOutbox.send, proven by membership in the
            // eth-reflection message set (verified at the top of main). Honoring it records msg_id in the
            // honored set — that IS the effect for an attestation handler, and it doubles as the one-shot
            // replay gate. No note, no mint, no value: the record commits no amount, so none is authorized.
            //
            // Witnesses are read for EVERY 0x69 tx (the assembler emits a set per 0x69, bogus for
            // non-members) so the input stream stays in sync; a non-member folds nothing (skip-not-panic,
            // like a non-member 0x65). See ops/DESIGN-eth-call-outbox.md.
            if let Some(ec) = env.as_ref().and_then(|e| bitcoin::parse_eth_call_envelope(e)) {
                let set_index: u64 = io::read();
                let set_path = r_path();
                let (hlv, hln, hli, hlp, hnp) = read_spent_insert();
                // Rebuild the outbox commitment from the envelope's own fields. This is the binding hinge:
                // the leaf carries `record`, so a relayer that alters ns / sender / payload reconstructs a
                // different leaf and fails membership. `payload_hash` is re-derived from the payload bytes
                // rather than trusted, so the envelope cannot claim a hash it does not carry.
                if ec.dest_chain == cxfer_core::eth_reflection::DEST_CHAIN_BITCOIN
                    && cxfer_core::keccak_bytes(&ec.payload) == ec.payload_hash
                {
                    let record = cxfer_core::eth_reflection::eth_message_record(
                        ec.dest_chain, &ec.ns, &ec.sender, &ec.payload_hash,
                    );
                    let _ = state.fold_eth_message(
                        &ec.msg_id, &record, set_index, &set_path, &eth_msg_set_root, &hlv, &hln, hli, &hlp, &hnp,
                    );
                }
            }

            // Value-free Bitcoin-authorized call (T_BTC_CALL, 0x68): a confirmed, Schnorr-signed Bitcoin tx
            // that authorizes an arbitrary Ethereum call carrying NO value. fold_btc_call verifies the BIP-340
            // sig by caller_pubkey over the domain-tagged call binding, then returns (callId, recordHash) —
            // surfaced as a flat pair for ConfidentialPool.attest → pendingBtcCall, fired by the off-pool
            // BtcCallExecutor (never inline, so a hostile target can't revert this attest). No note, no mint.
            // Witness-carried like every Tacit envelope (authenticated by the BIP141 commitment gate above);
            // a bad/absent sig folds nothing (skip-not-panic). SPEC-BITCOIN-HOOK-AMENDMENT §1.4.
            if let Some((call_id, record_hash)) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_btc_call_envelope(e))
                .and_then(|c| cxfer_core::fold_btc_call(&c, &chain_binding))
            {
                btc_calls_folded.push(call_id);
                btc_calls_folded.push(record_hash);
            }

            // Track A: an orderbook bid fill (T_PREAUTH_BID_VAR, 0x5C) is a CXFER on the tacit-asset side —
            // the seller's asset inputs (the only pool-UTXO spends; the buyer pre-funds in native sats)
            // conserve into the buyer's filled note + the seller's change under tacit-kernel-v1, with one
            // aggregated BP+ range over all outputs. So fold it EXACTLY like a cxfer: re-verify Σ C_in =
            // Σ C_out + range BEFORE onboarding any output note (the same discipline as a cxfer). This onboards the
            // buyer's filled note (the bridgeable one) + the seller's change. Handles BOTH the partial-fill
            // (T_PREAUTH_BID_VAR 0x5C) and the exact-fill (T_PREAUTH_BID 0x5B) walk-away bids — same
            // CXFER-family conservation, only the inline differs. The fixed-amount atomic settlements
            // (T_AXFER 0x26 / T_AXFER_BPP 0x3C) need NO branch here — parse_cxfer_envelope_full accepts them, so
            // the cxfer fold above handles them; the variable-amount ones (0x37 / 0x3D) are not onboarded.
            if let Some((bid_asset, bid_kernel_sig, bid_commitments, bid_range_proof)) =
                env.as_ref().and_then(|e| {
                    bitcoin::parse_preauth_bid_var_envelope(e)
                        .or_else(|| bitcoin::parse_preauth_bid_envelope(e))
                })
            {
                let in_outpoints: Vec<([u8; 32], u32)> =
                    spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                let in_points: Vec<Point> = spends
                    .iter()
                    .map(|s| from_affine_xy(&s.cx, &s.cy).expect("bid input commitment xy"))
                    .collect();
                let in_assets: Vec<[u8; 32]> = spends.iter().map(|s| s.asset).collect();
                let asset_preserving = in_assets.iter().all(|a| a == &bid_asset);
                // DERIVE each output's REAL Bitcoin vout from the bid opcode's canonical layout (the convention
                // getParentEnvelopeData resolves by) — NOT a flat +1 offset, which would mis-key BOTH the buyer
                // filled note (true vout 0, not 1) and the seller change (true vout 3, or 4 with a buyer
                // refund — never 2). A witnessed/wrong vout would key a note off its real outpoint, so a later
                // spend misses the live set. Skip-not-panic on an unmapped index, like the conservation gate.
                let bid_opcode = env.as_ref().map(|e| e[0]).unwrap_or(0);
                let bid_has_refund = env
                    .as_ref()
                    .and_then(|e| bitcoin::preauth_bid_var_has_refund(e))
                    .unwrap_or(false);
                let bid_vouts: Option<Vec<u32>> = (0..bid_commitments.len())
                    .map(|i| cxfer_core::canonical_bid_output_vout(bid_opcode, i, bid_commitments.len(), bid_has_refund))
                    .collect();
                if !spends.is_empty()
                    && asset_preserving
                    && bid_vouts.is_some()
                    && verify_cxfer_conservation(
                        &bid_asset,
                        &in_outpoints,
                        &in_points,
                        &bid_commitments,
                        &bid_range_proof,
                        &bid_kernel_sig,
                    )
                {
                    // Note-tree append paths are witnessed; vouts are DERIVED from the canonical bid layout above.
                    let vouts = bid_vouts.expect("bid_vouts is_some checked");
                    let mut paths: Vec<Vec<[u8; 32]>> = Vec::with_capacity(bid_commitments.len());
                    for _ in 0..bid_commitments.len() {
                        paths.push(r_path());
                    }
                    let output_auths: Vec<[u8; 32]> =
                        vouts.iter().map(|v| bitcoin::output_p2tr_xonly(tx, *v as usize).unwrap_or([0u8; 32])).collect();
                    state
                        .fold_cxfer(
                            &bid_asset,
                            &in_outpoints,
                            &in_points,
                            &in_assets,
                            &txid,
                            &bid_commitments,
                            &paths,
                            &vouts,
                            &output_auths,
                            &bid_range_proof,
                            &bid_kernel_sig,
                        )
                        .expect("bid fold");
                }
            }

            // Track B: a T_SWAP_VAR (0x32) onboards the taker's RECEIPT (+ change) as real, bridgeable notes
            // against a c0_backed pool whose tracked reserves match the swap's declared R_pre. fold_swap_var
            // re-verifies the input-side kernel + the receipt opening + the out-reserve floor BEFORE onboarding
            // (skip-not-panic). The pool reserve is registry state (not a live UTXO), so the taker's c_in is
            // the only detected pool-UTXO spend.
            if let Some(sv) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_swap_var_envelope(e))
            {
                let is_sentinel = sv.c_change_or_sentinel.iter().all(|&b| b == 0);
                // Witnesses read per 0x32 (stream sync, deterministic from the envelope): the receipt's append
                // path (vout 1) always; the change's (vout 2) only when c_change is non-sentinel; the settler
                // tip's (vout 4) only when tip_amount > 0.
                let receipt_path = r_path();
                let change_path = if !is_sentinel { Some(r_path()) } else { None };
                let tip_path = if sv.tip_amount > 0 { Some(r_path()) } else { None };
                // The swap's input is the spend its intent signature names (the fold checks that signature over
                // the candidate's outpoint first, before any state change): c_in must be that REAL spent note, so
                // delta_in is backed by the real input value. Candidates are tried in input order and the first
                // that folds wins; any other input is nullified by the vin scan and lost to whoever added it,
                // so an extra input cannot make the trader's swap skip.
                for s in spends.iter() {
                    let c_in_real = matches!(
                        (from_affine_xy(&s.cx, &s.cy), decompress(&sv.c_in)),
                        (Some(x), Some(y)) if x == y
                    );
                    if c_in_real {
                        if let Some(mut pool) = state.pools.get(&sv.pool_id) {
                            // fold_swap_var onboards the receipt AND the taker's change atomically (the
                            // change at vout 2, iff c_change is non-sentinel) — so a bad change path skips the
                            // whole swap instead of dropping the change after the receipt + reserves committed.
                            // Spend authority for each onboarded note = the x-only key of its own destination
                            // UTXO (receipt at vout 1, change at vout 2), read from the confirmed tx. Both
                            // destinations' REAL scripts go to the fold too — the trader's intent binds each,
                            // so neither onboarded note can be redirected.
                            let receipt_auth = bitcoin::output_p2tr_xonly(tx, 1).unwrap_or([0u8; 32]);
                            let change_auth = bitcoin::output_p2tr_xonly(tx, 2).unwrap_or([0u8; 32]);
                            // The REFUND destination (vout 3): where the fold homes a note worth the trader's
                            // exact input when the recompute against CURRENT reserves misses their signed
                            // min_out. Read from the confirmed tx like the other two and bound by the same
                            // intent signature, so a coordinator cannot redirect a stale swap's principal.
                            // It needs no append path of its own — a refund lands at the same tree index the
                            // receipt would, so it reuses receipt_path and the witness stream is unchanged.
                            let refund_auth = bitcoin::output_p2tr_xonly(tx, 3).unwrap_or([0u8; 32]);
                            // The SETTLER tip destination (vout 4): the relayer's own output the tip note homes
                            // to. Read from the confirmed tx; the settler picks it freely (the tip pays whoever
                            // settles), so unlike the receipt/change/refund it is not intent-bound.
                            let tip_auth = bitcoin::output_p2tr_xonly(tx, 4).unwrap_or([0u8; 32]);
                            if state
                                .fold_swap_var(
                                    &mut pool,
                                    &sv,
                                    (s.prev_txid, s.prev_vout),
                                    &s.asset,
                                    &outpoint_key(&txid, 1),
                                    &receipt_path,
                                    &outpoint_key(&txid, 2),
                                    change_path.as_deref().unwrap_or(&[]),
                                    &outpoint_key(&txid, 3),
                                    &receipt_auth,
                                    &change_auth,
                                    &refund_auth,
                                    bitcoin::output_spk(tx, 1).as_deref(),
                                    bitcoin::output_spk(tx, 2).as_deref(),
                                    bitcoin::output_spk(tx, 3).as_deref(),
                                    &outpoint_key(&txid, 4),
                                    tip_path.as_deref().unwrap_or(&[]),
                                    &tip_auth,
                                    height,
                                )
                                .is_ok()
                            {
                                state.pools.update(&sv.pool_id, pool);
                                break;
                            }
                        }
                    }
                }
            }

            // Track B: a T_SWAP_ROUTE (0x33) is the multi-hop sibling of T_SWAP_VAR — the trader's single
            // real input note flows through up to 4 pools and lands as ONE receipt note (public r_receipt, no
            // circuit). fold_swap_route validates the whole value chain + every hop's reserve floor BEFORE
            // onboarding the receipt + advancing reserves (all-or-nothing, skip-not-panic). The trader's c_in is
            // the only detected pool-UTXO spend (pool reserves are registry state).
            if let Some(rt) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_swap_route_envelope(e))
            {
                let receipt_path = r_path(); // witnessed per 0x33 (the receipt note's append path; vout 1)
                // The route's input is the spend its intent signature names, chosen exactly as for a swap_var:
                // candidates in input order, the first that folds wins, extra inputs are lost to their adder.
                for s in spends.iter() {
                    let c_in_real = matches!(
                        (from_affine_xy(&s.cx, &s.cy), decompress(&rt.c_in)),
                        (Some(x), Some(y)) if x == y
                    );
                    if c_in_real {
                        let receipt_auth = bitcoin::output_p2tr_xonly(tx, 1).unwrap_or([0u8; 32]);
                        // The REFUND destination (vout 2 — a route has no change output): where the fold homes a
                        // note worth the trader's exact input when the re-cleared route misses their signed
                        // min_out. Bound by the same intent signature, so it cannot be redirected. It needs no
                        // append path of its own — a refund lands at the same tree index the receipt would.
                        let refund_auth = bitcoin::output_p2tr_xonly(tx, 2).unwrap_or([0u8; 32]);
                        let folded = state.fold_swap_route(
                            &rt,
                            (s.prev_txid, s.prev_vout),
                            &s.asset,
                            &outpoint_key(&txid, 1),
                            &receipt_path,
                            &receipt_auth,
                            &outpoint_key(&txid, 2),
                            &refund_auth,
                            bitcoin::output_spk(tx, 1).as_deref(),
                            bitcoin::output_spk(tx, 2).as_deref(),
                            height,
                        );
                        if folded.is_ok() {
                            break;
                        }
                    }
                }
            }

            // Track C: a T_SWAP_BATCH (0x2F) folds the Bitcoin-lane batch — re-derives the 123 public signals,
            // verifies them against the baked ceremony VK, onboards each receipt, and advances the reserves via
            // `swap_batch::fold_swap_batch`. The witness stream carries the deterministic append paths it needs:
            // reflect-stdin writes n receipt paths then n refund paths (keyed off the envelope's n_intents), read
            // unconditionally so the stream stays aligned whether the batch clears or refunds. The v1 wire format
            // has no optional block, so the layout is fixed.
            if let Some(sb) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_swap_batch_envelope(e))
            {
                // Onboard the batch's receipts (vouts 1..=n) OR its refunds (vouts n+1..=2n).
                // The witness stream carries n receipt paths then n refund paths (reflect-stdin emits both,
                // branch-independently); auths + real scriptPubKeys come from the confirmed tx. fold_swap_batch
                // does its own spend↔intent matching (distinct real spend, correct asset, per-intent BIP-340 sig)
                // + the Groth16/aggregate/xcurve clearing, so it never trusts pool state for the witness layout.
                let n = sb.n_intents as usize;
                let receipt_paths: Vec<Vec<[u8; 32]>> = (0..n).map(|_| r_path()).collect();
                let refund_paths: Vec<Vec<[u8; 32]>> = (0..n).map(|_| r_path()).collect();
                let receipt_auths: Vec<[u8; 32]> =
                    (0..n).map(|i| bitcoin::output_p2tr_xonly(tx, 1 + i).unwrap_or([0u8; 32])).collect();
                let receipt_spks: Vec<Vec<u8>> =
                    (0..n).map(|i| bitcoin::output_spk(tx, 1 + i).unwrap_or_default()).collect();
                let refund_auths: Vec<[u8; 32]> =
                    (0..n).map(|i| bitcoin::output_p2tr_xonly(tx, 1 + n + i).unwrap_or([0u8; 32])).collect();
                let refund_spks: Vec<Vec<u8>> =
                    (0..n).map(|i| bitcoin::output_spk(tx, 1 + n + i).unwrap_or_default()).collect();
                let _ = swap_batch::fold_swap_batch(
                    &mut state, &sb, &txid, &spends,
                    &receipt_paths, &receipt_auths, &receipt_spks,
                    &refund_auths, &refund_spks, &refund_paths, height,
                );
            }

            // Track B: a T_LP_ADD / POOL_INIT (0x2D) establishes or grows a pool's c0_backed reserves. The
            // LP's per-asset inputs are detected live spends; fold_lp_add verifies both per-asset kernels +
            // (for POOL_INIT) inserts the pool / (for LP-add) grows its reserves + shares. Everything is mapped
            // to CANONICAL asset order — pools + pool_id derivation are canonical (worker convention), and the
            // per-asset kernels are the ones the dapp signed in canonical order.
            if let Some(la) = env.as_ref().and_then(|e| bitcoin::parse_lp_add_envelope(e)) {
                // 0x2D ALWAYS emits TWO append paths, so the witness stream is branch-independent: the accept
                // branch onboards the single share note at path0 (path1 read-but-unused), and the refund branch
                // onboards refund note A at path0 + refund note B at path1. Both branches consume the same two
                // paths, so the STATE-dependent accept-vs-refund decision can never desync the stream (the same
                // robustness swap_var's single reused path gives, generalized to two notes). share_r / the two
                // refund blindings are ON-CHAIN (option a), so only these two append paths are witnessed.
                let path0 = r_path();
                let path1 = r_path();
                if let Some((ca, cb)) = amm_canonical_pair(&la.asset_a, &la.asset_b) {
                    let swapped = la.asset_a != ca;
                    let (da_c, db_c) = if swapped {
                        (la.delta_b, la.delta_a)
                    } else {
                        (la.delta_a, la.delta_b)
                    };
                    let (ka_c, kb_c) = if swapped {
                        (la.kernel_sig_b, la.kernel_sig_a)
                    } else {
                        (la.kernel_sig_a, la.kernel_sig_b)
                    };
                    // Refund destinations, read from the confirmed tx in WIRE order (envelope asset_a / asset_b)
                    // then swapped into CANONICAL order in lockstep with the deltas / kernel sigs. The x-only keys
                    // own each refund note; the blindings ride the envelope. A variant-0 add refunds at vout 1 / 2
                    // (the two outputs after the share note at vout 0); a POOL_INIT refunds a front-run / stale /
                    // malformed seed at vout 2 / 3 (vout 1 is the min-liquidity lock). Unused on the accept branch.
                    let (rv_a, rv_b): (u32, u32) = if la.variant == 1 { (2, 3) } else { (1, 2) };
                    let rxonly_a_wire = bitcoin::output_p2tr_xonly(tx, rv_a as usize).unwrap_or([0u8; 32]);
                    let rxonly_b_wire = bitcoin::output_p2tr_xonly(tx, rv_b as usize).unwrap_or([0u8; 32]);
                    let (rxonly_a_c, rxonly_b_c) = if swapped {
                        (rxonly_b_wire, rxonly_a_wire)
                    } else {
                        (rxonly_a_wire, rxonly_b_wire)
                    };
                    let (rblind_a_c, rblind_b_c) = if swapped {
                        (la.refund_b_blinding, la.refund_a_blinding)
                    } else {
                        (la.refund_a_blinding, la.refund_b_blinding)
                    };
                    let (rout_a_c, rout_b_c) = if swapped {
                        (outpoint_key(&txid, rv_b), outpoint_key(&txid, rv_a))
                    } else {
                        (outpoint_key(&txid, rv_a), outpoint_key(&txid, rv_b))
                    };
                    // Group the detected live spends by canonical asset side (pid-INDEPENDENT — needed to
                    // disambiguate which same-pair pool this add targets).
                    let coll = |asset: &[u8; 32]| -> (Vec<([u8; 32], u32)>, Vec<Point>) {
                        let mut ops = Vec::new();
                        let mut pts = Vec::new();
                        for s in spends.iter().filter(|s| &s.asset == asset) {
                            ops.push((s.prev_txid, s.prev_vout));
                            pts.push(from_affine_xy(&s.cx, &s.cy).expect("lp_add input xy"));
                        }
                        (ops, pts)
                    };
                    let (a_ops, a_pts) = coll(&ca);
                    let (b_ops, b_pts) = coll(&cb);
                    let pool_id = if la.variant == 1 {
                        // 6-arg pool_id: a protocol-fee / capability-flagged pool gets a DISTINCT pool_id from
                        // the canonical no-skim slot (matching the worker), so it's findable for swaps + claims.
                        amm_derive_pool_id_full(
                            &ca,
                            &cb,
                            la.fee_bps,
                            la.capability_flags,
                            &la.protocol_fee_address,
                            la.protocol_fee_bps,
                        )
                    } else {
                        // variant-0 carries NO pool identity, so select the same-pair candidate whose BOTH
                        // per-asset LP-add kernels verify (the kernel sig binds pool_id, so at most one matches)
                        // — mirror fold_lp_remove's disambiguation. Picking `.first()` would fail the kernels
                        // for a victim adding to a non-first same-pair pool AFTER the vin-scan already nullified
                        // its input notes → user fund loss.
                        state
                            .pools
                            .pool_ids_for_assets(&ca, &cb)
                            .into_iter()
                            .find(|pid| {
                                cxfer_core::lp_add_kernel_verify(
                                    0, pid, &ca, da_c, la.share_amount, &la.share_csecp, &a_ops, &a_pts, &ka_c,
                                    la.expiry_height, &rxonly_a_c, &rblind_a_c,
                                ) && cxfer_core::lp_add_kernel_verify(
                                    0, pid, &cb, db_c, la.share_amount, &la.share_csecp, &b_ops, &b_pts, &kb_c,
                                    la.expiry_height, &rxonly_b_c, &rblind_b_c,
                                )
                            })
                    };
                    if let Some(pid) = pool_id {
                        let pre_shares = state.pools.get(&pid).map(|p| p.total_shares).unwrap_or(0);
                        let pre_accrued = state
                            .pools
                            .get(&pid)
                            .map(|p| p.protocol_fee_accrued)
                            .unwrap_or(0);
                        // Snapshot the pool entry (None for POOL_INIT) to revert fold_lp_add if the share
                        // commitment is semantically invalid (see below).
                        let pre_pool = state.pools.get(&pid);
                        // inputs_c0_backed: every contribution is a detected live (real) spend → C0-backed.
                        // Destination binding: the LP's per-asset funding inputs are its own note spends
                        // (SIGHASH_DEFAULT/ALL key-path), so require each to commit to ALL outputs — the minted
                        // share note's destination (read from the confirmed output) is then consensus-bound. A
                        // non-conforming add SKIPS (mints no share note); inputs already nullified by the vin
                        // scan. No adaptor exception applies here (LP-add never carries a 0x83 input).
                        let lp_add_ops: Vec<([u8; 32], u32)> =
                            spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                        if bitcoin::note_spends_bind_outputs(tx, &lp_add_ops)
                            && state
                            .fold_lp_add(
                                la.variant,
                                &pid,
                                &ca,
                                &cb,
                                da_c,
                                db_c,
                                la.share_amount,
                                &la.share_csecp,
                                &a_ops,
                                &a_pts,
                                &ka_c,
                                &b_ops,
                                &b_pts,
                                &kb_c,
                                true,
                                la.fee_bps,
                                la.protocol_fee_bps,
                                la.capability_flags,
                                height,
                                la.expiry_height,
                                &rxonly_a_c,
                                &rxonly_b_c,
                                &rblind_a_c,
                                &rblind_b_c,
                                &rout_a_c,
                                &rout_b_c,
                                &path0,
                                &path1,
                            )
                            .is_ok()
                        {
                            // Onboard the LP's minted share note so LP-remove can later burn it AND it bridges.
                            // The LP's shares = the total_shares delta this op produced (founder's isqrt−ML at
                            // POOL_INIT; minted at LP-add).
                            if let Some(p) = state.pools.get(&pid) {
                                let lp_shares = if la.variant == 1 {
                                    p.total_shares
                                        .saturating_sub(cxfer_core::AMM_MINIMUM_LIQUIDITY)
                                } else {
                                    // The total_shares delta includes the protocol-fee shares crystallized
                                    // inside fold_lp_add (added to BOTH total_shares and protocol_fee_accrued).
                                    // Those belong to the fee recipient and are onboarded separately by
                                    // fold_protocol_fee_claim — exclude them so the LP's note carries only its
                                    // own freshly minted shares (else the crystallized shares mint twice).
                                    let crystallized =
                                        p.protocol_fee_accrued.saturating_sub(pre_accrued);
                                    p.total_shares
                                        .saturating_sub(pre_shares)
                                        .saturating_sub(crystallized)
                                };
                                // T_LP_ADD (0x2D) carries its envelope in the Taproot WITNESS — NO OP_RETURN
                                // at vout 0 — so the LP-share note is the FIRST output, at vout 0 (the
                                // authoritative getParentEnvelopeData T_LP_ADD arm rejects any vout != 0).
                                // Keying it at vout 1 would drop it from the live set, so a later real spend of
                                // the share at (txid,0) would go undetected → cross-lane double-spend.
                                // The share note's commitment is FORMED here from the reflection-computed
                                // lp_shares under the envelope's PUBLIC share_r, rather than requiring the
                                // LP's declared share_csecp to open to it.
                                //
                                // Requiring that match would strand the deposit. The LP computes share_csecp
                                // against the reserves and share supply it sees when signing, but a concurrent
                                // swap moves the reserves and ANY concurrent LP event moves total_shares (the
                                // protocol-fee crystallization inside fold_lp_add alone does it). The declared
                                // commitment would then open to a different amount and the op would skip —
                                // with the LP's funding notes already nullified by the vin scan. An honest LP
                                // that merely lost a race would lose its deposit and receive no shares.
                                //
                                // Forming the commitment makes the share note's value exactly what the pool
                                // really minted, which is strictly stronger than checking a declared opening.
                                // share_r is PUBLIC on the wire, so this is deterministic across provers (a
                                // witness-supplied blinding would make the note tree prover-dependent and
                                // diverge the digest chain). A zero mint is still a semantic failure of the LP's
                                // own tx — there is no note to onboard — so that alone restores + skips.
                                let share_csecp_formed =
                                    cxfer_core::pedersen_commit_compressed(lp_shares, &la.share_r);
                                // A POOL_INIT that took the founder-refund path (a front-run left the pool_id
                                // already registered to the front-runner) must NOT mint a share note: the pool
                                // this reads is the front-runner's, so its `total_shares − ML` is not this
                                // founder's. `pre_pool.is_some()` on a variant-1 fold means exactly that refund
                                // path (a genuine POOL_INIT succeeds only when the pool did not pre-exist).
                                let share_valid =
                                    lp_shares > 0 && !(la.variant == 1 && pre_pool.is_some());
                                if share_valid {
                                    let share_vout = cxfer_core::canonical_amm_output_vout(0x2D, 0)
                                        .expect("lp_add share vout");
                                    let share_auth =
                                        bitcoin::output_p2tr_xonly(tx, share_vout as usize).unwrap_or([0u8; 32]);
                                    state
                                        .fold_lp_share_mint(
                                            &pid,
                                            lp_shares,
                                            &share_csecp_formed,
                                            &la.share_r,
                                            &path0,
                                            &outpoint_key(&txid, share_vout),
                                            &share_auth,
                                        )
                                        .expect("lp_add: share-note append failed after valid share semantics (bad prover witness)");
                                } else {
                                    match &pre_pool {
                                        Some(old) => state.pools.update(&pid, old.clone()),
                                        None => state.pools.remove(&pid),
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // Track B: a T_LP_REMOVE (0x2E) — the LP burns LP-shares (the detected lp_asset spends) and
            // withdraws the proportional (delta_a, delta_b); fold_lp_remove onboards the withdrawn notes
            // (each bound to its PUBLIC delta_X by a witnessed blinding) + draws down reserves/shares. The
            // envelope carries no fee_bps, so the pool is found by canonical-asset enumeration + disambiguated
            // by which candidate's pool_id makes the share-burn kernel verify.
            if let Some(lr) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_lp_remove_envelope(e))
            {
                // The two recv-note blindings are ON-CHAIN (lr.r_recv_a/b, option a) — only the append
                // paths remain witnesses. 0x2E ALWAYS emits THREE append paths so the witness stream is
                // branch-independent (mirroring LP-add's two-path refund discipline): the accept branch onboards
                // recvA @path0 + recvB @path1 (path2 read-but-unused); the zero-payout-leg branch re-mints the
                // burned shares to the vout-2 share-refund note @path2 (path0/path1 read-but-unused). The
                // state-dependent accept-vs-refund decision (which the LP could not know at signing) can then
                // never desync the stream.
                let recv_a_path = r_path();
                let recv_b_path = r_path();
                let refund_path = r_path();
                // The share-refund note's destination = the x-only key of the confirmed vout 2 (bound into the
                // share-burn kernel below, so a taker cannot re-key it). Read UNCONDITIONALLY — the accept branch
                // signs it but never onboards it. A non-P2TR vout 2 yields [0;32], which fold_lp_remove rejects.
                let refund_vout =
                    cxfer_core::canonical_amm_output_vout(0x2E, 2).expect("lp_remove refund vout");
                let refund_auth =
                    bitcoin::output_p2tr_xonly(tx, refund_vout as usize).unwrap_or([0u8; 32]);
                if let Some((ca, cb)) = amm_canonical_pair(&lr.asset_a, &lr.asset_b) {
                    let swapped = lr.asset_a != ca;
                    let (da_c, db_c) = if swapped {
                        (lr.delta_b, lr.delta_a)
                    } else {
                        (lr.delta_a, lr.delta_b)
                    };
                    let (recv_ca, recv_cb) = if swapped {
                        (lr.recv_b_secp, lr.recv_a_secp)
                    } else {
                        (lr.recv_a_secp, lr.recv_b_secp)
                    };
                    let (rca, rcb) = if swapped {
                        (lr.r_recv_b, lr.r_recv_a)
                    } else {
                        (lr.r_recv_a, lr.r_recv_b)
                    };
                    // Find the pool whose pool_id makes the share-burn kernel verify.
                    // Only inputs whose STORED asset is this pool's LP-share asset are eligible to be burned as
                    // shares (mirrors fold_lp_add's per-asset filter): the kernel is asset-blind, so without the
                    // filter a value-equal non-LP note could be burned as LP shares to withdraw real reserves.
                    for pid in state.pools.pool_ids_for_assets(&ca, &cb) {
                        let lp_asset = cxfer_core::amm_derive_lp_asset_id(&pid);
                        let mut lp_ops = Vec::new();
                        let mut lp_pts = Vec::new();
                        for s in spends.iter().filter(|s| s.asset == lp_asset) {
                            lp_ops.push((s.prev_txid, s.prev_vout));
                            lp_pts.push(from_affine_xy(&s.cx, &s.cy).expect("lp_remove input xy"));
                        }
                        if cxfer_core::lp_remove_kernel_verify(
                            &pid,
                            lr.share_amount,
                            da_c,
                            db_c,
                            &recv_ca,
                            &recv_cb,
                            &lp_ops,
                            &lp_pts,
                            &refund_auth,
                            &lr.kernel_sig,
                        ) {
                            // T_LP_REMOVE (0x2E) carries its envelope in the Taproot WITNESS — NO OP_RETURN at
                            // vout 0 — so the two withdrawn notes are the FIRST outputs: recvA @vout 0, recvB
                            // @vout 1 (the authoritative getParentEnvelopeData T_LP_REMOVE arm maps exactly
                            // {0->recvA, 1->recvB}). Keying them at vout 1/2 would drop them from the live set, so
                            // a later real spend at (txid,0)/(txid,1) would go undetected → cross-lane double-spend.
                            let recv_a_vout =
                                cxfer_core::canonical_amm_output_vout(0x2E, 0).expect("lp_remove recvA vout");
                            let recv_b_vout =
                                cxfer_core::canonical_amm_output_vout(0x2E, 1).expect("lp_remove recvB vout");
                            let recv_a_auth =
                                bitcoin::output_p2tr_xonly(tx, recv_a_vout as usize).unwrap_or([0u8; 32]);
                            let recv_b_auth =
                                bitcoin::output_p2tr_xonly(tx, recv_b_vout as usize).unwrap_or([0u8; 32]);
                            // Destination binding: the burned LP-share inputs are the LP's own note spends
                            // (SIGHASH_DEFAULT/ALL), so require each to commit to ALL outputs — the two withdrawn
                            // notes' destinations (read from the confirmed outputs) are then consensus-bound. A
                            // non-conforming remove SKIPS (onboards no withdrawn notes); inputs already nullified.
                            // This is the matched pool (kernel verified), so we break regardless. No 0x83 here.
                            // Gate on every detected spend (== the burned LP-share inputs for a well-formed
                            // remove) so the predicate matches the JS assembler's inOutpoints set exactly.
                            let lr_ops: Vec<([u8; 32], u32)> =
                                spends.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                            if bitcoin::note_spends_bind_outputs(tx, &lr_ops) {
                            let _ = state.fold_lp_remove(
                                &pid,
                                lr.share_amount,
                                da_c,
                                db_c,
                                &recv_ca,
                                &rca,
                                &recv_cb,
                                &rcb,
                                &lp_ops,
                                &lp_pts,
                                &lr.kernel_sig,
                                &recv_a_path,
                                &outpoint_key(&txid, recv_a_vout),
                                &recv_b_path,
                                &outpoint_key(&txid, recv_b_vout),
                                &recv_a_auth,
                                &recv_b_auth,
                                &refund_path,
                                &outpoint_key(&txid, refund_vout),
                                &refund_auth,
                            );
                            }
                            break;
                        }
                    }
                }
            }

            // Track B: a T_FARM_INIT (0x34) establishes a farm treasury as a C0-backed reserve. The launcher's
            // reward-asset input (the single detected spend) funds reward_total into the (virtual) treasury
            // under the swap-shape kernel; fold_farm_init registers it keyed by farm_id. A later T_LP_HARVEST
            // draws reward notes from it.
            if let Some(fi) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_farm_init_envelope(e))
            {
                // Founder-refund append path — read UNCONDITIONALLY for every farm-init so the witness stream
                // is branch-independent (used only when the init loses its farm_id / expires; a well-formed
                // init reads-but-ignores it). Mirrors the LP-add / LP-remove unconditional refund-path read.
                let refund_path = r_path();
                let refund_vout =
                    cxfer_core::canonical_amm_output_vout(0x34, 0).expect("farm_init refund vout");
                let refund_outpoint = outpoint_key(&txid, refund_vout);
                // The treasury funding is the reward-asset spend the launcher signature names (its funding_hash
                // binds the outpoint). Candidates are tried in input order; any other input is nullified by the
                // vin scan and lost to whoever added it, so an extra input cannot make the init skip.
                for s in spends.iter() {
                    if s.asset == fi.reward_asset {
                        if let Some(c_in_pt) = from_affine_xy(&s.cx, &s.cy) {
                            let c_in = compress(&c_in_pt);
                            let farm_id = amm_derive_farm_id(
                                &fi.pool_id,
                                &fi.launcher_pubkey,
                                &fi.reward_asset,
                                &fi.farm_nonce,
                            );
                            // LAUNCHER AUTHORIZATION: the conservation kernel proves the treasury was
                            // funded but binds NONE of the campaign identity/terms. The launcher's BIP-340
                            // signature over farm_init_msg binds farm_id (⇒ pool/launcher/asset/nonce),
                            // launcher key, reward total, per-block rate, and window — so the authorization is
                            // valid only for this launcher under these exact terms. A failed check is
                            // deterministic from the confirmed tx → skip (never abort/halt). The funding_hash
                            // folds the treasury funding (the single reward-asset spend + its kernel_sig) into
                            // the signed message, tying the authorization to the funding it actually paid for.
                            let funding_hash = bitcoin::amm_funding_hash(
                                &[(s.prev_txid, s.prev_vout)], &fi.kernel_sig,
                            );
                            let launcher_msg = bitcoin::farm_init_msg(
                                &farm_id, &fi.launcher_pubkey, fi.reward_total, fi.reward_per_block,
                                fi.start_height, fi.end_height, &funding_hash,
                                fi.refund_expiry, &fi.refund_dest_xonly, &fi.refund_blinding,
                            );
                            let launcher_x: [u8; 32] = fi.launcher_pubkey[1..33].try_into().unwrap_or([0u8; 32]);
                            let launcher_ok = bip340_verify(&fi.launcher_sig, &launcher_msg, &launcher_x);
                            if !launcher_ok {
                                continue;
                            }
                            // Pre-validate the campaign window BEFORE inserting the treasury so a rejected
                            // schedule skips the WHOLE init (treasury + reward-state commit atomically).
                            // Otherwise fold_farm_init_rewards would reject end<=start AFTER fold_farm_init
                            // committed the treasury — stranding a funded farm with no reward state, and the
                            // farm_id un-retryable (fold_farm_init rejects the duplicate). Every reflection
                            // farm is a fixed C0-backed treasury, so the window must be finite, fully-backed
                            // and width-capped.
                            let window_ok = {
                                let rate = fi.reward_per_block;
                                let (s, e) = (fi.start_height as u64, fi.end_height as u64);
                                if e == 0 || e <= s {
                                    false
                                } else {
                                    let w = e - s;
                                    match rate.checked_mul(w) {
                                        Some(rw) => {
                                            rate <= cxfer_core::FARM_RATE_MAX
                                                && w <= cxfer_core::FARM_WINDOW_MAX
                                                && (rw as u128) < cxfer_core::FARM_RATE_WINDOW_MAX
                                                && rw <= fi.reward_total
                                        }
                                        None => false,
                                    }
                                }
                            };
                            // inputs_c0_backed: the launcher's funding input is a detected live (real) spend.
                            // fold_farm_init returns Ok(true) when the treasury registered, Ok(false) when the
                            // funding was CONSERVED via the founder-refund (a duplicate/expired init that lost
                            // its farm_id — the nullified treasury note is returned, no schedule registered),
                            // and Err only when the funding itself is unproven (skip strands nothing).
                            if launcher_ok && window_ok {
                                match state.fold_farm_init(
                                    &farm_id,
                                    &fi.reward_asset,
                                    fi.reward_total,
                                    (s.prev_txid, s.prev_vout),
                                    &c_in,
                                    &fi.c_change_or_sentinel,
                                    &fi.kernel_sig,
                                    true,
                                    fi.refund_expiry,
                                    &fi.refund_blinding,
                                    &fi.refund_dest_xonly,
                                    &refund_outpoint,
                                    &refund_path,
                                ) {
                                    // Farm (SPEC-CONTROLLER-VAULT-AMENDMENT §8.4): register the reward-per-share
                                    // accumulator with the envelope's `reward_per_block` rate — the harvest bounds
                                    // the reward against this rps. The window is pre-validated, so this can't fail
                                    // on it after the treasury committed (a clean all-or-nothing).
                                    Ok(true) => {
                                        let _ = state.fold_farm_init_rewards(&farm_id, fi.reward_per_block, &fi.launcher_pubkey, &fi.pool_id, fi.start_height as u64, fi.end_height as u64, fi.reward_total);
                                    }
                                    // Refunded (lost the farm_id / expired) — no schedule to register. Or the
                                    // funding was unproven — nothing was funded here to strand.
                                    Ok(false) | Err(_) => {}
                                }
                            }
                            break;
                        }
                    }
                }
            }

            // Track B: a T_LP_BOND (0x35) locks LP-share notes into a farm position. The trustless receipt
            // model (SPEC-CONTROLLER-VAULT-AMENDMENT §4): accrue the farm, add `bond_amount` to `total_shares`,
            // append the RECEIPT note (the stable position id `(shares, owner, nonce)`), and STAMP
            // `farm_entries[leaf] = live rps` — computed in-fold (the envelope's `entry_acc_per_share` is
            // IGNORED), so a bond can join mid-campaign without drifting and can never be backdated. Only the
            // receipt append path is witnessed (owner/nonce ride the public envelope). The farm must be
            // registered (FARM_INIT). `bond_amount` is bound to the spent LP-share value by the bond's
            // homomorphic kernel (`lp_bond_kernel_verify` below; the confidential spends carry no plaintext
            // value).
            if let Some((farm_id, bonder_pubkey, bond_amount, entry_acc, view_h, owner, nonce, kernel_sig, bonder_sig, refund_expiry, refund_dest_xonly, refund_blinding)) =
                env.as_ref().and_then(|e| bitcoin::parse_lp_bond_fields_full(e))
            {
                // BONDER AUTHORIZATION: the conservation kernel proves the LP shares were funded but
                // does NOT bind who owns the resulting receipt (owner/nonce ride the public envelope). The
                // bonder's BIP-340 signature over lp_bond_msg binds farm, bonder, amount, entry, view height,
                // AND the receipt owner_commit + nonce — so the receipt's ownership is fixed by the same
                // signature that authorizes the bond. A failed check is deterministic from the confirmed tx
                // → skip (never abort/halt).
                // The funding outpoints (the bonder's spent lp_asset notes) are taken in the SAME order the
                // bond's conservation kernel commits them, so the funding_hash bound into bonder_msg ties the
                // authorization to these exact inputs — the signature is valid only for this funding. The
                // lp_asset is the registered farm's; an unknown farm leaves the funding set empty (the bond
                // can't fold anyway).
                let lp_ops: Vec<([u8; 32], u32)> = state
                    .farm_rewards
                    .get(&farm_id)
                    .map(|st| {
                        spends
                            .iter()
                            .filter(|s| s.asset == st.lp_asset)
                            .map(|s| (s.prev_txid, s.prev_vout))
                            .collect()
                    })
                    .unwrap_or_default();
                let bond_funding_hash = bitcoin::amm_funding_hash(&lp_ops, &kernel_sig);
                let bonder_msg = bitcoin::lp_bond_msg(&farm_id, &bonder_pubkey, bond_amount, entry_acc, view_h, &owner, &nonce, &bond_funding_hash, refund_expiry, &refund_dest_xonly, &refund_blinding);
                let bonder_x: [u8; 32] = bonder_pubkey[1..33].try_into().unwrap_or([0u8; 32]);
                let bonder_ok = bip340_verify(&bonder_sig, &bonder_msg, &bonder_x);
                // owner + nonce ride the PUBLIC envelope (blinded pubkey+b·G, fresh b ⇒ unlinkable) so ANY prover
                // folds the bond trustlessly; only the receipt's append path is a per-prover witness.
                let receipt_path = r_path(); // append-path witness for the receipt leaf at note_count
                // Bind `bond_amount` to REAL spent LP-share notes of the farm's lp_asset: an unbacked bond must
                // NOT credit shares (which would over-claim at harvest and drain the C0-backed treasury). Collect
                // the detected spends of the farm's lp_asset and verify Σ(their commitments) == bond_amount·H
                // (`lp_bond_kernel_verify`, the kernel_sig riding the 0x35 envelope). Fold the receipt only if it
                // binds — skip (no shares) on unknown farm / non-curve commitment / bad kernel, like the siblings.
                let bond_backed = state
                    .farm_rewards
                    .get(&farm_id)
                    .map(|st| {
                        let lp_ins: Vec<_> =
                            spends.iter().filter(|s| s.asset == st.lp_asset).collect();
                        let ops: Vec<([u8; 32], u32)> =
                            lp_ins.iter().map(|s| (s.prev_txid, s.prev_vout)).collect();
                        match lp_ins
                            .iter()
                            .map(|s| from_affine_xy(&s.cx, &s.cy))
                            .collect::<Option<Vec<Point>>>()
                        {
                            Some(pts) => cxfer_core::lp_bond_kernel_verify(
                                &farm_id, &st.lp_asset, bond_amount, &ops, &pts, &kernel_sig,
                            ),
                            None => false,
                        }
                    })
                    .unwrap_or(false);
                if bond_backed && bonder_ok {
                    // A post-kernel loss (stale-nonce receipt leaf / accounting overflow) refunds `bond_amount`
                    // of lp_asset to the bound dest inside fold_lp_bond, reusing receipt_path — never a silent
                    // skip that would strand the already-nullified bonded notes.
                    let refund_vout =
                        cxfer_core::canonical_amm_output_vout(0x35, 0).expect("lp_bond refund vout");
                    let refund_outpoint = outpoint_key(&txid, refund_vout);
                    let _ = state.fold_lp_bond(
                        &farm_id, bond_amount, &owner, &nonce, &receipt_path,
                        &refund_blinding, &refund_dest_xonly, &refund_outpoint,
                    );
                }
            }

            // Track B: a T_LP_HARVEST (0x3B) claims a farmer's accrued reward, keeping the principal staked.
            // SPEC-CONTROLLER-VAULT-AMENDMENT §4: `fold_lp_harvest` proves the bond's RECEIPT note is in the note
            // tree, bounds `reward ≤ shares·(rps − entry_rps[leaf])` against the reflection's live `rps` (the
            // guest's own accumulator, not the envelope's claimed `exit_acc_per_share`) and the position's
            // stamped entry, then RE-STAMPS it (which is what makes a replay pay 0). Then `fold_harvest` materializes the reward note (vout[1])
            // from the PUBLIC `(reward_amount, reward_r)` and debits the C0-backed treasury (the no-inflation
            // backstop). The accrual fairness is proof-bound.
            if let Some((farm_id, reward_amount, reward_r, owner, old_nonce, _new_nonce, shares, _rps_entry, owner_sig)) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_lp_harvest_envelope(e))
            {
                // The receipt's (owner, nonce, shares) ride the PUBLIC envelope so ANY prover reconstructs it;
                // the CLAIM is gated by owner_sig (BIP-340 over the reward output, verified in
                // fold_lp_harvest). Only the membership witness below is per-prover. The envelope's
                // `new_nonce`/`rps_entry` fields are vestigial under the stamp model (the position id is
                // stable and the checkpoint lives in `farm_entries`); the wire layout is unchanged so existing
                // builders/indexers keep parsing, but the guest IGNORES them — a witnessed checkpoint is
                // exactly what the stamp model removes.
                let reward_outpoint = outpoint_key(&txid, 1);
                // The reward note's DESTINATION (vout[1] scriptPubKey of THIS reveal tx) — the owner sig binds
                // it so the public envelope can't be replayed into an attacker's vout[1] (parsed from the tx,
                // not the witness stream, so it doesn't affect io alignment).
                let dest_spk = bitcoin::output_scriptpubkey(tx, 1);
                let old_index: u64 = io::read();
                let old_path = r_path(); // receipt membership path against pool_root
                // The reward materialization (`fold_harvest`: mint vout[1] + debit the C0-backed treasury)
                // is AUTHORIZED by `fold_lp_harvest` (receipt membership + `reward ≤ shares·(rps−entry_rps)`
                // + receipt nullify/advance). Gate on it: an unauthorized or over-claimed harvest auth-fails
                // (atomically, no state mutation) and MUST NOT mint — else anyone drains the treasury with a
                // bogus receipt. `reward_path` is always consumed to keep the witness stream aligned.
                // ATOMIC harvest: the entry re-stamp (fold_lp_harvest) and the reward note + treasury debit
                // (fold_harvest) must land together. fold_lp_harvest touches only the farm_rewards entry
                // and the position's `farm_entries` stamp (the receipt is neither nullified nor re-minted, so
                // the note tree and spent set are untouched); fold_harvest is itself all-or-nothing. Snapshot
                // those two, and if the reward can't be onboarded, REVERT the re-stamp — otherwise a bad reward
                // path would burn the position's accrual window without paying it.
                let snap = (state.farm_rewards.get(&farm_id), state.farm_entries.clone());
                let harvest_authorized = state
                    .fold_lp_harvest(
                        &farm_id,
                        shares,
                        &owner,
                        &old_nonce,
                        reward_amount,
                        old_index,
                        &old_path,
                        &reward_r,
                        &dest_spk,
                        &owner_sig,
                    )
                    .is_ok();
                let reward_path = r_path(); // the reward note's append path (vout[1])
                if harvest_authorized
                    && state
                        .fold_harvest(&farm_id, reward_amount, &reward_r, &reward_outpoint, &reward_path, &dest_spk)
                        .is_err()
                {
                    if let Some(e) = snap.0 {
                        state.farm_rewards.update(&farm_id, e);
                    }
                    state.farm_entries = snap.1;
                }
            }

            // Track B: a T_FARM_REFUND (0x3E) — the farm LAUNCHER reclaims unspent treasury. The draw onboards a
            // public-r note + debits the treasury (≤ reserve ⇒ no inflation), but it MUST be launcher-authorized
            // in-guest — else a permissionless prover drains any farm's treasury into an attacker-claimable note.
            // `fold_farm_refund` binds the envelope's launcher_pubkey to the one committed in farm_id (stored at
            // FARM_INIT) + verifies the launcher's BIP-340 signature over (farm, amount, r, view_height).
            if let Some((farm_id, launcher_pubkey, refund_amount, refund_view_height, refund_r, launcher_sig)) =
                env.as_ref().and_then(|e| bitcoin::parse_farm_refund_envelope_full(e))
            {
                let refund_path = r_path(); // witnessed per 0x3E (the refund note's append path; vout[1])
                let refund_dest_spk = bitcoin::output_scriptpubkey(tx, 1);
                let _ = state.fold_farm_refund(
                    &farm_id,
                    refund_amount,
                    &refund_r,
                    refund_view_height,
                    &outpoint_key(&txid, 1),
                    &refund_path,
                    &launcher_pubkey,
                    &launcher_sig,
                    &refund_dest_spk,
                );
            }

            // Track B: a T_LP_UNBOND (0x36) closes a farm position. TRUSTLESS (SPEC-CONTROLLER-VAULT-AMENDMENT
            // §4): `fold_lp_unbond` proves the bond's RECEIPT note is in the note tree, nullifies it, drops
            // `shares` from `total_shares`, AND re-mints the bonded LP-shares as a live lp_asset note
            // — a complete trustless exit. The receipt `(owner, nonce, shares)` +
            // `lp_return_r` ride the PUBLIC envelope; only the tree-position witnesses (receipt membership +
            // nullifier IMT insert + the lp-return note's append path) are per-prover.
            if let Some((farm_id, owner, nonce, shares, _rps_entry, lp_return_r, owner_sig)) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_lp_unbond_fields(e))
            {
                let lp_return_outpoint = outpoint_key(&txid, 1);
                let old_index: u64 = io::read();
                let old_path = r_path(); // receipt membership path against pool_root
                let (lv, ln, li, lp, snp) = read_spent_insert(); // receipt nullifier IMT insert
                let lp_return_path = r_path(); // the lp-share return note's append path (vout[1])
                let lp_return_dest_spk = bitcoin::output_scriptpubkey(tx, 1);
                // owner_sig (BIP-340 over the lp-return output) gates the spend — see fold_lp_unbond.
                let _ = state.fold_lp_unbond(
                    &farm_id, shares, &owner, &nonce, old_index, &old_path, &lv, &ln,
                    li, &lp, &snp, &lp_return_r, &lp_return_outpoint, &lp_return_path,
                    &lp_return_dest_spk, &owner_sig,
                );
            }

            // Track B: a T_PROTOCOL_FEE_CLAIM (0x31) — the pool's fee recipient claims the CREATOR-earned
            // protocol-fee LP-share skim as a real, bridgeable note. fold_protocol_fee_claim crystallizes the
            // swap-driven accrual, requires claim == accrued (exact), and onboards the claim note. T_PROTOCOL_
            // FEE_CLAIM (0x31) carries its envelope in the Taproot WITNESS — NO OP_RETURN at vout 0 — so the
            // single claim note is at vout 0 (the authoritative getParentEnvelopeData arm rejects vout != 0).
            // Keying it at vout 1 would drop it from the live set, so a later real spend at (txid,0) would go
            // undetected → cross-lane double-spend.
            if let Some((cl_pool_id, cl_claimer, cl_fee_bps, cl_amount, cl_c_secp, cl_blinding, cl_sig)) = env
                .as_ref()
                .and_then(|e| bitcoin::parse_protocol_fee_claim_envelope(e))
            {
                let claim_path = r_path(); // witnessed per 0x31 (the claim note's append path; vout 0)
                // The claim note is at vout 0; bind its scriptPubKey into the recipient sig so the public
                // envelope can't be replayed into a front-runner's own vout 0 (parsed from the confirmed tx).
                let claim_dest_spk = bitcoin::output_scriptpubkey(tx, 0);
                let _ = state.fold_protocol_fee_claim(
                    &cl_pool_id,
                    &cl_claimer,
                    cl_fee_bps,
                    cl_amount,
                    &cl_c_secp,
                    &cl_blinding,
                    &cl_sig,
                    &claim_dest_spk,
                    &outpoint_key(
                        &txid,
                        cxfer_core::canonical_amm_output_vout(0x31, 0).expect("fee-claim note vout"),
                    ),
                    &claim_path,
                );
            }
        }
    }

    // PENDING BURN-DEPOSIT COMPLETIONS. A deposit recorded as pending when its burn was scanned folds here once
    // a prover supplies its provenance, over a header chain ending at this batch's anchor. Membership in the
    // pending set proves the burn was scanned as a deposit with exactly these envelope fields; the burnId in
    // `burn_root` is the replay gate, so completing twice records nothing twice. A completion must verify:
    // it is an optional prover choice, so an unverifiable one is a bad proof, not a skip.
    let n_deposit_completions: u32 = io::read();
    for _ in 0..n_deposit_completions {
        let burned_txid = r32();
        let burned_vout: u32 = io::read();
        let b_asset = r32();
        let env_nu = r32();
        let env_dest = r32();
        let env_target = r32();
        let pending_next = r32();
        let pending_index: u64 = io::read();
        let pending_path = r_path();
        let w = read_deposit_witness();
        assert!(
            utxo_membership(
                &state.pending_deposit_root,
                &outpoint_key(&burned_txid, burned_vout),
                &pending_next,
                &pending_deposit_value(&b_asset, &env_nu, &env_dest, &env_target),
                pending_index,
                &pending_path,
            ),
            "pending burn-deposit completion: not a pending deposit"
        );
        let outcome = fold_burn_deposit(
            &mut state,
            &mut attested_metas,
            &prev_hash,
            &b_asset,
            &env_nu,
            &env_dest,
            &env_target,
            &burned_txid,
            burned_vout,
            &w,
        );
        assert!(
            !matches!(outcome, DepositOutcome::Unverified),
            "pending burn-deposit completion: provenance does not verify"
        );
    }

    // Bound EVERY effect surfaced to the contract this cycle so a junk-flooded block can't push attest over
    // the Ethereum gas limit and halt the pipeline — terminals (lock spends/redemptions) included, since a
    // consensus-valid Bitcoin block can retire thousands of tracked locks in one go. Surface at most the caps
    // below inline and commit the remainder as BOUNDED CHUNKS: the deferred leaves are split into groups of
    // OVERFLOW_CHUNK, each group hashed into its own running-keccak root, and the roots surfaced as a list the
    // contract queues independently. Every drain is therefore a fixed-size transaction — a single unbounded
    // bundle could exceed the block gas limit and be permanently unprocessable, stranding its effects forever.
    //
    // Leaf order is TERMINALS FIRST (spends 0x04, redemptions 0x05, then locks 0x01, metas 0x02, calls 0x03), so
    // draining in chunk order applies every deferred retirement before any deferred registration. Across chunks
    // the contract additionally fails cBTC minting closed while any chunk is still queued.
    const MAX_CBTC_LOCKS_SURFACED: usize = 16;
    const MAX_CBTC_SPENT_SURFACED: usize = 32;
    const MAX_CBTC_REDEEMED_SURFACED: usize = 32;
    const MAX_METAS_SURFACED: usize = 8;
    const MAX_BTC_CALL_PAIRS_SURFACED: usize = 16;
    // Deferred effects per drain transaction. A chunk is at most 8 lock registrations (the heaviest leaf kind
    // that isn't a canonical-ERC20 deploy) or 8 metas; metas dominate at ~1.3M gas each, so the drain caller
    // splits nothing further — the chunk is sized to stay well inside a block for the lock/terminal/call kinds
    // and to keep the meta case a handful of deploys per tx.
    const OVERFLOW_CHUNK: usize = 8;
    let mut overflow_leaves: Vec<[u8; 32]> = Vec::new();
    let mut absorb = |tag: u8, payload: &[u8], leaves: &mut Vec<[u8; 32]>| {
        let mut leaf_in = Vec::with_capacity(1 + payload.len());
        leaf_in.push(tag);
        leaf_in.extend_from_slice(payload);
        leaves.push(cxfer_core::keccak_bytes(&leaf_in));
    };
    for o in cbtc_spent.iter().skip(MAX_CBTC_SPENT_SURFACED) {
        absorb(0x04, o, &mut overflow_leaves);
    }
    for o in cbtc_redeemed.iter().skip(MAX_CBTC_REDEEMED_SURFACED) {
        absorb(0x05, o, &mut overflow_leaves);
    }
    for f in cbtc_folded.iter().skip(MAX_CBTC_LOCKS_SURFACED) {
        let mut p = Vec::with_capacity(72);
        p.extend_from_slice(&f.outpoint);
        p.extend_from_slice(&f.v_btc.to_be_bytes());
        p.extend_from_slice(&f.commitment_hash);
        absorb(0x01, &p, &mut overflow_leaves);
    }
    for m in attested_metas.iter().skip(MAX_METAS_SURFACED) {
        let mut p = Vec::with_capacity(82);
        p.extend_from_slice(&m.assetId[..]);
        p.extend_from_slice(&m.ticker[..]);
        p.push(m.tickerLen);
        p.push(m.decimals);
        p.extend_from_slice(&m.cid[..]);
        absorb(0x02, &p, &mut overflow_leaves);
    }
    let call_pairs = btc_calls_folded.len() / 2;
    for i in MAX_BTC_CALL_PAIRS_SURFACED..call_pairs {
        let mut p = Vec::with_capacity(64);
        p.extend_from_slice(&btc_calls_folded[2 * i]);
        p.extend_from_slice(&btc_calls_folded[2 * i + 1]);
        absorb(0x03, &p, &mut overflow_leaves);
    }
    // One running-keccak root per bounded chunk, in leaf order. The contract derives each chunk's length from
    // the total count (OVERFLOW_CHUNK each, remainder last), so only the roots need surfacing.
    let overflow_count: u64 = overflow_leaves.len() as u64;
    let fold_chunk_roots = |leaves: &[[u8; 32]]| -> Vec<[u8; 32]> {
        leaves
            .chunks(OVERFLOW_CHUNK)
            .map(|chunk| {
                let mut acc = [0u8; 32];
                for leaf in chunk {
                    let mut acc_in = [0u8; 64];
                    acc_in[..32].copy_from_slice(&acc);
                    acc_in[32..].copy_from_slice(leaf);
                    acc = cxfer_core::keccak_bytes(&acc_in);
                }
                acc
            })
            .collect()
    };
    let mut overflow_roots: Vec<[u8; 32]> = fold_chunk_roots(&overflow_leaves);
    // `overflow_roots` is itself surfaced into ConfidentialPool.attest as a plain array — each entry costs
    // its own SSTORE there — so a backlog spanning enough Bitcoin blocks to defer more leaf chunks than
    // MAX_OVERFLOW_ROOTS_SURFACED would reintroduce, one level up, the exact unbounded-attest-cost problem
    // the leaf-level chunking above exists to prevent. So it gets the same treatment, applied to itself:
    // past the cap, fold the roots into higher-level chunks (tag 0x06, a domain disjoint from the leaf tags
    // 0x01-0x05) and surface only those, repeating until what's left fits. `overflow_root_level` says how
    // many times this happened: 1 (the common case) means every surfaced root is a real leaf chunk, drained
    // via ConfidentialPool.drainOverflow; N>1 means every surfaced root is itself a chunk of level-(N-1)
    // roots, drained via drainOverflowRoots, which requeues them one level down. A backlog wide enough to
    // reach a second wrap is not expected in normal operation, but this ELF cannot be patched once deployed,
    // so the bound holds however wide the backlog gets rather than assuming a delayed attester never happens.
    const MAX_OVERFLOW_ROOTS_SURFACED: usize = 64;
    let mut overflow_root_level: u64 = 1;
    while overflow_roots.len() > MAX_OVERFLOW_ROOTS_SURFACED {
        let mut wrapped_leaves: Vec<[u8; 32]> = Vec::new();
        for root in overflow_roots.iter() {
            absorb(0x06, root, &mut wrapped_leaves);
        }
        overflow_roots = fold_chunk_roots(&wrapped_leaves);
        overflow_root_level += 1;
    }
    cbtc_spent.truncate(MAX_CBTC_SPENT_SURFACED);
    cbtc_redeemed.truncate(MAX_CBTC_REDEEMED_SURFACED);
    cbtc_folded.truncate(MAX_CBTC_LOCKS_SURFACED);
    attested_metas.truncate(MAX_METAS_SURFACED);
    btc_calls_folded.truncate(MAX_BTC_CALL_PAIRS_SURFACED * 2);

    let pv = BitcoinReflectionPublicValues {
        priorDigest: prior_digest.into(),
        bitcoinPoolRoot: state.pool_root.into(),
        bitcoinSpentRoot: state.spent_root.into(),
        bitcoinBurnRoot: state.burn_root.into(),
        bitcoinHeight: state.height,
        newDigest: state.digest().into(),
        bitcoinPrevHash: prev_hash.into(),
        bitcoinTipHash: tip_hash.into(),
        ethPoolReflected: eth_pool_word.into(),
        cbtcBackingSats: U256::from(state.cbtc_backing_sats), // reflection-attested cBTC backing
        cbtcLocksFolded: cbtc_folded
            .iter()
            .map(|f| CbtcLockFolded {
                outpoint: f.outpoint.into(),
                vBtc: U256::from(f.v_btc),
                commitment: f.commitment_hash.into(),
            })
            .collect(),
        cbtcLocksSpent: cbtc_spent.iter().map(|o| (*o).into()).collect(),
        cbtcLocksRedeemed: cbtc_redeemed.iter().map(|o| (*o).into()).collect(),
        consumedCount: state.consumed_count, // fast-lane freshness: attest gates this == bitcoinConsumedCount
        crossOutCount: crossout_count, // cross-out freshness: Mode-B attest gates this == ConfidentialPool.crossOutCount
        foldedCrossOutCount: state.folded_crossout_count, // forward-lane freshness: forward attest gates this == crossOutCount
        attestedAssetMetas: attested_metas,
        btcCallsFolded: btc_calls_folded.into_iter().map(Into::into).collect(),
        rebasedFromDigest: rebased_from_digest.into(),
        chainBinding: chain_binding.into(),
        consumedBound: consumed_bound,
        overflowRoots: overflow_roots.into_iter().map(Into::into).collect(),
        overflowCount: overflow_count,
        overflowRootLevel: overflow_root_level,
    };
    io::commit_slice(&BitcoinReflectionPublicValues::abi_encode(&pv));
}
