use ark_ff::{One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::group::{Encoding, Mock};
use tacit_praxis::system::{dot, Constraint, System};
use tacit_praxis::weights::*;

type Fr = ark_bls12_381::Fr;
type G = Mock<Fr>;

fn planted(rng: &mut StdRng, n: usize, m: usize) -> (System<Fr>, Vec<bool>) {
    let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let sparse = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.3) { Fr::rand(rng) } else { Fr::zero() }).collect() };
    let mut cons = Vec::new();
    for _ in 0..m {
        let (a, b) = (sparse(rng), sparse(rng));
        let mut c = sparse(rng);
        let cw = dot(&c, &wf);
        c[0] += dot(&a, &wf) * dot(&b, &wf) - cw;
        cons.push(Constraint::dense(vec![(a, b)], c));
    }
    (System::with_booleanity(n, cons), w)
}

#[test]
fn copies_decrypt_with_the_weighted_multiplier() {
    let mut rng = StdRng::seed_from_u64(7);
    for round in 0..4 {
        let (s, w) = planted(&mut rng, 6 + round, 2 + round);
        let c = Coins::sample(&mut rng, &s, 256, 4);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<G> = encrypt(&s, 256, &c, msg);
        let (m, x) = decrypt::<Fr, G>(&ct, &c.phi, &w).expect("a witness decrypts through the copies");
        assert_eq!(m, msg);
        assert_eq!(x as u64, w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum::<u64>());
    }
}

/// The tie masks cancel on every stack of the form (phi_c(v) v v^T)_c, witness or not, and on the honest stack the
/// test masks cancel too: the sum is exactly xi_key kappa + psi r(w).
#[test]
fn tie_masks_cancel_on_honest_stacks_and_mask_a_repeated_cheat() {
    let mut rng = StdRng::seed_from_u64(8);
    let (s, w) = planted(&mut rng, 7, 3);
    let n = 4;
    let c = Coins::sample(&mut rng, &s, 256, n);
    let n1 = s.n + 1;
    let ct: Ciphertext<G> = encrypt(&s, 256, &c, [0u8; 32]);
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let (l, _) = combine_stack::<Fr, G>(&ct, &honest_stack(&c.phi, &w));
    let yw = dot(&c.y, &wf);
    let rw = Fr::from(w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum::<u64>());
    let psi: Fr = (0..n).map(|k| c.gamma[k] * dot(&c.phi[k], &wf)).sum::<Fr>() * yw;
    assert_eq!(l, Mock(c.kappa + psi * rw), "honest stack: key + psi r(w), every mask gone");
    // a cheat repeated in every copy (W_c = W for all c) breaks the ties: the tie masks leave a uniform term
    let mut cheat = vec![vec![Fr::zero(); n1]; n1];
    cheat[0][0] = Fr::one(); for i in 0..n1 { for j in 0..n1 { if w[i] && w[j] { cheat[i][j] = Fr::one(); } } }
    let rep: Vec<Vec<Vec<Fr>>> = (0..n).map(|_| cheat.clone()).collect();
    let (lc, _) = combine_stack::<Fr, G>(&ct, &rep);
    let unmasked = c.kappa + (0..n).map(|k| c.gamma[k]).sum::<Fr>() * yw * rw;
    assert_ne!(lc, Mock(unmasked), "the repeated stack is masked by the tie coins");
    let _ = G::zero();
}
