use ark_ff::{AdditiveGroup, Field, One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::ext::Ext;
use tacit_praxis::group::Mock;
use tacit_praxis::system::{dot, Constraint, System};
use tacit_praxis::weights::{combine_stack, decrypt_xi, encrypt_tables, stack_of, Ciphertext};
use tacit_praxis::weights2::*;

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
fn fv(w: &[bool]) -> Vec<Fr> { w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect() }

/// Example 5.2's shape: for n = 4, V has only even powers and U gives four weights: six in all
#[test]
fn six_weights_from_four_forms() {
    let mut rng = StdRng::seed_from_u64(52);
    let ext = Ext::new(4, Fr::from(5u64));
    let phi = forms::<Fr, _>(&mut rng, 6, 4);
    let w: Vec<Fr> = (0..6).map(|i| if i == 0 { Fr::one() } else { Fr::from(rng.gen_range(0..2u64)) }).collect();
    let z = z_at(&phi, &w);
    let v = ext.mul(&z, &ext.sigma(&z, 2));
    assert!(v[1].is_zero() && v[3].is_zero(), "V is fixed by sigma^{{n/2}}: even powers only");
    // V_0 = phi0^2 + c0 phi2^2 - 2 c0 phi1 phi3 and V_2 = 2 phi0 phi2 - phi1^2 - c0 phi3^2 (Example 5.2)
    let c0 = Fr::from(5u64);
    assert_eq!(v[0], z[0].square() + c0 * z[2].square() - c0 * (z[1] * z[3]).double());
    assert_eq!(v[2], (z[0] * z[2]).double() - z[1].square() - c0 * z[3].square());
    assert_eq!(weights_at(&ext, &phi, &w).len(), 6);
}

/// the ties of Equation (5) vanish modulo P(T) on the stack of every vector, Boolean or not
#[test]
fn honest_stacks_satisfy_the_ties() {
    let mut rng = StdRng::seed_from_u64(53);
    for n in [4usize, 8, 16] {
        let ext = Ext::new(n, Fr::from(5u64));
        let phi = forms::<Fr, _>(&mut rng, 7, n);
        for _ in 0..3 {
            let v: Vec<Fr> = (0..7).map(|_| Fr::rand(&mut rng)).collect();
            let xis = weights_at(&ext, &phi, &v);
            let stack: Vec<Vec<Vec<Fr>>> = xis.iter().map(|xi| v.iter().map(|a| v.iter().map(|b| *xi * a * b).collect()).collect()).collect();
            for a in 1..=3 {
                let t = tie_value(&ext, &phi, a, &stack);
                assert!(t.iter().all(|row| row.iter().all(|x| x.is_zero())), "tie {a} holds on a vector's stack (n = {n})");
            }
            // a stack with the same matrix in every copy breaks them
            let rep: Vec<Vec<Vec<Fr>>> = xis.iter().map(|_| stack[0].clone()).collect();
            assert!((1..=3).any(|a| tie_value(&ext, &phi, a, &rep).iter().any(|row| row.iter().any(|x| !x.is_zero()))));
        }
    }
}

#[test]
fn quadratic_weights_decrypt_and_tie_masks_cancel() {
    let mut rng = StdRng::seed_from_u64(54);
    let ext = Ext::new(4, Fr::from(5u64));
    for round in 0..4 {
        let (s, w) = planted(&mut rng, 6 + round, 2 + round);
        let phi = forms::<Fr, _>(&mut rng, s.n + 1, 4);
        let c = sample(&mut rng, &s, 256, 4);
        let tb = tables(&ext, &s, &phi, &c);
        let msg: [u8; 32] = rng.gen();
        let ct: Ciphertext<G> = encrypt_tables(s.n, 256, &tb, &c.y, &c.gamma, c.alpha, c.kappa, msg);
        let xis = weights_at(&ext, &phi, &fv(&w));
        assert!(!xis[0].is_zero(), "the key copy's weight U_0(w) is nonzero (else bottom)");
        // the honest stack: every mask gone, xi_key kappa + psi r(w)
        let (l, _) = combine_stack::<Fr, G>(&ct, &stack_of(&xis, &w));
        let rw = Fr::from(w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum::<u64>());
        let psi = dot(&c.y, &fv(&w)) * xis.iter().zip(&c.gamma).map(|(x, g)| *x * g).sum::<Fr>();
        assert_eq!(l, Mock(xis[0] * c.kappa + psi * rw));
        let (m, _) = decrypt_xi::<Fr, G>(&ct, &xis, &w).expect("a witness decrypts through the quadratic copies");
        assert_eq!(m, msg);
        // the same matrix in every copy is masked by the tie coins
        let rep: Vec<Vec<Vec<Fr>>> = xis.iter().map(|_| stack_of(&[Fr::one()], &w)[0].clone()).collect();
        let (lr, _) = combine_stack::<Fr, G>(&ct, &rep);
        let unmasked = c.kappa + dot(&c.y, &fv(&w)) * c.gamma.iter().sum::<Fr>() * rw;
        assert_ne!(lr, Mock(unmasked));
    }
}
