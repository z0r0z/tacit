use super::*;
use std::collections::{HashMap, HashSet};
use tacit_block_v2::testing::{sham_proof, sham_spend, NfTree};
use tacit_block_v2::{self as blk, chain_binding, BlockData, BlockOut, Dest, NfMember, Relation, SpendData, State, MEMO_LEN, MIN_POOL_FEE, TREE_DEPTH};
use tacit_spend_v2::relation::{digest_of, word_of, SpendRelation};
use tacit_spend_v2::{leaf, nullifier, Digest};

const ETH: u32 = 1;
const TAC: u32 = 2;
const REFUND: [u8; 20] = [0xee; 20];
const OUT_TO: [u8; 20] = [0xb0; 20];

fn chain() -> [u8; 32] {
    chain_binding(31337, &[0x11; 20])
}

/// The spend relation's note tree and digests with a stand-in proof (SHA-256 of the public values): the block program runs as it
/// does for real spends, and every spend's witness is checked with the spend crate's `check` before it is given the stand-in.
struct Checked;

impl Relation for Checked {
    const ID: [u8; 32] = *b"wallet tests: real tree, no zk!!";

    fn canonical(w: &[u8; 32]) -> bool {
        <SpendRelation as Relation>::canonical(w)
    }

    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        <SpendRelation as Relation>::node(a, b)
    }

    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        <SpendRelation as Relation>::zeros()
    }

    fn verify(publics: &[[u8; 32]; blk::PUBLICS], proof: &[u8]) -> bool {
        proof == sham_proof(publics)
    }
}

/// A draft checked against the spend crate's constraints and given the stand-in proof.
fn sham(d: &Draft) -> Built {
    d.check().expect("the witness proves the statement");
    d.finish(sham_proof(&d.spend.publics()))
}

fn tac(s: &State) -> Terms {
    Terms::pool(s.pool, s.shares, MIN_POOL_FEE as u64)
}

/// ETH as the block program treats it today: value units, any fee.
fn eth() -> Terms {
    Terms::plain(0)
}

/// A leader: the chain's state and full nullifier tree, the memos it was handed (by their hashes), and every block it landed.
struct Leader {
    state: State,
    nfs: NfTree,
    memos: HashMap<[u8; 32], Vec<u8>>,
    blocks: Vec<Published>,
    data: Vec<BlockData>,
    time: u64,
}

impl Leader {
    fn new() -> Leader {
        Leader { state: State::genesis::<Checked>(chain()), nfs: NfTree::default(), memos: HashMap::new(), blocks: vec![], data: vec![], time: 1_800_000_000 }
    }

    fn answers<R: Relation>(&self, payload: &[u8]) -> Vec<Option<NfMember>> {
        match blk::forced_spend::<R>(payload) {
            None => vec![],
            Some((s, _)) => s.spent_keys().iter().map(|k| self.nfs.member(k)).collect(),
        }
    }

    /// Lands a block of `own` spends and the `queued` entries after them: its words and which entries it took.
    fn land<R: Relation>(&mut self, own: &[&Built], queued: &[Vec<u8>]) -> Result<(BlockOut, Vec<bool>), String> {
        for b in own {
            for m in &b.memos {
                self.memos.insert(blk::memo_hash(m), m.clone());
            }
        }
        for p in queued {
            if let Some(f) = blk::forced_parts(p) {
                for m in f.memos {
                    self.memos.insert(blk::memo_hash(m), m.to_vec());
                }
            }
        }
        let spends: Vec<_> = own.iter().map(|b| b.spend.clone()).collect();
        let members: Vec<_> = queued.iter().map(|p| self.answers::<R>(p)).collect();
        let (taken, keys) = blk::plan::<R>(&self.state, &spends, queued, &members)?;
        let mut nfs = self.nfs.clone();
        let nfw: Vec<_> = keys.iter().map(|k| nfs.insert(k)).collect();
        let (next, out, data) = blk::apply::<R>(&self.state, &spends, queued, &members, &nfw, self.time)?;
        let memos = data.outputs.iter().map(|o| self.memos[&o[32..]].clone()).collect();
        self.blocks.push(Published::from_block(&data, memos, Some(next.notes.root))?);
        self.data.push(data);
        (self.state, self.nfs) = (next, nfs);
        self.time += 12;
        Ok((out, taken))
    }
}

