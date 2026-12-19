//! Kani harnesses for the block program's properties B1 to B4 and B6 (docs/V2-FV-BRIEF.md), on the real `apply`, `Pool`,
//! `nf_insert` and `Notes::append`.
//!
//! This file is compiled as a child module of fv/kani-block, a crate built from the block crate's own sources (copied unchanged by
//! its build script) under `cfg(kani)`, so it can reach the program's private functions while block/ itself stays byte-identical to
//! the pinned guest sources.
//!
//! Run (from contracts/starfish): `cargo kani --manifest-path fv/kani-block/Cargo.toml -Z stubbing --harness <name>` (see fv/kani/run-b.sh).
//!
//! What is real and what is modelled:
//! - `apply`, `choose`, `effects`, `Pool`'s pricing and every list and sum run as written.
//! - SHA-256 is replaced by a cheap fold (`fold_sha256`, a stub for the private `sha256`, and `fold_list_hash`): no property here
//!   rests on a hash being collision-free; a collision only makes a block refuse (two keys made equal) or changes a published hash.
//! - The spend proof check is a stand-in relation (`KRel`): its proof verifies exactly when it is the byte 1, so "the block took only
//!   valid proofs" is checkable. Its note tree node is a cheap mix: `Notes::append`'s correctness does not depend on the node hash.
//! - In the `apply` harnesses the nullifier tree's `nf_insert` is a stub (it refuses zero and otherwise moves the root): the tree
//!   itself is checked by `b2_nf_insert_*`, under a binding-commitment model of the Merkle tree (`commit_root`). So are the note
//!   tree's `Notes::append` (checked by `b3_*` on the real code) and the state digest (a fold), to keep the solver's problem small.
//! - Shapes (which input and output slots are live, whether a spend deposits or exits and where) are fixed per harness, so every
//!   list has a fixed length; all values (amounts, shares, pools, caps, assets, nullifiers, leaves, roots, who is paid) are symbolic,
//!   with amounts below 2^BITS.
//!
//! Each property harness has a mutant harness (`#[kani::should_panic]`): the same checks against a program with one guard weakened,
//! which Kani must refute. A mutant harness "passing" means Kani found the counterexample, so the property harness is not vacuous.

use super::*;

/// Amounts, shares and pools are below 2^BITS in the `apply` harnesses (u128 products stay far from overflow; the solver stays fast).
const BITS: u32 = 20;

// ──────────────────── models ────────────────────

/// The stand-in relation: every word canonical, a cheap node, and a proof that verifies exactly when it is the one byte 1.
pub struct KRel;

fn mix(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let mut o = [0u8; 32];
    for i in 0..32 {
        o[i] = a[i].wrapping_mul(3) ^ b[i].rotate_left(1) ^ (i as u8).wrapping_add(0x5c);
    }
    o
}

fn krel_zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
    let mut z = [[0u8; 32]; TREE_DEPTH + 1];
    for i in 1..=TREE_DEPTH {
        z[i] = mix(&z[i - 1], &z[i - 1]);
    }
    Box::leak(Box::new(z))
}

impl Relation for KRel {
    const ID: [u8; 32] = [0x4b; 32];
    fn canonical(_: &[u8; 32]) -> bool {
        true
    }
    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        mix(a, b)
    }
    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        krel_zeros()
    }
    fn verify(_: &[[u8; 32]; PUBLICS], proof: &[u8]) -> bool {
        proof.len() == 1 && proof[0] == 1
    }
}

/// Mutant: a relation whose every proof verifies.
pub struct KRelAny;

impl Relation for KRelAny {
    const ID: [u8; 32] = [0x4c; 32];
    fn canonical(_: &[u8; 32]) -> bool {
        true
    }
    fn node(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
        mix(a, b)
    }
    fn zeros() -> &'static [[u8; 32]; TREE_DEPTH + 1] {
        krel_zeros()
    }
    fn verify(_: &[[u8; 32]; PUBLICS], _: &[u8]) -> bool {
        true
    }
}

/// A cheap stand-in for SHA-256 that reads every byte (a rotate-xor fold with stride 32).
fn fold_bytes(o: &mut [u8; 32], k: usize, p: &[u8]) {
    for i in 0..32 {
        let mut x = (p.len() as u8).wrapping_mul(i as u8 | 1) ^ (k as u8);
        let mut j = i;
        while j < p.len() {
            x = x.rotate_left(1) ^ p[j];
            j += 32;
        }
        o[i] = o[i].rotate_left(3) ^ x;
    }
}

fn fold_sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut o = [0x11u8; 32];
    for (k, p) in parts.iter().enumerate() {
        fold_bytes(&mut o, k, p);
    }
    o
}

