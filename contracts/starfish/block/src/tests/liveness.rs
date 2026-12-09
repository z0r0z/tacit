//! Liveness under adversarial queue entries: whatever anyone posts, a block that reaches it builds and applies, passes it over unless
//! it is a spend the block may take, and the queue moves past it. Under `Sham` a proof is anyone's to make, so the entries here are
//! either refused before their proof is asked (malformed bytes, a header or body that does not check out, values out of range, keys
//! spent before), refused by it (a proof that is not the spend's), or spends a sound relation could prove too (backed by notes or a
//! deposit); none is a spend of value its notes do not hold.
//!
//!   TACIT_V2_LIVENESS_ROUNDS=n random rounds (default 40), TACIT_V2_SEED=s.

use super::engine::Gen;
use super::*;

/// The KoalaBear modulus: a digest word at or past it is not canonical.
const P: u32 = 0x7f00_0001;

/// A chain after one block of deposits in every asset, and the notes it made: per asset, (shares, nullifier) of two notes.
fn chain_with_notes() -> (Chain, Vec<[(u64, [u8; 32]); 2]>) {
    let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
    let ch = c.state.chain;
    let mut own = vec![];
    let mut notes = vec![];
    for a in 0..ASSETS {
        let v = 1_000_000_000u64;
        let (n0, n1) = (100 + 2 * a as u8, 101 + 2 * a as u8);
        own.push(spend(&ch, ALL[a], Z, [Z; 2], [leaf(n0), leaf(n1)], [2 * v, 0, 0], Dest::None, [2 * v, 0], n0).1);
        notes.push([(v, nfk(n0)), (v, nfk(n1))]);
    }
    c.block(&own, &[], T1).unwrap();
    (c, notes)
}

/// The block `c` builds with `own` and `queued` must apply, take exactly what `want` says (where it says), and move the queue past
/// every entry.
fn holds(c: &mut Chain, own: &[SpendIn], queued: &[Vec<u8>], want: &[bool], time: u64, why: &str) -> Built {
    holds_where(c, own, queued, Some(want), time, why)
}

fn holds_where(c: &mut Chain, own: &[SpendIn], queued: &[Vec<u8>], want: Option<&[bool]>, time: u64, why: &str) -> Built {
    let (len, mut hash) = (c.state.queue_len, c.state.queue_hash);
    let before = c.state.pools;
    let built = c.block_to(own, queued, time, LEADER).unwrap_or_else(|e| panic!("{why}: the block fails: {e}"));
    if let Some(want) = want {
        assert_eq!(built.taken, want, "{why}: what is taken");
    }
    for p in queued {
        hash = queue_step(&hash, &payload_hash(p));
    }
    assert_eq!((c.state.queue_len, c.state.queue_hash), (len + queued.len() as u64, hash), "{why}: the queue moves past every entry");
    for a in 0..ASSETS {
        let (b, n) = (super::engine::Price::of(&before[a], a), super::engine::Price::of(&c.state.pools[a], a));
        assert!(c.state.pools[a].pool >= c.state.pools[a].shares && b.no_lower(&n), "{why}: asset {a}");
    }
    built
}

/// `s` with its body for `ch` and `d`, its proof made for whatever its public values are.
fn proven(ch: &[u8; 32], s: Spend, d: &SpendData) -> (Spend, SpendIn) {
    sham_spend(ch, s, d)
}

/// The public values as given, proven as they stand (the body hash is not recomputed).
fn reproven(si: &SpendIn) -> SpendIn {
    SpendIn { proof: sham_proof(&si.publics), ..si.clone() }
}

/// Posted bytes for `si` as it stands, its header from `s`.
fn posted_as(s: &Spend, si: &SpendIn) -> Vec<u8> {
    let m = s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { memo_of(&o) });
    forced_payload(s, &si.proof, [&m[0], &m[1]], &si.data)
}