/// Alice, Bob and Carol on one chain, through three blocks:
/// 1. Alice deposits TAC twice and ETH once, Bob deposits ETH, and Carol's ETH deposit comes through the queue.
/// 2. Alice sends TAC to Bob from both her TAC notes and exits ETH (free); Bob sends ETH to Alice, paying whoever lands the block.
/// 3. Carol sends ETH to Bob, and Bob's TAC exit comes through the queue, at the rate the TAC fees raised.
struct World {
    leader: Leader,
    alice: Wallet,
    bob: Wallet,
    carol: Wallet,
    /// Every spend landed, by name.
    spends: HashMap<&'static str, Built>,
}

impl World {
    fn scan(&mut self) {
        let b = self.leader.blocks.last().unwrap();
        for w in [&mut self.alice, &mut self.bob, &mut self.carol] {
            w.scan(b).unwrap();
        }
    }
}

fn world() -> World {
    let mut w = World { leader: Leader::new(), alice: Wallet::new(&[1; 32], chain()), bob: Wallet::new(&[2; 32], chain()), carol: Wallet::new(&[3; 32], chain()), spends: HashMap::new() };
    let t = tac(&w.leader.state);
    let a1 = sham(&w.alice.deposit(TAC, &t, t.bought(600_000_000, 0), 600_000_000, 0, 0, REFUND).unwrap());
    let a2 = sham(&w.alice.deposit(TAC, &t, t.bought(500_000_000, 0), 500_000_000, 0, 0, REFUND).unwrap());
    let a3 = sham(&w.alice.deposit(ETH, &eth(), 300_000_000, 300_000_000, 0, 0, REFUND).unwrap());
    let b1 = sham(&w.bob.deposit(ETH, &eth(), 200_000_000, 200_000_000, 0, 0, REFUND).unwrap());
    let c1 = sham(&w.carol.deposit(ETH, &eth(), 70_000_000, 70_000_000, 0, 0, REFUND).unwrap());
    let (out, taken) = w.leader.land::<Checked>(&[&a1, &a2, &a3, &b1], std::slice::from_ref(&c1.payload)).unwrap();
    assert_eq!((taken, out.eth_fees), (vec![true], 0));
    w.scan();

    let t = tac(&w.leader.state);
    let s1 = sham(&w.alice.send(TAC, &t, &w.bob.address().clone(), 1_000_000_000, t.min_fee_shares()).unwrap());
    let e1 = sham(&w.alice.exit(ETH, &eth(), OUT_TO, 100_000_000, 0).unwrap());
    let s2 = sham(&w.bob.send(ETH, &eth(), &w.alice.address().clone(), 50_000_000, 1_000).unwrap());
    let (out, _) = w.leader.land::<Checked>(&[&s1, &e1, &s2], &[]).unwrap();
    assert_eq!(out.eth_fees, 1_000, "Bob's ETH fee is owed to whoever lands the block");
    w.scan();

    let t = tac(&w.leader.state);
    assert!(t.paid_out(400_000_000) > 400_000_000 * 9_990 / 10_000, "the fees raised the rate");
    let x = sham(&w.bob.exit(TAC, &t, OUT_TO, 400_000_000, t.min_fee_shares()).unwrap());
    let s3 = sham(&w.carol.send(ETH, &eth(), &w.bob.address().clone(), 60_000_000, 0).unwrap());
    let (_, taken) = w.leader.land::<Checked>(&[&s3], std::slice::from_ref(&x.payload)).unwrap();
    assert_eq!(taken, vec![true], "the queue's entry is taken");
    w.scan();
    for (k, v) in [("a1", a1), ("a2", a2), ("a3", a3), ("b1", b1), ("c1", c1), ("s1", s1), ("e1", e1), ("s2", s2), ("x", x), ("s3", s3)] {
        w.spends.insert(k, v);
    }
    w
}