fn fold_list_hash<T: AsRef<[u8]>>(tag: u8, items: &[T]) -> [u8; 32] {
    let mut o = [tag; 32];
    for (k, x) in items.iter().enumerate() {
        fold_bytes(&mut o, k, x.as_ref());
    }
    o
}

/// `nf_insert` in the `apply` harnesses: zero is refused, anything else moves the root.
fn stub_nf_insert(root: &[u8; 32], _size: u64, v: &[u8; 32], _w: &NfWitness) -> Result<[u8; 32], &'static str> {
    if *v == [0u8; 32] {
        return Err("zero nullifier");
    }
    Ok(mix(root, v))
}

/// The state digest in the `apply` harnesses: a fold of what the checks here read (pools, counts, roots).
fn stub_digest(s: &State) -> [u8; 32] {
    let mut o = mix(&s.notes.root, &s.nf_root);
    o[0] ^= s.notes.len as u8;
    o[1] ^= s.nf_size as u8;
    for (a, p) in s.pools.iter().enumerate() {
        o[2 + a] ^= p.pool as u8;
        o[6 + a] ^= p.shares as u8;
    }
    o
}

/// `Notes::append` in the `apply` harnesses: the count grows by the leaves and the root moves (the tree itself is checked by the
/// `b3_*` harnesses on the real `append`).
fn stub_append<R: Relation>(n: &mut Notes, leaves: &[[u8; 32]]) -> Result<(), &'static str> {
    for l in leaves {
        n.root = mix(&n.root, l);
    }
    n.len += leaves.len() as u64;
    Ok(())
}

// ──────────────────── the specification, written apart from the program ────────────────────

fn v(a: usize) -> u128 {
    VIRTUAL[a]
}

/// EXIT_FEE_BPS (10 bps) of a worth, rounded up: ceil(worth / 1000).
fn spec_exit_fee(worth: u128) -> u128 {
    worth.div_ceil(1000)
}

/// A deposit of `paid` units buying `shares` does not dilute: paid / shares >= (pool + V) / (shares + V).
fn spec_covers(p: &Pool, a: usize, paid: u64, shares: u64) -> bool {
    paid as u128 * (p.shares as u128 + v(a)) >= shares as u128 * (p.pool as u128 + v(a))
}

/// What `shares` cost at the rate: their worth, rounded up. The least a deposit pays and what the pool takes in; the rest of what was
/// paid is the depositor's again (the landing contract credits it).
fn spec_cost(p: &Pool, a: usize, shares: u64) -> u128 {
    (shares as u128 * (p.pool as u128 + v(a))).div_ceil(p.shares as u128 + v(a))
}

/// An exit of `shares` paying `paid` takes at most their worth less 10 bps.
fn spec_pays(p: &Pool, a: usize, paid: u64, shares: u64) -> bool {
    let worth = shares as u128 * (p.pool as u128 + v(a));
    paid as u128 * (p.shares as u128 + v(a)) <= worth - spec_exit_fee(worth)
}

/// A fee of `fee` shares is worth at least `min` units.
fn spec_least(p: &Pool, a: usize, fee: u64, min: u128) -> bool {
    fee as u128 * (p.pool as u128 + v(a)) >= min * (p.shares as u128 + v(a))
}

/// The tip a fee makes: what it is worth above `min`, less 10 bps, in whole units rounded down.
fn spec_tip(p: &Pool, a: usize, fee: u64, min: u128) -> u128 {
    let above = fee as u128 * (p.pool as u128 + v(a)) - min * (p.shares as u128 + v(a));
    (above - spec_exit_fee(above)) / (p.shares as u128 + v(a))
}

fn amount_of(word: &[u8]) -> u128 {
    u64::from_be_bytes(word[24..32].try_into().unwrap()) as u128
}

// ──────────────────── symbolic inputs ────────────────────

/// A spend's shape, fixed per harness.
#[derive(Clone, Copy)]
struct Shape {
    ins: usize,
    outs: [bool; 2],
    dep: bool,
    /// 0 no exit, 1 to an address, 2 a move to a successor.
    exit: u8,
}

fn bounded() -> u64 {
    let x: u64 = kani::any();
    kani::assume(x < 1 << BITS);
    x
}

/// A non-zero word with a small symbolic tail, so two of them may be equal (a nullifier reused, a leaf repeated).
fn small_word(tag: u8) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[0] = tag;
    w[31] = kani::any();
    kani::assume(w[31] < 4);
    w
}

fn address() -> [u8; 20] {
    let mut a = [0u8; 20];
    a[19] = kani::any();
    a
}

