//! Milestone 12.6D research: the live reflection of a V2 cycle bound to executions of the pinned reflection ELF.
//!
//! [`crate::transition`] treats the per-block `reflect.rs` fold as a caller-supplied [`LiveReflectionModel`]. This
//! module binds every reflected block to one execution of the committed reflection guest
//! (`contracts/sp1/confidential/elf/reflection-prover`, SHA-256 [`PINNED_REFLECTION_ELF_SHA256`]) in the SP1 executor,
//! run by `contracts/sp1/reflect-exec`'s `reflect-execute-v2` over the dapp assembler's input
//! (`assembleReflectionScanInput`, serialized by `reflect_stdin::write_stdin`).
//!
//! # Execution validation, not proof authentication
//!
//! What a passing block establishes: an executor that reported the pinned ELF hash, and the SHA-256 of exactly the
//! input bytes the caller supplies here, reported public values that are a canonical encoding of
//! `BitcoinReflectionPublicValues`, whose `priorDigest` is this cycle's current `ScanReflection::digest()`, whose
//! `bitcoinHeight` is the block being reflected, whose `bitcoinPrevHash` and `bitcoinTipHash` are that block's prev
//! field and hash in the cycle's verified ancestry, and whose `newDigest`, roots and counters are those of the
//! post-state the caller hands over. The post-state replaces the reflection only after every check passes.
//!
//! What it does **not** establish: that the execution happened. A receipt is an executor's report; there is no SP1
//! proof, no verifying key and no Groth16 check here, so **the executor is trusted**. Proof authentication (verifying
//! an SP1 proof of the same ELF against the pinned relay vkey) is a separate, unimplemented step; [`ReflectionEvidence`]
//! records which kind of evidence a cycle used and has no proof variant. Ethereum and relay authentication remain the
//! assumed stand-ins of [`crate::transition`].
//!
//! # Binding rules (all fail closed)
//!
//! 1. The receipt's ELF hash equals the pin.
//! 2. The receipt's input hash is the SHA-256 of the supplied input bytes (the independently assembled input).
//! 3. The public values are exactly one canonical ABI encoding of the guest's tuple: the leading `0x20` offset, 24 head
//!    words, and the seven dynamic tails at their canonical offsets, with canonical element words (integers within
//!    their type, `bytes16` right-padded with zeros) and no trailing bytes.
//! 4. `priorDigest` equals the current reflection's digest: a substituted, skipped or reordered receipt breaks this
//!    chain, because each block's prior is the previous block's post-state (plus any A2 consumed-set inserts).
//! 5. `bitcoinHeight` equals the block's height; `bitcoinPrevHash` and `bitcoinTipHash` equal the ancestry's.
//! 6. `rebasedFromDigest` is zero (no generational rebase inside a V2 cycle) and `chainBinding` is the V2 context's.
//! 7. The post-state's digest is `newDigest`, its height is the block's, and its pool, spent and burn roots, consumed
//!    count, folded cross-out count and cBTC backing equal the committed words.
//! 8. The shared consumed accumulator (`consumed_outpoints_root`, `consumed_outpoints_count`) and the Ethereum consume
//!    count are unchanged by the live reflection. ([`crate::transition`] checks the same after the model returns.)
//! 9. Every receipt is used exactly once, in order: a receipt left over after the cycle is refused.
//!
//! # Atomicity
//!
//! The reflector that walks the receipts is private to [`cycle_with_pinned_execution`]: it is created for one call,
//! owned by it, and dropped on return, so its receipt cursor can never outlive a failed transition. The transition is a
//! pure function of the prior; on any error nothing is returned and nothing the caller holds has changed.
//!
//! ```compile_fail
//! use successor_migration_research::pinned_exec::PinnedExecutionReflector;
//! ```

use crate::transition::{cycle, CycleInput, LiveReflectionModel, SettledV2, TransitionError, V2Settlement};
use crate::v2::V2State;
use crate::Hash;
use btc_pool_scan::Report;
use cxfer_core::ScanReflection;

