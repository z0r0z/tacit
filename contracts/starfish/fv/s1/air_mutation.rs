//! S1 (spend soundness): constraint-mutation tests on the real AIR. Testing, not proof.
//!
//! Compiled as a child module of fv/s1-spend, a crate built from the spend crate's own sources (copied unchanged by its build script),
//! so it can build traces with the crate's private layout; spend/ itself stays byte-identical to the pinned guest sources.
//! Run (from contracts/starfish): `cargo test --release --manifest-path fv/s1-spend/Cargo.toml --lib fv_s1`.
//!
//! Each bad witness below breaks one part of the intended relation (conservation, range, ownership, the nullifier, the asset, empty
//! slots) and is laid out as a trace the way a cheating prover would. For each, the test checks:
//! - the full AIR refuses it (`check_all_constraints` reports a failure), and the native `check` refuses it where it is a witness;
//! - every failing constraint lies in the one group that guards that part: so with that group dropped (a mutant AIR) the bad
//!   witness would pass, which shows the group is needed and the test is not vacuous.
//! It also checks the written transcription of the value constraints (fv/s1/balance.rs, which the Kani harnesses prove things about)
//! against `SpendAir::eval` on real traces.

use super::*;
use p3_air::check_all_constraints;
use p3_field::Field;
use std::collections::BTreeSet;

#[allow(dead_code)]
mod balance {
    include!("balance.rs");
}

/// The AIR's own constraints, by index within one row's evaluation after the Poseidon2 sub-AIR's (spend/src/lib.rs, `eval`, in
/// order). `CUSTOM` constraints in all.
const CUSTOM: usize = 223;

fn group(i: usize) -> &'static str {
    match i {
        0..=17 => "nullifier-key row",
        18..=25 => "owner row",
        26..=30 => "salted-owner row",
        31 => "leaf asset",
        32..=103 => match (i - 32) % 18 {
            0..=15 => "limb bits",
            16 => "limb sum",
            _ => "empty input holds nothing",
        },
        104 => "path bit",
        105..=112 => "root",
        113..=128 => "nullifier row",
        129..=144 => "nullifier binding",
        145..=160 => "output binding",
        161..=164 => "empty output holds nothing",
        165..=166 => "liveness bits",
        167..=175 => "carry bits",
        176..=207 => match (i - 176) % 4 {
            0 => "salted-owner chaining",
            1 => "leaf chaining",
            2 => "merkle step",
            _ => "key carried",
        },
        208 => "liveness carried",
        209..=210 => "position",
        211..=218 => "running sums",
        219..=222 => "balance",
        _ => "?",
    }
}

/// The groups of every constraint the trace fails (`poseidon2` for the permutation's own), and whether it fails any.
fn failing(t: &RowMajorMatrix<F>, s: &Statement) -> BTreeSet<&'static str> {
    let air = SpendAir::default();
    let r = check_all_constraints(&air, t, &s.public_values(), None);
    let base = r.total_constraints_per_row - CUSTOM;
    r.failures.iter().map(|f| if f.constraint < base { "poseidon2" } else { group(f.constraint - base) }).collect()
}

fn cell(t: &RowMajorMatrix<F>, r: usize, c: usize) -> F {
    t.values[r * MAIN_WIDTH + c]
}

fn put(t: &mut RowMajorMatrix<F>, r: usize, c: usize, v: F) {
    t.values[r * MAIN_WIDTH + c] = v;
}

/// Replaces row r's permutation with that of `input`, returning its output digest.
fn permute_row(t: &mut RowMajorMatrix<F>, r: usize, input: [F; 16]) -> Digest {
    let cells = permutation_row(input);
    t.values[r * MAIN_WIDTH..r * MAIN_WIDTH + P2_COLS].copy_from_slice(&cells);
    core::array::from_fn(|j| cells[OUT + j] + input[j])
}

fn input_of(t: &RowMajorMatrix<F>, r: usize) -> [F; 16] {
    core::array::from_fn(|j| cell(t, r, j))
}

/// Recomputes the running sums from the trace's limb cells, then sets the carry cells to the first carries in [-3, 4] that make the
/// transcribed balance hold, if any: what a prover would write for a trace whose limbs it chose.
fn resum(t: &mut RowMajorMatrix<F>, s: &Statement) {
    let prep = layout();
    let mut acc = [F::ZERO; 4];
    for r in 0..ROWS {
        let sign = prep.values[r * PREP_WIDTH + Q_SIGN];
        for k in 0..4 {
            acc[k] += sign * cell(t, r, 12 + k);
            put(t, r, C_ACC + k, acc[k]);
        }
    }
    let accv = acc.map(|a| a.as_canonical_u32() as u64);
    let (d, e, f) = (balance::limbs_of(s.dep), balance::limbs_of(s.exit), balance::limbs_of(s.fee));
    for c in 0..512u64 {
        let cb: [u64; 9] = core::array::from_fn(|i| (c >> i) & 1);
        if balance::balance_residues(&accv, &d, &e, &f, &cb) == [0; 4] {
            for (i, b) in cb.iter().enumerate() {
                put(t, ROWS - 1, C_CB + i, F::from_u64(*b));
            }
            return;
        }
    }
}