struct Made {
    prev: State,
    own: Vec<SpendIn>,
    spends: Vec<(Spend, SpendData)>,
    nfw: Vec<NfWitness>,
    fee_to: [u8; 20],
    caps: [u64; ASSETS],
}

fn make(shapes: &[Shape]) -> Made {
    let mut pools = [Pool::default(); ASSETS];
    for p in &mut pools {
        p.pool = bounded();
        p.shares = bounded();
        // the pool is never below its shares (a share is worth at least a unit)
        kani::assume(p.pool >= p.shares);
    }
    let note_root = small_word(0x70);
    let mut recent = [[0u8; 32]; RECENT];
    recent[RECENT - 1] = note_root;
    let prev = State {
        notes: Notes { filled: [[0u8; 32]; TREE_DEPTH], len: kani::any::<u8>() as u64, root: note_root },
        nf_root: [0x6e; 32],
        nf_size: 1 + kani::any::<u8>() as u64,
        recent,
        chain: [0x63; 32],
        queue_len: 0,
        queue_hash: [0u8; 32],
        pools,
    };
    let mut own = vec![];
    let mut spends = vec![];
    let mut keys = 0;
    for sh in shapes {
        let a: u8 = kani::any();
        kani::assume(a < ASSETS as u8);
        let nf = [0, 1].map(|i| if i < sh.ins { small_word(0x6f) } else { [0u8; 32] });
        let out = sh.outs.map(|o| if o { small_word(0x0e) } else { [0u8; 32] });
        let root = if sh.ins > 0 {
            if kani::any() {
                note_root
            } else {
                small_word(0x72)
            }
        } else {
            [0u8; 32]
        };
        let dep = if sh.dep { bounded() } else { 0 };
        let exit = if sh.exit > 0 { bounded() } else { 0 };
        let fee = bounded();
        let dest = match sh.exit {
            0 => Dest::None,
            1 => Dest::Address(address()),
            _ => Dest::Move { to: address(), note: [kani::any(); 32] },
        };
        let amounts = [if sh.dep { bounded() } else { 0 }, if sh.exit > 0 { bounded() } else { 0 }];
        let memo_hashes = out.map(|o| if o != [0u8; 32] { small_word(0x3e) } else { [0u8; 32] });
        let d = SpendData { memo_hashes, dest, amounts, salt: [kani::any(); 32] };
        let mut s = Spend { root, body: [0u8; 32], asset: asset_word(a + 1), nf, out, dep, exit, fee };
        s.body = body_hash(&body_bytes(&prev.chain, &s, &d));
        own.push(SpendIn { publics: s.publics(), proof: vec![kani::any()], data: d.clone() });
        spends.push((s, d));
        keys += sh.ins + sh.dep as usize;
    }
    let w = NfWitness { low_value: [0u8; 32], low_next: [0u8; 32], low_index: 0, low_path: vec![], slot_path: vec![] };
    let nfw = vec![w; keys];
    let fee_to = if kani::any() { [0u8; 20] } else { [0x7e; 20] };
    let caps = [kani::any(), kani::any(), kani::any(), kani::any()];
    Made { prev, own, spends, nfw, fee_to, caps }
}

// ──────────────────── the checks ────────────────────

