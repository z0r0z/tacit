//! Phase 7.5 research: the unified V2 transition and its settlement (Phase 7.2 architecture report, F and G).
//!
//! One cycle moves the live reflection `L` to the authenticated candidate tip `T` and the historical pool cursor `P`
//! forward by `k >= 0`, never past `T`, in this order:
//!
//! 1. **Ethereum consumption** (`ScanReflection::fold_consumed`, Mode-B) for every new consume, before any Bitcoin
//!    block, and the folded count must equal the authenticated on-chain count.
//! 2. **Blocks in height order.** Historical-only blocks `[P+1, min(P+k, L)]` go to A2. Each overlapping block
//!    `[L+1, P+k]` is verified, reflected, then scanned by A2 (the approved order: reflection, then A2). Live-only
//!    blocks `[max(L, P+k)+1, T]` are verified and reflected.
//!
//! **Why block-level reflection-then-A2 equals the approved per-transaction order.** The two lanes share one piece of
//! state, the consumed set: A2 inserts a shield's note inputs (`tx.inputs[1..]`, btc-pool-scan `decide_shield`), and the
//! reflection only reads it, in `fold_burn_deposit` (`reflect.rs`), for the burn transaction's first input
//! (`inputs[0]`). Within one transaction those are different inputs. Across transactions `i < j` of one block, the
//! per-transaction order lets the reflection of `j` see A2's insert from `i`, and the block-level order does not; the
//! outcomes differ only if the key A2 inserts for `i` is the key the reflection reads for `j`, which means one outpoint
//! spent by two transactions of the block. Every overlapping block is therefore checked to spend no outpoint twice, and
//! is refused otherwise. Input lists are compared when both lanes' transaction parsers succeed; when only one parses a
//! transaction, its input list is used alone (a one-parser fallback); when neither does, neither lane reads it. Across blocks the order
//! is the same in both. Outpoints spent twice across different blocks are excluded by the canonical-chain assumption
//! every reflection already rests on; this crate does not check them.
//!
//! Rules:
//! - **One consumed accumulator.** A2 borrows the reflection's consumed set for each block and its inserts are
//!   written straight back; the live reflection must leave it untouched.
//! - **Checkpoints end at the previous block.** A checkpoint applied before A2 scans block `h` is verified against
//!   [`Ancestry::roots_through`]`(h - 1)`: no transaction of block `h` or later can be in its evidence, so nothing that
//!   occurs after a dependent shield in `h` is visible to it. The existing verifier authenticates blocks, not a
//!   transaction's position inside one, so this conservative boundary is used instead of a same-block position check.
//!   **Restriction:** a note whose provenance needs a transaction in the same block as the shield that spends it cannot
//!   be credited by a checkpoint before that shield. Under the historical rule such a shield's input is unknown and A2
//!   halts (fail closed); under the successor rule it is refused. Its checkpoint remains usable for later blocks. A
//!   trailing checkpoint (no block after it) is refused.
//! - **Unresolved aggregates halt.** A2 runs with [`AggregatePolicy::HaltAlways`] at every height.
//! - **Atomic.** The transition is a pure function of the prior state; any error returns nothing.
//!
//! Settlement binds the state's recomputed digest, the prior (or the legacy rebase anchor) and the candidate tip.
//! Recovery is not part of this module and stays disabled.
//!
//! **Research trust model.** Three inputs are caller-supplied stand-ins for production components this crate does not
//! contain, and are named so they cannot pass for authenticated state:
//! - [`LiveReflectionModel`]: the `reflect.rs` per-block fold. The transition verifies bodies, sets heights and checks
//!   the consumed set is untouched; the fold's own correctness is the caller's model.
//! - [`AssumedEthView`]: the Ethereum consumed-set root and count that the contract and the Ethereum reflection would
//!   authenticate. Built only through `AssumedEthView::assume`.
//! - [`AssumedRelayTip`]: the block the relay would authenticate at the candidate tip. Built only through
//!   `AssumedRelayTip::assume`.
//!
//! [`SettledV2`] is the model of what the contract stores after a settlement. Its fields are private and only
//! [`settle_initialization`] and [`settle_cycle`] make one, so a caller cannot hand [`cycle`] an invented prior.