/// SHA-256 of `contracts/sp1/confidential/elf/reflection-prover` (built from `9e043071`), as pinned in
/// `elf-vkey-pin.json` (`reflection_elf_sha256`), `prover-worker/build.rs` and `reproducible/expected.json`.
pub const PINNED_REFLECTION_ELF_SHA256: Hash = [
    0x55, 0xb5, 0xcc, 0xff, 0xd4, 0xcd, 0x19, 0xe1, 0x00, 0x61, 0xc4, 0xb5, 0xe7, 0x06, 0x58, 0xe3, 0x6b, 0xc8, 0x06, 0xa3, 0x65, 0xd0, 0xf5, 0x53,
    0x59, 0x18, 0x39, 0x2e, 0x7b, 0xf1, 0x2c, 0x5b,
];

/// Head words of `BitcoinReflectionPublicValues` (`reflect.rs`, unchanged since `9e043071`).
pub const HEAD_WORDS: usize = 24;
/// Dynamic fields: (head index, words per element): `cbtcLocksFolded` (CbtcLockFolded: outpoint, vBtc, commitment),
/// `cbtcLocksSpent`, `cbtcLocksRedeemed`, `attestedAssetMetas` (AssetMeta: assetId, ticker, tickerLen, decimals, cid),
/// `btcCallsFolded`, `consumedBound` (uint8), `overflowRoots`. Canonical tails follow the head in this order.
pub const DYNAMIC_FIELDS: [(usize, usize); 7] = [(10, 3), (11, 1), (12, 1), (16, 5), (17, 1), (20, 1), (21, 1)];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExecError {
    ElfPin,
    InputDigest,
    Decode(&'static str),
    PriorDigest,
    Height,
    PrevHash,
    TipHash,
    Rebase,
    ChainBinding,
    NewDigest,
    PostState(&'static str),
    ConsumedTouched,
    /// More blocks were reflected than receipts were supplied.
    Exhausted,
    /// Receipts were left after the cycle.
    Leftover,
}

impl ExecError {
    pub fn as_str(&self) -> &'static str {
        match self {
            ExecError::ElfPin => "pinned-exec: ELF hash is not the pinned reflection ELF",
            ExecError::InputDigest => "pinned-exec: receipt input hash is not the supplied input's",
            ExecError::Decode(r) => r,
            ExecError::PriorDigest => "pinned-exec: priorDigest is not the current reflection digest",
            ExecError::Height => "pinned-exec: bitcoinHeight is not the reflected block",
            ExecError::PrevHash => "pinned-exec: bitcoinPrevHash is not the block's verified prev",
            ExecError::TipHash => "pinned-exec: bitcoinTipHash is not the block's verified hash",
            ExecError::Rebase => "pinned-exec: a generational rebase inside a V2 cycle",
            ExecError::ChainBinding => "pinned-exec: chainBinding is not the V2 context's",
            ExecError::NewDigest => "pinned-exec: post-state digest is not newDigest",
            ExecError::PostState(r) => r,
            ExecError::ConsumedTouched => "pinned-exec: post-state changes the shared consumed accumulator",
            ExecError::Exhausted => "pinned-exec: no receipt for this block",
            ExecError::Leftover => "pinned-exec: unused receipts after the cycle",
        }
    }
}

/// An executor's report of one run of the reflection ELF: the hash of the ELF it loaded, the SHA-256 of the input file
/// it read, and the bytes the guest committed, exactly as committed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExecutionReceipt {
    pub elf_sha256: Hash,
    pub input_sha256: Hash,
    pub public_values: Vec<u8>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CbtcLockFoldedPv {
    pub outpoint: Hash,
    pub v_btc: u64,
    pub commitment: Hash,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AssetMetaPv {
    pub asset_id: Hash,
    pub ticker: [u8; 16],
    pub ticker_len: u8,
    pub decimals: u8,
    pub cid: Hash,
}

/// `BitcoinReflectionPublicValues`, every field.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReflectionPublicValues {
    pub prior_digest: Hash,
    pub pool_root: Hash,
    pub spent_root: Hash,
    pub burn_root: Hash,
    pub height: u64,
    pub new_digest: Hash,
    pub prev_hash: Hash,
    pub tip_hash: Hash,
    pub eth_pool_reflected: Hash,
    pub cbtc_backing_sats: u64,
    pub cbtc_locks_folded: Vec<CbtcLockFoldedPv>,
    pub cbtc_locks_spent: Vec<Hash>,
    pub cbtc_locks_redeemed: Vec<Hash>,
    pub consumed_count: u64,
    pub cross_out_count: u64,
    pub folded_crossout_count: u64,
    pub attested_asset_metas: Vec<AssetMetaPv>,
    pub btc_calls_folded: Vec<Hash>,
    pub rebased_from_digest: Hash,
    pub chain_binding: Hash,
    pub consumed_bound: Vec<u8>,
    pub overflow_roots: Vec<Hash>,
    pub overflow_count: u64,
    pub overflow_root_level: u64,
}

fn word_at(b: &[u8], off: usize) -> Hash {
    b[off..off + 32].try_into().expect("bounds checked")
}

fn uint(w: &Hash, bytes: usize) -> Result<u64, ExecError> {
    if w[..32 - bytes].iter().any(|&b| b != 0) {
        return Err(ExecError::Decode("pinned-exec: non-canonical integer word"));
    }
    let mut a = [0u8; 8];
    a[8 - bytes..].copy_from_slice(&w[32 - bytes..]);
    Ok(u64::from_be_bytes(a))
}

fn u64w(w: &Hash) -> Result<u64, ExecError> {
    uint(w, 8)
}

fn usize_w(w: &Hash) -> Result<usize, ExecError> {
    usize::try_from(u64w(w)?).map_err(|_| ExecError::Decode("pinned-exec: offset or length out of range"))
}

impl ReflectionPublicValues {
    /// Decodes the guest's `abi_encode` of the dynamic public-values tuple, refusing anything but its canonical form.
    pub fn decode(committed: &[u8]) -> Result<Self, ExecError> {
        let mut lead = [0u8; 32];
        lead[31] = 0x20;
        if committed.len() % 32 != 0 || committed.len() < 32 * (1 + HEAD_WORDS) || committed[..32] != lead {
            return Err(ExecError::Decode("pinned-exec: public values are not the reflection ABI tuple"));
        }
        let pv = &committed[32..];
        let head = |i: usize| word_at(pv, i * 32);

        // Tails: each dynamic field's offset must be exactly where the previous tail ended (canonical order, no gaps,
        // no overlap), each length must fit the remaining bytes, and the last tail must end the encoding.
        let mut cursor = HEAD_WORDS * 32;
        let mut tails: Vec<Vec<Hash>> = Vec::with_capacity(DYNAMIC_FIELDS.len());
        for (idx, wpe) in DYNAMIC_FIELDS {
            if usize_w(&head(idx))? != cursor {
                return Err(ExecError::Decode("pinned-exec: non-canonical dynamic offset"));
            }
            if cursor + 32 > pv.len() {
                return Err(ExecError::Decode("pinned-exec: dynamic length past the end"));
            }
            let len = usize_w(&word_at(pv, cursor))?;
            cursor += 32;
            let bytes = len.checked_mul(wpe * 32).ok_or(ExecError::Decode("pinned-exec: dynamic length overflow"))?;
            let end = cursor.checked_add(bytes).filter(|e| *e <= pv.len()).ok_or(ExecError::Decode("pinned-exec: dynamic tail past the end"))?;
            tails.push((cursor..end).step_by(32).map(|o| word_at(pv, o)).collect());
            cursor = end;
        }
        if cursor != pv.len() {
            return Err(ExecError::Decode("pinned-exec: trailing data after the public values"));
        }

        let cbtc_locks_folded = tails[0]
            .chunks_exact(3)
            .map(|c| Ok(CbtcLockFoldedPv { outpoint: c[0], v_btc: u64w(&c[1])?, commitment: c[2] }))
            .collect::<Result<Vec<_>, ExecError>>()?;
        let attested_asset_metas = tails[3]
            .chunks_exact(5)
            .map(|c| {
                if c[1][16..].iter().any(|&b| b != 0) {
                    return Err(ExecError::Decode("pinned-exec: non-canonical bytes16"));
                }
                Ok(AssetMetaPv {
                    asset_id: c[0],
                    ticker: c[1][..16].try_into().expect("16 bytes"),
                    ticker_len: uint(&c[2], 1)? as u8,
                    decimals: uint(&c[3], 1)? as u8,
                    cid: c[4],
                })
            })
            .collect::<Result<Vec<_>, ExecError>>()?;
        let consumed_bound = tails[5].iter().map(|w| uint(w, 1).map(|v| v as u8)).collect::<Result<Vec<_>, ExecError>>()?;

        Ok(ReflectionPublicValues {
            prior_digest: head(0),
            pool_root: head(1),
            spent_root: head(2),
            burn_root: head(3),
            height: u64w(&head(4))?,
            new_digest: head(5),
            prev_hash: head(6),
            tip_hash: head(7),
            eth_pool_reflected: head(8),
            // A uint256 in the ABI, written from a u64 by the guest.
            cbtc_backing_sats: u64w(&head(9))?,
            cbtc_locks_folded,
            cbtc_locks_spent: tails[1].clone(),
            cbtc_locks_redeemed: tails[2].clone(),
            consumed_count: u64w(&head(13))?,
            cross_out_count: u64w(&head(14))?,
            folded_crossout_count: u64w(&head(15))?,
            attested_asset_metas,
            btc_calls_folded: tails[4].clone(),
            rebased_from_digest: head(18),
            chain_binding: head(19),
            consumed_bound,
            overflow_roots: tails[6].clone(),
            overflow_count: u64w(&head(22))?,
            overflow_root_level: u64w(&head(23))?,
        })
    }
}

/// One block's evidence: the receipt, the exact input bytes the executor was given (assembled independently of the
/// executor), and the post-state the caller reconstructed. Each is accepted only if it matches the receipt.
#[derive(Clone)]
pub struct ExecutedBlock {
    pub receipt: ExecutionReceipt,
    pub input: Vec<u8>,
    pub post: ScanReflection,
}

/// Checks one block and returns the post-state to adopt. Pure: `current` is not modified.
pub fn bind_block(current: &ScanReflection, height: u32, prev_hash: &Hash, tip_hash: &Hash, chain_binding: &Hash, block: &ExecutedBlock) -> Result<ScanReflection, ExecError> {
    if block.receipt.elf_sha256 != PINNED_REFLECTION_ELF_SHA256 {
        return Err(ExecError::ElfPin);
    }
    if cxfer_core::sha256(&block.input) != block.receipt.input_sha256 {
        return Err(ExecError::InputDigest);
    }
    let pv = ReflectionPublicValues::decode(&block.receipt.public_values)?;
    if pv.prior_digest != current.digest() {
        return Err(ExecError::PriorDigest);
    }
    if pv.height != height as u64 {
        return Err(ExecError::Height);
    }
    if pv.prev_hash != *prev_hash {
        return Err(ExecError::PrevHash);
    }
    if pv.tip_hash != *tip_hash {
        return Err(ExecError::TipHash);
    }
    if pv.rebased_from_digest != [0u8; 32] {
        return Err(ExecError::Rebase);
    }
    if pv.chain_binding != *chain_binding {
        return Err(ExecError::ChainBinding);
    }
    let post = &block.post;
    if post.digest() != pv.new_digest {
        return Err(ExecError::NewDigest);
    }
    if post.height != pv.height {
        return Err(ExecError::PostState("pinned-exec: post-state height"));
    }
    if (post.pool_root, post.spent_root, post.burn_root) != (pv.pool_root, pv.spent_root, pv.burn_root) {
        return Err(ExecError::PostState("pinned-exec: post-state roots"));
    }
    if (post.consumed_count, post.folded_crossout_count, post.cbtc_backing_sats) != (pv.consumed_count, pv.folded_crossout_count, pv.cbtc_backing_sats) {
        return Err(ExecError::PostState("pinned-exec: post-state counters"));
    }
    if (post.consumed_outpoints_root, post.consumed_outpoints_count, post.consumed_count)
        != (current.consumed_outpoints_root, current.consumed_outpoints_count, current.consumed_count)
    {
        return Err(ExecError::ConsumedTouched);
    }
    Ok(post.clone())
}

/// Walks the receipts for one call of [`cycle_with_pinned_execution`]. Private: nothing outside this module can create
/// one, keep one across calls, or observe its cursor.
struct PinnedExecutionReflector {
    blocks: Vec<ExecutedBlock>,
    next: usize,
    chain_binding: Hash,
    error: Option<ExecError>,
}

impl PinnedExecutionReflector {
    fn fail(&mut self, e: ExecError) -> &'static str {
        self.error.get_or_insert(e);
        e.as_str()
    }
}