/// Where the parts of `post`'s bytes for a spend lie: the public values, the proof's length, the memos and the rest.
struct Layout {
    publics: usize,
    proof_len: usize,
    memos: usize,
    rest: usize,
}

fn layout(p: &[u8]) -> Layout {
    let publics = FORCED_HEADER + if p[64] & 1 != 0 { FORCED_DEPOSIT } else { 0 };
    let proof_len = publics + 32 * PUBLICS;
    let n = u32::from_be_bytes(p[proof_len..proof_len + 4].try_into().unwrap()) as usize;
    let memos = proof_len + 4 + n;
    Layout { publics, proof_len, memos, rest: memos + 2 * MEMO_LEN }
}

/// Every malformed entry below beside sound ones, in one block each and all together: the sound ones are taken, the rest passed over.
#[test]
fn malformed_queue_entries_are_passed_over() {
    let (base, notes) = chain_with_notes();
    let ch = base.state.chain;
    let r1 = base.state.notes.root;
    let other_root = Sham::zeros()[TREE_DEPTH];
    // sound spends: a TAC send with an exit, an ETH deposit, a DAI deposit beside a note
    let (sp, spi) = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(1), Z], [0, 100_000_000, 1_000_000], Dest::Address(BOB), [0, 99_900_000], 1);
    let good = post(&sp, &spi);
    let (sd, sdi) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(2), Z], [5_000, 0, 0], Dest::None, [5_000, 0], 2);
    let dgood = post(&sd, &sdi);
    let (sm, smi) = spend(&ch, DAI_ASSET, r1, [notes[2][0].1, Z], [leaf(3), leaf(4)], [7_000_000, 0, 2_000_000], Dest::None, [7_000_000, 0], 3);
    let mgood = post(&sm, &smi);
    let lg = layout(&good);
    let ld = layout(&dgood);

    let mut bad: Vec<(&str, Vec<u8>)> = vec![];
    let mut add = |why: &'static str, p: Vec<u8>| bad.push((why, p));
    // lengths and the header
    add("empty", vec![]);
    add("short of a header", good[..64].to_vec());
    add("a header alone", good[..FORCED_HEADER].to_vec());
    for f in [4u8, 8, 0x80, 0xff] {
        let mut p = good.clone();
        p[64] = f;
        add("unknown flags", p);
    }
    add("a deposit header cut short", dgood[..FORCED_HEADER + FORCED_DEPOSIT - 1].to_vec());
    add("public values cut short", good[..lg.proof_len - 1].to_vec());
    let mut p = good.clone();
    p[lg.proof_len..lg.proof_len + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    add("a proof length past everything", p);
    let mut p = good.clone();
    p[lg.proof_len..lg.proof_len + 4].copy_from_slice(&((good.len() - lg.proof_len - 4 + 1) as u32).to_be_bytes());
    add("a proof length one past the end", p);
    add("memos cut short", good[..lg.rest - 1].to_vec());
    add("the rest cut short", good[..good.len() - 1].to_vec());
    add("a byte after the rest", [good.as_slice(), &[0]].concat());
    let mut p = good.clone();
    p[lg.rest] = 2;
    add("a destination of no kind", p);
    let mut p = dgood.clone();
    p.truncate(ld.rest);
    p.extend_from_slice(&[1u8; 21]);
    p.extend_from_slice(&[0u8; 48]);
    add("an address where the deposit names none", p);
    let mut p = good.clone();
    p.resize(MAX_FORCED_LEN + 1, 0);
    add("over the size limit", p);
    // exactly the size limit: it parses (a proof of all the room) and its proof is not the spend's
    let room = MAX_FORCED_LEN - (good.len() - (lg.memos - lg.proof_len - 4));
    let mut p = good[..lg.proof_len].to_vec();
    p.extend_from_slice(&(room as u32).to_be_bytes());
    p.extend(vec![7u8; room]);
    p.extend_from_slice(&good[lg.memos..]);
    assert_eq!(p.len(), MAX_FORCED_LEN);
    assert!(forced_parts(&p).is_some());
    add("the size limit, filled by a proof", p);
    // proofs
    let mut p = good.clone();
    p[lg.proof_len + 4] ^= 1;
    add("a proof byte changed", p);
    let mut no_proof = spi.clone();
    no_proof.proof = vec![];
    add("no proof", post(&sp, &no_proof));
    let mut long = spi.clone();
    long.proof.push(0);
    add("a proof with a byte more", post(&sp, &long));
    // the body
    for at in [good.len() - 1, lg.rest + 3, good.len() - 40, lg.memos + 5] {
        let mut p = good.clone();
        p[at] ^= 1;
        add("a body that does not check out", p);
    }
    let mut d = spi.data.clone();
    d.amounts[1] -= 1;
    add("an amount the body does not say", posted_as(&sp, &SpendIn { data: d, ..spi.clone() }));
    let other = chain_binding(1, &LANDER);
    let (so, soi) = proven(&other, Spend { body: Z, ..sp.clone() }, &spi.data);
    add("another chain's spend", post(&so, &soi));
    let (so, soi) = proven(&chain_binding(CHAIN_ID, &BOB), Spend { body: Z, ..sd.clone() }, &sdi.data);
    add("another lander's deposit", post(&so, &soi));
    // the header against the spend
    for (why, at, x) in [("another anchor", 0usize, 1u8), ("another asset", 63, 1), ("no exit flag on an exit", 64, 2)] {
        let mut p = good.clone();
        p[at] ^= x;
        add(why, p);
    }
    let mut p = good.clone();
    p[..32].copy_from_slice(&other_root);
    add("an anchor that is the empty tree's", p);
    let mut p = mgood.clone();
    p[64] |= 2;
    add("an exit flag on no exit", p);
    for (why, at) in [("the deposit's shares", FORCED_HEADER + 7), ("the deposit's amount", FORCED_HEADER + 15), ("the deposit's body", FORCED_HEADER + 47)] {
        let mut p = dgood.clone();
        p[at] ^= 1;
        add(why, p);
    }
    let mut p = good.clone();
    p[64] |= 1;
    add("a deposit flag on no deposit", p);
    let mut p = [&dgood[..FORCED_HEADER], &dgood[FORCED_HEADER + FORCED_DEPOSIT..]].concat();
    p[64] &= !1;
    add("no deposit flag on a deposit", p);
    // public values that are not the relation's, each proven as it stands
    for (why, word, set) in [("a nullifier past the modulus", 3usize, P), ("a leaf past the modulus", 5, P), ("a root past the modulus", 0, u32::MAX), ("a body hash with a top bit", 1, 0x4000_0000)] {
        let mut s = spi.clone();
        let w = u32::from_be_bytes(s.publics[word][..4].try_into().unwrap()) | set;
        s.publics[word][..4].copy_from_slice(&w.to_be_bytes());
        let s = reproven(&s);
        let mut p = posted_as(&sp, &s);
        p[lg.publics..lg.publics + 320].copy_from_slice(&s.publics.concat());
        add(why, p);
    }
    for (why, word, byte, v) in [("asset zero", 2usize, 31usize, 0u8), ("asset five", 2, 31, 5), ("an asset's high byte", 2, 0, 1), ("a deposit past u64", 7, 23, 1), ("an exit past u64", 8, 0, 1), ("a fee past u64", 9, 20, 1)] {
        let mut s = spi.clone();
        s.publics[word][byte] = v;
        let s = reproven(&s);
        let mut p = good.clone();
        p[lg.publics..lg.publics + 320].copy_from_slice(&s.publics.concat());
        p[lg.proof_len + 4..lg.proof_len + 4 + 32].copy_from_slice(&s.proof);
        add(why, p);
    }
    // spends the program refuses on their values
    let tac = |nf: [[u8; 32]; 2], vals: [u64; 3], dest: Dest, amounts: [u64; 2], salt: u8| {
        let (s, si) = spend(&ch, TAC_ASSET, r1, nf, [leaf(50 + salt), Z], vals, dest, amounts, 50 + salt);
        post(&s, &si)
    };
    let n = notes[1][1].1;
    add("one note in both slots", tac([n, n], [0, 0, 1_000_000], Dest::None, [0, 0], 1));
    add("a fee under the least", tac([n, Z], [0, 0, 199_999], Dest::None, [0, 0], 2));
    add("an exit paying a unit past its worth", tac([n, Z], [0, 1_000_000, 1_000_000], Dest::Address(BOB), [0, 999_001], 3));
    add("an exit to address zero", tac([n, Z], [0, 1_000, 1_000_000], Dest::Address([0u8; 20]), [0, 999], 4));
    add("an exit to nowhere", tac([n, Z], [0, 1_000, 1_000_000], Dest::None, [0, 999], 5));
    add("an address with no exit", tac([n, Z], [0, 0, 1_000_000], Dest::Address(BOB), [0, 0], 6));
    add("an exit of nothing paid", tac([n, Z], [0, 1_000, 1_000_000], Dest::Address(BOB), [0, 0], 7));
    let (s, si) = spend(&ch, TAC_ASSET, Z, [n, Z], [leaf(60), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 60);
    add("a spend of notes naming no root", posted_as(&s, &si));
    let (s, si) = spend(&ch, ETH_ASSET, r1, [Z; 2], [leaf(61), Z], [5_000, 0, 0], Dest::None, [5_000, 0], 61);
    add("a deposit naming a root", post(&s, &si));
    let (s, si) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(62), Z], [0, 0, 0], Dest::None, [0, 0], 62);
    add("no notes and no deposit", post(&s, &si));
    let (s, si) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(63), Z], [5_001, 0, 0], Dest::None, [5_000, 0], 63);
    add("a deposit a share past its amount", post(&s, &si));
    let (s, si) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(64), Z], [5_000, 0, 0], Dest::None, [0, 0], 64);
    add("a deposit paying nothing", post(&s, &si));
    // keys spent before: by the earlier block, by the block's own spend, by an earlier entry, the same deposit twice
    let (s, si) = spend(&ch, ETH_ASSET, Z, [Z; 2], [leaf(100), leaf(101)], [2_000_000_000, 0, 0], Dest::None, [2_000_000_000, 0], 100);
    assert_eq!(base.nfs.member(&deposit_nullifier(&s.body)).is_some(), true, "the first block took this deposit in");
    add("a deposit taken in before", post(&s, &si));
    let mut twice = dgood.clone();
    twice[ld.memos + MEMO_LEN + 9] ^= 1; // the empty output's memo, which nothing reads: the same spend
    add("the same deposit again", twice);
    let (s, si) = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(66), Z], [0, 0, 300_000], Dest::None, [0, 0], 66);
    add("a note an earlier entry spends", post(&s, &si));
    let (s, si) = spend(&ch, WSTETH_ASSET, r1, [notes[3][0].1, Z], [leaf(67), Z], [0, 0, 1_000], Dest::None, [0, 0], 67);
    add("a note the block's own spend spends", post(&s, &si));
    let own = spend(&ch, WSTETH_ASSET, r1, [notes[3][0].1, Z], [leaf(68), Z], [0, 0, 1_000], Dest::None, [0, 0], 68).1;

    // each alone, after the sound ones
    for (why, p) in &bad {
        let mut c = base.clone();
        holds(&mut c, &[own.clone()], &[good.clone(), dgood.clone(), mgood.clone(), p.clone()], &[true, true, true, false], T2, why);
    }
    // all together, the sound ones among them
    let mut queue = vec![good.clone()];
    let mut want = vec![true];
    for (i, (_, p)) in bad.iter().enumerate() {
        queue.push(p.clone());
        want.push(false);
        if i == bad.len() / 2 {
            queue.push(dgood.clone());
            want.push(true);
        }
    }
    queue.push(mgood.clone());
    want.push(true);
    let mut c = base.clone();
    holds(&mut c, &[own.clone()], &queue, &want, T2, "all together");
    // and again in the next block, at the rates the first left: what it took is spent now, and the block still applies
    let again = holds_where(&mut c, &[], &queue, None, T2 + 1, "all of it again");
    for (j, w) in want.iter().enumerate() {
        assert!(!(*w && again.taken[j]), "an entry taken twice");
    }
}

