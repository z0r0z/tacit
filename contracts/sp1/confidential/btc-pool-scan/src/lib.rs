//! Track A2 research: the pool fold driven by complete, authenticated blocks (docs/STUCK-TAC-VOA.md, Appendix A).
//!
//! A1 (`btc-pool-fold`) folds the envelopes a prover chooses to show it. Here the scan reads **every** transaction of
//! **every** block from the batch's next height, checks that the transactions are the whole block (txid merkle root,
//! coinbase shape, BIP141 witness commitment, as `reflect.rs` does), and derives each block's pool envelopes itself
//! with the canonical carrier rule (`carrierPoolEnvelopes`). A prover cannot leave an envelope out or put a refused one
//! in its place.
//!
//! Each envelope gets the canonical replay's decision (`acceptShield` / `acceptSpend`), and every decision that depends
//! on state is forced by a witness whose both outcomes are provable: VOA membership (which authenticates the input's
//! asset and commitment) or absence, consumed-set membership or a fresh insert, a nullifier spent or fresh. A witness
//! that does not verify aborts the batch; it never turns into a decision.
//!
//! **Protocol acceptance and backing are separate.** Acceptance keeps the pool's tree, nullifiers and exits in step
//! with the live pool. Backing is per asset: an accepted shield whose input is authenticated but not eligible (a note
//! the fast lane already consumed, or an exit recorded while the asset was unbacked) trips that asset's latch, after
//! which its exits are recorded but never credited to the VOA. The latch moves only on such an authenticated
//! acceptance, so a prover cannot set it.
//!
//! **Fail closed.** A shield input the reflection knows nothing about (absent from the VOA and the unbacked-exit set)
//! makes the shield undecidable under the historical rule (the live pool's resolver may or may not accept it): unless
//! an input-independent check already refuses the shield, the scan halts. A carrier's proofless spends are decided as
//! the replay's `aggregateFor` decides them: refused unless the carrier holds exactly one canonical aggregate whose n
//! and publics fit. Such an aggregate can only be decided by verifying its wrapped proof, which this scan cannot do:
//! the batch halts under the historical rule, and from the successor activation height the aggregate and its spends
//! are refused (a synchronized rule the successor pool must also apply).
//!
//! **Successor rule.** From the activation height committed in the state ([`ScanState::activation`]), shield acceptance
//! is reflection eligibility: every input must be a VOA note of the shield's asset that is fresh in the consumed set
//! shared with the fast lane. An unknown input, an unbacked exit and a note the fast lane already consumed are refused,
//! so no shield can be undecidable and none can trip a latch. Below that height the historical rule is unchanged.

use btc_pool_fold::envelope::{input_envelope, parse_shield, parse_spend, parse_tx, PoolNote, Shield, Spend, Tx, T_BTC_AGG, T_BTC_SHIELD, T_BTC_SPEND};
use btc_pool_fold::fold::{envelope_publics, ANCHOR_WINDOW, MAX_ROOT_RECORDS, SHIELD_KERNEL_DOMAIN};
use btc_pool_fold::tree::{Frontier, DEPTH};
use btc_pool_fold::{ConfirmedBlocks, ImtInsert, PoolVerifier};
use btc_pool_zk_core::boundary;
use cxfer_core::bitcoin;
use cxfer_core::{bip340_verify, commitment_hash_compressed, compress, decompress, imt_insert_transition, imt_membership, keccak_merkle_verify, outpoint_key, utxo_leaf, utxo_membership};
use provenance_voa::{apply_checkpoints, fold_scan, fold_verified, verify_direct_issuance, voa_value, BaseLeaves, BatchBudget, Checkpoint, ConfirmedRoots, EtchWitness, VoaEntry, VoaFoldWitness, VoaState, TREE_SLOTS};
use sha2::{Digest, Sha256};

pub const STATE_DOMAIN: &[u8] = b"tacit-pool-scan-state-v1";
pub type Hash = [u8; 32];

fn sha256(parts: &[&[u8]]) -> Hash {
    let mut h = Sha256::new();
    for p in parts {
        h.update(p);
    }
    h.finalize().into()
}

// ───────────────────────────── state ─────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ScanState {
    /// The VOA: authenticated note provenance for any asset. Shared consumed membership determines
    /// whether a known note can back a shield; provenance alone does not grant fresh backing.
    pub voa: VoaState,
    /// The consumed-outpoint set shared with the fast lane.
    pub consumed_root: Hash,
    pub consumed_slots: u64,
    pub nf_root: Hash,
    pub nf_slots: u64,
    /// Pool exits of latched assets: protocol-valid notes (a reshield of one is accepted by the pool) that are never
    /// credited. Same shape as the VOA (outpoint → voa_value(asset, commitment_hash)).
    pub unbacked_exits: VoaState,
    pub tree: Frontier,
    pub roots: Vec<(u32, Hash)>,
    pub start_height: u32,
    /// The next block the scan must read: batches are contiguous, so no block is skipped.
    pub next_height: u32,
    /// Assets whose pool backing failed, sorted. Sticky.
    pub latched: Vec<Hash>,
    /// First height of the successor acceptance rule, if this generation has one. Pinned at genesis and committed, so
    /// no batch can move it.
    pub activation: Option<u32>,
}

impl ScanState {
    pub fn genesis(start_height: u32, consumed_root: Hash, consumed_slots: u64, activation: Option<u32>) -> Self {
        let tree = Frontier::new();
        ScanState {
            voa: VoaState::genesis(),
            consumed_root,
            consumed_slots,
            nf_root: cxfer_core::imt_empty_root(),
            nf_slots: 1,
            unbacked_exits: VoaState::genesis(),
            roots: vec![(start_height.saturating_sub(1), tree.root)],
            tree,
            start_height,
            next_height: start_height,
            latched: vec![],
            activation,
        }
    }