impl LiveReflectionModel for PinnedExecutionReflector {
    /// Without the ancestry's hashes there is nothing to bind the execution to: refused.
    fn reflect_block(&mut self, _scan: &mut ScanReflection, _height: u32, _txs: &[Vec<u8>]) -> Result<(), &'static str> {
        Err(self.fail(ExecError::PrevHash))
    }

    fn reflect_linked_block(&mut self, scan: &mut ScanReflection, height: u32, prev_hash: &Hash, tip_hash: &Hash, _txs: &[Vec<u8>]) -> Result<(), &'static str> {
        let Some(block) = self.blocks.get(self.next) else { return Err(self.fail(ExecError::Exhausted)) };
        match bind_block(scan, height, prev_hash, tip_hash, &self.chain_binding, block) {
            Ok(post) => {
                *scan = post;
                self.next += 1;
                Ok(())
            }
            Err(e) => Err(self.fail(e)),
        }
    }
}

/// The kind of evidence behind a cycle's live reflection. There is deliberately no proof variant: proof
/// authentication is not implemented in this crate.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReflectionEvidence {
    /// Every live block was bound to one execution of the pinned ELF (executor trusted; no proof verified).
    PinnedElfExecution { blocks: usize },
}

impl ReflectionEvidence {
    pub fn is_proof_authenticated(&self) -> bool {
        false
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PinnedCycleError {
    /// The transition refused; `exec` is the binding failure when the refusal came from a receipt.
    Transition { error: TransitionError, exec: Option<ExecError> },
    Exec(ExecError),
}

/// One ordinary V2 cycle whose live reflection is bound, block by block, to pinned-ELF executions. The only entry
/// point to the receipt reflector. Atomic: on any error nothing is returned and nothing the caller holds has changed;
/// a retry starts from the first receipt.
pub fn cycle_with_pinned_execution(
    prior: &V2State,
    trusted: &SettledV2,
    segments: &[&[&[u8]]],
    live_count: u32,
    input: &CycleInput,
    blocks: Vec<ExecutedBlock>,
) -> Result<(V2Settlement, Report, ReflectionEvidence), PinnedCycleError> {
    let supplied = blocks.len();
    // The reflector lives only inside this call: on every return path it is dropped with its cursor.
    let mut r = PinnedExecutionReflector { blocks, next: 0, chain_binding: prior.context().chain_binding, error: None };
    let (s, report) = cycle(prior, trusted, segments, live_count, input, &mut r).map_err(|error| PinnedCycleError::Transition { error, exec: r.error })?;
    if r.next != supplied {
        return Err(PinnedCycleError::Exec(ExecError::Leftover));
    }
    Ok((s, report, ReflectionEvidence::PinnedElfExecution { blocks: supplied }))
}