fn values(w: &Wallet, asset: u32) -> Vec<(u64, bool)> {
    let mut v: Vec<_> = w.notes().iter().filter(|n| n.asset == asset).map(|n| (n.value, n.spent.is_some())).collect();
    v.sort();
    v
}

// ──────────────────── memos ────────────────────

#[test]
fn a_memo_opens_for_its_recipient() {
    let alice = Keys::from_seed(&[1; 32]);
    for (i, v) in [0, 1, 123_456_789_012_345_678, u64::MAX].into_iter().enumerate() {
        let (memo, s) = seal(alice.address(), v, &[i as u8; 32]);
        assert_eq!(memo.len(), MEMO_LEN);
        let o = open(&alice, &memo).expect("it opens");
        assert_eq!((o.value, o.shared), (v, s));
        assert_eq!(o.rho(), rho(&s));
    }
}

#[test]
fn a_memo_opens_for_no_one_else() {
    let (alice, bob) = (Keys::from_seed(&[1; 32]), Keys::from_seed(&[2; 32]));
    let (memo, _) = seal(alice.address(), 42, &[9; 32]);
    assert!(open(&bob, &memo).is_none());
    // Bob's memo keys beside Alice's owner key: Bob opens the memo, but the leaf names Alice's owner key, so his scan passes it over
    let mixed = Address::new(&word_of(&alice.owner), bob.address().scan_key(), bob.address().kem_key()).unwrap();
    let (memo, s) = seal(&mixed, 42, &[9; 32]);
    let o = open(&bob, &memo).unwrap();
    assert_eq!(o.shared, s);
    let lf = leaf(&alice.owner, &rho(&s), F::from_u32(TAC), 42);
    assert!(ASSETS.iter().all(|a| leaf(&bob.owner, &o.rho(), F::from_u32(*a), 42) != lf));
}

#[test]
fn a_changed_memo_opens_for_no_one() {
    let alice = Keys::from_seed(&[1; 32]);
    let (memo, _) = seal(alice.address(), 42, &[9; 32]);
    // every part: ciphertext, ephemeral key (its sign byte and x), value, tag and pad
    for at in [0, 1, 543, 1087, 1088, 1089, 1120, 1121, 1128, 1129, 1144, 1145, 1151] {
        for bit in [0, 7] {
            let mut bad = memo.clone();
            bad[at] ^= 1 << bit;
            assert!(open(&alice, &bad).is_none(), "byte {at} bit {bit}");
        }
    }
    assert!(open(&alice, &memo[1..]).is_none());
    assert!(open(&alice, &[memo.as_slice(), &[0]].concat()).is_none());
    assert!(open(&alice, &[0u8; MEMO_LEN]).is_none());
}

#[test]
fn every_memo_is_made_the_same_way() {
    let (alice, bob) = (Keys::from_seed(&[1; 32]), Keys::from_seed(&[2; 32]));
    let (a, _) = seal(alice.address(), 7, &[5; 32]);
    let (b, _) = seal(bob.address(), 7, &[6; 32]);
    assert_eq!(a.len(), b.len());
    // one entropy and recipient give one memo; other entropy gives a fresh one in every part
    assert_eq!(seal(alice.address(), 7, &[5; 32]).0, a);
    let (c, _) = seal(alice.address(), 7, &[8; 32]);
    assert!(a[..1088] != c[..1088] && a[1088..1121] != c[1088..1121] && a[1121..] != c[1121..]);
}