fn digest(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

fn rho(n: u32) -> [F; RHO] {
    core::array::from_fn(|k| F::from_u32(n + k as u32))
}

fn paths(leaves: &[Digest]) -> (Vec<[Digest; DEPTH]>, Digest) {
    let z = zeros();
    let mut levels: Vec<Vec<Digest>> = vec![leaves.to_vec()];
    for d in 0..DEPTH {
        let up = levels[d].chunks(2).map(|p| node(&p[0], p.get(1).unwrap_or(&z[d]))).collect();
        levels.push(up);
    }
    let path = |i: usize| -> [Digest; DEPTH] { core::array::from_fn(|d| *levels[d].get((i >> d) ^ 1).unwrap_or(&z[d])) };
    ((0..leaves.len()).map(path).collect(), levels[DEPTH][0])
}

const ETH: u32 = 1;
const TAC: u32 = 2;

struct Case {
    inputs: [Option<Input>; 2],
    outputs: [Option<Output>; 2],
    s: Statement,
}

impl Case {
    fn restate(&mut self) {
        let s = &self.s;
        self.s = Statement::of(&self.inputs, &self.outputs, s.root, s.body, s.asset, s.dep, s.exit, s.fee);
    }
    fn trace(&self) -> RowMajorMatrix<F> {
        build(&self.inputs, &self.outputs, &self.s)
    }
}

/// Alice's two ETH notes (70 and 30) in a tree with bob's (5): 60 to bob, 30 back to her, 10 out.
fn honest() -> Case {
    let (alice, bob) = (digest(1), digest(2));
    let eth = F::from_u32(ETH);
    let notes = [leaf(&test_owner(&alice), &rho(11), eth, 70), leaf(&test_owner(&alice), &rho(14), eth, 30), leaf(&test_owner(&bob), &rho(17), eth, 5)];
    let (p, root) = paths(&notes);
    let inputs = [
        Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(11), value: 70, index: 0, path: p[0] }),
        Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(14), value: 30, index: 1, path: p[1] }),
    ];
    let outputs = [Some(Output { owner: test_owner(&bob), rho: rho(21), value: 60 }), Some(Output { owner: test_owner(&alice), rho: rho(24), value: 30 })];
    let s = Statement::of(&inputs, &outputs, root, digest(9), eth, 0, 10, 0);
    Case { inputs, outputs, s }
}

/// The bad witness is refused, and only the constraints of `guards` stop it.
fn only(name: &str, t: &RowMajorMatrix<F>, s: &Statement, guards: &[&str]) {
    let f = failing(t, s);
    assert!(!f.is_empty(), "{name}: the AIR accepts it");
    let extra: Vec<_> = f.iter().filter(|g| !guards.contains(g)).collect();
    assert!(extra.is_empty(), "{name}: also fails {extra:?} (all: {f:?}), so dropping {guards:?} alone would not admit it");
    println!("{name}: refused only by {f:?}");
}

#[test]
fn s1_honest_traces_hold_and_the_groups_are_the_airs() {
    let c = honest();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_ok());
    assert!(failing(&c.trace(), &c.s).is_empty());
    let r = check_all_constraints(&SpendAir::default(), &c.trace(), &c.s.public_values(), None);
    assert!(r.total_constraints_per_row > CUSTOM);
    println!("constraints per row: {} ({} Poseidon2, {CUSTOM} the spend's)", r.total_constraints_per_row, r.total_constraints_per_row - CUSTOM);
}

/// Conservation: an output one unit larger than the inputs pay for (its leaf made for it).
#[test]
fn s1_mutation_overspend() {
    let mut c = honest();
    c.outputs[0].as_mut().unwrap().value = 61;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err());
    only("overspend", &c.trace(), &c.s, &["balance"]);
    // an exit past the inputs
    let mut c = honest();
    c.s.exit = 11;
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err());
    only("exit past the inputs", &c.trace(), &c.s, &["balance"]);
    // a fee past the inputs
    let mut c = honest();
    c.s.fee = 1;
    only("fee past the inputs", &c.trace(), &c.s, &["balance"]);
}

