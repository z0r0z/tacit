//! The two walks against the same steps taken one at a time with the usual crates.
use k256::{elliptic_curve::{ops::Reduce, sec1::ToEncodedPoint}, ProjectivePoint, Scalar, U256};
use sha3::{Digest, Keccak256};
use tacit_scan_simd::{bridge::*, lanes::plain::Checked};

mod dice { include!("dice.rs"); }
use dice::Dice;

fn bytes<const N: usize>(d: &mut Dice) -> [u8; N] { core::array::from_fn(|_| d.next() as u8) }
fn scalar(b: &[u8; 32]) -> Scalar { <Scalar as Reduce<U256>>::reduce(U256::from_be_slice(b)) }
fn xy(p: &ProjectivePoint) -> [u8; 64] { p.to_affine().to_encoded_point(false).as_bytes()[1..].try_into().unwrap() }
fn hash(parts: &[&[u8]]) -> [u8; 32] { let mut h = Keccak256::new(); for p in parts { h.update(p); } h.finalize().into() }
fn grid(ps: &[ProjectivePoint]) -> Box<Grid<Checked>> {
    let mut g = Box::new(Grid::<Checked>::empty([0; 4]));
    let b: Vec<u8> = ps.iter().flat_map(xy).collect();
    let half = ps.len() / 4 * 2;
    assert_eq!(g.put(true, &b[..half * 64]), half);
    assert_eq!(g.put(false, &b[half * 64..]), ps.len());
    g
}

#[test]
fn both_walks_are_the_scripts() {
    let mut d = Dice(13);
    for n in [1, 2, 3, 15, 16, 17, 31, 33, 400, 479, 481, 1100] {
        let ps: Vec<ProjectivePoint> = (0..n).map(|_| ProjectivePoint::GENERATOR * scalar(&bytes(&mut d))).collect();
        let mut g = grid(&ps);
        for _ in 0..2 {
            let b = scalar(&bytes(&mut d));
            let at: Vec<[u8; 64]> = ps.iter().map(|p| xy(&(p + &(ProjectivePoint::GENERATOR * b)))).collect();
            let pairs: [[u8; 64]; 3] = core::array::from_fn(|_| bytes(&mut d));
            let leaf = |p: usize, k: usize| hash(&[&pairs[p][..32], &at[k], &pairs[p][32..]]);
            let want = [leaf(2, 0), bytes(&mut d), leaf(0, n - 1), leaf(1, n / 2), leaf(0, 0)].concat();
            let mut got = vec![];
            assert!(g.walk(&b.to_bytes(), pairs.as_flattened(), &want, |p, k| { got.push((p, k)); true }));
            let mut all = vec![(0, 0), (0, n - 1), (1, n / 2), (2, 0)]; all.dedup();
            assert_eq!(got, all, "{n} points");
            let worth: Vec<u64> = (0..n).map(|_| d.next()).collect();
            g.worth(&worth.iter().flat_map(|w| w.to_be_bytes()).collect::<Vec<u8>>());
            let (owner, asset) = (bytes::<32>(&mut d), bytes::<32>(&mut d));
            let mut out = vec![0; n * 8];
            assert_eq!(g.deposits(&b.to_bytes(), &owner, &asset, &mut out), Some(n));
            for k in 0..n {
                let mut w = [0; 32]; w[24..].copy_from_slice(&worth[k].to_be_bytes());
                assert_eq!(out[8 * k..8 * k + 8], hash(&[&asset, &w, &hash(&[&at[k], &owner])])[..8], "{k} of {n}");
            }
        }
    }
}

#[test]
fn a_point_with_the_blindings_own_x_has_no_answer_and_the_next_has() {
    let mut d = Dice(14);
    let b = scalar(&bytes(&mut d));
    for p in [ProjectivePoint::GENERATOR * b, -(ProjectivePoint::GENERATOR * b)] {
        let mut ps: Vec<ProjectivePoint> = (0..37).map(|_| ProjectivePoint::GENERATOR * scalar(&bytes(&mut d))).collect();
        ps[30] = p;
        let mut g = grid(&ps);
        assert!(!g.walk(&b.to_bytes(), &[7; 64], &[8; 32], |_, _| true));
        assert!(g.walk(&(b + Scalar::ONE).to_bytes(), &[7; 64], &[8; 32], |_, _| true));
        assert!(!g.walk(&[0; 32], &[7; 64], &[8; 32], |_, _| true) && !g.walk(&[255; 32], &[7; 64], &[8; 32], |_, _| true));
        assert_eq!(g.put(false, &[255; 64]), 0);
        assert!(!g.walk(&(b + Scalar::ONE).to_bytes(), &[7; 64], &[8; 32], |_, _| true), "no grid, no answer");
    }
}