/// Fixed vectors: the keys of seed 07…07 and a memo of 123,456,789 to them with entropy 09…09. `vectors.mjs` works out the same
/// values with noble's secp256k1 and ML-KEM-768 (the dapp's vendored copies), all but the owner key and the address, which need
/// Poseidon2.
#[test]
fn fixed_vectors() {
    let keys = Keys::from_seed(&[7; 32]);
    let a = keys.address();
    let h = |b: &[u8]| hex(&sha256(&[b]));
    let secret = keys.secret.map(|x| x.to_string()).join(" ");
    assert_eq!(secret, "314271485 95950990 617308498 1058280305 1040233979 1803321624 1080527644 1542096777");
    assert_eq!(hex(a.scan_key()), "0349aeef329bbc7c14fdc0196e7bd03e5cc7091ad57e667b7e551a41e033e0f7e0");
    assert_eq!(h(a.kem_key()), "c8d24b2ecc93fd0d604580a1dd786ab3f2b2a2189ec587c6ab65ec93b11bf4be");
    assert_eq!(hex(&word_of(&keys.owner)), "312cc4fa1ae9a62312280e133e9c186f635ad5d84c89db627e0d42426dd834f7");
    assert_eq!(h(&a.to_bytes()), "194fba95fa60e8b1960cbef7d73ca5b241c8152b5f17f27704d96ddab321956e");
    let (memo, s) = seal(a, 123_456_789, &[9; 32]);
    assert_eq!(h(&memo), "ba94c79957943bc37deda2b52029fcd42af850324c1b90ca8ae4e65d0da66cb6");
    assert_eq!(hex(&s), "b489e3b979e4169bb799880add27c00db7b7eb95d9386156a639ea50de07481d");
    assert_eq!(rho(&s).map(|x| x.to_string()).join(" "), "919729587 781732240 2119997164");
}

// ──────────────────── keys and addresses ────────────────────

#[test]
fn keys_come_from_the_seed_alone() {
    let (a, again, b) = (Keys::from_seed(&[1; 32]), Keys::from_seed(&[1; 32]), Keys::from_seed(&[2; 32]));
    assert_eq!(a.address(), again.address());
    assert_eq!((a.secret, a.spend_key), (again.secret, again.spend_key));
    assert_ne!(a.address(), b.address());
    assert_ne!(a.secret, b.secret);
    assert_eq!(a.owner, tacit_spend_v2::owner_of(&a.secret));
    assert_eq!(a.address().kem_key().len(), 1184);
}

#[test]
fn an_address_reads_back_and_is_checked() {
    let a = Keys::from_seed(&[1; 32]).address().clone();
    let bytes = a.to_bytes();
    assert_eq!(bytes.len(), keys::ADDRESS_LEN);
    assert_eq!(Address::from_bytes(&bytes).unwrap(), a);
    let text = a.encode();
    assert!(text.starts_with("tacit2:01") && text.len() == 7 + 2 * keys::ADDRESS_LEN);
    assert_eq!(text.parse::<Address>().unwrap(), a);
    assert_eq!(Address::decode(&text.to_uppercase()).unwrap(), a, "either case");
    // a typo anywhere fails the checksum
    for at in [8, 20, 100, 1000, 2500] {
        let mut t = text.clone().into_bytes();
        t[at] = if t[at] == b'0' { b'1' } else { b'0' };
        assert!(Address::decode(std::str::from_utf8(&t).unwrap()).is_err(), "char {at}");
    }
    assert!(Address::decode(&text[1..]).is_err());
    assert!(Address::from_bytes(&bytes[1..]).is_err());
    let mut v2 = bytes.clone();
    v2[0] = 2;
    assert!(Address::from_bytes(&v2).is_err());
    // keys that are no keys, with a good checksum
    let with = |at: usize, x: u8| {
        let mut b = bytes[..bytes.len() - 4].to_vec();
        b[at] = x;
        let sum = sha256(&[b"tacit-v2-address", &b]);
        b.extend_from_slice(&sum[..4]);
        Address::from_bytes(&b)
    };
    assert!(with(1, 0x7f).is_err(), "an owner key word at KoalaBear's modulus");
    assert!(with(33, 0x04).is_err(), "a scan key that is not compressed");
    assert!(Address::new(&word_of(&a.owner()), &[0u8; 33], a.kem_key()).is_err(), "the identity");
    let mut kem = a.kem_key().to_vec();
    kem[0] = 0xff;
    kem[1] = 0xff;
    assert!(Address::new(&word_of(&a.owner()), a.scan_key(), &kem).is_err(), "a coefficient past ML-KEM's modulus");
}

