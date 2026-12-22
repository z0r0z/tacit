#![cfg(not(kani))]
//! B1 to B4 and B6 at larger sizes: property (differential) tests of the real block program, under the stand-in relation `Sham`, with
//! real SHA-256 and the full nullifier tree. TESTING, NOT PROOF: proptest draws random chains of blocks (up to 6 blocks of up to 8 own
//! spends and 4 queued entries, four assets, caps, tips) and checks each block against a specification written apart from the
//! program:
//! - the block applies exactly when the specification says every own spend is valid (fee at least the least, deposits cover their
//!   shares, exits leave 10 bps, caps hold, keys fresh and distinct, pools stay in range), and it takes exactly the queued entries
//!   the specification would;
//! - after an applied block, every pool and share count moves by exactly what the specification says (B1), every key is in the tree
//!   and a later spend of it is refused (B2), the note tree is the tree of every output in published order (B3), deposits are
//!   published once each and within the cap (B4), and the fees and exits are priced as B6 says.
//!
//! Run: `cargo test --release --manifest-path contracts/starfish/fv/kani/Cargo.toml --test block_props` (PROPTEST_CASES to scale).

use proptest::prelude::*;
use std::collections::BTreeSet;
use tacit_block_v2::testing::*;
use tacit_block_v2::*;

const Z: [u8; 32] = [0u8; 32];

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
    fn chance(&mut self, pct: u64) -> bool {
        self.below(100) < pct
    }
}

fn canonical(tag: &[u8], n: u64) -> [u8; 32] {
    body_hash(&[tag, &n.to_be_bytes()].concat())
}

// ──────────────────── the specification ────────────────────

fn v(a: usize) -> u128 {
    VIRTUAL[a]
}
fn exit_fee(w: u128) -> u128 {
    w.div_ceil(1000)
}

/// What a valid spend does, by the specification: its asset, units in and out, shares made and ended, tip. None: the block refuses it.
#[derive(Clone, Copy, Debug)]
struct Fx {
    a: usize,
    paid_in: u128,
    paid_out: u128,
    sh_in: u128,
    sh_out: u128,
    tip: u128,
}

fn keys_of(s: &Spend) -> Vec<[u8; 32]> {
    let mut k: Vec<[u8; 32]> = s.nf.iter().copied().filter(|x| *x != Z).collect();
    if s.dep > 0 {
        k.push(deposit_nullifier(&s.body));
    }
    k
}

fn spec(prev: &State, s: &Spend, d: &SpendData) -> Option<Fx> {
    let keys = keys_of(s);
    if keys.iter().collect::<BTreeSet<_>>().len() != keys.len() {
        return None;
    }
    let a = asset_index(&s.asset)?;
    let p = prev.pools[a];
    let (pp, ss) = (p.pool as u128 + v(a), p.shares as u128 + v(a));
    let live = s.nf.iter().any(|x| *x != Z);
    if !live && (s.dep == 0 || s.root != Z) || live && s.root == Z {
        return None;
    }
    let min = if live { MIN_FEE[a] } else { 0 };
    let worth = s.fee as u128 * pp;
    if worth < min * ss {
        return None;
    }
    let above = worth - min * ss;
    let tip = (above - exit_fee(above)) / ss;
    if tip > u64::MAX as u128 {
        return None;
    }
    for k in 0..2 {
        if s.out[k] == Z && d.memo_hashes[k] != Z {
            return None;
        }
    }
    let [pin, pout] = d.amounts;
    let ok_in = (s.dep == 0 && pin == 0) || (s.dep > 0 && pin > 0 && pin as u128 * ss >= s.dep as u128 * pp);
    // the pool takes in what the shares are worth at the rate before the block, rounded up (not what was paid: the rest is the
    // depositor's again, credited by the landing contract); a cost past u64 refuses the spend
    let cost = if s.dep > 0 { (s.dep as u128 * pp).div_ceil(ss) } else { 0 };
    if cost > u64::MAX as u128 {
        return None;
    }
    let to_ok = match d.dest {
        Dest::None => None,
        Dest::Address(t) | Dest::Move { to: t, .. } => Some(t != [0u8; 20]),
    };
    let w = s.exit as u128 * pp;
    let ok_out = (s.exit == 0 && pout == 0 && to_ok.is_none()) || (s.exit > 0 && pout > 0 && to_ok == Some(true) && pout as u128 * ss <= w - exit_fee(w));
    if !ok_in || !ok_out || s.exit.checked_add(s.fee).is_none() {
        return None;
    }
    Some(Fx { a, paid_in: cost, paid_out: pout as u128, sh_in: s.dep as u128, sh_out: s.exit as u128 + s.fee as u128, tip })
}

