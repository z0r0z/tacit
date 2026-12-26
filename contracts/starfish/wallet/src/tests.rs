use super::*;
use std::collections::{HashMap, HashSet};
use tacit_block_v2::nf_tree::{nf_absent, NfLow};
use tacit_block_v2::testing::{sham_proof, sham_spend, NfTree};
use tacit_block_v2::{self as blk, chain_binding, BlockData, BlockOut, Dest, NfMember, Pool, Relation, SpendData, State, MEMO_LEN, TREE_DEPTH, VIRTUAL};
use tacit_spend_v2::relation::{digest_of, word_of, SpendRelation};
use tacit_spend_v2::{leaf, nullifier, Digest};

const ETH: u32 = 1;
const TAC: u32 = 2;
const DAI: u32 = 3;
const WSTETH: u32 = 4;
const REFUND: [u8; 20] = [0xee; 20];
const OUT_TO: [u8; 20] = [0xb0; 20];
/// Whom the test leader's blocks name for their tips.
const TIPS: [u8; 20] = [0x7e; 20];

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

/// The asset's terms as the chain's state leaves them.
fn terms(s: &State, asset: u32) -> Terms {
    Terms::of(s, asset).unwrap()
}

/// A spend's fee, its last public word.
fn fee_of(b: &Built) -> u64 {
    u64::from_be_bytes(b.spend.publics[9][24..].try_into().unwrap())
}

/// A leader: the chain's state and full nullifier tree, the memos it was handed (by their hashes), every block it landed, and whom its
/// blocks name for their tips.
struct Leader {
    state: State,
    nfs: NfTree,
    memos: HashMap<[u8; 32], Vec<u8>>,
    blocks: Vec<Published>,
    data: Vec<BlockData>,
    time: u64,
    fee_to: [u8; 20],
}

impl Leader {
    fn new() -> Leader {
        Leader { state: State::genesis::<Checked>(chain()), nfs: NfTree::default(), memos: HashMap::new(), blocks: vec![], data: vec![], time: 1_800_000_000, fee_to: TIPS }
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
        let (taken, keys) = blk::plan::<R>(&self.state, &[blk::NO_CAP; blk::ASSETS], &spends, &[], queued, &members)?;
        let mut nfs = self.nfs.clone();
        let nfw: Vec<_> = keys.iter().map(|k| nfs.insert(k)).collect();
        let (next, out, data) = blk::apply::<R>(&self.state, &spends, &[], queued, &members, &nfw, self.time, self.fee_to, [blk::NO_CAP; blk::ASSETS])?;
        let memos = data.outputs.iter().map(|o| self.memos[&o[32..]].clone()).collect();
        self.blocks.push(Published::from_block(&data, memos, Some(next.notes.root))?);
        self.data.push(data);
        (self.state, self.nfs) = (next, nfs);
        self.time += 12;
        Ok((out, taken))
    }
}

/// Alice, Bob and Carol on one chain, through three blocks that name `TIPS` for their tips:
/// 1. Alice deposits TAC twice and ETH once, Bob deposits ETH, and Carol's ETH deposit comes through the queue.
/// 2. Alice sends TAC to Bob from both her TAC notes and exits ETH, each paying the least fee; Bob sends ETH to Alice, tipping 500
///    units above the least.
/// 3. Carol sends ETH to Bob, and Bob's TAC exit comes through the queue, at the rates the fees raised.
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
    let (tac, eth) = (terms(&w.leader.state, TAC), terms(&w.leader.state, ETH));
    let a1 = sham(&w.alice.deposit(&tac, tac.bought(600_000_000, 0), 600_000_000, 0, 0, REFUND).unwrap());
    let a2 = sham(&w.alice.deposit(&tac, tac.bought(500_000_000, 0), 500_000_000, 0, 0, REFUND).unwrap());
    let a3 = sham(&w.alice.deposit(&eth, eth.bought(300_000_000, 0), 300_000_000, 0, 0, REFUND).unwrap());
    let b1 = sham(&w.bob.deposit(&eth, eth.bought(200_000_000, 0), 200_000_000, 0, 0, REFUND).unwrap());
    let c1 = sham(&w.carol.deposit(&eth, eth.bought(70_000_000, 0), 70_000_000, 0, 0, REFUND).unwrap());
    let (out, taken) = w.leader.land::<Checked>(&[&a1, &a2, &a3, &b1], std::slice::from_ref(&c1.payload)).unwrap();
    assert_eq!(taken, vec![true]);
    assert_eq!(out.pools[0], Pool { pool: 570_000_000, shares: 570_000_000 }, "the first rate is one");
    w.scan();

    let (tac, eth) = (terms(&w.leader.state, TAC), terms(&w.leader.state, ETH));
    let s1 = sham(&w.alice.send(&tac, &w.bob.address().clone(), 1_000_000_000, tac.least_fee()).unwrap());
    let e1 = sham(&w.alice.exit(&eth, OUT_TO, 100_000_000, eth.least_fee()).unwrap());
    let s2 = sham(&w.bob.send(&eth, &w.alice.address().clone(), 50_000_000, eth.fee_for_tip(500, true).unwrap()).unwrap());
    assert_eq!((fee_of(&s1), fee_of(&e1), fee_of(&s2)), (1_000_000, 1_000, 1_501), "at a rate of one a share is a unit, and a tip carries the exit fee");
    w.leader.land::<Checked>(&[&s1, &e1, &s2], &[]).unwrap();
    let mut exits = vec![blk::exit_record(&blk::ETH_ASSET, 99_900_000, &OUT_TO), blk::exit_record(&blk::ETH_ASSET, 500, &TIPS)];
    exits.sort();
    assert_eq!(w.leader.data[1].exits, exits, "Alice's exit less 10 bps, and Bob's tip to whom the block names");
    w.scan();

    let (tac, eth) = (terms(&w.leader.state, TAC), terms(&w.leader.state, ETH));
    assert!(tac.paid_out(400_000_000) > 400_000_000 * 9_990 / 10_000, "the fees raised the rate");
    let x = sham(&w.bob.exit(&tac, OUT_TO, 400_000_000, tac.least_fee()).unwrap());
    let s3 = sham(&w.carol.send(&eth, &w.bob.address().clone(), 60_000_000, eth.least_fee()).unwrap());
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
    assert_eq!(secret, "114972297 679666205 2062615749 445999138 541355406 880564598 908948928 1737438543");
    let bind = keys.bind.map(|x| x.to_string()).join(" ");
    assert_eq!(bind, "1735529567 73867338 2110205090 931777025 565864425 1108492355 1272220913 1815691032");
    assert_eq!(hex(a.scan_key()), "0349aeef329bbc7c14fdc0196e7bd03e5cc7091ad57e667b7e551a41e033e0f7e0");
    assert_eq!(h(a.kem_key()), "c8d24b2ecc93fd0d604580a1dd786ab3f2b2a2189ec587c6ab65ec93b11bf4be");
    assert_eq!(hex(&word_of(&keys.owner)), "194867931f917c48650abf5d163aa3a32bbf25c35d4e416d34f114d35c1202aa");
    assert_eq!(h(&a.to_bytes()), "e0d67be54e2d5b565f5565463cd6f4538da6cb6f0fe62aaa2e2ddcca606bcdb6");
    let (memo, s) = seal(a, 123_456_789, &[9; 32]);
    assert_eq!(h(&memo), "ba94c79957943bc37deda2b52029fcd42af850324c1b90ca8ae4e65d0da66cb6");
    assert_eq!(hex(&s), "b489e3b979e4169bb799880add27c00db7b7eb95d9386156a639ea50de07481d");
    assert_eq!(rho(&s).map(|x| x.to_string()).join(" "), "1313430864 898661114 750883697 1732845639 273322 523432557");
}

// ──────────────────── keys and addresses ────────────────────