// ──────────────────── terms ────────────────────

/// The terms' arithmetic is the block program's: at an uneven rate, what `bought`, `paid_out` and `min_fee_shares` give is taken, and
/// one share or unit past it is refused (the block crate's own stand-in relation, which takes any leaves).
#[test]
fn the_terms_are_the_block_programs() {
    use tacit_block_v2::testing::Chain;
    use tacit_block_v2::{Spend, TAC_ASSET};
    let mut c = Chain::new(chain());
    (c.state.pool, c.state.shares) = (1_234_567_890_123, 987_654_321_007);
    let t = tac(&c.state);
    let z = [0u8; 32];
    let word = |n: u64| blk::body_hash(&n.to_be_bytes());
    let takes = |s: Spend, d: SpendData| c.clone().block(&[sham_spend(&c.state.chain, s, &d).1], &[], 1).is_ok();
    let deposit = |shares: u64, paid: u64| {
        let s = Spend { root: z, body: z, asset: TAC_ASSET, nf: [z; 2], out: [word(1), z], dep: shares, exit: 0, fee: 0 };
        takes(s, SpendData { memo_hashes: [word(2), z], dest: Dest::None, amounts: [paid, 0], salt: [1; 32] })
    };
    let spend = |exit: u64, paid: u64, fee: u64| {
        let s = Spend { root: c.state.notes.root, body: z, asset: TAC_ASSET, nf: [word(3), z], out: [word(4), z], dep: 0, exit, fee };
        let dest = if exit > 0 { Dest::Address(OUT_TO) } else { Dest::None };
        takes(s, SpendData { memo_hashes: [word(5), z], dest, amounts: [0, paid], salt: [2; 32] })
    };
    for amount in [1_000u64, 123_456_789, 10_000_000_000] {
        let shares = t.bought(amount, 0);
        assert!(deposit(shares, amount) && !deposit(shares + 1, amount), "{amount}");
        assert!(t.covers(amount, shares) && !t.covers(amount, shares + 1));
        assert!(t.bought(amount, 50) < shares && deposit(t.bought(amount, 50), amount));
        let fee = t.min_fee_shares();
        let paid = t.paid_out(amount);
        assert!(spend(amount, paid, fee) && !spend(amount, paid + 1, fee), "{amount}");
        let fewest = t.exit_shares(paid).unwrap();
        assert!(fewest <= amount && t.pays(paid, fewest) && !t.pays(paid, fewest - 1) && spend(fewest, paid, fee));
    }
    let fee = t.min_fee_shares();
    assert!(spend(0, 0, fee) && !spend(0, 0, fee - 1));
    assert!(t.worth_at_least(fee, MIN_POOL_FEE as u64) && !t.worth_at_least(fee - 1, MIN_POOL_FEE as u64));
    // at the edges of u64, nothing overflows
    let edge = Terms::pool(u64::MAX, u64::MAX, u64::MAX);
    assert_eq!((edge.bought(u64::MAX, 0), edge.paid_out(u64::MAX), edge.min_fee_shares()), (0, 0, u64::MAX));
    assert!(!edge.worth_at_least(u64::MAX, u64::MAX) && !edge.pays(1, u64::MAX) && edge.exit_shares(u64::MAX).is_none());
    assert_eq!(Terms::plain(0).paid_out(77), 77);
    assert_eq!(Terms::plain(0).exit_shares(77), Some(77));
    assert_eq!(Terms::plain(1_000).min_fee_shares(), 1_000);
}

// ──────────────────── the note tree ────────────────────