/// Conservation over the integers: outputs larger by exactly P, which balances in the field, with carries that are field elements
/// (not bits) to make the four limb equations hold.
#[test]
fn s1_mutation_carry_out_of_range() {
    let mut c = honest();
    c.outputs[0].as_mut().unwrap().value = 60 + balance::P;
    c.restate();
    let mut t = c.trace();
    // the field carries that make every residue zero: c0 = d0 / 2^16, c1 = (d1 + c0) / 2^16, c2 = (d2 + c1) / 2^16; then d3 + c2 = 0
    // holds because the imbalance is a multiple of P
    let acc: [F; 4] = core::array::from_fn(|k| cell(&t, ROWS - 1, C_ACC + k));
    let lim = |v: u64| limbs(v);
    let d: [F; 4] = core::array::from_fn(|k| acc[k] + lim(c.s.dep)[k] - lim(c.s.exit)[k] - lim(c.s.fee)[k]);
    let inv = F::from_u32(1 << 16).inverse();
    let c0 = d[0] * inv;
    let c1 = (d[1] + c0) * inv;
    let c2 = (d[2] + c1) * inv;
    assert_eq!(d[3] + c2, F::ZERO, "the imbalance is a multiple of P");
    for (i, ci) in [c0, c1, c2].iter().enumerate() {
        put(&mut t, ROWS - 1, C_CB + 3 * i, *ci + F::from_u32(3));
        put(&mut t, ROWS - 1, C_CB + 3 * i + 1, F::ZERO);
        put(&mut t, ROWS - 1, C_CB + 3 * i + 2, F::ZERO);
    }
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err());
    only("carry out of range", &t, &c.s, &["carry bits"]);
}

/// Range: an output limb past 16 bits (60 + 2^16) with the next limb one less (P - 1): the same field value, so the balance holds;
/// its bit cells cannot say it.
#[test]
fn s1_mutation_limb_out_of_range() {
    let c = honest();
    let mut t = c.trace();
    let mut input = input_of(&t, OUT_ROW);
    input[12] = F::from_u32(60 + (1 << 16));
    input[13] = F::NEG_ONE;
    let out = permute_row(&mut t, OUT_ROW, input);
    let mut s = c.s.clone();
    s.out[0] = out;
    resum(&mut t, &s);
    only("limb out of range", &t, &s, &["limb sum"]);
    // and with bit cells that are not bits, written to sum to it
    let mut t2 = t.clone();
    put(&mut t2, OUT_ROW, C_VB, F::from_u32(1 << 16) + F::from_u32(60 & 1));
    only("limb out of range, bits not bits", &t2, &s, &["limb bits", "limb sum"]);
}

/// Ownership: bob's note spent with alice's spend key (its leaf as hers): the path does not reach the root.
#[test]
fn s1_mutation_not_the_owner() {
    let alice = digest(1);
    let eth = F::from_u32(ETH);
    let (p, _) = paths(&[leaf(&test_owner(&alice), &rho(11), eth, 70), leaf(&test_owner(&alice), &rho(14), eth, 30), leaf(&test_owner(&digest(2)), &rho(17), eth, 5)]);
    let mut c = honest();
    c.inputs[1] = Some(Input { spend: alice, bind_hash: bind_hash(&test_bind(&alice)), rho: rho(17), value: 5, index: 2, path: p[2] });
    c.outputs[1].as_mut().unwrap().value = 5;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err());
    only("not the owner", &c.trace(), &c.s, &["root"]);
}

/// Ownership: a prover who knows alice's nullifier key (an exodus reveals it) but not her spend key writes her nullifier key into the
/// slot and hashes something else on the nullifier-key row.
#[test]
fn s1_mutation_no_spend_key() {
    let c = honest();
    let mut t = c.trace();
    let bk = test_bind(&digest(1));
    for slot in 0..2 {
        let mut input = [F::ZERO; 16];
        input[..8].copy_from_slice(&bk);
        input[8] = F::from_u32(TAG_NK);
        let _ = permute_row(&mut t, slot * IN_ROWS, input);
    }
    only("no spend key", &t, &c.s, &["nullifier-key row"]);
}

/// The nullifier: alice's note at position 0 published with the nullifier of position 5 (so it could be spent again), the nullifier
/// row and its position cell written for 5.
#[test]
fn s1_mutation_wrong_nullifier_position() {
    let c = honest();
    let nk = nullifier_key(&digest(1));
    // the statement alone changed: the nullifier binding refuses it
    let mut s = c.s.clone();
    s.nf[0] = nullifier(&nk, 5);
    only("other nullifier, honest trace", &c.trace(), &s, &["nullifier binding"]);
    // the nullifier row hashed for position 5, its position cell 5: the position's carry from the path bits refuses it
    let mut t = c.trace();
    let r = DEPTH + 4;
    let mut input = input_of(&t, r);
    input[9] = F::from_u32(5);
    let _ = permute_row(&mut t, r, input);
    put(&mut t, r, C_PLO, F::from_u32(5));
    only("other nullifier position", &t, &s, &["position"]);
}

