use super::*;
use p3_air::check_constraints;

const ETH: u32 = 1;
const TAC: u32 = 2;

fn digest(seed: u32) -> Digest {
    core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1))
}

fn rho(n: u32) -> [F; 3] {
    [F::from_u32(n), F::from_u32(n + 1), F::from_u32(n + 2)]
}

/// Every leaf's path in a tree of `leaves`, and the root.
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
}

/// Alice spends her two ETH notes (70 and 30): 60 to bob, 30 back to herself, 10 out of the chain.
fn honest() -> Case {
    let (alice, bob) = (digest(1), digest(2));
    let eth = F::from_u32(ETH);
    let notes = [leaf(&owner_of(&alice), &rho(11), eth, 70), leaf(&owner_of(&alice), &rho(14), eth, 30), leaf(&owner_of(&bob), &rho(17), eth, 5)];
    let (p, root) = paths(&notes);
    let inputs = [
        Some(Input { secret: alice, rho: rho(11), value: 70, index: 0, path: p[0] }),
        Some(Input { secret: alice, rho: rho(14), value: 30, index: 1, path: p[1] }),
    ];
    let outputs = [Some(Output { owner: owner_of(&bob), rho: rho(21), value: 60 }), Some(Output { owner: owner_of(&alice), rho: rho(24), value: 30 })];
    let s = Statement::of(&inputs, &outputs, root, digest(9), eth, 0, 10, 0);
    Case { inputs, outputs, s }
}

/// Whether the constraints hold on the trace the case's witness makes for its statement.
fn holds(c: &Case) -> bool {
    holds_trace(&build(&c.inputs, &c.outputs, &c.s), &c.s)
}

fn holds_trace(t: &RowMajorMatrix<F>, s: &Statement) -> bool {
    let pv = s.public_values();
    let air = SpendAir::default();
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check_constraints(&air, t, &pv))).is_ok()
}

#[test]
fn the_air_permutation_is_the_native_one() {
    let input: [F; 16] = core::array::from_fn(|i| F::from_u32(i as u32 * 7 + 3));
    let row = permutation_row(input);
    assert_eq!(&row[OUT..OUT + 16], &poseidon2().permute(input)[..]);
    assert_eq!(layout().width, PREP_WIDTH);
}

#[test]
fn honest_spends_hold() {
    let c = honest();
    check(&c.inputs, &c.outputs, &c.s).unwrap();
    assert!(holds(&c));

    // a deposit of 1,000,000 TAC units into two notes, no inputs, with a fee of 3 shares
    let tac = F::from_u32(TAC);
    let outputs = [Some(Output { owner: owner_of(&digest(3)), rho: rho(31), value: 999_997 }), None];
    let s = Statement::of(&[None, None], &outputs, [F::ZERO; 8], digest(8), tac, 1_000_000, 0, 3);
    let d = Case { inputs: [None, None], outputs, s };
    check(&d.inputs, &d.outputs, &d.s).unwrap();
    assert!(holds(&d));

    // values that carry across every limb
    let big = (1u64 << 48) + (1 << 32) + (1 << 16) + 7;
    let mut c = honest();
    c.inputs[0].as_mut().unwrap().value = 70;
    c.s.dep = big;
    c.outputs[0].as_mut().unwrap().value = big + 60;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_ok() && holds(&c));
}

#[test]
fn dishonest_spends_are_refused() {
    let alice = digest(1);
    // more out than in
    let mut c = honest();
    c.outputs[0].as_mut().unwrap().value = 61;
    c.restate();
    assert!(check(&c.inputs, &c.outputs, &c.s).is_err() && !holds(&c));
    // an exit beyond the inputs
    let mut c = honest();
    c.s.exit = 11;
    assert!(!holds(&c));
    // bob's note spent with alice's secret: its leaf is not in the tree
    let mut c = honest();
    let (_, p) = (0, paths(&[leaf(&owner_of(&alice), &rho(11), F::from_u32(ETH), 70), leaf(&owner_of(&alice), &rho(14), F::from_u32(ETH), 30), leaf(&owner_of(&digest(2)), &rho(17), F::from_u32(ETH), 5)]).0);
    c.inputs[1] = Some(Input { secret: alice, rho: rho(17), value: 5, index: 2, path: p[2] });
    c.outputs[1].as_mut().unwrap().value = 5;
    c.restate();
    assert!(!holds(&c));
    // a spent note hidden behind a zero nullifier, still counted
    let mut c = honest();
    c.s.nf[1] = [F::ZERO; 8];
    assert!(!holds(&c));
    let mut t = build(&c.inputs, &c.outputs, &c.s);
    for r in IN_ROWS..2 * IN_ROWS {
        t.values[r * MAIN_WIDTH + C_LIVE] = F::ZERO;
    }
    assert!(!holds_trace(&t, &c.s));
    // the nullifier of another position
    let mut c = honest();
    c.s.nf[0] = nullifier(&alice, 5);
    assert!(!holds(&c));
    // ETH notes passed off as TAC
    let mut c = honest();
    c.s.asset = F::from_u32(TAC);
    c.restate();
    assert!(!holds(&c));
    // an output of a value whose limb does not fit 16 bits, with a leaf made for it
    let c = honest();
    let mut t = build(&c.inputs, &c.outputs, &c.s);
    let r = OUT_ROW;
    let o = c.outputs[0].as_ref().unwrap();
    let mut input = [F::ZERO; 16];
    input[..8].copy_from_slice(&o.owner);
    input[8..11].copy_from_slice(&o.rho);
    input[11] = c.s.asset;
    input[12] = F::from_u32(60 + (1 << 16));
    input[13] = F::NEG_ONE;
    let cells = permutation_row(input);
    t.values[r * MAIN_WIDTH..r * MAIN_WIDTH + P2_COLS].copy_from_slice(&cells);
    let mut s = c.s.clone();
    s.out[0] = cells[OUT..OUT + 8].try_into().unwrap();
    assert!(!holds_trace(&t, &s));
}

#[test]
fn a_proof_verifies_and_binds_its_statement() {
    let c = honest();
    let t0 = std::time::Instant::now();
    let proof = prove(&c.inputs, &c.outputs, &c.s).unwrap();
    let prove_ms = t0.elapsed().as_millis();
    let t1 = std::time::Instant::now();
    assert!(verify(&proof, &c.s));
    println!("spend proof: {} bytes, proved in {prove_ms} ms, verified in {} ms", proof.len(), t1.elapsed().as_millis());
    let mut other = c.s.clone();
    other.body[0] += F::ONE;
    assert!(!verify(&proof, &other), "the body is bound");
    let mut other = c.s.clone();
    other.exit = 11;
    assert!(!verify(&proof, &other));
    let mut other = c.s.clone();
    other.out.swap(0, 1);
    assert!(!verify(&proof, &other));
    // two proofs of one spend differ (the blinding is fresh)
    assert_ne!(proof, prove(&c.inputs, &c.outputs, &c.s).unwrap());
}