/// Applies the block and checks B1 to B4 and B6 (and that only valid proofs were taken) on any block `apply` accepts.
fn check_block<R: Relation>(shapes: &[Shape]) {
    let m = make(shapes);
    let res = apply::<R>(&m.prev, &m.own, &[], &[], &[], &m.nfw, 1, m.fee_to, m.caps);

    // B2: every key the block's spends use up; if two are equal the block is refused
    let mut keys: Vec<[u8; 32]> = vec![];
    for (s, _) in &m.spends {
        // written apart from `Spend::spent_keys`: the live nullifiers and, for a deposit, its own key
        for n in &s.nf {
            if *n != [0u8; 32] {
                keys.push(*n);
            }
        }
        if s.dep > 0 {
            keys.push(deposit_nullifier(&s.body));
        }
    }
    let mut dup = false;
    for i in 0..keys.len() {
        for j in 0..i {
            if keys[i] == keys[j] {
                dup = true;
            }
        }
    }
    if dup {
        assert!(res.is_err(), "B2: a block that spends one key twice was applied");
    }
    kani::cover!(res.is_ok(), "an accepted block");
    let Ok((next, _out, lists)) = res else { return };

    // only valid spends: every proof verifies under the real relation (the byte 1)
    for si in &m.own {
        assert!(si.proof.len() == 1 && si.proof[0] == 1, "a spend whose proof does not verify was applied");
    }

    let prev = &m.prev;
    let mut paid_in = [0u128; ASSETS];
    let mut paid_out = [0u128; ASSETS];
    let mut sh_in = [0u128; ASSETS];
    let mut sh_out = [0u128; ASSETS];
    let mut tips = [0u128; ASSETS];
    let mut deposits = 0;
    let mut exits_to_addresses = 0u128;
    let mut exit_records = 0;
    let mut moved = 0u128;
    let mut outs = 0u64;
    for (s, d) in &m.spends {
        let a = asset_index(&s.asset).unwrap();
        let p = &prev.pools[a];
        let live = s.nf.iter().any(|n| *n != [0u8; 32]);
        let min = if live { MIN_FEE[a] } else { 0 };
        // B6: a spend of notes pays at least its asset's least fee
        assert!(spec_least(p, a, s.fee, min), "B6: a fee below the least");
        if s.dep > 0 {
            // B4: a deposit pays at least what its shares are worth, and is published as its record
            assert!(d.amounts[0] > 0 && spec_covers(p, a, d.amounts[0], s.dep), "B4: a deposit below its shares' worth");
            assert!(lists.deposits.contains(&deposit_record(&s.asset, s.dep, &s.body, d.amounts[0])), "B4: a deposit without its record");
            deposits += 1;
        } else {
            assert!(d.amounts[0] == 0, "B4: units paid in without a deposit");
        }
        if s.exit > 0 {
            // B6: every exit leaves 10 bps of its worth
            assert!(d.amounts[1] > 0 && spec_pays(p, a, d.amounts[1], s.exit), "B6: an exit paid more than its worth less 10 bps");
            match d.dest {
                Dest::Address(to) => {
                    assert!(lists.exits.contains(&exit_record(&s.asset, d.amounts[1], &to)), "B1: an exit without its record");
                    exits_to_addresses += d.amounts[1] as u128;
                    exit_records += 1;
                }
                Dest::Move { .. } => moved += d.amounts[1] as u128,
                Dest::None => panic!("an exit to nowhere was applied"),
            }
        } else {
            assert!(d.amounts[1] == 0, "units paid out without an exit");
        }
        // B1: the pool takes in the shares' cost at the rate before the block, whatever more the deposit paid
        paid_in[a] += if s.dep > 0 { spec_cost(p, a, s.dep) } else { 0 };
        paid_out[a] += d.amounts[1] as u128;
        sh_in[a] += s.dep as u128;
        sh_out[a] += s.exit as u128 + s.fee as u128;
        // B6: a tip is priced as an exit of the fee's worth above the least
        tips[a] += spec_tip(p, a, s.fee, min);
        outs += s.out.iter().filter(|o| **o != [0u8; 32]).count() as u64;
    }
    for a in 0..ASSETS {
        let (p, n) = (&prev.pools[a], &next.pools[a]);
        let tipped = if m.fee_to != [0u8; 20] && tips[a] > 0 { tips[a] } else { 0 };
        if m.fee_to != [0u8; 20] && tips[a] > 0 {
            exits_to_addresses += tips[a];
            exit_records += 1;
            assert!(lists.exits.contains(&exit_record(&asset_word(a as u8 + 1), tips[a] as u64, &m.fee_to)), "B6: the tips' record");
        }
        // B1: the pool moves by exactly deposits in, less exits paid, less tips paid out
        assert!(n.pool as u128 + paid_out[a] + tipped == p.pool as u128 + paid_in[a], "B1: the pool does not balance");
        // B1: shares move by exactly what the spends' values say
        assert!(n.shares as u128 + sh_out[a] == p.shares as u128 + sh_in[a], "B1: the shares do not balance");
        // B1: a share's value never falls (fees stay with the holders)
        assert!((n.pool as u128 + v(a)) * (p.shares as u128 + v(a)) >= (p.pool as u128 + v(a)) * (n.shares as u128 + v(a)), "B1: a share's value fell");
        // B4: deposits keep the pool within its cap
        if paid_in[a] > 0 {
            assert!(p.pool as u128 + paid_in[a] <= m.caps[a] as u128, "B4: a deposit past the cap");
        }
    }
    // B1: what leaves the chain is exactly the exits' records and the moves' totals
    assert!(lists.exits.len() == exit_records, "B1: an exit record no spend made");
    let mut listed = 0u128;
    for e in &lists.exits {
        listed += amount_of(&e[32..64]);
    }
    assert!(listed == exits_to_addresses, "B1: exit records do not sum to the exits");
    let mut totals = 0u128;
    for t in &lists.migration_totals {
        totals += amount_of(&t[64..96]);
    }
    assert!(totals == moved, "B1: the moves' totals do not sum to the moves");
    assert!(lists.deposits.len() == deposits, "B4: a deposit record no spend made");

    // B2: every key entered once, in ascending order
    assert!(lists.nullifiers.len() == keys.len(), "B2: keys entered");
    for k in &keys {
        assert!(lists.nullifiers.contains(k), "B2: a key not entered");
    }
    for i in 1..lists.nullifiers.len() {
        assert!(lists.nullifiers[i - 1] < lists.nullifiers[i], "B2: keys not strictly ascending");
    }
    assert!(next.nf_size == prev.nf_size + keys.len() as u64, "B2: record count");

    // B3: the outputs join the note tree in ascending order and the tree grows by them
    assert!(next.notes.len == prev.notes.len + outs, "B3: note count");
    assert!(lists.outputs.len() as u64 == outs, "B3: outputs published");
    for i in 1..lists.outputs.len() {
        assert!(lists.outputs[i - 1][..32] <= lists.outputs[i][..32], "B3: outputs not in order");
    }
    for (s, d) in &m.spends {
        for k in 0..2 {
            if s.out[k] != [0u8; 32] {
                let mut e = [0u8; 64];
                e[..32].copy_from_slice(&s.out[k]);
                e[32..].copy_from_slice(&d.memo_hashes[k]);
                assert!(lists.outputs.contains(&e), "B3: an output not published");
            }
        }
    }
}