// ──────────────────── random spends ────────────────────

struct Gen {
    r: Rng,
    fresh: u64,
    spent: Vec<[u8; 32]>,
}

impl Gen {
    fn nf(&mut self) -> [u8; 32] {
        if !self.spent.is_empty() && self.r.chance(2) {
            let i = self.r.below(self.spent.len() as u64) as usize;
            return self.spent[i];
        }
        self.fresh += 1;
        canonical(b"nf", self.fresh)
    }

    fn amount(&mut self) -> u64 {
        match self.r.below(4) {
            0 => 1 + self.r.below(1000),
            1 => 1 + self.r.below(1_000_000_000),
            2 => 1 + self.r.below(1 << 40),
            _ => 100_000 + self.r.below(100_000_000_000),
        }
    }

    /// A spend near the edge of validity: right by the specification most of the time, one unit off (or a key reused) some of it.
    fn spend(&mut self, st: &State) -> (Spend, SpendIn, Vec<u8>) {
        let a = self.r.below(ASSETS as u64) as usize;
        let p = st.pools[a];
        let (pp, ss) = (p.pool as u128 + v(a), p.shares as u128 + v(a));
        // notes exist only while their pool has shares: until then, a deposit
        let least_now = (MIN_FEE[a] * ss).div_ceil(pp) as u64;
        let kind = if p.shares < least_now.saturating_mul(8) + 1000 { 0 } else { self.r.below(5) };
        let ins = match kind {
            0 => 0,
            _ => 1 + self.r.below(2) as usize,
        };
        let mut nf = [Z; 2];
        for k in nf.iter_mut().take(ins) {
            *k = self.nf();
        }
        if ins == 2 && self.r.chance(2) {
            nf[1] = nf[0];
        }
        let dep_on = kind == 0 || kind == 4 || self.r.chance(15);
        let exit_kind = if kind == 2 || kind == 4 { 1 } else if kind == 3 { 2 } else { 0 };
        let off = |r: &mut Rng| r.chance(3);
        let (dep, pin) = if dep_on {
            let dep = self.amount();
            let need = (dep as u128 * pp).div_ceil(ss).min(u64::MAX as u128) as u64;
            (dep, if off(&mut self.r) { need.saturating_sub(1) } else { need + self.r.below(3) })
        } else {
            (0, 0)
        };
        let (exit, pout) = if exit_kind > 0 {
            let exit = 1 + self.r.below((p.shares / 4).clamp(1, 1 << 40));
            let w = exit as u128 * pp;
            let most = ((w - exit_fee(w)) / ss) as u64;
            (exit, if off(&mut self.r) { most + 1 } else { most.saturating_sub(self.r.below(2)).max(1) })
        } else {
            (0, 0)
        };
        let least = if ins > 0 { (MIN_FEE[a] * ss).div_ceil(pp) as u64 } else { 0 };
        let fee = if ins > 0 && off(&mut self.r) { least.saturating_sub(1) } else { least + self.r.below(1000) };
        let outs = [self.r.chance(80), self.r.chance(50)];
        let out = [0, 1].map(|k| if outs[k] { self.fresh += 1; canonical(b"leaf", self.fresh) } else { Z });
        let to = || -> [u8; 20] {
            let mut t = [0u8; 20];
            t[19] = 0x11;
            t
        };
        let dest = match exit_kind {
            0 => Dest::None,
            1 => Dest::Address(if self.r.chance(2) { [0u8; 20] } else { to() }),
            _ => Dest::Move { to: to(), note: canonical(b"move", self.fresh) },
        };
        let memos: [Vec<u8>; 2] = out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { o.repeat(MEMO_LEN / 32) });
        let d = SpendData { memo_hashes: [0, 1].map(|k| if out[k] == Z { Z } else { memo_hash(&memos[k]) }), dest, amounts: [pin, pout], salt: [self.r.below(256) as u8; 32] };
        let root = if ins > 0 { st.notes.root } else { Z };
        let s = Spend { root, body: Z, asset: [ETH_ASSET, TAC_ASSET, DAI_ASSET, WSTETH_ASSET][a], nf, out, dep, exit, fee };
        let (s, si) = sham_spend(&st.chain, s, &d);
        let payload = forced_payload(&s, &si.proof, [&memos[0], &memos[1]], &si.data);
        (s, si, payload)
    }
}

