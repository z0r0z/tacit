use ark_bn254::{Config, Fq2, G2Affine, G2Projective};
use ark_ec::{bn::BnConfig, AffineRepr, CurveGroup};
use ark_ff::{Field, UniformRand};
use rand::{rngs::StdRng, SeedableRng};

fn psi(q: G2Affine) -> G2Affine {
    let (mut x, mut y) = (q.x, q.y);
    x.frobenius_map_in_place(1);
    y.frobenius_map_in_place(1);
    G2Affine::new_unchecked(x * Config::TWIST_MUL_BY_Q_X, y * Config::TWIST_MUL_BY_Q_Y)
}

/// the subgroup test the Miller loop ends with: [6x+2]B + psi B - psi^2 B = -psi^3 B exactly when B is in G2
#[test]
fn loop_end_decides_the_subgroup() {
    let six_x_two = 6 * Config::X[0] as u128 + 2;
    let k = [six_x_two as u64, (six_x_two >> 64) as u64];
    let passes = |b: G2Affine| {
        let t: G2Projective = b.mul_bigint(k) + psi(b) - psi(psi(b));
        t.into_affine() == -psi(psi(psi(b)))
    };
    let mut r = StdRng::seed_from_u64(11);
    let mut outside = 0;
    for _ in 0..40 {
        assert!(passes(G2Projective::rand(&mut r).into_affine()));
        // a point of the twist from a random x, almost never in G2
        let p = loop {
            if let Some(p) = G2Affine::get_point_from_x_unchecked(Fq2::rand(&mut r), false) {
                break p;
            }
        };
        if !p.is_in_correct_subgroup_assuming_on_curve() {
            outside += 1;
            assert!(!passes(p));
            // and the part of it outside G2 alone (killed by r)
            let h = p.mul_bigint(<ark_bn254::Fr as ark_ff::PrimeField>::MODULUS).into_affine();
            if !h.is_zero() {
                assert!(!passes(h));
            }
        }
    }
    assert!(outside > 30, "only {outside} points outside G2");
}
