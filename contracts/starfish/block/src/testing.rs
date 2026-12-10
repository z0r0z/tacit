//! For tests and fixtures only: `Sham`, a stand-in relation that proves nothing, and `Chain`, which builds blocks the way a leader
//! would, over the full nullifier tree (`NfTree`, feature `tree`). Nothing here may back a deployment.

pub use crate::nf_tree::NfTree;
use crate::*;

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

/// A chain as its leader sees it: the state and the full nullifier tree, under `Sham`.
#[derive(Clone)]
pub struct Chain {
    pub state: State,
    pub nfs: NfTree,
    /// The caps the next block takes deposits in under, in asset order.
    pub caps: [u64; ASSETS],
}

/// A block as built: what it commits, what it publishes, which queued entries it took (of those it read), and the block program's
/// input.
#[derive(Debug)]
pub struct Built {
    pub out: BlockOut,
    pub data: BlockData,
    pub taken: Vec<bool>,
    pub input: Vec<u8>,
}

impl Chain {
    pub fn new(chain: [u8; 32]) -> Chain {
        Chain::capped(chain, [NO_CAP; ASSETS])
    }

    /// A chain whose pools hold at most `caps` value units, in asset order, until `caps` is set again (as the landing contract's
    /// governance sets them).
    pub fn capped(chain: [u8; 32], caps: [u64; ASSETS]) -> Chain {
        Chain { state: State::genesis::<Sham>(chain), nfs: NfTree::default(), caps }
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
        self.block_skipping(&[], own, queued, time, fee_to)
    }

    /// `block_to`, passing over first the entries whose payload hashes are `skipped` (the next ones in the queue) unread.
    pub fn block_skipping(&mut self, skipped: &[[u8; 32]], own: &[SpendIn], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20]) -> Result<Built, String> {
        let members: Vec<Vec<Option<NfMember>>> = queued.iter().map(|p| self.answers(p)).collect();
        let (taken, keys) = plan::<Sham>(&self.state, &self.caps, own, skipped, queued, &members)?;
        let mut nfs = self.nfs.clone();
        let nfw: Vec<NfWitness> = keys.iter().map(|k| nfs.insert(k)).collect();
        let input = BlockIn {
            prev: self.state.clone(),
            own: own.to_vec(),
            skipped: skipped.to_vec(),
            queued: queued.to_vec(),
            members: members.clone(),
            nfw: nfw.clone(),
            time,
            fee_to,
            caps: self.caps,
        };
        let bytes = input.to_bytes();
        assert_eq!(BlockIn::from_bytes(&bytes).as_ref(), Some(&input), "the block program's input reads back");
        let (next, out, data) = apply::<Sham>(&self.state, own, skipped, queued, &members, &nfw, time, fee_to, self.caps)?;
        assert_eq!(run::<Sham>(&bytes), Ok(out.encode()), "the block program run on its input commits the block's words");
        assert_eq!(next.nf_root, nfs.root(), "the full tree and the block agree");
        self.state = next;
        self.nfs = nfs;
        Ok(Built { out, data, taken, input: bytes })
    }
}