const TRANSFER_EXIT: Shape = Shape { ins: 2, outs: [true, true], dep: false, exit: 1 };
const DEPOSIT: Shape = Shape { ins: 0, outs: [true, false], dep: true, exit: 0 };
const MOVE: Shape = Shape { ins: 2, outs: [true, false], dep: false, exit: 2 };
const ALL_IN_ONE: Shape = Shape { ins: 1, outs: [true, true], dep: true, exit: 1 };
const TRANSFER: Shape = Shape { ins: 2, outs: [true, true], dep: false, exit: 0 };

// The property harnesses: one, two and three spends.

#[kani::proof]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn b_apply_one_spend_exit() {
    check_block::<KRel>(&[TRANSFER_EXIT]);
}

#[kani::proof]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn b_apply_one_spend_deposit() {
    check_block::<KRel>(&[DEPOSIT]);
}

#[kani::proof]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn b_apply_one_spend_all() {
    check_block::<KRel>(&[ALL_IN_ONE]);
}

#[kani::proof]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn b_apply_two_spends() {
    check_block::<KRel>(&[DEPOSIT, MOVE]);
}

#[kani::proof]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn b_apply_three_spends() {
    check_block::<KRel>(&[ALL_IN_ONE, TRANSFER, DEPOSIT]);
}

// ──────────────────── mutants: each must fail (should_panic: Kani finds the counterexample) ────────────────────

fn covers_always(_: &Pool, _: usize, _: u64, _: u64) -> bool {
    true
}
fn pays_always(_: &Pool, _: usize, _: u64, _: u64) -> bool {
    true
}
/// A tip that ignores the least fee (no refusal below it).
fn tip_no_least(p: &Pool, a: usize, fee: u64, _min: u128) -> Result<u64, &'static str> {
    Ok(spec_tip(p, a, fee, 0) as u64)
}
/// A tip one unit too large.
fn tip_plus_one(p: &Pool, a: usize, fee: u64, min: u128) -> Result<u64, &'static str> {
    if !spec_least(p, a, fee, min) {
        return Err("least");
    }
    Ok(spec_tip(p, a, fee, min) as u64 + 1)
}
/// Spent keys that forget a deposit's own key.
fn keys_without_deposit(s: &Spend) -> Vec<[u8; 32]> {
    s.live_nullifiers()
}
/// No exit fee.
fn no_exit_fee(_: u128) -> u128 {
    0
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::Pool::covers, covers_always)]
fn mutant_b4_covers_always() {
    check_block::<KRel>(&[DEPOSIT]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::Pool::pays, pays_always)]
fn mutant_b6_pays_always() {
    check_block::<KRel>(&[TRANSFER_EXIT]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::exit_fee, no_exit_fee)]
fn mutant_b6_no_exit_fee() {
    check_block::<KRel>(&[TRANSFER_EXIT]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::Pool::tip, tip_no_least)]
fn mutant_b6_tip_no_least() {
    check_block::<KRel>(&[TRANSFER]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::Pool::tip, tip_plus_one)]