use crate::ancestry::{Ancestry, AncestryError};
use crate::v2::{PendingV2, PersistedV2, PoolStateV2, V2Error, V2State, TAC_ASSET};
use crate::{contract_settle_migration, Context, Hash, PredecessorView};
use btc_pool_fold::{ConfirmedBlocks, PoolVerifier};
use btc_pool_scan::{apply_with_policy, verify_block, AggregatePolicy, Context as ScanContext, Report, ScanBlock, ScanError, Step};
use cxfer_core::ScanReflection;
use provenance_voa::BatchBudget;

/// Provisional research bound on historical blocks per cycle (one `ConfirmedBlocks` window).
pub const MAX_HISTORICAL_BLOCKS: u32 = 65_536;

/// Research model of the live reflection of one verified block: a stand-in for the `reflect.rs` per-block fold, which
/// is guest code outside this crate. Not production logic and not authenticated. The transition sets `scan.height` and
/// checks that the consumed accumulator is left untouched.
pub trait LiveReflectionModel {
    fn reflect_block(&mut self, scan: &mut ScanReflection, height: u32, txs: &[Vec<u8>]) -> Result<(), &'static str>;

    /// The same fold, also given block `height`'s prev field (the hash of block `height - 1`) and its own hash, both
    /// taken from the cycle's verified [`Ancestry`]. A model that binds an external execution to the chain
    /// (`crate::pinned_exec`) overrides this; the default ignores the hashes, so existing models behave as before.
    fn reflect_linked_block(&mut self, scan: &mut ScanReflection, height: u32, _prev_hash: &Hash, _tip_hash: &Hash, txs: &[Vec<u8>]) -> Result<(), &'static str> {
        self.reflect_block(scan, height, txs)
    }
}

/// One Ethereum consume, with the witnesses `ScanReflection::fold_consumed` takes.
#[derive(Clone, Debug)]
pub struct EthConsume {
    pub nu: Hash,
    pub consumed_val: Hash,
    pub btc_spend_root: Hash,
    pub cx: Hash,
    pub cy: Hash,
    pub source_txid: Hash,
    pub source_vout: u32,
    pub set_path: Vec<Hash>,
    pub s_low_value: Hash,
    pub s_low_next: Hash,
    pub s_low_index: u64,
    pub s_low_path: Vec<Hash>,
    pub s_new_path: Vec<Hash>,
    pub o_low_value: Hash,
    pub o_low_next: Hash,
    pub o_low_index: u64,
    pub o_low_path: Vec<Hash>,
    pub o_new_path: Vec<Hash>,
}

/// An **assumed** Ethereum view: the consumed set root the folds are proven against and the on-chain consume count every
/// cycle must reach. In production the contract and the Ethereum reflection authenticate these; here the caller asserts
/// them, which the constructor's name makes explicit. Nothing in this crate authenticates them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AssumedEthView {
    consumed_set_root: Hash,
    consumed_count: u64,
}

impl AssumedEthView {
    pub fn assume(consumed_set_root: Hash, consumed_count: u64) -> Self {
        AssumedEthView { consumed_set_root, consumed_count }
    }
    pub fn consumed_set_root(&self) -> Hash {
        self.consumed_set_root
    }
    pub fn consumed_count(&self) -> u64 {
        self.consumed_count
    }
}

/// A live-only block body.
#[derive(Clone, Debug)]
pub struct LiveBlock {
    pub height: u32,
    pub txs: Vec<Vec<u8>>,
}