/// Appends in parts of every shape, empty ones included: the frontier's root is the block program's (`Notes::append` with the spend
/// relation), and every leaf's path, made when it went in and moved by each later append, reaches the root after each.
#[test]
fn every_path_follows_the_tree() {
    let mut tree = Tree::default();
    let mut notes = blk::Notes::empty::<SpendRelation>();
    let mut paths: Vec<(Digest, u64, [Digest; TREE_DEPTH])> = vec![];
    let mut n = 0u32;
    for k in [1usize, 2, 0, 5, 1, 7, 16, 3, 1, 0, 9] {
        let leaves: Vec<Digest> = (0..k).map(|i| core::array::from_fn(|j| F::from_u32(1000 * (n + i as u32) + j as u32))).collect();
        let start = tree.len;
        let touched = tree.append(&leaves).unwrap();
        notes.append::<SpendRelation>(&leaves.iter().map(word_of).collect::<Vec<_>>()).unwrap();
        assert_eq!((word_of(&tree.root), tree.len), (notes.root, notes.len));
        for (_, p, path) in &mut paths {
            touched.update(*p, path);
        }
        for (i, lf) in leaves.iter().enumerate() {
            paths.push((*lf, start + i as u64, touched.path(start + i as u64)));
        }
        for (lf, p, path) in &paths {
            assert_eq!(tree::root_of(lf, *p, path), tree.root, "leaf {p} after {} leaves", tree.len);
        }
        n += k as u32;
    }
    assert_eq!(paths.len(), 45);
}

// ──────────────────── scanning, building, recovery ────────────────────

#[test]
fn each_wallet_finds_its_own_notes_and_no_others() {
    let w = world();
    // every output of every block is exactly one wallet's: each spend's two outputs went to its sender or its recipient
    let mine = |x: &Wallet| x.notes().iter().map(|n| n.position).collect::<HashSet<_>>();
    let (a, b, c) = (mine(&w.alice), mine(&w.bob), mine(&w.carol));
    assert!(a.is_disjoint(&b) && a.is_disjoint(&c) && b.is_disjoint(&c));
    assert_eq!(a.len() + b.len() + c.len(), w.leader.state.notes.len as usize);
    // what each holds, TAC in shares and ETH in units; the zero-value notes are deposits' and exits' second outputs
    assert_eq!(values(&w.alice, TAC), vec![(0, false), (0, false), (99_800_000, false), (500_000_000, true), (600_000_000, true)]);
    assert_eq!(values(&w.alice, ETH), vec![(0, false), (0, false), (50_000_000, false), (200_000_000, false), (300_000_000, true)]);
    assert_eq!(values(&w.bob, ETH), vec![(0, false), (60_000_000, false), (149_999_000, false), (200_000_000, true)]);
    let bob_tac = values(&w.bob, TAC);
    assert_eq!(bob_tac.len(), 3);
    assert_eq!(bob_tac[2], (1_000_000_000, true), "Bob's TAC note, spent by his exit");
    assert_eq!(values(&w.carol, ETH), vec![(0, false), (10_000_000, false), (70_000_000, true)]);
    assert_eq!(w.carol.balance(TAC), 0);
    // every note's path reaches the chain's root, and its nullifier is the one the spend crate gives its position
    for x in [&w.alice, &w.bob, &w.carol] {
        assert_eq!(word_of(&x.tree().root), w.leader.state.notes.root);
        assert_eq!(x.height(), 3);
        for n in x.notes() {
            assert_eq!(word_of(&tree::root_of(&digest_of(&n.leaf).unwrap(), n.position, n.path())), w.leader.state.notes.root);
            assert_eq!(n.nullifier, word_of(&nullifier(&x.keys.secret, n.position as u32)));
        }
    }
    // the spent marks are the published nullifiers: Alice's three, Bob's two, Carol's one
    let spent = |x: &Wallet| x.notes().iter().filter(|n| n.spent.is_some()).count();
    assert_eq!((spent(&w.alice), spent(&w.bob), spent(&w.carol)), (3, 2, 1));
    // Bob's exit is among the block's exits as its spend states it, at the rate before block 3 less 10 bps
    let x = &w.spends["x"];
    assert_eq!(w.leader.data[2].exits, vec![blk::exit_record(&blk::TAC_ASSET, x.spend.data.amounts[1], &OUT_TO)]);
}

