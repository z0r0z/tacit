use ark_ff::{Field, One, UniformRand, Zero};
use rand::{rngs::StdRng, Rng, SeedableRng};
use tacit_praxis::ext::Ext;
use tacit_praxis::grid::*;
use tacit_praxis::opening::Qap;
use tacit_praxis::pairing::MockPairing;
use tacit_praxis::system::{dot, Constraint, System};
use tacit_praxis::weights2::forms;
type Fr = ark_bls12_381::Fr;

fn planted(rng: &mut StdRng, n: usize, m: usize) -> (System<Fr>, Vec<bool>) {
    let w: Vec<bool> = (0..=n).map(|i| i == 0 || rng.gen_bool(0.5)).collect();
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let sparse = |rng: &mut StdRng| -> Vec<Fr> { (0..=n).map(|_| if rng.gen_bool(0.3) { Fr::rand(rng) } else { Fr::zero() }).collect() };
    let mut cons = Vec::new();
    for _ in 0..m { let (a, b) = (sparse(rng), sparse(rng)); let mut c = sparse(rng); let cw = dot(&c, &wf); c[0] += dot(&a, &wf) * dot(&b, &wf) - cw; cons.push(Constraint::dense(vec![(a, b)], c)); }
    (System::with_booleanity(n, cons), w)
}

#[test]
fn debug_without_masks_and_with() {
    let mut rng = StdRng::seed_from_u64(93);
    let ext = Ext::new(4, Fr::from(5u64));
    let grid = Grid::new(4, 1, 2);
    let (s, w) = planted(&mut rng, 5, 2);
    let q = Qap::setup_cosets(&s);
    let phi = forms::<Fr, _>(&mut rng, s.n + 1, 4);
    for (label, zero_eta, one_eps) in [("no masks", true, false), ("masks", false, false), ("masks eps=1? no", false, true)] {
        let mut c = sample(&mut rng, &q, &ext, &grid, 64);
        if zero_eta { c.eta = [Fr::zero(); 3]; }
        let _ = one_eps;
        let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, &ext, &grid, &phi, 64, &c, [1u8; 32]);
        let r = decrypt(&q, &ext, &grid, &phi, &ct, &w);
        println!("{label}: {}", if r.is_some() { "decrypts" } else { "FAILS" });
    }
}

#[test]
fn debug_identity() {
    use tacit_praxis::group::Mock;
    use tacit_praxis::poly::lagrange_at;
    let mut rng = StdRng::seed_from_u64(94);
    let ext = Ext::new(4, Fr::from(5u64));
    let grid = Grid::new(4, 1, 2);
    let (s, w) = planted(&mut rng, 5, 2);
    let q = Qap::setup_cosets(&s);
    let phi = forms::<Fr, _>(&mut rng, s.n + 1, 4);
    let mut c = sample(&mut rng, &q, &ext, &grid, 64);
    c.eta = [Fr::zero(); 3];
    let ct: Ciphertext<Fr, MockPairing> = encrypt(&q, &ext, &grid, &phi, 64, &c, [1u8; 32]);
    let cb = combine(&q, &ext, &grid, &phi, &ct, &w).expect("combine");
    let wf: Vec<Fr> = w.iter().map(|&b| if b { Fr::one() } else { Fr::zero() }).collect();
    let z: Vec<Fr> = phi.iter().map(|p| dot(p, &wf)).collect();
    let u = ext.mul(&z, &ext.sigma(&z, 1)); let v = ext.mul(&z, &ext.sigma(&z, 2));
    let legs = grid.legs();
    let w_ = ext.omega;
    let pik: Vec<Fr> = (0..grid.k1).map(|k1| c.pi * c.ups.pow([2 * k1 as u64]) * (Fr::one() + c.eps * w_.pow([2 * k1 as u64]))).collect();
    let sx = |k: LegKind| match k { LegKind::E => c.s[0], LegKind::O => c.s[1], LegKind::V => c.s[2] };
    let mut gx = Fr::zero();
    for (li, l) in legs.iter().enumerate() { for k1 in 0..grid.k1 {
        let xi = match grid.cell(k1, l).0 { CopyId::U(k) => u[k], CopyId::V(j) => v[2 * j] };
        let _ = li;
        gx += pik[k1] * sx(l.kind) * c.ups.pow([l.exp as u64]) * xi;
    } }
    let yw = dot(&c.y, &wf);
    let rw = Fr::from(w.iter().zip(&c.r).filter(|(b, _)| **b).map(|(_, r)| *r).sum::<u128>());
    let psi = yw * gx;
    let lag = lagrange_at(&q.pts, c.tau);
    let kappa = pik[0] * c.s[0] * lag[q.d() - 1];
    println!("psi ok: {}", cb.psi == Mock(psi));
    println!("lambda ok: {}", cb.lam == Mock(u[0] * kappa + rw * psi));
    println!("lambda - expected = {:?}", (cb.lam.0 - (u[0] * kappa + rw * psi)).is_zero());
}