pub struct CycleInput<'a> {
    pub eth: AssumedEthView,
    pub consumes: &'a [EthConsume],
    /// A2 steps for the historical prefix `[P+1, P+k]`, checkpoints interleaved; `k` is the number of blocks.
    pub historical: &'a [Step],
    /// Bodies of the live heights that are not historical blocks of this cycle, in height order.
    pub live: &'a [LiveBlock],
    pub verifier: &'a PoolVerifier,
    pub budget: BatchBudget,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TransitionError {
    Ancestry(AncestryError),
    State(V2Error),
    /// The ancestry does not start at the prior's `L`.
    AncestryBase,
    Eth(&'static str),
    EthNotDrained,
    /// `P + k` beyond `T`, `k` above the bound, a historical block below the ancestry, or a trailing checkpoint.
    HistoricalRange,
    /// A2 cannot decide an envelope (an unresolved aggregate or an unknown input under the historical rule).
    HistoricalHalt { height: u32, reason: &'static str },
    /// A witness, block or checkpoint that does not verify.
    Pool(&'static str),
    /// The live bodies are not exactly the live-only heights.
    LiveBlocks,
    /// An overlapping block spends one outpoint twice.
    DuplicateSpend(u32),
    /// The two lanes' transaction parsers disagree on a transaction's inputs.
    InputParse(u32),
    LiveBody(u32),
    Live(u32, &'static str),
    LiveTouchedConsumed(u32),
    /// The prior state is not the trusted one.
    Prior(V2Error),
    PriorContext,
    PriorTip,
}

fn pool_err(e: ScanError) -> TransitionError {
    match e {
        ScanError::Invalid(r) => TransitionError::Pool(r),
        ScanError::Halt { height, reason, .. } => TransitionError::HistoricalHalt { height, reason },
    }
}

fn blocks(anc: &Ancestry, from: u32, to: u32) -> Result<ConfirmedBlocks, TransitionError> {
    let hs = anc.headers(from, to).ok_or(TransitionError::HistoricalRange)?;
    let anchor = anc.header_hash_at(to).ok_or(TransitionError::HistoricalRange)?;
    ConfirmedBlocks::from_header_chain(&hs, &anchor, from).ok_or(TransitionError::HistoricalRange)
}

/// No outpoint is spent twice in the block (the condition under which block-level and per-transaction lane order agree).
fn no_outpoint_spent_twice(height: u32, txs: &[Vec<u8>]) -> Result<(), TransitionError> {
    let mut seen = std::collections::BTreeSet::new();
    for raw in txs.iter().skip(1) {
        let a: Option<Vec<(Hash, u32)>> = btc_pool_fold::envelope::parse_tx(raw).map(|t| t.inputs.iter().map(|(id, v, _)| (*id, *v)).collect());
        let b = cxfer_core::bitcoin::extract_inputs(raw);
        let ins = match (a, b) {
            (Some(a), Some(b)) if a != b => return Err(TransitionError::InputParse(height)),
            (Some(a), _) => a,
            (None, Some(b)) => b,
            (None, None) => continue, // neither lane can read this transaction
        };
        for (id, v) in ins {
            if !seen.insert(cxfer_core::outpoint_key(&id, v)) {
                return Err(TransitionError::DuplicateSpend(height));
            }
        }
    }
    Ok(())
}

fn reflect(r: &mut dyn LiveReflectionModel, anc: &Ancestry, scan: &mut ScanReflection, height: u32, txs: &[Vec<u8>]) -> Result<(), TransitionError> {
    let before = (scan.consumed_outpoints_root, scan.consumed_outpoints_count, scan.consumed_count);
    // The guest's `bitcoinPrevHash` is the block's own prev field and `bitcoinTipHash` its double SHA-256; both come
    // from the verified, linked ancestry here, never from the reflection model.
    let header = anc.headers(height, height).and_then(|v| v.first().copied()).ok_or(TransitionError::LiveBody(height))?;
    let prev: Hash = header[4..36].try_into().map_err(|_| TransitionError::LiveBody(height))?;
    let tip = anc.header_hash_at(height).ok_or(TransitionError::LiveBody(height))?;
    r.reflect_linked_block(scan, height, &prev, &tip, txs).map_err(|e| TransitionError::Live(height, e))?;
    if (scan.consumed_outpoints_root, scan.consumed_outpoints_count, scan.consumed_count) != before {
        return Err(TransitionError::LiveTouchedConsumed(height));
    }
    scan.height = height as u64;
    Ok(())
}

/// The cycle body. `prior` must already be authenticated (a pending initialization's state, or a resumed state).
fn run(prior: &V2State, anc: &Ancestry, input: &CycleInput, reflector: &mut dyn LiveReflectionModel) -> Result<(V2State, Report), TransitionError> {
    let l = u32::try_from(prior.live_height()).map_err(|_| TransitionError::AncestryBase)?;
    if anc.live_height() != l {
        return Err(TransitionError::AncestryBase);
    }
    let (t, p) = (anc.tip_height(), prior.processed());
    let mut scan = prior.scan().clone();

    // 1. Ethereum consumption, before any Bitcoin block.
    for c in input.consumes {
        scan.fold_consumed(
            &c.nu, &c.consumed_val, &c.btc_spend_root, &c.cx, &c.cy, &c.source_txid, c.source_vout, &prior.context().chain_binding, &c.set_path,
            &input.eth.consumed_set_root(), &c.s_low_value, &c.s_low_next, c.s_low_index, &c.s_low_path, &c.s_new_path, &c.o_low_value, &c.o_low_next,
            c.o_low_index, &c.o_low_path, &c.o_new_path,
        )
        .map_err(TransitionError::Eth)?;
    }
    if scan.consumed_count != input.eth.consumed_count() {
        return Err(TransitionError::EthNotDrained);
    }

    // 2. The historical prefix and the live range it leaves.
    let k = u32::try_from(input.historical.iter().filter(|s| matches!(s, Step::Block(_) | Step::OrderedBlock { .. })).count()).map_err(|_| TransitionError::HistoricalRange)?;
    if k > MAX_HISTORICAL_BLOCKS || matches!(input.historical.last(), Some(Step::Checkpoint { .. } | Step::Issuance(_))) {
        return Err(TransitionError::HistoricalRange);
    }
    if k == 0 && !input.historical.is_empty() {
        return Err(TransitionError::HistoricalRange);
    }
    let hi = p.checked_add(k).ok_or(TransitionError::HistoricalRange)?;
    if hi > t || (k > 0 && p.checked_add(1).ok_or(TransitionError::HistoricalRange)? < anc.low()) {
        return Err(TransitionError::HistoricalRange);
    }
    let live_from = l.max(hi).checked_add(1).ok_or(TransitionError::HistoricalRange)?;
    let want: Vec<u32> = (live_from..=t).collect();
    if input.live.len() != want.len() || input.live.iter().zip(&want).any(|(b, h)| b.height != *h) {
        return Err(TransitionError::LiveBlocks);
    }
    let sizes: Vec<usize> = input.historical.iter().filter_map(|s| match s {
        Step::Checkpoint { cp, .. } => Some(cp.prov.len()),
        Step::Issuance(_) => Some(0),
        Step::OrderedBlock { producer, .. } => Some(producer.cp.prov.len()),
        Step::Block(_) => None,
    }).collect();
    provenance_voa::check_budget(&sizes, &input.budget).map_err(TransitionError::Pool)?;

    // 3. Historical and overlapping blocks through A2, one step at a time with height-scoped checkpoint roots.
    let mut report = Report::default();
    let mut a2 = prior.pool().lend(scan.consumed_outpoints_root, scan.consumed_outpoints_count).map_err(TransitionError::State)?;
    if k > 0 {
        let hist_blocks = blocks(anc, p + 1, hi)?;
        let base = prior.base().base_leaves();
        let one = BatchBudget { max_hops: input.budget.max_hops, max_checkpoints: 1 };
        for step in input.historical {
            let next_block = a2.next_height;
            // Checkpoints see the linked chain only up to the block before the next one A2 scans. A block step reads no
            // provenance roots, so it gets its own header alone.
            let roots = match step {
                Step::Checkpoint { .. } | Step::Issuance(_) => {
                    let through = next_block.checked_sub(1).ok_or(TransitionError::HistoricalRange)?;
                    anc.roots_through(through).map_err(TransitionError::Ancestry)?
                }
                Step::Block(_) | Step::OrderedBlock { .. } => {
                    let h = anc.headers(next_block, next_block).ok_or(TransitionError::HistoricalRange)?;
                    let a = anc.header_hash_at(next_block).ok_or(TransitionError::HistoricalRange)?;
                    provenance_voa::ConfirmedRoots::from_header_chain(&h, &a).ok_or(TransitionError::HistoricalRange)?
                }
            };
            let ctx = ScanContext { blocks: &hist_blocks, verifier: input.verifier, checkpoint_asset: prior.base().asset(), base, roots: &roots, budget: one };
            // An overlapping block: verified, checked for a doubly spent outpoint, reflected, then scanned by A2.
            let block = match step {
                Step::Block(b) | Step::OrderedBlock { block: b, .. } => Some(b),
                Step::Checkpoint { .. } | Step::Issuance(_) => None,
            };
            if let Some(b) = block {
                if b.height > l {
                    verify_block(&hist_blocks, b).map_err(|_| TransitionError::LiveBody(b.height))?;
                    no_outpoint_spent_twice(b.height, &b.txs)?;
                    reflect(reflector, anc, &mut scan, b.height, &b.txs)?;
                }
            }
            a2.consumed_root = scan.consumed_outpoints_root;
            a2.consumed_slots = scan.consumed_outpoints_count;
            let r = apply_with_policy(&mut a2, &ctx, std::slice::from_ref(step), AggregatePolicy::HaltAlways).map_err(pool_err)?;
            scan.consumed_outpoints_root = a2.consumed_root;
            scan.consumed_outpoints_count = a2.consumed_slots;
            report.blocks += r.blocks;
            report.checkpoints += r.checkpoints;
            report.decisions.extend(r.decisions);
            report.credited_exits += r.credited_exits;
            report.unbacked_exits += r.unbacked_exits;
        }
        if a2.next_height != hi + 1 {
            return Err(TransitionError::HistoricalRange);
        }
    }

    // 4. Live-only blocks: verified once here, then reflected.
    if !input.live.is_empty() {
        let live_blocks = blocks(anc, live_from, t)?;
        for b in input.live {
            let sb = ScanBlock { height: b.height, txs: b.txs.clone(), witnesses: vec![] };
            verify_block(&live_blocks, &sb).map_err(|_| TransitionError::LiveBody(b.height))?;
            reflect(reflector, anc, &mut scan, b.height, &b.txs)?;
        }
    }
    if scan.height != t as u64 {
        return Err(TransitionError::LiveBlocks);
    }

    // 5. The new state: one consumed accumulator (the reflection's), P' = P + k, recovery marker at level.
    let mut pool = PoolStateV2::from_scan_state(&a2, &scan).map_err(TransitionError::State)?;
    pool.recovery_height = if pool.processed == t { Some(t) } else { prior.pool().recovery_height };
    let next = V2State::new(prior.context(), scan, pool, prior.base().clone()).map_err(TransitionError::State)?;
    Ok((next, report))
}

// ───────────────────────────── settlement ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Prior {
    /// First cycle after a legacy handoff: bound to the predecessor through the rebase anchor.
    Migration { rebased_from_digest: Hash },
    Cycle { prior_digest: Hash },
}

/// A completed cycle, ready for the contract. Only [`complete_initialization`] and [`cycle`] make one; its fields are
/// private, and its digest is always recomputed from its state.
pub struct V2Settlement {
    state: V2State,
    prior: Prior,
    prev_live: Hash,
    tip_height: u32,
    tip_hash: Hash,
}

/// What the guest publishes (for inspection; the contract-side checks take the settlement itself).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct PublicValues {
    pub migration: bool,
    /// The rebase anchor on a migration, else the prior digest.
    pub prior: Hash,
    pub new_digest: Hash,
    pub prev_hash: Hash,
    pub tip_hash: Hash,
    pub tip_height: u32,
    pub context: Context,
}

impl V2Settlement {
    pub fn state(&self) -> &V2State {
        &self.state
    }
    pub fn public_values(&self) -> PublicValues {
        let (migration, prior) = match self.prior {
            Prior::Migration { rebased_from_digest } => (true, rebased_from_digest),
            Prior::Cycle { prior_digest } => (false, prior_digest),
        };
        PublicValues { migration, prior, new_digest: self.state.digest(), prev_hash: self.prev_live, tip_hash: self.tip_hash, tip_height: self.tip_height, context: self.state.context() }
    }
}

/// An **assumed** relay tip: the block the relay would authenticate at the candidate tip's height. The relay is outside
/// this crate; the caller asserts the value, which the constructor's name makes explicit.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AssumedRelayTip {
    height: u32,
    hash: Hash,
}

impl AssumedRelayTip {
    pub fn assume(height: u32, hash: Hash) -> Self {
        AssumedRelayTip { height, hash }
    }
}

/// The model of what the contract stores after a settlement. Private fields; made only by [`settle_initialization`] and
/// [`settle_cycle`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SettledV2 {
    digest: Hash,
    tip_height: u32,
    tip_hash: Hash,
    context: Context,
}