/// Queued deposits at the top of u64: one that would carry its pool past u64 is passed over, beside the builder's own spends or
/// not, in every asset; one that fills the pool exactly is taken, and the chain goes on with every asset, its full pool passing
/// further deposits over.
#[test]
fn deposits_at_the_top_of_u64_never_stop_a_block() {
    for a in 0..ASSETS {
        let mut c = Chain::new(chain_binding(CHAIN_ID, &LANDER));
        let ch = c.state.chain;
        let d = |shares: u64, paid: u64, fee: u64, salt: u8| {
            let (s, si) = spend(&ch, ALL[a], Z, [Z; 2], [leaf(salt), Z], [shares, 0, fee], Dest::None, [paid, 0], salt);
            post(&s, &si)
        };
        // u64::MAX units for u64::MAX shares, all of it the fee: a sound spend, and the whole of it a tip
        holds(&mut c, &[], &[d(u64::MAX, u64::MAX, u64::MAX, 1)], &[true], T1, "the whole of u64 as a fee");
        assert_eq!(c.state.pools[a].shares, 0);
        let p = c.state.pools[a].pool;
        assert!(p < u64::MAX, "the tip left");
        // the pool near the top: a deposit past it is passed over, one up to it taken
        let rest = u64::MAX - p;
        let price = super::engine::Price::of(&c.state.pools[a], a);
        let most = price.most_shares(rest);
        assert!(most > 0);
        // (a deposit's pool takes in its shares' cost, so the one that nearly fills it is the shares `rest` buys; paying more than the cost
        // would be given back, not added)
        let cost = price.cost(most).unwrap();
        assert!(cost <= rest && rest - cost < cost);
        holds(&mut c, &[], &[d(most, rest, 0, 2), d(most, rest, 0, 3)], &[true, false], T2, "one nearly fills it, the next would pass it");
        assert_eq!(c.state.pools[a].pool, p + cost);
        let own = spend(&ch, ALL[(a + 1) % ASSETS], Z, [Z; 2], [leaf(4), Z], [10, 0, 0], Dest::None, [10, 0], 4).1;
        holds(&mut c, &[own], &[d(most, rest, 0, 5)], &[false], T2 + 1, "a full pool passes deposits over, another asset goes on");
    }
}