// ──────────────────── one block against the specification ────────────────────

struct Expect {
    ok: bool,
    taken: Vec<bool>,
    fx: Vec<(Spend, SpendData, Fx)>,
}

fn expect(c: &Chain, fee_to: [u8; 20], own: &[(Spend, SpendIn)], queued: &[(Option<Spend>, Vec<u8>)]) -> Expect {
    let st = &c.state;
    let in_tree = |k: &[u8; 32]| c.nfs.member(k).is_some();
    let mut ok = !(own.is_empty() && queued.is_empty());
    let mut held: Vec<(u128, u128)> = st.pools.iter().map(|p| (p.pool as u128, p.shares as u128)).collect();
    let mut fx = vec![];
    let mut used: BTreeSet<[u8; 32]> = BTreeSet::new();
    for (s, si) in own {
        match spec(st, s, &si.data) {
            None => ok = false,
            Some(f) => {
                held[f.a].0 += f.paid_in;
                held[f.a].1 += f.sh_in;
                if f.paid_in > 0 && held[f.a].0 > c.caps[f.a] as u128 {
                    ok = false;
                }
                fx.push((s.clone(), si.data.clone(), f));
            }
        }
        for k in keys_of(s) {
            if !used.insert(k) || in_tree(&k) {
                ok = false;
            }
        }
    }
    let mut taken = vec![];
    for (s, _) in queued {
        let t = (|| {
            let s = s.as_ref()?;
            let keys = keys_of(s);
            if keys.iter().any(|k| in_tree(k)) {
                return None;
            }
            let data = &own_data(queued, s);
            let f = spec(st, s, data)?;
            if keys.iter().any(|k| used.contains(k)) {
                return None;
            }
            let (p, sh) = (held[f.a].0 + f.paid_in, held[f.a].1 + f.sh_in);
            if (f.paid_in > 0 && p > c.caps[f.a] as u128) || p > u64::MAX as u128 || sh > u64::MAX as u128 {
                return None;
            }
            held[f.a] = (p, sh);
            used.extend(keys);
            Some((s.clone(), data.clone(), f))
        })();
        taken.push(t.is_some());
        fx.extend(t);
    }
    // the pools after the block stay in range
    let mut flows = [(0u128, 0u128, 0u128, 0u128, 0u128); ASSETS];
    for (_, _, f) in &fx {
        let w = &mut flows[f.a];
        w.0 += f.paid_in;
        w.1 += f.paid_out;
        w.2 += f.sh_in;
        w.3 += f.sh_out;
        w.4 += f.tip;
    }
    for a in 0..ASSETS {
        let p = st.pools[a];
        let tipped = if fee_to != [0u8; 20] && flows[a].4 > 0 { flows[a].4 } else { 0 };
        let pool = (p.pool as u128 + flows[a].0).checked_sub(flows[a].1 + tipped);
        let shares = (p.shares as u128 + flows[a].2).checked_sub(flows[a].3);
        if !matches!(pool, Some(x) if x <= u64::MAX as u128) || !matches!(shares, Some(x) if x <= u64::MAX as u128) {
            ok = false;
        }
    }
    Expect { ok, taken, fx }
}

