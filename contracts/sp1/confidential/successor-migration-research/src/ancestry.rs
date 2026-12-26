//! Phase 7.4 research: bounded shared ancestry (Phase 7.2 architecture report, E).
//!
//! One header chain per cycle, ending at the candidate tip `T`, authenticates every height the cycle touches: the live
//! blocks `[L + 1, T]`, historical blocks, checkpoint roots and, at initialization, the etch block. It is split into at
//! most [`MAX_SEGMENTS`] segments of at most `MAX_HEADER_CHAIN` headers, each verified with the existing
//! `bitcoin::verify_header_chain` (proof of work against each header's own bits, linkage) and re-verified into a
//! `ConfirmedRoots`, so no root is constructed outside the existing authenticated path.
//!
//! Order of checks (all fail closed, nothing is truncated):
//! 1. global bounds, before any hashing;
//! 2. `T = L + live_count` and the chain's low height `T - (n - 1)`, all in checked `u32` arithmetic;
//! 3. every segment's own chain, then every junction (segment i's last hash is segment i+1's first `prev`);
//! 4. the chain passes through the committed live tip (the hash of block `L`);
//! 5. only then are roots derived: [`Ancestry::roots_through`] builds height-aware provenance roots over the linked
//!    chain ending at a given height, across junctions, with nothing above that height.
//!
//! The bounds are **provisional research limits**, not measured capacity (report E, I.2). `T`'s hash is the chain's
//! last header; the relay/contract authenticates it when it is published, which is outside this crate.

use crate::v2::{EtchBase, V2Error};
use crate::Hash;
use cxfer_core::bitcoin::{self, double_sha256};
use provenance_voa::{BaseLeaves, ConfirmedRoots, EtchWitness, MAX_HEADER_CHAIN};

pub const HEADER_BYTES: usize = 80;
/// Provisional research limit (report E).
pub const MAX_SEGMENTS: usize = 2;
/// Provisional research limit (report E): `MAX_SEGMENTS × MAX_HEADER_CHAIN`.
pub const MAX_ANCESTRY_HEADERS: usize = 131_072;
/// Provisional research limit (report E): `MAX_ANCESTRY_HEADERS × 80`.
pub const MAX_ANCESTRY_HEADER_BYTES: usize = 10_485_760;
/// Proposed guest bound on live blocks per cycle; not an existing contract batch limit.
pub const MAX_LIVE_BLOCKS: u32 = 2_016;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AncestryError {
    NoSegments,
    TooManySegments,
    EmptySegment(usize),
    SegmentTooLong(usize),
    TooManyHeaders,
    TooManyBytes,
    /// `live_count` is zero or above [`MAX_LIVE_BLOCKS`].
    LiveCount,
    HeightOverflow,
    /// The chain is shorter than the live range it must cover.
    ShortOfLive,
    /// A segment's own headers fail proof of work, linkage or length.
    Segment(usize),
    /// Segment i does not extend segment i - 1.
    Junction(usize),
    /// The chain does not pass through the committed live tip.
    PrevLive,
    /// A height outside the verified span.
    Scope,
}

/// Global bounds over `(headers, bytes)` per segment. Pure, so the limits are testable without building chains.
pub fn check_bounds(sizes: &[(usize, usize)]) -> Result<(usize, usize), AncestryError> {
    if sizes.is_empty() {
        return Err(AncestryError::NoSegments);
    }
    if sizes.len() > MAX_SEGMENTS {
        return Err(AncestryError::TooManySegments);
    }
    let (mut headers, mut bytes) = (0usize, 0usize);
    for (i, &(n, b)) in sizes.iter().enumerate() {
        if n == 0 {
            return Err(AncestryError::EmptySegment(i));
        }
        if n > MAX_HEADER_CHAIN {
            return Err(AncestryError::SegmentTooLong(i));
        }
        headers = headers.checked_add(n).ok_or(AncestryError::TooManyHeaders)?;
        bytes = bytes.checked_add(b).ok_or(AncestryError::TooManyBytes)?;
    }
    if headers > MAX_ANCESTRY_HEADERS {
        return Err(AncestryError::TooManyHeaders);
    }
    if bytes > MAX_ANCESTRY_HEADER_BYTES {
        return Err(AncestryError::TooManyBytes);
    }
    Ok((headers, bytes))
}