fn mutant_b1_tip_plus_one() {
    check_block::<KRel>(&[TRANSFER]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
#[kani::stub(crate::Spend::spent_keys, keys_without_deposit)]
fn mutant_b2_deposit_key_dropped() {
    check_block::<KRel>(&[ALL_IN_ONE]);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(130)]
#[kani::stub(crate::sha256, fold_sha256)]
#[kani::stub(crate::list_hash, fold_list_hash)]
#[kani::stub(crate::nf_insert, stub_nf_insert)]
#[kani::stub(crate::State::digest, stub_digest)]
#[kani::stub(crate::Notes::append, stub_append)]
fn mutant_valid_any_proof() {
    check_block::<KRelAny>(&[TRANSFER]);
}

// ──────────────────── B1/B6 on the pricing alone, wider bounds ────────────────────

/// Symbolic pricing inputs below 2^40 (an asset's pool holds at most 2^64 units; 2^40 units of ETH is 11,000 ETH): the pricing
/// harnesses on `Pool` alone.
fn pricing() -> (usize, Pool, u64, u64) {
    let a: usize = kani::any();
    kani::assume(a < ASSETS);
    let big = |x: u64| x < 1 << 40;
    let p = Pool { pool: kani::any(), shares: kani::any() };
    let (x, y): (u64, u64) = (kani::any(), kani::any());
    kani::assume(big(p.pool) && big(p.shares) && big(x) && big(y) && p.pool >= p.shares);
    (a, p, x, y)
}

/// B4: `covers` says exactly what the specification says (a deposit pays at least its shares' worth).
#[kani::proof]
fn b4_pricing_covers() {
    let (a, p, paid, sh) = pricing();
    assert_eq!(p.covers(a, paid, sh), spec_covers(&p, a, paid, sh));
}

/// B4: `cost` is the least a deposit of its shares pays, as the specification says (their worth rounded up); the pool takes in this much.
#[kani::proof]
fn b4_pricing_cost() {
    let (a, p, _, sh) = pricing();
    match p.cost(a, sh) {
        Some(c) => {
            assert_eq!(c as u128, spec_cost(&p, a, sh));
            assert!(spec_covers(&p, a, c, sh));
            assert!(c == 0 || !spec_covers(&p, a, c - 1, sh));
        }
        None => assert!(spec_cost(&p, a, sh) > u64::MAX as u128),
    }
}

/// B6: `pays` says exactly what the specification says (an exit leaves 10 bps of its worth, rounded up).
#[kani::proof]
fn b6_pricing_pays() {
    let (a, p, paid, sh) = pricing();
    assert_eq!(p.pays(a, paid, sh), spec_pays(&p, a, paid, sh));
}

/// B6: `tip` refuses a fee below the least and otherwise prices the rest as an exit.
#[kani::proof]
fn b6_pricing_tip() {
    let (a, p, fee, _) = pricing();
    let min = if kani::any() { MIN_FEE[a] } else { 0 };
    match p.tip(a, fee, min) {
        Ok(t) => {
            assert!(spec_least(&p, a, fee, min));
            assert_eq!(t as u128, spec_tip(&p, a, fee, min));
        }
        Err(_) => assert!(!spec_least(&p, a, fee, min)),
    }
}

/// The helpers a wallet builds with stay within the checks: `bought`, `paid_out` and `least_fee`.
#[kani::proof]
fn b4_b6_pricing_helpers() {
    let (a, p, paid, sh) = pricing();
    assert!(p.covers(a, paid, p.bought(a, paid)));
    assert!(p.pays(a, p.paid_out(a, sh), sh));
    assert!(p.tip(a, p.least_fee(a), MIN_FEE[a]).is_ok());
}

// ──────────────────── B2: the nullifier tree, under a binding-commitment model ────────────────────
//
// The real `nf_insert` runs. Its two hashes are modelled: a record's leaf (`h64`) packs its value and next value (values are two-byte
// words, bytes 30 and 31), and a tree's root (`nf_root_of`) is the list of its first four slots' leaves, the slot at `index` replaced by
// `node`, the others read from the path. That commitment is injective in the slots' contents, which is what a Merkle root of a
// collision-resistant hash gives; the harness checks the ordered-list logic on top of it, not SHA-256.

fn packed_h64(a: &[u8; 32], b: &[u8; 32]) -> [u8; 32] {
    let mut o = [0u8; 32];
    o[0] = 1;
    o[1] = a[30];
    o[2] = a[31];
    o[3] = b[30];
    o[4] = b[31];
    o
}

const SLOTS: usize = 4;

fn commit_root(node: &[u8; 32], index: u64, path: &[[u8; 32]]) -> [u8; 32] {
    let mut o = [0u8; 32];
    if index >= SLOTS as u64 || path.len() < SLOTS {
        o[31] = 0xee;
        return o;
    }
    for j in 0..SLOTS {
        let s = if j as u64 == index { node } else { &path[j] };
        o[5 * j..5 * j + 5].copy_from_slice(&s[..5]);
    }
    o[31] = 0xaa;
    o
}

fn dom(x: u16) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[30..].copy_from_slice(&x.to_be_bytes());
    w
}

/// A slot's contents as the model's path carries it: five symbolic bytes (a packed leaf or the empty slot).
fn packed_any() -> [u8; 32] {
    let mut w = [0u8; 32];
    for b in w.iter_mut().take(5) {
        *b = kani::any();
    }
    w
}

fn slots_root(slots: &[[u8; 32]; SLOTS]) -> [u8; 32] {
    commit_root(&slots[0], 0, slots)
}

/// A tree of n = 1..3 records forming the ordered list (head 0, then the values ascending, the last pointing at 0), the records
/// after the head in slot order or swapped; then one symbolic insertion with a symbolic witness. Values are symbolic.
fn check_nf_insert(n: u64, swap: bool) {
    let (x1, x2): (u16, u16) = (kani::any(), kani::any());
    kani::assume(0 < x1 && x1 < x2);
    let vals: Vec<u16> = [0, x1, x2][..n as usize].to_vec();
    let mut slots = [[0u8; 32]; SLOTS];
    // slot of the k-th smallest value
    let slot_of = |k: usize| -> usize { if n == 3 && swap && k > 0 { 3 - k } else { k } };
    for k in 0..vals.len() {
        let next = if k + 1 < vals.len() { vals[k + 1] } else { 0 };
        slots[slot_of(k)] = packed_h64(&dom(vals[k]), &dom(next));
    }
    let root = slots_root(&slots);

    let x: u16 = kani::any();
    let w = NfWitness {
        low_value: dom(kani::any()),
        low_next: dom(kani::any()),
        low_index: kani::any(),
        low_path: (0..NF_LEVELS).map(|i| if i < SLOTS { packed_any() } else { [0u8; 32] }).collect(),
        slot_path: (0..NF_LEVELS).map(|i| if i < SLOTS { packed_any() } else { [0u8; 32] }).collect(),
    };
    let res = nf_insert(&root, n, &dom(x), &w);
    kani::cover!(res.is_ok(), "an insertion accepted");
    // B2: a value already in the tree (or zero) is refused, whatever the witness
    if vals.contains(&x) {
        assert!(res.is_err(), "B2: a present value entered the tree again");
    }
    // and an accepted insertion leaves the ordered list with x in its place: its predecessor points at it, it points at the
    // predecessor's old next, in the next free slot; so the invariant holds for the next insertion
    if let Ok(new_root) = res {
        assert!(!vals.contains(&x));
        let k = (0..vals.len()).filter(|&k| vals[k] < x).max().unwrap();
        let old_next = if k + 1 < vals.len() { vals[k + 1] } else { 0 };
        let mut want = slots;
        want[slot_of(k)] = packed_h64(&dom(vals[k]), &dom(x));
        want[n as usize] = packed_h64(&dom(x), &dom(old_next));
        assert!(new_root == slots_root(&want), "B2: the tree after an insertion is not the ordered list with x");
    }
}

#[kani::proof]
#[kani::unwind(34)]
#[kani::stub(crate::h64, packed_h64)]
#[kani::stub(crate::nf_root_of, commit_root)]
fn b2_nf_insert_refuses_present_and_keeps_order() {
    check_nf_insert(3, true);
}

#[kani::proof]
#[kani::unwind(34)]
#[kani::stub(crate::h64, packed_h64)]
#[kani::stub(crate::nf_root_of, commit_root)]
fn b2_nf_insert_one_record() {
    check_nf_insert(1, false);
}

#[kani::proof]
#[kani::unwind(34)]
#[kani::stub(crate::h64, packed_h64)]
#[kani::stub(crate::nf_root_of, commit_root)]
fn b2_nf_insert_two_records() {
    check_nf_insert(2, false);
}

#[kani::proof]
#[kani::unwind(34)]
#[kani::stub(crate::h64, packed_h64)]
#[kani::stub(crate::nf_root_of, commit_root)]
fn b2_nf_insert_three_records_in_order() {
    check_nf_insert(3, false);
}

/// Mutant: `nf_insert` with the order check weakened to `low_value <= v`.
fn nf_insert_weak(root: &[u8; 32], size: u64, v: &[u8; 32], w: &NfWitness) -> Result<[u8; 32], &'static str> {
    if *v == [0u8; 32] {
        return Err("zero nullifier");
    }
    if size >= 1u64 << NF_LEVELS || w.low_path.len() != NF_LEVELS || w.slot_path.len() != NF_LEVELS {
        return Err("shape");
    }
    if w.low_index >= size || nf_root_of(&nf_record(&w.low_value, &w.low_next), w.low_index, &w.low_path) != *root {
        return Err("not in the tree");
    }
    if !(w.low_value <= *v && (w.low_next == [0u8; 32] || *v < w.low_next)) {
        return Err("already spent");
    }
    let pointed = nf_root_of(&nf_record(&w.low_value, v), w.low_index, &w.low_path);
    if nf_root_of(&[0u8; 32], size, &w.slot_path) != pointed {
        return Err("slot");
    }
    Ok(nf_root_of(&nf_record(v, &w.low_next), size, &w.slot_path))
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(34)]
#[kani::stub(crate::h64, packed_h64)]
#[kani::stub(crate::nf_root_of, commit_root)]
#[kani::stub(crate::nf_insert, nf_insert_weak)]
fn mutant_b2_nf_insert_weak_order() {
    check_nf_insert(2, false);
}