/// The nullifier: a spent note's public nullifier hidden behind zero, its slot marked empty so the binding is off: the slot still
/// counts its value.
#[test]
fn s1_mutation_hidden_nullifier() {
    let c = honest();
    let mut s = c.s.clone();
    s.nf[1] = [F::ZERO; 8];
    only("zero nullifier, slot live", &c.trace(), &s, &["nullifier binding"]);
    let mut t = c.trace();
    for r in IN_ROWS..2 * IN_ROWS {
        put(&mut t, r, C_LIVE, F::ZERO);
    }
    only("zero nullifier, slot marked empty", &t, &s, &["empty input holds nothing"]);
}

/// The asset: ETH notes spent as TAC (the trace honest, the statement's asset changed).
#[test]
fn s1_mutation_wrong_asset() {
    let c = honest();
    let mut s = c.s.clone();
    s.asset = F::from_u32(TAC);
    only("wrong asset", &c.trace(), &s, &["leaf asset"]);
}

/// An empty output that carries value (30 to no one): the output slot's liveness off, its public leaf zero, its limbs 30.
#[test]
fn s1_mutation_empty_output_holds_value() {
    let mut c = honest();
    c.outputs[1] = None;
    c.restate();
    let mut t = c.trace();
    let r = OUT_ROW + 1;
    let mut input = input_of(&t, r);
    input[12] = F::from_u32(30);
    let _ = permute_row(&mut t, r, input);
    for i in 0..64 {
        put(&mut t, r, C_VB + i, F::from_bool((30u64 >> i) & 1 == 1));
    }
    resum(&mut t, &c.s);
    only("empty output holds value", &t, &c.s, &["empty output holds nothing"]);
}

/// The transcription in fv/s1/balance.rs says what the AIR says: on honest and broken traces of many values, the transcribed balance
/// residues are all zero exactly when no balance constraint fails, and the limb residues exactly when no limb constraint fails.
#[test]
fn s1_the_transcription_is_the_airs() {
    let mut x: u64 = 0x5eed;
    let mut next = || {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        x
    };
    for round in 0..64 {
        let mut c = honest();
        let pick = |n: u64| if n % 3 == 0 { n % 1000 } else if n % 3 == 1 { n >> (n % 64) } else { n };
        c.inputs[0].as_mut().unwrap().value = pick(next()) >> 2;
        c.s.dep = pick(next()) >> 2;
        let total = c.inputs[0].as_ref().unwrap().value as u128 + 30 + c.s.dep as u128;
        let o0 = (next() as u128 % (total + 1)) as u64;
        let rest = total - o0 as u128;
        let o1 = (next() as u128 % (rest + 1)) as u64;
        let ex = (next() as u128 % (rest - o1 as u128 + 1)) as u64;
        let fee = (rest - o1 as u128 - ex as u128) as u64;
        c.outputs[0].as_mut().unwrap().value = o0;
        c.outputs[1].as_mut().unwrap().value = o1;
        (c.s.exit, c.s.fee) = (ex, fee);
        // every other round, unbalance it a little
        if round % 2 == 1 {
            c.s.fee = c.s.fee.wrapping_add(1 + next() % 3);
        }
        c.restate();
        let t = c.trace();
        let cellv = |r: usize, col: usize| cell(&t, r, col).as_canonical_u32() as u64;
        let acc: [u64; 4] = core::array::from_fn(|k| cellv(ROWS - 1, C_ACC + k));
        let cb: [u64; 9] = core::array::from_fn(|i| cellv(ROWS - 1, C_CB + i));
        let res = balance::balance_residues(&acc, &balance::limbs_of(c.s.dep), &balance::limbs_of(c.s.exit), &balance::limbs_of(c.s.fee), &cb);
        let f = failing(&t, &c.s);
        assert_eq!(res == [0; 4], !f.contains("balance"), "round {round}: transcription {res:?}, AIR {f:?}");
        assert_eq!(round % 2 == 0, res == [0; 4]);
        // every leaf row's limbs against its bits
        for r in [3, IN_ROWS + 3, OUT_ROW, OUT_ROW + 1] {
            for k in 0..4 {
                let bits: [u64; 16] = core::array::from_fn(|i| cellv(r, C_VB + 16 * k + i));
                let (b, s) = balance::limb_residues(cellv(r, 12 + k), &bits);
                assert!(b == [0; 16] && s == 0);
            }
        }
    }
}