/// The chain's low height (`tip_height - (n - 1)`, checked), then each segment's own chain (proof of work, linkage) and
/// every junction. Returns the low height and each segment's last hash.
fn link(segments: &[&[&[u8]]], n: usize, tip_height: u32) -> Result<(u32, Vec<Hash>), AncestryError> {
    let span = u32::try_from(n - 1).map_err(|_| AncestryError::HeightOverflow)?;
    let low = tip_height.checked_sub(span).ok_or(AncestryError::HeightOverflow)?;
    let mut lasts = Vec::with_capacity(segments.len());
    for (i, s) in segments.iter().enumerate() {
        lasts.push(bitcoin::verify_header_chain(s).ok_or(AncestryError::Segment(i))?);
    }
    for i in 1..segments.len() {
        if segments[i][0][4..36] != lasts[i - 1] {
            return Err(AncestryError::Junction(i));
        }
    }
    Ok((low, lasts))
}

/// The verified chain, flattened. Heights advance with checked arithmetic and must end exactly at the tip.
fn flatten(segments: &[&[&[u8]]], n: usize, low: u32, tip_height: u32) -> Result<(Vec<[u8; HEADER_BYTES]>, Vec<Hash>), AncestryError> {
    let mut headers = Vec::with_capacity(n);
    let mut roots = Vec::with_capacity(n);
    let mut next = low;
    for s in segments {
        for h in s.iter() {
            headers.push(<[u8; HEADER_BYTES]>::try_from(*h).map_err(|_| AncestryError::Segment(0))?);
            roots.push(bitcoin::extract_merkle_root(h));
        }
        let len = u32::try_from(s.len()).map_err(|_| AncestryError::HeightOverflow)?;
        next = next.checked_add(len).ok_or(AncestryError::HeightOverflow)?;
    }
    if next.checked_sub(1) != Some(tip_height) {
        return Err(AncestryError::HeightOverflow);
    }
    Ok((headers, roots))
}

/// A verified ancestry. Constructed only by [`Ancestry::verify`] and [`Ancestry::verify_to_tip`].
pub struct Ancestry {
    low: u32,
    live: u32,
    tip_height: u32,
    tip_hash: Hash,
    prev_live: Hash,
    roots: Vec<Hash>,
    /// The verified, linked chain, flattened across segments (≤ MAX_ANCESTRY_HEADERS × 80 bytes).
    headers: Vec<[u8; HEADER_BYTES]>,
}

impl Ancestry {
    /// `segments`: oldest first, each oldest first. `live_height` is the committed `L`; `live_count` the exact number of
    /// live headers this cycle adds; `committed_live_tip` the hash of block `L` (the contract's last reflection hash,
    /// or the predecessor's tip at initialization).
    pub fn verify(segments: &[&[&[u8]]], live_height: u64, live_count: u32, committed_live_tip: &Hash) -> Result<Self, AncestryError> {
        let sizes: Vec<(usize, usize)> = segments.iter().map(|s| (s.len(), s.iter().fold(0usize, |a, h| a.saturating_add(h.len())))).collect();
        let (n, _) = check_bounds(&sizes)?;
        if live_count == 0 || live_count > MAX_LIVE_BLOCKS {
            return Err(AncestryError::LiveCount);
        }
        let live = u32::try_from(live_height).map_err(|_| AncestryError::HeightOverflow)?;
        let tip_height = live.checked_add(live_count).ok_or(AncestryError::HeightOverflow)?;
        if n < live_count as usize {
            return Err(AncestryError::ShortOfLive);
        }
        let (low, lasts) = link(segments, n, tip_height)?;

        // The chain passes through the committed live tip.
        let header = |h: u32| -> &[u8] {
            let mut k = (h - low) as usize;
            for s in segments {
                if k < s.len() {
                    return s[k];
                }
                k -= s.len();
            }
            unreachable!("height inside the verified span")
        };
        let prev_live: Hash = if low <= live {
            double_sha256(header(live))
        } else {
            header(low)[4..36].try_into().expect("80-byte header")
        };
        if prev_live != *committed_live_tip {
            return Err(AncestryError::PrevLive);
        }

        let (headers, roots) = flatten(segments, n, low, tip_height)?;
        Ok(Ancestry { low, live, tip_height, tip_hash: lasts[lasts.len() - 1], prev_live, roots, headers })
    }

    /// An ancestry that ends exactly at an already-authenticated block (`tip_height`, `tip_hash`), with no live range:
    /// the same bounds, per-segment chains, junctions and checked heights as [`Ancestry::verify`], and the chain's last
    /// header must hash to `tip_hash`. Used to re-authenticate committed facts (the etch base) for a persisted state
    /// against the tip the contract settled.
    pub fn verify_to_tip(segments: &[&[&[u8]]], tip_height: u32, tip_hash: &Hash) -> Result<Self, AncestryError> {
        let sizes: Vec<(usize, usize)> = segments.iter().map(|s| (s.len(), s.iter().fold(0usize, |a, h| a.saturating_add(h.len())))).collect();
        let (n, _) = check_bounds(&sizes)?;
        let (low, lasts) = link(segments, n, tip_height)?;
        if lasts[lasts.len() - 1] != *tip_hash {
            return Err(AncestryError::PrevLive);
        }
        let (headers, roots) = flatten(segments, n, low, tip_height)?;
        Ok(Ancestry { low, live: tip_height, tip_height, tip_hash: *tip_hash, prev_live: *tip_hash, roots, headers })
    }