/// The data a queued spend was posted with (its payload, read back).
fn own_data(queued: &[(Option<Spend>, Vec<u8>)], s: &Spend) -> SpendData {
    let (_, p) = queued.iter().find(|(q, _)| q.as_ref() == Some(s)).unwrap();
    forced_parts(p).unwrap().data
}

/// Every tree root of `leaves` under Sham's node, built naively: the specification of the note tree.
fn naive_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    let z = Sham::zeros();
    let mut level = leaves.to_vec();
    for d in 0..TREE_DEPTH {
        if level.is_empty() {
            return z[TREE_DEPTH];
        }
        level = level.chunks(2).map(|p| Sham::node(&p[0], p.get(1).unwrap_or(&z[d]))).collect();
    }
    level[0]
}

/// What an applied block must satisfy, given what the specification expected of it (B1 to B4, B6). Returns the keys it entered.
#[allow(clippy::too_many_arguments)]
fn check_applied(prev: &State, next: &State, lists: &BlockData, e: &Expect, fee_to: [u8; 20], caps: &[u64; ASSETS], nfs: &NfTree, leaves: &mut Vec<[u8; 32]>) -> Result<Vec<[u8; 32]>, TestCaseError> {

    // B1, B6: pools, shares, tips, exits and moves
    let mut flows = [(0u128, 0u128, 0u128, 0u128, 0u128); ASSETS];
    let (mut to_addr, mut moved, mut n_exit, mut n_dep) = (0u128, 0u128, 0usize, 0usize);
    for (s, d, f) in &e.fx {
        let w = &mut flows[f.a];
        w.0 += f.paid_in;
        w.1 += f.paid_out;
        w.2 += f.sh_in;
        w.3 += f.sh_out;
        w.4 += f.tip;
        if s.dep > 0 {
            n_dep += 1;
            prop_assert!(lists.deposits.contains(&deposit_record(&s.asset, s.dep, &s.body, d.amounts[0])), "B4: deposit record");
        }
        match d.dest {
            Dest::Address(to) => {
                to_addr += f.paid_out;
                n_exit += 1;
                prop_assert!(lists.exits.contains(&exit_record(&s.asset, d.amounts[1], &to)), "B1: exit record");
            }
            Dest::Move { .. } => moved += f.paid_out,
            Dest::None => {}
        }
    }
    for a in 0..ASSETS {
        let (p, n) = (prev.pools[a], next.pools[a]);
        let tipped = if fee_to != [0u8; 20] && flows[a].4 > 0 { flows[a].4 } else { 0 };
        if tipped > 0 {
            to_addr += tipped;
            n_exit += 1;
        }
        prop_assert_eq!(n.pool as u128 + flows[a].1 + tipped, p.pool as u128 + flows[a].0, "B1: pool of asset {}", a);
        prop_assert_eq!(n.shares as u128 + flows[a].3, p.shares as u128 + flows[a].2, "B1: shares of asset {}", a);
        prop_assert!((n.pool as u128 + v(a)) * (p.shares as u128 + v(a)) >= (p.pool as u128 + v(a)) * (n.shares as u128 + v(a)), "B1: a share's value fell");
        if flows[a].0 > 0 {
            prop_assert!(p.pool as u128 + flows[a].0 <= caps[a] as u128, "B4: past the cap");
        }
    }
    prop_assert_eq!(lists.exits.len(), n_exit, "B1: exit records");
    let listed: u128 = lists.exits.iter().map(|x| u64::from_be_bytes(x[56..64].try_into().unwrap()) as u128).sum();
    prop_assert_eq!(listed, to_addr, "B1: exits paid");
    let totals: u128 = lists.migration_totals.iter().map(|x| u64::from_be_bytes(x[88..96].try_into().unwrap()) as u128).sum();
    prop_assert_eq!(totals, moved, "B1: moves");
    prop_assert_eq!(lists.deposits.len(), n_dep, "B4: deposit records");

    // B2: every key entered once, ascending, and is in the tree now
    let keys: Vec<[u8; 32]> = e.fx.iter().flat_map(|(s, _, _)| keys_of(s)).collect();
    prop_assert_eq!(lists.nullifiers.len(), keys.len());
    prop_assert!(lists.nullifiers.windows(2).all(|w| w[0] < w[1]), "B2: keys ascending");
    for k in &keys {
        prop_assert!(lists.nullifiers.contains(k) && nfs.member(k).is_some(), "B2: a key not entered");
        prop_assert!(nf_member(&next.nf_root, next.nf_size, k, &nfs.member(k).unwrap()));
    }
    prop_assert_eq!(next.nf_size, prev.nf_size + keys.len() as u64);

    // B3: the note tree is every output, in published order
    prop_assert!(lists.outputs.windows(2).all(|w| w[0][..32] <= w[1][..32]), "B3: outputs in order");
    leaves.extend(lists.outputs.iter().map(|o| <[u8; 32]>::try_from(&o[..32]).unwrap()));
    prop_assert_eq!(next.notes.len, leaves.len() as u64);
    prop_assert_eq!(next.notes.root, naive_root(&leaves), "B3: the note root");
    Ok(keys)
}