/// Random rounds: random bytes, random headers over random bytes, and sound entries with bytes changed at random, all in the
/// queue beside the builder's own spends, the first few now and then passed over unread; every block applies, takes nothing it
/// passed over, and the queue moves past every entry.
#[test]
fn random_queue_entries_never_stop_a_block() {
    let mut g = Gen(std::env::var("TACIT_V2_SEED").ok().and_then(|v| v.parse().ok()).unwrap_or(9));
    let rounds = std::env::var("TACIT_V2_LIVENESS_ROUNDS").ok().and_then(|v| v.parse().ok()).unwrap_or(40u64);
    let (mut c, _) = chain_with_notes();
    let ch = c.state.chain;
    let mut salt = 0u64;
    for round in 0..rounds {
        let mut queue = vec![];
        let r = c.state.notes.root;
        for _ in 0..1 + g.below(12) {
            salt += 1;
            let a = g.below(ASSETS as u64) as usize;
            let s = canonical(&salt.to_be_bytes());
            let (sp, si) = spend_salted(&ch, ALL[a], Z, [Z; 2], [canonical(&[b"l".as_slice(), &s].concat()), Z], [1 + g.below(1_000), 0, 0], Dest::None, [2_000, 0], s);
            let p = post(&sp, &si);
            queue.push(match g.below(4) {
                0 => {
                    let n = g.below(3_000) as usize;
                    g.bytes(n)
                }
                1 => {
                    let anchor = if g.odds(500) { Z } else { r };
                    let flags = g.below(4) as u8;
                    let (asset, n) = (asset_word(g.within(0, 5) as u8), g.below(2_600) as usize);
                    [&anchor[..], &asset, &[flags], &g.bytes(n)].concat()
                }
                _ => {
                    let mut p = p;
                    for _ in 0..1 + g.below(8) {
                        let at = g.below(p.len() as u64) as usize;
                        p[at] ^= 1 + g.below(255) as u8;
                    }
                    if g.odds(100) {
                        p.truncate(g.below(p.len() as u64) as usize);
                    }
                    p
                }
            });
        }
        salt += 1;
        let buys = c.state.pools[0].bought(0, 10_000);
        let own = spend(&ch, ETH_ASSET, Z, [Z; 2], [canonical(&salt.to_be_bytes()), Z], [buys, 0, 0], Dest::None, [10_000, 0], (salt % 251) as u8).1;
        let (len, hash, before) = (c.state.queue_len, c.state.queue_hash, c.state.pools);
        let k = if g.odds(250) { g.within(1, queue.len() as u64) as usize } else { 0 };
        let skipped: Vec<[u8; 32]> = queue[..k].iter().map(|p| payload_hash(p)).collect();
        let built = c.block_skipping(&skipped, &[own], &queue[k..], T2 + round, LEADER).unwrap_or_else(|e| panic!("round {round}: {e}"));
        let q = queue.iter().fold(hash, |q, p| queue_step(&q, &payload_hash(p)));
        assert_eq!((c.state.queue_len, c.state.queue_hash, built.out.skipped as usize), (len + queue.len() as u64, q, k));
        assert_eq!(built.taken.len(), queue.len() - k);
        // a changed byte can land only in what no check reads (the memo of an empty output); such an entry is still the deposit it was
        for (t, p) in built.taken.iter().zip(&queue[k..]) {
            if *t {
                let (s, _) = forced_spend::<Sham>(p).expect("a taken entry is a spend");
                assert!(s.dep > 0 && s.live_nullifiers().is_empty());
            }
        }
        for a in 0..ASSETS {
            assert!(super::engine::Price::of(&before[a], a).no_lower(&super::engine::Price::of(&c.state.pools[a], a)));
        }
    }
}