    /// Lowest authenticated height.
    pub fn low(&self) -> u32 {
        self.low
    }
    /// `L`.
    pub fn live_height(&self) -> u32 {
        self.live
    }
    /// `T`.
    pub fn tip_height(&self) -> u32 {
        self.tip_height
    }
    /// Hash of block `T`, published as `bitcoinTipHash`.
    pub fn tip_hash(&self) -> Hash {
        self.tip_hash
    }
    /// Hash of block `L`, published as `bitcoinPrevHash`.
    pub fn prev_live(&self) -> Hash {
        self.prev_live
    }
    pub fn root_at(&self, height: u32) -> Option<Hash> {
        self.roots.get(height.checked_sub(self.low)? as usize).copied()
    }
    pub fn header_hash_at(&self, height: u32) -> Option<Hash> {
        self.headers.get(height.checked_sub(self.low)? as usize).map(|h| double_sha256(h))
    }
    /// The verified headers for `[from, to]`, oldest first.
    pub fn headers(&self, from: u32, to: u32) -> Option<Vec<&[u8]>> {
        if from > to || from < self.low || to > self.tip_height {
            return None;
        }
        Some(self.headers[(from - self.low) as usize..=(to - self.low) as usize].iter().map(|h| h.as_slice()).collect())
    }

    /// The lowest height whose root [`Ancestry::roots_through`] can expose for evidence at `through`: the window is
    /// the last `MAX_HEADER_CHAIN` headers of the linked chain ending at `through`, never above it.
    pub fn window_low(&self, through: u32) -> Option<u32> {
        if through < self.low || through > self.tip_height {
            return None;
        }
        let back = u32::try_from(MAX_HEADER_CHAIN - 1).ok()?;
        Some(through.saturating_sub(back).max(self.low))
    }

    /// Height-aware provenance roots: a `ConfirmedRoots` over the linked chain `[window_low(through), through]`, built
    /// through the existing constructor (proof of work and linkage re-checked, ending at the hash of `through`). It
    /// may span segment junctions. It holds no root above `through`, so evidence from a later block can never be
    /// presented as known at `through`. Evidence older than the window fails closed (the root is simply absent).
    pub fn roots_through(&self, through: u32) -> Result<ConfirmedRoots, AncestryError> {
        let lo = self.window_low(through).ok_or(AncestryError::Scope)?;
        let hs = self.headers(lo, through).ok_or(AncestryError::Scope)?;
        let anchor = self.header_hash_at(through).ok_or(AncestryError::Scope)?;
        ConfirmedRoots::from_header_chain(&hs, &anchor).ok_or(AncestryError::Scope)
    }

    /// Authenticates `asset`'s etch inside this ancestry and types the base. The etch height is the authenticated
    /// position of the unique header whose merkle root the etch proves into; no caller height is accepted. Fails if
    /// the etch block is not in the ancestry, or if its root is not unique in it.
    pub fn etch_base(&self, asset: &Hash, etch: &EtchWitness) -> Result<EtchBase, V2Error> {
        let txid = bitcoin::compute_txid(&etch.tx).ok_or(V2Error::EtchBase("etch transaction does not parse"))?;
        let root = bitcoin::verify_merkle_path(&txid, &etch.siblings, etch.index);
        let mut found = self.roots.iter().enumerate().filter(|(_, r)| **r == root).map(|(i, _)| i);
        let pos = found.next().ok_or(V2Error::EtchBase("etch block is not in the ancestry"))?;
        if found.next().is_some() {
            return Err(V2Error::EtchBase("etch block root is not unique in the ancestry"));
        }
        let height = self.low.checked_add(pos as u32).ok_or(V2Error::EtchBase("etch height overflows"))?;
        let roots = self.roots_through(height).map_err(|_| V2Error::EtchBase("etch block is not in the ancestry"))?;
        let leaves = BaseLeaves::from_etch(asset, etch, &roots).ok_or(V2Error::EtchBase("etch does not authenticate"))?;
        let commitment_hash = match leaves.leaves() {
            [(key, ch)] if *key == cxfer_core::outpoint_key(&txid, 0) => *ch,
            _ => return Err(V2Error::EtchBase("etch leaf is not the etch outpoint")),
        };
        let base = EtchBase::from_parts(*asset, txid, commitment_hash, height, leaves);
        base.validate()?;
        Ok(base)
    }
}