#[derive(Default, Debug)]
struct Stats {
    blocks: usize,
    applied: usize,
    spends: usize,
    queued_taken: usize,
    queued_passed: usize,
    deposits: usize,
    exits: usize,
    moves: usize,
    tipped_blocks: usize,
}

fn st_exits_before(e: &Expect) -> usize {
    e.fx.iter().filter(|(_, d, _)| matches!(d.dest, Dest::Address(_))).count()
}

fn run_chain(seed: u64, blocks: usize, max_own: usize, max_queued: usize, capped: bool, st: &mut Stats) -> Result<(), TestCaseError> {
    let mut g = Gen { r: Rng(seed), fresh: 0, spent: vec![] };
    let caps = if capped { [0; ASSETS].map(|_| if g.r.chance(50) { NO_CAP } else { g.r.below(1 << 42) }) } else { [NO_CAP; ASSETS] };
    let mut c = Chain::capped(chain_binding(1, &[0x7a; 20]), caps);
    let mut leaves: Vec<[u8; 32]> = vec![];
    for b in 0..blocks {
        st.blocks += 1;
        let n_own = g.r.below(max_own as u64 + 1) as usize;
        let n_q = g.r.below(max_queued as u64 + 1) as usize;
        let own: Vec<(Spend, SpendIn)> = (0..n_own).map(|_| { let (s, si, _) = g.spend(&c.state); (s, si) }).collect();
        let mut queued: Vec<(Option<Spend>, Vec<u8>)> = vec![];
        for _ in 0..n_q {
            if g.r.chance(15) {
                queued.push((None, vec![g.r.below(256) as u8; 1 + g.r.below(200) as usize]));
            } else if !own.is_empty() && g.r.chance(10) {
                // a queued copy of one of the block's own spends: its keys are used, it is passed over
                let i = g.r.below(own.len() as u64) as usize;
                let (s, si) = &own[i];
                let memos: [Vec<u8>; 2] = s.out.map(|o| if o == Z { vec![0u8; MEMO_LEN] } else { o.repeat(MEMO_LEN / 32) });
                queued.push((Some(s.clone()), forced_payload(s, &si.proof, [&memos[0], &memos[1]], &si.data)));
            } else {
                let (s, _, p) = g.spend(&c.state);
                queued.push((Some(s), p));
            }
        }
        let fee_to = if g.r.chance(50) { [0u8; 20] } else { [0x1e; 20] };
        let e = expect(&c, fee_to, &own, &queued);
        let prev = c.state.clone();
        let own_in: Vec<SpendIn> = own.iter().map(|(_, si)| si.clone()).collect();
        let payloads: Vec<Vec<u8>> = queued.iter().map(|(_, p)| p.clone()).collect();
        let res = c.block_to(&own_in, &payloads, 1_800_000_000 + b as u64, fee_to);
        prop_assert_eq!(res.is_ok(), e.ok, "block {}: applied {:?}, the specification says {}", b, res.as_ref().err(), e.ok);
        let Ok(built) = res else { continue };
        st.applied += 1;
        prop_assert_eq!(&built.taken, &e.taken, "block {}: queued entries taken", b);
        let keys = check_applied(&prev, &c.state, &built.data, &e, fee_to, &c.caps, &c.nfs, &mut leaves)?;
        g.spent.extend(keys);
        st.spends += e.fx.len();
        st.queued_taken += built.taken.iter().filter(|t| **t).count();
        st.queued_passed += built.taken.iter().filter(|t| !**t).count();
        st.deposits += built.data.deposits.len();
        st.exits += e.fx.iter().filter(|(_, d, _)| matches!(d.dest, Dest::Address(_))).count();
        st.moves += built.data.migrations.len();
        st.tipped_blocks += (fee_to != [0u8; 20] && built.data.exits.len() > st_exits_before(&e)) as usize;
    }
    Ok(())
}