// ──────────────────── B3: the note tree ────────────────────

/// The root of a depth-32 tree of `leaves`, built level by level with the empty subtrees: the specification of `Notes::append`.
fn naive_root(leaves: &[[u8; 32]]) -> [u8; 32] {
    let z = krel_zeros();
    let mut level = leaves.to_vec();
    for d in 0..TREE_DEPTH {
        let mut up = vec![];
        let mut i = 0;
        while i < level.len() {
            up.push(mix(&level[i], if i + 1 < level.len() { &level[i + 1] } else { &z[d] }));
            i += 2;
        }
        if up.is_empty() {
            up.push(z[d + 1]);
        }
        level = up;
    }
    level[0]
}

fn sym_leaves(n: usize) -> Vec<[u8; 32]> {
    (0..n)
        .map(|_| {
            let mut w = [0u8; 32];
            w[0] = kani::any();
            w[31] = kani::any();
            w
        })
        .collect()
}

/// `append` of `p` leaves then `q` more: the tree only grows, is the tree of all the leaves in order, and two appends equal one.
fn check_append(p: usize, q: usize, append: fn(&mut Notes, &[[u8; 32]]) -> Result<(), &'static str>) {
    let a = sym_leaves(p);
    let b = sym_leaves(q);
    let mut t = Notes::empty::<KRel>();
    append(&mut t, &a).unwrap();
    assert_eq!(t.len, p as u64);
    assert!(t.root == naive_root(&a), "B3: root after the first append");
    append(&mut t, &b).unwrap();
    let all: Vec<[u8; 32]> = a.iter().chain(&b).copied().collect();
    assert_eq!(t.len, (p + q) as u64);
    assert!(t.root == naive_root(&all), "B3: root after the second append");
    let mut once = Notes::empty::<KRel>();
    append(&mut once, &all).unwrap();
    // field by field (a whole-struct compare is one 1,064-byte memcmp loop)
    assert!(once.len == t.len && once.root == t.root, "B3: two appends differ from one");
    for d in 0..TREE_DEPTH {
        assert!(once.filled[d] == t.filled[d], "B3: two appends leave other left nodes than one");
    }
}