/// A queued spend that takes a deposit in and names that deposit's own nullifier as its note's is passed over, as one naming a
/// note twice is: else every block that reaches it would fail ("one note spent twice"), and once it is overdue the chain would stop.
/// It needs a relation that lets the spender choose a nullifier (a Poseidon2 preimage under the real one); `effects` refuses any
/// spend whose keys repeat.
#[test]
fn a_queued_spend_naming_its_own_deposits_key_is_passed_over() {
    let (mut c, notes) = chain_with_notes();
    let ch = c.state.chain;
    let r1 = c.state.notes.root;
    // a body whose deposit key is a canonical digest, so it can stand as a nullifier
    let mut salt = 0u64;
    let (s, si) = loop {
        salt += 1;
        let d = SpendData { memo_hashes: [memo_hash(&memo_of(&leaf(9))), Z], dest: Dest::None, amounts: [5_000, 0], salt: canonical(&salt.to_be_bytes()) };
        let s = Spend { root: r1, body: Z, asset: ETH_ASSET, nf: [Z; 2], out: [leaf(9), Z], dep: 5_000, exit: 0, fee: 1_000 };
        let body = body_hash(&body_bytes(&ch, &s, &d));
        let key = deposit_nullifier(&body);
        if Sham::canonical(&key) {
            let (s, si) = sham_spend(&ch, Spend { nf: [key, Z], ..s }, &d);
            assert_eq!(s.body, body, "the body does not bind the nullifiers");
            break (s, si);
        }
    };
    assert_eq!(s.spent_keys(), vec![s.nf[0], s.nf[0]], "its two keys are one");
    let p = post(&s, &si);
    let own = spend(&ch, TAC_ASSET, r1, [notes[1][0].1, Z], [leaf(10), Z], [0, 0, 1_000_000], Dest::None, [0, 0], 10).1;
    holds(&mut c, &[own], &[p], &[false], T2, "a spend whose note key is its deposit's");
}