// 256 random chains, or PROPTEST_CASES of them (proptest's own default reads that variable)
proptest! {
    #[test]
    fn b_blocks_match_the_specification(seed in any::<u64>(), blocks in 1usize..=6, own in 0usize..=8, queued in 0usize..=4, capped in any::<bool>()) {
        run_chain(seed, blocks, own, queued, capped, &mut Stats::default())?;
    }
}

/// B2 at length: a key spent in any earlier block is refused in a later one, as an own spend (the block fails) or a queued one
/// (passed over).
#[test]
fn b2_spent_keys_are_refused_later() {
    let mut g = Gen { r: Rng(7), fresh: 0, spent: vec![] };
    let mut c = Chain::new(chain_binding(1, &[0x7a; 20]));
    // fund the ETH pool with a deposit, then spend notes
    let mut taken_keys = vec![];
    for b in 0..40u64 {
        let (s, si, _) = g.spend(&c.state);
        if c.block(&[si], &[], 1_800_000_000 + b).is_ok() {
            taken_keys.extend(keys_of(&s));
        }
    }
    assert!(!taken_keys.is_empty());
    for (i, k) in taken_keys.iter().enumerate() {
        assert!(c.nfs.member(k).is_some());
        // a fresh, otherwise valid deposit-and-spend that reuses k
        let st = c.state.clone();
        let p = st.pools[0];
        let (pp, ss) = (p.pool as u128 + v(0), p.shares as u128 + v(0));
        let fee = (MIN_FEE[0] * ss).div_ceil(pp) as u64;
        let dep = fee + 10;
        let pin = (dep as u128 * pp).div_ceil(ss) as u64;
        let d = SpendData { memo_hashes: [Z; 2], dest: Dest::None, amounts: [pin, 0], salt: [i as u8; 32] };
        let s = Spend { root: st.notes.root, body: Z, asset: ETH_ASSET, nf: [*k, Z], out: [Z; 2], dep, exit: 0, fee };
        let (s, si) = sham_spend(&st.chain, s, &d);
        assert!(c.clone().block(&[si.clone()], &[], 1_900_000_000).is_err(), "B2: a spent key spent again");
        let memos = [vec![0u8; MEMO_LEN], vec![0u8; MEMO_LEN]];
        let p = forced_payload(&s, &si.proof, [&memos[0], &memos[1]], &si.data);
        let mut c2 = c.clone();
        let built = c2.block(&[], &[p], 1_900_000_000).unwrap();
        assert_eq!(built.taken, vec![false], "B2: a queued spend of a spent key taken");
    }
}