fn real_append(t: &mut Notes, l: &[[u8; 32]]) -> Result<(), &'static str> {
    t.append::<KRel>(l)
}

/// Mutant: `append` that forgets to remember a left node at a level (the `filled` update) when the count is odd.
fn append_forgets(t: &mut Notes, leaves: &[[u8; 32]]) -> Result<(), &'static str> {
    if leaves.is_empty() {
        return Ok(());
    }
    let z = krel_zeros();
    let mut pos = t.len;
    let mut level = leaves.to_vec();
    for d in 0..TREE_DEPTH {
        let mut up = Vec::with_capacity(level.len() / 2 + 1);
        let mut i = 0;
        if pos & 1 == 1 {
            up.push(mix(&t.filled[d], &level[0]));
            i = 1;
        }
        while i < level.len() {
            if i + 1 < level.len() {
                t.filled[d] = level[i];
            }
            up.push(mix(&level[i], if i + 1 < level.len() { &level[i + 1] } else { &z[d] }));
            i += 2;
        }
        level = up;
        pos >>= 1;
    }
    t.root = level[0];
    t.len += leaves.len() as u64;
    Ok(())
}

#[kani::proof]
#[kani::unwind(34)]
fn b3_append_1_1() {
    check_append(1, 1, real_append);
}

#[kani::proof]
#[kani::unwind(34)]
fn b3_append_1_2() {
    check_append(1, 2, real_append);
}

#[kani::proof]
#[kani::unwind(34)]
fn b3_append_2_3() {
    check_append(2, 3, real_append);
}

#[kani::proof]
#[kani::unwind(34)]
fn b3_append_3_3() {
    check_append(3, 3, real_append);
}

#[kani::proof]
#[kani::should_panic]
#[kani::unwind(34)]
fn mutant_b3_append_forgets() {
    check_append(1, 2, append_forgets);
}