#[test]
fn keys_come_from_the_seed_alone() {
    let (a, again, b) = (Keys::from_seed(&[1; 32]), Keys::from_seed(&[1; 32]), Keys::from_seed(&[2; 32]));
    assert_eq!(a.address(), again.address());
    assert_eq!((a.secret, a.spend_key), (again.secret, again.spend_key));
    assert_ne!(a.address(), b.address());
    assert_ne!(a.secret, b.secret);
    assert_eq!(a.owner, tacit_spend_v2::owner_of(&a.bind, &a.secret));
    assert_eq!(a.nk, tacit_spend_v2::nullifier_key(&a.secret));
    assert!(a.bind != a.secret && a.bind != b.bind);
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

// ──────────────────── keys per deployment ────────────────────

/// Seed 07…07 on three deployments, none the alpha: a chain id and landing contract, then the spend secret, bind key, nullifier key,
/// owner key, scan key, SHA-256 of the encapsulation key, of the whole address, and the short address. `vectors.mjs` works out the
/// secret, bind key, scan key and encapsulation key with noble. The second differs from the first in its landing contract alone, the
/// third in its chain id alone.
#[allow(clippy::type_complexity)]
const DEPLOYMENTS: [(u64, [u8; 20], [&str; 8]); 3] = [
    (1, [0x11; 20], [
        "1989694435 1786792471 1045598228 1800408637 1163189330 1234932889 546000802 1710231562",
        "0935ec6347ce0cc33d5dcf7b64e67f9a60f5291b789caeac6e1921a02a97d5df",
        "77e7afa84bef99e52e610a193c54d8b52c62e85c69d09d557cc890c9784bdf8c",
        "58ff9c271164f78d37b456671f5cc95719132a3149d5b8032c45a03310efa2b4",
        "026434b6b2e951507d6536728787d3997fc8347067d2f7c76803accec6563aefb9",
        "0bde4894c07b88ffc5d059e2e2cb5732049b7b04ed89efe29b7e9b0ae1145f2d",
        "22d45028871347e5b89f845e23b9a191c486d5258a0109295d7345464caac5cf",
        "8e11a7484137c4a75e9ed2789be33c3bc5ee367e8ae4a8eac2ae2e68dff1907a",
    ]),
    (1, [0x22; 20], [
        "1732457905 652873301 271852093 697735628 2084246728 1208459589 847331993 1967996559",
        "1044ce731bfd4b28503543f470341e2d3dc190535c49ed5252ebc55b56909945",
        "4eff3b741ea0c30d4c03ede21e39b3ca2c58b91e46818d8f340f874c0c99f8fb",
        "378708d6527f0667017479086c8c860d02ac67f93c655c442e9bef952f05dbe0",
        "033c12cc855245641c7aa52e059855664e1ba98152ba88a7ec9ddec08a065b40e2",
        "24fbb32767c390ea4b3d67627e5012e1aceaf5b6304c37725696d21914e49518",
        "f8f0364414e61b63e7814ca9f7983ad4e9a60e4b01ad8b397039d53d1902adcf",
        "be8120ffd8fcc6cb111ee5f259c334d94d5143c31ceac756c079683313dee65e",
    ]),
    (11_155_111, [0x11; 20], [
        "1391036880 1949842979 1298251285 204571591 594361783 1070423901 974498357 767345904",
        "0e015c682e6b6588478c9f1a0ec2562221570ba81dabd23725ac133d27c2cdf7",
        "56a8a42175b6473a706d9f085116c2146d04e99a403ae792484510be4dface96",
        "0bab565c6e37b7f3608ecf624c4cd0c6030188834262c6241ea04cae5db26a34",
        "030c6913274c774862f987b3a9f7678f87dcf880c3b1ef80f0ee735e2c838e8082",
        "3738f79c6cd5fbf3148d6a774ba9d51d26345305a1dc0254535b403caee278d2",
        "6589d95e731a1b49bc2c02fdb995c93592e4c78b547332d1c69b242aaeab6b58",
        "97887831f8bae43caa1c82a67df7404c5c986173c7e8ee032e4952bf93bbad04",
    ]),
];

fn described(k: &Keys) -> [String; 8] {
    let a = k.address();
    [
        k.secret.map(|x| x.to_string()).join(" "),
        hex(&word_of(&k.bind)),
        hex(&word_of(&k.nk)),
        hex(&word_of(&k.owner)),
        hex(a.scan_key()),
        hex(&sha256(&[a.kem_key()])),
        hex(&sha256(&[&a.to_bytes()])),
        hex(&a.fingerprint()),
    ]
}

fn lander_at(chain_id: u64, at: [u8; 20]) -> Lander {
    Lander { chain_id, lander: at, ..lander() }
}

/// The alpha's keys are what its users' notes name: the seed's own, to the byte, however they are asked for.
#[test]
fn the_alphas_keys_are_unchanged() {
    let alpha = [
        "114972297 679666205 2062615749 445999138 541355406 880564598 908948928 1737438543",
        "6772145f0467204a7dc72ca23789ca0121ba67e9421240434bd48cf16c393f18",
        "704642a36fa4a91177d94f7a094807c90fe56c10608d9ffe4d05d96e6c4b3146",
        "194867931f917c48650abf5d163aa3a32bbf25c35d4e416d34f114d35c1202aa",
        "0349aeef329bbc7c14fdc0196e7bd03e5cc7091ad57e667b7e551a41e033e0f7e0",
        "c8d24b2ecc93fd0d604580a1dd786ab3f2b2a2189ec587c6ab65ec93b11bf4be",
        "e0d67be54e2d5b565f5565463cd6f4538da6cb6f0fe62aaa2e2ddcca606bcdb6",
        "603e6363623c602a9e82c9890ce4b162799a873fab2269c97caae4195971ad31",
    ]
    .map(String::from);
    let lander = unhex("0000000000000c9e1d42cbd694a1dd3715e22d83").unwrap();
    assert_eq!(keys::ALPHA_LANDER.to_vec(), lander);
    let chain = chain_binding(1, &keys::ALPHA_LANDER);
    assert_eq!(hex(&chain), "48ed5d4cbb517c1f13bfcc1f6a38e2e41e8ee36947e0b96e21cb946261a43633");
    assert!(keys::is_alpha(&chain));
    assert_eq!(described(&Keys::from_seed(&[7; 32])), alpha);
    assert_eq!(described(&Keys::at(&[7; 32], 1, &keys::ALPHA_LANDER)), alpha);
    assert_eq!(described(&Wallet::new(&[7; 32], chain).keys), alpha);
    assert_eq!(described(&Wallet::at(&[7; 32], &lander_at(1, keys::ALPHA_LANDER)).keys), alpha);
    // the alpha's address on another chain is another deployment
    assert!(!keys::is_alpha(&chain_binding(11_155_111, &keys::ALPHA_LANDER)));
    assert_ne!(described(&Keys::at(&[7; 32], 11_155_111, &keys::ALPHA_LANDER)), alpha);
}

#[test]
fn each_deployments_keys_are_the_fixed_vectors() {
    for (chain_id, at, want) in DEPLOYMENTS {
        let want = want.map(String::from);
        assert_eq!(described(&Keys::at(&[7; 32], chain_id, &at)), want);
        // restored from the seed and the deployment, through either constructor
        assert_eq!(described(&Wallet::at(&[7; 32], &lander_at(chain_id, at)).keys), want);
        assert_eq!(described(&Wallet::new(&[7; 32], chain_binding(chain_id, &at)).keys), want);
    }
}

#[test]
fn one_seed_shares_no_key_between_two_deployments() {
    let mut all = vec![Keys::from_seed(&[7; 32])];
    all.extend(DEPLOYMENTS.iter().map(|(id, at, _)| Keys::at(&[7; 32], *id, at)));
    for (i, a) in all.iter().enumerate() {
        for b in &all[i + 1..] {
            for (x, y) in described(a).iter().zip(described(b).iter()) {
                assert_ne!(x, y);
            }
            assert_ne!(a.spend_key, b.spend_key);
        }
    }
    // the boxes' owner keys alone stay the seed's
    let owner = |k: &Keys| boxes::eth_address(k.box_root.key(0).verifying_key());
    assert!(all.iter().all(|k| owner(k) == owner(&all[0])));
}

/// What a `bind` on one deployment reveals gives no owner key of the same seed on another.
#[test]
fn keys_revealed_on_one_deployment_bind_nothing_on_another() {
    let [a, b, c] = DEPLOYMENTS.map(|(id, at, _)| Wallet::at(&[7; 32], &lander_at(id, at)));
    let (bind, nk) = a.exodus_keys();
    let (bind, nk_digest) = (digest_of(&bind).unwrap(), digest_of(&nk).unwrap());
    let owner_from = |bind: &Digest, secret: &Digest| word_of(&tacit_spend_v2::owner_of(bind, secret));
    assert_eq!(owner_from(&bind, &a.keys.secret), a.exodus_owner());
    for other in [&b, &c] {
        assert_ne!(other.exodus_owner(), a.exodus_owner());
        assert_ne!(other.exodus_keys().0, word_of(&bind));
        assert_ne!(other.exodus_keys().1, nk);
        assert_ne!(word_of(&other.keys.nk), word_of(&nk_digest));
        assert_ne!(owner_from(&bind, &other.keys.secret), other.exodus_owner());
    }
}

#[test]
fn an_address_is_read_only_on_its_deployment() {
    let alpha_chain = chain_binding(1, &keys::ALPHA_LANDER);
    let alpha = Keys::from_seed(&[7; 32]).address().clone();
    let [a, b, c] = DEPLOYMENTS.map(|(id, at, _)| (chain_binding(id, &at), Keys::at(&[7; 32], id, &at).address().clone()));
    let text = a.1.encode();
    assert!(text.starts_with("tacit2:02") && text.len() == 7 + 2 * keys::ADDRESS_LEN);
    assert_eq!(Address::decode_for(&text, &a.0).unwrap(), a.1);
    assert_eq!(Address::decode_for(&text.to_uppercase(), &a.0).unwrap(), a.1);
    assert_eq!(Address::decode_for(&alpha.encode(), &alpha_chain).unwrap(), alpha);
    assert!(Address::decode_for(&text, &b.0).is_err(), "another landing contract");
    assert!(Address::decode_for(&text, &c.0).is_err(), "another chain");
    assert!(Address::decode_for(&text, &alpha_chain).is_err(), "the alpha");
    assert!(Address::decode_for(&alpha.encode(), &a.0).is_err(), "an alpha address elsewhere");
    assert!(Address::decode(&text).is_err(), "not as an alpha address");
    assert_eq!(Address::fingerprint_of_text(&text).unwrap(), a.1.fingerprint());
    assert_eq!(Address::fingerprint_of_text(&alpha.encode()).unwrap(), alpha.fingerprint());
    let mut typo = alpha.to_bytes();
    typo[40] ^= 1;
    assert!(Address::fingerprint_of_text(&format!("tacit2:{}", hex(&typo))).is_err());
    let mut unknown = a.1.to_bytes();
    unknown[0] = 3;
    assert!(Address::fingerprint_of_text(&format!("tacit2:{}", hex(&unknown))).is_err());
}

/// A wallet finds its notes from the seed and the right deployment, and none from the same seed and another; and it builds no
/// payment to an alpha address or to an address of another deployment.
#[test]
fn recovery_needs_the_seed_and_the_deployment() {
    let w = world();
    let elsewhere = chain_binding(31337, &[0x22; 20]);
    let (mut here, mut there) = (Wallet::new(&[1; 32], chain()), Wallet::new(&[1; 32], elsewhere));
    for b in &w.leader.blocks {
        here.scan(b).unwrap();
        there.scan(b).unwrap();
    }
    assert_eq!(here.notes(), w.alice.notes());
    assert!(!here.notes().is_empty() && there.notes().is_empty());
    let tac = terms(&w.leader.state, TAC);
    for to in [Keys::from_seed(&[2; 32]).address().clone(), Keys::for_chain(&[2; 32], &elsewhere).address().clone()] {
        assert!(here.send(&tac, &to, 1_000, tac.least_fee()).err().unwrap().contains("another v2 deployment"));
    }
}

// ──────────────────── terms ────────────────────

/// The terms price with the block program's own arithmetic: in every asset, at an uneven rate with its VIRTUAL, what `bought`,
/// `paid_out`, `least_fee` and `fee_for_tip` give is what a block takes, and one share or unit past it is refused (the block crate's
/// own stand-in relation, which takes any leaves).
#[test]
fn the_terms_are_the_block_programs() {
    use tacit_block_v2::testing::Chain;
    use tacit_block_v2::Spend;
    let mut c = Chain::new(chain());
    c.state.pools = [
        Pool { pool: 1_234_567_890_123, shares: 987_654_321_007 },
        Pool { pool: 77_777_777_777, shares: 55_555_555_555 },
        Pool { pool: 5_000_000_000_001, shares: 4_999_999_999_999 },
        Pool { pool: 31_415_926_535, shares: 27_182_818_284 },
    ];
    let z = [0u8; 32];
    let word = |n: u64| blk::body_hash(&n.to_be_bytes());
    let takes = |s: Spend, d: SpendData| c.clone().block_to(&[sham_spend(&c.state.chain, s, &d).1], &[], 1, TIPS);
    for asset in ASSETS {
        let t = terms(&c.state, asset);
        let deposit = |shares: u64, paid: u64| {
            let s = Spend { root: z, body: z, asset: asset_word(asset), nf: [z; 2], out: [word(1), z], dep: shares, exit: 0, fee: 0 };
            takes(s, SpendData { memo_hashes: [word(2), z], dest: Dest::None, amounts: [paid, 0], salt: [1; 32] }).is_ok()
        };
        let spend = |exit: u64, paid: u64, fee: u64| {
            let s = Spend { root: c.state.notes.root, body: z, asset: asset_word(asset), nf: [word(3), z], out: [word(4), z], dep: 0, exit, fee };
            let dest = if exit > 0 { Dest::Address(OUT_TO) } else { Dest::None };
            takes(s, SpendData { memo_hashes: [word(5), z], dest, amounts: [0, paid], salt: [2; 32] })
        };
        for amount in [1_000u64, 123_456_789, 10_000_000_000] {
            let shares = t.bought(amount, 0);
            assert!(deposit(shares, amount) && !deposit(shares + 1, amount), "asset {asset}: {amount}");
            assert!(t.covers(amount, shares) && !t.covers(amount, shares + 1));
            assert!(t.bought(amount, 50) < shares && deposit(t.bought(amount, 50), amount));
            let (fee, paid) = (t.least_fee(), t.paid_out(amount));
            assert!(spend(amount, paid, fee).is_ok() && spend(amount, paid + 1, fee).is_err(), "asset {asset}: {amount}");
            let fewest = t.exit_shares(paid).unwrap();
            assert!(fewest <= amount && t.pays(paid, fewest) && !t.pays(paid, fewest - 1) && spend(fewest, paid, fee).is_ok());
        }
        // the least fee to the share, and a tip: the fewest shares that tip 777 units, paid to whom the block names
        let least = t.least_fee();
        assert!(spend(0, 0, least).is_ok() && spend(0, 0, least - 1).is_err(), "asset {asset}");
        assert!(t.tip(least, true).is_ok() && t.tip(least - 1, true).is_err() && t.tip(least - 1, false).is_ok());
        let fee = t.fee_for_tip(777, true).unwrap();
        assert!(t.tip(fee, true).unwrap() >= 777 && t.tip(fee - 1, true).unwrap() < 777);
        let tips = blk::exit_record(&asset_word(asset), t.tip(fee, true).unwrap(), &TIPS);
        assert_eq!(spend(0, 0, fee).unwrap().data.exits, vec![tips], "asset {asset}");
        assert_eq!(t.fee_for_tip(0, true), Some(least));
    }
    assert!(Terms::new(0, Pool::default()).is_none() && Terms::new(5, Pool::default()).is_none());
    // at the edges of u64, nothing overflows
    let edge = Terms::new(ETH, Pool { pool: u64::MAX, shares: u64::MAX }).unwrap();
    assert_eq!((edge.bought(u64::MAX, 0), edge.paid_out(u64::MAX)), (0, 0));
    assert!(edge.tip(u64::MAX, true).is_err() && !edge.pays(1, u64::MAX) && edge.exit_shares(u64::MAX).is_none());
    assert!(edge.fee_for_tip(u64::MAX, true).is_none() && edge.fee_for_tip(0, true) == Some(edge.least_fee()));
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
    // what each holds, in shares; the zero-value notes are deposits' and exits' second outputs
    assert_eq!(values(&w.alice, TAC), vec![(0, false), (0, false), (99_000_000, false), (500_000_000, true), (600_000_000, true)]);
    assert_eq!(values(&w.alice, ETH), vec![(0, false), (0, false), (50_000_000, false), (199_999_000, false), (300_000_000, true)]);
    assert_eq!(values(&w.bob, ETH), vec![(0, false), (60_000_000, false), (149_998_499, false), (200_000_000, true)]);
    let bob_tac = values(&w.bob, TAC);
    assert_eq!(bob_tac.len(), 3);
    assert_eq!(bob_tac[2], (1_000_000_000, true), "Bob's TAC note, spent by his exit");
    assert_eq!(values(&w.carol, ETH), vec![(0, false), (10_000_000 - fee_of(&w.spends["s3"]), false), (70_000_000, true)]);
    assert_eq!(w.carol.balance(TAC), 0);
    // every note's path reaches the chain's root, and its nullifier is the one the spend crate gives its position
    for x in [&w.alice, &w.bob, &w.carol] {
        assert_eq!(word_of(&x.tree().root), w.leader.state.notes.root);
        assert_eq!(x.height(), 3);
        for n in x.notes() {
            assert_eq!(word_of(&tree::root_of(&digest_of(&n.leaf).unwrap(), n.position, n.path())), w.leader.state.notes.root);
            assert_eq!(n.nullifier, word_of(&nullifier(&x.keys.nk, n.position as u32)));
        }
    }
    // the spent marks are the published nullifiers: Alice's three, Bob's two, Carol's one
    let spent = |x: &Wallet| x.notes().iter().filter(|n| n.spent.is_some()).count();
    assert_eq!((spent(&w.alice), spent(&w.bob), spent(&w.carol)), (3, 2, 1));
    // Bob's exit is the block's one exit, as its spend states it, at the rate before block 3 less 10 bps (the least fees tip nothing)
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

/// The note root a block's `Landed` event names holds its leaves to the chain's: a block given without it is refused, and one given
/// twice (a reader serving again what it served) is refused the second time and changes nothing, so no note is found twice.
#[test]
fn a_block_without_its_root_or_given_twice_changes_nothing() {
    let w = world();
    let mut fresh = Wallet::new(&[1; 32], chain());
    let mut rootless = w.leader.blocks[0].clone();
    rootless.root = None;
    assert!(fresh.scan(&rootless).is_err(), "no root to hold the leaves to");
    assert_eq!((fresh.notes().len(), fresh.height(), fresh.tree().len), (0, 0, 0));
    fresh.scan(&w.leader.blocks[0]).unwrap();
    let (notes, tree, balance) = (fresh.notes().to_vec(), fresh.tree().clone(), fresh.balance(TAC));
    assert!(balance > 0);
    assert!(fresh.scan(&w.leader.blocks[0]).is_err(), "the same block again");
    assert!(fresh.scan(&rootless).is_err(), "the same block again, without its root");
    assert_eq!((fresh.notes(), fresh.tree(), fresh.balance(TAC), fresh.height()), (&notes[..], &tree, balance, 1));
}

/// The landing contract a test wallet is made for, its tokens and its boxes contract (the box code hash a stand-in).
fn lander() -> Lander {
    let l = [0x11; 20];
    Lander { chain_id: 31337, lander: l, tac: [0x7a; 20], switched_tac: [0x5c; 20], dai: [0xda; 20], wsteth: [0x57; 20], boxes: [0xbb; 20], box_code_hash: [0xc0; 32] }
}

/// A wallet made for its landing contract pays none of the addresses beside it that keep what they are paid: no exit goes to the
/// contract, a token it holds (TAC, the TAC it switches to, DAI, wstETH) or the boxes contract, and no deposit or box names one for
/// its refund, nor does a box reclaim to one or name one for its tip; nor the zero address, except as a box's tip address, which
/// pays whoever sends the call. Its spends are otherwise those of a wallet made for the same binding.
#[test]
fn a_wallet_never_pays_its_landing_contract_a_token_or_the_boxes_contract() {
    let w = world();
    let l = lander();
    let mut alice = Wallet::at(&[1; 32], &l);
    assert_eq!(alice.chain, chain());
    for b in &w.leader.blocks {
        alice.scan(b).unwrap();
    }
    let (eth, tac) = (terms(&w.leader.state, ETH), terms(&w.leader.state, TAC));
    let shares = tac.bought(50_000_000, 10);
    let b = alice.new_box(TAC).unwrap();
    for (to, what) in [(l.lander, "the landing contract"), (l.tac, "TAC"), (l.switched_tac, "the switched TAC"), (l.dai, "DAI"), (l.wsteth, "wstETH"), (l.boxes, "the boxes contract"), ([0; 20], "the zero address")] {
        assert!(alice.exit(&eth, to, 1_000_000, eth.least_fee()).is_err(), "an exit to {what}");
        assert!(alice.deposit(&tac, shares, 50_000_000, 0, 0, to).is_err(), "a refund to {what}");
        assert!(alice.complete_box(&b, &tac, shares, 50_000_000, 0, to, 0, [0; 20], 1, 0).is_err(), "a box's refund to {what}");
        assert!(alice.reclaim_box(&b, l.tac, to, 1, 0).is_err(), "a box reclaimed to {what}");
        if to != [0; 20] {
            assert!(alice.complete_box(&b, &tac, shares, 50_000_000, 0, REFUND, 1, to, 1, 0).is_err(), "a box's tip to {what}");
        }
    }
    assert!(alice.complete_box(&b, &tac, shares, 50_000_000, 0, REFUND, 1, [0; 20], 1, 0).is_ok(), "a tip to whoever sends the call");
    let out = alice.exit(&eth, OUT_TO, 1_000_000, eth.least_fee()).unwrap();
    assert_eq!(out.spend, w.alice.exit(&eth, OUT_TO, 1_000_000, eth.least_fee()).unwrap().spend);
    assert!(alice.deposit(&tac, shares, 50_000_000, 0, 0, REFUND).is_ok());
}

#[test]
fn one_spend_builds_the_same_and_another_shares_no_randomness() {
    let w = world();
    let t = terms(&w.leader.state, TAC);
    let send = |value: u64| w.alice.send(&t, w.carol.address(), value, t.least_fee()).unwrap();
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
    let (t, eth) = (terms(&w.leader.state, TAC), terms(&w.leader.state, ETH));
    assert!(w.alice.send(&t, w.bob.address(), 1, t.least_fee() - 1).is_err(), "less than the least fee");
    assert!(w.alice.exit(&eth, OUT_TO, 1_000, eth.least_fee() - 1).is_err(), "less than the least fee");
    assert!(w.alice.send(&eth, w.bob.address(), 1_000_000_000, eth.least_fee()).is_err(), "more than two notes hold");
    assert!(w.alice.deposit(&t, 1_000, 1_000, 0, 0, REFUND).is_err(), "shares the amount does not buy at a risen rate");
    assert!(Wallet::new(&[4; 32], chain()).send(&eth, w.bob.address(), 0, eth.least_fee()).is_err(), "a wallet with no notes");
    // a send from two notes tipping 7 units, an exit and a deposit, each through the bytes a leader or the queue takes
    let tip = eth.fee_for_tip(7, true).unwrap();
    let send = sham(&w.alice.send(&eth, w.carol.address(), 230_000_000, tip).unwrap());
    let exit = sham(&w.bob.exit(&t, OUT_TO, 100_000_000, t.least_fee()).unwrap());
    let d = w.carol.deposit(&t, t.bought(80_000_000, 10), 80_000_000, 0, 0, REFUND).unwrap();
    let dep = sham(&d);
    let call = d.deposit.unwrap();
    assert_eq!((call.shares, call.amount, call.body), (d.spend.dep, 80_000_000, d.spend.body));
    for b in [&send, &exit, &dep] {
        let (s, f) = blk::forced_spend::<Checked>(&b.payload).expect("the payload reads back as the spend");
        assert_eq!((s.publics(), &f.data, &b.payload[f.proof.0..f.proof.1]), (b.spend.publics, &b.spend.data, &b.spend.proof[..]));
    }
    let queued: Vec<Vec<u8>> = [&send, &exit, &dep].iter().map(|b| b.payload.clone()).collect();
    let (_, taken) = w.leader.land::<Checked>(&[], &queued).unwrap();
    assert_eq!(taken, vec![true; 3]);
    assert!(w.leader.data[3].exits.contains(&blk::exit_record(&blk::ETH_ASSET, eth.tip(tip, true).unwrap(), &TIPS)));
    assert_eq!(eth.tip(tip, true), Ok(7));
    assert_eq!(w.leader.data[3].deposits, vec![call.record()]);
    w.scan();
    assert_eq!(values(&w.carol, ETH).iter().filter(|v| v.0 == 230_000_000).count(), 1);
    assert_eq!(w.carol.unspent(TAC).map(|n| n.value).max(), Some(d.spend.dep));
}

#[test]
fn a_pending_deposit_is_rebuilt_from_its_record() {
    let mut w = world();
    let t = terms(&w.leader.state, TAC);
    let (shares, amount) = (t.bought(90_000_000, 20), 90_000_000);
    let nonce = w.alice.take_nonce(TAC, shares, amount, 300).unwrap();
    let made = w.alice.deposit(&t, shares, amount, 300, nonce, REFUND).unwrap();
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
    // a restored wallet's counter starts over, and passes over the nonce whose body landed
    assert_eq!(Wallet::new(&[1; 32], chain()).counters(), (0, 0));
    assert_eq!(restored.take_nonce(TAC, shares, amount, 300).unwrap(), nonce + 1);
}

/// DAI and wstETH, share pools with their own VIRTUAL and least fee: in each a deposit, a send with change and an exit (one deposit
/// and one exit through the queue), a tip paid to whom the block names, and both wallets restored from their seeds alone reaching the
/// same notes.
#[test]
fn dai_and_wsteth_deposit_send_exit_and_recover() {
    let mut leader = Leader::new();
    let (mut alice, mut bob) = (Wallet::new(&[1; 32], chain()), Wallet::new(&[2; 32], chain()));
    let scan = |leader: &Leader, ws: [&mut Wallet; 2]| {
        for w in ws {
            w.scan(leader.blocks.last().unwrap()).unwrap();
        }
    };

    // block 1: Alice deposits 50 DAI of her own and 0.5 wstETH through the queue; every deposit record names the shares it buys
    let (dai, wst) = (terms(&leader.state, DAI), terms(&leader.state, WSTETH));
    let d1 = alice.deposit(&dai, dai.bought(5_000_000_000, 0), 5_000_000_000, 0, 0, REFUND).unwrap();
    let d2 = alice.deposit(&wst, wst.bought(50_000_000, 0), 50_000_000, 0, 0, REFUND).unwrap();
    let (_, taken) = leader.land::<Checked>(&[&sham(&d1)], std::slice::from_ref(&sham(&d2).payload)).unwrap();
    assert_eq!(taken, vec![true]);
    let mut records = vec![d1.deposit.unwrap().record(), d2.deposit.unwrap().record()];
    records.sort();
    assert_eq!(leader.data[0].deposits, records);
    assert_eq!(d2.deposit.unwrap().shares, 50_000_000);
    scan(&leader, [&mut alice, &mut bob]);

    // block 2: Alice sends 20 DAI to Bob tipping 0.01 DAI, and 0.2 wstETH paying the least fee, each with change
    let (dai, wst) = (terms(&leader.state, DAI), terms(&leader.state, WSTETH));
    let s1 = sham(&alice.send(&dai, bob.address(), 2_000_000_000, dai.fee_for_tip(1_000_000, true).unwrap()).unwrap());
    let s2 = sham(&alice.send(&wst, bob.address(), 20_000_000, wst.least_fee()).unwrap());
    assert_eq!((fee_of(&s1), fee_of(&s2)), (3_001_002, 1_000), "at a rate of one a share is a unit: DAI's least is 0.02 and its tip carries the exit fee, wstETH's 0.00001");
    leader.land::<Checked>(&[&s1, &s2], &[]).unwrap();
    assert_eq!(leader.data[1].exits, vec![blk::exit_record(&blk::DAI_ASSET, 1_000_000, &TIPS)]);
    scan(&leader, [&mut alice, &mut bob]);

    // block 3: Alice exits 10 DAI's shares, and Bob exits 0.1 wstETH's through the queue, each at its pool's risen rate
    let (dai, wst) = (terms(&leader.state, DAI), terms(&leader.state, WSTETH));
    let x1 = sham(&alice.exit(&dai, OUT_TO, 1_000_000_000, dai.least_fee()).unwrap());
    let x2 = sham(&bob.exit(&wst, OUT_TO, 10_000_000, wst.least_fee()).unwrap());
    let (_, taken) = leader.land::<Checked>(&[&x1], std::slice::from_ref(&x2.payload)).unwrap();
    assert_eq!(taken, vec![true]);
    let (p1, p2) = (dai.paid_out(1_000_000_000), wst.paid_out(10_000_000));
    assert!(p1 > 999_000_000 && p2 > 9_990_000, "the fees raised both rates above one");
    let mut exits = vec![blk::exit_record(&blk::DAI_ASSET, p1, &OUT_TO), blk::exit_record(&blk::WSTETH_ASSET, p2, &OUT_TO)];
    exits.sort();
    assert_eq!(leader.data[2].exits, exits);
    scan(&leader, [&mut alice, &mut bob]);

    let (f1, f2, f3, f4) = (fee_of(&s1), fee_of(&s2), fee_of(&x1), fee_of(&x2));
    let dai_change = 5_000_000_000 - 2_000_000_000 - f1;
    assert_eq!(values(&alice, DAI), vec![(0, false), (0, false), (dai_change - 1_000_000_000 - f3, false), (dai_change, true), (5_000_000_000, true)]);
    assert_eq!(values(&bob, DAI), vec![(2_000_000_000, false)]);
    assert_eq!(values(&alice, WSTETH), vec![(0, false), (30_000_000 - f2, false), (50_000_000, true)]);
    assert_eq!(values(&bob, WSTETH), vec![(0, false), (10_000_000 - f4, false), (20_000_000, true)]);
    for (seed, live) in [([1u8; 32], &alice), ([2; 32], &bob)] {
        let mut restored = Wallet::new(&seed, chain());
        for b in &leader.blocks {
            restored.scan(b).unwrap();
        }
        assert_eq!((restored.notes(), restored.tree()), (live.notes(), live.tree()));
    }

    // block 4: Alice moves 5 DAI's shares to a successor chain, and Bob 0.05 wstETH's through the queue: the block shows each move
    // only as its successor and item, and one total for each successor and asset; the change comes back to each, and nothing is
    // an exit
    const NEXT: [u8; 20] = [0x2e; 20];
    let (dai, wst) = (terms(&leader.state, DAI), terms(&leader.state, WSTETH));
    let (n1, n2) = ([0x11u8; 32], [0x22u8; 32]);
    let m1 = sham(&alice.migrate(&dai, NEXT, n1, 500_000_000, dai.least_fee()).unwrap());
    let m2 = sham(&bob.migrate(&wst, NEXT, n2, 5_000_000, wst.least_fee()).unwrap());
    let (_, taken) = leader.land::<Checked>(&[&m1], std::slice::from_ref(&m2.payload)).unwrap();
    assert_eq!(taken, vec![true]);
    let (p1, p2) = (dai.paid_out(500_000_000), wst.paid_out(5_000_000));
    let mut moves = vec![blk::migration_record(&NEXT, &blk::DAI_ASSET, &n1, p1), blk::migration_record(&NEXT, &blk::WSTETH_ASSET, &n2, p2)];
    moves.sort();
    assert_eq!(leader.data[3].migrations, moves);
    assert_eq!(leader.data[3].migration_totals, vec![blk::migration_total(&NEXT, &blk::DAI_ASSET, p1), blk::migration_total(&NEXT, &blk::WSTETH_ASSET, p2)]);
    assert!(leader.data[3].exits.is_empty());
    scan(&leader, [&mut alice, &mut bob]);
    let dai_left = dai_change - 1_000_000_000 - f3 - 500_000_000 - fee_of(&m1);
    assert_eq!(alice.balance(DAI), dai_left as u128);
    assert_eq!(bob.balance(WSTETH), (10_000_000 - f4 - 5_000_000 - fee_of(&m2)) as u128);
    // a move names a successor, never the zero address or the landing contract, and pays out something
    assert!(alice.migrate(&dai, [0u8; 20], n1, 1_000, dai.least_fee()).is_err());
    assert!(alice.migrate(&dai, NEXT, n1, 0, dai.least_fee()).is_err());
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
    let t = terms(&leader.state, TAC);
    let t0 = std::time::Instant::now();
    let dep = alice.deposit(&t, 400_000_000, 400_000_000, 0, 0, REFUND).unwrap().prove().unwrap();
    println!("deposit proven in {} ms, {} bytes", t0.elapsed().as_millis(), dep.spend.proof.len());
    leader.land::<R>(&[&dep], &[]).unwrap();
    for x in [&mut alice, &mut bob] {
        x.scan(leader.blocks.last().unwrap()).unwrap();
    }
    let t = terms(&leader.state, TAC);
    let t0 = std::time::Instant::now();
    let send = alice.send(&t, bob.address(), 150_000_000, t.least_fee()).unwrap().prove().unwrap();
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
    assert_eq!(alice.balance(TAC), 400_000_000 - 150_000_000 - t.least_fee() as u128);
}

// ──────────────────── nonces and deposit boxes ────────────────────

/// Two deposits of the same terms prepared before either lands get different bodies: the counter hands each nonce out once (a
/// second deposit of one body would be one no block can take in, its deposit nullifier spent by the first). A restored wallet
/// passes over every body pending or landed, and `recover` moves its counter past the nonces of its pending deposits.
#[test]
fn no_two_deposits_handed_out_share_a_body() {
    let mut w = world();
    let t = terms(&w.leader.state, DAI);
    let (shares, amount) = (t.bought(70_000_000, 20), 70_000_000);
    let n1 = w.carol.take_nonce(DAI, shares, amount, 0).unwrap();
    let n2 = w.carol.take_nonce(DAI, shares, amount, 0).unwrap();
    let (d1, d2) = (w.carol.deposit(&t, shares, amount, 0, n1, REFUND).unwrap(), w.carol.deposit(&t, shares, amount, 0, n2, REFUND).unwrap());
    assert_ne!(d1.spend.body, d2.spend.body, "one body for two pending deposits");
    assert_eq!(w.carol.counters().0, n2 + 1);
    // the device is lost with both pending: a wallet restored from the seed hands out neither body again
    let records = [d1.deposit.unwrap().record(), d2.deposit.unwrap().record()];
    let mut restored = Wallet::new(&[3; 32], chain());
    for b in &w.leader.blocks {
        restored.scan(b).unwrap();
    }
    let (found, boxes) = restored.recover(&records, &[0, 300], REFUND, 4, |_| false).unwrap();
    assert!(boxes.is_empty());
    assert_eq!(found.iter().map(|d| d.spend.body).collect::<Vec<_>>(), vec![d1.spend.body, d2.spend.body], "both found again");
    assert_eq!(restored.counters().0, n2 + 1 + 4, "past the highest nonce found and the gap");
    let n3 = restored.take_nonce(DAI, shares, amount, 0).unwrap();
    assert!(n3 > n2 && restored.deposit(&t, shares, amount, 0, n3, REFUND).unwrap().spend.body != d2.spend.body);
    // a wallet that only knows them pending passes over their bodies too
    let mut other = Wallet::new(&[3; 32], chain());
    for r in &records {
        other.pending(r);
    }
    assert_eq!(other.take_nonce(DAI, shares, amount, 0).unwrap(), n2 + 1);
    // both land: the counter's next nonce gives a third body
    w.leader.land::<Checked>(&[&sham(&d1), &sham(&d2)], &[]).unwrap();
    let mut restored = Wallet::new(&[3; 32], chain());
    for b in &w.leader.blocks {
        restored.scan(b).unwrap();
    }
    assert_eq!(restored.take_nonce(DAI, shares, amount, 0).unwrap(), n2 + 1, "past both landed bodies");
}

/// A box is the address of its asset and its owner, whose key the seed gives for the box's index: a wallet restored from the seed
/// alone finds the funded box by deriving addresses, completes it into a deposit its owner's key signs at the rate it finds, and
/// the block takes the deposit's spend; a reclaim is signed by the same key.
#[test]
fn a_funded_box_is_found_from_the_seed_alone_and_completes() {
    use crate::boxes::signer;
    let mut w = world();
    let l = lander();
    let contract = l.boxes_contract();
    let mut alice = Wallet::at(&[1; 32], &l);
    let made: Vec<BoxRef> = [ETH, DAI, ETH, WSTETH].into_iter().map(|a| alice.new_box(a).unwrap()).collect();
    assert_eq!(made.iter().map(|b| b.index).collect::<Vec<_>>(), vec![0, 1, 2, 3]);
    assert_eq!(made[0].address, contract.box_of(&asset_word(ETH), &made[0].owner));
    assert!(made.windows(2).all(|p| p[0].owner != p[1].owner && p[0].address != p[1].address), "a key and an address per box");
    assert_eq!(alice.box_at(1, DAI).unwrap(), made[1], "a box is its index and asset");
    // someone pays box 2 (an exchange withdrawal, an exit from the live chain), and the device is lost
    let paid: HashMap<[u8; 20], u128> = [(made[2].address, 250_000_000u128 * 10_000_000_000)].into_iter().collect();
    let funded = |b: &BoxRef| paid.contains_key(&b.address);
    let mut restored = Wallet::at(&[1; 32], &l);
    for b in &w.leader.blocks {
        restored.scan(b).unwrap();
    }
    let (_, found) = restored.recover(&[], &[0], REFUND, 3, funded).unwrap();
    assert_eq!(found, vec![made[2]], "the funded box, found from the seed");
    assert_eq!(restored.counters().1, 3, "the next box past the one found");
    assert!(Wallet::at(&[2; 32], &l).find_boxes(5, funded).unwrap().is_empty(), "not another wallet's");
    // it completes into a deposit of what it holds less a tip for whoever completes it, at the rate now, signed by the box's owner
    let t = terms(&w.leader.state, ETH);
    let tip = 100_000_000_000_000u128; // 0.0001 ETH, in wei
    let amount = ((paid[&made[2].address] - tip) / 10_000_000_000) as u64;
    let shares = t.bought(amount, 10);
    let (d, call) = restored.complete_box(&found[0], &t, shares, amount, 0, REFUND, tip, [0; 20], 1_900_000_000, 0).unwrap();
    assert_eq!((call.owner, call.shares, call.amount, call.body, call.refund), (made[2].owner, shares, amount, d.spend.body, REFUND));
    assert_eq!((call.tip, call.tip_to), (tip, [0; 20]));
    assert_eq!(signer(&contract.complete_digest(&call), &call.signature), Some(made[2].owner));
    for (k, mut forged) in [call; 3].into_iter().enumerate() {
        match k {
            0 => forged.refund = OUT_TO,
            1 => forged.tip += 1,
            _ => forged.tip_to = OUT_TO,
        }
        assert_ne!(signer(&contract.complete_digest(&forged), &call.signature), Some(made[2].owner), "the signature covers the refund and the tip");
    }
    let other = BoxesContract { chain_id: 1, ..contract };
    assert_ne!(signer(&other.complete_digest(&call), &call.signature), Some(made[2].owner), "and the chain");
    assert_eq!(d.deposit.unwrap().record(), blk::deposit_record(&asset_word(ETH), shares, &call.body, amount));
    let (_, taken) = w.leader.land::<Checked>(&[], std::slice::from_ref(&sham(&d).payload)).unwrap();
    assert_eq!(taken, vec![true], "the block takes the box's deposit");
    assert_eq!(w.leader.data.last().unwrap().deposits, vec![d.deposit.unwrap().record()]);
    restored.scan(w.leader.blocks.last().unwrap()).unwrap();
    assert_eq!(restored.unspent(ETH).map(|n| n.value).max(), Some(shares));
    // or the owner takes it back, to an address it names, at any time
    let r = restored.reclaim_box(&found[0], [0; 20], OUT_TO, 1_900_000_000, 1).unwrap();
    assert_eq!((r.owner, r.token, r.to), (made[2].owner, [0; 20], OUT_TO));
    assert_eq!(signer(&contract.reclaim_digest(&r), &r.signature), Some(made[2].owner));
    // a signature with high s, or another v, names no one
    let mut high = r.signature;
    high[64] ^= 1;
    assert_ne!(signer(&contract.reclaim_digest(&r), &high), Some(made[2].owner));
    assert!(Wallet::new(&[1; 32], chain()).new_box(ETH).is_err(), "a wallet made for no landing contract has no boxes");
}

/// Fixed vectors for the boxes contract (seed 07…07, the test lander): box 0's owner and address, the EIP-712 domain, and the two
/// digests and signatures of a completion with a tip and a reclaim. The contract gives the same values: `TacitV2BoxesVectorsTest`
/// (contracts/starfish/test/TacitV2Boxes.t.sol) deploys it at the test lander's boxes address on chain 31337, checks each one, and
/// completes and reclaims the box with these signatures.
#[test]
fn box_vectors() {
    let l = lander();
    let c = l.boxes_contract();
    let w = Wallet::at(&[7; 32], &l);
    let b = w.box_at(0, ETH).unwrap();
    let complete = BoxComplete { asset: asset_word(ETH), owner: b.owner, shares: 1_000, amount: 1_000, body: [0x2a; 32], refund: REFUND, tip: 100_000_000_000_000, tip_to: [0x71; 20], valid_until: 1_900_000_000, epoch: 0, signature: [0; 65] };
    let reclaim = BoxReclaim { asset: asset_word(ETH), owner: b.owner, token: [0; 20], to: OUT_TO, valid_until: 1_900_000_000, epoch: 1, signature: [0; 65] };
    let sig = |d: &[u8; 32]| crate::boxes::sign(&w.keys.box_root.key(0), d);
    let lines = [
        format!("owner {}", hex(&b.owner)),
        format!("box {}", hex(&b.address)),
        format!("domain {}", hex(&c.domain())),
        format!("complete {} {}", hex(&c.complete_digest(&complete)), hex(&sig(&c.complete_digest(&complete)))),
        format!("reclaim {} {}", hex(&c.reclaim_digest(&reclaim)), hex(&sig(&c.reclaim_digest(&reclaim)))),
    ];
    let want = [
        "owner e4a337b2e6ee0cab4f5fe42381ada5780e12b2b0",
        "box f4012912c8248d80022d4674fa8fd2f85171cd46",
        "domain 6b6494d1d6f75e84efb22c2ba4c454b09222b65cca856626f7eb0fcd25fa02ec",
        "complete 91cbe9c827480ec45c0a53b5f38dfc4050282e077d4fad761915eb3d813fd8cb c5158b284873a5813ff5456d553f9db49502c7416b5e2cbada42c6466f46e53129bbdf486d74774ffbbee6fad8b6f09e13244f4d6d633df10a6b3e080ee759df1c",
        "reclaim 6af98d8699cd2b86ccd0b0d6c685c1b302d3abdbdb90f08b88dd9dea1a64bd6a 2fbca84ff5730b14cf2098d08b9c43c5b0a2c2e21761073679445f172aae5f726a6779e22ec5ee7e1660cc6bbeddbfef0890a1661d51badb697288221bef0e1c1c",
    ];
    assert_eq!(lines.to_vec(), want.map(String::from).to_vec());
    assert_eq!(crate::boxes::signer(&c.complete_digest(&complete), &sig(&c.complete_digest(&complete))), Some(b.owner));
}

/// The alpha's boxes contract takes its messages without an epoch, whatever epoch a call is built with; any other contract signs it.
#[test]
fn the_alphas_box_messages_name_no_epoch() {
    let alpha = BoxesContract { chain_id: 1, address: crate::boxes::ALPHA_BOXES, code_hash: [0xc0; 32] };
    assert!(alpha.is_alpha());
    assert!(!BoxesContract { chain_id: 11_155_111, ..alpha }.is_alpha());
    assert!(!lander().boxes_contract().is_alpha());
    for epoch in [0, 7] {
        let complete = BoxComplete { asset: asset_word(ETH), owner: [1; 20], shares: 1_000, amount: 1_000, body: [0x2a; 32], refund: REFUND, tip: 100_000_000_000_000, tip_to: [0x71; 20], valid_until: 1_900_000_000, epoch, signature: [0; 65] };
        let reclaim = BoxReclaim { asset: asset_word(ETH), owner: [1; 20], token: [0; 20], to: OUT_TO, valid_until: 1_900_000_000, epoch, signature: [0; 65] };
        assert_eq!(hex(&alpha.complete_digest(&complete)), "3e3b04c35d589360b75ef410230654ef894dc9dca2a4f3aaa6a5ec47bd970c79");
        assert_eq!(hex(&alpha.reclaim_digest(&reclaim)), "ca114415e3f02159232f29b0e97e755caf4b2093962db670a08e132746a890ed");
    }
}

// ──────────────────── exodus ────────────────────

const EXODUS_FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../test/fixtures/tacit-blocks-v2-exodus.json");
/// Where each of Alice, Bob and Carol binds their notes.
const EXODUS_TO: [[u8; 20]; 3] = [[0xa1; 20], [0xb1; 20], [0xc1; 20]];

/// A landed block as the landing contract takes it: its time, what was queued for it and its public words.
struct Made {
    time: u64,
    forced: Vec<Vec<u8>>,
    words: Vec<u8>,
}

/// Alice, Bob and Carol, wallets made for the test landing contract (`lander`), through four blocks in all four assets, some
/// spends their own, some through the queue:
/// 1. deposits in every asset at a rate of one (Bob's ETH and Carol's wstETH queued);
/// 2. Alice sends TAC to Bob and exits ETH, Bob sends DAI to Carol, and Carol sends wstETH to Alice through the queue;
/// 3. Bob sends ETH to Carol with a tip, Alice sends wstETH to Bob; Alice's DAI deposit and Carol's TAC exit are queued;
/// 4. Carol sends DAI to Alice, Bob sends TAC to Alice, and Alice's wstETH exit is queued.
///
/// Every wallet then has spent notes, unspent ones and zero-value ones in several assets.
struct ExodusWorld {
    leader: Leader,
    ws: [Wallet; 3],
    made: Vec<Made>,
    /// The nullifier tree after block 1, before any note was spent.
    nfs_one: NfTree,
}

impl ExodusWorld {
    fn land(&mut self, own: &[&Built], queued: &[&Built]) {
        let time = self.leader.time;
        let forced: Vec<Vec<u8>> = queued.iter().map(|b| b.payload.clone()).collect();
        let (out, taken) = self.leader.land::<Checked>(own, &forced).unwrap();
        assert!(taken.iter().all(|t| *t), "every queued entry is taken");
        for w in &mut self.ws {
            w.scan(self.leader.blocks.last().unwrap()).unwrap();
        }
        self.made.push(Made { time, forced, words: out.encode() });
    }

    fn terms(&self) -> [Terms; 4] {
        [ETH, TAC, DAI, WSTETH].map(|a| terms(&self.leader.state, a))
    }

    fn frozen(&self) -> exodus::Frozen {
        exodus::Frozen::from_state(&self.leader.state.to_bytes()).unwrap()
    }
}

fn exodus_world() -> ExodusWorld {
    let l = lander();
    let ws = [Wallet::at(&[1; 32], &l), Wallet::at(&[2; 32], &l), Wallet::at(&[3; 32], &l)];
    let mut x = ExodusWorld { leader: Leader::new(), ws, made: vec![], nfs_one: NfTree::default() };
    let dep = |w: &Wallet, t: &Terms, amount: u64, nonce: u64| sham(&w.deposit(t, t.bought(amount, 0), amount, 0, nonce, REFUND).unwrap());

    let [eth, tac, dai, wst] = x.terms();
    let [alice, bob, carol] = &x.ws;
    let a1 = dep(alice, &eth, 300_000_000, 0);
    let a2 = dep(alice, &tac, 600_000_000, 1);
    let b1 = dep(bob, &dai, 5_000_000_000, 0);
    let b2 = dep(bob, &eth, 200_000_000, 1);
    let c1 = dep(carol, &wst, 50_000_000, 0);
    let c2 = dep(carol, &tac, 300_000_000, 1);
    x.land(&[&a1, &a2, &b1, &c2], &[&b2, &c1]);
    x.nfs_one = x.leader.nfs.clone();

    let [eth, tac, dai, wst] = x.terms();
    let [alice, bob, carol] = &x.ws;
    let s1 = sham(&alice.send(&tac, bob.address(), 200_000_000, tac.least_fee()).unwrap());
    let s2 = sham(&bob.send(&dai, carol.address(), 1_000_000_000, dai.least_fee()).unwrap());
    let s3 = sham(&carol.send(&wst, alice.address(), 10_000_000, wst.least_fee()).unwrap());
    let e1 = sham(&alice.exit(&eth, OUT_TO, 50_000_000, eth.least_fee()).unwrap());
    x.land(&[&s1, &s2, &e1], &[&s3]);

    let [eth, tac, dai, wst] = x.terms();
    let [alice, bob, carol] = &x.ws;
    let b3 = sham(&bob.send(&eth, carol.address(), 50_000_000, eth.fee_for_tip(700, true).unwrap()).unwrap());
    let a4 = sham(&alice.send(&wst, bob.address(), 5_000_000, wst.least_fee()).unwrap());
    let a3 = dep(alice, &dai, 2_000_000_000, 2);
    let c3 = sham(&carol.exit(&tac, OUT_TO, 100_000_000, tac.least_fee()).unwrap());
    x.land(&[&b3, &a4], &[&a3, &c3]);

    let [_, tac, dai, wst] = x.terms();
    let [alice, bob, carol] = &x.ws;
    let c4 = sham(&carol.send(&dai, alice.address(), 400_000_000, dai.least_fee()).unwrap());
    let b4 = sham(&bob.send(&tac, alice.address(), 100_000_000, tac.least_fee()).unwrap());
    let a5 = sham(&alice.exit(&wst, OUT_TO, 2_000_000, wst.least_fee()).unwrap());
    x.land(&[&c4, &b4], &[&a5]);
    x
}

/// The frozen nullifier tree's record just below a spent note's nullifier: in the tree, but pointing at the nullifier itself.
fn below(nfs: &NfTree, nf: &[u8; 32]) -> NfLow {
    let (&value, _) = nfs.by_value.range(..*nf).next_back().unwrap();
    let m = nfs.member(&value).unwrap();
    NfLow { value, next: m.next, index: m.index, path: m.path }
}

/// What the exodus pays: every unspent note's shares, summed over the three wallets, are each asset's shares, so the exits pay out
/// the pool (less rounding, and less what VIRTUAL holds back of the fees' gains); every exit's witness shows its nullifier absent
/// from the frozen tree, and each spent note's nullifier is in it; zero-value notes are left out.
#[test]
fn an_exodus_pays_every_unspent_note_and_no_spent_one() {
    let x = exodus_world();
    let frozen = x.frozen();
    assert_eq!((frozen.note_root, frozen.note_count, frozen.nf_root, frozen.nf_size), (x.leader.state.notes.root, x.leader.state.notes.len, x.leader.state.nf_root, x.leader.state.nf_size));
    let mut held = [0u128; 4];
    let mut units = [0u128; 4];
    let mut notes = [0u128; 4];
    let (mut spent, mut zero) = (0, 0);
    for w in &x.ws {
        for n in w.notes() {
            match (n.spent, n.value) {
                (Some(_), _) => {
                    spent += 1;
                    assert!(x.leader.nfs.absent(&n.nullifier).is_none(), "a spent note's nullifier is in the tree");
                }
                (None, 0) => zero += 1,
                (None, v) => {
                    notes[n.asset as usize - 1] += 1;
                    held[n.asset as usize - 1] += v as u128;
                    units[n.asset as usize - 1] += frozen.units(n.asset, v) as u128;
                }
            }
        }
        let exits = w.exodus_exits(&frozen, |nf| x.leader.nfs.absent(nf)).unwrap();
        let unspent: Vec<_> = w.notes().iter().filter(|n| n.spent.is_none() && n.value > 0).collect();
        assert_eq!(exits.len(), unspent.len());
        for (e, n) in exits.iter().zip(unspent) {
            assert_eq!((e.position, e.asset, e.value, e.nullifier), (n.position, n.asset, n.value, n.nullifier));
            assert!(nf_absent(&frozen.nf_root, frozen.nf_size, &e.nullifier, &e.low));
            assert!(e.siblings.iter().all(|s| digest_of(s).is_some()), "every sibling is canonical");
            assert_eq!(crate::tree::root_of(&digest_of(&n.leaf).unwrap(), n.position, n.path()), digest_of(&frozen.note_root).unwrap());
        }
        let calls = w.exodus_exit_calls(&exits, EXODUS_TO[0], EXODUS_TO[0]).unwrap();
        assert_eq!(calls.len(), exits.len().div_ceil(exodus::EXITS_PER_CALL));
        for (c, chunk) in calls.iter().zip(exits.chunks(exodus::EXITS_PER_CALL)) {
            assert_eq!(c.len(), 4 + 32 * 3 + 76 * 32 * chunk.len());
        }
    }
    assert!(spent >= 9 && zero >= 6, "the world spends notes and makes zero-value ones: {spent} spent, {zero} of no value");
    for a in 0..4 {
        let p = x.leader.state.pools[a];
        assert_eq!(held[a], p.shares as u128, "the unspent notes hold every share of asset {}", a + 1);
        // what stays behind is VIRTUAL's part of what the fees added to the pool, and rounding: at most a unit a note
        let kept = (p.pool - p.shares) as u128 * VIRTUAL[a] / (p.shares as u128 + VIRTUAL[a]);
        assert!(units[a] <= p.pool as u128 && units[a] + kept + notes[a] + 1 >= p.pool as u128, "the exits pay out asset {}'s pool, but for VIRTUAL's part and rounding", a + 1);
    }
}

/// A wallet builds exits only against the frozen state it has scanned to, and only with witnesses that show each nullifier absent:
/// a wallet a block behind, a witness from an older tree, one that points at a spent nullifier or none at all are refused. The
/// commitment and the bind name an address an exit may pay, from a wallet made for its landing contract.
/// What a frozen chain says once the wallet's commitment there (made at `committed`) is a day old: the reading `exodus_bind_call` takes.
fn settled(l: &Lander, committed: u64) -> exodus::CommitRead {
    exodus::CommitRead { chain_id: l.chain_id, lander: l.lander, committed, now: committed + 86_400, frozen: true }
}

/// What a `bind` reveals, the bind key and the nullifier key, spends none of the wallet's notes: with every other part of an
/// unspent note's witness, the spend relation refuses each of them (or a hash of one) in the spend secret's place, and the bind key
/// alone names none of the note's nullifier. The wallet's own secret spends it; and the exodus that reveals them pays the note out
/// (`an_exodus_pays_every_unspent_note_and_no_spent_one`; the fixture's run on the contract, `TacitBlocksV2ExodusE2E.t.sol`).
#[test]
fn a_revealed_bind_key_spends_nothing() {
    use p3_field::PrimeCharacteristicRing;
    use tacit_spend_v2::{bind_hash, check, nullifier_key, Input, Statement, F};
    let x = exodus_world();
    let alice = &x.ws[0];
    let frozen = x.frozen();
    let (bk, nk) = alice.exodus_keys();
    let (bind, nk) = (digest_of(&bk).unwrap(), digest_of(&nk).unwrap());
    assert_eq!(nk, nullifier_key(&alice.keys.secret));
    assert_ne!(word_of(&alice.keys.secret), word_of(&nk));
    let n = alice.exodus_notes().find(|n| n.spent.is_none()).unwrap();
    let root = digest_of(&frozen.note_root).unwrap();
    let st = Statement::of(&[None, None], &[None, None], root, [F::ZERO; 8], F::from_u32(n.asset), 0, n.value, 0);
    let spend_with = |spend: Digest| {
        let input = Input { spend, bind_hash: bind_hash(&bind), rho: n.rho, value: n.value, index: n.position as u32, path: *n.path() };
        let inputs = [Some(input), None];
        let s = Statement { nf: [digest_of(&n.nullifier).unwrap(), [F::ZERO; 8]], ..st.clone() };
        check(&inputs, &[None, None], &s)
    };
    assert!(spend_with(alice.keys.secret).is_ok(), "the spend secret spends the note");
    for guess in [bind, nk, bind_hash(&bind), alice.keys.owner] {
        assert!(spend_with(guess).is_err());
    }
    // the bind key, its hash or the owner key names no nullifier of the note; the nullifier key does, which the exit needs
    for k in [bind, bind_hash(&bind), alice.keys.owner] {
        assert_ne!(word_of(&nullifier(&k, n.position as u32)), n.nullifier);
    }
    assert_eq!(word_of(&nullifier(&nk, n.position as u32)), n.nullifier);
}

#[test]
fn an_exodus_needs_the_frozen_state_and_true_witnesses() {
    let x = exodus_world();
    let frozen = x.frozen();
    let alice = &x.ws[0];
    let mut behind = Wallet::at(&[1; 32], &lander());
    for b in &x.leader.blocks[..3] {
        behind.scan(b).unwrap();
    }
    assert!(behind.exodus_exits(&frozen, |nf| x.leader.nfs.absent(nf)).unwrap_err().contains("not the frozen one"));
    // no record or a bad one leaves a note out (never fails the batch, never lets it exit)
    assert!(alice.exodus_exits(&frozen, |_| None).unwrap().is_empty());
    assert!(alice.exodus_exits(&frozen, |nf| x.nfs_one.absent(nf)).unwrap().is_empty());
    let spent = alice.notes().iter().find(|n| n.spent.is_some()).unwrap();
    assert!(alice.exodus_exits(&frozen, |_| Some(below(&x.leader.nfs, &spent.nullifier))).unwrap().is_empty());
    // one note without a record is skipped, the rest still exit
    let all = alice.exodus_exits(&frozen, |nf| x.leader.nfs.absent(nf)).unwrap();
    let first = all[0].nullifier;
    let rest = alice.exodus_exits(&frozen, |nf| if *nf == first { None } else { x.leader.nfs.absent(nf) }).unwrap();
    assert_eq!(rest.len() + 1, all.len());
    // a note a node's lists marked spent is still asked about
    assert!(alice.exodus_notes().count() > alice.notes().iter().filter(|n| n.spent.is_none() && n.value > 0).count());
    // a witness for the nullifier just past another, or a record past it, shows nothing
    let n = alice.exodus_notes().find(|n| n.spent.is_none()).unwrap();
    let mut w = x.leader.nfs.absent(&n.nullifier).unwrap();
    w.index += 1;
    assert!(!nf_absent(&frozen.nf_root, frozen.nf_size, &n.nullifier, &w));

    let l = lander();
    for to in [l.lander, l.tac, l.switched_tac, l.dai, l.wsteth, l.boxes, [0; 20]] {
        assert!(alice.exodus_commitment(to).is_err() && alice.exodus_bind_call(to, &[], &[settled(&l, 1)]).is_err());
    }
    assert!(Wallet::new(&[1; 32], chain()).exodus_commitment(EXODUS_TO[0]).is_err(), "a wallet not made for its landing contract");
    let c = alice.exodus_commitment(EXODUS_TO[0]).unwrap();
    let (bk, nk) = alice.exodus_keys();
    let chain_word = [[0u8; 24].as_slice(), &l.chain_id.to_be_bytes()].concat();
    assert_eq!(c, crate::boxes::keccak(&[&chain_word, &[[0u8; 12].as_slice(), &l.lander].concat(), &bk, &nk, &[[0u8; 12].as_slice(), &EXODUS_TO[0]].concat()]));
    assert_ne!(c, alice.exodus_commitment(EXODUS_TO[1]).unwrap());
    assert_ne!(c, x.ws[1].exodus_commitment(EXODUS_TO[0]).unwrap());
    assert_eq!(alice.exodus_commit_call(EXODUS_TO[0]).unwrap().len(), 36);
    let bind = alice.exodus_bind_call(EXODUS_TO[0], &[], &[settled(&l, 1)]).unwrap();
    assert_eq!((bind.len(), &bind[4..36], &bind[36..68], &bind[80..]), (100, bk.as_slice(), nk.as_slice(), EXODUS_TO[0].as_slice()));
    // the selectors are the contract's, as `cast sig` gives them
    assert_eq!(hex(&alice.exodus_commit_call(EXODUS_TO[0]).unwrap()[..4]), "f14fcbc8");
    assert_eq!(hex(&bind[..4]), "13431471");
    let exits = alice.exodus_exits(&frozen, |nf| x.leader.nfs.absent(nf)).unwrap();
    assert_eq!(hex(&exodus::exit_call(&alice.exodus_owner(), &exits[..1])[..4]), "28d69d47");
    // exits only while the chain binds the notes to the wallet's own address
    assert!(alice.exodus_exit_calls(&exits, [0; 20], EXODUS_TO[0]).unwrap_err().contains("not bound yet"));
    assert!(alice.exodus_exit_calls(&exits, EXODUS_TO[1], EXODUS_TO[0]).unwrap_err().contains("another address"));
    assert_eq!(alice.exodus_exit_calls(&exits, EXODUS_TO[0], EXODUS_TO[0]).unwrap()[0], exodus::exit_call(&alice.exodus_owner(), &exits[..exits.len().min(exodus::EXITS_PER_CALL)]));
    // a commit for every deployment: this one's first, each other once (the same address on another chain is another deployment),
    // each its own commitment
    let other = [0x7a; 20];
    let here = (l.chain_id, l.lander);
    // (a deployment on another chain, its own tokens: none is a payout of the tests)
    let el = |chain: u64, lander: [u8; 20]| exodus::Elsewhere { chain_id: chain, lander, tac: [0x31; 20], switched_tac: [0x32; 20], dai: [0x33; 20], wsteth: [0x34; 20] };
    let calls = alice.exodus_commit_calls(EXODUS_TO[0], &[el(1, other), el(here.0, here.1), el(1, other), el(1, l.lander), el(5, [0; 20])]).unwrap();
    assert_eq!(calls.iter().map(|(d, _)| *d).collect::<Vec<_>>(), vec![here, (1, other), (1, l.lander)]);
    assert_eq!(calls[0].1, alice.exodus_commit_call(EXODUS_TO[0]).unwrap());
    assert_eq!(calls[1].1, exodus::commit_call(&exodus::commitment(1, &other, &bk, &nk, &EXODUS_TO[0])));
    assert_eq!(calls[2].1 == calls[0].1, l.chain_id == 1, "the commitment names its chain: one address on two chains is two commitments");
    assert_eq!(calls[2].1, exodus::commit_call(&exodus::commitment(1, &l.lander, &bk, &nk, &EXODUS_TO[0])));
    assert_ne!(exodus::commitment(1, &l.lander, &bk, &nk, &EXODUS_TO[0]), exodus::commitment(2, &l.lander, &bk, &nk, &EXODUS_TO[0]));
    assert_ne!(calls[0].1, calls[1].1);
    assert!(alice.exodus_commit_calls(EXODUS_TO[0], &[el(1, EXODUS_TO[0])]).is_err(), "paying a landing contract");
    assert!(alice.exodus_commit_calls(l.dai, &[el(1, other)]).is_err(), "paying a dead end");
    assert!(alice.exodus_commit_calls(EXODUS_TO[0], &[el(0, other)]).is_err(), "a deployment with no chain id");
    // another deployment's own tokens are dead ends of its chain: a payout that is one of them is refused when the commitments are
    // made and again when the keys would be revealed, whatever this chain's own tokens are
    let (to, there) = ([0x5e; 20], el(1, other));
    assert!(alice.exodus_commit_calls(to, &[there]).is_ok());
    for (what, d) in [
        ("TAC", exodus::Elsewhere { tac: to, ..there }),
        ("the switched TAC", exodus::Elsewhere { switched_tac: to, ..there }),
        ("DAI", exodus::Elsewhere { dai: to, ..there }),
        ("wstETH", exodus::Elsewhere { wsteth: to, ..there }),
        ("its landing contract", exodus::Elsewhere { lander: to, ..there }),
    ] {
        let why = alice.exodus_commit_calls(to, &[d]).unwrap_err();
        assert!(why.contains("whose `bind` refuses it"), "{what}: {why}");
        let reads = [settled(&l, 1), exodus::CommitRead { chain_id: d.chain_id, lander: d.lander, committed: 50, now: 9_000, frozen: false }];
        assert!(alice.exodus_bind_call(to, &[d], &reads).is_err(), "{what}: no key is revealed for a payout that chain refuses");
    }

    // the bind call only once every deployment's chain shows the wallet's commitment mined before the block read, this chain frozen
    // and its commitment REVEAL_DELAY old
    let elsewhere = [el(1, other), el(1, l.lander)];
    let read = |d: (u64, [u8; 20]), committed: u64, now: u64| exodus::CommitRead { chain_id: d.0, lander: d.1, committed, now, frozen: false };
    let all = [settled(&l, 1), read((1, other), 50, 51), read((1, l.lander), 7, 9_000)];
    assert_eq!(alice.exodus_bind_call(EXODUS_TO[0], &elsewhere, &all).unwrap(), bind, "the other chains need not be frozen");
    let refused = |reads: &[exodus::CommitRead]| alice.exodus_bind_call(EXODUS_TO[0], &elsewhere, reads).unwrap_err();
    assert!(refused(&all[..2]).contains("no reading"), "a deployment with no reading");
    assert!(refused(&[all[0], all[1], read((5, l.lander), 7, 9_000)]).contains("no reading"), "a reading of another chain");
    assert!(refused(&[all[0], read((1, other), 0, 51), all[2]]).contains("not mined"), "a commitment not mined there");
    assert!(refused(&[all[0], read((1, other), 51, 51), all[2]]).contains("timed like the block read"), "one a copier could tie");
    assert!(refused(&[exodus::CommitRead { frozen: false, ..all[0] }, all[1], all[2]]).contains("not frozen"), "a live chain");
    let young = exodus::CommitRead { committed: 1, now: exodus::REVEAL_DELAY, ..all[0] };
    assert!(refused(&[young, all[1], all[2]]).contains("REVEAL_DELAY"), "a commitment not an hour old");
    assert!(alice.exodus_bind_call(EXODUS_TO[0], &elsewhere, &[exodus::CommitRead { now: 1 + exodus::REVEAL_DELAY, ..young }, all[1], all[2]]).is_ok());
    // the wallet's own deployment needs a reading too
    assert!(alice.exodus_bind_call(EXODUS_TO[0], &[], &[]).unwrap_err().contains("no reading"));
    // a witness crosses the wasm boundary and back
    let b = exodus::witness_to_bytes(&exits[0].nullifier, &exits[0].low);
    assert_eq!(b.len(), exodus::WITNESS_LEN);
    assert_eq!(exodus::witness_from_bytes(&b), Some((exits[0].nullifier, exits[0].low.clone())));
    assert_eq!(exodus::witness_from_bytes(&b[1..]), None);
}

/// The fixture `TacitBlocksV2ExodusE2E.t.sol` lands, freezes and empties: the four blocks as the block program commits and publishes
/// them, the frozen state's bytes, and each wallet's commit, bind and exit calls with what they pay; and for every spent note an exit
/// with the frozen tree's record just below its nullifier and one with the record that showed it absent after block 1, both refused.
/// Set TACIT_V2_WRITE_FIXTURE=1 to write it after a change; otherwise it must be what the wallets make.
#[test]
fn exodus_fixture() {
    let x = exodus_world();
    let frozen = x.frozen();
    let hx = |b: &[u8]| format!("\"0x{}\"", hex(b));
    let list = |v: Vec<String>| format!("[{}]", v.join(", "));
    let mut blocks = vec![];
    for (i, m) in x.made.iter().enumerate() {
        let (d, p) = (&x.leader.data[i], &x.leader.blocks[i]);
        let leaves: Vec<u8> = d.outputs.iter().flat_map(|o| o[..32].to_vec()).collect();
        blocks.push(format!(
            "    {{\n      \"time\": {},\n      \"forced\": {},\n      \"publicValues\": {},\n      \"leaves\": {},\n      \"memos\": {},\n      \"nullifiers\": {},\n      \"anchors\": {},\n      \"deposits\": {},\n      \"exits\": {}\n    }}",
            m.time,
            list(m.forced.iter().map(|f| hx(f)).collect()),
            hx(&m.words),
            hx(&leaves),
            hx(&p.memos.concat()),
            hx(&d.nullifiers.concat()),
            hx(&d.anchors.concat()),
            hx(&d.deposits.concat()),
            hx(&d.exits.concat())
        ));
    }
    let mut owners = vec![];
    let (mut spent, mut stale) = (vec![], vec![]);
    let mut totals = [0u64; 4];
    for (w, to) in x.ws.iter().zip(EXODUS_TO) {
        let exits = w.exodus_exits(&frozen, |nf| x.leader.nfs.absent(nf)).unwrap();
        let mut paid = [0u64; 4];
        for e in &exits {
            paid[e.asset as usize - 1] += frozen.units(e.asset, e.value);
        }
        for a in 0..4 {
            totals[a] += paid[a];
        }
        owners.push(format!(
            "    {{\n      \"to\": {},\n      \"owner\": {},\n      \"commitCall\": {},\n      \"bindCall\": {},\n      \"exitCalls\": {},\n      \"notes\": {},\n      \"paid\": [{}]\n    }}",
            hx(&to),
            hx(&w.exodus_owner()),
            hx(&w.exodus_commit_call(to).unwrap()),
            hx(&w.exodus_bind_call(to, &[], &[settled(&lander(), 1)]).unwrap()),
            list(w.exodus_exit_calls(&exits, to, to).unwrap().iter().map(|c| hx(c)).collect()),
            exits.len(),
            paid.map(|p| p.to_string()).join(", ")
        ));
        for n in w.notes().iter().filter(|n| n.spent.is_some()) {
            spent.push(hx(&exodus::exit_call(&w.exodus_owner(), &[exodus::Exit::of(n, below(&x.leader.nfs, &n.nullifier))])));
            stale.push(hx(&exodus::exit_call(&w.exodus_owner(), &[exodus::Exit::of(n, x.nfs_one.absent(&n.nullifier).unwrap())])));
        }
    }
    let pools: Vec<String> = frozen.pools.iter().flat_map(|p| [p.pool.to_string(), p.shares.to_string()]).collect();
    let j = format!(
        "{{\n  \"chainId\": 31337,\n  \"lander\": {},\n  \"relation\": {},\n  \"emptyRoot\": {},\n  \"genesis\": {},\n  \"refund\": {},\n  \"count\": {},\n  \"blocks\": [\n{}\n  ],\n  \"state\": {},\n  \"stateBytes\": {},\n  \"noteRoot\": {},\n  \"nfRoot\": {},\n  \"pools\": [{}],\n  \"owners\": [\n{}\n  ],\n  \"totals\": [{}],\n  \"spent\": {},\n  \"stale\": {}\n}}\n",
        hx(&lander().lander),
        hx(&Checked::ID),
        hx(&Checked::zeros()[TREE_DEPTH]),
        hx(&State::genesis::<Checked>(chain()).digest()),
        hx(&REFUND),
        x.made.len(),
        blocks.join(",\n"),
        hx(&x.leader.state.digest()),
        hx(&x.leader.state.to_bytes()),
        hx(&frozen.note_root),
        hx(&frozen.nf_root),
        pools.join(", "),
        owners.join(",\n"),
        totals.map(|t| t.to_string()).join(", "),
        list(spent),
        list(stale)
    );
    if std::env::var("TACIT_V2_WRITE_FIXTURE").as_deref() == Ok("1") {
        std::fs::write(EXODUS_FIXTURE, &j).unwrap();
    }
    assert_eq!(std::fs::read_to_string(EXODUS_FIXTURE).expect("the fixture (TACIT_V2_WRITE_FIXTURE=1 writes it)"), j, "the fixture is stale");
}

// ──────────────────── seed and short address ────────────────────

/// The seed from a sign-in's root and the root from a wallet's signature, against HMAC-SHA256 worked out apart (Python's hmac): and the
/// signature's root is not the earlier Tacit key (its SHA-256), whose public key every tacit1 address shows.
#[test]
fn the_seed_comes_from_the_sign_ins_root() {
    let root: [u8; 32] = core::array::from_fn(|i| i as u8 + 1);
    assert_eq!(hex(&crate::seed_from_root(&root)), "669a2db568c3025a62fd051808191c2c8624feb9159df5c5e2d7af1eb8e5d17e");
    let mut sig = [0u8; 65];
    sig[..64].copy_from_slice(&core::array::from_fn::<u8, 64, _>(|i| i as u8));
    sig[64] = 27;
    let r = crate::signature_root(&sig);
    assert_eq!(hex(&r), "d4c415ddee210ef1072d805e553c60ea47dc427e41679b6bb78283904bcfd627");
    assert_ne!(hex(&r), "cfc16bde70e778d411caca24b426345fbfbe2d0075e7c8269e0a746126fb77f5", "not the earlier Tacit key");
    assert_ne!(crate::seed_from_root(&r), r);
}

/// The short form carries the address's fingerprint: it reads back, names that address and no other, and neither decoder takes the
/// other's form.
#[test]
fn a_short_address_names_its_whole_address() {
    let a = Keys::from_seed(&[7; 32]).address().clone();
    let b = Keys::from_seed(&[8; 32]).address().clone();
    let short = a.encode_short();
    assert_eq!(short.len(), "tacit2:".len() + crate::keys::SHORT_LEN);
    assert_eq!(Address::decode_short(&short).unwrap(), a.fingerprint());
    assert_eq!(Address::decode_short(&short.to_uppercase().replacen("TACIT2:", "tacit2:", 1)).unwrap(), a.fingerprint());
    assert_eq!(a.fingerprint(), crate::sha256(&[b"tacit-v2-address-id", &a.to_bytes()]));
    assert_ne!(a.fingerprint(), b.fingerprint());
    assert!(Address::decode(&short).unwrap_err().contains("short address"));
    assert!(Address::decode_short(&a.encode()).is_err());
    assert!(Address::decode_short("tacit1qqqq").is_err());
    assert_eq!(Address::decode(&a.encode()).unwrap(), a);
}

#[test]
fn deposit_lookup_is_bounded_and_does_not_advance_the_wallet() {
    let w = world();
    let restored = Wallet::new(&[1; 32], chain());
    let before = restored.counters();
    for asset in [ETH, TAC, DAI, WSTETH] {
        let t = terms(&w.leader.state, asset);
        let amount = 90_000_000;
        let shares = t.bought(amount, 20);
        let make = |fee, refund| w.alice.deposit(&t, shares, amount, fee, 23, refund).unwrap().deposit.unwrap().record();
        let record = make(300, REFUND);
        assert_eq!(record, make(300, OUT_TO));
        assert_ne!(record, make(0, REFUND));
        assert_eq!(restored.lookup_deposit(&record, &[0, 300], 20, 4), Ok(Some((300, 23))));
        assert_eq!(restored.lookup_deposit(&record, &[0, 300], 20, 3), Ok(None));
        assert_eq!(restored.lookup_deposit(&record, &[0], 23, 1), Ok(None));
        assert_eq!(w.bob.lookup_deposit(&record, &[300], 23, 1), Ok(None));
        assert!(restored.lookup_deposit(&record, &[300], u64::MAX, 1).is_err());
        assert!(restored.lookup_deposit(&record, &[0, 300], 0, 33).is_err());
        assert!(restored.lookup_deposit(&record, &[], 0, 1).is_err());
        assert!(restored.lookup_deposit(&record, &[300], 0, 0).is_err());
        assert_eq!(restored.counters(), before);
    }
}