#[test]
fn a_wallet_restored_from_the_seed_alone_reaches_the_same_state() {
    let w = world();
    for (seed, live) in [([1u8; 32], &w.alice), ([2; 32], &w.bob), ([3; 32], &w.carol)] {
        let mut restored = Wallet::new(&seed, chain());
        for b in &w.leader.blocks {
            // as the landing contract's calldata carries the lists
            let lists = Published::from_lists(&b.leaves.concat(), &b.memos.concat(), &b.nullifiers, &b.deposits.concat(), b.root).unwrap();
            assert_eq!(&lists, b);
            restored.scan(&lists).unwrap();
        }
        assert_eq!(restored.notes(), live.notes());
        assert_eq!(restored.tree(), live.tree());
        assert_eq!(restored.height(), live.height());
    }
    // a block out of order, or with a root that is not the chain's, is refused and changes nothing
    let mut fresh = Wallet::new(&[1; 32], chain());
    assert!(fresh.scan(&w.leader.blocks[1]).is_err());
    let mut wrong = w.leader.blocks[0].clone();
    wrong.root = Some([1; 32]);
    assert!(fresh.scan(&wrong).is_err());
    assert_eq!((fresh.notes().len(), fresh.height(), fresh.tree().len), (0, 0, 0));
}

#[test]
fn one_spend_builds_the_same_and_another_shares_no_randomness() {
    let w = world();
    let t = tac(&w.leader.state);
    let send = |value: u64| w.alice.send(TAC, &t, w.carol.address(), value, t.min_fee_shares()).unwrap();
    let (one, again, other) = (send(1_000), send(1_000), send(1_001));
    assert_eq!((&one.spend, &one.data, &one.memos), (&again.spend, &again.data, &again.memos));
    assert_ne!(one.data.salt, other.data.salt);
    for k in 0..2 {
        assert!(one.memos[k][..1088] != other.memos[k][..1088] && one.memos[k][1088..1121] != other.memos[k][1088..1121]);
    }
}

#[test]
fn every_builder_passes_check_and_the_block_takes_it() {
    let mut w = world();
    let t = tac(&w.leader.state);
    assert!(w.alice.send(TAC, &t, w.bob.address(), 1, t.min_fee_shares() - 1).is_err(), "less than the least fee");
    assert!(w.alice.send(ETH, &eth(), w.bob.address(), 1_000_000_000, 0).is_err(), "more than two notes hold");
    assert!(w.alice.deposit(TAC, &t, 1_000, 1_000, 0, 0, REFUND).is_err(), "shares the amount does not buy at a risen rate");
    assert!(Wallet::new(&[4; 32], chain()).send(ETH, &eth(), w.bob.address(), 0, 0).is_err(), "a wallet with no notes");
    // a send from two notes, an exit and a deposit, each through the bytes a leader or the queue takes
    let send = sham(&w.alice.send(ETH, &eth(), w.carol.address(), 230_000_000, 7).unwrap());
    let exit = sham(&w.bob.exit(TAC, &t, OUT_TO, 100_000_000, t.min_fee_shares() + 5).unwrap());
    let d = w.carol.deposit(TAC, &t, t.bought(80_000_000, 10), 80_000_000, 0, 0, REFUND).unwrap();
    let dep = sham(&d);
    let call = d.deposit.unwrap();
    assert_eq!((call.shares, call.amount, call.body), (d.spend.dep, 80_000_000, d.spend.body));
    for b in [&send, &exit, &dep] {
        let (s, f) = blk::forced_spend::<Checked>(&b.payload).expect("the payload reads back as the spend");
        assert_eq!((s.publics(), &f.data, &b.payload[f.proof.0..f.proof.1]), (b.spend.publics, &b.spend.data, &b.spend.proof[..]));
    }
    let queued: Vec<Vec<u8>> = [&send, &exit, &dep].iter().map(|b| b.payload.clone()).collect();
    let (out, taken) = w.leader.land::<Checked>(&[], &queued).unwrap();
    assert_eq!(taken, vec![true; 3]);
    assert_eq!(out.eth_fees, 7);
    assert_eq!(w.leader.data[3].deposits, vec![call.record()]);
    w.scan();
    assert_eq!(values(&w.carol, ETH).iter().filter(|v| v.0 == 230_000_000).count(), 1);
    assert_eq!(w.carol.unspent(TAC).map(|n| n.value).max(), Some(d.spend.dep));
}