    /// Whether the successor acceptance rule applies at `height`.
    pub fn successor_at(&self, height: u32) -> bool {
        self.activation.is_some_and(|a| height >= a)
    }

    pub fn is_latched(&self, asset: &Hash) -> bool {
        self.latched.binary_search(asset).is_ok()
    }
    fn latch(&mut self, asset: &Hash) {
        if let Err(i) = self.latched.binary_search(asset) {
            self.latched.insert(i, *asset);
        }
    }

    /// R[h] for a replayed height: the root after every envelope at or below h.
    pub fn root_at(&self, h: u32) -> Option<Hash> {
        if h < self.start_height || h >= self.next_height {
            return None;
        }
        self.roots.iter().rev().find(|(x, _)| *x <= h).map(|(_, r)| *r)
    }

    fn end_block(&mut self, height: u32) {
        let root = self.tree.root;
        if self.roots.last().map(|r| r.1) != Some(root) {
            self.roots.push((height, root));
        }
        let floor = height.saturating_sub(ANCHOR_WINDOW);
        while self.roots.len() > 1 && self.roots[1].0 <= floor {
            self.roots.remove(0);
        }
        self.next_height = height + 1;
    }

    pub fn validate(&self) -> Result<(), &'static str> {
        if self.tree.left.len() != DEPTH || self.tree.size > 1u64 << DEPTH {
            return Err("scan state: malformed note-tree frontier");
        }
        for s in [self.consumed_slots, self.nf_slots, self.voa.count, self.unbacked_exits.count] {
            if s == 0 || s > TREE_SLOTS {
                return Err("scan state: malformed set counters");
            }
        }
        if self.roots.is_empty() || self.roots.len() > MAX_ROOT_RECORDS || self.roots.windows(2).any(|w| w[0].0 >= w[1].0) {
            return Err("scan state: malformed root window");
        }
        if self.roots[0].0 < self.start_height.saturating_sub(1) || self.roots[self.roots.len() - 1].1 != self.tree.root {
            return Err("scan state: root window disagrees with the tree");
        }
        if self.next_height < self.start_height || self.roots[self.roots.len() - 1].0 >= self.next_height {
            return Err("scan state: position disagrees with the root window");
        }
        if self.latched.windows(2).any(|w| w[0] >= w[1]) {
            return Err("scan state: latch set not strictly sorted");
        }
        Ok(())
    }

    /// Canonical encoding: fixed widths, explicit lengths, the latch set sorted, frontier slots at zero bits of the size
    /// (never read before they are overwritten) encoded as zero.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = STATE_DOMAIN.to_vec();
        for (r, c) in [self.voa.digest_fields(), self.unbacked_exits.digest_fields()] {
            b.extend_from_slice(&r);
            b.extend_from_slice(&c);
        }
        b.extend_from_slice(&self.consumed_root);
        b.extend_from_slice(&self.consumed_slots.to_be_bytes());
        b.extend_from_slice(&self.nf_root);
        b.extend_from_slice(&self.nf_slots.to_be_bytes());
        b.extend_from_slice(&self.tree.size.to_be_bytes());
        b.extend_from_slice(&self.tree.root);
        b.extend_from_slice(&(self.tree.left.len() as u32).to_be_bytes());
        for (i, l) in self.tree.left.iter().enumerate() {
            b.extend_from_slice(if i < 64 && (self.tree.size >> i) & 1 == 1 { l } else { &[0u8; 32] });
        }
        b.extend_from_slice(&self.start_height.to_be_bytes());
        b.extend_from_slice(&self.next_height.to_be_bytes());
        b.extend_from_slice(&(self.roots.len() as u32).to_be_bytes());
        for (h, r) in &self.roots {
            b.extend_from_slice(&h.to_be_bytes());
            b.extend_from_slice(r);
        }
        b.extend_from_slice(&(self.latched.len() as u32).to_be_bytes());
        for a in &self.latched {
            b.extend_from_slice(a);
        }
        match self.activation {
            None => b.push(0),
            Some(h) => {
                b.push(1);
                b.extend_from_slice(&h.to_be_bytes());
            }
        }
        b
    }
    pub fn digest(&self) -> Hash {
        cxfer_core::keccak_bytes(&self.encode())
    }
    pub fn resume(&self, attested: &Hash) -> Result<(), &'static str> {
        self.validate()?;
        if self.digest() != *attested {
            return Err("scan state: digest is not the attested one");
        }
        Ok(())
    }
}

// ───────────────────────────── witnesses ─────────────────────────────

/// Absence of `key` from a VOA-shaped IMT: the straddling low node.
#[derive(Clone, Debug)]
pub struct Absence {
    pub low_key: Hash,
    pub low_next: Hash,
    pub low_value: Hash,
    pub low_index: u64,
    pub low_path: Vec<Hash>,
}
impl Absence {
    fn verify(&self, root: &Hash, key: &Hash) -> bool {
        self.low_index < TREE_SLOTS
            && keccak_merkle_verify(&utxo_leaf(&self.low_key, &self.low_next, &self.low_value), self.low_index, &self.low_path, root)
            && self.low_key < *key
            && (self.low_next == [0u8; 32] || *key < self.low_next)
    }
}

/// Membership of `key → voa_value(asset, commitment_hash(commitment))` in a VOA-shaped IMT.
#[derive(Clone, Debug)]
pub struct Member {
    pub asset: Hash,
    pub commitment: [u8; 33],
    pub next: Hash,
    pub index: u64,
    pub path: Vec<Hash>,
}
impl Member {
    fn verify(&self, root: &Hash, key: &Hash) -> Option<Hash> {
        let ch = commitment_hash_compressed(&self.commitment)?;
        (self.index < TREE_SLOTS && utxo_membership(root, key, &self.next, &voa_value(&self.asset, &ch), self.index, &self.path)).then_some(ch)
    }
}

