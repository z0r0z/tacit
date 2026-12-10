//! Real blocks for benches and the zkVM hosts (feature `bench`): spends proven with the relation, built into the block program's input
//! as a leader builds it. `blocks(n)` gives a block of n ETH deposits on a new chain, each buying as many shares as it pays units (the
//! first rate is one), then a block of n spends of those notes: two outputs each, every spend paying at least ETH's least fee (1,000
//! shares at that rate), and every other one exiting 10,000 shares (9,990 units, less the exit fee) to an address while the rest pay
//! twice the least, the half above it a tip that stays in the pool (the blocks name no one for their tips).
//! `blocks_for` builds the same for a given landing contract (chain id, address) and block times, to land them on it.

use crate::relation::{digest_of, word_of, SpendRelation};
use crate::*;
use p3_field::PrimeCharacteristicRing;
use tacit_block_v2::testing::NfTree;
use tacit_block_v2::{self as blk, BlockIn, Dest, SpendData, SpendIn};

const Z: [u8; 32] = [0u8; 32];
const BOB: [u8; 20] = [0xb0; 20];

fn d(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

/// A spend's public words with its body hash filled in, and the statement its proof proves.
pub fn statement(chain: &[u8; 32], mut s: blk::Spend, data: &SpendData) -> (blk::Spend, Statement) {
    s.body = blk::body_hash(&blk::body_bytes(chain, &s, data));
    let st = Statement {
        root: digest_of(&s.root).unwrap(),
        body: digest_of(&s.body).unwrap(),
        asset: F::from_u32(s.asset[31] as u32),
        nf: [digest_of(&s.nf[0]).unwrap(), digest_of(&s.nf[1]).unwrap()],
        out: [digest_of(&s.out[0]).unwrap(), digest_of(&s.out[1]).unwrap()],
        dep: s.dep,
        exit: s.exit,
        fee: s.fee,
    };
    (s, st)
}

/// The chain as a leader keeps it: the state, the full nullifier tree and every note leaf in tree order.
pub struct Chain {
    pub chain: [u8; 32],
    pub state: blk::State,
    nfs: NfTree,
    pub leaves: Vec<Digest>,
}

impl Default for Chain {
    fn default() -> Chain {
        Chain::new(31337, &[0x11; 20])
    }
}

impl Chain {
    /// A new chain for the landing contract at `lander` on chain `chain_id`.
    pub fn new(chain_id: u64, lander: &[u8; 20]) -> Chain {
        let chain = blk::chain_binding(chain_id, lander);
        Chain { chain, state: blk::State::genesis::<SpendRelation>(chain), nfs: NfTree::default(), leaves: vec![] }
    }

    /// The block program's input for `own`, as a leader builds it.
    pub fn input(&self, own: Vec<SpendIn>, time: u64) -> BlockIn {
        let (_, keys) = blk::plan::<SpendRelation>(&self.state, &[blk::NO_CAP; blk::ASSETS], &own, &[], &[], &[]).unwrap();
        let mut t = self.nfs.clone();
        let nfw = keys.iter().map(|k| t.insert(k)).collect();
        BlockIn { prev: self.state.clone(), own, skipped: vec![], queued: vec![], members: vec![], nfw, time, fee_to: [0u8; 20], caps: [blk::NO_CAP; blk::ASSETS] }
    }

    /// Lands `b` natively: the chain moves.
    pub fn land(&mut self, b: &BlockIn) {
        let (_, keys) = blk::plan::<SpendRelation>(&b.prev, &b.caps, &b.own, &[], &[], &[]).unwrap();
        for k in &keys {
            self.nfs.insert(k);
        }
        let (next, _, data) = blk::apply::<SpendRelation>(&b.prev, &b.own, &b.skipped, &b.queued, &b.members, &b.nfw, b.time, b.fee_to, b.caps).unwrap();
        self.state = next;
        self.leaves.extend(data.outputs.iter().map(|o| digest_of(o[..32].try_into().unwrap()).unwrap()));
    }

    /// The path of the leaf at `index`, checked against the state's note root.
    pub fn path(&self, index: usize) -> [Digest; DEPTH] {
        let z = zeros();
        let mut level = self.leaves.clone();
        let mut path = [z[0]; DEPTH];
        let mut i = index;
        for (h, p) in path.iter_mut().enumerate() {
            *p = *level.get(i ^ 1).unwrap_or(&z[h]);
            level = level.chunks(2).map(|c| node(&c[0], c.get(1).unwrap_or(&z[h]))).collect();
            i >>= 1;
        }
        assert_eq!(word_of(&level[0]), self.state.notes.root, "the tree a leader keeps is the state's");
        path
    }
}

/// Every memo `blocks_for(n, ..)` writes, by which its outputs' memo hashes can be read back to the memos themselves.
pub fn memos(n: usize) -> Vec<Vec<u8>> {
    let mut m: Vec<Vec<u8>> = (0..n).map(|i| vec![i as u8; blk::MEMO_LEN]).collect();
    m.push(vec![1u8; blk::MEMO_LEN]);
    m.push(vec![2u8; blk::MEMO_LEN]);
    m
}

/// A block of n ETH deposits (100,000 + i units each, one note each) on a new chain, then a block of n spends of those notes.
pub fn blocks(n: usize) -> (BlockIn, BlockIn) {
    blocks_for(n, 31337, &[0x11; 20], [1, 2])
}

/// `blocks(n)` for the landing contract at `lander` on chain `chain_id`, the two blocks at `times`.
pub fn blocks_for(n: usize, chain_id: u64, lander: &[u8; 20], times: [u64; 2]) -> (BlockIn, BlockIn) {
    let eth = F::from_u32(1);
    let mut c = Chain::new(chain_id, lander);
    let mut own = vec![];
    let mut notes = vec![];
    for i in 0..n as u32 {
        let (secret, rho, value) = (d(1000 + i), [F::from_u32(i), F::from_u32(7), F::from_u32(9), F::from_u32(i), F::from_u32(3), F::from_u32(4)], 100_000 + i as u64);
        let note = Output { owner: test_owner(&secret), rho, value };
        let lf = leaf(&note.owner, &rho, eth, value);
        let memo = vec![i as u8; blk::MEMO_LEN];
        let data = SpendData { memo_hashes: [blk::memo_hash(&memo), Z], dest: Dest::None, amounts: [value, 0], salt: [i as u8; 32] };
        let s = blk::Spend { root: Z, body: Z, asset: blk::ETH_ASSET, nf: [Z, Z], out: [word_of(&lf), Z], dep: value, exit: 0, fee: 0 };
        let (s, st) = statement(&c.chain, s, &data);
        let proof = prove(&[None, None], &[Some(note), None], &st).unwrap();
        own.push(SpendIn { publics: s.publics(), proof, data });
        notes.push((secret, rho, value, lf));
    }
    let deposits = c.input(own, times[0]);
    c.land(&deposits);
    let mut own = vec![];
    for (i, (secret, rho, value, lf)) in notes.iter().enumerate() {
        let i = i as u32;
        let index = c.leaves.iter().position(|l| l == lf).unwrap();
        let input = Input { spend: *secret, bind_hash: bind_hash(&test_bind(&secret)), rho: *rho, value: *value, index: index as u32, path: c.path(index) };
        // after the deposits the rate is one: 10,000 shares are worth 10,000 units and pay 9,990 less the exit fee
        let (exit, paid, fee) = if i % 2 == 0 { (10_000, 9_990, 1_000) } else { (0, 0, 2_000) };
        let o0 = Output { owner: test_owner(&d(2000 + i)), rho: [F::from_u32(i), F::from_u32(8), F::ONE, F::from_u32(i), F::from_u32(5), F::ONE], value: 60 };
        let o1 = Output { owner: test_owner(&secret), rho: [F::from_u32(i), F::from_u32(8), F::TWO, F::from_u32(i), F::from_u32(5), F::TWO], value: value - 60 - exit - fee };
        let leaves = [&o0, &o1].map(|o| leaf(&o.owner, &o.rho, eth, o.value));
        let memos = [vec![1u8; blk::MEMO_LEN], vec![2u8; blk::MEMO_LEN]];
        let data = SpendData {
            memo_hashes: [blk::memo_hash(&memos[0]), blk::memo_hash(&memos[1])],
            dest: if exit > 0 { Dest::Address(BOB) } else { Dest::None },
            amounts: [0, paid],
            salt: [0x80 | i as u8; 32],
        };
        let s = blk::Spend {
            root: c.state.notes.root,
            body: Z,
            asset: blk::ETH_ASSET,
            nf: [word_of(&nullifier(&nullifier_key(&secret), index as u32)), Z],
            out: [word_of(&leaves[0]), word_of(&leaves[1])],
            dep: 0,
            exit,
            fee,
        };
        let (s, st) = statement(&c.chain, s, &data);
        let proof = prove(&[Some(input), None], &[Some(o0), Some(o1)], &st).unwrap();
        own.push(SpendIn { publics: s.publics(), proof, data });
    }
    let spends = c.input(own, times[1]);
    (deposits, spends)
}