/// A capped pool takes deposits in only while it stays within its cap, counting what comes in, exits aside, in the order spends are
/// taken: a queued deposit past it is passed over (its deposit stays pending on the contract) and the queue moves on, an exit in the
/// same block makes no room, and the builder's own deposit past it refuses the block. Other assets are counted alone.
#[test]
fn a_queued_deposit_past_its_cap_is_passed_over() {
    use super::engine::Price;
    for a in 0..ASSETS {
        let mut caps = [NO_CAP; ASSETS];
        caps[a] = 10_000_000;
        let mut c = Chain::capped(chain_binding(CHAIN_ID, &LANDER), caps);
        let ch = c.state.chain;
        // a deposit of `amount` for the most shares it buys at the chain's rate before the block
        let d = |c: &Chain, amount: u64, salt: u8| {
            let shares = Price::of(&c.state.pools[a], a).most_shares(amount);
            let (s, si) = spend(&ch, ALL[a], Z, [Z; 2], [leaf(salt), Z], [shares, 0, 0], Dest::None, [amount, 0], salt);
            (post(&s, &si), si)
        };
        // 6M and then 4M fill it exactly; 4M + 2 between them and 2 after are passed over, the queue moving past all four
        let q = [d(&c, 6_000_000, 1).0, d(&c, 4_000_002, 2).0, d(&c, 4_000_000, 3).0, d(&c, 2, 4).0];
        holds(&mut c, &[], &q, &[true, false, true, false], T1, "up to the cap");
        assert_eq!(c.state.pools[a].pool, 10_000_000);
        // an exit of the first note in the block makes no room for a deposit in it; another asset's deposit is taken
        let r = c.state.notes.root;
        let fee = MIN_FEE[a] as u64;
        let out = Price::of(&c.state.pools[a], a).most_paid(1_000_000);
        let exit = spend(&ch, ALL[a], r, [nfk(1), Z], [Z; 2], [0, 1_000_000, fee], Dest::Address(BOB), [0, out], 5).1;
        let other = (a + 1) % ASSETS;
        let (s, si) = spend(&ch, ALL[other], Z, [Z; 2], [leaf(6), Z], [7, 0, 0], Dest::None, [7, 0], 6);
        let q = [d(&c, 2, 7).0, post(&s, &si)];
        holds(&mut c, &[exit], &q, &[false, true], T2, "an exit makes no room in its block");
        let room = 10_000_000 - c.state.pools[a].pool;
        assert_eq!(room, out);
        // in the next block the room is there; the builder's own deposit past it refuses its block
        let e = c.clone().block(&[d(&c, room + 2, 8).1], &[], T2 + 1).unwrap_err();
        assert!(e.contains("past the asset's cap"), "{e}");
        let (own, q) = (d(&c, room, 9).1, [d(&c, 2, 10).0]);
        holds(&mut c, &[own], &q, &[false], T2 + 1, "the builder's own fills it, the queued one is passed over");
        assert_eq!(c.state.pools[a].pool, 10_000_000);
    }
}