#[test]
fn a_pending_deposit_is_rebuilt_from_its_record() {
    let mut w = world();
    let t = tac(&w.leader.state);
    let (shares, amount) = (t.bought(90_000_000, 20), 90_000_000);
    let nonce = w.alice.deposit_nonce(TAC, shares, amount, 300).unwrap();
    let made = w.alice.deposit(TAC, &t, shares, amount, 300, nonce, REFUND).unwrap();
    let record = made.deposit.unwrap().record();
    // the wallet's state is lost: the seed and the published blocks find the spend again from the deposit's record
    let mut restored = Wallet::new(&[1; 32], chain());
    for b in &w.leader.blocks {
        restored.scan(b).unwrap();
    }
    assert!(restored.find_deposit(&record, &[0, 100], 0..4, REFUND).is_none(), "not with other fees");
    let again = restored.find_deposit(&record, &[0, 300], 0..4, REFUND).expect("found");
    assert_eq!(sham(&again), sham(&made));
    assert!(w.bob.find_deposit(&record, &[0, 300], 0..4, REFUND).is_none(), "not another wallet's");
    w.leader.land::<Checked>(&[&sham(&again)], &[]).unwrap();
    w.scan();
    restored.scan(w.leader.blocks.last().unwrap()).unwrap();
    assert_eq!(restored.notes(), w.alice.notes());
    // the same deposit once more takes the next nonce: the body of this one is landed
    assert_eq!(w.alice.deposit_nonce(TAC, shares, amount, 300).unwrap(), nonce + 1);
}

/// Real proofs: a deposit, then a send of its note, each proven by the spend crate's prover and landed by the block program with
/// the spend relation itself.
#[cfg(feature = "prove")]
#[test]
fn real_proofs_land() {
    use tacit_spend_v2::relation::SpendRelation as R;
    let mut leader = Leader::new();
    leader.state = State::genesis::<R>(chain());
    let (mut alice, mut bob) = (Wallet::new(&[1; 32], chain()), Wallet::new(&[2; 32], chain()));
    let t = tac(&leader.state);
    let t0 = std::time::Instant::now();
    let dep = alice.deposit(TAC, &t, 400_000_000, 400_000_000, 0, 0, REFUND).unwrap().prove().unwrap();
    println!("deposit proven in {} ms, {} bytes", t0.elapsed().as_millis(), dep.spend.proof.len());
    leader.land::<R>(&[&dep], &[]).unwrap();
    for x in [&mut alice, &mut bob] {
        x.scan(leader.blocks.last().unwrap()).unwrap();
    }
    let t = tac(&leader.state);
    let t0 = std::time::Instant::now();
    let send = alice.send(TAC, &t, bob.address(), 150_000_000, t.min_fee_shares()).unwrap().prove().unwrap();
    println!("send proven in {} ms, {} bytes", t0.elapsed().as_millis(), send.spend.proof.len());
    let mut bad = send.spend.clone();
    bad.data.salt[0] ^= 1;
    assert!(leader.land::<R>(&[&Built { spend: bad, ..send.clone() }], &[]).is_err(), "the body is bound");
    let (_, taken) = leader.land::<R>(&[], std::slice::from_ref(&send.payload)).unwrap();
    assert_eq!(taken, vec![true], "the queue's entry, its proof checked, is taken");
    for x in [&mut alice, &mut bob] {
        x.scan(leader.blocks.last().unwrap()).unwrap();
    }
    assert_eq!(bob.balance(TAC), 150_000_000);
    assert_eq!(alice.balance(TAC), 400_000_000 - 150_000_000 - t.min_fee_shares() as u128);
}
