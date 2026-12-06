//! Builds blocks of real spends (each proven with the spend relation), runs the block program natively and in SP1's executor, checks
//! that the two commit the same words, and prints what the zkVM spent. For each size n: a block of n ETH deposits, then a block of n
//! spends of those notes (two outputs each, every other one exiting to an address). `--prove` also proves the second block
//! (compressed) and verifies the proof.
//!
//! Usage: `cargo run --release -- [sizes, default 1,4,16] [--prove]`

use p3_field::PrimeCharacteristicRing;
use sp1_sdk::{include_elf, HashableKey, ProveRequest, Prover, ProverClient, ProvingKey, SP1Stdin};
use std::time::Instant;
use tacit_block_v2::testing::NfTree;
use tacit_block_v2::{self as blk, BlockIn, Dest, SpendData, SpendIn};
use tacit_spend_v2::relation::{digest_of, word_of, SpendRelation};
use tacit_spend_v2::*;

const ELF: sp1_sdk::Elf = include_elf!("tacit-block-v2-sp1");
const Z: [u8; 32] = [0u8; 32];
const BOB: [u8; 20] = [0xb0; 20];

fn d(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

/// A spend's public words with its body hash filled in, and the statement its proof proves.
fn statement(chain: &[u8; 32], mut s: blk::Spend, data: &SpendData) -> (blk::Spend, Statement) {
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
struct Chain {
    chain: [u8; 32],
    state: blk::State,
    nfs: NfTree,
    leaves: Vec<Digest>,
}

impl Chain {
    fn new() -> Chain {
        let chain = blk::chain_binding(31337, &[0x11; 20]);
        Chain { chain, state: blk::State::genesis::<SpendRelation>(chain), nfs: NfTree::default(), leaves: vec![] }
    }

    /// The block program's input for `own`, as a leader builds it.
    fn input(&self, own: Vec<SpendIn>, time: u64) -> BlockIn {
        let (_, keys) = blk::plan::<SpendRelation>(&self.state, &own, &[], &[]).unwrap();
        let mut t = self.nfs.clone();
        let nfw = keys.iter().map(|k| t.insert(k)).collect();
        BlockIn { prev: self.state.clone(), own, queued: vec![], members: vec![], nfw, time }
    }

    /// Lands `b` natively: the chain moves.
    fn land(&mut self, b: &BlockIn) {
        let (_, keys) = blk::plan::<SpendRelation>(&b.prev, &b.own, &[], &[]).unwrap();
        for k in &keys {
            self.nfs.insert(k);
        }
        let (next, _, data) = blk::apply::<SpendRelation>(&b.prev, &b.own, &b.queued, &b.members, &b.nfw, b.time).unwrap();
        self.state = next;
        self.leaves.extend(data.outputs.iter().map(|o| digest_of(o[..32].try_into().unwrap()).unwrap()));
    }

    /// The path of the leaf at `index`, checked against the state's note root.
    fn path(&self, index: usize) -> [Digest; DEPTH] {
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

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let prove_too = args.iter().any(|a| a == "--prove");
    let sizes: Vec<usize> = args.iter().find(|a| !a.starts_with("--")).map(|s| s.split(',').map(|n| n.parse().unwrap()).collect()).unwrap_or(vec![1, 4, 16]);
    let client = ProverClient::builder().cpu().build().await;
    let eth = F::from_u32(1);
    for n in sizes {
        let mut c = Chain::new();
        // block 1: n deposits of 100 + i ETH units, one note each
        let t = Instant::now();
        let mut own = vec![];
        let mut notes = vec![];
        for i in 0..n as u32 {
            let (secret, rho, value) = (d(1000 + i), [F::from_u32(i), F::from_u32(7), F::from_u32(9)], 100 + i as u64);
            let note = Output { owner: owner_of(&secret), rho, value };
            let lf = leaf(&note.owner, &rho, eth, value);
            let memo = vec![i as u8; blk::MEMO_LEN];
            let data = SpendData { memo_hashes: [blk::memo_hash(&memo), Z], dest: Dest::None, amounts: [value, 0], salt: [i as u8; 32] };
            let s = blk::Spend { root: Z, body: Z, asset: blk::ETH_ASSET, nf: [Z, Z], out: [word_of(&lf), Z], dep: value, exit: 0, fee: 0 };
            let (s, st) = statement(&c.chain, s, &data);
            let proof = prove(&[None, None], &[Some(note), None], &st).unwrap();
            own.push(SpendIn { publics: s.publics(), proof, data });
            notes.push((secret, rho, value, lf));
        }
        let deposits = c.input(own, 1);
        c.land(&deposits);
        // block 2: each note spent: 60 to someone, the rest back, and every other spend sends 10 out to an address
        let mut own = vec![];
        for (i, (secret, rho, value, lf)) in notes.iter().enumerate() {
            let i = i as u32;
            let index = c.leaves.iter().position(|l| l == lf).unwrap();
            let input = Input { secret: *secret, rho: *rho, value: *value, index: index as u32, path: c.path(index) };
            let exit = if i % 2 == 0 { 10 } else { 0 };
            let o0 = Output { owner: owner_of(&d(2000 + i)), rho: [F::from_u32(i), F::from_u32(8), F::ONE], value: 60 };
            let o1 = Output { owner: owner_of(secret), rho: [F::from_u32(i), F::from_u32(8), F::TWO], value: value - 60 - exit };
            let leaves = [&o0, &o1].map(|o| leaf(&o.owner, &o.rho, eth, o.value));
            let memos = [vec![1u8; blk::MEMO_LEN], vec![2u8; blk::MEMO_LEN]];
            let data = SpendData {
                memo_hashes: [blk::memo_hash(&memos[0]), blk::memo_hash(&memos[1])],
                dest: if exit > 0 { Dest::Address(BOB) } else { Dest::None },
                amounts: [0, exit],
                salt: [0x80 | i as u8; 32],
            };
            let s = blk::Spend {
                root: c.state.notes.root,
                body: Z,
                asset: blk::ETH_ASSET,
                nf: [word_of(&nullifier(secret, index as u32)), Z],
                out: [word_of(&leaves[0]), word_of(&leaves[1])],
                dep: 0,
                exit,
                fee: 0,
            };
            let (s, st) = statement(&c.chain, s, &data);
            let proof = prove(&[Some(input), None], &[Some(o0), Some(o1)], &st).unwrap();
            own.push(SpendIn { publics: s.publics(), proof, data });
        }
        let spends = c.input(own, 2);
        println!("n = {n}: {} spend proofs made in {:.1} s", 2 * n, t.elapsed().as_secs_f64());
        for (name, b) in [("deposits", &deposits), ("spends", &spends)] {
            let bytes = b.to_bytes();
            let native = blk::run::<SpendRelation>(&bytes).unwrap();
            let mut stdin = SP1Stdin::new();
            stdin.write_vec(bytes.clone());
            let t = Instant::now();
            let (out, report) = client.execute(ELF, stdin).await.unwrap();
            assert_eq!(out.as_slice(), native.as_slice(), "SP1 commits what the block program does natively");
            let total = report.total_instruction_count();
            println!(
                "  block of {n} {name}: input {} KB, {} instructions ({:.1}M per spend), executed in {:.1} s",
                bytes.len() / 1024,
                total,
                total as f64 / n as f64 / 1e6,
                t.elapsed().as_secs_f64()
            );
        }
        if prove_too {
            let pk = client.setup(ELF).await.unwrap();
            let mut stdin = SP1Stdin::new();
            stdin.write_vec(spends.to_bytes());
            let t = Instant::now();
            let proof = client.prove(&pk, stdin).compressed().await.unwrap();
            let secs = t.elapsed().as_secs_f64();
            client.verify(&proof, pk.verifying_key(), None).unwrap();
            println!("  proved the block of {n} spends (compressed, CPU) in {secs:.0} s; program key {}", pk.verifying_key().bytes32());
        }
        c.land(&spends);
    }
}
