//! For tests and fixtures only: `Sham`, a stand-in relation that proves nothing, the nullifier tree kept in full (the live node's
//! `NfTree`), and `Chain`, which builds blocks the way a leader would. Nothing here may back a deployment.

use crate::*;
use std::collections::BTreeMap;

/// A stand-in relation for tests of the block logic: digests are eight 4-byte words each below KoalaBear's modulus, as the real
/// relation's are, nodes are SHA-256 cut to such words, and a "proof" is SHA-256 of the public values, which anyone can make for
/// anything.
pub struct Sham;

impl Relation for Sham {
    const ID: [u8; 32] = *b"sham relation: proves nothing!!!";

    fn canonical(w: &[u8; 32]) -> bool {
        (0..8).all(|i| u32::from_be_bytes(w[4 * i..4 * i + 4].try_into().unwrap()) < 0x7f00_0001)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        body_hash(&[b"sham-node".as_slice(), a, b].concat())
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        static Z: OnceLock<[[u8; 32]; TREE_DEPTH + 1]> = OnceLock::new();
        Z.get_or_init(|| {
            let mut z = [[0u8; 32]; TREE_DEPTH + 1];
            for i in 1..=TREE_DEPTH {
                z[i] = Sham::node(&z[i - 1], &z[i - 1]);
            }
            z
        })
    }

    fn verify(publics: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        proof == sham_proof(publics)
    }
}

pub fn sham_proof(publics: &[[u8; 32]; PUBLICS]) -> Vec<u8> {
    sha256(&[b"sham-proof", publics.concat().as_slice()]).to_vec()
}

/// `s` with its body hash for `chain` and `d`, proven under `Sham`.
pub fn sham_spend(chain: &[u8; 32], mut s: Spend, d: &SpendData) -> (Spend, SpendIn) {
    s.body = body_hash(&body_bytes(chain, &s, d));
    let publics = s.publics();
    (s, SpendIn { publics, proof: sham_proof(&publics), data: d.clone() })
}

/// The nullifier tree kept in full: every record (value, next value), the records by value, every level's nodes (a missing node is
/// that level's empty subtree).
#[derive(Clone)]
pub struct NfTree {
    pub records: Vec<([u8; 32], [u8; 32])>,
    pub by_value: BTreeMap<[u8; 32], u64>,
    levels: Vec<Vec<[u8; 32]>>,
}

impl Default for NfTree {
    fn default() -> Self {
        let mut t = NfTree { records: vec![], by_value: BTreeMap::new(), levels: vec![vec![]; NF_LEVELS + 1] };
        t.put(0, [0u8; 32], [0u8; 32]);
        t
    }
}

impl NfTree {
    fn node(&self, d: usize, i: u64) -> [u8; 32] {
        self.levels[d].get(i as usize).copied().unwrap_or(nf_zeros()[d])
    }

    pub fn root(&self) -> [u8; 32] {
        self.node(NF_LEVELS, 0)
    }

    pub fn path(&self, i: u64) -> Vec<[u8; 32]> {
        (0..NF_LEVELS).map(|d| self.node(d, (i >> d) ^ 1)).collect()
    }

    fn put(&mut self, i: u64, value: [u8; 32], next: [u8; 32]) {
        if i as usize == self.records.len() {
            self.records.push((value, next));
        } else {
            self.records[i as usize] = (value, next);
        }
        self.by_value.insert(value, i);
        let mut cur = nf_record(&value, &next);
        let mut idx = i;
        for d in 0..=NF_LEVELS {
            {
                let level = &mut self.levels[d];
                if level.len() <= idx as usize {
                    level.resize(idx as usize + 1, nf_zeros()[d]);
                }
                level[idx as usize] = cur;
            }
            if d == NF_LEVELS {
                break;
            }
            let sib = self.node(d, idx ^ 1);
            cur = if idx & 1 == 1 { h64(&sib, &cur) } else { h64(&cur, &sib) };
            idx >>= 1;
        }
    }

    /// Enters `v` and returns the witness a block carries for it.
    pub fn insert(&mut self, v: &[u8; 32]) -> NfWitness {
        let (&low_value, &low_index) = self.by_value.range(..*v).next_back().expect("the head record is below every nullifier");
        let low_next = self.records[low_index as usize].1;
        let low_path = self.path(low_index);
        self.put(low_index, low_value, *v);
        let size = self.records.len() as u64;
        let slot_path = self.path(size);
        self.put(size, *v, low_next);
        NfWitness { low_value, low_next, low_index, low_path, slot_path }
    }

    /// The record that shows `v` entered, when it has.
    pub fn member(&self, v: &[u8; 32]) -> Option<NfMember> {
        self.by_value.get(v).map(|&i| NfMember { next: self.records[i as usize].1, index: i, path: self.path(i) })
    }
}

/// A chain as its leader sees it: the state and the full nullifier tree, under `Sham`.
#[derive(Clone)]
pub struct Chain {
    pub state: State,
    pub nfs: NfTree,
}

/// A block as built: what it commits, what it publishes, which queued entries it took, and its program input's answers.
#[derive(Debug)]
pub struct Built {
    pub out: BlockOut,
    pub data: BlockData,
    pub taken: Vec<bool>,
}

impl Chain {
    pub fn new(chain: [u8; 32]) -> Chain {
        Chain { state: State::genesis::<Sham>(chain), nfs: NfTree::default() }
    }

    /// A chain whose pools hold at most `caps` value units, in asset order.
    pub fn capped(chain: [u8; 32], caps: [u64; ASSETS]) -> Chain {
        Chain { state: State::genesis_capped::<Sham>(chain, caps), nfs: NfTree::default() }
    }

    /// The builder's answers for a queued entry: for each key of the spend it carries, its record when it is spent.
    pub fn answers(&self, payload: &[u8]) -> Vec<Option<NfMember>> {
        match forced_spend::<Sham>(payload) {
            None => vec![],
            Some((s, _)) => s.spent_keys().iter().map(|k| self.nfs.member(k)).collect(),
        }
    }

    /// Builds and applies a block of `own` spends and the next `queued` entries that names no one for its tips; the chain moves only
    /// if it applies.
    pub fn block(&mut self, own: &[SpendIn], queued: &[Vec<u8>], time: u64) -> Result<Built, String> {
        self.block_to(own, queued, time, [0u8; 20])
    }

    /// `block`, its tips paid to `fee_to`.
    pub fn block_to(&mut self, own: &[SpendIn], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20]) -> Result<Built, String> {
        let members: Vec<Vec<Option<NfMember>>> = queued.iter().map(|p| self.answers(p)).collect();
        let (taken, keys) = plan::<Sham>(&self.state, own, queued, &members)?;
        let mut nfs = self.nfs.clone();
        let nfw: Vec<NfWitness> = keys.iter().map(|k| nfs.insert(k)).collect();
        let input = BlockIn { prev: self.state.clone(), own: own.to_vec(), queued: queued.to_vec(), members: members.clone(), nfw: nfw.clone(), time, fee_to };
        let bytes = input.to_bytes();
        assert_eq!(BlockIn::from_bytes(&bytes).as_ref(), Some(&input), "the block program's input reads back");
        let (next, out, data) = apply::<Sham>(&self.state, own, queued, &members, &nfw, time, fee_to)?;
        assert_eq!(run::<Sham>(&bytes), Ok(out.encode()), "the block program run on its input commits the block's words");
        assert_eq!(next.nf_root, nfs.root(), "the full tree and the block agree");
        self.state = next;
        self.nfs = nfs;
        Ok(Built { out, data, taken })
    }
}