#[derive(Clone, Debug)]
pub enum Consumed {
    /// Not consumed: the insert that consumes it if the shield is accepted (it proves absence too).
    Fresh(ImtInsert),
    /// Already consumed (the fast lane retired it): membership.
    Yes { next: Hash, index: u64, path: Vec<Hash> },
}

#[derive(Clone, Debug)]
pub enum InputWitness {
    /// A VOA note, and whether it is consumed.
    Voa { member: Member, consumed: Consumed },
    /// Not in the VOA; an exit recorded while its asset was latched.
    UnbackedExit { voa_absent: Absence, member: Member },
    /// In neither.
    Unknown { voa_absent: Absence, exits_absent: Absence },
}

#[derive(Clone, Debug)]
pub enum NfWitness {
    Fresh(ImtInsert),
    Spent { next: Hash, index: u64, path: Vec<Hash> },
}

/// The insert of an exit: into the VOA when its asset is backed, into the unbacked-exit set when it is latched.
#[derive(Clone, Debug)]
pub struct ExitInsert(pub VoaFoldWitness);

/// One witness per readable shield (vin 0) or spend, in the order the scan derives them.
#[derive(Clone, Debug)]
pub enum EventWitness {
    Shield { inputs: Vec<InputWitness> },
    Spend { nullifiers: Vec<NfWitness>, exit: Option<ExitInsert> },
}

/// A block as the batch supplies it: every transaction, coinbase first. Its header is in the batch's header chain.
#[derive(Clone, Debug)]
pub struct ScanBlock {
    pub height: u32,
    pub txs: Vec<Vec<u8>>,
    pub witnesses: Vec<EventWitness>,
}

pub enum Step {
    Checkpoint { cp: Checkpoint, fold: Vec<VoaFoldWitness> },
    /// Authenticate and credit the etch's CETCH:0 directly, before the next block is scanned.
    Issuance(DirectIssuance),
    Block(ScanBlock),
    /// Research path for a producer verified in the block being scanned, at its transaction position.
    OrderedBlock { block: ScanBlock, producer: PositionedProducer },
}

/// A zero-hop TAC supply witness. The exact etch is reauthenticated against the committed
/// `BaseLeaves`; the caller cannot supply a VOA entry or choose an issuance output.
pub struct DirectIssuance {
    pub etch: EtchWitness,
    pub output_vout: u32,
    pub commitment_hash: Hash,
    /// Proves the current shared consumed status. A consumed note may be identified for canonical
    /// pool parsing, but it cannot provide eligible backing or a fresh recovery claim.
    pub consumed: Consumed,
    pub fold: VoaFoldWitness,
}

/// One transfer whose exact transaction and witness must occur before a dependent shield in the same block.
/// Only a one-hop checkpoint rooted at an existing VOA anchor is supported here; issuance is deferred.
pub struct PositionedProducer {
    pub tx_index: u32,
    pub cp: Checkpoint,
    pub fold: Vec<VoaFoldWitness>,
}

pub struct Context<'a> {
    pub blocks: &'a ConfirmedBlocks,
    pub verifier: &'a PoolVerifier,
    /// Checkpoints: the asset and C_0 base they extend, and the confirmed txid roots they are proven against.
    pub checkpoint_asset: Hash,
    pub base: &'a BaseLeaves,
    pub roots: &'a ConfirmedRoots,
    pub budget: BatchBudget,
}