impl SettledV2 {
    pub fn digest(&self) -> Hash {
        self.digest
    }
    pub fn tip_height(&self) -> u32 {
        self.tip_height
    }
    pub fn tip_hash(&self) -> Hash {
        self.tip_hash
    }
    pub fn context(&self) -> Context {
        self.context
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SettleError {
    /// A migration settled as a cycle, or the reverse.
    Kind,
    Legacy(crate::Error),
    /// The cycle's prior is not the contract's current digest.
    StaleAnchor,
    PrevTip,
    Context,
    /// The candidate tip is not the assumed relay tip.
    RelayTipMismatch,
}

fn check_tip(s: &V2Settlement, relay: &AssumedRelayTip) -> Result<(), SettleError> {
    if relay.height != s.tip_height || relay.hash != s.tip_hash {
        return Err(SettleError::RelayTipMismatch);
    }
    Ok(())
}

/// Runs the pending initialization's first cycle over the ancestry it was initialized with.
pub fn complete_initialization(pending: PendingV2, input: &CycleInput, reflector: &mut dyn LiveReflectionModel) -> Result<(V2Settlement, Report), TransitionError> {
    let (state, rebased_from_digest, continues_from, anc) = pending.into_parts();
    let (next, report) = run(&state, &anc, input, reflector)?;
    let s = V2Settlement { state: next, prior: Prior::Migration { rebased_from_digest }, prev_live: continues_from, tip_height: anc.tip_height(), tip_hash: anc.tip_hash() };
    Ok((s, report))
}

/// One ordinary cycle from a trusted prior: the state must resume against the trusted digest and context, its `L`
/// must be the trusted tip's height, and the ancestry must pass through the trusted tip's hash.
pub fn cycle(prior: &V2State, trusted: &SettledV2, segments: &[&[&[u8]]], live_count: u32, input: &CycleInput, reflector: &mut dyn LiveReflectionModel) -> Result<(V2Settlement, Report), TransitionError> {
    prior.resume(&trusted.digest).map_err(TransitionError::Prior)?;
    if prior.context() != trusted.context {
        return Err(TransitionError::PriorContext);
    }
    if prior.live_height() != trusted.tip_height as u64 {
        return Err(TransitionError::PriorTip);
    }
    let anc = Ancestry::verify(segments, prior.live_height(), live_count, &trusted.tip_hash).map_err(TransitionError::Ancestry)?;
    let (next, report) = run(prior, &anc, input, reflector)?;
    let s = V2Settlement { state: next, prior: Prior::Cycle { prior_digest: trusted.digest }, prev_live: anc.prev_live(), tip_height: anc.tip_height(), tip_hash: anc.tip_hash() };
    Ok((s, report))
}

/// The contract side of the migration cycle: the legacy anchor must match the predecessor (handoff record first, then
/// live), the chain must continue that predecessor tip, and the candidate tip must equal the assumed relay tip. The
/// trusted digest is recomputed from the post-transition state.
pub fn settle_initialization(view: &PredecessorView, s: &V2Settlement, relay: &AssumedRelayTip) -> Result<SettledV2, SettleError> {
    let Prior::Migration { rebased_from_digest } = s.prior else { return Err(SettleError::Kind) };
    let tip = contract_settle_migration(view, &rebased_from_digest).map_err(SettleError::Legacy)?;
    if tip != s.prev_live {
        return Err(SettleError::PrevTip);
    }
    check_tip(s, relay)?;
    Ok(SettledV2 { digest: s.state.digest(), tip_height: s.tip_height, tip_hash: s.tip_hash, context: s.state.context() })
}

/// The contract side of an ordinary cycle.
pub fn settle_cycle(trusted: &SettledV2, s: &V2Settlement, relay: &AssumedRelayTip) -> Result<SettledV2, SettleError> {
    let Prior::Cycle { prior_digest } = s.prior else { return Err(SettleError::Kind) };
    if prior_digest != trusted.digest {
        return Err(SettleError::StaleAnchor);
    }
    if s.prev_live != trusted.tip_hash {
        return Err(SettleError::PrevTip);
    }
    if s.state.context() != trusted.context {
        return Err(SettleError::Context);
    }
    check_tip(s, relay)?;
    Ok(SettledV2 { digest: s.state.digest(), tip_height: s.tip_height, tip_hash: s.tip_hash, context: trusted.context })
}

// ───────────────────────────── persisted-state reconstruction ─────────────────────────────

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReconstructError {
    /// The persisted state's context or `L` is not the settled record's.
    Settled,
    /// The re-authentication chain does not end at the settled tip, or fails its bounds, chains or junctions.
    Ancestry(AncestryError),
    /// The etch does not re-authenticate in that chain (not in it, not the asset's, or a tampered witness).
    Etch(V2Error),
    /// The re-authenticated etch differs from a committed field.
    AssetMismatch,
    TxidMismatch,
    CommitmentMismatch,
    HeightMismatch,
    /// The rebuilt state is invalid, or its digest is not the settled digest.
    State(V2Error),
}

/// Resumes a persisted V2 state across a process boundary without trusting its etch base. The committed fields are
/// plain data; the base is rebuilt only by re-authenticating the etch:
/// 1. a header chain ending exactly at the settled tip (the block the contract settled, [`Ancestry::verify_to_tip`]);
/// 2. `BaseLeaves::from_etch` for the committed asset against that chain, with the height derived from the etch
///    block's header position ([`Ancestry::etch_base`]);
/// 3. the asset, txid, commitment hash and height it yields must each equal the committed field;
/// 4. the rebuilt state must be valid and its digest must equal the settled digest.
///
/// The public path pins the asset to TAC. Re-authentication needs the etch block within the provisional ancestry
/// bounds of the settled tip; beyond them reconstruction fails closed.
pub fn reconstruct(persisted: &PersistedV2, settled: &SettledV2, etch: &provenance_voa::EtchWitness, segments: &[&[&[u8]]]) -> Result<V2State, ReconstructError> {
    if persisted.base.asset != TAC_ASSET {
        return Err(ReconstructError::AssetMismatch);
    }
    reconstruct_any_asset(persisted, settled, etch, segments)
}

/// [`reconstruct`] without the TAC pin, for the synthetic test etch. Private.
pub(crate) fn reconstruct_any_asset(persisted: &PersistedV2, settled: &SettledV2, etch: &provenance_voa::EtchWitness, segments: &[&[&[u8]]]) -> Result<V2State, ReconstructError> {
    if persisted.context != settled.context || persisted.scan.height != settled.tip_height as u64 {
        return Err(ReconstructError::Settled);
    }
    let anc = Ancestry::verify_to_tip(segments, settled.tip_height, &settled.tip_hash).map_err(ReconstructError::Ancestry)?;
    let base = anc.etch_base(&persisted.base.asset, etch).map_err(ReconstructError::Etch)?;
    let (got, want) = (base.committed(), persisted.base);
    if got.asset != want.asset {
        return Err(ReconstructError::AssetMismatch);
    }
    if got.etch_txid != want.etch_txid {
        return Err(ReconstructError::TxidMismatch);
    }
    if got.commitment_hash != want.commitment_hash {
        return Err(ReconstructError::CommitmentMismatch);
    }
    if got.etch_height != want.etch_height {
        return Err(ReconstructError::HeightMismatch);
    }
    let state = V2State::new(persisted.context, persisted.scan.clone(), persisted.pool.clone(), base).map_err(ReconstructError::State)?;
    state.resume(&settled.digest).map_err(ReconstructError::State)?;
    Ok(state)
}

#[cfg(test)]
#[path = "transition_tests.rs"]
mod tests;