/// The random chains exercise every path: blocks applied and refused, queued entries taken and passed over, deposits, exits, moves
/// and tips (so the checks above are not vacuous).
#[test]
fn b_the_random_chains_reach_every_path() {
    let mut st = Stats::default();
    for seed in 0..300u64 {
        run_chain(seed, 6, 6, 3, seed % 2 == 0, &mut st).unwrap();
    }
    println!("{st:?}");
    assert!(st.applied * 5 >= st.blocks && st.applied < st.blocks, "{st:?}");
    for (n, what) in [(st.spends, "spends"), (st.queued_taken, "taken"), (st.queued_passed, "passed"), (st.deposits, "deposits"), (st.exits, "exits"), (st.moves, "moves"), (st.tipped_blocks, "tips")] {
        assert!(n >= 50, "too few {what}: {st:?}");
    }
}

/// Mutants: a block whose state or lists are tampered with in each way the checks guard against fails `check_applied`.
#[test]
fn b_mutants_fail_the_checks() {
    let mut killed = std::collections::BTreeMap::new();
    for seed in 0..400u64 {
        let mut g = Gen { r: Rng(seed), fresh: 0, spent: vec![] };
        let mut c = Chain::capped(chain_binding(1, &[0x7a; 20]), [NO_CAP; ASSETS]);
        let mut leaves = vec![];
        for b in 0..4u64 {
            let own: Vec<(Spend, SpendIn)> = (0..3).map(|_| { let (s, si, _) = g.spend(&c.state); (s, si) }).collect();
            let fee_to = [0x1e; 20];
            let e = expect(&c, fee_to, &own, &[]);
            let prev = c.state.clone();
            let own_in: Vec<SpendIn> = own.iter().map(|(_, si)| si.clone()).collect();
            let Ok(built) = c.block_to(&own_in, &[], 1_800_000_000 + b, fee_to) else { continue };
            let next = c.state.clone();
            let mutants: Vec<(&str, State, BlockData)> = {
                let mut m = vec![];
                for a in 0..ASSETS {
                    let mut n = next.clone();
                    n.pools[a].pool += 1;
                    m.push(("B1 pool +1", n, built.data.clone()));
                    let mut n = next.clone();
                    n.pools[a].shares = n.pools[a].shares.wrapping_sub(1);
                    m.push(("B1 shares -1", n, built.data.clone()));
                }
                let mut d = built.data.clone();
                if let Some(x) = d.exits.first_mut() {
                    x[63] ^= 1;
                    m.push(("B1/B6 exit amount", next.clone(), d));
                }
                let mut d = built.data.clone();
                if !d.nullifiers.is_empty() {
                    d.nullifiers.pop();
                    m.push(("B2 key dropped", next.clone(), d));
                }
                let mut d = built.data.clone();
                if !d.deposits.is_empty() {
                    d.deposits.pop();
                    m.push(("B4 deposit dropped", next.clone(), d));
                }
                let mut d = built.data.clone();
                if d.outputs.len() >= 2 && d.outputs[0] != d.outputs[1] {
                    d.outputs.swap(0, 1);
                    m.push(("B3 outputs reordered", next.clone(), d));
                }
                let mut n = next.clone();
                n.notes.root[0] ^= 1;
                m.push(("B3 root", n, built.data.clone()));
                m
            };
            for (name, n, d) in mutants {
                let mut l = leaves.clone();
                if check_applied(&prev, &n, &d, &e, fee_to, &c.caps, &c.nfs, &mut l).is_err() {
                    *killed.entry(name).or_insert(0) += 1;
                }
            }
            check_applied(&prev, &next, &built.data, &e, fee_to, &c.caps, &c.nfs, &mut leaves).unwrap();
            g.spent.extend(keys_of_all(&e));
        }
    }
    println!("{killed:?}");
    for name in ["B1 pool +1", "B1 shares -1", "B1/B6 exit amount", "B2 key dropped", "B4 deposit dropped", "B3 outputs reordered", "B3 root"] {
        assert!(killed.get(name).copied().unwrap_or(0) > 0, "mutant {name} never killed: {killed:?}");
    }
}

fn keys_of_all(e: &Expect) -> Vec<[u8; 32]> {
    e.fx.iter().flat_map(|(s, _, _)| keys_of(s)).collect()
}