// ───────────────────────────── decisions ─────────────────────────────

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    Accepted,
    Rejected(&'static str),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Decision {
    pub height: u32,
    pub tx_index: u32,
    pub vin: u32,
    pub opcode: u8,
    pub outcome: Outcome,
    /// For an accepted shield: whether every input was eligible backing.
    pub backed: Option<bool>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ScanError {
    /// A witness, block or state that does not verify: the batch is refused, nothing decided.
    Invalid(&'static str),
    /// Fail closed: the scan cannot decide this envelope. The batch is refused at this block.
    Halt { height: u32, tx_index: u32, vin: u32, reason: &'static str },
}
use ScanError::{Halt, Invalid};

#[derive(Debug, Default)]
pub struct Report {
    pub blocks: u32,
    pub checkpoints: usize,
    pub decisions: Vec<Decision>,
    pub credited_exits: usize,
    pub unbacked_exits: usize,
}

fn imt_insert(root: &mut Hash, slots: &mut u64, key: &Hash, w: &ImtInsert) -> Result<(), ScanError> {
    if w.low_index >= TREE_SLOTS || *slots >= TREE_SLOTS {
        return Err(Invalid("imt: index beyond the tree"));
    }
    *root = imt_insert_transition(root, key, &w.low_value, &w.low_next, w.low_index, &w.low_path, *slots, &w.new_path).ok_or(Invalid("imt: insert witness invalid (key present, or witness wrong)"))?;
    *slots += 1;
    Ok(())
}

// ───────────────────────────── blocks ─────────────────────────────

/// The block's transactions are the whole block: their txid merkle root is the header's, the coinbase is first and
/// only, and the BIP141 commitment binds their witnesses. Returns whether envelopes may be read (a segwit block).
pub fn verify_block(blocks: &ConfirmedBlocks, b: &ScanBlock) -> Result<bool, ScanError> {
    let root = blocks.root_at(b.height).ok_or(Invalid("block: height outside the header chain"))?;
    if b.txs.is_empty() {
        return Err(Invalid("block: empty"));
    }
    let txids: Vec<Hash> = b.txs.iter().map(|t| bitcoin::compute_txid(t)).collect::<Option<_>>().ok_or(Invalid("block: malformed transaction"))?;
    if bitcoin::compute_merkle_root_checked(&txids) != Some(root) {
        return Err(Invalid("block: transactions are not the complete block"));
    }
    if !bitcoin::is_coinbase(&b.txs[0]) || b.txs[1..].iter().any(|t| bitcoin::is_coinbase(t)) {
        return Err(Invalid("block: coinbase not first and only"));
    }
    let refs: Vec<&[u8]> = b.txs.iter().map(|t| t.as_slice()).collect();
    match bitcoin::verify_witness_commitment(&refs) {
        Some(true) => Ok(true),
        Some(false) => Err(Invalid("block: witness commitment mismatch")),
        None => Ok(false),
    }
}

/// `carrierPoolEnvelopes`: a shield on vin 0 is read alone; otherwise every pool envelope (an aggregate only after vin
/// 0), and whether vin 0 holds a transparent Tacit op.
pub fn carrier_pool_envelopes(tx: &Tx) -> (bool, Vec<(u32, Vec<u8>)>) {
    let pool = |e: &[u8], vin: usize| e[0] == T_BTC_SHIELD || e[0] == T_BTC_SPEND || (e[0] == T_BTC_AGG && vin > 0);
    let e0 = input_envelope(tx, 0);
    let vin0_op = e0.as_ref().map(|e| !pool(e, 0)).unwrap_or(false);
    if let Some(e) = &e0 {
        if e[0] == T_BTC_SHIELD {
            return (vin0_op, vec![(0, e.clone())]);
        }
    }
    let mut items = vec![];
    for vin in 0..tx.inputs.len() {
        if let Some(e) = input_envelope(tx, vin) {
            if pool(&e, vin) {
                items.push((vin as u32, e));
            }
        }
    }
    (vin0_op, items)
}

// ───────────────────────────── the scan ─────────────────────────────

/// Apply `steps` in order. All or nothing: on `Err` the state is unchanged.
pub fn apply(state: &mut ScanState, ctx: &Context, steps: &[Step]) -> Result<Report, ScanError> {
    apply_with_policy(state, ctx, steps, AggregatePolicy::SuccessorRefuses)
}

/// What the scan does with an envelope whose canonical acceptance it cannot decide: an aggregate only a wrapped-proof
/// verifier could decide, or a shield with an input outside the reflection's knowledge.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AggregatePolicy {
    /// The A2 rule: halt below the successor activation height, refuse from it ([`AGG_SUCCESSOR_REFUSAL`], and the
    /// successor rule's refusal of an unknown shield input).
    SuccessorRefuses,
    /// Halt at every height, including after successor activation (the V2 research transition's rule): an undecidable
    /// aggregate halts, and so does a shield with an unknown input, instead of being classified as refused.
    HaltAlways,
}

/// [`apply`] with an explicit aggregate policy. Atomic like `apply`: an error leaves `state` unchanged.
pub fn apply_with_policy(state: &mut ScanState, ctx: &Context, steps: &[Step], policy: AggregatePolicy) -> Result<Report, ScanError> {
    state.validate().map_err(Invalid)?;
    let sizes: Vec<usize> = steps.iter().filter_map(|s| match s {
        Step::Checkpoint { cp, .. } => Some(cp.prov.len()),
        Step::Issuance(_) => Some(0),
        Step::OrderedBlock { producer, .. } => Some(producer.cp.prov.len()),
        Step::Block(_) => None,
    }).collect();
    provenance_voa::check_budget(&sizes, &ctx.budget).map_err(Invalid)?;
    let unlimited = BatchBudget { max_hops: usize::MAX, max_checkpoints: usize::MAX };
    let mut s = state.clone();
    let mut rep = Report::default();
    for step in steps {
        match step {
            Step::Checkpoint { cp, fold } => {
                apply_checkpoints(&mut s.voa, &ctx.checkpoint_asset, ctx.base, &s.consumed_root, std::slice::from_ref(cp), std::slice::from_ref(fold), &unlimited, ctx.roots).map_err(Invalid)?;
                rep.checkpoints += 1;
            }
            Step::Issuance(issuance) => {
                let verified = verify_direct_issuance(&ctx.checkpoint_asset, ctx.base, &issuance.etch,
                    ctx.roots, issuance.output_vout, &issuance.commitment_hash).map_err(Invalid)?;
                let key = verified.entries()[0].outpoint;
                match &issuance.consumed {
                    Consumed::Fresh(w) => {
                        let (mut root, mut slots) = (s.consumed_root, s.consumed_slots);
                        imt_insert(&mut root, &mut slots, &key, w)?;
                    }
                    Consumed::Yes { next, index, path } => {
                        if !imt_membership(&s.consumed_root, &key, next, *index, path) {
                            return Err(Invalid("issuance: consumed membership invalid"));
                        }
                    }
                }
                fold_verified(&mut s.voa, &verified, std::slice::from_ref(&issuance.fold)).map_err(Invalid)?;
                rep.checkpoints += 1;
            }
            Step::Block(b) => scan_block(&mut s, ctx, b, None, &mut rep, policy)?,
            Step::OrderedBlock { block, producer } => scan_block(&mut s, ctx, block, Some(producer), &mut rep, policy)?,
        }
    }
    *state = s;
    Ok(rep)
}

fn scan_block(s: &mut ScanState, ctx: &Context, b: &ScanBlock, producer: Option<&PositionedProducer>, rep: &mut Report, policy: AggregatePolicy) -> Result<(), ScanError> {
    if b.height != s.next_height {
        return Err(Invalid("block: not the next height (blocks are contiguous)"));
    }
    let segwit = verify_block(ctx.blocks, b)?;
    if let Some(p) = producer {
        let i = usize::try_from(p.tx_index).map_err(|_| Invalid("producer: transaction index out of range"))?;
        if !segwit || i == 0 || i >= b.txs.len() || p.cp.prov.len() != 1 {
            return Err(Invalid("producer: expected one witnessed transfer at a non-coinbase index"));
        }
        let hop = &p.cp.prov[0];
        if hop.merkle_index != p.tx_index || hop.tx != b.txs[i] || hop.confirmed_block_root != ctx.blocks.root_at(b.height).ok_or(Invalid("producer: block root missing"))?
            || bitcoin::compute_txid(&hop.tx) != Some(p.cp.sink_txid)
        {
            return Err(Invalid("producer: witness does not name the exact block transaction"));
        }
        let tx = parse_tx(&b.txs[i]).ok_or(Invalid("producer: transaction does not parse"))?;
        if !carrier_pool_envelopes(&tx).1.is_empty() {
            return Err(Invalid("producer: pool carrier in same transaction is unsupported"));
        }
    }
    let mut w = b.witnesses.iter();
    if segwit {
        for (ti, raw) in b.txs.iter().enumerate().skip(1) {
            if producer.is_some_and(|p| p.tx_index == ti as u32) {
                let p = producer.expect("checked above");
                let unlimited = BatchBudget { max_hops: usize::MAX, max_checkpoints: usize::MAX };
                apply_checkpoints(&mut s.voa, &ctx.checkpoint_asset, ctx.base, &s.consumed_root,
                    std::slice::from_ref(&p.cp), std::slice::from_ref(&p.fold), &unlimited, ctx.roots).map_err(Invalid)?;
                rep.checkpoints += 1;
            }
            let tx = parse_tx(raw);
            let Some(tx) = tx else { continue }; // a non-segwit transaction carries no envelope
            let (vin0_op, items) = carrier_pool_envelopes(&tx);
            if items.is_empty() {
                continue;
            }
            let txid = bitcoin::compute_txid(raw).ok_or(Invalid("block: malformed transaction"))?;
            let parsed: Vec<Option<Parsed>> = items.iter().map(|(_, e)| Parsed::of(e)).collect();
            // The carrier's aggregate is decided before any of its envelopes, from earlier blocks only (`aggregateFor`).
            let agg = aggregate_for(s, &parsed, b.height);
            if matches!(agg, Some(AggStatus::Unresolved)) && (policy == AggregatePolicy::HaltAlways || !s.successor_at(b.height)) {
                let vin = items.iter().zip(&parsed).find(|(_, p)| matches!(p, Some(Parsed::Aggregate(_)))).map_or(0, |((v, _), _)| *v);
                return Err(Halt { height: b.height, tx_index: ti as u32, vin, reason: "aggregate verification is not supported: acceptance undecidable" });
            }
            let agg_refusal = match agg {
                None => None,
                Some(AggStatus::Refused(r)) => Some(r),
                Some(AggStatus::Unresolved) => Some(AGG_SUCCESSOR_REFUSAL),
            };
            let mut wants: Vec<u32> = vec![];
            let mut claimed: Vec<u32> = vec![];
            for ((vin, env), p) in items.iter().zip(&parsed) {
                let at = (b.height, ti as u32, *vin);
                let outcome = match p {
                    None => (Outcome::Rejected("non-canonical envelope"), None),
                    Some(Parsed::Aggregate(_)) => (Outcome::Rejected(agg_refusal.unwrap_or("aggregate covers no proofless spend")), None),
                    Some(Parsed::Shield(sh)) => {
                        if *vin != 0 {
                            (Outcome::Rejected("T_BTC_SHIELD must ride vin[0]"), None)
                        } else {
                            let Some(EventWitness::Shield { inputs }) = w.next() else { return Err(Invalid("witness: a shield witness expected")) };
                            decide_shield(s, ctx, &tx, sh, inputs, at, policy)?
                        }
                    }
                    Some(Parsed::Spend(sp)) => {
                        let Some(EventWitness::Spend { nullifiers, exit }) = w.next() else { return Err(Invalid("witness: a spend witness expected")) };
                        decide_spend(s, ctx, &tx, &txid, vin0_op, sp, agg_refusal, nullifiers, exit.as_ref(), &mut wants, &mut claimed, b.height, rep)?
                    }
                };
                rep.decisions.push(Decision { height: at.0, tx_index: at.1, vin: at.2, opcode: env[0], outcome: outcome.0, backed: outcome.1 });
            }
        }
    }
    if w.next().is_some() {
        return Err(Invalid("witness: more witnesses than envelopes"));
    }
    s.end_block(b.height);
    rep.blocks += 1;
    Ok(())
}

enum Parsed {
    Shield(Shield),
    Spend(Spend),
    Aggregate(Aggregate),
}
impl Parsed {
    fn of(e: &[u8]) -> Option<Self> {
        match e[0] {
            T_BTC_SHIELD => parse_shield(e).map(Parsed::Shield),
            T_BTC_SPEND => parse_spend(e).map(Parsed::Spend),
            T_BTC_AGG => parse_aggregate(e).map(Parsed::Aggregate),
            _ => None,
        }
    }
}

/// `AGG_WRAP_PLONK`, `AGG_WRAP_GROTH16`, `AGG_PROOF_MAX` of the replay.
pub const AGG_WRAP_PLONK: u8 = 1;
pub const AGG_WRAP_GROTH16: u8 = 2;
pub const AGG_PROOF_MAX: usize = 4096;
/// Refusal of an aggregate whose validity this scan cannot establish, from the successor activation height.
pub const AGG_SUCCESSOR_REFUSAL: &str = "aggregate-covered spends are refused (successor rule)";

/// A canonical aggregate envelope.
#[derive(Clone, Debug, PartialEq)]
pub struct Aggregate {
    pub wrap: u8,
    pub n: u8,
    pub proof: Vec<u8>,
}

/// `parseAggregate`: `0x6E ‖ wrap(1) ‖ n(1) ‖ proof_len(2, LE) ‖ proof`, wrap PLONK or Groth16, n ≥ 1,
/// 1 ≤ proof_len ≤ AGG_PROOF_MAX, nothing after the proof. Anything else is not an aggregate to the replay.
pub fn parse_aggregate(e: &[u8]) -> Option<Aggregate> {
    if e.len() < 5 || e[0] != T_BTC_AGG {
        return None;
    }
    let (wrap, n) = (e[1], e[2]);
    if (wrap != AGG_WRAP_PLONK && wrap != AGG_WRAP_GROTH16) || n < 1 {
        return None;
    }
    let len = u16::from_le_bytes([e[3], e[4]]) as usize;
    if len < 1 || len > AGG_PROOF_MAX || e.len() != 5 + len {
        return None;
    }
    Some(Aggregate { wrap, n, proof: e[5..].to_vec() })
}

/// A carrier's aggregate, when it has proofless spends.
enum AggStatus {
    /// Refused for a reason that needs no aggregate verifier (the replay's `aggregateFor` refusals).
    Refused(&'static str),
    /// One canonical aggregate whose n and publics fit: only verifying its wrapped proof can decide it.
    Unresolved,
}

/// `aggregateFor` without the verifier: `None` when no canonical spend of the carrier is proofless. Publics are
/// derivable as in `spendPublicsNow` (anchor in the window, a retained root, an exit boundary that verifies).
fn aggregate_for(s: &ScanState, parsed: &[Option<Parsed>], h: u32) -> Option<AggStatus> {
    let covered: Vec<&Spend> = parsed.iter().filter_map(|p| match p { Some(Parsed::Spend(sp)) if sp.proof.is_empty() => Some(sp), _ => None }).collect();
    if covered.is_empty() {
        return None;
    }
    let aggs: Vec<&Aggregate> = parsed.iter().filter_map(|p| match p { Some(Parsed::Aggregate(a)) => Some(a), _ => None }).collect();
    if aggs.len() != 1 {
        return Some(AggStatus::Refused(if aggs.is_empty() { "proofless spend without an aggregate" } else { "more than one aggregate in the carrier" }));
    }
    if aggs[0].n as usize != covered.len() {
        return Some(AggStatus::Refused("aggregate n differs from the proofless spends"));
    }
    let derivable = |sp: &Spend| {
        sp.h_anchor < h
            && sp.h_anchor >= h.saturating_sub(ANCHOR_WINDOW)
            && s.root_at(sp.h_anchor).is_some()
            && sp.exit.as_ref().map_or(true, |x| boundary::verify_bytes(&x.boundary).is_some())
    };
    if !covered.iter().all(|sp| derivable(sp)) {
        return Some(AggStatus::Refused("a covered spend has no derivable public inputs"));
    }
    Some(AggStatus::Unresolved)
}

fn append(s: &mut ScanState, outs: &[PoolNote]) -> Result<(), ScanError> {
    for o in outs {
        s.tree.append(&o.leaf).ok_or(Invalid("tree: leaf not appendable"))?;
    }
    Ok(())
}

/// What an input witness established.
enum Known {
    /// Commitment, and whether it is eligible backing. `consume`: the insert to run if the shield is accepted.
    Note { commitment: [u8; 33], eligible: bool, consume: Option<(Hash, ImtInsert)> },
    /// A note of another asset: the pool's resolver refuses it.
    OtherAsset,
    Unknown,
}

fn read_input(s: &ScanState, asset: &Hash, key: &Hash, w: &InputWitness) -> Result<Known, ScanError> {
    Ok(match w {
        InputWitness::Voa { member, consumed } => {
            member.verify(&s.voa.root, key).ok_or(Invalid("witness: VOA membership invalid"))?;
            if member.asset != *asset {
                return Ok(Known::OtherAsset);
            }
            match consumed {
                Consumed::Fresh(ins) => Known::Note { commitment: member.commitment, eligible: true, consume: Some((*key, ins.clone())) },
                Consumed::Yes { next, index, path } => {
                    if !imt_membership(&s.consumed_root, key, next, *index, path) {
                        return Err(Invalid("witness: consumed membership invalid"));
                    }
                    Known::Note { commitment: member.commitment, eligible: false, consume: None }
                }
            }
        }
        InputWitness::UnbackedExit { voa_absent, member } => {
            if !voa_absent.verify(&s.voa.root, key) {
                return Err(Invalid("witness: VOA absence invalid"));
            }
            member.verify(&s.unbacked_exits.root, key).ok_or(Invalid("witness: unbacked-exit membership invalid"))?;
            if member.asset != *asset {
                return Ok(Known::OtherAsset);
            }
            Known::Note { commitment: member.commitment, eligible: false, consume: None }
        }
        InputWitness::Unknown { voa_absent, exits_absent } => {
            if !voa_absent.verify(&s.voa.root, key) || !exits_absent.verify(&s.unbacked_exits.root, key) {
                return Err(Invalid("witness: absence invalid"));
            }
            Known::Unknown
        }
    })
}

fn decide_shield(s: &mut ScanState, ctx: &Context, tx: &Tx, sh: &Shield, inputs: &[InputWitness], at: (u32, u32, u32), policy: AggregatePolicy) -> Result<(Outcome, Option<bool>), ScanError> {
    let rej = |r| Ok((Outcome::Rejected(r), None));
    if s.tree.size + sh.outputs.len() as u64 > 1u64 << DEPTH {
        return rej("note tree is full");
    }
    if tx.inputs.len() < sh.n_in + 1 {
        return rej("carrier has too few inputs");
    }
    if inputs.len() != sh.n_in {
        return Err(Invalid("witness: one input witness per shield input"));
    }
    // Inputs (authenticated either way).
    let mut known = vec![];
    for (k, w) in inputs.iter().enumerate() {
        let (t, v, _) = &tx.inputs[1 + k];
        known.push(read_input(s, &sh.asset, &outpoint_key(t, *v), w)?);
    }
    // Fresh claims are verified now, whatever the outcome (eligibility depends on them), and kept for acceptance.
    let (mut consumed_root, mut consumed_slots) = (s.consumed_root, s.consumed_slots);
    for kn in &known {
        if let Known::Note { consume: Some((key, ins)), .. } = kn {
            imt_insert(&mut consumed_root, &mut consumed_slots, key, ins)?;
        }
    }
    // Input-independent checks: if any fails the pool refused the shield, whatever its inputs.
    let dep_c = boundary::verify_bytes(&sh.boundary);
    let proof_ok = dep_c.map(|d| ctx.verifier.verify(&envelope_publics(&[0u8; 32], &sh.body, &sh.asset, &[], &sh.outputs, None, Some(d)), &sh.proof)).unwrap_or(false);
    if known.iter().any(|k| matches!(k, Known::OtherAsset)) {
        return rej("input is not a valid note of the asset");
    }
    // Successor rule: only eligible backing is accepted. The refusal sits where the resolver refuses an input, so it
    // depends only on authenticated input facts and the committed activation height.
    // Under HaltAlways an unknown input is never refused here: it falls through to the undecidable halt below.
    let unknown = known.iter().any(|k| matches!(k, Known::Unknown));
    let halt_unknown = policy == AggregatePolicy::HaltAlways && unknown;
    if s.successor_at(at.0) && !halt_unknown && !known.iter().all(|k| matches!(k, Known::Note { eligible: true, .. })) {
        return rej("input is not reflection-eligible (successor rule)");
    }
    if known.iter().any(|k| matches!(k, Known::Unknown)) {
        if dep_c.is_none() {
            return rej("boundary does not verify");
        }
        if !proof_ok {
            return rej("proof does not verify");
        }
        return Err(Halt { height: at.0, tx_index: at.1, vin: at.2, reason: "shield input outside the reflection's knowledge: acceptance undecidable" });
    }
    // Kernel over the known commitments.
    let mut sum = None;
    let mut msg = vec![SHIELD_KERNEL_DOMAIN.to_vec()];
    for (k, kn) in known.iter().enumerate() {
        let Known::Note { commitment, .. } = kn else { unreachable!() };
        let c = decompress(commitment).ok_or(Invalid("witness: commitment not a point"))?;
        sum = Some(match sum { None => c, Some(t) => t + c });
        let (t, v, _) = &tx.inputs[1 + k];
        msg.push(t.to_vec());
        msg.push(v.to_le_bytes().to_vec());
    }
    let Some(bd) = boundary::parse(&sh.boundary) else { return rej("boundary malformed") };
    let Some(c_pool) = decompress(&bd.c_secp) else { return rej("pool commitment not a point") };
    let sum = sum.expect("n_in ≥ 1");
    if c_pool == sum {
        return rej("excess is infinity");
    }
    msg.push(sh.body.clone());
    let refs: Vec<&[u8]> = msg.iter().map(|x| x.as_slice()).collect();
    if !bip340_verify(&sh.kernel_sig, &sha256(&refs), compress(&(c_pool - sum))[1..].try_into().unwrap()) {
        return rej("kernel signature does not verify");
    }
    if dep_c.is_none() {
        return rej("boundary does not verify");
    }
    if !proof_ok {
        return rej("proof does not verify");
    }
    // Accepted: consume eligible inputs in the shared set, append, and latch the asset if any input was not backing.
    let backed = known.iter().all(|k| matches!(k, Known::Note { eligible: true, .. }));
    (s.consumed_root, s.consumed_slots) = (consumed_root, consumed_slots);
    append(s, &sh.outputs)?;
    if !backed {
        s.latch(&sh.asset);
    }
    Ok((Outcome::Accepted, Some(backed)))
}

#[allow(clippy::too_many_arguments)]
fn decide_spend(
    s: &mut ScanState,
    ctx: &Context,
    tx: &Tx,
    txid: &Hash,
    vin0_op: bool,
    sp: &Spend,
    agg_refusal: Option<&'static str>,
    nfw: &[NfWitness],
    exit_w: Option<&ExitInsert>,
    wants: &mut Vec<u32>,
    claimed: &mut Vec<u32>,
    h: u32,
    rep: &mut Report,
) -> Result<(Outcome, Option<bool>), ScanError> {
    let rej = |r| Ok((Outcome::Rejected(r), None));
    if sp.h_anchor < h.saturating_sub(ANCHOR_WINDOW) || sp.h_anchor + 1 > h {
        return rej("h_anchor outside window");
    }
    let Some(root) = s.root_at(sp.h_anchor) else { return rej("no root retained for h_anchor") };
    if let Some((bt, bv)) = sp.bind {
        if !tx.inputs.iter().any(|(t, v, _)| *t == bt && *v == bv) {
            return rej("carrier does not spend the bound outpoint");
        }
    }
    if nfw.len() != sp.nullifiers.len() {
        return Err(Invalid("witness: one nullifier witness per nullifier"));
    }
    for (nf, w) in sp.nullifiers.iter().zip(nfw) {
        if let NfWitness::Spent { next, index, path } = w {
            if !imt_membership(&s.nf_root, nf, next, *index, path) {
                return Err(Invalid("witness: nullifier membership invalid"));
            }
            return rej("nullifier already spent");
        }
    }
    let is_claimed = |v: u32| claimed.contains(&v) || wants.contains(&v);
    if let Some(x) = &sp.exit {
        if vin0_op {
            return rej("exit in a carrier whose vin[0] holds a transparent Tacit op");
        }
        let Some((_, spk)) = tx.outputs.get(x.vout as usize) else { return rej("exit_vout is not an output of the carrier") };
        if is_claimed(x.vout) {
            return rej("exit_vout already claimed by an earlier exit or want");
        }
        if sha256(&[spk]) != x.dest_spk_hash {
            return rej("exit scriptPubKey does not match dest_spk_hash");
        }
    }
    if let Some(wt) = &sp.want {
        let Some((value, spk)) = tx.outputs.get(wt.vout as usize) else { return rej("want vout is not an output of the carrier") };
        if sp.exit.as_ref().map(|x| x.vout) == Some(wt.vout) {
            return rej("want and exit name the same output");
        }
        if is_claimed(wt.vout) {
            return rej("want vout already claimed by an earlier exit or want");
        }
        if *value < wt.value {
            return rej("want output pays less than the want value");
        }
        if sha256(&[spk]) != wt.spk_hash {
            return rej("want scriptPubKey does not match spk_hash");
        }
    }
    if s.tree.size + sp.outputs.len() as u64 > 1u64 << DEPTH {
        return rej("note tree is full");
    }
    let mut exit_c = None;
    if let Some(x) = &sp.exit {
        match boundary::verify_bytes(&x.boundary) {
            Some(c) => exit_c = Some(c),
            None => return rej("exit boundary does not verify"),
        }
    }
    if sp.proof.is_empty() {
        // Covered by the carrier's aggregate, which is never accepted here: refused (aggregate_for), or the batch has
        // already halted (historical rule, unresolved aggregate).
        return rej(agg_refusal.unwrap_or("proofless spend without an aggregate"));
    }
    if !ctx.verifier.verify(&envelope_publics(&root, &sp.body, &sp.asset, &sp.nullifiers, &sp.outputs, exit_c, None), &sp.proof) {
        return rej("proof does not verify");
    }
    // Accepted.
    for (nf, w) in sp.nullifiers.iter().zip(nfw) {
        let NfWitness::Fresh(ins) = w else { unreachable!() };
        imt_insert(&mut s.nf_root, &mut s.nf_slots, nf, ins)?;
    }
    append(s, &sp.outputs)?;
    if let Some(wt) = &sp.want {
        wants.push(wt.vout);
    }
    if let Some(x) = &sp.exit {
        claimed.push(x.vout);
        let bd = boundary::parse(&x.boundary).ok_or(Invalid("exit boundary malformed"))?;
        let entry = VoaEntry { outpoint: outpoint_key(txid, x.vout), asset: sp.asset, commitment_hash: commitment_hash_compressed(&bd.c_secp).ok_or(Invalid("exit commitment"))? };
        let ExitInsert(fw) = exit_w.ok_or(Invalid("witness: exit insert missing"))?;
        let set = if s.is_latched(&sp.asset) { &mut s.unbacked_exits } else { &mut s.voa };
        if !fold_scan(set, &entry, 0, fw).map_err(Invalid)? {
            return Err(Invalid("exit outpoint already recorded"));
        }
        if s.is_latched(&sp.asset) {
            rep.unbacked_exits += 1;
        } else {
            rep.credited_exits += 1;
        }
    } else if exit_w.is_some() {
        return Err(Invalid("witness: exit insert for a spend without an exit"));
    }
    Ok((Outcome::Accepted, None))
}

// ───────────────────────────── aggregate statement ─────────────────────────────

/// `btc-pool-agg-common::STATEMENT_DOMAIN`.
pub const AGG_STATEMENT_DOMAIN: &[u8] = b"tacit-btc-pool-agg-v1";

/// One spend's twelve publics (decimal, as `envelope_publics` derives them) as the aggregate guest reads them:
/// 32-byte big-endian field elements. `None` unless there are exactly twelve, each below 2^256.
pub fn publics_be(dec: &[String]) -> Option<Vec<u8>> {
    if dec.len() != 12 {
        return None;
    }
    let mut out = Vec::with_capacity(12 * 32);
    for d in dec {
        let b = num_bigint::BigUint::parse_bytes(d.as_bytes(), 10)?.to_bytes_be();
        if b.len() > 32 {
            return None;
        }
        out.extend(std::iter::repeat(0u8).take(32 - b.len()));
        out.extend_from_slice(&b);
    }
    Some(out)
}

/// The value an aggregate proof commits: SHA-256(domain ‖ vk_digest ‖ n (u32 LE) ‖ publics_0 ‖ … ‖ publics_{n-1}),
/// the covered spends in carrier input order (`btc-pool-agg-common::statement`, the replay's `aggregateStatement`).
/// A reflection verifying a carrier's aggregate recomputes this from the publics it derived itself; the wrapped proof
/// on Bitcoin is then checked against it and the pinned aggregate program key. Not wired into the scan: an
/// aggregate the scan cannot refuse halts it, or is refused under the successor rule (no in-guest wrap verifier, and
/// the repository pins no aggregate key).
pub fn aggregate_statement(vk_digest: &[u8; 64], publics: &[Vec<u8>]) -> Option<Hash> {
    if publics.is_empty() || publics.len() > u8::MAX as usize || publics.iter().any(|p| p.len() != 12 * 32) {
        return None;
    }
    let n = (publics.len() as u32).to_le_bytes();
    let mut parts: Vec<&[u8]> = vec![AGG_STATEMENT_DOMAIN, vk_digest, &n];
    parts.extend(publics.iter().map(|p| p.as_slice()));
    Some(sha256(&parts))
}
